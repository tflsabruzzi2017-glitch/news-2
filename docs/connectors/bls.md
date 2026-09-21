# BLS official-release connector

## Stage B status

The Bureau of Labor Statistics connector has completed the offline Stage B
access, persistence, and orchestration implementation. It is not
FIRST-DEPLOYMENT READY and has no live transport. Stage C deterministic
acceptance/Production-Shape Review and a separately authorized Stage D live
gate remain required.

The one runtime path is `bls_production_pipeline_v1`. It composes the frozen
Stage A BLS parser, identity, publication, revision, and mapper semantics with
the existing neutral transport, rate limiter, retry primitives, canonical
tables, failure tables, poll runs, and checkpoints.

## Official scopes and access policy

V1 has seven program Atom scopes: `empsit`, `cpi`, `ppi`, `jolts`, `eci`,
`prod2`, and `ximpim`. Scheduling-only scopes cover the release calendar, ICS
calendar, and Productivity and Costs schedule.

Defaults are one request/second, burst one, 20-second timeout, four total
attempts, and full-jitter backoff from 1 to 30 seconds. Ordinary RSS targets
five minutes; a proven release window may target 60 seconds from approximately
ten minutes before through twenty minutes after scheduled time; calendar
targets are six hours. These are targets, not guarantees. Every retry
reacquires the one BLS budget.

A required authoritative 403 opens BLS source access control and stops the
remaining required requests in that batch. Optional representation failures
are isolated. A 429 pauses the shared BLS budget, honoring valid `Retry-After`
or using a conservative 60-second pause. Unsafe redirects fail closed. Feed
404 is a source-configuration incident. A release-page 404 can preserve an
artifact only when every mandatory fact is independently proven; Atom
title/link alone is insufficient.

ETag and Last-Modified are transport-only validators stored per scope. A valid
304 completes the poll/checkpoint without parsing or canonical/provider writes.
Transport Last-Modified never becomes `published_at`.

## Migration and transactions

Migration `0003_bls_ingestion` adds only:

- `bls_scope_health` for BLS health, cadence, validators, and leases;
- `bls_discovery_receipts` with unique `(source_id, release_external_key)` and
  atomic minimum first observation;
- `bls_release_ledger` for current BLS processing outcome/canonical link;
- `bls_release_metadata` for versioned BLS evidence; and
- `bls_release_representations` for official representation metadata.

It adds no generic statistical release, revision, or governance table.
Canonical items/versions/observations/evidence and generic poll, checkpoint,
circuit, rate, quarantine, and dead-letter tables are reused.

One accepted artifact transaction contains receipt, canonical item, version,
observation, entity evidence, BLS metadata, representations, and ledger.
Poll completion atomically contains immutable historical poll evidence, latest
checkpoint, scope health, and lease release. Snapshot corruption and
dead-lettered operational failure do not advance checkpoints.

Receipt identity is resolved first. Atom IDs, rotating current URLs, calendar
UIDs, headlines, retrieval time, and importance never become receipt keys.
Concurrent observations converge to the earliest `first_observed_at` without
changing semantic publication time.

## Historical governed outcomes

`connector_poll_runs.response_counts` stores the BLS-only
`bls-poll-evidence-v1` envelope with `outcomeCounts` and `auditDecisions`.
The hard limits are 256 decisions and 128 KiB serialized UTF-8 per poll.
Overflow aborts completion/checkpoint advancement; nothing is truncated or
silently dropped. Legacy `{}` rows remain valid. Expected allowlist/bootstrap
exclusions fit this boundary, so Stage B required no decision table.

## Offline boundary and unresolved facts

Stage B used fake transports and accepted authentic Stage A fixtures. No BLS,
SEC, or Federal Reserve live request was made. Successful BLS runtime access,
actual Content-Type, redirects, ETag, Last-Modified, and conditional 304 remain
unresolved production observations for a separately authorized later gate.
