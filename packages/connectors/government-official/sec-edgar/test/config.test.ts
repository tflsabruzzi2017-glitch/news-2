import { describe, expect, it } from "vitest";

import {
  parseSecConnectorConfig,
  SecConfigurationError,
  type RawSecConnectorConfig,
} from "../src/config.js";

type Mutable<T> = {
  -readonly [Property in keyof T]: T[Property] extends readonly (infer Item)[]
    ? Item[]
    : T[Property];
};

function validConfig(): Mutable<RawSecConnectorConfig> {
  return {
    sourceId: "sec_edgar",
    deliveryEndpointId: "sec_submissions",
    governanceStatus: "approved",
    sourceGovernanceReference: "source-registry:sec-edgar:v1",
    rightsPolicySnapshotId: "rights:sec-fair-access:v1",
    connectorVersion: "0.1.0",
    userAgent: "US Market News <sec-ops@usmarketnews.com>",
    sqlitePath: "/var/lib/us-market-news/sec.sqlite",
    pollTargetIntervalSeconds: 60,
    bootstrapLookbackDays: 7,
    requestRatePerSecond: 2,
    burstCapacity: 1,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1_000,
    backoffCapMs: 30_000,
    forms: [" 8-k ", "10-K", "8-K", "sc 13d/a"],
    watchlist: [
      { cik: "320193", enabled: true, displayNameHint: "Apple" },
      {
        cik: "1652044",
        enabled: false,
        pollTargetIntervalSeconds: 120,
        bootstrapSince: "2026-08-01",
      },
    ],
  };
}

function expectConfigurationCode(
  input: ReturnType<typeof validConfig>,
  code: string,
): void {
  try {
    parseSecConnectorConfig(input);
    throw new Error("Expected configuration validation to fail");
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(SecConfigurationError);
    expect((error as SecConfigurationError).issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code })]),
    );
  }
}

describe("SEC connector configuration", () => {
  it("reports machine-readable issues for structurally malformed input", () => {
    try {
      parseSecConnectorConfig({ forms: "8-K", watchlist: null });
      throw new Error("Expected configuration validation to fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(SecConfigurationError);
      expect((error as SecConfigurationError).issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "INVALID_CONFIG_SHAPE" }),
        ]),
      );
    }
  });

  it("normalizes CIKs and exact forms and emits stable fingerprints", () => {
    const parsed = parseSecConnectorConfig(validConfig());

    expect(parsed.watchlist).toEqual([
      {
        cik: "0000320193",
        enabled: true,
        displayNameHint: "Apple",
        pollTargetIntervalSeconds: null,
        bootstrapSince: null,
        notes: null,
      },
      {
        cik: "0001652044",
        enabled: false,
        displayNameHint: null,
        pollTargetIntervalSeconds: 120,
        bootstrapSince: "2026-08-01",
        notes: null,
      },
    ]);
    expect(parsed.forms).toEqual(["8-K", "10-K", "SC 13D/A"]);
    expect(parsed.pollTargetIntervalSeconds).toBe(60);
    expect(parsed.schedulingSemantics).toBe("target_not_guaranteed");
    expect(parsed.allowlistFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(parsed.configurationFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);

    const reordered = validConfig();
    reordered.forms = ["SC 13D/A", "10-k", "8-k"];
    expect(parseSecConnectorConfig(reordered).allowlistFingerprint).toBe(
      parsed.allowlistFingerprint,
    );

    const reorderedKeys = Object.fromEntries(
      Object.entries(validConfig()).reverse(),
    ) as unknown as RawSecConnectorConfig;
    expect(
      parseSecConnectorConfig(reorderedKeys).configurationFingerprint,
    ).toBe(parsed.configurationFingerprint);
  });

  it.each(["", "abc", "00000000000", "12-34", "-1"])(
    "rejects invalid CIK %j",
    (cik) => {
      const input = validConfig();
      input.watchlist[0] = { cik, enabled: true };
      expectConfigurationCode(input, "INVALID_CIK");
    },
  );

  it("rejects duplicate normalized CIKs including disabled entries", () => {
    const input = validConfig();
    input.watchlist.push({ cik: "0000320193", enabled: false });

    expectConfigurationCode(input, "DUPLICATE_CIK");
  });

  it.each(["2026-02-30", "yesterday", "2026-08-01T12:00:00"])(
    "rejects invalid bootstrap override %j",
    (bootstrapSince) => {
      const input = validConfig();
      input.watchlist[0] = { cik: "320193", enabled: true, bootstrapSince };
      expectConfigurationCode(input, "INVALID_BOOTSTRAP_SINCE");
    },
  );

  it("rejects an empty exact-form allowlist", () => {
    const input = validConfig();
    input.forms = [];
    expectConfigurationCode(input, "EMPTY_FORM_ALLOWLIST");
  });

  it.each(["", "   ", "8-K\nX", "../8-K", "8_K"])(
    "rejects unsafe form value %j",
    (form) => {
      const input = validConfig();
      input.forms = [form];
      expectConfigurationCode(input, "INVALID_FORM");
    },
  );

  it.each([
    "",
    "Mozilla/5.0",
    "US Market News",
    "US Market News <ops@example.com>",
    "US Market News <ops@localhost>",
    "US Market News <ops@market.test>",
    "US Market News <ops@market.test>\nInjected: yes",
  ])("rejects missing, placeholder, or unsafe User-Agent %j", (userAgent) => {
    const input = validConfig();
    input.userAgent = userAgent;
    expectConfigurationCode(input, "INVALID_USER_AGENT");
  });

  it.each([
    ["pollTargetIntervalSeconds", 0, "INVALID_POLL_TARGET"],
    ["bootstrapLookbackDays", 0, "INVALID_BOOTSTRAP_LOOKBACK"],
    ["requestRatePerSecond", 0, "INVALID_REQUEST_RATE"],
    ["requestRatePerSecond", 10.1, "INVALID_REQUEST_RATE"],
    ["burstCapacity", 0, "INVALID_BURST_CAPACITY"],
    ["requestTimeoutMs", 0, "INVALID_REQUEST_TIMEOUT"],
    ["maximumAttempts", 0, "INVALID_MAXIMUM_ATTEMPTS"],
    ["maximumAttempts", 4.5, "INVALID_MAXIMUM_ATTEMPTS"],
    ["backoffBaseMs", 0, "INVALID_BACKOFF_BASE"],
    ["backoffCapMs", 500, "INVALID_BACKOFF_CAP"],
  ] as const)("rejects unsafe %s=%s", (field, value, code) => {
    const input = validConfig();
    input[field] = value;
    expectConfigurationCode(input, code);
  });

  it.each(["", ":memory:", "relative/sec.sqlite"])(
    "rejects unsafe SQLite path %j",
    (sqlitePath) => {
      const input = validConfig();
      input.sqlitePath = sqlitePath;
      expectConfigurationCode(input, "INVALID_SQLITE_PATH");
    },
  );

  it.each([
    ["governanceStatus", "pending", "UNAPPROVED_GOVERNANCE"],
    ["sourceGovernanceReference", "", "MISSING_GOVERNANCE_REFERENCE"],
    ["rightsPolicySnapshotId", "", "MISSING_RIGHTS_REFERENCE"],
  ] as const)("rejects invalid %s", (field, value, code) => {
    const input = validConfig();
    input[field] = value;
    expectConfigurationCode(input, code);
  });
});
