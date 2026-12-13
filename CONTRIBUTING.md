# Contributing to Paper

Issues and pull requests are welcome. This guide gets you from a fresh clone to a merged change.

## Reporting a problem

Open an [issue](https://github.com/axelfrache/paper/issues) and include:

- the Paper version (`paper --version`, or the version shown in the app) and how you run it (Docker Compose, standalone binary, dev servers);
- the providers in use: `AUTH_PROVIDER`, `STORAGE_PROVIDER`, `AI_PROVIDER`;
- what you did, what you expected, and what happened, with the browser console or backend logs if there are any;
- for offline or sync problems, whether the note shows "Not synced" and which browser you use.

Never paste secrets: strip `AUTH_SESSION_SECRET`, `AI_API_KEY`, S3 keys and database URLs from what you share. For a security vulnerability, do not open a public issue; contact the maintainer privately.

## Getting the code

```bash
git clone https://github.com/axelfrache/paper.git
cd paper
cp .env.example .env
```

## Running Paper

### With Docker Compose

The quickest way to try a change end to end. It starts PostgreSQL and Paper, rebuilt from your tree:

```bash
docker compose up --build
```

Open [localhost:5173](http://localhost:5173). To also test S3 image storage with the bundled Garage service:

```bash
docker compose -f docker-compose.yml -f docker-compose.s3.yml up --build
```

### With the dev servers

Use this for day-to-day work: hot reload on the frontend, fast restarts on the backend. You need **Go 1.26**, **Node.js 24–26** (see [`frontend/.node-version`](frontend/.node-version)), **pnpm 12.3.4**, and a reachable PostgreSQL database. The easiest source of one is the Compose service:

```bash
docker compose up -d postgres
```

It has no published port by default, so either add `ports: ["5432:5432"]` in a local `docker-compose.override.yml` or point `DATABASE_URL` at any PostgreSQL you already have. Then, in two terminals:

```bash
# backend/
export DATABASE_URL="postgres://paper:paper@localhost:5432/paper?sslmode=disable"
export ALLOWED_ORIGINS="http://localhost:5173"
go run ./cmd/api
```

```bash
# frontend/
pnpm install
pnpm run dev
```

Vite serves the frontend on `http://localhost:5173` and proxies `/api` to the backend on port `8080`. All configuration is documented in [`.env.example`](.env.example) and the README's [Configuration](README.md#configuration) section.

The default `dev` authentication gives you a single local user without login. Use `AUTH_PROVIDER=local` (with an `AUTH_SESSION_SECRET`) when your change touches accounts, sessions or the admin screens.

To produce the single binary that production uses:

```bash
./scripts/build-standalone.sh
./backend/bin/paper
```

## Finding your way

- `backend/`: the Go API, built with ports and adapters.
  - `internal/core/domain`: entities and rules, no I/O.
  - `internal/core/port`: the interfaces the core needs (repositories, auth, storage, AI).
  - `internal/core/service`: the use cases (notes, folders, sharing, auth, admin, assistant...).
  - `internal/adapter/inbound/http`: HTTP handlers and the server.
  - `internal/adapter/outbound/`: implementations of the ports: `postgres`, `auth`, `ai`, `filesystem`, `s3`, `linkpreview`, `memory` (in-memory, for tests and `dev`).
  - `internal/config`: environment parsing.
  - `cmd/api`: wiring, and the entry point. `cmd/storage-audit`: a maintenance tool.
- `frontend/`: React + Vite + TypeScript.
  - `src/components`: UI components, each with its `*.test.tsx` next to it.
  - `src/features`: larger features (the note editor, for example).
  - `src/lib`: API client, offline sync, autosave, diagram logic and other non-UI code.
  - `src/pages`, `src/types`, `src/test`: pages, shared types, test setup.
  - `public/`: static assets and the PWA files.
- `scripts/`: build scripts. `services/garage/`: the S3 test service.
- `.github/workflows/`: CI and the release workflow.

Rule of thumb: business logic goes in `core`, never in an adapter. A new integration is a new adapter behind an existing port; a new capability is a port plus a service plus the adapters that implement it.

## Making a change

1. Open an issue first for anything beyond a small fix, so the direction is agreed before you spend time on it.
2. Branch off `main` (`feat/...`, `fix/...`, `docs/...`).
3. Keep the change focused. Unrelated clean-ups go in their own pull request.
4. Add or update tests. Backend services have table-style tests next to the code (`*_test.go`, using the `memory` adapters); frontend components and libraries use Vitest and Testing Library (`*.test.ts(x)`).
5. If you change configuration, update `.env.example`, `docker-compose.yml` and the README together.
6. If you change user-visible behaviour, update the README.

### Checks

Run these before pushing. CI runs the same ones.

```bash
# from backend/
go build ./... && go vet ./... && gofmt -l . && go test ./...

# from frontend/
pnpm run build && pnpm run test && pnpm run format:check
```

`gofmt -l .` must print nothing; fix it with `gofmt -w .`. For the frontend use `pnpm run format`.

Some PostgreSQL tests only run when a database is provided. They are skipped otherwise, and CI runs the account ones against a PostgreSQL service:

```bash
PAPER_ACCOUNT_TEST_DATABASE_URL=postgres://... go test ./internal/adapter/outbound/postgres ./cmd/storage-audit -run "TestAccount|TestStorageAudit"
```

`PAPER_FOLDER_TEST_DATABASE_URL` enables the folder storage test. Both **recreate tables**: point them at a disposable database, never at one holding notes you care about.

## Commits and pull requests

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) with a scope when one fits:

```
feat(offline): create notes while offline
fix(ai): drop unverifiable citations instead of failing the answer
docs: restructure README
```

Use `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `deps`, `chore`, `ci` or `style`. This is not cosmetic: the release notes are generated from these messages (see [`cliff.toml`](cliff.toml)), so a clear message becomes a clear changelog line. Write it in the imperative and describe the change, not the file.

Pull requests are squash-merged, and the PR title becomes the commit on `main`: give it a Conventional Commits title and the PR number is appended for you. Fill in what changed and why, how you tested it, and add a screenshot or short recording for UI changes (light and dark themes if it applies). CI must be green before review.

### Templates

Issues and pull requests have templates in [`.github/`](.github): [bug report](.github/ISSUE_TEMPLATE/bug_report.yml), [feature request](.github/ISSUE_TEMPLATE/feature_request.yml) and the [pull request template](.github/PULL_REQUEST_TEMPLATE.md). GitHub fills them in from the web UI. From the command line or an automated agent, `gh pr create` and `gh issue create` do not apply them on their own: read the template file and follow its sections in the body (`gh pr create --title "..." --body-file ...`).

## Releases

Maintainers only. Bump `frontend/package.json` on `main`, then run the **Create Release** workflow with the new version (`0.5.0`, without the `v`). Tick `dry_run` first to preview the generated notes. The workflow tags `main`, publishes the release, and CI on the tag builds the Docker image and attaches the binaries.

## License

By contributing, you agree that your contributions are licensed under the project's [MIT license](LICENSE).
