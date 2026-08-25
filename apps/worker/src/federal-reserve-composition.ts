import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type {
  HttpResponse,
  HttpTransport,
} from "../../../packages/contracts/src/index.js";
import { FederalReserveClient } from "../../../packages/connectors/government-official/federal-reserve/src/client.js";
import {
  parseFedConnectorConfig,
  type FedConnectorConfig,
} from "../../../packages/connectors/government-official/federal-reserve/src/config.js";
import { FedDiscoveryAdapter } from "../../../packages/connectors/government-official/federal-reserve/src/discovery.js";
import {
  FederalReservePoller,
  type FedPollResult,
} from "../../../packages/connectors/government-official/federal-reserve/src/poller.js";
import {
  FedOperationalRecorder,
  type FedOperationalSnapshot,
} from "../../../packages/connectors/government-official/federal-reserve/src/observability.js";
import {
  FedReplayService,
  type FedReplayResult,
} from "../../../packages/connectors/government-official/federal-reserve/src/replay.js";
import { FedScopeSchedulingService } from "../../../packages/connectors/government-official/federal-reserve/src/scheduler.js";
import {
  FED_SCOPE_KEYS,
  type FedScopeKey,
} from "../../../packages/connectors/government-official/federal-reserve/src/types.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../../packages/infrastructure/src/sqlite/database.js";
import { SqliteFedIngestionStore } from "../../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import { SqliteFedSchedulerStore } from "../../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import { migrateDatabase } from "../../../packages/infrastructure/src/sqlite/migrate.js";
import {
  SqliteSourceRateLimiter,
  SystemRateLimiterTime,
} from "../../../packages/infrastructure/src/sqlite/rate-limiter.js";
import {
  createFederalReserveLiveTransport,
  isFederalReserveLiveEnabled,
} from "./federal-reserve-live-transport.js";

export const FEDERAL_RESERVE_PRODUCTION_PIPELINE_ID =
  "federal_reserve_production_pipeline_v1";

export interface FederalReserveHealth {
  readonly sourceId: string;
  readonly circuitAllowed: boolean;
  readonly scopes: readonly {
    readonly scopeKey: FedScopeKey;
    readonly enabled: boolean;
    readonly status: string | null;
    readonly lastCompletedAt: string | null;
    readonly consecutiveFailureCount: number;
  }[];
}

export interface FederalReserveCompositionRoot {
  readonly config: FedConnectorConfig;
  readonly database: SqliteDatabase;
  readonly schedulerStore: SqliteFedSchedulerStore;
  readonly workerId: string;
  pollScope(scopeKey: FedScopeKey): Promise<FedPollResult>;
  replayFiltered(id: string): Promise<FedReplayResult>;
  replayQuarantine(id: string): Promise<FedReplayResult>;
  replayDeadLetter(id: string): Promise<FedReplayResult>;
  health(): FederalReserveHealth;
  operationalSnapshot(): FedOperationalSnapshot;
  close(): void;
}

export async function loadFederalReserveConfig(
  path: string,
): Promise<FedConnectorConfig> {
  return parseFedConnectorConfig(
    JSON.parse(await readFile(path, "utf8")) as unknown,
  );
}

