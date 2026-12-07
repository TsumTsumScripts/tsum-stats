// The hourly job (CONTRACT §3.2), run by the cron trigger and by
// POST /api/v1/admin/rollup. Each step asks the run for room before it starts
// a unit of work and records its progress in D1 (pending, dirty_days, state),
// so a run cut short, by the budget or by the runtime, loses nothing. A step
// that fails is logged and reported, and the steps after it still run.
//
// State keys it keeps:
//   recompute         the days this or a cut-short run took from dirty_days
//   skip              {day: seq}: pending rounds up to seq are in day's tables already (a recompute read them)
//   render            days whose tables changed and whose part is still to be published again
//   part:<from>       a published part: {from, to, rounds, first, last, tsums, skills, bytes, files: [{file, sha, rounds, bytes}]}
//   parts_at          when a part pointer last changed (ms): a manifest older than that is written again
//   totals            {tsums: {tsum: rounds}, skills: {skill: rounds}, skillTypes: {type: rounds}, scan, chain, bubble: {value: rounds}}
//                     over every part, kept up as the pointers change
//   people            {contributors, devices, tsums, tsums7, tsumsAll: {tsum: contributors}, newest: {tsum: {day: contributors}}, catalog}: the manifest's counts of people
//   trash             [[R2 key, ms]] replaced parts, deleted once no cached manifest names them
//   archived_through  the newest day whose rounds are in the archive
//   dropped_through   the newest day whose rounds have left D1
//   held              [[day, rounds]] archived days still in D1, dropped only once D1 holds over RETAIN_ROWS
//   archive           the archive of one day in progress
//   restored          [[day, rounds]] days a restore brought back into D1, to drop again once recomputed
//   settings_archived the newest settings id in archive/settings/
//   span:<id>         a contributor's first and last contrib_cells day, for /me
//   unlink:<id>       an unlink in progress
//   merged:<id>       the contributor an id was merged into, for restores
//   gone:<id>         "banned": a banned contributor that unlinked; its archive files are never restored
//   nocompact:<month> a month too big for one part
//   refile_queue      {tsum: 1}: Tsums whose skill_units changed since their last skill level correction (rollup.ts adds, refile.ts takes)
//   refiled           {tsum: [day, rows]}: the UTC day each was last corrected on, and the rows that pass read
//   evidence_queue    {contributor: 1}: contributors whose Tsum Lists or links changed since their bounds were made (lists.ts)
//   evidence_days     [day]: days whose rounds have left D1 that changed bounds can move (lists.ts; admin restore {evidence})
//   presets_dirty     presets changed since presets.json was published (presets.ts)
//   run:<ms>          one run of the job, by the time it started: {} when it starts (claimed with the days), its report and
//                     each step's ms once it finishes (finish writes it with the rest). One left {} is a run that died. Kept RUNS_DAYS
// and, written by the resend admin route only, resend (the full re-upload number, CONTRACT §2.2) and resend_floor.
import { archiveStarved, archiveStep, dropRestored, dropStep } from "./archive";
import { RECORD } from "./budget";
import { catalogId } from "./catalog";
import { addDays, dayOf } from "./days";
import { limits, type Env, type Limits } from "./env";
import { compactStep, finish, renderStep } from "./parts";
import { DAY_QUERIES, foldStep, recomputeStep, type Pending } from "./rollup";
import { DIRTY as PRESETS_DIRTY, publishPresets } from "./presets";
import { refileStep } from "./refile";
import { evidenceStep } from "./lists";
import { Run } from "./run";
import { unlinkStep } from "./unlink";
import { LOG_DAYS, RUNS_DAYS, runKey } from "./uploadlog";

/** One file of a published part. */
export interface PartFile {
  file: string;
  sha: string;
  rounds: number;
  bytes: number;
}

/** A published part as the job tracks it; the rest of its pointer stays in D1. */
export interface Part {
  from: string;
  to: string;
  rounds: number;
  bytes: number;
  files: PartFile[];
}

