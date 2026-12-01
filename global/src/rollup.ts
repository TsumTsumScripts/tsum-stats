// Step 1 of the hourly job: the day tables (cells4, cell_bins4, contrib_cells,
// and skill_units, what the skill level correction judges by: refile.ts).
//
// New rounds are added in from `pending`, where each upload left the rounds
// it inserted, already added up as these tables keep them (ingest.ts:
// aggregate), so the job reads a few rows per upload, whatever the size of
// the day: no day is ever re-read for a few rounds more. A day is recomputed
// in full from its rounds only when something other than new rounds changed
// it (a ban, a changed round, a merge, a rebuild, a restore), since only new
// rounds can be added in: a minimum cannot be taken back.
//
// Both are SQL that writes only the rows that change, so the Worker never
// carries the rows. Each is one D1 batch: a run cut short leaves nothing half done.
import { MEDAL_TSUMS, TSUMS } from "./catalog";
import { JACKPOT_SQL, contextSQL, trustedSQL } from "./records";
import { DAY_ROUNDS, dayRange } from "./days";
import type { Job } from "./job";

/** What recomputing one day in full costs: four upserts, four deletes, its spans, its `recent`, what it writes down in `state` (its mark in `skip`, the day as done) and its Tsums queued for the correction. */
export const DAY_QUERIES = 12;
/** What adding the pending rounds in costs (foldStep's batch). */
export const FOLD_QUERIES = 11;
/** Pending rounds one run adds in at most. */
const FOLD_ROUNDS = 25_000;

/** A set of ids as one string for instr(). */
const idList = (ids: Iterable<number>) => "," + [...ids].join(",") + ",";

// The cells' columns as [name, aggregate over a day's rounds, how pending sums
// join it]. The first few are the key; the rest add up, or take the smaller
// or larger, when new rounds come.
const CELLS: [string, string, string][] = [
  ["build", "build", ""], ["tsum", "tsum", ""], ["skill", "skill", ""], ["skill_type", "skill_type", ""], ["items", "items", ""],
  ["scan", "scan", ""], ["chain", "chain", ""], ["bubble", "bubble", ""],
  ["medal", "coalesce(medals > 0, 0)", ""], ["jackpot", JACKPOT_SQL, ""],
  // The level the rounds were recorded at; `skill` above is the one they count at (DAY_SOURCE).
  ["stated", "stated", ""],
  ["rounds", "count(*)", "+"], ["secs", "sum(duration)", "+"],
  ["score_sum", "sum(score)", "+"], ["score_min", "min(score)", "min"], ["score_max", "max(score)", "max"],
  ["first", "min(played_at)", "min"], ["last", "max(played_at)", "max"],
  ["base_sum", "sum(base)", "+"], ["base_sq", "sum(base * base)", "+"], ["base_min", "min(base)", "min"], ["base_max", "max(base)", "max"],
  ["final_sum", "sum(final)", "+"], ["final_sq", "sum(final * final)", "+"], ["final_min", "min(final)", "min"], ["final_max", "max(final)", "max"],
  // Medals over the rounds that read them (medals not null); a medal = 1
  // cell is the rounds that earned any. Their min and max may be null.
  ["medals_n", "count(medals)", "+"], ["medals_sum", "coalesce(sum(medals), 0)", "+"], ["medals_sq", "coalesce(sum(medals * medals), 0)", "+"],
  ["medals_min", "min(medals)", "min"], ["medals_max", "max(medals)", "max"],
  ["medals_secs", "coalesce(sum(CASE WHEN medals IS NOT NULL THEN duration END), 0)", "+"],
  // The time between rounds of the rounds that tell it, and the longest round (migrations/0007_gaps.sql).
  // An upload summed before them has none: its sums add nothing (coalesce below).
  ["gap_sum", "coalesce(sum(gap), 0)", "+"], ["gap_n", "count(gap)", "+"], ["secs_max", "max(duration)", "max"],
];
const CELLS_KEY = 11;
const cellNames = CELLS.map(([c]) => c);
/** Where `stated` is in CELLS, and the recorded level in an upload's sums (ingest.ts: aggregate), which have no `stated`. */
const STATED = 10, PENDING_SKILL = 3;
/** Column i of CELLS in an upload's cells row e: the day first, and `stated` the recorded level, as nothing is re-filed there. */
const pendingCell = (i: number) => `e.value ->> ${i < STATED ? i + 1 : i === STATED ? PENDING_SKILL : i}`;

