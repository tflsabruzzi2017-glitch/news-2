import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  migrateDatabase,
  openSqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("0003 BLS ingestion migration", () => {
  it("migrates a nonexistent database from zero in order and remains repeatable", () => {
    const root = mkdtempSync(join(tmpdir(), "bls-migrate-"));
    roots.push(root);
    const database = openSqliteDatabase(join(root, "new.sqlite"));
    try {
      migrateDatabase(database);
      migrateDatabase(database);
      expect(
        database.all<{ version: string }>(
          "SELECT version FROM schema_migrations ORDER BY version",
        ),
      ).toEqual([
        { version: "0001_sec_edgar_ingestion" },
        { version: "0002_federal_reserve_ingestion" },
        { version: "0003_bls_ingestion" },
      ]);
      expect(database.pragmaRows("foreign_key_check")).toEqual([]);
      expect(database.pragmaValue("integrity_check")).toBe("ok");
      for (const table of [
        "bls_scope_health",
        "bls_discovery_receipts",
        "bls_release_ledger",
        "bls_release_metadata",
        "bls_release_representations",
      ]) {
        expect(
          database.get(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
            [table],
          ),
        ).toBeDefined();
      }
      expect(
        database.get(
          "SELECT name FROM sqlite_master WHERE name='statistical_releases'",
        ),
      ).toBeUndefined();
    } finally {
      database.close();
    }
  });
});
