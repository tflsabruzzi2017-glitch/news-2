import type { ProvenancedTimestamp } from "../../../../contracts/src/source-item.js";

export interface BootstrapEligibilityInput {
  readonly acceptanceDateTime: string | null;
  readonly filingDate: string | null;
  readonly bootstrapBoundary: string;
  readonly retrievedAt: string;
}

export interface BootstrapBoundaryInput {
  readonly asOf: string;
  readonly lookbackDays: number;
  readonly bootstrapSince: string | null;
}

export type BootstrapEligibilityResult =
  | {
      readonly kind: "eligible" | "outside_bootstrap";
      readonly publicationTime: ProvenancedTimestamp;
    }
  | {
      readonly kind: "quarantine";
      readonly reasonCodes: readonly ["MISSING_PUBLICATION_TIME"];
    };

export type ExactFormResult =
  | { readonly kind: "eligible_form"; readonly exactForm: string }
  | {
      readonly kind: "filtered_form";
      readonly exactForm: string;
      readonly decision: "filtered_form";
      readonly allowlistFingerprint: string;
    };

export function evaluateExactForm(
  exactForm: string,
  configuredForms: readonly string[],
  allowlistFingerprint: string,
): ExactFormResult {
  return configuredForms.includes(exactForm)
    ? { kind: "eligible_form", exactForm }
    : {
        kind: "filtered_form",
        exactForm,
        decision: "filtered_form",
        allowlistFingerprint,
      };
}

export function resolveBootstrapBoundary(
  input: BootstrapBoundaryInput,
): string {
  if (input.bootstrapSince !== null) {
    const override = parseFilingDate(input.bootstrapSince);
    if (override === null) {
      throw new Error("bootstrapSince must be a valid calendar date");
    }
    return `${override.value}T00:00:00.000Z`;
  }
  if (!Number.isSafeInteger(input.lookbackDays) || input.lookbackDays <= 0) {
    throw new Error("lookbackDays must be a positive integer");
  }
  const asOf = new Date(input.asOf);
  if (Number.isNaN(asOf.valueOf())) {
    throw new Error("asOf must be a valid UTC timestamp");
  }
  const boundary = Date.UTC(
    asOf.getUTCFullYear(),
    asOf.getUTCMonth(),
    asOf.getUTCDate() - input.lookbackDays,
  );
  return new Date(boundary).toISOString();
}

export function evaluateBootstrapEligibility(
  input: BootstrapEligibilityInput,
): BootstrapEligibilityResult {
  const publicationTime =
    parseAcceptanceDateTime(input.acceptanceDateTime) ??
    parseFilingDate(input.filingDate);
  if (publicationTime === null) {
    return { kind: "quarantine", reasonCodes: ["MISSING_PUBLICATION_TIME"] };
  }

  const publicationInstant =
    publicationTime.precision === "day"
      ? Date.parse(`${publicationTime.value}T00:00:00.000Z`)
      : Date.parse(publicationTime.value);
  const boundaryInstant = Date.parse(input.bootstrapBoundary);
  return {
    kind:
      publicationInstant >= boundaryInstant ? "eligible" : "outside_bootstrap",
    publicationTime,
  };
}

export function parseAcceptanceDateTime(
  value: string | null,
): ProvenancedTimestamp | null {
  if (value === null) {
    return null;
  }
  const compactMatch = /^\d{14}$/u.test(value);
  const formatted = compactMatch
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}Z`
    : value;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(formatted)) {
    return null;
  }
  const parsed = Date.parse(formatted);
  if (
    Number.isNaN(parsed) ||
    new Date(parsed).toISOString().slice(0, 19) !== formatted.slice(0, 19)
  ) {
    return null;
  }
  return {
    value: new Date(parsed).toISOString().replace(".000Z", "Z"),
    precision: "second",
    timezone: "UTC",
    origin: "sec_acceptance_datetime",
  };
}

export function parseFilingDate(
  value: string | null,
): ProvenancedTimestamp | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return null;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    return null;
  }
  return {
    value,
    precision: "day",
    timezone: "UTC",
    origin: "sec_filing_date",
  };
}
