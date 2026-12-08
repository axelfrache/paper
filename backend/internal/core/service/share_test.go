package service

import (
	"context"
	"errors"
	"testing"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func shareFixture(t *testing.T) (*Note, *memory.NoteRepository, map[string]context.Context, domain.Note) {
	t.Helper()
	repo := memory.NewNoteRepository()
	ctxs := map[string]context.Context{}
	for _, id := range []string{"owner", "editor", "viewer", "collab", "stranger"} {
		repo.AddUser(id, id+"@example.com", id)
		ctxs[id] = domain.ContextWithUser(context.Background(), domain.User{ID: id})
	}
	svc := NewNote(repo, nil)
	note, err := svc.CreateNote(ctxs["owner"], domain.NoteDraft{Title: "Plan", Favorite: true})
	if err != nil {
		t.Fatal(err)
	}
	for user, role := range map[string]domain.NoteRole{"editor": domain.NoteRoleEditor, "viewer": domain.NoteRoleViewer, "collab": domain.NoteRoleCollaborator} {
		if _, err := svc.ShareNote(ctxs["owner"], note.ID, " "+user+"@EXAMPLE.com", role); err != nil {
			t.Fatalf("share with %s: %v", user, err)
		}
		if err := svc.AnswerShareInvite(ctxs[user], note.ID, true); err != nil {
			t.Fatalf("%s accept: %v", user, err)
		}
	}
	return svc, repo, ctxs, note
}

func TestShareInvitesNeedAcceptance(t *testing.T) {
	svc, _, ctxs, note := shareFixture(t)
	if _, err := svc.ShareNote(ctxs["owner"], note.ID, "stranger@example.com", domain.NoteRoleEditor); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.GetNote(ctxs["stranger"], note.ID); !isKind(err, domain.KindNotFound) {
		t.Fatalf("pending invite opened the note: %v", err)
	}
	invites, err := svc.ListShareInvites(ctxs["stranger"])
	if err != nil || len(invites) != 1 || invites[0].NoteTitle != "Plan" || invites[0].OwnerEmail != "owner@example.com" {
		t.Fatalf("invites = %#v, %v", invites, err)
	}
	shares, _ := svc.ListShares(ctxs["owner"], note.ID)
	pending := 0
	for _, share := range shares {
		if share.Pending {
			pending++
		}
	}
	if pending != 1 {
		t.Fatalf("owner sees %d pending shares, want 1", pending)
	}
	// Changing the role of an accepted share must not reset it to pending.
	if _, err := svc.ShareNote(ctxs["owner"], note.ID, "viewer@example.com", domain.NoteRoleEditor); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.GetNote(ctxs["viewer"], note.ID); err != nil {
		t.Fatalf("role change revoked access: %v", err)
	}
	if err := svc.AnswerShareInvite(ctxs["stranger"], note.ID, false); err != nil {
		t.Fatal(err)
	}
	if invites, _ := svc.ListShareInvites(ctxs["stranger"]); len(invites) != 0 {
		t.Fatalf("declined invite still listed: %#v", invites)
	}
	if err := svc.AnswerShareInvite(ctxs["stranger"], note.ID, true); !isKind(err, domain.KindNotFound) {
		t.Fatalf("accepting a declined invite: %v", err)
	}
}

func isKind(err error, kind domain.ErrorKind) bool {
	var app *domain.AppError
	return errors.As(err, &app) && app.Kind == kind
}

func TestSharedNoteRolesControlAccess(t *testing.T) {
	svc, _, ctxs, note := shareFixture(t)

	listed, err := svc.ListNotes(ctxs["viewer"])
	if err != nil || len(listed) != 1 || listed[0].Role != domain.NoteRoleViewer || listed[0].Favorite {
		t.Fatalf("viewer list = %#v, %v", listed, err)
	}
	if _, err := svc.UpdateNote(ctxs["viewer"], note.ID, domain.NoteDraft{Title: "hacked"}); !isKind(err, domain.KindForbidden) {
		t.Fatalf("viewer update err = %v", err)
	}
	updated, err := svc.UpdateNote(ctxs["editor"], note.ID, domain.NoteDraft{Title: "Edited"})
	if err != nil || updated.Title != "Edited" || updated.Role != domain.NoteRoleEditor {
		t.Fatalf("editor update = %#v, %v", updated, err)
	}
	owned, _ := svc.GetNote(ctxs["owner"], note.ID)
	if !owned.Favorite || owned.Title != "Edited" {
		t.Fatalf("editor save must keep the owner's favorite: %#v", owned)
	}
	if _, err := svc.GetNote(ctxs["stranger"], note.ID); !isKind(err, domain.KindNotFound) {
		t.Fatalf("stranger get err = %v", err)
	}
	if err := svc.DeleteNote(ctxs["editor"], note.ID); err == nil {
		t.Fatal("only the owner may delete the note")
	}
}

func TestSharingPermissions(t *testing.T) {
	svc, _, ctxs, note := shareFixture(t)

	if _, err := svc.ShareNote(ctxs["editor"], note.ID, "stranger@example.com", domain.NoteRoleViewer); !isKind(err, domain.KindForbidden) {
		t.Fatalf("editor share err = %v", err)
	}
	if _, err := svc.ShareNote(ctxs["collab"], note.ID, "stranger@example.com", domain.NoteRoleViewer); err != nil {
		t.Fatalf("collaborator share: %v", err)
	}
	if _, err := svc.ShareNote(ctxs["owner"], note.ID, "owner@example.com", domain.NoteRoleEditor); !isKind(err, domain.KindInvalid) {
		t.Fatalf("share with owner err = %v", err)
	}
	if _, err := svc.ShareNote(ctxs["owner"], note.ID, "stranger@example.com", domain.NoteRoleOwner); !isKind(err, domain.KindInvalid) {
		t.Fatalf("grant owner err = %v", err)
	}
	if _, err := svc.ShareNote(ctxs["owner"], note.ID, "nobody@example.com", domain.NoteRoleViewer); !isKind(err, domain.KindNotFound) {
		t.Fatalf("unknown email err = %v", err)
	}
	if err := svc.UnshareNote(ctxs["editor"], note.ID, "viewer"); !isKind(err, domain.KindForbidden) {
		t.Fatalf("editor unshare other err = %v", err)
	}
	if err := svc.UnshareNote(ctxs["viewer"], note.ID, "viewer"); err != nil {
		t.Fatalf("leave note: %v", err)
	}
	if _, err := svc.GetNote(ctxs["viewer"], note.ID); err == nil {
		t.Fatal("viewer still has access after leaving")
	}
	shares, err := svc.ListShares(ctxs["editor"], note.ID)
	if err != nil || len(shares) != 4 {
		t.Fatalf("shares = %#v, %v", shares, err)
	}
}

func TestSharedNoteImages(t *testing.T) {
	_, repo, ctxs, note := shareFixture(t)
	storage := &imageStorageStub{}
	images := NewImage(repo, repo, storage)
	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52}

	if _, err := images.Upload(ctxs["viewer"], note.ID, domain.ImageUpload{Name: "a.png", Data: png}); !isKind(err, domain.KindForbidden) {
		t.Fatalf("viewer upload err = %v", err)
	}
	image, err := images.Upload(ctxs["editor"], note.ID, domain.ImageUpload{Name: "a.png", Data: png})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := images.Open(ctxs["viewer"], image.ID); err != nil {
		t.Fatalf("viewer cannot open shared image: %v", err)
	}
	if _, err := images.Open(ctxs["stranger"], image.ID); err == nil {
		t.Fatal("stranger opened a shared image")
	}
	storage.key = ""
	if err := images.Delete(ctxs["editor"], image.ID); err == nil || storage.key != "" {
		t.Fatalf("non-owner deleted the file: %v %q", err, storage.key)
	}
	if err := images.Delete(ctxs["owner"], image.ID); err != nil {
		t.Fatalf("owner delete: %v", err)
	}
}