export async function composeFederalReserve(
  config: FedConnectorConfig,
): Promise<FederalReserveCompositionRoot> {
  const database = openSqliteDatabase(config.sqlitePath);
  migrateDatabase(database);
  const time = new SystemRateLimiterTime();
  const clock = { now: () => time.now() };
  const schedulerStore = new SqliteFedSchedulerStore(database, clock);
  for (const scope of config.scopes) {
    schedulerStore.configureScope({
      sourceId: config.sourceId,
      scopeKey: scope.scopeKey,
      targetIntervalSeconds: config.pollTargetIntervalSeconds,
      nextDueAt: clock.now(),
    });
  }
  const scheduler = new FedScopeSchedulingService(schedulerStore, clock, {
    sourceId: config.sourceId,
    targetIntervalSeconds: config.pollTargetIntervalSeconds,
    leaseDurationSeconds: 30,
    cadenceSemantics: "target_not_guaranteed",
  });
  const limiter = new SqliteSourceRateLimiter(database, {
    sourceId: config.sourceId,
    requestsPerSecond: config.requestRatePerSecond,
    burstCapacity: config.burstCapacity,
    safetyCeilingPerSecond: 10,
    time,
  });
  const client = new FederalReserveClient({
    sourceId: config.sourceId,
    userAgent: config.userAgent,
    requestTimeoutMs: config.requestTimeoutMs,
    maximumAttempts: config.maximumAttempts,
    backoffBaseMs: config.backoffBaseMs,
    backoffCapMs: config.backoffCapMs,
    maximumRedirects: 2,
    transport: await createFederalReserveTransportFromEnvironment(),
    budget: limiter,
    accessControl: {
      isRequestAllowed: () => schedulerStore.isRequestAllowed(config.sourceId),
      openCircuit: (reason, at) =>
        schedulerStore.openCircuit(config.sourceId, reason, at),
    },
    clock,
    random: Math.random,
    wait: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  });
  const ingestion = new SqliteFedIngestionStore(database);
  const operational = new FedOperationalRecorder();
  const workerId = `fed-worker-${String(process.pid)}`;
  const poller = new FederalReservePoller({
    config,
    scheduler,
    client,
    discovery: new FedDiscoveryAdapter(client),
    ingestion,
    clock,
    idFactory: stableId,
  });
  const pollScope = async (scopeKey: FedScopeKey): Promise<FedPollResult> => {
    const at = clock.now();
    const result = await poller.pollScope(scopeKey, workerId);
    operational.record({
      kind: "poll",
      sourceId: config.sourceId,
      scopeKey,
      at,
      result: result.kind,
    });
    if (result.kind === "completed") {
      const parsedCount =
        result.counts.accepted +
        result.counts.unchanged +
        result.counts.versioned +
        result.counts.filtered +
        result.counts.quarantined;
      operational.record({
        kind: "parse",
        sourceId: config.sourceId,
        scopeKey,
        at,
        count: parsedCount,
      });
      operational.record({
        kind: "identity_convergence",
        sourceId: config.sourceId,
        scopeKey,
        at,
        count: parsedCount - result.counts.quarantined,
      });
      operational.record({
        kind: "outcome",
        sourceId: config.sourceId,
        scopeKey,
        at,
        counts: result.counts,
      });
      operational.record({
        kind: "checkpoint",
        sourceId: config.sourceId,
        scopeKey,
        at: clock.now(),
        state: "completed",
      });
    } else if (result.kind === "completed_not_modified") {
      operational.record({
        kind: "checkpoint",
        sourceId: config.sourceId,
        scopeKey,
        at: clock.now(),
        state: "not_modified",
      });
    } else if (result.kind === "circuit_open") {
      operational.record({
        kind: "circuit",
        sourceId: config.sourceId,
        scopeKey: null,
        at: clock.now(),
        state: "open",
      });
    }
    return result;
  };
  const replayScope = async (scopeKey: FedScopeKey): Promise<FedPollResult> => {
    schedulerStore.configureScope({
      sourceId: config.sourceId,
      scopeKey,
      targetIntervalSeconds: config.pollTargetIntervalSeconds,
      nextDueAt: clock.now(),
    });
    return pollScope(scopeKey);
  };
  const replay = new FedReplayService(ingestion, {
    replayFiltered: async (decision) => {
      const result = await replayScope(decision.scopeKey);
      const ledger = ingestion.findArtifactLedger({
        sourceId: decision.sourceId,
        artifactExternalKey: decision.artifactExternalKey,
      });
      return isSuccessfulPoll(result) &&
        ledger !== null &&
        ledger.latestOutcome !== "filtered_other_announcement"
        ? "resolved"
        : "blocked";
    },
    replayQuarantine: async (record) => {
      const scope = replayScopeFromRecord(
        record.attemptedIdentity?.scopeKey,
        record.deliveryEndpointId,
      );
      if (scope === null) return "blocked";
      const result = await replayScope(scope);
      if (!isSuccessfulPoll(result)) return "blocked";
      const stableIdentity = record.attemptedIdentity?.canonicalExternalId;
      if (stableIdentity !== undefined) {
        const ledger = database.get<{ readonly latest_outcome: string }>(
          `SELECT latest_outcome FROM fed_artifact_ledger
           WHERE source_id = ? AND artifact_external_key = ?`,
          [record.sourceId, stableIdentity],
        );
        return ledger !== undefined && ledger.latest_outcome !== "quarantined"
          ? "resolved"
          : "blocked";
      }
      return result.kind === "completed" && result.counts.quarantined === 0
        ? "resolved"
        : "blocked";
    },
    replayDeadLetter: async (job) => {
      const scope = replayScopeFromRecord(null, job.deliveryEndpointId);
      if (scope === null) return "blocked";
      return isSuccessfulPoll(await replayScope(scope))
        ? "resolved"
        : "blocked";
    },
  });
  let closed = false;
  return {
    config,
    database,
    schedulerStore,
    workerId,
    pollScope,
    replayFiltered: (id) =>
      observedReplay("filter", id, replay.replayFiltered(id)),
    replayQuarantine: (id) =>
      observedReplay("quarantine", id, replay.replayQuarantine(id)),
    replayDeadLetter: (id) =>
      observedReplay("dead_letter", id, replay.replayDeadLetter(id)),
    health: () => {
      const value = {
        sourceId: config.sourceId,
        circuitAllowed: schedulerStore.isRequestAllowed(config.sourceId),
        scopes: config.scopes.map((scope) => {
          const health = schedulerStore.findScopeHealth({
            sourceId: config.sourceId,
            scopeKey: scope.scopeKey,
          });
          return {
            scopeKey: scope.scopeKey,
            enabled: scope.enabled,
            status: health?.healthStatus ?? null,
            lastCompletedAt: health?.lastCompletedAt ?? null,
            consecutiveFailureCount: health?.consecutiveFailureCount ?? 0,
          };
        }),
      };
      operational.record({
        kind: "health",
        sourceId: config.sourceId,
        scopeKey: null,
        at: clock.now(),
        status: value.circuitAllowed ? "available" : "circuit_open",
      });
      return value;
    },
    operationalSnapshot: () => operational.snapshot(),
    close: () => {
      if (closed) return;
      closed = true;
      schedulerStore.releaseWorkerLeases(config.sourceId, workerId);
      database.close();
    },
  };

  async function observedReplay(
    targetKind: "filter" | "quarantine" | "dead_letter",
    targetId: string,
    resultPromise: Promise<FedReplayResult>,
  ): Promise<FedReplayResult> {
    const result = await resultPromise;
    operational.record({
      kind: "replay",
      sourceId: config.sourceId,
      scopeKey: null,
      at: clock.now(),
      targetKind,
      targetReference: stableId("fed-replay-target", targetId),
      result,
    });
    return result;
  }
}

