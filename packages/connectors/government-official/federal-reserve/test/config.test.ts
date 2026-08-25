import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  FED_APPROVED_SCOPE_DEFINITIONS,
  FedConfigurationError,
  parseFedConnectorConfig,
  type RawFedConnectorConfig,
} from "../src/config.js";

type Mutable<T> = {
  -readonly [Property in keyof T]: T[Property] extends readonly (infer Item)[]
    ? Item[]
    : T[Property];
};

function validConfig(): Mutable<RawFedConnectorConfig> {
  return {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "federal_reserve_official_sources",
    governanceStatus: "approved",
    sourceGovernanceReference: "source-registry:federal-reserve:v1",
    rightsPolicySnapshotId: "rights:federal-reserve:v1",
    identityPolicyVersion: "fed-identity:v1",
    publicationEvidencePolicyVersion: "fed-publication-time:v1",
    connectorVersion: "0.1.0",
    userAgent: "US Market News <fed-ops@usmarketnews.com>",
    sqlitePath: "/var/lib/us-market-news/federal-reserve.sqlite",
    pollTargetIntervalSeconds: 60,
    bootstrapLookbackDays: 7,
    requestRatePerSecond: 1,
    burstCapacity: 1,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    calendarDiscoveryMode: "current_and_previous_year",
    historicalBackfill: null,
    scopes: FED_APPROVED_SCOPE_DEFINITIONS.map(({ endpoint, scopeKey }) => ({
      scopeKey,
      endpoint,
      enabled: true,
    })),
    otherAnnouncementsRuleset: {
      version: "fed-other:v1",
      governanceReference: "source-registry:federal-reserve:other:v1",
      defaultDecision: "filter",
      rules: [
        {
          ruleId: "liquidity-program-release-series",
          evidenceType: "release_series",
          value: "Credit and Liquidity Programs and the Balance Sheet",
        },
      ],
    },
  };
}

function expectConfigurationCode(
  input: ReturnType<typeof validConfig>,
  code: string,
): void {
  try {
    parseFedConnectorConfig(input);
    throw new Error("Expected configuration validation to fail");
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(FedConfigurationError);
    expect((error as FedConfigurationError).issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code })]),
    );
  }
}

function firstScope(input: ReturnType<typeof validConfig>) {
  const scope = input.scopes[0];
  if (scope === undefined) {
    throw new Error("Fixture must contain approved scopes");
  }
  return scope;
}

