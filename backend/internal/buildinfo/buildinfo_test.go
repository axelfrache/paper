package buildinfo

import (
	"runtime/debug"
	"testing"
)

func build(settings ...debug.BuildSetting) func() (*debug.BuildInfo, bool) {
	return func() (*debug.BuildInfo, bool) {
		return &debug.BuildInfo{Settings: settings}, true
	}
}

func TestDescribeKeepsAReleaseVersion(t *testing.T) {
	got := describe("v0.4.0", build(debug.BuildSetting{Key: "vcs.revision", Value: "abcdef123456"}))
	if got != "v0.4.0" {
		t.Fatalf("a release version must be reported as is, got %q", got)
	}
}

func TestDescribeAddsTheCommitToADevBuild(t *testing.T) {
	got := describe("dev", build(
		debug.BuildSetting{Key: "vcs.revision", Value: "abcdef123456"},
		debug.BuildSetting{Key: "vcs.modified", Value: "true"},
	))
	if got != "dev+abcdef1-dirty" {
		t.Fatalf("unexpected dev version %q", got)
	}
}

func TestDescribeFallsBackToDevWithoutBuildInfo(t *testing.T) {
	if got := describe("dev", func() (*debug.BuildInfo, bool) { return nil, false }); got != "dev" {
		t.Fatalf("expected dev, got %q", got)
	}
	if got := describe("dev", build()); got != "dev" {
		t.Fatalf("expected dev without a revision, got %q", got)
	}
}