/** What one run knows and changes; finish() writes it back. */
export interface Job {
  run: Run;
  lim: Limits;
  /** Uploads waiting in `pending`, oldest first. */
  pending: Pending[];
  /** Days taken from dirty_days, oldest first, and those recomputed. */
  claimed: string[];
  done: string[];
  /** Days to publish again, and those published this run. */
  render: Set<string>;
  rendered: Set<string>;
  /** The fold wrote state render itself (finish writes it whole). */
  renderSaved: boolean;
  parts: Map<string, Part>;
  /** Pointers to write at the end: [summary JSON from SQL, files], or null to remove. */
  pointers: Map<string, [string, PartFile[]] | null>;
  /** State keys to write (or delete, null) at the end. */
  state: Map<string, string | null>;
  trash: [string, number][];
  trashChanged: boolean;
  archivedThrough: string;
  droppedThrough: string;
  archive: string | null;
  held: [string, number][];
  restored: [string, number][];
  /** archive/settings/ has every settings row (checked once a run). */
  settingsArchived: boolean;
  noCompact: Set<string>;
  partsAt: number;
  hasTotals: boolean;
  hasPeople: boolean;
  /** A step changed `recent`, so the counts of people may have moved. */
  recentChanged: boolean;
  /** The Tsums waiting for the skill level correction, and when each was last corrected (state refile_queue, refiled), as the run began. */
  refileQueue: string[];
  refiledOn: Record<string, [string, number]>;
  /** The contributors whose Tsum Lists or links changed (state evidence_queue), as the run began. */
  evidenceQueue: number[];
  /** The presets_dirty mark to publish for, or null when presets.json is current. */
  presetsDirty: string | null;
  /** Some step left work for the next run. */
  more: boolean;
  report: Report;
}

export interface Report {
  /** Rounds added in from pending. */
  folded: number;
  /** Tsums the skill level correction went over. */
  refiled: string[];
  /** Contributors whose bounds from their Tsum Lists changed. */
  evidence: number[];
  /** Days recomputed in full from their rounds. */
  recomputed: string[];
  rendered: string[];
  unlinked: number[];
  archived: string[];
  dropped: string[];
  compacted: string[];
  manifest: boolean;
  more: boolean;
  queries: number;
  r2: number;
  /** Rows D1 read and wrote for the run, everything counted, and the bytes it put to R2. */
  read: number;
  written: number;
  bytes: number;
  /** Steps that failed: "<step>: <message>". */
  errors: string[];
}

/**
 * Held back for finish(): the totals, its state writes and deletes, the
 * pointers, the people, the manifest's query and the budget's record; the
 * manifest's head, put and the trash's delete.
 */
export const FINISH = { q: 7, r2: 3 };

/** The statements the job opens with (open()), and the daily clean-up's. */
const OPEN_QUERIES = 6;
const CLEANUP_QUERIES = 4;
/** Kept for publishing the days a run changes (renderStep), a query each. */
const RENDER_QUERIES = 4;

