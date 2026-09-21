import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import { inTransaction } from "../../packages/infrastructure/src/sqlite/transaction.js";

const databases: SqliteDatabase[] = [];

function track(database: SqliteDatabase): SqliteDatabase {
  databases.push(database);
  return database;
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.isOpen()) {
      database.close();
    }
  }
});

describe("node:sqlite infrastructure adapter", () => {
  it("opens in-memory databases with foreign keys and bounded busy handling", () => {
    const database = track(openSqliteDatabase(":memory:"));

    expect(database.isOpen()).toBe(true);
    expect(database.pragmaValue<number>("foreign_keys")).toBe(1);
    expect(database.pragmaValue<number>("busy_timeout")).toBe(5_000);
    expect(database.pragmaValue<string>("journal_mode")).toBe("memory");
  });

  it("opens file databases and configures WAL", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sec-edgar-adapter-"));
    const path = join(directory, "adapter.sqlite");
    expect(existsSync(path)).toBe(false);

    const database = track(openSqliteDatabase(path));

    expect(existsSync(path)).toBe(true);
    expect(database.pragmaValue<string>("journal_mode")).toBe("wal");
    expect(database.pragmaValue<number>("foreign_keys")).toBe(1);
  });

  it("commits successful transactions", () => {
    const database = track(openSqliteDatabase(":memory:"));
    database.exec("CREATE TABLE values_table (value TEXT NOT NULL) STRICT");

    inTransaction(database, () => {
      database.run("INSERT INTO values_table (value) VALUES (?)", [
        "committed",
      ]);
    });

    expect(
      database.all<{ readonly value: string }>(
        "SELECT value FROM values_table",
      ),
    ).toEqual([{ value: "committed" }]);
  });

  it("rolls back failed transactions and rethrows the original error", () => {
    const database = track(openSqliteDatabase(":memory:"));
    database.exec("CREATE TABLE values_table (value TEXT NOT NULL) STRICT");
    const failure = new Error("rollback-me");

    expect(() =>
      inTransaction(database, () => {
        database.run("INSERT INTO values_table (value) VALUES (?)", [
          "rolled-back",
        ]);
        throw failure;
      }),
    ).toThrow(failure);
    expect(database.all("SELECT value FROM values_table")).toEqual([]);
  });

  it("binds positional parameters for run, get, and all", () => {
    const database = track(openSqliteDatabase(":memory:"));
    database.exec(
      "CREATE TABLE bound_values (id INTEGER PRIMARY KEY, value TEXT NOT NULL) STRICT",
    );
    database.run("INSERT INTO bound_values (id, value) VALUES (?, ?)", [
      1,
      "one",
    ]);
    database.run("INSERT INTO bound_values (id, value) VALUES (?, ?)", [
      2,
      "two",
    ]);

    expect(
      database.get<{ readonly value: string }>(
        "SELECT value FROM bound_values WHERE id = ?",
        [2],
      ),
    ).toEqual({ value: "two" });
    expect(
      database.all<{ readonly id: number }>(
        "SELECT id FROM bound_values WHERE id >= ? ORDER BY id",
        [1],
      ),
    ).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("propagates SQLite constraint errors", () => {
    const database = track(openSqliteDatabase(":memory:"));
    database.exec(
      "CREATE TABLE unique_values (value TEXT NOT NULL UNIQUE) STRICT",
    );
    database.run("INSERT INTO unique_values (value) VALUES (?)", ["duplicate"]);

    expect(() =>
      database.run("INSERT INTO unique_values (value) VALUES (?)", [
        "duplicate",
      ]),
    ).toThrow(/UNIQUE constraint failed/);
  });

  it("reports and enforces close behavior", () => {
    const database = track(openSqliteDatabase(":memory:"));

    database.close();

    expect(database.isOpen()).toBe(false);
    expect(() => database.exec("SELECT 1")).toThrow();
  });

  it("runs the committed migration set through the adapter", () => {
    const database = track(openSqliteDatabase(":memory:"));

    migrateDatabase(database);

    expect(
      database.all<{ readonly version: string }>(
        "SELECT version FROM schema_migrations ORDER BY version",
      ),
    ).toEqual([
      { version: "0001_sec_edgar_ingestion" },
      { version: "0002_federal_reserve_ingestion" },
      { version: "0003_bls_ingestion" },
    ]);
    expect(database.pragmaValue<string>("integrity_check")).toBe("ok");
  });
});