/**
 * The rounds of day ?1-?2 (dayRange), ?5 the day, as `src`, the columns the
 * aggregates read: `stated` the level each was recorded at, `skill` the level
 * it counts at (CONTRACT §3.2, the order of evidence). First what the Tsum
 * Lists of its device's account say (skill_bound, lists.ts: the row in force
 * when the round ended): `lv`, the recorded level held between `lo` and `hi`
 * (0: no such bound). Then the coin rules: a fix covers it (skill_fix,
 * refile.ts: its device, Tsum, build and that level, on a day within the
 * fix's; the newest when two overlap) and moves it, but never past what the
 * lists say. `pinned` is a round the lists give one level: known, as one the
 * script read. `listed` is a round of one of the catalog's Tsums (?4, a JSON
 * array).
 *
 * It opens each statement that reads the day (WITH ... INSERT, WITH ...
 * DELETE). `bounded` is MATERIALIZED, so each round's bound and catalog
 * lookup is worked out once a statement. Written as a nested subquery SQLite
 * folds it into the statement, which repeats the bound's lookup wherever a
 * column made from it is named (a dozen times a round), and the catalog was
 * one long string searched for every round of every scan: together most of
 * what a day's recompute cost. The fix's lookup is left to be folded in: it
 * reads skill_fix, a few rows a Tsum.
 */
const DAY_SOURCE = `WITH bounded AS MATERIALIZED (SELECT contributor, played_at, build, tsum, skill AS stated,
      skill_type, items, scan, chain, bubble, duration, score, base, final, medals, version,
      bin_base, bin_final, bin_medals, gap, substr(key, 21) AS device,
      tsum IN (SELECT value FROM json_each(?4)) AS listed,
      coalesce((SELECT k.floor * 100 + k.cap FROM skill_bound k WHERE k.tsum = rounds.tsum AND k.build = rounds.build AND k.device = substr(rounds.key, 21)
        AND k.contributor = rounds.contributor AND k.from_at <= rounds.played_at ORDER BY k.from_at DESC LIMIT 1), 0) AS bnd
    FROM rounds WHERE ${DAY_ROUNDS}),
  levelled AS (SELECT *, bnd / 100 AS lo, bnd % 100 AS hi,
      CASE WHEN stated < 1 THEN stated WHEN bnd % 100 > 0 AND stated > bnd % 100 THEN bnd % 100 WHEN stated < bnd / 100 THEN bnd / 100 ELSE stated END AS lv
    FROM bounded),
  src AS (SELECT *, coalesce((SELECT f.level FROM skill_fix f
      WHERE f.tsum = b.tsum AND f.build = b.build AND f.device = b.device AND f.stated = b.lv
        AND f.from_day <= ?5 AND f.to_day >= ?5 AND f.level >= b.lo AND (b.hi = 0 OR f.level <= b.hi) ORDER BY f.from_day DESC LIMIT 1), lv) AS skill,
    (lo > 0 AND lo = hi AND lv = lo) AS pinned
    FROM levelled b)
  `;
/** The day's rounds by name, in a statement DAY_SOURCE opens. */
const SRC = "src";

/** A pending sum its day's last full recompute already read (state skip: {day: seq}); `day` names its day. */
const notSkipped = (day: string) => `p.seq > coalesce((SELECT value FROM state WHERE key = 'skip') ->> ('$."' || ${day} || '"'), 0)`;

/** The cell_bins4 columns: the key (the cells4'), then a bins object per figure. */
const BIN_KEY = ["build", "tsum", "skill", "skill_type", "items", "scan", "chain", "bubble", "medal", "jackpot", "stated"];
const BIN_KINDS = ["base", "final", "medals"];
/** A bin's figures (CONTRACT §5), in order: rounds, secs, score, base, final, medals. */
const FIGURES = 6;

/**
 * Merging two JSON bins objects: the new figures added to the old, bin by bin,
 * without reading the old object through. A bin new to the row is taken as it is.
 */
const mergeBins = (col: string) => `${col} = json_patch(${col}, (SELECT json_group_object(key, json(CASE WHEN o IS NULL THEN value
    ELSE json_array(${Array.from({ length: FIGURES }, (_, i) => `(o ->> ${i}) + (value ->> ${i})`).join(", ")}) END))
  FROM (SELECT key, value, cell_bins4.${col} -> ('$."' || key || '"') AS o FROM json_each(excluded.${col}))))`;

