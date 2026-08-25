import type {
  CheckpointEnvelope,
  Clock,
  UtcTimestamp,
} from "../../../contracts/src/index.js";
import type { FedScopeKey } from "../../../connectors/government-official/federal-reserve/src/types.js";

import type { SqliteDatabase } from "./database.js";
import { inTransaction } from "./transaction.js";

export interface FedScopeKeyReference {
  readonly sourceId: string;
  readonly scopeKey: FedScopeKey;
}

export interface FedScopeClaim extends FedScopeKeyReference {
  readonly leaseOwner: string;
}

export interface FedScopeHealthRecord extends FedScopeKeyReference {
  readonly healthStatus:
    | "healthy"
    | "degraded"
    | "unhealthy"
    | "paused"
    | "disabled";
  readonly targetIntervalSeconds: number;
  readonly nextDueAt: UtcTimestamp | null;
  readonly lastAttemptedAt: UtcTimestamp | null;
  readonly lastHttpSuccessAt: UtcTimestamp | null;
  readonly lastCompletedAt: UtcTimestamp | null;
  readonly lastCompleteRunId: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: UtcTimestamp | null;
  readonly consecutiveFailureCount: number;
  readonly pauseUntil: UtcTimestamp | null;
}

export interface FedDueScope {
  readonly scopeKey: FedScopeKey;
  readonly nextDueAt: UtcTimestamp | null;
  readonly lastAttemptedAt: UtcTimestamp | null;
  readonly consecutiveFailureCount: number;
}

export interface FedCompleteScopePollInput {
  readonly claim: FedScopeClaim;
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
  readonly connectorVersion: string;
}

export interface FedSchedulerRepository {
  configureScope(input: {
    readonly sourceId: string;
    readonly scopeKey: FedScopeKey;
    readonly targetIntervalSeconds: number;
    readonly nextDueAt: UtcTimestamp;
  }): void;
  listDue(sourceId: string, now: UtcTimestamp): readonly FedDueScope[];
  acquireLease(input: {
    readonly sourceId: string;
    readonly scopeKey: FedScopeKey;
    readonly workerId: string;
    readonly now: UtcTimestamp;
    readonly expiresAt: UtcTimestamp;
  }): boolean;
  releaseLease(input: FedScopeClaim): void;
  recordSuccess(input: FedCompleteScopePollInput): void;
  recordEndpointIncident(input: {
    readonly claim: FedScopeClaim;
    readonly at: UtcTimestamp;
    readonly status: 404;
  }): void;
  recordDeadLetter(input: {
    readonly claim: FedScopeClaim;
    readonly at: UtcTimestamp;
    readonly nextDueAt: UtcTimestamp;
  }): void;
  findScopeHealth(key: FedScopeKeyReference): FedScopeHealthRecord | null;
  readCheckpoint(key: FedScopeKeyReference): CheckpointEnvelope | null;
  openCircuit(sourceId: string, reason: string, at: UtcTimestamp): void;
  isRequestAllowed(sourceId: string): boolean;
}

interface FedHealthRow {
  readonly source_id: string;
  readonly scope_key: FedScopeKey;
  readonly health_status: FedScopeHealthRecord["healthStatus"];
  readonly target_interval_seconds: number;
  readonly next_due_at: UtcTimestamp | null;
  readonly last_attempted_at: UtcTimestamp | null;
  readonly last_http_success_at: UtcTimestamp | null;
  readonly last_completed_at: UtcTimestamp | null;
  readonly last_complete_run_id: string | null;
  readonly etag: string | null;
  readonly last_modified: string | null;
  readonly lease_owner: string | null;
  readonly lease_expires_at: UtcTimestamp | null;
  readonly consecutive_failure_count: number;
  readonly pause_until: UtcTimestamp | null;
}

export class SqliteFedSchedulerStore implements FedSchedulerRepository {
  public constructor(
    private readonly database: SqliteDatabase,
    private readonly clock: Clock,
  ) {}

  public configureScope(input: {
    readonly sourceId: string;
    readonly scopeKey: FedScopeKey;
    readonly targetIntervalSeconds: number;
    readonly nextDueAt: UtcTimestamp;
  }): void {
    this.database.run(
      `INSERT INTO fed_endpoint_health
        (source_id, scope_key, health_status, target_interval_seconds,
         next_due_at, updated_at)
       VALUES (?, ?, 'healthy', ?, ?, ?)
       ON CONFLICT(source_id, scope_key) DO UPDATE SET
         target_interval_seconds = excluded.target_interval_seconds,
         next_due_at = excluded.next_due_at,
         updated_at = excluded.updated_at`,
      [
        input.sourceId,
        input.scopeKey,
        input.targetIntervalSeconds,
        input.nextDueAt,
        this.clock.now(),
      ],
    );
  }

