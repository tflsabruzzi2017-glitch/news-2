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

interface YearSection {
  readonly year: number;
  readonly content: string;
}

interface SemanticTextToken {
  readonly kind: "text";
  readonly text: string;
}

interface SemanticLinkToken {
  readonly kind: "link";
  readonly text: string;
  readonly href: string | null;
}

type SemanticToken = SemanticTextToken | SemanticLinkToken;

interface MeetingHeader {
  readonly tokenIndex: number;
  readonly contentStartIndex: number;
  readonly meetingKey: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly meetingType: "scheduled" | "notation_vote";
}

interface ArtifactBuilder {
  readonly artifactType: FedArtifactType;
  readonly label: string;
  readonly officialArtifactDiscriminator: string | null;
  readonly representations: FedArtifactRepresentation[];
  readonly reasonCodes: string[];
  releasedDate: string | null;
}

const monthNumbers = new Map<string, number>([
  ["january", 1],
  ["jan", 1],
  ["february", 2],
  ["feb", 2],
  ["march", 3],
  ["mar", 3],
  ["april", 4],
  ["apr", 4],
  ["may", 5],
  ["june", 6],
  ["jun", 6],
  ["july", 7],
  ["jul", 7],
  ["august", 8],
  ["aug", 8],
  ["september", 9],
  ["sep", 9],
  ["sept", 9],
  ["october", 10],
  ["oct", 10],
  ["november", 11],
  ["nov", 11],
  ["december", 12],
  ["dec", 12],
]);

const artifactLabels = new Map<
  string,
  {
    readonly artifactType: FedArtifactType;
    readonly officialArtifactDiscriminator: string | null;
  }
>([
  ["statement", artifactLabel("statement")],
  ["fomc statement", artifactLabel("statement")],
  ["implementation note", artifactLabel("implementation_note")],
  ["press conference", artifactLabel("press_conference")],
  [
    "press conference transcript",
    artifactLabel("press_conference", "transcript"),
  ],
  ["projection materials", artifactLabel("summary_of_economic_projections")],
  ["projections materials", artifactLabel("summary_of_economic_projections")],
  [
    "summary of economic projections",
    artifactLabel("summary_of_economic_projections"),
  ],
  ["minutes", artifactLabel("minutes")],
  [
    "statement on longer-run goals and monetary policy strategy",
    artifactLabel("monetary_policy_strategy"),
  ],
  [
    "monetary policy strategy statement",
    artifactLabel("monetary_policy_strategy"),
  ],
]);

export function parseFedFomcCalendar(
  html: string,
  input: ParseFedCalendarInput,
): FedCalendarParseResult {
  const responseFingerprint = fingerprint(html);
  if (!isApprovedFedUrl(input.calendarUrl)) {
    return corrupt(responseFingerprint, ["UNSAFE_CALENDAR_URL"]);
  }

  const yearSections = parseYearSections(html);
  if (yearSections.length === 0) {
    return corrupt(responseFingerprint, ["INVALID_CALENDAR_STRUCTURE"]);
  }

  const language = normalizeLanguage(
    /<html\b[^>]*\blang=["']([^"']+)["']/iu.exec(html)?.[1] ?? null,
  );
  const artifacts: FedDiscoveredArtifact[] = [];
  const malformedEntries: FedMalformedDiscoveryEntry[] = [];
  let outOfBoundsCount = 0;
  let validMeetingCount = 0;
  let invalidMeetingDateSeen = false;
  let entryIndex = 0;

  for (const section of yearSections) {
    const tokens = tokenizeSemanticHtml(section.content);
    const meetingScan = parseMeetingHeaders(tokens, section.year);
    validMeetingCount += meetingScan.headers.length;
    invalidMeetingDateSeen ||= meetingScan.invalidDateSeen;

    for (const [meetingIndex, meeting] of meetingScan.headers.entries()) {
      const endIndex =
        meetingScan.headers[meetingIndex + 1]?.tokenIndex ?? tokens.length;
      const parsed = parseMeetingArtifacts(
        tokens.slice(meeting.contentStartIndex, endIndex),
        meeting,
        section.year,
        language,
        input,
        responseFingerprint,
        entryIndex,
      );
      entryIndex += parsed.entryCount;
      if (
        section.year !== input.currentYear &&
        section.year !== input.currentYear - 1
      ) {
        outOfBoundsCount += parsed.artifacts.length;
        continue;
      }
      artifacts.push(...parsed.artifacts);
      malformedEntries.push(...parsed.malformedEntries);
    }
  }

  if (validMeetingCount === 0) {
    return corrupt(responseFingerprint, [
      invalidMeetingDateSeen
        ? "INVALID_MEETING_DATE"
        : "INVALID_CALENDAR_STRUCTURE",
    ]);
  }

  return {
    kind: "enumerated",
    artifacts,
    malformedEntries,
    outOfBoundsCount,
    responseFingerprint,
  };
}

