import { createHash } from "node:crypto";

import { normalizeCik } from "./config.js";

const ACCESSION_PATTERN = /^(\d{10})-(\d{2})-(\d{6})$/u;
const SAFE_DOCUMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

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
  public constructor(message: string) {
    super(message);
    this.name = "SecIdentityError";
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
  const document = evidence.primaryDocument;
  if (
    !SAFE_DOCUMENT_PATTERN.test(document) ||
    document === "." ||
    document === ".." ||
    /[\\/?#%:\p{Cc}]/u.test(document)
  ) {
    throw new SecIdentityError(
      "Primary document is not a safe SEC archive filename",
    );
  }
  return `https://www.sec.gov/Archives/edgar/data/${String(Number(cik))}/${accessionDigits}/${document}`;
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
    throw new SecIdentityError("CIK is invalid");
  }
  const match = ACCESSION_PATTERN.exec(evidence.accessionNumber);
  if (match === null) {
    throw new SecIdentityError("Accession number is invalid");
  }
  if (match[1] !== cik) {
    throw new SecIdentityError("CIK does not match accession number");
  }
  return {
    cik,
    accessionNumber: evidence.accessionNumber,
    accessionDigits: evidence.accessionNumber.replaceAll("-", ""),
  };
}