/** The cell_bins4 rows of `source` where `where`, for day `day` (an expression): per cell, each bin's figures. */
const binsSelect = (day: string, source: string, where: string) => {
  const of = (k: number, v: string, also = "") =>
    `SELECT build, tsum, skill, skill_type, items, scan, chain, bubble, coalesce(medals > 0, 0) AS medal, ${JACKPOT_SQL} AS jackpot, stated, ${k} AS k, ${v} AS v, duration, score, base, final, medals
      FROM ${source} WHERE ${where}${also}`;
  const key = BIN_KEY.join(", ");
  return `SELECT ${day} AS day, ${key},
    json_group_object(b, json(f)) FILTER (WHERE k = 0) AS base,
    json_group_object(b, json(f)) FILTER (WHERE k = 1) AS final,
    json_group_object(b, json(f)) FILTER (WHERE k = 2) AS medals
  FROM (SELECT ${key}, k, CAST(v AS TEXT) AS b,
      json_array(count(*), sum(duration), sum(score), sum(base), sum(final), coalesce(sum(medals), 0)) AS f
    FROM (${of(0, "bin_base")} UNION ALL ${of(1, "bin_final")} UNION ALL ${of(2, "bin_medals", " AND bin_medals IS NOT NULL")})
    GROUP BY ${key}, k, v ORDER BY ${key}, k, v)
  WHERE true GROUP BY ${key}`;
};

/** The contrib_cells rows of `source` where `where`: one per device first, so the devices come out sorted and counted. */
const contribSelect = (day: string, source: string, where: string) => `SELECT day, contributor, build, tsum, sum(n) AS rounds,
    sum(secs) AS secs, sum(base_sum) AS base_sum, sum(final_sum) AS final_sum, sum(medals_sum) AS medals_sum,
    count(*) AS devices, json_group_array(device) AS device_set
  FROM (SELECT ${day} AS day, contributor, build, tsum, device, count(*) AS n, sum(duration) AS secs, sum(base) AS base_sum,
      sum(final) AS final_sum, coalesce(sum(medals), 0) AS medals_sum
    FROM ${source} WHERE ${where} GROUP BY day, contributor, build, tsum, device ORDER BY day, contributor, build, tsum, device)
  WHERE true GROUP BY day, contributor, build, tsum`;

const CONTRIB_COLS = ["day", "contributor", "build", "tsum", "rounds", "secs", "base_sum", "final_sum", "medals_sum", "devices", "device_set"];

// ---- Adding pending rounds in: the sums each upload made (ingest.ts:
// aggregate), up to seq ?1. ?2 is the hidden contributors (banned), ?3 those
// whose rounds are no one's (contrib_cells). ----

/**
 * The pending rows of `col`, each as e (a JSON array), from the uploads ?1 takes, of contributors not in `ids`;
 * with `layout`, only those whose sums are in this Worker's layout (format 1 and up: the jackpot key).
 */
const pendingOf = (col: string, ids: string, layout = false) => `pending p, json_each(p.${col}) e
  WHERE p.seq <= ?1 AND instr(${ids}, ',' || p.contributor || ',') = 0 AND ${notSkipped("(e.value ->> 0)")}${layout ? " AND p.format IN (1, 2)" : ""}`;

const FOLD_CELLS = `INSERT INTO cells4 (day, ${cellNames.join(", ")})
  SELECT e.value ->> 0, ${CELLS.map(([, , how], i) => {
    const v = pendingCell(i);
    return i < CELLS_KEY ? v : how === "+" ? `coalesce(sum(${v}), 0)` : `${how}(${v})`;
  }).join(", ")}
  FROM ${pendingOf("cells", "?2", true)}
  GROUP BY ${cellNames.slice(0, CELLS_KEY).map((_, i) => `e.value ->> ${i}`).join(", ")}
  ON CONFLICT (day, ${cellNames.slice(0, CELLS_KEY).join(", ")}) DO UPDATE SET ${CELLS.slice(CELLS_KEY).map(([c, , how]) =>
    how === "+" ? `${c} = ${c} + excluded.${c}` : `${c} = coalesce(${how}(${c}, excluded.${c}), ${c}, excluded.${c})`).join(", ")}`;

