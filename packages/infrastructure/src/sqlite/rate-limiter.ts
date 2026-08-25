import type {
  RateLimiter,
  RateLimitRequest,
  UtcTimestamp,
} from "../../../contracts/src/index.js";

import type { SqliteDatabase } from "./database.js";
import { inTransaction } from "./transaction.js";

export interface RateLimiterTime {
  now(): UtcTimestamp;
  waitUntil(timestamp: UtcTimestamp): Promise<void>;
}

export interface SqliteSourceRateLimiterOptions {
  readonly sourceId: string;
  readonly requestsPerSecond: number;
  readonly burstCapacity: number;
  readonly safetyCeilingPerSecond: number;
  readonly time: RateLimiterTime;
}

interface RateStateRow {
  readonly next_permitted_at: string;
  readonly pause_until: string | null;
  readonly version: number;
}

export class SystemRateLimiterTime implements RateLimiterTime {
  public now(): UtcTimestamp {
    return new Date().toISOString();
  }

  public async waitUntil(timestamp: UtcTimestamp): Promise<void> {
    const delayMs = Math.max(0, Date.parse(timestamp) - Date.now());
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  }
}

export class SqliteSourceRateLimiter implements RateLimiter {
  private readonly database: SqliteDatabase;
  private readonly sourceId: string;
  private readonly intervalMs: number;
  private readonly burstToleranceMs: number;
  private readonly time: RateLimiterTime;

  public constructor(
    database: SqliteDatabase,
    options: SqliteSourceRateLimiterOptions,
  ) {
    if (
      !Number.isFinite(options.requestsPerSecond) ||
      options.requestsPerSecond <= 0
    ) {
      throw new Error("SEC request rate must be greater than zero");
    }
    if (
      options.requestsPerSecond > options.safetyCeilingPerSecond ||
      options.safetyCeilingPerSecond <= 0
    ) {
      throw new Error("SEC request rate exceeds the active safety ceiling");
    }
    if (
      !Number.isSafeInteger(options.burstCapacity) ||
      options.burstCapacity <= 0
    ) {
      throw new Error("SEC burst capacity must be a positive integer");
    }
    this.database = database;
    this.sourceId = options.sourceId;
    this.intervalMs = 1000 / options.requestsPerSecond;
    this.burstToleranceMs = (options.burstCapacity - 1) * this.intervalMs;
    this.time = options.time;
  }

  public async acquire(request: RateLimitRequest): Promise<void> {
    if (request.sourceId !== this.sourceId) {
      throw new Error(
        "Rate-limit request source does not match limiter source",
      );
    }
    const nowMs = parseTimestamp(this.time.now(), "limiter clock");
    const grantedAt = inTransaction(this.database, () => {
      const state = this.database.get<RateStateRow>(
        `SELECT next_permitted_at, pause_until, version
         FROM connector_rate_state WHERE source_id = ?`,
        [this.sourceId],
      );
      const theoreticalArrivalMs =
        state === undefined
          ? nowMs
          : parseTimestamp(state.next_permitted_at, "persisted next-permitted");
      const pauseMs =
        state?.pause_until === null || state?.pause_until === undefined
          ? Number.NEGATIVE_INFINITY
          : parseTimestamp(state.pause_until, "persisted shared pause");
      const allowedMs = Math.max(
        nowMs,
        pauseMs,
        theoreticalArrivalMs - this.burstToleranceMs,
      );
      const nextTheoreticalArrivalMs =
        Math.max(theoreticalArrivalMs, allowedMs + this.burstToleranceMs) +
        this.intervalMs;
      const grantedAt = iso(allowedMs);
      const nextPermittedAt = iso(nextTheoreticalArrivalMs);
      const version = (state?.version ?? 0) + 1;
      this.database.run(
        `INSERT INTO connector_rate_state
          (source_id, next_permitted_at, pause_until, updated_at, version)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(source_id) DO UPDATE SET
           next_permitted_at = excluded.next_permitted_at,
           updated_at = excluded.updated_at,
           version = excluded.version`,
        [
          this.sourceId,
          nextPermittedAt,
          state?.pause_until ?? null,
          iso(nowMs),
          version,
        ],
      );
      return grantedAt;
    });
    await this.time.waitUntil(grantedAt);
  }

  public pauseUntil(timestamp: UtcTimestamp): void {
    const candidateMs = parseTimestamp(timestamp, "shared pause");
    const nowMs = parseTimestamp(this.time.now(), "limiter clock");
    inTransaction(this.database, () => {
      const state = this.database.get<RateStateRow>(
        `SELECT next_permitted_at, pause_until, version
         FROM connector_rate_state WHERE source_id = ?`,
        [this.sourceId],
      );
      const existingPauseMs =
        state?.pause_until === null || state?.pause_until === undefined
          ? Number.NEGATIVE_INFINITY
          : parseTimestamp(state.pause_until, "persisted shared pause");
      const pauseUntil = iso(Math.max(existingPauseMs, candidateMs));
      const nextPermittedAt = state?.next_permitted_at ?? iso(nowMs);
      const version = (state?.version ?? 0) + 1;
      this.database.run(
        `INSERT INTO connector_rate_state
          (source_id, next_permitted_at, pause_until, updated_at, version)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(source_id) DO UPDATE SET
           pause_until = excluded.pause_until,
           updated_at = excluded.updated_at,
           version = excluded.version`,
        [this.sourceId, nextPermittedAt, pauseUntil, iso(nowMs), version],
      );
    });
  }
}

export {
  SqliteSourceRateLimiter as SqliteSecRateLimiter,
  type SqliteSourceRateLimiterOptions as SqliteSecRateLimiterOptions,
};

function parseTimestamp(value: string, label: string): number {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new Error(`Invalid ${label} timestamp`);
  }
  return timestamp;
}

function iso(timestamp: number): UtcTimestamp {
  return new Date(timestamp).toISOString();
}
