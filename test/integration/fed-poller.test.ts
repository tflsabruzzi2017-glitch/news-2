import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  Clock,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import { FederalReserveClient } from "../../packages/connectors/government-official/federal-reserve/src/client.js";
import { parseFedConnectorConfig } from "../../packages/connectors/government-official/federal-reserve/src/config.js";
import { FedDiscoveryAdapter } from "../../packages/connectors/government-official/federal-reserve/src/discovery.js";
import { FederalReservePoller } from "../../packages/connectors/government-official/federal-reserve/src/poller.js";
import {
  decodeFedSafePublicationDiagnosticReference,
  decodeFedSafeUrlDiagnosticReference,
} from "../../packages/connectors/government-official/federal-reserve/src/safe-diagnostics.js";
import { FedScopeSchedulingService } from "../../packages/connectors/government-official/federal-reserve/src/scheduler.js";
import type {
  FedDiscoveredArtifact,
  FedScopeKey,
} from "../../packages/connectors/government-official/federal-reserve/src/types.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { SqliteFedIngestionStore } from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { SqliteFedSchedulerStore } from "../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import { resolvedFedStatement } from "../helpers/fed-artifact-fixtures.js";

const databases: SqliteDatabase[] = [];

class MutableClock implements Clock {
  public constructor(public timestamp: UtcTimestamp) {}
  public now(): UtcTimestamp {
    return this.timestamp;
  }
}

class QueueTransport implements HttpTransport {
  public readonly requests: HttpRequest[] = [];
  public constructor(
    private readonly response: (
      request: HttpRequest,
      index: number,
    ) => HttpResponse,
  ) {}
  public send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    return Promise.resolve(this.response(request, this.requests.length - 1));
  }
}