// Each upload's cell_bins4 rows are merged straight into the day's, one after
// the other (an upsert takes its rows in turn), so no sort of their figures is
// needed. An upload's row has the day, the key less `stated`, then the bins.
const FOLD_BINS = `INSERT INTO cell_bins4 (day, ${BIN_KEY.join(", ")}, ${BIN_KINDS.join(", ")})
  SELECT e.value ->> 0, ${BIN_KEY.map((c, i) => `e.value ->> ${c === "stated" ? PENDING_SKILL : i + 1}`).join(", ")}, ${BIN_KINDS.map((_, i) => `e.value -> ${BIN_KEY.length + i}`).join(", ")}
  FROM ${pendingOf("cell_bins", "?2", true)}
  ON CONFLICT (day, ${BIN_KEY.join(", ")}) DO UPDATE SET ${BIN_KINDS.map(mergeBins).join(", ")}`;

/** skill_units' columns: the key as an upload's units row has it (ingest.ts: aggregate), then what adds up. */
const UNIT_KEY = ["day", "build", "tsum", "device", "skill", "context", "trusted"];
const UNIT_SUMS: [string, string][] = [["n", "sum"], ["vn", "sum"], ["vsum", "sum"], ["first", "min"], ["last", "max"]];
const unitNames = [...UNIT_KEY, ...UNIT_SUMS.map(([c]) => c)];
/** Each upload's skill_units rows added into the day's (an upload from before them has none). */
const FOLD_UNITS = `INSERT INTO skill_units (${unitNames.join(", ")})
  SELECT ${unitNames.map((_, i) => (i < UNIT_KEY.length ? `e.value ->> ${i}` : `${UNIT_SUMS[i - UNIT_KEY.length][1]}(e.value ->> ${i})`)).join(", ")}
  FROM ${pendingOf("units", "?2")}
  GROUP BY ${UNIT_KEY.map((_, i) => `e.value ->> ${i}`).join(", ")}
  ON CONFLICT (tsum, build, device, skill, context, trusted, day) DO UPDATE SET ${UNIT_SUMS.map(([c, how]) =>
    how === "sum" ? `${c} = ${c} + excluded.${c}` : `${c} = ${how}(${c}, excluded.${c})`).join(", ")}`;

/**
 * `tsums` (a subquery of Tsum ids) added to the Tsums waiting for the skill
 * level correction (state refile_queue, refile.ts); with `ifChanged`, only
 * when the statement before this one in the batch wrote a row.
 */
const queue = (tsums: string, ifChanged = false) => `INSERT INTO state (key, value)
  SELECT 'refile_queue', json_group_object(tsum, 1) FROM (
    SELECT key AS tsum FROM json_each(coalesce((SELECT value FROM state WHERE key = 'refile_queue'), '{}')) UNION ${tsums} ORDER BY 1) WHERE ${ifChanged ? "changes() > 0" : "true"}
  ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value IS NOT excluded.value`;
/** The Tsums of the uploads ?1 takes: their units changed. */
const FOLD_QUEUE = queue("SELECT t.key FROM pending p, json_each(p.tsums) t WHERE p.seq <= ?1");

const deviceUnion = `SELECT value FROM json_each(contrib_cells.device_set) UNION SELECT value FROM json_each(excluded.device_set) ORDER BY 1`;
/** Devices new to the row: usually none after its first upload of the day, so the set is merged only then. */
const newDevices = "(SELECT count(*) FROM json_each(excluded.device_set) WHERE instr(contrib_cells.device_set, '\"' || value || '\"') = 0)";
const FOLD_CONTRIB = `INSERT INTO contrib_cells (${CONTRIB_COLS.join(", ")})
  SELECT day, contributor, build, tsum, sum(n), sum(secs), sum(base_sum), sum(final_sum), sum(medals_sum), count(*), json_group_array(device)
  FROM (SELECT e.value ->> 0 AS day, p.contributor, e.value ->> 1 AS build, e.value ->> 2 AS tsum, e.value ->> 3 AS device,
      sum(e.value ->> 4) AS n, sum(e.value ->> 5) AS secs, sum(e.value ->> 6) AS base_sum, sum(e.value ->> 7) AS final_sum, sum(e.value ->> 8) AS medals_sum
    FROM ${pendingOf("cc", "?3")}
    GROUP BY day, p.contributor, build, tsum, device ORDER BY day, p.contributor, build, tsum, device)
  WHERE true GROUP BY day, contributor, build, tsum
  ON CONFLICT (day, contributor, build, tsum) DO UPDATE SET rounds = rounds + excluded.rounds, secs = secs + excluded.secs,
    base_sum = base_sum + excluded.base_sum, final_sum = final_sum + excluded.final_sum, medals_sum = medals_sum + excluded.medals_sum,
    device_set = CASE WHEN ${newDevices} = 0 THEN device_set ELSE (SELECT json_group_array(value) FROM (${deviceUnion})) END,
    devices = devices + ${newDevices}`;

