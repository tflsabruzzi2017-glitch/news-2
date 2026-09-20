import type { UtcTimestamp } from "../../../../contracts/src/index.js";

import { normalizeUsdl } from "./identity.js";
import {
  decodeEntities,
  hash,
  isApprovedBlsUrl,
  localEasternToUtc,
  MONTH_NUMBERS,
  stripTags,
} from "./shared.js";
import type {
  BlsProgramClassification,
  BlsProgramKey,
  BlsPublicationEvidence,
  BlsReleaseEdition,
  BlsReleaseEvidence,
  BlsRepresentation,
} from "./types.js";

export type BlsReleasePageParseResult =
  | {
      readonly kind: "parsed";
      readonly release: BlsReleaseEvidence & {
        readonly publicationEvidence: readonly BlsPublicationEvidence[];
        readonly representations: readonly BlsRepresentation[];
        readonly originalLanguage: string | null;
        readonly rawMetadataReferences: readonly string[];
      };
      readonly pageFingerprint: string;
    }
  | {
      readonly kind: "malformed";
      readonly reasonCodes: readonly string[];
      readonly pageFingerprint: string;
    };

export function parseBlsReleasePage(
  html: string,
  input: { readonly sourceUrl: string; readonly retrievedAt: UtcTimestamp },
): BlsReleasePageParseResult {
  const pageFingerprint = hash(html);
  if (!isApprovedBlsUrl(input.sourceUrl)) {
    return malformed(pageFingerprint, ["UNSAFE_RELEASE_PAGE_URL"]);
  }
  const title = stripTags(
    firstMatch(html, /<title\b[^>]*>([\s\S]*?)<\/title>/iu) ?? "",
  );
  const heading = stripTags(
    firstMatch(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/iu) ?? "",
  );
  const program = programFromText(`${title} ${heading}`);
  if (program === "excluded") {
    return malformed(pageFingerprint, ["UNKNOWN_RELEASE_FAMILY"]);
  }
  const referencePeriod = parseReferencePeriod(title);
  if (referencePeriod === null) {
    return malformed(pageFingerprint, ["MISSING_OFFICIAL_REFERENCE_PERIOD"]);
  }
  const pageText = stripTags(html);
  const edition = parseEdition(program, pageText);
  const rawUsdlValues = unique(
    [...pageText.matchAll(/\bUSDL(?:-|\s)+(\d{2})\s*-\s*(\d{4})\b/giu)].map(
      (match) => match[0],
    ),
  );
  const usdlEvidence = rawUsdlValues.map((raw) => {
    const normalized = normalizeUsdl(raw);
    return normalized === null
      ? { raw, origin: "bls_release_header" }
      : { raw, normalized, origin: "bls_release_header" };
  });
  const archiveUrl = isArchiveUrl(input.sourceUrl, program)
    ? input.sourceUrl
    : null;
  const currentUrl = isCurrentUrl(input.sourceUrl, program)
    ? input.sourceUrl
    : null;
  const publicationEvidence = parseHeaderPublication(pageText, input.sourceUrl);
  const representations = parseRepresentations(
    html,
    input.sourceUrl,
    archiveUrl !== null,
  );
  const language = /<html\b[^>]*\blang=["']en(?:-[A-Za-z]+)?["']/iu.test(html)
    ? "en"
    : null;
  return {
    kind: "parsed",
    release: {
      program,
      discoveredProgram: program,
      referencePeriod,
      edition,
      usdlEvidence,
      archiveUrl,
      currentUrl,
      headline: heading.length > 0 ? heading : title,
      retrievedAt: input.retrievedAt,
      multipleCompositeCandidates: false,
      conflictingProgramEvidence: false,
      publicationEvidence,
      representations,
      originalLanguage: language,
      rawMetadataReferences: [`raw:bls:release-page:${pageFingerprint}`],
    },
    pageFingerprint,
  };
}

function programFromText(value: string): BlsProgramClassification {
  const normalized = value.toLowerCase();
  const patterns: readonly [BlsProgramKey, string][] = [
    ["empsit", "employment situation"],
    ["cpi", "consumer price index"],
    ["ppi", "producer price index"],
    ["jolts", "job openings and labor turnover survey"],
    ["eci", "employment cost index"],
    ["prod2", "productivity and costs"],
    ["ximpim", "u.s. import and export price indexes"],
  ];
  return (
    patterns.find(([, label]) => normalized.includes(label))?.[0] ?? "excluded"
  );
}

function parseReferencePeriod(title: string): string | null {
  const match = /\b(\d{4})\s+([MQ])(\d{2})\s+Results\b/iu.exec(title);
  if (match === null) return null;
  const year = match[1];
  const kind = match[2]?.toUpperCase();
  const number = Number(match[3]);
  if (year === undefined || kind === undefined || !Number.isInteger(number)) {
    return null;
  }
  if (kind === "M" && number >= 1 && number <= 12) {
    return `${year}-${String(number).padStart(2, "0")}`;
  }
  if (kind === "Q" && number >= 1 && number <= 4) {
    return `${year}-Q${String(number)}`;
  }
  return null;
}

function parseEdition(
  program: BlsProgramKey,
  pageText: string,
): BlsReleaseEdition {
  if (program !== "prod2") return "standard";
  if (
    /\b(?:First|Second|Third|Fourth) Quarter \d{4},\s*Preliminary\b/iu.test(
      pageText,
    )
  ) {
    return "preliminary";
  }
  if (
    /\b(?:First|Second|Third|Fourth) Quarter \d{4},\s*Revised\b/iu.test(
      pageText,
    )
  ) {
    return "revised";
  }
  return "standard";
}

function parseHeaderPublication(
  pageText: string,
  evidenceUrl: string,
): readonly BlsPublicationEvidence[] {
  const match =
    /\b(\d{1,2}):(\d{2})\s*([ap])\.m\.\s*\(ET\)\s*(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)?,?\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})\b/iu.exec(
      pageText,
    );
  if (match === null) return [];
  const rawHour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = match[3]?.toLowerCase();
  const month = MONTH_NUMBERS[match[4] ?? ""];
  const day = Number(match[5]);
  const year = Number(match[6]);
  if (month === undefined || rawHour < 1 || rawHour > 12) return [];
  const hour = (rawHour % 12) + (meridiem === "p" ? 12 : 0);
  const value = localEasternToUtc(year, month, day, hour, minute);
  if (value === null) return [];
  return [
    {
      precedence: 1,
      timestamp: {
        value,
        precision: "minute",
        timezone: "America/New_York",
        origin: "bls_release_header_datetime",
      },
      evidenceUrl,
    },
  ];
}