describe("Federal Reserve connector configuration", () => {
  it("validates the committed Source Registry example", () => {
    const example = JSON.parse(
      readFileSync(
        new URL(
          "../../../../../config/federal-reserve/source-registry.example.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as unknown;

    expect(parseFedConnectorConfig(example).configurationFingerprint).toMatch(
      /^sha256:[a-f0-9]{64}$/u,
    );
  });

  it("materializes the exact approved scopes, endpoints, and defaults", () => {
    const parsed = parseFedConnectorConfig(validConfig());

    expect(parsed.scopes).toEqual(FED_APPROVED_SCOPE_DEFINITIONS);
    expect(parsed.pollTargetIntervalSeconds).toBe(60);
    expect(parsed.schedulingSemantics).toBe("target_not_guaranteed");
    expect(parsed.requestRatePerSecond).toBe(1);
    expect(parsed.burstCapacity).toBe(1);
    expect(parsed.requestTimeoutMs).toBe(20_000);
    expect(parsed.maximumAttempts).toBe(4);
    expect(parsed.backoffBaseMs).toBe(1_000);
    expect(parsed.backoffCapMs).toBe(30_000);
    expect(parsed.bootstrapLookbackDays).toBe(7);
    expect(parsed.bootstrapEligibilityBasis).toBe(
      "artifact_publication_evidence_only",
    );
    expect(parsed.calendarDiscoveryMode).toBe("current_and_previous_year");
    expect(parsed.calendarBoundsSemantics).toBe("discovery_only");
    expect(parsed.historicalBackfill).toBeNull();
  });

  it("keeps Other Announcements default-deny and fingerprints governed inputs", () => {
    const parsed = parseFedConnectorConfig(validConfig());

    expect(parsed.otherAnnouncementsRuleset.defaultDecision).toBe("filter");
    expect(parsed.otherAnnouncementsRuleset.rulesetFingerprint).toMatch(
      /^sha256:[a-f0-9]{64}$/u,
    );
    expect(parsed.configurationFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);

    const reordered = validConfig();
    reordered.scopes.reverse();
    expect(parseFedConnectorConfig(reordered).configurationFingerprint).toBe(
      parsed.configurationFingerprint,
    );

    const governedChange = validConfig();
    governedChange.otherAnnouncementsRuleset.version = "fed-other:v2";
    expect(
      parseFedConnectorConfig(governedChange).configurationFingerprint,
    ).not.toBe(parsed.configurationFingerprint);
  });

  it.each([
    [
      "duplicate scope",
      "DUPLICATE_SCOPE",
      (input: ReturnType<typeof validConfig>) =>
        input.scopes.push(firstScope(input)),
    ],
    [
      "missing required scope",
      "MISSING_REQUIRED_SCOPE",
      (input: ReturnType<typeof validConfig>) => {
        input.scopes = input.scopes.filter(
          (scope) => scope.scopeKey !== "press_monetary",
        );
      },
    ],
    [
      "disabled required scope",
      "DISABLED_REQUIRED_SCOPE",
      (input: ReturnType<typeof validConfig>) => {
        input.scopes[0] = { ...firstScope(input), enabled: false };
      },
    ],
    [
      "unsupported host",
      "UNAPPROVED_SCOPE_ENDPOINT",
      (input: ReturnType<typeof validConfig>) => {
        input.scopes[0] = {
          ...firstScope(input),
          endpoint: "https://example.com/feed.xml",
        };
      },
    ],
    [
      "non-HTTPS endpoint",
      "UNAPPROVED_SCOPE_ENDPOINT",
      (input: ReturnType<typeof validConfig>) => {
        input.scopes[0] = {
          ...firstScope(input),
          endpoint: "http://www.federalreserve.gov/feeds/press_monetary.xml",
        };
      },
    ],
  ] as const)("rejects %s", (_label, code, mutate) => {
    const input = validConfig();
    mutate(input);
    expectConfigurationCode(input, code);
  });

  it("allows the optional Other Announcements scope to be disabled", () => {
    const input = validConfig();
    const index = input.scopes.findIndex(
      ({ scopeKey }) => scopeKey === "press_other",
    );
    const scope = input.scopes[index];
    if (scope === undefined) {
      throw new Error("Fixture must contain Other Announcements scope");
    }
    input.scopes[index] = { ...scope, enabled: false };

    expect(
      parseFedConnectorConfig(input).scopes.find(
        ({ scopeKey }) => scopeKey === "press_other",
      )?.enabled,
    ).toBe(false);
  });

  it("requires a governed nonempty ruleset when Other Announcements is enabled", () => {
    const input = validConfig();
    input.otherAnnouncementsRuleset.rules = [];
    expectConfigurationCode(input, "EMPTY_OTHER_RULESET");
  });

  it.each([
    ["governanceStatus", "pending", "UNAPPROVED_GOVERNANCE"],
    ["sourceGovernanceReference", "", "MISSING_GOVERNANCE_REFERENCE"],
    ["rightsPolicySnapshotId", "", "MISSING_RIGHTS_REFERENCE"],
    ["identityPolicyVersion", "", "MISSING_IDENTITY_POLICY"],
    ["publicationEvidencePolicyVersion", "", "MISSING_PUBLICATION_POLICY"],
  ] as const)("rejects invalid %s", (field, value, code) => {
    const input = validConfig();
    input[field] = value;
    expectConfigurationCode(input, code);
  });

  it.each([
    "",
    "Mozilla/5.0",
    "US Market News",
    "US Market News <ops@example.com>",
    "US Market News <ops@market.test>",
    "US Market News <fed-ops@usmarketnews.com>\nInjected: yes",
  ])("rejects an unsafe identifying User-Agent %j", (userAgent) => {
    const input = validConfig();
    input.userAgent = userAgent;
    expectConfigurationCode(input, "INVALID_USER_AGENT");
  });

  it.each([
    ["pollTargetIntervalSeconds", 0, "INVALID_POLL_TARGET"],
    ["bootstrapLookbackDays", 0, "INVALID_BOOTSTRAP_LOOKBACK"],
    ["requestRatePerSecond", 0, "INVALID_REQUEST_RATE"],
    ["burstCapacity", 0, "INVALID_BURST_CAPACITY"],
    ["requestTimeoutMs", 0, "INVALID_REQUEST_TIMEOUT"],
    ["maximumAttempts", 4.5, "INVALID_MAXIMUM_ATTEMPTS"],
    ["backoffBaseMs", 0, "INVALID_BACKOFF_BASE"],
    ["backoffCapMs", 500, "INVALID_BACKOFF_CAP"],
  ] as const)("rejects unsafe %s=%s", (field, value, code) => {
    const input = validConfig();
    input[field] = value;
    expectConfigurationCode(input, code);
  });

  it.each(["", ":memory:", "relative/fed.sqlite"])(
    "rejects unsafe SQLite path %j",
    (sqlitePath) => {
      const input = validConfig();
      input.sqlitePath = sqlitePath;
      expectConfigurationCode(input, "INVALID_SQLITE_PATH");
    },
  );

  it("requires explicit bounded historical backfill without changing normal discovery semantics", () => {
    const input = validConfig();
    input.historicalBackfill = {
      enabled: true,
      years: [2024, 2023],
      publicationStart: "2023-01-01",
      publicationEnd: "2024-12-31",
    };
    const parsed = parseFedConnectorConfig(input);

    expect(parsed.calendarDiscoveryMode).toBe("current_and_previous_year");
    expect(parsed.calendarBoundsSemantics).toBe("discovery_only");
    expect(parsed.bootstrapEligibilityBasis).toBe(
      "artifact_publication_evidence_only",
    );
    expect(parsed.historicalBackfill?.years).toEqual([2023, 2024]);
  });
});