/** Contributors' first and last days (for /me), widened by the pending rounds' days. */
const FOLD_SPANS = `INSERT INTO state (key, value)
  SELECT * FROM (SELECT 'span:' || p.contributor, json_object('first', min(d.value), 'last', max(d.value))
    FROM pending p, json_each(p.days) d WHERE p.seq <= ?1 AND instr(?3, ',' || p.contributor || ',') = 0 GROUP BY p.contributor) WHERE true
  ON CONFLICT (key) DO UPDATE SET value = json_object('first', min(value ->> 'first', excluded.value ->> 'first'),
    'last', max(value ->> 'last', excluded.value ->> 'last'))
  WHERE value ->> 'first' > excluded.value ->> 'first' OR value ->> 'last' < excluded.value ->> 'last'`;

/** The newest day each named contributor sent each Tsum, from the uploads' own summaries (pending.tsums). */
const FOLD_RECENT = `INSERT INTO recent (contributor, tsum, day)
  SELECT p.contributor, t.key, max(t.value) FROM pending p, json_each(p.tsums) t WHERE p.seq <= ?1 AND instr(?3, ',' || p.contributor || ',') = 0
  GROUP BY p.contributor, t.key
  ON CONFLICT (contributor, tsum) DO UPDATE SET day = excluded.day WHERE excluded.day > day`;

/** The pending rounds' days, to publish again (state render). */
const FOLD_RENDER = `INSERT INTO state (key, value)
  SELECT 'render', json_group_array(day) FROM (SELECT value AS day FROM json_each(coalesce((SELECT value FROM state WHERE key = 'render'), '[]'))
    UNION SELECT d.value FROM pending p, json_each(p.days) d WHERE p.seq <= ?1 ORDER BY 1) WHERE true
  ON CONFLICT (key) DO UPDATE SET value = excluded.value`;

/**
 * The days of the uploads ?1 takes whose sums are in an older layout: format
 * 0 (summed before migrations/0004_jackpot.sql), whose cells and bins are not
 * added in, and format 1 (before 0008_skill_fix.sql), which has no
 * skill_units rows. They are made again from the day's rounds.
 */
const FOLD_OLD = `INSERT OR IGNORE INTO dirty_days (day) SELECT DISTINCT d.value FROM pending p, json_each(p.days) d WHERE p.seq <= ?1 AND p.format != 2`;

/** A day's mark in `skip` is done with once the pending rounds it covers are gone. */
const FOLD_SKIP = `UPDATE state SET value = (SELECT json_group_object(key, value) FROM json_each(state.value) WHERE value > ?1) WHERE key = 'skip'`;

/** A pending upload, as open() reads it: its contributor's status now, and whether a banned one has gone. */
export interface Pending {
  seq: number;
  contributor: number;
  n: number;
  days: string;
  /** 2: its sums are in this Worker's layout; 1 (no skill_units rows) or 0 (no jackpot key): an older one, whose days are recomputed (FOLD_OLD). */
  format: number;
  status: string | null;
  gone: string | null;
}

/**
 * Step 1a: the pending rounds into the day tables, oldest upload first, up to
 * FOLD_ROUNDS a run. Who a round counts for is decided now, by its
 * contributor's status now: a banned contributor's rounds stay out of cells
 * and cell_bins; an unlinked one's are no one's in contrib_cells.
 */
