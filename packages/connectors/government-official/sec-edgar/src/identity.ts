import { createHash } from "node:crypto";

import { normalizeCik } from "./config.js";

const ACCESSION_PATTERN = /^(\d{10})-(\d{2})-(\d{6})$/u;
const SAFE_PATH_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const SEC_ARCHIVE_ORIGIN = "https://www.sec.gov";

export type SecIdentityReasonCode =
  | "INVALID_ACCESSION"
  | "INVALID_SUBJECT_CIK"
  | "INVALID_PRIMARY_DOCUMENT_PATH"
  | "INVALID_ARCHIVE_URL";

export interface SecIdentityEvidence {
  readonly cik: string;
  readonly accessionNumber: string;
  readonly form?: string;
  readonly url?: string;
  readonly ticker?: string;
  readonly retrievedAt?: string;
  readonly mutableMetadata?: Readonly<Record<string, unknown>>;
  readonly discoveryStrategy?: string;
}

export interface SecArchiveUrlEvidence {
  readonly cik: string;
  readonly accessionNumber: string;
  readonly primaryDocument: string;
}

export class SecIdentityError extends Error {
  public readonly reasonCode: SecIdentityReasonCode;

  public constructor(reasonCode: SecIdentityReasonCode, message: string) {
    super(message);
    this.name = "SecIdentityError";
    this.reasonCode = reasonCode;
  }
}

export function createSecSourceItemIdentity(
  evidence: SecIdentityEvidence,
): string {
  const { cik, accessionNumber } = validateIdentityEvidence(evidence);
  const key = `sec-edgar|${cik}|${accessionNumber}`;
  return `sec_${createHash("sha256").update(key).digest("hex")}`;
}

export function buildOfficialSecArchiveUrl(
  evidence: SecArchiveUrlEvidence,
): string {
  const { cik, accessionDigits } = validateIdentityEvidence(evidence);
  const documentPath = validatePrimaryDocumentPath(evidence.primaryDocument);
  const expectedDirectory = `/Archives/edgar/data/${String(Number(cik))}/${accessionDigits}/`;
  const url = new URL(
    `${expectedDirectory}${documentPath}`,
    SEC_ARCHIVE_ORIGIN,
  );
  if (
    url.origin !== SEC_ARCHIVE_ORIGIN ||
    !url.pathname.startsWith(expectedDirectory) ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new SecIdentityError(
      "INVALID_ARCHIVE_URL",
      "Constructed SEC archive URL escaped the expected accession directory",
    );
  }
  return url.href;
}

function validateIdentityEvidence(evidence: {
  readonly cik: string;
  readonly accessionNumber: string;
}): {
  readonly cik: string;
  readonly accessionNumber: string;
  readonly accessionDigits: string;
} {
  const cik = normalizeCik(evidence.cik);
  if (cik === null) {
    throw new SecIdentityError("INVALID_SUBJECT_CIK", "Subject CIK is invalid");
  }
  const match = ACCESSION_PATTERN.exec(evidence.accessionNumber);
  if (match === null) {
    throw new SecIdentityError(
      "INVALID_ACCESSION",
      "Accession number is invalid",
    );
  }
  return {
    cik,
    accessionNumber: evidence.accessionNumber,
    accessionDigits: evidence.accessionNumber.replaceAll("-", ""),
  };
}

function validatePrimaryDocumentPath(value: string): string {
  if (
    value.length === 0 ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes(":") ||
    value.includes("%") ||
    /\p{Cc}/u.test(value)
  ) {
    throw invalidPrimaryDocumentPath();
  }
  const segments = value.split("/");
  if (
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        !SAFE_PATH_SEGMENT_PATTERN.test(segment),
    )
  ) {
    throw invalidPrimaryDocumentPath();
  }
  return segments.join("/");
}

function invalidPrimaryDocumentPath(): SecIdentityError {
  return new SecIdentityError(
    "INVALID_PRIMARY_DOCUMENT_PATH",
    "Primary document is not a safe SEC-relative path",
  );
}
