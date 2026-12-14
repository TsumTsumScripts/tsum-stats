// The compare path without Discord: the options checked and turned into the engine's filter and
// the site's link (the two must stay the same view), the slimming loader, and comparisons over
// real published files (test/fixtures/global: seven days to 2026-12-08, cut down to Ariel+,
// Minnie (Transformed) and Gadget, which has too few rounds to win), plus the deadline.
import { afterEach, describe, expect, it } from "vitest";
import { createGlobalEngine } from "../../ui/src/lib/global/engine.js";
import { cleanDays } from "../../ui/src/lib/format.js";
import { compare, TooMuch } from "../src/compare";
import { answer, embedOf, net, type Payload } from "../src/discord";
import { type CompareRequest, filterOf, firstDay, linkOf, linkParams, parseCompare, resolveTsum } from "../src/filter";
import { BASE, slim, slimLoader } from "../src/load";
import { cardKey } from "../src/cache";
import { headToHeadRows } from "../../ui/src/lib/headToHead.js";

const files = import.meta.glob("./fixtures/global/*.json", { eager: true, import: "default" }) as Record<string, unknown>;
const fixture = (name: string) => files[`./fixtures/global/${name}`];
/**
 * The global site over the fixtures: the GLOBAL binding and the public URL (net.fetch, which
 * the loader reads parts through), counting reads; `manifest` swaps the manifest. Every read is
 * in `reads`, the binding's alone in `bound`.
 */
function fixtureGlobal(manifest?: unknown) {
  const reads: string[] = [], bound: string[] = [];
  const serve = (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    expect(url.startsWith(BASE)).toBe(true);
    const name = url.slice(BASE.length);
    reads.push(name);
    const body = name === "manifest.json" && manifest ? manifest : fixture(name);
    // A fresh copy each read: the loader slims what it gets in place.
    return body ? Response.json(structuredClone(body)) : new Response("missing", { status: 404 });
  };
  net.fetch = async input => serve(input);
  const global = { async fetch(input: RequestInfo | URL) { bound.push(String(input)); return serve(input); } } as unknown as Fetcher;
  return { global, reads, bound };
}
const realFetch = net.fetch;
afterEach(() => { net.fetch = realFetch; });

const NOW = new Date("2026-12-08T22:00:00Z");
const req = (o: Partial<CompareRequest> = {}): CompareRequest =>
  ({ picked: ["arielplus", "minnietrans"], unit: "coins", days: 7, skill: null, build: null, ...o });
const opts = (o: Record<string, unknown>) => Object.entries(o).map(([name, value]) => ({ name, value }));

describe("options", () => {
  it("takes catalog ids, and names typed out in full", () => {
    expect(resolveTsum("arielplus")).toBe("arielplus");
    expect(resolveTsum("Ariel+")).toBe("arielplus");
    expect(resolveTsum("ariel")).toBe("ariel");
    expect(resolveTsum("Ari")).toBeNull();
    const out = parseCompare(opts({ tsum1: "Ariel+", tsum2: "minnietrans", unit: "medals", days: 30, skill: 6, build: "jp" }));
    expect(out).toEqual({ request: { picked: ["arielplus", "minnietrans"], unit: "medals", days: 30, skill: 6, build: "jp" } });
  });

  it("says what is wrong, and suggests names", () => {
    const unknown = parseCompare(opts({ tsum1: "Ari", tsum2: "minnietrans" }));
    expect("error" in unknown && unknown.error).toMatch(/"Ari".*Did you mean/);
    expect(parseCompare(opts({ tsum1: "arielplus", tsum2: "arielplus" }))).toEqual({ error: expect.stringMatching(/two different/) });
    expect(parseCompare(opts({ tsum1: "arielplus" }))).toEqual({ error: expect.stringMatching(/two different/) });
    expect("error" in parseCompare(opts({ tsum1: "arielplus", tsum2: "ariel", days: 8 }))).toBe(true);
    expect("error" in parseCompare(opts({ tsum1: "arielplus", tsum2: "ariel", skill: 7 }))).toBe(true);
    expect("error" in parseCompare(opts({ tsum1: "arielplus", tsum2: "ariel", build: "cn" }))).toBe(true);
  });

  it("defaults to coins over the last 7 days, every skill level and build", () => {
    expect(parseCompare(opts({ tsum1: "arielplus", tsum2: "ariel" }))).toEqual({ request: req({ picked: ["arielplus", "ariel"] }) });
  });
});