function parseRepresentations(
  html: string,
  sourceUrl: string,
  sourceIsArchive: boolean,
): readonly BlsRepresentation[] {
  const representations: BlsRepresentation[] = [
    {
      url: sourceUrl,
      format: "html",
      role: "primary",
      origin: sourceIsArchive ? "bls_archive_page" : "bls_current_page",
      identityAuthority: sourceIsArchive,
      retrievalPolicy: "metadata_html_only",
    },
  ];
  for (const match of html.matchAll(
    /<a\b[^>]*\bhref=["']([^"']+\.pdf)["'][^>]*>/giu,
  )) {
    const raw = decodeEntities(match[1] ?? "");
    const resolved = new URL(raw, sourceUrl).toString();
    if (!isApprovedBlsUrl(resolved)) continue;
    representations.push({
      url: resolved,
      format: "pdf",
      role: "alternate",
      origin: "bls_release_pdf_link",
      identityAuthority: false,
      retrievalPolicy: "reference_only",
    });
  }
  return uniqueByUrl(representations);
}

function isArchiveUrl(url: string, program: BlsProgramKey): boolean {
  return new RegExp(
    `^/news\\.release/archives/${program}_\\d{8}\\.htm$`,
    "u",
  ).test(new URL(url).pathname);
}

function isCurrentUrl(url: string, program: BlsProgramKey): boolean {
  return new URL(url).pathname === `/news.release/${program}.nr0.htm`;
}

function firstMatch(value: string, expression: RegExp): string | null {
  return expression.exec(value)?.[1] ?? null;
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function uniqueByUrl(
  values: readonly BlsRepresentation[],
): readonly BlsRepresentation[] {
  const seen = new Set<string>();
  return values.filter(({ url }) => {
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  });
}

function malformed(
  pageFingerprint: string,
  reasonCodes: readonly string[],
): BlsReleasePageParseResult {
  return { kind: "malformed", reasonCodes, pageFingerprint };
}