  public listDue(sourceId: string, now: UtcTimestamp): readonly FedDueScope[] {
    return this.database
      .all<FedHealthRow>(
        `SELECT * FROM fed_endpoint_health
         WHERE source_id = ?
           AND health_status IN ('healthy', 'degraded', 'unhealthy')
           AND (next_due_at IS NULL OR next_due_at <= ?)
           AND (pause_until IS NULL OR pause_until <= ?)
           AND (lease_owner IS NULL OR lease_expires_at <= ?)
         ORDER BY next_due_at, last_attempted_at, scope_key`,
        [sourceId, now, now, now],
      )
      .map((row) => ({
        scopeKey: row.scope_key,
        nextDueAt: row.next_due_at,
        lastAttemptedAt: row.last_attempted_at,
        consecutiveFailureCount: row.consecutive_failure_count,
      }));
  }

  public acquireLease(input: {
    readonly sourceId: string;
    readonly scopeKey: FedScopeKey;
    readonly workerId: string;
    readonly now: UtcTimestamp;
    readonly expiresAt: UtcTimestamp;
  }): boolean {
    const result = this.database.run(
      `UPDATE fed_endpoint_health SET
         lease_owner = ?, lease_expires_at = ?, last_attempted_at = ?, updated_at = ?
       WHERE source_id = ? AND scope_key = ?
         AND health_status IN ('healthy', 'degraded', 'unhealthy')
         AND (next_due_at IS NULL OR next_due_at <= ?)
         AND (pause_until IS NULL OR pause_until <= ?)
         AND (lease_owner IS NULL OR lease_expires_at <= ? OR lease_owner = ?)`,
      [
        input.workerId,
        input.expiresAt,
        input.now,
        input.now,
        input.sourceId,
        input.scopeKey,
        input.now,
        input.now,
        input.now,
        input.workerId,
      ],
    );
    return Number(result.changes) === 1;
  }

  public releaseLease(input: FedScopeClaim): void {
    this.database.run(
      `UPDATE fed_endpoint_health SET lease_owner = NULL, lease_expires_at = NULL,
         updated_at = ?
       WHERE source_id = ? AND scope_key = ? AND lease_owner = ?`,
      [this.clock.now(), input.sourceId, input.scopeKey, input.leaseOwner],
    );
  }

  public releaseWorkerLeases(sourceId: string, workerId: string): void {
    this.database.run(
      `UPDATE fed_endpoint_health SET lease_owner = NULL, lease_expires_at = NULL,
         updated_at = ?
       WHERE source_id = ? AND lease_owner = ?`,
      [this.clock.now(), sourceId, workerId],
    );
  }

