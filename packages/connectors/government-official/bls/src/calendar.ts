import {
  isApprovedBlsUrl,
  localEasternToUtc,
  MONTH_NUMBERS,
  stripTags,
} from "./shared.js";
import type {
  BlsCalendarExpectation,
  BlsProgramClassification,
  BlsProgramKey,
  BlsReleaseEdition,
} from "./types.js";

export type BlsCalendarParseResult =
  | {
      readonly kind: "enumerated";
      readonly events: readonly BlsCalendarExpectation[];
      readonly malformedCount: number;
    }
  | {
      readonly kind: "snapshot_corrupt";
      readonly reasonCodes: readonly string[];
    };

export function parseBlsIcsSchedule(
  ics: string,
  sourceUrl: string,
): BlsCalendarParseResult {
  if (!isApprovedBlsUrl(sourceUrl)) {
    return { kind: "snapshot_corrupt", reasonCodes: ["UNSAFE_CALENDAR_URL"] };
  }
  if (
    !ics.startsWith("BEGIN:VCALENDAR") ||
    !ics.includes("VERSION:2.0") ||
    !ics.includes("X-WR-TIMEZONE:US-Eastern")
  ) {
    return { kind: "snapshot_corrupt", reasonCodes: ["INVALID_ICS_STRUCTURE"] };
  }
  const unfolded = ics.replace(/\r?\n[ \t]/gu, "");
  const blocks = [
    ...unfolded.matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)END:VEVENT/gu),
  ].map((match) => match[1] ?? "");
  const events: BlsCalendarExpectation[] = [];
  let malformedCount = 0;
  for (const block of blocks) {
    const uid = lineValue(block, "UID");
    const label = lineValue(block, "SUMMARY");
    const dateTime =
      /(?:^|\n)DTSTART;TZID=US-Eastern:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/u.exec(
        block,
      );
    if (uid === null || label === null || dateTime === null) {
      malformedCount += 1;
      continue;
    }
    const value = localEasternToUtc(
      Number(dateTime[1]),
      Number(dateTime[2]),
      Number(dateTime[3]),
      Number(dateTime[4]),
      Number(dateTime[5]),
    );
    if (value === null) {
      malformedCount += 1;
      continue;
    }
    events.push({
      uid,
      program: programFromScheduleLabel(label),
      label,
      referencePeriod: null,
      edition: editionFromScheduleLabel(label),
      scheduledFor: {
        value,
        precision: "minute",
        timezone: "America/New_York",
        origin: "bls_ics_dtstart",
      },
      publishedAt: null,
      artifactExternalKey: null,
      sourceUrl,
    });
  }
  if (blocks.length === 0) {
    return { kind: "snapshot_corrupt", reasonCodes: ["NO_ICS_EVENTS"] };
  }
  return { kind: "enumerated", events, malformedCount };
}

export function parseBlsProgramSchedule(
  html: string,
  program: BlsProgramKey,
  sourceUrl: string,
): BlsCalendarParseResult {
  if (!isApprovedBlsUrl(sourceUrl)) {
    return { kind: "snapshot_corrupt", reasonCodes: ["UNSAFE_CALENDAR_URL"] };
  }
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)];
  const events: BlsCalendarExpectation[] = [];
  let malformedCount = 0;
  for (const row of rows) {
    const cells = [
      ...(row[1] ?? "").matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu),
    ].map((match) => stripTags(match[1] ?? ""));
    if (cells.length !== 3) continue;
    const period = parseProgramPeriod(cells[0] ?? "");
    const date =
      /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?,?\s+(\d{1,2}),\s+(\d{4})$/u.exec(
        cells[1] ?? "",
      );
    const time = /^(\d{1,2}):(\d{2})\s+(AM|PM)$/u.exec(cells[2] ?? "");
    if (period === null || date === null || time === null) continue;
    const month = MONTH_NUMBERS[date[1] ?? ""];
    if (month === undefined) {
      malformedCount += 1;
      continue;
    }
    const rawHour = Number(time[1]);
    const hour = (rawHour % 12) + (time[3] === "PM" ? 12 : 0);
    const value = localEasternToUtc(
      Number(date[3]),
      month,
      Number(date[2]),
      hour,
      Number(time[2]),
    );
    if (value === null) {
      malformedCount += 1;
      continue;
    }
    events.push({
      uid: null,
      program,
      label: stripTags(cells[0] ?? ""),
      referencePeriod: period.referencePeriod,
      edition: period.edition,
      scheduledFor: {
        value,
        precision: "minute",
        timezone: "America/New_York",
        origin: "bls_program_schedule_datetime",
      },
      publishedAt: null,
      artifactExternalKey: null,
      sourceUrl,
    });
  }
  if (events.length === 0) {
    return {
      kind: "snapshot_corrupt",
      reasonCodes: ["NO_PROGRAM_SCHEDULE_EVENTS"],
    };
  }
  return { kind: "enumerated", events, malformedCount };
}

