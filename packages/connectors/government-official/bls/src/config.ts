import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import type { BlsScopeKey } from "./client.js";

export interface BlsScopeDefinition {
  readonly scopeKey: BlsScopeKey;
  readonly endpoint: string;
  readonly accessMethod: "atom" | "official_html" | "ics";
  readonly enabled: boolean;
}

export const BLS_APPROVED_SCOPES: readonly BlsScopeDefinition[] = [
  ...(["empsit", "cpi", "ppi", "jolts", "eci", "prod2", "ximpim"] as const).map(
    (program) => ({
      scopeKey: `rss:${program}` as const,
      endpoint: `https://www.bls.gov/feed/${program}.rss`,
      accessMethod: "atom" as const,
      enabled: true,
    }),
  ),
  {
    scopeKey: "calendar:release",
    endpoint: "https://www.bls.gov/schedule/news_release/",
    accessMethod: "official_html",
    enabled: true,
  },
  {
    scopeKey: "calendar:ics",
    endpoint: "https://www.bls.gov/schedule/news_release/bls.ics",
    accessMethod: "ics",
    enabled: true,
  },
  {
    scopeKey: "calendar:prod2",
    endpoint: "https://www.bls.gov/schedule/news_release/prod2.htm",
    accessMethod: "official_html",
    enabled: true,
  },
] as const;

export interface BlsConnectorConfig {
  readonly sourceId: "bls";
  readonly deliveryEndpointId: string;
  readonly governanceStatus: "approved";
  readonly sourceGovernanceReference: string;
  readonly rightsPolicySnapshotId: string;
  readonly connectorVersion: string;
  readonly userAgent: string;
  readonly sqlitePath: string;
  readonly requestRatePerSecond: number;
  readonly burstCapacity: number;
  readonly requestTimeoutMs: number;
  readonly maximumAttempts: number;
  readonly backoffBaseMs: number;
  readonly backoffCapMs: number;
  readonly ordinaryRssIntervalSeconds: number;
  readonly releaseWindowRssIntervalSeconds: number;
  readonly calendarIntervalSeconds: number;
  readonly releaseWindowBeforeMinutes: number;
  readonly releaseWindowAfterMinutes: number;
  readonly bootstrapLookbackDays: number;
  readonly scopes: readonly BlsScopeDefinition[];
  readonly schedulingSemantics: "target_not_guaranteed";
  readonly bootstrapEligibilityBasis: "release_publication_evidence_only";
  readonly configurationFingerprint: string;
}

export function parseBlsConnectorConfig(input: unknown): BlsConnectorConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new Error("BLS configuration shape is invalid");
  const value = input as Record<string, unknown>;
  if (value.sourceId !== "bls" || value.governanceStatus !== "approved")
    throw new Error("BLS source governance is invalid");
  for (const key of [
    "deliveryEndpointId",
    "sourceGovernanceReference",
    "rightsPolicySnapshotId",
    "connectorVersion",
    "userAgent",
    "sqlitePath",
  ] as const)
    if (typeof value[key] !== "string" || value[key].trim().length === 0)
      throw new Error(`BLS ${key} is required`);
  const userAgent = value.userAgent as string;
  const contact =
    /[^\s@]+@[^\s@]+\.[^\s@]+/u.exec(userAgent) ??
    /https:\/\/\S+/u.exec(userAgent);
  if (contact === null || userAgent.slice(0, contact.index).trim().length === 0)
    throw new Error(
      "BLS User-Agent must identify the application and monitored contact",
    );
  if (!isAbsolute(value.sqlitePath as string))
    throw new Error("BLS sqlitePath must be absolute");
  const expected: Readonly<Record<string, number>> = {
    requestRatePerSecond: 1,
    burstCapacity: 1,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    ordinaryRssIntervalSeconds: 300,
    releaseWindowRssIntervalSeconds: 60,
    calendarIntervalSeconds: 21_600,
    releaseWindowBeforeMinutes: 10,
    releaseWindowAfterMinutes: 20,
    bootstrapLookbackDays: 7,
  };
  for (const [key, expectedValue] of Object.entries(expected))
    if (value[key] !== expectedValue)
      throw new Error(
        `BLS ${key} must equal approved default ${String(expectedValue)}`,
      );
  if (
    !Array.isArray(value.scopes) ||
    value.scopes.length !== BLS_APPROVED_SCOPES.length
  )
    throw new Error("BLS scope registry must exactly match approved scopes");
  const configuredByKey = new Map<string, Record<string, unknown>>();
  for (const candidate of value.scopes) {
    if (
      typeof candidate !== "object" ||
      candidate === null ||
      Array.isArray(candidate)
    )
      throw new Error("BLS scope definition is invalid");
    const scope = candidate as Record<string, unknown>;
    if (
      typeof scope.scopeKey !== "string" ||
      configuredByKey.has(scope.scopeKey)
    )
      throw new Error("BLS scope keys must be known and unique");
    configuredByKey.set(scope.scopeKey, scope);
  }
  const scopes = BLS_APPROVED_SCOPES.map((approved) => {
    const configured = configuredByKey.get(approved.scopeKey);
    if (
      configured === undefined ||
      configured.endpoint !== approved.endpoint ||
      configured.accessMethod !== approved.accessMethod ||
      typeof configured.enabled !== "boolean"
    )
      throw new Error("BLS scope registry must exactly match approved scopes");
    return { ...approved, enabled: configured.enabled };
  });
  const normalized = {
    ...value,
    sourceId: "bls",
    governanceStatus: "approved",
    scopes,
    schedulingSemantics: "target_not_guaranteed",
    bootstrapEligibilityBasis: "release_publication_evidence_only",
  } as const;
  return {
    ...(normalized as unknown as Omit<
      BlsConnectorConfig,
      "configurationFingerprint"
    >),
    configurationFingerprint: `sha256:${createHash("sha256").update(JSON.stringify(normalized)).digest("hex")}`,
  };
}
