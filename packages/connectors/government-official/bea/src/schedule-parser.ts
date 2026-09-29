import { classifyBeaRelease } from "./classifier.js";
import { approvedBeaUrl, hash, stripTags } from "./shared.js";

export type BeaScheduleParseResult =
  | {
      readonly kind: "enumerated";
      readonly entries: readonly {
        readonly classification: "news" | "data";
        readonly title: string;
        readonly family: ReturnType<typeof classifyBeaRelease>["family"];
        readonly scheduledFor: string;
        readonly publishedAt: null;
        readonly sourceUrl: string;
        readonly rawMetadataReference: string;
      }[];
      readonly responseFingerprint: string;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
      readonly responseFingerprint: string;
    };

export function parseBeaReleaseSchedule(
  html: string,
  context: { readonly rawMetadataReference: string },
): BeaScheduleParseResult {
  const fingerprint = hash(html);
  const rows = [
    ...html.matchAll(
      /<tr\s+class=["'][^"']*scheduled-releases-type-(press|data)[^"']*["'][^>]*>([\s\S]*?)<\/tr>/giu,
    ),
  ];
  if (rows.length === 0)
    return {
      kind: "snapshot_corrupt",
      reasonCodes: ["MALFORMED_BEA_SCHEDULE"],
      responseFingerprint: fingerprint,
    };
  const entries = rows.flatMap((row, index) => {
    const body = row[2] ?? "";
    const titleRaw =
      /<td\s+class=["'][^"']*release-title[^"']*["'][^>]*>([\s\S]*?)<\/td>/iu.exec(
        body,
      )?.[1];
    const dateRaw =
      /<div\s+class=["']release-date["']>([\s\S]*?)<\/div>/iu.exec(body)?.[1];
    const timeRaw =
      /<small\s+class=["']text-muted["']>([\s\S]*?)<\/small>/iu.exec(body)?.[1];
    const urlRaw =
      /<a\s+[^>]*href=["']([^"']+)["'][^>]*>\s*View\s*<\/a>/iu.exec(body)?.[1];
    const sourceUrl = urlRaw === undefined ? null : approvedBeaUrl(urlRaw);
    if (titleRaw === undefined || dateRaw === undefined || sourceUrl === null)
      return [];
    const title = stripTags(titleRaw);
    return [
      {
        classification:
          row[1] === "press" ? ("news" as const) : ("data" as const),
        title,
        family: classifyBeaRelease(title).family,
        scheduledFor: `${stripTags(dateRaw)}${timeRaw === undefined ? "" : ` ${stripTags(timeRaw)}`}`,
        publishedAt: null,
        sourceUrl,
        rawMetadataReference: `${context.rawMetadataReference}#row-${String(index)}`,
      },
    ];
  });
  return { kind: "enumerated", entries, responseFingerprint: fingerprint };
}
