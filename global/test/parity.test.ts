// The global site end to end, against the local server's own answers. Run by
// `go test ./internal/stats` (TestGlobalParity), which writes
// test/.parity/fixture.json: each player's uploads as the forwarder made them,
// and per case the route, the page's parameters and Summarize's answer for
// the same rounds in UTC days. The uploads go through the Worker, each pass on
// the clock the fixture gives it, its hourly job (run by POST
// /api/v1/admin/rollup) publishes the parts, and the page's global engine
// answers from them, as served at /data/global/: whole, then with every day
// part split into several files, then archived and compacted. Without the
// fixture there is nothing to run.
/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { createGlobalEngine } from "../../ui/src/lib/global/engine.js";
import type { Report } from "../src/job";
import { ADMIN, DAY_MS, call, env, json } from "./helpers";

interface Totals {
  accepted: number;
  unchanged: number;
  duplicates: number;
  rejected: Record<string, number>;
  /** The record ids the replies named in retry, sorted. */
  retry: string[];
}

interface Case {
  name: string;
  route: string;
  params: Record<string, string>;
  expected: any;
  /** Summaries: whether the primary stat's and the medal set's spreads can be worked out. */
  spreads?: { primary: boolean; medals: boolean };
  /** An outlier range cuts cells: their lowest, highest, spread, score extremes and times are about (CONTRACT §6.2). */
  cut?: boolean;
}

interface Fixture {
  now: number;
  /** Each player's passes, in order (a pass is its batches), and the Worker's clock at each, ms. */
  players: { passes: Record<string, unknown>[][]; passAt: number[]; me: Record<string, unknown>; evidence?: { lists: unknown[]; links: { build: string; tag: string; list: string | null }[] }[][] }[];
  /** The name of the case that answers for the list's Tsum once the list's link is taken back (its `refiled` aside). */
  withdrawn?: string;
  /** What the Worker should answer, added up over every player's batches, per pass. */
  uploads: Totals[];
  cases: Case[];
}

const FIXTURE = "./.parity/fixture.json";
const fixtures = import.meta.glob<Fixture>("./.parity/fixture.json", { import: "default" });

/** The page's engine over the files the Worker serves at nowMs. A missing file rejects with its status. */
const engineAt = (nowMs: number) =>
  createGlobalEngine({
    async json(name: string) {
      const res = await call("/data/global/" + name, { now: nowMs });
      if (!res.ok) throw Object.assign(new Error(`${name}: ${res.status}`), { status: res.status });
      return res.json();
    },
  });

// The server leaves some orders open (ties), so those lists are put in a fixed order first (as ui/tests/parity.mjs).
const by = (...keys: string[]) => (a: any, b: any) => {
  for (const k of keys) {
    const d = typeof a[k] === "string" ? a[k].localeCompare(b[k]) : a[k] - b[k];
    if (d) return d;
  }
  return 0;
};
const sortTsums = (t: any[]) => [...t].sort(by("tsum"));

// Sums are added in a different order than SQLite's, so floats may differ in the last places.
function diff(a: any, b: any, path = ""): string[] {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)) ? [] : [`${path}: server ${a}, global ${b}`];
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return a === b ? [] : [`${path}: server ${JSON.stringify(a)}, global ${JSON.stringify(b)}`];
  }
  if (Array.isArray(a) !== Array.isArray(b)) return [`${path}: array vs object`];
  if (Array.isArray(a) && a.length !== b.length) return [`${path}: server has ${a.length} entries, global ${b.length}`];
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out.push(...diff(a[k], b[k], `${path}.${k}`));
  return out;
}

/** What a cut cell keeps only about: taken out of both sides of a range's case. */
const ABOUT = ["minCoins", "maxCoins", "stdCoins", "maxScore", "minScore", "first", "last"];
const dropAbout = (rows: any[]) => rows.forEach(r => ABOUT.forEach(k => delete r[k]));

/** The quartiles and P90: approximate on the global site (CONTRACT §6.2). */
const SPREADS = ["q1Coins", "medianCoins", "q3Coins", "p90Coins"];

