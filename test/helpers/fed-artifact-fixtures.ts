import { readFileSync } from "node:fs";

import { resolveFedArtifactIdentity } from "../../packages/connectors/government-official/federal-reserve/src/identity.js";
import { mapFedArtifact } from "../../packages/connectors/government-official/federal-reserve/src/mapper.js";
import { parseFedFomcCalendar } from "../../packages/connectors/government-official/federal-reserve/src/parser-calendar.js";
import { parseFedArtifactPageMetadata } from "../../packages/connectors/government-official/federal-reserve/src/parser-page-metadata.js";
import { parseFedRssSnapshot } from "../../packages/connectors/government-official/federal-reserve/src/parser-rss.js";
import {
  resolveFedPublicationEvidence,
  resolveFedUpdateEvidence,
  type ResolvedFedPublication,
} from "../../packages/connectors/government-official/federal-reserve/src/time-evidence.js";
import type {
  FedArtifactMappingResult,
  FedDiscoveryReceiptEvidence,
} from "../../packages/connectors/government-official/federal-reserve/src/mapper.js";
import type {
  FedDiscoveredArtifact,
  FedResolvedArtifact,
} from "../../packages/connectors/government-official/federal-reserve/src/types.js";
import type { UtcTimestamp } from "../../packages/contracts/src/index.js";

export interface FedStatementFixtureOptions {
  readonly includePageEvidence?: boolean;
  readonly observedAt?: UtcTimestamp;
  readonly retrievedAt?: UtcTimestamp;
  readonly firstSeenAt?: UtcTimestamp;
}

export function resolvedFedStatement(
  options: FedStatementFixtureOptions = {},
): FedResolvedArtifact {
  const calendar = statementCalendarArtifact();
  const rss = statementRssArtifact();
  const discoveries: FedDiscoveredArtifact[] = [rss, calendar];
  if (options.includePageEvidence ?? true) {
    discoveries.push(statementPageArtifact(calendar));
  }
  const result = resolveFedArtifactIdentity(discoveries);
  if (result.kind !== "resolved") throw new Error(result.reasonCodes.join(","));
  return {
    ...result.artifact,
    observedAt: options.observedAt ?? result.artifact.observedAt,
    retrievedAt: options.retrievedAt ?? result.artifact.retrievedAt,
  };
}

export function mappedFedStatement(
  options: FedStatementFixtureOptions = {},
): Extract<FedArtifactMappingResult, { readonly kind: "mapped" }> {
  const artifact = resolvedFedStatement(options);
  const firstSeenAt = options.firstSeenAt ?? "2026-07-29T17:59:59.000Z";
  const publication = resolveFedPublicationEvidence({
    artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
    evidence: artifact.publicationTimeEvidence,
    currentPublishedAt: null,
    firstSeenAt,
  });
  const update = resolveFedUpdateEvidence(artifact.updateTimeEvidence);
  if (publication.kind !== "resolved" || update.kind !== "resolved") {
    throw new Error("Fed fixture publication evidence did not resolve");
  }
  const discoveryReceipt: FedDiscoveryReceiptEvidence = {
    receiptId: "fed-receipt-statement",
    sourceId: artifact.sourceId,
    artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
    firstObservedAt: firstSeenAt,
  };
  const result = mapFedArtifact({
    artifact,
    publication,
    update,
    discoveryReceipt,
    rightsPolicySnapshotId: "rights:federal-reserve:v1",
    connectorVersion: "0.1.0",
  });
  if (result.kind !== "mapped") throw new Error(result.reasonCodes.join(","));
  return result;
}

