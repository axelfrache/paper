package main

import (
	"context"
	"errors"
	"testing"
)

type recovererStub struct {
	id  string
	err error
}

func (r recovererStub) Recover(context.Context, string, string) (string, error) { return r.id, r.err }

type sessionsStub struct{ ended []string }

func (s *sessionsStub) DeleteByUser(_ context.Context, userID string) error {
	s.ended = append(s.ended, userID)
	return nil
}

func TestRecoverEndsTheSessionsOfTheRecoveredAccount(t *testing.T) {
	sessions := &sessionsStub{}
	if err := recoverAccess(context.Background(), recovererStub{id: "user-1"}, sessions, "ada@example.com", "new-password"); err != nil {
		t.Fatal(err)
	}
	if len(sessions.ended) != 1 || sessions.ended[0] != "user-1" {
		t.Fatalf("the sessions of the recovered account were not ended: %#v", sessions.ended)
	}
}

func TestRecoverLeavesSessionsAloneWhenTheAccountIsNotFound(t *testing.T) {
	sessions := &sessionsStub{}
	err := recoverAccess(context.Background(), recovererStub{err: errors.New("not found")}, sessions, "nobody@example.com", "new-password")
	if err == nil {
		t.Fatal("an unknown account was reported as recovered")
	}
	if len(sessions.ended) != 0 {
		t.Fatalf("sessions were ended for an account that was not recovered: %#v", sessions.ended)
	}
}
