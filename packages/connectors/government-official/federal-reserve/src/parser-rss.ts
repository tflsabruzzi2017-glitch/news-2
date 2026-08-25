import { createHash } from "node:crypto";

import type { UtcTimestamp } from "../../../../contracts/src/index.js";

import type {
  FedArtifactType,
  FedDiscoveredArtifact,
  FedIdentityCandidate,
  FedMalformedDiscoveryEntry,
  FedOfficialIdentifier,
  FedRssParseResult,
  FedRssScopeKey,
} from "./types.js";

export interface ParseFedRssInput {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly scopeKey: FedRssScopeKey;
  readonly feedUrl: string;
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
}

export function parseFedRssSnapshot(
  xml: string,
  input: ParseFedRssInput,
): FedRssParseResult {
  const responseFingerprint = fingerprint(xml);
  if (!isApprovedFedUrl(input.feedUrl)) {
    return corrupt(responseFingerprint, ["UNSAFE_FEED_URL"]);
  }
  const root = wholeElement(xml, "rss");
  const channel = root === null ? null : wholeElement(root.content, "channel");
  if (root === null || channel === null) {
    return corrupt(responseFingerprint, ["INVALID_RSS_CHANNEL_STRUCTURE"]);
  }
  const openItems = countMatches(channel.content, /<item\b/giu);
  const itemElements = allElements(channel.content, "item");
  if (openItems !== itemElements.length) {
    return corrupt(responseFingerprint, ["INVALID_RSS_ITEM_STRUCTURE"]);
  }

  const channelLanguage = textElement(channel.content, "language");
  const artifacts: FedDiscoveredArtifact[] = [];
  const malformedEntries: FedMalformedDiscoveryEntry[] = [];
  for (const [index, item] of itemElements.entries()) {
    const parsed = parseItem(
      item.content,
      index,
      channelLanguage,
      input,
      responseFingerprint,
    );
    if ("reasonCodes" in parsed) malformedEntries.push(parsed);
    else artifacts.push(parsed);
  }
  return {
    kind: "enumerated",
    artifacts,
    malformedEntries,
    responseFingerprint,
  };
}

function parseItem(
  itemXml: string,
  index: number,
  channelLanguage: string | null,
  input: ParseFedRssInput,
  responseFingerprint: string,
): FedDiscoveredArtifact | FedMalformedDiscoveryEntry {
  const title = textElement(itemXml, "title");
  const link = textElement(itemXml, "link");
  const reasons: string[] = [];
  if (title === null) reasons.push("MISSING_ENTRY_TITLE");
  if (link === null) reasons.push("MISSING_ENTRY_LINK");
  else if (!isApprovedFedUrl(link)) reasons.push("UNSAFE_ENTRY_URL");

  const pubDate = textElement(itemXml, "pubDate");
  const publicationTimestamp = pubDate === null ? null : parseRssDate(pubDate);
  if (pubDate !== null && publicationTimestamp === null) {
    reasons.push("INVALID_RSS_PUB_DATE");
  }
  if (reasons.length > 0 || title === null || link === null) {
    return {
      index,
      reasonCodes: reasons,
      safeEntryFingerprint: fingerprint(itemXml),
    };
  }

  const guidElement = firstElement(itemXml, "guid");
  const guid = guidElement === null ? null : cleanText(guidElement.content);
  const officialIdentifier = stableGuid(
    guid,
    guidElement?.attributes ?? "",
    link,
  );
  const identityCandidates: FedIdentityCandidate[] = [
    officialIdentifier === null
      ? {
          identityBasis: "canonical_url_fallback",
          value: link,
          origin: "fed_rss_entry_link",
        }
      : {
          identityBasis: "official_identifier",
          value: `${officialIdentifier.namespace}:${officialIdentifier.value}`,
          origin: officialIdentifier.origin,
        },
  ];
  const language = normalizeExplicitLanguage(channelLanguage);
  const category = textElement(itemXml, "category");
  const description = textElement(itemXml, "description");
  const author = textElement(itemXml, "author");
  const format = new URL(link).pathname.toLowerCase().endsWith(".pdf")
    ? "pdf"
    : "html";

  return {
    sourceId: input.sourceId,
    deliveryEndpointId: input.deliveryEndpointId,
    discoveryStrategy: input.discoveryStrategy,
    scopeKey: input.scopeKey,
    artifactType: artifactTypeForScope(input.scopeKey),
    rssCategory: category,
    discoveryEvidence: [
      {
        kind: "rss",
        scopeKey: input.scopeKey,
        feedUrl: input.feedUrl,
        entryGuid: guid,
        entryLink: link,
        category,
        channelLanguage,
      },
    ],
    officialIdentifiers:
      officialIdentifier === null ? [] : [officialIdentifier],
    identityCandidates,
    resolvedIdentity: null,
    representations: [
      {
        url: link,
        format,
        mediaType: format === "pdf" ? "application/pdf" : "text/html",
        role: "primary",
        relationshipOrigin: "fed_rss_entry_link",
        discoveredVia: "rss",
        retrievalPolicy:
          format === "pdf" ? "reference_only" : "metadata_html_only",
      },
    ],
    meetingMetadata: null,
    publicationTimeEvidence:
      publicationTimestamp === null
        ? []
        : [
            {
              kind: "publication",
              timestamp: {
                value: publicationTimestamp,
                precision: "second",
                timezone: "UTC",
                origin: "fed_rss_pub_date",
              },
              precedence: 2,
              evidenceUrl: input.feedUrl,
              discoveredVia: "rss",
            },
          ],
    publicationTimeAbsenceReason:
      publicationTimestamp === null ? "rss_pub_date_not_supplied" : null,
    updateTimeEvidence: [],
    originalLanguageEvidence:
      language === null
        ? { kind: "absent", reason: "rss_language_not_supplied" }
        : {
            kind: "present",
            value: language,
            origin: "fed_rss_channel_language",
          },
    headlineEvidence: {
      kind: "present",
      value: title,
      origin: "fed_rss_title",
    },
    excerptEvidence:
      description === null
        ? { kind: "absent", reason: "rss_description_not_supplied" }
        : {
            kind: "present",
            value: description,
            origin: "fed_rss_description",
          },
    authorEvidence:
      author === null
        ? { kind: "absent", reason: "rss_author_not_supplied" }
        : { kind: "present", value: author, origin: "fed_rss_author" },
    observedAt: input.observedAt,
    retrievedAt: input.retrievedAt,
    rawMetadataReferences: [
      {
        kind: "rss_entry",
        reference: `raw:fed:rss:${responseFingerprint}:item:${String(index)}`,
        responseFingerprint,
      },
    ],
  };
}

