import { createHash } from "node:crypto";

export function hash(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, "$1")
    .replace(/&#(\d+);/gu, (_match, decimal: string) =>
      String.fromCodePoint(Number(decimal)),
    )
    .replace(/&#x([0-9a-f]+);/giu, (_match, hexadecimal: string) =>
      String.fromCodePoint(Number.parseInt(hexadecimal, 16)),
    )
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&ndash;", "–")
    .replaceAll("&mdash;", "—");
}

export function stripTags(value: string): string {
  return decodeEntities(
    value
      .replace(/<script\b[\s\S]*?<\/script>/giu, " ")
      .replace(/<style\b[\s\S]*?<\/style>/giu, " ")
      .replace(/<[^>]+>/gu, " "),
  )
    .replace(/\s+/gu, " ")
    .trim();
}

export function approvedBeaUrl(value: string): string | null {
  const candidate = /^www\.bea\.gov\//iu.test(value)
    ? `https://${value}`
    : /^bea\.gov\//iu.test(value)
      ? `https://www.${value}`
      : value;
  try {
    const url = new URL(candidate);
    if (
      url.protocol !== "https:" ||
      !["www.bea.gov", "bea.gov", "apps.bea.gov"].includes(url.hostname) ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname.split("/").includes("..") ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      return null;
    }
    if (url.hostname === "bea.gov") url.hostname = "www.bea.gov";
    return url.toString().replace(/\/$/u, url.pathname === "/" ? "/" : "");
  } catch {
    return null;
  }
}

export function tag(block: string, name: string): string | null {
  const found = new RegExp(
    `<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`,
    "iu",
  ).exec(block)?.[1];
  return found === undefined ? null : decodeEntities(found).trim();
}

export function parseRfcDate(value: string): string | null {
  const normalized = value
    .replace(/\bEDT\b/u, "-0400")
    .replace(/\bEST\b/u, "-0500");
  const date = new Date(normalized);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

export function normalizeOfficialNumber(
  value: string,
  prefix: "BEA" | "CB",
): string | null {
  const match = new RegExp(
    `^\\s*${prefix}\\s+(\\d{2})[—–-](\\d{1,4})\\s*$`,
    "iu",
  ).exec(value);
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : `${match[1]}-${match[2]}`;
}
