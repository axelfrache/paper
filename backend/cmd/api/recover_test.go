package main

import (
	"context"
	"errors"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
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
	if err := recoverAccess(context.Background(), recovererStub{id: "user-1"}, sessions, nil, "ada@example.com", "new-password"); err != nil {
		t.Fatal(err)
	}
	if len(sessions.ended) != 1 || sessions.ended[0] != "user-1" {
		t.Fatalf("the sessions of the recovered account were not ended: %#v", sessions.ended)
	}
}

func TestRecoverLeavesSessionsAloneWhenTheAccountIsNotFound(t *testing.T) {
	sessions := &sessionsStub{}
	err := recoverAccess(context.Background(), recovererStub{err: errors.New("not found")}, sessions, nil, "nobody@example.com", "new-password")
	if err == nil {
		t.Fatal("an unknown account was reported as recovered")
	}
	if len(sessions.ended) != 0 {
		t.Fatalf("sessions were ended for an account that was not recovered: %#v", sessions.ended)
	}
}

type recorderStub struct {
	actor  string
	action string
	target string
}

func (r *recorderStub) Record(_ context.Context, actor domain.User, action, _, target, _ string) {
	r.actor, r.action, r.target = actor.Email, action, target
}

func TestRecoverIsLoggedAsDoneFromTheCommandLine(t *testing.T) {
	recorder := &recorderStub{}
	if err := recoverAccess(context.Background(), recovererStub{id: "user-1"}, &sessionsStub{}, recorder, "ada@example.com", "new-password"); err != nil {
		t.Fatal(err)
	}
	if recorder.actor != "command line" || recorder.action != "recover" || recorder.target != "ada@example.com" {
		t.Fatalf("unexpected event %#v", recorder)
	}
}
