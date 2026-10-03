import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dataPath = join(root, "public", "data", "news.json");
const output = join(root, "dist");
const sources = new Set(["SEC", "Federal Reserve", "BLS", "BEA"]);
const statuses = new Set(["LIVE", "DEMO DATA"]);
const required = [
  "id",
  "title",
  "source",
  "published_at",
  "excerpt",
  "official_url",
  "status",
];
const hostBySource = {
  SEC: "sec.gov",
  "Federal Reserve": "federalreserve.gov",
  BLS: "bls.gov",
  BEA: "bea.gov",
};

const news = JSON.parse(readFileSync(dataPath, "utf8"));
const failures = [];
const ids = new Set();

if (!Array.isArray(news) || news.length < 20 || news.length > 40) {
  failures.push("news.json must contain between 20 and 40 items");
}

for (const [index, item] of news.entries()) {
  for (const field of required) {
    if (typeof item[field] !== "string" || item[field].trim() === "") {
      failures.push(`item ${index + 1}: ${field} must be a non-empty string`);
    }
  }
  if (ids.has(item.id)) failures.push(`duplicate id: ${item.id}`);
  ids.add(item.id);
  if (!sources.has(item.source))
    failures.push(`${item.id}: unsupported source`);
  if (!statuses.has(item.status))
    failures.push(`${item.id}: unsupported status`);
  if (Number.isNaN(Date.parse(item.published_at))) {
    failures.push(`${item.id}: invalid published_at`);
  }
  try {
    const url = new URL(item.official_url);
    const expectedHost = hostBySource[item.source];
    if (
      url.protocol !== "https:" ||
      (url.hostname !== expectedHost &&
        !url.hostname.endsWith(`.${expectedHost}`))
    ) {
      failures.push(`${item.id}: official_url is outside its official source`);
    }
  } catch {
    failures.push(`${item.id}: official_url is invalid`);
  }
  if (
    (item.source === "BLS" || item.source === "BEA") &&
    item.status !== "DEMO DATA"
  ) {
    failures.push(`${item.id}: ${item.source} must be DEMO DATA in MVP-0`);
  }
}

for (const source of sources) {
  if (!news.some((item) => item.source === source)) {
    failures.push(`missing representative items for ${source}`);
  }
}

if (!news.some((item) => item.status === "LIVE")) {
  failures.push("the edition must visibly demonstrate the LIVE status label");
}
if (!news.some((item) => item.status === "DEMO DATA")) {
  failures.push(
    "the edition must visibly demonstrate the DEMO DATA status label",
  );
}

if (failures.length > 0) {
  throw new Error(`MVP data validation failed:\n- ${failures.join("\n- ")}`);
}

if (existsSync(output)) rmSync(output, { recursive: true });
mkdirSync(output, { recursive: true });
for (const name of ["index.html", "styles.css", "app.mjs"]) {
  cpSync(join(root, name), join(output, name));
}
cpSync(join(root, "public"), join(output, "public"), { recursive: true });

console.log(`Built ${news.length} news items to ${output}`);
