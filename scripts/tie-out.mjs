// Tie-out check: every hand-written number and claim in the prose (headlines, deks,
// notes, build log) is verified against the source data. Run it on every data refresh
// so a stale sentence can never quietly drift from what the charts compute.
//
//   node scripts/tie-out.mjs
//
// Exits 0 if every claim ties out, 1 (with a report) if any don't. Wired into
// `npm run build` and the weekly rebuild. Add a claim: drop another entry in CLAIMS.
//
//   node scripts/tie-out.mjs --fix
//
// rewrites the static prose where a claim is a plain capture (a count, a number word, a generated
// headline) and the data has moved, then checks again. The page rewrites these same sentences from
// the data at runtime, so the static copy is the no-JS fallback; --fix keeps it in step when a new
// film lands instead of failing the weekly deploy on "92" vs 93. Claims with no capture to rewrite
// (has / also) still fail, and still stop the build.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib-bom.mjs";

const web = JSON.parse(readFileSync(join(ROOT, "data/web.json"), "utf8"));
const cast = JSON.parse(readFileSync(join(ROOT, "data/web-cast.json"), "utf8"));
const SRC = join(ROOT, "src/index.html");
let html = readFileSync(SRC, "utf8");
const FIX = process.argv.includes("--fix");

const F = web.films;
const DC = new Set(["DCEU", "DCU", "Elseworlds"]);
const WORD = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen"];

// --- derived facts, computed the way the charts compute them ------------------
// §08: least-squares fit of worldwide gross on Rotten Tomatoes score, finished films with a score
const reviewFit = (() => {
  const pts = web.films.filter((f) => f.final && f.rt != null);
  const n = pts.length, mx = pts.reduce((s, f) => s + f.rt, 0) / n, my = pts.reduce((s, f) => s + f.ww, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const f of pts) { sxy += (f.rt - mx) * (f.ww - my); sxx += (f.rt - mx) ** 2; syy += (f.ww - my) ** 2; }
  return { slope: sxy / sxx, r: sxy / Math.sqrt(sxx * syy), n };
})();
const N = F.length;
const twoB = F.filter((f) => f.ww >= 2e9);
const b1 = (pred) => F.filter((f) => f.ww >= 1e9 && pred(f)).length;
const mcuB = b1((f) => f.u === "MCU");
const dcB = b1((f) => DC.has(f.u));
const foxB = b1((f) => f.u === "Fox");
const sonyB = b1((f) => f.u === "SSU");
const sinceYr = {};
F.filter((f) => f.ww >= 1e9).forEach((f) => { const y = +f.date.slice(0, 4); if (y >= 2020) sinceYr[y] = (sinceYr[y] || 0) + 1; });
const maxSince2020 = Math.max(0, ...Object.values(sinceYr));
// --- generated sentences: the same rules the page applies at runtime (renderClubCopy) --------------
const MARVEL = new Set(["MCU", "Fox", "SSU"]);
const num = (n) => (n < WORD.length ? WORD[n] : String(n));
const emList = (fs) => { const n = fs.map((f) => "<em>" + f.t.replace(/&/g, "&amp;") + "</em>"); return n.length < 2 ? n.join("") : n.slice(0, -1).join(", ") + " and " + n[n.length - 1]; };
const twoBHeadline = "Only " + num(twoB.length) + " film" + (twoB.length === 1 ? " has" : "s have") + " passed $2 billion" +
  (twoB.every((f) => MARVEL.has(f.u)) ? (twoB.length === 1 ? ", and it is Marvel" : ", and all " + num(twoB.length) + " are Marvel") : "");
const multiYears = Object.keys(sinceYr).filter((y) => sinceYr[y] > 1);
const beeHeadline = maxSince2020 <= 1 ? "Since 2020, no year has produced more than one billion-dollar film"
  : multiYears.length === 1 ? "Since 2020, only " + multiYears[0] + " has produced more than one billion-dollar film"
  : "Since 2020, no year has produced more than " + num(maxSince2020) + " billion-dollar films";
const late1B = F.filter((f) => +f.date.slice(0, 4) > 2022 && f.ww >= 1e9).sort((a, b) => (a.date < b.date ? -1 : 1));

const intl = F.map((f) => f.pctIntl).filter((x) => x != null).sort((a, b) => a - b);
const intlLo = Math.round(intl[0]), intlHi = Math.round(intl[intl.length - 1]);
const topFilm = F.slice().sort((a, b) => b.ww - a.ww)[0];
const mcuTotal = F.filter((f) => f.u === "MCU").reduce((s, f) => s + f.ww, 0);
const dcTotal = F.filter((f) => DC.has(f.u)).reduce((s, f) => s + f.ww, 0);
const ratio = mcuTotal / dcTotal;
const mult = (t) => { const f = F.find((x) => x.t === t); return f ? f.mult.toFixed(1) : "?"; };