function parseYearSections(html: string): readonly YearSection[] {
  const cleanHtml = removeNonContentMarkup(html);
  const headings = [
    ...cleanHtml.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/giu),
  ]
    .map((match) => {
      const text = normalizeText(stripTags(match[2] ?? ""));
      const parsed = /^(\d{4})\s+FOMC\s+Meetings$/iu.exec(text);
      return parsed === null
        ? null
        : {
            year: Number(parsed[1]),
            start: match.index,
            contentStart: match.index + match[0].length,
          };
    })
    .filter(
      (
        value,
      ): value is {
        readonly year: number;
        readonly start: number;
        readonly contentStart: number;
      } => value !== null,
    );

  return headings.map((heading, index) => ({
    year: heading.year,
    content: cleanHtml.slice(
      heading.contentStart,
      headings[index + 1]?.start ?? cleanHtml.length,
    ),
  }));
}

function parseMeetingHeaders(
  tokens: readonly SemanticToken[],
  year: number,
): {
  readonly headers: readonly MeetingHeader[];
  readonly invalidDateSeen: boolean;
} {
  const headers: MeetingHeader[] = [];
  let invalidDateSeen = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind !== "text") continue;
    const standaloneMonths = parseMonthExpression(token.text);
    let months: readonly number[] | null = standaloneMonths;
    let descriptor: string | null = null;
    let contentStartIndex = index + 1;

    if (standaloneMonths !== null) {
      const next = tokens[index + 1];
      if (next?.kind === "text") {
        descriptor = next.text;
        contentStartIndex = index + 2;
      }
    } else {
      const combined = splitCombinedMeetingHeader(token.text);
      if (combined !== null) {
        months = combined.months;
        descriptor = combined.descriptor;
      }
    }
    if (months === null || descriptor === null) continue;

    const meeting = parseMeetingDate(year, months, descriptor);
    if (meeting === null) {
      if (/\d/u.test(descriptor)) invalidDateSeen = true;
      continue;
    }
    headers.push({
      tokenIndex: index,
      contentStartIndex,
      ...meeting,
    });
    if (contentStartIndex === index + 2) index += 1;
  }
  return { headers, invalidDateSeen };
}

function parseMeetingArtifacts(
  tokens: readonly SemanticToken[],
  meeting: MeetingHeader,
  calendarYear: number,
  language: string | null,
  input: ParseFedCalendarInput,
  responseFingerprint: string,
  firstEntryIndex: number,
): {
  readonly artifacts: readonly FedDiscoveredArtifact[];
  readonly malformedEntries: readonly FedMalformedDiscoveryEntry[];
  readonly entryCount: number;
} {
  const builders: ArtifactBuilder[] = [];
  const malformedEntries: FedMalformedDiscoveryEntry[] = [];
  let current: ArtifactBuilder | null = null;
  let entryIndex = firstEntryIndex;

  for (const token of tokens) {
    const releasedDate = parseReleasedDate(token.text);
    if (releasedDate !== null && current !== null) {
      current.releasedDate = releasedDate;
      continue;
    }

    const label = parseArtifactLabel(token.text);
    if (label !== null) {
      current = {
        artifactType: label.artifactType,
        label: label.label,
        officialArtifactDiscriminator: label.officialArtifactDiscriminator,
        representations: [],
        reasonCodes: [],
        releasedDate: null,
      };
      builders.push(current);
      if (token.kind === "link") {
        addRepresentation(current, token, input.calendarUrl);
      }
      continue;
    }

    if (token.kind !== "link") continue;
    const representationFormat = parseRepresentationFormat(token.text);
    if (representationFormat !== null && current !== null) {
      addRepresentation(
        current,
        token,
        input.calendarUrl,
        representationFormat,
      );
      continue;
    }
    const approvedUrl =
      token.href === null
        ? null
        : resolveApprovedFedUrl(token.href, input.calendarUrl);
    if (approvedUrl === null) continue;

    malformedEntries.push({
      index: entryIndex,
      reasonCodes: ["UNKNOWN_ARTIFACT_LABEL"],
      safeEntryFingerprint: fingerprint(`${token.text}\n${approvedUrl}`),
    });
    entryIndex += 1;
    current = null;
  }

  const artifacts: FedDiscoveredArtifact[] = [];
  for (const builder of builders) {
    const representations = finalizeRepresentations(builder.representations);
    const reasonCodes = [...new Set(builder.reasonCodes)];
    if (representations.length === 0) {
      reasonCodes.push("MISSING_OFFICIAL_REPRESENTATION");
    }
    if (reasonCodes.length > 0) {
      malformedEntries.push({
        index: entryIndex,
        reasonCodes: [...new Set(reasonCodes)],
        safeEntryFingerprint: fingerprint(
          `${meeting.meetingKey}\n${builder.label}`,
        ),
      });
      entryIndex += 1;
      continue;
    }
    const primary = representations[0];
    if (primary === undefined) continue;
    artifacts.push(
      buildArtifact({
        builder,
        representations,
        primaryUrl: primary.url,
        meeting,
        calendarYear,
        language,
        input,
        responseFingerprint,
        index: entryIndex,
      }),
    );
    entryIndex += 1;
  }

  return {
    artifacts,
    malformedEntries,
    entryCount: entryIndex - firstEntryIndex,
  };
}

