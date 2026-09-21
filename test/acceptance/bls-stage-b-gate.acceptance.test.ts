import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { BLS_PRODUCTION_PIPELINE_ID } from "../../apps/worker/src/bls-composition.js";
import { BLS_APPROVED_SCOPES } from "../../packages/connectors/government-official/bls/src/config.js";
import {
  BLS_POLL_EVIDENCE_MAX_BYTES,
  BLS_POLL_EVIDENCE_MAX_DECISIONS,
  BLS_POLL_EVIDENCE_SCHEMA_VERSION,
} from "../../packages/connectors/government-official/bls/src/poll-evidence.js";
import {
  migrateDatabase,
  openSqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/index.js";

describe("BLS Stage B deterministic gate (not Stage C release acceptance)", () => {
  it("uses the exact governed scope registry and one production pipeline", () => {
    expect(BLS_APPROVED_SCOPES.map(({ scopeKey }) => scopeKey)).toEqual([
      "rss:empsit",
      "rss:cpi",
      "rss:ppi",
      "rss:jolts",
      "rss:eci",
      "rss:prod2",
      "rss:ximpim",
      "calendar:release",
      "calendar:ics",
      "calendar:prod2",
    ]);
    expect(BLS_PRODUCTION_PIPELINE_ID).toBe("bls_production_pipeline_v1");
  });

  it("applies the narrow BLS migration after frozen SEC/Fed migrations", () => {
    const database = openSqliteDatabase(":memory:");
    try {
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
    } finally {
      database.close();
    }
  });

  it("freezes the BLS-specific historical evidence bounds", () => {
    expect(BLS_POLL_EVIDENCE_SCHEMA_VERSION).toBe("bls-poll-evidence-v1");
    expect(BLS_POLL_EVIDENCE_MAX_DECISIONS).toBe(256);
    expect(BLS_POLL_EVIDENCE_MAX_BYTES).toBe(128 * 1024);
  });

  it("has no live BLS transport or Stage C readiness claim", () => {
    const composition = readFileSync(
      new URL("../../apps/worker/src/bls-composition.ts", import.meta.url),
      "utf8",
    );
    expect(composition).not.toContain("BLS_LIVE_ENABLED");
    expect(composition).toContain("separately approved Stage D");
    expect(process.env.BLS_LIVE_ENABLED).toBeUndefined();
  });
});
