import { classifyBeaRelease } from "./classifier.js";
import { resolveBeaCorrection } from "./correction.js";
import {
  approvedBeaUrl,
  normalizeOfficialNumber,
  stripTags,
} from "./shared.js";
import type {
  BeaPublicationEvidence,
  BeaReleaseNumberEvidence,
  BeaReleasePage,
  BeaRepresentation,
} from "./types.js";

export type BeaPageParseResult =
  | { readonly kind: "parsed"; readonly page: BeaReleasePage }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] };

export function parseBeaReleasePage(
  html: string,
  context: {
    readonly retrievedAt: string;
    readonly rawMetadataReference: string;
  },
): BeaPageParseResult {
  const canonicalRaw =
    /<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/iu.exec(html)?.[1];
  const canonicalUrl =
    canonicalRaw === undefined ? null : approvedBeaUrl(canonicalRaw);
  const headlines = [...html.matchAll(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/giu)]
    .map((match) => stripTags(match[1] ?? ""))
    .filter((value) => value !== "");
  const headline =
    headlines.find(
      (candidate) => classifyBeaRelease(candidate).family !== "excluded",
    ) ?? null;
  if (
    canonicalUrl === null ||
    !/^https:\/\/www\.bea\.gov\/news\/\d{4}\/[a-z0-9-]+$/u.test(canonicalUrl) ||
    headline === null
  ) {
    return {
      kind: "quarantine",
      reasonCodes: ["INVALID_BEA_RELEASE_PAGE_IDENTITY"],
    };
  }
  const classification = classifyBeaRelease(headline);
  if (classification.family === "excluded" || classification.edition === null) {
    return { kind: "quarantine", reasonCodes: ["NON_ALLOWLISTED_BEA_RELEASE"] };
  }
  const text = stripTags(html);
  const beaNumbers = extractNumbers(text, "BEA");
  const censusNumbers = extractNumbers(text, "CB");
  const normalizedBeaNumbers = normalizeNumbers(beaNumbers, "BEA");
  const releaseNumber = uniqueNumber(
    beaNumbers,
    "BEA",
    "bea_release_page_number",
  );
  const censusReleaseNumber = uniqueNumber(
    censusNumbers,
    "CB",
    "bea_joint_release_page_number",
  );
  const headerText =
    /EMBARGOED UNTIL RELEASE AT\s+\d{1,2}:\d{2}\s*(?:a\.m\.|p\.m\.)\s+(?:EDT|EST),\s*(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+\s+\d{1,2},\s+\d{4}/iu.exec(
      text,
    )?.[0] ?? null;
  const headerTimestamp =
    headerText === null ? null : parseReleaseHeader(headerText);
  const publicationEvidence: BeaPublicationEvidence[] = [];
  if (headerTimestamp !== null) {
    publicationEvidence.push({
      precedence: 1,
      timestamp: {
        value: headerTimestamp,
        precision: "minute",
        timezone: "UTC",
        origin: "bea_release_header_datetime",
      },
      evidenceUrl: canonicalUrl,
    });
  }
  const pdfs = unique(
    [...html.matchAll(/href=["']([^"']+\.pdf)["']/giu)]
      .map((match) => approvedBeaUrl(match[1] ?? ""))
      .filter((value): value is string => value !== null),
  );
  const representations: BeaRepresentation[] = [
    {
      url: canonicalUrl,
      format: "html",
      role: "primary",
      origin: "bea_canonical_link",
      retrievalPolicy: "metadata_html_only",
    },
    ...pdfs.map(
      (url): BeaRepresentation => ({
        url,
        format: "pdf",
        role: "alternate",
        origin: "bea_release_page_pdf_link",
        retrievalPolicy: "reference_only",
      }),
    ),
  ];
  const jointTrade = classification.family.startsWith("international_trade_");
  return {
    kind: "parsed",
    page: {
      family: classification.family,
      edition: classification.edition,
      referencePeriodSet: classification.referencePeriodSet,
      releaseNumber,
      releaseNumberConflict: normalizedBeaNumbers.length > 1,
      censusReleaseNumber,
      canonicalUrl,
      multipleCompositeCandidates: false,
      headline,
      retrievedAt: context.retrievedAt,
      combinedComponents: classification.combinedComponents,
      officialPublishers: jointTrade ? ["bea", "census"] : ["bea"],
      publicationEvidence,
      pagePublishedEvidence: null,
      representations,
      rawMetadataReferences: [context.rawMetadataReference],
      originalLanguage: "en",
      correction: resolveBeaCorrection(html),
    },
  };
}

function extractNumbers(text: string, prefix: "BEA" | "CB"): string[] {
  return unique(
    [
      ...text.matchAll(
        new RegExp(`\\b${prefix}\\s+\\d{2}[—–-]\\d{1,4}\\b`, "giu"),
      ),
    ].map(([value]) => value),
  );
}

function uniqueNumber(
  values: readonly string[],
  prefix: "BEA" | "CB",
  origin: string,
): BeaReleaseNumberEvidence | null {
  const normalizedValues = normalizeNumbers(values, prefix);
  if (normalizedValues.length !== 1) return null;
  const raw = values[0];
  const normalized = normalizedValues[0] ?? null;
  return raw === undefined || normalized === null
    ? null
    : { raw, normalized, origin };
}

function normalizeNumbers(
  values: readonly string[],
  prefix: "BEA" | "CB",
): string[] {
  return unique(
    values
      .map((value) => normalizeOfficialNumber(value, prefix))
      .filter((value): value is string => value !== null),
  );
}

function parseReleaseHeader(value: string): string | null {
  const match =
    /(\d{1,2}):(\d{2})\s*(a\.m\.|p\.m\.)\s+(EDT|EST),\s*(?:[A-Za-z]+),?\s+([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})/iu.exec(
      value,
    );
  if (match === null) return null;
  const months: Record<string, number> = {
    january: 1,
    february: 2,
    march: 3,
    april: 4,
    may: 5,
    june: 6,
    july: 7,
    august: 8,
    september: 9,
    october: 10,
    november: 11,
    december: 12,
  };
  const month = months[match[5]?.toLowerCase() ?? ""];
  let hour = Number(match[1]);
  if (/p\.m\./iu.test(match[3] ?? "") && hour < 12) hour += 12;
  if (/a\.m\./iu.test(match[3] ?? "") && hour === 12) hour = 0;
  if (month === undefined) return null;
  const offset = match[4]?.toUpperCase() === "EDT" ? 4 : 5;
  const date = new Date(
    Date.UTC(
      Number(match[7]),
      month - 1,
      Number(match[6]),
      hour + offset,
      Number(match[2]),
    ),
  );
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
