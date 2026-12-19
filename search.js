const DATE_POSTED_MAP = {
  "past-24h": "r86400",
  "past-week": "r604800",
  "past-month": "r2592000",
};

export function buildSearchUrl({ keywords, location, easyApplyOnly, datePosted }) {
  const params = new URLSearchParams({
    keywords,
    location,
    f_AL: easyApplyOnly ? "true" : "",
  });
  if (datePosted && DATE_POSTED_MAP[datePosted]) {
    params.set("f_TPR", DATE_POSTED_MAP[datePosted]);
  }
  return `https://www.linkedin.com/jobs/search/?${params.toString()}`;
}

/**
 * Scrapes basic job card info (title, company, link) from the current search
 * results page. LinkedIn's DOM/class names shift periodically — if selectors
 * break, inspect the page and update them here rather than elsewhere.
 *
 * LinkedIn now redirects /jobs/search/ to /jobs/search-results/, which uses
 * hashed class names. Each card there carries a stable attribute:
 *   componentkey="job-card-component-ref-<jobId>"
 * Inside it, the first <p> is the title and the second <p> is the company.
 * The legacy div.job-card-container layout is kept as a fallback.
 */
const NEW_CARD = '[componentkey^="job-card-component-ref-"]';
const OLD_CARD = "div.job-card-container";

export async function collectJobCards(page) {
  await page.waitForSelector(`${NEW_CARD}, ${OLD_CARD}`, {
    timeout: 15000,
  }).catch(() => {});

  // The results list is virtualized/lazy — scroll it so all ~25 cards render.
  await page.evaluate(async () => {
    const first = document.querySelector('[componentkey^="job-card-component-ref-"]');
    let el = first?.parentElement;
    while (el && el !== document.body) {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight) break;
      el = el.parentElement;
    }
    const scroller = el && el !== document.body ? el : document.scrollingElement;
    for (let i = 0; i < 10; i++) {
      scroller.scrollBy(0, 600);
      await new Promise((r) => setTimeout(r, 300));
    }
    scroller.scrollTo(0, 0);
  }).catch(() => {});

  const cards = await page.evaluate(({ NEW_CARD, OLD_CARD }) => {
    const out = [];
    const seen = new Set();

    // New layout
    for (const node of document.querySelectorAll(NEW_CARD)) {
      const id = node.getAttribute("componentkey").replace("job-card-component-ref-", "");
      if (!/^\d+$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const ps = node.querySelectorAll("p");
      const titleP = ps[0];
      // Title <p> holds a few spans (one may read "X (Verified job)", one may be
      // an empty badge). Take the first non-empty one and drop the suffix.
      const spanTexts = titleP
        ? [...titleP.querySelectorAll("span")].map((s) => s.textContent.trim()).filter(Boolean)
        : [];
      const title = (spanTexts[0] || titleP?.textContent || "")
        .replace(/\s*\(Verified job\)\s*/i, "")
        .replace(/^Selected,\s*/i, "") // a11y prefix on the currently-open card
        .trim();
      const company = (ps[1]?.textContent || "").trim();
      out.push({ title, company, url: `https://www.linkedin.com/jobs/view/${id}/` });
    }

    // Legacy layout fallback
    for (const node of document.querySelectorAll(OLD_CARD)) {
      const titleEl = node.querySelector("a.job-card-container__link, a.job-card-list__title--link");
      const companyEl = node.querySelector(".artdeco-entity-lockup__subtitle");
      const rawHref = titleEl?.href ?? "";
      // Strip tracking params down to canonical /jobs/view/<id>/ so the
      // "already applied" dedup in logger.js works across runs.
      const idMatch = rawHref.match(/\/jobs\/view\/(\d+)/);
      if (idMatch && seen.has(idMatch[1])) continue;
      if (idMatch) seen.add(idMatch[1]);
      const url = idMatch ? `https://www.linkedin.com/jobs/view/${idMatch[1]}/` : rawHref;
      out.push({
        title: titleEl?.innerText?.trim() || titleEl?.getAttribute("aria-label") || "",
        company: companyEl?.innerText?.trim() ?? "",
        url,
      });
    }
    return out;
  }, { NEW_CARD, OLD_CARD });

  return cards.filter((c) => c.url);
}