export async function runJob(env: Env, nowMs: number): Promise<Report> {
  const run = new Run(env, nowMs, FINISH);
  const job = await open(run, limits(env));
  // A busy day's part can take a run's bytes every hour, leaving the archive
  // none for its files: an archive that got none last run goes before render.
  type Step = [string, (job: Job) => Promise<void>];
  const archive: Step[] = [["archive", archiveStep]];
  const starved = archiveStarved(job.archive);
  const steps: Step[] = [
    ["fold", foldStep], ["evidence", evidenceStep], ["refile", refileStep], ["recompute", recomputeStep], ...(starved ? archive : []),
    ["render", renderStep], ["unlink", unlinkStep], ["restored", dropRestored],
    ...(starved ? [] : archive), ["drop", dropStep], ["compact", compactStep], ["presets", publishPresets],
  ];
  // Each step's time, for the run's record (state run:<ms>).
  const took: Record<string, number> = {};
  for (const [name, step] of steps) {
    const t0 = Date.now();
    try {
      await step(job);
    } catch (e) {
      console.error("rollup", name, e);
      job.report.errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      job.more = true;
    } finally {
      took[name] = Date.now() - t0;
    }
  }
  run.release();
  // The run's record goes with finish's own state writes, so it costs no query: its figures are as of
  // before finish, which the report below completes. A refused finish leaves the {} open() wrote.
  job.state.set(runKey(run.nowMs), JSON.stringify({
    ...job.report, more: job.more, queries: run.queries, r2: run.r2, read: run.read, written: run.written, bytes: run.bytes,
    errors: job.report.errors.map(e => e.slice(0, 500)), steps: took, ended: Date.now(),
  }));
  try {
    await finish(job);
  } finally {
    // Whatever happened, what D1 did for the run is counted.
    await run.batch([run.stmt(RECORD, dayOf(run.now), run.written + 1, run.read)]).catch(e => console.error("rollup budget", e));
    job.report.more = job.more;
    job.report.queries = run.queries;
    job.report.r2 = run.r2;
    job.report.read = run.read;
    job.report.written = run.written;
    job.report.bytes = run.bytes;
  }
  return job.report;
}

/**
 * Takes the oldest dirty days, as many as this run can recompute (with any a
 * cut-short run left), and reads the state the steps need.
 */
