import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  HttpRequest,
  HttpResponse,
  HttpTransport,
} from "../../packages/contracts/src/index.js";
import { SecEdgarClient } from "../../packages/connectors/government-official/sec-edgar/src/client.js";
import { PerCikSubmissionsDiscovery } from "../../packages/connectors/government-official/sec-edgar/src/discovery.js";
import { SecSnapshotPoller } from "../../packages/connectors/government-official/sec-edgar/src/poller.js";
import { InMemorySecOperationalEventSink } from "../../packages/connectors/government-official/sec-edgar/src/observability.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";
import { SqliteSecSchedulerStore } from "../../packages/infrastructure/src/sqlite/sec-scheduler-store.js";

const databases: SqliteDatabase[] = [];
class QueueTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  public constructor(private readonly responses: HttpResponse[]) {}
  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    const response = this.responses.shift();
    return response === undefined
      ? Promise.reject(new Error("missing response"))
      : Promise.resolve(response);
  }
}
const clock = { now: () => "2026-08-12T12:00:00.000Z" };
function response(payload: unknown, etag = '"v1"'): HttpResponse {
  return {
    status: 200,
    headers: { "content-type": "application/json", etag },
    body: new TextEncoder().encode(JSON.stringify(payload)),
    receivedAt: clock.now(),
  };
}
interface MutableRecent {
  [key: string]: unknown[];
  acceptanceDateTime: unknown[];
  filingDate: unknown[];
  items: unknown[];
  form: unknown[];
  accessionNumber: unknown[];
}
interface MutableSnapshot {
  filings: { recent: MutableRecent };
}
async function fixture(): Promise<MutableSnapshot> {
  return JSON.parse(
    await readFile(
      new URL("../fixtures/sec-edgar/domestic-company.json", import.meta.url),
      "utf8",
    ),
  ) as MutableSnapshot;
}
async function setup(
  responses: HttpResponse[],
  afterRow?: (count: number) => void,
) {
  const directory = await mkdtemp(join(tmpdir(), "sec-poller-"));
  const database = openSqliteDatabase(join(directory, "poller.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  const transport = new QueueTransport(responses);
  const events = new InMemorySecOperationalEventSink();
  const schedulerStore = new SqliteSecSchedulerStore(database, clock);
  schedulerStore.ensureConfiguredCik("sec_edgar", "0000320193", clock.now());
  const ingestionStore = new SqliteSecIngestionStore(database);
  const client = new SecEdgarClient({
    sourceId: "sec_edgar",
    userAgent: "US Market News <ops@marketnews.co>",
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 10,
    backoffCapMs: 100,
    maximumRedirects: 2,
    transport,
    budget: { acquire: () => Promise.resolve(), pauseUntil: () => undefined },
    accessControl: schedulerStore,
    clock,
    random: () => 0,
    wait: () => Promise.resolve(),
    events,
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
    rightsPolicySnapshotId: "rights:sec:v1",
    forms: ["8-K", "10-K", "10-Q"],
    allowlistFingerprint: "sha256:forms",
    bootstrapBoundary: "2026-08-05T00:00:00.000Z",
    events,
    ...(afterRow === undefined ? {} : { afterDurableRow: afterRow }),
  });
  return { database, poller, schedulerStore, transport, events };
}
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("SEC snapshot poll orchestration", () => {
  it("durably handles accepted, unchanged, versioned, filtered, and quarantined rows in one poll", async () => {
    const initial = await fixture();
    const mixed = structuredClone(initial);
    mixed.filings.recent.items[1] = "changed";
    mixed.filings.recent.form[2] = "8-K/A";
    mixed.filings.recent.acceptanceDateTime.push(null);
    mixed.filings.recent.filingDate.push(null);
    for (const key of Object.keys(mixed.filings.recent))
      if (!["acceptanceDateTime", "filingDate"].includes(key)) {
        const values = mixed.filings.recent[key];
        if (values !== undefined) values.push(values[0]);
      }
    mixed.filings.recent.accessionNumber[3] = "0000320193-26-000004";
    const { database, poller, events } = await setup([
      response(initial),
      response(mixed, '"v2"'),
    ]);
    await poller.poll({ cik: "0000320193", pollRunId: "initial" });
    const result = await poller.poll({ cik: "0000320193", pollRunId: "mixed" });
    expect(result).toMatchObject({
      kind: "completed",
      counts: {
        accepted: 0,
        unchanged: 1,
        versioned: 1,
        filtered: 1,
        quarantined: 1,
      },
    });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_items",
      ),
    ).toEqual({ count: 3 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_versions",
      ),
    ).toEqual({ count: 4 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM quarantine_records",
      ),
    ).toEqual({ count: 1 });
    expect(
      database.get<{ id: string }>(
        "SELECT last_complete_run_id AS id FROM connector_checkpoints",
      ),
    ).toEqual({ id: "mixed" });
    expect(events.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "sec_request_outcome", status: 200 }),
        expect.objectContaining({
          name: "sec_poll_completed",
          outcome: "completed",
        }),
      ]),
    );
    expect(JSON.stringify(events.events)).not.toMatch(
      /sentiment|importance|materiality|prediction|recommendation/iu,
    );
  });

  it("passes persisted validators through orchestration and completes 304 without filing writes", async () => {
    const payload = await fixture();
    const notModified: HttpResponse = {
      status: 304,
      headers: {},
      body: new Uint8Array(),
      receivedAt: clock.now(),
    };
    const { database, poller, transport } = await setup([
      response(payload, '"persisted"'),
      notModified,
    ]);
    await poller.poll({ cik: "0000320193", pollRunId: "one" });
    const before = database.get<{ count: number }>(
      "SELECT count(*) AS count FROM source_item_versions",
    );
    expect(
      await poller.poll({ cik: "0000320193", pollRunId: "two" }),
    ).toMatchObject({ kind: "not_modified" });
    expect(transport.requests[1]?.headers["If-None-Match"]).toBe('"persisted"');
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_versions",
      ),
    ).toEqual(before);
    expect(
      database.get<{ id: string }>(
        "SELECT last_complete_run_id AS id FROM connector_checkpoints",
      ),
    ).toEqual({ id: "two" });
  });
});
