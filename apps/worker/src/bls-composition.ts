import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { HttpTransport } from "../../../packages/contracts/src/index.js";
import {
  BlsClient,
  type BlsScopeKey,
} from "../../../packages/connectors/government-official/bls/src/client.js";
import {
  parseBlsConnectorConfig,
  type BlsConnectorConfig,
} from "../../../packages/connectors/government-official/bls/src/config.js";
import {
  BlsPoller,
  type BlsPollResult,
} from "../../../packages/connectors/government-official/bls/src/poller.js";
import {
  BlsReplayService,
  type BlsReplayResult,
} from "../../../packages/connectors/government-official/bls/src/replay.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../../packages/infrastructure/src/sqlite/database.js";
import { SqliteBlsIngestionStore } from "../../../packages/infrastructure/src/sqlite/bls-ingestion-store.js";
import { SqliteBlsSchedulerStore } from "../../../packages/infrastructure/src/sqlite/bls-scheduler-store.js";
import { migrateDatabase } from "../../../packages/infrastructure/src/sqlite/migrate.js";
import {
  SqliteSourceRateLimiter,
  SystemRateLimiterTime,
} from "../../../packages/infrastructure/src/sqlite/rate-limiter.js";

export const BLS_PRODUCTION_PIPELINE_ID = "bls_production_pipeline_v1" as const;

export interface BlsCompositionRoot {
  readonly config: BlsConnectorConfig;
  readonly database: SqliteDatabase;
  readonly workerId: string;
  pollScope(scope: BlsScopeKey): Promise<BlsPollResult>;
  pollDue(): Promise<
    readonly { scopeKey: BlsScopeKey; result: BlsPollResult }[]
  >;
  replayQuarantine(id: string): Promise<BlsReplayResult>;
  replayDeadLetter(id: string): Promise<BlsReplayResult>;
  health(): {
    sourceId: string;
    circuitAllowed: boolean;
    scopes: readonly {
      scopeKey: BlsScopeKey;
      enabled: boolean;
      status: string | null;
      consecutiveFailureCount: number;
    }[];
  };
  close(): void;
}

export async function loadBlsConfig(path: string): Promise<BlsConnectorConfig> {
  return parseBlsConnectorConfig(
    JSON.parse(await readFile(path, "utf8")) as unknown,
  );
}

