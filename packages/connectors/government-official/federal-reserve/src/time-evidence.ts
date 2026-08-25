import type {
  ProvenancedTimestamp,
  UtcTimestamp,
} from "../../../../contracts/src/index.js";

import type {
  FedPublicationTimeEvidence,
  FedUpdateTimeEvidence,
  ResolvedFedArtifactExternalKey,
} from "./types.js";

export interface ResolveFedPublicationInput {
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
  readonly evidence: readonly FedPublicationTimeEvidence[];
  readonly currentPublishedAt: ProvenancedTimestamp | null;
  readonly firstSeenAt: UtcTimestamp;
}

export interface ResolvedFedPublication {
  readonly kind: "resolved";
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
  readonly publishedAt: ProvenancedTimestamp;
  readonly selectedEvidence: FedPublicationTimeEvidence;
  readonly allEvidence: readonly FedPublicationTimeEvidence[];
  readonly versionCandidate: boolean;
  readonly firstSeenAt: UtcTimestamp;
  readonly effectiveAt: null;
}

export type FedPublicationResolutionResult =
  | ResolvedFedPublication
  | {
      readonly kind: "quarantine";
      readonly reasonCodes: readonly string[];
      readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
      readonly firstSeenAt: UtcTimestamp;
    };

export type FedUpdateResolutionResult =
  | {
      readonly kind: "resolved";
      readonly updatedAt: ProvenancedTimestamp | null;
      readonly allEvidence: readonly FedUpdateTimeEvidence[];
      readonly effectiveAt: null;
    }
  | {
      readonly kind: "quarantine";
      readonly reasonCodes: readonly ["UPDATE_PROVENANCE_INCONSISTENCY"];
    };

export interface EvaluateFedBootstrapInput {
  readonly publication: ResolvedFedPublication;
  readonly asOf: UtcTimestamp;
  readonly lookbackDays: number;
  readonly retrievedAt: UtcTimestamp;
  readonly meetingDate: string | null;
  readonly eventDate: string | null;
  readonly speechDeliveryDate: string | null;
}

export interface FedBootstrapEligibilityResult {
  readonly kind: "eligible" | "outside_bootstrap";
  readonly publicationTime: ProvenancedTimestamp;
  readonly bootstrapBoundary: UtcTimestamp;
}

export function resolveFedPublicationEvidence(
  input: ResolveFedPublicationInput,
): FedPublicationResolutionResult {
  if (input.evidence.length === 0) {
    return quarantinePublication(input, "MISSING_PUBLICATION_EVIDENCE");
  }
  const invalid = input.evidence.some(
    ({ precedence, timestamp }) =>
      ![1, 2, 3].includes(precedence) || !isValidProvenancedTime(timestamp),
  );
  if (invalid) {
    return quarantinePublication(input, "INVALID_PUBLICATION_EVIDENCE");
  }
  const selectedPrecedence = Math.min(
    ...input.evidence.map(({ precedence }) => precedence),
  );
  const selectedTier = input.evidence.filter(
    ({ precedence }) => precedence === selectedPrecedence,
  );
  const selectedValues = new Set(
    selectedTier.map(({ timestamp }) => timestampKey(timestamp)),
  );
  if (selectedValues.size !== 1) {
    return quarantinePublication(input, "PUBLICATION_PROVENANCE_INCONSISTENCY");
  }
  const selectedEvidence = selectedTier[0];
  if (selectedEvidence === undefined) {
    return quarantinePublication(input, "MISSING_PUBLICATION_EVIDENCE");
  }
  const publishedAt = selectedEvidence.timestamp;
  return {
    kind: "resolved",
    artifactExternalKey: input.artifactExternalKey,
    publishedAt,
    selectedEvidence,
    allEvidence: input.evidence,
    versionCandidate:
      input.currentPublishedAt !== null &&
      timestampKey(input.currentPublishedAt) !== timestampKey(publishedAt),
    firstSeenAt: input.firstSeenAt,
    effectiveAt: null,
  };
}

export function resolveFedUpdateEvidence(
  evidence: readonly FedUpdateTimeEvidence[],
): FedUpdateResolutionResult {
  if (evidence.length === 0) {
    return {
      kind: "resolved",
      updatedAt: null,
      allEvidence: [],
      effectiveAt: null,
    };
  }
  if (evidence.some(({ timestamp }) => !isValidProvenancedTime(timestamp))) {
    return {
      kind: "quarantine",
      reasonCodes: ["UPDATE_PROVENANCE_INCONSISTENCY"],
    };
  }
  const values = new Set(
    evidence.map(({ timestamp }) => timestampKey(timestamp)),
  );
  if (values.size !== 1) {
    return {
      kind: "quarantine",
      reasonCodes: ["UPDATE_PROVENANCE_INCONSISTENCY"],
    };
  }
  return {
    kind: "resolved",
    updatedAt: evidence[0]?.timestamp ?? null,
    allEvidence: evidence,
    effectiveAt: null,
  };
}

export function evaluateFedBootstrapEligibility(
  input: EvaluateFedBootstrapInput,
): FedBootstrapEligibilityResult {
  if (!Number.isSafeInteger(input.lookbackDays) || input.lookbackDays <= 0) {
    throw new Error("lookbackDays must be a positive integer");
  }
  const asOf = new Date(input.asOf);
  if (Number.isNaN(asOf.valueOf())) {
    throw new Error("asOf must be a valid timestamp");
  }
  const boundary = new Date(
    Date.UTC(
      asOf.getUTCFullYear(),
      asOf.getUTCMonth(),
      asOf.getUTCDate() - input.lookbackDays,
    ),
  ).toISOString();
  const publicationInstant = timestampInstant(input.publication.publishedAt);
  if (publicationInstant === null) {
    throw new Error("resolved publication timestamp must be valid");
  }
  return {
    kind:
      publicationInstant >= Date.parse(boundary)
        ? "eligible"
        : "outside_bootstrap",
    publicationTime: input.publication.publishedAt,
    bootstrapBoundary: boundary,
  };
}

function isValidProvenancedTime(value: ProvenancedTimestamp): boolean {
  return timestampInstant(value) !== null && value.origin.trim().length > 0;
}

function timestampInstant(value: ProvenancedTimestamp): number | null {
  if (value.precision === "day") {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value.value)) return null;
    const date = new Date(`${value.value}T00:00:00.000Z`);
    return !Number.isNaN(date.valueOf()) &&
      date.toISOString().slice(0, 10) === value.value
      ? date.valueOf()
      : null;
  }
  const parsed = Date.parse(value.value);
  return Number.isNaN(parsed) ? null : parsed;
}

function timestampKey(value: ProvenancedTimestamp): string {
  return JSON.stringify({
    value: value.value,
    precision: value.precision,
    timezone: value.timezone,
    origin: value.origin,
  });
}

function quarantinePublication(
  input: ResolveFedPublicationInput,
  reasonCode: string,
): FedPublicationResolutionResult {
  return {
    kind: "quarantine",
    reasonCodes: [reasonCode],
    artifactExternalKey: input.artifactExternalKey,
    firstSeenAt: input.firstSeenAt,
  };
}
