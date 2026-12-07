// The upload log, pending's keys and the job's run records (migrations/0010_upload_log.sql, CONTRACT §3.1, §3.2).
import { beforeEach, describe, expect, it } from "vitest";
import { sqlTime } from "../../ui/src/lib/snapshot/engine.js";
import { LOG_DAYS, RUNS_DAYS, logHour, runKey } from "../src/uploadlog";
import { DAY_MS, NOW, TAG_A, TAG_B, admin, batch, call, env, joinNew, json, one, record, rollup, rows, series, upload, wipe } from "./helpers";

beforeEach(wipe);

interface LogRow {
  hour: string; contributor: number; uploads: number; keyless: number; records: number; fresh: number; changed: number;
  unchanged: number; duplicates: number; retry: number; rejected: string; versions: string; hosts: string;
  lag_n: number; lag_sum: number; lag_max: number | null; lists: number;
}
const log = () => rows<LogRow>("SELECT * FROM upload_log ORDER BY hour, contributor");
const parsed = (r: LogRow) => ({ ...r, rejected: JSON.parse(r.rejected), versions: JSON.parse(r.versions), hosts: JSON.parse(r.hosts) });

describe("the upload log", () => {
  it("adds up each hour's uploads per contributor: what was new, changed, unchanged, refused, and how late it came", async () => {
    const c = await joinNew();
    // Three rounds ending an hour ago (each started 190 s before), one of them out of range.
    const recs = series(3, { tag: TAG_A, version: "6.0b42" });
    await upload(c.key, [...recs, record({ tag: TAG_B, score: -1 })]);
    // The same hour: two again (one changed), one new from Japan, one a future one.
    await upload(c.key, [recs[0], { ...recs[1], score: "7" }, record({ tag: TAG_B, build: "jp", version: "6.0b42", at: NOW - 600_000 }),
      record({ tag: TAG_B, at: NOW + DAY_MS })], NOW + 60_000);
    const [r] = (await log()).map(parsed);
    expect(r).toMatchObject({
      hour: logHour(NOW), contributor: c.id, uploads: 2, keyless: 0, records: 8, fresh: 4, changed: 1, unchanged: 1, duplicates: 0, retry: 1,
      rejected: { range: 1, future: 1 }, versions: { "6.0b42|global": 5, "6.0b42|jp": 1 }, hosts: { "tsumstats.page": 2 }, lag_n: 4, lists: 0,
    });
    // The newest of the first three started 3600 + 190 s before NOW; the Japan one 600 + 190 s before NOW + 60 s.
    expect(r.lag_max).toBeGreaterThanOrEqual(3600 + 190);
    expect(r.lag_sum).toBeGreaterThan(3 * (3600 + 190));
  });

  it("keeps hours and contributors apart, and names the address and a keyless upload", async () => {
    const a = await joinNew(), b = await joinNew();
    await upload(a.key, series(2, { tag: TAG_A }));
    await upload(b.key, series(2, { tag: TAG_B }));
    // An hour later, at the old address; and a keyless upload (the Tsum script's), which joins first.
    expect((await call("/api/v1/rounds", { body: batch(series(1, { tag: TAG_A, end: NOW })), key: a.key, now: NOW + 3600_000,
      host: "https://tsum-stats.gapscripts.app" })).status).toBe(200);
    const made = await json<{ id: number }>(call("/api/v1/rounds", { body: { ...batch(series(1, { tag: "0c0000000001" })), client: "app.gap.Tsum/6.0" }, ip: "192.0.2.90" }));
    const got = (await log()).map(parsed).map(r => ({ hour: r.hour, contributor: r.contributor, uploads: r.uploads, keyless: r.keyless, hosts: r.hosts }));
    expect(got).toEqual([
      { hour: logHour(NOW), contributor: a.id, uploads: 1, keyless: 0, hosts: { "tsumstats.page": 1 } },
      { hour: logHour(NOW), contributor: b.id, uploads: 1, keyless: 0, hosts: { "tsumstats.page": 1 } },
      { hour: logHour(NOW), contributor: made.id, uploads: 1, keyless: 1, hosts: { "tsumstats.page": 1 } },
      { hour: logHour(NOW + 3600_000), contributor: a.id, uploads: 1, keyless: 0, hosts: { "tsum-stats.gapscripts.app": 1 } },
    ]);
  });

  it("writes nothing for a refused upload", async () => {
    const a = await joinNew(), b = await joinNew();
    await upload(a.key, series(10));
    const before = await log();
    const budget = (await one<{ rows: number }>("SELECT rows FROM budget")).rows;
    const small = { ...env, BUDGET_ROWS_PER_DAY: String(budget + 13), JOB_RESERVE_ROWS: "10" };
    expect((await call("/api/v1/rounds", { body: batch(series(3, { tag: TAG_B })), key: b.key, env: small, now: NOW + 1000 })).status).toBe(503);
    expect(await log()).toEqual(before);
  });

  it("counts Tsum Lists only when one is stored", async () => {
    const c = await joinNew();
    const l = {
      id: "a1".padEnd(16, "0"), stamp: sqlTime(Math.floor((NOW - DAY_MS) / 1000)), build: "global",
      tsums: [{ order: "1", tsum: "mickey", name: "MICKEY", level: "10", level_cap: "50", skill: "2", skill_max: "6", skill_progress: "40", acquired: "2025-01-01", favorite: "0" }],
    };
    const send = () => call("/api/v1/lists", { body: { schema: "gap.tsum-lists/1", lists: [l] }, key: c.key });
    expect((await json(send())).accepted).toBe(1);
    expect((await json(send())).unchanged).toBe(1);
    expect((await log()).map(r => [r.contributor, r.uploads, r.lists])).toEqual([[c.id, 0, 1]]);
  });

  it("goes with a merge, and to contributor 0 with an unlink (a banned contributor's with its rounds)", async () => {
    const a = await joinNew(), b = await joinNew(), d = await joinNew();
    await upload(a.key, series(2, { tag: TAG_A }));
    await upload(b.key, series(3, { tag: TAG_B }));
    expect((await admin("merge", { from: b.id, into: a.id })).status).toBe(200);
    expect((await log()).map(r => [r.contributor, r.uploads, r.fresh])).toEqual([[a.id, 2, 5]]);

    await upload(d.key, series(1, { tag: "0d0000000001" }));
    expect((await call("/api/v1/me/unlink", { method: "POST", body: {}, key: a.key })).status).toBe(200);
    expect((await admin("ban", { id: d.id })).status).toBe(200);
    expect((await call("/api/v1/me/unlink", { method: "POST", body: {}, key: d.key })).status).toBe(200);
    await rollup();
    expect((await log()).map(r => [r.contributor, r.uploads, r.fresh])).toEqual([[0, 2, 5]]);
  });
});

