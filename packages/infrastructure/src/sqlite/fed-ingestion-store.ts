import type { UtcTimestamp } from "../../../contracts/src/index.js";
import type {
  FedIdentityBasis,
  FedProcessingOutcome,
  ResolvedFedArtifactExternalKey,
} from "../../../connectors/government-official/federal-reserve/src/types.js";

export interface FedDiscoveryReceiptKey {
  readonly sourceId: string;
  readonly artifactExternalKey: ResolvedFedArtifactExternalKey;
}

export interface FedDiscoveryReceiptCandidate extends FedDiscoveryReceiptKey {
  readonly receiptId: string;
  readonly identityBasis: FedIdentityBasis;
  readonly identityResolutionVersion: string;
  readonly identityResolutionFingerprint: string;
  readonly firstObservedAt: UtcTimestamp;
}

export type FedDiscoveryReceipt = FedDiscoveryReceiptCandidate;

export interface FedArtifactLedgerRecord extends FedDiscoveryReceiptKey {
  readonly latestOutcome: FedProcessingOutcome;
  readonly sourceItemId: string | null;
  readonly contentFingerprint: string;
  readonly rulesetFingerprint: string | null;
  readonly firstObservedAt: UtcTimestamp;
  readonly lastObservedAt: UtcTimestamp;
}

/** Fed-specific persistence boundary. Behavior is implemented in Stage 5. */
export interface FedIngestionRepository {
  convergeDiscoveryReceipt(
    candidate: FedDiscoveryReceiptCandidate,
  ): FedDiscoveryReceipt;
  findDiscoveryReceipt(key: FedDiscoveryReceiptKey): FedDiscoveryReceipt | null;
  findArtifactLedger(
    key: FedDiscoveryReceiptKey,
  ): FedArtifactLedgerRecord | null;
}
