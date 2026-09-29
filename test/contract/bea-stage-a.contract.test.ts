import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  BEA_STAGE_A_SCOPE,
  BEA_V1_ALLOWLIST,
} from "../../packages/connectors/government-official/bea/src/index.js";

describe("BEA Stage A provider-neutral boundary contracts", () => {
  it("keeps BEA/provider evidence outside canonical contracts", () => {
    const canonical = source("packages/contracts/src/source-item.ts");
    for (const forbidden of [
      "Bea",
      "BEA",
      "censusReleaseNumber",
      "referencePeriodSet",
      "jointReleaseOwnerV1",
      "releaseEdition",
    ]) {
      expect(canonical).not.toContain(forbidden);
    }
  });

  it("uses the exact six-family V1 allowlist", () => {
    expect(BEA_V1_ALLOWLIST).toHaveLength(6);
    expect(BEA_V1_ALLOWLIST).toEqual([
      "gdp_advance",
      "gdp_second",
      "gdp_third",
      "personal_income_outlays",
      "international_trade_monthly",
      "international_trade_annual_revision",
    ]);
  });

  it("contains no transport, persistence, scheduler, orchestration, CLI, or migration code", () => {
    const directory = new URL(
      "../../packages/connectors/government-official/bea/src/",
      import.meta.url,
    );
    const names = readdirSync(directory);
    expect(names).not.toEqual(
      expect.arrayContaining([
        "client.ts",
        "scheduler.ts",
        "poller.ts",
        "repository.ts",
        "persistence.ts",
        "replay.ts",
      ]),
    );
    const implementation = names
      .filter((name) => name.endsWith(".ts"))
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    expect(implementation).not.toMatch(/\bfetch\s*\(/u);
    expect(implementation).not.toContain("HttpTransport");
    expect(implementation).not.toContain("node:https");
    expect(BEA_STAGE_A_SCOPE.liveAccess).toBe(false);
  });

  it("does not import BLS, Fed, SEC, Census, or generic statistical semantics", () => {
    const implementation = connectorSource();
    expect(implementation).not.toContain("/bls/");
    expect(implementation).not.toContain("federal-reserve");
    expect(implementation).not.toContain("sec-edgar");
    expect(implementation).not.toContain("/census/");
    expect(implementation).not.toContain("StatisticalIdentity");
    expect(implementation).not.toContain("StatisticalRevision");
  });

  it("does not expose analysis, scoring, sentiment, predictions, or advice", () => {
    const implementation = connectorSource();
    for (const forbidden of [
      "sentimentScore",
      "materialityScore",
      "importanceScore",
      "investmentAdvice",
      "pricePrediction",
      "tickerImpact",
    ]) {
      expect(implementation).not.toContain(forbidden);
    }
  });
});

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

function connectorSource(): string {
  const directory = new URL(
    "../../packages/connectors/government-official/bea/src/",
    import.meta.url,
  );
  return readdirSync(directory)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => readFileSync(new URL(name, directory), "utf8"))
    .join("\n");
}
