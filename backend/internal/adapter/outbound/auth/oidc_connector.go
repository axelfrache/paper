package auth

import (
	"context"
	"fmt"
	"net/url"
	"strings"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// OIDCConnector builds clients for the providers administrators configure at runtime.
type OIDCConnector struct{}

func NewOIDCConnector() *OIDCConnector {
	return &OIDCConnector{}
}

type providerClient struct {
	oauth     oauth2.Config
	verifier  *oidc.IDTokenVerifier
	provider  domain.AuthProvider
	logoutURL string
}

func validIssuer(raw string) (string, error) {
	issuer := strings.TrimRight(strings.TrimSpace(raw), "/")
	parsed, err := url.Parse(issuer)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return "", domain.NewInvalidError("The issuer URL must start with https:// or http://.")
	}
	return issuer, nil
}

func (OIDCConnector) Check(ctx context.Context, issuerURL string) (domain.ProviderCheck, error) {
	issuer, err := validIssuer(issuerURL)
	if err != nil {
		return domain.ProviderCheck{}, err
	}
	provider, err := oidc.NewProvider(ctx, issuer)
	if err != nil {
		return domain.ProviderCheck{}, domain.NewInvalidError("Could not read the provider's OpenID configuration: %v", err)
	}
	endpoint := provider.Endpoint()
	return domain.ProviderCheck{AuthorizationEndpoint: endpoint.AuthURL, TokenEndpoint: endpoint.TokenURL}, nil
}

func (OIDCConnector) Connect(ctx context.Context, p domain.AuthProvider, redirectURL string) (port.OIDCClient, error) {
	issuer, err := validIssuer(p.IssuerURL)
	if err != nil {
		return nil, err
	}
	provider, err := oidc.NewProvider(ctx, issuer)
	if err != nil {
		return nil, fmt.Errorf("discover oidc provider: %w", err)
	}
	var metadata providerMetadata
	if err := provider.Claims(&metadata); err != nil {
		return nil, fmt.Errorf("read oidc provider metadata: %w", err)
	}
	scopes := p.Scopes
	if len(scopes) == 0 {
		scopes = []string{oidc.ScopeOpenID, "profile", "email"}
	}
	return &providerClient{
		oauth: oauth2.Config{
			ClientID:     p.ClientID,
			ClientSecret: p.ClientSecret,
			Endpoint:     provider.Endpoint(),
			RedirectURL:  redirectURL,
			Scopes:       scopes,
		},
		verifier:  provider.Verifier(&oidc.Config{ClientID: p.ClientID}),
		provider:  p,
		logoutURL: metadata.EndSessionEndpoint,
	}, nil
}

func (c *providerClient) AuthorizationURL(state, nonce, codeChallenge string) string {
	return c.oauth.AuthCodeURL(state,
		oidc.Nonce(nonce),
		oauth2.SetAuthURLParam("code_challenge", codeChallenge),
		oauth2.SetAuthURLParam("code_challenge_method", "S256"),
	)
}

func (c *providerClient) Exchange(ctx context.Context, code, verifier, nonce string) (domain.ProviderIdentity, error) {
	token, err := c.oauth.Exchange(ctx, code, oauth2.VerifierOption(verifier))
	if err != nil {
		return domain.ProviderIdentity{}, err
	}
	raw, ok := token.Extra("id_token").(string)
	if !ok || raw == "" {
		return domain.ProviderIdentity{}, fmt.Errorf("oidc response did not contain an id token")
	}
	idToken, err := c.verifier.Verify(ctx, raw)
	if err != nil {
		return domain.ProviderIdentity{}, err
	}
	var claims map[string]any
	if err := idToken.Claims(&claims); err != nil {
		return domain.ProviderIdentity{}, err
	}
	if claimString(claims, "nonce") != nonce {
		return domain.ProviderIdentity{}, fmt.Errorf("oidc nonce mismatch")
	}
	name := claimString(claims, "name")
	if name == "" {
		name = claimString(claims, "preferred_username")
	}
	verified, _ := claims["email_verified"].(bool)
	return domain.ProviderIdentity{
		Subject:       idToken.Subject,
		IDToken:       raw,
		Email:         strings.ToLower(strings.TrimSpace(claimString(claims, "email"))),
		EmailVerified: verified,
		Name:          strings.TrimSpace(name),
		Roles:         claimStrings(claims, c.provider.RoleClaim),
	}, nil
}

// LogoutURL builds the provider's end-session request with the ID token as the hint.
func (c *providerClient) LogoutURL(idToken, returnTo string) string {
	if c.logoutURL == "" {
		return returnTo
	}
	endpoint, err := url.Parse(c.logoutURL)
	if err != nil {
		return returnTo
	}
	query := endpoint.Query()
	if idToken != "" {
		query.Set("id_token_hint", idToken)
	}
	if returnTo != "" {
		query.Set("post_logout_redirect_uri", returnTo)
		query.Set("client_id", c.oauth.ClientID)
	}
	endpoint.RawQuery = query.Encode()
	return endpoint.String()
}

func claimString(claims map[string]any, key string) string {
	value, _ := claims[key].(string)
	return value
}

// claimStrings reads a list of strings at a dotted path such as "realm_access.roles".
// A single string counts as a list of one.
func claimStrings(claims map[string]any, path string) []string {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil
	}
	var current any = claims
	for _, part := range strings.Split(path, ".") {
		object, ok := current.(map[string]any)
		if !ok {
			return nil
		}
		current = object[part]
	}
	switch value := current.(type) {
	case string:
		return []string{value}
	case []any:
		values := make([]string, 0, len(value))
		for _, item := range value {
			if text, ok := item.(string); ok {
				values = append(values, text)
			}
		}
		return values
	}
	return nil
}
