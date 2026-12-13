#!/usr/bin/env bash
_cs_boot="${COMMUNITY_SCRIPTS_CORE_DIR:-$(dirname "${BASH_SOURCE[0]}")/../../core}/core/build.func"
source "$_cs_boot" 2>/dev/null || source <(curl -fsSL "${COMMUNITY_SCRIPTS_CORE_URL:-https://raw.githubusercontent.com/community-scripts/core/main}/core/build.func")
# Copyright (c) 2021-2026 community-scripts ORG
# Author: axelfrache
# License: MIT | https://github.com/community-scripts/ProxmoxVE/raw/main/LICENSE
# Source: https://github.com/axelfrache/paper

# DRAFT: not run on a Proxmox host yet. See ../README.md.

APP="Paper"
var_tags="${var_tags:-notes;productivity}"
var_cpu="${var_cpu:-1}"
var_ram="${var_ram:-1024}"
var_disk="${var_disk:-4}"
var_os="${var_os:-debian}"
var_version="${var_version:-13}"
var_arm64="${var_arm64:-yes}"
var_unprivileged="${var_unprivileged:-1}"

header_info "$APP"
variables
color
catch_errors

function update_script() {
  header_info
  check_container_storage
  check_container_resources
  if [[ ! -x /opt/paper/paper ]]; then
    msg_error "No ${APP} Installation Found!"
    exit
  fi
  if check_for_gh_release "paper" "axelfrache/paper"; then
    msg_info "Stopping Service"
    systemctl stop paper
    msg_ok "Stopped Service"

    msg_info "Updating ${APP}"
    ARCH="$(dpkg --print-architecture)"
    BASE="https://github.com/axelfrache/paper/releases/latest/download"
    WORK="$(mktemp -d)"
    curl -fsSL -o "${WORK}/paper-linux-${ARCH}" "${BASE}/paper-linux-${ARCH}"
    curl -fsSL -o "${WORK}/sha256sums.txt" "${BASE}/sha256sums.txt"
    if (cd "$WORK" && grep " paper-linux-${ARCH}\$" sha256sums.txt | sha256sum -c --quiet -); then
      # The configuration in /opt/paper/.env and the data are left alone.
      cp -p /opt/paper/paper /opt/paper/paper.previous
      install -m 0755 "${WORK}/paper-linux-${ARCH}" /opt/paper/paper
      msg_ok "Updated ${APP}"
    else
      msg_error "The download does not match its checksum, keeping the current version"
    fi
    rm -rf "$WORK"

    msg_info "Starting Service"
    systemctl start paper
    msg_ok "Started Service"
    msg_ok "Updated successfully!"
  fi
  exit
}

start
build_container
description

msg_ok "Completed successfully!\n"
echo -e "${CREATING}${GN}${APP} setup has been successfully initialized!${CL}"
echo -e "${INFO}${YW}Open it and create the administrator with the setup token saved in /root/paper.creds inside the container:${CL}"
echo -e "${GATEWAY}${BGN}http://${IP}:8080${CL}"
