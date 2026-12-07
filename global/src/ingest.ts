// POST /api/v1/rounds (CONTRACT §2.2): one gap.round-stats/1 batch. The rows
// D1 already has are read first, so an unchanged re-send writes no rounds.
// Then one D1 batch checks the contributor's quota, the day's budget and that
// the contributor has not unlinked meanwhile, and makes every write, so two
// uploads at once cannot both pass a limit, and none lands after an unlink. The new
// rounds, added up as the day tables keep them, also go to `pending`, from
// which the hourly job adds them in without reading the rounds table again.
// An upload with no key joins first and gets its key back with the reply
// (CONTRACT §2.2.1): the Tsum script's way in, since it can reach no other route.
import { LINKED_CHECK, spend } from "./budget";
import { authContributor, makeContributor, type Contributor } from "./contributors";
import { hmacKey } from "./crypto";
import { dayOf, keyDay } from "./days";
import { limits, type Env } from "./env";
import { HttpError, ok, readObject } from "./http";
import { checkRecords, isJackpot, type Round } from "./records";
import { fixContext, trustedVersion } from "../../ui/src/lib/skillFix.js";
import { isMedalTsum } from "./catalog";
import { LISTS, LISTS_SCHEMA, checkLists, storeLists } from "./lists";
import { LOG_UPLOAD, logParams } from "./uploadlog";

export const SCHEMA = "gap.round-stats/1";
export const MAX_RECORDS = 250;
/**
 * What the Worker keeps of a record, as a number its replies carry (CONTRACT
 * §2.2): 2 is every field in full, `skill_type` included. A forwarder that
 * sees it go up sends its rounds once more, so they are kept whole too.
 */
export const KEEPS = 2;

/** A round D1 already has, with its settings' hash to compare by. */
interface Stored {
  key: string;
  contributor: number;
  played_at: number;
  build: number;
  tsum: string;
  skill: number;
  skill_type: string;
  items: number;
  scan: number;
  chain: number;
  bubble: string;
  version: string;
  hash: string | null;
  duration: number;
  score: number;
  base: number;
  final: number;
  medals: number | null;
}

/** The figures a re-send may change: everything but the key and who sent it first. */
const FIGURES = [
  "played_at", "build", "tsum", "skill", "skill_type", "items", "scan", "chain", "bubble", "version", "settings",
  "duration", "score", "base", "final", "medals", "bin_base", "bin_final", "bin_medals",
];

const same = (s: Stored, r: Round) =>
  s.played_at === r.playedAt && s.build === r.build && s.tsum === r.tsum && s.skill === r.skill && s.skill_type === r.skillType &&
  s.items === r.items && s.scan === r.scan && s.chain === r.chain && s.bubble === r.bubble && s.version === r.version && s.hash === r.settingsHash && s.duration === r.duration &&
  s.score === r.score && s.base === r.base && s.final === r.final && s.medals === r.medals;

// One row per round in json_each(?1): [key, played_at, build, tsum, skill, skill type,
// items, scan, chain, bubble, version, settings hash, duration, score, base, final,
// medals, bins..., gap]. The
// settings ids are looked up once, as a map, for the batch's hashes ?3. A
// conflict updates only this contributor's row, and only when it changed; its
// gap (worked out at its first upload, when the round before it was known) stays.
const UPSERT_ROUNDS = `INSERT INTO rounds (key, contributor, ${FIGURES.join(", ")}, gap)
  SELECT r->>0, ?2, r->>1, r->>2, r->>3, r->>4, r->>5, r->>6, r->>7, r->>8, r->>9, r->>10,
    (SELECT json_group_object(hash, id) FROM settings WHERE hash IN (SELECT value FROM json_each(?3))) ->> ('$."' || (r->>11) || '"'),
    r->>12, r->>13, r->>14, r->>15, r->>16, r->>17, r->>18, r->>19, r->>20
  FROM (SELECT value AS r FROM json_each(?1)) WHERE true
  ON CONFLICT (key) DO UPDATE SET ${FIGURES.map(f => `${f} = excluded.${f}`).join(", ")}
  WHERE rounds.contributor = excluded.contributor
    AND (${FIGURES.map(f => `rounds.${f}`).join(", ")}) IS NOT (${FIGURES.map(f => `excluded.${f}`).join(", ")})`;