export function mappedFedCalendarArtifact(
  artifactType: string,
  discriminator: string | null,
  firstSeenAt: UtcTimestamp = "2026-07-29T17:59:59.000Z",
): Extract<FedArtifactMappingResult, { readonly kind: "mapped" }> {
  const base = calendarArtifacts().find(
    (artifact) =>
      artifact.artifactType === artifactType &&
      artifact.meetingMetadata?.meetingKey === "2026-07-28_2026-07-29",
  );
  if (base === undefined) throw new Error("Calendar artifact fixture missing");
  const calendar = withOfficialDiscriminator(base, discriminator);
  const identity = resolveFedArtifactIdentity([calendar]);
  if (identity.kind !== "resolved")
    throw new Error(identity.reasonCodes.join(","));
  const publication = resolveFedPublicationEvidence({
    artifactExternalKey: identity.artifact.resolvedIdentity.artifactExternalKey,
    evidence: identity.artifact.publicationTimeEvidence,
    currentPublishedAt: null,
    firstSeenAt,
  });
  const update = resolveFedUpdateEvidence(identity.artifact.updateTimeEvidence);
  if (publication.kind !== "resolved" || update.kind !== "resolved") {
    throw new Error("Calendar artifact evidence did not resolve");
  }
  const result = mapFedArtifact({
    artifact: identity.artifact,
    publication,
    update,
    discoveryReceipt: {
      receiptId: `receipt-${artifactType}-${discriminator ?? "base"}`,
      sourceId: identity.artifact.sourceId,
      artifactExternalKey:
        identity.artifact.resolvedIdentity.artifactExternalKey,
      firstObservedAt: firstSeenAt,
    },
    rightsPolicySnapshotId: "rights:federal-reserve:v1",
    connectorVersion: "0.1.0",
  });
  if (result.kind !== "mapped") throw new Error(result.reasonCodes.join(","));
  return result;
}

export function mappedFedOtherAnnouncement(
  index = 1,
  firstSeenAt: UtcTimestamp = "2026-08-17T15:00:01.000Z",
): Extract<FedArtifactMappingResult, { readonly kind: "mapped" }> {
  const result = parseFedRssSnapshot(otherRssFixture(), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_press_other",
    discoveryStrategy: "fed_rss_v1",
    scopeKey: "press_other",
    feedUrl: "https://www.federalreserve.gov/feeds/press_other.xml",
    observedAt: firstSeenAt,
    retrievedAt: "2026-08-25T01:00:00.000Z",
  });
  if (result.kind !== "enumerated")
    throw new Error("Other RSS fixture corrupt");
  const discovered = result.artifacts[index];
  if (discovered === undefined)
    throw new Error("Other artifact fixture missing");
  const identity = resolveFedArtifactIdentity([discovered]);
  if (identity.kind !== "resolved")
    throw new Error(identity.reasonCodes.join(","));
  const publication = resolveFedPublicationEvidence({
    artifactExternalKey: identity.artifact.resolvedIdentity.artifactExternalKey,
    evidence: identity.artifact.publicationTimeEvidence,
    currentPublishedAt: null,
    firstSeenAt,
  });
  const update = resolveFedUpdateEvidence(identity.artifact.updateTimeEvidence);
  if (publication.kind !== "resolved" || update.kind !== "resolved") {
    throw new Error("Other artifact evidence did not resolve");
  }
  const mapped = mapFedArtifact({
    artifact: identity.artifact,
    publication,
    update,
    discoveryReceipt: {
      receiptId: `receipt-other-${String(index)}`,
      sourceId: identity.artifact.sourceId,
      artifactExternalKey:
        identity.artifact.resolvedIdentity.artifactExternalKey,
      firstObservedAt: firstSeenAt,
    },
    rightsPolicySnapshotId: "rights:federal-reserve:v1",
    connectorVersion: "0.1.0",
  });
  if (mapped.kind !== "mapped") throw new Error(mapped.reasonCodes.join(","));
  return mapped;
}

export function resolveImprovedPublication(
  artifact: FedResolvedArtifact,
  currentPublishedAt: ResolvedFedPublication["publishedAt"],
  firstSeenAt: UtcTimestamp,
): ResolvedFedPublication {
  const result = resolveFedPublicationEvidence({
    artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
    evidence: artifact.publicationTimeEvidence,
    currentPublishedAt,
    firstSeenAt,
  });
  if (result.kind !== "resolved") throw new Error(result.reasonCodes.join(","));
  return result;
}

function statementCalendarArtifact(): FedDiscoveredArtifact {
  const statement = calendarArtifacts().find(
    ({ artifactType, meetingMetadata }) =>
      artifactType === "statement" &&
      meetingMetadata?.meetingKey === "2026-07-28_2026-07-29",
  );
  if (statement === undefined) throw new Error("Statement fixture missing");
  return statement;
}

