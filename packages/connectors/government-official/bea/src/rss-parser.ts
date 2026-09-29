import { hash } from "./shared.js";
import { approvedBeaUrl, parseRfcDate, stripTags, tag } from "./shared.js";
import type { BeaRssItem, BeaRssParseResult } from "./types.js";

export function parseBeaRssSnapshot(
  xml: string,
  context: {
    observedAt: string;
    retrievedAt: string;
    rawMetadataReference: string;
  },
): BeaRssParseResult {
  const fingerprint = hash(xml);
  if (
    !/^\s*<\?xml[\s\S]*?<rss\s+version=["']2\.0["'][\s\S]*?<channel>[\s\S]*<\/channel>[\s\S]*<\/rss>\s*$/iu.test(
      xml,
    )
  ) {
    return {
      kind: "snapshot_corrupt",
      reasonCodes: ["MALFORMED_BEA_RSS_STRUCTURE"],
      responseFingerprint: fingerprint,
    };
  }
  const channel = /<channel>([\s\S]*)<\/channel>/iu.exec(xml)?.[1];
  if (channel === undefined)
    return {
      kind: "snapshot_corrupt",
      reasonCodes: ["MISSING_BEA_RSS_CHANNEL"],
      responseFingerprint: fingerprint,
    };
  const title = tag(channel.replace(/<item\b[\s\S]*$/iu, ""), "title");
  if (title === null)
    return {
      kind: "snapshot_corrupt",
      reasonCodes: ["MISSING_BEA_RSS_TITLE"],
      responseFingerprint: fingerprint,
    };
  const blocks = [
    ...channel.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/giu),
  ];
  const items: BeaRssItem[] = [];
  const malformedItems: {
    index: number;
    reasonCodes: string[];
    safeItemFingerprint: string;
  }[] = [];
  blocks.forEach((match, index) => {
    const block = match[0];
    const body = match[1] ?? "";
    const name = /<item\s+name=["']([^"']*)["']/iu.exec(block)?.[1];
    const headline = tag(body, "title");
    const rawLink = tag(body, "link");
    const guidValue = tag(body, "guid");
    const pubDate = tag(body, "pubDate");
    const link = rawLink === null ? null : approvedBeaUrl(rawLink);
    const published = pubDate === null ? null : parseRfcDate(pubDate);
    if (
      name === undefined ||
      headline === null ||
      rawLink === null ||
      link === null ||
      guidValue === null ||
      published === null
    ) {
      malformedItems.push({
        index,
        reasonCodes: ["MALFORMED_BEA_RSS_ITEM"],
        safeItemFingerprint: hash(block),
      });
      return;
    }
    const pdfRaw = tag(body, "pdf");
    items.push({
      index,
      providerName: stripTags(name) || stripTags(headline),
      dbId: emptyToNull(tag(body, "dbId")),
      headline: stripTags(headline),
      rawLink,
      link,
      guid: {
        value: guidValue,
        isPermaLink: /<guid\s+isPermaLink=["']true["']/iu.test(body),
        identityAuthority: false,
      },
      description: emptyToNull(tag(body, "description")),
      referencePeriod: emptyToNull(tag(body, "infoDate")),
      vintage: emptyToNull(tag(body, "vintage")),
      pdfUrl: pdfRaw === null ? null : approvedBeaUrl(pdfRaw),
      publicationEvidence: {
        precedence: 2,
        timestamp: {
          value: published,
          precision: "second",
          timezone: "UTC",
          origin: "bea_rss_pubdate",
        },
        evidenceUrl: link,
      },
      observedAt: context.observedAt,
      retrievedAt: context.retrievedAt,
      rawMetadataReference: `${context.rawMetadataReference}#item-${String(index)}`,
    });
  });
  return {
    kind: "enumerated",
    feed: {
      rssVersion: "2.0",
      title: stripTags(title),
      language: emptyToNull(
        tag(channel.replace(/<item\b[\s\S]*$/iu, ""), "language"),
      ),
    },
    items,
    malformedItems,
    responseFingerprint: fingerprint,
  };
}

function emptyToNull(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : stripTags(trimmed);
}
