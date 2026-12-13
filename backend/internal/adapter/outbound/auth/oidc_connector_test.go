package auth

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

func TestClaimStringsFollowsDottedPaths(t *testing.T) {
	claims := map[string]any{
		"groups":       []any{"staff", "paper-admin", 3},
		"realm_access": map[string]any{"roles": []any{"offline_access", "paper-admin"}},
		"role":         "solo",
	}
	cases := map[string][]string{
		"groups":             {"staff", "paper-admin"},
		"realm_access.roles": {"offline_access", "paper-admin"},
		"role":               {"solo"},
		"realm_access.nope":  nil,
		"missing.path":       nil,
		"":                   nil,
	}
	for path, want := range cases {
		if got := claimStrings(claims, path); !reflect.DeepEqual(got, want) {
			t.Errorf("claimStrings(%q) = %#v, want %#v", path, got, want)
		}
	}
}

func TestValidIssuerRejectsOtherSchemes(t *testing.T) {
	if _, err := validIssuer("file:///etc/passwd"); err == nil {
		t.Fatal("a file URL was accepted as an issuer")
	}
	if issuer, err := validIssuer(" https://id.example.com/realms/paper/ "); err != nil || issuer != "https://id.example.com/realms/paper" {
		t.Fatalf("unexpected issuer %q: %v", issuer, err)
	}
}

type fakeIDP struct {
	server *httptest.Server
	key    *rsa.PrivateKey
	claims map[string]any
	nonce  string
	// endSession is the provider's logout page; empty means it has none.
	endSession string
}

func newFakeIDP(t *testing.T) *fakeIDP {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	idp := &fakeIDP{key: key}
	mux := http.NewServeMux()
	idp.server = httptest.NewServer(mux)
	t.Cleanup(idp.server.Close)
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		document := map[string]any{
			"issuer":                                idp.server.URL,
			"authorization_endpoint":                idp.server.URL + "/authorize",
			"token_endpoint":                        idp.server.URL + "/token",
			"jwks_uri":                              idp.server.URL + "/jwks",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		}
		if idp.endSession != "" {
			document["end_session_endpoint"] = idp.server.URL + idp.endSession
		}
		_ = json.NewEncoder(w).Encode(document)
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, _ *http.Request) {
		signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, (&jose.SignerOptions{}).WithType("JWT").WithHeader("kid", "k1"))
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		claims := map[string]any{"iss": idp.server.URL, "exp": time.Now().Add(time.Hour).Unix(), "iat": time.Now().Unix(), "nonce": idp.nonce}
		for name, value := range idp.claims {
			claims[name] = value
		}
		token, err := jwt.Signed(signer).Claims(claims).Serialize()
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "at", "token_type": "Bearer", "id_token": token})
	})
	return idp
}

func TestConnectorSignsInThroughADiscoveredProvider(t *testing.T) {
	idp := newFakeIDP(t)
	idp.nonce = "n-1"
	idp.claims = map[string]any{
		"aud": "paper", "sub": "user-42", "email": "Ada@Example.COM", "email_verified": true,
		"preferred_username": "ada", "realm_access": map[string]any{"roles": []string{"paper-admin"}},
	}
	provider := domain.AuthProvider{IssuerURL: idp.server.URL + "/", ClientID: "paper", ClientSecret: "s", RoleClaim: "realm_access.roles"}
	client, err := NewOIDCConnector().Connect(context.Background(), provider, "https://paper.example/api/auth/callback")
	if err != nil {
		t.Fatal(err)
	}
	target, err := url.Parse(client.AuthorizationURL("state-1", "n-1", "challenge-1"))
	if err != nil {
		t.Fatal(err)
	}
	query := target.Query()
	if target.Path != "/authorize" || query.Get("client_id") != "paper" || query.Get("code_challenge") != "challenge-1" ||
		query.Get("code_challenge_method") != "S256" || query.Get("nonce") != "n-1" || query.Get("redirect_uri") != "https://paper.example/api/auth/callback" {
		t.Fatalf("unexpected authorization URL %s", target)
	}
	identity, err := client.Exchange(context.Background(), "code", "verifier", "n-1")
	if err != nil {
		t.Fatal(err)
	}
	if identity.Subject != "user-42" || identity.Email != "ada@example.com" || !identity.EmailVerified ||
		identity.Name != "ada" || !reflect.DeepEqual(identity.Roles, []string{"paper-admin"}) {
		t.Fatalf("unexpected identity %#v", identity)
	}
	if _, err := client.Exchange(context.Background(), "code", "verifier", "another-nonce"); err == nil {
		t.Fatal("a token with the wrong nonce was accepted")
	}
	idp.claims["aud"] = "someone-else"
	if _, err := client.Exchange(context.Background(), "code", "verifier", "n-1"); err == nil {
		t.Fatal("a token issued for another client was accepted")
	}
}

func TestCheckReportsTheEndpointsOrWhyItFailed(t *testing.T) {
	idp := newFakeIDP(t)
	check, err := NewOIDCConnector().Check(context.Background(), idp.server.URL)
	if err != nil || check.AuthorizationEndpoint != idp.server.URL+"/authorize" {
		t.Fatalf("unexpected check %#v, %v", check, err)
	}
	if _, err := NewOIDCConnector().Check(context.Background(), idp.server.URL+"/nowhere"); err == nil {
		t.Fatal("a wrong issuer URL passed the check")
	}
}

func TestConnectorKeepsTheIDTokenAndBuildsTheLogoutRequest(t *testing.T) {
	idp := newFakeIDP(t)
	idp.endSession = "/logout"
	idp.nonce = "n-1"
	idp.claims = map[string]any{"aud": "paper", "sub": "u", "email": "a@example.com"}
	provider := domain.AuthProvider{IssuerURL: idp.server.URL, ClientID: "paper"}
	client, err := NewOIDCConnector().Connect(context.Background(), provider, "https://paper.example/api/auth/callback")
	if err != nil {
		t.Fatal(err)
	}
	identity, err := client.Exchange(context.Background(), "code", "verifier", "n-1")
	if err != nil || identity.IDToken == "" {
		t.Fatalf("the ID token was not kept: %#v, %v", identity, err)
	}
	target, err := url.Parse(client.LogoutURL(identity.IDToken, "https://paper.example"))
	if err != nil {
		t.Fatal(err)
	}
	query := target.Query()
	if target.Path != "/logout" || query.Get("id_token_hint") != identity.IDToken ||
		query.Get("post_logout_redirect_uri") != "https://paper.example" || query.Get("client_id") != "paper" {
		t.Fatalf("unexpected logout request %s", target)
	}
}

func TestLogoutStaysInPaperWhenTheProviderHasNoLogoutPage(t *testing.T) {
	idp := newFakeIDP(t)
	provider := domain.AuthProvider{IssuerURL: idp.server.URL, ClientID: "paper"}
	client, err := NewOIDCConnector().Connect(context.Background(), provider, "https://paper.example/api/auth/callback")
	if err != nil {
		t.Fatal(err)
	}
	if got := client.LogoutURL("token", "https://paper.example"); got != "https://paper.example" {
		t.Fatalf("expected to stay in Paper, got %q", got)
	}
}