describe("Federal Reserve durable mixed-snapshot polling", () => {
  it("persists accepted, unchanged, versioned, filtered, and quarantined outcomes before checkpoint", async () => {
    const clock = new MutableClock("2026-08-25T00:00:00.000Z");
    let feedCount = 0;
    const transport = new QueueTransport((request) => {
      if (request.url.includes("/feeds/")) {
        feedCount += 1;
        return response(
          200,
          feedCount === 1 ? initialRss() : mixedRss(),
          clock.now(),
          {
            ETag: `"feed-${String(feedCount)}"`,
            "Content-Type": "application/rss+xml",
          },
        );
      }
      if (request.url.endsWith("other20260824b.htm")) {
        return response(404, "", clock.now());
      }
      if (request.url.endsWith("other20260823c.htm")) {
        return response(
          200,
          page(request.url, "2026-08-23T12:30:00-04:00"),
          clock.now(),
          { "Content-Type": "text/html" },
        );
      }
      throw new Error(`Unexpected request ${request.url}`);
    });
    const harness = await setup(clock, transport, "press_other");

    const first = await harness.poller.pollScope("press_other", "worker-1");
    expect(first).toMatchObject({ kind: "completed", counts: { accepted: 2 } });
    clock.timestamp = "2026-08-25T00:01:01.000Z";
    const second = await harness.poller.pollScope("press_other", "worker-2");
    expect(second).toMatchObject({
      kind: "completed",
      counts: {
        accepted: 1,
        unchanged: 1,
        versioned: 1,
        filtered: 1,
        quarantined: 1,
      },
    });
    expect(count(harness.database, "source_items")).toBe(3);
    expect(count(harness.database, "source_item_versions")).toBe(4);
    expect(count(harness.database, "fed_filter_decisions")).toBe(1);
    expect(count(harness.database, "quarantine_records")).toBe(1);
    expect(
      harness.schedulerStore.readCheckpoint({
        sourceId: "federal_reserve_board",
        scopeKey: "press_other",
      }),
    ).toMatchObject({ cursorPayload: { durableOutcomeCount: 5 } });
    expect(
      transport.requests.some(({ url }) => url.endsWith("other20260824b.htm")),
    ).toBe(true);
    expect(
      transport.requests.some(({ url }) => url.endsWith("other20260823c.htm")),
    ).toBe(true);
  });

  it("emits persisted validators and completes a 304 without artifact writes", async () => {
    const clock = new MutableClock("2026-08-25T00:00:00.000Z");
    const transport = new QueueTransport((_request, index) =>
      index === 0
        ? response(200, singleRss(), clock.now(), {
            ETag: '"stable"',
            "Last-Modified": "Tue, 25 Aug 2026 00:00:00 GMT",
            "Content-Type": "application/rss+xml",
          })
        : response(304, "", clock.now()),
    );
    const harness = await setup(clock, transport, "press_monetary");
    await harness.poller.pollScope("press_monetary", "worker-1");
    const before = artifactCounts(harness.database);
    clock.timestamp = "2026-08-25T00:01:01.000Z";
    const second = await harness.poller.pollScope("press_monetary", "worker-2");
    expect(second.kind).toBe("completed_not_modified");
    expect(transport.requests[1]?.headers).toMatchObject({
      "If-None-Match": '"stable"',
      "If-Modified-Since": "Tue, 25 Aug 2026 00:00:00 GMT",
    });
    expect(artifactCounts(harness.database)).toEqual(before);
  });

  it("keeps a feed 404 local while the connector circuit remains closed", async () => {
    const clock = new MutableClock("2026-08-25T00:00:00.000Z");
    const harness = await setup(
      clock,
      new QueueTransport(() => response(404, "", clock.now())),
      "press_other",
    );
    expect(
      await harness.poller.pollScope("press_other", "worker-1"),
    ).toMatchObject({
      kind: "endpoint_incident",
    });
    expect(
      harness.schedulerStore.isRequestAllowed("federal_reserve_board"),
    ).toBe(true);
  });

  it("does not checkpoint structural corruption or retry exhaustion", async () => {
    const structuralClock = new MutableClock("2026-08-25T00:00:00.000Z");
    const structural = await setup(
      structuralClock,
      new QueueTransport(() =>
        response(200, "<rss><broken/></rss>", structuralClock.now(), {
          "Content-Type": "application/rss+xml",
        }),
      ),
      "press_monetary",
    );
    expect(
      await structural.poller.pollScope("press_monetary", "worker-structural"),
    ).toMatchObject({ kind: "snapshot_quarantined" });
    expect(
      structural.schedulerStore.readCheckpoint({
        sourceId: "federal_reserve_board",
        scopeKey: "press_monetary",
      }),
    ).toBeNull();
    expect(count(structural.database, "quarantine_records")).toBe(1);

    const deadClock = new MutableClock("2026-08-25T00:00:00.000Z");
    const dead = await setup(
      deadClock,
      new QueueTransport(() => response(503, "", deadClock.now())),
      "press_monetary",
    );
    expect(
      await dead.poller.pollScope("press_monetary", "worker-dead"),
    ).toMatchObject({ kind: "dead_letter" });
    expect(
      dead.schedulerStore.readCheckpoint({
        sourceId: "federal_reserve_board",
        scopeKey: "press_monetary",
      }),
    ).toBeNull();
    expect(count(dead.database, "dead_letter_jobs")).toBe(1);
    expect(
      dead.schedulerStore.findScopeHealth({
        sourceId: "federal_reserve_board",
        scopeKey: "press_monetary",
      }),
    ).toMatchObject({ healthStatus: "degraded" });
  });

  it("opens the connector circuit on 403 without artifact quarantine", async () => {
    const clock = new MutableClock("2026-08-25T00:00:00.000Z");
    const harness = await setup(
      clock,
      new QueueTransport(() => response(403, "", clock.now())),
      "press_monetary",
    );
    expect(
      await harness.poller.pollScope("press_monetary", "worker-403"),
    ).toMatchObject({ kind: "circuit_open" });
    expect(
      harness.schedulerStore.isRequestAllowed("federal_reserve_board"),
    ).toBe(false);
    expect(count(harness.database, "quarantine_records")).toBe(0);
  });

  it("converges competing RSS/calendar evidence before receipt persistence", async () => {
    const clock = new MutableClock("2026-07-30T00:00:00.000Z");
    const xml = await readFile(
      new URL(
        "../fixtures/federal-reserve/rss/fomc-overlap.xml",
        import.meta.url,
      ),
      "utf8",
    );
    const harness = await setup(
      clock,
      new QueueTransport(() =>
        response(200, xml, clock.now(), {
          "Content-Type": "application/rss+xml",
        }),
      ),
      "press_monetary",
      () => [resolvedFedStatement()],
    );
    expect(
      await harness.poller.pollScope("press_monetary", "worker-converge"),
    ).toMatchObject({ kind: "completed", counts: { accepted: 1 } });
    expect(
      harness.database.get<{ readonly canonical_external_id: string }>(
        "SELECT canonical_external_id FROM source_items",
      ),
    ).toEqual({
      canonical_external_id: "fed:fomc:2026-07-28_2026-07-29:statement",
    });
    expect(count(harness.database, "fed_discovery_receipts")).toBe(1);
  });

  it("durably filters a Press Conference container without artifact identity and persists a distinct transcript", async () => {
    const clock = new MutableClock("2026-09-13T15:00:00.000Z");
    const calendar = await readFile(
      new URL(
        "../fixtures/federal-reserve/calendar/press-conference-semantics.html",
        import.meta.url,
      ),
      "utf8",
    );
    const containerPage = await readFile(
      new URL(
        "../fixtures/federal-reserve/pages/press-conference-production.html",
        import.meta.url,
      ),
      "utf8",
    );
    const transcriptPage = await readFile(
      new URL(
        "../fixtures/federal-reserve/pages/press-conference-transcript-production.html",
        import.meta.url,
      ),
      "utf8",
    );
    const harness = await setup(
      clock,
      new QueueTransport((request) => {
        if (request.url.endsWith("fomccalendars.htm")) {
          return response(200, calendar, clock.now(), {
            "Content-Type": "text/html",
          });
        }
        if (request.url.includes("fomcpressconf")) {
          return response(200, containerPage, clock.now(), {
            "Content-Type": "text/html",
          });
        }
        return response(200, transcriptPage, clock.now(), {
          "Content-Type": "text/html",
        });
      }),
      "fomc_calendar",
    );

    expect(
      await harness.poller.pollScope("fomc_calendar", "worker-container"),
    ).toMatchObject({
      kind: "completed",
      counts: { accepted: 1, filtered: 1, quarantined: 0 },
    });
    expect(count(harness.database, "source_items")).toBe(1);
    expect(count(harness.database, "source_item_versions")).toBe(1);
    expect(count(harness.database, "source_item_observations")).toBe(1);
    expect(count(harness.database, "fed_discovery_receipts")).toBe(1);
    expect(count(harness.database, "fed_artifact_ledger")).toBe(1);
    expect(count(harness.database, "fed_artifact_metadata")).toBe(1);
    expect(
      harness.database.get<{ readonly canonical_external_id: string }>(
        "SELECT canonical_external_id FROM source_items",
      ),
    ).toEqual({
      canonical_external_id:
        "fed:fomc:2026-09-08_2026-09-09:press_conference:transcript",
    });

    const run = harness.database.get<{ readonly response_counts: string }>(
      "SELECT response_counts FROM connector_poll_runs",
    );
    expect(JSON.parse(run?.response_counts ?? "null")).toMatchObject({
      schemaVersion: "fed-poll-run-evidence-v1",
      outcomeCounts: { accepted: 1, filtered: 1, quarantined: 0 },
      auditDecisions: [
        {
          kind: "filtered_nonpublishable_container",
          meetingKey: "2026-09-08_2026-09-09",
          artifactLabel: "Press Conference",
          artifactType: "press_conference",
          reason: "filtered_nonpublishable_container",
        },
      ],
    });
    expect(run?.response_counts).not.toContain("Last Update");
    expect(run?.response_counts).not.toContain("Released January");
  });

  it("persists thirteen production-shaped Press Conference containers as bounded historical decisions", async () => {
    const clock = new MutableClock("2026-09-13T15:00:00.000Z");
    const calendar = await readFile(
      new URL(
        "../fixtures/federal-reserve/calendar/press-conference-path-families.html",
        import.meta.url,
      ),
      "utf8",
    );
    const containerPage = await readFile(
      new URL(
        "../fixtures/federal-reserve/pages/press-conference-container-family-b.html",
        import.meta.url,
      ),
      "utf8",
    );
    const harness = await setup(
      clock,
      new QueueTransport((request) =>
        request.url.endsWith("fomccalendars.htm")
          ? response(200, calendar, clock.now(), {
              "Content-Type": "text/html",
            })
          : response(200, containerPage, clock.now(), {
              "Content-Type": "text/html",
            }),
      ),
      "fomc_calendar",
    );

    expect(
      await harness.poller.pollScope("fomc_calendar", "worker-13-containers"),
    ).toMatchObject({
      kind: "completed",
      counts: { accepted: 0, filtered: 13, quarantined: 0 },
    });
    expect(count(harness.database, "source_items")).toBe(0);
    expect(count(harness.database, "fed_discovery_receipts")).toBe(0);
    expect(count(harness.database, "fed_artifact_ledger")).toBe(0);
    const run = harness.database.get<{ readonly response_counts: string }>(
      "SELECT response_counts FROM connector_poll_runs",
    );
    const evidence = JSON.parse(run?.response_counts ?? "null") as {
      readonly auditDecisions: readonly unknown[];
    };
    expect(evidence.auditDecisions).toHaveLength(13);
    expect(run?.response_counts).not.toContain("Last Update");
  });

  it("persists safe path-family diagnostics for a missing-publication quarantine", async () => {
    const clock = new MutableClock("2026-03-20T15:00:00.000Z");
    const secret = "credential=must-not-persist";
    const calendar = `<!doctype html><html lang="en"><body>
      <h2>2026 FOMC Meetings</h2><section>
        <strong>March</strong><span>17-18</span>
        <a href="/monetarypolicy/fomcconference20260318.htm?${secret}">Press Conference</a>
      </section></body></html>`;
    const page = await readFile(
      new URL(
        "../fixtures/federal-reserve/pages/press-conference-container-family-b.html",
        import.meta.url,
      ),
      "utf8",
    );
    const harness = await setup(
      clock,
      new QueueTransport((request) =>
        request.url.endsWith("fomccalendars.htm")
          ? response(200, calendar, clock.now(), {
              "Content-Type": "text/html",
            })
          : response(200, page, clock.now(), {
              "Content-Type": "text/html",
            }),
      ),
      "fomc_calendar",
    );

    expect(
      await harness.poller.pollScope("fomc_calendar", "worker-path-diagnostic"),
    ).toMatchObject({
      kind: "completed",
      counts: { accepted: 0, filtered: 0, quarantined: 1 },
    });
    const quarantine = harness.database.get<{
      readonly safe_diagnostic_reference: string;
    }>("SELECT safe_diagnostic_reference FROM quarantine_records");
    const reference = quarantine?.safe_diagnostic_reference ?? "";
    expect(reference).toMatch(/^feddiag:publication:v1:/u);
    const diagnostic = decodeFedSafePublicationDiagnosticReference(reference);
    expect(diagnostic).toMatchObject({
      sourceId: "federal_reserve_board",
      scopeKey: "fomc_calendar",
      meetingKey: "2026-03-17_2026-03-18",
      artifactType: "press_conference",
      pagePathFamily: "unknown",
      reason: "MISSING_PUBLICATION_EVIDENCE",
    });
    expect(JSON.stringify(diagnostic)).not.toContain(secret);
    expect(JSON.stringify(diagnostic)).not.toContain("?");
  });

  it("persists an unsafe og:url warning as safe Fed metadata without quarantining", async () => {
    const clock = new MutableClock("2026-09-13T15:00:00.000Z");
    const calendar = oneStatementCalendar();
    const unsafe =
      "https://attacker.example/statement.htm?credential=secret#payload";
    const harness = await setup(
      clock,
      new QueueTransport((request) =>
        request.url.endsWith("fomccalendars.htm")
          ? response(200, calendar, clock.now(), {
              "Content-Type": "text/html",
            })
          : response(
              200,
              `<html lang="en"><head><title>Statement</title><meta name="fed:release-datetime" content="2026-09-09T14:00:00-04:00"><meta property="og:url" content="${unsafe}"></head></html>`,
              clock.now(),
              { "Content-Type": "text/html" },
            ),
      ),
      "fomc_calendar",
    );

    expect(
      await harness.poller.pollScope("fomc_calendar", "worker-og-warning"),
    ).toMatchObject({
      kind: "completed",
      counts: { accepted: 1, quarantined: 0 },
    });
    const row = harness.database.get<{
      readonly raw_metadata_references: string;
    }>("SELECT raw_metadata_references FROM fed_artifact_metadata");
    const references = JSON.parse(row?.raw_metadata_references ?? "[]") as {
      readonly reference: string;
    }[];
    const encoded = references.find(({ reference }) =>
      reference.startsWith("feddiag:url:v1:"),
    )?.reference;
    expect(encoded).toBeDefined();
    expect(JSON.stringify(references)).not.toContain(unsafe);
    expect(JSON.stringify(references)).not.toContain("credential=secret");
    const diagnostic = decodeFedSafeUrlDiagnosticReference(encoded ?? "");
    const diagnostics: unknown = diagnostic.diagnostics;
    expect(Array.isArray(diagnostics)).toBe(true);
    if (!Array.isArray(diagnostics)) return;
    const firstDiagnostic: unknown = diagnostics[0];
    expect(typeof firstDiagnostic).toBe("object");
    if (typeof firstDiagnostic !== "object" || firstDiagnostic === null) return;
    const rejectedValueSha256 = (
      firstDiagnostic as Readonly<Record<string, unknown>>
    ).rejectedValueSha256;
    expect(diagnostic).toMatchObject({
      sourceId: "federal_reserve_board",
      scopeKey: "fomc_calendar",
      meetingKey: "2026-09-08_2026-09-09",
      artifactType: "statement",
      diagnostics: [
        {
          evidenceType: "og_url",
          validatorReason: "external_host",
          rejectedValueSha256,
        },
      ],
    });
    expect(rejectedValueSha256).toMatch(/^sha256:/u);
  });

  it("persists safe resolved diagnostics for an authoritative canonical/final conflict", async () => {
    const clock = new MutableClock("2026-09-13T15:00:00.000Z");
    const harness = await setup(
      clock,
      new QueueTransport((request) =>
        request.url.endsWith("fomccalendars.htm")
          ? response(200, oneStatementCalendar(), clock.now(), {
              "Content-Type": "text/html",
            })
          : response(
              200,
              '<html><head><link rel="canonical" href="https://www.federalreserve.gov/monetarypolicy/conflicting.htm"></head></html>',
              clock.now(),
              { "Content-Type": "text/html" },
            ),
      ),
      "fomc_calendar",
    );

    expect(
      await harness.poller.pollScope("fomc_calendar", "worker-url-conflict"),
    ).toMatchObject({
      kind: "completed",
      counts: { accepted: 0, quarantined: 1 },
    });
    expect(count(harness.database, "source_items")).toBe(0);
    expect(count(harness.database, "fed_discovery_receipts")).toBe(1);
    expect(count(harness.database, "fed_artifact_ledger")).toBe(1);
    const quarantine = harness.database.get<{
      readonly attempted_identity: string;
      readonly safe_diagnostic_reference: string;
    }>(
      "SELECT attempted_identity, safe_diagnostic_reference FROM quarantine_records",
    );
    expect(JSON.parse(quarantine?.attempted_identity ?? "null")).toMatchObject({
      canonicalExternalId: "fed:fomc:2026-09-08_2026-09-09:statement",
    });
    const diagnostic = decodeFedSafeUrlDiagnosticReference(
      quarantine?.safe_diagnostic_reference ?? "",
    );
    expect(diagnostic).toMatchObject({
      scopeKey: "fomc_calendar",
      meetingKey: "2026-09-08_2026-09-09",
      artifactType: "statement",
      diagnostics: [
        {
          evidenceType: "canonical",
          validatorReason: "conflicting_evidence",
          validatedRequestedUrl:
            "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260909a.htm",
          validatedFinalUrl:
            "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260909a.htm",
        },
      ],
    });
    expect(quarantine?.safe_diagnostic_reference).not.toContain(
      "conflicting.htm",
    );
  });
});

