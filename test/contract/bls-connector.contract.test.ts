import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { BLS_PRODUCTION_PIPELINE_ID } from "../../apps/worker/src/bls-composition.js";
import { BLS_APPROVED_SCOPES } from "../../packages/connectors/government-official/bls/src/config.js";

describe("BLS Stage B connector contracts", () => {
  it("keeps provider evidence outside the canonical contract", () => {
    const canonical = source("packages/contracts/src/source-item.ts");
    for (const forbidden of [
      "Bls",
      "USDL",
      "referencePeriod",
      "releaseEdition",
      "scheduledFor",
    ]) {
      expect(canonical).not.toContain(forbidden);
    }
  });

  it("uses exact governed scopes and keeps ordinary composition offline", () => {
    expect(BLS_APPROVED_SCOPES).toHaveLength(10);
    expect(BLS_PRODUCTION_PIPELINE_ID).toBe("bls_production_pipeline_v1");
    const composition = source("apps/worker/src/bls-composition.ts");
    expect(composition).not.toContain("BLS_LIVE_ENABLED");
    expect(composition).not.toContain("fetch(");
    expect(composition).not.toContain("node:https");
  });

  it("adds only an explicit one-shot controlled-smoke path on the same production pipeline", () => {
    const smoke = source("apps/worker/src/bls-controlled-smoke.ts");
    const cli = source("apps/worker/src/bls-cli.ts");
    expect(smoke).toContain('"bls_production_pipeline_v1"');
    expect(smoke).toContain('"https://www.bls.gov/feed/cpi.rss"');
    expect(smoke).toContain("BLS_CONTROLLED_SMOKE_MAX_ATTEMPTS = 4");
    expect(smoke).not.toMatch(/pollDue|listDue|setInterval|cron/iu);
    expect(cli).toContain('command === "controlled-smoke"');
    expect(cli).toContain("runBlsControlledSmoke");
    expect(cli).not.toContain("createBlsLiveTransport");
  });

  it("keeps BLS semantics independent and migration narrowly provider-specific", () => {
    const directory = new URL(
      "../../packages/connectors/government-official/bls/src/",
      import.meta.url,
    );
    const blsSource = readdirSync(directory)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    expect(blsSource).not.toContain("federal-reserve");
    expect(blsSource).not.toContain("bea");
    expect(blsSource).not.toContain("census");
    const migration = source(
      "packages/infrastructure/src/sqlite/migrations/0003_bls_ingestion.sql",
    );
    expect(migration).toContain("bls_discovery_receipts");
    expect(migration).not.toContain("statistical_releases");
    expect(migration).not.toContain("event_cluster");
    expect(migration).not.toContain("ticker");
  });
});

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}
