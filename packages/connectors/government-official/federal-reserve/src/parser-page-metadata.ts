import { createHash } from "node:crypto";

import type {
  FedArtifactPageMetadataResult,
  FedArtifactRepresentation,
  FedPublicationTimeEvidence,
  FedUpdateTimeEvidence,
} from "./types.js";

export interface ParseFedArtifactPageInput {
  readonly pageUrl: string;
  readonly retrievedAt: string;
}

export function parseFedArtifactPageMetadata(
  html: string,
  input: ParseFedArtifactPageInput,
): FedArtifactPageMetadataResult {
  const safePageFingerprint = fingerprint(html);
  if (!isApprovedFedUrl(input.pageUrl)) {
    return {
      kind: "malformed",
      reasonCodes: ["UNSAFE_PAGE_URL"],
      safePageFingerprint,
    };
  }
  const canonicalValue = findLink(html, "canonical")?.href ?? null;
  if (canonicalValue === null) {
    return {
      kind: "malformed",
      reasonCodes: ["MISSING_CANONICAL_URL"],
      safePageFingerprint,
    };
  }
  const canonicalUrl = resolveApprovedFedUrl(canonicalValue, input.pageUrl);
  if (canonicalUrl === null) {
    return {
      kind: "malformed",
      reasonCodes: ["UNSAFE_CANONICAL_URL"],
      safePageFingerprint,
    };
  }

  const release = findMeta(html, "fed:release-datetime");
  const update = findMeta(html, "fed:last-update-datetime");
  const publicationTimeEvidence = parsePublicationEvidence(
    release,
    canonicalUrl,
  );
  const updateTimeEvidence = parseUpdateEvidence(update, canonicalUrl);
  if (release !== null && publicationTimeEvidence === null) {
    return {
      kind: "malformed",
      reasonCodes: ["INVALID_PAGE_RELEASE_DATETIME"],
      safePageFingerprint,
    };
  }
  if (update !== null && updateTimeEvidence === null) {
    return {
      kind: "malformed",
      reasonCodes: ["INVALID_PAGE_UPDATE_DATETIME"],
      safePageFingerprint,
    };
  }

  const representations: FedArtifactRepresentation[] = [
    {
      url: canonicalUrl,
      format: "html",
      mediaType: "text/html",
      role: "primary",
      relationshipOrigin: "fed_page_canonical_link",
      discoveredVia: "artifact_page",
      retrievalPolicy: "metadata_html_only",
    },
  ];
  let ignoredExternalRepresentationCount = 0;
  for (const link of findLinks(html, "alternate")) {
    const url = resolveApprovedFedUrl(link.href, input.pageUrl);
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
    representations,
    publicationTimeEvidence,
    updateTimeEvidence,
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
    rawMetadataReference: {
      kind: "artifact_page_metadata",
      reference: `raw:fed:page-metadata:${safePageFingerprint}`,
      responseFingerprint: safePageFingerprint,
    },
  };
}

function parsePublicationEvidence(
  value: string | null,
  evidenceUrl: string,
): FedPublicationTimeEvidence | null {
  const timestamp = parseExplicitDateTime(value);
  return timestamp === null
    ? null
    : {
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
      };
}

function parseUpdateEvidence(
  value: string | null,
  evidenceUrl: string,
): FedUpdateTimeEvidence | null {
  const timestamp = parseExplicitDateTime(value);
  return timestamp === null
    ? null
    : {
        kind: "update",
        timestamp: {
          value: timestamp,
          precision: "second",
          timezone: "UTC",
          origin: "fed_artifact_page_last_update",
        },
        evidenceUrl,
        discoveredVia: "artifact_page",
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

function resolveApprovedFedUrl(value: string, baseUrl: string): string | null {
  try {
    const url = new URL(value, baseUrl);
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
      url.password === ""
    );
  } catch {
    return false;
  }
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
