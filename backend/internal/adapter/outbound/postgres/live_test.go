package postgres

import (
	"bytes"
	"context"
	"errors"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

func receive(t *testing.T, events <-chan port.LiveEvent) port.LiveEvent {
	t.Helper()
	select {
	case event := <-events:
		return event
	case <-time.After(5 * time.Second):
		t.Fatal("no live event received")
		return port.LiveEvent{}
	}
}

// Two stores on one database stand for two replicas behind a load balancer.
func TestLiveStoreFansOutAcrossReplicas(t *testing.T) {
	pool := accountTestPool(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	replicaA, replicaB := &LiveStore{pool: pool, subs: map[string]map[chan port.LiveEvent]struct{}{}}, &LiveStore{pool: pool, subs: map[string]map[chan port.LiveEvent]struct{}{}}
	if err := replicaA.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	go replicaA.Run(ctx)
	go replicaB.Run(ctx)
	note, err := (&NoteRepository{pool: pool}).Create(ctx, "owner", domain.NoteDraft{Title: "Live"})
	if err != nil {
		t.Fatal(err)
	}
	events, stop := replicaB.Subscribe(note.ID)
	defer stop()
	time.Sleep(300 * time.Millisecond) // let both listeners start

	if state, err := replicaA.Load(ctx, note.ID); err != nil || state.Epoch != "" {
		t.Fatalf("new note has a document: %#v %v", state, err)
	}
	if created, err := replicaA.Init(ctx, note.ID, "e1", []byte("seed"), "a"); err != nil || !created {
		t.Fatalf("init = %v %v", created, err)
	}
	if created, _ := replicaB.Init(ctx, note.ID, "e2", []byte("other"), "b"); created {
		t.Fatal("second init must lose the race")
	}
	if event := receive(t, events); event.Kind != "init" || !bytes.Equal(event.Data, []byte("seed")) {
		t.Fatalf("init event = %#v", event)
	}

	small := []byte("small update")
	big := bytes.Repeat([]byte{7}, liveInlineLimit+10)
	seq1, err := replicaA.Append(ctx, note.ID, "e1", small, "a")
	if err != nil {
		t.Fatal(err)
	}
	if event := receive(t, events); event.Kind != "update" || event.Seq != seq1 || !bytes.Equal(event.Data, small) || event.Origin != "a" {
		t.Fatalf("small update event = %#v", event)
	}
	seq2, err := replicaA.Append(ctx, note.ID, "e1", big, "a")
	if err != nil {
		t.Fatal(err)
	}
	if event := receive(t, events); event.Seq != seq2 || !bytes.Equal(event.Data, big) {
		t.Fatalf("large update was not read back: seq %d, %d bytes", event.Seq, len(event.Data))
	}
	if _, err := replicaA.Append(ctx, note.ID, "stale", small, "a"); !errors.Is(err, port.ErrLiveStale) {
		t.Fatalf("stale epoch err = %v", err)
	}
	if err := replicaA.Awareness(ctx, note.ID, []byte("cursor"), "a"); err != nil {
		t.Fatal(err)
	}
	if event := receive(t, events); event.Kind != "awareness" || string(event.Data) != "cursor" {
		t.Fatalf("awareness event = %#v", event)
	}
	posted, err := replicaA.PostMessage(ctx, domain.NoteMessage{NoteID: note.ID, AuthorID: "owner", AuthorName: "Owner", Body: "hello"})
	if err != nil || posted.ID == 0 || posted.CreatedAt.IsZero() {
		t.Fatalf("post = %#v %v", posted, err)
	}
	if event := receive(t, events); event.Kind != "message" || event.Message == nil || *event.Message != posted {
		t.Fatalf("message event = %#v", event)
	}
	if messages, err := replicaB.ListMessages(ctx, note.ID); err != nil || len(messages) != 1 || messages[0] != posted {
		t.Fatalf("messages = %#v %v", messages, err)
	}

	state, err := replicaB.Load(ctx, note.ID)
	if err != nil || state.Epoch != "e1" || len(state.Updates) != 2 || state.Seq != seq2 {
		t.Fatalf("load = epoch %q, %d updates, seq %d, %v", state.Epoch, len(state.Updates), state.Seq, err)
	}
	if err := replicaA.Compact(ctx, note.ID, "e1", seq1, []byte("merged")); err != nil {
		t.Fatal(err)
	}
	state, _ = replicaB.Load(ctx, note.ID)
	if string(state.Snapshot) != "merged" || len(state.Updates) != 1 || state.Seq != seq2 {
		t.Fatalf("after compaction = %q, %d updates, seq %d", state.Snapshot, len(state.Updates), state.Seq)
	}
	if err := replicaA.Compact(ctx, note.ID, "e1", seq1-1, []byte("older")); err != nil {
		t.Fatal(err)
	}
	if state, _ = replicaB.Load(ctx, note.ID); string(state.Snapshot) != "merged" {
		t.Fatal("an older snapshot replaced a newer one")
	}
}
