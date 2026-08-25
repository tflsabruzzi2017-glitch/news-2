import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import { z } from "zod";

import type { FedScopeKey } from "./types.js";

export type FedOtherRuleEvidenceType =
  | "release_series"
  | "official_category"
  | "exact_title"
  | "anchored_title_pattern"
  | "official_source_path";

export interface RawFedScopeConfig {
  scopeKey: FedScopeKey;
  endpoint: string;
  enabled: boolean;
}

export interface RawFedOtherRule {
  ruleId: string;
  evidenceType: FedOtherRuleEvidenceType;
  value: string;
}

export interface RawFedOtherRuleset {
  version: string;
  governanceReference: string;
  defaultDecision: "filter";
  rules: RawFedOtherRule[];
}

export interface RawFedHistoricalBackfill {
  enabled: true;
  years: number[];
  publicationStart: string;
  publicationEnd: string;
}

export interface RawFedConnectorConfig {
  sourceId: string;
  deliveryEndpointId: string;
  governanceStatus: string;
  sourceGovernanceReference: string;
  rightsPolicySnapshotId: string;
  identityPolicyVersion: string;
  publicationEvidencePolicyVersion: string;
  connectorVersion: string;
  userAgent: string;
  sqlitePath: string;
  pollTargetIntervalSeconds: number;
  bootstrapLookbackDays: number;
  requestRatePerSecond: number;
  burstCapacity: number;
  requestTimeoutMs: number;
  maximumAttempts: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  calendarDiscoveryMode: "current_and_previous_year";
  historicalBackfill: RawFedHistoricalBackfill | null;
  scopes: RawFedScopeConfig[];
  otherAnnouncementsRuleset: RawFedOtherRuleset;
}

export interface FedScopeDefinition extends RawFedScopeConfig {
  readonly accessMethod: "rss" | "official_html";
  readonly defaultDecision:
    | "include_all_valid"
    | "include_all_valid_policy_announcements"
    | "governed_allowlist"
    | "bounded_discovery_and_reconciliation";
}

export interface FedOtherRuleset extends RawFedOtherRuleset {
  readonly rulesetFingerprint: string;
}

export interface FedConnectorConfig
  extends Omit<
    RawFedConnectorConfig,
    "governanceStatus" | "scopes" | "otherAnnouncementsRuleset"
  > {
  readonly governanceStatus: "approved";
  readonly scopes: readonly FedScopeDefinition[];
  readonly otherAnnouncementsRuleset: FedOtherRuleset;
  readonly schedulingSemantics: "target_not_guaranteed";
  readonly calendarBoundsSemantics: "discovery_only";
  readonly bootstrapEligibilityBasis: "artifact_publication_evidence_only";
  readonly configurationFingerprint: string;
}

export interface FedConfigurationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export class FedConfigurationError extends Error {
  public readonly issues: readonly FedConfigurationIssue[];

  public constructor(issues: readonly FedConfigurationIssue[]) {
    super("Federal Reserve connector configuration is invalid");
    this.name = "FedConfigurationError";
    this.issues = issues;
  }
}

export const FED_APPROVED_SCOPE_DEFINITIONS: readonly FedScopeDefinition[] = [
  {
    scopeKey: "press_monetary",
    endpoint: "https://www.federalreserve.gov/feeds/press_monetary.xml",
    enabled: true,
    accessMethod: "rss",
    defaultDecision: "include_all_valid",
  },
  {
    scopeKey: "press_bcreg",
    endpoint: "https://www.federalreserve.gov/feeds/press_bcreg.xml",
    enabled: true,
    accessMethod: "rss",
    defaultDecision: "include_all_valid_policy_announcements",
  },
  {
    scopeKey: "press_other",
    endpoint: "https://www.federalreserve.gov/feeds/press_other.xml",
    enabled: true,
    accessMethod: "rss",
    defaultDecision: "governed_allowlist",
  },
  {
    scopeKey: "speeches",
    endpoint: "https://www.federalreserve.gov/feeds/speeches.xml",
    enabled: true,
    accessMethod: "rss",
    defaultDecision: "include_all_valid",
  },
  {
    scopeKey: "testimony",
    endpoint: "https://www.federalreserve.gov/feeds/testimony.xml",
    enabled: true,
    accessMethod: "rss",
    defaultDecision: "include_all_valid",
  },
  {
    scopeKey: "fomc_calendar",
    endpoint: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    enabled: true,
    accessMethod: "official_html",
    defaultDecision: "bounded_discovery_and_reconciliation",
  },
];

const scopeKeys = [
  "press_monetary",
  "press_bcreg",
  "press_other",
  "speeches",
  "testimony",
  "fomc_calendar",
] as const;

