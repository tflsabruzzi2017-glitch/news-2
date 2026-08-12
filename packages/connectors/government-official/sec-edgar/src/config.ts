import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import { z } from "zod";

export interface RawSecWatchlistEntry {
  readonly cik: string;
  readonly enabled: boolean;
  readonly displayNameHint?: string;
  readonly pollTargetIntervalSeconds?: number;
  readonly bootstrapSince?: string;
  readonly notes?: string;
}

export interface RawSecConnectorConfig {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly governanceStatus: string;
  readonly sourceGovernanceReference: string;
  readonly rightsPolicySnapshotId: string;
  readonly connectorVersion: string;
  readonly userAgent: string;
  readonly sqlitePath: string;
  readonly pollTargetIntervalSeconds: number;
  readonly bootstrapLookbackDays: number;
  readonly requestRatePerSecond: number;
  readonly burstCapacity: number;
  readonly requestTimeoutMs: number;
  readonly maximumAttempts: number;
  readonly backoffBaseMs: number;
  readonly backoffCapMs: number;
  readonly forms: readonly string[];
  readonly watchlist: readonly RawSecWatchlistEntry[];
}

export interface SecWatchlistEntry {
  readonly cik: string;
  readonly enabled: boolean;
  readonly displayNameHint: string | null;
  readonly pollTargetIntervalSeconds: number | null;
  readonly bootstrapSince: string | null;
  readonly notes: string | null;
}

export interface SecConnectorConfig
  extends Omit<RawSecConnectorConfig, "forms" | "watchlist"> {
  readonly governanceStatus: "approved";
  readonly forms: readonly string[];
  readonly watchlist: readonly SecWatchlistEntry[];
  readonly schedulingSemantics: "target_not_guaranteed";
  readonly allowlistFingerprint: string;
  readonly configurationFingerprint: string;
}

export interface SecConfigurationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class SecConfigurationError extends Error {
  public readonly issues: readonly SecConfigurationIssue[];

  public constructor(issues: readonly SecConfigurationIssue[]) {
    super("SEC connector configuration is invalid");
    this.name = "SecConfigurationError";
    this.issues = issues;
  }
}

const rawWatchlistEntrySchema = z
  .object({
    cik: z.string(),
    enabled: z.boolean(),
    displayNameHint: z.string().optional(),
    pollTargetIntervalSeconds: z.number().optional(),
    bootstrapSince: z.string().optional(),
    notes: z.string().optional(),
  })
  .strict();

const rawSecConnectorConfigSchema = z
  .object({
    sourceId: z.string(),
    deliveryEndpointId: z.string(),
    governanceStatus: z.string(),
    sourceGovernanceReference: z.string(),
    rightsPolicySnapshotId: z.string(),
    connectorVersion: z.string(),
    userAgent: z.string(),
    sqlitePath: z.string(),
    pollTargetIntervalSeconds: z.number(),
    bootstrapLookbackDays: z.number(),
    requestRatePerSecond: z.number(),
    burstCapacity: z.number(),
    requestTimeoutMs: z.number(),
    maximumAttempts: z.number(),
    backoffBaseMs: z.number(),
    backoffCapMs: z.number(),
    forms: z.array(z.string()),
    watchlist: z.array(rawWatchlistEntrySchema),
  })
  .strict();

export function normalizeCik(cik: string): string | null {
  const trimmed = cik.trim();
  if (!/^\d{1,10}$/u.test(trimmed) || /^0+$/u.test(trimmed)) {
    return null;
  }
  return trimmed.padStart(10, "0");
}

