import type { BeaEdition, BeaFamilyClassification } from "./types.js";

export interface BeaClassification {
  readonly family: BeaFamilyClassification;
  readonly edition: BeaEdition | null;
  readonly referencePeriodSet: readonly string[];
  readonly combinedComponents: readonly string[];
  readonly reason: string;
}

export function classifyBeaRelease(title: string): BeaClassification {
  const normalized = title.replace(/\s+/gu, " ").trim();
  const gdp = /^GDP \((Advance|Second|Third) Estimate\)([^,]*),\s*(.+)$/iu.exec(
    normalized,
  );
  if (gdp !== null) {
    const edition = gdp[1]?.toLowerCase() as "advance" | "second" | "third";
    const components = ["gross_domestic_product"];
    if (/Corporate Profits/iu.test(normalized))
      components.push("corporate_profits");
    if (/Industries/iu.test(normalized)) components.push("industries");
    if (/State GDP/iu.test(normalized)) components.push("state_gdp");
    if (/State Personal Income/iu.test(normalized))
      components.push("state_personal_income");
    return {
      family: `gdp_${edition}`,
      edition,
      referencePeriodSet: referencePeriods(normalized),
      combinedComponents: components,
      reason: "exact_gdp_edition_rule",
    };
  }
  if (/^Personal Income and Outlays,/iu.test(normalized)) {
    return standard("personal_income_outlays", normalized);
  }
  if (
    /^U\.S\. International Trade in Goods and Services,\s*Annual (?:Revision|Update)/iu.test(
      normalized,
    )
  ) {
    return {
      family: "international_trade_annual_revision",
      edition: "annual_revision",
      referencePeriodSet: referencePeriods(normalized),
      combinedComponents: ["goods_and_services_trade"],
      reason: "exact_trade_annual_revision_rule",
    };
  }
  if (/^U\.S\. International Trade in Goods and Services,/iu.test(normalized)) {
    return standard("international_trade_monthly", normalized);
  }
  return {
    family: "excluded",
    edition: null,
    referencePeriodSet: [],
    combinedComponents: [],
    reason: "not_in_bea_v1_allowlist",
  };
}

function standard(
  family: "personal_income_outlays" | "international_trade_monthly",
  title: string,
): BeaClassification {
  return {
    family,
    edition: "standard",
    referencePeriodSet: referencePeriods(title),
    combinedComponents:
      family === "international_trade_monthly"
        ? ["goods_and_services_trade"]
        : ["personal_income", "personal_outlays"],
    reason: "exact_allowlist_rule",
  };
}

function referencePeriods(value: string): readonly string[] {
  const periods: string[] = [];
  for (const match of value.matchAll(
    /([1-4])(?:st|nd|rd|th) Quarter(?: and Year)?\s+(\d{4})/giu,
  )) {
    const quarter = match[1];
    const year = match[2];
    if (quarter === undefined || year === undefined) continue;
    periods.push(`${year}-Q${quarter}`);
    if (/and Year/iu.test(match[0])) periods.push(`${year}-YEAR`);
  }
  const month =
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/iu.exec(
      value,
    );
  if (month?.[1] !== undefined && month[2] !== undefined)
    periods.push(`${month[2]}-${month[1].toLowerCase()}`);
  if (/Annual (?:Revision|Update)/iu.test(value) && periods.length === 0)
    periods.push("annual_revision");
  return [...new Set(periods)];
}
