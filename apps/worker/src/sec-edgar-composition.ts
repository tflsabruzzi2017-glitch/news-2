import { readFile } from "node:fs/promises";

import type {
  HttpResponse,
  HttpTransport,
} from "../../../packages/contracts/src/index.js";
import { SecEdgarClient } from "../../../packages/connectors/government-official/sec-edgar/src/client.js";
import {
  parseSecConnectorConfig,
  type SecConnectorConfig,
} from "../../../packages/connectors/government-official/sec-edgar/src/config.js";
import { PerCikSubmissionsDiscovery } from "../../../packages/connectors/government-official/sec-edgar/src/discovery.js";
import { resolveBootstrapBoundary } from "../../../packages/connectors/government-official/sec-edgar/src/eligibility.js";
import {
  SecSnapshotPoller,
  type SecPollResult,
} from "../../../packages/connectors/government-official/sec-edgar/src/poller.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecIngestionStore } from "../../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";
import {
  SqliteSecRateLimiter,
  SystemRateLimiterTime,
} from "../../../packages/infrastructure/src/sqlite/rate-limiter.js";
import { SqliteSecSchedulerStore } from "../../../packages/infrastructure/src/sqlite/sec-scheduler-store.js";

export const SEC_PRODUCTION_PIPELINE_ID = "sec_edgar_production_pipeline_v1";

export interface SecCompositionRoot {
  readonly config: SecConnectorConfig;
  readonly database: SqliteDatabase;
  readonly schedulerStore: SqliteSecSchedulerStore;
  pollCik(cik: string): Promise<SecPollResult>;
  close(): void;
}

export async function loadSecConfig(path: string): Promise<SecConnectorConfig> {
  return parseSecConnectorConfig(
    JSON.parse(await readFile(path, "utf8")) as unknown,
  );
}

export async function composeSecEdgar(
  config: SecConnectorConfig,
): Promise<SecCompositionRoot> {
  const database = openSqliteDatabase(config.sqlitePath);
  migrateDatabase(database);
  const time = new SystemRateLimiterTime();
  const clock = { now: () => time.now() };
  const schedulerStore = new SqliteSecSchedulerStore(database, clock);
  for (const entry of config.watchlist.filter((item) => item.enabled))
    schedulerStore.ensureConfiguredCik(config.sourceId, entry.cik, clock.now());
  const transport = await createTransportFromEnvironment();
  const limiter = new SqliteSecRateLimiter(database, {
    sourceId: config.sourceId,
    requestsPerSecond: config.requestRatePerSecond,
    burstCapacity: config.burstCapacity,
    safetyCeilingPerSecond: 10,
    time,
  });
  const client = new SecEdgarClient({
    sourceId: config.sourceId,
    userAgent: config.userAgent,
    requestTimeoutMs: config.requestTimeoutMs,
    maximumAttempts: config.maximumAttempts,
    backoffBaseMs: config.backoffBaseMs,
    backoffCapMs: config.backoffCapMs,
    maximumRedirects: 2,
    transport,
    budget: limiter,
    accessControl: schedulerStore,
    clock,
    random: Math.random,
    wait: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  });
  const discovery = new PerCikSubmissionsDiscovery(client, {
    sourceId: config.sourceId,
    deliveryEndpointId: config.deliveryEndpointId,
    discoveryStrategy: "per_cik_submissions",
    clock,
  });
  const ingestionStore = new SqliteSecIngestionStore(database);
  const workerId = `worker-${String(process.pid)}`;
  const poller = new SecSnapshotPoller({
    discovery,
    ingestionStore,
    schedulerStore,
    clock,
    sourceId: config.sourceId,
    deliveryEndpointId: config.deliveryEndpointId,
    discoveryStrategy: "per_cik_submissions",
    connectorVersion: config.connectorVersion,
    rightsPolicySnapshotId: config.rightsPolicySnapshotId,
    forms: config.forms,
    allowlistFingerprint: config.allowlistFingerprint,
    bootstrapBoundary: resolveBootstrapBoundary({
      asOf: clock.now(),
      lookbackDays: config.bootstrapLookbackDays,
      bootstrapSince: null,
    }),
    workerId,
  });
  return {
    config,
    database,
    schedulerStore,
    pollCik: (cik) =>
      poller.poll({ cik, pollRunId: `poll-${cik}-${Date.now().toString(36)}` }),
    close: () => {
      schedulerStore.releaseWorkerLeases(config.sourceId, workerId);
      database.close();
    },
  };
}

async function createTransportFromEnvironment(): Promise<HttpTransport> {
  const fixture = process.env.SEC_EDGAR_OFFLINE_FIXTURE;
  if (fixture === undefined) {
    if (process.env.SEC_EDGAR_LIVE_ENABLED === "true") {
      return {
        send: async (request): Promise<HttpResponse> => {
          const response = await fetch(request.url, {
            method: "GET",
            headers: request.headers,
            signal: AbortSignal.timeout(request.timeoutMs),
            redirect: "manual",
          });
          return {
            status: response.status,
            headers: Object.fromEntries(response.headers.entries()),
            body: new Uint8Array(await response.arrayBuffer()),
            receivedAt: new Date().toISOString(),
          };
        },
      };
    }
    return {
      send: () =>
        Promise.reject(
          new Error("Live SEC transport requires explicit opt-in"),
        ),
    };
  }
  const body = await readFile(fixture);
  return {
    send: (): Promise<HttpResponse> =>
      Promise.resolve({
        status: 200,
        headers: { "content-type": "application/json" },
        body,
        receivedAt: new Date().toISOString(),
      }),
  };
}