function stableGuid(
  guid: string | null,
  attributes: string,
  link: string,
): FedOfficialIdentifier | null {
  if (guid === null) return null;
  const permalink = /\bisPermaLink\s*=\s*["']([^"']+)["']/iu.exec(
    attributes,
  )?.[1];
  const stableOpaque =
    permalink === "false" && /^FRB:[A-Za-z0-9:._-]+$/u.test(guid);
  const stablePermalink =
    permalink === "true" && guid === link && isApprovedFedUrl(guid);
  return stableOpaque || stablePermalink
    ? {
        namespace: "federal_reserve_rss_guid",
        value: guid,
        origin: "fed_rss_guid",
        stabilityPolicyVersion: "fed-rss-guid-v1",
      }
    : null;
}

function artifactTypeForScope(scopeKey: FedRssScopeKey): FedArtifactType {
  const types: Record<FedRssScopeKey, FedArtifactType> = {
    press_monetary: "monetary_policy_release",
    press_bcreg: "banking_regulatory_policy",
    press_other: "other_announcement",
    speeches: "speech",
    testimony: "testimony",
  };
  return types[scopeKey];
}

function parseRssDate(value: string): string | null {
  if (
    !/^[A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} (?:GMT|[+-]\d{4})$/u.test(
      value,
    )
  ) {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? null : parsed.toISOString();
}

function normalizeExplicitLanguage(value: string | null): string | null {
  if (value === null) return null;
  return /^en(?:-|$)/iu.test(value) ? "en" : value.toLowerCase();
}

function isApprovedFedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.hostname === "www.federalreserve.gov"
    );
  } catch {
    return false;
  }
}

function wholeElement(xml: string, tag: string): XmlElement | null {
  const elements = allElements(xml.trim(), tag);
  return elements.length === 1 ? (elements[0] ?? null) : null;
}

interface XmlElement {
  readonly attributes: string;
  readonly content: string;
}

function allElements(xml: string, tag: string): readonly XmlElement[] {
  const expression = new RegExp(
    `<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}\\s*>`,
    "giu",
  );
  return [...xml.matchAll(expression)].map((match) => ({
    attributes: match[1] ?? "",
    content: match[2] ?? "",
  }));
}

function firstElement(xml: string, tag: string): XmlElement | null {
  return allElements(xml, tag)[0] ?? null;
}

function textElement(xml: string, tag: string): string | null {
  const element = firstElement(xml, tag);
  return element === null ? null : cleanText(element.content);
}

function cleanText(value: string): string | null {
  const withoutCdata = value.replace(
    /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/u,
    "$1",
  );
  const decoded = decodeXmlEntities(withoutCdata).trim();
  return decoded.length === 0 ? null : decoded;
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(?:amp|lt|gt|quot|apos|#\d+|#x[a-f0-9]+);/giu,
    (entity) => {
      const named: Readonly<Record<string, string>> = {
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&apos;": "'",
      };
      const replacement = named[entity.toLowerCase()];
      if (replacement !== undefined) return replacement;
      const hexadecimal = entity.toLowerCase().startsWith("&#x");
      const digits = entity.slice(hexadecimal ? 3 : 2, -1);
      const codePoint = Number.parseInt(digits, hexadecimal ? 16 : 10);
      return Number.isSafeInteger(codePoint)
        ? String.fromCodePoint(codePoint)
        : entity;
    },
  );
}

function countMatches(value: string, expression: RegExp): number {
  return [...value.matchAll(expression)].length;
}

function fingerprint(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function corrupt(
  responseFingerprint: string,
  reasonCodes: readonly string[],
): FedRssParseResult {
  return { kind: "snapshot_corrupt", reasonCodes, responseFingerprint };
}
