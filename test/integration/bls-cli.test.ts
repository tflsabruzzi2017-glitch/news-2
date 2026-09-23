import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { afterEach, describe, expect, it } from "vitest";

import { BLS_APPROVED_SCOPES } from "../../packages/connectors/government-official/bls/src/config.js";
import { BLS_PRODUCTION_PIPELINE_ID } from "../../apps/worker/src/bls-composition.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("independent BLS CLI", () => {
  it("validates config offline and redacts health output", () => {
    expect(BLS_PRODUCTION_PIPELINE_ID).toBe("bls_production_pipeline_v1");
    const root = mkdtempSync(join(tmpdir(), "bls-cli-"));
    roots.push(root);
    const configPath = join(root, "config.json");
    const databasePath = join(root, "bls.sqlite");
    writeFileSync(configPath, JSON.stringify(config(databasePath)));
    const validate = run(["validate-config", "--config", configPath]);
    expect(validate.status).toBe(0);
    expect(JSON.parse(validate.stdout)).toMatchObject({
      command: "validate-config",
      valid: true,
      sourceId: "bls",
    });
    const health = run(["health", "--config", configPath]);
    expect(health.status).toBe(0);
    expect(health.stdout).not.toContain("ops@example.com");
    expect(health.stdout).not.toContain(databasePath);
    expect(JSON.parse(health.stdout)).toMatchObject({
      sourceId: "bls",
      circuitAllowed: true,
    });
  });

  it("keeps the explicit controlled-smoke command fail-closed without exact live opt-in", () => {
    const root = mkdtempSync(join(tmpdir(), "bls-cli-smoke-"));
    roots.push(root);
    const configPath = join(root, "config.json");
    const databasePath = join(root, "normal.sqlite");
    writeFileSync(configPath, JSON.stringify(config(databasePath)));

    const smoke = run(["controlled-smoke", "--config", configPath]);

    expect(smoke.status).toBe(5);
    expect(smoke.stderr).toContain("exact explicit opt-in");
    expect(smoke.stdout).toBe("");
    expect(() => readFileSync(databasePath)).toThrow();
  });
});

function run(arguments_: readonly string[]) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "apps/worker/src/bls-cli.ts", ...arguments_],
    {
      cwd: new URL("../../", import.meta.url),
      encoding: "utf8",
      env: {
        ...process.env,
        SEC_EDGAR_LIVE_ENABLED: "",
        FEDERAL_RESERVE_LIVE_ENABLED: "",
        BLS_LIVE_ENABLED: "",
      },
    },
  );
}
function config(sqlitePath: string) {
  return {
    sourceId: "bls",
    deliveryEndpointId: "bls_official",
    governanceStatus: "approved",
    sourceGovernanceReference: "NEWS_SOURCES.md#bls",
    rightsPolicySnapshotId: "bls-public-domain-v1",
    connectorVersion: "bls-stage-b-v1",
    userAgent: "US Market News ops@example.com",
    sqlitePath,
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
    scopes: BLS_APPROVED_SCOPES,
  };
}
