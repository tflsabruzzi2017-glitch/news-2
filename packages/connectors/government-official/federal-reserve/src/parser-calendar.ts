import { createHash } from "node:crypto";

import type { UtcTimestamp } from "../../../../contracts/src/index.js";

import type {
  FedArtifactRepresentation,
  FedArtifactType,
  FedCalendarParseResult,
  FedDiscoveredArtifact,
  FedMalformedDiscoveryEntry,
} from "./types.js";

export interface ParseFedCalendarInput {
  readonly sourceId: string;
  readonly deliveryEndpointId: string;
  readonly discoveryStrategy: string;
  readonly calendarUrl: string;
  readonly currentYear: number;
  readonly observedAt: UtcTimestamp;
  readonly retrievedAt: UtcTimestamp;
}

const artifactTypes = new Set<FedArtifactType>([
  "statement",
  "implementation_note",
  "summary_of_economic_projections",
  "minutes",
  "press_conference",
  "monetary_policy_strategy",
]);

export function parseFedFomcCalendar(
  html: string,
  input: ParseFedCalendarInput,
): FedCalendarParseResult {
  const responseFingerprint = fingerprint(html);
  if (!isApprovedFedUrl(input.calendarUrl)) {
    return corrupt(responseFingerprint, ["UNSAFE_CALENDAR_URL"]);
  }
  if (!/<main\b[^>]*\bid=["']fomc-meeting-calendars["'][^>]*>/iu.test(html)) {
    return corrupt(responseFingerprint, ["INVALID_CALENDAR_STRUCTURE"]);
  }
  const articles = [
    ...html.matchAll(
      /<article\b([^>]*)\bclass=["'][^"']*\bfomc-artifact\b[^"']*["']([^>]*)>([\s\S]*?)<\/article\s*>/giu,
    ),
  ];
  if (articles.length !== countMatches(html, /<article\b/giu)) {
    return corrupt(responseFingerprint, [
      "INVALID_CALENDAR_ARTIFACT_STRUCTURE",
    ]);
  }

  const language = normalizeLanguage(
    /<html\b[^>]*\blang=["']([^"']+)["']/iu.exec(html)?.[1] ?? null,
  );
  const artifacts: FedDiscoveredArtifact[] = [];
  const malformedEntries: FedMalformedDiscoveryEntry[] = [];
  let outOfBoundsCount = 0;
  for (const [index, match] of articles.entries()) {
    const attributes = parseAttributes(`${match[1] ?? ""} ${match[2] ?? ""}`);
    const calendarYear = parseInteger(attributes["data-calendar-year"]);
    if (
      calendarYear !== null &&
      calendarYear !== input.currentYear &&
      calendarYear !== input.currentYear - 1
    ) {
      outOfBoundsCount += 1;
      continue;
    }
    const parsed = parseArtifact(
      attributes,
      match[3] ?? "",
      index,
      calendarYear,
      language,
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
    outOfBoundsCount,
    responseFingerprint,
  };
}

function parseArtifact(
  attributes: Readonly<Record<string, string>>,
  content: string,
  index: number,
  calendarYear: number | null,
  language: string | null,
  input: ParseFedCalendarInput,
  responseFingerprint: string,
): FedDiscoveredArtifact | FedMalformedDiscoveryEntry {
  const meetingKey = clean(attributes["data-meeting-key"]);
  const startDate = clean(attributes["data-meeting-start"]);
  const endDate = clean(attributes["data-meeting-end"]);
  const meetingType = clean(attributes["data-meeting-type"]);
  const artifactTypeValue = clean(attributes["data-artifact-type"]);
  const label = clean(attributes["data-label"]);
  const releasedDate = clean(attributes["data-released-date"]);
  const discriminator = clean(attributes["data-official-discriminator"]);
  const reasons: string[] = [];
  if (
    meetingKey === null ||
    startDate === null ||
    endDate === null ||
    !isCalendarDate(startDate) ||
    !isCalendarDate(endDate) ||
    endDate < startDate ||
    calendarYear === null
  ) {
    reasons.push("INCOMPLETE_MEETING_METADATA");
  }
  if (
    artifactTypeValue === null ||
    !artifactTypes.has(artifactTypeValue as FedArtifactType)
  ) {
    reasons.push("INVALID_ARTIFACT_TYPE");
  }
  if (label === null) reasons.push("MISSING_ARTIFACT_LABEL");
  if (releasedDate !== null && !isCalendarDate(releasedDate)) {
    reasons.push("INVALID_CALENDAR_RELEASED_DATE");
  }
  const representations = parseRepresentations(content, input.calendarUrl);
  if (representations.kind === "malformed")
    reasons.push(...representations.reasonCodes);
  else if (representations.values.length === 0)
    reasons.push("MISSING_OFFICIAL_REPRESENTATION");

  if (
    reasons.length > 0 ||
    meetingKey === null ||
    startDate === null ||
    endDate === null ||
    calendarYear === null ||
    artifactTypeValue === null ||
    !artifactTypes.has(artifactTypeValue as FedArtifactType) ||
    label === null ||
    representations.kind === "malformed" ||
    representations.values.length === 0
  ) {
    return {
      index,
      reasonCodes: [...new Set(reasons)],
      safeEntryFingerprint: fingerprint(content),
    };
  }
  const artifactType = artifactTypeValue as FedArtifactType;
  const primary =
    representations.values.find(({ role }) => role === "primary") ??
    representations.values[0];
  if (primary === undefined) {
    return {
      index,
      reasonCodes: ["MISSING_OFFICIAL_REPRESENTATION"],
      safeEntryFingerprint: fingerprint(content),
    };
  }
  const candidate = [meetingKey, artifactType, discriminator]
    .filter((value): value is string => value !== null)
    .join(":");
  return {
    sourceId: input.sourceId,
    deliveryEndpointId: input.deliveryEndpointId,
    discoveryStrategy: input.discoveryStrategy,
    scopeKey: "fomc_calendar",
    artifactType,
    rssCategory: null,
    discoveryEvidence: [
      {
        kind: "fomc_calendar",
        scopeKey: "fomc_calendar",
        calendarUrl: input.calendarUrl,
        calendarYear,
        officialGroupKey: meetingKey,
        artifactLabel: label,
        artifactUrl: primary.url,
      },
    ],
    officialIdentifiers: [],
    identityCandidates: [
      {
        identityBasis: "fomc_meeting_artifact",
        value: candidate,
        origin: "fed_fomc_calendar_artifact_structure",
      },
    ],
    resolvedIdentity: null,
    representations: representations.values,
    meetingMetadata: {
      meetingKey,
      startDate,
      endDate,
      meetingType,
      artifactType,
      officialArtifactDiscriminator: discriminator,
      origin: "fed_fomc_calendar_artifact_structure",
    },
    publicationTimeEvidence:
      releasedDate === null
        ? []
        : [
            {
              kind: "publication",
              timestamp: {
                value: releasedDate,
                precision: "day",
                timezone: "America/New_York",
                origin: "fed_fomc_calendar_released_date",
              },
              precedence: 3,
              evidenceUrl: input.calendarUrl,
              discoveredVia: "fomc_calendar",
            },
          ],
    publicationTimeAbsenceReason:
      releasedDate === null ? "calendar_released_date_not_supplied" : null,
    updateTimeEvidence: [],
    originalLanguageEvidence:
      language === null
        ? { kind: "absent", reason: "calendar_language_not_supplied" }
        : {
            kind: "present",
            value: language,
            origin: "fed_calendar_html_lang",
          },
    headlineEvidence: {
      kind: "present",
      value: label,
      origin: "fed_calendar_artifact_label",
    },
    excerptEvidence: {
      kind: "absent",
      reason: "calendar_content_not_extracted",
    },
    authorEvidence: { kind: "absent", reason: "calendar_author_not_supplied" },
    observedAt: input.observedAt,
    retrievedAt: input.retrievedAt,
    rawMetadataReferences: [
      {
        kind: "calendar_group",
        reference: `raw:fed:calendar:${responseFingerprint}:artifact:${String(index)}`,
        responseFingerprint,
      },
    ],
  };
}

function parseRepresentations(
  content: string,
  baseUrl: string,
):
  | {
      readonly kind: "parsed";
      readonly values: readonly FedArtifactRepresentation[];
    }
  | { readonly kind: "malformed"; readonly reasonCodes: readonly string[] } {
  const values: FedArtifactRepresentation[] = [];
  for (const match of content.matchAll(/<a\b([^>]*)>/giu)) {
    const attributes = parseAttributes(match[1] ?? "");
    const role = attributes["data-fed-representation"];
    if (role !== "primary" && role !== "alternate") continue;
    const href = clean(attributes.href);
    const format = clean(attributes["data-format"]);
    if (href === null || format === null) {
      return { kind: "malformed", reasonCodes: ["INCOMPLETE_REPRESENTATION"] };
    }
    const url = resolveApprovedFedUrl(href, baseUrl);
    if (url === null) {
      return { kind: "malformed", reasonCodes: ["UNSAFE_REPRESENTATION_URL"] };
    }
    if (format !== "html" && format !== "pdf") {
      return {
        kind: "malformed",
        reasonCodes: ["UNSUPPORTED_REPRESENTATION_FORMAT"],
      };
    }
    values.push({
      url,
      format,
      mediaType: format === "pdf" ? "application/pdf" : "text/html",
      role,
      relationshipOrigin: "fed_calendar_explicit_representation",
      discoveredVia: "fomc_calendar",
      retrievalPolicy:
        format === "html" ? "metadata_html_only" : "reference_only",
    });
  }
  return { kind: "parsed", values };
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

function normalizeLanguage(value: string | null): string | null {
  return value === null
    ? null
    : /^en(?:-|$)/iu.test(value)
      ? "en"
      : value.toLowerCase();
}

function parseInteger(value: string | undefined): number | null {
  if (value === undefined || !/^\d{4}$/u.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
  );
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

function countMatches(value: string, expression: RegExp): number {
  return [...value.matchAll(expression)].length;
}

function fingerprint(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function corrupt(
  responseFingerprint: string,
  reasonCodes: readonly string[],
): FedCalendarParseResult {
  return { kind: "snapshot_corrupt", reasonCodes, responseFingerprint };
}