export async function foldStep(job: Job): Promise<void> {
  const { run } = job;
  if (!job.pending.length) return;
  if (!run.room(FOLD_QUERIES)) {
    job.more = true;
    return;
  }
  let upto = 0, rounds = 0;
  const days = new Set<string>();
  const hidden = new Set<number>(), anon = new Set<number>([0]);
  for (const p of job.pending) {
    if (upto && rounds + p.n > FOLD_ROUNDS) break;
    upto = p.seq;
    rounds += p.n;
    for (const d of JSON.parse(p.days) as string[]) days.add(d);
    // FOLD_OLD marks its days dirty: the next run recomputes them.
    if (p.format !== 2) job.more = true;
    const banned = p.status === "banned" || p.status === "unlinking-banned" || (p.status === null && p.gone === "banned");
    if (banned) hidden.add(p.contributor);
    if (p.status === null || p.status === "unlinking" || p.status === "unlinking-banned") anon.add(p.contributor);
  }
  // About what it writes: a few rows of the day tables for every few rounds.
  // It cannot wait like the steps after it, but past the day's whole budget
  // the rounds stay pending until the next day.
  if (!run.canWrite(Math.ceil(rounds / 2) + 20, false)) {
    job.more = true;
    return;
  }
  if (upto < job.pending.at(-1)!.seq) job.more = true;
  const params = [upto, idList(hidden), idList(anon)];
  const res = await run.batch([
    run.stmt(FOLD_CELLS, ...params),
    run.stmt(FOLD_BINS, ...params),
    run.stmt(FOLD_CONTRIB, ...params),
    run.stmt(FOLD_SPANS, ...params),
    run.stmt(FOLD_RECENT, ...params),
    run.stmt(FOLD_RENDER, ...params),
    run.stmt(FOLD_SKIP, ...params),
    run.stmt(FOLD_OLD, ...params),
    run.stmt(FOLD_UNITS, ...params),
    run.stmt(FOLD_QUEUE, ...params),
    run.stmt("DELETE FROM pending WHERE seq <= ?1", ...params),
  ]);
  if (res[4].meta.rows_written > 0) job.recentChanged = true;
  for (const d of days) job.render.add(d);
  job.renderSaved = true;
  job.report.folded += rounds;
}

// ---- Recomputing a day in full. ?1-?2 its key range, ?3 the hidden
// contributors, ?4 the catalog's Tsums (a JSON array), ?5 the day, ?6 the no one's, ?7 the
// medal Tsums. ----

const FULL_PUBLIC = "instr(?3, ',' || contributor || ',') = 0 AND listed";
const FULL_NAMED = "contributor != 0 AND instr(?6, ',' || contributor || ',') = 0";

const FULL_CELLS = `${DAY_SOURCE}INSERT INTO cells4 (day, ${cellNames.join(", ")})
  SELECT ?5, ${CELLS.map(([c, e]) => `${e} AS ${c}`).join(", ")} FROM ${SRC} WHERE ${FULL_PUBLIC}
  GROUP BY ${cellNames.slice(0, CELLS_KEY).join(", ")}
  ON CONFLICT (day, ${cellNames.slice(0, CELLS_KEY).join(", ")}) DO UPDATE SET ${cellNames.slice(CELLS_KEY).map(c => `${c} = excluded.${c}`).join(", ")}
  WHERE (${cellNames.slice(CELLS_KEY).join(", ")}) IS NOT (${cellNames.slice(CELLS_KEY).map(c => `excluded.${c}`).join(", ")})`;
const FULL_CELLS_GONE = `${DAY_SOURCE}DELETE FROM cells4 WHERE day = ?5 AND (${cellNames.slice(0, CELLS_KEY).join(", ")}) NOT IN (
  SELECT ${CELLS.slice(0, CELLS_KEY).map(([, e]) => e).join(", ")} FROM ${SRC} WHERE ${FULL_PUBLIC})`;

/**
 * A bins object as a recompute writes it: in bin order (a merged one has its
 * newer bins last), and secs a REAL (an upload's JavaScript writes a whole
 * sum as an integer).
 */
const inOrder = (col: string) => `(SELECT json_group_object(key, json_array(value ->> 0, (value ->> 1) + 0.0, ${
  Array.from({ length: FIGURES - 2 }, (_, i) => `value ->> ${i + 2}`).join(", ")}))
  FROM (SELECT key, value FROM json_each(cell_bins4.${col}) ORDER BY CAST(key AS INTEGER)))`;
const FULL_BINS = `${DAY_SOURCE}INSERT INTO cell_bins4 (day, ${BIN_KEY.join(", ")}, ${BIN_KINDS.join(", ")})
  ${binsSelect("?5", SRC, FULL_PUBLIC)}
  ON CONFLICT (day, ${BIN_KEY.join(", ")}) DO UPDATE SET ${BIN_KINDS.map(c => `${c} = excluded.${c}`).join(", ")}
  WHERE (${BIN_KINDS.map(inOrder).join(", ")}) IS NOT (${BIN_KINDS.map(c => `excluded.${c}`).join(", ")})`;
