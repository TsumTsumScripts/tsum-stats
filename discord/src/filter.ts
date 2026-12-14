// /tsumstats compare's options → what to compute: the Tsums, unit, range, skill level and build,
// checked against the catalog and the command's own choices. From that request come the global
// engine's filter (summary's query) and the link to the same view on tsumstats.page; the two are
// built side by side so the card and the page it links to show the same rounds (a test parses
// the link back into the filter).
//
// The range is the Stats page's rolling one (sections/Stats.svelte: range): the global site's days
// are UTC days, `days=N` covers today and the N-1 before it, from 00:00 UTC, with no end.
import { BY_ID, TSUMS, fold } from "./autocomplete";

export interface CompareRequest {
  /** Catalog ids, 2 to 4, distinct, in the order given. */
  picked: string[];
  unit: "coins" | "medals";
  days: number;
  /** A skill level, or null for every one. */
  skill: number | null;
  build: "global" | "jp" | null;
}

export const DAYS = [7, 30, 90], DEFAULT_DAYS = 7;
export const SITE = "https://tsumstats.page/";

type Opt = { name: string; type?: number; value?: unknown };

/**
 * A Tsum option's value as a catalog id: the id itself (an autocomplete pick), else the one Tsum
 * whose name is exactly what was typed (Enter before a suggestion came). Null otherwise.
 */
export function resolveTsum(value: string): string | null {
  if (BY_ID.has(value)) return value;
  const q = fold(value);
  if (!q) return null;
  const exact = TSUMS.filter(t => t.keys.includes(q));
  return exact.length === 1 ? exact[0].id : null;
}

/** Up to three names close to what was typed, for "did you mean". */
function closest(value: string): string[] {
  const q = fold(value);
  if (!q) return [];
  return TSUMS.filter(t => t.keys.some(k => k.startsWith(q) || k.includes(q)))
    .slice(0, 3).map(t => t.name);
}

/** The options as a request, or the reason they aren't one (said to the player, privately). */
export function parseCompare(options: Opt[]): { request: CompareRequest } | { error: string } {
  const get = (name: string) => options.find(o => o.name === name)?.value;
  const picked: string[] = [];
  for (const n of [1, 2, 3, 4]) {
    const v = get(`tsum${n}`);
    if (v === undefined) continue;
    const text = String(v).slice(0, 100);
    const id = resolveTsum(text);
    if (!id) {
      const near = closest(text);
      return { error: `I don't know a Tsum called "${text}".${near.length ? ` Did you mean ${near.join(", ")}?` : ""} Pick one from the list as you type.` };
    }
    if (!picked.includes(id)) picked.push(id);
  }
  if (picked.length < 2) return { error: "Pick at least two different Tsums to compare." };

  const unit = get("unit") === "medals" ? "medals" : "coins";
  const days = Number(get("days") ?? DEFAULT_DAYS);
  if (!DAYS.includes(days)) return { error: `The range is one of ${DAYS.join(", ")} days.` };
  const rawSkill = get("skill");
  const skill = rawSkill === undefined ? null : Number(rawSkill);
  if (skill !== null && !(Number.isInteger(skill) && skill >= 1 && skill <= 6)) return { error: "The skill level is 1 to 6." };
  const rawBuild = get("build");
  const build = rawBuild === "global" || rawBuild === "jp" ? rawBuild : null;
  if (rawBuild !== undefined && !build) return { error: "The build is Global or Japan." };
  return { request: { picked, unit, days, skill, build } };
}

/** "YYYY-MM-DD", the UTC day `days - 1` before `now`'s: the range's first day. */
export function firstDay(days: number, now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - days + 1);
  return d.toISOString().slice(0, 10);
}

/** The engine's summary query, as the Stats page sends it for the same link. */
export function filterOf(r: CompareRequest, now = new Date()): Record<string, string> {
  return {
    tsum: r.picked.join(","),
    coins: r.unit === "medals" ? "medals" : "",
    from: new Date(`${firstDay(r.days, now)}T00:00:00Z`).toISOString(),
    to: "",
    skill: r.skill === null ? "" : String(r.skill),
    build: r.build ?? "",
    // Each Tsum at its highest skill level unless one is asked for, as the Stats page asks (lib/topLevel.js).
    tsumLevels: r.skill === null ? "1" : "",
  };
}

/** The link's params: the page's own names, defaults left out. */
export function linkParams(r: CompareRequest): URLSearchParams {
  const p = new URLSearchParams({ tsum: r.picked.join(","), days: String(r.days) });
  if (r.unit === "medals") p.set("coins", "medals");
  if (r.skill !== null) p.set("skill", String(r.skill));
  if (r.build) p.set("build", r.build);
  return p;
}

/** The same view on tsumstats.page (App.svelte's hash routes). */
export const linkOf = (r: CompareRequest) => `${SITE}#/stats?${linkParams(r).toString().replace(/%2C/g, ",")}`;

/** "Coins · last 7 days · skill 6 · Japan": the card's filter line. */
export function describe(r: CompareRequest): string {
  return [r.unit === "medals" ? "Medals" : "Coins", `last ${r.days} days`, r.skill !== null ? `skill ${r.skill}` : "",
    r.build === "jp" ? "Japan" : r.build === "global" ? "Global" : ""].filter(Boolean).join(" · ");
}
