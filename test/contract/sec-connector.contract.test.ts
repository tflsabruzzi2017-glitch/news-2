import { readFileSync } from "node:fs";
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
import { parseSecConnectorConfig } from "../../packages/connectors/government-official/sec-edgar/src/config.js";
import { PerCikSubmissionsDiscovery } from "../../packages/connectors/government-official/sec-edgar/src/discovery.js";
import { mapSecFiling } from "../../packages/connectors/government-official/sec-edgar/src/mapper.js";
import { parseSecSubmissionsSnapshot } from "../../packages/connectors/government-official/sec-edgar/src/parser.js";
import { SecReplayService } from "../../packages/connectors/government-official/sec-edgar/src/replay.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";

const NOW = "2026-08-12T12:00:00.000Z";
const databases: SqliteDatabase[] = [];

function fixture(): unknown {
  return JSON.parse(
    readFileSync(
      new URL("../fixtures/sec-edgar/domestic-company.json", import.meta.url),
      "utf8",
    ),
  ) as unknown;
}

class RecordingTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];

  public constructor(private readonly response: HttpResponse) {}

  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    return Promise.resolve(this.response);
  }
}

function jsonResponse(body: unknown): HttpResponse {
  return {
    status: 200,
    headers: {
      "content-type": "application/json",
      etag: '"contract-fixture"',
    },
    body: new TextEncoder().encode(JSON.stringify(body)),
    receivedAt: NOW,
  };
}

function client(transport: HttpTransport): SecEdgarClient {
  return new SecEdgarClient({
    sourceId: "sec_edgar",
    userAgent: "US Market News <ops@marketnews.co>",
    requestTimeoutMs: 20_000,
    maximumAttempts: 1,
    backoffBaseMs: 100,
    backoffCapMs: 1_000,
    maximumRedirects: 2,
    transport,
    budget: { acquire: () => Promise.resolve(), pauseUntil: () => undefined },
    accessControl: {
      isRequestAllowed: () => true,
      openCircuit: () => undefined,
    },
    clock: { now: () => "2026-08-12T11:59:59.000Z" },
    random: () => 0,
    wait: () => Promise.resolve(),
  });
}

