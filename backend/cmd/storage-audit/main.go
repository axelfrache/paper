// storage-audit lists unreferenced objects for manual review; it never deletes data.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"time"

	s3adapter "github.com/axelfrache/paper/backend/internal/adapter/outbound/s3"
	"github.com/axelfrache/paper/backend/internal/config"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	cfg := config.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	// Read current references once. Concurrent uploads can appear as candidates;
	// this output must never be treated as an automatic deletion list.
	rows, err := pool.Query(ctx, `select storage_key from note_images union select avatar_key from user_profiles where avatar_key<>'' union select storage_key from storage_deletions`)
	if err != nil {
		return err
	}
	references := map[string]bool{}
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			rows.Close()
			return err
		}
		references[key] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	out := json.NewEncoder(os.Stdout)
	visit := func(key string) error {
		if references[key] {
			return nil
		}
		return out.Encode(map[string]string{"status": "unreferenced_candidate", "key": key})
	}
	switch cfg.StorageProvider {
	case "filesystem":
		return filepath.WalkDir(cfg.FilesystemStoragePath, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if entry.IsDir() {
				return nil
			}
			key, err := filepath.Rel(cfg.FilesystemStoragePath, path)
			if err != nil {
				return err
			}
			return visit(filepath.ToSlash(key))
		})
	case "s3":
		storage, err := s3adapter.New(ctx, s3adapter.Config{Endpoint: cfg.S3Endpoint, Region: cfg.S3Region, Bucket: cfg.S3Bucket, AccessKey: cfg.S3AccessKey, SecretKey: cfg.S3SecretKey})
		if err != nil {
			return err
		}
		return storage.WalkKeys(ctx, visit)
	default:
		return fmt.Errorf("unsupported storage provider %q", cfg.StorageProvider)
	}
}