/**
 * A spread from the bins: within 2 % of the exact value, exact under 100; null
 * where the bins cannot give one. Net coins: within two bins of their coins
 * before the cost (at most 7,000), as bins of different costs overlap.
 * Checked, then taken out so the rest compares exactly.
 */
function takeSpreads(want: any, got: any, on: boolean, net: boolean, path: string): string[] {
  const out: string[] = [];
  for (const k of SPREADS) {
    const w = want[k], g = got[k];
    const near = (tol: number) => g !== null && Math.abs(g - w) <= tol;
    const fine = !on || w === null ? g === null : net ? near(0.04 * (Math.abs(w) + 7000)) : Math.abs(w) < 100 ? g === w : near(0.02 * Math.abs(w));
    if (!fine) out.push(`${path}.${k}: server ${w}, global ${g}${on ? "" : " (should have none)"}`);
    delete want[k];
    delete got[k];
  }
  return out;
}

const ROBUST = ["expRateQ1", "expRateMedian", "expRateQ3", "expTopShare", "expBetweenSeconds", "rateBetweenSeconds"];

function compareSummary(c: Case, want: any, got: any): string[] {
  const out: string[] = [];
  const { primary, medals } = c.spreads!;
  if (got.global?.approx !== true || got.global?.spreads !== primary) out.push(`.global: ${JSON.stringify(got.global)}`);
  // The histogram's buckets come from approximate quartiles, so only its rounds are compared.
  const rounds = (h: any) => h.bins.reduce((n: number, b: any) => n + b.rounds, 0);
  if (primary ? rounds(got.histogram) !== want.totals.coinRounds : got.histogram.bins.length > 0) {
    out.push(`.histogram: ${rounds(got.histogram)} rounds, the server counts ${want.totals.coinRounds}`);
  }
  // A case over every Tsum may leave the item sets, chain pairs and per-Tsum skill levels out of the fixture (global_parity_test.go): not compared.
  for (const k of ["mix", "chains", "tsumLevels"]) if (!(k in want)) delete got[k];
  if (!("tsumLevels" in want.medals)) delete got.medals.tsumLevels;
  // Where a case leaves the per-Tsum skill levels out, they are compared as none.
  for (const v of [want, got]) for (const set of [v, v.medals]) set.tsumLevels ??= [];
  // The typical round's pace needs each round's figures: the server's only (summary.go: Robust).
  for (const v of [want, got]) for (const r of [v.totals, ...v.tsums, ...v.tsumLevels, v.medals.totals, ...v.medals.tsums, ...v.medals.tsumLevels]) ROBUST.forEach(k => delete r[k]);
  for (const v of [want, got]) {
    delete v.global;
    delete v.histogram;
    // The global site has no coin-bonus multipliers (its engine answers none).
    delete v.bonus;
    v.tsums = sortTsums(v.tsums);
    v.medals.tsums = sortTsums(v.medals.tsums);
    v.tsumLevels = [...v.tsumLevels].sort(by("tsum", "skill"));
    v.medals.tsumLevels = [...v.medals.tsumLevels].sort(by("tsum", "skill"));
    v.dailyTsums = [...v.dailyTsums].sort(by("day", "tsum"));
    v.medals.dailyTsums = [...v.medals.dailyTsums].sort(by("day", "tsum"));
    if (v.mix) v.mix = [...v.mix].sort(by("build", "tsum", "skill", "items"));
    if (v.chains) v.chains = [...v.chains].sort(by("build", "tsum", "skill", "scan", "chain"));
    if (c.cut) dropAbout([v.totals, ...v.tsums, ...v.tsumLevels, ...v.daily, v.medals.totals, ...v.medals.tsums, ...v.medals.tsumLevels]);
    // Expected coins' sum of squares comes from base coins' (unknown in a cut cell), in every group.
    if (c.cut) for (const r of [v.totals, ...v.tsums, ...v.tsumLevels, ...v.daily, ...v.dailyTsums, ...(v.mix ?? []), ...(v.chains ?? []), v.medals.totals, ...v.medals.tsums, ...v.medals.tsumLevels, ...v.medals.dailyTsums]) delete r.expSq;
  }
  for (const [set, on] of [["", primary], [".medals", medals]] as const) {
    const w = set ? want.medals : want, g = set ? got.medals : got;
    // Medals are never net.
    const net = !set && c.params.net === "1" && c.params.coins !== "medals";
    out.push(...takeSpreads(w.totals, g.totals, on, net, `${set}.totals`));
    if (w.tsums.length !== g.tsums.length) continue; // diff says so
    w.tsums.forEach((t: any, i: number) => out.push(...takeSpreads(t, g.tsums[i], on, net, `${set}.tsums[${t.tsum}]`)));
    if (w.tsumLevels.length !== g.tsumLevels.length) continue; // diff says so
    w.tsumLevels.forEach((t: any, i: number) => out.push(...takeSpreads(t, g.tsumLevels[i], on, net, `${set}.tsumLevels[${t.tsum}/${t.skill}]`)));
  }
  return [...out, ...diff(want, got)];
}

