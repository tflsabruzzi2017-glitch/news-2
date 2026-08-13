import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type {
  HttpRequest,
  HttpResponse,
  HttpTransport,
} from "../../packages/contracts/src/index.js";
import { SecEdgarClient } from "../../packages/connectors/government-official/sec-edgar/src/client.js";
import {
  PerCikSubmissionsDiscovery,
  type SecDiscoveredFiling,
  type SecDiscoveryProducer,
} from "../../packages/connectors/government-official/sec-edgar/src/discovery.js";

function snapshot(): unknown {
  const value = JSON.parse(
    readFileSync(
      new URL("../fixtures/sec-edgar/domestic-company.json", import.meta.url),
      "utf8",
    ),
  ) as { filings: { files: unknown[] } };
  value.filings.files = [
    {
      name: "CIK0000320193-submissions-001.json",
      filingCount: 42,
      filingFrom: "2019-01-01",
      filingTo: "2020-12-31",
    },
  ];
  return value;
}

class OneResponseTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    return Promise.resolve({
      status: 200,
      headers: { "content-type": "application/json", etag: '"fixture"' },
      body: new TextEncoder().encode(JSON.stringify(snapshot())),
      receivedAt: "2026-08-12T12:00:00.000Z",
    });
  }
}

function client(transport: HttpTransport): SecEdgarClient {
  return new SecEdgarClient({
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
    clock: { now: () => "2026-08-12T11:59:59.000Z" },
    random: () => 0,
    wait: () => Promise.resolve(),
  });
}

function expectNeutralEnvelope(filing: SecDiscoveredFiling): void {
  expect(filing).toMatchObject({
    sourceId: "sec_edgar",
    scopeKey: "0000320193",
    identityEvidence: {
      cik: "0000320193",
      accessionNumber: "0000320193-26-000001",
    },
    issuerEvidence: { cik: "0000320193", name: "Apple Inc." },
    publicationTimeEvidence: {
      value: "2026-08-11T17:45:00Z",
      origin: "sec_acceptance_datetime",
    },
    observedAt: "2026-08-12T11:59:59.000Z",
    retrievedAt: "2026-08-12T12:00:00.000Z",
  });
  expect(filing.rawMetadataReference).toMatch(/^sha256:[a-f0-9]{64}$/u);
  expect(filing).not.toHaveProperty("sourceItem");
  expect(filing).not.toHaveProperty("tickerImpact");
  expect(filing).not.toHaveProperty("sentiment");
}

describe("provider-neutral SEC discovery contract", () => {
  it("uses the approved client and emits recent filings with full provenance", async () => {
    const transport = new OneResponseTransport();
    const discovery = new PerCikSubmissionsDiscovery(client(transport), {
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_submissions",
      discoveryStrategy: "per_cik_submissions",
      clock: { now: () => "2026-08-12T11:59:59.000Z" },
    });

    const result = await discovery.discover({
      cik: "0000320193",
      validators: null,
    });

    expect(result.kind).toBe("discovered");
    if (result.kind !== "discovered") return;
    expect(result.filings).toHaveLength(3);
    const filing = result.filings[0];
    if (filing === undefined) throw new Error("Expected filing");
    expectNeutralEnvelope(filing);
    expect(result.historicalFileReferences).toEqual([
      {
        name: "CIK0000320193-submissions-001.json",
        filingCount: 42,
        filingFrom: "2019-01-01",
        filingTo: "2020-12-31",
      },
    ]);
    expect(transport.requests).toHaveLength(1);
    expect(
      transport.requests.some((request) =>
        request.url.includes("submissions-001"),
      ),
    ).toBe(false);
  });

  it("allows future recent-filings and bulk producers without downstream contract changes", async () => {
    const base: SecDiscoveredFiling = {
      sourceId: "sec_edgar",
      deliveryEndpointId: "sec_future",
      discoveryStrategy: "future_recent_filings",
      scopeKey: "0000320193",
      identityEvidence: {
        cik: "0000320193",
        accessionNumber: "0000320193-26-000001",
      },
      issuerEvidence: {
        cik: "0000320193",
        name: "Apple Inc.",
        entityType: null,
        sic: null,
        sicDescription: null,
        tickers: [],
        exchanges: [],
      },
      filing: {
        cik: "0000320193",
        subjectCik: "0000320193",
        submittingCik: "0000320193",
        issuerName: "Apple Inc.",
        accessionNumber: "0000320193-26-000001",
        filingDate: "2026-08-11",
        reportDate: null,
        acceptanceDateTime: "2026-08-11T17:45:00.000Z",
        act: null,
        form: "8-K",
        fileNumber: null,
        filmNumber: null,
        items: null,
        size: null,
        isXbrl: null,
        isInlineXbrl: null,
        primaryDocument: "aapl.htm",
        primaryDocumentDescription: null,
        rawRowFingerprint: `sha256:${"a".repeat(64)}`,
        rawMetadata: {},
      },
      publicationTimeEvidence: {
        value: "2026-08-11T17:45:00Z",
        precision: "second",
        timezone: "UTC",
        origin: "sec_acceptance_datetime",
      },
      observedAt: "2026-08-12T11:59:59.000Z",
      retrievedAt: "2026-08-12T12:00:00.000Z",
      rawMetadataReference: `sha256:${"a".repeat(64)}`,
    };
    class FakeProducer implements SecDiscoveryProducer {
      public constructor(private readonly filing: SecDiscoveredFiling) {}
      public produce(): Promise<readonly SecDiscoveredFiling[]> {
        return Promise.resolve([this.filing]);
      }
    }
    const futureRecent = new FakeProducer(base);
    const bulk = new FakeProducer({
      ...base,
      deliveryEndpointId: "sec_bulk",
      discoveryStrategy: "future_bulk_reconciliation",
    });

    const futureItem = (await futureRecent.produce())[0];
    const bulkItem = (await bulk.produce())[0];
    if (futureItem === undefined || bulkItem === undefined)
      throw new Error("Expected producer output");
    expectNeutralEnvelope(futureItem);
    expectNeutralEnvelope(bulkItem);
  });
});
