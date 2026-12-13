package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// InvitationRepository stores the invitation links administrators create.
type InvitationRepository struct {
	pool *pgxpool.Pool
}

func NewInvitationRepository(ctx context.Context, databaseURL string) (*InvitationRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &InvitationRepository{pool: pool}
	if err := repo.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *InvitationRepository) Close() {
	r.pool.Close()
}

const invitationColumns = `id, token_hash, email, admin, created_by, created_at, expires_at`

func scanInvitation(row pgx.Row) (domain.Invitation, error) {
	var invitation domain.Invitation
	err := row.Scan(&invitation.ID, &invitation.TokenHash, &invitation.Email, &invitation.Admin,
		&invitation.CreatedBy, &invitation.CreatedAt, &invitation.ExpiresAt)
	return invitation, err
}

func (r *InvitationRepository) Create(ctx context.Context, invitation domain.Invitation) error {
	_, err := r.pool.Exec(ctx, `
		insert into invitations (`+invitationColumns+`) values ($1, $2, $3, $4, $5, $6, $7)
	`, invitation.ID, invitation.TokenHash, invitation.Email, invitation.Admin, invitation.CreatedBy,
		invitation.CreatedAt, invitation.ExpiresAt)
	return err
}

func (r *InvitationRepository) ListPending(ctx context.Context, now time.Time) ([]domain.Invitation, error) {
	rows, err := r.pool.Query(ctx, `
		select `+invitationColumns+` from invitations
		where used_at is null and expires_at > $1 order by created_at desc
	`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	pending := []domain.Invitation{}
	for rows.Next() {
		invitation, err := scanInvitation(rows)
		if err != nil {
			return nil, err
		}
		pending = append(pending, invitation)
	}
	return pending, rows.Err()
}

func (r *InvitationRepository) Find(ctx context.Context, tokenHash string, now time.Time) (domain.Invitation, bool, error) {
	invitation, err := scanInvitation(r.pool.QueryRow(ctx, `
		select `+invitationColumns+` from invitations
		where token_hash = $1 and used_at is null and expires_at > $2
	`, tokenHash, now))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Invitation{}, false, nil
	}
	return invitation, err == nil, err
}

// Consume marks the invitation used and returns it, in one statement: of two
// requests with the same link, only one gets it.
func (r *InvitationRepository) Consume(ctx context.Context, tokenHash string, now time.Time) (domain.Invitation, bool, error) {
	invitation, err := scanInvitation(r.pool.QueryRow(ctx, `
		update invitations set used_at = $2
		where token_hash = $1 and used_at is null and expires_at > $2
		returning `+invitationColumns, tokenHash, now))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Invitation{}, false, nil
	}
	return invitation, err == nil, err
}

// Release makes a consumed invitation usable again, after the account could not be created.
func (r *InvitationRepository) Release(ctx context.Context, id string) error {
	_, err := r.pool.Exec(ctx, `update invitations set used_at = null where id = $1`, id)
	return err
}

func (r *InvitationRepository) Delete(ctx context.Context, id string) error {
	command, err := r.pool.Exec(ctx, `delete from invitations where id = $1 and used_at is null`, id)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return domain.NewNotFoundError("Invitation was not found.")
	}
	return nil
}

func (r *InvitationRepository) migrate(ctx context.Context) error {
	_, err := r.pool.Exec(ctx, `
		create table if not exists invitations (
			id text primary key,
			token_hash text not null unique,
			email text not null default '',
			admin boolean not null default false,
			created_by text not null default '',
			created_at timestamptz not null,
			expires_at timestamptz not null,
			used_at timestamptz
		)
	`)
	return err
}
