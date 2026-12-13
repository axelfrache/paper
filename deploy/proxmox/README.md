# Proxmox helper script (community-scripts)

`ct/paper.sh`, `install/paper-install.sh` and `json/paper.json` are written for the
[community-scripts](https://community-scripts.org/docs) project, following its coding
rules: its release, PostgreSQL and update helpers, no custom downloads, no service user,
secrets generated at install time and kept in the app's own `.env`.

They have **not been run through the community-scripts framework yet**. The steps they
replace were tested on a real Proxmox host with [`scripts/install-paper.sh`](../../scripts/install-paper.sh),
which stays the way to install Paper on a Debian machine today.

## Before proposing it

The project's pull request template requires, for every new app: **at least 6 months old,
actively maintained, 1,000+ GitHub stars, official release tarballs**, and warns that not
all scripts are accepted. Requests below those thresholds need a written justification and a
maintainer decision. Paper was created in November 2026, so it does not meet them yet.
Check the current wording before submitting.

## Test it from a fork

1. Fork `community-scripts/DevScripts` (new scripts start there, not in ProxmoxVE), clone it
   and create a branch.
2. Copy `ct/paper.sh`, `install/paper-install.sh` and `json/paper.json` into the same paths.
3. Push the branch, then on the Proxmox host:

```bash
export COMMUNITY_SCRIPTS_URL=https://raw.githubusercontent.com/<you>/DevScripts/<branch>
bash -c "$(curl -fsSL "$COMMUNITY_SCRIPTS_URL/ct/paper.sh")"
```

Both lines are needed. Nothing in the scripts has to be edited to point at the fork.

## What to check on the first real run

- `setup_postgresql_db` creates the `paper` role with enough rights on its database for Paper
  to create its tables (`PG_DB_SCHEMA_PERMS` is set for that). If the service fails at start,
  `journalctl -u paper` shows a permission error on the schema.
- `fetch_and_deploy_gh_release ... singlefile` leaves the binary at `/opt/paper/paper` and
  executable, and `arch_resolve` picks `amd64` or `arm64` to match the release assets.
- The service starts, the page answers on port 8080 and `journalctl -u paper` shows the setup token.
- The `update` command run right after the install reports nothing to do, and updates
  cleanly after a new release.
- The metadata JSON: the category id (0 is Miscellaneous, pick the closest one in the
  project's list), the `notes` format and `date_created` (set it to the submission date).
