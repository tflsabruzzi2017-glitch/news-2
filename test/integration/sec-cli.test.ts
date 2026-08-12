import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const execute = promisify(execFile);
const node = process.execPath;
const cli = fileURLToPath(
  new URL("../../apps/worker/src/sec-edgar-cli.ts", import.meta.url),
);

async function config(enabled = true) {
  const directory = await mkdtemp(join(tmpdir(), "sec-cli-"));
  const fixture = fileURLToPath(
    new URL("../fixtures/sec-edgar/domestic-company.json", import.meta.url),
  );
  const value = {
    sourceId: "sec_edgar",
    deliveryEndpointId: "sec_submissions",
    governanceStatus: "approved",
    sourceGovernanceReference: "source-registry:sec:v1",
    rightsPolicySnapshotId: "rights:sec:v1",
    connectorVersion: "0.1.0",
    userAgent: "US Market News <ops@marketnews.co>",
    sqlitePath: join(directory, "sec.sqlite"),
    pollTargetIntervalSeconds: 60,
    bootstrapLookbackDays: 7,
    requestRatePerSecond: 2,
    burstCapacity: 1,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 10,
    backoffCapMs: 100,
    forms: ["8-K", "10-K", "10-Q"],
    watchlist: [{ cik: "320193", enabled }],
  };
  const path = join(directory, "config.json");
  await writeFile(path, JSON.stringify(value));
  return { path, fixture };
}

async function run(arguments_: string[], env: Record<string, string> = {}) {
  try {
    const result = await execute(
      node,
      ["--import", "tsx", cli, ...arguments_],
      { env: { ...process.env, ...env } },
    );
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error: unknown) {
    const failure = error as { code: number; stdout: string; stderr: string };
    return {
      code: failure.code,
      stdout: failure.stdout,
      stderr: failure.stderr,
    };
  }
}

describe("SEC EDGAR independent CLI", () => {
  it("validates configuration without opening the network", async () => {
    const { path } = await config();
    const result = await run(["validate-config", "--config", path]);
    expect(result, result.stderr).toMatchObject({ code: 0 });
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: "validate-config",
      valid: true,
    });
  });

  it("uses exactly one production pipeline for poll-once and targeted --cik", async () => {
    const { path, fixture } = await config();
    const untargeted = await run(["poll-once", "--config", path], {
      SEC_EDGAR_OFFLINE_FIXTURE: fixture,
    });
    const targeted = await run(
      ["poll-once", "--cik", "320193", "--config", path],
      { SEC_EDGAR_OFFLINE_FIXTURE: fixture },
    );
    expect(untargeted.code).toBe(0);
    expect(targeted.code).toBe(0);
    expect(
      (JSON.parse(untargeted.stdout) as { pipelineId: string }).pipelineId,
    ).toBe("sec_edgar_production_pipeline_v1");
    expect(
      (JSON.parse(targeted.stdout) as { pipelineId: string }).pipelineId,
    ).toBe("sec_edgar_production_pipeline_v1");
  });

  it("rejects targeted polling for a disabled or unconfigured CIK", async () => {
    const { path, fixture } = await config(false);
    const result = await run(
      ["poll-once", "--cik", "320193", "--config", path],
      { SEC_EDGAR_OFFLINE_FIXTURE: fixture },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("enabled configured CIK");
  });

  it("supports replay commands and redacted health output", async () => {
    const { path } = await config();
    expect(
      (await run(["replay-quarantine", "missing", "--config", path])).code,
    ).toBe(5);
    expect(
      (await run(["replay-dead-letter", "missing", "--config", path])).code,
    ).toBe(5);
    const health = await run(["health", "--config", path]);
    expect(health.code).toBe(0);
    expect(health.stdout).not.toContain("ops@marketnews.co");
    expect(health.stdout).not.toContain("sec.sqlite");
  });

  it("starts run mode and exits gracefully on SIGTERM", async () => {
    const { path, fixture } = await config();
    const child = spawn(
      node,
      ["--import", "tsx", cli, "run", "--config", path],
      {
        env: { ...process.env, SEC_EDGAR_OFFLINE_FIXTURE: fixture },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
      if (output.includes("running")) child.kill("SIGTERM");
    });
    const exit = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    expect(exit.code === 0 || exit.signal === "SIGTERM").toBe(true);
    expect(output).toContain("graceful_shutdown");
  });

  it("documents stable exit codes", async () => {
    const text = await readFile(
      new URL("../../apps/worker/src/sec-edgar-cli.ts", import.meta.url),
      "utf8",
    );
    expect(text).toContain("CONFIGURATION_FAILURE = 2");
    expect(text).toContain("PARTIAL_OUTCOME = 3");
    expect(text).toContain("CIRCUIT_OPEN = 4");
    expect(text).toContain("OPERATIONAL_FAILURE = 5");
  });
});