/** Every case through a fresh engine; the names and differences of those that fail. */
async function compare(nowMs: number, cases: Case[]): Promise<string[]> {
  const engine = engineAt(nowMs);
  const failed: string[] = [];
  for (const c of cases) {
    const got = JSON.parse(JSON.stringify(await engine.call(c.route, c.params)));
    const want = structuredClone(c.expected);
    const problems = c.route === "summary" ? compareSummary(c, want, got) : diff(want, c.route === "status" ? pick(got, want) : got);
    if (problems.length) {
      failed.push(`FAIL ${c.name}\n  ${problems.slice(0, 8).join("\n  ")}${problems.length > 8 ? `\n  ...${problems.length - 8} more` : ""}`);
    }
  }
  return failed;
}

const pick = (o: any, like: any) => Object.fromEntries(Object.keys(like).map(k => [k, o[k]]));

/** An admin route, under the Worker's vars e. */
const admin = (action: string, body: unknown, nowMs: number, e = env) => call("/api/v1/admin/" + action, { body, key: ADMIN, now: nowMs, env: e });

/** The hourly job through the admin route, run again while it says more is left; its last report. */
async function rollup(nowMs: number, runs = 50, e = env): Promise<Report> {
  for (let i = 1; ; i++) {
    const res = await admin("rollup", {}, nowMs, e);
    const r = await json<Report & { ok: boolean }>(res);
    expect(res.status, JSON.stringify(r)).toBe(200);
    expect(r.errors, "a step failed").toEqual([]);
    if (!r.more || i >= runs) return r;
  }
}