function buildArtifact(options: {
  readonly builder: ArtifactBuilder;
  readonly representations: readonly FedArtifactRepresentation[];
  readonly primaryUrl: string;
  readonly meeting: MeetingHeader;
  readonly calendarYear: number;
  readonly language: string | null;
  readonly input: ParseFedCalendarInput;
  readonly responseFingerprint: string;
  readonly index: number;
}): FedDiscoveredArtifact {
  const {
    builder,
    representations,
    primaryUrl,
    meeting,
    calendarYear,
    language,
    input,
    responseFingerprint,
    index,
  } = options;
  const candidate = [
    meeting.meetingKey,
    builder.artifactType,
    builder.officialArtifactDiscriminator,
  ]
    .filter((value): value is string => value !== null)
    .join(":");
  return {
    sourceId: input.sourceId,
    deliveryEndpointId: input.deliveryEndpointId,
    discoveryStrategy: input.discoveryStrategy,
    scopeKey: "fomc_calendar",
    artifactType: builder.artifactType,
    rssCategory: null,
    discoveryEvidence: [
      {
        kind: "fomc_calendar",
        scopeKey: "fomc_calendar",
        calendarUrl: input.calendarUrl,
        calendarYear,
        officialGroupKey: meeting.meetingKey,
        artifactLabel: builder.label,
        artifactUrl: primaryUrl,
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
    representations,
    meetingMetadata: {
      meetingKey: meeting.meetingKey,
      startDate: meeting.startDate,
      endDate: meeting.endDate,
      meetingType: meeting.meetingType,
      artifactType: builder.artifactType,
      officialArtifactDiscriminator: builder.officialArtifactDiscriminator,
      origin: "fed_fomc_calendar_artifact_structure",
    },
    publicationTimeEvidence:
      builder.releasedDate === null
        ? []
        : [
            {
              kind: "publication",
              timestamp: {
                value: builder.releasedDate,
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
      builder.releasedDate === null
        ? "calendar_released_date_not_supplied"
        : null,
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
      value: builder.label,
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

function addRepresentation(
  builder: ArtifactBuilder,
  token: SemanticLinkToken,
  baseUrl: string,
  explicitFormat?: "html" | "pdf",
): void {
  if (token.href === null) {
    builder.reasonCodes.push("INCOMPLETE_REPRESENTATION");
    return;
  }
  const url = resolveApprovedFedUrl(token.href, baseUrl);
  if (url === null) {
    builder.reasonCodes.push("UNSAFE_REPRESENTATION_URL");
    return;
  }
  const format = explicitFormat ?? inferRepresentationFormat(url, token.text);
  if (format === null) {
    builder.reasonCodes.push("UNSUPPORTED_REPRESENTATION_FORMAT");
    return;
  }
  builder.representations.push({
    url,
    format,
    mediaType: format === "pdf" ? "application/pdf" : "text/html",
    role: "alternate",
    relationshipOrigin: "fed_calendar_explicit_representation",
    discoveredVia: "fomc_calendar",
    retrievalPolicy:
      format === "html" ? "metadata_html_only" : "reference_only",
  });
}

function finalizeRepresentations(
  representations: readonly FedArtifactRepresentation[],
): readonly FedArtifactRepresentation[] {
  const unique = new Map<string, FedArtifactRepresentation>();
  for (const representation of representations) {
    unique.set(
      `${representation.format}:${representation.url}`,
      representation,
    );
  }
  return [...unique.values()]
    .sort((left, right) => formatOrder(left.format) - formatOrder(right.format))
    .map((representation, index) => ({
      ...representation,
      role: index === 0 ? "primary" : "alternate",
    }));
}

function tokenizeSemanticHtml(html: string): readonly SemanticToken[] {
  const tokens: SemanticToken[] = [];
  const cleanHtml = removeNonContentMarkup(html);
  let cursor = 0;
  for (const match of cleanHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/giu)) {
    const start = match.index;
    tokens.push(...textTokens(cleanHtml.slice(cursor, start)));
    const attributes = parseAttributes(match[1] ?? "");
    const text = normalizeText(stripTags(match[2] ?? ""));
    if (text.length > 0) {
      tokens.push({
        kind: "link",
        text,
        href: clean(attributes.href),
      });
    }
    cursor = start + match[0].length;
  }
  tokens.push(...textTokens(cleanHtml.slice(cursor)));
  return tokens;
}

function textTokens(html: string): readonly SemanticTextToken[] {
  return decodeHtml(html)
    .replace(/<[^>]+>/gu, "\n")
    .split(/\n+/u)
    .map(normalizeText)
    .filter((text) => text.length > 0)
    .map((text) => ({ kind: "text" as const, text }));
}

function parseArtifactLabel(value: string): {
  readonly artifactType: FedArtifactType;
  readonly label: string;
  readonly officialArtifactDiscriminator: string | null;
} | null {
  const label = normalizeText(
    value.replace(/\s*(?:\(|\[)\s*(?:HTML|PDF)\s*(?:\)|\])\s*$/iu, ""),
  ).replace(/\s*:\s*$/u, "");
  const classification = artifactLabels.get(label.toLowerCase());
  return classification === undefined ? null : { ...classification, label };
}

function artifactLabel(
  artifactType: FedArtifactType,
  officialArtifactDiscriminator: string | null = null,
) {
  return { artifactType, officialArtifactDiscriminator } as const;
}

function parseRepresentationFormat(value: string): "html" | "pdf" | null {
  const normalized = normalizeText(value).toLowerCase();
  return normalized === "html" || normalized === "pdf" ? normalized : null;
}

function inferRepresentationFormat(
  url: string,
  linkText: string,
): "html" | "pdf" | null {
  const explicit = parseRepresentationFormat(linkText);
  if (explicit !== null) return explicit;
  const pathname = new URL(url).pathname.toLowerCase();
  if (pathname.endsWith(".pdf")) return "pdf";
  if (pathname.endsWith(".htm") || pathname.endsWith(".html")) return "html";
  return null;
}

function parseReleasedDate(value: string): string | null {
  const match =
    /^\(?\s*Released\s+([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})\s*\)?$/iu.exec(
      normalizeText(value),
    );
  if (match === null) return null;
  const month = monthNumbers.get((match[1] ?? "").toLowerCase());
  if (month === undefined) return null;
  const date = calendarDate(Number(match[3]), month, Number(match[2]));
  return date;
}

function parseMonthExpression(value: string): readonly number[] | null {
  const parts = normalizeText(value).toLowerCase().split("/");
  if (parts.length > 2) return null;
  const months = parts.map((part) => monthNumbers.get(part.trim()));
  return months.every((month): month is number => month !== undefined)
    ? months
    : null;
}

function splitCombinedMeetingHeader(value: string): {
  readonly months: readonly number[];
  readonly descriptor: string;
} | null {
  const match = /^([A-Za-z]+(?:\s*\/\s*[A-Za-z]+)?)\s+(.+)$/u.exec(
    normalizeText(value),
  );
  if (match === null) return null;
  const months = parseMonthExpression((match[1] ?? "").replace(/\s+/gu, ""));
  return months === null ? null : { months, descriptor: match[2] ?? "" };
}

function parseMeetingDate(
  year: number,
  months: readonly number[],
  descriptor: string,
): Omit<MeetingHeader, "tokenIndex" | "contentStartIndex"> | null {
  const match =
    /^(\d{1,2})(?:\s*-\s*(\d{1,2}))?\s*\*?\s*(?:\(\s*(notation vote)\s*\))?$/iu.exec(
      normalizeText(descriptor),
    );
  if (match === null) return null;
  const startDay = Number(match[1]);
  const endDay = Number(match[2] ?? match[1]);
  const startMonth = months[0];
  const endMonth = months[1] ?? months[0];
  if (startMonth === undefined || endMonth === undefined) return null;
  if (months.length === 1 && endDay < startDay) return null;
  const startDate = calendarDate(year, startMonth, startDay);
  const endDate = calendarDate(year, endMonth, endDay);
  if (startDate === null || endDate === null || endDate < startDate)
    return null;
  return {
    meetingKey: `${startDate}_${endDate}`,
    startDate,
    endDate,
    meetingType: match[3] === undefined ? "scheduled" : "notation_vote",
  };
}

function calendarDate(year: number, month: number, day: number): string | null {
  const value = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : null;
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

function removeNonContentMarkup(value: string): string {
  return value
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "");
}

function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/gu, " "));
}

function normalizeLanguage(value: string | null): string | null {
  return value === null
    ? null
    : /^en(?:-|$)/iu.test(value)
      ? "en"
      : value.toLowerCase();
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
    .replace(/&nbsp;|&#160;/giu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/&ndash;|&#8211;/giu, "-")
    .replace(/&mdash;|&#8212;/giu, "-");
}

function formatOrder(format: FedArtifactRepresentation["format"]): number {
  if (format === "html") return 0;
  if (format === "pdf") return 1;
  return 2;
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
