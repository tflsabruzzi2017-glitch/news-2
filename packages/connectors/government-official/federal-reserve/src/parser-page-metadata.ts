import { createHash } from "node:crypto";

import type {
  FedArtifactPageMetadata,
  FedArtifactPageMetadataResult,
  FedArtifactRepresentation,
  FedPublicationTimeEvidence,
  FedSafeUrlDiagnostic,
  FedUpdateTimeEvidence,
  FedUrlEvidenceType,
  FedUrlValidatorReason,
} from "./types.js";
import { createFedSafeUrlDiagnostic } from "./safe-diagnostics.js";

export interface ParseFedArtifactPageInput {
  readonly requestedUrl: string | null;
  readonly finalUrl: string | null;
  readonly retrievedAt: string;
}

export function parseFedArtifactPageMetadata(
  html: string,
  input: ParseFedArtifactPageInput,
): FedArtifactPageMetadataResult {
  const safePageFingerprint = fingerprint(html);
  const pageUrl = resolvePageUrlEvidence(html, input);
  if (pageUrl.kind === "malformed") {
    return {
      kind: "malformed",
      reasonCodes: [pageUrl.reasonCode],
      safePageFingerprint,
      urlDiagnostics: pageUrl.urlDiagnostics,
    };
  }
  const { canonicalUrl, origin: canonicalUrlOrigin, urlWarnings } = pageUrl;

  const publication = extractPublicationEvidence(html, canonicalUrl);
  const update = extractUpdateEvidence(html, canonicalUrl);
  if (publication.kind === "invalid") {
    return {
      kind: "malformed",
      reasonCodes: ["INVALID_PAGE_RELEASE_DATETIME"],
      safePageFingerprint,
      urlDiagnostics: [],
    };
  }
  if (update.kind === "invalid") {
    return {
      kind: "malformed",
      reasonCodes: ["INVALID_PAGE_UPDATE_DATETIME"],
      safePageFingerprint,
      urlDiagnostics: [],
    };
  }

  const representations: FedArtifactRepresentation[] = [
    {
      url: canonicalUrl,
      format: "html",
      mediaType: "text/html",
      role: "primary",
      relationshipOrigin: canonicalUrlOrigin,
      discoveredVia: "artifact_page",
      retrievalPolicy: "metadata_html_only",
    },
  ];
  let ignoredExternalRepresentationCount = 0;
  const resolutionBase = input.finalUrl ?? input.requestedUrl ?? canonicalUrl;
  for (const link of findLinks(html, "alternate")) {
    const url = resolveApprovedFedUrl(link.href, resolutionBase);
    if (url === null) {
      ignoredExternalRepresentationCount += 1;
      continue;
    }
    const format = link.type === "application/pdf" ? "pdf" : "other";
    representations.push({
      url,
      format,
      mediaType: link.type,
      role: "alternate",
      relationshipOrigin: "fed_page_explicit_alternate_link",
      discoveredVia: "artifact_page",
      retrievalPolicy: "reference_only",
    });
  }

  const language =
    /<html\b[^>]*\blang=["']([^"']+)["']/iu.exec(html)?.[1] ?? null;
  const title = clean(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu.exec(html)?.[1]);
  const author = findMeta(html, "author");
  return {
    kind: "parsed",
    canonicalUrl,
    canonicalUrlOrigin,
    representations,
    publicationTimeEvidence:
      publication.kind === "present" ? publication.evidence : null,
    updateTimeEvidence: update.kind === "present" ? update.evidence : null,
    languageEvidence:
      language === null
        ? { kind: "absent", reason: "page_language_not_supplied" }
        : {
            kind: "present",
            value: /^en(?:-|$)/iu.test(language)
              ? "en"
              : language.toLowerCase(),
            origin: "fed_artifact_page_html_lang",
          },
    headlineEvidence:
      title === null
        ? { kind: "absent", reason: "page_title_not_supplied" }
        : {
            kind: "present",
            value: decodeHtml(title),
            origin: "fed_artifact_page_title",
          },
    authorEvidence:
      author === null
        ? { kind: "absent", reason: "page_author_not_supplied" }
        : {
            kind: "present",
            value: author,
            origin: "fed_artifact_page_author",
          },
    ignoredExternalRepresentationCount,
    urlWarnings,
    rawMetadataReference: {
      kind: "artifact_page_metadata",
      reference: `raw:fed:page-metadata:${safePageFingerprint}`,
      responseFingerprint: safePageFingerprint,
    },
  };
}