export function composeBls(
  config: BlsConnectorConfig,
  transport: HttpTransport = unavailableTransport(),
): BlsCompositionRoot {
  const database = openSqliteDatabase(config.sqlitePath);
  migrateDatabase(database);
  const time = new SystemRateLimiterTime();
  const clock = { now: () => time.now() };
  const scheduler = new SqliteBlsSchedulerStore(database, clock);
  for (const scope of config.scopes) {
    if (scope.enabled)
      scheduler.configureScope({
        sourceId: config.sourceId,
        scopeKey: scope.scopeKey,
        targetIntervalSeconds: scope.scopeKey.startsWith("rss:")
          ? config.ordinaryRssIntervalSeconds
          : config.calendarIntervalSeconds,
        nextDueAt: clock.now(),
      });
  }
  const limiter = new SqliteSourceRateLimiter(database, {
    sourceId: config.sourceId,
    requestsPerSecond: config.requestRatePerSecond,
    burstCapacity: config.burstCapacity,
    safetyCeilingPerSecond: 1,
    time,
  });
  const client = new BlsClient({
    sourceId: config.sourceId,
    userAgent: config.userAgent,
    requestTimeoutMs: config.requestTimeoutMs,
    maximumAttempts: config.maximumAttempts,
    backoffBaseMs: config.backoffBaseMs,
    backoffCapMs: config.backoffCapMs,
    maximumRedirects: 2,
    transport,
    budget: limiter,
    accessControl: {
      isRequestAllowed: () => scheduler.isRequestAllowed(config.sourceId),
      openCircuit: (reason, at) =>
        scheduler.openCircuit(
          config.sourceId,
          reason,
          at,
          new Date(Date.parse(at) + 30 * 60_000).toISOString(),
        ),
    },
    clock,
    random: Math.random,
    wait: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  });
  const ingestion = new SqliteBlsIngestionStore(database);
  const workerId = `bls-worker-${String(process.pid)}`;
  const poller = new BlsPoller({
    config,
    client,
    scheduler,
    ingestion,
    clock,
    idFactory: stableId,
  });
  const pollScope = (scopeKey: BlsScopeKey) =>
    poller.pollScope(scopeKey, workerId);
  const pollDue = async () => {
    const results: { scopeKey: BlsScopeKey; result: BlsPollResult }[] = [];
    for (const scopeKey of scheduler.listDue(config.sourceId, clock.now())) {
      results.push({ scopeKey, result: await pollScope(scopeKey) });
    }
    return results;
  };
  const replayScope = async (scopeKey: BlsScopeKey) => {
    const definition = config.scopes.find(
      (value) => value.scopeKey === scopeKey,
    );
    if (!definition?.enabled) return null;
    scheduler.configureScope({
      sourceId: config.sourceId,
      scopeKey,
      targetIntervalSeconds: scopeKey.startsWith("rss:")
        ? config.ordinaryRssIntervalSeconds
        : config.calendarIntervalSeconds,
      nextDueAt: clock.now(),
    });
    return pollScope(scopeKey);
  };
  const replay = new BlsReplayService(ingestion, {
    replayQuarantine: async (record) => {
      const scope = scopeFromDelivery(record.deliveryEndpointId, config);
      const result = scope === null ? null : await replayScope(scope);
      if (result === null || !successful(result)) return "blocked";
      const identity = record.attemptedIdentity?.canonicalExternalId;
      if (identity === undefined || identity === null)
        return result.kind === "completed" && result.counts.quarantined === 0
          ? "resolved"
          : "blocked";
      const ledger = database.get<{ latest_outcome: string }>(
        "SELECT latest_outcome FROM bls_release_ledger WHERE source_id=? AND release_external_key=?",
        [record.sourceId, identity],
      );
      return ledger !== undefined && ledger.latest_outcome !== "quarantined"
        ? "resolved"
        : "blocked";
    },
    replayDeadLetter: async (job) => {
      const scope = scopeFromDelivery(job.deliveryEndpointId, config);
      const result = scope === null ? null : await replayScope(scope);
      return result !== null && successful(result) ? "resolved" : "blocked";
    },
  });
  let closed = false;
  return {
    config,
    database,
    workerId,
    pollScope,
    pollDue,
    replayQuarantine: (id) => replay.replayQuarantine(id),
    replayDeadLetter: (id) => replay.replayDeadLetter(id),
    health: () => ({
      sourceId: config.sourceId,
      circuitAllowed: scheduler.isRequestAllowed(config.sourceId),
      scopes: config.scopes.map((scope) => {
        const health = scheduler.findScopeHealth({
          sourceId: config.sourceId,
          scopeKey: scope.scopeKey,
        });
        return {
          scopeKey: scope.scopeKey,
          enabled: scope.enabled,
          status: health?.healthStatus ?? null,
          consecutiveFailureCount: health?.consecutiveFailureCount ?? 0,
        };
      }),
    }),
    close: () => {
      if (!closed) {
        closed = true;
        scheduler.releaseWorkerLeases(config.sourceId, workerId);
        database.close();
      }
    },
  };
}

function unavailableTransport(): HttpTransport {
  return {
    send: () =>
      Promise.reject(
        new Error(
          "BLS live transport is unavailable before separately approved Stage D",
        ),
      ),
  };
}
function stableId(prefix: string, value: string): string {
  return `${prefix}-${createHash("sha256").update(value).digest("hex")}`;
}
function scopeFromDelivery(
  value: string,
  config: BlsConnectorConfig,
): BlsScopeKey | null {
  return (
    config.scopes.find((scope) => value.endsWith(`:${scope.scopeKey}`))
      ?.scopeKey ?? null
  );
}
function successful(value: BlsPollResult): boolean {
  return value.kind === "completed" || value.kind === "completed_not_modified";
}
