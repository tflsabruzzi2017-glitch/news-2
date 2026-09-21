import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { openSqliteDatabase, type SqliteDatabase } from "./database.js";
import { inTransaction } from "./transaction.js";

const MIGRATIONS = [
  {
    version: "0001_sec_edgar_ingestion",
    url: new URL("./migrations/0001_sec_edgar_ingestion.sql", import.meta.url),
  },
  {
    version: "0002_federal_reserve_ingestion",
    url: new URL(
      "./migrations/0002_federal_reserve_ingestion.sql",
      import.meta.url,
    ),
  },
  {
    version: "0003_bls_ingestion",
    url: new URL("./migrations/0003_bls_ingestion.sql", import.meta.url),
  },
] as const;

export function migrateDatabase(database: SqliteDatabase): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
        CHECK (applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', applied_at))
    ) STRICT;
  `);

  for (const migration of MIGRATIONS) {
    const applied = database.get<{ readonly version: string }>(
      "SELECT version FROM schema_migrations WHERE version = ?",
      [migration.version],
    );
    if (applied !== undefined) {
      continue;
    }

    const sql = readFileSync(migration.url, "utf8");
    inTransaction(database, () => {
      database.exec(sql);
      database.run(
        `INSERT INTO schema_migrations (version, applied_at)
         VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
        [migration.version],
      );
    });
  }
}

function parseDatabasePath(arguments_: readonly string[]): string {
  const index = arguments_.indexOf("--database");
  const path = index === -1 ? undefined : arguments_[index + 1];
  if (path === undefined || path.length === 0) {
    throw new Error("Usage: pnpm db:migrate --database <path>");
  }
  return path;
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && fileURLToPath(import.meta.url) === entry;
}

if (isDirectExecution()) {
  const database = openSqliteDatabase(parseDatabasePath(process.argv.slice(2)));
  try {
    migrateDatabase(database);
  } finally {
    database.close();
  }
}
