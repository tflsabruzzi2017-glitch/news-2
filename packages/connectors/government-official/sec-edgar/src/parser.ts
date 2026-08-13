import { createHash } from "node:crypto";

import { normalizeCik, normalizeExactForm } from "./config.js";
import type {
  SecFilingRow,
  SecIssuerEvidence,
  SecHistoricalSubmissionFileReference,
  SecMalformedRow,
  SecSnapshotParseResult,
} from "./types.js";

const REQUIRED_ARRAYS = [
  "accessionNumber",
  "filingDate",
  "reportDate",
  "acceptanceDateTime",
  "act",
  "form",
  "fileNumber",
  "filmNumber",
  "items",
  "size",
  "isXBRL",
  "isInlineXBRL",
  "primaryDocument",
  "primaryDocDescription",
] as const;

type RecentArrays = Readonly<
  Record<(typeof REQUIRED_ARRAYS)[number], unknown[]>
>;

export function parseSecSubmissionsSnapshot(
  input: unknown,
): SecSnapshotParseResult {
  const responseFingerprint = fingerprint(input);
  if (!isRecord(input)) {
    return corrupt(responseFingerprint, ["INVALID_ROOT"]);
  }

  const rootReasons: string[] = [];
  const cik = typeof input.cik === "string" ? normalizeCik(input.cik) : null;
  if (cik === null) {
    rootReasons.push("INVALID_ROOT_CIK");
  }
  const name = cleanString(input.name);
  if (name === null) {
    rootReasons.push("INVALID_ISSUER_NAME");
  }
  const filings = isRecord(input.filings) ? input.filings : null;
  const recentRecord =
    filings !== null && isRecord(filings.recent) ? filings.recent : null;
  if (recentRecord === null) {
    rootReasons.push("INVALID_RECENT_FILINGS");
  }
  if (rootReasons.length > 0 || cik === null || name === null) {
    return corrupt(responseFingerprint, rootReasons);
  }
  if (recentRecord === null) {
    return corrupt(responseFingerprint, ["INVALID_RECENT_FILINGS"]);
  }

  const recent = recentRecord;
  const arrays = {} as Record<(typeof REQUIRED_ARRAYS)[number], unknown[]>;
  for (const key of REQUIRED_ARRAYS) {
    const value = recent[key];
    if (!Array.isArray(value)) {
      return corrupt(responseFingerprint, [`MISSING_RECENT_ARRAY:${key}`]);
    }
    arrays[key] = value;
  }
  const lengths = new Set(REQUIRED_ARRAYS.map((key) => arrays[key].length));
  if (lengths.size !== 1) {
    return corrupt(responseFingerprint, ["INCOMPATIBLE_RECENT_ARRAY_LENGTHS"]);
  }

  const issuer = parseIssuer(input, cik, name);
  const rows: SecFilingRow[] = [];
  const malformedRows: SecMalformedRow[] = [];
  for (let index = 0; index < arrays.accessionNumber.length; index += 1) {
    const outcome = parseRow(arrays, index, cik, name);
    if ("reasonCodes" in outcome) {
      malformedRows.push(outcome);
    } else {
      rows.push(outcome);
    }
  }
  return {
    kind: "enumerated",
    issuer,
    rows,
    malformedRows,
    responseFingerprint,
  };
}

export function parseHistoricalSubmissionFileReferences(
  input: unknown,
): readonly SecHistoricalSubmissionFileReference[] {
  if (!isRecord(input) || !isRecord(input.filings)) return [];
  const files = input.filings.files;
  if (!Array.isArray(files)) return [];
  return files.flatMap((value) => {
    if (!isRecord(value)) return [];
    const name = requiredString(value.name);
    if (name === null || !/^CIK\d{10}-submissions-\d{3}\.json$/u.test(name)) {
      return [];
    }
    return [
      {
        name,
        filingCount: optionalInteger(value.filingCount),
        filingFrom: optionalString(value.filingFrom),
        filingTo: optionalString(value.filingTo),
      },
    ];
  });
}

