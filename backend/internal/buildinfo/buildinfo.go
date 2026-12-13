// Package buildinfo reports which version of Paper is running.
package buildinfo

import "runtime/debug"

// Version is set at build time:
//
//	go build -ldflags "-X github.com/axelfrache/paper/backend/internal/buildinfo.Version=v0.4.0"
//
// It stays "dev" for a plain `go build` or `go run`.
var Version = "dev"

// String returns the release version, or for a development build the short
// commit the binary was built from when Go recorded it.
func String() string {
	return describe(Version, debug.ReadBuildInfo)
}

func describe(version string, read func() (*debug.BuildInfo, bool)) string {
	if version != "dev" {
		return version
	}
	info, ok := read()
	if !ok {
		return version
	}
	var revision, modified string
	for _, setting := range info.Settings {
		switch setting.Key {
		case "vcs.revision":
			revision = setting.Value
		case "vcs.modified":
			modified = setting.Value
		}
	}
	if revision == "" {
		return version
	}
	if len(revision) > 7 {
		revision = revision[:7]
	}
	if modified == "true" {
		revision += "-dirty"
	}
	return version + "+" + revision
}
