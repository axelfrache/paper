package postgres

import (
	"context"
	"errors"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/jackc/pgx/v5"
	"log"
	"time"
)

func (r *UserProfileRepository) CleanupFiles(ctx context.Context, storage port.ImageStorage) error {
	for i := 0; i < 100; i++ {
		if err := r.cleanupFile(ctx, storage); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
	}
	return nil
}

func (r *UserProfileRepository) cleanupFile(ctx context.Context, storage port.ImageStorage) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	var key string
	err = tx.QueryRow(ctx, `select storage_key from storage_deletions where next_attempt_at <= now() order by next_attempt_at for update skip locked limit 1`).Scan(&key)
	if err != nil {
		return err
	}
	deleteCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	err = storage.Delete(deleteCtx, key)
	cancel()
	if err != nil {
		log.Printf("storage cleanup failed key=%q: %v", key, err)
		_, err = tx.Exec(ctx, `update storage_deletions set attempts=attempts+1, next_attempt_at=now()+least(attempts+1,60)*interval '1 minute' where storage_key=$1`, key)
	} else {
		_, err = tx.Exec(ctx, `delete from storage_deletions where storage_key=$1`, key)
	}
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}
