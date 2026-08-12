import { parentPort, workerData } from "node:worker_threads";

import { openSqliteDatabase } from "../../packages/infrastructure/src/sqlite/database.ts";
import { SqliteSecIngestionStore } from "../../packages/infrastructure/src/sqlite/sec-ingestion-store.ts";

const port = parentPort;
if (port === null) {
  throw new Error("Discovery test worker requires a parent port");
}

const database = openSqliteDatabase(workerData.databasePath);
const store = new SqliteSecIngestionStore(database);

port.postMessage({ kind: "ready" });
port.once("message", (message) => {
  if (message !== "commit") {
    database.close();
    throw new Error("Discovery test worker expected a commit command");
  }

  try {
    const receipt = store.convergeDiscoveryReceipt(workerData.candidate);
    port.postMessage({ kind: "committed", receipt });
  } finally {
    database.close();
    port.close();
  }
});
