import type {
  CheckpointEnvelope,
  Clock,
  UtcTimestamp,
} from "../../../contracts/src/index.js";
import type {
  BlsScopeKey,
  BlsRequestValidators,
} from "../../../connectors/government-official/bls/src/client.js";
import {
  serializeBlsPollEvidence,
  type BlsPollEvidenceEnvelope,
} from "../../../connectors/government-official/bls/src/poll-evidence.js";

import type { SqliteDatabase } from "./database.js";
import { inTransaction } from "./transaction.js";

export interface BlsScopeReference {
  readonly sourceId: string;
  readonly scopeKey: BlsScopeKey;
}
export interface BlsScopeClaim extends BlsScopeReference {
  readonly leaseOwner: string;
}
export interface BlsCompletePollInput {
  readonly claim: BlsScopeClaim;
  readonly pollRunId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly startedAt: UtcTimestamp;
  readonly completedAt: UtcTimestamp;
  readonly nextDueAt: UtcTimestamp;
  readonly httpStatus: 200 | 304;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly cursorVersion: number;
  readonly cursorPayload: Readonly<Record<string, unknown>>;
  readonly pollRunEvidence: BlsPollEvidenceEnvelope;
  readonly connectorVersion: string;
}

export interface BlsScopeHealthRecord extends BlsScopeReference {
  readonly healthStatus:
    | "healthy"
    | "degraded"
    | "unhealthy"
    | "paused"
    | "disabled";
  readonly targetIntervalSeconds: number;
  readonly nextDueAt: UtcTimestamp | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: UtcTimestamp | null;
  readonly consecutiveFailureCount: number;
}

interface HealthRow {
  source_id: string;
  scope_key: BlsScopeKey;
  health_status: BlsScopeHealthRecord["healthStatus"];
  target_interval_seconds: number;
  next_due_at: UtcTimestamp | null;
  etag: string | null;
  last_modified: string | null;
  lease_owner: string | null;
  lease_expires_at: UtcTimestamp | null;
  consecutive_failure_count: number;
}

export class SqliteBlsSchedulerStore {
  public constructor(
    private readonly database: SqliteDatabase,
    private readonly clock: Clock,
    private readonly stepObserver: (step: string) => void = () => undefined,
  ) {}

  public configureScope(input: {
    sourceId: string;
    scopeKey: BlsScopeKey;
    targetIntervalSeconds: number;
    nextDueAt: UtcTimestamp;
  }): void {
    this.database.run(
      `INSERT INTO bls_scope_health (source_id, scope_key, health_status, target_interval_seconds, next_due_at, updated_at)
      VALUES (?, ?, 'healthy', ?, ?, ?)
      ON CONFLICT(source_id, scope_key) DO UPDATE SET
        target_interval_seconds=excluded.target_interval_seconds,
        next_due_at=coalesce(bls_scope_health.next_due_at, excluded.next_due_at),
        updated_at=excluded.updated_at`,
      [
        input.sourceId,
        input.scopeKey,
        input.targetIntervalSeconds,
        input.nextDueAt,
        this.clock.now(),
      ],
    );
  }

  public listDue(sourceId: string, now: UtcTimestamp): readonly BlsScopeKey[] {
    return this.database
      .all<{
        scope_key: BlsScopeKey;
      }>(
        `SELECT scope_key FROM bls_scope_health WHERE source_id=? AND health_status IN ('healthy','degraded','unhealthy') AND (next_due_at IS NULL OR next_due_at<=?) AND (pause_until IS NULL OR pause_until<=?) AND (lease_owner IS NULL OR lease_expires_at<=?) ORDER BY next_due_at, scope_key`,
        [sourceId, now, now, now],
      )
      .map(({ scope_key }) => scope_key);
  }

  public acquireLease(
    input: BlsScopeClaim & { now: UtcTimestamp; expiresAt: UtcTimestamp },
  ): boolean {
    return (
      this.database.run(
        `UPDATE bls_scope_health SET lease_owner=?, lease_expires_at=?, last_attempted_at=?, updated_at=? WHERE source_id=? AND scope_key=? AND health_status IN ('healthy','degraded','unhealthy') AND (next_due_at IS NULL OR next_due_at<=?) AND (pause_until IS NULL OR pause_until<=?) AND (lease_owner IS NULL OR lease_expires_at<=? OR lease_owner=?)`,
        [
          input.leaseOwner,
          input.expiresAt,
          input.now,
          input.now,
          input.sourceId,
          input.scopeKey,
          input.now,
          input.now,
          input.now,
          input.leaseOwner,
        ],
      ).changes === 1
    );
  }

