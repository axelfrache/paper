package postgres

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type NoteRepository struct {
	pool *pgxpool.Pool
}

func NewNoteRepository(ctx context.Context, databaseURL, legacyOwnerID string) (*NoteRepository, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	repo := &NoteRepository{pool: pool}
	if err := repo.migrate(ctx, legacyOwnerID); err != nil {
		pool.Close()
		return nil, err
	}
	return repo, nil
}

func (r *NoteRepository) Close() {
	r.pool.Close()
}

func (r *NoteRepository) Create(ctx context.Context, ownerID string, draft domain.NoteDraft) (domain.Note, error) {
	now := time.Now().UTC().Truncate(time.Microsecond)
	id := draft.ID
	if id == "" {
		id = newNoteID()
	}
	note := domain.Note{
		ID:        id,
		FolderID:  draft.FolderID,
		OwnerID:   ownerID,
		Title:     draft.Title,
		Content:   draft.Content,
		Tags:      cloneTags(draft.Tags),
		Favorite:  draft.Favorite,
		Role:      domain.NoteRoleOwner,
		CreatedAt: now,
		UpdatedAt: now,
	}
	tags, err := json.Marshal(note.Tags)
	if err != nil {
		return domain.Note{}, err
	}
	command, err := r.pool.Exec(ctx, `
 insert into notes (id, owner_id, title, content, tags, favorite, created_at, updated_at, folder_id)
 select $1, $2, $3, $4, $5, $6, $7, $8, $9
 where $9::text is null or exists (select 1 from folders where id = $9 and owner_id = $2)
 on conflict (id) do nothing
 `, note.ID, note.OwnerID, note.Title, note.Content, tags, note.Favorite, note.CreatedAt, note.UpdatedAt, note.FolderID)
	if err != nil {
		return domain.Note{}, err
	}
	if command.RowsAffected() == 0 {
		var existingOwner string
		switch err := r.pool.QueryRow(ctx, `select owner_id from notes where id = $1`, note.ID).Scan(&existingOwner); {
		case errors.Is(err, pgx.ErrNoRows):
			return domain.Note{}, domain.NewNotFoundError("Folder was not found.")
		case err != nil:
			return domain.Note{}, err
		case existingOwner == ownerID:
			// A retried creation: hand back the note that already exists.
			return r.GetByID(ctx, ownerID, note.ID)
		default:
			return domain.Note{}, domain.NewConflictError("A note with this id already exists.")
		}
	}
	return cloneNote(note), nil
}

func (r *NoteRepository) Update(ctx context.Context, ownerID, id string, draft domain.NoteDraft) (domain.Note, error) {
	now := time.Now().UTC().Truncate(time.Microsecond)
	tags, err := json.Marshal(draft.Tags)
	if err != nil {
		return domain.Note{}, err
	}
	command, err := r.pool.Exec(ctx, `
		update notes n
		set title = $2, content = $3, tags = $4, updated_at = $6,
			favorite = case when n.owner_id = $7 then $5 else n.favorite end
		where n.id = $1 and n.deleted_at is null and (n.owner_id = $7 or exists (
			select 1 from note_shares s where s.note_id = n.id and s.user_id = $7 and s.accepted and s.role in ('editor', 'collaborator')))
			and ($8::timestamptz is null or n.updated_at = $8)
	`, id, draft.Title, draft.Content, tags, draft.Favorite, now, ownerID, draft.ExpectedUpdatedAt)
	if err != nil {
		return domain.Note{}, err
	}
	if command.RowsAffected() == 0 {
		if draft.ExpectedUpdatedAt != nil {
			if _, err := r.GetByID(ctx, ownerID, id); err == nil {
				return domain.Note{}, domain.NewConflictError("This note was changed elsewhere.")
			}
		}
		return domain.Note{}, domain.NewNotFoundError("Note %q was not found.", id)
	}
	return r.GetByID(ctx, ownerID, id)
}

