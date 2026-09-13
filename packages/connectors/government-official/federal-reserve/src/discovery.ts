import type {
  ProvenancedTimestamp,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import type { FedHttpResult, FedRetrieveRequest } from "./client.js";
import { resolveFedArtifactIdentity } from "./identity.js";
import { parseFedFomcCalendar } from "./parser-calendar.js";
import { parseFedArtifactPageMetadata } from "./parser-page-metadata.js";
import { parseFedRssSnapshot } from "./parser-rss.js";
import {
  evaluateFedBootstrapEligibility,
  resolveFedPublicationEvidence,
  resolveFedUpdateEvidence,
  type FedBootstrapEligibilityResult,
  type ResolvedFedPublication,
} from "./time-evidence.js";
import type {
  FedDiscoveredArtifact,
  FedMalformedDiscoveryEntry,
  FedResolvedArtifact,
  FedScopeKey,
} from "./types.js";

export interface FedArtifactPageRetriever {
  retrieve(request: FedRetrieveRequest): Promise<FedHttpResult>;
}

export interface DiscoverFedSnapshotInput {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly scopeKey: FedScopeKey;
  readonly endpoint: string;
  readonly body: string;
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
  readonly asOf: UtcTimestamp;
  readonly currentYear: number;
  readonly bootstrapLookbackDays: number;
  readonly peerDiscoveries?: readonly FedDiscoveredArtifact[];
  readonly reconcileSufficientHtml?: boolean;
  readonly currentPublication: (
    artifact: FedResolvedArtifact,
  ) => ProvenancedTimestamp | null;
}

export interface ResolvedFedDiscoveryOutcome {
  readonly kind: "resolved";
  readonly artifact: FedResolvedArtifact;
  readonly publication: ResolvedFedPublication;
  readonly update: Extract<
    ReturnType<typeof resolveFedUpdateEvidence>,
    { readonly kind: "resolved" }
  >;
  readonly eligibility: FedBootstrapEligibilityResult;
}

export interface QuarantinedFedDiscoveryOutcome {
  readonly kind: "quarantine";
  readonly reasonCodes: readonly string[];
  readonly artifact: FedResolvedArtifact | null;
  readonly rawMetadataReferences: FedDiscoveredArtifact["rawMetadataReferences"];
  readonly observedAt: UtcTimestamp;
}

export type FedDiscoveryOutcome =
  | ResolvedFedDiscoveryOutcome
  | QuarantinedFedDiscoveryOutcome;

export type FedDiscoverySnapshot =
  | {
      readonly kind: "enumerated";
      readonly scopeKey: FedScopeKey;
      readonly outcomes: readonly FedDiscoveryOutcome[];
      readonly malformedEntries: readonly FedMalformedDiscoveryEntry[];
      readonly reconciliationIncidents: readonly {
        readonly url: string;
        readonly kind: FedHttpResult["kind"];
      }[];
      readonly outOfBoundsCount: number;
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly scopeKey: FedScopeKey;
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    };

/** Fed-specific discovery composition; it performs no persistence or scheduling. */
export class FedDiscoveryAdapter {
  public constructor(
    private readonly pageRetriever: FedArtifactPageRetriever,
  ) {}

  public async discover(
    input: DiscoverFedSnapshotInput,
  ): Promise<FedDiscoverySnapshot> {
    const parsed = parseScope(input);
    if (parsed.kind === "snapshot_corrupt") {
      return { ...parsed, scopeKey: input.scopeKey };
    }

    const localArtifacts = parsed.artifacts;
    const groups = groupsForLocalArtifacts(
      localArtifacts,
      input.peerDiscoveries ?? [],
    );
    const outcomes: FedDiscoveryOutcome[] = [];
    const reconciliationIncidents: {
      url: string;
      kind: FedHttpResult["kind"];
    }[] = [];
    for (const group of groups) {
      const preliminary = resolveFedArtifactIdentity(group);
      const currentPublication =
        preliminary.kind === "resolved"
          ? input.currentPublication(preliminary.artifact)
          : null;
      const pageUrl = htmlMetadataUrl(group);
      const shouldReconcile =
        pageUrl !== null &&
        (input.reconcileSufficientHtml === true ||
          group.every(({ publicationTimeEvidence }) =>
            publicationTimeEvidence.every(({ precedence }) => precedence >= 3),
          ) ||
          group.every(
            ({ publicationTimeEvidence }) =>
              publicationTimeEvidence.length === 0,
          ) ||
          currentPublication?.origin === "fed_rss_pub_date");
      let evidence = group;
      if (shouldReconcile) {
        const response = await this.pageRetriever.retrieve({
          scopeKey: input.scopeKey,
          endpointKind: "artifact_page",
          url: pageUrl,
          validators: null,
        });
        if (response.kind === "success") {
          const metadata = parseFedArtifactPageMetadata(
            new TextDecoder().decode(response.body),
            {
              requestedUrl: pageUrl,
              finalUrl: response.finalUrl,
              retrievedAt: response.receivedAt,
            },
          );
          if (metadata.kind === "parsed") {
            evidence = [...group, pageDiscovery(group[0], metadata)];
          } else {
            outcomes.push(quarantine(group, metadata.reasonCodes));
            continue;
          }
        } else {
          reconciliationIncidents.push({ url: pageUrl, kind: response.kind });
          const sufficient =
            preliminary.kind === "resolved" &&
            preliminary.artifact.publicationTimeEvidence.length > 0;
          if (!sufficient && response.kind !== "reconciliation_incident") {
            outcomes.push(
              quarantine(group, ["FED_PAGE_RECONCILIATION_FAILED"]),
            );
            continue;
          }
        }
      }

      const identity = resolveFedArtifactIdentity(evidence);
      if (identity.kind === "quarantine") {
        outcomes.push(quarantine(evidence, identity.reasonCodes));
        continue;
      }
      const artifact = identity.artifact;
      const publication = resolveFedPublicationEvidence({
        artifactExternalKey: artifact.resolvedIdentity.artifactExternalKey,
        evidence: artifact.publicationTimeEvidence,
        currentPublishedAt: input.currentPublication(artifact),
        firstSeenAt: artifact.observedAt,
      });
      if (publication.kind === "quarantine") {
        outcomes.push({
          kind: "quarantine",
          reasonCodes: publication.reasonCodes,
          artifact,
          rawMetadataReferences: artifact.rawMetadataReferences,
          observedAt: artifact.observedAt,
        });
        continue;
      }
      const update = resolveFedUpdateEvidence(artifact.updateTimeEvidence);
      if (update.kind === "quarantine") {
        outcomes.push({
          kind: "quarantine",
          reasonCodes: update.reasonCodes,
          artifact,
          rawMetadataReferences: artifact.rawMetadataReferences,
          observedAt: artifact.observedAt,
        });
        continue;
      }
      outcomes.push({
        kind: "resolved",
        artifact,
        publication,
        update,
        eligibility: evaluateFedBootstrapEligibility({
          publication,
          asOf: input.asOf,
          lookbackDays: input.bootstrapLookbackDays,
          retrievedAt: artifact.retrievedAt,
          meetingDate: artifact.meetingMetadata?.endDate ?? null,
          eventDate: null,
          speechDeliveryDate: null,
        }),
      });
    }
    return {
      kind: "enumerated",
      scopeKey: input.scopeKey,
      outcomes,
      malformedEntries: parsed.malformedEntries,
      reconciliationIncidents,
      outOfBoundsCount: parsed.outOfBoundsCount,
      responseFingerprint: parsed.responseFingerprint,
    };
  }
}

function parseScope(input: DiscoverFedSnapshotInput):
  | {
      readonly kind: "enumerated";
      readonly artifacts: readonly FedDiscoveredArtifact[];
      readonly malformedEntries: readonly FedMalformedDiscoveryEntry[];
      readonly outOfBoundsCount: number;
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    } {
  if (input.scopeKey === "fomc_calendar") {
    const result = parseFedFomcCalendar(input.body, {
      sourceId: input.sourceId,
      deliveryEndpointId: input.deliveryEndpointId,
      discoveryStrategy: input.discoveryStrategy,
      calendarUrl: input.endpoint,
      currentYear: input.currentYear,
      observedAt: input.observedAt,
      retrievedAt: input.retrievedAt,
    });
    return result;
  }
  const result = parseFedRssSnapshot(input.body, {
    sourceId: input.sourceId,
    deliveryEndpointId: input.deliveryEndpointId,
    discoveryStrategy: input.discoveryStrategy,
    scopeKey: input.scopeKey,
    feedUrl: input.endpoint,
    observedAt: input.observedAt,
    retrievedAt: input.retrievedAt,
  });
  return result.kind === "snapshot_corrupt"
    ? result
    : { ...result, outOfBoundsCount: 0 };
}

function groupsForLocalArtifacts(
  local: readonly FedDiscoveredArtifact[],
  peers: readonly FedDiscoveredArtifact[],
): readonly (readonly FedDiscoveredArtifact[])[] {
  const remaining = [...local, ...peers];
  const localSet = new Set(local);
  const groups: FedDiscoveredArtifact[][] = [];
  while (remaining.length > 0) {
    const seed = remaining.shift();
    if (seed === undefined) break;
    const group = [seed];
    let changed = true;
    while (changed) {
      changed = false;
      for (let index = remaining.length - 1; index >= 0; index -= 1) {
        const candidate = remaining[index];
        if (
          candidate !== undefined &&
          group.some((item) => related(item, candidate))
        ) {
          group.push(candidate);
          remaining.splice(index, 1);
          changed = true;
        }
      }
    }
    if (group.some((artifact) => localSet.has(artifact))) groups.push(group);
  }
  return groups;
}

function related(
  left: FedDiscoveredArtifact,
  right: FedDiscoveredArtifact,
): boolean {
  const rightUrls = new Set(evidenceUrls(right));
  if (evidenceUrls(left).some((url) => rightUrls.has(url))) return true;
  const leftIdentity = resolveFedArtifactIdentity([left]);
  const rightIdentity = resolveFedArtifactIdentity([right]);
  return (
    leftIdentity.kind === "resolved" &&
    rightIdentity.kind === "resolved" &&
    leftIdentity.artifact.resolvedIdentity.artifactExternalKey ===
      rightIdentity.artifact.resolvedIdentity.artifactExternalKey
  );
}

function evidenceUrls(artifact: FedDiscoveredArtifact): readonly string[] {
  return artifact.representations.map(({ url }) => url);
}

function htmlMetadataUrl(
  artifacts: readonly FedDiscoveredArtifact[],
): string | null {
  return (
    artifacts
      .flatMap(({ representations }) => representations)
      .find(
        ({ format, retrievalPolicy }) =>
          format === "html" && retrievalPolicy === "metadata_html_only",
      )?.url ?? null
  );
}

function pageDiscovery(
  base: FedDiscoveredArtifact | undefined,
  metadata: Extract<
    ReturnType<typeof parseFedArtifactPageMetadata>,
    { readonly kind: "parsed" }
  >,
): FedDiscoveredArtifact {
  if (base === undefined)
    throw new Error("Fed page reconciliation requires discovery evidence");
  return {
    ...base,
    discoveryEvidence: [
      {
        kind: "artifact_page",
        pageUrl: metadata.canonicalUrl,
        relationshipOrigin: metadata.canonicalUrlOrigin,
      },
    ],
    officialIdentifiers: [],
    identityCandidates: [
      {
        identityBasis: "canonical_url_fallback",
        value: metadata.canonicalUrl,
        origin: metadata.canonicalUrlOrigin,
      },
    ],
    resolvedIdentity: null,
    representations: metadata.representations,
    publicationTimeEvidence:
      metadata.publicationTimeEvidence === null
        ? []
        : [metadata.publicationTimeEvidence],
    publicationTimeAbsenceReason:
      metadata.publicationTimeEvidence === null
        ? "page_release_datetime_not_supplied"
        : null,
    updateTimeEvidence:
      metadata.updateTimeEvidence === null ? [] : [metadata.updateTimeEvidence],
    originalLanguageEvidence: metadata.languageEvidence,
    headlineEvidence: metadata.headlineEvidence,
    authorEvidence: metadata.authorEvidence,
    rawMetadataReferences: [metadata.rawMetadataReference],
  };
}

function quarantine(
  artifacts: readonly FedDiscoveredArtifact[],
  reasonCodes: readonly string[],
): QuarantinedFedDiscoveryOutcome {
  return {
    kind: "quarantine",
    reasonCodes,
    artifact: null,
    rawMetadataReferences: artifacts.flatMap(
      ({ rawMetadataReferences }) => rawMetadataReferences,
    ),
    observedAt:
      artifacts.map(({ observedAt }) => observedAt).sort()[0] ??
      "1970-01-01T00:00:00.000Z",
  };
}
