import { parentPort, workerData } from "node:worker_threads";
import { tsImport } from "tsx/esm/api";

const { openSqliteDatabase } = await tsImport(
  "../../packages/infrastructure/src/sqlite/database.ts",
  import.meta.url,
);
const { SqliteFedIngestionStore } = await tsImport(
  "../../packages/infrastructure/src/sqlite/fed-ingestion-store.ts",
  import.meta.url,
);

const database = openSqliteDatabase(workerData.databasePath);
const store = new SqliteFedIngestionStore(database);

parentPort.postMessage({ kind: "ready" });
parentPort.on("message", (message) => {
  if (message !== "commit") return;
  try {
    const receipt = store.convergeDiscoveryReceipt(workerData.candidate);
    parentPort.postMessage({ kind: "committed", receipt });
  } finally {
    database.close();
  }
});
