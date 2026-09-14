import type {
  CheckpointEnvelope,
  Clock,
  UtcTimestamp,
} from "../../../contracts/src/index.js";
import type {
  FedFilteredNonpublishableContainerDecision,
  FedScopeKey,
} from "../../../connectors/government-official/federal-reserve/src/types.js";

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
  readonly pollRunEvidence: FedPollRunEvidenceEnvelope;
  readonly connectorVersion: string;
}

export const FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION =
  "fed-poll-run-evidence-v1" as const;
export const FED_POLL_RUN_EVIDENCE_MAX_DECISIONS = 64;
export const FED_POLL_RUN_EVIDENCE_MAX_BYTES = 32_768;

export interface FedPollRunOutcomeCounts {
  readonly accepted: number;
  readonly unchanged: number;
  readonly versioned: number;
  readonly filtered: number;
  readonly quarantined: number;
}

export type FedFilteredNonpublishableContainerAuditDecision =
  FedFilteredNonpublishableContainerDecision;

export interface FedPollRunEvidenceEnvelope {
  readonly schemaVersion: typeof FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION;
  readonly outcomeCounts: FedPollRunOutcomeCounts;
  readonly auditDecisions: readonly FedFilteredNonpublishableContainerAuditDecision[];
}

export type StoredFedPollRunEvidence =
  | Readonly<Record<string, never>>
  | FedPollRunEvidenceEnvelope;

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
      const serializedPollRunEvidence = serializePollRunEvidence(
        input.pollRunEvidence,
      );
      this.database.run(
        `INSERT INTO connector_poll_runs
          (poll_run_id, source_id, delivery_endpoint_id, discovery_strategy,
           scope_key, status, started_at, completed_at, http_status, etag,
           last_modified, response_counts, connector_version)
         VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(poll_run_id) DO UPDATE SET
           status = 'completed', completed_at = excluded.completed_at,
           http_status = excluded.http_status, etag = excluded.etag,
           last_modified = excluded.last_modified,
           response_counts = connector_poll_runs.response_counts`,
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
          serializedPollRunEvidence,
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

  public readPollRunEvidence(
    pollRunId: string,
  ): StoredFedPollRunEvidence | null {
    const row = this.database.get<{ readonly response_counts: string | null }>(
      `SELECT response_counts FROM connector_poll_runs WHERE poll_run_id = ?`,
      [pollRunId],
    );
    if (row?.response_counts === null || row?.response_counts === undefined) {
      return null;
    }
    const parsed = JSON.parse(row.response_counts) as unknown;
    if (isLegacyEmptyEvidence(parsed)) return {};
    return parsePollRunEvidence(parsed);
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

function serializePollRunEvidence(
  evidence: FedPollRunEvidenceEnvelope,
): string {
  const validated = parsePollRunEvidence(evidence);
  const serialized = JSON.stringify(validated);
  if (Buffer.byteLength(serialized, "utf8") > FED_POLL_RUN_EVIDENCE_MAX_BYTES) {
    throw new Error("FED_POLL_RUN_EVIDENCE_SIZE_LIMIT_EXCEEDED");
  }
  return serialized;
}

function parsePollRunEvidence(value: unknown): FedPollRunEvidenceEnvelope {
  if (!isRecord(value)) {
    throw new Error("FED_POLL_RUN_EVIDENCE_INVALID_ENVELOPE");
  }
  if (value.schemaVersion !== FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION) {
    throw new Error("FED_POLL_RUN_EVIDENCE_UNSUPPORTED_SCHEMA");
  }
  if (!isOutcomeCounts(value.outcomeCounts)) {
    throw new Error("FED_POLL_RUN_EVIDENCE_INVALID_COUNTS");
  }
  if (!Array.isArray(value.auditDecisions)) {
    throw new Error("FED_POLL_RUN_EVIDENCE_INVALID_DECISIONS");
  }
  if (value.auditDecisions.length > FED_POLL_RUN_EVIDENCE_MAX_DECISIONS) {
    throw new Error("FED_POLL_RUN_AUDIT_DECISION_LIMIT_EXCEEDED");
  }
  if (!value.auditDecisions.every(isSafeContainerDecision)) {
    throw new Error("FED_POLL_RUN_EVIDENCE_UNSAFE_DECISION");
  }
  return {
    schemaVersion: FED_POLL_RUN_EVIDENCE_SCHEMA_VERSION,
    outcomeCounts: {
      accepted: value.outcomeCounts.accepted,
      unchanged: value.outcomeCounts.unchanged,
      versioned: value.outcomeCounts.versioned,
      filtered: value.outcomeCounts.filtered,
      quarantined: value.outcomeCounts.quarantined,
    },
    auditDecisions: value.auditDecisions.map((decision) => ({
      kind: decision.kind,
      ruleVersion: decision.ruleVersion,
      scopeKey: decision.scopeKey,
      meetingKey: decision.meetingKey,
      artifactLabel: decision.artifactLabel,
      artifactType: decision.artifactType,
      safeOfficialPageReference: decision.safeOfficialPageReference,
      safeDiscoveryReference: decision.safeDiscoveryReference,
      reason: decision.reason,
    })),
  };
}

function isOutcomeCounts(value: unknown): value is FedPollRunOutcomeCounts {
  if (!isRecord(value)) return false;
  return [
    "accepted",
    "unchanged",
    "versioned",
    "filtered",
    "quarantined",
  ].every(
    (key) =>
      typeof value[key] === "number" &&
      Number.isSafeInteger(value[key]) &&
      value[key] >= 0,
  );
}

function isSafeContainerDecision(
  value: unknown,
): value is FedFilteredNonpublishableContainerAuditDecision {
  if (!isRecord(value)) return false;
  return (
    Object.keys(value).length === 9 &&
    value.kind === "filtered_nonpublishable_container" &&
    value.ruleVersion === "fed-press-conference-container-v1" &&
    value.scopeKey === "fomc_calendar" &&
    typeof value.meetingKey === "string" &&
    /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/u.test(value.meetingKey) &&
    value.artifactLabel === "Press Conference" &&
    value.artifactType === "press_conference" &&
    typeof value.safeOfficialPageReference === "string" &&
    isSafeOfficialContainerReference(value.safeOfficialPageReference) &&
    typeof value.safeDiscoveryReference === "string" &&
    /^sha256:[0-9a-f]{64}$/u.test(value.safeDiscoveryReference) &&
    value.reason === "filtered_nonpublishable_container"
  );
}

function isSafeOfficialContainerReference(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "www.federalreserve.gov" &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      /^\/monetarypolicy\/fomcpressconf\d{8}\.html?$/u.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function isLegacyEmptyEvidence(
  value: unknown,
): value is Readonly<Record<string, never>> {
  return isRecord(value) && Object.keys(value).length === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
