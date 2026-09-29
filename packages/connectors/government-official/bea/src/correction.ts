export interface BeaCorrectionResolution {
  readonly correctionState: "none" | "corrected";
  readonly correctedAt: {
    readonly value: string;
    readonly precision: "day";
    readonly timezone: "UTC";
    readonly origin: "bea_explicit_errata_date";
  } | null;
  readonly evidence: string | null;
}

export function resolveBeaCorrection(
  pageText: string,
): BeaCorrectionResolution {
  const match =
    /Errata:\s*Data corrected on\s+([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})/iu.exec(
      pageText,
    );
  if (match === null)
    return { correctionState: "none", correctedAt: null, evidence: null };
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
  const month = months[match[1]?.toLowerCase() ?? ""];
  const day = match[2];
  const year = match[3];
  if (month === undefined || day === undefined || year === undefined)
    return { correctionState: "none", correctedAt: null, evidence: null };
  const value = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return {
    correctionState: "corrected",
    correctedAt: {
      value,
      precision: "day",
      timezone: "UTC",
      origin: "bea_explicit_errata_date",
    },
    evidence: match[0],
  };
}
