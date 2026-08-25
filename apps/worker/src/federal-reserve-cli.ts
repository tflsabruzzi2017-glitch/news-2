import {
  FedConfigurationError,
  FED_SCOPE_KEYS,
  type FedScopeKey,
} from "../../../packages/connectors/government-official/federal-reserve/src/index.js";

import {
  composeFederalReserve,
  FEDERAL_RESERVE_PRODUCTION_PIPELINE_ID,
  loadFederalReserveConfig,
} from "./federal-reserve-composition.js";

enum ExitCode {
  SUCCESS = 0,
  CONFIGURATION_FAILURE = 2,
  PARTIAL_OUTCOME = 3,
  CIRCUIT_OPEN = 4,
  OPERATIONAL_FAILURE = 5,
}

async function main(): Promise<number> {
  const arguments_ = process.argv.slice(2);
  const command = arguments_[0];
  const configPath = valueAfter(arguments_, "--config");
  if (command === undefined || configPath === null) {
    process.stderr.write("Usage: federal-reserve <command> --config <path>\n");
    return ExitCode.CONFIGURATION_FAILURE;
  }
  let config;
  try {
    config = await loadFederalReserveConfig(configPath);
  } catch (error) {
    process.stderr.write(
      `${error instanceof FedConfigurationError ? JSON.stringify(error.issues) : String(error)}\n`,
    );
    return ExitCode.CONFIGURATION_FAILURE;
  }
  if (command === "validate-config") {
    output({ command, valid: true, sourceId: config.sourceId });
    return ExitCode.SUCCESS;
  }
  const root = await composeFederalReserve(config);
  try {
    if (command === "health") {
      output({ command, ...root.health() });
      return ExitCode.SUCCESS;
    }
    if (command === "poll-once") {
      const requestedScope = valueAfter(arguments_, "--scope");
      const scope = parseEnabledScope(requestedScope, config.scopes);
      if (requestedScope !== null && scope === null) {
        process.stderr.write(
          "Targeted polling requires an enabled configured scope\n",
        );
        return ExitCode.CONFIGURATION_FAILURE;
      }
      const targets =
        scope === null
          ? config.scopes
              .filter(({ enabled }) => enabled)
              .map(({ scopeKey }) => scopeKey)
          : [scope];
      const results = [];
      for (const scopeKey of targets) {
        results.push({ scopeKey, result: await root.pollScope(scopeKey) });
      }
      output({
        command,
        pipelineId: FEDERAL_RESERVE_PRODUCTION_PIPELINE_ID,
        results,
      });
      return exitForResults(results.map(({ result }) => result));
    }
    if (
      command === "replay-filtered" ||
      command === "replay-quarantine" ||
      command === "replay-dead-letter"
    ) {
      const target = arguments_[1];
      if (target === undefined || target.startsWith("--")) {
        process.stderr.write("Replay target is required\n");
        return ExitCode.CONFIGURATION_FAILURE;
      }
      const result =
        command === "replay-filtered"
          ? await root.replayFiltered(target)
          : command === "replay-quarantine"
            ? await root.replayQuarantine(target)
            : await root.replayDeadLetter(target);
      output({ command, target, result });
      return exitForReplay(result);
    }
    if (command === "run") {
      await new Promise<void>((resolve) => {
        const keepAlive = setInterval(() => undefined, 1_000);
        const stop = (): void => {
          clearInterval(keepAlive);
          output({ command, state: "graceful_shutdown" });
          resolve();
        };
        process.once("SIGTERM", stop);
        process.once("SIGINT", stop);
        output({
          command,
          state: "running",
          pipelineId: FEDERAL_RESERVE_PRODUCTION_PIPELINE_ID,
        });
      });
      return ExitCode.SUCCESS;
    }
    process.stderr.write(`Unknown command: ${command}\n`);
    return ExitCode.CONFIGURATION_FAILURE;
  } finally {
    root.close();
  }
}

function parseEnabledScope(
  value: string | null,
  scopes: readonly {
    readonly scopeKey: FedScopeKey;
    readonly enabled: boolean;
  }[],
): FedScopeKey | null {
  if (value === null) return null;
  if (!FED_SCOPE_KEYS.some((scope) => scope === value)) return null;
  return (
    scopes.find(({ scopeKey, enabled }) => scopeKey === value && enabled)
      ?.scopeKey ?? null
  );
}

function valueAfter(
  arguments_: readonly string[],
  flag: string,
): string | null {
  const index = arguments_.indexOf(flag);
  return index < 0 ? null : (arguments_[index + 1] ?? null);
}

function output(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function exitForResults(
  results: readonly {
    readonly kind: string;
    readonly reason?: string;
    readonly counts?: unknown;
  }[],
): number {
  if (
    results.some(
      ({ kind, reason }) =>
        kind === "circuit_open" ||
        (kind === "not_claimed" && reason === "circuit_open"),
    )
  ) {
    return ExitCode.CIRCUIT_OPEN;
  }
  if (results.some(({ kind }) => kind === "dead_letter")) {
    return ExitCode.OPERATIONAL_FAILURE;
  }
  if (results.some(({ kind }) => kind === "snapshot_quarantined")) {
    return ExitCode.PARTIAL_OUTCOME;
  }
  if (
    results.some(
      (result) =>
        result.kind === "completed" &&
        typeof result.counts === "object" &&
        result.counts !== null &&
        ("filtered" in result.counts || "quarantined" in result.counts) &&
        (((result.counts as { filtered?: number }).filtered ?? 0) > 0 ||
          ((result.counts as { quarantined?: number }).quarantined ?? 0) > 0),
    )
  ) {
    return ExitCode.PARTIAL_OUTCOME;
  }
  return ExitCode.SUCCESS;
}

function exitForReplay(result: string): number {
  if (result === "not_found") return ExitCode.OPERATIONAL_FAILURE;
  if (result === "blocked" || result === "in_progress") {
    return ExitCode.PARTIAL_OUTCOME;
  }
  return ExitCode.SUCCESS;
}

process.exitCode = await main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  return ExitCode.OPERATIONAL_FAILURE;
});
