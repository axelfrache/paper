package http

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	stdhttp "net/http"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type callbackAuthStub struct {
	port.AuthService
	result domain.LoginResult
	err    error
	calls  int
	start  domain.LoginStart
}

func (s *callbackAuthStub) CompleteLogin(context.Context, string, string, string) (domain.LoginResult, error) {
	s.calls++
	return s.result, s.err
}

func (s *callbackAuthStub) BeginLogin(bool, string) (domain.LoginStart, error) {
	return s.start, nil
}

func runCallback(t *testing.T, stub *callbackAuthStub, query string, cookies ...*stdhttp.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	handler := NewAuthHandler(stub, nil, AuthHTTPConfig{})
	request := httptest.NewRequest(stdhttp.MethodGet, callbackPath+query, nil)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	recorder := httptest.NewRecorder()
	handler.Callback(recorder, request)
	return recorder
}

func responseCookie(recorder *httptest.ResponseRecorder, name string) *stdhttp.Cookie {
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == name {
			return cookie
		}
	}
	return nil
}

var stateCookie = &stdhttp.Cookie{Name: loginStateCookieName, Value: "sealed"}
var retryCookie = &stdhttp.Cookie{Name: loginRetryCookieName, Value: "1"}

func TestCallbackSucceedsAndClearsRetryMarker(t *testing.T) {
	stub := &callbackAuthStub{result: domain.LoginResult{SessionToken: "session", ReturnTo: "/notes"}}
	recorder := runCallback(t, stub, "?state=s&code=c", stateCookie, retryCookie)
	if location := recorder.Header().Get("Location"); location != "/notes" {
		t.Fatalf("unexpected redirect %q", location)
	}
	if cookie := responseCookie(recorder, sessionCookieName); cookie == nil || cookie.Value != "session" {
		t.Fatal("session cookie not set")
	}
	if cookie := responseCookie(recorder, loginRetryCookieName); cookie == nil || cookie.MaxAge >= 0 {
		t.Fatal("retry marker not cleared")
	}
}

func TestCallbackRestartsLoginOnceWhenStateIsLost(t *testing.T) {
	stub := &callbackAuthStub{}
	first := runCallback(t, stub, "?state=s&code=c")
	if location := first.Header().Get("Location"); location != "/api/auth/login" {
		t.Fatalf("expected a login restart, got %q", location)
	}
	if cookie := responseCookie(first, loginRetryCookieName); cookie == nil || cookie.Value != "1" || cookie.Path != callbackPath {
		t.Fatal("retry marker not set")
	}
	second := runCallback(t, stub, "?state=s&code=c", retryCookie)
	if location := second.Header().Get("Location"); location != "/?authError=login" {
		t.Fatalf("expected the error page after one retry, got %q", location)
	}
	if stub.calls != 0 {
		t.Fatal("completed a login without its state cookie")
	}
}

func TestCallbackRestartsLoginOnProviderErrorExceptDenial(t *testing.T) {
	recorder := runCallback(t, &callbackAuthStub{}, "?error=temporarily_unavailable&error_description=authentication_expired", stateCookie)
	if location := recorder.Header().Get("Location"); location != "/api/auth/login" {
		t.Fatalf("expected a login restart, got %q", location)
	}
	denied := runCallback(t, &callbackAuthStub{}, "?error=access_denied", stateCookie)
	if location := denied.Header().Get("Location"); location != "/?authError=login" {
		t.Fatalf("a denied login must not loop, got %q", location)
	}
}

func TestCallbackRestartsLoginWhenExchangeFails(t *testing.T) {
	stub := &callbackAuthStub{err: domain.NewUnauthorizedError("The login request is invalid or expired.")}
	recorder := runCallback(t, stub, "?state=s&code=c", stateCookie)
	if location := recorder.Header().Get("Location"); location != "/api/auth/login" {
		t.Fatalf("expected a login restart, got %q", location)
	}
	if cookie := responseCookie(recorder, loginStateCookieName); cookie == nil || cookie.MaxAge >= 0 {
		t.Fatal("state cookie not cleared")
	}
}

func TestLoginStateCookieLastsAsLongAsTheLoginRequest(t *testing.T) {
	stub := &callbackAuthStub{start: domain.LoginStart{URL: "https://idp/auth", StateToken: "sealed", ExpiresAt: time.Now().Add(30 * time.Minute)}}
	handler := NewAuthHandler(stub, nil, AuthHTTPConfig{})
	recorder := httptest.NewRecorder()
	handler.Login(recorder, httptest.NewRequest(stdhttp.MethodGet, "/api/auth/login", nil))
	cookie := responseCookie(recorder, loginStateCookieName)
	if cookie == nil || cookie.MaxAge < 29*60 || cookie.MaxAge > 30*60 {
		t.Fatalf("unexpected state cookie lifetime %+v", cookie)
	}
	if !strings.HasPrefix(recorder.Header().Get("Location"), "https://idp/auth") {
		t.Fatal("login did not redirect to the identity provider")
	}
}
