import { createHash } from "node:crypto";

import type {
  FedArtifactRepresentation,
  FedDiscoveredArtifact,
  FedIdentityResolutionResult,
  FedMeetingMetadata,
  FedOfficialIdentifier,
  FedResolvedArtifact,
  FedResolvedArtifactIdentity,
  ResolvedFedArtifactExternalKey,
} from "./types.js";
import type { EvidenceValue } from "../../../../contracts/src/index.js";

const identityRuleVersion = "fed-identity-v1";

export function resolveFedArtifactIdentity(
  discoveries: readonly FedDiscoveredArtifact[],
): FedIdentityResolutionResult {
  if (discoveries.length === 0) {
    return quarantine("MISSING_DISCOVERY_EVIDENCE");
  }

  const meetings = discoveries.flatMap(({ meetingMetadata }) =>
    meetingMetadata === null ? [] : [meetingMetadata],
  );
  if (meetings.length > 0) {
    return resolveFomcIdentity(discoveries, meetings);
  }
  return resolveNonFomcIdentity(discoveries);
}

function resolveFomcIdentity(
  discoveries: readonly FedDiscoveredArtifact[],
  meetings: readonly FedMeetingMetadata[],
): FedIdentityResolutionResult {
  const keys = new Set(meetings.map(meetingIdentityKey));
  if (keys.has("") || keys.size !== 1) {
    return quarantine("CONFLICTING_ARTIFACT_IDENTITIES");
  }
  const meeting = meetings[0];
  if (meeting === undefined) return quarantine("MISSING_MEETING_IDENTITY");
  const meetingDiscoveries = discoveries.filter(
    ({ meetingMetadata }) => meetingMetadata !== null,
  );
  const detached = discoveries.filter(
    ({ meetingMetadata }) => meetingMetadata === null,
  );
  if (
    detached.some(
      (discovery) =>
        !meetingDiscoveries.some((candidate) =>
          hasExplicitArtifactRelationship(discovery, candidate),
        ),
    )
  ) {
    return quarantine("CONFLICTING_ARTIFACT_IDENTITIES");
  }
  const officialIdentifiers = stableOfficialIdentifiers(discoveries);
  if (new Set(officialIdentifiers.map(identifierKey)).size > 1) {
    return quarantine("CONFLICTING_OFFICIAL_IDENTIFIERS");
  }
  const artifactExternalKey = meetingIdentityKey(meeting);
  return resolved(
    discoveries,
    {
      artifactExternalKey:
        artifactExternalKey as ResolvedFedArtifactExternalKey,
      identityBasis: "fomc_meeting_artifact",
      officialIdentifier: officialIdentifiers[0] ?? null,
      resolutionRuleVersion: identityRuleVersion,
      evidenceOrigins: unique([
        meeting.origin,
        ...discoveries.flatMap(({ discoveryEvidence }) =>
          discoveryEvidence.map(({ kind }) => `discovery:${kind}`),
        ),
      ]),
    },
    meeting,
  );
}

