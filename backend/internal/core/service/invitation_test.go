package service

import (
	"context"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/auth"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type invitationRepoStub struct {
	byID map[string]domain.Invitation
	used map[string]bool
}

func newInvitationRepoStub() *invitationRepoStub {
	return &invitationRepoStub{byID: map[string]domain.Invitation{}, used: map[string]bool{}}
}

func (r *invitationRepoStub) Create(_ context.Context, invitation domain.Invitation) error {
	r.byID[invitation.ID] = invitation
	return nil
}

func (r *invitationRepoStub) usable(invitation domain.Invitation, now time.Time) bool {
	return !r.used[invitation.ID] && invitation.ExpiresAt.After(now)
}

func (r *invitationRepoStub) ListPending(_ context.Context, now time.Time) ([]domain.Invitation, error) {
	var pending []domain.Invitation
	for _, invitation := range r.byID {
		if r.usable(invitation, now) {
			pending = append(pending, invitation)
		}
	}
	return pending, nil
}

func (r *invitationRepoStub) Find(_ context.Context, tokenHash string, now time.Time) (domain.Invitation, bool, error) {
	for _, invitation := range r.byID {
		if invitation.TokenHash == tokenHash && r.usable(invitation, now) {
			return invitation, true, nil
		}
	}
	return domain.Invitation{}, false, nil
}

func (r *invitationRepoStub) Consume(ctx context.Context, tokenHash string, now time.Time) (domain.Invitation, bool, error) {
	invitation, found, _ := r.Find(ctx, tokenHash, now)
	if found {
		r.used[invitation.ID] = true
	}
	return invitation, found, nil
}

func (r *invitationRepoStub) Release(_ context.Context, id string) error {
	delete(r.used, id)
	return nil
}

func (r *invitationRepoStub) Delete(_ context.Context, id string) error {
	if _, ok := r.byID[id]; !ok || r.used[id] {
		return domain.NewNotFoundError("Invitation was not found.")
	}
	delete(r.byID, id)
	return nil
}

type invitationFixture struct {
	invitations *Invitations
	repo        *invitationRepoStub
	users       *memory.UserRepository
	admin       context.Context
}

func newInvitationFixture(t *testing.T) invitationFixture {
	t.Helper()
	users := memory.NewUserRepository()
	repo := newInvitationRepoStub()
	return invitationFixture{
		invitations: NewInvitations(repo, users, auth.NewLocal(users)),
		repo:        repo,
		users:       users,
		admin:       asUser(domain.User{ID: "root", Email: "root@example.com"}, true),
	}
}

func TestInvitedPersonChoosesTheirOwnPasswordAndTheLinkWorksOnce(t *testing.T) {
	f := newInvitationFixture(t)
	link, err := f.invitations.Create(f.admin, domain.InvitationInput{})
	if err != nil {
		t.Fatal(err)
	}
	if link.Token == "" || link.Invitation.CreatedBy != "root@example.com" {
		t.Fatalf("unexpected link %#v", link)
	}
	if stored := f.repo.byID[link.Invitation.ID].TokenHash; stored == link.Token || stored == "" {
		t.Fatalf("the secret is stored as it is: %q", stored)
	}
	info, err := f.invitations.Lookup(context.Background(), link.Token)
	if err != nil || info.Email != "" {
		t.Fatalf("unexpected info %#v, %v", info, err)
	}

	user, err := f.invitations.Accept(context.Background(), link.Token, "Ada@Example.com", "Ada", "my-own-password")
	if err != nil {
		t.Fatal(err)
	}
	if user.Email != "ada@example.com" || user.IsAdmin() {
		t.Fatalf("unexpected account %#v", user)
	}
	if _, err := auth.NewLocal(f.users).Authenticate(context.Background(), "ada@example.com", "my-own-password"); err != nil {
		t.Fatalf("the person cannot sign in with the password they chose: %v", err)
	}
	if _, err := f.invitations.Accept(context.Background(), link.Token, "other@example.com", "Other", "another-password"); err == nil {
		t.Fatal("the link worked twice")
	}
	if _, err := f.invitations.Lookup(context.Background(), link.Token); err == nil {
		t.Fatal("a used link still looks valid")
	}
}

