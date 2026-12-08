package service

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func (s *Note) ListShares(ctx context.Context, noteID string) ([]domain.NoteShare, error) {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := s.repo.GetByID(ctx, user.ID, noteID); err != nil {
		return nil, err
	}
	return s.repo.ListShares(ctx, noteID)
}

// userSearchLimit keeps suggestions short and makes directory scraping slow.
const userSearchLimit = 8

// SearchUsers suggests people to share with by display name; emails are never matched or returned.
func (s *Note) SearchUsers(ctx context.Context, query string) ([]domain.NoteShare, error) {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return nil, err
	}
	query = strings.TrimSpace(query)
	if utf8.RuneCountInString(query) < 2 {
		return []domain.NoteShare{}, nil
	}
	return s.repo.SearchUsers(ctx, user.ID, query, userSearchLimit)
}

func (s *Note) ShareNote(ctx context.Context, noteID, email string, role domain.NoteRole) (domain.NoteShare, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	if email == "" {
		return domain.NoteShare{}, domain.NewInvalidError("An email is required.")
	}
	return s.share(ctx, noteID, role, func() (domain.NoteShare, error) { return s.repo.FindUserByEmail(ctx, email) })
}

// ShareNoteWithUser shares with a user picked from SearchUsers, whose email the sharer may not know.
func (s *Note) ShareNoteWithUser(ctx context.Context, noteID, userID string, role domain.NoteRole) (domain.NoteShare, error) {
	return s.share(ctx, noteID, role, func() (domain.NoteShare, error) { return s.repo.FindUserByID(ctx, userID) })
}

func (s *Note) share(ctx context.Context, noteID string, role domain.NoteRole, find func() (domain.NoteShare, error)) (domain.NoteShare, error) {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return domain.NoteShare{}, err
	}
	if !role.Grantable() {
		return domain.NoteShare{}, domain.NewInvalidError("Choose viewer, editor or collaborator.")
	}
	note, err := s.repo.GetByID(ctx, user.ID, noteID)
	if err != nil {
		return domain.NoteShare{}, err
	}
	if !note.Role.CanShare() {
		return domain.NoteShare{}, domain.NewForbiddenError("You cannot share this note.")
	}
	target, err := find()
	if err != nil {
		return domain.NoteShare{}, err
	}
	if target.UserID == note.OwnerID {
		return domain.NoteShare{}, domain.NewInvalidError("The owner already has access to this note.")
	}
	existing, err := s.repo.ListShares(ctx, noteID)
	if err != nil {
		return domain.NoteShare{}, err
	}
	// A new share waits for the invitee; changing the role of an existing one keeps its state.
	target.Role, target.Pending = role, true
	for _, share := range existing {
		if share.UserID == target.UserID {
			target.Pending = share.Pending
		}
	}
	if err := s.repo.SaveShare(ctx, noteID, target); err != nil {
		return domain.NoteShare{}, err
	}
	return target, nil
}

// UnshareNote revokes access; anyone with access may also remove themselves.
func (s *Note) UnshareNote(ctx context.Context, noteID, userID string) error {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return err
	}
	note, err := s.repo.GetByID(ctx, user.ID, noteID)
	if err != nil {
		return err
	}
	if userID == note.OwnerID {
		return domain.NewForbiddenError("The owner cannot be removed from the note.")
	}
	if userID != user.ID && !note.Role.CanShare() {
		return domain.NewForbiddenError("You cannot change who can access this note.")
	}
	return s.repo.DeleteShare(ctx, noteID, userID)
}

func (s *Note) ListShareInvites(ctx context.Context) ([]domain.ShareInvite, error) {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return nil, err
	}
	return s.repo.ListInvites(ctx, user.ID)
}

// AnswerShareInvite accepts a pending share or declines it, which removes it.
func (s *Note) AnswerShareInvite(ctx context.Context, noteID string, accept bool) error {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return err
	}
	if accept {
		return s.repo.AcceptShare(ctx, noteID, user.ID)
	}
	return s.repo.DeleteShare(ctx, noteID, user.ID)
}
