<div align="center">

# Paper

**A self-hosted notes app with a WYSIWYG Markdown editor, editable diagrams, and optional AI.**

[![CI](https://github.com/axelfrache/paper/actions/workflows/ci.yml/badge.svg)](https://github.com/axelfrache/paper/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/axelfrache/paper)](https://github.com/axelfrache/paper/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Configuration](#configuration) · [Development](#development)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="frontend/public/landing/editor-dark.webp">
  <img src="frontend/public/landing/editor-light.webp" alt="The Paper editor">
</picture>

</div>

## Quick start

Requires Docker and Docker Compose:

```bash
cp .env.example .env
docker compose up --build
```

Open [localhost:5173](http://localhost:5173). The same application and API are also exposed on port `8080`, and the health endpoint is `/api/health`.

Compose runs Paper and PostgreSQL, with persistent volumes for notes and uploaded images. Stop with `docker compose down`: adding `-v` deletes those volumes.

## Features

| | |
| --- | --- |
| **Editor** | WYSIWYG Markdown with image uploads and undo. |
| **Organization** | Folders, tags, and search. |
| **Diagrams** | Flat and isometric diagrams drawn directly in a note, or generated from a description with AI. |
| **Ask Paper** | Ask about a note, selected text, or your whole library: summarize, extract tasks, or rewrite while preserving diagrams. Applying a response is explicit, supports undo, and checks for conflicting edits. |
| **Offline** | Installable as a PWA. Notes stay readable and editable without a connection, and changes are reconciled when it returns (see [Offline use](#offline-use)). |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="frontend/public/landing/hero-dark.gif">
  <img src="frontend/public/landing/hero-light.gif" alt="Editing a note, drawing a diagram, and asking Paper about it">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="frontend/public/landing/diagram-dark.webp">
  <img src="frontend/public/landing/diagram-light.webp" alt="An isometric diagram inside a note">
</picture>

## Configuration

See [.env.example](.env.example) for all settings. Docker Compose reads `.env`: when running the binary directly, export the required environment variables yourself.

| Area | Settings |
| --- | --- |
| Database | `DATABASE_URL` (provided by Compose) |
| Authentication | `AUTH_PROVIDER`: `dev`, `local`, or `oidc` |
| Images | `STORAGE_PROVIDER`: `filesystem` (default) or `s3` |
| AI | `AI_PROVIDER`: unset (disabled), `ollama`, `openai-compatible`, or `ai-gateway`, with `AI_BASE_URL`, `AI_MODEL`, and `AI_API_KEY` as needed |

> [!WARNING]
> The default `dev` authentication provides a single local user without login. For a public deployment, use `local` or `oidc`, set a strong `AUTH_SESSION_SECRET`, configure `AUTH_PUBLIC_URL`, and enable `AUTH_COOKIE_SECURE` over HTTPS. OIDC also requires the identity-provider settings listed in `.env.example`.

With `AUTH_PROVIDER=local`, a fresh instance asks for its first administrator: open Paper and use the setup token printed in the server log. Administrators then manage accounts from **Account → Administration** (add a user with a generated password or invite them with a link, promote, disable, reset a password, delete, open or close sign-ups). Administrators can also add OpenID Connect providers (Keycloak, Authentik, Google…) from **Account → Administration → Sign-in**: set the issuer URL, client ID and secret, register the redirect URI the form shows, and optionally map a role claim to the administrator role. People then get a "Continue with…" button on the sign-in screen. Sessions opened through a provider last 24 hours by default (`AUTH_PROVIDER_SESSION_HOURS`), because Paper cannot know when the provider disables someone; a password sign-in lasts 30 days. Signing out of Paper also ends the session at the provider when it has a logout page; for Keycloak, add your Paper address to the client's valid post logout redirect URIs so the browser can come back. Client secrets are encrypted with a key derived from `AUTH_SESSION_SECRET`, so changing that secret means entering them again. If every administrator is locked out, `paper admin recover <email>` makes an account an enabled administrator again with a new password.

### Sign in through a proxy

When Paper sits behind a proxy that adds a signed JWT to every request, such as Teleport application access, Cloudflare Access or Pomerium, people can open Paper already signed in, as Grafana does with `auth.jwt`. It needs `AUTH_PROVIDER=local` and these settings:

| Setting | Meaning | Teleport |
| --- | --- | --- |
| `AUTH_JWT_HEADER` | Header carrying the JWT. Setting it turns the feature on. | `Teleport-Jwt-Assertion` |
| `AUTH_JWT_JWKS_URL` | Where the proxy publishes its signing keys. | `https://<proxy>/.well-known/jwks.json` |
| `AUTH_JWT_ISSUER` | Expected `iss` claim. | The cluster name, without `https://` |
| `AUTH_JWT_AUDIENCE` | Expected `aud` claim, so a token issued for another application is refused. | The application's `uri` in Teleport |
| `AUTH_JWT_EMAIL_CLAIM` | Claim holding the email (`email` by default). Dotted paths reach nested claims. | `username`, or `traits.email` when the SSO connector maps it |
| `AUTH_JWT_EMAIL_DOMAIN` | Completes a claim value without `@` into an email. | Your users' domain |
| `AUTH_JWT_NAME_CLAIM`, `AUTH_JWT_ROLES_CLAIM` | Claims for the display name (`name`) and the roles (`roles`). | Defaults |
| `AUTH_JWT_ADMIN_ROLES` | Roles, comma-separated, that make someone an administrator. | For example `global-admin` |
| `AUTH_JWT_AUTO_CREATE` | Create an account for someone Paper does not know yet (off by default). | |
| `AUTH_JWT_ALLOWED_DOMAINS` | Email domains allowed to sign in, comma-separated; empty allows all. | |

Accounts are matched by email, so an existing account, the first administrator's included, is used as soon as its owner comes through the proxy. Until that first administrator exists, the proxy signs nobody in. Sessions last `AUTH_PROVIDER_SESSION_HOURS` and Sign out is hidden, since the proxy would sign the person in again on the next request. A JWT that does not verify is ignored and logged, and password sign-in keeps working, so a misconfigured proxy does not lock administrators out.

To read the claims your proxy sends, point the application at a page that prints request headers (for example `traefik/whoami`) for a moment and decode the JWT. Teleport's `iss` is its cluster name and its `aud` is the application's `uri`, neither of which appears in `/.well-known/openid-configuration`.

### AI

Ask Paper uses chat completions with tool calling and JSON-schema responses on `openai-compatible` and `ai-gateway`, so the chosen model must support both. In the all-notes scope the model searches and reads notes through read-only tools that Paper runs with the current user's permissions, and only quoted passages found in what was actually sent are shown. `ollama` keeps the single-prompt behaviour.

With `ai-gateway`, use a gateway version that exposes `GET /v1/capabilities` (client-managed tools): Paper refuses to send notes to an older one.

Conversations stay in memory until reload and responses do not stream.

### Install on a Debian machine

[`scripts/install-paper.sh`](scripts/install-paper.sh) installs PostgreSQL, the release binary and a systemd service on Debian or Ubuntu (a Proxmox container, a VM, a VPS), with `AUTH_PROVIDER=local` and a generated secret. The configuration goes to `/opt/paper/.env`, readable by root only, and `install-paper.sh update` replaces the binary without touching it. The files for a Proxmox helper script are in [`deploy/proxmox`](deploy/proxmox).

### S3 image storage

To try the bundled Garage service, which provisions its own bucket and access key, first put your own credentials in `.env` (the commands are in `.env.example`), then:

```bash
docker compose -f docker-compose.yml -f docker-compose.s3.yml up --build
```

For another S3-compatible service, set `STORAGE_PROVIDER=s3` and configure `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, and `S3_REGION`. Switching providers does not migrate existing images.

## Offline use

The app shell, your notes and folders are kept in the browser (IndexedDB) and cleared on sign-out. Without a connection you can open, edit, create, move and delete notes. Unsent changes are marked "Not synced" and sent on their own once the server is reachable, retrying every 15 seconds.

If a note was also changed elsewhere in the meantime, Paper merges the two versions when they touched different parts: text by patches, tags by additions and removals. When both sides changed the same passage or the title, your version is saved as a separate "(conflict copy)" note, so nothing is overwritten.

Not available offline: images, AI, sharing, and restoring a note you deleted that the server already knew.

## How it works

```mermaid
flowchart LR
    Browser["React + Vite frontend"] -->|/api| API["Go API"]
    API --> DB[("PostgreSQL")]
    API --> Images[("Filesystem or S3")]
    API -.->|optional| AI["Ollama, OpenAI-compatible, AI gateway"]
```

- **One binary.** Production serves the API and the embedded frontend together.
- **Ports and adapters.** Business logic lives in `backend/internal/core`, HTTP and storage integrations in `backend/internal/adapter`, and wiring in `backend/cmd/api`.
- **Pluggable.** Authentication, image storage, and AI providers are selected through environment variables.

## Development

Requires **Go 1.26**, **Node.js 24–26**, **pnpm 12.3.4**, and a reachable PostgreSQL database. Export `DATABASE_URL` and any other required configuration before starting the backend.

Run in separate terminals:

```bash
cd backend
go run ./cmd/api
```

```bash
cd frontend
pnpm install
pnpm run dev
```

Vite serves the frontend on `http://localhost:5173` and proxies `/api` to the backend on port `8080`. Set `ALLOWED_ORIGINS` to include your frontend origin. Local image storage defaults to `data/uploads` outside Compose.

To build a standalone binary (Node.js and pnpm are needed only at build time, PostgreSQL is still required at runtime):

```bash
./scripts/build-standalone.sh
./backend/bin/paper
```

`./backend/bin/paper --version` prints the version. Release builds take it from the tag (`PAPER_VERSION=v0.4.0 ./scripts/build-standalone.sh`); a plain build reports `dev`.

### Checks

```bash
# from backend/
go build ./... && go vet ./... && gofmt -l . && go test ./...

# from frontend/
pnpm run build && pnpm run test && pnpm run format:check
```

Use `gofmt -w .` or `pnpm run format` to format code. CI runs the same checks.

### Releases

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`, `docs`...): the release notes are generated from them. Bump `frontend/package.json` on `main`, then run the **Create Release** workflow with the new version (`0.5.0`, without the `v`). Tick `dry_run` first to preview the notes in the run summary without creating anything. The workflow tags `main`, publishes the release, and triggers CI on the tag to build the Docker image and attach the binaries.

The folder storage integration test requires `PAPER_FOLDER_TEST_DATABASE_URL` pointing to a **disposable PostgreSQL database**: it recreates the notes, images, and folders tables.

## License

[MIT](LICENSE) · Copyright © 2026 Axel Frache.