/**
 * Right after UPSERT_ROUNDS: when it wrote fewer rows than ?2 (another upload
 * stored one of these rounds first, a moment ago), the days ?1 are recomputed
 * in full, so the pending sums below, which count them, are never added on
 * top: a recompute reads the pending rows up to then as done (rollup.ts: skip).
 */
const RACED = "INSERT OR IGNORE INTO dirty_days (day) SELECT value FROM json_each(?1) WHERE changes() < ?2";

// `bins` is the old per-skill bins column, no longer written (migrations/0002_cell_bins.sql).
// format 1: the cells and cell_bins rows are keyed by jackpot too (migrations/0004_jackpot.sql);
// format 2: with the skill_units rows as well (migrations/0008_skill_fix.sql).
// keys and at (migrations/0010_upload_log.sql): the fresh rounds' keys and when they came, for the Devkit's round check.
const PENDING = "INSERT INTO pending (contributor, n, days, tsums, cells, bins, cell_bins, cc, units, format, keys, at) VALUES (?1, ?2, ?3, ?4, ?5, '[]', ?6, ?7, ?8, 2, ?9, ?10)";

const row = (r: Round, gaps: Map<string, number | null>) => [
  r.key, r.playedAt, r.build, r.tsum, r.skill, r.skillType, r.items, r.scan, r.chain, r.bubble, r.version, r.settingsHash,
  r.duration, r.score, r.base, r.final, r.medals, r.binBase, r.binFinal, r.binMedals, gaps.get(r.key) ?? null,
];

/** The longest gap that counts as time between rounds, in seconds (summary.go: BreakSeconds); a longer one is a break. */
export const BREAK_SECONDS = 300;

/**
 * Each round's time between rounds (CONTRACT §3.1, rounds.gap), by key: the
 * seconds from the previous round's end on its device to its start (its end
 * less its time), when that is 0 to BREAK_SECONDS; 0 for a longer gap (a
 * break). The round before is the batch's own, or the device's latest round
 * already here (`lastSeen`, its end). Null when there is none, or the round
 * starts before it (sent out of order): the gap cannot be told.
 */
export function roundGaps(rounds: Round[], lastSeen: Map<string, number>): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const byDevice = new Map<string, Round[]>();
  for (const r of rounds) {
    if (!byDevice.has(r.device)) byDevice.set(r.device, []);
    byDevice.get(r.device)!.push(r);
  }
  for (const [device, rs] of byDevice) {
    rs.sort((a, b) => a.playedAt - b.playedAt || (a.key < b.key ? -1 : 1));
    let prev = lastSeen.get(device) ?? null;
    for (const r of rs) {
      const g = prev === null ? null : r.playedAt - r.duration - prev;
      out.set(r.key, g === null || g < 0 ? null : g <= BREAK_SECONDS ? g : 0);
      prev = prev === null ? r.playedAt : Math.max(prev, r.playedAt);
    }
  }
  return out;
}

/** A bin's figures (CONTRACT §5): its rounds and their seconds, score, base coins, final coins and medals. */
export type BinFigures = [number, number, number, number, number, number];

/**
 * New rounds added up as the day tables keep them (rollup.ts: CELLS), for
 * the hourly job: cells and cell_bins rows of the catalog's Tsums (a Tsum it
 * lacks stays out of the public figures), contrib_cells rows by device, and
 * the skill_units rows the skill level correction judges by (CONTRACT §3.1:
 * [day, build, tsum, device, skill, context, trusted, n, vn, vsum, first,
 * last], of the catalog's Tsums' rounds with a level). A few rows a batch, so
 * the job reads a few rows for a hundred rounds. The cells are at each
 * round's recorded level: the fold files them so (stated = skill), and a
 * day's recompute moves the ones a fix covers.
 */
