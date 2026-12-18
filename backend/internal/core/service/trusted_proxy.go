package service

import (
	"context"
	"log"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type TrustedProxyConfig struct {
	// AdminRoles grant the administrator role to whoever holds one of them at the proxy.
	AdminRoles     []string
	AutoCreate     bool
	AllowedDomains []string
}

// TrustedProxy signs people in from the signed assertion a proxy in front of Paper adds to
// each request. Accounts are matched by email: the proxy is the one that vouches for it.
type TrustedProxy struct {
	verifier port.AssertionVerifier
	users    port.UserRepository
	config   TrustedProxyConfig
	now      func() time.Time
}

func NewTrustedProxy(verifier port.AssertionVerifier, users port.UserRepository, config TrustedProxyConfig) *TrustedProxy {
	return &TrustedProxy{verifier: verifier, users: users, config: config, now: time.Now}
}

func (p *TrustedProxy) resolve(ctx context.Context, identity domain.ProviderIdentity) (domain.User, error) {
	if !emailAllowed(identity.Email, p.config.AllowedDomains) {
		return domain.User{}, domain.NewForbiddenError("This email address is not allowed to sign in.")
	}
	record, err := p.users.GetByEmail(ctx, identity.Email)
	switch {
	case err == nil:
	case isNotFoundError(err):
		if !p.config.AutoCreate {
			return domain.User{}, domain.NewForbiddenError("You do not have access yet. Ask an administrator to create your account.")
		}
		record = newExternalAccount(identity, p.now())
		if err := p.users.Create(ctx, record); err != nil {
			return domain.User{}, err
		}
	default:
		return domain.User{}, err
	}
	if record.Disabled {
		return domain.User{}, domain.NewForbiddenError("This account is disabled. Ask an administrator to enable it.")
	}
	claimAdmin := false
	for _, role := range p.config.AdminRoles {
		claimAdmin = claimAdmin || contains(identity.Roles, role)
	}
	if record.ClaimAdmin != claimAdmin {
		if err := p.users.SetClaimAdmin(ctx, record.ID, claimAdmin); err != nil {
			return domain.User{}, err
		}
		record.ClaimAdmin = claimAdmin
	}
	return domain.User{ID: record.ID, Email: record.Email, Name: record.Name, Roles: record.EffectiveRoles()}, nil
}

// SetTrustedProxy enables sign-in through the signed assertion of a proxy in front of Paper.
func (s *Auth) SetTrustedProxy(proxy *TrustedProxy) {
	s.proxy = proxy
}

// SignInWithProxy keeps sessionToken while it belongs to the person the assertion names, and
// otherwise opens a session for them. An assertion that does not verify is ignored, so password
// sign-in still works when the proxy is misconfigured; it is logged for the administrator.
func (s *Auth) SignInWithProxy(ctx context.Context, assertion, sessionToken string) (string, error) {
	if s.proxy == nil {
		return sessionToken, nil
	}
	// The first administrator comes from the setup token: an account the proxy created
	// first would end the setup and leave the instance without one.
	if s.setupRequired != nil && s.setupRequired(ctx) {
		return sessionToken, nil
	}
	identity, err := s.proxy.verifier.Verify(ctx, assertion)
	if err != nil {
		log.Printf("auth: ignoring the proxy assertion: %v", err)
		return sessionToken, nil
	}
	if sessionToken != "" {
		if current, err := s.Authenticate(ctx, sessionToken); err == nil && strings.EqualFold(current.Email, identity.Email) {
			return sessionToken, nil
		}
	}
	user, err := s.proxy.resolve(ctx, identity)
	if err != nil {
		return "", err
	}
	token, err := s.createSessionFor(ctx, user, domain.IdentityTokens{}, s.config.ProviderSessionTTL)
	if err != nil {
		return "", err
	}
	if sessionToken != "" {
		_ = s.sessions.Delete(ctx, hashToken(sessionToken))
	}
	return token, nil
}