export function parseBlsReleaseCalendarPage(
  html: string,
  sourceUrl: string,
): BlsCalendarParseResult {
  if (!isApprovedBlsUrl(sourceUrl)) {
    return { kind: "snapshot_corrupt", reasonCodes: ["UNSAFE_CALENDAR_URL"] };
  }
  const title = stripTags(
    /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "",
  );
  const calendar =
    /Schedule of Selected Releases for\s+([A-Za-z]+)\s+(\d{4})/iu.exec(title);
  const calendarMonth = MONTH_NUMBERS[calendar?.[1] ?? ""];
  const calendarYear = Number(calendar?.[2]);
  if (calendarMonth === undefined || !Number.isInteger(calendarYear)) {
    return {
      kind: "snapshot_corrupt",
      reasonCodes: ["INVALID_MONTHLY_CALENDAR_HEADING"],
    };
  }
  const events: BlsCalendarExpectation[] = [];
  let malformedCount = 0;
  for (const cell of html.matchAll(
    /<td\b[^>]*\bid=["']d(\d{2})(\d{2})["'][^>]*>([\s\S]*?)<\/td>/giu,
  )) {
    const month = Number(cell[1]);
    const day = Number(cell[2]);
    const year = adjacentCalendarYear(calendarYear, calendarMonth, month);
    for (const paragraph of (cell[3] ?? "").matchAll(
      /<p\b[^>]*>([\s\S]*?)<\/p>/giu,
    )) {
      const raw = paragraph[1] ?? "";
      if (!/<strong\b/iu.test(raw)) continue;
      const label = stripTags(
        /<strong\b[^>]*>([\s\S]*?)<\/strong>/iu.exec(raw)?.[1] ?? "",
      );
      const remainder = stripTags(
        raw.replace(/<strong\b[^>]*>[\s\S]*?<\/strong>/iu, ""),
      );
      const details = /^(.*?)\s+(\d{1,2}):(\d{2})\s+(AM|PM)$/u.exec(remainder);
      if (label.length === 0 || details === null) {
        malformedCount += 1;
        continue;
      }
      const rawHour = Number(details[2]);
      const hour = (rawHour % 12) + (details[4] === "PM" ? 12 : 0);
      const value = localEasternToUtc(
        year,
        month,
        day,
        hour,
        Number(details[3]),
      );
      const referencePeriod = referencePeriodFromCalendar(details[1] ?? "");
      if (value === null || referencePeriod === null) {
        malformedCount += 1;
        continue;
      }
      events.push({
        uid: null,
        program: programFromScheduleLabel(label),
        label,
        referencePeriod,
        edition: editionFromScheduleLabel(label),
        scheduledFor: {
          value,
          precision: "minute",
          timezone: "America/New_York",
          origin: "bls_monthly_calendar_datetime",
        },
        publishedAt: null,
        artifactExternalKey: null,
        sourceUrl,
      });
    }
  }
  if (events.length === 0) {
    return {
      kind: "snapshot_corrupt",
      reasonCodes: ["NO_MONTHLY_CALENDAR_EVENTS"],
    };
  }
  return { kind: "enumerated", events, malformedCount };
}

export function reconcileBlsCalendarExpectation(input: {
  readonly state:
    | "future"
    | "changed"
    | "delayed"
    | "due_without_artifact"
    | "stale_with_valid_artifact"
    | "conflict";
}):
  | { readonly kind: "future_expectation" }
  | { readonly kind: "schedule_changed" }
  | { readonly kind: "schedule_delayed" }
  | { readonly kind: "due_without_artifact" }
  | { readonly kind: "artifact_evidence_controls" }
  | { readonly kind: "quarantine"; readonly reasonCodes: readonly string[] } {
  const outcomes = {
    future: "future_expectation",
    changed: "schedule_changed",
    delayed: "schedule_delayed",
    due_without_artifact: "due_without_artifact",
    stale_with_valid_artifact: "artifact_evidence_controls",
  } as const;
  if (input.state === "conflict") {
    return { kind: "quarantine", reasonCodes: ["CALENDAR_ARTIFACT_CONFLICT"] };
  }
  return { kind: outcomes[input.state] };
}

function lineValue(block: string, name: string): string | null {
  return (
    new RegExp(`(?:^|\\n)${name}:([^\\r\\n]+)`, "u").exec(block)?.[1] ?? null
  );
}

function programFromScheduleLabel(label: string): BlsProgramClassification {
  const values: Readonly<Record<string, BlsProgramKey>> = {
    "Employment Situation": "empsit",
    "Consumer Price Index": "cpi",
    "Producer Price Index": "ppi",
    "Job Openings and Labor Turnover Survey": "jolts",
    "Employment Cost Index": "eci",
    "Employer Costs for Employee Compensation": "eci",
    "Productivity and Costs": "prod2",
    "U.S. Import and Export Price Indexes": "ximpim",
  };
  return values[label.replace(/\s+\([PR]\)$/u, "")] ?? "excluded";
}

function adjacentCalendarYear(
  calendarYear: number,
  calendarMonth: number,
  eventMonth: number,
): number {
  if (calendarMonth === 12 && eventMonth === 1) return calendarYear + 1;
  if (calendarMonth === 1 && eventMonth === 12) return calendarYear - 1;
  return calendarYear;
}

function referencePeriodFromCalendar(value: string): string | null {
  const monthly =
    /^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})$/u.exec(
      value,
    );
  if (monthly !== null) {
    const month = MONTH_NUMBERS[monthly[1] ?? ""];
    const year = monthly[2];
    return month === undefined || year === undefined
      ? null
      : `${year}-${String(month).padStart(2, "0")}`;
  }
  const quarterly = /^(First|Second|Third|Fourth) Quarter\s+(\d{4})$/u.exec(
    value,
  );
  if (quarterly === null) return null;
  const quarters: Readonly<Record<string, number>> = {
    First: 1,
    Second: 2,
    Third: 3,
    Fourth: 4,
  };
  const quarter = quarters[quarterly[1] ?? ""];
  const year = quarterly[2];
  return quarter === undefined || year === undefined
    ? null
    : `${year}-Q${String(quarter)}`;
}

function editionFromScheduleLabel(label: string): BlsReleaseEdition | null {
  if (label.endsWith("(P)")) return "preliminary";
  if (label.endsWith("(R)")) return "revised";
  return programFromScheduleLabel(label) === "excluded" ? null : "standard";
}

function parseProgramPeriod(value: string): {
  readonly referencePeriod: string;
  readonly edition: BlsReleaseEdition;
} | null {
  const match =
    /^(First|Second|Third|Fourth) Quarter (\d{4}) \(([PR])\)$/u.exec(value);
  if (match === null) return null;
  const quarters: Readonly<Record<string, number>> = {
    First: 1,
    Second: 2,
    Third: 3,
    Fourth: 4,
  };
  const quarter = quarters[match[1] ?? ""];
  if (quarter === undefined || match[2] === undefined) return null;
  return {
    referencePeriod: `${match[2]}-Q${String(quarter)}`,
    edition: match[3] === "P" ? "preliminary" : "revised",
  };
}
