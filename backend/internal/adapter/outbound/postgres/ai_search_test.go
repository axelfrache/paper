package postgres

import (
	"context"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func TestAISearchRespectsFrenchStemmingAndSharing(t *testing.T) {
	pool := accountTestPool(t)
	ctx := context.Background()
	repo := &NoteRepository{pool: pool}
	owned, err := repo.Create(ctx, "reader", domain.NoteDraft{Title: "Synchronisations", Content: "Les applications fonctionnent hors ligne."})
	if err != nil {
		t.Fatal(err)
	}
	shared, err := repo.Create(ctx, "owner", domain.NoteDraft{Title: "Synchronisation", Content: "Partagée"})
	if err != nil {
		t.Fatal(err)
	}
	pending, err := repo.Create(ctx, "owner", domain.NoteDraft{Title: "Synchronisation", Content: "Invitation"})
	if err != nil {
		t.Fatal(err)
	}
	private, err := repo.Create(ctx, "owner", domain.NoteDraft{Title: "Synchronisation", Content: "Privée"})
	if err != nil {
		t.Fatal(err)
	}
	for _, grant := range []struct {
		id      string
		pending bool
	}{{shared.ID, false}, {pending.ID, true}} {
		if err := repo.SaveShare(ctx, grant.id, domain.NoteShare{UserID: "reader", Role: domain.NoteRoleViewer, Pending: grant.pending}); err != nil {
			t.Fatal(err)
		}
	}
	notes, err := repo.SearchAI(ctx, "reader", "synchronisation", 8)
	if err != nil || len(notes) != 2 {
		t.Fatalf("search: %#v %v", notes, err)
	}
	found := map[string]bool{}
	for _, note := range notes {
		found[note.ID] = true
	}
	if !found[owned.ID] || !found[shared.ID] || found[pending.ID] || found[private.ID] {
		t.Fatal("invalid search permissions")
	}
	if err := repo.DeleteShare(ctx, shared.ID, "reader"); err != nil {
		t.Fatal(err)
	}
	notes, err = repo.SearchAI(ctx, "reader", "synchronisation", 8)
	if err != nil || len(notes) != 1 || notes[0].ID != owned.ID {
		t.Fatalf("revocation ignored: %#v %v", notes, err)
	}
}
