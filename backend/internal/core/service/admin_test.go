package service

import (
	"context"
	"testing"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/auth"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type settingsStub map[string]string

func (s settingsStub) Get(_ context.Context, key string) (string, bool, error) {
	value, ok := s[key]
	return value, ok, nil
}

func (s settingsStub) Set(_ context.Context, key, value string) error {
	s[key] = value
	return nil
}

type profilesStub struct {
	deleted   []string
	sessionID string
}

func (p *profilesStub) Get(context.Context, string) (domain.UserProfile, error) {
	return domain.UserProfile{}, nil
}
func (p *profilesStub) Upsert(context.Context, domain.UserProfile) error { return nil }
func (p *profilesStub) DeleteAccount(_ context.Context, userID, sessionID string) ([]string, error) {
	p.deleted = append(p.deleted, userID)
	p.sessionID = sessionID
	return nil, nil
}

type adminFixture struct {
	admin    *Admin
	local    *auth.Local
	users    *memory.UserRepository
	sessions *sessionRepositoryStub
	profiles *profilesStub
	settings settingsStub
}

func newAdminFixture(config AdminConfig) adminFixture {
	users := memory.NewUserRepository()
	local := auth.NewLocal(users)
	sessions := newSessionRepositoryStub()
	profiles := &profilesStub{}
	settings := settingsStub{}
	return adminFixture{NewAdmin(users, local, sessions, profiles, settings, config), local, users, sessions, profiles, settings}
}

func (f adminFixture) register(t *testing.T, email string) domain.User {
	t.Helper()
	user, err := f.local.Register(context.Background(), email, "", "supersecret")
	if err != nil {
		t.Fatal(err)
	}
	return user
}

func asUser(user domain.User, admin bool) context.Context {
	if admin {
		user.Roles = []string{domain.AdminRole}
	}
	return domain.ContextWithUser(context.Background(), user)
}

type directoryStub map[string][]string

func (d directoryStub) LinkedProviders(context.Context) (map[string][]string, error) {
	return d, nil
}

func TestUserListShowsHowEachAccountSignsIn(t *testing.T) {
	f := newAdminFixture(AdminConfig{})
	admin := f.register(t, "admin@example.com")
	member := f.register(t, "member@example.com")
	if err := f.admin.SetAdmin(asUser(admin, true), admin.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := f.users.Create(context.Background(), domain.UserRecord{ID: "sso-only", Email: "sso@example.com", Name: "SSO"}); err != nil {
		t.Fatal(err)
	}
	f.admin.SetDirectory(directoryStub{member.ID: {"Keycloak"}, "sso-only": {"Keycloak", "Google"}})

	listed, err := f.admin.ListUsers(asUser(admin, true))
	if err != nil {
		t.Fatal(err)
	}
	byEmail := map[string]domain.ManagedUser{}
	for _, user := range listed {
		byEmail[user.Email] = user
	}
	if got := byEmail["admin@example.com"]; !got.HasPassword || len(got.Providers) != 0 || got.Providers == nil {
		t.Fatalf("a password-only account is described wrongly: %#v", got)
	}
	if got := byEmail["member@example.com"]; !got.HasPassword || len(got.Providers) != 1 || got.Providers[0] != "Keycloak" {
		t.Fatalf("a linked account is described wrongly: %#v", got)
	}
	if got := byEmail["sso@example.com"]; got.HasPassword || len(got.Providers) != 2 {
		t.Fatalf("a provider-only account is described wrongly: %#v", got)
	}
}

func TestAdminEndpointsRequireAnAdministrator(t *testing.T) {
	f := newAdminFixture(AdminConfig{})
	member := f.register(t, "member@example.com")
	if _, err := f.admin.ListUsers(asUser(member, false)); err == nil {
		t.Fatal("a regular member listed every account")
	}
	if err := f.admin.DeleteUser(context.Background(), member.ID); err == nil {
		t.Fatal("an anonymous request deleted an account")
	}
}

func TestAdminKeepsAtLeastOneActiveAdministrator(t *testing.T) {
	f := newAdminFixture(AdminConfig{})
	first := f.register(t, "first@example.com")
	second := f.register(t, "second@example.com")
	ctx := asUser(first, true)
	if err := f.admin.SetAdmin(ctx, first.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := f.admin.SetAdmin(ctx, first.ID, false); err == nil {
		t.Fatal("the only administrator was demoted")
	}
	if err := f.admin.DeleteUser(asUser(second, true), first.ID); err == nil {
		t.Fatal("the only administrator was deleted")
	}
	if err := f.admin.SetAdmin(ctx, second.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := f.admin.SetAdmin(ctx, first.ID, false); err != nil {
		t.Fatalf("demotion should work once another administrator exists: %v", err)
	}
	if err := f.admin.SetDisabled(asUser(second, true), second.ID, true); err == nil {
		t.Fatal("an administrator disabled their own account")
	}
}

func TestDisabledAccountLosesItsSessionsAndCannotSignIn(t *testing.T) {
	f := newAdminFixture(AdminConfig{RegistrationDefault: true})
	admin := f.register(t, "admin@example.com")
	member := f.register(t, "member@example.com")
	if err := f.admin.SetAdmin(asUser(admin, true), admin.ID, true); err != nil {
		t.Fatal(err)
	}
	service, err := NewCredentialAuth("local", f.local, f.sessions, AuthConfig{Secret: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	login, err := service.LoginWithPassword(context.Background(), "member@example.com", "supersecret", "/")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.admin.SetDisabled(asUser(admin, true), member.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Authenticate(context.Background(), login.SessionToken); err == nil {
		t.Fatal("a disabled account kept its session")
	}
	if _, err := service.LoginWithPassword(context.Background(), "member@example.com", "supersecret", "/"); err == nil {
		t.Fatal("a disabled account signed in")
	}
	if err := f.admin.SetDisabled(asUser(admin, true), member.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := service.LoginWithPassword(context.Background(), "member@example.com", "supersecret", "/"); err != nil {
		t.Fatalf("an enabled account could not sign in: %v", err)
	}
}

func TestPromotionReachesAnOpenSession(t *testing.T) {
	f := newAdminFixture(AdminConfig{})
	admin := f.register(t, "admin@example.com")
	member := f.register(t, "member@example.com")
	if err := f.admin.SetAdmin(asUser(admin, true), admin.ID, true); err != nil {
		t.Fatal(err)
	}
	service, err := NewCredentialAuth("local", f.local, f.sessions, AuthConfig{Secret: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	login, err := service.LoginWithPassword(context.Background(), "member@example.com", "supersecret", "/")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.admin.SetAdmin(asUser(admin, true), member.ID, true); err != nil {
		t.Fatal(err)
	}
	current, err := service.Authenticate(context.Background(), login.SessionToken)
	if err != nil {
		t.Fatal(err)
	}
	if !current.IsAdmin() {
		t.Fatal("the promotion did not reach the open session")
	}
}

func TestResetPasswordSignsTheAccountOutEverywhere(t *testing.T) {
	f := newAdminFixture(AdminConfig{})
	admin := f.register(t, "admin@example.com")
	f.register(t, "member@example.com")
	if err := f.admin.SetAdmin(asUser(admin, true), admin.ID, true); err != nil {
		t.Fatal(err)
	}
	service, err := NewCredentialAuth("local", f.local, f.sessions, AuthConfig{Secret: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	login, err := service.LoginWithPassword(context.Background(), "member@example.com", "supersecret", "/")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.admin.ResetPassword(asUser(admin, true), login.User.ID, "short", false); err == nil {
		t.Fatal("a weak password was accepted")
	}
	if err := f.admin.ResetPassword(asUser(admin, true), login.User.ID, "another-password", false); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Authenticate(context.Background(), login.SessionToken); err == nil {
		t.Fatal("the old session survived a password reset")
	}
	if _, err := service.LoginWithPassword(context.Background(), "member@example.com", "another-password", "/"); err != nil {
		t.Fatalf("the new password does not work: %v", err)
	}
}

func TestDeleteUserRemovesTheirDataWithoutTheirSession(t *testing.T) {
	f := newAdminFixture(AdminConfig{})
	admin := f.register(t, "admin@example.com")
	member := f.register(t, "member@example.com")
	if err := f.admin.SetAdmin(asUser(admin, true), admin.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := f.admin.DeleteUser(asUser(admin, true), admin.ID); err == nil {
		t.Fatal("an administrator deleted their own account from the admin screen")
	}
	if err := f.admin.DeleteUser(asUser(admin, true), member.ID); err != nil {
		t.Fatal(err)
	}
	if len(f.profiles.deleted) != 1 || f.profiles.deleted[0] != member.ID || f.profiles.sessionID != "" {
		t.Fatalf("unexpected deletion %#v", f.profiles)
	}
}

func TestRegistrationSettingAndEnvironmentOverride(t *testing.T) {
	f := newAdminFixture(AdminConfig{RegistrationDefault: true})
	admin := f.register(t, "admin@example.com")
	ctx := asUser(admin, true)
	if !f.admin.RegistrationEnabled(ctx) {
		t.Fatal("registration should follow the default")
	}
	settings, err := f.admin.SetRegistration(ctx, false)
	if err != nil || settings.RegistrationEnabled {
		t.Fatalf("registration was not closed: %#v, %v", settings, err)
	}
	if f.admin.RegistrationEnabled(ctx) {
		t.Fatal("registration is still open")
	}

	fixed := newAdminFixture(AdminConfig{RegistrationDefault: true, RegistrationLocked: true})
	fixedAdmin := fixed.register(t, "admin@example.com")
	if _, err := fixed.admin.SetRegistration(asUser(fixedAdmin, true), false); err == nil {
		t.Fatal("the screen overrode a value fixed by the environment")
	}
}

func TestSetupNeedsTheTokenAndHappensOnce(t *testing.T) {
	users := memory.NewUserRepository()
	local := auth.NewLocal(users)
	setup := NewSetup(users, local, "secret-token")
	ctx := context.Background()
	if required, _ := setup.Required(ctx); !required {
		t.Fatal("an empty instance should need setup")
	}
	if _, err := setup.Complete(ctx, "wrong", "owner@example.com", "Owner", "supersecret"); err == nil {
		t.Fatal("setup accepted a wrong token")
	}
	user, err := setup.Complete(ctx, "secret-token", "owner@example.com", "Owner", "supersecret")
	if err != nil {
		t.Fatal(err)
	}
	if !user.IsAdmin() {
		t.Fatalf("the first account is not an administrator: %#v", user)
	}
	if _, err := setup.Complete(ctx, "secret-token", "other@example.com", "Other", "supersecret"); err == nil {
		t.Fatal("setup ran twice")
	}
	if required, _ := setup.Required(ctx); required {
		t.Fatal("setup is still required")
	}
}

func TestAdminCreatesAccountsEvenWhenSignUpIsClosed(t *testing.T) {
	f := newAdminFixture(AdminConfig{RegistrationDefault: false, RegistrationLocked: true})
	admin := f.register(t, "admin@example.com")
	ctx := asUser(admin, true)
	if f.admin.RegistrationEnabled(ctx) {
		t.Fatal("the fixture should have sign-up closed")
	}

	created, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: " New@Example.com ", Name: "New", Password: "provisional-1"})
	if err != nil {
		t.Fatal(err)
	}
	if created.Email != "new@example.com" || created.IsAdmin || created.Name != "New" {
		t.Fatalf("unexpected account %#v", created)
	}
	service, err := NewCredentialAuth("local", f.local, f.sessions, AuthConfig{Secret: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.LoginWithPassword(context.Background(), "new@example.com", "provisional-1", "/"); err != nil {
		t.Fatalf("the new account cannot sign in: %v", err)
	}

	boss, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: "boss@example.com", Password: "provisional-2", Admin: true})
	if err != nil || !boss.IsAdmin {
		t.Fatalf("the administrator flag was not applied: %#v, %v", boss, err)
	}
}

func TestCreateUserRefusesDuplicatesWeakPasswordsAndNonAdmins(t *testing.T) {
	f := newAdminFixture(AdminConfig{})
	admin := f.register(t, "admin@example.com")
	member := f.register(t, "member@example.com")
	ctx := asUser(admin, true)
	if _, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: "member@example.com", Password: "provisional-1"}); err == nil {
		t.Fatal("an existing email was accepted")
	}
	if _, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: "weak@example.com", Password: "short"}); err == nil {
		t.Fatal("a weak password was accepted")
	}
	if _, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: "not-an-email", Password: "provisional-1"}); err == nil {
		t.Fatal("an invalid email was accepted")
	}
	if _, err := f.admin.CreateUser(asUser(member, false), domain.NewUserInput{Email: "x@example.com", Password: "provisional-1"}); err == nil {
		t.Fatal("a member created an account")
	}
}