function withOfficialDiscriminator(
  artifact: FedDiscoveredArtifact,
  discriminator: string | null,
): FedDiscoveredArtifact {
  const meeting = artifact.meetingMetadata;
  if (meeting === null)
    throw new Error("FOMC fixture meeting metadata missing");
  const candidate = [meeting.meetingKey, artifact.artifactType, discriminator]
    .filter((value): value is string => value !== null)
    .join(":");
  return {
    ...artifact,
    identityCandidates: [
      {
        identityBasis: "fomc_meeting_artifact",
        value: candidate,
        origin: "fed_fomc_calendar_artifact_structure",
      },
    ],
    meetingMetadata: {
      ...meeting,
      officialArtifactDiscriminator: discriminator,
    },
    publicationTimeEvidence:
      artifact.publicationTimeEvidence.length > 0
        ? artifact.publicationTimeEvidence
        : [
            {
              kind: "publication",
              timestamp: {
                value: "2026-07-29T18:00:00.000Z",
                precision: "second",
                timezone: "UTC",
                origin: "fed_artifact_page_release_datetime",
              },
              precedence: 1,
              evidenceUrl: artifact.representations[0]?.url ?? "",
              discoveredVia: "artifact_page",
            },
          ],
    publicationTimeAbsenceReason: null,
  };
}

function calendarArtifacts(): readonly FedDiscoveredArtifact[] {
  const result = parseFedFomcCalendar(calendarFixture(), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_fomc_calendar",
    discoveryStrategy: "fed_fomc_calendar_v1",
    calendarUrl:
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    currentYear: 2026,
    observedAt: "2026-07-29T17:59:59.000Z",
    retrievedAt: "2026-07-29T18:00:01.000Z",
  });
  if (result.kind !== "enumerated") throw new Error("Calendar fixture corrupt");
  return result.artifacts;
}

function statementRssArtifact(): FedDiscoveredArtifact {
  const result = parseFedRssSnapshot(rssFixture(), {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "fed_press_monetary",
    discoveryStrategy: "fed_rss_v1",
    scopeKey: "press_monetary",
    feedUrl: "https://www.federalreserve.gov/feeds/press_monetary.xml",
    observedAt: "2026-07-29T18:00:00.000Z",
    retrievedAt: "2026-07-29T18:00:02.000Z",
  });
  if (result.kind !== "enumerated") throw new Error("RSS fixture corrupt");
  const statement = result.artifacts[0];
  if (statement === undefined) throw new Error("RSS statement fixture missing");
  return statement;
}

function statementPageArtifact(
  calendar: FedDiscoveredArtifact,
): FedDiscoveredArtifact {
  const pageUrl = calendar.representations[0]?.url;
  if (pageUrl === undefined) throw new Error("Statement page URL missing");
  const page = parseFedArtifactPageMetadata(pageFixture(), {
    requestedUrl: pageUrl,
    finalUrl: pageUrl,
    retrievedAt: "2026-08-25T02:30:00.000Z",
  });
  if (page.kind !== "parsed") throw new Error("Page fixture corrupt");
  return {
    ...calendar,
    discoveryEvidence: [
      {
        kind: "artifact_page",
        pageUrl: page.canonicalUrl,
        relationshipOrigin: "fed_page_canonical_link",
      },
    ],
    representations: page.representations,
    publicationTimeEvidence:
      page.publicationTimeEvidence === null
        ? []
        : [page.publicationTimeEvidence],
    updateTimeEvidence:
      page.updateTimeEvidence === null ? [] : [page.updateTimeEvidence],
    originalLanguageEvidence: page.languageEvidence,
    headlineEvidence: page.headlineEvidence,
    authorEvidence: page.authorEvidence,
    observedAt: "2026-08-25T02:29:59.000Z",
    retrievedAt: "2026-08-25T02:30:00.000Z",
    rawMetadataReferences: [page.rawMetadataReference],
  };
}

function calendarFixture(): string {
  return readFileSync(
    new URL(
      "../fixtures/federal-reserve/calendar/fomc-calendar.html",
      import.meta.url,
    ),
    "utf8",
  );
}

function rssFixture(): string {
  return readFileSync(
    new URL(
      "../fixtures/federal-reserve/rss/fomc-overlap.xml",
      import.meta.url,
    ),
    "utf8",
  );
}

function otherRssFixture(): string {
  return readFileSync(
    new URL("../fixtures/federal-reserve/rss/press_other.xml", import.meta.url),
    "utf8",
  );
}

function pageFixture(): string {
  return readFileSync(
    new URL(
      "../fixtures/federal-reserve/pages/statement.html",
      import.meta.url,
    ),
    "utf8",
  );
}
