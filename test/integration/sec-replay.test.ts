import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SecReplayService } from "../../packages/connectors/government-official/sec-edgar/src/replay.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";
const databases: SqliteDatabase[] = [];
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "sec-replay-"));
  const database = openSqliteDatabase(join(directory, "db.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return { database, store: new SqliteSecIngestionStore(database) };
}
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});
describe("SEC deterministic replay", () => {
  it("replays filing quarantine with original identity/first observation and remains idempotent", async () => {
    const { database, store } = await setup();
    store.persistStandaloneQuarantine({
      quarantineRecordId: "q-filing",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      attemptedIdentity: {
        sourceId: "sec_edgar",
        scopeKey: "0000320193",
        canonicalExternalId: "0000320193-26-000001",
      },
      reasonCodes: ["MISSING_PUBLICATION_TIME"],
      classification: "schema",
      safeDiagnosticReference: "sha256:row",
      connectorVersion: "0.1.0",
      ruleVersion: "v1",
      firstObservedAt: "2026-08-11T12:00:00.000Z",
      quarantinedAt: "2026-08-12T12:00:00.000Z",
      attemptCount: 1,
      replayState: "available",
    });
    const seen: unknown[] = [];
    const service = new SecReplayService(store, {
      replayQuarantine: (record) => {
        seen.push(record);
        return Promise.resolve("resolved");
      },
      replayDeadLetter: () => Promise.resolve("resolved"),
    });
    expect(await service.replayQuarantine("q-filing")).toBe("resolved");
    expect(await service.replayQuarantine("q-filing")).toBe("already_resolved");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      attemptedIdentity: { canonicalExternalId: "0000320193-26-000001" },
      firstObservedAt: "2026-08-11T12:00:00.000Z",
    });
    expect(
      database.get<{ replay_state: string }>(
        "SELECT replay_state FROM quarantine_records",
      ),
    ).toEqual({ replay_state: "resolved" });
  });
  it("replays snapshot quarantine and dead letter once with original job identity", async () => {
    const { store } = await setup();
    store.persistStandaloneQuarantine({
      quarantineRecordId: "q-snapshot",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      attemptedIdentity: null,
      reasonCodes: ["INCOMPATIBLE_RECENT_ARRAY_LENGTHS"],
      classification: "schema",
      safeDiagnosticReference: "sha256:snapshot",
      connectorVersion: "0.1.0",
      ruleVersion: "v1",
      firstObservedAt: "2026-08-12T12:00:00.000Z",
      quarantinedAt: "2026-08-12T12:00:00.000Z",
      attemptCount: 1,
      replayState: "available",
    });
    store.persistDeadLetter({
      deadLetterJobId: "d-1",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      jobType: "sec_submissions_snapshot",
      idempotencyKey: "sec|cik|run",
      checkpointReference: "checkpoint-1",
      attemptCount: 4,
      lastErrorClassification: "transient",
      traceId: "trace-1",
      failedAt: "2026-08-12T12:00:00.000Z",
      replayState: "available",
    });
    const calls: string[] = [];
    const service = new SecReplayService(store, {
      replayQuarantine: (record) => {
        calls.push(record.quarantineRecordId);
        return Promise.resolve("resolved");
      },
      replayDeadLetter: (job) => {
        calls.push(job.idempotencyKey);
        return Promise.resolve("resolved");
      },
    });
    expect(await service.replayQuarantine("q-snapshot")).toBe("resolved");
    expect(await service.replayDeadLetter("d-1")).toBe("resolved");
    expect(await service.replayDeadLetter("d-1")).toBe("already_resolved");
    expect(calls).toEqual(["q-snapshot", "sec|cik|run"]);
  });
});