type EvidenceExtraction<T> =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" }
  | { readonly kind: "present"; readonly evidence: T };

function extractPublicationEvidence(
  html: string,
  evidenceUrl: string,
): EvidenceExtraction<FedPublicationTimeEvidence> {
  const explicitMeta = findMeta(html, "fed:release-datetime");
  if (explicitMeta !== null) {
    const timestamp = parseExplicitDateTime(explicitMeta);
    return timestamp === null
      ? { kind: "invalid" }
      : {
          kind: "present",
          evidence: {
            kind: "publication",
            timestamp: {
              value: timestamp,
              precision: "second",
              timezone: "UTC",
              origin: "fed_artifact_page_release_datetime",
            },
            precedence: 1,
            evidenceUrl,
            discoveredVia: "artifact_page",
          },
        };
  }

  const articleDateText = findImmediateTextByClass(html, "article__time");
  const articleDate = parsePageDate(articleDateText);
  if (articleDateText !== null && articleDate === null) {
    return { kind: "invalid" };
  }
  const releaseTimeText = findImmediateTextByClass(html, "releaseTime");
  if (releaseTimeText !== null) {
    const timestamp = parseReleaseTimeWithDate(releaseTimeText, articleDate);
    return timestamp === null
      ? { kind: "invalid" }
      : publicationAtSecond(timestamp, evidenceUrl);
  }

  const standaloneRelease = isProjectionPage(evidenceUrl)
    ? findStandaloneReleaseParagraph(html)
    : null;
  if (standaloneRelease !== null) {
    const timestamp = parseStandaloneReleaseDateTime(standaloneRelease);
    return timestamp === null
      ? { kind: "invalid" }
      : publicationAtSecond(timestamp, evidenceUrl);
  }

  return articleDate === null
    ? { kind: "absent" }
    : {
        kind: "present",
        evidence: {
          kind: "publication",
          timestamp: {
            value: articleDate,
            precision: "day",
            timezone: "America/New_York",
            origin: "fed_artifact_page_article_date",
          },
          precedence: 1,
          evidenceUrl,
          discoveredVia: "artifact_page",
        },
      };
}

function publicationAtSecond(
  timestamp: string,
  evidenceUrl: string,
): EvidenceExtraction<FedPublicationTimeEvidence> {
  return {
    kind: "present",
    evidence: {
      kind: "publication",
      timestamp: {
        value: timestamp,
        precision: "second",
        timezone: "UTC",
        origin: "fed_artifact_page_release_datetime",
      },
      precedence: 1,
      evidenceUrl,
      discoveredVia: "artifact_page",
    },
  };
}

function extractUpdateEvidence(
  html: string,
  evidenceUrl: string,
): EvidenceExtraction<FedUpdateTimeEvidence> {
  const explicitMeta = findMeta(html, "fed:last-update-datetime");
  if (explicitMeta !== null) {
    const timestamp = parseExplicitDateTime(explicitMeta);
    return timestamp === null
      ? { kind: "invalid" }
      : {
          kind: "present",
          evidence: {
            kind: "update",
            timestamp: {
              value: timestamp,
              precision: "second",
              timezone: "UTC",
              origin: "fed_artifact_page_last_update",
            },
            evidenceUrl,
            discoveredVia: "artifact_page",
          },
        };
  }
  const lastUpdateText = findElementTextById(html, "lastUpdate");
  if (lastUpdateText === null) return { kind: "absent" };
  const timestamp = parsePageDate(
    normalizeText(lastUpdateText).replace(/^Last Update:\s*/iu, ""),
  );
  return timestamp === null
    ? { kind: "invalid" }
    : {
        kind: "present",
        evidence: {
          kind: "update",
          timestamp: {
            value: timestamp,
            precision: "day",
            timezone: "America/New_York",
            origin: "fed_artifact_page_last_update",
          },
          evidenceUrl,
          discoveredVia: "artifact_page",
        },
      };
}

