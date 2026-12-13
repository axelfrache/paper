package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type SessionRepository struct {
	pool *pgxpool.Pool
}

func NewSessionRepository(ctx context.Context, databaseURL string) (*SessionRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &SessionRepository{pool: pool}
	if err := repo.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *SessionRepository) Close() {
	r.pool.Close()
}

func (r *SessionRepository) Save(ctx context.Context, session domain.Session) error {
	return saveSession(ctx, r.pool, session)
}

func (r *SessionRepository) SaveLocal(ctx context.Context, session domain.Session) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	var id string
	if err := tx.QueryRow(ctx, `select id from users where id=$1 for key share`, session.User.ID).Scan(&id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewUnauthorizedError("This account no longer exists.")
		}
		return err
	}
	if err := saveSession(ctx, tx, session); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func saveSession(ctx context.Context, db interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}, session domain.Session) error {
	roles, err := json.Marshal(session.User.Roles)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `
		insert into auth_sessions (
			id, user_id, email, display_name, roles, token_envelope, expires_at, created_at, updated_at
		) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		on conflict (id) do update set
			email = excluded.email,
			display_name = excluded.display_name,
			roles = excluded.roles,
			token_envelope = excluded.token_envelope,
			expires_at = excluded.expires_at,
			updated_at = excluded.updated_at
	`, session.ID, session.User.ID, session.User.Email, session.User.Name, roles, session.TokenEnvelope,
		session.ExpiresAt, session.CreatedAt, session.UpdatedAt)
	if err != nil || session.User.Email == "" {
		return err
	}
	_, err = db.Exec(ctx, `
		insert into user_directory (user_id, email, display_name) values ($1, $2, $3)
		on conflict (user_id) do update set email = excluded.email, display_name = excluded.display_name
	`, session.User.ID, session.User.Email, session.User.Name)
	return err
}

// userDirectoryTable lists users who signed in, so notes can be shared by email.
const userDirectoryTable = `create table if not exists user_directory (user_id text primary key, email text not null, display_name text not null default '')`

// Writes hold ordered session row locks until they complete. Account deletion
// waits for these requests before collecting files and removing user data.
func (r *SessionRepository) Hold(ctx context.Context, id string, write bool) (func(), error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `set local lock_timeout = '5s'`); err != nil {
		_ = tx.Rollback(context.Background())
		return nil, err
	}
	lock := "for share"
	if write {
		lock = "for update"
	}
	rows, err := tx.Query(ctx, `select id from auth_sessions where user_id=(select user_id from auth_sessions where id=$1 and expires_at>now()) order by id `+lock, id)
	found := false
	if err == nil {
		ids, collectErr := pgx.CollectRows(rows, pgx.RowTo[string])
		err = collectErr
		for _, candidate := range ids {
			if candidate == id {
				found = true
			}
		}
		if err == nil && !found {
			err = pgx.ErrNoRows
		}
	}
	if err != nil {
		_ = tx.Rollback(context.Background())
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.NewUnauthorizedError("The session is invalid or expired.")
		}
		return nil, err
	}
	return func() { _ = tx.Rollback(context.Background()) }, nil
}

func (r *SessionRepository) Update(ctx context.Context, session domain.Session) error {
	result, err := r.pool.Exec(ctx, `update auth_sessions set token_envelope=$2, updated_at=$3 where id=$1`, session.ID, session.TokenEnvelope, session.UpdatedAt)
	if err != nil {
		return err
	}
	if result.RowsAffected() == 0 {
		return domain.NewUnauthorizedError("The session is invalid or expired.")
	}
	return nil
}

func (r *SessionRepository) Get(ctx context.Context, id string) (domain.Session, error) {
	var session domain.Session
	var roles []byte
	err := r.pool.QueryRow(ctx, `
		select id, user_id, email, display_name, roles, token_envelope, expires_at, created_at, updated_at
		from auth_sessions
		where id = $1
	`, id).Scan(&session.ID, &session.User.ID, &session.User.Email, &session.User.Name, &roles,
		&session.TokenEnvelope, &session.ExpiresAt, &session.CreatedAt, &session.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Session{}, domain.NewNotFoundError("Session was not found.")
	}
	if err != nil {
		return domain.Session{}, err
	}
	if err := json.Unmarshal(roles, &session.User.Roles); err != nil {
		return domain.Session{}, err
	}
	return session, nil
}

func (r *SessionRepository) Delete(ctx context.Context, id string) error {
	_, err := r.pool.Exec(ctx, `delete from auth_sessions where id = $1`, id)
	return err
}

func (r *SessionRepository) DeleteByUser(ctx context.Context, userID string) error {
	_, err := r.pool.Exec(ctx, `delete from auth_sessions where user_id = $1`, userID)
	return err
}

func (r *SessionRepository) DeleteOthers(ctx context.Context, userID, keepID string) error {
	_, err := r.pool.Exec(ctx, `delete from auth_sessions where user_id = $1 and id <> $2`, userID, keepID)
	return err
}

func (r *SessionRepository) migrate(ctx context.Context) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	statements := []string{`
		create table if not exists auth_sessions (
			id text primary key,
			user_id text not null,
			email text not null default '',
			display_name text not null default '',
			roles jsonb not null default '[]'::jsonb,
			token_envelope text not null default '',
			expires_at timestamptz not null,
			created_at timestamptz not null,
			updated_at timestamptz not null
		)
	`, `create index if not exists auth_sessions_user_id_idx on auth_sessions (user_id)`,
		`create index if not exists auth_sessions_expires_at_idx on auth_sessions (expires_at)`,
		userDirectoryTable,
		`create index if not exists user_directory_email_idx on user_directory (lower(email))`,
		`insert into user_directory (user_id, email, display_name)
			select distinct on (user_id) user_id, email, display_name from auth_sessions
			where email <> '' order by user_id, updated_at desc
			on conflict (user_id) do nothing`,
	}
	for _, statement := range statements {
		if _, err := tx.Exec(ctx, statement); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
