package postgres

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SettingsRepository keeps the instance settings edited from the admin screens.
type SettingsRepository struct {
	pool *pgxpool.Pool
}

func NewSettingsRepository(ctx context.Context, databaseURL string) (*SettingsRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &SettingsRepository{pool: pool}
	if err := repo.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *SettingsRepository) Close() {
	r.pool.Close()
}

func (r *SettingsRepository) Get(ctx context.Context, key string) (string, bool, error) {
	var value string
	err := r.pool.QueryRow(ctx, `select value from instance_settings where key = $1`, key).Scan(&value)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return value, err == nil, err
}

func (r *SettingsRepository) Set(ctx context.Context, key, value string) error {
	_, err := r.pool.Exec(ctx, `
		insert into instance_settings (key, value) values ($1, $2)
		on conflict (key) do update set value = excluded.value
	`, key, value)
	return err
}

func (r *SettingsRepository) migrate(ctx context.Context) error {
	_, err := r.pool.Exec(ctx, `create table if not exists instance_settings (key text primary key, value text not null)`)
	return err
}
