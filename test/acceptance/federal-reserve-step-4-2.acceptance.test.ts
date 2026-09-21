import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

import { afterEach, describe, expect, it } from "vitest";

import type {
  Clock,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  UtcTimestamp,
} from "../../packages/contracts/src/index.js";
import {
  computeFedRetryDelayMs,
  fedRetryAfterPauseUntil,
} from "../../packages/connectors/government-official/federal-reserve/src/access-policy.js";
import { FederalReserveClient } from "../../packages/connectors/government-official/federal-reserve/src/client.js";
import {
  FED_APPROVED_SCOPE_DEFINITIONS,
  parseFedConnectorConfig,
  type FedConnectorConfig,
} from "../../packages/connectors/government-official/federal-reserve/src/config.js";
import { FedDiscoveryAdapter } from "../../packages/connectors/government-official/federal-reserve/src/discovery.js";
import { evaluateFedOtherAnnouncement } from "../../packages/connectors/government-official/federal-reserve/src/governance.js";
import { resolveFedArtifactIdentity } from "../../packages/connectors/government-official/federal-reserve/src/identity.js";
import { FedOperationalRecorder } from "../../packages/connectors/government-official/federal-reserve/src/observability.js";
import { parseFedArtifactPageMetadata } from "../../packages/connectors/government-official/federal-reserve/src/parser-page-metadata.js";
import { parseFedRssSnapshot } from "../../packages/connectors/government-official/federal-reserve/src/parser-rss.js";
import { FederalReservePoller } from "../../packages/connectors/government-official/federal-reserve/src/poller.js";
import { FedReplayService } from "../../packages/connectors/government-official/federal-reserve/src/replay.js";
import { FedScopeSchedulingService } from "../../packages/connectors/government-official/federal-reserve/src/scheduler.js";
import {
  evaluateFedBootstrapEligibility,
  resolveFedPublicationEvidence,
} from "../../packages/connectors/government-official/federal-reserve/src/time-evidence.js";
import type {
  FedDiscoveredArtifact,
  FedPublicationTimeEvidence,
  FedResolvedArtifact,
  FedScopeKey,
  ResolvedFedArtifactExternalKey,
} from "../../packages/connectors/government-official/federal-reserve/src/types.js";
import {
  FakeFedAccessControl,
  FakeFedBudget,
  FakeFedClock,
  FakeFedTransport,
  fedResponse,
} from "../../packages/connectors/government-official/federal-reserve/test/http-fakes.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import {
  SqliteFedIngestionStore,
  type AcceptedFedArtifact,
  type FedDiscoveryReceiptCandidate,
} from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import { SqliteFedSchedulerStore } from "../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import {
  SqliteSourceRateLimiter,
  type RateLimiterTime,
} from "../../packages/infrastructure/src/sqlite/rate-limiter.js";
import {
  mappedFedCalendarArtifact,
  mappedFedOtherAnnouncement,
  mappedFedStatement,
  resolvedFedStatement,
} from "../helpers/fed-artifact-fixtures.js";

const execute = promisify(execFile);
const databases: SqliteDatabase[] = [];
const sourceId = "federal_reserve_board";
const rssUrl = "https://www.federalreserve.gov/feeds/press_monetary.xml";
const calendarUrl =
  "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";
const pageUrl =
  "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260825a.htm";

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.isOpen()) database.close();
  }
});