const FULL_BINS_GONE = `${DAY_SOURCE}DELETE FROM cell_bins4 WHERE day = ?5 AND (${BIN_KEY.join(", ")}) NOT IN (
  SELECT ${CELLS.slice(0, CELLS_KEY).map(([, e]) => e).join(", ")} FROM ${SRC} WHERE ${FULL_PUBLIC})`;

const FULL_CONTRIB = `${DAY_SOURCE}INSERT INTO contrib_cells (${CONTRIB_COLS.join(", ")})
  ${contribSelect("?5", SRC, FULL_NAMED)}
  ON CONFLICT (day, contributor, build, tsum) DO UPDATE SET ${CONTRIB_COLS.slice(4).map(c => `${c} = excluded.${c}`).join(", ")}
  WHERE (${CONTRIB_COLS.slice(4).join(", ")}) IS NOT (${CONTRIB_COLS.slice(4).map(c => `excluded.${c}`).join(", ")})`;
const FULL_CONTRIB_GONE = `${DAY_SOURCE}DELETE FROM contrib_cells WHERE day = ?5 AND (contributor, build, tsum) NOT IN (
  SELECT contributor, build, tsum FROM ${SRC} WHERE ${FULL_NAMED})`;

/** Contributors' first and last contrib_cells days, widened by day ?5 (for /me). */
const FULL_SPANS = `INSERT INTO state (key, value)
  SELECT * FROM (SELECT 'span:' || contributor, json_object('first', ?5, 'last', ?5) FROM contrib_cells
    WHERE day = ?5 GROUP BY contributor) WHERE true
  ON CONFLICT (key) DO UPDATE SET value = json_object('first', min(value ->> 'first', excluded.value ->> 'first'),
    'last', max(value ->> 'last', excluded.value ->> 'last'))
  WHERE value ->> 'first' > excluded.value ->> 'first' OR value ->> 'last' < excluded.value ->> 'last'`;

/** The newest day each contributor sent each Tsum, widened by day ?5. */
const FULL_RECENT = `INSERT INTO recent (contributor, tsum, day)
  SELECT contributor, tsum, ?5 FROM contrib_cells WHERE day = ?5 GROUP BY contributor, tsum
  ON CONFLICT (contributor, tsum) DO UPDATE SET day = excluded.day WHERE excluded.day > day`;

/**
 * What the day's batch writes down in `state`, one statement. The pending
 * rounds of day ?5 that this recompute read (every one stored by now): later
 * folds must not add them again (skip). And the day is done: out of the
 * claimed days (recompute) and into the days to publish (render). finish()
 * writes those two again at the run's end, but a run that dies before it (D1
 * refusing its last queries, the runtime) then loses no day: without this
 * the next run claimed the same days and recomputed them all over again.
 */
const FULL_DONE = `INSERT INTO state (key, value)
  SELECT * FROM (SELECT 'skip' AS key, json_object(?5, max(seq)) AS value FROM pending WHERE true HAVING max(seq) IS NOT NULL
    UNION ALL SELECT 'recompute', '[]' UNION ALL SELECT 'render', json_array(?5)) WHERE true
  ON CONFLICT (key) DO UPDATE SET value = CASE key
    WHEN 'skip' THEN json_set(value, '$."' || ?5 || '"', excluded.value ->> ('$."' || ?5 || '"'))
    WHEN 'recompute' THEN (SELECT json_group_array(value) FROM json_each(state.value) WHERE value != ?5)
    ELSE (SELECT json_group_array(d) FROM (SELECT value AS d FROM json_each(state.value) UNION SELECT ?5 ORDER BY 1)) END`;

/**
 * The day's skill_units rows from its rounds: the catalog's Tsums' rounds
 * with a level, of contributors who are not hidden, each at the level the
 * Tsum Lists leave it at (a fix of the coin rules never moves the evidence it
 * was made on, a list does), and trusted when the lists give it one level.
 */
