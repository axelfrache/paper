package service

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type AuthConfig struct {
	Secret     string
	SessionTTL time.Duration
	// ProviderSessionTTL is how long a sign-in through an OpenID Connect provider lasts. The provider
	// can disable someone without Paper knowing, so these sessions are shorter; zero means SessionTTL.
	ProviderSessionTTL    time.Duration
	LoginTTL              time.Duration
	RegistrationEnabled   bool
	PostLogoutRedirectURL string
}

type Auth struct {
	provider     port.IdentityProvider
	credentials  port.CredentialProvider
	providerName string
	sessions     port.SessionRepository
	aead         cipher.AEAD
	config       AuthConfig
	now          func() time.Time
	// registration decides at request time whether sign-ups are open.
	registration func(context.Context) bool
	federation   port.Federation
	proxy        *TrustedProxy
	// setupRequired reports whether the instance still waits for its first account.
	setupRequired func(context.Context) bool
}

type loginState struct {
	// ProviderID is set when the login goes through a provider added from the admin screen.
	ProviderID string    `json:"providerId,omitempty"`
	State      string    `json:"state"`
	Nonce      string    `json:"nonce"`
	Verifier   string    `json:"verifier"`
	ReturnTo   string    `json:"returnTo"`
	Expires    time.Time `json:"expires"`
}

func NewAuth(provider port.IdentityProvider, sessions port.SessionRepository, config AuthConfig) (*Auth, error) {
	auth, err := newAuth(sessions, config)
	if err != nil {
		return nil, err
	}
	auth.provider = provider
	auth.providerName = provider.Name()
	return auth, nil
}

func NewCredentialAuth(name string, credentials port.CredentialProvider, sessions port.SessionRepository, config AuthConfig) (*Auth, error) {
	auth, err := newAuth(sessions, config)
	if err != nil {
		return nil, err
	}
	auth.credentials = credentials
	auth.providerName = name
	return auth, nil
}

