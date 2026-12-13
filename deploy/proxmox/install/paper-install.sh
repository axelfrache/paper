#!/usr/bin/env bash

# Copyright (c) 2021-2026 community-scripts ORG
# Author: axelfrache (axelfrache)
# License: MIT | https://github.com/community-scripts/ProxmoxVE/raw/main/LICENSE
# Source: https://github.com/axelfrache/paper

source /dev/stdin <<<"$FUNCTIONS_FILE_PATH"
color
verb_ip6
catch_errors
setting_up_container
network_check
update_os

PG_VERSION="17" setup_postgresql
PG_DB_NAME="paper"
PG_DB_USER="paper"
PG_DB_SCHEMA_PERMS="true"
setup_postgresql_db

fetch_and_deploy_gh_release "paper" "axelfrache/paper" "singlefile" "latest" "/opt/paper" "paper-linux-$(arch_resolve)"

msg_info "Configuring Paper"
mkdir -p /opt/paper/data/uploads
cat <<EOF >/opt/paper/.env
PORT=8080
DATABASE_URL=postgresql://${PG_DB_USER}:${PG_DB_PASS}@localhost:5432/${PG_DB_NAME}?sslmode=disable
AUTH_PROVIDER=local
AUTH_SESSION_SECRET=$(openssl rand -hex 32)
AUTH_PUBLIC_URL=http://${LOCAL_IP}:8080
AUTH_COOKIE_SECURE=false
ALLOWED_ORIGINS=http://${LOCAL_IP}:8080
STORAGE_PROVIDER=filesystem
FILESYSTEM_STORAGE_PATH=/opt/paper/data/uploads
EOF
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
User=root
WorkingDirectory=/opt/paper
EnvironmentFile=/opt/paper/.env
ExecStart=/opt/paper/paper
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl enable -q --now paper
msg_ok "Created Service"

motd_ssh
customize
cleanup_lxc
