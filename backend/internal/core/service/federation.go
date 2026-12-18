package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

const providerTimeout = 10 * time.Second

type cachedClient struct {
	client  port.OIDCClient
	version time.Time
}

// Federation signs people in through the OIDC providers an administrator
// configured, and lets administrators manage those providers.
type Federation struct {
	providers   port.ProviderRepository
	identities  port.IdentityRepository
	users       port.UserRepository
	connector   port.OIDCConnector
	box         *SecretBox
	audit       *Audit
	redirectURL string
	now         func() time.Time

	mu      sync.Mutex
	clients map[string]cachedClient
}

func NewFederation(providers port.ProviderRepository, identities port.IdentityRepository, users port.UserRepository, connector port.OIDCConnector, box *SecretBox, redirectURL string) *Federation {
	return &Federation{
		providers: providers, identities: identities, users: users, connector: connector,
		box: box, redirectURL: redirectURL, now: time.Now, clients: make(map[string]cachedClient),
	}
}

// SetAudit makes provider changes appear in the audit log.
func (s *Federation) SetAudit(audit *Audit) {
	s.audit = audit
}

func (s *Federation) RedirectURL() string {
	return s.redirectURL
}

func (s *Federation) Providers(ctx context.Context) ([]domain.LoginProvider, error) {
	all, err := s.providers.List(ctx)
	if err != nil {
		return nil, err
	}
	var enabled []domain.LoginProvider
	for _, provider := range all {
		if provider.Enabled {
			enabled = append(enabled, domain.LoginProvider{ID: provider.ID, Name: provider.Name})
		}
	}
	return enabled, nil
}

// client returns the discovered client of an enabled provider, reusing it until the provider changes.
func (s *Federation) client(ctx context.Context, id string) (domain.AuthProvider, port.OIDCClient, error) {
	provider, err := s.providers.Get(ctx, id)
	if err != nil {
		return domain.AuthProvider{}, nil, err
	}
	if !provider.Enabled {
		return domain.AuthProvider{}, nil, domain.NewNotFoundError("Provider was not found.")
	}
	s.mu.Lock()
	cached, ok := s.clients[id]
	s.mu.Unlock()
	if ok && cached.version.Equal(provider.UpdatedAt) {
		return provider, cached.client, nil
	}
	secret, err := s.box.Open(provider.ClientSecret)
	if err != nil {
		log.Printf("auth: provider %q: %v", id, err)
		return domain.AuthProvider{}, nil, domain.NewInvalidError("This provider's client secret must be entered again by an administrator.")
	}
	provider.ClientSecret = secret
	connectCtx, cancel := context.WithTimeout(ctx, providerTimeout)
	defer cancel()
	client, err := s.connector.Connect(connectCtx, provider, s.redirectURL)
	if err != nil {
		log.Printf("auth: provider %q is unreachable: %v", id, err)
		return domain.AuthProvider{}, nil, domain.NewInvalidError("The sign-in provider is not reachable right now.")
	}
	s.mu.Lock()
	s.clients[id] = cachedClient{client: client, version: provider.UpdatedAt}
	s.mu.Unlock()
	return provider, client, nil
}

func (s *Federation) Begin(ctx context.Context, providerID, state, nonce, codeChallenge string) (string, error) {
	_, client, err := s.client(ctx, providerID)
	if err != nil {
		return "", err
	}
	return client.AuthorizationURL(state, nonce, codeChallenge), nil
}

func (s *Federation) Complete(ctx context.Context, providerID, code, verifier, nonce string) (domain.User, string, error) {
	provider, client, err := s.client(ctx, providerID)
	if err != nil {
		return domain.User{}, "", err
	}
	exchangeCtx, cancel := context.WithTimeout(ctx, providerTimeout)
	defer cancel()
	identity, err := client.Exchange(exchangeCtx, code, verifier, nonce)
	if err != nil {
		log.Printf("auth: code exchange with provider %q failed: %v", providerID, err)
		return domain.User{}, "", domain.NewUnauthorizedError("Authentication could not be completed.")
	}
	user, err := s.resolve(ctx, provider, identity)
	if err != nil {
		return domain.User{}, "", err
	}
	return user, identity.IDToken, nil
}

// LogoutURL asks the provider where to end the session. A provider that was
// deleted, disabled or is unreachable leaves the person on returnTo.
func (s *Federation) LogoutURL(ctx context.Context, providerID, idToken, returnTo string) string {
	_, client, err := s.client(ctx, providerID)
	if err != nil {
		return returnTo
	}
	return client.LogoutURL(idToken, returnTo)
}

