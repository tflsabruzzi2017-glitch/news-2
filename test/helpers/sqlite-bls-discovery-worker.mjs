import { parentPort, workerData } from "node:worker_threads";
import { tsImport } from "tsx/esm/api";

const { openSqliteDatabase } = await tsImport(
  "../../packages/infrastructure/src/sqlite/database.ts",
  import.meta.url,
);
const { SqliteBlsIngestionStore } = await tsImport(
  "../../packages/infrastructure/src/sqlite/bls-ingestion-store.ts",
  import.meta.url,
);

const database = openSqliteDatabase(workerData.databasePath);
const store = new SqliteBlsIngestionStore(database);
parentPort.postMessage({ kind: "ready" });
parentPort.on("message", (message) => {
  if (message !== "commit") return;
  try {
    parentPort.postMessage({
      kind: "committed",
      receipt: store.convergeDiscoveryReceipt(workerData.candidate),
    });
  } finally {
    database.close();
  }
});