// noteColumns hides the owner's folder and favorite from people the note is shared with.
const noteColumns = `n.id, n.title, n.content, n.tags, (n.favorite and n.owner_id = $1), n.created_at, n.updated_at,
	case when n.owner_id = $1 then n.folder_id end, n.owner_id, coalesce(s.role, 'owner'),
	exists (select 1 from note_shares x where x.note_id = n.id),
	coalesce((select json_agg(json_build_object('UserID', a.user_id, 'Name', coalesce(nullif(p.display_name, ''), d.display_name, ''),
		'Email', coalesce(d.email, ''), 'Role', a.role, 'HasAvatar', coalesce(p.avatar_key <> '', false), 'Pending', a.pending) order by a.position, a.user_id)
		from (select n.owner_id as user_id, 'owner' as role, false as pending, 0 as position
			union all select x.user_id, x.role, not x.accepted, 1 from note_shares x where x.note_id = n.id) a
		left join user_directory d on d.user_id = a.user_id
		left join user_profiles p on p.user_id = a.user_id
		where exists (select 1 from note_shares x where x.note_id = n.id)), '[]'::json)`

const noteAccess = `from notes n left join note_shares s on s.note_id = n.id and s.user_id = $1 and s.accepted
	where n.deleted_at is null and (n.owner_id = $1 or s.user_id is not null)`

func (r *NoteRepository) GetByID(ctx context.Context, userID, id string) (domain.Note, error) {
	row := r.pool.QueryRow(ctx, `select `+noteColumns+` `+noteAccess+` and n.id = $2`, userID, id)
	return scanNote(row, id)
}

func (r *NoteRepository) List(ctx context.Context, userID string) ([]domain.Note, error) {
	rows, err := r.pool.Query(ctx, `select `+noteColumns+` `+noteAccess+` order by n.updated_at desc`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	notes := make([]domain.Note, 0)
	for rows.Next() {
		note, err := scanNote(rows, "")
		if err != nil {
			return nil, err
		}
		notes = append(notes, note)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return notes, nil
}

func (r *NoteRepository) ListShares(ctx context.Context, noteID string) ([]domain.NoteShare, error) {
	rows, err := r.pool.Query(ctx, `
		select access.user_id, coalesce(d.email, ''), coalesce(nullif(p.display_name, ''), d.display_name, ''), access.role, coalesce(p.avatar_key <> '', false), access.pending
		from (
			select owner_id as user_id, 'owner' as role, false as pending, 0 as position, created_at from notes where id = $1
			union all
			select user_id, role, not accepted, 1 as position, created_at from note_shares where note_id = $1
		) access
		left join user_directory d on d.user_id = access.user_id
		left join user_profiles p on p.user_id = access.user_id
		order by access.position, access.created_at, access.user_id
	`, noteID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.NoteShare, error) {
		var share domain.NoteShare
		err := row.Scan(&share.UserID, &share.Email, &share.Name, &share.Role, &share.HasAvatar, &share.Pending)
		return share, err
	})
}

func (r *NoteRepository) SaveShare(ctx context.Context, noteID string, share domain.NoteShare) error {
	_, err := r.pool.Exec(ctx, `
		insert into note_shares (note_id, user_id, role, created_at, accepted) values ($1, $2, $3, now(), not $4)
		on conflict (note_id, user_id) do update set role = excluded.role
	`, noteID, share.UserID, share.Role, share.Pending)
	return err
}

func (r *NoteRepository) ListInvites(ctx context.Context, userID string) ([]domain.ShareInvite, error) {
	rows, err := r.pool.Query(ctx, `
		select n.id, n.title, coalesce(d.email, ''), coalesce(d.display_name, ''), s.role, s.created_at
		from note_shares s
		join notes n on n.id = s.note_id and n.deleted_at is null
		left join user_directory d on d.user_id = n.owner_id
		where s.user_id = $1 and not s.accepted
		order by s.created_at desc
	`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ShareInvite, error) {
		var invite domain.ShareInvite
		err := row.Scan(&invite.NoteID, &invite.NoteTitle, &invite.OwnerEmail, &invite.OwnerName, &invite.Role, &invite.CreatedAt)
		return invite, err
	})
}

