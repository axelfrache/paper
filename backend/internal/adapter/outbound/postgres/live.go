package postgres

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"strconv"
	"sync"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const liveChannel = "paper_live"

// pg_notify payloads are limited to 8000 bytes; larger updates are read back from the table.
const liveInlineLimit = 4500

// liveIdleTTL drops documents nobody edited for a while; the note content is the durable copy.
const liveIdleTTL = 24 * time.Hour

// LiveStore keeps Yjs documents in Postgres and fans changes out with LISTEN/NOTIFY,
// so replicas share nothing but the database.
type LiveStore struct {
	pool *pgxpool.Pool
	mu   sync.Mutex
	subs map[string]map[chan port.LiveEvent]struct{}
}

func NewLiveStore(ctx context.Context, databaseURL string) (*LiveStore, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	store := &LiveStore{pool: pool, subs: make(map[string]map[chan port.LiveEvent]struct{})}
	if err := store.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return store, nil
}

func (s *LiveStore) Close() {
	s.pool.Close()
}

func (s *LiveStore) migrate(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, `
		create table if not exists note_ydocs (
			note_id text primary key references notes(id) on delete cascade,
			epoch text not null,
			snapshot bytea not null,
			snapshot_seq bigint not null default 0,
			updated_at timestamptz not null default now()
		);
		create table if not exists note_updates (
			seq bigserial primary key,
			note_id text not null references notes(id) on delete cascade,
			epoch text not null,
			data bytea not null,
			created_at timestamptz not null default now()
		);
		create index if not exists note_updates_note_idx on note_updates (note_id, seq);
	`)
	return err
}

// Run listens for notifications until ctx ends, reconnecting after failures.
func (s *LiveStore) Run(ctx context.Context) {
	purge := time.NewTicker(time.Hour)
	defer purge.Stop()
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-purge.C:
				if err := s.purgeIdle(ctx); err != nil && ctx.Err() == nil {
					log.Printf("live purge failed: %v", err)
				}
			}
		}
	}()
	for ctx.Err() == nil {
		err := s.listen(ctx)
		if ctx.Err() != nil {
			return
		}
		log.Printf("live listener stopped: %v", err)
		// Events may have been missed: every open document must reload.
		s.broadcastResync()
		select {
		case <-ctx.Done():
		case <-time.After(time.Second):
		}
	}
}

func (s *LiveStore) listen(ctx context.Context) error {
	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, "listen "+liveChannel); err != nil {
		return err
	}
	defer func() { _, _ = conn.Exec(context.Background(), "unlisten "+liveChannel) }()
	for {
		notification, err := conn.Conn().WaitForNotification(ctx)
		if err != nil {
			return err
		}
		s.dispatch(ctx, notification.Payload)
	}
}

type livePayload struct {
	NoteID string  `json:"n"`
	Kind   string  `json:"k"`
	Epoch  string  `json:"e"`
	Seq    int64   `json:"s"`
	Origin string  `json:"o"`
	Data   *string `json:"d"`
}

func (s *LiveStore) dispatch(ctx context.Context, raw string) {
	var payload livePayload
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return
	}
	if !s.watched(payload.NoteID) {
		return
	}
	event := port.LiveEvent{Kind: payload.Kind, NoteID: payload.NoteID, Epoch: payload.Epoch, Seq: payload.Seq, Origin: payload.Origin}
	if payload.Data != nil {
		// Postgres base64 wraps lines; the decoder skips newlines.
		data, err := base64.StdEncoding.DecodeString(*payload.Data)
		if err != nil {
			return
		}
		event.Data = data
	} else if payload.Kind == "update" {
		err := s.pool.QueryRow(ctx, `select data from note_updates where seq = $1`, payload.Seq).Scan(&event.Data)
		if err != nil {
			// Compacted or gone: clients reload rather than miss the change.
			event = port.LiveEvent{Kind: "resync", NoteID: payload.NoteID}
		}
	} else if payload.Kind == "message" {
		message, err := s.message(ctx, payload.Seq)
		if err != nil {
			return
		}
		event.Message = &message
	} else if payload.Kind == "init" {
		event = port.LiveEvent{Kind: "resync", NoteID: payload.NoteID}
	} else {
		return
	}
	s.publish(event)
}

func (s *LiveStore) watched(noteID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.subs[noteID]) > 0
}

// publish never blocks: a subscriber too slow to keep up is dropped and reconnects.
func (s *LiveStore) publish(event port.LiveEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for ch := range s.subs[event.NoteID] {
		select {
		case ch <- event:
		default:
			delete(s.subs[event.NoteID], ch)
			close(ch)
		}
	}
}

func (s *LiveStore) broadcastResync() {
	s.mu.Lock()
	notes := make([]string, 0, len(s.subs))
	for noteID := range s.subs {
		notes = append(notes, noteID)
	}
	s.mu.Unlock()
	for _, noteID := range notes {
		s.publish(port.LiveEvent{Kind: "resync", NoteID: noteID})
	}
}

func (s *LiveStore) Subscribe(noteID string) (<-chan port.LiveEvent, func()) {
	ch := make(chan port.LiveEvent, 256)
	s.mu.Lock()
	if s.subs[noteID] == nil {
		s.subs[noteID] = make(map[chan port.LiveEvent]struct{})
	}
	s.subs[noteID][ch] = struct{}{}
	s.mu.Unlock()
	return ch, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if _, ok := s.subs[noteID][ch]; ok {
			delete(s.subs[noteID], ch)
			close(ch)
		}
		if len(s.subs[noteID]) == 0 {
			delete(s.subs, noteID)
		}
	}
}

