#!/usr/bin/env bash

# Copyright (c) 2021-2026 community-scripts ORG
# Author: axelfrache
# License: MIT | https://github.com/community-scripts/ProxmoxVE/raw/main/LICENSE
# Source: https://github.com/axelfrache/paper

# DRAFT: not run on a Proxmox host yet. See ../README.md.

source /dev/stdin <<<"$FUNCTIONS_FILE_PATH"
color
verb_ip6
catch_errors
setting_up_container
network_check
update_os

msg_info "Installing Dependencies"
apt-get install -y postgresql curl ca-certificates openssl >/dev/null
msg_ok "Installed Dependencies"

msg_info "Setting up PostgreSQL"
DB_PASSWORD="$(openssl rand -hex 24)"
runuser -u postgres -- psql -qc "create role paper login password '${DB_PASSWORD}'"
runuser -u postgres -- createdb -O paper paper
msg_ok "Set up PostgreSQL"

msg_info "Installing Paper"
ARCH="$(dpkg --print-architecture)"
BASE="https://github.com/axelfrache/paper/releases/latest/download"
WORK="$(mktemp -d)"
curl -fsSL -o "${WORK}/paper-linux-${ARCH}" "${BASE}/paper-linux-${ARCH}"
curl -fsSL -o "${WORK}/sha256sums.txt" "${BASE}/sha256sums.txt"
(cd "$WORK" && grep " paper-linux-${ARCH}\$" sha256sums.txt | sha256sum -c --quiet -)
useradd --system --home-dir /opt/paper --shell /usr/sbin/nologin paper
mkdir -p /opt/paper/data/uploads
install -m 0755 "${WORK}/paper-linux-${ARCH}" /opt/paper/paper
chown -R paper:paper /opt/paper/data
rm -rf "$WORK"
msg_ok "Installed Paper"

msg_info "Configuring Paper"
IP="$(hostname -I | awk '{print $1}')"
(
  umask 077
  cat <<EOF >/opt/paper/.env
PORT=8080
DATABASE_URL=postgres://paper:${DB_PASSWORD}@localhost:5432/paper?sslmode=disable
AUTH_PROVIDER=local
AUTH_SESSION_SECRET=$(openssl rand -hex 32)
AUTH_PUBLIC_URL=http://${IP}:8080
# Set to true once Paper is served over HTTPS (for example behind a reverse proxy).
AUTH_COOKIE_SECURE=false
ALLOWED_ORIGINS=http://${IP}:8080
STORAGE_PROVIDER=filesystem
FILESYSTEM_STORAGE_PATH=/opt/paper/data/uploads
EOF
)
chmod 600 /opt/paper/.env
msg_ok "Configured Paper"

msg_info "Creating Service"
cat <<EOF >/etc/systemd/system/paper.service
[Unit]
Description=Paper
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=paper
Group=paper
WorkingDirectory=/opt/paper
EnvironmentFile=/opt/paper/.env
ExecStart=/opt/paper/paper
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/paper/data

[Install]
WantedBy=multi-user.target
EOF
systemctl enable -q --now paper
msg_ok "Created Service"

# Paper prints a one-time token to its log while it has no account. The first
# person to open the page needs it to become the administrator.
SETUP_TOKEN=""
for _ in $(seq 1 30); do
  SETUP_TOKEN="$(journalctl -u paper --no-pager -o cat | sed -n 's/.*setup token: //p' | tail -n1)"
  [[ -n "$SETUP_TOKEN" ]] && break
  sleep 1
done
{
  echo "Paper"
  echo "URL: http://${IP}:8080"
  echo "Setup token (valid until the administrator account exists): ${SETUP_TOKEN}"
  echo "Configuration: /opt/paper/.env"
} >~/paper.creds
chmod 600 ~/paper.creds

motd_ssh
customize
cleanup_lxc