describe("filter and link", () => {
  it("starts the range at 00:00 UTC, days - 1 before today", () => {
    expect(firstDay(7, NOW)).toBe("2026-12-02");
    expect(firstDay(1, new Date("2026-12-08T00:00:00Z"))).toBe("2026-12-08");
    expect(firstDay(30, new Date("2026-03-01T12:00:00Z"))).toBe("2026-01-31");
    expect(filterOf(req(), NOW)).toEqual({ tsum: "arielplus,minnietrans", coins: "", from: "2026-12-02T00:00:00.000Z", to: "", skill: "", build: "", tsumLevels: "1" });
  });

  it("links to the view the card shows", () => {
    for (const r of [req(), req({ unit: "medals", days: 90, skill: 4, build: "global", picked: ["a", "b", "c"] })]) {
      // What the Stats page makes of the link's params (Stats.svelte: fromParams, range, filterParams).
      const p = new URL(linkOf(r).replace("#/stats", "")).searchParams;
      const days = Number(cleanDays(p.get("days"), "7"));
      const d = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate()));
      d.setUTCDate(d.getUTCDate() - days + 1);
      // The page asks for the rows per skill level unless the rail picks levels (Stats.svelte: fetchSummary).
      const page = { tsum: p.get("tsum") ?? "", coins: p.get("coins") ?? "", from: d.toISOString(), to: "", skill: p.get("skill") ?? "", build: p.get("build") ?? "",
        tsumLevels: p.get("skill") ? "" : "1" };
      expect(page).toEqual(filterOf(r, NOW));
    }
    expect(linkOf(req())).toBe("https://tsumstats.page/#/stats?tsum=arielplus,minnietrans&days=7");
    expect([...linkParams(req({ unit: "medals" })).keys()]).toEqual(["tsum", "days", "coins"]);
  });
});

describe("loading", () => {
  it("keeps the named Tsums' cells and bins only", () => {
    const part = structuredClone(fixture("day-2026-12-07.14765a27.json")) as { cells: { n: number; tsum: string[] }; bins: { n: number; tsum: string[] } };
    const before = part.cells.n;
    slim(part as never, new Set(["gadget"]));
    expect(part.cells.n).toBeGreaterThan(0);
    expect(part.cells.n).toBeLessThan(before);
    expect(new Set(part.cells.tsum)).toEqual(new Set(["gadget"]));
    expect(new Set(part.bins.tsum)).toEqual(new Set(["gadget"]));
    for (const v of Object.values(part.cells)) if (Array.isArray(v)) expect(v.length).toBe(part.cells.n);
  });

  it("gives the same figures as the files unslimmed", async () => {
    const { global } = fixtureGlobal();
    const filter = filterOf(req(), NOW);
    const slimmed = await createGlobalEngine(slimLoader(global, new Set(req().picked))).call("summary", filter);
    const whole = await createGlobalEngine({ json: async (n: string) => (await net.fetch(BASE + n)).json() }).call("summary", filter);
    expect(slimmed.tsums).toEqual(whole.tsums);
    expect(slimmed.medals).toEqual(whole.medals);
  });
});