export function aggregate(rounds: Round[], gaps: Map<string, number | null> = new Map()) {
  const cells = new Map<string, (string | number | null)[]>();
  const bins = new Map<string, (string | number | Record<string, BinFigures>)[]>();
  const cc = new Map<string, (string | number)[]>();
  const units = new Map<string, (string | number)[]>();
  const min = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));
  const max = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  for (const r of rounds) {
    const day = keyDay(r.key);
    const medal = r.medals !== null && r.medals > 0 ? 1 : 0;
    if (r.known) {
      // The cell's key (rollup.ts: CELLS), then its figures from K on.
      const key = [day, r.build, r.tsum, r.skill, r.skillType, r.items, r.scan, r.chain, r.bubble, medal, isJackpot(r)];
      const K = key.length;
      const k = JSON.stringify(key);
      const m = r.medals, read = m !== null;
      const gap = gaps.get(r.key) ?? null;
      const c = cells.get(k);
      if (!c) {
        cells.set(k, [...key, 1, r.duration, r.score, r.score, r.score, r.playedAt, r.playedAt,
          r.base, r.base * r.base, r.base, r.base, r.final, r.final * r.final, r.final, r.final,
          read ? 1 : 0, m ?? 0, read ? m! * m! : 0, m, m, read ? r.duration : 0,
          gap ?? 0, gap === null ? 0 : 1, r.duration]);
      } else {
        const v = c as number[];
        // The time between rounds (where told) and the longest round (rollup.ts: CELLS' last three).
        if (gap !== null) { v[K + 21] += gap; v[K + 22]++; }
        v[K + 23] = Math.max(v[K + 23], r.duration);
        v[K]++; v[K + 1] += r.duration; v[K + 2] += r.score; v[K + 3] = Math.min(v[K + 3], r.score); v[K + 4] = Math.max(v[K + 4], r.score);
        v[K + 5] = Math.min(v[K + 5], r.playedAt); v[K + 6] = Math.max(v[K + 6], r.playedAt);
        v[K + 7] += r.base; v[K + 8] += r.base * r.base; v[K + 9] = Math.min(v[K + 9], r.base); v[K + 10] = Math.max(v[K + 10], r.base);
        v[K + 11] += r.final; v[K + 12] += r.final * r.final; v[K + 13] = Math.min(v[K + 13], r.final); v[K + 14] = Math.max(v[K + 14], r.final);
        if (read) {
          v[K + 15]++; v[K + 16] += m!; v[K + 17] += m! * m!; v[K + 20] += r.duration;
          c[K + 18] = min(c[K + 18] as number | null, m); c[K + 19] = max(c[K + 19] as number | null, m);
        }
      }
      // The cell's bins: each of its rounds counted in the bin of its base
      // coins, of its final coins and, when it earned any, of its medals.
      let g = bins.get(k);
      if (!g) bins.set(k, (g = [...key, {}, {}, {}]));
      for (const [kind, b] of [[K, r.binBase], [K + 1, r.binFinal], [K + 2, r.binMedals]] as const) {
        if (b === null) continue;
        const o = g[kind] as Record<string, BinFigures>;
        const f = (o[b] ??= [0, 0, 0, 0, 0, 0]);
        f[0]++; f[1] += r.duration; f[2] += r.score; f[3] += r.base; f[4] += r.final; f[5] += m ?? 0;
      }
    }
    if (r.known && r.skill >= 1) {
      // The value a run is judged on: medals for a medal Tsum, else base coins; one of 0 or none does not count.
      const value = (isMedalTsum(r.tsum) ? r.medals : r.base) ?? 0;
      const key = [day, r.build, r.tsum, r.device, r.skill, fixContext(r.items), trustedVersion(r.version) ? 1 : 0];
      const uk = JSON.stringify(key);
      const u = units.get(uk) as number[] | undefined;
      if (!u) units.set(uk, [...key, 1, value > 0 ? 1 : 0, value > 0 ? value : 0, r.playedAt, r.playedAt]);
      else {
        u[7]++;
        if (value > 0) { u[8]++; u[9] += value; }
        u[10] = Math.min(u[10], r.playedAt); u[11] = Math.max(u[11], r.playedAt);
      }
    }
    const ck = JSON.stringify([day, r.build, r.tsum, r.device]);
    const e = cc.get(ck);
    if (!e) cc.set(ck, [day, r.build, r.tsum, r.device, 1, r.duration, r.base, r.final, r.medals ?? 0]);
    else {
      const v = e as number[];
      v[4]++; v[5] += r.duration; v[6] += r.base; v[7] += r.final; v[8] += r.medals ?? 0;
    }
  }
  return { cells: [...cells.values()], bins: [...bins.values()], cc: [...cc.values()], units: [...units.values()] };
}

