# SEC EDGAR Stage F release-candidate evidence

Date: 2026-08-13

Scope: Step 4.1 deterministic acceptance only

Candidate base: `60fc74a` plus the staged Stage F artifacts

Live SEC access: disabled; Task 20 not run

## Candidate construction

The candidate was exported from Git's index with `git checkout-index --all`
into a new temporary directory. The export contained only tracked files plus the
three staged Stage F artifacts, so it did not inherit the workspace's
`node_modules`, local databases, generated test state, coverage output, or
untracked `.superpowers/` directory.

## Exact verification commands

```sh
pnpm install --frozen-lockfile
test ! -e "$SEC_RC_DB"
pnpm db:migrate --database "$SEC_RC_DB"
# node:sqlite equivalent of the approved SQLite checks:
PRAGMA foreign_key_check;
PRAGMA integrity_check;
SELECT version FROM schema_migrations ORDER BY version;
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration
pnpm test:contract
pnpm test:acceptance
pnpm verify
git diff --check
git status --short
pnpm exec vitest run --coverage
```

All test and verification commands ran with `CI=true` and
`SEC_EDGAR_LIVE_ENABLED` unset/empty. The frozen install used only the committed
lockfile; package-registry access was permitted solely to materialize the exact
development dependencies in the clean export.

## Results

- Frozen install: PASS, lockfile current, 197 packages materialized, no lockfile
  change.
- Migration from zero: PASS; the database path did not exist before the
  committed migration command ran.
- Foreign-key check: PASS, zero rows.
- Integrity check: PASS, `ok`.
- Migration versions: PASS, `0001_sec_edgar_ingestion`.
- Formatting: PASS.
- Lint: PASS.
- TypeScript: PASS.
- Unit: PASS, 133 tests in 12 files.
- Integration: PASS, 55 tests in 12 files.
- Contract: PASS, 8 tests in 3 files.
- Acceptance: PASS, 15 tests in 1 file, explicitly named AC-01 through AC-15.
- Full `pnpm verify`: PASS, 211 tests in 28 files.
- Coverage: PASS, 91.32% statements, 85.40% branches, 96.96% functions,
  92.60% lines.
- Whitespace/diff check: PASS.
- Indexed candidate review: PASS; only the four documented Stage F artifacts
  were included.
- Post-commit clean-tree review: required immediately after the focused Stage F
  commit; the pre-existing untracked `.superpowers/` directory remains outside
  the candidate and commit.

The first zero-state verification assertion expected numeric migration version
`1`; the committed runner correctly records the canonical string
`0001_sec_edgar_ingestion`. The assertion—not the migration or schema—was
corrected, and the migration plus all checks were rerun against a second new
database path. No implementation or architecture change resulted.