describe("Federal Reserve Board / FOMC Step 4.2 deterministic acceptance", () => {
  it("FED-AC-01 — approved scope and default-deny governance", async () => {
    const directory = await mkdtemp(join(tmpdir(), "fed-ac01-"));
    const config = fedConfig(join(directory, "acceptance.sqlite"));
    expect(config.scopes).toEqual(FED_APPROVED_SCOPE_DEFINITIONS);
    expect(config.otherAnnouncementsRuleset.defaultDecision).toBe("filter");

    const matched = mappedFedOtherAnnouncement(0).artifact;
    const unmatched = mappedFedOtherAnnouncement(1).artifact;
    expect(governance(config, matched).kind).toBe("included");
    expect(governance(config, unmatched)).toMatchObject({
      kind: "filtered_other_announcement",
      filterReason: "no_approved_other_announcement_rule_match",
    });
    const serialized = JSON.stringify(config.scopes);
    expect(serialized).not.toMatch(
      /enforcement|application.order|statistical.feed|research|beige.book|all.press/iu,
    );
  });

  it("FED-AC-02 — canonical and provider separation", () => {
    const mapped = mappedFedStatement();
    expect(mapped.sourceItem).toMatchObject({
      sourceId,
      canonicalExternalId: "fed:fomc:2026-07-28_2026-07-29:statement",
      publishedAt: { origin: "fed_artifact_page_release_datetime" },
      effectiveAt: null,
    });
    expect(mapped.fedMetadata.meetingMetadata).toMatchObject({
      meetingKey: "2026-07-28_2026-07-29",
      artifactType: "statement",
    });
    expect(mapped.representations).toHaveLength(2);
    for (const field of [
      "meetingMetadata",
      "artifactType",
      "representations",
      "rawMetadataReferences",
      "rulesetFingerprint",
    ]) {
      expect(mapped.sourceItem).not.toHaveProperty(field);
    }
  });

  it("FED-AC-03 — deterministic artifact identity", () => {
    const monetary = resolvedArtifact("press_monetary.xml", "press_monetary");
    const regulatory = resolvedArtifact("press_bcreg.xml", "press_bcreg");
    expect(monetary.resolvedIdentity.identityBasis).toBe("official_identifier");
    expect(monetary.resolvedIdentity.officialIdentifier?.value).toBe(
      "FRB:press:monetary20260819a",
    );
    expect(regulatory.resolvedIdentity.identityBasis).toBe(
      "canonical_url_fallback",
    );

    const opening = mappedFedCalendarArtifact(
      "press_conference",
      "opening-materials",
    );
    const questions = mappedFedCalendarArtifact(
      "press_conference",
      "qa-materials",
    );
    expect(opening.sourceItem.canonicalExternalId).not.toBe(
      questions.sourceItem.canonicalExternalId,
    );
    const statement = resolvedFedStatement();
    const mutable: FedDiscoveredArtifact = {
      ...statement,
      resolvedIdentity: null,
      headlineEvidence: {
        kind: "present",
        value: "Changed headline that cannot define identity",
        origin: "acceptance_fixture",
      },
      publicationTimeEvidence: [],
      observedAt: "2030-01-01T00:00:00.000Z",
      retrievedAt: "2030-01-01T00:01:00.000Z",
    };
    expect(
      expectResolved(resolveFedArtifactIdentity([mutable])).resolvedIdentity,
    ).toMatchObject({
      artifactExternalKey: "fed:fomc:2026-07-28_2026-07-29:statement",
    });
  });

  it("FED-AC-04 — cross-discovery and representation convergence", async () => {
    const artifact = resolvedFedStatement();
    expect(artifact.discoveryEvidence.map(({ kind }) => kind)).toEqual([
      "rss",
      "fomc_calendar",
      "artifact_page",
    ]);
    expect(
      new Set(artifact.representations.map(({ format }) => format)),
    ).toEqual(new Set(["html", "pdf"]));
    const { database, store } = await migratedStore("fed-ac04-");
    store.persistAcceptedArtifact(accepted(mappedFedStatement()));
    expect(count(database, "fed_discovery_receipts")).toBe(1);
    expect(count(database, "source_items")).toBe(1);
    expect(count(database, "fed_artifact_representations")).toBe(2);
  });

  it("FED-AC-05 — repeated and concurrent idempotency", async () => {
    const repeated = await migratedStore("fed-ac05-repeated-");
    const mapped = mappedFedStatement();
    expect(
      repeated.store.persistAcceptedArtifact(accepted(mapped)).decision,
    ).toBe("accepted");
    expect(
      repeated.store.persistAcceptedArtifact(accepted(mapped)).decision,
    ).toBe("unchanged");
    expect(count(repeated.database, "source_items")).toBe(1);
    expect(count(repeated.database, "source_item_versions")).toBe(1);

    const concurrency = await migratedStore("fed-ac05-concurrent-");
    const later = receiptCandidate(
      mapped,
      "receipt-later-worker",
      "2026-08-25T00:00:05.000Z",
    );
    const earlier = receiptCandidate(
      mapped,
      "receipt-earlier-worker",
      "2026-08-25T00:00:00.000Z",
    );
    const workerPath = fileURLToPath(
      new URL("../helpers/sqlite-fed-discovery-worker.mjs", import.meta.url),
    );
    const laterWorker = new Worker(workerPath, {
      workerData: { databasePath: concurrency.path, candidate: later },
    });
    const earlierWorker = new Worker(workerPath, {
      workerData: { databasePath: concurrency.path, candidate: earlier },
    });
    await Promise.all([
      waitForWorkerMessage(laterWorker, "ready"),
      waitForWorkerMessage(earlierWorker, "ready"),
    ]);
    laterWorker.postMessage("commit");
    await waitForWorkerMessage(laterWorker, "committed");
    earlierWorker.postMessage("commit");
    await waitForWorkerMessage(earlierWorker, "committed");
    expect(
      concurrency.store.findDiscoveryReceipt({
        sourceId,
        artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
      }),
    ).toMatchObject({
      receiptId: "receipt-later-worker",
      firstObservedAt: "2026-08-25T00:00:00.000Z",
    });
    expect(count(concurrency.database, "fed_discovery_receipts")).toBe(1);
  });

  it("FED-AC-06 — publication evidence precedence and versioning", async () => {
    const artifactExternalKey =
      "fed:fomc:2026-07-28_2026-07-29:minutes" as ResolvedFedArtifactExternalKey;
    const firstSeenAt = "2026-08-20T18:00:01.000Z";
    const resolution = resolveFedPublicationEvidence({
      artifactExternalKey,
      evidence: [calendarEvidence(), rssEvidence(), pageEvidence()],
      currentPublishedAt: null,
      firstSeenAt,
    });
    expect(resolution).toMatchObject({
      kind: "resolved",
      selectedEvidence: { precedence: 1 },
      publishedAt: {
        origin: "fed_artifact_page_release_datetime",
        precision: "second",
      },
      firstSeenAt,
      effectiveAt: null,
    });
    expect(
      resolveFedPublicationEvidence({
        artifactExternalKey,
        evidence: [],
        currentPublishedAt: null,
        firstSeenAt,
      }),
    ).toMatchObject({
      kind: "quarantine",
      reasonCodes: ["MISSING_PUBLICATION_EVIDENCE"],
    });

    const { database, store } = await migratedStore("fed-ac06-");
    const lower = mappedFedStatement({ includePageEvidence: false });
    const stronger = mappedFedStatement({ includePageEvidence: true });
    store.persistAcceptedArtifact(accepted(lower));
    expect(store.persistAcceptedArtifact(accepted(stronger)).decision).toBe(
      "versioned",
    );
    expect(count(database, "source_items")).toBe(1);
    expect(count(database, "source_item_versions")).toBe(2);
    expect(
      database.get<{ readonly first_seen_at: string }>(
        "SELECT first_seen_at FROM source_items",
      ),
    ).toEqual({ first_seen_at: lower.sourceItem.firstSeenAt });

    const officialUrl =
      "https://www.federalreserve.gov/monetarypolicy/statement.htm";
    expect(
      parseFedArtifactPageMetadata(
        '<html><head><meta property="og:url" content="https://attacker.example/private?secret=value"></head></html>',
        {
          requestedUrl: officialUrl,
          finalUrl: officialUrl,
          retrievedAt: firstSeenAt,
        },
      ),
    ).toMatchObject({
      kind: "parsed",
      canonicalUrl: officialUrl,
      urlWarnings: [
        {
          evidenceType: "og_url",
          validatorReason: "external_host",
        },
      ],
    });
  });

  it("FED-AC-07 — publication-only seven-day bootstrap", async () => {
    const vectors = JSON.parse(
      fixture("time/bootstrap-vectors.json"),
    ) as readonly {
      case: string;
      as_of: string;
      published_at: string;
      meeting_date: string;
      retrieved_at: string;
      expected: string;
    }[];
    for (const vector of vectors) {
      const publication = resolveFedPublicationEvidence({
        artifactExternalKey:
          "fed:fomc:2026-07-28_2026-07-29:minutes" as ResolvedFedArtifactExternalKey,
        evidence: [instantEvidence(vector.published_at)],
        currentPublishedAt: null,
        firstSeenAt: "2026-08-25T00:00:00.000Z",
      });
      if (publication.kind !== "resolved") throw new Error(vector.case);
      expect(
        evaluateFedBootstrapEligibility({
          publication,
          asOf: vector.as_of,
          lookbackDays: 7,
          retrievedAt: vector.retrieved_at,
          meetingDate: vector.meeting_date,
          eventDate: vector.meeting_date,
          speechDeliveryDate: vector.meeting_date,
        }).kind,
        vector.case,
      ).toBe(vector.expected);
    }

    const containerPage = fixture("pages/press-conference-production.html");
    const transcriptPage = fixture(
      "pages/press-conference-transcript-production.html",
    );
    const discovery = await new FedDiscoveryAdapter({
      retrieve: (request) =>
        Promise.resolve({
          kind: "success" as const,
          status: 200 as const,
          body: new TextEncoder().encode(
            request.url.includes("fomcpressconf")
              ? containerPage
              : transcriptPage,
          ),
          etag: null,
          lastModified: null,
          receivedAt: "2030-01-01T00:00:00.000Z",
          finalUrl: request.url,
        }),
    }).discover({
      sourceId,
      deliveryEndpointId: "fed_board:fomc_calendar",
      discoveryStrategy: "fomc_calendar",
      scopeKey: "fomc_calendar",
      endpoint: calendarUrl,
      body: fixture("calendar/press-conference-semantics.html"),
      observedAt: "2030-01-01T00:00:00.000Z",
      retrievedAt: "2030-01-01T00:00:00.000Z",
      asOf: "2030-01-01T00:00:00.000Z",
      currentYear: 2026,
      bootstrapLookbackDays: 7,
      currentPublication: () => null,
    });
    expect(discovery.kind).toBe("enumerated");
    if (discovery.kind !== "enumerated") return;
    const container = discovery.outcomes.find(
      ({ kind }) => kind === "filtered_nonpublishable_container",
    );
    expect(container?.kind).toBe("filtered_nonpublishable_container");
    if (container?.kind === "filtered_nonpublishable_container") {
      expect(container.decision.meetingKey).toBe("2026-09-08_2026-09-09");
      expect(container.decision.reason).toBe(
        "filtered_nonpublishable_container",
      );
    }
    const transcript = discovery.outcomes.find(
      (outcome) =>
        outcome.kind === "resolved" &&
        outcome.artifact.resolvedIdentity.artifactExternalKey.endsWith(
          ":press_conference:transcript",
        ),
    );
    expect(transcript?.kind).toBe("resolved");
    if (transcript?.kind === "resolved") {
      expect(transcript.artifact.resolvedIdentity.artifactExternalKey).toBe(
        "fed:fomc:2026-09-08_2026-09-09:press_conference:transcript",
      );
      expect(transcript.eligibility.kind).toBe("outside_bootstrap");
    }
  });

  it("FED-AC-08 — governed Other filtering and reconsideration", async () => {
    const { database, store } = await migratedStore("fed-ac08-");
    const mapped = mappedFedOtherAnnouncement(1);
    const initialConfig = fedConfig("/tmp/fed-ac08-config.sqlite");
    const decision = governance(initialConfig, mapped.artifact);
    expect(decision.kind).toBe("filtered_other_announcement");
    if (decision.kind !== "filtered_other_announcement") return;
    const retained = store.persistFilteredOtherAnnouncement({
      receiptCandidate: receiptCandidate(
        mapped,
        "fed-ac08-receipt",
        mapped.sourceItem.firstSeenAt,
      ),
      decision,
      contentFingerprint: mapped.sourceItem.contentFingerprint,
      observedAt: mapped.sourceItem.firstSeenAt,
    });
    expect(retained).toMatchObject({
      rulesetFingerprint:
        initialConfig.otherAnnouncementsRuleset.rulesetFingerprint,
      replayState: "available",
    });
    expect(retained.publicationEvidence.length).toBeGreaterThan(0);
    expect(retained.identityEvidence).toBeTypeOf("object");
    const changed = fedConfig("/tmp/fed-ac08-config.sqlite", [
      {
        ruleId: "approved-other-category",
        evidenceType: "official_category",
        value: "Other Announcements",
      },
    ]);
    expect(
      store.shouldReconsiderFilteredOther(
        {
          sourceId,
          artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
        },
        {
          rulesetFingerprint:
            changed.otherAnnouncementsRuleset.rulesetFingerprint,
          configurationFingerprint: changed.configurationFingerprint,
        },
      ),
    ).toBe(true);
    const replay = new FedReplayService(store, {
      replayFiltered: () => {
        store.persistAcceptedArtifact(accepted(mapped));
        return Promise.resolve("resolved");
      },
      replayQuarantine: () => Promise.resolve("blocked"),
      replayDeadLetter: () => Promise.resolve("blocked"),
    });
    expect(await replay.replayFiltered(retained.filterDecisionId)).toBe(
      "resolved",
    );
    expect(await replay.replayFiltered(retained.filterDecisionId)).toBe(
      "already_resolved",
    );
    expect(count(database, "source_items")).toBe(1);
  });

  it("FED-AC-09 — artifact atomicity and mixed outcomes", async () => {
    const rollback = await migratedStore("fed-ac09-rollback-", (step) => {
      if (step === "metadata") throw new Error("injected-after-metadata");
    });
    expect(() =>
      rollback.store.persistAcceptedArtifact(accepted(mappedFedStatement())),
    ).toThrow("injected-after-metadata");
    for (const table of [
      "fed_discovery_receipts",
      "source_items",
      "source_item_versions",
      "source_item_observations",
      "fed_artifact_metadata",
      "fed_artifact_ledger",
    ]) {
      expect(count(rollback.database, table), table).toBe(0);
    }

    const clock = new MutableClock("2026-08-25T00:00:00.000Z");
    let feedCount = 0;
    const harness = await pollHarness(
      "press_other",
      clock,
      new CallbackTransport((request) => {
        if (request.url.includes("/feeds/")) {
          feedCount += 1;
          return httpResponse(
            200,
            feedCount === 1 ? initialRss() : mixedRss(),
            clock.now(),
            { "content-type": "application/rss+xml" },
          );
        }
        if (request.url.endsWith("other20260824b.htm")) {
          return httpResponse(404, "", clock.now());
        }
        return httpResponse(
          200,
          page(request.url, "2026-08-23T12:30:00-04:00"),
          clock.now(),
          { "content-type": "text/html" },
        );
      }),
    );
    expect(
      await harness.poller.pollScope("press_other", "worker-1"),
    ).toMatchObject({ kind: "completed", counts: { accepted: 2 } });
    clock.timestamp = "2026-08-25T00:01:01.000Z";
    expect(
      await harness.poller.pollScope("press_other", "worker-2"),
    ).toMatchObject({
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
  });

  it("FED-AC-10 — durable checkpoint and recovery", async () => {
    const clock = new MutableClock("2026-08-25T00:00:00.000Z");
    const transport = new CallbackTransport((request) =>
      request.url.includes("/feeds/")
        ? httpResponse(200, singleRss(), "2026-08-25T00:00:00.000Z", {
            "content-type": "application/rss+xml",
            etag: '"recovery"',
          })
        : httpResponse(404, "", "2026-08-25T00:00:00.000Z"),
    );
    const crash = await pollHarness("press_monetary", clock, transport, () => {
      throw new Error("injected-crash-before-checkpoint");
    });
    await expect(
      crash.poller.pollScope("press_monetary", "worker-crash"),
    ).rejects.toThrow("injected-crash-before-checkpoint");
    expect(checkpoint(crash, "press_monetary")).toBeNull();
    clock.timestamp = "2026-08-25T00:00:31.000Z";
    const replayPoller = buildPoller(crash, undefined);
    await expect(
      replayPoller.pollScope("press_monetary", "worker-replay"),
    ).resolves.toMatchObject({ kind: "completed" });
    expect(count(crash.database, "source_items")).toBe(1);
    expect(count(crash.database, "source_item_versions")).toBe(1);
    expect(count(crash.database, "source_item_observations")).toBe(1);
    expect(checkpoint(crash, "press_monetary")).not.toBeNull();

    const corrupt = await pollHarness(
      "press_monetary",
      new MutableClock("2026-08-25T01:00:00.000Z"),
      new CallbackTransport(() =>
        httpResponse(200, "<rss><broken/></rss>", "2026-08-25T01:00:00.000Z", {
          "content-type": "application/rss+xml",
        }),
      ),
    );
    expect(
      await corrupt.poller.pollScope("press_monetary", "worker-corrupt"),
    ).toMatchObject({ kind: "snapshot_quarantined" });
    expect(checkpoint(corrupt, "press_monetary")).toBeNull();

    const exhausted = await pollHarness(
      "press_monetary",
      new MutableClock("2026-08-25T02:00:00.000Z"),
      new CallbackTransport(() =>
        httpResponse(503, "", "2026-08-25T02:00:00.000Z"),
      ),
    );
    expect(
      await exhausted.poller.pollScope("press_monetary", "worker-dead"),
    ).toMatchObject({ kind: "dead_letter" });
    expect(checkpoint(exhausted, "press_monetary")).toBeNull();

    const notModifiedClock = new MutableClock("2026-08-25T03:00:00.000Z");
    let requestCount = 0;
    const notModified = await pollHarness(
      "press_monetary",
      notModifiedClock,
      new CallbackTransport(() => {
        requestCount += 1;
        return requestCount === 1
          ? httpResponse(200, singleRss(), "2026-08-25T03:00:00.000Z", {
              "content-type": "application/rss+xml",
              etag: '"stable"',
            })
          : httpResponse(304, "", "2026-08-25T03:01:01.000Z");
      }),
    );
    await notModified.poller.pollScope("press_monetary", "worker-200");
    const before304 = artifactCounts(notModified.database);
    notModifiedClock.timestamp = "2026-08-25T03:01:01.000Z";
    expect(
      await notModified.poller.pollScope("press_monetary", "worker-304"),
    ).toEqual({ kind: "completed_not_modified" });
    expect(artifactCounts(notModified.database)).toEqual(before304);
  });

  it("FED-AC-11 — Fed access, retry, validator, and status policy", async () => {
    const directory = await mkdtemp(join(tmpdir(), "fed-ac11-"));
    const database = track(
      openSqliteDatabase(join(directory, "access.sqlite")),
    );
    migrateDatabase(database);
    const limiterTime = new FakeLimiterTime("2026-08-25T01:00:00.000Z");
    const limiter = new SqliteSourceRateLimiter(database, {
      sourceId,
      requestsPerSecond: 1,
      burstCapacity: 1,
      safetyCeilingPerSecond: 2,
      time: limiterTime,
    });
    await limiter.acquire({ sourceId, requestedAt: limiterTime.now() });
    await limiter.acquire({ sourceId, requestedAt: limiterTime.now() });
    expect(limiterTime.waits).toEqual([
      "2026-08-25T01:00:00.000Z",
      "2026-08-25T01:00:01.000Z",
    ]);
    expect(
      computeFedRetryDelayMs({
        retryIndex: 2,
        baseMs: 1_000,
        capMs: 30_000,
        random: () => 0.5,
      }),
    ).toBe(2_000);
    expect(fedRetryAfterPauseUntil("5", "2026-08-25T01:00:00.000Z")).toBe(
      "2026-08-25T01:00:05.000Z",
    );

    const conditional = clientSubject([
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    await conditional.client.retrieve({
      scopeKey: "press_monetary",
      endpointKind: "rss",
      url: rssUrl,
      validators: { etag: '"old"', lastModified: "official-date" },
    });
    expect(conditional.transport.requests[0]).toMatchObject({
      timeoutMs: 20_000,
      headers: {
        "If-None-Match": '"old"',
        "If-Modified-Since": "official-date",
      },
    });

    const timeout = new Error("timeout");
    timeout.name = "TimeoutError";
    const transient = clientSubject([
      timeout,
      fedResponse(503),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    expect(await transient.client.retrieve(rssRequest())).toMatchObject({
      kind: "success",
    });
    expect(transient.waits).toEqual([500, 1_000]);
    expect(transient.budget.acquisitions).toHaveLength(3);

    const rateLimited = clientSubject([
      fedResponse(429, { "retry-after": "5" }),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    await rateLimited.client.retrieve(rssRequest());
    expect(rateLimited.budget.pauses).toEqual(["2026-08-25T01:00:05.000Z"]);
    expect(rateLimited.budget.acquisitions).toHaveLength(2);

    const sharedTransport = new FakeFedTransport([
      fedResponse(403),
      fedResponse(200, { "content-type": "application/rss+xml" }, "<rss/>"),
    ]);
    const sharedAccess = new FakeFedAccessControl();
    const forbidden = clientSubject([], {
      transport: sharedTransport,
      accessControl: sharedAccess,
    });
    expect(await forbidden.client.retrieve(rssRequest())).toEqual({
      kind: "circuit_open",
      status: 403,
    });
    expect(
      await forbidden.client.retrieve({
        ...rssRequest(),
        scopeKey: "press_other",
        url: "https://www.federalreserve.gov/feeds/press_other.xml",
      }),
    ).toEqual({ kind: "circuit_open", status: null });
    expect(sharedTransport.requests).toHaveLength(1);

    expect(
      await clientSubject([fedResponse(404)]).client.retrieve(rssRequest()),
    ).toMatchObject({ kind: "endpoint_incident", quarantine: false });
    expect(
      await clientSubject([fedResponse(404)]).client.retrieve({
        scopeKey: "press_monetary",
        endpointKind: "artifact_page",
        url: pageUrl,
        validators: null,
      }),
    ).toMatchObject({
      kind: "reconciliation_incident",
      existingEvidenceRemainsEligible: true,
    });
    const redirected = clientSubject([
      fedResponse(302, { location: calendarUrl }),
      fedResponse(200, { "content-type": "text/html" }, "<html/>"),
    ]);
    expect(
      await redirected.client.retrieve({
        scopeKey: "fomc_calendar",
        endpointKind: "calendar",
        url: "https://www.federalreserve.gov/monetarypolicy/calendar.htm",
        validators: null,
      }),
    ).toMatchObject({ kind: "success" });

    const scheduler = new SqliteFedSchedulerStore(database, {
      now: () => "2026-08-25T01:00:00.000Z",
    });
    configureScope(scheduler, "press_bcreg");
    const claim = acquireScope(scheduler, "press_bcreg", "worker-dead");
    scheduler.recordDeadLetter({
      claim,
      at: "2026-08-25T01:00:00.000Z",
      nextDueAt: "2026-08-25T01:05:00.000Z",
    });
    expect(scheduler.listDue(sourceId, "2026-08-25T01:05:00.000Z")).toEqual([
      expect.objectContaining({ scopeKey: "press_bcreg" }),
    ]);
  });

  it("FED-AC-12 — independent scope failure isolation", async () => {
    const { database } = await migratedStore("fed-ac12-");
    const clock = { now: () => "2026-08-25T01:00:00.000Z" };
    const scheduler = new SqliteFedSchedulerStore(database, clock);
    configureScope(scheduler, "press_other");
    configureScope(scheduler, "speeches");
    scheduler.recordEndpointIncident({
      claim: acquireScope(scheduler, "press_other", "worker-other"),
      at: clock.now(),
      status: 404,
    });
    expect(
      scheduler.findScopeHealth({ sourceId, scopeKey: "press_other" }),
    ).toMatchObject({ healthStatus: "paused" });
    expect(
      scheduler.findScopeHealth({ sourceId, scopeKey: "speeches" }),
    ).toMatchObject({ healthStatus: "healthy" });
    expect(
      scheduler.listDue(sourceId, clock.now()).map(({ scopeKey }) => scopeKey),
    ).toEqual(["speeches"]);
    scheduler.openCircuit(sourceId, "fed_http_403_access_policy", clock.now());
    expect(scheduler.isRequestAllowed(sourceId)).toBe(false);
    expect(
      scheduler.findScopeHealth({ sourceId, scopeKey: "speeches" }),
    ).toMatchObject({ healthStatus: "healthy" });
  });

  it("FED-AC-13 — metadata-only official retrieval", async () => {
    const blocked = clientSubject([]);
    for (const url of [
      "https://www.federalreserve.gov/files/release.pdf",
      "https://www.federalreserve.gov/videos/pressconference.mp4",
      "https://media.example.com/pressconference",
    ]) {
      expect(
        await blocked.client.retrieve({
          scopeKey: "press_monetary",
          endpointKind: "artifact_page",
          url,
          validators: null,
        }),
      ).toMatchObject({ kind: "terminal_incident" });
    }
    expect(blocked.transport.requests).toHaveLength(0);
    expect(blocked.budget.acquisitions).toHaveLength(0);
    const pageMetadata = parseFedArtifactPageMetadata(
      fixture("pages/statement-production-no-canonical.html"),
      {
        requestedUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260128a.htm",
        finalUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260128a.htm",
        retrievedAt: "2026-08-25T00:00:00.000Z",
      },
    );
    expect(pageMetadata).toMatchObject({
      kind: "parsed",
      canonicalUrlOrigin: "fed_page_final_response_url",
      publicationTimeEvidence: {
        timestamp: {
          value: "2026-01-28T19:00:00.000Z",
          origin: "fed_artifact_page_release_datetime",
        },
      },
    });
    if (pageMetadata.kind !== "parsed") return;
    expect(pageMetadata.representations).toEqual([
      expect.objectContaining({
        format: "html",
        retrievalPolicy: "metadata_html_only",
      }),
    ]);
    const representationMetadata = parseFedArtifactPageMetadata(
      fixture("pages/statement.html"),
      {
        requestedUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260729a.htm",
        finalUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260729a.htm",
        retrievedAt: "2026-08-25T00:00:00.000Z",
      },
    );
    expect(representationMetadata.kind).toBe("parsed");
    if (representationMetadata.kind !== "parsed") return;
    expect(representationMetadata.representations).toEqual([
      expect.objectContaining({
        format: "html",
        retrievalPolicy: "metadata_html_only",
      }),
      expect.objectContaining({
        format: "pdf",
        retrievalPolicy: "reference_only",
      }),
    ]);
    expect(JSON.stringify([pageMetadata, representationMetadata])).not.toMatch(
      /transcript|pageBody|contentBody/iu,
    );
  });

  it("FED-AC-14 — production CLI, replay, health, and observability", async () => {
    const targeted = await cliFixture();
    const targetedResult = await runFedCli(
      [
        "poll-once",
        "--scope",
        "press_monetary",
        "--config",
        targeted.configPath,
      ],
      targeted.fixturePath,
    );
    const untargeted = await cliFixture();
    const untargetedResult = await runFedCli(
      ["poll-once", "--config", untargeted.configPath],
      untargeted.fixturePath,
    );
    expect(JSON.parse(targetedResult.stdout)).toMatchObject({
      pipelineId: "federal_reserve_production_pipeline_v1",
    });
    expect(JSON.parse(untargetedResult.stdout)).toMatchObject({
      pipelineId: "federal_reserve_production_pipeline_v1",
    });
    const health = await runFedCli(
      ["health", "--config", targeted.configPath],
      targeted.fixturePath,
    );
    expect(health.stdout).not.toContain("fed-ops@marketnews.co");
    expect(health.stdout).not.toContain(targeted.databasePath);

    const { store } = await migratedStore("fed-ac14-replay-");
    const mapped = mappedFedOtherAnnouncement(1);
    const config = fedConfig("/tmp/fed-ac14-replay.sqlite");
    const decision = governance(config, mapped.artifact);
    if (decision.kind !== "filtered_other_announcement") {
      throw new Error("Expected filtered replay fixture");
    }
    const retained = store.persistFilteredOtherAnnouncement({
      receiptCandidate: receiptCandidate(
        mapped,
        "fed-ac14-receipt",
        mapped.sourceItem.firstSeenAt,
      ),
      decision,
      contentFingerprint: mapped.sourceItem.contentFingerprint,
      observedAt: mapped.sourceItem.firstSeenAt,
    });
    const replay = new FedReplayService(store, {
      replayFiltered: () => Promise.resolve("resolved"),
      replayQuarantine: () => Promise.resolve("blocked"),
      replayDeadLetter: () => Promise.resolve("blocked"),
    });
    expect(await replay.replayFiltered(retained.filterDecisionId)).toBe(
      "resolved",
    );
    expect(await replay.replayFiltered(retained.filterDecisionId)).toBe(
      "already_resolved",
    );
    const events = new FedOperationalRecorder();
    events.record({
      kind: "outcome",
      sourceId,
      scopeKey: "press_other",
      at: "2026-08-25T00:00:00.000Z",
      counts: {
        accepted: 1,
        unchanged: 0,
        versioned: 0,
        filtered: 1,
        quarantined: 0,
      },
    });
    expect(events.snapshot().counters).toMatchObject({
      accepted: 1,
      filtered: 1,
    });
  });

  it("FED-AC-15 — pure-news product boundary", () => {
    const runtimePaths = globSync([
      "packages/connectors/government-official/federal-reserve/src/*.ts",
      "apps/worker/src/federal-reserve-*.ts",
    ]);
    const prohibited =
      /(?:summari[sz](?:e|ation)|translat(?:e|ion)|event[_-]?cluster|investment[_-]?(?:recommendation|advice)|editorial[_-]?(?:rank|score))/iu;
    const unrelated =
      /(?:sec-edgar|SecEdgar|\bBLS\b|\bBEA\b|Treasury|\bEIA\b|\bECB\b|BankOfEngland|BankOfJapan)/u;
    for (const path of runtimePaths) {
      const source = readFileSync(path, "utf8");
      expect(source, path).not.toMatch(prohibited);
      expect(source, path).not.toMatch(unrelated);
    }
    expect(runtimePaths.length).toBeGreaterThan(10);
  });

  it("FED-AC-16 — deterministic Fed and SEC release regression", async () => {
    const manifest = JSON.parse(fixture("acceptance-manifest.json")) as {
      acceptanceCriteria: readonly { id: string; test: string }[];
    };
    expect(manifest.acceptanceCriteria.map(({ id }) => id)).toEqual(
      Array.from(
        { length: 16 },
        (_, index) => `FED-AC-${String(index + 1).padStart(2, "0")}`,
      ),
    );
    for (const entry of manifest.acceptanceCriteria) {
      expect(entry.test).toContain(entry.id);
    }
    const { database } = await migratedStore("fed-ac16-");
    expect(
      database.all<{ readonly version: string }>(
        "SELECT version FROM schema_migrations ORDER BY version",
      ),
    ).toEqual([
      { version: "0001_sec_edgar_ingestion" },
      { version: "0002_federal_reserve_ingestion" },
      { version: "0003_bls_ingestion" },
    ]);
    expect(
      existsSync("test/acceptance/sec-edgar-step-4-1.acceptance.test.ts"),
    ).toBe(true);
    expect(process.env.FEDERAL_RESERVE_LIVE_ENABLED).toBeUndefined();
  });
});

class MutableClock implements Clock {
  public constructor(public timestamp: UtcTimestamp) {}
  public now(): UtcTimestamp {
    return this.timestamp;
  }
}

class CallbackTransport implements HttpTransport {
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

class FakeLimiterTime implements RateLimiterTime {
  public readonly waits: UtcTimestamp[] = [];
  public constructor(public timestamp: UtcTimestamp) {}
  public now(): UtcTimestamp {
    return this.timestamp;
  }
  public waitUntil(timestamp: UtcTimestamp): Promise<void> {
    this.waits.push(timestamp);
    this.timestamp = timestamp;
    return Promise.resolve();
  }
}

interface PollHarness {
  readonly database: SqliteDatabase;
  readonly clock: MutableClock;
  readonly config: FedConnectorConfig;
  readonly schedulerStore: SqliteFedSchedulerStore;
  readonly scheduler: FedScopeSchedulingService;
  readonly client: FederalReserveClient;
  readonly discovery: FedDiscoveryAdapter;
  readonly ingestion: SqliteFedIngestionStore;
  readonly poller: FederalReservePoller;
}

async function pollHarness(
  scopeKey: FedScopeKey,
  clock: MutableClock,
  transport: HttpTransport,
  afterDurableOutcome?: (count: number) => void,
): Promise<PollHarness> {
  const directory = await mkdtemp(join(tmpdir(), "fed-acceptance-poll-"));
  const database = track(openSqliteDatabase(join(directory, "poll.sqlite")));
  migrateDatabase(database);
  const config = fedConfig(join(directory, "poll.sqlite"));
  const schedulerStore = new SqliteFedSchedulerStore(database, clock);
  schedulerStore.configureScope({
    sourceId,
    scopeKey,
    targetIntervalSeconds: 60,
    nextDueAt: clock.now(),
  });
  const scheduler = new FedScopeSchedulingService(schedulerStore, clock, {
    sourceId,
    targetIntervalSeconds: 60,
    leaseDurationSeconds: 30,
    cadenceSemantics: "target_not_guaranteed",
  });
  const client = new FederalReserveClient({
    sourceId,
    userAgent: config.userAgent,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    maximumRedirects: 2,
    transport,
    budget: { acquire: () => Promise.resolve(), pauseUntil: () => undefined },
    accessControl: {
      isRequestAllowed: () => schedulerStore.isRequestAllowed(sourceId),
      openCircuit: (reason, at) =>
        schedulerStore.openCircuit(sourceId, reason, at),
    },
    clock,
    random: () => 0,
    wait: () => Promise.resolve(),
  });
  const ingestion = new SqliteFedIngestionStore(database);
  const discovery = new FedDiscoveryAdapter(client);
  const base = {
    database,
    clock,
    config,
    schedulerStore,
    scheduler,
    client,
    discovery,
    ingestion,
  };
  return {
    ...base,
    poller: buildPoller(base, afterDurableOutcome),
  };
}

function buildPoller(
  harness: Omit<PollHarness, "poller">,
  afterDurableOutcome?: (count: number) => void,
): FederalReservePoller {
  return new FederalReservePoller({
    config: harness.config,
    scheduler: harness.scheduler,
    client: harness.client,
    discovery: harness.discovery,
    ingestion: harness.ingestion,
    clock: harness.clock,
    idFactory: stableId,
    ...(afterDurableOutcome === undefined ? {} : { afterDurableOutcome }),
  });
}

async function migratedStore(
  prefix: string,
  stepObserver: (step: string) => void = () => undefined,
): Promise<{
  database: SqliteDatabase;
  path: string;
  store: SqliteFedIngestionStore;
}> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const path = join(directory, "acceptance.sqlite");
  const database = track(openSqliteDatabase(path));
  migrateDatabase(database);
  return {
    database,
    path,
    store: new SqliteFedIngestionStore(database, stepObserver),
  };
}

function track(database: SqliteDatabase): SqliteDatabase {
  databases.push(database);
  return database;
}

function accepted(
  mapped: ReturnType<typeof mappedFedStatement>,
): AcceptedFedArtifact {
  return {
    receiptCandidate: receiptCandidate(
      mapped,
      `receipt-${mapped.sourceItem.sourceItemId}`,
      mapped.sourceItem.firstSeenAt,
    ),
    sourceItem: mapped.sourceItem,
    sourceItemVersion: mapped.sourceItemVersion,
    observation: mapped.observation,
    entityEvidence: mapped.entityEvidence,
    fedMetadata: mapped.fedMetadata,
    representations: mapped.representations,
  };
}

function receiptCandidate(
  mapped: ReturnType<typeof mappedFedStatement>,
  receiptId: string,
  firstObservedAt: UtcTimestamp,
): FedDiscoveryReceiptCandidate {
  return {
    receiptId,
    sourceId: mapped.sourceItem.sourceId,
    artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
    identityBasis: mapped.fedMetadata.identityBasis,
    identityResolutionVersion: mapped.fedMetadata.identityResolutionVersion,
    identityResolutionFingerprint: "sha256:acceptance-resolved-identity",
    firstObservedAt,
  };
}

function governance(config: FedConnectorConfig, artifact: FedResolvedArtifact) {
  return evaluateFedOtherAnnouncement({
    artifact,
    evidence: {
      releaseSeries: null,
      officialCategory: artifact.rssCategory,
      officialTitle:
        artifact.headlineEvidence.kind === "present"
          ? artifact.headlineEvidence.value
          : null,
      officialSourcePath: new URL(artifact.representations[0]?.url ?? "")
        .pathname,
    },
    ruleset: config.otherAnnouncementsRuleset,
    configurationFingerprint: config.configurationFingerprint,
  });
}

function fedConfig(
  sqlitePath: string,
  rules: readonly {
    ruleId: string;
    evidenceType:
      | "release_series"
      | "official_category"
      | "exact_title"
      | "anchored_title_pattern"
      | "official_source_path";
    value: string;
  }[] = [
    {
      ruleId: "liquidity-category",
      evidenceType: "official_category",
      value: "Credit and Liquidity Programs and the Balance Sheet",
    },
  ],
): FedConnectorConfig {
  return parseFedConnectorConfig(rawFedConfig(sqlitePath, rules));
}

function rawFedConfig(
  sqlitePath: string,
  rules: readonly {
    ruleId: string;
    evidenceType: string;
    value: string;
  }[],
) {
  return {
    sourceId,
    deliveryEndpointId: "fed_board",
    governanceStatus: "approved",
    sourceGovernanceReference: "source-registry:fed:v1",
    rightsPolicySnapshotId: "rights:fed:v1",
    identityPolicyVersion: "fed-identity:v1",
    publicationEvidencePolicyVersion: "fed-publication:v1",
    connectorVersion: "0.1.0",
    userAgent: "US Market News <fed-ops@marketnews.co>",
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
    scopes: FED_APPROVED_SCOPE_DEFINITIONS.map(
      ({ scopeKey, endpoint, enabled }) => ({ scopeKey, endpoint, enabled }),
    ),
    otherAnnouncementsRuleset: {
      version: "fed-other:v1",
      governanceReference: "source-registry:fed-other:v1",
      defaultDecision: "filter",
      rules,
    },
  };
}

function resolvedArtifact(
  file: string,
  scopeKey: "press_monetary" | "press_bcreg",
) {
  const parsed = parseFedRssSnapshot(fixture(`rss/${file}`), {
    sourceId,
    deliveryEndpointId: `fed_${scopeKey}`,
    discoveryStrategy: "fed_rss_v1",
    scopeKey,
    feedUrl: `https://www.federalreserve.gov/feeds/${scopeKey}.xml`,
    observedAt: "2026-08-25T00:00:00.000Z",
    retrievedAt: "2026-08-25T00:00:01.000Z",
  });
  if (parsed.kind !== "enumerated" || parsed.artifacts[0] === undefined) {
    throw new Error(`Missing RSS fixture artifact ${file}`);
  }
  return expectResolved(resolveFedArtifactIdentity([parsed.artifacts[0]]));
}

function expectResolved(
  result: ReturnType<typeof resolveFedArtifactIdentity>,
): FedResolvedArtifact {
  if (result.kind !== "resolved") throw new Error(result.reasonCodes.join(","));
  return result.artifact;
}

function pageEvidence(): FedPublicationTimeEvidence {
  return {
    kind: "publication",
    timestamp: {
      value: "2026-08-20T18:00:00.000Z",
      precision: "second",
      timezone: "UTC",
      origin: "fed_artifact_page_release_datetime",
    },
    precedence: 1,
    evidenceUrl: pageUrl,
    discoveredVia: "artifact_page",
  };
}

function rssEvidence(): FedPublicationTimeEvidence {
  return {
    kind: "publication",
    timestamp: {
      value: "2026-08-20T18:00:05.000Z",
      precision: "second",
      timezone: "UTC",
      origin: "fed_rss_pub_date",
    },
    precedence: 2,
    evidenceUrl: rssUrl,
    discoveredVia: "rss",
  };
}

function calendarEvidence(): FedPublicationTimeEvidence {
  return {
    kind: "publication",
    timestamp: {
      value: "2026-08-20",
      precision: "day",
      timezone: "America/New_York",
      origin: "fed_fomc_calendar_released_date",
    },
    precedence: 3,
    evidenceUrl: calendarUrl,
    discoveredVia: "fomc_calendar",
  };
}

function instantEvidence(value: string): FedPublicationTimeEvidence {
  return {
    ...pageEvidence(),
    timestamp: { ...pageEvidence().timestamp, value },
  };
}

function clientSubject(
  outcomes: readonly (HttpResponse | Error)[],
  overrides: Partial<
    ConstructorParameters<typeof FederalReserveClient>[0]
  > = {},
) {
  const transport = new FakeFedTransport(outcomes);
  const budget = new FakeFedBudget();
  const accessControl = new FakeFedAccessControl();
  const waits: number[] = [];
  const client = new FederalReserveClient({
    sourceId,
    userAgent: "US Market News <fed-ops@marketnews.co>",
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    maximumRedirects: 2,
    transport,
    budget,
    accessControl,
    clock: new FakeFedClock(["2026-08-25T01:00:00.000Z"]),
    random: () => 0.5,
    wait: (milliseconds) => {
      waits.push(milliseconds);
      return Promise.resolve();
    },
    ...overrides,
  });
  return { client, transport, budget, accessControl, waits };
}

function rssRequest() {
  return {
    scopeKey: "press_monetary" as const,
    endpointKind: "rss" as const,
    url: rssUrl,
    validators: null,
  };
}

function configureScope(store: SqliteFedSchedulerStore, scopeKey: FedScopeKey) {
  store.configureScope({
    sourceId,
    scopeKey,
    targetIntervalSeconds: 60,
    nextDueAt: "2026-08-25T00:59:00.000Z",
  });
}

function acquireScope(
  store: SqliteFedSchedulerStore,
  scopeKey: FedScopeKey,
  workerId: string,
) {
  const acquired = store.acquireLease({
    sourceId,
    scopeKey,
    workerId,
    now: "2026-08-25T01:00:00.000Z",
    expiresAt: "2026-08-25T01:00:30.000Z",
  });
  if (!acquired) throw new Error(`Could not acquire ${scopeKey}`);
  return { sourceId, scopeKey, leaseOwner: workerId };
}

function httpResponse(
  status: number,
  body: string,
  receivedAt: UtcTimestamp,
  headers: Readonly<Record<string, string>> = {},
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
  return `<?xml version="1.0"?><rss><channel><title>Fed</title><language>en-us</language>${items}</channel></rss>`;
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

function checkpoint(harness: PollHarness, scopeKey: FedScopeKey) {
  return harness.schedulerStore.readCheckpoint({ sourceId, scopeKey });
}

function artifactCounts(database: SqliteDatabase) {
  return {
    items: count(database, "source_items"),
    versions: count(database, "source_item_versions"),
    observations: count(database, "source_item_observations"),
  };
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}

function stableId(kind: string, evidence: string): string {
  return `${kind}-${createHash("sha256").update(evidence).digest("hex")}`;
}

function fixture(relativePath: string): string {
  return readFileSync(
    new URL(`../fixtures/federal-reserve/${relativePath}`, import.meta.url),
    "utf8",
  );
}

interface WorkerMessage {
  readonly kind: string;
}

function waitForWorkerMessage(
  worker: Worker,
  expectedKind: string,
): Promise<WorkerMessage> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      worker.off("message", onMessage);
      reject(error);
    };
    const onMessage = (message: WorkerMessage): void => {
      if (message.kind !== expectedKind) return;
      worker.off("error", onError);
      worker.off("message", onMessage);
      resolve(message);
    };
    worker.once("error", onError);
    worker.on("message", onMessage);
  });
}

async function cliFixture() {
  const directory = await mkdtemp(join(tmpdir(), "fed-acceptance-cli-"));
  const databasePath = join(directory, "cli.sqlite");
  const raw = rawFedConfig(databasePath, [
    {
      ruleId: "liquidity-category",
      evidenceType: "official_category",
      value: "Credit and Liquidity Programs and the Balance Sheet",
    },
  ]);
  raw.requestRatePerSecond = 10;
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify(raw));
  const responses = Object.fromEntries(
    FED_APPROVED_SCOPE_DEFINITIONS.map(({ scopeKey, endpoint }) => [
      endpoint,
      scopeKey === "fomc_calendar"
        ? {
            status: 200,
            headers: { "content-type": "text/html" },
            body: "<h4>2026 FOMC Meetings</h4><div><span>January</span><span>27-28</span></div>",
          }
        : {
            status: 200,
            headers: { "content-type": "application/rss+xml" },
            body: "<rss><channel><title>Federal Reserve</title></channel></rss>",
          },
    ]),
  );
  const fixturePath = join(directory, "responses.json");
  await writeFile(fixturePath, JSON.stringify({ responses }));
  return { configPath, databasePath, fixturePath };
}

async function runFedCli(arguments_: readonly string[], fixturePath: string) {
  const cli = fileURLToPath(
    new URL("../../apps/worker/src/federal-reserve-cli.ts", import.meta.url),
  );
  const environment = { ...process.env };
  delete environment.FEDERAL_RESERVE_LIVE_ENABLED;
  const result = await execute(
    process.execPath,
    ["--import", "tsx", cli, ...arguments_],
    {
      env: {
        ...environment,
        FEDERAL_RESERVE_OFFLINE_FIXTURE: fixturePath,
      },
    },
  );
  return { stdout: result.stdout, stderr: result.stderr };
}