  public recordSuccess(input: FedCompleteScopePollInput): void {
    inTransaction(this.database, () => {
      this.database.run(
        `INSERT INTO connector_poll_runs
          (poll_run_id, source_id, delivery_endpoint_id, discovery_strategy,
           scope_key, status, started_at, completed_at, http_status, etag,
           last_modified, response_counts, connector_version)
         VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, '{}', ?)
         ON CONFLICT(poll_run_id) DO UPDATE SET
           status = 'completed', completed_at = excluded.completed_at,
           http_status = excluded.http_status, etag = excluded.etag,
           last_modified = excluded.last_modified,
           response_counts = excluded.response_counts`,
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
          input.connectorVersion,
        ],
      );
      this.database.run(
        `INSERT INTO connector_checkpoints
          (source_id, discovery_strategy, scope_key, cursor_version,
           cursor_payload, last_complete_run_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, discovery_strategy, scope_key) DO UPDATE SET
           cursor_version = excluded.cursor_version,
           cursor_payload = excluded.cursor_payload,
           last_complete_run_id = excluded.last_complete_run_id,
           updated_at = excluded.updated_at`,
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
      const result = this.database.run(
        `UPDATE fed_endpoint_health SET
           health_status = 'healthy', next_due_at = ?,
           last_http_success_at = ?, last_completed_at = ?,
           last_complete_run_id = ?, etag = ?, last_modified = ?,
           lease_owner = NULL, lease_expires_at = NULL,
           consecutive_failure_count = 0, pause_until = NULL, updated_at = ?
         WHERE source_id = ? AND scope_key = ? AND lease_owner = ?`,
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
      assertLease(result.changes);
    });
  }

  public recordEndpointIncident(input: {
    readonly claim: FedScopeClaim;
    readonly at: UtcTimestamp;
    readonly status: 404;
  }): void {
    const result = this.database.run(
      `UPDATE fed_endpoint_health SET
         health_status = 'paused', next_due_at = NULL, pause_until = NULL,
         lease_owner = NULL, lease_expires_at = NULL,
         consecutive_failure_count = consecutive_failure_count + 1,
         updated_at = ?
       WHERE source_id = ? AND scope_key = ? AND lease_owner = ?`,
      [
        input.at,
        input.claim.sourceId,
        input.claim.scopeKey,
        input.claim.leaseOwner,
      ],
    );
    assertLease(result.changes);
  }

  public recordDeadLetter(input: {
    readonly claim: FedScopeClaim;
    readonly at: UtcTimestamp;
    readonly nextDueAt: UtcTimestamp;
  }): void {
    const result = this.database.run(
      `UPDATE fed_endpoint_health SET
         health_status = 'degraded', next_due_at = ?, lease_owner = NULL,
         lease_expires_at = NULL,
         consecutive_failure_count = consecutive_failure_count + 1,
         updated_at = ?
       WHERE source_id = ? AND scope_key = ? AND lease_owner = ?`,
      [
        input.nextDueAt,
        input.at,
        input.claim.sourceId,
        input.claim.scopeKey,
        input.claim.leaseOwner,
      ],
    );
    assertLease(result.changes);
  }

  public findScopeHealth(
    key: FedScopeKeyReference,
  ): FedScopeHealthRecord | null {
    const row = this.database.get<FedHealthRow>(
      `SELECT * FROM fed_endpoint_health
       WHERE source_id = ? AND scope_key = ?`,
      [key.sourceId, key.scopeKey],
    );
    return row === undefined ? null : mapHealth(row);
  }

  public readCheckpoint(key: FedScopeKeyReference): CheckpointEnvelope | null {
    const row = this.database.get<{
      readonly source_id: string;
      readonly discovery_strategy: string;
      readonly scope_key: string;
      readonly cursor_version: number;
      readonly cursor_payload: string;
      readonly last_complete_run_id: string;
      readonly updated_at: UtcTimestamp;
    }>(
      `SELECT * FROM connector_checkpoints
       WHERE source_id = ? AND scope_key = ?
       ORDER BY updated_at DESC LIMIT 1`,
      [key.sourceId, key.scopeKey],
    );
    return row === undefined
      ? null
      : {
          sourceId: row.source_id,
          discoveryStrategy: row.discovery_strategy,
          scopeKey: row.scope_key,
          cursorVersion: row.cursor_version,
          cursorPayload: JSON.parse(row.cursor_payload) as Readonly<
            Record<string, unknown>
          >,
          lastCompleteRunId: row.last_complete_run_id,
          updatedAt: row.updated_at,
        };
  }

  public openCircuit(sourceId: string, reason: string, at: UtcTimestamp): void {
    this.database.run(
      `INSERT INTO connector_circuit_breakers
        (source_id, state, pause_until, reason, opened_at, updated_at)
       VALUES (?, 'open', NULL, ?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET
         state = 'open', pause_until = NULL, reason = excluded.reason,
         opened_at = excluded.opened_at, updated_at = excluded.updated_at`,
      [sourceId, reason, at, at],
    );
  }

  public isRequestAllowed(sourceId: string): boolean {
    const row = this.database.get<{
      readonly state: string;
      readonly pause_until: UtcTimestamp | null;
    }>(
      `SELECT state, pause_until FROM connector_circuit_breakers
       WHERE source_id = ?`,
      [sourceId],
    );
    if (row === undefined || row.state === "closed") return true;
    return row.pause_until !== null && row.pause_until <= this.clock.now();
  }
}

function mapHealth(row: FedHealthRow): FedScopeHealthRecord {
  return {
    sourceId: row.source_id,
    scopeKey: row.scope_key,
    healthStatus: row.health_status,
    targetIntervalSeconds: row.target_interval_seconds,
    nextDueAt: row.next_due_at,
    lastAttemptedAt: row.last_attempted_at,
    lastHttpSuccessAt: row.last_http_success_at,
    lastCompletedAt: row.last_completed_at,
    lastCompleteRunId: row.last_complete_run_id,
    etag: row.etag,
    lastModified: row.last_modified,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    consecutiveFailureCount: row.consecutive_failure_count,
    pauseUntil: row.pause_until,
  };
}

function assertLease(changes: bigint | number): void {
  if (Number(changes) !== 1) {
    throw new Error("Federal Reserve scheduler lease ownership lost");
  }
}
