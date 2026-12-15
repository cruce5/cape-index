// Politely walk Box Office Mojo for every film in data/films.json plus the
// post-Brave-New-World candidates in data/additions.json. Resumable: cached raw
// HTML in data/raw/ is reused, so re-runs only hit the network for gaps.
//
// Output: data/scraped.json  (one record per film, with resolved BOM id,
// the matched search blurb for eyeballing, and the parsed summary box.)
import { fetchText, resolveTitleId, parseTitlePage, parseReleaseGroupPage, sleep, jitter, io, ROOT, RAW_DIR } from "./lib-bom.mjs";
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const DELAY_BASE = Number(process.env.BOM_DELAY ?? 5000); // ms between network hits
const DELAY_SPREAD = 3000;
// BOM_REFRESH=1 forgets the cache for recent / upcoming films so a periodic rebuild
// actually pulls their climbing grosses. BOM_REFRESH_ALL=1 re-fetches every film: a re-release
// lands on an old film's page too (Endgame's 2026 run added $142.9M while its 2019 page sat
// frozen in the cache), and Box Office Mojo's lifetime counts every release.
const REFRESH = process.env.BOM_REFRESH === "1" || process.env.BOM_REFRESH_ALL === "1";
const REFRESH_MAX_AGE_DAYS = process.env.BOM_REFRESH_ALL === "1" ? Infinity : 300;

const films = JSON.parse(readFileSync(join(ROOT, "data/films.json"), "utf8")).films;
const additions = JSON.parse(readFileSync(join(ROOT, "data/additions.json"), "utf8")).candidates;

const targets = [
  ...films.map((f) => ({ title: f.title, year: f.release_date.slice(0, 4), release_date: f.release_date, universe: f.universe, bom_id: null, source: "baseline" })),
  ...additions.map((a) => ({ title: a.title, year: a.release_date.slice(0, 4), release_date: a.release_date, universe: a.universe, bom_id: a.bom_id, source: "addition" })),
];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const outPath = join(ROOT, "data/scraped.json");
const results = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : {};

// A film that had a worldwide gross last run and comes back with none has not been un-released: the
// page failed to parse (Box Office Mojo's 2026-12 redesign emptied 61 of 93 this way and would have
// cut the dataset to 41 films). Its last good record is kept, flagged stale, and the run exits
// non-zero once too many pile up, so a layout change stops the deploy without touching the data.
const STALE_LIMIT = Number(process.env.BOM_STALE_LIMIT ?? 5);
const OPENING_SETTLED_DAYS = 60; // after this an opening weekend no longer moves; carry it forward
const stale = [];

let netHits = 0;
async function cachedFetch(url, cacheKey) {
  const file = join(RAW_DIR, cacheKey + ".html");
  if (existsSync(file)) return readFileSync(file, "utf8");
  netHits++;
  process.stdout.write(`  net #${netHits}: ${url}\n`);
  const txt = await fetchText(url);
  if (txt) writeFileSync(file, txt);
  await sleep(jitter(DELAY_BASE, DELAY_SPREAD));
  return txt;
}

