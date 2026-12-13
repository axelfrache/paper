package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

// InvitationTTL is how long an invitation link works.
const InvitationTTL = 7 * 24 * time.Hour

var errInvalidInvitation = domain.NewNotFoundError("This invitation is invalid, used or expired.")

// Invitations lets administrators invite people with a link, so the person
// chooses their own password and the administrator never knows it.
type Invitations struct {
	repo        port.InvitationRepository
	users       port.UserRepository
	credentials port.CredentialProvider
	now         func() time.Time
}

func NewInvitations(repo port.InvitationRepository, users port.UserRepository, credentials port.CredentialProvider) *Invitations {
	return &Invitations{repo: repo, users: users, credentials: credentials, now: time.Now}
}

func hashInvitation(token string) string {
	digest := sha256.Sum256([]byte(token))
	return hex.EncodeToString(digest[:])
}

func randomInvitation() (id, token string, err error) {
	raw := make([]byte, 32)
	if _, err = rand.Read(raw); err != nil {
		return "", "", err
	}
	short := make([]byte, 8)
	if _, err = rand.Read(short); err != nil {
		return "", "", err
	}
	return hex.EncodeToString(short), base64.RawURLEncoding.EncodeToString(raw), nil
}

func invitationView(invitation domain.Invitation) domain.InvitationView {
	return domain.InvitationView{
		ID: invitation.ID, Email: invitation.Email, Admin: invitation.Admin,
		CreatedBy: invitation.CreatedBy, CreatedAt: invitation.CreatedAt, ExpiresAt: invitation.ExpiresAt,
	}
}

// Create makes an invitation and returns its link token, shown only this once.
func (s *Invitations) Create(ctx context.Context, input domain.InvitationInput) (domain.InvitationLink, error) {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return domain.InvitationLink{}, err
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))
	if email != "" && !strings.Contains(email, "@") {
		return domain.InvitationLink{}, domain.NewInvalidError("A valid email is required, or leave it empty.")
	}
	if email != "" {
		if _, err := s.users.GetByEmail(ctx, email); err == nil {
			return domain.InvitationLink{}, domain.NewInvalidError("An account with this email already exists.")
		} else if !isNotFoundError(err) {
			return domain.InvitationLink{}, err
		}
	}
	id, token, err := randomInvitation()
	if err != nil {
		return domain.InvitationLink{}, err
	}
	now := s.now().UTC()
	invitation := domain.Invitation{
		ID: id, TokenHash: hashInvitation(token), Email: email, Admin: input.Admin,
		CreatedBy: actor.Email, CreatedAt: now, ExpiresAt: now.Add(InvitationTTL),
	}
	if err := s.repo.Create(ctx, invitation); err != nil {
		return domain.InvitationLink{}, err
	}
	return domain.InvitationLink{Invitation: invitationView(invitation), Token: token}, nil
}

// List returns the invitations that can still be used, newest first.
func (s *Invitations) List(ctx context.Context) ([]domain.InvitationView, error) {
	if _, err := requireAdmin(ctx); err != nil {
		return nil, err
	}
	pending, err := s.repo.ListPending(ctx, s.now().UTC())
	if err != nil {
		return nil, err
	}
	views := make([]domain.InvitationView, 0, len(pending))
	for _, invitation := range pending {
		views = append(views, invitationView(invitation))
	}
	return views, nil
}

func (s *Invitations) Revoke(ctx context.Context, id string) error {
	if _, err := requireAdmin(ctx); err != nil {
		return err
	}
	return s.repo.Delete(ctx, id)
}

// Lookup tells the person opening a link whether it works and for which address.
func (s *Invitations) Lookup(ctx context.Context, token string) (domain.InvitationInfo, error) {
	invitation, found, err := s.repo.Find(ctx, hashInvitation(token), s.now().UTC())
	if err != nil {
		return domain.InvitationInfo{}, err
	}
	if !found {
		return domain.InvitationInfo{}, errInvalidInvitation
	}
	return domain.InvitationInfo{Email: invitation.Email, ExpiresAt: invitation.ExpiresAt}, nil
}

// Accept uses the invitation once and creates the account. The invitation is
// consumed first, so two people cannot share one link; if the account cannot
// be created (the address is taken, the password too short), it is released so
// the person can try again.
func (s *Invitations) Accept(ctx context.Context, token, email, name, password string) (domain.User, error) {
	invitation, used, err := s.repo.Consume(ctx, hashInvitation(token), s.now().UTC())
	if err != nil {
		return domain.User{}, err
	}
	if !used {
		return domain.User{}, errInvalidInvitation
	}
	address := invitation.Email
	if address == "" {
		address = email
	}
	user, err := s.credentials.Register(ctx, address, name, password)
	if err != nil {
		_ = s.repo.Release(ctx, invitation.ID)
		return domain.User{}, err
	}
	if invitation.Admin {
		if err := s.users.SetRoles(ctx, user.ID, []string{domain.AdminRole}); err != nil {
			return domain.User{}, err
		}
		user.Roles = []string{domain.AdminRole}
	}
	return user, nil
}