function parseRow(
  recent: RecentArrays,
  index: number,
  cik: string,
  issuerName: string,
): SecFilingRow | SecMalformedRow {
  const raw = Object.fromEntries(
    REQUIRED_ARRAYS.map((key) => [key, recent[key][index]]),
  );
  const reasons: string[] = [];
  const accessionNumber = requiredString(raw.accessionNumber);
  if (
    accessionNumber === null ||
    !/^\d{10}-\d{2}-\d{6}$/u.test(accessionNumber)
  ) {
    reasons.push("INVALID_ACCESSION");
  }
  const formValue = requiredString(raw.form);
  const form = formValue === null ? null : normalizeExactForm(formValue);
  if (form === null) {
    reasons.push("INVALID_FORM");
  }
  const primaryDocument = requiredString(raw.primaryDocument);
  if (primaryDocument === null) {
    reasons.push("MISSING_PRIMARY_DOCUMENT");
  }
  const size = optionalInteger(raw.size);
  if (raw.size !== null && raw.size !== "" && size === null) {
    reasons.push("INVALID_SIZE");
  }
  const isXbrl = optionalBooleanFlag(raw.isXBRL);
  const isInlineXbrl = optionalBooleanFlag(raw.isInlineXBRL);
  if (
    reasons.length > 0 ||
    accessionNumber === null ||
    form === null ||
    primaryDocument === null
  ) {
    return {
      index,
      reasonCodes: reasons,
      safeRowFingerprint: fingerprint(raw),
    };
  }

  const rawMetadata = {
    accessionNumber,
    filingDate: raw.filingDate,
    reportDate: raw.reportDate,
    acceptanceDateTime: raw.acceptanceDateTime,
    act: raw.act,
    form,
    fileNumber: raw.fileNumber,
    filmNumber: raw.filmNumber,
    items: raw.items,
    size,
    isXBRL: raw.isXBRL,
    isInlineXBRL: raw.isInlineXBRL,
    primaryDocument,
    primaryDocDescription: raw.primaryDocDescription,
  };
  return {
    cik,
    subjectCik: cik,
    submittingCik: accessionNumber.slice(0, 10),
    issuerName,
    accessionNumber,
    filingDate: optionalString(raw.filingDate),
    reportDate: optionalString(raw.reportDate),
    acceptanceDateTime: optionalString(raw.acceptanceDateTime),
    act: optionalString(raw.act),
    form,
    fileNumber: optionalString(raw.fileNumber),
    filmNumber: optionalString(raw.filmNumber),
    items: optionalString(raw.items),
    size,
    isXbrl,
    isInlineXbrl,
    primaryDocument,
    primaryDocumentDescription: optionalString(raw.primaryDocDescription),
    rawRowFingerprint: fingerprint(rawMetadata),
    rawMetadata,
  };
}

function parseIssuer(
  root: Readonly<Record<string, unknown>>,
  cik: string,
  name: string,
): SecIssuerEvidence {
  return {
    cik,
    name,
    entityType: optionalString(root.entityType),
    sic: optionalString(root.sic),
    sicDescription: optionalString(root.sicDescription),
    tickers: stringArray(root.tickers),
    exchanges: stringArray(root.exchanges),
  };
}

function corrupt(
  responseFingerprint: string,
  reasonCodes: readonly string[],
): SecSnapshotParseResult {
  return { kind: "snapshot_corrupt", reasonCodes, responseFingerprint };
}

function fingerprint(value: unknown): string {
  return `sha256:${createHash("sha256").update(stableStringify(value)).digest("hex")}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function cleanString(value: unknown): string | null {
  return requiredString(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function optionalInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function optionalBooleanFlag(value: unknown): boolean | null {
  return value === 1 ? true : value === 0 ? false : null;
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}
