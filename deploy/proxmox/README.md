# Proxmox helper script (draft)

`ct/paper.sh` and `install/paper-install.sh` follow the layout of the
[community-scripts](https://github.com/community-scripts) helper scripts, so Paper can be
proposed there. They create a Debian LXC container with PostgreSQL and the Paper release
binary, run as a systemd service.

## Status

These two files have **not been run on a Proxmox host**. Their steps (PostgreSQL role and
database, checksum-verified binary, `.env` in `600`, setup token, update that keeps the
configuration) are the ones of [`scripts/install-paper.sh`](../../scripts/install-paper.sh),
which was tested in a Debian 13 container. What is not covered is the community-scripts
plumbing: `build.func`, the helper functions and the container creation. Only functions
seen in current community-scripts scripts are used (`check_for_gh_release`, `msg_info`,
`update_os`, `motd_ssh`, `customize`, `cleanup_lxc`...); the project's helpers for GitHub
releases and PostgreSQL were not used because their current signatures could not be checked.

## How it behaves, following the other helper scripts

- No administrator is asked for during install. The first person to open the page creates
  the administrator in a setup screen, with a one-time token the install saves in
  `/root/paper.creds` (it is also in `journalctl -u paper`).
- Configuration is `/opt/paper/.env`, readable by root only and loaded by systemd. Updates
  replace `/opt/paper/paper` and never touch the `.env` or `/opt/paper/data`. The previous
  binary stays as `/opt/paper/paper.previous`.
- Sign-in providers such as Keycloak are added afterwards from the admin screen
  (Account, Sign-in providers), not at install time.
- Behind a reverse proxy over HTTPS, set `AUTH_PUBLIC_URL`, `ALLOWED_ORIGINS` and
  `AUTH_COOKIE_SECURE=true` in `/opt/paper/.env`, then `systemctl restart paper`.

## Before submitting

- Cut a Paper release that includes the first-run setup (v0.5.0 or later). With v0.4.0 the
  install would give an instance without an administrator.
- Run both scripts on a real Proxmox host, as the unprivileged container they create.
- Follow the current contribution guide of community-scripts. New scripts start in their
  development repository (DevScripts, formerly ProxmoxVED), with the metadata JSON the
  project asks for, and move to the main repository after testing.
