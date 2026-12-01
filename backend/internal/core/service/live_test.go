package service

import (
	"context"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type liveStoreStub struct{ writes int }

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
