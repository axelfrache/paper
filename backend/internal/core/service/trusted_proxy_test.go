package service

import (
	"context"
	"errors"
	"testing"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/auth"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

// verifierStub accepts the assertions it knows and rejects the others, as a signature check would.
type verifierStub map[string]domain.ProviderIdentity

func (v verifierStub) Verify(_ context.Context, assertion string) (domain.ProviderIdentity, error) {
	identity, ok := v[assertion]
	if !ok {
		return domain.ProviderIdentity{}, errors.New("bad signature")
	}
	return identity, nil
}

type proxyFixture struct {
	users   *memory.UserRepository
	service *Auth
}

func newProxyFixture(t *testing.T, config TrustedProxyConfig) proxyFixture {
	t.Helper()
	users := memory.NewUserRepository()
	service, err := NewCredentialAuth("local", auth.NewLocal(users), newSessionRepositoryStub(), AuthConfig{Secret: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	service.SetTrustedProxy(NewTrustedProxy(verifierStub{
		"ada":   {Subject: "ada", Email: "ada@example.com", EmailVerified: true, Roles: []string{"editor", "paper-admin"}},
		"grace": {Subject: "grace", Email: "grace@example.com", EmailVerified: true, Name: "Grace"},
		"eve":   {Subject: "eve", Email: "eve@elsewhere.com", EmailVerified: true},
	}, users, config))
	return proxyFixture{users: users, service: service}
}

func (f proxyFixture) signIn(t *testing.T, assertion, token string) string {
	t.Helper()
	next, err := f.service.SignInWithProxy(context.Background(), assertion, token)
	if err != nil {
		t.Fatal(err)
	}
	return next
}

func TestProxySignInCreatesTheAccountAndKeepsItsSession(t *testing.T) {
	f := newProxyFixture(t, TrustedProxyConfig{AutoCreate: true, AdminRoles: []string{"global-admin", "paper-admin"}})
	token := f.signIn(t, "ada", "")
	user, err := f.service.Authenticate(context.Background(), token)
	if err != nil || user.Email != "ada@example.com" || user.Name != "ada" || !user.IsAdmin() {
		t.Fatalf("unexpected account %#v, %v", user, err)
	}
	if again := f.signIn(t, "ada", token); again != token {
		t.Fatal("every request would open a new session")
	}
}

func TestProxySignInUsesTheAccountWithTheSameEmail(t *testing.T) {
	f := newProxyFixture(t, TrustedProxyConfig{})
	existing, err := auth.NewLocal(f.users).Register(context.Background(), "grace@example.com", "Grace Hopper", "a long password")
	if err != nil {
		t.Fatal(err)
	}
	user, err := f.service.Authenticate(context.Background(), f.signIn(t, "grace", ""))
	if err != nil || user.ID != existing.ID || user.IsAdmin() {
		t.Fatalf("the existing account was not used: %#v, %v", user, err)
	}
}

func TestProxySignInRefusesWhoHasNoAccess(t *testing.T) {
	f := newProxyFixture(t, TrustedProxyConfig{AutoCreate: true, AllowedDomains: []string{"example.com"}})
	if _, err := f.service.SignInWithProxy(context.Background(), "eve", ""); err == nil {
		t.Fatal("an email outside the allowed domains signed in")
	}
	closed := newProxyFixture(t, TrustedProxyConfig{})
	if _, err := closed.service.SignInWithProxy(context.Background(), "ada", ""); err == nil {
		t.Fatal("an account was created although the proxy may not create any")
	}
	user, err := f.service.Authenticate(context.Background(), f.signIn(t, "grace", ""))
	if err != nil {
		t.Fatal(err)
	}
	if err := f.users.SetDisabled(context.Background(), user.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.SignInWithProxy(context.Background(), "grace", ""); err == nil {
		t.Fatal("a disabled account signed in")
	}
}

func TestProxySignInReplacesTheSessionOfSomeoneElse(t *testing.T) {
	f := newProxyFixture(t, TrustedProxyConfig{AutoCreate: true})
	ada := f.signIn(t, "ada", "")
	grace := f.signIn(t, "grace", ada)
	if grace == ada {
		t.Fatal("the session of the previous person was kept")
	}
	if user, err := f.service.Authenticate(context.Background(), grace); err != nil || user.Email != "grace@example.com" {
		t.Fatalf("unexpected account %#v, %v", user, err)
	}
	if _, err := f.service.Authenticate(context.Background(), ada); err == nil {
		t.Fatal("the replaced session still works")
	}
}

func TestProxySignInIgnoresAnAssertionThatDoesNotVerify(t *testing.T) {
	f := newProxyFixture(t, TrustedProxyConfig{AutoCreate: true})
	ada := f.signIn(t, "ada", "")
	if token := f.signIn(t, "forged", ada); token != ada {
		t.Fatal("a forged assertion changed the session")
	}
	if token := f.signIn(t, "forged", ""); token != "" {
		t.Fatal("a forged assertion opened a session")
	}
}

func TestProxySignInFollowsTheAdminRole(t *testing.T) {
	f := newProxyFixture(t, TrustedProxyConfig{AutoCreate: true, AdminRoles: []string{"paper-admin"}})
	user, _ := f.service.Authenticate(context.Background(), f.signIn(t, "ada", ""))
	if !user.IsAdmin() {
		t.Fatal("the admin role of the proxy was not applied")
	}
	f.service.proxy.config.AdminRoles = []string{"other-admin"}
	user, _ = f.service.Authenticate(context.Background(), f.signIn(t, "ada", ""))
	if user.IsAdmin() {
		t.Fatal("the account stayed an administrator after losing the role")
	}
}

func TestProxySignInWaitsForTheFirstAdministrator(t *testing.T) {
	f := newProxyFixture(t, TrustedProxyConfig{AutoCreate: true})
	f.service.SetSetupCheck(func(context.Context) bool { return true })
	if token := f.signIn(t, "ada", ""); token != "" {
		t.Fatal("the proxy signed someone in before the setup")
	}
	if count, _ := f.users.Count(context.Background()); count != 0 {
		t.Fatal("the proxy created an account before the first administrator")
	}
}
