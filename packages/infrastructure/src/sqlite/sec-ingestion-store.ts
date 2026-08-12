import type { UtcTimestamp } from "../../../contracts/src/source-item.js";

import type { SqliteDatabase } from "./database.js";

export interface DiscoveryReceiptKey {
  readonly sourceId: string;
  readonly cik: string;
  readonly accessionNumber: string;
}

export interface DiscoveryReceiptCandidate extends DiscoveryReceiptKey {
  readonly receiptId: string;
  readonly firstObservedAt: UtcTimestamp;
}

export type DiscoveryReceipt = DiscoveryReceiptCandidate;

interface DiscoveryReceiptRow {
  readonly receipt_id: string;
  readonly source_id: string;
  readonly cik: string;
  readonly accession_number: string;
  readonly first_observed_at: string;
}

const CONVERGE_DISCOVERY_RECEIPT_SQL = `
  INSERT INTO sec_discovery_receipts
    (receipt_id, source_id, cik, accession_number, first_observed_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (source_id, cik, accession_number) DO UPDATE SET
    first_observed_at = CASE
      WHEN excluded.first_observed_at < sec_discovery_receipts.first_observed_at
      THEN excluded.first_observed_at
      ELSE sec_discovery_receipts.first_observed_at
    END
  RETURNING receipt_id, source_id, cik, accession_number, first_observed_at
`;

export class SqliteSecIngestionStore {
  private readonly database: SqliteDatabase;

  public constructor(database: SqliteDatabase) {
    this.database = database;
  }

  public convergeDiscoveryReceipt(
    candidate: DiscoveryReceiptCandidate,
  ): DiscoveryReceipt {
    const row = this.database.get<DiscoveryReceiptRow>(
      CONVERGE_DISCOVERY_RECEIPT_SQL,
      [
        candidate.receiptId,
        candidate.sourceId,
        candidate.cik,
        candidate.accessionNumber,
        candidate.firstObservedAt,
      ],
    );

    if (row === undefined) {
      throw new Error("Discovery receipt convergence returned no row");
    }
    return mapDiscoveryReceipt(row);
  }

  public findDiscoveryReceipt(
    key: DiscoveryReceiptKey,
  ): DiscoveryReceipt | null {
    const row = this.database.get<DiscoveryReceiptRow>(
      `SELECT receipt_id, source_id, cik, accession_number, first_observed_at
       FROM sec_discovery_receipts
       WHERE source_id = ? AND cik = ? AND accession_number = ?`,
      [key.sourceId, key.cik, key.accessionNumber],
    );
    return row === undefined ? null : mapDiscoveryReceipt(row);
  }
}

function mapDiscoveryReceipt(row: DiscoveryReceiptRow): DiscoveryReceipt {
  return {
    receiptId: row.receipt_id,
    sourceId: row.source_id,
    cik: row.cik,
    accessionNumber: row.accession_number,
    firstObservedAt: row.first_observed_at,
  };
}
