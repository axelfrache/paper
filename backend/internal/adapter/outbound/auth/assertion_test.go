package auth

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

type fakeProxy struct {
	key  *ecdsa.PrivateKey
	jwks *httptest.Server
}

func newFakeProxy(t *testing.T) *fakeProxy {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	proxy := &fakeProxy{key: key}
	proxy.jwks = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{
			{Key: &key.PublicKey, KeyID: "proxy-key", Algorithm: "ES256", Use: "sig"},
		}})
	}))
	t.Cleanup(proxy.jwks.Close)
	return proxy
}

func (p *fakeProxy) sign(t *testing.T, key *ecdsa.PrivateKey, claims map[string]any) string {
	t.Helper()
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: key}, (&jose.SignerOptions{}).WithHeader("kid", "proxy-key"))
	if err != nil {
		t.Fatal(err)
	}
	token, err := jwt.Signed(signer).Claims(claims).Serialize()
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// teleportClaims mirrors what Teleport sends to an application: no email, the username and the roles.
func teleportClaims() map[string]any {
	now := time.Now()
	return map[string]any{
		"iss": "teleport.example.com", "aud": "http://paper.paper.svc.cluster.local",
		"sub": "ada", "username": "ada", "roles": []any{"editor", "paper-admin"}, "traits": map[string]any{},
		"iat": now.Unix(), "nbf": now.Add(-time.Minute).Unix(), "exp": now.Add(time.Hour).Unix(),
	}
}

func (p *fakeProxy) verifier(emailClaim, emailDomain string) *Assertion {
	return NewAssertion(AssertionConfig{
		JWKSURL: p.jwks.URL, Issuer: "teleport.example.com", Audience: "http://paper.paper.svc.cluster.local",
		EmailClaim: emailClaim, EmailDomain: emailDomain, NameClaim: "name", RolesClaim: "roles",
	})
}

func TestAssertionReadsATeleportToken(t *testing.T) {
	proxy := newFakeProxy(t)
	identity, err := proxy.verifier("username", "example.com").Verify(context.Background(), proxy.sign(t, proxy.key, teleportClaims()))
	if err != nil {
		t.Fatal(err)
	}
	if identity.Subject != "ada" || identity.Email != "ada@example.com" || !identity.EmailVerified || identity.Name != "" {
		t.Fatalf("unexpected identity %#v", identity)
	}
	if !reflect.DeepEqual(identity.Roles, []string{"editor", "paper-admin"}) {
		t.Fatalf("unexpected roles %#v", identity.Roles)
	}
}

func TestAssertionReadsANestedEmailList(t *testing.T) {
	proxy := newFakeProxy(t)
	claims := teleportClaims()
	claims["traits"] = map[string]any{"email": []any{"ada@lovelace.dev"}}
	identity, err := proxy.verifier("traits.email", "example.com").Verify(context.Background(), proxy.sign(t, proxy.key, claims))
	if err != nil || identity.Email != "ada@lovelace.dev" {
		t.Fatalf("the email trait was not used: %#v, %v", identity, err)
	}
}

func TestAssertionRejectsUntrustedTokens(t *testing.T) {
	proxy := newFakeProxy(t)
	other, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	with := func(key string, value any) map[string]any {
		claims := teleportClaims()
		claims[key] = value
		return claims
	}
	cases := map[string]string{
		"another key":         proxy.sign(t, other, teleportClaims()),
		"another application": proxy.sign(t, proxy.key, with("aud", "http://grafana.monitoring.svc.cluster.local")),
		"another issuer":      proxy.sign(t, proxy.key, with("iss", "teleport.elsewhere.com")),
		"expired":             proxy.sign(t, proxy.key, with("exp", time.Now().Add(-time.Minute).Unix())),
		"not a token":         "forged",
	}
	verifier := proxy.verifier("username", "example.com")
	for name, token := range cases {
		if identity, err := verifier.Verify(context.Background(), token); err == nil {
			t.Errorf("%s: accepted as %#v", name, identity)
		}
	}
}

func TestAssertionNeedsAnEmail(t *testing.T) {
	proxy := newFakeProxy(t)
	if _, err := proxy.verifier("username", "").Verify(context.Background(), proxy.sign(t, proxy.key, teleportClaims())); err == nil {
		t.Fatal("a username without a domain was accepted as an email")
	}
}