export function normalizeExactForm(form: string): string | null {
  if (/\p{Cc}/u.test(form)) {
    return null;
  }
  const normalized = form.trim().toUpperCase().replace(/\s+/gu, " ");
  if (
    normalized.length === 0 ||
    normalized.length > 40 ||
    !/^[A-Z0-9]+(?:[ -][A-Z0-9]+)*(?:\/A)?$/u.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

export function parseSecConnectorConfig(input: unknown): SecConnectorConfig {
  const shape = rawSecConnectorConfigSchema.safeParse(input);
  if (!shape.success) {
    throw new SecConfigurationError(
      shape.error.issues.map((issue_) => ({
        code: "INVALID_CONFIG_SHAPE",
        path: issue_.path.map(String).join("."),
        message: issue_.message,
      })),
    );
  }
  return parseValidatedSecConnectorConfig(shape.data);
}

function parseValidatedSecConnectorConfig(
  input: z.infer<typeof rawSecConnectorConfigSchema>,
): SecConnectorConfig {
  const issues: SecConfigurationIssue[] = [];
  validateRoot(input, issues);

  const forms: string[] = [];
  for (const [index, value] of input.forms.entries()) {
    const form = normalizeExactForm(value);
    if (form === null) {
      issue(
        issues,
        "INVALID_FORM",
        `forms.${String(index)}`,
        "Invalid exact SEC form",
      );
    } else if (!forms.includes(form)) {
      forms.push(form);
    }
  }
  if (input.forms.length === 0 || forms.length === 0) {
    issue(
      issues,
      "EMPTY_FORM_ALLOWLIST",
      "forms",
      "At least one exact SEC form is required",
    );
  }

  const seenCiks = new Set<string>();
  const watchlist: SecWatchlistEntry[] = [];
  for (const [index, entry] of input.watchlist.entries()) {
    const path = `watchlist.${String(index)}`;
    const cik = normalizeCik(entry.cik);
    if (cik === null) {
      issue(
        issues,
        "INVALID_CIK",
        `${path}.cik`,
        "CIK must be one to ten digits and nonzero",
      );
      continue;
    }
    if (seenCiks.has(cik)) {
      issue(
        issues,
        "DUPLICATE_CIK",
        `${path}.cik`,
        "Normalized CIK is duplicated",
      );
    }
    seenCiks.add(cik);

    if (
      entry.pollTargetIntervalSeconds !== undefined &&
      !isPositiveInteger(entry.pollTargetIntervalSeconds)
    ) {
      issue(
        issues,
        "INVALID_POLL_TARGET",
        `${path}.pollTargetIntervalSeconds`,
        "Poll target must be a positive integer",
      );
    }
    if (
      entry.bootstrapSince !== undefined &&
      !isCalendarDate(entry.bootstrapSince)
    ) {
      issue(
        issues,
        "INVALID_BOOTSTRAP_SINCE",
        `${path}.bootstrapSince`,
        "Bootstrap boundary must be a real YYYY-MM-DD date",
      );
    }
    watchlist.push({
      cik,
      enabled: entry.enabled,
      displayNameHint: cleanOptional(entry.displayNameHint),
      pollTargetIntervalSeconds: entry.pollTargetIntervalSeconds ?? null,
      bootstrapSince: entry.bootstrapSince ?? null,
      notes: cleanOptional(entry.notes),
    });
  }

  if (issues.length > 0) {
    throw new SecConfigurationError(issues);
  }

  const sortedForms = [...forms].sort();
  const allowlistFingerprint = fingerprint(sortedForms);
  const normalizedCore = {
    ...input,
    forms: sortedForms,
    watchlist: [...watchlist].sort((left, right) =>
      left.cik.localeCompare(right.cik),
    ),
    schedulingSemantics: "target_not_guaranteed" as const,
  };
  return {
    ...input,
    governanceStatus: "approved",
    forms,
    watchlist,
    schedulingSemantics: "target_not_guaranteed",
    allowlistFingerprint,
    configurationFingerprint: fingerprint(normalizedCore),
  };
}

function validateRoot(
  input: z.infer<typeof rawSecConnectorConfigSchema>,
  issues: SecConfigurationIssue[],
): void {
  if (input.governanceStatus !== "approved") {
    issue(
      issues,
      "UNAPPROVED_GOVERNANCE",
      "governanceStatus",
      "SEC source governance must be approved",
    );
  }
  requireReference(
    input.sourceGovernanceReference,
    "MISSING_GOVERNANCE_REFERENCE",
    "sourceGovernanceReference",
    issues,
  );
  requireReference(
    input.rightsPolicySnapshotId,
    "MISSING_RIGHTS_REFERENCE",
    "rightsPolicySnapshotId",
    issues,
  );
  if (!isIdentifyingUserAgent(input.userAgent)) {
    issue(
      issues,
      "INVALID_USER_AGENT",
      "userAgent",
      "User-Agent must identify the application and operational contact",
    );
  }
  if (!isAbsolute(input.sqlitePath) || input.sqlitePath === ":memory:") {
    issue(
      issues,
      "INVALID_SQLITE_PATH",
      "sqlitePath",
      "SQLite path must be an absolute file path",
    );
  }
  validatePositiveInteger(
    input.pollTargetIntervalSeconds,
    "INVALID_POLL_TARGET",
    "pollTargetIntervalSeconds",
    issues,
  );
  validatePositiveInteger(
    input.bootstrapLookbackDays,
    "INVALID_BOOTSTRAP_LOOKBACK",
    "bootstrapLookbackDays",
    issues,
  );
  if (
    !Number.isFinite(input.requestRatePerSecond) ||
    input.requestRatePerSecond <= 0 ||
    input.requestRatePerSecond > 10
  ) {
    issue(
      issues,
      "INVALID_REQUEST_RATE",
      "requestRatePerSecond",
      "Request rate must be greater than zero and at most ten",
    );
  }
  validatePositiveInteger(
    input.burstCapacity,
    "INVALID_BURST_CAPACITY",
    "burstCapacity",
    issues,
  );
  validatePositiveInteger(
    input.requestTimeoutMs,
    "INVALID_REQUEST_TIMEOUT",
    "requestTimeoutMs",
    issues,
  );
  validatePositiveInteger(
    input.maximumAttempts,
    "INVALID_MAXIMUM_ATTEMPTS",
    "maximumAttempts",
    issues,
  );
  validatePositiveInteger(
    input.backoffBaseMs,
    "INVALID_BACKOFF_BASE",
    "backoffBaseMs",
    issues,
  );
  if (
    !isPositiveInteger(input.backoffCapMs) ||
    input.backoffCapMs < input.backoffBaseMs
  ) {
    issue(
      issues,
      "INVALID_BACKOFF_CAP",
      "backoffCapMs",
      "Backoff cap must be an integer no lower than the base",
    );
  }
}

function isIdentifyingUserAgent(value: string): boolean {
  if (/\p{Cc}/u.test(value) || /mozilla|bot|crawler/iu.test(value)) {
    return false;
  }
  const match = /^.{2,80}\s<([^<>\s@]+)@([^<>\s@]+)>$/u.exec(value);
  if (match === null) {
    return false;
  }
  const domain = match[2]?.toLowerCase();
  return (
    domain !== undefined &&
    domain.includes(".") &&
    domain !== "example.com" &&
    !/\.(?:example|invalid|localhost|test)$/u.test(domain)
  );
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
  );
}

function cleanOptional(value: string | undefined): string | null {
  const cleaned = value?.trim();
  return cleaned === undefined || cleaned.length === 0 ? null : cleaned;
}

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function validatePositiveInteger(
  value: number,
  code: string,
  path: string,
  issues: SecConfigurationIssue[],
): void {
  if (!isPositiveInteger(value)) {
    issue(issues, code, path, "Value must be a positive integer");
  }
}

function requireReference(
  value: string,
  code: string,
  path: string,
  issues: SecConfigurationIssue[],
): void {
  if (value.trim().length === 0) {
    issue(issues, code, path, "Configuration reference is required");
  }
}

function issue(
  issues: SecConfigurationIssue[],
  code: string,
  path: string,
  message: string,
): void {
  issues.push({ code, path, message });
}

function fingerprint(value: unknown): string {
  return `sha256:${createHash("sha256").update(stableStringify(value)).digest("hex")}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Readonly<Record<string, unknown>>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
}
