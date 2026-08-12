import {
  normalizeCik,
  SecConfigurationError,
} from "../../../packages/connectors/government-official/sec-edgar/src/config.js";
import { SecReplayService } from "../../../packages/connectors/government-official/sec-edgar/src/replay.js";
import { SqliteSecIngestionStore } from "../../../packages/infrastructure/src/sqlite/sec-ingestion-store.js";

import {
  composeSecEdgar,
  loadSecConfig,
  SEC_PRODUCTION_PIPELINE_ID,
} from "./sec-edgar-composition.js";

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
  if (command === undefined || configPath === null)
    throw new Error("Usage: sec-edgar <command> --config <path>");
  let config;
  try {
    config = await loadSecConfig(configPath);
  } catch (error) {
    const message =
      error instanceof SecConfigurationError
        ? JSON.stringify(error.issues)
        : String(error);
    process.stderr.write(`${message}\n`);
    return ExitCode.CONFIGURATION_FAILURE;
  }
  if (command === "validate-config") {
    output({ command, valid: true, sourceId: config.sourceId });
    return ExitCode.SUCCESS;
  }
  const root = await composeSecEdgar(config);
  const shutdown = (): void => root.close();
  try {
    if (command === "health") {
      output({
        command,
        sourceId: config.sourceId,
        circuitAllowed: root.schedulerStore.isRequestAllowed(),
        configuredCiks: config.watchlist
          .filter((item) => item.enabled)
          .map((item) => item.cik),
      });
      return ExitCode.SUCCESS;
    }
    if (command === "poll-once") {
      const targetValue = valueAfter(arguments_, "--cik");
      const normalizedTarget =
        targetValue === null ? null : normalizeCik(targetValue);
      const enabled = config.watchlist.filter((entry) => entry.enabled);
      if (
        targetValue !== null &&
        (normalizedTarget === null ||
          !enabled.some((entry) => entry.cik === normalizedTarget))
      ) {
        process.stderr.write(
          "Targeted polling requires an enabled configured CIK\n",
        );
        return ExitCode.CONFIGURATION_FAILURE;
      }
      const targets =
        normalizedTarget === null
          ? enabled.map((entry) => entry.cik)
          : [normalizedTarget];
      const results = [];
      for (const cik of targets)
        results.push({ cik, result: await root.pollCik(cik) });
      output({ command, pipelineId: SEC_PRODUCTION_PIPELINE_ID, results });
      return exitForResults(results.map((item) => item.result.kind));
    }
    if (command === "replay-quarantine" || command === "replay-dead-letter") {
      const target = arguments_[1];
      if (target === undefined) {
        process.stderr.write("Replay target is required\n");
        return ExitCode.CONFIGURATION_FAILURE;
      }
      const replay = new SecReplayService(
        new SqliteSecIngestionStore(root.database),
        {
          replayQuarantine: () => Promise.resolve("blocked"),
          replayDeadLetter: () => Promise.resolve("blocked"),
        },
      );
      const result =
        command === "replay-quarantine"
          ? await replay.replayQuarantine(target)
          : await replay.replayDeadLetter(target);
      output({ command, target, result });
      if (result === "not_found") return ExitCode.OPERATIONAL_FAILURE;
      if (result === "blocked") return ExitCode.PARTIAL_OUTCOME;
      return ExitCode.SUCCESS;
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
          pipelineId: SEC_PRODUCTION_PIPELINE_ID,
        });
      });
      return ExitCode.SUCCESS;
    }
    process.stderr.write(`Unknown command: ${command}\n`);
    return ExitCode.CONFIGURATION_FAILURE;
  } finally {
    shutdown();
  }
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
function exitForResults(kinds: readonly string[]): number {
  if (kinds.some((kind) => kind === "circuit_open"))
    return ExitCode.CIRCUIT_OPEN;
  if (
    kinds.some(
      (kind) => kind === "operational_failure" || kind === "dead_letter",
    )
  )
    return ExitCode.OPERATIONAL_FAILURE;
  if (kinds.some((kind) => kind === "snapshot_quarantined"))
    return ExitCode.PARTIAL_OUTCOME;
  return ExitCode.SUCCESS;
}

process.exitCode = await main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  return ExitCode.OPERATIONAL_FAILURE;
});
