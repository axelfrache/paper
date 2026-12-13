package config

import (
	"testing"
	"time"
)

func TestStorageDefaultsToFilesystem(t *testing.T) {
	t.Setenv("STORAGE_PROVIDER", "")
	t.Setenv("FILESYSTEM_STORAGE_PATH", "")
	cfg := Load()
	if cfg.StorageProvider != "filesystem" {
		t.Fatalf("unexpected storage provider %q", cfg.StorageProvider)
	}
	if cfg.FilesystemStoragePath != "data/uploads" {
		t.Fatalf("unexpected filesystem storage path %q", cfg.FilesystemStoragePath)
	}
}

func TestStorageProviderIsNormalized(t *testing.T) {
	t.Setenv("STORAGE_PROVIDER", " S3 ")
	t.Setenv("FILESYSTEM_STORAGE_PATH", "/tmp/paper-images")
	cfg := Load()
	if cfg.StorageProvider != "s3" {
		t.Fatalf("unexpected storage provider %q", cfg.StorageProvider)
	}
	if cfg.FilesystemStoragePath != "/tmp/paper-images" {
		t.Fatalf("unexpected filesystem storage path %q", cfg.FilesystemStoragePath)
	}
}

func TestProviderSessionsLastADayUnlessConfigured(t *testing.T) {
	t.Setenv("AUTH_PROVIDER_SESSION_HOURS", "")
	if got := Load().AuthProviderSessionTTL; got != 24*time.Hour {
		t.Fatalf("unexpected default %v", got)
	}
	t.Setenv("AUTH_PROVIDER_SESSION_HOURS", "6")
	if got := Load().AuthProviderSessionTTL; got != 6*time.Hour {
		t.Fatalf("unexpected configured value %v", got)
	}
	t.Setenv("AUTH_PROVIDER_SESSION_HOURS", "0")
	if got := Load().AuthProviderSessionTTL; got != 0 {
		t.Fatalf("0 should stay 0 so the service falls back to the normal length, got %v", got)
	}
}
