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

assert.equal(news.length, 31, "accepted MVP-0 dataset remains unchanged");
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

assert.equal(
  news.filter(({ status }) => status === "LIVE").length,
  1,
  "only one validated live sample exists",
);
assert.ok(
  news.some(({ status }) => status === "DEMO DATA"),
  "DEMO DATA item exists",
);
assert.ok(
  news
    .filter(({ source }) => ["Federal Reserve", "BLS", "BEA"].includes(source))
    .every(({ status }) => status === "DEMO DATA"),
  "Federal Reserve, BLS and BEA are never presented as live",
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
  /Prototype \/ Experimental MVP/i,
  "prototype indicator renders",
);
assert.match(
  index,
  /does not imply continuous production coverage/i,
  "LIVE legend is precisely scoped",
);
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