const counts = cast.characters.map((x) => ({ n: x.n, f: (x.films || []).length })).sort((a, b) => b.f - a.f || a.n.localeCompare(b.n));
const yearTotal = (y) => (F.filter((f) => f.date.slice(0, 4) === String(y)).reduce((s, f) => s + f.ww, 0) / 1e9).toFixed(2);
const topChar = counts[0];
const singleAppear = counts.filter((x) => x.f === 1).length;
const maxFootprint = counts[0].f;
const minFootprint = 2; // the footprint chart filters to >= 2 appearances

// --- claims -------------------------------------------------------------------
// has:  HTML must contain this exact (data-derived) string.
// grab: run the regex on the HTML, compare the first capture group to `want`.
//       a regex that doesn't match at all is also a failure (the sentence moved).
const CLAIMS = [
  // the film count is hand-written into several sentences (the masthead/ledger stamp is
  // JS-generated from FILMS.length, so it's always right and isn't checked here); pin each
  // hand-typed instance so a partial update can't slip through
  { name: "film count — treemap", grab: /across all ([0-9]+) films/, want: String(N) },
  { name: "film count — split pies", grab: /be ([0-9]+) pies/, want: String(N) },
  { name: "film count — roster", grab: /all ([0-9]+) films in release order/, want: String(N) },
  { name: "film count — treemap note", grab: /A ([0-9]+)-row bar chart/, want: String(N) },
  { name: "film count — ledger headline", grab: /fourteen columns and ([0-9]+) rows/, want: String(N) },
  { name: "film count — method headline", grab: /One rule picks the ([0-9]+) films/, want: String(N) },
  { name: "film count — build log", grab: /It ended at <b>([0-9]+) films across six universes/, want: String(N) },
  { name: "film count — ledger note", grab: /same ([0-9]+) films as everything/, want: String(N) },
  { name: "$2B club headline (§02)", grab: /<h3 id="h-treemap">([^<]+)<\/h3>/, want: twoBHeadline },
  { name: "MCU $1B count (§04 headline)", grab: /cleared \$1 billion ([a-z]+) times/i, want: WORD[mcuB] },
  { name: "DC $1B count (§04 headline)", grab: /DC ([a-z]+) times/i, want: WORD[dcB] },
  { name: "Fox & Sony $1B = never (§04)", also: () => (foxB === 0 && sonyB === 0) || `Fox ${foxB}, Sony ${sonyB} cleared $1B`,
    has: "Fox and Sony never" },
  { name: "since-2020 $1B-films-a-year headline (§03)", grab: /<h3 id="h-bee">([^<]+)<\/h3>/, want: beeHeadline },
  { name: "§03 dek most $1B films in a year since 2020", grab: /thin out to ([a-z]+) a year at most/, want: num(Math.max(1, maxSince2020)) },
  { name: "overseas split range (§09)", has: `${intlLo}% to ${intlHi}%` },
  { name: "top film is the $2.8B one", has: `$${(topFilm.ww / 1e9).toFixed(1)}B`, note: `${topFilm.t}` },
  { name: "Aquaman legs multiplier (§07 dek)", grab: /Aquaman<\/em> finished at ([0-9.]+)&times;/, want: mult("Aquaman") },
  { name: "Joker: Folie à Deux legs multiplier (§07 dek)", grab: /Folie &agrave; Deux<\/em> managed ([0-9.]+)&times;/, want: mult("Joker: Folie à Deux") },
  { name: "Spider-Man appearances (§11 headline)", grab: /Spider-Man has been in ([a-z]+) films/i, want: WORD[topChar.f],
    also: () => (topChar.n === "Spider-Man") || `top character is ${topChar.n}, not Spider-Man` },
  { name: "single-appearance characters (~130)", grab: /there are ~?([0-9]+) of them/i, want: String(singleAppear) },
  { name: "footprint range (§11 note)", grab: /small integers \(([0-9]+)&ndash;([0-9]+)\)/, want: String(minFootprint), want2: String(maxFootprint) },
  { name: "Marvel-to-DC ratio supports 'nearly three to one'", also: () => (ratio >= 2.6 && ratio < 3.0) || `ratio is ${ratio.toFixed(2)}x, re-word §01` },
  // --- added after the 2026-09-08 eight-lane audit: the static prose is the no-JS fallback and
  // what an editor reads, so it is held to the same numbers the generators produce at runtime
  { name: "§04 dek names every post-2022 $1B film", grab: /and only (.+?) ha(?:s|ve) cleared the line since/, want: emList(late1B) },
  { name: "§06 dek widest miss (static)", grab: /widest miss at &minus;\$([0-9]+)M/, want: String(Math.round(-Math.min(...F.filter((f) => f.final && f.budget).map((f) => f.ww - 2.5 * f.budget)) / 1e6)) },
  { name: "§06 dek widest hit (static)", grab: /widest hit at \+\$([0-9.]+)B/, want: (Math.max(...F.filter((f) => f.final && f.budget).map((f) => f.ww - 2.5 * f.budget)) / 1e9).toFixed(2) },
  { name: "§01 year note peaks", grab: /high-water mark, near \$([0-9.]+)B and \$([0-9.]+)B/, want: yearTotal(2018), want2: yearTotal(2019) },
  // --- added after the 2026-12-14 audit: typed statistics and a count that had drifted unchecked
  { name: "§08 correlation, r to two places", grab: /r&nbsp;=&nbsp;(0\.[0-9]{2}) is real but moderate/, want: reviewFit.r.toFixed(2) },
  { name: "§08 dek slope, $M of gross per critic point", grab: /about \$([0-9]+)M of worldwide gross per point of critic score/, want: String(Math.round(reviewFit.slope / 1e6)) },
  { name: "§11 dek single-appearance count (static)", grab: /([0-9]+) characters with a single appearance/, want: String(cast.characters.filter((c) => (c.films || []).length === 1).length) },
  { name: "§10 note roster row count", grab: /in six or more films, ([0-9]+) of them/, want: String(cast.characters.filter((c) => (c.films || []).length >= 6).length) },
  { name: "§11 dek second tier", grab: /are next at ([a-z]+), then/, want: WORD[counts[1].f],
    also: () => { const t = counts.filter((c) => c.f === counts[1].f).map((c) => c.n); const dek = (html.match(/<p class="dek" id="d-foot">([\s\S]*?)<\/p>/) || [])[1] || ""; const miss = t.filter((n) => !dek.includes(n)); return miss.length === 0 || `second tier names missing: ${miss.join(", ")}`; } },
  { name: "§14 budget estimate share is 'a third'", also: () => { const s = F.filter((f) => f.budgetEst).length / N; return (s >= 0.27 && s <= 0.4) || `estimate share is ${(s * 100).toFixed(0)}%`; }, has: "A third are estimates" },
  { name: "§14 'none before 2010'", also: () => F.every((f) => !f.budgetEst || +f.date.slice(0, 4) >= 2010) || "an estimated budget sits before 2010", has: "none before 2010" },
  { name: "in-release films are held out of the reviews scatter and the legs chart (source filters)",
    also: () => (html.includes("return f.rt != null && f.final") && html.includes("f.mult != null && f.final")) || "a final filter was removed from renderReviews or renderLegs" },
  { name: "contents pill section count", grab: /Contents &middot; ([0-9]+) sections, ([0-9]+) tabs/, want: String((html.match(/<section class="view[^"]*" id="v-[^"]+" data-tab=/g) || []).length),
    want2: String(new Set([...html.matchAll(/<section class="view[^"]*" id="v-[^"]+" data-tab="([^"]+)"/g)].map((m) => m[1])).size) },
  { name: "one MIN_N constant governs small-n muting", also: () => ((html.match(/MIN_N/g) || []).length >= 6) || "MIN_N is referenced fewer than 6 times; a threshold was hard-coded again" },
  // the §15 fold-out counts are hand-typed into their own summaries — count the markup
  { name: "§15 follow-up count on the fold", grab: new RegExp('Every follow-up, in order<span class="cnt">(?:<span class="sr-only">[^<]*</span>)?([0-9]+) asks'), want: String(countItems("asks", "li")) },
  { name: "§15 bug count on the fold", grab: new RegExp('The bugs<span class="cnt">(?:<span class="sr-only">[^<]*</span>)?([0-9]+) caught'), want: String(countAfter("The bugs", "dt")) },
  { name: "§15 design-call count on the fold", grab: new RegExp('The design calls<span class="cnt">(?:<span class="sr-only">[^<]*</span>)?([0-9]+) calls'), want: String(countAfter("The design calls", "dt")) },
  // --- added after the 2026-09-19 Turnstile audit (box-office conventions) ---------------------
  { name: "every midweek opener's multiplier counts its opening through the first Sunday",
    also: () => { const odd = F.filter((f) => f.open && new Date(f.date + "T12:00:00Z").getUTCDay() !== 5 && !f.open1);
      return odd.length === 0 || `opens on a non-Friday with no entry in data/trade-conventions.json opening_through_first_sunday: ${odd.map((f) => f.t + " (" + f.date + ")").join(", ")}`; } },
  { name: "§07 note counts the midweek openers", grab: /The ([a-z]+) midweek openers/, want: WORD[F.filter((f) => f.open1).length] },
  { name: "§14 filed-budget count", grab: /\(([a-z]+) recent Marvel Studios films, \$([0-9]+)M to \$[0-9]+M/, want: WORD[F.filter((f) => f.filed).length],
    want2: String(Math.round(Math.min(...F.filter((f) => f.filed).map((f) => f.budget)) / 1e6)) },
  { name: "§14 filed-budget top of range", grab: /recent Marvel Studios films, \$[0-9]+M to \$([0-9]+)M/, want: String(Math.round(Math.max(...F.filter((f) => f.filed).map((f) => f.budget)) / 1e6)) },
  { name: "§06 static dek flags a filed-cost widest miss exactly when it is one",
    also: () => { const done = F.filter((f) => f.final && f.budget); const miss = done.slice().sort((a, b) => (a.ww - 2.5 * a.budget) - (b.ww - 2.5 * b.budget))[0];
      const dek = (html.match(/<p class="dek" id="d-profit">([\s\S]*?)<\/p>/) || [])[1] || ""; const says = dek.includes("studio&rsquo;s own filing");
      return says === !!miss.filed || `widest miss is ${miss.t} (filed: ${!!miss.filed}); the static dek ${says ? "says" : "does not say"} it is a filing`; } },
];

// count <li>/<dt> inside one §15 card, so its hand-typed "N asks" can't drift
function sliceCard(startNeedle) {
  const i = html.indexOf(startNeedle);
  if (i < 0) return "";
  const end = html.indexOf("</details>", i);
  return html.slice(i, end < 0 ? html.length : end);
}
function countItems(olClass, tag) {
  const i = html.indexOf('<ol class="' + olClass + '">');
  if (i < 0) return -1;
  const end = html.indexOf("</ol>", i);
  return (html.slice(i, end).match(new RegExp("<" + tag + ">", "g")) || []).length;
}
function countAfter(title, tag) {
  const body = sliceCard(">" + title + "<span");
  return (body.match(new RegExp("<" + tag + ">", "g")) || []).length;
}

// --- run ----------------------------------------------------------------------
function check() {
  const fails = [], fixes = [];
  for (const c of CLAIMS) {
    if (c.has && !html.includes(c.has)) {
      fails.push(`${c.name}: HTML is missing "${c.has}"${c.note ? " (" + c.note + ")" : ""}`);
    }
    if (c.grab) {
      const m = html.match(new RegExp(c.grab.source, c.grab.flags.replace("d", "") + "d"));
      if (!m) { fails.push(`${c.name}: pattern ${c.grab} not found in HTML (sentence changed?)`); }
      else {
        const got = (m[1] !== undefined ? m[1] : m[2]);
        const bad1 = String(got) !== String(c.want), bad2 = c.want2 !== undefined && String(m[2]) !== String(c.want2);
        if (bad1) fails.push(`${c.name}: HTML says "${got}", data says "${c.want}"`);
        if (bad2) fails.push(`${c.name}: HTML upper "${m[2]}", data says "${c.want2}"`);
        // a value the data could not produce (a fit over films with no scores, a missing field) is
        // never written into the page: it stays a failure for a person to read
        const writable = (v) => !/NaN|undefined|null|Infinity/.test(String(v)) && String(v) !== "";
        // rightmost group first, so the earlier group's offsets stay valid
        if (bad2 && m.indices[2] && writable(c.want2)) fixes.push({ name: c.name, at: m.indices[2], from: m[2], to: String(c.want2) });
        if (bad1 && m.indices[1] && writable(c.want)) fixes.push({ name: c.name, at: m.indices[1], from: m[1], to: String(c.want) });
      }
    }
    if (c.also) {
      const r = c.also();
      if (r !== true) fails.push(`${c.name}: ${r}`);
    }
  }
  return { fails, fixes };
}

let { fails, fixes } = check();
if (FIX && fixes.length) {
  // one rewrite per pass, re-checking in between: every offset comes from the text as it stands
  const done = [];
  for (let guard = 0; fixes.length && guard < 200; guard++) {
    const f = fixes[0];
    html = html.slice(0, f.at[0]) + f.to + html.slice(f.at[1]);
    done.push(f);
    ({ fails, fixes } = check());
  }
  writeFileSync(SRC, html);
  console.log(`tie-out --fix rewrote ${done.length} static claim(s) in src/index.html:`);
  done.forEach((f) => console.log(`  ~ ${f.name}: "${f.from}" -> "${f.to}"`));
}

if (fails.length) {
  console.error(`\nTIE-OUT FAILED — ${fails.length} claim(s) don't match the data:\n`);
  fails.forEach((f) => console.error("  ✗ " + f));
  console.error("\nFix the prose in src/index.html (or the data), then re-run.\n");
  process.exit(1);
}
console.log(`tie-out OK — ${CLAIMS.length} claims verified against ${N} films`);