const rawConfigSchema = z
  .object({
    sourceId: z.string(),
    deliveryEndpointId: z.string(),
    governanceStatus: z.string(),
    sourceGovernanceReference: z.string(),
    rightsPolicySnapshotId: z.string(),
    identityPolicyVersion: z.string(),
    publicationEvidencePolicyVersion: z.string(),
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
    calendarDiscoveryMode: z.literal("current_and_previous_year"),
    historicalBackfill: z
      .object({
        enabled: z.literal(true),
        years: z.array(z.number()),
        publicationStart: z.string(),
        publicationEnd: z.string(),
      })
      .strict()
      .nullable(),
    scopes: z.array(
      z
        .object({
          scopeKey: z.enum(scopeKeys),
          endpoint: z.string(),
          enabled: z.boolean(),
        })
        .strict(),
    ),
    otherAnnouncementsRuleset: z
      .object({
        version: z.string(),
        governanceReference: z.string(),
        defaultDecision: z.literal("filter"),
        rules: z.array(
          z
            .object({
              ruleId: z.string(),
              evidenceType: z.enum([
                "release_series",
                "official_category",
                "exact_title",
                "anchored_title_pattern",
                "official_source_path",
              ]),
              value: z.string(),
            })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict();

export function parseFedConnectorConfig(input: unknown): FedConnectorConfig {
  const shape = rawConfigSchema.safeParse(input);
  if (!shape.success) {
    throw new FedConfigurationError(
      shape.error.issues.map((entry) => ({
        code: "INVALID_CONFIG_SHAPE",
        path: entry.path.map(String).join("."),
        message: entry.message,
      })),
    );
  }
  const value = shape.data;
  const issues: FedConfigurationIssue[] = [];
  validateRoot(value, issues);
  const scopes = normalizeScopes(value.scopes, issues);
  const ruleset = normalizeRuleset(value.otherAnnouncementsRuleset, issues);
  const historicalBackfill = normalizeBackfill(
    value.historicalBackfill,
    issues,
  );

  if (
    scopes.some(
      ({ enabled, scopeKey }) => scopeKey === "press_other" && enabled,
    ) &&
    ruleset.rules.length === 0
  ) {
    issue(
      issues,
      "EMPTY_OTHER_RULESET",
      "otherAnnouncementsRuleset.rules",
      "Enabled Other Announcements requires at least one approved rule",
    );
  }
  if (issues.length > 0) {
    throw new FedConfigurationError(issues);
  }

  const rulesetFingerprint = fingerprint(ruleset);
  const otherAnnouncementsRuleset = { ...ruleset, rulesetFingerprint };
  const normalizedCore = {
    ...value,
    scopes,
    historicalBackfill,
    otherAnnouncementsRuleset,
    schedulingSemantics: "target_not_guaranteed",
    calendarBoundsSemantics: "discovery_only",
    bootstrapEligibilityBasis: "artifact_publication_evidence_only",
  } as const;
  return {
    ...normalizedCore,
    governanceStatus: "approved",
    configurationFingerprint: fingerprint(normalizedCore),
  };
}

function normalizeScopes(
  scopes: readonly RawFedScopeConfig[],
  issues: FedConfigurationIssue[],
): FedScopeDefinition[] {
  const seen = new Set<FedScopeKey>();
  const approvedByKey = new Map(
    FED_APPROVED_SCOPE_DEFINITIONS.map((scope) => [scope.scopeKey, scope]),
  );
  for (const [index, scope] of scopes.entries()) {
    if (seen.has(scope.scopeKey)) {
      issue(
        issues,
        "DUPLICATE_SCOPE",
        `scopes.${String(index)}.scopeKey`,
        "Scope keys must be unique",
      );
    }
    seen.add(scope.scopeKey);
    const approved = approvedByKey.get(scope.scopeKey);
    if (approved !== undefined && scope.endpoint !== approved.endpoint) {
      issue(
        issues,
        "UNAPPROVED_SCOPE_ENDPOINT",
        `scopes.${String(index)}.endpoint`,
        "Scope endpoint must exactly match the approved official HTTPS endpoint",
      );
    }
    if (scope.scopeKey !== "press_other" && !scope.enabled) {
      issue(
        issues,
        "DISABLED_REQUIRED_SCOPE",
        `scopes.${String(index)}.enabled`,
        "Required Federal Reserve scopes must be enabled",
      );
    }
  }
  for (const approved of FED_APPROVED_SCOPE_DEFINITIONS) {
    if (!seen.has(approved.scopeKey)) {
      issue(
        issues,
        "MISSING_REQUIRED_SCOPE",
        "scopes",
        `Missing approved scope ${approved.scopeKey}`,
      );
    }
  }
  return FED_APPROVED_SCOPE_DEFINITIONS.flatMap((approved) => {
    const configured = scopes.find(
      ({ scopeKey }) => scopeKey === approved.scopeKey,
    );
    return configured === undefined
      ? []
      : [{ ...approved, enabled: configured.enabled }];
  });
}

function normalizeRuleset(
  ruleset: RawFedOtherRuleset,
  issues: FedConfigurationIssue[],
): RawFedOtherRuleset {
  requireReference(
    ruleset.version,
    "MISSING_OTHER_RULESET_VERSION",
    "otherAnnouncementsRuleset.version",
    issues,
  );
  requireReference(
    ruleset.governanceReference,
    "MISSING_OTHER_GOVERNANCE_REFERENCE",
    "otherAnnouncementsRuleset.governanceReference",
    issues,
  );
  const seen = new Set<string>();
  for (const [index, rule] of ruleset.rules.entries()) {
    if (rule.ruleId.trim().length === 0 || rule.value.trim().length === 0) {
      issue(
        issues,
        "INVALID_OTHER_RULE",
        `otherAnnouncementsRuleset.rules.${String(index)}`,
        "Rule identity and deterministic evidence value are required",
      );
    }
    if (seen.has(rule.ruleId)) {
      issue(
        issues,
        "DUPLICATE_OTHER_RULE",
        `otherAnnouncementsRuleset.rules.${String(index)}.ruleId`,
        "Rule identities must be unique",
      );
    }
    seen.add(rule.ruleId);
    if (
      rule.evidenceType === "anchored_title_pattern" &&
      !(rule.value.startsWith("^") && rule.value.endsWith("$"))
    ) {
      issue(
        issues,
        "UNANCHORED_TITLE_PATTERN",
        `otherAnnouncementsRuleset.rules.${String(index)}.value`,
        "Title patterns must be explicitly anchored",
      );
    }
  }
  return {
    ...ruleset,
    rules: [...ruleset.rules]
      .map((rule) => ({
        ...rule,
        ruleId: rule.ruleId.trim(),
        value: rule.value.trim(),
      }))
      .sort((left, right) => left.ruleId.localeCompare(right.ruleId)),
  };
}

function normalizeBackfill(
  backfill: RawFedHistoricalBackfill | null,
  issues: FedConfigurationIssue[],
): RawFedHistoricalBackfill | null {
  if (backfill === null) return null;
  if (
    backfill.years.length === 0 ||
    backfill.years.some((year) => !Number.isSafeInteger(year) || year < 1913)
  ) {
    issue(
      issues,
      "INVALID_BACKFILL_YEARS",
      "historicalBackfill.years",
      "Explicit historical backfill requires bounded calendar years",
    );
  }
  if (
    !isCalendarDate(backfill.publicationStart) ||
    !isCalendarDate(backfill.publicationEnd) ||
    backfill.publicationStart > backfill.publicationEnd
  ) {
    issue(
      issues,
      "INVALID_BACKFILL_PUBLICATION_BOUNDS",
      "historicalBackfill",
      "Explicit backfill requires ordered publication-date bounds",
    );
  }
  return { ...backfill, years: [...new Set(backfill.years)].sort() };
}

function validateRoot(
  input: z.infer<typeof rawConfigSchema>,
  issues: FedConfigurationIssue[],
): void {
  if (input.governanceStatus !== "approved")
    issue(
      issues,
      "UNAPPROVED_GOVERNANCE",
      "governanceStatus",
      "Federal Reserve source governance must be approved",
    );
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
  requireReference(
    input.identityPolicyVersion,
    "MISSING_IDENTITY_POLICY",
    "identityPolicyVersion",
    issues,
  );
  requireReference(
    input.publicationEvidencePolicyVersion,
    "MISSING_PUBLICATION_POLICY",
    "publicationEvidencePolicyVersion",
    issues,
  );
  if (!isIdentifyingUserAgent(input.userAgent))
    issue(
      issues,
      "INVALID_USER_AGENT",
      "userAgent",
      "User-Agent must identify the application and monitored contact",
    );
  if (!isAbsolute(input.sqlitePath) || input.sqlitePath === ":memory:")
    issue(
      issues,
      "INVALID_SQLITE_PATH",
      "sqlitePath",
      "SQLite path must be an absolute file path",
    );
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
  )
    issue(
      issues,
      "INVALID_REQUEST_RATE",
      "requestRatePerSecond",
      "Request rate must be greater than zero and at most ten",
    );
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
  )
    issue(
      issues,
      "INVALID_BACKOFF_CAP",
      "backoffCapMs",
      "Backoff cap must be an integer no lower than the base",
    );
}

function isIdentifyingUserAgent(value: string): boolean {
  if (/\p{Cc}/u.test(value) || /mozilla|bot|crawler/iu.test(value))
    return false;
  const match = /^.{2,80}\s<([^<>\s@]+)@([^<>\s@]+)>$/u.exec(value);
  if (match === null) return false;
  const domain = match[2]?.toLowerCase();
  return (
    domain !== undefined &&
    domain.includes(".") &&
    domain !== "example.com" &&
    !/\.(?:example|invalid|localhost|test)$/u.test(domain)
  );
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
  );
}

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function validatePositiveInteger(
  value: number,
  code: string,
  path: string,
  issues: FedConfigurationIssue[],
): void {
  if (!isPositiveInteger(value))
    issue(issues, code, path, "Value must be a positive integer");
}

function requireReference(
  value: string,
  code: string,
  path: string,
  issues: FedConfigurationIssue[],
): void {
  if (value.trim().length === 0)
    issue(issues, code, path, "Configuration reference is required");
}

function issue(
  issues: FedConfigurationIssue[],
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
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Readonly<Record<string, unknown>>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
}
