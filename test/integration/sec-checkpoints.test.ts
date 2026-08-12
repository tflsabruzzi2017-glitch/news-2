import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  HttpRequest,
  HttpResponse,
  HttpTransport,
} from "../../packages/contracts/src/index.js";
import { SecEdgarClient } from "../../packages/connectors/government-official/sec-edgar/src/client.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecSchedulerStore } from "../../packages/infrastructure/src/sqlite/sec-scheduler-store.js";

const databases: SqliteDatabase[] = [];
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "sec-checkpoint-"));
  const database = openSqliteDatabase(join(directory, "checkpoint.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return {
    database,
    store: new SqliteSecSchedulerStore(database, {
      now: () => "2026-08-12T00:00:00.000Z",
    }),
  };
}
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("SEC strategy checkpoints", () => {
  it("atomically completes a poll run and advances a versioned checkpoint with validators", async () => {
    const { store } = await setup();
    store.completePollAndCheckpoint({
      pollRunId: "run-1",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "per_cik_submissions",
      scopeKey: "0000320193",
      startedAt: "2026-08-12T00:00:00.000Z",
      completedAt: "2026-08-12T00:00:01.000Z",
      httpStatus: 304,
      etag: "etag-1",
      lastModified: "Tue, 11 Aug 2026 23:59:59 GMT",
      cursorVersion: 1,
      cursorPayload: { strategyVersion: 1, lastSnapshot: "not_modified" },
      connectorVersion: "0.1.0",
    });
    expect(
      store.findCheckpoint("sec_edgar", "per_cik_submissions", "0000320193"),
    ).toMatchObject({
      cursorVersion: 1,
      lastCompleteRunId: "run-1",
      cursorPayload: { strategyVersion: 1, lastSnapshot: "not_modified" },
    });
    expect(store.findValidators("sec_edgar", "0000320193")).toEqual({
      etag: "etag-1",
      lastModified: "Tue, 11 Aug 2026 23:59:59 GMT",
    });
  });

  it("emits persisted validators on the next request and a 304 creates no filing versions", async () => {
    const { database, store } = await setup();
    store.completePollAndCheckpoint({
      pollRunId: "run-validators",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "per_cik_submissions",
      scopeKey: "0000320193",
      startedAt: "2026-08-12T00:00:00.000Z",
      completedAt: "2026-08-12T00:00:01.000Z",
      httpStatus: 200,
      etag: "persisted-etag",
      lastModified: "Tue, 11 Aug 2026 23:59:59 GMT",
      cursorVersion: 1,
      cursorPayload: {},
      connectorVersion: "0.1.0",
    });
    const requests: HttpRequest[] = [];
    const transport: HttpTransport = {
      send: (request): Promise<HttpResponse> => {
        requests.push(request);
        return Promise.resolve({
          status: 304,
          headers: {},
          body: new Uint8Array(),
          receivedAt: "2026-08-12T00:01:00.000Z",
        });
      },
    };
    const client = new SecEdgarClient({
      sourceId: "sec_edgar",
      userAgent: "US Market News <ops@marketnews.co>",
      requestTimeoutMs: 20_000,
      maximumAttempts: 4,
      backoffBaseMs: 100,
      backoffCapMs: 1_000,
      maximumRedirects: 2,
      transport,
      budget: { acquire: () => Promise.resolve(), pauseUntil: () => undefined },
      accessControl: {
        isRequestAllowed: () => true,
        openCircuit: () => undefined,
      },
      clock: { now: () => "2026-08-12T00:01:00.000Z" },
      random: () => 0,
      wait: () => Promise.resolve(),
    });
    const result = await client.getSubmissions({
      cik: "0000320193",
      validators: store.findValidators("sec_edgar", "0000320193"),
    });
    expect(result.kind).toBe("not_modified");
    store.completePollAndCheckpoint({
      pollRunId: "run-not-modified",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "per_cik_submissions",
      scopeKey: "0000320193",
      startedAt: "2026-08-12T00:01:00.000Z",
      completedAt: "2026-08-12T00:01:00.000Z",
      httpStatus: 304,
      etag: result.kind === "not_modified" ? result.etag : null,
      lastModified: result.kind === "not_modified" ? result.lastModified : null,
      cursorVersion: 1,
      cursorPayload: { strategyVersion: 1, lastSnapshot: "not_modified" },
      connectorVersion: "0.1.0",
    });
    expect(requests[0]?.headers).toMatchObject({
      "If-None-Match": "persisted-etag",
      "If-Modified-Since": "Tue, 11 Aug 2026 23:59:59 GMT",
    });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_versions",
      ),
    ).toEqual({ count: 0 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM source_item_observations",
      ),
    ).toEqual({ count: 0 });
    expect(
      store.findCheckpoint("sec_edgar", "per_cik_submissions", "0000320193")
        ?.lastCompleteRunId,
    ).toBe("run-not-modified");
  });

  it("rolls back run and checkpoint together under failure injection", async () => {
    const { database } = await setup();
    const store = new SqliteSecSchedulerStore(
      database,
      { now: () => "2026-08-12T00:00:00.000Z" },
      (step) => {
        if (step === "poll_run") throw new Error("injected");
      },
    );
    expect(() =>
      store.completePollAndCheckpoint({
        pollRunId: "run-1",
        sourceId: "sec_edgar",
        deliveryEndpointId: "sec_submissions",
        discoveryStrategy: "per_cik_submissions",
        scopeKey: "0000320193",
        startedAt: "2026-08-12T00:00:00.000Z",
        completedAt: "2026-08-12T00:00:01.000Z",
        httpStatus: 200,
        etag: null,
        lastModified: null,
        cursorVersion: 1,
        cursorPayload: {},
        connectorVersion: "0.1.0",
      }),
    ).toThrow("injected");
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM connector_poll_runs",
      ),
    ).toEqual({ count: 0 });
    expect(
      database.get<{ count: number }>(
        "SELECT count(*) AS count FROM connector_checkpoints",
      ),
    ).toEqual({ count: 0 });
  });
});
