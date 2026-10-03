const SOURCES = ["All", "SEC", "Federal Reserve", "BLS", "BEA"];
const NEW_YORK_TIME_ZONE = "America/New_York";

export function sortNews(items) {
  return [...items].sort(
    (left, right) =>
      Date.parse(right.published_at) - Date.parse(left.published_at),
  );
}

export function filterNews(items, source) {
  if (source === "All") return sortNews(items);
  return sortNews(items.filter((item) => item.source === source));
}

export function formatEditionDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: NEW_YORK_TIME_ZONE,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(now);
}

export function formatPublishedTime(value) {
  const instant = new Date(value);
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: NEW_YORK_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(instant);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: NEW_YORK_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(instant);
  return { date, time };
}

export function renderNewsCard(item) {
  const published = formatPublishedTime(item.published_at);
  const statusClass = item.status === "LIVE" ? "status-live" : "status-demo";
  return `
    <article class="news-card" data-source="${escapeHtml(item.source)}" data-status="${escapeHtml(item.status)}">
      <p class="news-time">
        <time datetime="${escapeHtml(item.published_at)}">${escapeHtml(published.date)}<br />${escapeHtml(published.time)}</time>
      </p>
      <span class="source-badge">${escapeHtml(item.source)}</span>
      <div class="news-content">
        <h2>${escapeHtml(item.title)}</h2>
        <p>${escapeHtml(item.excerpt)}</p>
        <a class="official-link" href="${escapeHtml(item.official_url)}" target="_blank" rel="noreferrer">Read official source <span aria-hidden="true">↗</span></a>
      </div>
      <div class="news-status">
        <span class="status-badge ${statusClass}">${escapeHtml(item.status)}</span>
      </div>
    </article>`;
}

export function renderNewsList(items) {
  if (items.length === 0) {
    return '<p class="empty-state">No releases are available for this source.</p>';
  }
  return items.map(renderNewsCard).join("");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function loadEdition() {
  const response = await fetch("./public/data/news.json", {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Unable to load the edition (${response.status})`);
  }
  return response.json();
}

function initializePage(items) {
  const list = document.querySelector("#news-list");
  const resultCount = document.querySelector("#result-count");
  const filterButtons = document.querySelectorAll("[data-source]");
  let activeSource = "All";

  function render() {
    const visibleItems = filterNews(items, activeSource);
    list.innerHTML = renderNewsList(visibleItems);
    list.setAttribute("aria-busy", "false");
    resultCount.textContent = `${visibleItems.length} ${visibleItems.length === 1 ? "release" : "releases"}`;
  }

  for (const button of filterButtons) {
    button.addEventListener("click", () => {
      const requestedSource = button.dataset.source;
      if (!SOURCES.includes(requestedSource)) return;
      activeSource = requestedSource;
      for (const candidate of filterButtons) {
        const isActive = candidate === button;
        candidate.classList.toggle("is-active", isActive);
        candidate.setAttribute("aria-pressed", String(isActive));
      }
      render();
    });
  }

  render();
}

async function bootstrap() {
  const editionDate = document.querySelector("#edition-date");
  editionDate.textContent = formatEditionDate();
  try {
    initializePage(await loadEdition());
  } catch (error) {
    const list = document.querySelector("#news-list");
    list.setAttribute("aria-busy", "false");
    list.innerHTML = `<p class="error-state">${escapeHtml(error instanceof Error ? error.message : "Unable to load the edition.")}</p>`;
  }
}

if (typeof document !== "undefined") {
  void bootstrap();
}
