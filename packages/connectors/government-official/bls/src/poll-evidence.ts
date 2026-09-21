export const BLS_POLL_EVIDENCE_SCHEMA_VERSION = "bls-poll-evidence-v1" as const;
export const BLS_POLL_EVIDENCE_MAX_DECISIONS = 256;
export const BLS_POLL_EVIDENCE_MAX_BYTES = 128 * 1024;

export interface BlsPollOutcomeCounts {
  readonly accepted: number;
  readonly unchanged: number;
  readonly versioned: number;
  readonly excluded: number;
  readonly quarantined: number;
}

export interface BlsAuditDecision {
  readonly decisionId: string;
  readonly scopeKey: string;
  readonly reason: string;
  readonly rulesetVersion: string;
  readonly configurationFingerprint: string;
  readonly safeOfficialReference: string | null;
  readonly firstObservedAt: string;
  readonly lastObservedAt: string;
}

export interface BlsPollEvidenceEnvelope {
  readonly schemaVersion: typeof BLS_POLL_EVIDENCE_SCHEMA_VERSION;
  readonly outcomeCounts: BlsPollOutcomeCounts;
  readonly auditDecisions: readonly BlsAuditDecision[];
}

export type StoredBlsPollEvidence =
  | Readonly<Record<string, never>>
  | BlsPollEvidenceEnvelope;

export function serializeBlsPollEvidence(
  value: BlsPollEvidenceEnvelope,
): string {
  if (value.auditDecisions.length > BLS_POLL_EVIDENCE_MAX_DECISIONS)
    throw new Error("BLS poll evidence decision limit exceeded");
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, "utf8") > BLS_POLL_EVIDENCE_MAX_BYTES)
    throw new Error("BLS poll evidence byte limit exceeded");
  return serialized;
}

export function parseBlsPollEvidence(value: string): StoredBlsPollEvidence {
  const parsed: unknown = JSON.parse(value);
  if (isLegacy(parsed)) return {};
  if (!isEnvelope(parsed))
    throw new Error("Invalid BLS poll evidence envelope");
  serializeBlsPollEvidence(parsed);
  return parsed;
}

function isLegacy(value: unknown): value is Readonly<Record<string, never>> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

function isEnvelope(value: unknown): value is BlsPollEvidenceEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const item = value as Record<string, unknown>;
  return (
    item.schemaVersion === BLS_POLL_EVIDENCE_SCHEMA_VERSION &&
    typeof item.outcomeCounts === "object" &&
    item.outcomeCounts !== null &&
    Array.isArray(item.auditDecisions)
  );
}