describe("pending's keys", () => {
  it("names the new rounds of each upload waiting for the fold, and when it came", async () => {
    const c = await joinNew();
    const recs = series(3, { tag: TAG_A });
    await upload(c.key, recs);
    // Sent again with one new: only the new one is this upload's.
    await upload(c.key, [...recs, record({ tag: TAG_B })], NOW + 60_000);
    const p = await rows<{ n: number; keys: string; at: number }>("SELECT n, keys, at FROM pending ORDER BY seq");
    const stored = await rows<{ key: string; contributor: number }>("SELECT key FROM rounds ORDER BY key");
    expect(p.map(x => [x.n, JSON.parse(x.keys).length, x.at])).toEqual([[3, 3, NOW / 1000], [1, 1, NOW / 1000 + 60]]);
    expect(new Set(p.flatMap(x => JSON.parse(x.keys)))).toEqual(new Set(stored.map(s => s.key)));
    await rollup();
    expect(await rows("SELECT seq FROM pending")).toEqual([]);
  });
});

describe("the job's run records", () => {
  it("records each run under its start, with its report and each step's time", async () => {
    const c = await joinNew();
    await upload(c.key, series(4));
    await rollup(NOW, env, 1);
    const run = JSON.parse((await one<{ value: string }>("SELECT value FROM state WHERE key = ?1", runKey(NOW))).value);
    expect(run).toMatchObject({ folded: 4, errors: [], more: expect.any(Boolean) });
    expect(Object.keys(run.steps)).toEqual(expect.arrayContaining(["fold", "recompute", "render", "archive"]));
    expect(run.ended).toBeGreaterThan(0);
  });

  it("drops run records and log hours past their days at the first run after midnight", async () => {
    const midnight = Date.UTC(2026, 9, 15, 0, 5);
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO state (key, value) VALUES (?1, '{}'), (?2, '{}')").bind(runKey(midnight - (RUNS_DAYS + 1) * DAY_MS), runKey(midnight - DAY_MS)),
      env.DB.prepare("INSERT INTO upload_log (hour, contributor, uploads) VALUES (?1, 5, 1), (?2, 5, 1)")
        .bind(day(midnight - (LOG_DAYS + 1) * DAY_MS) + "T03", day(midnight - DAY_MS) + "T03"),
    ]);
    await rollup(midnight, env, 1);
    expect((await rows<{ key: string }>("SELECT key FROM state WHERE key >= 'run:' AND key < 'run;' ORDER BY key")).map(r => r.key))
      .toEqual([runKey(midnight - DAY_MS), runKey(midnight)]);
    expect((await log()).map(r => r.hour)).toEqual([day(midnight - DAY_MS) + "T03"]);
  });
});
