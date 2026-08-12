import type {
  CheckpointEnvelope,
  Clock,
  UtcTimestamp,
} from "../../../contracts/src/index.js";

import type { SqliteDatabase } from "./database.js";
import { inTransaction } from "./transaction.js";

interface HealthRow {
  readonly cik: string;
  readonly health_status: string;
  readonly next_due_at: string | null;
  readonly last_attempted_at: string | null;
  readonly last_http_success_at: string | null;
  readonly last_completed_at: string | null;
  readonly bootstrap_status: string | null;
  readonly bootstrap_boundary: string | null;
  readonly etag: string | null;
  readonly last_modified: string | null;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | null;
  readonly consecutive_failure_count: number;
  readonly pause_until: string | null;
}

export interface SecCikHealthRecord {
  readonly cik: string;
  readonly healthStatus: string;
  readonly nextDueAt: string | null;
  readonly lastAttemptedAt: string | null;
  readonly lastHttpSuccessAt: string | null;
  readonly lastCompletedAt: string | null;
  readonly bootstrapStatus: string | null;
  readonly bootstrapBoundary: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly consecutiveFailureCount: number;
  readonly pauseUntil: string | null;
}

export interface CompletePollInput {
  readonly pollRunId: string;
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly scopeKey: string;
  readonly startedAt: UtcTimestamp;
  readonly completedAt: UtcTimestamp;
  readonly httpStatus: number;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly cursorVersion: number;
  readonly cursorPayload: Readonly<Record<string, unknown>>;
  readonly connectorVersion: string;
  readonly responseFingerprint?: string | null;
  readonly responseCounts?: object;
  readonly bootstrapStatus?: string;
  readonly bootstrapBoundary?: string;
}

export class SqliteSecSchedulerStore {
  private readonly database: SqliteDatabase;
  private readonly clock: Clock;
  private readonly stepObserver: (step: string) => void;

  public constructor(
    database: SqliteDatabase,
    clock: Clock,
    stepObserver: (step: string) => void = () => undefined,
  ) {
    this.database = database;
    this.clock = clock;
    this.stepObserver = stepObserver;
  }

  public configureCik(
    sourceId: string,
    cik: string,
    nextDueAt: UtcTimestamp,
  ): void {
    this.database.run(
      `INSERT INTO sec_cik_health
        (source_id, cik, health_status, next_due_at, updated_at)
       VALUES (?, ?, 'healthy', ?, ?)
       ON CONFLICT(source_id, cik) DO UPDATE SET
         next_due_at = excluded.next_due_at, updated_at = excluded.updated_at`,
      [sourceId, cik, nextDueAt, this.clock.now()],
    );
  }

  public ensureConfiguredCik(
    sourceId: string,
    cik: string,
    nextDueAt: UtcTimestamp,
  ): void {
    this.database.run(
      `INSERT INTO sec_cik_health
        (source_id, cik, health_status, next_due_at, updated_at)
       VALUES (?, ?, 'healthy', ?, ?)
       ON CONFLICT(source_id, cik) DO NOTHING`,
      [sourceId, cik, nextDueAt, this.clock.now()],
    );
  }

  public listDue(
    sourceId: string,
    now: UtcTimestamp,
  ): readonly {
    readonly cik: string;
    readonly nextDueAt: string | null;
    readonly lastAttemptedAt: string | null;
    readonly consecutiveFailureCount: number;
  }[] {
    return this.database
      .all<HealthRow>(
        `SELECT * FROM sec_cik_health
         WHERE source_id = ?
           AND health_status IN ('healthy', 'degraded', 'unhealthy')
           AND (next_due_at IS NULL OR next_due_at <= ?)
           AND (pause_until IS NULL OR pause_until <= ?)
           AND (lease_owner IS NULL OR lease_expires_at <= ?)
         ORDER BY next_due_at, last_attempted_at, cik`,
        [sourceId, now, now, now],
      )
      .map((row) => ({
        cik: row.cik,
        nextDueAt: row.next_due_at,
        lastAttemptedAt: row.last_attempted_at,
        consecutiveFailureCount: row.consecutive_failure_count,
      }));
  }