interface FederalReserveTransportEnvironmentDependencies {
  readonly createLiveTransport: () => HttpTransport;
}

export async function createFederalReserveTransportFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  dependencies: Partial<FederalReserveTransportEnvironmentDependencies> = {},
): Promise<HttpTransport> {
  const fixturePath = environment.FEDERAL_RESERVE_OFFLINE_FIXTURE;
  const liveEnabled = isFederalReserveLiveEnabled(environment);
  if (fixturePath !== undefined && liveEnabled) {
    throw new Error(
      "FEDERAL_RESERVE_OFFLINE_FIXTURE and FEDERAL_RESERVE_LIVE_ENABLED=true cannot be enabled together",
    );
  }
  if (liveEnabled) {
    return (
      dependencies.createLiveTransport ?? createFederalReserveLiveTransport
    )();
  }
  if (fixturePath === undefined) {
    return {
      send: () =>
        Promise.reject(
          new Error(
            "Live Federal Reserve transport requires exact explicit opt-in FEDERAL_RESERVE_LIVE_ENABLED=true",
          ),
        ),
    };
  }
  const manifest = parseOfflineManifest(
    JSON.parse(await readFile(fixturePath, "utf8")) as unknown,
  );
  return {
    send: (request): Promise<HttpResponse> => {
      const response = manifest.responses[request.url];
      if (response === undefined) {
        return Promise.reject(
          new Error(`No offline Federal Reserve response for ${request.url}`),
        );
      }
      return Promise.resolve({
        status: response.status,
        headers: response.headers,
        body: new TextEncoder().encode(response.body),
        receivedAt: new Date().toISOString(),
      });
    },
  };
}

interface OfflineManifest {
  readonly responses: Readonly<
    Record<
      string,
      {
        readonly status: number;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: string;
      }
    >
  >;
}

function parseOfflineManifest(input: unknown): OfflineManifest {
  if (
    typeof input !== "object" ||
    input === null ||
    !("responses" in input) ||
    typeof input.responses !== "object" ||
    input.responses === null
  ) {
    throw new Error("Invalid Federal Reserve offline response manifest");
  }
  return input as OfflineManifest;
}

function replayScopeFromRecord(
  attemptedScope: string | null | undefined,
  deliveryEndpointId: string,
): FedScopeKey | null {
  const candidate = attemptedScope ?? deliveryEndpointId.split(":").at(-1);
  return FED_SCOPE_KEYS.find((scope) => scope === candidate) ?? null;
}

function isSuccessfulPoll(result: FedPollResult): boolean {
  return (
    result.kind === "completed" || result.kind === "completed_not_modified"
  );
}

function stableId(kind: string, evidence: string): string {
  return `${kind}-${createHash("sha256").update(evidence).digest("hex")}`;
}
