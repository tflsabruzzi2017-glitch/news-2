import type { SqliteDatabase } from "./database.js";

export function inTransaction<T>(
  database: SqliteDatabase,
  operation: () => T,
): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error: unknown) {
    database.exec("ROLLBACK");
    throw error;
  }
}
