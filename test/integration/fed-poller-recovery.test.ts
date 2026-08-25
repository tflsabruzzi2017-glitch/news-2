import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  Clock,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import { parseFedConnectorConfig } from "../../packages/connectors/government-official/federal-reserve/src/config.js";
import { FedDiscoveryAdapter } from "../../packages/connectors/government-official/federal-reserve/src/discovery.js";
import { FederalReservePoller } from "../../packages/connectors/government-official/federal-reserve/src/poller.js";
import { FedScopeSchedulingService } from "../../packages/connectors/government-official/federal-reserve/src/scheduler.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { SqliteFedIngestionStore } from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteFedSchedulerStore } from "../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import type { FedHttpResult } from "../../packages/connectors/government-official/federal-reserve/src/client.js";

const databases: SqliteDatabase[] = [];

class MutableClock implements Clock {
  public constructor(public timestamp: UtcTimestamp) {}
  public now(): UtcTimestamp {
    return this.timestamp;
  }
}

describe("Federal Reserve poller recovery", () => {
  it("replays after a crash before completion without duplicate item, version, or observation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "fed-poller-recovery-"));
    const database = openSqliteDatabase(join(directory, "recovery.sqlite"));
    databases.push(database);
    migrateDatabase(database);
    const clock = new MutableClock("2026-08-25T00:00:00.000Z");
    const schedulerStore = new SqliteFedSchedulerStore(database, clock);
    schedulerStore.configureScope({
      sourceId: "federal_reserve_board",
      scopeKey: "press_monetary",
      targetIntervalSeconds: 60,
      nextDueAt: clock.now(),
    });
    const ingestion = new SqliteFedIngestionStore(database);
    const xml = await readFile(
      new URL(
        "../fixtures/federal-reserve/rss/press_monetary.xml",
        import.meta.url,
      ),
      "utf8",
    );
    const client = {
      retrieve: (request: {
        readonly endpointKind: string;
      }): Promise<FedHttpResult> =>
        Promise.resolve({
          kind: "success",
          status: 200,
          body: new TextEncoder().encode(xml),
          etag: '"recovery"',
          lastModified: null,
          receivedAt: "2026-08-25T00:00:00.000Z",
          finalUrl:
            request.endpointKind === "rss"
              ? "https://www.federalreserve.gov/feeds/press_monetary.xml"
              : "https://www.federalreserve.gov/",
        }),
    };
    const make = (crash: boolean) =>
      new FederalReservePoller({
        config: config(join(directory, "recovery.sqlite")),
        scheduler: new FedScopeSchedulingService(schedulerStore, clock, {
          sourceId: "federal_reserve_board",
          targetIntervalSeconds: 60,
          leaseDurationSeconds: 30,
          cadenceSemantics: "target_not_guaranteed",
        }),
        client,
        discovery: new FedDiscoveryAdapter(client),
        ingestion,
        clock,
        idFactory: (kind, evidence) => `${kind}-${evidence}`,
        ...(crash
          ? {
              afterDurableOutcome: () => {
                throw new Error("injected-crash-before-checkpoint");
              },
            }
          : {}),
      });
    await expect(
      make(true).pollScope("press_monetary", "worker-1"),
    ).rejects.toThrow("injected-crash-before-checkpoint");
    expect(
      schedulerStore.readCheckpoint({
        sourceId: "federal_reserve_board",
        scopeKey: "press_monetary",
      }),
    ).toBeNull();
    expect(count(database, "source_items")).toBe(1);
    clock.timestamp = "2026-08-25T00:00:31.000Z";
    await expect(
      make(false).pollScope("press_monetary", "worker-2"),
    ).resolves.toMatchObject({ kind: "completed" });
    expect(count(database, "source_items")).toBe(1);
    expect(count(database, "source_item_versions")).toBe(1);
    expect(count(database, "source_item_observations")).toBe(1);
    expect(
      schedulerStore.readCheckpoint({
        sourceId: "federal_reserve_board",
        scopeKey: "press_monetary",
      }),
    ).not.toBeNull();
  });
});

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}

function config(sqlitePath: string) {
  return parseFedConnectorConfig({
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_board",
    governanceStatus: "approved",
    sourceGovernanceReference: "registry:fed:v1",
    rightsPolicySnapshotId: "rights:fed:v1",
    identityPolicyVersion: "fed-identity-v1",
    publicationEvidencePolicyVersion: "fed-publication-v1",
    connectorVersion: "0.1.0",
    userAgent: "US Market News <fed-ops@usmarketnews.com>",
    sqlitePath,
    pollTargetIntervalSeconds: 60,
    bootstrapLookbackDays: 7,
    requestRatePerSecond: 1,
    burstCapacity: 1,
    requestTimeoutMs: 20000,
    maximumAttempts: 4,
    backoffBaseMs: 1000,
    backoffCapMs: 30000,
    calendarDiscoveryMode: "current_and_previous_year",
    historicalBackfill: null,
    scopes: [
      [
        "press_monetary",
        "https://www.federalreserve.gov/feeds/press_monetary.xml",
        true,
      ],
      [
        "press_bcreg",
        "https://www.federalreserve.gov/feeds/press_bcreg.xml",
        true,
      ],
      [
        "press_other",
        "https://www.federalreserve.gov/feeds/press_other.xml",
        false,
      ],
      ["speeches", "https://www.federalreserve.gov/feeds/speeches.xml", true],
      ["testimony", "https://www.federalreserve.gov/feeds/testimony.xml", true],
      [
        "fomc_calendar",
        "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
        true,
      ],
    ].map(([scopeKey, endpoint, enabled]) => ({ scopeKey, endpoint, enabled })),
    otherAnnouncementsRuleset: {
      version: "fed-other:v1",
      governanceReference: "registry:fed-other:v1",
      defaultDecision: "filter",
      rules: [],
    },
  });
}