func emailAllowed(email string, domains []string) bool {
	if len(domains) == 0 {
		return true
	}
	at := strings.LastIndexByte(email, '@')
	if at < 0 {
		return false
	}
	for _, allowed := range domains {
		if strings.EqualFold(email[at+1:], allowed) {
			return true
		}
	}
	return false
}

// resolve finds or creates the Paper account of a person the provider vouched for.
func (s *Federation) resolve(ctx context.Context, provider domain.AuthProvider, identity domain.ProviderIdentity) (domain.User, error) {
	if strings.TrimSpace(identity.Subject) == "" {
		return domain.User{}, domain.NewUnauthorizedError("The identity provider returned an invalid user.")
	}
	if !emailAllowed(identity.Email, provider.AllowedDomains) {
		return domain.User{}, domain.NewForbiddenError("This email address is not allowed to sign in.")
	}
	claimAdmin := provider.AdminRole != "" && contains(identity.Roles, provider.AdminRole)

	userID, linked, err := s.identities.Find(ctx, provider.ID, identity.Subject)
	if err != nil {
		return domain.User{}, err
	}
	var record domain.UserRecord
	if linked {
		record, err = s.users.GetByID(ctx, userID)
		if err != nil {
			return domain.User{}, err
		}
	} else {
		record, err = s.adopt(ctx, provider, identity)
		if err != nil {
			return domain.User{}, err
		}
	}
	if record.Disabled {
		return domain.User{}, domain.NewForbiddenError("This account is disabled. Ask an administrator to enable it.")
	}
	if record.ClaimAdmin != claimAdmin {
		if err := s.users.SetClaimAdmin(ctx, record.ID, claimAdmin); err != nil {
			return domain.User{}, err
		}
		record.ClaimAdmin = claimAdmin
	}
	return domain.User{ID: record.ID, Email: record.Email, Name: record.Name, Roles: record.EffectiveRoles()}, nil
}

// adopt links a first-time identity to an existing account with the same
// verified email, or creates an account when the provider allows it.
func (s *Federation) adopt(ctx context.Context, provider domain.AuthProvider, identity domain.ProviderIdentity) (domain.UserRecord, error) {
	if identity.Email == "" {
		return domain.UserRecord{}, domain.NewForbiddenError("The identity provider did not share an email address.")
	}
	record, err := s.users.GetByEmail(ctx, identity.Email)
	switch {
	case err == nil:
		// An unverified email proves nothing: linking would let anyone who can
		// register at the provider with that address take over the account.
		if !identity.EmailVerified {
			return domain.UserRecord{}, domain.NewForbiddenError("An account with this email already exists and the provider has not verified the address.")
		}
	case isNotFoundError(err):
		if !provider.AutoCreate {
			return domain.UserRecord{}, domain.NewForbiddenError("You do not have access yet. Ask an administrator to create your account.")
		}
		record = newExternalAccount(identity, s.now())
		if err := s.users.Create(ctx, record); err != nil {
			return domain.UserRecord{}, err
		}
	default:
		return domain.UserRecord{}, err
	}
	if err := s.identities.Link(ctx, provider.ID, identity.Subject, record.ID); err != nil {
		return domain.UserRecord{}, err
	}
	return record, nil
}

func isNotFoundError(err error) bool {
	var appErr *domain.AppError
	return errors.As(err, &appErr) && appErr.Kind == domain.KindNotFound
}

func contains(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

// newExternalAccount is the account of someone an external identity vouched for, named after
// the local part of their email when the identity carries no name.
func newExternalAccount(identity domain.ProviderIdentity, now time.Time) domain.UserRecord {
	now = now.UTC()
	name := strings.TrimSpace(identity.Name)
	if name == "" {
		name = identity.Email[:strings.IndexByte(identity.Email, '@')]
	}
	return domain.UserRecord{
		ID: newAccountID(), Email: identity.Email, Name: name,
		Roles: []string{}, CreatedAt: now, UpdatedAt: now,
	}
}

func newAccountID() string {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		panic(fmt.Sprintf("random id: %v", err))
	}
	return hex.EncodeToString(value)
}

// Administration of the providers.

func providerView(provider domain.AuthProvider) domain.AuthProviderView {
	return domain.AuthProviderView{
		ID: provider.ID, Name: provider.Name, IssuerURL: provider.IssuerURL, ClientID: provider.ClientID,
		HasSecret: provider.ClientSecret != "", Scopes: nonEmpty(provider.Scopes), RoleClaim: provider.RoleClaim,
		AdminRole: provider.AdminRole, AutoCreate: provider.AutoCreate,
		AllowedDomains: nonEmpty(provider.AllowedDomains), Enabled: provider.Enabled,
	}
}

func nonEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func (s *Federation) List(ctx context.Context) ([]domain.AuthProviderView, error) {
	if _, err := requireAdmin(ctx); err != nil {
		return nil, err
	}
	providers, err := s.providers.List(ctx)
	if err != nil {
		return nil, err
	}
	views := make([]domain.AuthProviderView, 0, len(providers))
	for _, provider := range providers {
		views = append(views, providerView(provider))
	}
	return views, nil
}

func cleanList(values []string) []string {
	var cleaned []string
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" && !contains(cleaned, value) {
			cleaned = append(cleaned, value)
		}
	}
	return cleaned
}

func (s *Federation) apply(provider domain.AuthProvider, input domain.AuthProviderInput) (domain.AuthProvider, error) {
	provider.Name = strings.TrimSpace(input.Name)
	provider.IssuerURL = strings.TrimRight(strings.TrimSpace(input.IssuerURL), "/")
	provider.ClientID = strings.TrimSpace(input.ClientID)
	if provider.Name == "" || provider.IssuerURL == "" || provider.ClientID == "" {
		return provider, domain.NewInvalidError("A name, an issuer URL and a client ID are required.")
	}
	if input.ClientSecret != "" {
		sealed, err := s.box.Seal(input.ClientSecret)
		if err != nil {
			return provider, err
		}
		provider.ClientSecret = sealed
	}
	provider.Scopes = cleanList(input.Scopes)
	provider.RoleClaim = strings.TrimSpace(input.RoleClaim)
	provider.AdminRole = strings.TrimSpace(input.AdminRole)
	provider.AutoCreate = input.AutoCreate
	provider.AllowedDomains = cleanList(input.AllowedDomains)
	provider.Enabled = input.Enabled
	provider.UpdatedAt = s.now().UTC()
	return provider, nil
}

var slugPattern = regexp.MustCompile(`[^a-z0-9]+`)

func (s *Federation) newID(ctx context.Context, name string) (string, error) {
	base := strings.Trim(slugPattern.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if base == "" {
		base = "provider"
	}
	for attempt := 1; attempt < 100; attempt++ {
		id := base
		if attempt > 1 {
			id = fmt.Sprintf("%s-%d", base, attempt)
		}
		if _, err := s.providers.Get(ctx, id); isNotFoundError(err) {
			return id, nil
		} else if err != nil {
			return "", err
		}
	}
	return "", domain.NewInvalidError("Choose a different provider name.")
}

func (s *Federation) Create(ctx context.Context, input domain.AuthProviderInput) (domain.AuthProviderView, error) {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return domain.AuthProviderView{}, err
	}
	id, err := s.newID(ctx, input.Name)
	if err != nil {
		return domain.AuthProviderView{}, err
	}
	provider, err := s.apply(domain.AuthProvider{ID: id, CreatedAt: s.now().UTC()}, input)
	if err != nil {
		return domain.AuthProviderView{}, err
	}
	if err := s.providers.Save(ctx, provider); err != nil {
		return domain.AuthProviderView{}, err
	}
	s.audit.Record(ctx, actor, "provider.create", provider.ID, provider.Name, "")
	return providerView(provider), nil
}

func (s *Federation) Update(ctx context.Context, id string, input domain.AuthProviderInput) (domain.AuthProviderView, error) {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return domain.AuthProviderView{}, err
	}
	existing, err := s.providers.Get(ctx, id)
	if err != nil {
		return domain.AuthProviderView{}, err
	}
	provider, err := s.apply(existing, input)
	if err != nil {
		return domain.AuthProviderView{}, err
	}
	if err := s.providers.Save(ctx, provider); err != nil {
		return domain.AuthProviderView{}, err
	}
	s.forget(id)
	s.audit.Record(ctx, actor, "provider.update", provider.ID, provider.Name, "")
	return providerView(provider), nil
}

func (s *Federation) Delete(ctx context.Context, id string) error {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return err
	}
	name := id
	if existing, err := s.providers.Get(ctx, id); err == nil {
		name = existing.Name
	}
	if err := s.providers.Delete(ctx, id); err != nil {
		return err
	}
	s.forget(id)
	s.audit.Record(ctx, actor, "provider.delete", id, name, "")
	return nil
}

func (s *Federation) forget(id string) {
	s.mu.Lock()
	delete(s.clients, id)
	s.mu.Unlock()
}

func (s *Federation) Check(ctx context.Context, issuerURL string) (domain.ProviderCheck, error) {
	if _, err := requireAdmin(ctx); err != nil {
		return domain.ProviderCheck{}, err
	}
	checkCtx, cancel := context.WithTimeout(ctx, providerTimeout)
	defer cancel()
	return s.connector.Check(checkCtx, issuerURL)
}
