import type { UtcTimestamp } from "../../../../contracts/src/index.js";

import { decodeEntities, hash, isApprovedBlsUrl, stripTags } from "./shared.js";
import type {
  BlsAtomItem,
  BlsAtomParseResult,
  BlsMalformedItem,
  BlsProgramKey,
} from "./types.js";

export interface ParseBlsAtomInput {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly program: BlsProgramKey;
  readonly feedUrl: string;
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
}

export function parseBlsAtomSnapshot(
  xml: string,
  input: ParseBlsAtomInput,
): BlsAtomParseResult {
  const responseFingerprint = hash(xml);
  if (!isApprovedBlsUrl(input.feedUrl)) {
    return corrupt(responseFingerprint, ["UNSAFE_FEED_URL"]);
  }
  const trimmed = xml.trim();
  const feed = /^<\?xml[^>]*>\s*<feed\b([^>]*)>([\s\S]*)<\/feed>\s*$/iu.exec(
    trimmed,
  );
  if (feed === null) {
    return corrupt(responseFingerprint, ["INVALID_ATOM_FEED_STRUCTURE"]);
  }
  const namespace = /\bxmlns=["']([^"']+)["']/iu.exec(feed[1] ?? "")?.[1];
  if (namespace !== "http://www.w3.org/2005/Atom") {
    return corrupt(responseFingerprint, ["INVALID_ATOM_NAMESPACE"]);
  }
  const content = feed[2] ?? "";
  const entries = allElements(content, "entry");
  if (countMatches(content, /<entry\b/giu) !== entries.length) {
    return corrupt(responseFingerprint, ["INVALID_ATOM_ENTRY_STRUCTURE"]);
  }
  const feedWithoutEntries = content.replace(
    /<entry\b[\s\S]*?<\/entry>/giu,
    "",
  );
  const feedId = textElement(feedWithoutEntries, "id");
  const feedTitle = textElement(feedWithoutEntries, "title");
  if (feedId !== `bls.gov:feed:${input.program}` || feedTitle === null) {
    return corrupt(responseFingerprint, ["ATOM_FEED_IDENTITY_CONFLICT"]);
  }

  const items: BlsAtomItem[] = [];
  const malformedItems: BlsMalformedItem[] = [];
  for (const [index, entry] of entries.entries()) {
    const parsed = parseEntry(entry, index, input, responseFingerprint);
    if ("reasonCodes" in parsed) malformedItems.push(parsed);
    else items.push(parsed);
  }
  return {
    kind: "enumerated",
    feed: {
      id: feedId,
      title: feedTitle,
      namespace: "http://www.w3.org/2005/Atom",
    },
    items,
    malformedItems,
    responseFingerprint,
  };
}

function parseEntry(
  xml: string,
  index: number,
  input: ParseBlsAtomInput,
  responseFingerprint: string,
): BlsAtomItem | BlsMalformedItem {
  const reasons: string[] = [];
  const title = textElement(xml, "title");
  const atomId = textElement(xml, "id");
  const published = textElement(xml, "published");
  const link = /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/iu.exec(xml)?.[1];
  if (title === null) reasons.push("MISSING_ATOM_TITLE");
  if (atomId === null) reasons.push("MISSING_ATOM_ID");
  if (link === undefined) reasons.push("MISSING_ATOM_LINK");
  else if (!isApprovedBlsUrl(link)) reasons.push("UNSAFE_ATOM_LINK");
  else if (archiveProgram(link) !== input.program) {
    reasons.push("ATOM_PROGRAM_LINK_CONFLICT");
  }
  const publication = published === null ? null : parseAtomTimestamp(published);
  if (published === null) reasons.push("MISSING_ATOM_PUBLISHED");
  else if (publication === null) reasons.push("INVALID_ATOM_PUBLISHED");
  if (
    reasons.length > 0 ||
    title === null ||
    atomId === null ||
    link === undefined ||
    publication === null
  ) {
    return {
      index,
      reasonCodes: reasons,
      safeItemFingerprint: hash(xml),
    };
  }
  return {
    program: input.program,
    atomId,
    headline: title,
    summary: textElement(xml, "content"),
    archiveUrl: link,
    publicationEvidence: publication,
    observedAt: input.observedAt,
    retrievedAt: input.retrievedAt,
    identityEvidence: [
      {
        kind: "atom_id",
        value: atomId,
        origin: "bls_atom_id",
        identityAuthority: false,
      },
      {
        kind: "archive_url",
        value: link,
        origin: "bls_atom_link",
        identityAuthority: true,
      },
    ],
    rawMetadataReference: `raw:bls:atom:${responseFingerprint}:entry:${String(index)}`,
  };
}

function parseAtomTimestamp(value: string) {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/u.exec(
      value,
    );
  if (match === null) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) return null;
  return {
    value: parsed.toISOString(),
    precision:
      match[2] === undefined ? ("second" as const) : ("millisecond" as const),
    timezone: match[3] ?? "UTC",
    origin: "bls_atom_published",
  };
}

function archiveProgram(url: string): string | null {
  const path = new URL(url).pathname;
  return (
    /\/news\.release\/archives\/([a-z0-9]+)_\d{8}\.htm$/iu.exec(path)?.[1] ??
    null
  );
}

function allElements(xml: string, tag: string): readonly string[] {
  const expression = new RegExp(
    `<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`,
    "giu",
  );
  return [...xml.matchAll(expression)].map((match) => match[1] ?? "");
}

function textElement(xml: string, tag: string): string | null {
  const value = allElements(xml, tag)[0];
  return value === undefined ? null : stripTags(decodeEntities(value));
}

function countMatches(value: string, expression: RegExp): number {
  return [...value.matchAll(expression)].length;
}

function corrupt(
  responseFingerprint: string,
  reasonCodes: readonly string[],
): BlsAtomParseResult {
  return { kind: "snapshot_corrupt", reasonCodes, responseFingerprint };
}