function readBatch(body: Record<string, unknown>): Record<string, unknown>[] {
  const records = body.records;
  if (body.schema !== SCHEMA || !Array.isArray(records) || records.length < 1 || records.length > MAX_RECORDS ||
    !records.every(r => r !== null && typeof r === "object" && !Array.isArray(r))) {
    throw new HttpError(400, "bad-request");
  }
  return records;
}

/** POST /api/v1/rounds, with a key, or with none to join first. */
export async function postRounds(req: Request, env: Env, nowMs: number): Promise<Response> {
  // A gap.tsum-lists/1 body is taken here too (CONTRACT §2.8): the Tsum script can reach this URL only.
  if (req.headers.has("authorization")) {
    const c = await authContributor(req, env);
    const body = await readObject(req);
    return ok(body.schema === LISTS_SCHEMA ? await storeLists(body, env, c, nowMs)
      : await ingest(readBatch(body), env, c, nowMs, { host: new URL(req.url).hostname }));
  }
  // The batch is read before joining, so a bad one makes no contributor.
  const body = await readObject(req);
  const isLists = body.schema === LISTS_SCHEMA;
  if (isLists) checkLists(body);
  const records = isLists ? [] : readBatch(body);
  const c = await makeContributor(req, env, nowMs, body.client);
  const made = { id: c.id, key: c.key };
  try {
    return ok({ ...(isLists ? await storeLists(body, env, c, nowMs)
      : await ingest(records, env, c, nowMs, { host: new URL(req.url).hostname, keyless: true })), ...made });
  } catch (e) {
    // The key is the sender's only way back to this contributor: a refused
    // batch still hands it over.
    if (!(e instanceof HttpError)) throw e;
    return Response.json({ ok: false, error: e.code, ...made }, { status: e.status, headers: e.headers });
  }
}

/** Where an upload came from, for the upload log: the host it was sent to, and whether it came with no key. */
export interface Sent {
  host?: string;
  keyless?: boolean;
}

