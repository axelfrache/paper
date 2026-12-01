package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestStorageAuditIsReadOnly(t *testing.T) {
	url := os.Getenv("PAPER_ACCOUNT_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("requires PAPER_ACCOUNT_TEST_DATABASE_URL")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	schema := fmt.Sprintf("audit_test_%d", time.Now().UnixNano())
	if _, err := pool.Exec(ctx, "create schema "+schema); err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(ctx, "drop schema "+schema+" cascade")
	_, err = pool.Exec(ctx, `create table `+schema+`.note_images(storage_key text);create table `+schema+`.user_profiles(avatar_key text);create table `+schema+`.storage_deletions(storage_key text);
 insert into `+schema+`.note_images values ('referenced');insert into `+schema+`.storage_deletions values ('pending')`)
	if err != nil {
		t.Fatal(err)
	}
	separator := "?"
	if strings.Contains(url, "?") {
		separator = "&"
	}
	t.Setenv("DATABASE_URL", url+separator+"search_path="+schema)
	t.Setenv("STORAGE_PROVIDER", "filesystem")
	dir := t.TempDir()
	t.Setenv("FILESYSTEM_STORAGE_PATH", dir)
	for _, name := range []string{"referenced", "pending", "orphan"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	output, err := os.CreateTemp(t.TempDir(), "report")
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()
	original := os.Stdout
	os.Stdout = output
	defer func() { os.Stdout = original }()
	if err := run(); err != nil {
		t.Fatal(err)
	}
	if _, err := output.Seek(0, 0); err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(output)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "{\"key\":\"orphan\",\"status\":\"unreferenced_candidate\"}\n" {
		t.Fatalf("unexpected inventory: %s", data)
	}
	for _, name := range []string{"referenced", "pending", "orphan"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Fatal("audit removed a file", err)
		}
	}
}
