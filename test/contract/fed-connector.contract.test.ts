import { existsSync, globSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseFedConnectorConfig } from "../../packages/connectors/government-official/federal-reserve/src/config.js";
import { FED_SCOPE_KEYS } from "../../packages/connectors/government-official/federal-reserve/src/types.js";
import type { ResolvedFedArtifactExternalKey } from "../../packages/connectors/government-official/federal-reserve/src/types.js";
import {
  openSqliteDatabase,
  type SqliteDatabase,
} from "../../packages/infrastructure/src/sqlite/database.js";
import {
  SqliteFedIngestionStore,
  type AcceptedFedArtifact,
} from "../../packages/infrastructure/src/sqlite/fed-ingestion-store.js";
import { migrateDatabase } from "../../packages/infrastructure/src/sqlite/migrate.js";
import {
  mappedFedStatement,
  resolvedFedStatement,
} from "../helpers/fed-artifact-fixtures.js";

const databases: SqliteDatabase[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Federal Reserve Step 4.2 connector contract", () => {
  it("keeps the canonical contracts provider-neutral", () => {
    const source = readFileSync(
      new URL("../../packages/contracts/src/source-item.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /FedArtifact|meetingKey|artifactExternalKey|representations|rssCategory|rulesetFingerprint/u,
    );
    expect(source).toContain("interface SourceItem");
    expect(source).toContain("providerMetadataReference: string | null");
  });

  it("keeps Fed metadata and representations outside the canonical core", () => {
    const mapped = mappedFedStatement();
    expect(mapped.sourceItem.canonicalExternalId).toBe(
      mapped.fedMetadata.artifactExternalKey,
    );
    expect(mapped.fedMetadata).toMatchObject({
      identityBasis: "fomc_meeting_artifact",
      artifactType: "statement",
      meetingMetadata: { meetingKey: "2026-07-28_2026-07-29" },
    });
    expect(mapped.representations.map(({ format }) => format)).toEqual([
      "html",
      "pdf",
    ]);
    expect(mapped.sourceItem).not.toHaveProperty("meetingKey");
    expect(mapped.sourceItem).not.toHaveProperty("artifactType");
    expect(mapped.sourceItem).not.toHaveProperty("representations");
    expect(mapped.sourceItem).not.toHaveProperty("rssCategory");
  });

  it("requires resolved stable identity before receipt uniqueness", async () => {
    const { database, store } = await migratedStore();
    const mapped = mappedFedStatement();
    expect(() =>
      store.convergeDiscoveryReceipt({
        receiptId: "raw-rss-receipt",
        sourceId: "federal_reserve_board",
        artifactExternalKey:
          "FRB:press:monetary20260819a" as ResolvedFedArtifactExternalKey,
        identityBasis: "official_identifier",
        identityResolutionVersion: "fed-identity:v1",
        identityResolutionFingerprint: "sha256:raw-delivery-id",
        firstObservedAt: "2026-08-25T00:00:00.000Z",
      }),
    ).toThrow(/resolved stable Federal Reserve artifact key/u);

    const accepted = acceptedArtifact(mapped);
    expect(store.persistAcceptedArtifact(accepted).decision).toBe("accepted");
    expect(store.persistAcceptedArtifact(accepted).decision).toBe("unchanged");
    expect(count(database, "fed_discovery_receipts")).toBe(1);
    expect(count(database, "source_items")).toBe(1);
  });

  it("converges RSS, calendar, page, HTML, and PDF evidence without duplicate identity", () => {
    const artifact = resolvedFedStatement();
    expect(artifact.discoveryEvidence.map(({ kind }) => kind)).toEqual([
      "rss",
      "fomc_calendar",
      "artifact_page",
    ]);
    expect(artifact.resolvedIdentity.artifactExternalKey).toBe(
      "fed:fomc:2026-07-28_2026-07-29:statement",
    );
    expect(
      new Set(artifact.representations.map(({ format }) => format)),
    ).toEqual(new Set(["html", "pdf"]));
    const rssEvidence = artifact.discoveryEvidence.find(
      ({ kind }) => kind === "rss",
    );
    expect(rssEvidence).toMatchObject({
      kind: "rss",
      entryGuid: "FRB:press:monetary20260729a",
    });
    expect(artifact.resolvedIdentity.artifactExternalKey).not.toContain(
      "FRB:press:monetary20260729a",
    );
  });

  it("stabilizes production CLI, replay, and redacted health contracts", () => {
    const composition = readFileSync(
      new URL(
        "../../apps/worker/src/federal-reserve-composition.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const cli = readFileSync(
      new URL("../../apps/worker/src/federal-reserve-cli.ts", import.meta.url),
      "utf8",
    );
    expect(composition).toContain('"federal_reserve_production_pipeline_v1"');
    expect(composition).toContain("replayFiltered");
    expect(composition).toContain("replayQuarantine");
    expect(composition).toContain("replayDeadLetter");
    expect(cli).toContain('command === "health"');
    expect(cli).toContain('command === "poll-once"');
    expect(cli).toContain('valueAfter(arguments_, "--scope")');
    const healthContract = composition.slice(
      composition.indexOf("export interface FederalReserveHealth"),
      composition.indexOf("export interface FederalReserveCompositionRoot"),
    );
    expect(healthContract).not.toMatch(/userAgent|sqlite|database|contact/iu);
  });

  it("pins exact governed scopes and excludes unapproved sources and frameworks", () => {
    const raw = JSON.parse(
      readFileSync(
        new URL(
          "../../config/federal-reserve/source-registry.example.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as unknown;
    const config = parseFedConnectorConfig(raw);
    expect(config.scopes.map(({ scopeKey }) => scopeKey)).toEqual(
      FED_SCOPE_KEYS,
    );
    expect(config.scopes.map(({ endpoint }) => endpoint)).toEqual([
      "https://www.federalreserve.gov/feeds/press_monetary.xml",
      "https://www.federalreserve.gov/feeds/press_bcreg.xml",
      "https://www.federalreserve.gov/feeds/press_other.xml",
      "https://www.federalreserve.gov/feeds/speeches.xml",
      "https://www.federalreserve.gov/feeds/testimony.xml",
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    ]);
    const serialized = JSON.stringify(raw);
    expect(serialized).not.toMatch(
      /enforcement|application.order|statistical.feed|research.paper|beige.book|all.press.releases/iu,
    );

    const forbiddenModules = [
      "packages/connectors/official-source-framework",
      "packages/connectors/shared/provider-metadata",
      "packages/infrastructure/src/http/universal-client.ts",
      "packages/infrastructure/src/scheduler/generic-orchestrator.ts",
      "packages/infrastructure/src/scheduler/universal-scheduler.ts",
    ];
    expect(forbiddenModules.filter((path) => existsSync(path))).toEqual([]);
    const runtimeFiles = globSync([
      "packages/connectors/government-official/federal-reserve/src/*.ts",
      "apps/worker/src/federal-reserve-*.ts",
    ]);
    const prohibitedProductBehavior =
      /(?:summari[sz](?:e|ation)|translat(?:e|ion)|event[_-]?cluster|investment[_-]?(?:recommendation|advice))/iu;
    for (const path of runtimeFiles) {
      expect(readFileSync(path, "utf8"), path).not.toMatch(
        prohibitedProductBehavior,
      );
    }
  });
});

async function migratedStore(): Promise<{
  database: SqliteDatabase;
  store: SqliteFedIngestionStore;
}> {
  const directory = await mkdtemp(join(tmpdir(), "fed-contract-"));
  const database = openSqliteDatabase(join(directory, "contract.sqlite"));
  databases.push(database);
  migrateDatabase(database);
  return { database, store: new SqliteFedIngestionStore(database) };
}

function acceptedArtifact(
  mapped: ReturnType<typeof mappedFedStatement>,
): AcceptedFedArtifact {
  return {
    receiptCandidate: {
      receiptId: "fed-contract-receipt",
      sourceId: mapped.sourceItem.sourceId,
      artifactExternalKey: mapped.fedMetadata.artifactExternalKey,
      identityBasis: mapped.fedMetadata.identityBasis,
      identityResolutionVersion: mapped.fedMetadata.identityResolutionVersion,
      identityResolutionFingerprint: "sha256:fed-contract-identity",
      firstObservedAt: mapped.sourceItem.firstSeenAt,
    },
    sourceItem: mapped.sourceItem,
    sourceItemVersion: mapped.sourceItemVersion,
    observation: mapped.observation,
    entityEvidence: mapped.entityEvidence,
    fedMetadata: mapped.fedMetadata,
    representations: mapped.representations,
  };
}

function count(database: SqliteDatabase, table: string): number {
  return (
    database.get<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    )?.count ?? -1
  );
}