func TestAccessListIncludesProtectedOwner(t *testing.T) {
	svc, _, ctxs, note := shareFixture(t)
	for _, user := range []string{"owner", "viewer", "editor", "collab"} {
		shares, err := svc.ListShares(ctxs[user], note.ID)
		if err != nil || len(shares) != 4 || shares[0].UserID != "owner" || shares[0].Role != domain.NoteRoleOwner || shares[0].Email != "owner@example.com" {
			t.Fatalf("%s access list = %#v, %v", user, shares, err)
		}
		if err := svc.UnshareNote(ctxs[user], note.ID, "owner"); !isKind(err, domain.KindForbidden) {
			t.Fatalf("%s removed owner: %v", user, err)
		}
	}
	if _, err := svc.ListShares(ctxs["stranger"], note.ID); !isKind(err, domain.KindNotFound) {
		t.Fatalf("stranger listed access: %v", err)
	}
	if _, err := svc.ShareNote(ctxs["owner"], note.ID, "editor@example.com", domain.NoteRoleViewer); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateNote(ctxs["editor"], note.ID, domain.NoteDraft{Title: "Denied"}); !isKind(err, domain.KindForbidden) {
		t.Fatalf("demoted editor can still edit: %v", err)
	}
}

func TestParticipantsVisibleToOwnersAndRecipients(t *testing.T) {
	svc, _, ctxs, note := shareFixture(t)
	for _, user := range []string{"owner", "viewer"} {
		notes, err := svc.ListNotes(ctxs[user])
		if err != nil || len(notes) != 1 || !notes[0].Shared || len(notes[0].Participants) != 4 || notes[0].Participants[0].UserID != "owner" {
			t.Fatalf("%s participants: %#v %v", user, notes, err)
		}
	}
	for _, user := range []string{"viewer", "editor", "collab"} {
		if err := svc.UnshareNote(ctxs["owner"], note.ID, user); err != nil {
			t.Fatal(err)
		}
	}
	private, err := svc.GetNote(ctxs["owner"], note.ID)
	if err != nil || private.Shared || len(private.Participants) != 0 {
		t.Fatalf("private note: %#v %v", private, err)
	}
}

