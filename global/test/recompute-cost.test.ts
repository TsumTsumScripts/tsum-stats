// What a day's full recompute reads (rollup.ts: recomputeStep), on a day
// shaped like the live site's: 6,000 rounds of 30 contributors, two devices
// each, some of them with Tsum Lists (skill_bound rows for every Tsum they
// play) and one with a fix of the coin rules. Everything D1 reads is counted
// as D1 counts it (meta.rows_read).
import { describe, expect, it } from "vitest";
import { dayStart } from "../src/days";
import { runJob } from "../src/job";
import { env, one, wipe } from "./helpers";
import { counted } from "./reference";

const DAY = "2026-10-10";
const ROUNDS = 6000, PEOPLE = 30;
const NOW = Date.UTC(2026, 9, 14, 18, 0, 0);

/** The day's rounds, straight into D1: contributor 1 + i % PEOPLE, two devices each, one of six Tsums. */
async function seedDay(day = DAY, rounds = ROUNDS): Promise<void> {
  const t0 = dayStart(day) * 1000;
  await env.DB.prepare("INSERT OR IGNORE INTO settings (id, hash, json) VALUES (999999, 'old', '{}')").run();
  await env.DB.prepare(`WITH RECURSIVE g(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM g WHERE i < ?1 - 1)
    INSERT INTO rounds (key, contributor, played_at, build, tsum, skill, items, version, settings, duration, score, base, final, medals, bin_base, bin_final, bin_medals)
    SELECT printf('%012x', ?2 + i * ?3) || printf('%08x', i) || printf('%010x', 1 + i % ?4) || printf('%02x', (i / ?4) % 2), 1 + i % ?4, (?2 + i * ?3) / 1000 + 70,
      0, CASE (i / 7) % 6 WHEN 0 THEN 'mickey' WHEN 1 THEN 'minnie' WHEN 2 THEN 'donald' WHEN 3 THEN 'daisy' WHEN 4 THEN 'goofy' ELSE 'pluto' END,
      1 + (i % ?4) % 6, i % 4, '3.0b4', 999999, 61.5, 1000000 + i, 2000 + i % 3000, 3000 + i % 4000, NULL, 150 + i % 40, 160 + i % 40, NULL FROM g`)
    .bind(rounds, t0, Math.floor(86400_000 / rounds), PEOPLE).run();
}

/** Bounds for the first `people` contributors' devices and Tsums: three stretches each, the day inside the second. */
async function seedBounds(people: number, first = 1, day = DAY): Promise<void> {
  const t = dayStart(day);
  await env.DB.prepare(`WITH RECURSIVE c(i) AS (SELECT ?4 UNION ALL SELECT i + 1 FROM c WHERE i < ?4 + ?1 - 1)
    INSERT INTO skill_bound (tsum, build, device, contributor, from_at, floor, cap)
    SELECT t.column1, 0, printf('%010x', c.i) || printf('%02x', d.column1), c.i, s.column1, s.column2, s.column3
    FROM c, (VALUES ('mickey'), ('minnie'), ('donald'), ('daisy'), ('goofy'), ('pluto')) t, (VALUES (0), (1)) d,
      (VALUES (0, 0, 6), (?2, 1, 6), (?3, 6, 0)) s`).bind(people, t - 5 * 86400, t + 5 * 86400, first).run();
}

/** Rows one recompute of the day reads per round, with bounds for `bounds` of the contributors. */
async function measure(bounds: number, strangers = 0): Promise<number> {
  await wipe();
  await seedDay();
  if (bounds) await seedBounds(bounds);
  if (strangers) await seedBounds(strangers, 1000);
  await env.DB.prepare(`INSERT INTO skill_fix (tsum, build, device, stated, from_day, to_day, level, rule, rounds, days, at)
    VALUES ('mickey', 0, '000000000100', 2, '2026-10-01', '2026-10-20', 3, 'order', 10, '{}', 0)`).run();
  await env.DB.prepare("INSERT INTO dirty_days (day) VALUES (?1)").bind(DAY).run();
  const k = counted({ ...env, RUN_QUERY_BUDGET: "500", BUDGET_ROWS_PER_DAY: "1500000", JOB_RESERVE_ROWS: "1000", READ_BUDGET_PER_DAY: "500000000" });
  const r = await runJob(k.env, NOW);
  expect(r.errors).toEqual([]);
  expect(r.recomputed).toEqual([DAY]);
  expect((await one<{ n: number }>("SELECT sum(rounds) AS n FROM cells4 WHERE day = ?1", DAY)).n).toBe(ROUNDS);
  // The eight statements that read the day's rounds (counted() names each by what it writes).
  const full = [...k.n.bySql].filter(([sql]) => /^(INSERT INTO|DELETE FROM) (cells4|cell_bins4|contrib_cells|skill_units)/.test(sql));
  expect(full).toHaveLength(8);
  return full.reduce((n, [, e]) => n + e.read, 0) / ROUNDS;
}

describe("a day's full recompute", () => {
  // As D1 counts rows (a sort's and a materialized step's too), the eight
  // statements came to 61 a round with no Tsum Lists and 77 with every
  // device bound when each folded the bound's lookup in a dozen times; they
  // are 46 now, whoever has lists. The job's estimate must cover it.
  it("reads each round under fifty times, the same with or without Tsum Lists", { timeout: 300_000 }, async () => {
    const plain = await measure(0);
    const half = await measure(15, 200);
    const all = await measure(30);
    expect(plain).toBeLessThan(50);
    expect(half).toBeLessThanOrEqual(plain + 1);
    expect(all).toBeLessThanOrEqual(plain + 1);
  });
});
