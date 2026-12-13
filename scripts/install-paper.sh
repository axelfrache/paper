#!/usr/bin/env bash
# Installs or updates Paper on a Debian or Ubuntu machine (a Proxmox LXC container, a VM, a VPS).
#
#   sudo ./install-paper.sh            install: PostgreSQL, the release binary, a systemd service
#   sudo ./install-paper.sh update     replace the binary, keep the configuration and the data
#
# Settings (environment variables, all optional):
#   PAPER_VERSION     release tag to install, for example v0.5.0 (default: latest)
#   PAPER_PORT        port Paper listens on (default: 8080)
#   PAPER_PUBLIC_URL  address people use to reach Paper (default: http://<this machine>:<port>)
#   PAPER_DIR         install directory (default: /opt/paper)
#   PAPER_BINARY      use this local binary instead of downloading a release
#   PAPER_NO_SYSTEMD  set to 1 to skip the service (containers without systemd, tests)
#
# The configuration lives in $PAPER_DIR/.env (readable by root only) and is never
# overwritten by an update. Uploads are stored in $PAPER_DIR/data.
set -euo pipefail

REPO="axelfrache/paper"
DIR="${PAPER_DIR:-/opt/paper}"
PORT="${PAPER_PORT:-8080}"
VERSION="${PAPER_VERSION:-latest}"
ENV_FILE="$DIR/.env"
SERVICE_USER="paper"

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
die() {
  printf '\033[1;31merror:\033[0m %s\n' "$*" >&2
  exit 1
}

[[ $EUID -eq 0 ]] || die "run this script as root"

architecture() {
  case "$(uname -m)" in
    x86_64 | amd64) echo amd64 ;;
    aarch64 | arm64) echo arm64 ;;
    *) die "unsupported architecture $(uname -m)" ;;
  esac
}

# Puts the new binary at $DIR/paper, after checking it against the release checksums.
install_binary() {
  local target="$DIR/paper.new"
  if [[ -n "${PAPER_BINARY:-}" ]]; then
    install -m 0755 "$PAPER_BINARY" "$target"
  else
    local arch asset base work
    arch="$(architecture)"
    asset="paper-linux-$arch"
    if [[ "$VERSION" == "latest" ]]; then
      base="https://github.com/$REPO/releases/latest/download"
    else
      base="https://github.com/$REPO/releases/download/$VERSION"
    fi
    work="$(mktemp -d)"
    # shellcheck disable=SC2064
    trap "rm -rf '$work'" RETURN
    curl -fsSL -o "$work/$asset" "$base/$asset" || die "could not download $base/$asset"
    curl -fsSL -o "$work/sha256sums.txt" "$base/sha256sums.txt" || die "could not download the checksums"
    (cd "$work" && grep " $asset\$" sha256sums.txt | sha256sum -c --quiet -) ||
      die "the downloaded binary does not match its checksum"
    install -m 0755 "$work/$asset" "$target"
  fi
  mv -f "$target" "$DIR/paper"
}

public_url() {
  if [[ -n "${PAPER_PUBLIC_URL:-}" ]]; then
    echo "${PAPER_PUBLIC_URL%/}"
    return
  fi
  local ip
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  echo "http://${ip:-localhost}:$PORT"
}

write_unit() {
  cat >/etc/systemd/system/paper.service <<EOF
[Unit]
Description=Paper
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$DIR
EnvironmentFile=$ENV_FILE
ExecStart=$DIR/paper
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DIR/data

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

# Makes sure the PostgreSQL server accepts connections: packages start it through
# systemd, but not in a container without it.
ensure_postgres() {
  if pg_isready -q; then return; fi
  if [[ "${PAPER_NO_SYSTEMD:-0}" == "1" ]]; then
    pg_lsclusters -h | awk '{print $1, $2}' | while read -r version cluster; do
      pg_ctlcluster "$version" "$cluster" start || true
    done
  else
    systemctl enable -q --now postgresql
  fi
  for _ in $(seq 1 30); do
    pg_isready -q && return
    sleep 1
  done
  die "PostgreSQL did not start"
}

install_paper() {
  [[ ! -f "$ENV_FILE" ]] || die "Paper is already installed in $DIR: run '$0 update' instead"

  say "Installing PostgreSQL and the tools Paper needs"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq postgresql curl ca-certificates openssl >/dev/null

  ensure_postgres

  say "Creating the service account and directories"
  id "$SERVICE_USER" >/dev/null 2>&1 ||
    useradd --system --home-dir "$DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
  mkdir -p "$DIR/data/uploads"
  chown -R "$SERVICE_USER:$SERVICE_USER" "$DIR/data"

  say "Installing the Paper binary ($VERSION)"
  install_binary

  say "Creating the database"
  local db_password
  db_password="$(openssl rand -hex 24)"
  if [[ -z "$(runuser -u postgres -- psql -tAc "select 1 from pg_roles where rolname='paper'")" ]]; then
    runuser -u postgres -- psql -qc "create role paper login password '$db_password'"
  else
    die "a PostgreSQL role named paper already exists; remove it or install by hand"
  fi
  runuser -u postgres -- createdb -O paper paper

  say "Writing the configuration"
  local url
  url="$(public_url)"
  (
    umask 077
    cat >"$ENV_FILE" <<EOF
PORT=$PORT
DATABASE_URL=postgres://paper:$db_password@localhost:5432/paper?sslmode=disable
AUTH_PROVIDER=local
AUTH_SESSION_SECRET=$(openssl rand -hex 32)
AUTH_PUBLIC_URL=$url
# Set to true once Paper is served over HTTPS (for example behind a reverse proxy).
AUTH_COOKIE_SECURE=false
ALLOWED_ORIGINS=$url
STORAGE_PROVIDER=filesystem
FILESYSTEM_STORAGE_PATH=$DIR/data/uploads
EOF
  )
  chmod 600 "$ENV_FILE"

  if [[ "${PAPER_NO_SYSTEMD:-0}" == "1" ]]; then
    say "Skipping the service (PAPER_NO_SYSTEMD=1). Start Paper with: set -a; . $ENV_FILE; set +a; $DIR/paper"
    return
  fi

  say "Starting the service"
  write_unit
  systemctl enable -q --now paper

  local token=""
  for _ in $(seq 1 30); do
    token="$(journalctl -u paper --no-pager -o cat 2>/dev/null | sed -n 's/.*setup token: //p' | tail -n1)"
    [[ -n "$token" ]] && break
    sleep 1
  done

  echo
  say "Paper is running at $url"
  if [[ -n "$token" ]]; then
    echo "    Open it and create the administrator with this setup token:"
    echo "    $token"
  else
    echo "    Open it and create the administrator. The setup token is in the log:"
    echo "    journalctl -u paper | grep 'setup token'"
  fi
  echo "    Configuration: $ENV_FILE   Update: $0 update"
}

update_paper() {
  [[ -f "$ENV_FILE" ]] || die "Paper is not installed in $DIR: run '$0' first"
  say "Updating Paper ($VERSION)"
  if [[ "${PAPER_NO_SYSTEMD:-0}" != "1" ]]; then systemctl stop paper; fi
  cp -p "$DIR/paper" "$DIR/paper.previous" 2>/dev/null || true
  install_binary
  if [[ "${PAPER_NO_SYSTEMD:-0}" != "1" ]]; then systemctl start paper; fi
  say "Now running: $("$DIR/paper" --version)"
}

case "${1:-install}" in
  install) install_paper ;;
  update) update_paper ;;
  *) die "usage: $0 [install|update]" ;;
esac