  public acquireLease(input: {
    readonly sourceId: string;
    readonly cik: string;
    readonly workerId: string;
    readonly now: UtcTimestamp;
    readonly expiresAt: UtcTimestamp;
  }): boolean {
    const result = this.database.run(
      `UPDATE sec_cik_health SET
         lease_owner = ?, lease_expires_at = ?, last_attempted_at = ?, updated_at = ?
       WHERE source_id = ? AND cik = ?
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
        input.cik,
        input.now,
        input.now,
        input.now,
        input.workerId,
      ],
    );
    return Number(result.changes) === 1;
  }

  public releaseLease(sourceId: string, cik: string, workerId: string): void {
    this.database.run(
      `UPDATE sec_cik_health SET lease_owner = NULL, lease_expires_at = NULL,
         updated_at = ? WHERE source_id = ? AND cik = ? AND lease_owner = ?`,
      [this.clock.now(), sourceId, cik, workerId],
    );
  }

  public releaseWorkerLeases(sourceId: string, workerId: string): void {
    this.database.run(
      `UPDATE sec_cik_health SET lease_owner = NULL, lease_expires_at = NULL,
         updated_at = ? WHERE source_id = ? AND lease_owner = ?`,
      [this.clock.now(), sourceId, workerId],
    );
  }

  public recordSuccess(input: {
    readonly claim: {
      readonly sourceId: string;
      readonly cik: string;
      readonly leaseOwner: string;
    };
    readonly completedAt: UtcTimestamp;
    readonly nextDueAt: UtcTimestamp;
    readonly pollRunId: string;
    readonly etag: string | null;
    readonly lastModified: string | null;
    readonly bootstrapStatus: string;
    readonly bootstrapBoundary: string;
  }): void {
    inTransaction(this.database, () => {
      this.ensureCompletedPollRun(
        input.pollRunId,
        input.claim,
        input.completedAt,
      );
      const result = this.database.run(
        `UPDATE sec_cik_health SET
           health_status = 'healthy', next_due_at = ?, last_http_success_at = ?,
           last_completed_at = ?, last_complete_run_id = ?, bootstrap_status = ?,
           bootstrap_boundary = ?, etag = ?, last_modified = ?, lease_owner = NULL,
           lease_expires_at = NULL, consecutive_failure_count = 0,
           pause_until = NULL, updated_at = ?
         WHERE source_id = ? AND cik = ? AND lease_owner = ?`,
        [
          input.nextDueAt,
          input.completedAt,
          input.completedAt,
          input.pollRunId,
          input.bootstrapStatus,
          input.bootstrapBoundary,
          input.etag,
          input.lastModified,
          input.completedAt,
          input.claim.sourceId,
          input.claim.cik,
          input.claim.leaseOwner,
        ],
      );
      if (Number(result.changes) !== 1)
        throw new Error("SEC scheduler lease ownership lost");
    });
  }

  public recordCikIncident(input: {
    readonly claim: {
      readonly sourceId: string;
      readonly cik: string;
      readonly leaseOwner: string;
    };
    readonly at: UtcTimestamp;
    readonly status: 404;
  }): void {
    this.database.run(
      `UPDATE sec_cik_health SET
         health_status = 'paused', next_due_at = NULL, pause_until = NULL,
         lease_owner = NULL, lease_expires_at = NULL,
         consecutive_failure_count = consecutive_failure_count + 1, updated_at = ?
       WHERE source_id = ? AND cik = ? AND lease_owner = ?`,
      [input.at, input.claim.sourceId, input.claim.cik, input.claim.leaseOwner],
    );
  }

  public recordDeadLetter(input: {
    readonly claim: {
      readonly sourceId: string;
      readonly cik: string;
      readonly leaseOwner: string;
    };
    readonly at: UtcTimestamp;
    readonly nextDueAt: UtcTimestamp;
  }): void {
    this.database.run(
      `UPDATE sec_cik_health SET
         health_status = 'degraded', next_due_at = ?, lease_owner = NULL,
         lease_expires_at = NULL,
         consecutive_failure_count = consecutive_failure_count + 1, updated_at = ?
       WHERE source_id = ? AND cik = ? AND lease_owner = ?`,
      [
        input.nextDueAt,
        input.at,
        input.claim.sourceId,
        input.claim.cik,
        input.claim.leaseOwner,
      ],
    );
  }

  public findHealth(sourceId: string, cik: string): SecCikHealthRecord | null {
    const row = this.database.get<HealthRow>(
      "SELECT * FROM sec_cik_health WHERE source_id = ? AND cik = ?",
      [sourceId, cik],
    );
    return row === undefined ? null : mapHealth(row);
  }

  public openCircuit(reason: string, at: UtcTimestamp): void {
    this.database.run(
      `INSERT INTO connector_circuit_breakers
        (source_id, state, pause_until, reason, opened_at, updated_at)
       VALUES ('sec_edgar', 'open', NULL, ?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET
         state = 'open', pause_until = NULL, reason = excluded.reason,
         opened_at = excluded.opened_at, updated_at = excluded.updated_at`,
      [reason, at, at],
    );
  }

  public isRequestAllowed(): boolean {
    const row = this.database.get<{
      readonly state: string;
      readonly pause_until: string | null;
    }>(
      "SELECT state, pause_until FROM connector_circuit_breakers WHERE source_id = 'sec_edgar'",
    );
    if (row === undefined || row.state === "closed") return true;
    return row.pause_until !== null && row.pause_until <= this.clock.now();
  }

  public completePollAndCheckpoint(input: CompletePollInput): void {
    inTransaction(this.database, () => {
      this.database.run(
        `INSERT INTO connector_poll_runs
          (poll_run_id, source_id, delivery_endpoint_id, discovery_strategy,
           scope_key, status, started_at, completed_at, http_status, etag,
           last_modified, response_fingerprint, response_counts, connector_version)
         VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(poll_run_id) DO UPDATE SET
           status = 'completed', completed_at = excluded.completed_at,
           http_status = excluded.http_status, etag = excluded.etag,
           last_modified = excluded.last_modified,
           response_fingerprint = excluded.response_fingerprint,
           response_counts = excluded.response_counts`,
        [
          input.pollRunId,
          input.sourceId,
          input.deliveryEndpointId,
          input.discoveryStrategy,
          input.scopeKey,
          input.startedAt,
          input.completedAt,
          input.httpStatus,
          input.etag,
          input.lastModified,
          input.responseFingerprint ?? null,
          JSON.stringify(input.responseCounts ?? {}),
          input.connectorVersion,
        ],
      );
      this.stepObserver("poll_run");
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
          input.sourceId,
          input.discoveryStrategy,
          input.scopeKey,
          input.cursorVersion,
          JSON.stringify(input.cursorPayload),
          input.pollRunId,
          input.completedAt,
        ],
      );
      this.stepObserver("checkpoint");
      this.database.run(
        `INSERT INTO sec_cik_health
          (source_id, cik, health_status, etag, last_modified,
           last_http_success_at, last_completed_at, last_complete_run_id,
           bootstrap_status, bootstrap_boundary, updated_at)
         VALUES (?, ?, 'healthy', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, cik) DO UPDATE SET
           etag = excluded.etag, last_modified = excluded.last_modified,
           last_http_success_at = excluded.last_http_success_at,
           last_completed_at = excluded.last_completed_at,
           last_complete_run_id = excluded.last_complete_run_id,
           bootstrap_status = COALESCE(excluded.bootstrap_status, sec_cik_health.bootstrap_status),
           bootstrap_boundary = COALESCE(excluded.bootstrap_boundary, sec_cik_health.bootstrap_boundary),
           consecutive_failure_count = 0, lease_owner = NULL,
           lease_expires_at = NULL, updated_at = excluded.updated_at`,
        [
          input.sourceId,
          input.scopeKey,
          input.etag,
          input.lastModified,
          input.completedAt,
          input.completedAt,
          input.pollRunId,
          input.bootstrapStatus ?? null,
          input.bootstrapBoundary ?? null,
          input.completedAt,
        ],
      );
    });
  }

  public startPollRun(input: {
    readonly pollRunId: string;
    readonly sourceId: string;
    readonly deliveryEndpointId: string;
    readonly discoveryStrategy: string;
    readonly scopeKey: string;
    readonly startedAt: string;
    readonly connectorVersion: string;
  }): void {
    this.database.run(
      `INSERT INTO connector_poll_runs
        (poll_run_id, source_id, delivery_endpoint_id, discovery_strategy,
         scope_key, status, started_at, connector_version)
       VALUES (?, ?, ?, ?, ?, 'processing', ?, ?)
       ON CONFLICT(poll_run_id) DO UPDATE SET status = 'processing', completed_at = NULL`,
      [
        input.pollRunId,
        input.sourceId,
        input.deliveryEndpointId,
        input.discoveryStrategy,
        input.scopeKey,
        input.startedAt,
        input.connectorVersion,
      ],
    );
  }

  public finishPollWithoutCheckpoint(input: {
    readonly pollRunId: string;
    readonly status: "quarantined" | "dead_lettered" | "failed";
    readonly completedAt: string;
    readonly httpStatus: number | null;
    readonly responseFingerprint: string | null;
    readonly responseCounts: object;
  }): void {
    this.database.run(
      `UPDATE connector_poll_runs SET status = ?, completed_at = ?, http_status = ?,
         response_fingerprint = ?, response_counts = ? WHERE poll_run_id = ?`,
      [
        input.status,
        input.completedAt,
        input.httpStatus,
        input.responseFingerprint,
        JSON.stringify(input.responseCounts),
        input.pollRunId,
      ],
    );
  }

  public findCheckpoint(
    sourceId: string,
    discoveryStrategy: string,
    scopeKey: string,
  ): CheckpointEnvelope | null {
    const row = this.database.get<{
      readonly source_id: string;
      readonly discovery_strategy: string;
      readonly scope_key: string;
      readonly cursor_version: number;
      readonly cursor_payload: string;
      readonly last_complete_run_id: string;
      readonly updated_at: string;
    }>(
      `SELECT * FROM connector_checkpoints
       WHERE source_id = ? AND discovery_strategy = ? AND scope_key = ?`,
      [sourceId, discoveryStrategy, scopeKey],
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

  public findValidators(
    sourceId: string,
    cik: string,
  ): { readonly etag: string | null; readonly lastModified: string | null } {
    const health = this.findHealth(sourceId, cik);
    return {
      etag: health?.etag ?? null,
      lastModified: health?.lastModified ?? null,
    };
  }

  private ensureCompletedPollRun(
    pollRunId: string,
    claim: { readonly sourceId: string; readonly cik: string },
    completedAt: UtcTimestamp,
  ): void {
    this.database.run(
      `INSERT INTO connector_poll_runs
        (poll_run_id, source_id, discovery_strategy, scope_key, status,
         started_at, completed_at)
       VALUES (?, ?, 'per_cik_submissions', ?, 'completed', ?, ?)
       ON CONFLICT(poll_run_id) DO NOTHING`,
      [pollRunId, claim.sourceId, claim.cik, completedAt, completedAt],
    );
  }
}

function mapHealth(row: HealthRow): SecCikHealthRecord {
  return {
    cik: row.cik,
    healthStatus: row.health_status,
    nextDueAt: row.next_due_at,
    lastAttemptedAt: row.last_attempted_at,
    lastHttpSuccessAt: row.last_http_success_at,
    lastCompletedAt: row.last_completed_at,
    bootstrapStatus: row.bootstrap_status,
    bootstrapBoundary: row.bootstrap_boundary,
    etag: row.etag,
    lastModified: row.last_modified,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    consecutiveFailureCount: row.consecutive_failure_count,
    pauseUntil: row.pause_until,
  };
}
