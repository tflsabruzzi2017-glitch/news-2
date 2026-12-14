# US Market News

Private development backup of the News project. The Codex project label is
`News`; the original local directory is named `News 2`. They are the same
project, not two repositories or worktrees.

## Project contents

- `packages/`, `apps/worker/`: the existing official-source connector platform.
- `test/fixtures/`: authenticated and synthetic test evidence; preserve these
  files and their manifests byte-for-byte.
- `mvp-experiment/`: the accepted static partner demo.
- `docs/`, `PRD.md`, `PROJECT_STRUCTURE.md`, `NEWS_SOURCES.md`: requirements,
  designs, implementation evidence, and plans.

Backup maintenance does not authorize implementation or live source access.
The official-source platform and MVP remain frozen. The unimplemented
three-source plan is retained in `docs/plans/` for continuity, not presented as
completed functionality.

## Restore on another device

After authenticating to GitHub with access to this private repository:

```sh
git clone https://github.com/tflsabruzzi2017-glitch/news-2.git
cd news-2
git switch codex/mvp-experiment
git branch -a
git log --all --oneline -10
```

Use the Node version in `.node-version` and the pnpm version in `package.json`.
Install dependencies from the committed lockfile, then run offline checks:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
node mvp-experiment/tests/smoke.mjs
node mvp-experiment/scripts/build.mjs
```

See [development instructions](docs/development.md) for runtime details and
[the demo README](mvp-experiment/README.md) for preview instructions. Dependencies
are intentionally not backed up. Restoring dependencies may require network
access; ordinary connector tests must remain offline.

## Safe backup workflow

- Keep the GitHub repository **Private**. Private visibility does not make it
  safe to commit credentials.
- Review `git status` and `git diff` before staging specific files. Do not use
  indiscriminate `git add .` when adding local evidence or configuration.
- Keep `.env`, keys, real credentials, local databases, logs, caches, generated
  output and `.superpowers/` local. Use sanitized configuration templates.
- Preserve source code, lockfiles, migrations, test fixtures and documentation.
- Scan new files and Git history for secrets before every upload. Stop if a
  real secret is found; revoke/rotate it and approve remediation separately.
- Use the dedicated `github-backup` remote. Do not overwrite another remote,
  force push, reset, rebase or merge merely to make a backup succeed.
- Commit reviewed work on its existing branch, then push branches and tags:

```sh
git remote -v
git push github-backup --all
git push github-backup --tags
```

For future worktrees, inspect `git worktree list` and back up each worktree's
reviewed changes on its own branch. A Git push does not include uncommitted or
ignored files. Recheck private visibility, remote SHA values, and a fresh clone
after important backups. GitHub backup is not an automatic recurring job.
