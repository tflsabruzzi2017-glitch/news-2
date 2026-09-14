import { createHash } from "node:crypto";

import type {
  FedArtifactType,
  FedSafeUrlDiagnostic,
  FedScopeKey,
  FedUrlEvidenceType,
  FedUrlValidatorReason,
} from "./types.js";

export const FED_URL_DIAGNOSTIC_VERSION = "fed-url-diagnostic-v1" as const;
export const FED_URL_DIAGNOSTIC_MAX_BYTES = 4_096;

export interface FedUrlDiagnosticContext {
  readonly sourceId: string;
  readonly scopeKey: FedScopeKey;
  readonly meetingKey: string | null;
  readonly artifactType: FedArtifactType | null;
  readonly safeArtifactReference: string;
  readonly diagnostics: readonly FedSafeUrlDiagnostic[];
}

export function createFedSafeUrlDiagnostic(input: {
  readonly evidenceType: FedUrlEvidenceType;
  readonly validatorReason: FedUrlValidatorReason;
  readonly rejectedValue: string | null;
  readonly validatedRequestedUrl: string | null;
  readonly validatedFinalUrl: string | null;
}): FedSafeUrlDiagnostic {
  const classification = classifyHost(input.rejectedValue);
  return {
    evidenceType: input.evidenceType,
    validatorReason: input.validatorReason,
    rejectedValueSha256:
      input.rejectedValue === null ? null : sha256(input.rejectedValue),
    hostClassification: classification.kind,
    hostSha256: classification.hostSha256,
    validatedRequestedUrl: sanitizeOfficialUrl(input.validatedRequestedUrl),
    validatedFinalUrl: sanitizeOfficialUrl(input.validatedFinalUrl),
  };
}

export function encodeFedSafeUrlDiagnosticReference(
  context: FedUrlDiagnosticContext,
): string {
  const envelope = {
    version: FED_URL_DIAGNOSTIC_VERSION,
    sourceId: context.sourceId,
    scopeKey: context.scopeKey,
    meetingKey: context.meetingKey,
    artifactType: context.artifactType,
    safeArtifactReference: context.safeArtifactReference,
    diagnostics: context.diagnostics,
  };
  const serialized = JSON.stringify(envelope);
  if (Buffer.byteLength(serialized, "utf8") > FED_URL_DIAGNOSTIC_MAX_BYTES) {
    throw new Error("FED_URL_DIAGNOSTIC_SIZE_LIMIT_EXCEEDED");
  }
  return `feddiag:url:v1:${Buffer.from(serialized, "utf8").toString("base64url")}`;
}

export function decodeFedSafeUrlDiagnosticReference(
  reference: string,
): Readonly<Record<string, unknown>> {
  const prefix = "feddiag:url:v1:";
  if (!reference.startsWith(prefix)) {
    throw new Error("FED_URL_DIAGNOSTIC_REFERENCE_INVALID");
  }
  const decoded = Buffer.from(
    reference.slice(prefix.length),
    "base64url",
  ).toString("utf8");
  const parsed = JSON.parse(decoded) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("FED_URL_DIAGNOSTIC_REFERENCE_INVALID");
  }
  return parsed as Readonly<Record<string, unknown>>;
}

function sanitizeOfficialUrl(value: string | null): string | null {
  if (value === null) return null;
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
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function classifyHost(value: string | null): {
  readonly kind: FedSafeUrlDiagnostic["hostClassification"];
  readonly hostSha256: string | null;
} {
  if (value === null) return { kind: "missing", hostSha256: null };
  const rawUnsafePath =
    /\\|%2f|%5c|(?:^|\/)(?:\.{1,2}|%2e(?:%2e)?)(?:\/|$)/iu.test(value);
  try {
    const url = new URL(value);
    const hostSha256 = url.hostname.length === 0 ? null : sha256(url.hostname);
    if (url.protocol !== "https:") return { kind: "non_https", hostSha256 };
    if (url.hostname !== "www.federalreserve.gov") {
      return { kind: "external_https_host", hostSha256 };
    }
    return {
      kind: rawUnsafePath ? "approved_host_unsafe_path" : "approved_host",
      hostSha256,
    };
  } catch {
    return { kind: "unparseable", hostSha256: null };
  }
}

function sha256(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}
