package http

import (
	"context"
	stdhttp "net/http"
	"net/http/httptest"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type mustChangeAuth struct {
	port.AuthService
	user domain.User
}

func (a mustChangeAuth) Authenticate(context.Context, string) (domain.User, error) {
	return a.user, nil
}

func (a mustChangeAuth) HoldSession(context.Context, string, bool) (func(), error) {
	return func() {}, nil
}

func TestAccountThatMustChangeItsPasswordReachesOnlyThePasswordRoutes(t *testing.T) {
	ok := stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, _ *stdhttp.Request) { w.WriteHeader(stdhttp.StatusNoContent) })
	cases := []struct {
		path       string
		mustChange bool
		want       int
	}{
		{"/api/notes", true, stdhttp.StatusForbidden},
		{"/api/folders", true, stdhttp.StatusForbidden},
		{"/api/auth/me", true, stdhttp.StatusNoContent},
		{"/api/account/password", true, stdhttp.StatusNoContent},
		{"/api/notes", false, stdhttp.StatusNoContent},
	}
	for _, c := range cases {
		auth := mustChangeAuth{user: domain.User{ID: "u", MustChangePassword: c.mustChange}}
		request := httptest.NewRequest(stdhttp.MethodGet, c.path, nil)
		request.AddCookie(&stdhttp.Cookie{Name: sessionCookieName, Value: "token"})
		response := httptest.NewRecorder()
		requireAuth(auth, ok).ServeHTTP(response, request)
		if response.Code != c.want {
			t.Errorf("%s (must change: %t): got %d, want %d", c.path, c.mustChange, response.Code, c.want)
		}
	}
}
