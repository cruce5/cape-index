// Slim data/characters.json + data/cast-raw.json into data/web-cast.json for the page.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib-bom.mjs";

const chars = JSON.parse(readFileSync(join(ROOT, "data/characters.json"), "utf8")).characters;
const filmOrder = JSON.parse(readFileSync(join(ROOT, "data/films.json"), "utf8")).films.map((f) => f.title);

const primaryUniverse = (c) => {
  // the universe the character is most associated with = where it appears most
  const t = {};
  c.films.forEach((f) => { t[f.universe] = (t[f.universe] || 0) + 1; });
  // a tie goes to the universe the character appeared in first (the page says so in §10)
  const first = {};
  c.films.forEach((f) => { if (!(f.universe in first) || f.date < first[f.universe]) first[f.universe] = f.date; });
  return Object.keys(t).sort((a, b) => t[b] - t[a] || (first[a] < first[b] ? -1 : 1))[0];
};

// The scraped real_name is whatever sat left of the slash in a Wikipedia credit, so some are an
// epithet, a rank or half a name. These are the ones a reader would see as a mistake; null drops
// the line. Anything that only restates the character's own name is dropped as well.
const REAL_FIX = {
  "Professor X": "Charles Xavier", "William Stryker": null, "Superman": "Clark Kent", "Quicksilver": "Peter / Pietro Maximoff",
  "Ares": "Sir Patrick Morgan", "Banshee": "Sean Cassidy", "Shatterstar": null, "The Penguin": "Oswald Cobblepot",
  "Typhoid Mary": "Mary Walker", "Drax": null, "Ronan": null, "Kang": null, "Gorr": null, "Mephisto": null,
  "Kraglin": null, "Venom": "Eddie Brock", "Silver Fox": "Kayla Silverfox",
};
const cleanReal = (c) => {
  if (c.name in REAL_FIX) return REAL_FIX[c.name];
  const r = c.real_name || null;
  if (!r) return null;
  const norm = (x) => x.toLowerCase().replace(/^the /, "").replace(/\s*\(.*\)$/, "").trim();
  return norm(r) === norm(c.name) || c.name.toLowerCase().includes("(" + r.toLowerCase() + ")") ? null : r;
};

const characters = chars.map((c) => {
  const films = c.films.filter((f) => filmOrder.includes(f.title));
  const fa = {};
  films.forEach((f) => { if (f.actor) fa[f.title] = f.actor; });
  return {
    n: c.name,
    real: cleanReal(c),
    u: primaryUniverse(c),
    actors: c.actors,
    films: films.map((f) => f.title),
    fa, // film title -> actor in that film
  };
});

const byFilm = {};
filmOrder.forEach((t) => { byFilm[t] = []; });
characters.forEach((c) => c.films.forEach((t) => byFilm[t].push(c.n)));

writeFileSync(join(ROOT, "data/web-cast.json"), JSON.stringify({
  generated: JSON.parse(readFileSync(join(ROOT, "data/films.json"), "utf8")).meta.generated,
  source: "English Wikipedia film cast sections",
  note: "Costumed / codenamed characters only. Recasts counted as one character (see .actors).",
  characters,
  byFilm,
}));
console.log(`web-cast.json — ${characters.length} characters, ${(JSON.stringify({ characters, byFilm }).length / 1024).toFixed(0)} KB`);
