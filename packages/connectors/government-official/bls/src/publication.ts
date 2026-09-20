import type {
  ProvenancedTimestamp,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import type {
  BlsPublicationEvidence,
  BlsPublicationResolution,
} from "./types.js";

export function resolveBlsPublication(input: {
  readonly artifactExternalKey: string;
  readonly firstSeenAt: UtcTimestamp;
  readonly evidence: readonly BlsPublicationEvidence[];
}): BlsPublicationResolution {
  if (input.evidence.length === 0) {
    return {
      kind: "quarantine",
      reasonCodes: ["MISSING_PUBLICATION_EVIDENCE"],
    };
  }
  const precedence = Math.min(
    ...input.evidence.map(({ precedence: value }) => value),
  );
  const preferred = input.evidence.filter(
    (item) => item.precedence === precedence,
  );
  const distinct = new Set(
    preferred.map(({ timestamp }) =>
      JSON.stringify([
        timestamp.value,
        timestamp.precision,
        timestamp.timezone,
        timestamp.origin,
      ]),
    ),
  );
  if (distinct.size !== 1) {
    return {
      kind: "quarantine",
      reasonCodes: ["PUBLICATION_EVIDENCE_CONFLICT"],
    };
  }
  const selected = preferred[0];
  if (selected === undefined) {
    return {
      kind: "quarantine",
      reasonCodes: ["MISSING_PUBLICATION_EVIDENCE"],
    };
  }
  return {
    kind: "resolved",
    artifactExternalKey: input.artifactExternalKey,
    publishedAt: selected.timestamp,
    firstSeenAt: input.firstSeenAt,
    evidenceUrl: selected.evidenceUrl,
  };
}

export function isBlsBootstrapEligible(
  publishedAt: ProvenancedTimestamp,
  now: UtcTimestamp,
  windowDays = 7,
): boolean {
  const published = timestampForComparison(publishedAt);
  const current = new Date(now).valueOf();
  if (published === null || Number.isNaN(current)) return false;
  const age = current - published;
  return age >= 0 && age <= windowDays * 24 * 60 * 60 * 1000;
}

function timestampForComparison(value: ProvenancedTimestamp): number | null {
  const parsed =
    value.precision === "day"
      ? new Date(`${value.value}T00:00:00.000Z`)
      : new Date(value.value);
  return Number.isNaN(parsed.valueOf()) ? null : parsed.valueOf();
}