func TestSearchUsersSuggestsRecipientsWithoutEmails(t *testing.T) {
	svc, repo, ctxs, note := shareFixture(t)
	repo.AddUser("ada", "ada@example.com", "Ada Lovelace")
	for query, want := range map[string]string{"lov": "ada", " ADA ": "ada", "str": "stranger"} {
		users, err := svc.SearchUsers(ctxs["owner"], query)
		if err != nil || len(users) != 1 || users[0].UserID != want || users[0].Email != "" {
			t.Fatalf("search %q = %#v, %v", query, users, err)
		}
	}
	for _, query := range []string{"o", "own", "example.com", "ace"} {
		if users, err := svc.SearchUsers(ctxs["owner"], query); err != nil || len(users) != 0 {
			t.Fatalf("search %q = %#v, %v", query, users, err)
		}
	}
	if _, err := svc.SearchUsers(context.Background(), "ada"); err == nil {
		t.Fatal("anonymous search succeeded")
	}
	share, err := svc.ShareNoteWithUser(ctxs["owner"], note.ID, "ada", domain.NoteRoleViewer)
	if err != nil || share.UserID != "ada" || !share.Pending {
		t.Fatalf("share by id = %#v, %v", share, err)
	}
	if _, err := svc.ShareNoteWithUser(ctxs["owner"], note.ID, "nobody", domain.NoteRoleViewer); !isKind(err, domain.KindNotFound) {
		t.Fatalf("unknown user: %v", err)
	}
	if _, err := svc.ShareNoteWithUser(ctxs["viewer"], note.ID, "ada", domain.NoteRoleViewer); !isKind(err, domain.KindForbidden) {
		t.Fatalf("viewer shared: %v", err)
	}
}
