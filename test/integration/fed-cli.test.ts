import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import {
  composeFederalReserve,
  loadFederalReserveConfig,
} from "../../apps/worker/src/federal-reserve-composition.js";
import { openSqliteDatabase } from "../../packages/infrastructure/src/sqlite/database.js";
import { SqliteFedSchedulerStore } from "../../packages/infrastructure/src/sqlite/fed-scheduler-store.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";

const execute = promisify(execFile);
const node = process.execPath;
const cli = fileURLToPath(
  new URL("../../apps/worker/src/federal-reserve-cli.ts", import.meta.url),
);

async function setup(options: { pressOtherEnabled?: boolean } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "fed-cli-"));
  const databasePath = join(directory, "fed.sqlite");
  const scopes = [
    [
      "press_monetary",
      "https://www.federalreserve.gov/feeds/press_monetary.xml",
    ],
    ["press_bcreg", "https://www.federalreserve.gov/feeds/press_bcreg.xml"],
    ["press_other", "https://www.federalreserve.gov/feeds/press_other.xml"],
    ["speeches", "https://www.federalreserve.gov/feeds/speeches.xml"],
    ["testimony", "https://www.federalreserve.gov/feeds/testimony.xml"],
    [
      "fomc_calendar",
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    ],
  ] as const;
  const value = {
    sourceId: "federal_reserve_board",
    deliveryEndpointId: "federal_reserve_official_sources",
    governanceStatus: "approved",
    sourceGovernanceReference: "source-registry:federal-reserve:v1",
    rightsPolicySnapshotId: "rights:federal-reserve:v1",
    identityPolicyVersion: "fed-identity:v1",
    publicationEvidencePolicyVersion: "fed-publication-time:v1",
    connectorVersion: "0.1.0",
    userAgent: "US Market News <fed-ops@marketnews.co>",
    sqlitePath: databasePath,
    pollTargetIntervalSeconds: 60,
    bootstrapLookbackDays: 3_650,
    requestRatePerSecond: 10,
    burstCapacity: 1,
    requestTimeoutMs: 20_000,
    maximumAttempts: 4,
    backoffBaseMs: 1,
    backoffCapMs: 2,
    calendarDiscoveryMode: "current_and_previous_year",
    historicalBackfill: null,
    scopes: scopes.map(([scopeKey, endpoint]) => ({
      scopeKey,
      endpoint,
      enabled:
        scopeKey !== "press_other" || options.pressOtherEnabled !== false,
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
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify(value));
  const responses = Object.fromEntries(
    scopes.map(([scopeKey, endpoint]) => [
      endpoint,
      scopeKey === "fomc_calendar"
        ? {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
            body: "<h4>2026 FOMC Meetings</h4><div><span>January</span><span>27-28</span></div>",
          }
        : {
            status: 200,
            headers: { "content-type": "application/rss+xml" },
            body: "<rss><channel><title>Federal Reserve</title></channel></rss>",
          },
    ]),
  );
  const fixturePath = join(directory, "responses.json");
  await writeFile(fixturePath, JSON.stringify({ responses }));
  return {
    configPath,
    configValue: value,
    databasePath,
    directory,
    fixturePath,
    responses,
  };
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

describe("Federal Reserve independent CLI", () => {
  it("validates configuration without constructing network access", async () => {
    const { configPath } = await setup();
    const result = await run(["validate-config", "--config", configPath]);
    expect(result, result.stderr).toMatchObject({ code: 0 });
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: "validate-config",
      valid: true,
      sourceId: "federal_reserve_board",
    });
  });

  it("uses the same production pipeline for targeted and untargeted polling", async () => {
    const untargetedSetup = await setup();
    const targetedSetup = await setup();
    const untargeted = await run(
      ["poll-once", "--config", untargetedSetup.configPath],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: untargetedSetup.fixturePath },
    );
    const targeted = await run(
      [
        "poll-once",
        "--scope",
        "press_monetary",
        "--config",
        targetedSetup.configPath,
      ],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: targetedSetup.fixturePath },
    );
    expect(untargeted, untargeted.stderr).toMatchObject({ code: 0 });
    expect(targeted, targeted.stderr).toMatchObject({ code: 0 });
    expect(JSON.parse(untargeted.stdout)).toMatchObject({
      pipelineId: "federal_reserve_production_pipeline_v1",
    });
    expect(JSON.parse(targeted.stdout)).toMatchObject({
      pipelineId: "federal_reserve_production_pipeline_v1",
    });
  });

  it("requires targeted scope polling to reference an enabled configured scope", async () => {
    const { configPath, fixturePath } = await setup({
      pressOtherEnabled: false,
    });
    const result = await run(
      ["poll-once", "--scope", "press_other", "--config", configPath],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: fixturePath },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("enabled configured scope");
  });

  it("supports every replay command and emits redacted health", async () => {
    const { configPath, databasePath } = await setup();
    expect(
      (await run(["replay-filtered", "missing", "--config", configPath])).code,
    ).toBe(5);
    expect(
      (await run(["replay-quarantine", "missing", "--config", configPath]))
        .code,
    ).toBe(5);
    expect(
      (await run(["replay-dead-letter", "missing", "--config", configPath]))
        .code,
    ).toBe(5);
    const health = await run(["health", "--config", configPath]);
    expect(health.code).toBe(0);
    expect(health.stdout).not.toContain("fed-ops@marketnews.co");
    expect(health.stdout).not.toContain(databasePath);
  });

  it("starts run mode and exits gracefully on SIGTERM", async () => {
    const { configPath, fixturePath } = await setup();
    const child = spawn(
      node,
      ["--import", "tsx", cli, "run", "--config", configPath],
      {
        env: {
          ...process.env,
          FEDERAL_RESERVE_OFFLINE_FIXTURE: fixturePath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
      if (output.includes('"state":"running"')) child.kill("SIGTERM");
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

  it("maps partial, circuit-open, and operational outcomes to exit codes", async () => {
    const partial = await setup();
    partial.responses[
      "https://www.federalreserve.gov/feeds/press_monetary.xml"
    ] = {
      status: 200,
      headers: { "content-type": "application/rss+xml" },
      body: "<rss><broken/></rss>",
    };
    await writeFile(
      partial.fixturePath,
      JSON.stringify({ responses: partial.responses }),
    );
    expect(
      (
        await run(
          [
            "poll-once",
            "--scope",
            "press_monetary",
            "--config",
            partial.configPath,
          ],
          { FEDERAL_RESERVE_OFFLINE_FIXTURE: partial.fixturePath },
        )
      ).code,
    ).toBe(3);

    const circuit = await setup();
    const circuitDatabase = openSqliteDatabase(circuit.databasePath);
    migrateDatabase(circuitDatabase);
    new SqliteFedSchedulerStore(circuitDatabase, {
      now: () => "2026-08-25T00:00:00.000Z",
    }).openCircuit(
      "federal_reserve_board",
      "fed_http_403_access_policy",
      "2026-08-25T00:00:00.000Z",
    );
    circuitDatabase.close();
    expect(
      (
        await run(
          [
            "poll-once",
            "--scope",
            "press_monetary",
            "--config",
            circuit.configPath,
          ],
          { FEDERAL_RESERVE_OFFLINE_FIXTURE: circuit.fixturePath },
        )
      ).code,
    ).toBe(4);

    const operational = await setup();
    operational.responses[
      "https://www.federalreserve.gov/feeds/press_monetary.xml"
    ] = {
      status: 503,
      headers: { "content-type": "text/plain" },
      body: "",
    };
    await writeFile(
      operational.fixturePath,
      JSON.stringify({ responses: operational.responses }),
    );
    expect(
      (
        await run(
          [
            "poll-once",
            "--scope",
            "press_monetary",
            "--config",
            operational.configPath,
          ],
          { FEDERAL_RESERVE_OFFLINE_FIXTURE: operational.fixturePath },
        )
      ).code,
    ).toBe(5);
  });

  it("releases leases held by its worker when the composition root closes", async () => {
    const { configPath, databasePath, fixturePath } = await setup();
    const previous = process.env.FEDERAL_RESERVE_OFFLINE_FIXTURE;
    process.env.FEDERAL_RESERVE_OFFLINE_FIXTURE = fixturePath;
    try {
      const root = await composeFederalReserve(
        await loadFederalReserveConfig(configPath),
      );
      const now = new Date().toISOString();
      expect(
        root.schedulerStore.acquireLease({
          sourceId: root.config.sourceId,
          scopeKey: "press_monetary",
          workerId: root.workerId,
          now,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toBe(true);
      root.close();
      const database = openSqliteDatabase(databasePath);
      expect(
        database.get<{ readonly lease_owner: string | null }>(
          `SELECT lease_owner FROM fed_endpoint_health
           WHERE source_id = ? AND scope_key = ?`,
          ["federal_reserve_board", "press_monetary"],
        ),
      ).toEqual({ lease_owner: null });
      database.close();
    } finally {
      if (previous === undefined) {
        delete process.env.FEDERAL_RESERVE_OFFLINE_FIXTURE;
      } else {
        process.env.FEDERAL_RESERVE_OFFLINE_FIXTURE = previous;
      }
    }
  });

  it("replays filtered items through changed governance idempotently", async () => {
    const setupValue = await setup();
    setupValue.responses[
      "https://www.federalreserve.gov/feeds/press_other.xml"
    ] = rssResponse(
      fedItem({
        id: "other20260825a",
        category: "Other Announcements",
        publication: "Tue, 25 Aug 2026 12:00:00 GMT",
      }),
    );
    await writeFile(
      setupValue.fixturePath,
      JSON.stringify({ responses: setupValue.responses }),
    );
    const first = await run(
      [
        "poll-once",
        "--scope",
        "press_other",
        "--config",
        setupValue.configPath,
      ],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: setupValue.fixturePath },
    );
    expect(first.code).toBe(3);
    const database = openSqliteDatabase(setupValue.databasePath);
    const retained = database.get<{
      readonly filter_decision_id: string;
      readonly first_observed_at: string;
    }>(
      "SELECT filter_decision_id, first_observed_at FROM fed_filter_decisions",
    );
    database.close();
    expect(retained).toBeDefined();
    setupValue.configValue.otherAnnouncementsRuleset.rules = [
      {
        ruleId: "approved-other-category",
        evidenceType: "official_category",
        value: "Other Announcements",
      },
    ];
    await writeFile(
      setupValue.configPath,
      JSON.stringify(setupValue.configValue),
    );
    const replay = await run(
      [
        "replay-filtered",
        retained?.filter_decision_id ?? "missing",
        "--config",
        setupValue.configPath,
      ],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: setupValue.fixturePath },
    );
    expect(replay, replay.stderr).toMatchObject({ code: 0 });
    expect(JSON.parse(replay.stdout)).toMatchObject({ result: "resolved" });
    const repeated = await run(
      [
        "replay-filtered",
        retained?.filter_decision_id ?? "missing",
        "--config",
        setupValue.configPath,
      ],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: setupValue.fixturePath },
    );
    expect(JSON.parse(repeated.stdout)).toMatchObject({
      result: "already_resolved",
    });
    const verified = openSqliteDatabase(setupValue.databasePath);
    expect(tableCount(verified, "source_items")).toBe(1);
    expect(tableCount(verified, "source_item_versions")).toBe(1);
    expect(
      verified.get<{
        readonly receipt_seen: string;
        readonly item_seen: string;
      }>(
        `SELECT receipt.first_observed_at AS receipt_seen,
                item.first_seen_at AS item_seen
         FROM fed_discovery_receipts AS receipt
         JOIN fed_artifact_ledger AS ledger
           ON ledger.source_id = receipt.source_id
          AND ledger.artifact_external_key = receipt.artifact_external_key
         JOIN source_items AS item ON item.source_item_id = ledger.source_item_id`,
      ),
    ).toEqual({
      receipt_seen: retained?.first_observed_at,
      item_seen: retained?.first_observed_at,
    });
    verified.close();
  });

  it("replays quarantine and dead-letter jobs through the production poller", async () => {
    const quarantineSetup = await setup();
    quarantineSetup.responses[
      "https://www.federalreserve.gov/feeds/press_monetary.xml"
    ] = rssResponse(
      fedItem({
        id: "monetary20260825a",
        category: "Monetary Policy",
        publication: null,
      }),
    );
    await writeFile(
      quarantineSetup.fixturePath,
      JSON.stringify({ responses: quarantineSetup.responses }),
    );
    expect(
      (
        await run(
          [
            "poll-once",
            "--scope",
            "press_monetary",
            "--config",
            quarantineSetup.configPath,
          ],
          { FEDERAL_RESERVE_OFFLINE_FIXTURE: quarantineSetup.fixturePath },
        )
      ).code,
    ).toBe(3);
    const quarantineDatabase = openSqliteDatabase(quarantineSetup.databasePath);
    const quarantineId = quarantineDatabase.get<{
      readonly quarantine_record_id: string;
    }>(
      "SELECT quarantine_record_id FROM quarantine_records",
    )?.quarantine_record_id;
    quarantineDatabase.close();
    const stillMissing = await run(
      [
        "replay-quarantine",
        quarantineId ?? "missing",
        "--config",
        quarantineSetup.configPath,
      ],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: quarantineSetup.fixturePath },
    );
    expect(stillMissing.code).toBe(3);
    expect(JSON.parse(stillMissing.stdout)).toMatchObject({
      result: "blocked",
    });
    quarantineSetup.responses[
      "https://www.federalreserve.gov/feeds/press_monetary.xml"
    ] = rssResponse(
      fedItem({
        id: "monetary20260825a",
        category: "Monetary Policy",
        publication: "Tue, 25 Aug 2026 12:00:00 GMT",
      }),
    );
    await writeFile(
      quarantineSetup.fixturePath,
      JSON.stringify({ responses: quarantineSetup.responses }),
    );
    const quarantineReplay = await run(
      [
        "replay-quarantine",
        quarantineId ?? "missing",
        "--config",
        quarantineSetup.configPath,
      ],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: quarantineSetup.fixturePath },
    );
    expect(quarantineReplay, quarantineReplay.stderr).toMatchObject({
      code: 0,
    });
    expect(JSON.parse(quarantineReplay.stdout)).toMatchObject({
      result: "resolved",
    });

    const deadLetterSetup = await setup();
    deadLetterSetup.responses[
      "https://www.federalreserve.gov/feeds/press_monetary.xml"
    ] = {
      status: 503,
      headers: { "content-type": "text/plain" },
      body: "",
    };
    await writeFile(
      deadLetterSetup.fixturePath,
      JSON.stringify({ responses: deadLetterSetup.responses }),
    );
    expect(
      (
        await run(
          [
            "poll-once",
            "--scope",
            "press_monetary",
            "--config",
            deadLetterSetup.configPath,
          ],
          { FEDERAL_RESERVE_OFFLINE_FIXTURE: deadLetterSetup.fixturePath },
        )
      ).code,
    ).toBe(5);
    const deadLetterDatabase = openSqliteDatabase(deadLetterSetup.databasePath);
    const jobId = deadLetterDatabase.get<{
      readonly dead_letter_job_id: string;
    }>("SELECT dead_letter_job_id FROM dead_letter_jobs")?.dead_letter_job_id;
    deadLetterDatabase.close();
    deadLetterSetup.responses[
      "https://www.federalreserve.gov/feeds/press_monetary.xml"
    ] = rssResponse("");
    await writeFile(
      deadLetterSetup.fixturePath,
      JSON.stringify({ responses: deadLetterSetup.responses }),
    );
    const deadLetterReplay = await run(
      [
        "replay-dead-letter",
        jobId ?? "missing",
        "--config",
        deadLetterSetup.configPath,
      ],
      { FEDERAL_RESERVE_OFFLINE_FIXTURE: deadLetterSetup.fixturePath },
    );
    expect(deadLetterReplay, deadLetterReplay.stderr).toMatchObject({
      code: 0,
    });
    expect(JSON.parse(deadLetterReplay.stdout)).toMatchObject({
      result: "resolved",
    });
  });

  it("documents the approved stable exit codes", async () => {
    const text = await readFile(
      new URL("../../apps/worker/src/federal-reserve-cli.ts", import.meta.url),
      "utf8",
    );
    expect(text).toContain("CONFIGURATION_FAILURE = 2");
    expect(text).toContain("PARTIAL_OUTCOME = 3");
    expect(text).toContain("CIRCUIT_OPEN = 4");
    expect(text).toContain("OPERATIONAL_FAILURE = 5");
  });
});

function fedItem(input: {
  id: string;
  category: string;
  publication: string | null;
}): string {
  return `<item><title>${input.id}</title><link>https://www.federalreserve.gov/newsevents/pressreleases/${input.id}.htm</link><guid isPermaLink="false">FRB:press:${input.id}</guid><category>${input.category}</category>${input.publication === null ? "" : `<pubDate>${input.publication}</pubDate>`}</item>`;
}

function rssResponse(items: string) {
  return {
    status: 200,
    headers: { "content-type": "application/rss+xml" },
    body: `<?xml version="1.0"?><rss><channel><title>Federal Reserve</title><language>en-us</language>${items}</channel></rss>`,
  };
}

function tableCount(
  database: ReturnType<typeof openSqliteDatabase>,
  table: string,
): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}
