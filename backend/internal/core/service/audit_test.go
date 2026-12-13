package service

import (
	"context"
	"errors"
	"testing"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/auth"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type auditStub struct {
	events []domain.AuditEvent
	fail   bool
}

func (a *auditStub) Record(_ context.Context, event domain.AuditEvent) error {
	if a.fail {
		return errors.New("log unavailable")
	}
	event.ID = int64(len(a.events) + 1)
	a.events = append(a.events, event)
	return nil
}

func (a *auditStub) List(_ context.Context, limit int) ([]domain.AuditEvent, error) {
	newest := make([]domain.AuditEvent, 0, len(a.events))
	for i := len(a.events) - 1; i >= 0 && len(newest) < limit; i-- {
		newest = append(newest, a.events[i])
	}
	return newest, nil
}

func (a *auditStub) actions() []string {
	var actions []string
	for _, event := range a.events {
		actions = append(actions, event.Action)
	}
	return actions
}

func newAuditedAdmin(t *testing.T) (adminFixture, *auditStub, context.Context) {
	t.Helper()
	f := newAdminFixture(AdminConfig{RegistrationDefault: true})
	log := &auditStub{}
	f.admin.SetAudit(NewAudit(log))
	admin := f.register(t, "admin@example.com")
	ctx := asUser(admin, true)
	if err := f.users.SetRoles(context.Background(), admin.ID, []string{domain.AdminRole}); err != nil {
		t.Fatal(err)
	}
	return f, log, ctx
}

func TestEveryAdministrationActionIsLogged(t *testing.T) {
	f, log, ctx := newAuditedAdmin(t)
	created, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: "bob@example.com", Password: "provisional-1"})
	if err != nil {
		t.Fatal(err)
	}
	steps := []func() error{
		func() error { return f.admin.SetAdmin(ctx, created.ID, true) },
		func() error { return f.admin.SetAdmin(ctx, created.ID, false) },
		func() error { return f.admin.SetDisabled(ctx, created.ID, true) },
		func() error { return f.admin.SetDisabled(ctx, created.ID, false) },
		func() error { return f.admin.ResetPassword(ctx, created.ID, "another-pass-1", false) },
		func() error { _, err := f.admin.SetRegistration(ctx, false); return err },
		func() error { return f.admin.DeleteUser(ctx, created.ID) },
	}
	for _, step := range steps {
		if err := step(); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{"user.create", "user.admin.grant", "user.admin.revoke", "user.disable", "user.enable", "user.password.reset", "settings.registration", "user.delete"}
	got := log.actions()
	if len(got) != len(want) {
		t.Fatalf("logged %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("logged %v, want %v", got, want)
		}
	}
	first := log.events[0]
	if first.ActorEmail != "admin@example.com" || first.Target != "bob@example.com" || first.TargetID != created.ID {
		t.Fatalf("the first event does not say who did what to whom: %#v", first)
	}
	if last := log.events[len(log.events)-1]; last.Target != "bob@example.com" {
		t.Fatalf("a deleted account is no longer named: %#v", last)
	}
	if reg := log.events[6]; reg.Detail != "closed" {
		t.Fatalf("the sign-up change does not say what it became: %#v", reg)
	}
}

func TestRefusedActionsAreNotLogged(t *testing.T) {
	f, log, ctx := newAuditedAdmin(t)
	if err := f.admin.SetAdmin(ctx, "nobody", true); err == nil {
		t.Fatal("an unknown account was promoted")
	}
	member := f.register(t, "member@example.com")
	if err := f.admin.SetDisabled(asUser(member, false), member.ID, true); err == nil {
		t.Fatal("a member disabled an account")
	}
	if len(log.events) != 0 {
		t.Fatalf("refused actions were logged: %v", log.actions())
	}
}

func TestAnActionGoesThroughWhenTheLogCannotBeWritten(t *testing.T) {
	f, log, ctx := newAuditedAdmin(t)
	log.fail = true
	if _, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: "bob@example.com", Password: "provisional-1"}); err != nil {
		t.Fatalf("a log outage blocked an administration action: %v", err)
	}
}

func TestOnlyAdministratorsReadTheLogAndItIsNewestFirst(t *testing.T) {
	f, _, ctx := newAuditedAdmin(t)
	for _, email := range []string{"a@example.com", "b@example.com"} {
		if _, err := f.admin.CreateUser(ctx, domain.NewUserInput{Email: email, Password: "provisional-1"}); err != nil {
			t.Fatal(err)
		}
	}
	events, err := f.admin.AuditLog(ctx, 10)
	if err != nil || len(events) != 2 || events[0].Target != "b@example.com" {
		t.Fatalf("unexpected log %#v, %v", events, err)
	}
	if limited, _ := f.admin.AuditLog(ctx, 1); len(limited) != 1 {
		t.Fatalf("the limit was ignored: %d events", len(limited))
	}
	member := f.register(t, "member@example.com")
	if _, err := f.admin.AuditLog(asUser(member, false), 10); err == nil {
		t.Fatal("a member read the audit log")
	}
}

func TestProviderChangesAndTheFirstAdministratorAreLogged(t *testing.T) {
	f := newFederationFixture(t)
	log := &auditStub{}
	f.federation.SetAudit(NewAudit(log))
	view := f.addProvider(t, domain.AuthProviderInput{Name: "Keycloak"})
	if _, err := f.federation.Update(f.admin, view.ID, domain.AuthProviderInput{Name: "Keycloak", IssuerURL: "https://id.example/realms/paper", ClientID: "paper", Enabled: false}); err != nil {
		t.Fatal(err)
	}
	if err := f.federation.Delete(f.admin, view.ID); err != nil {
		t.Fatal(err)
	}
	got := log.actions()
	if len(got) != 3 || got[0] != "provider.create" || got[1] != "provider.update" || got[2] != "provider.delete" {
		t.Fatalf("unexpected provider events %v", got)
	}
	if log.events[2].Target != "Keycloak" {
		t.Fatalf("a deleted provider is no longer named: %#v", log.events[2])
	}

	users := memory.NewUserRepository()
	setup := NewSetup(users, auth.NewLocal(users), "token")
	setupLog := &auditStub{}
	setup.SetAudit(NewAudit(setupLog))
	if _, err := setup.Complete(context.Background(), "token", "owner@example.com", "Owner", "supersecret"); err != nil {
		t.Fatal(err)
	}
	if len(setupLog.events) != 1 || setupLog.events[0].Action != "setup.first-admin" || setupLog.events[0].ActorEmail != "owner@example.com" {
		t.Fatalf("unexpected setup event %#v", setupLog.events)
	}
}
