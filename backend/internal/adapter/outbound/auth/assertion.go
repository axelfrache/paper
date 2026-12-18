package auth

import (
	"context"
	"fmt"
	"strings"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/coreos/go-oidc/v3/oidc"
)

// AssertionConfig describes the signed token a trusted proxy (Teleport, Cloudflare Access, Pomerium...)
// adds to each request. Claim names may be dotted paths into nested objects, such as "traits.email".
type AssertionConfig struct {
	JWKSURL  string
	Issuer   string
	Audience string
	// EmailDomain completes a claim value without "@", for proxies that only send a username.
	EmailDomain string
	EmailClaim  string
	NameClaim   string
	RolesClaim  string
}

// Assertion verifies proxy tokens against the keys the proxy publishes.
type Assertion struct {
	verifier *oidc.IDTokenVerifier
	config   AssertionConfig
}

func NewAssertion(config AssertionConfig) *Assertion {
	keys := oidc.NewRemoteKeySet(context.Background(), config.JWKSURL)
	verifier := oidc.NewVerifier(config.Issuer, keys, &oidc.Config{
		ClientID: config.Audience,
		SupportedSigningAlgs: []string{
			oidc.RS256, oidc.RS384, oidc.RS512, oidc.PS256, oidc.PS384, oidc.PS512,
			oidc.ES256, oidc.ES384, oidc.ES512, oidc.EdDSA,
		},
	})
	return &Assertion{verifier: verifier, config: config}
}

func (a *Assertion) Verify(ctx context.Context, assertion string) (domain.ProviderIdentity, error) {
	token, err := a.verifier.Verify(ctx, assertion)
	if err != nil {
		return domain.ProviderIdentity{}, err
	}
	var claims map[string]any
	if err := token.Claims(&claims); err != nil {
		return domain.ProviderIdentity{}, err
	}
	email := firstClaim(claims, a.config.EmailClaim)
	if email != "" && !strings.Contains(email, "@") && a.config.EmailDomain != "" {
		email += "@" + a.config.EmailDomain
	}
	if !strings.Contains(email, "@") {
		return domain.ProviderIdentity{}, fmt.Errorf("claim %q holds no email address", a.config.EmailClaim)
	}
	return domain.ProviderIdentity{
		Subject: token.Subject,
		Email:   email,
		// The proxy is trusted by configuration: what it signs is as good as a verified address.
		EmailVerified: true,
		Name:          firstClaim(claims, a.config.NameClaim),
		Roles:         claimStrings(claims, a.config.RolesClaim),
	}, nil
}

// firstClaim reads a claim that some proxies send as a string and others as a list.
func firstClaim(claims map[string]any, path string) string {
	for _, value := range claimStrings(claims, path) {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}