describe("compare", () => {
  it("compares over the range, reading the manifest once", async () => {
    const { global, reads, bound } = fixtureGlobal();
    const c = await compare(global, req({ picked: ["arielplus", "minnietrans", "gadget"] }), NOW);
    expect(reads.filter(r => r === "manifest.json")).toHaveLength(1);
    expect(reads).toHaveLength(8);
    // Only the manifest through the binding: a request may make at most 32 binding calls.
    expect(bound).toEqual([BASE + "manifest.json"]);
    expect(c.columns.map(x => x.name)).toEqual(["Ariel+", "Magic Wand Minnie (Change)", "Gadget Hackwrench"]);
    const [ariel, minnie, gadget] = c.columns;
    expect(ariel.rounds).toBeGreaterThan(1000);
    expect(minnie.rounds).toBeGreaterThan(1000);
    expect(ariel.players).toBeGreaterThan(0);
    expect(ariel.color).toMatch(/^#[0-9a-f]{6}$/i);
    // Gadget shows its figures but never wins a row.
    expect(gadget.rounds).toBeGreaterThan(0);
    expect(gadget.rounds).toBeLessThan(50);
    expect(gadget).toMatchObject({ ranked: false, note: "too few rounds", wins: 0, leader: false });
    for (const row of c.rows) expect(row.cells[2].best).toBe(false);
    expect(c.rows.find(r => r.label === "Rounds")?.cells[2].text).toBe(String(gadget.rounds));
    // A winner only where luck is ruled out: expected coins per hour, at most.
    expect(c.rows.filter(r => r.cells.some(x => x.best)).map(r => r.label)).toEqual(c.contests ? ["Expected coins per hour"] : []);
    expect(c.generatedAt).toMatch(/^2026-12-08T/);
    expect(c.link).toBe("https://tsumstats.page/#/stats?tsum=arielplus,minnietrans,gadget&days=7");
  });

  it("makes one binding call for 90 days of parts", async () => {
    const { global, reads, bound } = fixtureGlobal();
    await compare(global, req({ days: 90 }), NOW);
    expect(reads.length).toBeGreaterThan(1);
    expect(bound).toHaveLength(1);
  });

  it("says when a Tsum earns no medals", async () => {
    const { global } = fixtureGlobal();
    const c = await compare(global, req({ unit: "medals" }), NOW);
    const medal = (fixture("manifest.json") as { medalTsums: string[] }).medalTsums;
    expect(medal).toContain("arielplus");
    expect(medal).not.toContain("minnietrans");
    expect(c.columns[1].note).toBe("earns no medals");
    expect(c.rows.map(r => r.label)).toContain("Medals per hour");
  });

  it("shows a Tsum with no rounds in the range as such", async () => {
    const { global } = fixtureGlobal();
    const c = await compare(global, req({ picked: ["arielplus", "elsa"] }), NOW);
    expect(c.columns[1]).toMatchObject({ rounds: 0, note: "no rounds", wins: 0 });
  });

  it("refuses a range of more files than a command may load", async () => {
    const m = structuredClone(fixture("manifest.json")) as { parts: { from: string; to: string; file: string }[] };
    m.parts = Array.from({ length: 200 }, () => m.parts[0]).map((p, i) => ({ ...p, to: `2026-12-${String((i % 9) + 3).padStart(2, "0")}` }));
    const { global, reads } = fixtureGlobal(m);
    await expect(compare(global, req(), NOW)).rejects.toBeInstanceOf(TooMuch);
    expect(reads).toEqual(["manifest.json"]);
  });

  it("writes a text embed: names, counts, rows and the link", async () => {
    const { global } = fixtureGlobal();
    const c = await compare(global, req(), NOW);
    const p = embedOf(c, "Head to head");
    const e = (p.embeds as { title: string; url: string; description: string; fields: { name: string; value: string }[] }[])[0];
    expect(e.url).toBe(c.link);
    expect(e.fields[0].value).toMatch(/^[\d,]+ rounds · \d+ players/);
    expect(e.description).toContain("**Expected coins per hour**");
    expect(JSON.stringify(p.components)).toContain(c.link);
  });
});

describe("the deadline", () => {
  it("edits once with the result", async () => {
    const edits: Payload[] = [];
    await answer(async p => { edits.push(p); return true; }, async () => ({ payload: { content: "ok" } }), () => ({ content: "failed" }), 1000);
    expect(edits).toEqual([{ content: "ok" }]);
  });

  it("edits once with the failure when the work throws or runs late", async () => {
    const edits: Payload[] = [];
    const why: unknown[] = [];
    const failure = (w: unknown) => { why.push(w); return { content: "failed" }; };
    await answer(async p => { edits.push(p); return true; }, async () => { throw new Error("boom"); }, failure, 1000);
    await answer(async p => { edits.push(p); return true; }, () => new Promise(() => {}), failure, 20);
    expect(edits).toEqual([{ content: "failed" }, { content: "failed" }]);
    expect(why[0]).toBeInstanceOf(Error);
    expect(why[1]).toBe("timeout");
  });
});

describe("a failed edit", () => {
  it("is followed by the text fallback, so the reply never stays on thinking", async () => {
    const edits: Payload[] = [];
    await answer(async (p, files) => { edits.push(p); return !files; }, async () => ({
      payload: { content: "card" }, files: [{ name: "a.png", type: "image/png", data: new Uint8Array() }], fallback: { content: "text" },
    }), () => ({ content: "failed" }), 1000);
    expect(edits).toEqual([{ content: "card" }, { content: "text" }]);
  });
});

describe("the card cache's key", () => {
  it("changes with the request, the range's first day and the global site's files", () => {
    const key = cardKey(req(), "2026-12-08T21:05:54Z", NOW);
    expect(key).toBe("https://tsumstats.page/discord/cache/card?tsum=arielplus%2Cminnietrans&days=7&first=2026-12-02&at=2026-12-08T21%3A05%3A54Z&v=3");
    expect(cardKey(req(), "2026-12-08T21:05:54Z", new Date("2026-12-08T23:59:00Z"))).toBe(key);
    expect(cardKey(req(), "2026-12-08T21:05:54Z", new Date("2026-12-09T00:01:00Z"))).not.toBe(key);
    expect(cardKey(req(), "2026-12-08T22:05:54Z", NOW)).not.toBe(key);
    expect(cardKey(req({ skill: 6 }), "2026-12-08T21:05:54Z", NOW)).not.toBe(key);
    expect(cardKey(req({ picked: ["minnietrans", "arielplus"] }), "2026-12-08T21:05:54Z", NOW)).not.toBe(key);
  });
});

describe("each Tsum at its highest level", () => {
  it("takes the highest level with MIN_ROUNDS rounds, else every level together", () => {
    const row = (tsum: string, rounds: number, coins: number, skill?: string) => ({ tsum, rounds, coins, ...(skill ? { skill } : {}) });
    const summary = {
      tsums: [row("a", 140, 1), row("b", 40, 2)],
      tsumLevels: [row("a", 60, 10, "5"), row("a", 50, 20, "6"), row("a", 30, 30, "7"), row("b", 40, 2, "3")],
      medals: { tsums: [], tsumLevels: [] },
    };
    const rows = headToHeadRows(summary) as { tsum: string; level: string | null; coins: number; allRounds: number }[];
    expect(rows.map(r => [r.tsum, r.level, r.coins, r.allRounds])).toEqual([["a", "6", 20, 140], ["b", null, 2, 40]]);
    // Without the rows per level (a level asked for): every Tsum as it comes.
    expect((headToHeadRows({ ...summary, tsumLevels: [] }) as { level: null }[]).map(r => r.level)).toEqual([null, null]);
  });
});