async function setup(
  clock: MutableClock,
  transport: QueueTransport,
  scopeKey: "press_other" | "press_monetary" | "fomc_calendar",
  peerDiscoveries?: (scopeKey: FedScopeKey) => readonly FedDiscoveredArtifact[],
) {
  const directory = await mkdtemp(join(tmpdir(), "fed-poller-"));
  const database = openSqliteDatabase(join(directory, "poller.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  const config = parseFedConnectorConfig(
    rawConfig(join(directory, "poller.sqlite")),
  );
  const schedulerStore = new SqliteFedSchedulerStore(database, clock);
  schedulerStore.configureScope({
    sourceId: config.sourceId,
    scopeKey,
    targetIntervalSeconds: 60,
    nextDueAt: clock.now(),
  });
  const scheduler = new FedScopeSchedulingService(schedulerStore, clock, {
    sourceId: config.sourceId,
    targetIntervalSeconds: 60,
    leaseDurationSeconds: 30,
    cadenceSemantics: "target_not_guaranteed",
  });
  const budget = {
    acquire: () => Promise.resolve(),
    pauseUntil: () => undefined,
  };
  const client = new FederalReserveClient({
    sourceId: config.sourceId,
    userAgent: config.userAgent,
    requestTimeoutMs: config.requestTimeoutMs,
    maximumAttempts: config.maximumAttempts,
    backoffBaseMs: config.backoffBaseMs,
    backoffCapMs: config.backoffCapMs,
    maximumRedirects: 2,
    transport,
    budget,
    accessControl: {
      isRequestAllowed: () => schedulerStore.isRequestAllowed(config.sourceId),
      openCircuit: (reason, at) =>
        schedulerStore.openCircuit(config.sourceId, reason, at),
    },
    clock,
    random: () => 0,
    wait: () => Promise.resolve(),
  });
  const ingestion = new SqliteFedIngestionStore(database);
  const poller = new FederalReservePoller({
    config,
    scheduler,
    client,
    discovery: new FedDiscoveryAdapter(client),
    ingestion,
    clock,
    idFactory: (kind, evidence) => `${kind}-${evidence}`,
    ...(peerDiscoveries === undefined ? {} : { peerDiscoveries }),
  });
  return { database, schedulerStore, poller };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function response(
  status: number,
  body: string,
  receivedAt: UtcTimestamp,
  headers: Record<string, string> = {},
): HttpResponse {
  return { status, headers, body: new TextEncoder().encode(body), receivedAt };
}

function item(
  id: string,
  date: string,
  category: string,
  malformed = false,
): string {
  return `<item><title>${id}</title>${malformed ? "" : `<link>https://www.federalreserve.gov/newsevents/pressreleases/${id}.htm</link>`}<guid isPermaLink="false">FRB:press:${id}</guid><category>${category}</category><pubDate>${date}</pubDate></item>`;
}

function rss(items: string): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Fed</title><link>https://www.federalreserve.gov/</link><language>en-us</language>${items}</channel></rss>`;
}

function initialRss(): string {
  return rss(
    item(
      "other20260824b",
      "Mon, 24 Aug 2026 12:00:00 GMT",
      "Credit and Liquidity Programs and the Balance Sheet",
    ) +
      item(
        "other20260823c",
        "Sun, 23 Aug 2026 12:00:00 GMT",
        "Credit and Liquidity Programs and the Balance Sheet",
      ),
  );
}

function mixedRss(): string {
  return rss(
    item(
      "other20260825a",
      "Tue, 25 Aug 2026 12:00:00 GMT",
      "Credit and Liquidity Programs and the Balance Sheet",
    ) +
      item(
        "other20260824b",
        "Mon, 24 Aug 2026 12:00:00 GMT",
        "Credit and Liquidity Programs and the Balance Sheet",
      ) +
      item(
        "other20260823c",
        "Sun, 23 Aug 2026 12:00:00 GMT",
        "Credit and Liquidity Programs and the Balance Sheet",
      ) +
      item(
        "other20260825d",
        "Tue, 25 Aug 2026 13:00:00 GMT",
        "Other Announcements",
      ) +
      item(
        "malformed20260825e",
        "Tue, 25 Aug 2026 14:00:00 GMT",
        "Other Announcements",
        true,
      ),
  );
}

function singleRss(): string {
  return rss(
    item(
      "monetary20260825a",
      "Tue, 25 Aug 2026 12:00:00 GMT",
      "Monetary Policy",
    ),
  );
}

function page(url: string, release: string): string {
  return `<!doctype html><html lang="en"><head><title>Official artifact</title><meta name="fed:release-datetime" content="${release}"/><link rel="canonical" href="${url}"/></head><body>Ignored</body></html>`;
}

function oneStatementCalendar(): string {
  return `<!doctype html><html lang="en"><body><h2>2026 FOMC Meetings</h2>
    <section><strong>September</strong><span>8-9</span>
    <a href="/newsevents/pressreleases/monetary20260909a.htm">Statement</a>
    </section></body></html>`;
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}

function artifactCounts(database: SqliteDatabase) {
  return {
    items: count(database, "source_items"),
    versions: count(database, "source_item_versions"),
    observations: count(database, "source_item_observations"),
  };
}

function rawConfig(sqlitePath: string) {
  return {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_board",
    governanceStatus: "approved",
    sourceGovernanceReference: "source-registry:fed:v1",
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
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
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
        true,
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
      governanceReference: "source-registry:fed-other:v1",
      defaultDecision: "filter",
      rules: [
        {
          ruleId: "liquidity-category",
          evidenceType: "official_category",
          value: "Credit and Liquidity Programs and the Balance Sheet",
        },
      ],
    },
  };
}