async function migratedStore(): Promise<SqliteSecIngestionStore> {
  const directory = await mkdtemp(join(tmpdir(), "sec-contract-"));
  const database = openSqliteDatabase(join(directory, "contract.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return new SqliteSecIngestionStore(database);
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("provider-neutral source connector compliance contract", () => {
  it("requires active governed configuration and emits a provider envelope through an injected transport", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sec-contract-config-"));
    const config = parseSecConnectorConfig({
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      governanceStatus: "approved",
      sourceGovernanceReference: "source-registry:sec:v1",
      rightsPolicySnapshotId: "rights:sec:v1",
      connectorVersion: "0.1.0",
      userAgent: "US Market News <ops@marketnews.co>",
      sqlitePath: join(directory, "contract.sqlite"),
      pollTargetIntervalSeconds: 60,
      bootstrapLookbackDays: 7,
      requestRatePerSecond: 2,
      burstCapacity: 1,
      requestTimeoutMs: 20_000,
      maximumAttempts: 4,
      backoffBaseMs: 100,
      backoffCapMs: 1_000,
      forms: ["8-K"],
      watchlist: [{ cik: "320193", enabled: true }],
    });
    const transport = new RecordingTransport(jsonResponse(fixture()));
    const discovery = new PerCikSubmissionsDiscovery(client(transport), {
      sourceId: config.sourceId,
      deliveryEndpointId: config.deliveryEndpointId,
      discoveryStrategy: "per_cik_submissions",
      clock: { now: () => "2026-08-12T11:59:59.000Z" },
    });

    const result = await discovery.discover({
      cik: config.watchlist[0]?.cik ?? "",
      validators: null,
    });

    expect(config).toMatchObject({
      governanceStatus: "approved",
      schedulingSemantics: "target_not_guaranteed",
    });
    expect(result.kind).toBe("discovered");
    if (result.kind !== "discovered") return;
    expect(result.filings[0]).toMatchObject({
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "per_cik_submissions",
      scopeKey: "0000320193",
      identityEvidence: {
        cik: "0000320193",
        accessionNumber: "0000320193-26-000001",
      },
      publicationTimeEvidence: {
        origin: "sec_acceptance_datetime",
      },
      observedAt: "2026-08-12T11:59:59.000Z",
      retrievedAt: NOW,
    });
    expect(transport.requests[0]?.url).toBe(
      "https://data.sec.gov/submissions/CIK0000320193.json",
    );
  });

  it("keeps canonical and provider records separate while identity, time provenance, and rights remain stable", () => {
    const parsed = parseSecSubmissionsSnapshot(fixture());
    expect(parsed.kind).toBe("enumerated");
    if (parsed.kind !== "enumerated") return;
    const row = parsed.rows[0];
    if (row === undefined) throw new Error("Expected representative filing");
    const mapped = mapSecFiling({
      row,
      issuer: parsed.issuer,
      discoveryReceipt: {
        receiptId: "receipt-contract",
        sourceId: "sec_edgar",
        cik: row.cik,
        accessionNumber: row.accessionNumber,
        firstObservedAt: "2026-08-12T11:59:59.000Z",
      },
      retrievedAt: NOW,
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "per_cik_submissions",
      rightsPolicySnapshotId: "rights:sec:v1",
      connectorVersion: "0.1.0",
    });

    expect(mapped.kind).toBe("mapped");
    if (mapped.kind !== "mapped") return;
    expect(mapped.sourceItem).toMatchObject({
      sourceId: "sec_edgar",
      canonicalExternalId: row.accessionNumber,
      publishedAt: { origin: "sec_acceptance_datetime" },
      firstSeenAt: "2026-08-12T11:59:59.000Z",
      rightsPolicySnapshotId: "rights:sec:v1",
    });
    expect(mapped.sourceItem.sourceItemId).toMatch(/^sec_[a-f0-9]{64}$/u);
    expect(mapped.secMetadata).toMatchObject({
      cik: row.cik,
      accessionNumber: row.accessionNumber,
      filingForm: row.form,
      discoveryStrategy: "per_cik_submissions",
    });
    expect(mapped.sourceItem).not.toHaveProperty("filingForm");
    expect(mapped.sourceItem).not.toHaveProperty("rawMetadata");
    expect(mapped.secMetadata).not.toHaveProperty("rightsPolicySnapshotId");
  });

  it("classifies source failures independently from record quarantine and exposes health-safe replay contracts", async () => {
    const notFound = await client(
      new RecordingTransport({
        status: 404,
        headers: {},
        body: new Uint8Array(),
        receivedAt: NOW,
      }),
    ).getSubmissions({ cik: "0000320193", validators: null });
    expect(notFound).toEqual({
      kind: "cik_incident",
      status: 404,
      cik: "0000320193",
      quarantine: false,
    });

    const store = await migratedStore();
    store.persistStandaloneQuarantine({
      quarantineRecordId: "contract-quarantine",
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      attemptedIdentity: {
        sourceId: "sec_edgar",
        scopeKey: "0000320193",
        canonicalExternalId: "0000320193-26-000001",
      },
      reasonCodes: ["MISSING_PUBLICATION_TIME"],
      classification: "schema",
      safeDiagnosticReference: "sha256:contract",
      connectorVersion: "0.1.0",
      ruleVersion: "sec-step-4-1-v1",
      firstObservedAt: "2026-08-12T11:59:59.000Z",
      quarantinedAt: NOW,
      attemptCount: 1,
      replayState: "available",
    });
    const replayed: string[] = [];
    const replay = new SecReplayService(store, {
      replayQuarantine: (record) => {
        replayed.push(record.quarantineRecordId);
        return Promise.resolve("resolved");
      },
      replayDeadLetter: () => Promise.resolve("resolved"),
    });
    expect(await replay.replayQuarantine("contract-quarantine")).toBe(
      "resolved",
    );
    expect(await replay.replayQuarantine("contract-quarantine")).toBe(
      "already_resolved",
    );
    expect(replayed).toEqual(["contract-quarantine"]);
  });

  it("forbids adjacent product fields in provider and canonical envelopes", async () => {
    const discovery = new PerCikSubmissionsDiscovery(
      client(new RecordingTransport(jsonResponse(fixture()))),
      {
        sourceId: "sec_edgar",
        deliveryEndpointId: "sec_submissions",
        discoveryStrategy: "per_cik_submissions",
        clock: { now: () => "2026-08-12T11:59:59.000Z" },
      },
    );
    const result = await discovery.discover({
      cik: "0000320193",
      validators: null,
    });
    expect(result.kind).toBe("discovered");
    if (result.kind !== "discovered") return;
    const serialized = JSON.stringify(result.filings[0]);
    expect(serialized).not.toMatch(
      /(?:analysis|summary|translation|cluster|sentiment|score|prediction|recommendation|advice)/iu,
    );
  });
});
