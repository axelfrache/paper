package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// FederationRepository stores the OIDC providers and the accounts linked to them.
type FederationRepository struct {
	pool *pgxpool.Pool
}

func NewFederationRepository(ctx context.Context, databaseURL string) (*FederationRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &FederationRepository{pool: pool}
	if err := repo.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *FederationRepository) Close() {
	r.pool.Close()
}

const providerColumns = `id, name, issuer_url, client_id, client_secret_sealed, scopes, role_claim, admin_role, auto_create, allowed_domains, enabled, created_at, updated_at`

func scanProvider(row pgx.Row) (domain.AuthProvider, error) {
	var provider domain.AuthProvider
	var scopes, domains []byte
	err := row.Scan(&provider.ID, &provider.Name, &provider.IssuerURL, &provider.ClientID, &provider.ClientSecret,
		&scopes, &provider.RoleClaim, &provider.AdminRole, &provider.AutoCreate, &domains, &provider.Enabled,
		&provider.CreatedAt, &provider.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.AuthProvider{}, domain.NewNotFoundError("Provider was not found.")
	}
	if err != nil {
		return domain.AuthProvider{}, err
	}
	if err := json.Unmarshal(scopes, &provider.Scopes); err != nil {
		return domain.AuthProvider{}, err
	}
	if err := json.Unmarshal(domains, &provider.AllowedDomains); err != nil {
		return domain.AuthProvider{}, err
	}
	return provider, nil
}

func (r *FederationRepository) List(ctx context.Context) ([]domain.AuthProvider, error) {
	rows, err := r.pool.Query(ctx, `select `+providerColumns+` from auth_providers order by created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var providers []domain.AuthProvider
	for rows.Next() {
		provider, err := scanProvider(rows)
		if err != nil {
			return nil, err
		}
		providers = append(providers, provider)
	}
	return providers, rows.Err()
}

func (r *FederationRepository) Get(ctx context.Context, id string) (domain.AuthProvider, error) {
	return scanProvider(r.pool.QueryRow(ctx, `select `+providerColumns+` from auth_providers where id = $1`, id))
}

func (r *FederationRepository) Save(ctx context.Context, provider domain.AuthProvider) error {
	scopes, err := json.Marshal(nonNil(provider.Scopes))
	if err != nil {
		return err
	}
	domains, err := json.Marshal(nonNil(provider.AllowedDomains))
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `
		insert into auth_providers (`+providerColumns+`)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		on conflict (id) do update set
			name = excluded.name, issuer_url = excluded.issuer_url, client_id = excluded.client_id,
			client_secret_sealed = excluded.client_secret_sealed, scopes = excluded.scopes,
			role_claim = excluded.role_claim, admin_role = excluded.admin_role,
			auto_create = excluded.auto_create, allowed_domains = excluded.allowed_domains,
			enabled = excluded.enabled, updated_at = excluded.updated_at
	`, provider.ID, provider.Name, provider.IssuerURL, provider.ClientID, provider.ClientSecret, scopes,
		provider.RoleClaim, provider.AdminRole, provider.AutoCreate, domains, provider.Enabled,
		provider.CreatedAt, provider.UpdatedAt)
	return err
}

func (r *FederationRepository) Delete(ctx context.Context, id string) error {
	command, err := r.pool.Exec(ctx, `delete from auth_providers where id = $1`, id)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return domain.NewNotFoundError("Provider was not found.")
	}
	return nil
}

func (r *FederationRepository) Find(ctx context.Context, providerID, subject string) (string, bool, error) {
	var userID string
	err := r.pool.QueryRow(ctx, `select user_id from user_identities where provider_id = $1 and subject = $2`, providerID, subject).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return userID, err == nil, err
}

func (r *FederationRepository) LinkedProviders(ctx context.Context) (map[string][]string, error) {
	rows, err := r.pool.Query(ctx, `
		select i.user_id, p.name
		from user_identities i join auth_providers p on p.id = i.provider_id
		order by p.name
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	linked := map[string][]string{}
	for rows.Next() {
		var userID, name string
		if err := rows.Scan(&userID, &name); err != nil {
			return nil, err
		}
		linked[userID] = append(linked[userID], name)
	}
	return linked, rows.Err()
}

func (r *FederationRepository) Link(ctx context.Context, providerID, subject, userID string) error {
	_, err := r.pool.Exec(ctx, `
		insert into user_identities (provider_id, subject, user_id) values ($1, $2, $3)
		on conflict (provider_id, subject) do nothing
	`, providerID, subject, userID)
	return err
}

func (r *FederationRepository) migrate(ctx context.Context) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	statements := []string{`
		create table if not exists auth_providers (
			id text primary key,
			name text not null,
			issuer_url text not null,
			client_id text not null,
			client_secret_sealed text not null default '',
			scopes jsonb not null default '[]'::jsonb,
			role_claim text not null default '',
			admin_role text not null default '',
			auto_create boolean not null default true,
			allowed_domains jsonb not null default '[]'::jsonb,
			enabled boolean not null default true,
			created_at timestamptz not null,
			updated_at timestamptz not null
		)
	`, `
		create table if not exists user_identities (
			provider_id text not null references auth_providers(id) on delete cascade,
			subject text not null,
			user_id text not null,
			created_at timestamptz not null default now(),
			primary key (provider_id, subject)
		)
	`, `create index if not exists user_identities_user_id_idx on user_identities (user_id)`}
	for _, statement := range statements {
		if _, err := tx.Exec(ctx, statement); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func nonNil(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}
