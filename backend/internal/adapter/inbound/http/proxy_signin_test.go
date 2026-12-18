package http

import (
	"context"
	"encoding/json"
	stdhttp "net/http"
	"net/http/httptest"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

// proxyAuth opens the session "new" for the assertion "ada" and refuses "refused".
type proxyAuth struct {
	port.AuthService
	calls int
}

func (a *proxyAuth) SignInWithProxy(_ context.Context, assertion, sessionToken string) (string, error) {
	a.calls++
	switch assertion {
	case "ada":
		return "new", nil
	case "refused":
		return "", domain.NewForbiddenError("no access")
	}
	return sessionToken, nil
}

func (a *proxyAuth) Config(context.Context) domain.AuthConfig {
	return domain.AuthConfig{Provider: "local"}
}

// seenCookies records the cookies the route behind the middleware receives.
func seenCookies(seen map[string]string) stdhttp.Handler {
	return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		for _, cookie := range r.Cookies() {
			seen[cookie.Name] = cookie.Value
		}
		w.WriteHeader(stdhttp.StatusNoContent)
	})
}

func proxyRequest(path, assertion string) *stdhttp.Request {
	request := httptest.NewRequest(stdhttp.MethodGet, path, nil)
	request.AddCookie(&stdhttp.Cookie{Name: sessionCookieName, Value: "old"})
	request.AddCookie(&stdhttp.Cookie{Name: "theme", Value: "dark"})
	if assertion != "" {
		request.Header.Set("Teleport-Jwt-Assertion", assertion)
	}
	return request
}

func responseSession(response *httptest.ResponseRecorder) (string, bool) {
	for _, cookie := range response.Result().Cookies() {
		if cookie.Name == sessionCookieName {
			return cookie.Value, true
		}
	}
	return "", false
}

func TestProxySignInHandsTheNewSessionToTheRoute(t *testing.T) {
	handler := NewAuthHandler(&proxyAuth{}, nil, AuthHTTPConfig{ProxyHeader: "Teleport-Jwt-Assertion"})
	seen := map[string]string{}
	response := httptest.NewRecorder()
	handler.signInWithProxy(seenCookies(seen)).ServeHTTP(response, proxyRequest("/api/notes", "ada"))
	if seen[sessionCookieName] != "new" || seen["theme"] != "dark" {
		t.Fatalf("the route saw %#v", seen)
	}
	if value, set := responseSession(response); !set || value != "new" {
		t.Fatalf("the browser did not get the new session: %q", value)
	}
}

func TestProxySignInDropsTheSessionWhenPaperRefuses(t *testing.T) {
	handler := NewAuthHandler(&proxyAuth{}, nil, AuthHTTPConfig{ProxyHeader: "Teleport-Jwt-Assertion"})
	seen := map[string]string{}
	response := httptest.NewRecorder()
	handler.signInWithProxy(seenCookies(seen)).ServeHTTP(response, proxyRequest("/api/notes", "refused"))
	if _, kept := seen[sessionCookieName]; kept || seen["theme"] != "dark" {
		t.Fatalf("the route saw %#v", seen)
	}
	if value, set := responseSession(response); !set || value != "" {
		t.Fatal("the browser kept a session of someone else")
	}
}

func TestProxySignInLeavesOtherRequestsAlone(t *testing.T) {
	cases := map[string]struct {
		header, path, assertion string
	}{
		"disabled":        {"", "/api/notes", "ada"},
		"no assertion":    {"Teleport-Jwt-Assertion", "/api/notes", ""},
		"frontend asset":  {"Teleport-Jwt-Assertion", "/assets/app.js", "ada"},
		"unchanged token": {"Teleport-Jwt-Assertion", "/api/notes", "same"},
		"another header":  {"Cf-Access-Jwt-Assertion", "/api/notes", "ada"},
	}
	for name, c := range cases {
		auth := &proxyAuth{}
		seen := map[string]string{}
		response := httptest.NewRecorder()
		NewAuthHandler(auth, nil, AuthHTTPConfig{ProxyHeader: c.header}).signInWithProxy(seenCookies(seen)).ServeHTTP(response, proxyRequest(c.path, c.assertion))
		if seen[sessionCookieName] != "old" {
			t.Errorf("%s: the route saw session %q", name, seen[sessionCookieName])
		}
		if _, set := responseSession(response); set {
			t.Errorf("%s: the session cookie was rewritten", name)
		}
	}
}

func TestAuthConfigTellsWhenTheProxySignedIn(t *testing.T) {
	handler := NewAuthHandler(&proxyAuth{}, nil, AuthHTTPConfig{ProxyHeader: "Teleport-Jwt-Assertion"})
	for assertion, want := range map[string]bool{"ada": true, "": false} {
		response := httptest.NewRecorder()
		handler.Config(response, proxyRequest("/api/auth/config", assertion))
		var body struct {
			ProxySignIn bool `json:"proxySignIn"`
		}
		if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.ProxySignIn != want {
			t.Errorf("assertion %q: proxySignIn = %t", assertion, body.ProxySignIn)
		}
	}
}
