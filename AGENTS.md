# Paper agent guide

Paper is a self-hosted notes app: a Go API (ports and adapters) and a React + Vite frontend, shipped as one binary. This guide is for AI coding agents.

**Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) first.** It covers setup, project layout and conventions. This file only adds what an agent needs on top of it.

## How to work

**Think before coding.**

- State your assumptions. If something is unclear or several readings are possible, ask instead of picking silently.
- If a simpler approach exists, say so.

**Keep it simple.**

- Write the minimum code that solves the problem. Nothing speculative: no extra features, no abstraction for a single use, no configurability nobody asked for, no error handling for impossible cases.

**Make surgical changes.**

- Every changed line must trace back to the request. Do not "improve" adjacent code, comments or formatting, and do not refactor what is not broken.
- Match the style of the surrounding code, even if you would do it differently.
- Remove the imports, variables and functions that _your_ change made unused. Mention unrelated dead code instead of deleting it.

**Work toward a check you can run.**

- Turn the task into something verifiable: reproduce a bug with a failing test, then make it pass; for a refactor, tests pass before and after.
- For multi-step work, state a short plan with a check for each step.

## Verify before saying "done"

```bash
# from backend/
go build ./... && go vet ./... && gofmt -l . && go test ./...

# from frontend/
pnpm run build && pnpm run test && pnpm run format:check
```

`gofmt -l .` must print nothing. Fix formatting with `gofmt -w .` and `pnpm run format`.

Some PostgreSQL tests only run when `PAPER_ACCOUNT_TEST_DATABASE_URL` or `PAPER_FOLDER_TEST_DATABASE_URL` is set. They **recreate tables**: only point them at a disposable database, never at one that holds real notes.

## Architecture rules

- Business logic lives in `backend/internal/core` (`domain`, `port`, `service`), never in an adapter.
- A new integration is an adapter in `backend/internal/adapter/outbound/` behind an existing port. A new capability is a port, a service, and the adapters that implement it.
- Service tests use the in-memory adapters (`adapter/outbound/memory`) so they run without a database.
- Frontend: UI in `src/components` and `src/features`, everything that is not UI in `src/lib`. Tests sit next to the code (`*_test.go`, `*.test.ts(x)`).
- A change to configuration touches `.env.example`, `docker-compose.yml` and the README together.

## Comments

Write few comments, and only relevant ones. These rules apply to every comment you add, including incidental ones.

- A comment states something the reader cannot recover from the code. If a name or a type already says it, do not write it. Prefer a clearer name over a comment.
- Explain _why_ (a non-obvious constraint, a workaround, a decision that would surprise), not _what_. Do not paraphrase the code, narrate steps, or add section separators.
- Write for someone reading the code months later, with no access to this conversation or the diff. Never narrate history ("now", "previously", "no longer") and never address the reviewer.
- No commented-out code: git keeps the history.
- No `TODO` without a linked issue.
- A workaround points to the issue or PR that motivates it.
- Go doc comments on exported symbols are welcome when they add what the name does not (contract, edge cases). Do not add them everywhere.

## Git, issues and pull requests

- Never push to `main`. Work on a branch (`feat/...`, `fix/...`, `docs/...`).
- Commit messages and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/) with a scope when one fits (`feat(offline): ...`). Release notes are generated from them, and PRs are squash-merged so the PR title becomes the commit on `main`.
- Do not add `Co-Authored-By` lines to commits.
- Before opening a PR or an issue, read [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md) or the matching form in [`.github/ISSUE_TEMPLATE/`](./.github/ISSUE_TEMPLATE) and follow its sections. `gh` does not apply them by itself: pass the body with `--body-file`.
- Only file an issue for a bug met in real use, with a reproduction. If you notice a possible bug while reading the code, tell the user instead of filing it.
- Do not run the **Create Release** workflow or touch version numbers unless asked.

## Environment

- Do not commit `.env` or any secret. Do not paste secrets into issues, PRs or logs.
- Use `docker compose up --build` or the dev servers described in `CONTRIBUTING.md`. Do not start another web server by hand to test the app, and do not leave servers running when you are done.
- Leave untracked files you did not create alone (scratch folders, release notes drafts).

## Things that are easy to get wrong

- `AUTH_PROVIDER=dev` (the default) gives a single user with no login. Use `local` with an `AUTH_SESSION_SECRET` to test accounts, sessions, first-run setup and the admin screens.
- Offline mode and sync (IndexedDB cache, "Not synced" marker, merge and "(conflict copy)" notes) have subtle rules. Read the "Offline use" section of the README before touching `frontend/src/lib` sync code or the note version checks on the API.
- AI is disabled unless `AI_PROVIDER` is set. Notes are only sent to a provider when one is configured; keep it that way.