describe.skipIf(!fixtures[FIXTURE])("the global site against the server", () => {
  it("answers as Summarize does, live and once archived", { timeout: 600_000 }, async () => {
    const fx = await fixtures[FIXTURE]();
    const now = fx.now;

    // Each player joins, then the passes are uploaded in order, a rollup after each.
    const keys: string[] = [];
    for (let i = 0; i < fx.players.length; i++) {
      const res = await call("/api/v1/join", { body: { client: "tsum-stats/0.25" }, ip: `192.0.2.${i + 1}`, now });
      expect(res.status).toBe(201);
      keys.push((await json<{ key: string }>(res)).key);
    }
    for (let p = 0; p < fx.uploads.length; p++) {
      const sum: Totals = { accepted: 0, unchanged: 0, duplicates: 0, rejected: {}, retry: [] };
      for (let i = 0; i < fx.players.length; i++) {
        for (const batch of fx.players[i].passes[p]) {
          const res = await call("/api/v1/rounds", { body: batch, key: keys[i], now: fx.players[i].passAt[p] });
          const body = await json<Totals & { ok: boolean }>(res);
          expect(res.status, JSON.stringify(body)).toBe(200);
          sum.accepted += body.accepted;
          sum.unchanged += body.unchanged;
          sum.duplicates += body.duplicates;
          for (const [why, n] of Object.entries(body.rejected)) sum.rejected[why] = (sum.rejected[why] ?? 0) + n;
          sum.retry.push(...body.retry);
        }
      }
      sum.retry.sort();
      expect(sum, `pass ${p + 1}`).toEqual(fx.uploads[p]);
      // Then the pass's Tsum Lists and links (CONTRACT §2.8).
      for (let i = 0; i < fx.players.length; i++) {
        for (const batch of fx.players[i].evidence?.[p] ?? []) {
          const res = await call("/api/v1/lists", { body: batch, key: keys[i], now: fx.players[i].passAt[p] });
          const body = await json<{ ok: boolean; accepted: number; invalid: number; links: { accepted: number; invalid: number } }>(res);
          expect(res.status, JSON.stringify(body)).toBe(200);
          expect([body.accepted, body.invalid, body.links.accepted, body.links.invalid], JSON.stringify(body)).toEqual([batch.lists.length, 0, batch.links.length, 0]);
        }
      }
      expect((await rollup(now)).more, "the rollup did not finish").toBe(false);
    }
    for (let i = 0; i < fx.players.length; i++) {
      expect(await json(call("/api/v1/me", { key: keys[i], now })), `player ${i + 1}`).toMatchObject(fx.players[i].me);
    }

    const live = await compare(now, fx.cases);
    expect(live.join("\n"), `${fx.cases.length - live.length}/${fx.cases.length} cases match`).toBe("");

    // Every day recomputed in full and published again under a value limit
    // small enough that each day part takes several files (CONTRACT §4.2).
    const small = { ...env, VALUE_MAX_BYTES: "6000" };
    expect((await admin("rebuild", {}, now, small)).status).toBe(200);
    expect((await rollup(now, 200, small)).more, "the rebuild did not finish").toBe(false);
    const split = await json<{ parts: { from: string; to: string; file: string }[] }>(call("/data/global/manifest.json", { now }));
    const days = new Set(split.parts.map(p => p.from));
    expect(split.parts.length, "day parts in several files").toBeGreaterThan(2 * days.size);
    const splitLive = await compare(now, fx.cases);
    expect(splitLive.join("\n"), `${fx.cases.length - splitLive.length}/${fx.cases.length} cases match with split parts`).toBe("");

    // A hundred days on, every day is archived and each month compacted into one part.
    const later = now + 100 * DAY_MS;
    expect((await rollup(later, 500)).more, "archiving did not finish").toBe(false);
    const man = await json<{ parts: { file: string }[] }>(call("/data/global/manifest.json", { now: later }));
    expect(man.parts.map(p => p.file.replace(/\.[0-9a-f]{8}\.json$/, ""))).toEqual(["month-2026-08", "month-2026-09", "month-2026-10"]);
    const summaries = fx.cases.filter(c => c.route === "summary");
    const archived = await compare(later, summaries);
    expect(archived.join("\n"), `${summaries.length - archived.length}/${summaries.length} cases match once archived`).toBe("");

    // New evidence still moves rounds of days long archived, both ways: the list's link taken back,
    // its Tsum counts as recorded again; sent again, every figure is as before.
    const asRecorded = fx.cases.find(c => c.name === fx.withdrawn);
    const who = fx.players.findIndex(p => p.evidence?.some(e => e.some(b => b.links.length)));
    if (fx.withdrawn) expect([Boolean(asRecorded), who >= 0], `the case "${fx.withdrawn}" and a player with a link`).toEqual([true, true]);
    if (asRecorded && who >= 0) {
      const links = fx.players[who].evidence!.flat().flatMap(b => b.links);
      const sendLinks = async (ls: unknown[]) => {
        const res = await call("/api/v1/lists", { body: { schema: "gap.tsum-lists/1", lists: [], links: ls }, key: keys[who], now: later });
        expect(res.status).toBe(200);
        expect((await rollup(later, 500)).more, "the evidence did not finish").toBe(false);
      };
      await sendLinks(links.map(l => ({ ...l, list: null })));
      const { levels: _, ...params } = asRecorded.params;
      const want = structuredClone(asRecorded.expected);
      expect(want.refiled.length, "the case should have re-filed rounds").toBeGreaterThan(0);
      want.refiled = [];
      const got = JSON.parse(JSON.stringify(await engineAt(later).call("summary", params)));
      expect(compareSummary({ ...asRecorded, params }, want, got).join("\n"), "with the link taken back").toBe("");
      await sendLinks(links);
      const again = await compare(later, summaries);
      expect(again.join("\n"), `${summaries.length - again.length}/${summaries.length} cases match with the link sent again`).toBe("");
    }
  });
});
