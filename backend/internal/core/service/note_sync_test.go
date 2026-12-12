package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func syncUser(id string) context.Context {
	return domain.ContextWithUser(context.Background(), domain.User{ID: id})
}

func isConflict(err error) bool {
	var appErr *domain.AppError
	return errors.As(err, &appErr) && appErr.Kind == domain.KindConflict
}

func TestCreateNoteWithClientIDIsIdempotent(t *testing.T) {
	service := NewNote(memory.NewNoteRepository(), nil)
	ctx := syncUser("user-1")
	draft := domain.NoteDraft{ID: "client-note-0001", Title: "Offline"}

	first, err := service.CreateNote(ctx, draft)
	if err != nil {
		t.Fatal(err)
	}
	again, err := service.CreateNote(ctx, draft)
	if err != nil {
		t.Fatalf("retried creation failed: %v", err)
	}
	if first.ID != "client-note-0001" || again.ID != first.ID {
		t.Fatalf("expected the client id to be kept, got %q and %q", first.ID, again.ID)
	}
	if notes, _ := service.ListNotes(ctx); len(notes) != 1 {
		t.Fatalf("retry created a duplicate: %d notes", len(notes))
	}
}

func TestCreateNoteRejectsAnotherUsersIDAndBadIDs(t *testing.T) {
	service := NewNote(memory.NewNoteRepository(), nil)
	if _, err := service.CreateNote(syncUser("user-1"), domain.NoteDraft{ID: "client-note-0001"}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.CreateNote(syncUser("user-2"), domain.NoteDraft{ID: "client-note-0001"}); !isConflict(err) {
		t.Fatalf("expected a conflict for an id owned by someone else, got %v", err)
	}
	for _, id := range []string{"short", "has space in it", "../../etc/passwd"} {
		if _, err := service.CreateNote(syncUser("user-1"), domain.NoteDraft{ID: id}); err == nil {
			t.Fatalf("expected id %q to be rejected", id)
		}
	}
}

func TestUpdateNoteRefusesAStaleVersion(t *testing.T) {
	service := NewNote(memory.NewNoteRepository(), nil)
	ctx := syncUser("user-1")
	note, err := service.CreateNote(ctx, domain.NoteDraft{Title: "v1"})
	if err != nil {
		t.Fatal(err)
	}
	stale := note.UpdatedAt
	time.Sleep(2 * time.Millisecond)
	updated, err := service.UpdateNote(ctx, note.ID, domain.NoteDraft{Title: "v2", ExpectedUpdatedAt: &stale})
	if err != nil {
		t.Fatalf("an up-to-date version must be accepted: %v", err)
	}
	if _, err := service.UpdateNote(ctx, note.ID, domain.NoteDraft{Title: "v3", ExpectedUpdatedAt: &stale}); !isConflict(err) {
		t.Fatalf("expected a conflict for the outdated version, got %v", err)
	}
	if _, err := service.UpdateNote(ctx, note.ID, domain.NoteDraft{Title: "v4", ExpectedUpdatedAt: &updated.UpdatedAt}); err != nil {
		t.Fatalf("the latest version must be accepted: %v", err)
	}
	if _, err := service.UpdateNote(ctx, note.ID, domain.NoteDraft{Title: "v5"}); err != nil {
		t.Fatalf("an update without a version keeps working: %v", err)
	}
}
