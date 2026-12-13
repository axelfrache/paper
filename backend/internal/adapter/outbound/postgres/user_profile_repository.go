package postgres

import (
	"context"
	"errors"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type UserProfileRepository struct {
	pool *pgxpool.Pool
}

func NewUserProfileRepository(ctx context.Context, databaseURL string) (*UserProfileRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &UserProfileRepository{pool: pool}
	if err := repo.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *UserProfileRepository) Close() {
	r.pool.Close()
}

func (r *UserProfileRepository) Get(ctx context.Context, userID string) (domain.UserProfile, error) {
	var profile domain.UserProfile
	err := r.pool.QueryRow(ctx, `
		select user_id, display_name, avatar_key, avatar_content_type, updated_at
		from user_profiles
		where user_id = $1
	`, userID).Scan(&profile.UserID, &profile.DisplayName, &profile.AvatarKey, &profile.AvatarContentType, &profile.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.UserProfile{}, domain.NewNotFoundError("Profile was not found.")
	}
	if err != nil {
		return domain.UserProfile{}, err
	}
	return profile, nil
}

func (r *UserProfileRepository) Upsert(ctx context.Context, profile domain.UserProfile) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	// The old avatar is immutable, so delayed cleanup cannot delete its replacement.
	if _, err := tx.Exec(ctx, `insert into storage_deletions (storage_key)
 select avatar_key from user_profiles where user_id=$1 and avatar_key<>'' and avatar_key<>$2
 on conflict do nothing`, profile.UserID, profile.AvatarKey); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		insert into user_profiles (user_id, display_name, avatar_key, avatar_content_type, updated_at)
		values ($1, $2, $3, $4, $5)
		on conflict (user_id) do update set
			display_name = excluded.display_name,
			avatar_key = excluded.avatar_key,
			avatar_content_type = excluded.avatar_content_type,
			updated_at = excluded.updated_at
	`, profile.UserID, profile.DisplayName, profile.AvatarKey, profile.AvatarContentType, profile.UpdatedAt)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (r *UserProfileRepository) DeleteAccount(ctx context.Context, userID, sessionID string) ([]string, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	// Bound contention with concurrent requests; rollback keeps the account intact.
	if _, err := tx.Exec(ctx, `set local lock_timeout = '5s'`); err != nil {
		return nil, err
	}
	var hasIdentities bool
	if err := tx.QueryRow(ctx, `select to_regclass('user_identities') is not null`).Scan(&hasIdentities); err != nil {
		return nil, err
	}
	if hasIdentities {
		if _, err := tx.Exec(ctx, `delete from user_identities where user_id=$1`, userID); err != nil {
			return nil, err
		}
	}
	var hasUsers bool
	if err := tx.QueryRow(ctx, `select to_regclass('users') is not null`).Scan(&hasUsers); err != nil {
		return nil, err
	}
	// Local login holds this row while creating a session. Delete it first so a
	// login racing with account deletion cannot leave valid credentials behind.
	if hasUsers {
		if _, err := tx.Exec(ctx, `delete from users where id=$1`, userID); err != nil {
			return nil, err
		}
	}
	sessionRows, err := tx.Query(ctx, `select id from auth_sessions where user_id=$1 order by id for update`, userID)
	if err != nil {
		return nil, err
	}
	sessionIDs, err := pgx.CollectRows(sessionRows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	valid := false
	for _, id := range sessionIDs {
		if id == sessionID {
			valid = true
		}
	}
	// An empty sessionID is an administrator removing someone else's account.
	if sessionID != "" && !valid {
		return nil, domain.NewUnauthorizedError("The session is invalid or expired.")
	}
	if _, err := tx.Exec(ctx, `delete from auth_sessions where user_id=$1`, userID); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `
		select storage_key from note_images where owner_id = $1
		union all
		select avatar_key from user_profiles where user_id = $1 and avatar_key <> ''
	`, userID)
	if err != nil {
		return nil, err
	}
	keys, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}

	for _, key := range keys {
		if _, err := tx.Exec(ctx, `insert into storage_deletions (storage_key) values ($1) on conflict do nothing`, key); err != nil {
			return nil, err
		}
	}
	statements := []string{
		`delete from note_images where owner_id = $1`,
		`delete from notes where owner_id = $1`,
		`delete from note_shares where user_id = $1`,
		`delete from note_messages where author_id = $1`,
		`delete from user_directory where user_id = $1`,
		`delete from folders where owner_id = $1`,
		`delete from user_profiles where user_id = $1`,
		`delete from auth_sessions where user_id = $1`,
	}
	for _, statement := range statements {
		if _, err := tx.Exec(ctx, statement, userID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return keys, nil
}

func (r *UserProfileRepository) migrate(ctx context.Context) error {
	_, err := r.pool.Exec(ctx, `
		create table if not exists user_profiles (
			user_id text primary key,
			display_name text not null default '',
			avatar_key text not null default '',
			avatar_content_type text not null default '',
			updated_at timestamptz not null default now()
		);
  create table if not exists storage_deletions (
   storage_key text primary key, attempts integer not null default 0,
   next_attempt_at timestamptz not null default now()
  )
	`)
	return err
}