const UNITS_OF = `SELECT ?5 AS day, build, tsum, device, lv AS skill, context, trusted,
    count(*) AS n, count(CASE WHEN v > 0 THEN 1 END) AS vn, coalesce(sum(CASE WHEN v > 0 THEN v END), 0) AS vsum, min(played_at) AS first, max(played_at) AS last
  FROM (SELECT build, tsum, device, lv, ${contextSQL("items")} AS context, (pinned OR ${trustedSQL("version")}) AS trusted, played_at,
      CASE WHEN instr(?7, ',' || tsum || ',') > 0 THEN medals ELSE base END AS v FROM ${SRC} WHERE ${FULL_PUBLIC} AND lv >= 1)
  GROUP BY build, tsum, device, lv, context, trusted`;
const FULL_UNITS = `${DAY_SOURCE}INSERT INTO skill_units (${unitNames.join(", ")})
  SELECT * FROM (${UNITS_OF}) WHERE true
  ON CONFLICT (tsum, build, device, skill, context, trusted, day) DO UPDATE SET ${UNIT_SUMS.map(([c]) => `${c} = excluded.${c}`).join(", ")}
  WHERE (${UNIT_SUMS.map(([c]) => c).join(", ")}) IS NOT (${UNIT_SUMS.map(([c]) => `excluded.${c}`).join(", ")})`;
const FULL_UNITS_GONE = `${DAY_SOURCE}DELETE FROM skill_units WHERE day = ?5 AND (build, tsum, device, skill, context, trusted) NOT IN (
  SELECT build, tsum, device, skill, context, trusted FROM (${UNITS_OF}))`;
/**
 * The day's Tsums wait for the correction when a unit of it was added or
 * changed (run right after FULL_UNITS). A recompute the correction itself
 * asked for leaves the units as they were, so it queues nothing; nor does
 * one that only takes units away (a ban), whose rounds no fix can file.
 */
const FULL_QUEUE = queue("SELECT tsum FROM skill_units WHERE day = ?5", true);

/** Rows a full recompute reads per round of its day, about, as D1 counts them (for the read budget; test/recompute-cost.test.ts measures 46). */
const FULL_READS_PER_ROUND = 50;

/**
 * Step 1b: the claimed days recomputed in full, oldest first, while the run's
 * queries and the day's read budget last, each day one batch that also
 * writes it down as done (FULL_DONE). A day whose rounds have left D1 (and
 * were not restored) keeps its tables as they are.
 */
export async function recomputeStep(job: Job): Promise<void> {
  const { run } = job;
  const todo = job.claimed.filter(d => !job.done.includes(d));
  if (!todo.length) return;
  if (!run.room(1 + DAY_QUERIES)) {
    job.more = true;
    return;
  }
  const others = await run.all<{ id: number; status: string }>("SELECT id, status FROM contributors WHERE status != 'active'");
  const hidden = idList(others.filter(c => c.status === "banned" || c.status === "unlinking-banned").map(c => c.id));
  const anon = idList(others.filter(c => c.status === "unlinking" || c.status === "unlinking-banned").map(c => c.id));
  const catalog = JSON.stringify([...TSUMS]);
  const medalTsums = "," + MEDAL_TSUMS.join(",") + ",";
  for (const day of todo) {
    if (job.droppedThrough && day <= job.droppedThrough && !job.restored.some(([d]) => d === day)) {
      job.done.push(day);
      continue;
    }
    const rounds = job.parts.get(day)?.rounds ?? 0;
    if (!run.room(DAY_QUERIES) || !run.canRead(rounds * FULL_READS_PER_ROUND) || !run.canWrite(Math.ceil(rounds / 4) + 50)) {
      job.more = true;
      return;
    }
    const { lo, hi } = dayRange(day);
    const p = [lo, hi, hidden, catalog, day, anon, medalTsums];
    const res = await run.batch([
      run.stmt(FULL_CELLS, ...p), run.stmt(FULL_CELLS_GONE, ...p),
      run.stmt(FULL_BINS, ...p), run.stmt(FULL_BINS_GONE, ...p),
      run.stmt(FULL_CONTRIB, ...p), run.stmt(FULL_CONTRIB_GONE, ...p),
      run.stmt(FULL_SPANS, ...p), run.stmt(FULL_RECENT, ...p), run.stmt(FULL_DONE, ...p),
      run.stmt(FULL_UNITS, ...p), run.stmt(FULL_QUEUE, ...p), run.stmt(FULL_UNITS_GONE, ...p),
    ]);
    if (res[7].meta.rows_written > 0) job.recentChanged = true;
    job.done.push(day);
    job.render.add(day);
    job.report.recomputed.push(day);
  }
}