async function open(run: Run, lim: Limits): Promise<Job> {
  // Claim no more days than the budget can recompute, besides publishing
  // them. A day claimed but not reached (the pending rounds came first) is
  // claimed again by the next run.
  const today = dayOf(run.now);
  const cleanup = new Date(run.nowMs).getUTCHours() === 0;
  const room = run.maxQueries - FINISH.q - OPEN_QUERIES - (cleanup ? CLEANUP_QUERIES : 0) - 1 - RENDER_QUERIES;
  const take = Math.max(0, Math.min(lim.rollupDays, Math.floor(room / DAY_QUERIES)));
  const [, claim, , rows, budget, pending] = await run.batch([
    run.stmt(`INSERT OR IGNORE INTO dirty_days (day)
      SELECT value FROM json_each(coalesce((SELECT value FROM state WHERE key = 'recompute'), '[]'))`),
    // A day being restored waits until all its files are back.
    // With the run's own mark (state run:<ms>), finished by finish().
    run.stmt(`INSERT OR REPLACE INTO state (key, value) SELECT 'recompute', json_group_array(day) FROM (
        SELECT day FROM dirty_days WHERE day NOT IN (SELECT substr(key, 9) FROM state WHERE key >= 'restore:' AND key < 'restore;')
        ORDER BY day LIMIT ?1)
      UNION ALL SELECT ?2, '{}' RETURNING key, value`, take, runKey(run.nowMs)),
    run.stmt("DELETE FROM dirty_days WHERE day IN (SELECT value FROM json_each((SELECT value FROM state WHERE key = 'recompute')))"),
    // The days left for later runs, and the state.
    run.stmt(`SELECT 'dirty' AS key, CAST(count(*) AS TEXT) AS value FROM dirty_days
      UNION ALL SELECT key, CASE WHEN key >= 'part:' AND key < 'part;'
          THEN json_object('from', value ->> 'from', 'to', value ->> 'to', 'rounds', value ->> 'rounds', 'bytes', value ->> 'bytes', 'files', value -> 'files')
        WHEN key = 'totals' THEN '1' WHEN key = 'people' THEN (CASE WHEN json_type(value, '$.newest') IS NULL THEN '' ELSE coalesce(value ->> 'catalog', '') END) ELSE value END
      FROM state WHERE key IN ('trash', 'archived_through', 'dropped_through', 'archive', 'held', 'restored', 'render', 'parts_at', 'totals', 'people', 'presets_dirty', 'refile_queue', 'refiled', 'evidence_queue')
        OR (key >= 'part:' AND key < 'part;') OR (key >= 'nocompact:' AND key < 'nocompact;')`),
    run.stmt("SELECT rows, reads FROM budget WHERE day = ?1", today),
    // Uploads to add in, and whether each one's rounds are public and named now.
    run.stmt(`SELECT p.seq, p.contributor, p.n, p.days, p.format, c.status, (SELECT value FROM state WHERE key = 'gone:' || p.contributor) AS gone
      FROM pending p LEFT JOIN contributors c ON c.id = p.contributor ORDER BY p.seq LIMIT 5000`),
    // Once a day, the counters that only matter on their own day, and the logs' old entries.
    ...(cleanup ? [
      run.stmt("DELETE FROM budget WHERE day < ?1", addDays(today, -7)),
      run.stmt("DELETE FROM join_limits WHERE day < ?1", today),
      run.stmt("DELETE FROM upload_log WHERE hour < ?1", addDays(today, -LOG_DAYS)),
      run.stmt("DELETE FROM state WHERE key >= 'run:' AND key < ?1", runKey(run.nowMs - RUNS_DAYS * 86400_000)),
    ] : []),
  ]);
  const spent = budget.results[0] as { rows: number; reads: number } | undefined;
  run.spentRows = spent?.rows ?? 0;
  run.spentReads = spent?.reads ?? 0;
  const job: Job = {
    run, lim,
    pending: pending.results as unknown as Pending[],
    claimed: JSON.parse((claim.results as { key: string; value: string }[]).find(r => r.key === "recompute")!.value),
    done: [],
    render: new Set(),
    rendered: new Set(),
    renderSaved: false,
    parts: new Map(),
    pointers: new Map(),
    state: new Map(),
    trash: [],
    trashChanged: false,
    archivedThrough: "",
    droppedThrough: "",
    archive: null,
    held: [],
    restored: [],
    settingsArchived: false,
    noCompact: new Set(),
    partsAt: 0,
    hasTotals: false,
    hasPeople: false,
    recentChanged: false,
    refileQueue: [],
    refiledOn: {},
    evidenceQueue: [],
    presetsDirty: null,
    more: false,
    report: {
      folded: 0, refiled: [], evidence: [], recomputed: [], rendered: [], unlinked: [], archived: [], dropped: [], compacted: [], manifest: false, more: false,
      queries: 0, r2: 0, read: 0, written: 0, bytes: 0, errors: [],
    },
  };
  for (const { key, value } of rows.results as { key: string; value: string }[]) {
    if (key.startsWith("part:")) {
      const p = JSON.parse(value) as Part;
      job.parts.set(p.from, p);
    } else if (key.startsWith("nocompact:")) job.noCompact.add(key.slice(10));
    else if (key === "trash") job.trash = JSON.parse(value);
    else if (key === "archived_through") job.archivedThrough = value;
    else if (key === "dropped_through") job.droppedThrough = value;
    else if (key === "archive") job.archive = value;
    else if (key === "held") job.held = JSON.parse(value);
    else if (key === "restored") job.restored = JSON.parse(value);
    else if (key === "render") for (const d of JSON.parse(value) as string[]) job.render.add(d);
    else if (key === "parts_at") job.partsAt = Number(value);
    else if (key === "totals") job.hasTotals = true;
    // Counts made under another catalog, or before the counts by newest day were kept, are made again: a Tsum it lacked now counts.
    else if (key === "people") job.hasPeople = value === catalogId();
    else if (key === "dirty") job.more = value !== "0";
    else if (key === "refile_queue") job.refileQueue = Object.keys(JSON.parse(value));
    else if (key === "refiled") job.refiledOn = JSON.parse(value);
    else if (key === "evidence_queue") job.evidenceQueue = Object.keys(JSON.parse(value)).map(Number).sort((a, b) => a - b);
    else if (key === PRESETS_DIRTY) job.presetsDirty = value;
  }
  return job;
}
