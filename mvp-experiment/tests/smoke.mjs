import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  filterNews,
  formatEditionDate,
  renderNewsCard,
  renderNewsList,
  sortNews,
} from "../app.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const news = JSON.parse(
  readFileSync(join(root, "public", "data", "news.json"), "utf8"),
);
const styles = readFileSync(join(root, "styles.css"), "utf8");
const index = readFileSync(join(root, "index.html"), "utf8");

assert.ok(news.length >= 20 && news.length <= 40, "representative item count");
assert.equal(new Set(news.map(({ id }) => id)).size, news.length, "unique ids");
assert.equal(sortNews(news)[0]?.id, "bls-ximpim-2026-08", "chronological sort");

for (const source of ["SEC", "Federal Reserve", "BLS", "BEA"]) {
  const filtered = filterNews(news, source);
  assert.ok(filtered.length > 0, `${source} filter has items`);
  assert.ok(
    filtered.every((item) => item.source === source),
    `${source} filter is exact`,
  );
}
assert.equal(
  filterNews(news, "All").length,
  news.length,
  "All filter keeps every item",
);

assert.ok(
  news.some(({ status }) => status === "LIVE"),
  "LIVE item exists",
);
assert.ok(
  news.some(({ status }) => status === "DEMO DATA"),
  "DEMO DATA item exists",
);
assert.ok(
  news
    .filter(({ source }) => source === "BLS" || source === "BEA")
    .every(({ status }) => status === "DEMO DATA"),
  "BLS and BEA are never presented as live",
);

const liveMarkup = renderNewsCard(news.find(({ status }) => status === "LIVE"));
const demoMarkup = renderNewsCard(
  news.find(({ status }) => status === "DEMO DATA"),
);
assert.match(liveMarkup, />LIVE</, "LIVE label renders");
assert.match(demoMarkup, />DEMO DATA</, "DEMO DATA label renders");
assert.match(
  liveMarkup,
  /target="_blank" rel="noreferrer"/,
  "official links render safely",
);
assert.match(renderNewsList(news.slice(0, 2)), /news-card/g, "cards render");

for (const item of news) {
  const url = new URL(item.official_url);
  assert.equal(url.protocol, "https:", `${item.id} uses HTTPS`);
}

assert.match(index, /US MARKET NEWS/, "masthead renders");
assert.match(
  index,
  /America\/New_York|New York edition/,
  "New York edition is visible",
);
assert.match(styles, /@media \(max-width: 600px\)/, "mobile breakpoint exists");
assert.match(styles, /min-width: 320px/, "narrow viewport remains bounded");
assert.ok(
  formatEditionDate(new Date("2026-10-03T12:00:00.000Z")).includes("2026"),
);

console.log(
  `Smoke checks passed for ${news.length} items and 4 source filters.`,
);