for (const t of targets) {
  const key = slug(`${t.title}-${t.year}`);
  if (REFRESH) {
    const ageDays = (Date.now() - Date.parse(t.release_date)) / 864e5;
    if (ageDays < REFRESH_MAX_AGE_DAYS) {
      const bom = results[key]?.bom_id || t.bom_id;
      if (bom) { const rf = join(RAW_DIR, "title-" + bom + ".html"); if (existsSync(rf)) rmSync(rf); }
      if (results[key]?.parsed?.worldwide != null) t.prev = results[key];
      delete results[key];
      console.log(`refresh  ${t.title} (${t.year}) — re-fetching`);
    }
  }
  if (results[key]?.parsed?.worldwide != null || results[key]?.status === "unreleased") {
    console.log(`skip  ${t.title} (${t.year}) — already have it`);
    continue;
  }
  console.log(`\n=> ${t.title} (${t.year}) [${t.universe}]`);

  let id = t.bom_id;
  let matchedText = t.bom_id ? "(pinned id)" : null;
  let candidates = null;
  if (!id) {
    const searchHtml = await cachedFetch(
      "https://www.boxofficemojo.com/search/?q=" + encodeURIComponent(t.title),
      "search-" + key
    );
    const r = await resolveTitleId(t.title, t.year, searchHtml);
    if (!r) {
      results[key] = { ...t, status: "no-search-match" };
      writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
      continue;
    }
    id = r.id;
    matchedText = r.matchedText;
    candidates = r.candidates;
  }

  let titleHtml = null;
  try {
    titleHtml = await cachedFetch(`https://www.boxofficemojo.com/title/${id}/`, "title-" + id);
  } catch (err) {
    if (!t.prev) throw err;
    console.log(`   fetch failed (${err.message})`);
  }
  if (!titleHtml && t.prev) {
    results[key] = { ...t.prev, stale: true, stale_since: t.prev.stale_since || new Date().toISOString() };
    writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
    stale.push(t.title);
    console.log(`   STALE  no page; kept ww=${t.prev.parsed.worldwide} from ${t.prev.scraped_at}`);
    continue;
  }
  if (!titleHtml) {
    results[key] = { ...t, bom_id: id, matchedText, status: "title-404" };
    writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
    continue;
  }
  const parsed = parseTitlePage(titleHtml);
  const prev = t.prev;
  if (parsed.worldwide == null && prev) {
    results[key] = { ...prev, stale: true, stale_since: prev.stale_since || new Date().toISOString() };
    writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
    stale.push(t.title);
    console.log(`   STALE  no gross parsed from a page that had one; kept ww=${prev.parsed.worldwide} from ${prev.scraped_at}`);
    continue;
  }
  // The 2026-12 layout keeps the domestic opening on the release-group page. A settled opening is
  // carried forward; a recent or never-seen one costs one more request.
  if (parsed.worldwide != null && parsed.opening_weekend_domestic == null) {
    const ageDays = (Date.now() - Date.parse(t.release_date)) / 864e5;
    const known = prev?.parsed?.opening_weekend_domestic ?? null;
    if (known != null && ageDays > OPENING_SETTLED_DAYS) {
      parsed.opening_weekend_domestic = known;
    } else if (parsed.original_release_group) {
      const rgFile = join(RAW_DIR, "rg-" + id + ".html");
      if (REFRESH && existsSync(rgFile)) rmSync(rgFile);
      const rgHtml = await cachedFetch("https://www.boxofficemojo.com" + parsed.original_release_group, "rg-" + id);
      parsed.opening_weekend_domestic = (rgHtml ? parseReleaseGroupPage(rgHtml).opening_weekend_domestic : null) ?? known;
    } else {
      parsed.opening_weekend_domestic = known;
    }
  }
  // fields the page dropped this time but had before (a budget, a rating) are kept, not nulled
  if (parsed.worldwide != null && prev?.parsed) {
    for (const k of ["budget", "mpaa", "running_time_minutes", "distributor", "genres", "earliest_release_date"]) parsed[k] ??= prev.parsed[k] ?? null;
  }
  const status = parsed.worldwide == null ? "unreleased-or-no-gross" : "ok";
  results[key] = {
    title: t.title,
    year: t.year,
    release_date: t.release_date,
    universe: t.universe,
    source: t.source,
    bom_id: id,
    bom_url: `https://www.boxofficemojo.com/title/${id}/`,
    matchedText,
    candidates,
    status,
    parsed,
    scraped_at: new Date().toISOString(),
  };
  writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
  console.log(`   ${status}  dom=${parsed.domestic} intl=${parsed.international} ww=${parsed.worldwide} open=${parsed.opening_weekend_domestic} budget=${parsed.budget}`);
}

if (stale.length) {
  console.log(`\nSTALE: ${stale.length} film(s) kept their last good figures: ${stale.join(", ")}`);
  if (stale.length > STALE_LIMIT) {
    console.error(`More than ${STALE_LIMIT} pages failed to parse. Box Office Mojo has probably changed its layout; fix parseTitlePage in scripts/lib-bom.mjs. Data left as it was.`);
    process.exitCode = 1;
  }
}
console.log(`\nDone. ${Object.keys(results).length} records, ${netHits} network hits this run. -> data/scraped.json`);
