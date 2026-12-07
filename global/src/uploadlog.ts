// The upload log (CONTRACT §3.1, upload_log): per UTC hour and contributor,
// what came in and what became of it. One upsert a stored upload, made in
// that upload's own batch, so a refused upload (its batch rolled back) writes
// nothing. Merge and unlink carry the rows as they do the contributor's other
// rows (admin.ts, unlink.ts).

/** The counting columns: added up when two rows meet. */
const SUMS = ["uploads", "keyless", "records", "fresh", "changed", "unchanged", "duplicates", "retry", "lag_n", "lag_sum", "lists"];
/** The {name: n} columns: merged by adding each name's count. */
const MAPS = ["rejected", "versions", "hosts"];
const COLUMNS = [...SUMS, ...MAPS, "lag_max"];

const mergeMap = (c: string) => `${c} = (SELECT coalesce(json_group_object(k, n), '{}') FROM (SELECT key AS k, sum(value) AS n
  FROM (SELECT key, value FROM json_each(upload_log.${c}) UNION ALL SELECT key, value FROM json_each(excluded.${c})) GROUP BY key))`;

/** What a row that meets another becomes. */
const ON_CONFLICT = `ON CONFLICT (hour, contributor) DO UPDATE SET ${[
  ...SUMS.map(c => `${c} = ${c} + excluded.${c}`),
  ...MAPS.map(mergeMap),
  "lag_max = max(coalesce(lag_max, excluded.lag_max), coalesce(excluded.lag_max, lag_max))",
].join(", ")}`;

/** One upload's row: ?1 hour, ?2 contributor, then COLUMNS in order. */
export const LOG_UPLOAD = `INSERT INTO upload_log (hour, contributor, ${COLUMNS.join(", ")})
  VALUES (?1, ?2, ${COLUMNS.map((_, i) => `?${i + 3}`).join(", ")}) ${ON_CONFLICT}`;

/** Contributor ?1's rows become ?2's (a merge, or an unlink to 0): run DROP_LOG for ?1 after. */
export const MOVE_LOG = `INSERT INTO upload_log (hour, contributor, ${COLUMNS.join(", ")})
  SELECT hour, ?2, ${COLUMNS.join(", ")} FROM upload_log WHERE contributor = ?1 ${ON_CONFLICT}`;
export const DROP_LOG = "DELETE FROM upload_log WHERE contributor = ?1";

/** The log's hour of a time in ms: 'YYYY-MM-DDTHH', UTC. */
export const logHour = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 13);

export interface UploadEntry {
  uploads?: number;
  keyless?: number;
  records?: number;
  fresh?: number;
  changed?: number;
  unchanged?: number;
  duplicates?: number;
  retry?: number;
  /** Fresh rounds, the seconds from their start to their arrival added up, and the longest. */
  lagN?: number;
  lagSum?: number;
  lagMax?: number | null;
  lists?: number;
  rejected?: Record<string, number>;
  versions?: Record<string, number>;
  hosts?: Record<string, number>;
}

/** LOG_UPLOAD's parameters for one entry. */
export function logParams(nowMs: number, contributor: number, e: UploadEntry): unknown[] {
  return [
    logHour(nowMs), contributor,
    e.uploads ?? 0, e.keyless ?? 0, e.records ?? 0, e.fresh ?? 0, e.changed ?? 0, e.unchanged ?? 0, e.duplicates ?? 0, e.retry ?? 0,
    e.lagN ?? 0, e.lagSum ?? 0, e.lists ?? 0,
    JSON.stringify(e.rejected ?? {}), JSON.stringify(e.versions ?? {}), JSON.stringify(e.hosts ?? {}),
    e.lagMax ?? null,
  ];
}

/** Days of the log kept: the first run after 00:00 UTC deletes older hours (job.ts). */
export const LOG_DAYS = 120;
/** Days of the hourly job's run records (state run:<ms>, job.ts) kept. */
export const RUNS_DAYS = 30;
/** A run's state key: its start in ms, 13 digits, so the keys sort by time. */
export const runKey = (ms: number) => "run:" + String(Math.floor(ms)).padStart(13, "0");