func (r *NoteRepository) AcceptShare(ctx context.Context, noteID, userID string) error {
	command, err := r.pool.Exec(ctx, `update note_shares set accepted = true where note_id = $1 and user_id = $2`, noteID, userID)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return domain.NewNotFoundError("This invitation no longer exists.")
	}
	return nil
}

func (r *NoteRepository) DeleteShare(ctx context.Context, noteID, userID string) error {
	command, err := r.pool.Exec(ctx, `delete from note_shares where note_id = $1 and user_id = $2`, noteID, userID)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return domain.NewNotFoundError("This person does not have access to the note.")
	}
	return nil
}

func (r *NoteRepository) FindUserByEmail(ctx context.Context, email string) (domain.NoteShare, error) {
	rows, err := r.pool.Query(ctx, `
		select d.user_id, d.email, coalesce(nullif(p.display_name, ''), d.display_name), coalesce(p.avatar_key <> '', false)
		from user_directory d left join user_profiles p on p.user_id = d.user_id where lower(d.email) = lower($1) limit 2
	`, email)
	if err != nil {
		return domain.NoteShare{}, err
	}
	users, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.NoteShare, error) {
		var user domain.NoteShare
		err := row.Scan(&user.UserID, &user.Email, &user.Name, &user.HasAvatar)
		return user, err
	})
	if err != nil {
		return domain.NoteShare{}, err
	}
	switch len(users) {
	case 0:
		return domain.NoteShare{}, domain.NewNotFoundError("No Paper user has signed in with this email yet.")
	case 1:
		return users[0], nil
	default:
		// Ambiguous identities must not receive a note by guess.
		return domain.NoteShare{}, domain.NewInvalidError("Several accounts use this email; sharing is not possible.")
	}
}

func (r *NoteRepository) FindUserByID(ctx context.Context, userID string) (domain.NoteShare, error) {
	var user domain.NoteShare
	err := r.pool.QueryRow(ctx, `
		select d.user_id, d.email, coalesce(nullif(p.display_name, ''), d.display_name), coalesce(p.avatar_key <> '', false)
		from user_directory d left join user_profiles p on p.user_id = d.user_id where d.user_id = $1
	`, userID).Scan(&user.UserID, &user.Email, &user.Name, &user.HasAvatar)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.NoteShare{}, domain.NewNotFoundError("This Paper user was not found.")
	}
	return user, err
}

func (r *NoteRepository) SearchUsers(ctx context.Context, userID, query string, limit int) ([]domain.NoteShare, error) {
	pattern := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(query) + "%"
	rows, err := r.pool.Query(ctx, `
		select user_id, name from (
			select d.user_id, coalesce(nullif(p.display_name, ''), d.display_name) as name
			from user_directory d left join user_profiles p on p.user_id = d.user_id where d.user_id <> $1
		) u where u.name ilike $2 or u.name ilike '% ' || $2 order by lower(u.name), u.user_id limit $3
	`, userID, pattern, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.NoteShare, error) {
		var user domain.NoteShare
		err := row.Scan(&user.UserID, &user.Name)
		return user, err
	})
}

func (r *NoteRepository) Delete(ctx context.Context, ownerID, id string) error {
	command, err := r.pool.Exec(ctx, `update notes set deleted_at = now() where id = $1 and owner_id = $2 and deleted_at is null`, id, ownerID)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return domain.NewNotFoundError("Note %q was not found.", id)
	}
	return nil
}

func (r *NoteRepository) Restore(ctx context.Context, ownerID, id string) (domain.Note, error) {
	command, err := r.pool.Exec(ctx, `update notes set deleted_at = null
		where id = $1 and owner_id = $2 and deleted_at is not null and deleted_at > now() - interval '30 days'`, id, ownerID)
	if err != nil {
		return domain.Note{}, err
	}
	if command.RowsAffected() == 0 {
		return domain.Note{}, domain.NewNotFoundError("Note %q was not found.", id)
	}
	return r.GetByID(ctx, ownerID, id)
}

