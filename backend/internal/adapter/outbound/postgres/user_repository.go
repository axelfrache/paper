package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type UserRepository struct {
	pool *pgxpool.Pool
}

func NewUserRepository(ctx context.Context, databaseURL string) (*UserRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &UserRepository{pool: pool}
	if err := repo.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *UserRepository) Close() {
	r.pool.Close()
}

const userColumns = `id, email, display_name, roles, password_hash, disabled, claim_admin, must_change_password, created_at, updated_at`

func (r *UserRepository) Create(ctx context.Context, record domain.UserRecord) error {
	roles, err := json.Marshal(record.Roles)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `
		insert into users (id, email, display_name, roles, password_hash, disabled, created_at, updated_at)
		values ($1, $2, $3, $4, $5, $6, $7, $8)
	`, record.ID, record.Email, record.Name, roles, record.PasswordHash, record.Disabled, record.CreatedAt, record.UpdatedAt)
	return err
}

// CreateFirst inserts the record only when no user exists. The advisory lock
// serializes concurrent first-run requests, so exactly one of them wins.
func (r *UserRepository) CreateFirst(ctx context.Context, record domain.UserRecord) (bool, error) {
	roles, err := json.Marshal(record.Roles)
	if err != nil {
		return false, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext('paper-first-user'))`); err != nil {
		return false, err
	}
	command, err := tx.Exec(ctx, `
		insert into users (id, email, display_name, roles, password_hash, disabled, created_at, updated_at)
		select $1, $2, $3, $4, $5, $6, $7, $8
		where not exists (select 1 from users)
	`, record.ID, record.Email, record.Name, roles, record.PasswordHash, record.Disabled, record.CreatedAt, record.UpdatedAt)
	if err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	return command.RowsAffected() == 1, nil
}

func scanUser(row pgx.Row) (domain.UserRecord, error) {
	var record domain.UserRecord
	var roles []byte
	err := row.Scan(&record.ID, &record.Email, &record.Name, &roles, &record.PasswordHash, &record.Disabled, &record.ClaimAdmin, &record.MustChangePassword, &record.CreatedAt, &record.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.UserRecord{}, domain.NewNotFoundError("User was not found.")
	}
	if err != nil {
		return domain.UserRecord{}, err
	}
	if err := json.Unmarshal(roles, &record.Roles); err != nil {
		return domain.UserRecord{}, err
	}
	return record, nil
}

func (r *UserRepository) GetByEmail(ctx context.Context, email string) (domain.UserRecord, error) {
	return scanUser(r.pool.QueryRow(ctx, `select `+userColumns+` from users where email = $1`, email))
}

func (r *UserRepository) GetByID(ctx context.Context, id string) (domain.UserRecord, error) {
	return scanUser(r.pool.QueryRow(ctx, `select `+userColumns+` from users where id = $1`, id))
}

func (r *UserRepository) List(ctx context.Context) ([]domain.UserRecord, error) {
	rows, err := r.pool.Query(ctx, `select `+userColumns+` from users order by created_at, email`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var records []domain.UserRecord
	for rows.Next() {
		record, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, rows.Err()
}

func (r *UserRepository) Count(ctx context.Context) (int, error) {
	var count int
	err := r.pool.QueryRow(ctx, `select count(*) from users`).Scan(&count)
	return count, err
}

func (r *UserRepository) SetRoles(ctx context.Context, id string, roles []string) error {
	encoded, err := json.Marshal(roles)
	if err != nil {
		return err
	}
	return r.update(ctx, `update users set roles = $2, updated_at = now() where id = $1`, id, encoded)
}

func (r *UserRepository) SetDisabled(ctx context.Context, id string, disabled bool) error {
	return r.update(ctx, `update users set disabled = $2, updated_at = now() where id = $1`, id, disabled)
}

func (r *UserRepository) SetMustChangePassword(ctx context.Context, id string, must bool) error {
	return r.update(ctx, `update users set must_change_password = $2 where id = $1`, id, must)
}

func (r *UserRepository) SetClaimAdmin(ctx context.Context, id string, admin bool) error {
	return r.update(ctx, `update users set claim_admin = $2 where id = $1`, id, admin)
}

func (r *UserRepository) SetPasswordHash(ctx context.Context, id, hash string) error {
	return r.update(ctx, `update users set password_hash = $2, updated_at = now() where id = $1`, id, hash)
}

func (r *UserRepository) update(ctx context.Context, statement, id string, value any) error {
	command, err := r.pool.Exec(ctx, statement, id, value)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return domain.NewNotFoundError("User was not found.")
	}
	return nil
}

func (r *UserRepository) migrate(ctx context.Context) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	statements := []string{`
		create table if not exists users (
			id text primary key,
			email text not null unique,
			display_name text not null default '',
			roles jsonb not null default '[]'::jsonb,
			password_hash text not null,
			created_at timestamptz not null,
			updated_at timestamptz not null
		)
	`, `alter table users add column if not exists disabled boolean not null default false`,
		`alter table users add column if not exists claim_admin boolean not null default false`,
		`alter table users add column if not exists must_change_password boolean not null default false`}
	for _, statement := range statements {
		if _, err := tx.Exec(ctx, statement); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
