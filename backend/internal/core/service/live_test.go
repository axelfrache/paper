package service

import (
	"context"
	"strings"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type liveStoreStub struct {
	writes   int
	messages []domain.NoteMessage
}

func (s *liveStoreStub) Subscribe(string) (<-chan port.LiveEvent, func()) { return nil, func() {} }
func (s *liveStoreStub) Load(context.Context, string) (port.LiveState, error) {
	return port.LiveState{}, nil
}
func (s *liveStoreStub) Init(context.Context, string, string, []byte, string) (bool, error) {
	s.writes++
	return true, nil
}
func (s *liveStoreStub) Append(context.Context, string, string, []byte, string) (int64, error) {
	s.writes++
	return 1, nil
}
func (s *liveStoreStub) Compact(context.Context, string, string, int64, []byte) error {
	s.writes++
	return nil
}
func (s *liveStoreStub) Awareness(context.Context, string, []byte, string) error { return nil }
func (s *liveStoreStub) ListMessages(context.Context, string) ([]domain.NoteMessage, error) {
	return s.messages, nil
}
func (s *liveStoreStub) PostMessage(_ context.Context, m domain.NoteMessage) (domain.NoteMessage, error) {
	s.writes++
	s.messages = append(s.messages, m)
	return m, nil
}

func TestLiveEnforcesNoteRoles(t *testing.T) {
	_, repo, ctxs, note := shareFixture(t)
	store := &liveStoreStub{}
	live := NewLive(repo, store)

	for _, user := range []string{"owner", "editor", "collab"} {
		if _, err := live.Append(ctxs[user], note.ID, "e", []byte("u"), "c"); err != nil {
			t.Fatalf("%s append: %v", user, err)
		}
	}
	if _, err := live.Load(ctxs["viewer"], note.ID); err != nil {
		t.Fatalf("viewer load: %v", err)
	}
	if err := live.Awareness(ctxs["viewer"], note.ID, []byte("cursor"), "c"); err != nil {
		t.Fatalf("viewer cursor: %v", err)
	}
	writes := store.writes
	if _, err := live.Append(ctxs["viewer"], note.ID, "e", []byte("u"), "c"); !isKind(err, domain.KindForbidden) {
		t.Fatalf("viewer append err = %v", err)
	}
	if _, err := live.Init(ctxs["viewer"], note.ID, "e", []byte("u"), "c"); !isKind(err, domain.KindForbidden) {
		t.Fatalf("viewer init err = %v", err)
	}
	if err := live.Compact(ctxs["viewer"], note.ID, "e", 1, []byte("u")); !isKind(err, domain.KindForbidden) {
		t.Fatalf("viewer compact err = %v", err)
	}
	if _, err := live.Load(ctxs["stranger"], note.ID); !isKind(err, domain.KindNotFound) {
		t.Fatalf("stranger load err = %v", err)
	}
	if err := live.Awareness(ctxs["stranger"], note.ID, []byte("x"), "c"); err == nil {
		t.Fatal("stranger broadcast a cursor")
	}
	if store.writes != writes {
		t.Fatal("a denied call reached the store")
	}
}

func TestNoteMessagesFollowNoteAccess(t *testing.T) {
	svc, repo, ctxs, note := shareFixture(t)
	store := &liveStoreStub{}
	live := NewLive(repo, store)

	// Every participant can talk, viewers included.
	for _, user := range []string{"owner", "editor", "viewer", "collab"} {
		msg, err := live.PostMessage(ctxs[user], note.ID, "  hi from "+user+"  ")
		if err != nil {
			t.Fatalf("%s post: %v", user, err)
		}
		if msg.AuthorID != user || msg.NoteID != note.ID || msg.Body != "hi from "+user {
			t.Fatalf("%s message = %#v", user, msg)
		}
		if got, err := live.Messages(ctxs[user], note.ID); err != nil || len(got) == 0 {
			t.Fatalf("%s read = %v %v", user, got, err)
		}
	}
	writes := store.writes
	if _, err := live.PostMessage(ctxs["owner"], note.ID, "   "); !isKind(err, domain.KindInvalid) {
		t.Fatalf("empty message err = %v", err)
	}
	if _, err := live.PostMessage(ctxs["owner"], note.ID, strings.Repeat("é", maxMessageLength+1)); !isKind(err, domain.KindInvalid) {
		t.Fatalf("long message err = %v", err)
	}

	// Strangers, pending invitees and removed participants neither read nor post.
	if _, err := svc.ShareNote(ctxs["owner"], note.ID, "stranger@example.com", domain.NoteRoleEditor); err != nil {
		t.Fatal(err)
	}
	if err := svc.UnshareNote(ctxs["owner"], note.ID, "editor"); err != nil {
		t.Fatal(err)
	}
	for _, user := range []string{"stranger", "editor"} {
		if _, err := live.Messages(ctxs[user], note.ID); !isKind(err, domain.KindNotFound) {
			t.Fatalf("%s read err = %v", user, err)
		}
		if _, err := live.PostMessage(ctxs[user], note.ID, "let me in"); !isKind(err, domain.KindNotFound) {
			t.Fatalf("%s post err = %v", user, err)
		}
	}
	if _, err := live.Messages(context.Background(), note.ID); err == nil {
		t.Fatal("anonymous read succeeded")
	}
	if store.writes != writes {
		t.Fatal("a denied message reached the store")
	}
}