/** Stores one batch under contributor c; the reply's fields. */
export async function ingest(records: Record<string, unknown>[], env: Env, c: Contributor, nowMs: number, sent: Sent = {}): Promise<Record<string, unknown>> {
  const lim = limits(env);
  const db = env.DB;
  // A day already in the archive is final, even if ACCEPT_DAYS has grown since.
  const archived = await db.prepare("SELECT value FROM state WHERE key = 'archived_through'").all<{ value: string }>();
  let reads = archived.meta.rows_read ?? 0;
  const { rounds, rejected, retry } = await checkRecords(records, nowMs, lim.acceptDays, await hmacKey(env.DEVICE_KEY), archived.results[0]?.value);
  const now = Math.floor(nowMs / 1000), today = dayOf(now);

  // What D1 has of this batch: its rounds, its settings and this contributor's
  // rows for its devices, so the writes below can be counted before they run.
  let stored = new Map<string, Stored>();
  const knownSettings = new Set<string>();
  const knownDevices = new Map<string, { first_seen: number; last_seen: number }>();
  const hashes = [...new Set(rounds.map(r => r.settingsHash))];
  const tags = [...new Set(rounds.map(r => r.device))];
  let gaps = new Map<string, number | null>();
  const bounds = new Map<string, { from_at: number; floor: number; cap: number }[]>();
  if (rounds.length) {
    const [had, settings, devices, bounded] = await db.batch([
      db.prepare(`SELECT r.key, r.contributor, r.played_at, r.build, r.tsum, r.skill, r.skill_type, r.items, r.scan, r.chain, r.bubble, r.version, s.hash,
          r.duration, r.score, r.base, r.final, r.medals
        FROM json_each(?1) j JOIN rounds r ON r.key = j.value LEFT JOIN settings s ON s.id = r.settings`)
        .bind(JSON.stringify(rounds.map(r => r.key))),
      db.prepare("SELECT s.hash FROM json_each(?1) j JOIN settings s ON s.hash = j.value").bind(JSON.stringify(hashes)),
      db.prepare(`SELECT d.device_hash, d.first_seen, d.last_seen FROM json_each(?1) j
        JOIN devices d ON d.device_hash = j.value AND d.contributor = ?2`).bind(JSON.stringify(tags), c.id),
      // What this contributor's Tsum Lists say of the batch's devices' Tsums (skill_bound, lists.ts), by its key.
      db.prepare(`SELECT b.tsum, b.build, b.device, b.from_at, b.floor, b.cap FROM json_each(?1) j JOIN skill_bound b
        ON b.tsum = j.value ->> 0 AND b.build = j.value ->> 1 AND b.device = j.value ->> 2 AND b.contributor = ?2 ORDER BY b.from_at`)
        .bind(JSON.stringify([...new Set(rounds.filter(r => r.skill >= 1).map(r => JSON.stringify([r.tsum, r.build, r.device])))].map(k => JSON.parse(k))), c.id),
    ]);
    for (const b of bounded.results as { tsum: string; build: number; device: string; from_at: number; floor: number; cap: number }[]) {
      const k = `${b.tsum}|${b.build}|${b.device}`;
      bounds.set(k, [...(bounds.get(k) ?? []), b]);
    }
    reads += bounded.meta.rows_read;
    stored = new Map((had.results as unknown as Stored[]).map(s => [s.key, s]));
    for (const s of settings.results as { hash: string }[]) knownSettings.add(s.hash);
    for (const d of devices.results as { device_hash: string; first_seen: number; last_seen: number }[]) knownDevices.set(d.device_hash, d);
    reads += had.meta.rows_read + settings.meta.rows_read + devices.meta.rows_read;
    // The new rounds' gaps, against the batch's own rounds and the device's latest one here.
    gaps = roundGaps(rounds.filter(r => !stored.has(r.key)), new Map([...knownDevices].map(([h, d]) => [h, d.last_seen])));
  }

  // New rows and this contributor's changed ones are written; another
  // contributor's are theirs. Every device seen is recorded, so a player's
  // second install shows up under the first one's devices.
  const write: Round[] = [];
  const fresh = new Set<string>();
  const freshTsums: Record<string, string> = {};
  const changedDays = new Set<string>();
  const devices = new Map<string, { first: number; last: number; rounds: number }>();
  let unchanged = 0, duplicates = 0;
  for (const r of rounds) {
    const d = devices.get(r.device) ?? { first: r.playedAt, last: r.playedAt, rounds: 0 };
    d.first = Math.min(d.first, r.playedAt);
    d.last = Math.max(d.last, r.playedAt);
    devices.set(r.device, d);
    const s = stored.get(r.key);
    if (!s) {
      write.push(r);
      const day = keyDay(r.key);
      fresh.add(day);
      if (!(freshTsums[r.tsum] >= day)) freshTsums[r.tsum] = day;
      d.rounds++;
      // The sums below file a round as recorded. Where its account's Tsum Lists say otherwise (or give
      // it one level, which the evidence counts as trusted), its day's recompute files it by them.
      // A round they give the level it was recorded at, from a version that reads its level itself,
      // is trusted already: the sums have it as the recompute would, and its day is left alone.
      const b = bounds.get(`${r.tsum}|${r.build}|${r.device}`)?.filter(x => x.from_at <= r.playedAt).at(-1);
      if (b && r.skill >= 1 && ((b.cap > 0 && r.skill > b.cap) || r.skill < b.floor || (b.cap > 0 && b.floor === b.cap && !trustedVersion(r.version)))) changedDays.add(day);
    } else if (s.contributor !== c.id) {
      duplicates++;
    } else if (same(s, r)) {
      unchanged++;
    } else {
      // A changed round is not added on top of its old figures: its day is
      // recomputed in full. Its day is its start's, from the key, so a changed
      // end never moves it.
      write.push(r);
      changedDays.add(keyDay(r.key));
    }
  }
  const accepted = write.length;

  // The rows each statement writes, as D1 counts them (an indexed settings row is two).
  const newSettings = new Map(write.filter(r => !knownSettings.has(r.settingsHash)).map(r => [r.settingsHash, r.settings]));
  const deviceRows = [...devices].filter(([h, d]) => {
    const had = knownDevices.get(h);
    return !had || d.rounds > 0 || d.first < had.first_seen || d.last > had.last_seen;
  });
  const freshRows = write.filter(r => !stored.has(r.key));
  // The last 1 is the upload log's row.
  const est = accepted + 2 * newSettings.size + deviceRows.length + 1 + (freshRows.length ? 2 : 0) + changedDays.size + 1;

  const stmts: D1PreparedStatement[] = [];
  if (changedDays.size) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO dirty_days (day) SELECT value FROM json_each(?1)").bind(JSON.stringify([...changedDays])));
  }
  if (accepted) {
    if (newSettings.size) {
      stmts.push(db.prepare(`INSERT INTO settings (hash, json) SELECT s->>0, s->>1 FROM (SELECT value AS s FROM json_each(?1)) WHERE true
        ON CONFLICT (hash) DO NOTHING`).bind(JSON.stringify([...newSettings])));
    }
    const freshDays = JSON.stringify([...fresh].sort());
    stmts.push(
      db.prepare(UPSERT_ROUNDS).bind(JSON.stringify(write.map(r => row(r, gaps))), c.id, JSON.stringify([...new Set(write.map(r => r.settingsHash))])),
      db.prepare(RACED).bind(freshDays, accepted),
    );
    if (freshRows.length) {
      const sums = aggregate(freshRows, gaps);
      stmts.push(db.prepare(PENDING).bind(c.id, freshRows.length, freshDays, JSON.stringify(freshTsums),
        JSON.stringify(sums.cells), JSON.stringify(sums.bins), JSON.stringify(sums.cc), JSON.stringify(sums.units),
        JSON.stringify(freshRows.map(r => r.key)), now));
    }
  }
  if (deviceRows.length) {
    stmts.push(db.prepare(`INSERT INTO devices (device_hash, contributor, first_seen, last_seen, rounds)
        SELECT d->>0, ?2, d->>1, d->>2, d->>3 FROM (SELECT value AS d FROM json_each(?1)) WHERE true
        ON CONFLICT (device_hash, contributor) DO UPDATE SET first_seen = min(first_seen, excluded.first_seen),
          last_seen = max(last_seen, excluded.last_seen), rounds = rounds + excluded.rounds
        WHERE excluded.rounds > 0 OR excluded.first_seen < first_seen OR excluded.last_seen > last_seen`)
      .bind(JSON.stringify(deviceRows.map(([h, d]) => [h, d.first, d.last, d.rounds])), c.id));
  }
  stmts.push(db.prepare(`UPDATE contributors SET last_seen = ?2, rounds_total = rounds_total + ?3, dup_rounds = dup_rounds + ?4,
      day_rounds = CASE WHEN day = ?5 THEN day_rounds + ?6 ELSE ?6 END, day = ?5 WHERE id = ?1`)
    .bind(c.id, now, freshRows.length, duplicates, today, accepted));
  // What became of the upload, by the hour it came (uploadlog.ts). In this batch, so a refused upload logs nothing.
  const versions: Record<string, number> = {};
  for (const r of rounds) {
    const v = `${r.version}|${r.build === 1 ? "jp" : "global"}`;
    versions[v] = (versions[v] ?? 0) + 1;
  }
  const lags = freshRows.map(r => Math.max(0, now - r.startMs / 1000));
  stmts.push(db.prepare(LOG_UPLOAD).bind(...logParams(nowMs, c.id, {
    uploads: 1, keyless: sent.keyless ? 1 : 0, records: records.length, fresh: freshRows.length, changed: accepted - freshRows.length,
    unchanged, duplicates, retry: retry.length, rejected: rejected as Record<string, number>, versions,
    hosts: sent.host ? { [sent.host]: 1 } : {},
    lagN: lags.length, lagSum: lags.reduce((a, b) => a + b, 0), lagMax: lags.length ? Math.max(...lags) : null,
  })));

  // The quota counts accepted rows; it, the budget and the key's contributor
  // still being linked are checked inside the batch.
  const checks = [db.prepare(LINKED_CHECK).bind(c.id)];
  if (accepted) {
    checks.push(db.prepare(`INSERT INTO refusals (quota) SELECT 1 FROM contributors
      WHERE id = ?1 AND (CASE WHEN day = ?2 THEN day_rounds ELSE 0 END) + ?3 > ?4`).bind(c.id, today, accepted, lim.quota));
  }
  await spend(db, nowMs, { est, cap: lim.budget - lim.reserve, reads, checks }, stmts);
  return { accepted, unchanged, duplicates, rejected, retry, keeps: KEEPS, resend: c.resend, lists: LISTS };
}
