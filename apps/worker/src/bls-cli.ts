import { readFile } from "node:fs/promises";

import {
  composeBls,
  loadBlsConfig,
  BLS_PRODUCTION_PIPELINE_ID,
} from "./bls-composition.js";
import { runBlsControlledSmoke } from "./bls-controlled-smoke.js";

enum ExitCode {
  SUCCESS = 0,
  CONFIGURATION_FAILURE = 2,
  PARTIAL_OUTCOME = 3,
  ACCESS_BLOCKED = 4,
  OPERATIONAL_FAILURE = 5,
}

async function main(): Promise<number> {
  const arguments_ = process.argv.slice(2);
  const command = arguments_[0];
  const configPath = valueAfter(arguments_, "--config");
  if (command === undefined || configPath === null)
    return fail(
      "Usage: bls <command> --config <path>",
      ExitCode.CONFIGURATION_FAILURE,
    );
  let config;
  try {
    config = await loadBlsConfig(configPath);
  } catch (error: unknown) {
    return fail(String(error), ExitCode.CONFIGURATION_FAILURE);
  }
  if (command === "validate-config") {
    output({ command, valid: true, sourceId: config.sourceId });
    return ExitCode.SUCCESS;
  }
  if (command === "controlled-smoke") {
    const rawConfig = JSON.parse(await readFile(configPath, "utf8")) as unknown;
    const report = await runBlsControlledSmoke(rawConfig, process.env);
    output({ command, pipelineId: BLS_PRODUCTION_PIPELINE_ID, report });
    return report.decision === "pass"
      ? ExitCode.SUCCESS
      : report.decision === "blocked_access_control" ||
          report.decision === "blocked_rate_limit"
        ? ExitCode.ACCESS_BLOCKED
        : ExitCode.OPERATIONAL_FAILURE;
  }
  const root = composeBls(config);
  try {
    if (command === "health") {
      output({ command, ...root.health() });
      return ExitCode.SUCCESS;
    }
    if (command === "poll-once") {
      const requested = valueAfter(arguments_, "--scope");
      const scope =
        requested === null
          ? null
          : (config.scopes.find(
              (value) => value.scopeKey === requested && value.enabled,
            )?.scopeKey ?? null);
      if (requested !== null && scope === null)
        return fail(
          "Targeted polling requires an enabled configured BLS scope",
          ExitCode.CONFIGURATION_FAILURE,
        );
      const targets =
        scope === null
          ? config.scopes
              .filter(({ enabled }) => enabled)
              .map(({ scopeKey }) => scopeKey)
          : [scope];
      const results = [];
      for (const scopeKey of targets)
        results.push({ scopeKey, result: await root.pollScope(scopeKey) });
      output({ command, pipelineId: BLS_PRODUCTION_PIPELINE_ID, results });
      return exitForPoll(results.map(({ result }) => result));
    }
    if (command === "replay-quarantine" || command === "replay-dead-letter") {
      const id = arguments_[1];
      if (id === undefined || id.startsWith("--"))
        return fail(
          "Replay target is required",
          ExitCode.CONFIGURATION_FAILURE,
        );
      const result =
        command === "replay-quarantine"
          ? await root.replayQuarantine(id)
          : await root.replayDeadLetter(id);
      output({ command, target: id, result });
      return result === "resolved" || result === "already_resolved"
        ? ExitCode.SUCCESS
        : result === "blocked" || result === "in_progress"
          ? ExitCode.PARTIAL_OUTCOME
          : ExitCode.OPERATIONAL_FAILURE;
    }
    if (command === "run") {
      await runUntilSignal(root);
      return ExitCode.SUCCESS;
    }
    return fail(`Unknown command: ${command}`, ExitCode.CONFIGURATION_FAILURE);
  } finally {
    root.close();
  }
}

async function runUntilSignal(
  root: ReturnType<typeof composeBls>,
): Promise<void> {
  const scopes = root.config.scopes
    .filter(({ enabled }) => enabled)
    .map(({ scopeKey }) => scopeKey);
  output({
    command: "run",
    state: "running",
    pipelineId: BLS_PRODUCTION_PIPELINE_ID,
    scopes,
  });
  let signalStop!: () => void;
  const stopSignal = new Promise<void>((resolve) => {
    signalStop = resolve;
  });
  process.once("SIGINT", signalStop);
  process.once("SIGTERM", signalStop);
  for (;;) {
    await root.pollDue();
    const outcome = await Promise.race([
      stopSignal.then(() => "stop" as const),
      new Promise<"continue">((resolve) =>
        setTimeout(() => resolve("continue"), 1_000),
      ),
    ]);
    if (outcome === "stop") return;
  }
}
function exitForPoll(
  results: readonly { kind: string; counts?: { quarantined: number } }[],
): number {
  if (results.some(({ kind }) => kind === "access_blocked"))
    return ExitCode.ACCESS_BLOCKED;
  if (
    results.some(
      ({ kind }) => kind === "dead_letter" || kind === "source_incident",
    )
  )
    return ExitCode.OPERATIONAL_FAILURE;
  if (
    results.some(
      (value) =>
        value.kind === "snapshot_quarantined" ||
        (value.counts?.quarantined ?? 0) > 0,
    )
  )
    return ExitCode.PARTIAL_OUTCOME;
  return ExitCode.SUCCESS;
}
function valueAfter(values: readonly string[], flag: string): string | null {
  const index = values.indexOf(flag);
  return index < 0 ? null : (values[index + 1] ?? null);
}
function output(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}
function fail(message: string, code: number): number {
  process.stderr.write(`${message}\n`);
  return code;
}
process.exitCode = await main().catch((error: unknown) =>
  fail(String(error), ExitCode.OPERATIONAL_FAILURE),
);
