<!--
- What is this PR solving? Write a clear and concise description.
- Reference the issues it solves (e.g. `fixes #123`).
- What other alternatives have you explored?
- Are there any parts you think require more attention from reviewers?
- For UI changes, add a screenshot or a short recording (light and dark themes if relevant).

The PR is squash-merged and its title becomes the commit on `main`, so use a
Conventional Commits title with a scope when one fits, e.g.
`feat(offline): create notes while offline`.
Types: feat, fix, perf, refactor, docs, test, deps, chore, ci, style.

Also, please make sure you do the following:

- Read the Contributing Guidelines at https://github.com/axelfrache/paper/blob/main/CONTRIBUTING.md.
- Check that there isn't already a PR that solves the problem the same way. If you find a duplicate, please help us review it. If you've solved it in a different way, clarify what is different and link the other PRs in the PR description.
- Update the corresponding documentation if needed (README, `.env.example` and `docker-compose.yml` for configuration changes).
- Include relevant tests that fail without this PR but pass with it. If the tests are not included, explain why.
- Run the checks: `go build ./... && go vet ./... && gofmt -l . && go test ./...` from `backend/`, and `pnpm run build && pnpm run test && pnpm run format:check` from `frontend/`.

Thank you for contributing to Paper!
-->