  public releaseLease(claim: BlsScopeClaim): void {
    this.database.run(
      "UPDATE bls_scope_health SET lease_owner=NULL, lease_expires_at=NULL, updated_at=? WHERE source_id=? AND scope_key=? AND lease_owner=?",
      [this.clock.now(), claim.sourceId, claim.scopeKey, claim.leaseOwner],
    );
  }
  public releaseWorkerLeases(sourceId: string, owner: string): void {
    this.database.run(
      "UPDATE bls_scope_health SET lease_owner=NULL, lease_expires_at=NULL, updated_at=? WHERE source_id=? AND lease_owner=?",
      [this.clock.now(), sourceId, owner],
    );
  }

  public validators(key: BlsScopeReference): BlsRequestValidators {
    const row = this.database.get<{
      etag: string | null;
      last_modified: string | null;
    }>(
      "SELECT etag, last_modified FROM bls_scope_health WHERE source_id=? AND scope_key=?",
      [key.sourceId, key.scopeKey],
    );
    return {
      etag: row?.etag ?? null,
      lastModified: row?.last_modified ?? null,
    };
  }

  public recordSuccess(input: BlsCompletePollInput): void {
    const evidence = serializeBlsPollEvidence(input.pollRunEvidence);
    inTransaction(this.database, () => {
      this.database.run(
        `INSERT INTO connector_poll_runs (poll_run_id, source_id, delivery_endpoint_id, discovery_strategy, scope_key, status, started_at, completed_at, http_status, etag, last_modified, response_counts, connector_version)
        VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.pollRunId,
          input.claim.sourceId,
          input.deliveryEndpointId,
          input.discoveryStrategy,
          input.claim.scopeKey,
          input.startedAt,
          input.completedAt,
          input.httpStatus,
          input.etag,
          input.lastModified,
          evidence,
          input.connectorVersion,
        ],
      );
      this.stepObserver("poll_run");
      this.database.run(
        `INSERT INTO connector_checkpoints (source_id, discovery_strategy, scope_key, cursor_version, cursor_payload, last_complete_run_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id, discovery_strategy, scope_key) DO UPDATE SET cursor_version=excluded.cursor_version, cursor_payload=excluded.cursor_payload, last_complete_run_id=excluded.last_complete_run_id, updated_at=excluded.updated_at`,
        [
          input.claim.sourceId,
          input.discoveryStrategy,
          input.claim.scopeKey,
          input.cursorVersion,
          JSON.stringify(input.cursorPayload),
          input.pollRunId,
          input.completedAt,
        ],
      );
      this.stepObserver("checkpoint");
      const updated = this.database.run(
        `UPDATE bls_scope_health SET health_status='healthy', next_due_at=?, last_http_success_at=?, last_completed_at=?, last_complete_run_id=?, etag=?, last_modified=?, lease_owner=NULL, lease_expires_at=NULL, consecutive_failure_count=0, pause_until=NULL, updated_at=? WHERE source_id=? AND scope_key=? AND lease_owner=?`,
        [
          input.nextDueAt,
          input.completedAt,
          input.completedAt,
          input.pollRunId,
          input.etag,
          input.lastModified,
          input.completedAt,
          input.claim.sourceId,
          input.claim.scopeKey,
          input.claim.leaseOwner,
        ],
      );
      if (updated.changes !== 1)
        throw new Error("BLS poll completion lease mismatch");
      this.database.run(
        `UPDATE connector_circuit_breakers
         SET state = 'closed', pause_until = NULL, reason = NULL,
             updated_at = ?
         WHERE source_id = ? AND state = 'half_open'`,
        [input.completedAt, input.claim.sourceId],
      );
      this.stepObserver("health_lease");
    });
  }

  public recordEndpointIncident(claim: BlsScopeClaim, at: UtcTimestamp): void {
    this.database.run(
      `UPDATE bls_scope_health SET health_status='paused', pause_until=NULL, lease_owner=NULL, lease_expires_at=NULL, consecutive_failure_count=consecutive_failure_count+1, updated_at=? WHERE source_id=? AND scope_key=? AND lease_owner=?`,
      [at, claim.sourceId, claim.scopeKey, claim.leaseOwner],
    );
  }
  public recordDeadLetter(
    claim: BlsScopeClaim,
    at: UtcTimestamp,
    nextDueAt: UtcTimestamp,
  ): void {
    this.database.run(
      `UPDATE bls_scope_health SET health_status='degraded', next_due_at=?, lease_owner=NULL, lease_expires_at=NULL, consecutive_failure_count=consecutive_failure_count+1, updated_at=? WHERE source_id=? AND scope_key=? AND lease_owner=?`,
      [nextDueAt, at, claim.sourceId, claim.scopeKey, claim.leaseOwner],
    );
  }
  public findScopeHealth(key: BlsScopeReference): BlsScopeHealthRecord | null {
    const row = this.database.get<HealthRow>(
      "SELECT * FROM bls_scope_health WHERE source_id=? AND scope_key=?",
      [key.sourceId, key.scopeKey],
    );
    return row === undefined
      ? null
      : {
          sourceId: row.source_id,
          scopeKey: row.scope_key,
          healthStatus: row.health_status,
          targetIntervalSeconds: row.target_interval_seconds,
          nextDueAt: row.next_due_at,
          etag: row.etag,
          lastModified: row.last_modified,
          leaseOwner: row.lease_owner,
          leaseExpiresAt: row.lease_expires_at,
          consecutiveFailureCount: row.consecutive_failure_count,
        };
  }
  public readCheckpoint(
    key: BlsScopeReference & { discoveryStrategy: string },
  ): CheckpointEnvelope | null {
    const row = this.database.get<{
      cursor_version: number;
      cursor_payload: string;
      last_complete_run_id: string;
      updated_at: UtcTimestamp;
    }>(
      "SELECT cursor_version, cursor_payload, last_complete_run_id, updated_at FROM connector_checkpoints WHERE source_id=? AND discovery_strategy=? AND scope_key=?",
      [key.sourceId, key.discoveryStrategy, key.scopeKey],
    );
    return row === undefined
      ? null
      : {
          sourceId: key.sourceId,
          discoveryStrategy: key.discoveryStrategy,
          scopeKey: key.scopeKey,
          cursorVersion: row.cursor_version,
          cursorPayload: JSON.parse(row.cursor_payload) as Readonly<
            Record<string, unknown>
          >,
          lastCompleteRunId: row.last_complete_run_id,
          updatedAt: row.updated_at,
        };
  }

  public findNearestScheduledFor(
    sourceId: string,
    program: string,
    now: UtcTimestamp,
  ): UtcTimestamp | null {
    const rows = this.database.all<{ cursor_payload: string }>(
      `SELECT cursor_payload FROM connector_checkpoints
       WHERE source_id = ? AND discovery_strategy = 'bls_schedule_v1'`,
      [sourceId],
    );
    const nowMs = Date.parse(now);
    const candidates: UtcTimestamp[] = [];
    for (const row of rows) {
      const payload = JSON.parse(row.cursor_payload) as {
        readonly scheduledEvents?: readonly {
          readonly program?: string;
          readonly scheduledFor?: string;
        }[];
      };
      for (const event of payload.scheduledEvents ?? []) {
        if (
          event.program === program &&
          event.scheduledFor !== undefined &&
          Number.isFinite(Date.parse(event.scheduledFor))
        ) {
          candidates.push(event.scheduledFor);
        }
      }
    }
    return (
      candidates.sort(
        (left, right) =>
          Math.abs(Date.parse(left) - nowMs) -
          Math.abs(Date.parse(right) - nowMs),
      )[0] ?? null
    );
  }
  public openCircuit(
    sourceId: string,
    reason: string,
    at: UtcTimestamp,
    pauseUntil: UtcTimestamp | null = null,
  ): void {
    this.database.run(
      `INSERT INTO connector_circuit_breakers (source_id, state, pause_until, reason, opened_at, updated_at) VALUES (?, 'open', ?, ?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET state='open', pause_until=excluded.pause_until, reason=excluded.reason, opened_at=excluded.opened_at, updated_at=excluded.updated_at`,
      [sourceId, pauseUntil, reason, at, at],
    );
  }
  public isRequestAllowed(sourceId: string): boolean {
    const row = this.database.get<{
      state: "closed" | "open" | "half_open";
      pause_until: UtcTimestamp | null;
    }>(
      "SELECT state, pause_until FROM connector_circuit_breakers WHERE source_id=?",
      [sourceId],
    );
    if (row === undefined || row.state === "closed") return true;
    if (row.state === "half_open" || row.pause_until === null) return false;
    const now = this.clock.now();
    if (row.pause_until > now) return false;
    this.database.run(
      `UPDATE connector_circuit_breakers
       SET state='closed', pause_until=NULL, reason=NULL, updated_at=?
       WHERE source_id=? AND state='open' AND pause_until<=?`,
      [now, sourceId, now],
    );
    return (
      this.database.get<{ state: string }>(
        "SELECT state FROM connector_circuit_breakers WHERE source_id=?",
        [sourceId],
      )?.state === "closed"
    );
  }
}
