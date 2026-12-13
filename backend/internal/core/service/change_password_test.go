package service

import (
	"context"
	"testing"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/auth"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

// signedIn returns the context of a request made with the given session.
func signedIn(t *testing.T, service *Auth, token string) context.Context {
	t.Helper()
	user, err := service.Authenticate(context.Background(), token)
	if err != nil {
		t.Fatal(err)
	}
	return domain.ContextWithUser(context.Background(), user)
}

func newPasswordFixture(t *testing.T) (*Auth, *memory.UserRepository) {
	t.Helper()
	users := memory.NewUserRepository()
	service, err := NewCredentialAuth("local", auth.NewLocal(users), newSessionRepositoryStub(), AuthConfig{Secret: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	return service, users
}

func register(t *testing.T, users *memory.UserRepository, email string) {
	t.Helper()
	if _, err := auth.NewLocal(users).Register(context.Background(), email, "", "first-password"); err != nil {
		t.Fatal(err)
	}
}

func TestChangePasswordKeepsThisDeviceAndEndsTheOthers(t *testing.T) {
	service, users := newPasswordFixture(t)
	register(t, users, "ada@example.com")
	ctx := context.Background()
	here, err := service.LoginWithPassword(ctx, "ada@example.com", "first-password", "/")
	if err != nil {
		t.Fatal(err)
	}
	elsewhere, err := service.LoginWithPassword(ctx, "ada@example.com", "first-password", "/")
	if err != nil {
		t.Fatal(err)
	}

	if err := service.ChangePassword(signedIn(t, service, here.SessionToken), "first-password", "second-password"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Authenticate(ctx, here.SessionToken); err != nil {
		t.Fatalf("the device that changed the password was signed out: %v", err)
	}
	if _, err := service.Authenticate(ctx, elsewhere.SessionToken); err == nil {
		t.Fatal("another session survived the password change")
	}
	if _, err := service.LoginWithPassword(ctx, "ada@example.com", "first-password", "/"); err == nil {
		t.Fatal("the old password still works")
	}
	if _, err := service.LoginWithPassword(ctx, "ada@example.com", "second-password", "/"); err != nil {
		t.Fatalf("the new password does not work: %v", err)
	}
}

func TestChangePasswordRefusesBadInputAndChangesNothing(t *testing.T) {
	service, users := newPasswordFixture(t)
	register(t, users, "ada@example.com")
	ctx := context.Background()
	login, err := service.LoginWithPassword(ctx, "ada@example.com", "first-password", "/")
	if err != nil {
		t.Fatal(err)
	}
	here := signedIn(t, service, login.SessionToken)

	cases := map[string][2]string{
		"wrong current password": {"not-my-password", "second-password"},
		"same password":          {"first-password", "first-password"},
		"weak new password":      {"first-password", "short"},
	}
	for name, input := range cases {
		if err := service.ChangePassword(here, input[0], input[1]); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	if _, err := service.LoginWithPassword(ctx, "ada@example.com", "first-password", "/"); err != nil {
		t.Fatalf("a refused change altered the password: %v", err)
	}
	if err := service.ChangePassword(ctx, "first-password", "second-password"); err == nil {
		t.Fatal("an anonymous request changed a password")
	}
}

func TestAccountWithoutPasswordCannotChangeOne(t *testing.T) {
	service, users := newPasswordFixture(t)
	if err := users.Create(context.Background(), domain.UserRecord{ID: "sso", Email: "sso@example.com", Name: "SSO", Roles: []string{}}); err != nil {
		t.Fatal(err)
	}
	if err := auth.NewLocal(users).ChangePassword(context.Background(), "sso", "anything", "new-password"); err == nil {
		t.Fatal("a provider-only account got a password")
	}
	_ = service
}
