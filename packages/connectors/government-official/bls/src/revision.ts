import { hash, isApprovedBlsUrl, stripTags } from "./shared.js";

export type BlsCorrectionClassification =
  | "same_release_reissue"
  | "representation_only_correction"
  | "dataset_only_correction"
  | "correction_notice";

export interface BlsErrataEntry {
  readonly correctionDate: string;
  readonly programLabel: string;
  readonly resourceType: string;
  readonly officialUrls: readonly string[];
  readonly description: string;
  readonly classification: BlsCorrectionClassification;
  readonly safeFingerprint: string;
}

export type BlsErrataParseResult =
  | {
      readonly kind: "enumerated";
      readonly entries: readonly BlsErrataEntry[];
      readonly malformedCount: number;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
    };

export function parseBlsErrataPage(
  html: string,
  sourceUrl: string,
): BlsErrataParseResult {
  if (!isApprovedBlsUrl(sourceUrl)) {
    return { kind: "snapshot_corrupt", reasonCodes: ["UNSAFE_ERRATA_URL"] };
  }
  const entries: BlsErrataEntry[] = [];
  let malformedCount = 0;
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const rawRow = row[1] ?? "";
    const cells = [...rawRow.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)];
    if (cells.length === 0) continue;
    if (cells.length < 6) {
      malformedCount += 1;
      continue;
    }
    const values = cells.map((cell) => stripTags(cell[1] ?? ""));
    const urls = [...rawRow.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["']/giu)]
      .map((match) => new URL(match[1] ?? "", sourceUrl).toString())
      .filter(isApprovedBlsUrl);
    const resourceType = values[2] ?? "";
    const description = values[4] ?? "";
    entries.push({
      correctionDate: values[0] ?? "",
      programLabel: values[1] ?? "",
      resourceType,
      officialUrls: [...new Set(urls)],
      description,
      classification: classifyCorrection(resourceType, description),
      safeFingerprint: hash(rawRow),
    });
  }
  if (entries.length === 0) {
    return { kind: "snapshot_corrupt", reasonCodes: ["NO_ERRATA_ENTRIES"] };
  }
  return { kind: "enumerated", entries, malformedCount };
}

export function resolveBlsRevision(
  input:
    | { readonly kind: "routine_revision" }
    | {
        readonly kind: "same_release_reissue";
        readonly explicitRelationship: boolean;
      }
    | { readonly kind: "representation_only_correction" }
    | { readonly kind: "dataset_only_correction" }
    | {
        readonly kind: "productivity_editions";
        readonly referencePeriod: string;
        readonly earlierEdition: "preliminary";
        readonly laterEdition: "revised";
      },
):
  | { readonly kind: "new_artifact" }
  | { readonly kind: "same_artifact_new_version" }
  | { readonly kind: "representation_reference_only" }
  | { readonly kind: "no_news_artifact" }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] }
  | {
      readonly kind: "separate_artifacts_with_lineage";
      readonly lineageKey: string;
    } {
  switch (input.kind) {
    case "routine_revision":
      return { kind: "new_artifact" };
    case "same_release_reissue":
      return input.explicitRelationship
        ? { kind: "same_artifact_new_version" }
        : { kind: "quarantine", reasonCodes: ["UNPROVEN_CORRECTION_LINEAGE"] };
    case "representation_only_correction":
      return { kind: "representation_reference_only" };
    case "dataset_only_correction":
      return { kind: "no_news_artifact" };
    case "productivity_editions":
      return {
        kind: "separate_artifacts_with_lineage",
        lineageKey: `bls:prod2:${input.referencePeriod}`,
      };
  }
}

function classifyCorrection(
  resourceType: string,
  description: string,
): BlsCorrectionClassification {
  if (/database/iu.test(resourceType)) return "dataset_only_correction";
  if (/PDF version of the news release/iu.test(description)) {
    return "representation_only_correction";
  }
  if (
    /news release/iu.test(resourceType) &&
    /\breissued\b/iu.test(description)
  ) {
    return "same_release_reissue";
  }
  return "correction_notice";
}