func TestInvitationForAnAddressOnlyCreatesThatAccount(t *testing.T) {
	f := newInvitationFixture(t)
	link, err := f.invitations.Create(f.admin, domain.InvitationInput{Email: " Bob@Example.com ", Admin: true})
	if err != nil {
		t.Fatal(err)
	}
	info, _ := f.invitations.Lookup(context.Background(), link.Token)
	if info.Email != "bob@example.com" {
		t.Fatalf("the address was not kept: %#v", info)
	}
	user, err := f.invitations.Accept(context.Background(), link.Token, "someone-else@example.com", "Bob", "my-own-password")
	if err != nil {
		t.Fatal(err)
	}
	if user.Email != "bob@example.com" || !user.IsAdmin() {
		t.Fatalf("the invitation did not decide the address and the role: %#v", user)
	}
}

func TestFailedAcceptanceLeavesTheLinkUsable(t *testing.T) {
	f := newInvitationFixture(t)
	link, err := f.invitations.Create(f.admin, domain.InvitationInput{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.invitations.Accept(context.Background(), link.Token, "ada@example.com", "Ada", "short"); err == nil {
		t.Fatal("a weak password was accepted")
	}
	if _, err := f.invitations.Accept(context.Background(), link.Token, "ada@example.com", "Ada", "long-enough-password"); err != nil {
		t.Fatalf("the link was lost after a failed attempt: %v", err)
	}
}

func TestInvitationsExpireAndCanBeRevoked(t *testing.T) {
	f := newInvitationFixture(t)
	link, _ := f.invitations.Create(f.admin, domain.InvitationInput{})
	revoked, _ := f.invitations.Create(f.admin, domain.InvitationInput{})
	if err := f.invitations.Revoke(f.admin, revoked.Invitation.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.invitations.Lookup(context.Background(), revoked.Token); err == nil {
		t.Fatal("a revoked link still works")
	}
	pending, err := f.invitations.List(f.admin)
	if err != nil || len(pending) != 1 || pending[0].ID != link.Invitation.ID {
		t.Fatalf("unexpected pending list %#v, %v", pending, err)
	}

	f.invitations.now = func() time.Time { return time.Now().Add(InvitationTTL + time.Minute) }
	if _, err := f.invitations.Lookup(context.Background(), link.Token); err == nil {
		t.Fatal("an expired link still works")
	}
	if _, err := f.invitations.Accept(context.Background(), link.Token, "ada@example.com", "Ada", "long-enough-password"); err == nil {
		t.Fatal("an expired link created an account")
	}
}

func TestOnlyAdministratorsInviteAndNobodyInvitesAnExistingAccount(t *testing.T) {
	f := newInvitationFixture(t)
	member := asUser(domain.User{ID: "m"}, false)
	if _, err := f.invitations.Create(member, domain.InvitationInput{}); err == nil {
		t.Fatal("a member created an invitation")
	}
	if _, err := f.invitations.List(member); err == nil {
		t.Fatal("a member listed invitations")
	}
	if err := f.invitations.Revoke(member, "any"); err == nil {
		t.Fatal("a member revoked an invitation")
	}
	if _, err := auth.NewLocal(f.users).Register(context.Background(), "taken@example.com", "", "first-password"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.invitations.Create(f.admin, domain.InvitationInput{Email: "taken@example.com"}); err == nil {
		t.Fatal("an invitation was made for an address that already has an account")
	}
	if _, err := f.invitations.Create(f.admin, domain.InvitationInput{Email: "not-an-address"}); err == nil {
		t.Fatal("an invalid address was accepted")
	}
}
