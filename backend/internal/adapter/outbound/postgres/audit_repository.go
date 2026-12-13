package postgres

import (
	"context"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/jackc/pgx/v5/pgxpool"
)

// AuditRepository stores the log of administration actions.
type AuditRepository struct {
	pool *pgxpool.Pool
}

func NewAuditRepository(ctx context.Context, databaseURL string) (*AuditRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &AuditRepository{pool: pool}
	if err := repo.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *AuditRepository) Close() {
	r.pool.Close()
}

func (r *AuditRepository) Record(ctx context.Context, event domain.AuditEvent) error {
	_, err := r.pool.Exec(ctx, `
		insert into admin_audit (at, actor_id, actor_email, action, target_id, target, detail)
		values ($1, $2, $3, $4, $5, $6, $7)
	`, event.At, event.ActorID, event.ActorEmail, event.Action, event.TargetID, event.Target, event.Detail)
	return err
}

// List returns the latest events, newest first.
func (r *AuditRepository) List(ctx context.Context, limit int) ([]domain.AuditEvent, error) {
	rows, err := r.pool.Query(ctx, `
		select id, at, actor_id, actor_email, action, target_id, target, detail
		from admin_audit order by id desc limit $1
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := []domain.AuditEvent{}
	for rows.Next() {
		var event domain.AuditEvent
		if err := rows.Scan(&event.ID, &event.At, &event.ActorID, &event.ActorEmail, &event.Action,
			&event.TargetID, &event.Target, &event.Detail); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, rows.Err()
}

func (r *AuditRepository) migrate(ctx context.Context) error {
	_, err := r.pool.Exec(ctx, `
		create table if not exists admin_audit (
			id bigserial primary key,
			at timestamptz not null,
			actor_id text not null default '',
			actor_email text not null default '',
			action text not null,
			target_id text not null default '',
			target text not null default '',
			detail text not null default ''
		)
	`)
	return err
}