func (r *NoteRepository) PurgeExpired(ctx context.Context, olderThan time.Duration) ([]domain.NoteImageRecord, error) {
	cutoff := time.Now().UTC().Add(-olderThan)

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		select note_images.id, note_images.note_id, note_images.owner_id, note_images.storage_key, note_images.name, note_images.content_type, note_images.size
		from note_images
		join notes on notes.id = note_images.note_id
		where notes.deleted_at is not null and notes.deleted_at < $1
	`, cutoff)
	if err != nil {
		return nil, err
	}
	images := make([]domain.NoteImageRecord, 0)
	for rows.Next() {
		var image domain.NoteImageRecord
		if err := rows.Scan(&image.ID, &image.NoteID, &image.OwnerID, &image.StorageKey, &image.Name, &image.ContentType, &image.Size); err != nil {
			rows.Close()
			return nil, err
		}
		images = append(images, image)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if _, err := tx.Exec(ctx, `delete from notes where deleted_at is not null and deleted_at < $1`, cutoff); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return images, nil
}

func (r *NoteRepository) SaveImage(ctx context.Context, image domain.NoteImageRecord) error {
	_, err := r.pool.Exec(ctx, `
		insert into note_images (id, note_id, owner_id, storage_key, name, content_type, size, created_at)
		values ($1, $2, $3, $4, $5, $6, $7, now())
	`, image.ID, image.NoteID, image.OwnerID, image.StorageKey, image.Name, image.ContentType, image.Size)
	return err
}

func (r *NoteRepository) GetImage(ctx context.Context, ownerID, imageID string) (domain.NoteImageRecord, error) {
	var image domain.NoteImageRecord
	err := r.pool.QueryRow(ctx, `
		select id, note_id, owner_id, storage_key, name, content_type, size
		from note_images i
		where i.id = $1 and (i.owner_id = $2 or exists (
			select 1 from note_shares s join notes n on n.id = s.note_id
			where s.note_id = i.note_id and s.user_id = $2 and s.accepted and n.deleted_at is null))
	`, imageID, ownerID).Scan(&image.ID, &image.NoteID, &image.OwnerID, &image.StorageKey,
		&image.Name, &image.ContentType, &image.Size)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.NoteImageRecord{}, domain.NewNotFoundError("Image was not found.")
	}
	if err != nil {
		return domain.NoteImageRecord{}, err
	}
	return image, nil
}

func (r *NoteRepository) DeleteImage(ctx context.Context, ownerID, imageID string) error {
	command, err := r.pool.Exec(ctx, `delete from note_images where id = $1 and owner_id = $2`, imageID, ownerID)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return domain.NewNotFoundError("Image was not found.")
	}
	return nil
}

func (r *NoteRepository) migrate(ctx context.Context, legacyOwnerID string) error {
	if legacyOwnerID == "" {
		legacyOwnerID = "legacy"
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	statements := []string{`
		create table if not exists notes (
			id text primary key,
			owner_id text,
			title text not null,
			content text not null,
			tags jsonb not null default '[]'::jsonb,
			favorite boolean not null default false,
			created_at timestamptz not null,
			updated_at timestamptz not null
		)
	`, `alter table notes add column if not exists owner_id text`, `
		create table if not exists note_images (
			id text primary key,
			note_id text not null references notes(id) on delete cascade,
			owner_id text not null,
			storage_key text not null,
			name text not null default '',
			content_type text not null default '',
			size bigint not null default 0,
			created_at timestamptz not null
		)
	`, `create index if not exists notes_owner_updated_idx on notes (owner_id, updated_at desc)`,
		`create index if not exists notes_ai_french_idx on notes using gin(to_tsvector('french', title || ' ' || content || ' ' || tags::text))`,
		`create index if not exists notes_ai_simple_idx on notes using gin(to_tsvector('simple', title || ' ' || content || ' ' || tags::text))`,
		`create index if not exists note_images_owner_idx on note_images (owner_id, id)`, `
		insert into note_images (id, note_id, owner_id, storage_key, name, content_type, size, created_at)
		select found[1], notes.id, notes.owner_id, 'images/' || found[1], found[1], '', 0, notes.created_at
		from notes
		cross join lateral regexp_matches(notes.content, '/api/images/([a-f0-9]{32}\.(png|jpg|gif|webp|svg))', 'g') as found
		on conflict (id) do nothing
	`}
	statements = append(statements,
		`create table if not exists folders (id text primary key, owner_id text not null, name text not null, color text not null, created_at timestamptz not null, updated_at timestamptz not null)`,
		`alter table notes add column if not exists folder_id text references folders(id) on delete set null`,
		`create index if not exists folders_owner_idx on folders(owner_id)`,
		`create index if not exists notes_owner_folder_idx on notes(owner_id, folder_id)`,
		`alter table notes add column if not exists deleted_at timestamptz`,
		`create table if not exists note_shares (note_id text not null references notes(id) on delete cascade, user_id text not null, role text not null check (role in ('viewer', 'editor', 'collaborator')), created_at timestamptz not null, primary key (note_id, user_id))`,
		`create index if not exists note_shares_user_idx on note_shares(user_id)`,
		// Shares made before invitations existed stay accepted.
		`alter table note_shares add column if not exists accepted boolean not null default true`,
		`create table if not exists note_messages (id bigserial primary key, note_id text not null references notes(id) on delete cascade, author_id text not null, author_name text not null, body text not null, created_at timestamptz not null default now())`,
		`create index if not exists note_messages_note_idx on note_messages(note_id, id)`,
		userDirectoryTable)
	for _, statement := range statements[:2] {
		if _, err := tx.Exec(ctx, statement); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `update notes set owner_id = $1 where owner_id is null or owner_id = ''`, legacyOwnerID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `alter table notes alter column owner_id set not null`); err != nil {
		return err
	}
	for _, statement := range statements[2:] {
		if _, err := tx.Exec(ctx, statement); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

type noteScanner interface {
	Scan(dest ...any) error
}

func scanNote(scanner noteScanner, requestedID string) (domain.Note, error) {
	var note domain.Note
	var rawTags, rawParticipants []byte
	if err := scanner.Scan(&note.ID, &note.Title, &note.Content, &rawTags, &note.Favorite, &note.CreatedAt, &note.UpdatedAt, &note.FolderID, &note.OwnerID, &note.Role, &note.Shared, &rawParticipants); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.Note{}, domain.NewNotFoundError("Note %q was not found.", requestedID)
		}
		return domain.Note{}, err
	}
	if err := json.Unmarshal(rawTags, &note.Tags); err != nil {
		return domain.Note{}, err
	}
	if err := json.Unmarshal(rawParticipants, &note.Participants); err != nil {
		return domain.Note{}, err
	}
	note.Tags = domain.NormalizeTags(note.Tags)
	return note, nil
}

func newNoteID() string {
	var bytes [12]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "note_" + hex.EncodeToString([]byte(time.Now().UTC().Format("20060102150405.000000000")))
	}
	return "note_" + hex.EncodeToString(bytes[:])
}

func cloneNote(note domain.Note) domain.Note {
	note.Tags = cloneTags(note.Tags)
	return note
}

func cloneTags(tags []string) []string {
	out := make([]string, len(tags))
	copy(out, tags)
	return out
}

func (r *NoteRepository) SearchAI(ctx context.Context, userID, query string, limit int) ([]domain.Note, error) {
	if limit < 1 || limit > 8 {
		limit = 8
	}
	rows, err := r.pool.Query(ctx, `select `+noteColumns+` `+noteAccess+`
 and (to_tsvector('french', n.title || ' ' || n.content || ' ' || n.tags::text) @@ plainto_tsquery('french', $2)
 or to_tsvector('simple', n.title || ' ' || n.content || ' ' || n.tags::text) @@ plainto_tsquery('simple', $2))
 order by (ts_rank_cd(to_tsvector('french', n.title), plainto_tsquery('french', $2))*3
 + ts_rank_cd(to_tsvector('french', n.content), plainto_tsquery('french', $2))) desc, n.updated_at desc
 limit $3`, userID, query, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	notes := []domain.Note{}
	for rows.Next() {
		note, err := scanNote(rows, "")
		if err != nil {
			return nil, err
		}
		notes = append(notes, note)
	}
	return notes, rows.Err()
}