func newAuth(sessions port.SessionRepository, config AuthConfig) (*Auth, error) {
	if strings.TrimSpace(config.Secret) == "" {
		return nil, fmt.Errorf("auth secret is required")
	}
	if config.SessionTTL <= 0 {
		config.SessionTTL = 30 * 24 * time.Hour
	}
	if config.ProviderSessionTTL <= 0 {
		config.ProviderSessionTTL = config.SessionTTL
	}
	if config.LoginTTL <= 0 {
		config.LoginTTL = 30 * time.Minute
	}
	key := sha256.Sum256([]byte(config.Secret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Auth{sessions: sessions, aead: aead, config: config, now: time.Now}, nil
}

// SetRegistrationPolicy lets an administrator open or close sign-ups without a restart.
func (s *Auth) SetRegistrationPolicy(policy func(context.Context) bool) {
	s.registration = policy
}

// SetSetupCheck wires the first-run check shown to the login screen.
func (s *Auth) SetSetupCheck(check func(context.Context) bool) {
	s.setupRequired = check
}

// SetFederation enables sign-in through providers configured by administrators.
func (s *Auth) SetFederation(federation port.Federation) {
	s.federation = federation
}

func (s *Auth) registrationEnabled(ctx context.Context) bool {
	if s.registration != nil {
		return s.registration(ctx)
	}
	return s.config.RegistrationEnabled
}

func (s *Auth) Config(ctx context.Context) domain.AuthConfig {
	config := domain.AuthConfig{Provider: s.providerName, RegistrationEnabled: s.registrationEnabled(ctx)}
	if s.setupRequired != nil {
		config.SetupRequired = s.setupRequired(ctx)
	}
	if s.federation != nil {
		if providers, err := s.federation.Providers(ctx); err != nil {
			log.Printf("auth: listing sign-in providers failed: %v", err)
		} else {
			config.Providers = providers
		}
	}
	return config
}

// StartSession signs in a user that was just authenticated by other means (first-run setup).
func (s *Auth) StartSession(ctx context.Context, user domain.User, returnTo string) (domain.LoginResult, error) {
	return s.passwordSession(ctx, user, returnTo)
}

func (s *Auth) BeginLogin(register bool, returnTo string) (domain.LoginStart, error) {
	ctx := context.Background()
	if s.provider == nil {
		return domain.LoginStart{}, domain.NewInvalidError("This authentication provider does not support redirect login.")
	}
	if register && !s.registrationEnabled(ctx) {
		return domain.LoginStart{}, domain.NewForbiddenError("Account registration is disabled.")
	}
	state, err := randomToken(24)
	if err != nil {
		return domain.LoginStart{}, err
	}
	nonce, err := randomToken(24)
	if err != nil {
		return domain.LoginStart{}, err
	}
	verifier, err := randomToken(48)
	if err != nil {
		return domain.LoginStart{}, err
	}
	payload := loginState{
		State:    state,
		Nonce:    nonce,
		Verifier: verifier,
		ReturnTo: safeReturnTo(returnTo),
		Expires:  s.now().UTC().Add(s.config.LoginTTL),
	}
	stateToken, err := s.seal(payload)
	if err != nil {
		return domain.LoginStart{}, err
	}
	digest := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(digest[:])
	return domain.LoginStart{
		URL:        s.provider.AuthorizationURL(state, nonce, challenge, register),
		StateToken: stateToken,
		ExpiresAt:  payload.Expires,
	}, nil
}

func (s *Auth) CompleteLogin(ctx context.Context, stateToken, state, code string) (domain.LoginResult, error) {
	var login loginState
	if err := s.open(stateToken, &login); err != nil {
		return domain.LoginResult{}, domain.NewUnauthorizedError("The login request is invalid or expired.")
	}
	if s.now().After(login.Expires) || subtle.ConstantTimeCompare([]byte(login.State), []byte(state)) != 1 {
		return domain.LoginResult{}, domain.NewUnauthorizedError("The login request is invalid or expired.")
	}
	if login.ProviderID != "" {
		return s.completeFederated(ctx, login, code)
	}
	if s.provider == nil {
		return domain.LoginResult{}, domain.NewInvalidError("This authentication provider does not support redirect login.")
	}
	user, tokens, err := s.provider.Exchange(ctx, code, login.Verifier, login.Nonce)
	if err != nil {
		log.Printf("auth: code exchange with the identity provider failed: %v", err)
		return domain.LoginResult{}, domain.NewUnauthorizedError("Authentication could not be completed.")
	}
	if strings.TrimSpace(user.ID) == "" {
		return domain.LoginResult{}, domain.NewUnauthorizedError("The identity provider returned an invalid user.")
	}
	sessionToken, err := s.createSession(ctx, user, tokens)
	if err != nil {
		return domain.LoginResult{}, err
	}
	return domain.LoginResult{SessionToken: sessionToken, ReturnTo: login.ReturnTo, User: user}, nil
}

// ChangePassword replaces the signed-in account's password. The device that
// changed it stays signed in; every other session of the account ends, so a
// password that leaked cannot keep a session alive.
func (s *Auth) ChangePassword(ctx context.Context, current, next string) error {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return err
	}
	if s.credentials == nil {
		return domain.NewInvalidError("Password sign-in is not enabled.")
	}
	if err := s.credentials.ChangePassword(ctx, user.ID, current, next); err != nil {
		return err
	}
	return s.sessions.DeleteOthers(ctx, user.ID, user.SessionID)
}

// BeginFederatedLogin starts a sign-in through a provider an administrator configured.
func (s *Auth) BeginFederatedLogin(ctx context.Context, providerID, returnTo string) (domain.LoginStart, error) {
	if s.federation == nil {
		return domain.LoginStart{}, domain.NewInvalidError("External sign-in is not enabled.")
	}
	state, err := randomToken(24)
	if err != nil {
		return domain.LoginStart{}, err
	}
	nonce, err := randomToken(24)
	if err != nil {
		return domain.LoginStart{}, err
	}
	verifier, err := randomToken(48)
	if err != nil {
		return domain.LoginStart{}, err
	}
	payload := loginState{
		ProviderID: providerID, State: state, Nonce: nonce, Verifier: verifier,
		ReturnTo: safeReturnTo(returnTo), Expires: s.now().UTC().Add(s.config.LoginTTL),
	}
	stateToken, err := s.seal(payload)
	if err != nil {
		return domain.LoginStart{}, err
	}
	digest := sha256.Sum256([]byte(verifier))
	target, err := s.federation.Begin(ctx, providerID, state, nonce, base64.RawURLEncoding.EncodeToString(digest[:]))
	if err != nil {
		return domain.LoginStart{}, err
	}
	return domain.LoginStart{URL: target, StateToken: stateToken, ExpiresAt: payload.Expires}, nil
}

func (s *Auth) completeFederated(ctx context.Context, login loginState, code string) (domain.LoginResult, error) {
	if s.federation == nil {
		return domain.LoginResult{}, domain.NewInvalidError("External sign-in is not enabled.")
	}
	user, idToken, err := s.federation.Complete(ctx, login.ProviderID, code, login.Verifier, login.Nonce)
	if err != nil {
		return domain.LoginResult{}, err
	}
	// The sealed token lets logout end the session at the provider too. It is
	// never used to refresh anything: the account is read again at each request.
	sessionToken, err := s.createSessionFor(ctx, user, domain.IdentityTokens{ProviderID: login.ProviderID, IDToken: idToken}, s.config.ProviderSessionTTL)
	if err != nil {
		return domain.LoginResult{}, err
	}
	return domain.LoginResult{SessionToken: sessionToken, ReturnTo: login.ReturnTo, User: user}, nil
}

func (s *Auth) LoginWithPassword(ctx context.Context, email, password, returnTo string) (domain.LoginResult, error) {
	if s.credentials == nil {
		return domain.LoginResult{}, domain.NewInvalidError("Password login is not enabled.")
	}
	user, err := s.credentials.Authenticate(ctx, email, password)
	if err != nil {
		return domain.LoginResult{}, err
	}
	return s.passwordSession(ctx, user, returnTo)
}

func (s *Auth) RegisterWithPassword(ctx context.Context, email, name, password, returnTo string) (domain.LoginResult, error) {
	if s.credentials == nil {
		return domain.LoginResult{}, domain.NewInvalidError("Password login is not enabled.")
	}
	if !s.registrationEnabled(ctx) {
		return domain.LoginResult{}, domain.NewForbiddenError("Account registration is disabled.")
	}
	user, err := s.credentials.Register(ctx, email, name, password)
	if err != nil {
		return domain.LoginResult{}, err
	}
	return s.passwordSession(ctx, user, returnTo)
}

func (s *Auth) passwordSession(ctx context.Context, user domain.User, returnTo string) (domain.LoginResult, error) {
	sessionToken, err := s.createSession(ctx, user, domain.IdentityTokens{})
	if err != nil {
		return domain.LoginResult{}, err
	}
	return domain.LoginResult{SessionToken: sessionToken, ReturnTo: safeReturnTo(returnTo), User: user}, nil
}

func (s *Auth) createSession(ctx context.Context, user domain.User, tokens domain.IdentityTokens) (string, error) {
	return s.createSessionFor(ctx, user, tokens, s.config.SessionTTL)
}

func (s *Auth) createSessionFor(ctx context.Context, user domain.User, tokens domain.IdentityTokens, ttl time.Duration) (string, error) {
	tokenEnvelope := ""
	if tokens != (domain.IdentityTokens{}) {
		sealed, err := s.seal(tokens)
		if err != nil {
			return "", err
		}
		tokenEnvelope = sealed
	}
	sessionToken, err := randomToken(32)
	if err != nil {
		return "", err
	}
	now := s.now().UTC()
	session := domain.Session{
		ID:            hashToken(sessionToken),
		User:          user,
		TokenEnvelope: tokenEnvelope,
		ExpiresAt:     now.Add(ttl),
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	save := s.sessions.Save
	if s.credentials != nil {
		save = s.sessions.SaveLocal
	}
	if err := save(ctx, session); err != nil {
		return "", err
	}
	return sessionToken, nil
}

func (s *Auth) HoldSession(ctx context.Context, token string, write bool) (func(), error) {
	return s.sessions.Hold(ctx, hashToken(token), write)
}

func (s *Auth) Authenticate(ctx context.Context, sessionToken string) (domain.User, error) {
	if sessionToken == "" {
		return domain.User{}, domain.NewUnauthorizedError("Authentication is required.")
	}
	session, err := s.sessions.Get(ctx, hashToken(sessionToken))
	if err != nil {
		var appErr *domain.AppError
		if errors.As(err, &appErr) && appErr.Kind == domain.KindNotFound {
			return domain.User{}, domain.NewUnauthorizedError("The session is invalid or expired.")
		}
		return domain.User{}, err
	}
	if !session.ExpiresAt.After(s.now()) {
		_ = s.sessions.Delete(ctx, session.ID)
		return domain.User{}, domain.NewUnauthorizedError("The session is invalid or expired.")
	}
	if session.TokenEnvelope == "" || s.credentials != nil {
		if s.credentials != nil {
			// Local sessions copy the account at login: read it again so role
			// changes apply at once and a disabled or deleted account is cut off.
			current, err := s.credentials.Lookup(ctx, session.User.ID)
			if err != nil {
				var appErr *domain.AppError
				if errors.As(err, &appErr) && appErr.Kind == domain.KindUnauthorized {
					_ = s.sessions.Delete(ctx, session.ID)
				}
				return domain.User{}, err
			}
			session.User = current
		}
		session.User.SessionID = session.ID
		return session.User, nil
	}
	session.User.SessionID = session.ID
	var tokens domain.IdentityTokens
	if err := s.open(session.TokenEnvelope, &tokens); err != nil {
		_ = s.sessions.Delete(ctx, session.ID)
		return domain.User{}, domain.NewUnauthorizedError("The session is invalid or expired.")
	}
	if tokens.Expiry.After(s.now().Add(time.Minute)) {
		return session.User, nil
	}
	tokens, err = s.provider.Refresh(ctx, tokens)
	if err != nil {
		_ = s.sessions.Delete(ctx, session.ID)
		return domain.User{}, domain.NewUnauthorizedError("The session is invalid or expired.")
	}
	session.TokenEnvelope, err = s.seal(tokens)
	if err != nil {
		return domain.User{}, err
	}
	session.UpdatedAt = s.now().UTC()
	if err := s.sessions.Update(ctx, session); err != nil {
		return domain.User{}, err
	}
	return session.User, nil
}

func (s *Auth) Logout(ctx context.Context, sessionToken string) (string, error) {
	redirect := s.config.PostLogoutRedirectURL
	if sessionToken == "" {
		return redirect, nil
	}
	id := hashToken(sessionToken)
	session, err := s.sessions.Get(ctx, id)
	if err != nil {
		var appErr *domain.AppError
		if errors.As(err, &appErr) && appErr.Kind == domain.KindNotFound {
			return redirect, nil
		}
		return "", err
	}
	if err := s.sessions.Delete(ctx, id); err != nil {
		return "", err
	}
	if session.TokenEnvelope != "" && s.federation != nil {
		var tokens domain.IdentityTokens
		if err := s.open(session.TokenEnvelope, &tokens); err == nil && tokens.ProviderID != "" {
			return s.federation.LogoutURL(ctx, tokens.ProviderID, tokens.IDToken, redirect), nil
		}
		return redirect, nil
	}
	if session.TokenEnvelope == "" || s.provider == nil {
		return redirect, nil
	}
	var tokens domain.IdentityTokens
	if err := s.open(session.TokenEnvelope, &tokens); err != nil {
		return redirect, nil
	}
	return s.provider.LogoutURL(tokens.IDToken, redirect), nil
}

func (s *Auth) seal(value any) (string, error) {
	plaintext, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := s.aead.Seal(nonce, nonce, plaintext, nil)
	return base64.RawURLEncoding.EncodeToString(sealed), nil
}

func (s *Auth) open(encoded string, value any) error {
	sealed, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(sealed) < s.aead.NonceSize() {
		return fmt.Errorf("invalid encrypted payload")
	}
	nonce := sealed[:s.aead.NonceSize()]
	plaintext, err := s.aead.Open(nil, nonce, sealed[s.aead.NonceSize():], nil)
	if err != nil {
		return err
	}
	return json.Unmarshal(plaintext, value)
}

func randomToken(size int) (string, error) {
	value := make([]byte, size)
	if _, err := rand.Read(value); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(value), nil
}

func hashToken(token string) string {
	digest := sha256.Sum256([]byte(token))
	return hex.EncodeToString(digest[:])
}

func safeReturnTo(value string) string {
	value = strings.TrimSpace(value)
	if !strings.HasPrefix(value, "/") || strings.HasPrefix(value, "//") {
		return "/"
	}
	return value
}
