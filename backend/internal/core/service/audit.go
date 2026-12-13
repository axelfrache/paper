package service

import (
	"context"
	"log"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

// Audit keeps the log of administration actions. It is best effort: when the
// log cannot be written, the action it describes still goes through and the
// failure is reported in the server log, so a log outage cannot lock
// administrators out.
type Audit struct {
	repo port.AuditRepository
	now  func() time.Time
}

func NewAudit(repo port.AuditRepository) *Audit {
	return &Audit{repo: repo, now: time.Now}
}

// Record writes one event. A nil Audit does nothing, so services work without a log.
func (a *Audit) Record(ctx context.Context, actor domain.User, action, targetID, target, detail string) {
	if a == nil {
		return
	}
	event := domain.AuditEvent{
		At: a.now().UTC(), ActorID: actor.ID, ActorEmail: actor.Email,
		Action: action, TargetID: targetID, Target: target, Detail: detail,
	}
	if err := a.repo.Record(ctx, event); err != nil {
		log.Printf("audit: could not record %s on %q: %v", action, target, err)
	}
}

func (a *Audit) List(ctx context.Context, limit int) ([]domain.AuditEvent, error) {
	if a == nil {
		return []domain.AuditEvent{}, nil
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	return a.repo.List(ctx, limit)
}
