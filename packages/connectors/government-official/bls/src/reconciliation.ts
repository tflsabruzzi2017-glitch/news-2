import { resolveBlsIdentity } from "./identity.js";
import type { BlsPublicationEvidence, BlsReleaseEvidence } from "./types.js";

export type BlsReleaseConvergenceResult =
  | { readonly kind: "converged"; readonly release: BlsReleaseEvidence }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export function convergeBlsReleaseEvidence(
  observations: readonly BlsReleaseEvidence[],
): BlsReleaseConvergenceResult {
  if (observations.length === 0) {
    return { kind: "quarantine", reasonCodes: ["NO_RELEASE_EVIDENCE"] };
  }
  const identities = observations.map(resolveBlsIdentity);
  if (identities.some(({ kind }) => kind !== "resolved")) {
    return {
      kind: "quarantine",
      reasonCodes: ["UNRESOLVED_RELEASE_IDENTITY"],
    };
  }
  const keys = new Set(
    identities.map((result) =>
      result.kind === "resolved" ? result.identity.artifactExternalKey : "",
    ),
  );
  if (keys.size !== 1) {
    return {
      kind: "quarantine",
      reasonCodes: ["CURRENT_ARCHIVE_IDENTITY_CONFLICT"],
    };
  }
  const first = observations[0];
  if (first === undefined) {
    return { kind: "quarantine", reasonCodes: ["NO_RELEASE_EVIDENCE"] };
  }
  const semanticKeys = new Set(
    observations.map(({ program, referencePeriod, edition }) =>
      JSON.stringify([program, referencePeriod, edition]),
    ),
  );
  if (semanticKeys.size !== 1) {
    return {
      kind: "quarantine",
      reasonCodes: ["CURRENT_ARCHIVE_SEMANTIC_CONFLICT"],
    };
  }
  return {
    kind: "converged",
    release: {
      ...first,
      usdlEvidence: uniqueBy(
        observations.flatMap(({ usdlEvidence }) => usdlEvidence),
        ({ raw, origin }) => `${raw}|${origin}`,
      ),
      archiveUrl:
        observations.find(({ archiveUrl }) => archiveUrl !== null)
          ?.archiveUrl ?? null,
      currentUrl:
        observations.find(({ currentUrl }) => currentUrl !== null)
          ?.currentUrl ?? null,
      publicationEvidence: uniqueBy(
        observations.flatMap(
          ({ publicationEvidence }) => publicationEvidence ?? [],
        ),
        publicationEvidenceKey,
      ),
      representations: uniqueBy(
        observations.flatMap(({ representations }) => representations ?? []),
        ({ url }) => url,
      ),
      originalLanguage:
        observations.find(({ originalLanguage }) => originalLanguage != null)
          ?.originalLanguage ?? null,
      rawMetadataReferences: uniqueBy(
        observations.flatMap(
          ({ rawMetadataReferences }) => rawMetadataReferences ?? [],
        ),
        (value) => value,
      ),
      retrievedAt: observations.reduce(
        (latest, observation) =>
          observation.retrievedAt > latest ? observation.retrievedAt : latest,
        first.retrievedAt,
      ),
    },
  };
}

function publicationEvidenceKey(value: BlsPublicationEvidence): string {
  return JSON.stringify([
    value.precedence,
    value.timestamp.value,
    value.timestamp.precision,
    value.timestamp.timezone,
    value.timestamp.origin,
    value.evidenceUrl,
  ]);
}

function uniqueBy<T>(
  values: readonly T[],
  key: (value: T) => string,
): readonly T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const candidate = key(value);
    if (seen.has(candidate)) return false;
    seen.add(candidate);
    return true;
  });
}