function parseExplicitDateTime(value: string | null): string | null {
  if (
    value === null ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
  )
    return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

interface LinkMetadata {
  readonly href: string;
  readonly type: string | null;
}

type PageUrlOrigin = FedArtifactPageMetadata["canonicalUrlOrigin"];

type PageUrlResult =
  | {
      readonly kind: "resolved";
      readonly canonicalUrl: string;
      readonly origin: PageUrlOrigin;
      readonly urlWarnings: readonly FedSafeUrlDiagnostic[];
    }
  | {
      readonly kind: "malformed";
      readonly reasonCode: string;
      readonly urlDiagnostics: readonly FedSafeUrlDiagnostic[];
    };

function resolvePageUrlEvidence(
  html: string,
  input: ParseFedArtifactPageInput,
): PageUrlResult {
  const requested = validateOptionalAbsoluteUrl(input.requestedUrl);
  if (requested.kind === "invalid") {
    return malformedPageUrl(
      "UNSAFE_REQUESTED_PAGE_URL",
      "requested_url",
      requested,
      null,
      null,
    );
  }
  const final = validateOptionalAbsoluteUrl(input.finalUrl);
  if (final.kind === "invalid") {
    return malformedPageUrl(
      "UNSAFE_FINAL_PAGE_URL",
      "final_response_url",
      final,
      requested.value,
      null,
    );
  }
  const base = final.value ?? requested.value;
  const canonicalValue = findLink(html, "canonical")?.href ?? null;
  const canonical = validateOptionalDocumentUrl(canonicalValue, base);
  if (canonical.kind === "invalid") {
    return malformedPageUrl(
      "UNSAFE_CANONICAL_URL",
      "canonical",
      canonical,
      requested.value,
      final.value,
    );
  }
  const openGraphValue = findMetaProperty(html, "og:url");
  const openGraph = validateOptionalDocumentUrl(openGraphValue, base);
  const urlWarnings: FedSafeUrlDiagnostic[] = [];
  if (openGraph.kind === "invalid") {
    urlWarnings.push(
      createFedSafeUrlDiagnostic({
        evidenceType: "og_url",
        validatorReason: openGraph.reason,
        rejectedValue: openGraph.rawValue,
        validatedRequestedUrl: requested.value,
        validatedFinalUrl: final.value,
      }),
    );
  }

  const transportEvidence = final.value ?? requested.value;
  const openGraphResolved = openGraph.kind === "valid" ? openGraph.value : null;
  if (
    transportEvidence !== null &&
    canonical.value !== null &&
    canonical.value !== transportEvidence
  ) {
    return malformedConflict(
      "canonical",
      canonical.value,
      requested.value,
      final.value,
    );
  }
  const selected = canonical.value ?? transportEvidence;
  if (
    openGraphResolved !== null &&
    selected !== null &&
    openGraphResolved !== selected
  ) {
    urlWarnings.push(
      createFedSafeUrlDiagnostic({
        evidenceType: "og_url",
        validatorReason: "conflicting_evidence",
        rejectedValue: openGraphValue,
        validatedRequestedUrl: requested.value,
        validatedFinalUrl: final.value,
      }),
    );
  }
  if (canonical.value !== null) {
    return {
      kind: "resolved",
      canonicalUrl: canonical.value,
      origin: "fed_page_canonical_link",
      urlWarnings,
    };
  }
  if (final.value !== null) {
    return {
      kind: "resolved",
      canonicalUrl: final.value,
      origin: "fed_page_final_response_url",
      urlWarnings,
    };
  }
  if (requested.value !== null) {
    return {
      kind: "resolved",
      canonicalUrl: requested.value,
      origin: "fed_page_requested_url",
      urlWarnings,
    };
  }
  return {
    kind: "malformed",
    reasonCode: "MISSING_TRUSTWORTHY_PAGE_URL",
    urlDiagnostics: [
      createFedSafeUrlDiagnostic({
        evidenceType: "requested_url",
        validatorReason: "missing_evidence",
        rejectedValue: null,
        validatedRequestedUrl: null,
        validatedFinalUrl: null,
      }),
    ],
  };
}

type OptionalUrlValidation =
  | { readonly kind: "valid"; readonly value: string | null }
  | {
      readonly kind: "invalid";
      readonly reason: FedUrlValidatorReason;
      readonly rawValue: string;
    };

function validateOptionalAbsoluteUrl(
  value: string | null,
): OptionalUrlValidation {
  if (value === null) return { kind: "valid", value: null };
  return validateFedUrl(value, null);
}

function validateOptionalDocumentUrl(
  value: string | null,
  baseUrl: string | null,
): OptionalUrlValidation {
  if (value === null) return { kind: "valid", value: null };
  return validateFedUrl(value, baseUrl);
}

function malformedPageUrl(
  reasonCode: string,
  evidenceType: FedUrlEvidenceType,
  invalid: Extract<OptionalUrlValidation, { readonly kind: "invalid" }>,
  validatedRequestedUrl: string | null,
  validatedFinalUrl: string | null,
): PageUrlResult {
  return {
    kind: "malformed",
    reasonCode,
    urlDiagnostics: [
      createFedSafeUrlDiagnostic({
        evidenceType,
        validatorReason: invalid.reason,
        rejectedValue: invalid.rawValue,
        validatedRequestedUrl,
        validatedFinalUrl,
      }),
    ],
  };
}

function malformedConflict(
  evidenceType: FedUrlEvidenceType,
  rejectedValue: string,
  validatedRequestedUrl: string | null,
  validatedFinalUrl: string | null,
): PageUrlResult {
  return {
    kind: "malformed",
    reasonCode: "CONFLICTING_PAGE_URL_EVIDENCE",
    urlDiagnostics: [
      createFedSafeUrlDiagnostic({
        evidenceType,
        validatorReason: "conflicting_evidence",
        rejectedValue,
        validatedRequestedUrl,
        validatedFinalUrl,
      }),
    ],
  };
}

function validateFedUrl(
  value: string,
  baseUrl: string | null,
): OptionalUrlValidation {
  if (hasUnsafeRawPath(value)) {
    return { kind: "invalid", reason: "traversal", rawValue: value };
  }
  let url: URL;
  try {
    url = baseUrl === null ? new URL(value) : new URL(value, baseUrl);
  } catch {
    return { kind: "invalid", reason: "parse_failure", rawValue: value };
  }
  if (url.protocol !== "https:") {
    return { kind: "invalid", reason: "invalid_scheme", rawValue: value };
  }
  if (url.username !== "" || url.password !== "") {
    return { kind: "invalid", reason: "credentials", rawValue: value };
  }
  if (url.hostname !== "www.federalreserve.gov") {
    return { kind: "invalid", reason: "external_host", rawValue: value };
  }
  if (url.hash !== "") {
    return { kind: "invalid", reason: "fragment", rawValue: value };
  }
  if (!approvedArtifactPath(url.pathname)) {
    return { kind: "invalid", reason: "unapproved_path", rawValue: value };
  }
  return { kind: "valid", value: url.href };
}

function findLink(html: string, relationship: string): LinkMetadata | null {
  return findLinks(html, relationship)[0] ?? null;
}

function findLinks(
  html: string,
  relationship: string,
): readonly LinkMetadata[] {
  return [...html.matchAll(/<link\b([^>]*)>/giu)].flatMap((match) => {
    const attributes = parseAttributes(match[1] ?? "");
    const rel = attributes.rel?.toLowerCase().split(/\s+/u) ?? [];
    const href = clean(attributes.href);
    if (!rel.includes(relationship) || href === null) return [];
    return [{ href, type: clean(attributes.type) }];
  });
}

function findMeta(html: string, name: string): string | null {
  for (const match of html.matchAll(/<meta\b([^>]*)>/giu)) {
    const attributes = parseAttributes(match[1] ?? "");
    if (attributes.name?.toLowerCase() === name.toLowerCase()) {
      return clean(attributes.content);
    }
  }
  return null;
}

function findMetaProperty(html: string, property: string): string | null {
  for (const match of html.matchAll(/<meta\b([^>]*)>/giu)) {
    const attributes = parseAttributes(match[1] ?? "");
    if (attributes.property?.toLowerCase() === property.toLowerCase()) {
      return clean(attributes.content);
    }
  }
  return null;
}

function parseAttributes(value: string): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [
      ...value.matchAll(
        /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*["']([^"']*)["']/gu,
      ),
    ].map((match) => [
      match[1]?.toLowerCase() ?? "",
      decodeHtml(match[2] ?? ""),
    ]),
  );
}

