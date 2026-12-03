package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func TestNoteSharingQueries(t *testing.T) {
	pool := accountTestPool(t)
	ctx := context.Background()
	notes := &NoteRepository{pool: pool}
	sessions := &SessionRepository{pool: pool}
	for _, id := range []string{"owner", "editor", "viewer"} {
		err := sessions.Save(ctx, domain.Session{ID: "s-" + id, User: domain.User{ID: id, Email: id + "@Example.com", Name: id},
			ExpiresAt: time.Now().Add(time.Hour), CreatedAt: time.Now(), UpdatedAt: time.Now()})
		if err != nil {
			t.Fatal(err)
		}
	}
	note, err := notes.Create(ctx, "owner", domain.NoteDraft{Title: "Plan", Favorite: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `insert into note_images (id,note_id,owner_id,storage_key,created_at) values ('img',$1,'owner','images/img',now())`, note.ID); err != nil {
		t.Fatal(err)
	}
	for user, role := range map[string]domain.NoteRole{"editor": domain.NoteRoleEditor, "viewer": domain.NoteRoleViewer} {
		found, err := notes.FindUserByEmail(ctx, user+"@example.COM")
		if err != nil || found.UserID != user {
			t.Fatalf("find %s = %#v, %v", user, found, err)
		}
		found.Role = role
		if err := notes.SaveShare(ctx, note.ID, found); err != nil {
			t.Fatal(err)
		}
	}

	if found, err := notes.FindUserByID(ctx, "editor"); err != nil || found.Email != "editor@Example.com" {
		t.Fatalf("find by id = %#v, %v", found, err)
	}
	suggested, err := notes.SearchUsers(ctx, "owner", "e_", 8)
	if err != nil || len(suggested) != 0 {
		t.Fatalf("wildcards must be literal: %#v, %v", suggested, err)
	}
	suggested, err = notes.SearchUsers(ctx, "owner", "EDI", 8)
	if err != nil || len(suggested) != 1 || suggested[0].UserID != "editor" || suggested[0].Email != "" {
		t.Fatalf("search = %#v, %v", suggested, err)
	}
	if suggested, err = notes.SearchUsers(ctx, "owner", "own", 8); err != nil || len(suggested) != 0 {
		t.Fatalf("search returned the searcher: %#v, %v", suggested, err)
	}

	pending, err := notes.FindUserByEmail(ctx, "owner@example.com")
	if err != nil {
		t.Fatal(err)
	}
	other, err := notes.Create(ctx, "viewer", domain.NoteDraft{Title: "Draft"})
	if err != nil {
		t.Fatal(err)
	}
	pending.Role, pending.Pending = domain.NoteRoleEditor, true
	if err := notes.SaveShare(ctx, other.ID, pending); err != nil {
		t.Fatal(err)
	}
	if _, err := notes.GetByID(ctx, "owner", other.ID); err == nil {
		t.Fatal("pending share opened the note")
	}
	invites, err := notes.ListInvites(ctx, "owner")
	if err != nil || len(invites) != 1 || invites[0].NoteTitle != "Draft" || invites[0].OwnerEmail != "viewer@Example.com" {
		t.Fatalf("invites = %#v, %v", invites, err)
	}
	if err := notes.AcceptShare(ctx, other.ID, "owner"); err != nil {
		t.Fatal(err)
	}
	if _, err := notes.GetByID(ctx, "owner", other.ID); err != nil {
		t.Fatalf("accepted share: %v", err)
	}
	if err := notes.DeleteShare(ctx, other.ID, "owner"); err != nil {
		t.Fatal(err)
	}
	if err := notes.Delete(ctx, "viewer", other.ID); err != nil {
		t.Fatal(err)
	}

	listed, err := notes.List(ctx, "viewer")
	if err != nil || len(listed) != 1 || listed[0].Role != domain.NoteRoleViewer || listed[0].Favorite || listed[0].OwnerID != "owner" || !listed[0].Shared || len(listed[0].Participants) != 3 || listed[0].Participants[0].UserID != "owner" {
		t.Fatalf("viewer list = %#v, %v", listed, err)
	}
	if _, err := notes.Update(ctx, "viewer", note.ID, domain.NoteDraft{Title: "x"}); err == nil {
		t.Fatal("viewer updated the note")
	}
	updated, err := notes.Update(ctx, "editor", note.ID, domain.NoteDraft{Title: "Edited"})
	if err != nil || updated.Title != "Edited" || updated.Role != domain.NoteRoleEditor {
		t.Fatalf("editor update = %#v, %v", updated, err)
	}
	owned, err := notes.GetByID(ctx, "owner", note.ID)
	if err != nil || !owned.Favorite || owned.Role != domain.NoteRoleOwner || !owned.Shared || len(owned.Participants) != 3 {
		t.Fatalf("owner view = %#v, %v", owned, err)
	}
	if _, err := notes.GetImage(ctx, "viewer", "img"); err != nil {
		t.Fatalf("viewer image: %v", err)
	}
	if _, err := notes.GetImage(ctx, "stranger", "img"); err == nil {
		t.Fatal("stranger read the image")
	}
	shares, err := notes.ListShares(ctx, note.ID)
	if err != nil || len(shares) != 3 || shares[0].Email == "" || shares[0].Role != domain.NoteRoleOwner {
		t.Fatalf("shares = %#v, %v", shares, err)
	}
	if err := notes.DeleteShare(ctx, note.ID, "viewer"); err != nil {
		t.Fatal(err)
	}
	if _, err := notes.GetByID(ctx, "viewer", note.ID); err == nil {
		t.Fatal("revoked viewer still reads the note")
	}
	if err := notes.Delete(ctx, "owner", note.ID); err != nil {
		t.Fatal(err)
	}
	if listed, _ := notes.List(ctx, "editor"); len(listed) != 0 {
		t.Fatalf("deleted note still shared: %#v", listed)
	}
	if _, err := notes.FindUserByEmail(ctx, "nobody@example.com"); err == nil {
		t.Fatal("unknown email resolved")
	}
}
