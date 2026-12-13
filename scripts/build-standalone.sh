#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
assets="$root/backend/internal/adapter/inbound/http/web/dist"

clean_assets() {
  find "$assets" -mindepth 1 ! -name .keep -delete
}

trap clean_assets EXIT
pnpm --dir "$root/frontend" run build
clean_assets
cp -R "$root/frontend/dist/." "$assets/"
mkdir -p "$root/backend/bin"

cd "$root/backend"
# PAPER_VERSION is the release tag (for example v0.4.0); a plain build stays "dev".
version="${PAPER_VERSION:-dev}"
CGO_ENABLED="${CGO_ENABLED:-0}" go build -trimpath \
  -ldflags "-X github.com/axelfrache/paper/backend/internal/buildinfo.Version=${version}" \
  -o "${PAPER_OUTPUT:-bin/paper}" ./cmd/api