function resolveNonFomcIdentity(
  discoveries: readonly FedDiscoveredArtifact[],
): FedIdentityResolutionResult {
  const officialIdentifiers = stableOfficialIdentifiers(discoveries);
  const officialKeys = new Set(officialIdentifiers.map(identifierKey));
  if (officialKeys.size > 1) {
    return quarantine("CONFLICTING_OFFICIAL_IDENTIFIERS");
  }
  const officialIdentifier = officialIdentifiers[0] ?? null;
  if (officialIdentifier !== null) {
    const officialDiscovery = discoveries.find(
      ({ officialIdentifiers: values }) =>
        values.some(
          (value) => identifierKey(value) === identifierKey(officialIdentifier),
        ),
    );
    if (
      officialDiscovery === undefined ||
      discoveries.some(
        (discovery) =>
          discovery !== officialDiscovery &&
          !hasExplicitArtifactRelationship(discovery, officialDiscovery),
      )
    ) {
      return quarantine("CONFLICTING_ARTIFACT_IDENTITIES");
    }
    const externalKey = `fed:official:${safeNamespace(officialIdentifier.namespace)}:${hash(officialIdentifier.value)}`;
    return resolved(discoveries, {
      artifactExternalKey: externalKey as ResolvedFedArtifactExternalKey,
      identityBasis: "official_identifier",
      officialIdentifier,
      resolutionRuleVersion: identityRuleVersion,
      evidenceOrigins: unique([
        officialIdentifier.origin,
        `official_identifier:${identifierKey(officialIdentifier)}`,
      ]),
    });
  }

  const urls: string[] = [];
  for (const discovery of discoveries) {
    const candidates = discovery.identityCandidates.filter(
      ({ identityBasis }) => identityBasis === "canonical_url_fallback",
    );
    if (candidates.length !== 1) {
      return quarantine("MISSING_CANONICAL_URL_IDENTITY");
    }
    const validated = conservativeFedUrl(candidates[0]?.value ?? "");
    if (validated === null) return quarantine("INVALID_CANONICAL_FED_URL");
    urls.push(validated);
  }
  const uniqueUrls = unique(urls);
  if (uniqueUrls.length !== 1) {
    return quarantine("CONFLICTING_ARTIFACT_IDENTITIES");
  }
  const canonicalUrl = uniqueUrls[0];
  if (canonicalUrl === undefined)
    return quarantine("MISSING_CANONICAL_URL_IDENTITY");
  return resolved(discoveries, {
    artifactExternalKey:
      `fed:url:${hash(canonicalUrl)}` as ResolvedFedArtifactExternalKey,
    identityBasis: "canonical_url_fallback",
    officialIdentifier: null,
    resolutionRuleVersion: identityRuleVersion,
    evidenceOrigins: [`canonical_url:${canonicalUrl}`],
  });
}

function resolved(
  discoveries: readonly FedDiscoveredArtifact[],
  identity: FedResolvedArtifactIdentity,
  meetingMetadata: FedMeetingMetadata | null = null,
): FedIdentityResolutionResult {
  const first = discoveries[0];
  if (first === undefined) return quarantine("MISSING_DISCOVERY_EVIDENCE");
  const artifact: FedResolvedArtifact = {
    ...first,
    artifactType: meetingMetadata?.artifactType ?? first.artifactType,
    rssCategory:
      discoveries.find(({ rssCategory }) => rssCategory !== null)
        ?.rssCategory ?? null,
    discoveryEvidence: discoveries.flatMap(
      ({ discoveryEvidence }) => discoveryEvidence,
    ),
    officialIdentifiers: uniqueBy(
      discoveries.flatMap(({ officialIdentifiers }) => officialIdentifiers),
      identifierKey,
    ),
    identityCandidates: uniqueBy(
      discoveries.flatMap(({ identityCandidates }) => identityCandidates),
      (candidate) =>
        `${candidate.identityBasis}:${candidate.value}:${candidate.origin}`,
    ),
    resolvedIdentity: identity,
    representations: mergeRepresentations(discoveries),
    meetingMetadata:
      meetingMetadata ??
      discoveries.find(({ meetingMetadata: value }) => value !== null)
        ?.meetingMetadata ??
      null,
    publicationTimeEvidence: uniqueBy(
      discoveries.flatMap(
        ({ publicationTimeEvidence }) => publicationTimeEvidence,
      ),
      (evidence) =>
        `${String(evidence.precedence)}:${evidence.timestamp.value}:${evidence.timestamp.origin}:${evidence.evidenceUrl}`,
    ),
    publicationTimeAbsenceReason: discoveries.some(
      ({ publicationTimeEvidence }) => publicationTimeEvidence.length > 0,
    )
      ? null
      : first.publicationTimeAbsenceReason,
    updateTimeEvidence: uniqueBy(
      discoveries.flatMap(({ updateTimeEvidence }) => updateTimeEvidence),
      (evidence) =>
        `${evidence.timestamp.value}:${evidence.timestamp.origin}:${evidence.evidenceUrl}`,
    ),
    originalLanguageEvidence: firstPresentEvidence(
      discoveries.map(
        ({ originalLanguageEvidence }) => originalLanguageEvidence,
      ),
    ),
    headlineEvidence: firstPresentEvidence(
      discoveries.map(({ headlineEvidence }) => headlineEvidence),
    ),
    excerptEvidence: firstPresentEvidence(
      discoveries.map(({ excerptEvidence }) => excerptEvidence),
    ),
    authorEvidence: firstPresentEvidence(
      discoveries.map(({ authorEvidence }) => authorEvidence),
    ),
    observedAt: discoveries.reduce(
      (earliest, { observedAt }) =>
        observedAt < earliest ? observedAt : earliest,
      first.observedAt,
    ),
    retrievedAt: discoveries.reduce(
      (latest, { retrievedAt }) =>
        retrievedAt > latest ? retrievedAt : latest,
      first.retrievedAt,
    ),
    rawMetadataReferences: uniqueBy(
      discoveries.flatMap(({ rawMetadataReferences }) => rawMetadataReferences),
      ({ kind, reference }) => `${kind}:${reference}`,
    ),
  };
  return { kind: "resolved", artifact };
}