func (s *LiveStore) Load(ctx context.Context, noteID string) (port.LiveState, error) {
	var state port.LiveState
	// Repeatable read: a concurrent compaction cannot drop updates between the two reads.
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		var snapshotSeq int64
		err := tx.QueryRow(ctx, `select epoch, snapshot, snapshot_seq from note_ydocs where note_id = $1`, noteID).
			Scan(&state.Epoch, &state.Snapshot, &snapshotSeq)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		state.Seq = snapshotSeq
		rows, err := tx.Query(ctx, `select seq, data from note_updates where note_id = $1 and epoch = $2 and seq > $3 order by seq`,
			noteID, state.Epoch, snapshotSeq)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var data []byte
			if err := rows.Scan(&state.Seq, &data); err != nil {
				return err
			}
			state.Updates = append(state.Updates, data)
		}
		return rows.Err()
	})
	return state, err
}

func (s *LiveStore) Init(ctx context.Context, noteID, epoch string, state []byte, origin string) (bool, error) {
	command, err := s.pool.Exec(ctx, `
		with created as (
			insert into note_ydocs (note_id, epoch, snapshot) values ($1, $2, $3)
			on conflict (note_id) do nothing
			returning note_id
		)
		select pg_notify('`+liveChannel+`', json_build_object('n', $1::text, 'k', 'init', 'e', $2::text, 'o', $4::text,
			'd', case when length($3) < `+strconv.Itoa(liveInlineLimit)+` then encode($3, 'base64') end)::text)
		from created
	`, noteID, epoch, state, origin)
	if err != nil {
		return false, err
	}
	return command.RowsAffected() == 1, nil
}

func (s *LiveStore) Append(ctx context.Context, noteID, epoch string, update []byte, origin string) (int64, error) {
	var seq int64
	err := s.pool.QueryRow(ctx, `
		with added as (
			insert into note_updates (note_id, epoch, data)
			select $1, $2, $3 where exists (select 1 from note_ydocs where note_id = $1 and epoch = $2)
			returning seq
		)
		select seq, pg_notify('`+liveChannel+`', json_build_object('n', $1::text, 'k', 'update', 'e', $2::text, 's', seq, 'o', $4::text,
			'd', case when length($3) < `+strconv.Itoa(liveInlineLimit)+` then encode($3, 'base64') end)::text)
		from added
	`, noteID, epoch, update, origin).Scan(&seq, new(string))
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, port.ErrLiveStale
	}
	return seq, err
}

func (s *LiveStore) Compact(ctx context.Context, noteID, epoch string, seq int64, snapshot []byte) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		command, err := tx.Exec(ctx, `
			update note_ydocs set snapshot = $4, snapshot_seq = $3, updated_at = now()
			where note_id = $1 and epoch = $2 and snapshot_seq < $3
		`, noteID, epoch, seq, snapshot)
		if err != nil || command.RowsAffected() == 0 {
			return err
		}
		_, err = tx.Exec(ctx, `delete from note_updates where note_id = $1 and (epoch <> $2 or seq <= $3)`, noteID, epoch, seq)
		return err
	})
}

func (s *LiveStore) Awareness(ctx context.Context, noteID string, data []byte, origin string) error {
	if len(data) >= liveInlineLimit {
		return nil
	}
	_, err := s.pool.Exec(ctx, `select pg_notify('`+liveChannel+`', json_build_object('n', $1::text, 'k', 'awareness', 'o', $3::text, 'd', encode($2, 'base64'))::text)`,
		noteID, data, origin)
	return err
}

// liveMessageHistory caps how many past messages a client loads.
const liveMessageHistory = 200

const messageColumns = `id, note_id, author_id, author_name, body, created_at`

func scanMessage(row pgx.Row) (domain.NoteMessage, error) {
	var m domain.NoteMessage
	err := row.Scan(&m.ID, &m.NoteID, &m.AuthorID, &m.AuthorName, &m.Body, &m.CreatedAt)
	return m, err
}

func (s *LiveStore) message(ctx context.Context, id int64) (domain.NoteMessage, error) {
	return scanMessage(s.pool.QueryRow(ctx, `select `+messageColumns+` from note_messages where id = $1`, id))
}

func (s *LiveStore) ListMessages(ctx context.Context, noteID string) ([]domain.NoteMessage, error) {
	rows, err := s.pool.Query(ctx, `
		select * from (select `+messageColumns+` from note_messages where note_id = $1 order by id desc limit $2) m order by id
	`, noteID, liveMessageHistory)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.NoteMessage, error) { return scanMessage(row) })
}

// PostMessage notifies only the id: replicas read the message back, so its size is not bound by pg_notify.
func (s *LiveStore) PostMessage(ctx context.Context, m domain.NoteMessage) (domain.NoteMessage, error) {
	return scanMessage(s.pool.QueryRow(ctx, `
		with added as (
			insert into note_messages (note_id, author_id, author_name, body) values ($1, $2, $3, $4)
			returning `+messageColumns+`
		)
		select `+messageColumns+` from added,
		lateral (select pg_notify('`+liveChannel+`', json_build_object('n', $1::text, 'k', 'message', 's', added.id)::text)) notified
	`, m.NoteID, m.AuthorID, m.AuthorName, m.Body))
}

func (s *LiveStore) purgeIdle(ctx context.Context) error {
	cutoff := time.Now().Add(-liveIdleTTL)
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			delete from note_ydocs d where d.updated_at < $1
			and not exists (select 1 from note_updates u where u.note_id = d.note_id and u.created_at >= $1)
			returning note_id
		`, cutoff)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil || len(ids) == 0 {
			return err
		}
		_, err = tx.Exec(ctx, `delete from note_updates where note_id = any($1)`, ids)
		return err
	})
}