function resolveApprovedFedUrl(
  value: string,
  baseUrl: string | null,
): string | null {
  if (hasUnsafeRawPath(value)) return null;
  try {
    const url = baseUrl === null ? new URL(value) : new URL(value, baseUrl);
    return isApprovedFedUrl(url.href) ? url.href : null;
  } catch {
    return null;
  }
}

function isApprovedFedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "www.federalreserve.gov" &&
      url.username === "" &&
      url.password === "" &&
      url.hash === "" &&
      approvedArtifactPath(url.pathname)
    );
  } catch {
    return false;
  }
}

function approvedArtifactPath(pathname: string): boolean {
  return [
    "/monetarypolicy/",
    "/newsevents/pressreleases/",
    "/newsevents/speech/",
    "/newsevents/testimony/",
  ].some((prefix) => pathname.startsWith(prefix));
}

function isProjectionPage(value: string): boolean {
  return /^\/monetarypolicy\/fomcprojtabl[^/]*\.html?$/iu.test(
    new URL(value).pathname,
  );
}

function hasUnsafeRawPath(value: string): boolean {
  if (/\\|%2f|%5c/iu.test(value)) return true;
  const withoutQuery = value.split(/[?#]/u, 1)[0] ?? "";
  const path = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(withoutQuery)
    ? (/^([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*)(\/.*)?$/u.exec(
        withoutQuery,
      )?.[2] ?? "/")
    : withoutQuery;
  return path.split("/").some((segment) => {
    const expanded = segment.replace(/%2e/giu, ".");
    return expanded === "." || expanded === "..";
  });
}

function findImmediateTextByClass(
  html: string,
  className: string,
): string | null {
  for (const match of html.matchAll(
    /<([A-Za-z][A-Za-z0-9]*)\b([^>]*)>([^<]*)/gu,
  )) {
    const attributes = parseAttributes(match[2] ?? "");
    if ((attributes.class ?? "").split(/\s+/u).includes(className)) {
      return normalizeText(match[3] ?? "");
    }
  }
  return null;
}

function findElementTextById(html: string, id: string): string | null {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(
    `<([A-Za-z][A-Za-z0-9]*)\\b([^>]*\\bid=["']${escaped}["'][^>]*)>([\\s\\S]*?)<\\/\\1\\s*>`,
    "iu",
  ).exec(html);
  return match === null ? null : normalizeText(stripTags(match[3] ?? ""));
}

function findStandaloneReleaseParagraph(html: string): string | null {
  for (const match of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/giu)) {
    const text = normalizeText(stripTags(match[1] ?? ""));
    if (/^For release at\b/iu.test(text)) return text;
  }
  return null;
}

const pageMonths = new Map<string, number>([
  ["january", 1],
  ["february", 2],
  ["march", 3],
  ["april", 4],
  ["may", 5],
  ["june", 6],
  ["july", 7],
  ["august", 8],
  ["september", 9],
  ["october", 10],
  ["november", 11],
  ["december", 12],
]);

function parsePageDate(value: string | null): string | null {
  if (value === null) return null;
  const match = /^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})$/u.exec(
    normalizeText(value),
  );
  if (match === null) return null;
  const month = pageMonths.get((match[1] ?? "").toLowerCase());
  if (month === undefined) return null;
  const year = match[3] ?? "";
  const result = `${year}-${String(month).padStart(2, "0")}-${String(
    Number(match[2]),
  ).padStart(2, "0")}`;
  const date = new Date(`${result}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) &&
    date.toISOString().slice(0, 10) === result
    ? result
    : null;
}

function parseReleaseTimeWithDate(
  value: string,
  date: string | null,
): string | null {
  if (date === null) return null;
  const match =
    /^For release at\s+(\d{1,2}):(\d{2})\s+([ap])\.m\.\s*,?\s*(EST|EDT)$/iu.exec(
      normalizeText(value),
    );
  return match === null ? null : easternDateTime(date, match);
}

function parseStandaloneReleaseDateTime(value: string): string | null {
  const match =
    /^For release at\s+(\d{1,2}):(\d{2})\s+([ap])\.m\.\s*,?\s*(EST|EDT)\s*,?\s*([A-Za-z]+\s+\d{1,2},\s+\d{4})$/iu.exec(
      normalizeText(value),
    );
  if (match === null) return null;
  const date = parsePageDate(match[5] ?? null);
  return date === null ? null : easternDateTime(date, match);
}

function easternDateTime(date: string, match: RegExpExecArray): string | null {
  const hour12 = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = (match[3] ?? "").toLowerCase();
  const zone = (match[4] ?? "").toUpperCase();
  if (
    hour12 < 1 ||
    hour12 > 12 ||
    minute < 0 ||
    minute > 59 ||
    !["a", "p"].includes(meridiem) ||
    !["EST", "EDT"].includes(zone)
  ) {
    return null;
  }
  const hour24 = (hour12 % 12) + (meridiem === "p" ? 12 : 0);
  const offsetHours = zone === "EST" ? 5 : 4;
  const timestamp = new Date(
    `${date}T${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`,
  );
  return Number.isNaN(timestamp.valueOf())
    ? null
    : new Date(
        timestamp.valueOf() + offsetHours * 60 * 60 * 1000,
      ).toISOString();
}

function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/gu, " "));
}

function normalizeText(value: string): string {
  return decodeHtml(value).replace(/\s+/gu, " ").trim();
}

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? null : trimmed;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/giu, "&")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'");
}

function fingerprint(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}
