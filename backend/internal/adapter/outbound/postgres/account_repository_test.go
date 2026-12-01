package postgres

import (
	"context"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/jackc/pgx/v5/pgxpool"
)

func accountTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("PAPER_ACCOUNT_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("requires PAPER_ACCOUNT_TEST_DATABASE_URL (creates an isolated temporary schema)")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("account_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "create schema "+schema); err != nil {
		admin.Close()
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Close(); _, _ = admin.Exec(ctx, "drop schema "+schema+" cascade"); admin.Close() })
	for _, migrate := range []func() error{
		func() error { return (&NoteRepository{pool: pool}).migrate(ctx, "legacy") },
		func() error { return (&SessionRepository{pool: pool}).migrate(ctx) },
		func() error { return (&UserProfileRepository{pool: pool}).migrate(ctx) },
	} {
		if err := migrate(); err != nil {
			t.Fatal(err)
		}
	}
	return pool
}

func seedAccount(t *testing.T, pool *pgxpool.Pool, id string) {
	t.Helper()
	ctx := context.Background()
	_, err := pool.Exec(ctx, `insert into folders values ($1,$1,'Folder','blue',now(),now());`, id)
	if err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `insert into notes (id,owner_id,title,content,created_at,updated_at,folder_id) values ($1,$1,'Note','Body',now(),now(),$1)`, id)
	if err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `insert into note_images (id,note_id,owner_id,storage_key,created_at) values ($1,$1,$1,'images/'||$1,now())`, id)
	if err != nil {
		t.Fatal(err)
	}
	if err := (&UserProfileRepository{pool: pool}).Upsert(ctx, domain.UserProfile{UserID: id, AvatarKey: "avatars/" + id, UpdatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"-one", "-two"} {
		err := (&SessionRepository{pool: pool}).Save(ctx, domain.Session{ID: id + suffix, User: domain.User{ID: id}, ExpiresAt: time.Now().Add(time.Hour), CreatedAt: time.Now(), UpdatedAt: time.Now()})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func countRows(t *testing.T, pool *pgxpool.Pool, query string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), query).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

type cleanupStorage struct {
	port.ImageStorage
	fail    bool
	deleted []string
}

func (s *cleanupStorage) Delete(_ context.Context, key string) error {
	if s.fail {
		return errors.New("storage offline")
	}
	s.deleted = append(s.deleted, key)
	return nil
}

func TestAccountDeletionAndDurableCleanup(t *testing.T) {
	for _, local := range []bool{false, true} {
		t.Run(fmt.Sprintf("local=%v", local), func(t *testing.T) {
			pool := accountTestPool(t)
			ctx := context.Background()
			repo := &UserProfileRepository{pool: pool}
			seedAccount(t, pool, "a")
			seedAccount(t, pool, "b")
			if local {
				users := &UserRepository{pool: pool}
				if err := users.migrate(ctx); err != nil {
					t.Fatal(err)
				}
				for _, id := range []string{"a", "b"} {
					if err := users.Create(ctx, domain.UserRecord{ID: id, Email: id + "@example.com", PasswordHash: "hash", CreatedAt: time.Now(), UpdatedAt: time.Now()}); err != nil {
						t.Fatal(err)
					}
				}
			}
			if _, err := repo.DeleteAccount(ctx, "a", "a-one"); err != nil {
				t.Fatal(err)
			}
			for table, column := range map[string]string{"notes": "owner_id", "note_images": "owner_id", "folders": "owner_id", "user_profiles": "user_id", "auth_sessions": "user_id"} {
				if countRows(t, pool, "select count(*) from "+table+" where "+column+"='a'") != 0 {
					t.Fatal("remaining rows", table)
				}
				if countRows(t, pool, "select count(*) from "+table+" where "+column+"='b'") == 0 {
					t.Fatal("deleted another user", table)
				}
			}
			if local {
				if err := (&SessionRepository{pool: pool}).SaveLocal(ctx, domain.Session{ID: "late-login", User: domain.User{ID: "a"}}); err == nil {
					t.Fatal("login recreated a deleted local account")
				}
			}
			if local && countRows(t, pool, "select count(*) from users where id='a'") != 0 {
				t.Fatal("local credentials remain")
			}
			if countRows(t, pool, "select count(*) from storage_deletions") != 2 {
				t.Fatal("missing cleanup jobs")
			}
			storage := &cleanupStorage{fail: true}
			if err := repo.CleanupFiles(ctx, storage); err != nil {
				t.Fatal(err)
			}
			if countRows(t, pool, "select count(*) from storage_deletions where attempts=1") != 2 {
				t.Fatal("failed jobs not retained")
			}
			// A new repository instance resumes persisted jobs, without touching a new avatar.
			if err := repo.Upsert(ctx, domain.UserProfile{UserID: "a", AvatarKey: "avatars/new-a", UpdatedAt: time.Now()}); err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, "update storage_deletions set next_attempt_at=now()"); err != nil {
				t.Fatal(err)
			}
			storage.fail = false
			if err := (&UserProfileRepository{pool: pool}).CleanupFiles(ctx, storage); err != nil {
				t.Fatal(err)
			}
			if countRows(t, pool, "select count(*) from storage_deletions") != 0 || len(storage.deleted) != 2 {
				t.Fatal("cleanup not completed")
			}
			for _, key := range storage.deleted {
				if key == "avatars/new-a" {
					t.Fatal("deleted new avatar")
				}
			}
			if _, err := (&SessionRepository{pool: pool}).Hold(ctx, "a-one", false); err == nil {
				t.Fatal("revoked session still usable")
			}
			if err := (&SessionRepository{pool: pool}).Update(ctx, domain.Session{ID: "a-one", UpdatedAt: time.Now()}); err == nil {
				t.Fatal("refresh recreated session")
			}
		})
	}
}