function firstPresentEvidence<T>(
  values: readonly EvidenceValue<T>[],
): EvidenceValue<T> {
  return (
    values.find(({ kind }) => kind === "present") ??
    values[0] ?? {
      kind: "absent",
      reason: "evidence_not_supplied",
    }
  );
}

function meetingIdentityKey(meeting: FedMeetingMetadata): string {
  if (
    !safeIdentityComponent(meeting.meetingKey) ||
    !safeIdentityComponent(meeting.artifactType) ||
    (meeting.officialArtifactDiscriminator !== null &&
      !safeIdentityComponent(meeting.officialArtifactDiscriminator))
  ) {
    return "";
  }
  return [
    "fed",
    "fomc",
    meeting.meetingKey,
    meeting.artifactType,
    meeting.officialArtifactDiscriminator,
  ]
    .filter((value): value is string => value !== null)
    .join(":");
}

function stableOfficialIdentifiers(
  discoveries: readonly FedDiscoveredArtifact[],
): readonly FedOfficialIdentifier[] {
  return uniqueBy(
    discoveries
      .flatMap(({ officialIdentifiers }) => officialIdentifiers)
      .filter(isProvenStableOfficialIdentifier),
    identifierKey,
  );
}

function isProvenStableOfficialIdentifier(
  identifier: FedOfficialIdentifier,
): boolean {
  return (
    identifier.namespace === "federal_reserve_rss_guid" &&
    identifier.stabilityPolicyVersion === "fed-rss-guid-v1" &&
    identifier.value.length > 0
  );
}

function hasExplicitArtifactRelationship(
  left: FedDiscoveredArtifact,
  right: FedDiscoveredArtifact,
): boolean {
  const leftUrls = evidenceUrls(left);
  const rightUrls = new Set(evidenceUrls(right));
  return leftUrls.some((url) => rightUrls.has(url));
}

function evidenceUrls(artifact: FedDiscoveredArtifact): readonly string[] {
  return unique([
    ...artifact.representations.map(({ url }) => url),
    ...artifact.identityCandidates.flatMap(({ identityBasis, value }) =>
      identityBasis === "canonical_url_fallback" ? [value] : [],
    ),
    ...artifact.discoveryEvidence.flatMap((evidence) => {
      if (evidence.kind === "rss") return [evidence.entryLink];
      if (evidence.kind === "fomc_calendar") return [evidence.artifactUrl];
      return [evidence.pageUrl];
    }),
  ]);
}

function mergeRepresentations(
  discoveries: readonly FedDiscoveredArtifact[],
): readonly FedArtifactRepresentation[] {
  return uniqueBy(
    discoveries.flatMap(({ representations }) => representations),
    ({ url }) => url,
  );
}

function conservativeFedUrl(value: string): string | null {
  if (/(?:^|\/)(?:\.{1,2}|%2e(?:%2e)?)(?:\/|$)/iu.test(value)) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "www.federalreserve.gov" ||
      url.username !== "" ||
      url.password !== ""
    ) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function identifierKey(identifier: FedOfficialIdentifier): string {
  return `${identifier.namespace}:${identifier.value}`;
}

function safeNamespace(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, "_");
}

function safeIdentityComponent(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/u.test(value);
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function uniqueBy<T>(values: readonly T[], key: (value: T) => string): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const candidate = key(value);
    if (seen.has(candidate)) return false;
    seen.add(candidate);
    return true;
  });
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function quarantine(reasonCode: string): FedIdentityResolutionResult {
  return { kind: "quarantine", reasonCodes: [reasonCode] };
}
