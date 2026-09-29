import type { ProvenancedTimestamp } from "../../../../contracts/src/index.js";
import type {
  BeaPublicationEvidence,
  BeaPublicationResolution,
} from "./types.js";

export function resolveBeaPublication(input: {
  artifactExternalKey: string;
  firstSeenAt: string;
  evidence: readonly BeaPublicationEvidence[];
}): BeaPublicationResolution {
  if (input.evidence.length === 0)
    return {
      kind: "quarantine",
      reasonCodes: ["MISSING_BEA_PUBLICATION_EVIDENCE"],
    };
  const precedence = Math.min(...input.evidence.map((item) => item.precedence));
  const preferred = input.evidence.filter(
    (item) => item.precedence === precedence,
  );
  const values = new Set(
    preferred.map(({ timestamp }) => JSON.stringify(timestamp)),
  );
  if (values.size !== 1)
    return {
      kind: "quarantine",
      reasonCodes: ["BEA_PUBLICATION_EVIDENCE_CONFLICT"],
    };
  const selected = preferred[0];
  if (selected === undefined)
    return {
      kind: "quarantine",
      reasonCodes: ["MISSING_BEA_PUBLICATION_EVIDENCE"],
    };
  return {
    kind: "resolved",
    artifactExternalKey: input.artifactExternalKey,
    publishedAt: selected.timestamp,
    firstSeenAt: input.firstSeenAt,
    evidenceUrl: selected.evidenceUrl,
  };
}

export function isBeaBootstrapEligible(
  publishedAt: ProvenancedTimestamp,
  now: string,
  windowDays = 7,
): boolean {
  const published =
    publishedAt.precision === "day"
      ? new Date(`${publishedAt.value}T00:00:00.000Z`).valueOf()
      : new Date(publishedAt.value).valueOf();
  const current = new Date(now).valueOf();
  if (Number.isNaN(published) || Number.isNaN(current)) return false;
  const age = current - published;
  return age >= 0 && age <= windowDays * 86_400_000;
}