func TestAccountDeletionRollsBackOnFailure(t *testing.T) {
	pool := accountTestPool(t)
	seedAccount(t, pool, "a")
	ctx := context.Background()
	_, err := pool.Exec(ctx, `create function reject_delete() returns trigger language plpgsql as $$ begin raise exception 'test failure'; end $$; create trigger reject_delete before delete on notes for each row execute function reject_delete()`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := (&UserProfileRepository{pool: pool}).DeleteAccount(ctx, "a", "a-one"); err == nil {
		t.Fatal("expected failure")
	}
	if countRows(t, pool, "select count(*) from auth_sessions") != 2 || countRows(t, pool, "select count(*) from note_images") != 1 || countRows(t, pool, "select count(*) from storage_deletions") != 0 {
		t.Fatal("partial deletion escaped rollback")
	}
}

func TestAccountDeletionWaitsForActiveRequests(t *testing.T) {
	pool := accountTestPool(t)
	seedAccount(t, pool, "a")
	ctx := context.Background()
	sessions := &SessionRepository{pool: pool}
	release, err := sessions.Hold(ctx, "a-one", false)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	done := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		_, err := (&UserProfileRepository{pool: pool}).DeleteAccount(ctx, "a", "a-one")
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("did not wait: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	// Represents an upload completing while its authenticated request holds the lock.
	_, err = pool.Exec(ctx, `insert into note_images (id,note_id,owner_id,storage_key,created_at) values ('late','a','a','images/late',now())`)
	if err != nil {
		t.Fatal(err)
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if countRows(t, pool, "select count(*) from storage_deletions where storage_key='images/late'") != 1 {
		t.Fatal("missed in-flight upload")
	}
}

func TestAccountOldSessionCannotDeleteRecreatedWorkspace(t *testing.T) {
	pool := accountTestPool(t)
	seedAccount(t, pool, "a")
	ctx := context.Background()
	repo := &UserProfileRepository{pool: pool}
	if _, err := repo.DeleteAccount(ctx, "a", "a-one"); err != nil {
		t.Fatal(err)
	}
	session := domain.Session{ID: "new-session", User: domain.User{ID: "a"}, ExpiresAt: time.Now().Add(time.Hour), CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := (&SessionRepository{pool: pool}).Save(ctx, session); err != nil {
		t.Fatal(err)
	}
	if err := repo.Upsert(ctx, domain.UserProfile{UserID: "a", DisplayName: "New profile", UpdatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.DeleteAccount(ctx, "a", "a-one"); err == nil {
		t.Fatal("old session deleted new workspace")
	}
	if countRows(t, pool, "select count(*) from user_profiles where display_name='New profile'") != 1 {
		t.Fatal("lost new profile")
	}
}
