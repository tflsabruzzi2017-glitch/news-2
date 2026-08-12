import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  HttpResponse,
  HttpTransport,
} from "../../packages/contracts/src/index.js";
import { SecEdgarClient } from "../../packages/connectors/government-official/sec-edgar/src/client.js";
import { PerCikSubmissionsDiscovery } from "../../packages/connectors/government-official/sec-edgar/src/discovery.js";
import { SecSnapshotPoller } from "../../packages/connectors/government-official/sec-edgar/src/poller.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";
import { SqliteSecSchedulerStore } from "../../packages/infrastructure/src/sqlite/sec-scheduler-store.js";
const databases: SqliteDatabase[] = [];
const now = "2026-08-12T12:00:00.000Z";
interface MutableSnapshot {
  filings: { recent: { form: unknown[] } };
}
async function payload(): Promise<MutableSnapshot> {
  return JSON.parse(
    await readFile(
      new URL("../fixtures/sec-edgar/domestic-company.json", import.meta.url),
      "utf8",
    ),
  ) as MutableSnapshot;
}
async function build(responses: HttpResponse[], failAfter?: number) {
  const dir = await mkdtemp(join(tmpdir(), "sec-recovery-"));
  const database = openSqliteDatabase(join(dir, "db.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  let row = 0;
  const transport: HttpTransport = {
    send: () => {
      const value = responses.shift();
      return value ? Promise.resolve(value) : Promise.reject(new Error("none"));
    },
  };
  const clock = { now: () => now };
  const schedulerStore = new SqliteSecSchedulerStore(database, clock);
  const ingestionStore = new SqliteSecIngestionStore(database);
  schedulerStore.ensureConfiguredCik("sec_edgar", "0000320193", clock.now());
  const client = new SecEdgarClient({
    sourceId: "sec_edgar",
    userAgent: "US Market News <ops@marketnews.co>",
    requestTimeoutMs: 20_000,
    maximumAttempts: 1,
    backoffBaseMs: 1,
    backoffCapMs: 1,
    maximumRedirects: 1,
    transport,
    budget: { acquire: () => Promise.resolve(), pauseUntil: () => undefined },
    accessControl: schedulerStore,
    clock,
    random: () => 0,
    wait: () => Promise.resolve(),
  });
  const discovery = new PerCikSubmissionsDiscovery(client, {
    sourceId: "sec_edgar",
    deliveryEndpointId: "sec_submissions",
    discoveryStrategy: "per_cik_submissions",
    clock,
  });
  const poller = new SecSnapshotPoller({
    discovery,
    ingestionStore,
    schedulerStore,
    clock,
    sourceId: "sec_edgar",
    deliveryEndpointId: "sec_submissions",
    discoveryStrategy: "per_cik_submissions",
    connectorVersion: "0.1.0",
    rightsPolicySnapshotId: "rights:v1",
    forms: ["8-K", "10-K", "10-Q"],
    allowlistFingerprint: "sha256:x",
    bootstrapBoundary: "2026-08-05T00:00:00.000Z",
    afterDurableRow: () => {
      row += 1;
      if (row === failAfter) throw new Error("crash");
    },
  });
  return { database, poller };
}
function ok(body: unknown): HttpResponse {
  return {
    status: 200,
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode(JSON.stringify(body)),
    receivedAt: now,
  };
}
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
describe("SEC poll recovery", () => {
  it("replays safely after a crash before snapshot completion", async () => {
    const body = await payload();
    const { database, poller } = await build([ok(body), ok(body)], 2);
    await expect(
      poller.poll({ cik: "0000320193", pollRunId: "crash" }),
    ).rejects.toThrow("crash");
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM connector_checkpoints",
      ),
    ).toEqual({ count: 0 });
    expect(
      await poller.poll({ cik: "0000320193", pollRunId: "replay" }),
    ).toMatchObject({ kind: "completed" });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_items",
      ),
    ).toEqual({ count: 3 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_versions",
      ),
    ).toEqual({ count: 3 });
  });
  it("does not advance checkpoint for structural corruption or exhausted transport", async () => {
    const corrupt = await payload();
    corrupt.filings.recent.form.pop();
    const dead: HttpResponse = {
      status: 500,
      headers: {},
      body: new Uint8Array(),
      receivedAt: now,
    };
    const { database, poller } = await build([ok(corrupt), dead]);
    expect(
      await poller.poll({ cik: "0000320193", pollRunId: "corrupt" }),
    ).toMatchObject({ kind: "snapshot_quarantined" });
    expect(
      await poller.poll({ cik: "0000320193", pollRunId: "dead" }),
    ).toMatchObject({ kind: "dead_letter" });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM connector_checkpoints",
      ),
    ).toEqual({ count: 0 });
  });
});
