package service

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

// Live checks note access for realtime editing; every call re-reads the
// user's role so a revoked share stops working at once.
type Live struct {
	notes port.NoteRepository
	store port.LiveStore
}

func NewLive(notes port.NoteRepository, store port.LiveStore) *Live {
	return &Live{notes: notes, store: store}
}

func (s *Live) Open(ctx context.Context, noteID string) (domain.Note, error) {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return domain.Note{}, err
	}
	return s.notes.GetByID(ctx, user.ID, noteID)
}

func (s *Live) editable(ctx context.Context, noteID string) error {
	note, err := s.Open(ctx, noteID)
	if err != nil {
		return err
	}
	if !note.Role.CanEdit() {
		return domain.NewForbiddenError("You can only view this note.")
	}
	return nil
}

func (s *Live) Subscribe(noteID string) (<-chan port.LiveEvent, func()) {
	return s.store.Subscribe(noteID)
}

func (s *Live) Load(ctx context.Context, noteID string) (port.LiveState, error) {
	if _, err := s.Open(ctx, noteID); err != nil {
		return port.LiveState{}, err
	}
	return s.store.Load(ctx, noteID)
}

func (s *Live) Init(ctx context.Context, noteID, epoch string, state []byte, origin string) (bool, error) {
	if err := s.editable(ctx, noteID); err != nil {
		return false, err
	}
	if epoch == "" || len(epoch) > 64 {
		return false, domain.NewInvalidError("A document id is required.")
	}
	return s.store.Init(ctx, noteID, epoch, state, origin)
}

func (s *Live) Append(ctx context.Context, noteID, epoch string, update []byte, origin string) (int64, error) {
	if err := s.editable(ctx, noteID); err != nil {
		return 0, err
	}
	return s.store.Append(ctx, noteID, epoch, update, origin)
}

func (s *Live) Compact(ctx context.Context, noteID, epoch string, seq int64, snapshot []byte) error {
	if err := s.editable(ctx, noteID); err != nil {
		return err
	}
	return s.store.Compact(ctx, noteID, epoch, seq, snapshot)
}

func (s *Live) Awareness(ctx context.Context, noteID string, data []byte, origin string) error {
	if _, err := s.Open(ctx, noteID); err != nil {
		return err
	}
	return s.store.Awareness(ctx, noteID, data, origin)
}

// maxMessageLength caps a discussion message, in characters.
const maxMessageLength = 2000

// Messages lists the discussion of a note; anyone who can open the note can read it.
func (s *Live) Messages(ctx context.Context, noteID string) ([]domain.NoteMessage, error) {
	if _, err := s.Open(ctx, noteID); err != nil {
		return nil, err
	}
	return s.store.ListMessages(ctx, noteID)
}

// PostMessage adds to the discussion; viewers may post too, since talking is not editing.
func (s *Live) PostMessage(ctx context.Context, noteID, body string) (domain.NoteMessage, error) {
	if _, err := s.Open(ctx, noteID); err != nil {
		return domain.NoteMessage{}, err
	}
	body = strings.TrimSpace(body)
	if body == "" {
		return domain.NoteMessage{}, domain.NewInvalidError("A message cannot be empty.")
	}
	if utf8.RuneCountInString(body) > maxMessageLength {
		return domain.NoteMessage{}, domain.NewInvalidError("A message can hold at most 2000 characters.")
	}
	user, _ := domain.UserFromContext(ctx)
	name := user.Name
	if name == "" {
		name = user.Email
	}
	return s.store.PostMessage(ctx, domain.NoteMessage{NoteID: noteID, AuthorID: user.ID, AuthorName: name, Body: body})
}
