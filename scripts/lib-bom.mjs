// Shared helpers for talking to Box Office Mojo politely.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const RAW_DIR = join(ROOT, "data/raw");
if (!existsSync(RAW_DIR)) mkdirSync(RAW_DIR, { recursive: true });

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const jitter = (base, spread) => base + Math.floor(Math.random() * spread);

// Fetch with a browser-ish UA, one retry on transient failure. Caches nothing
// itself — callers decide what to persist.
export async function fetchText(url, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, {
        headers: {
          "User-Agent": UA,
          "Accept-Language": "en-US,en;q=0.9",
          Accept: "text/html,application/xhtml+xml",
        },
      });
      if (r.status === 200) return await r.text();
      if (r.status === 404) return null;
      throw new Error(`HTTP ${r.status}`);
    } catch (err) {
      if (attempt >= retries) throw err;
      await sleep(jitter(8000, 4000));
    }
  }
}

const strip = (s) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const money = (s) => {
  const n = Number(String(s).replace(/[^0-9]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

const normTitle = (s) =>
  s.toLowerCase().replace(/&amp;/g, "&").replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\bthe\b/g, "").trim().replace(/\s+/g, " ");

// Pull the visible result rows from a BOM search page: the bold title anchor plus
// its "(YYYY)" span. Ignores the sibling poster-image anchor.
function parseSearchRows(doc) {
  const rows = [];
  const re = /<a class="a-size-medium a-link-normal[^"]*" href="\/(?:title|release)\/(tt\d+)\/[^"]*">([^<]+)<\/a>\s*<span class="a-color-secondary">\s*\((\d{4})\)/g;
  let m;
  while ((m = re.exec(doc))) rows.push({ id: m[1], title: m[2].trim(), year: Number(m[3]) });
  return rows;
}

// Resolve a film title+year to a Box Office Mojo /title/ttXXXX id via site search.
// Returns { id, matchedText, candidates } or null. Retries once with punctuation
// stripped — BOM search returns zero results for some colon'd titles.
export async function resolveTitleId(title, year, html) {
  const want = normTitle(title);
  const wantYear = Number(year);

  const tryQuery = async (q, preFetched) => {
    const doc = preFetched ?? (await fetchText("https://www.boxofficemojo.com/search/?q=" + encodeURIComponent(q)));
    return doc ? parseSearchRows(doc) : [];
  };

  let rows = await tryQuery(title, html);
  if (!rows.length) {
    const cleaned = title.replace(/[:–—]/g, " ").replace(/\s+/g, " ").trim();
    if (cleaned !== title) rows = await tryQuery(cleaned);
  }
  if (!rows.length) return null;

  const scored = rows.map((r) => {
    const t = normTitle(r.title);
    let score = 0;
    if (t === want) score += 100;
    else if (t.includes(want) || want.includes(t)) score += 60;
    if (Number.isFinite(wantYear) && Number.isFinite(r.year)) score += Math.max(0, 20 - Math.abs(r.year - wantYear) * 8);
    return { ...r, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const chosen = scored[0];
  return {
    id: chosen.id,
    matchedText: `${chosen.title} (${chosen.year})`,
    candidates: scored.slice(0, 5).map((c) => ({ id: c.id, text: `${c.title} (${c.year})`, score: c.score })),
  };
}

// Parse the summary box of a /title/ page.
export function parseTitlePage(html) {
  const out = {
    domestic: null,
    international: null,
    worldwide: null,
    opening_weekend_domestic: null,
    budget: null,
    earliest_release_date: null,
    mpaa: null,
    running_time_minutes: null,
    genres: null,
    distributor: null,
  };

  const sumStart = html.indexOf("mojo-performance-summary-table");
  if (sumStart !== -1) {
    const chunk = html.slice(sumStart, sumStart + 2500);
    const blocks = [...chunk.matchAll(/<span class="a-size-small">\s*([A-Za-z]+)[\s\S]*?<span class="money">([^<]+)<\/span>/g)];
    for (const b of blocks) {
      const key = b[1].toLowerCase();
      if (key === "domestic") out.domestic = money(b[2]);
      else if (key === "international") out.international = money(b[2]);
      else if (key === "worldwide") out.worldwide = money(b[2]);
    }
  }

  // Detail rows: <div class="a-section a-spacing-none"><span>Label</span><span>Value</span></div>
  for (const m of html.matchAll(/<div class="a-section a-spacing-none"><span>\s*([^<]+?)\s*<\/span><span>([\s\S]*?)<\/span><\/div>/g)) {
    const label = strip(m[1]);
    const valHtml = m[2];
    const val = strip(valHtml);
    if (label === "Domestic Opening") out.opening_weekend_domestic = money(val);
    else if (label === "Budget") out.budget = money(val);
    else if (label === "Earliest Release Date") out.earliest_release_date = val;
    else if (label === "MPAA") out.mpaa = val;
    else if (label === "Domestic Distributor") out.distributor = val.replace(/See full company information.*$/, "").trim();
    else if (label === "Running Time") {
      const hm = val.match(/(?:(\d+)\s*hr)?\s*(?:(\d+)\s*min)?/);
      if (hm) out.running_time_minutes = (Number(hm[1] || 0) * 60) + Number(hm[2] || 0) || null;
    } else if (label === "Genres") out.genres = val;
  }

  // The December 2026 redesign: totals moved to a "hero" block, the detail rows became a meta list,
  // and the domestic opening left the title page for the release-group page (parseReleaseGroupPage).
  // Box Office Mojo served both layouts side by side during the rollout, so both are read.
  const heroMoney = (label) => {
    const m = html.match(new RegExp('mojo-hero-total-label">(?:\\s*<span[^>]*></span>)?\\s*' + label + '\\b[\\s\\S]{0,160}?mojo-hero-total-value">([^<]+)<'));
    return m ? money(m[1]) : null;
  };
  if (html.includes("mojo-hero-totals")) {
    out.layout = "2026-12";
    out.worldwide ??= heroMoney("Worldwide");
    out.domestic ??= heroMoney("Domestic");
    out.international ??= heroMoney("International");
    const bud = html.match(/mojo-hero-budget-value">([^<]+)</);
    if (bud) out.budget ??= money(bud[1]);
    const meta = html.match(/<ul class="mojo-title-meta">([\s\S]*?)<\/ul>/);
    if (meta) {
      for (const li of meta[1].matchAll(/<li([^>]*)>([\s\S]*?)<\/li>/g)) {
        const val = strip(li[2].replace(/&middot;/g, " "));
        const hm = val.match(/^(?:(\d+)\s*hr)?\s*(?:(\d+)\s*min)?$/);
        if (li[1].includes("genres")) out.genres ??= val;
        else if (val && hm && (hm[1] || hm[2])) out.running_time_minutes ??= (Number(hm[1] || 0) * 60) + Number(hm[2] || 0) || null;
        else if (/^(G|PG|PG-13|R|NC-17|Not Rated|Unrated)$/i.test(val)) out.mpaa ??= val;
      }
    }
    const dist = html.match(/Domestic Distributor:\s*<\/span>\s*<a[^>]*>([^<]+)</);
    if (dist) out.distributor ??= strip(dist[1]);
    const erd = html.match(/Earliest Release Date[\s\S]{0,200}?mojo-area-banner-value[^>]*>([^<]+)</);
    if (erd) out.earliest_release_date ??= strip(erd[1]);
    const og = html.match(/href="(\/releasegroup\/gr\d+\/)[^"]*">Original Release</);
    if (og) out.original_release_group = og[1];
    // a film with a single release group has no group link, but its title page carries the same
    // "Opening Weekend (domestic)" block the group page does (a first-week film is always this case)
    out.opening_weekend_domestic ??= parseReleaseGroupPage(html).opening_weekend_domestic;
  }

  // International fallback: worldwide - domestic when BOM omits the split.
  if (out.international == null && out.worldwide != null && out.domestic != null) {
    out.international = out.worldwide - out.domestic;
    out._international_derived = true;
  }
  return out;
}

// The domestic opening weekend, from a release-group page (the 2026-12 layout keeps it there).
export function parseReleaseGroupPage(html) {
  const m = html.match(/Opening Weekend\s*<span[^>]*>\(domestic\)<\/span>\s*<\/span>\s*<br\/?>\s*<span[^>]*>\s*<span class="money">([^<]+)</);
  return { opening_weekend_domestic: m ? money(m[1]) : null };
}

export const io = { readFileSync, writeFileSync, existsSync, join };
