// The snapshot's query engine: the same answers as the server's /api/stats
// routes (internal/stats/queries.go and summary.go), computed in the browser
// from the monthly files. A change to those queries must be made here too;
// `go test ./internal/stats` compares the two on the same rounds.
//
// It has no browser APIs, so it runs in a Web Worker and under Node. A
// `loader` supplies the files: {json(name) -> Promise<object>}.

const MAX_PER_PAGE = 200;
// How many rounds make up a Tsum's recent form (tsum.go: FormRounds).
const FORM_ROUNDS = 50;

// ---- Reading the files ----

// What each boost item costs, by its bit (summary.go: itemBits).
const ITEM_COSTS = [[1, 500], [2, 1800], [4, 1000], [8, 500], [16, 500], [32, 1500], [64, 1200]];
/** What a round's items cost; null when it predates the items. */
export function itemCost(mask) {
  if (mask === null || mask === undefined || mask < 0) return null;
  return ITEM_COSTS.reduce((sum, [bit, cost]) => (mask & bit ? sum + cost : sum), 0);
}

/**
 * What the +Coin item's coin bonus adds on average, as a share of base coins
 * (summary.go: ExpectedBonus): a fixed figure, so expected coins carry none of
 * a round's bonus luck.
 */
export const EXPECTED_BONUS = 0.407;

/**
 * A round's expected net coins (summary.go: expSQL): its base coins, times
 * 1 + EXPECTED_BONUS with +Coin, less its items' cost; null without base
 * coins, a time over 0 or known items.
 */
export function expectedCoins(base, secs, mask) {
  const cost = itemCost(mask);
  if (base === null || base === undefined || secs === null || !(secs > 0) || cost === null) return null;
  return base * (mask & 1 ? 1 + EXPECTED_BONUS : 1) - cost;
}

/** The expected sums of a group's running figures (summary.go: Expected), null where SQL's SUM is. */
export const expectedOf = a => ({expCoins: a.expN ? a.expSum : null, expSeconds: a.expN ? a.expSecs : null, expRounds: a.expN, expSq: a.expN ? a.expSq : null});

// A manifest's file names, as GAP Companion's server allows them: anything else (a URL, a path) is
// refused, never fetched. In the Companion viewer the files may come from someone else's program.
const FILE = /^[a-z0-9][a-z0-9-]{0,80}\.json$/;
const fileName = name => {
  if (typeof name !== 'string' || !FILE.test(name)) throw new Error('bad file name');
  return name;
};

// More rounds than any month holds: a month file claiming more is refused before anything is
// sized by it.
const MAX_MONTH_ROUNDS = 2_000_000;

/** Turns a month file's columns into rows' worth of typed columns. */
// A month's columns, each one value per round: every one present must cover all n rounds.
const COLUMNS = ['at', 'tsum', 'build', 'skillType', 'scriptVersion', 'device', 'source', 'settings', 'duration', 'score',
  'baseCoins', 'finalCoins', 'medals', 'items', 'between', 'skillFix'];

function decodeMonth(m) {
  const fits = c => m[c] === undefined || (Array.isArray(m[c]) && m[c].length >= m.n);
  if (!m || typeof m !== 'object' || !Number.isInteger(m.n) || m.n < 0 || m.n > MAX_MONTH_ROUNDS || !Array.isArray(m.at)
    || !m.dict || typeof m.dict !== 'object' || !COLUMNS.every(fits)) {
    throw new Error('bad month file');
  }
  const at = new Float64Array(m.n);
  let t = 0;
  for (let i = 0; i < m.n; i++) { t += m.at[i]; at[i] = t; }
  // Coins less the items' cost (queries.go: Filter.Net).
  const net = coins => coins.map((c, i) => {
    const cost = itemCost(m.items[i]);
    return c === null || cost === null ? null : c - cost;
  });
  // Each round's settings object; a snapshot from before they were kept has none.
  const dict = {...m.dict, settings: (m.dict.settings ?? []).map(parseSettings)};
  // between: each round's time between rounds (summary.go: gapsSQL); a snapshot from before it has none.
  return {...m, dict, settings: m.settings ?? new Array(m.n).fill(null), between: m.between ?? null,
    at, netBaseCoins: net(m.baseCoins), netFinalCoins: net(m.finalCoins)};
}

/** A round's settings JSON as an object; anything but an object is none (tsum.go: settingsSQL). */
function parseSettings(s) {
  try {
    const o = JSON.parse(s);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

/** A setting's value as text (tsum.go: settingValueSQL); undefined for an object or array. */
function settingText(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (typeof v === 'string') return v;
  return undefined;
}

const two = n => String(n).padStart(2, '0');
/** Seconds since 1970 (UTC) → "YYYY-MM-DD HH:MM:SS", the server's played_at. */
export function sqlTime(sec) {
  const d = new Date(sec * 1000);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
}

const SQL_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
/** A sqlTime or ISO time → seconds since 1970, or null when it is neither. */
export function parseTime(s) {
  s = String(s ?? '').trim();
  const m = SQL_TIME.exec(s);
  if (m) return Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) / 1000;
  // ISO, with or without a zone; the server reads a bare one as UTC.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.test(s)) {
    const ms = Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(s) ? s : s + 'Z');
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
  }
  return null;
}

// ---- The filter (queries.go: Filter, ParseFilter) ----

function intCell(s) {
  if (s === '' || s === null || s === undefined) return null;
  s = String(s);
  if (/^[+-]?\d+$/.test(s)) return Number(s);
  const f = Number(s);
  return s.trim() !== '' && Number.isFinite(f) ? Math.trunc(f) : null;
}

/** How the skillType list names the rounds without a skill type (queries.go: NoSkillType). */
export const NO_SKILL_TYPE = '-';

/**
 * The script settings the filters and the global site's cells go by, under
 * their query parameters (queries.go: PlaySettings): how many chains a board
 * scan may take, the longest chain, and how bubbles are spent.
 */
export const PLAY_SETTINGS = [
  {param: 'scan', key: 'maxChainsPerScan', number: true},
  {param: 'chain', key: 'maxChain', number: true},
  {param: 'bubble', key: 'bubbleStrategy', number: false},
];
const PLAY_ID = /^[A-Za-z0-9_.-]{1,64}$/;
/** A round's skill level as text, a whole number 1–10, else '' (queries.go: skillLevelSQL; the global site's -1). */
export const skillLevelOf = settings => {
  const v = settings?.skillLevel;
  return Number.isInteger(v) && v >= 1 && v <= 10 ? String(v) : '';
};
/**
 * The skill level round i of month sh counts at (queries.go: Filter.skill):
 * the level the correction re-filed it under (the month's skillFix,
 * skillfix.go), unless the filter counts levels as recorded or it has none;
 * else its recorded level.
 */
export const levelOf = (sh, i, f) => {
  const fix = f.asRecorded || !sh.skillFix ? 0 : sh.skillFix[i];
  return fix ? String(fix) : skillLevelOf(sh.settings[i] === null ? null : sh.dict.settings[sh.settings[i]]);
};

/**
 * A play setting's value in a settings object, as text (queries.go:
 * playSettingSQL): a number setting's whole value 0–999, an id setting's
 * value of letters, digits, `_`, `.` and `-`, at most 64; anything else, or
 * none, is '' (not recorded). The global site keeps it per round the same way.
 */
export function playValue(settings, ps) {
  const v = settings?.[ps.key];
  if (ps.number) return Number.isInteger(v) && v >= 0 && v <= 999 ? String(v) : '';
  return typeof v === 'string' && PLAY_ID.test(v) ? v : '';
}

/** JACKPOT_TIMES (queries.go: JackpotTimes): final coins past this many times the base coins are a coin-bonus jackpot. */
export const JACKPOT_TIMES = 10;
/** Whether round i of month sh is a jackpot (queries.go: jackpotSQL); one without both figures is not. */
const isJackpot = (sh, i) => sh.finalCoins[i] !== null && sh.baseCoins[i] !== null && sh.finalCoins[i] > JACKPOT_TIMES * sh.baseCoins[i];

/** The +Coin item's coin-bonus multipliers, 1 for none (queries.go: BonusTimes). */
export const BONUS_TIMES = [1, 1.1, 1.3, 1.5, 2, 2.5, 3, 4, 5, 6, 11, 21, 51];
/**
 * The multiplier of a +Coin round with both coin figures (queries.go: bonusTier):
 * the ratio in whole hundredths (summary.go: bonusStats), then the nearest on a log scale.
 */
export function bonusTier(base, final) {
  const ratio = Math.max(Math.round(final * 100 / base), 1) / 100;
  return BONUS_TIMES.reduce((best, t) => (Math.abs(Math.log(ratio / t)) < Math.abs(Math.log(ratio / best)) ? t : best));
}

/** The query parameters as the server reads them. */

export function parseFilter(q) {
  const f = {tsums: [], devices: [], skillTypes: [], play: {}, build: '', from: null, to: null, finalCoins: false, medals: false, net: false};
  f.tsums = String(q.tsum ?? '').split(',').map(t => t.trim()).filter(Boolean);
  f.devices = String(q.device ?? '').split(',').map(d => d.trim()).filter(Boolean);
  // NO_SKILL_TYPE (queries.go: NoSkillType) is the rounds sent without one.
  f.skillTypes = String(q.skillType ?? '').split(',').map(s => s.trim()).filter(Boolean).map(s => (s === NO_SKILL_TYPE ? '' : s));
  // Each play setting's values, NO_SKILL_TYPE ('-') for not recorded (queries.go: Filter.Play).
  f.play = Object.fromEntries(PLAY_SETTINGS.map(ps => [ps.param,
    String(q[ps.param] ?? '').split(',').map(s => s.trim()).filter(Boolean).map(s => (s === NO_SKILL_TYPE ? '' : s))]));
  // Skill levels as text, '-' or -1 for the rounds that recorded none (queries.go: Filter.Skills).
  f.skills = String(q.skill ?? '').split(',').map(s => s.trim()).filter(Boolean).map(s => (s === NO_SKILL_TYPE || s === '-1' ? '' : s));
  // Skill levels as recorded, without the correction (queries.go: Filter.AsRecorded).
  f.asRecorded = q.levels === 'recorded';
  // The summary's per-Tsum rows per skill level, only when asked (queries.go: Filter.TsumLevels).
  f.tsumLevels = q.tsumLevels === '1';
  if (q.build === 'global' || q.build === 'jp') f.build = q.build;
  f.from = q.from ? parseTime(q.from) : null;
  f.to = q.to ? parseTime(q.to) : null;
  for (const k of ['minCoins', 'maxCoins', 'minScore', 'maxScore', 'minMedals', 'maxMedals']) f[k] = intCell(q[k]);
  f.complete = q.incomplete !== '1';
  f.finalCoins = q.coins === 'final';
  f.medals = q.coins === 'medals';
  f.net = q.net === '1';
  return f;
}

/** The coin range's column: base or final coins, net when asked, even in Medals mode. */
const rangeCol = f => (f.net ? (f.finalCoins ? 'netFinalCoins' : 'netBaseCoins') : f.finalCoins ? 'finalCoins' : 'baseCoins');
/** The primary stat's column: what the figures and the rate use. */
const coinCol = f => (f.medals ? 'medals' : rangeCol(f));
/** v is within [lo, hi]; a null bound is open, a null v is outside a set one. */
const within = (v, lo, hi) => (lo === null || (v !== null && v >= lo)) && (hi === null || (v !== null && v <= hi));

// ---- The histogram's buckets (the global engine uses these too) ----

/** The histogram's step: 1, 2 or 5 times a power of ten (summary.go: niceStep). */
function niceStep(raw) {
  if (raw <= 1) return 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}

/** The bucket width and the last bucket's start (summary.go: histBounds); null without coin figures. */
export function histBounds(totals) {
  if (totals.minCoins === null || totals.maxCoins === null) return null;
  const lo = totals.minCoins;
  let hi = totals.maxCoins;
  if (totals.q1Coins !== null && totals.q3Coins !== null) {
    hi = Math.min(hi, totals.q3Coins + Math.trunc((3 * (totals.q3Coins - totals.q1Coins)) / 2));
  }
  const width = niceStep((hi - lo) / 24);
  return {width, limit: (Math.floor(hi / width) + 1) * width};
}
/** v's bucket: its floored multiple of the width, with everything from the limit up in the last. */
export const bucketOf = (v, {width, limit}) => Math.min(Math.floor(v / width) * width, limit);

// ---- The engine ----

/**
 * /api/stats/tsum with its top level (tsum.go: DescribeTsum), for both
 * engines: describe(q) is the route without it, levelRounds(q) the Tsum's
 * rounds per skill level ('1'-'10') in q less its skill levels, the
 * coin-bonus jackpots left out in final coins. With `top` (the fewest rounds
 * a level needs), `top` says the highest level with that many; with no
 * level picked the figures are of it, and `every` is what describe gives of
 * every level that the page still shows (tsum.go: EveryLevel).
 */
export async function withTopLevel(q, describe, levelRounds) {
  const min = intCell(q.top);
  if (!(min > 0)) return {...(await describe(q)), top: null, every: null};
  const id = String(q.id ?? '').trim();
  const levels = [...await levelRounds(q)].map(([skill, rounds]) => ({skill, rounds})).sort((a, b) => Number(a.skill) - Number(b.skill));
  const top = {min, level: levels.filter(l => l.rounds >= min).at(-1)?.skill ?? '', levels};
  const picked = String(q.skill ?? '').split(',').some(s => s.trim());
  if (picked || !top.level) return {...(await describe({...q, top: ''})), top, every: null};
  const all = await describe({...q, skill: '', top: '', target: ''});
  const d = await describe({...q, skill: top.level, top: ''});
  return {...d, top, every: {
    skills: all.settings.filter(r => r.setting === 'skillLevel'),
    skillBins: all.skillBins,
    histogram: {width: all.summary.histogram.width, cap: all.summary.histogram.cap},
    refiled: all.summary.refiled,
    rounds: all.field.find(t => t.tsum === id)?.rounds ?? 0,
    fieldRounds: all.field.reduce((n, t) => n + t.rounds, 0),
  }};
}

export function createEngine(loader) {
  let manifest;
  const months = new Map(); // month → Promise<decoded month>

  // A load that failed is not kept: the next call tries it again.
  const keep = (p, drop) => {
    p.catch(drop);
    return p;
  };
  const getManifest = () => (manifest ??= keep(loader.json('manifest.json'), () => { manifest = undefined; }));
  const getMonth = async name => {
    const man = await getManifest();
    const entry = man.months.find(m => m.month === name);
    if (!entry) throw new Error(`${name}: not in the manifest`);
    if (!months.has(name)) months.set(name, keep(loader.json(fileName(entry.file)).then(decodeMonth), () => months.delete(name)));
    return months.get(name);
  };

  /** The months a filter's time range can touch. */
  async function monthsFor(f) {
    const man = await getManifest();
    const need = man.months.filter(m => {
      const first = parseTime(m.first), last = parseTime(m.last);
      return !(f.to !== null && first >= f.to) && !(f.from !== null && last < f.from);
    });
    return Promise.all(need.map(m => getMonth(m.month)));
  }

  /**
   * The rounds a filter keeps, as {sh, idx}: a month and the row numbers in it.
   * extra is what the summary adds on top (onlyMedals).
   */
  async function select(f, {onlyMedals = false} = {}) {
    const coinsCol = rangeCol(f);
    // Tsums that have earned medals (queries.go: medalTsumsSQL); an older snapshot has none.
    const medalSet = new Set((await getManifest()).medalTsums ?? []);
    const medalRange = f.minMedals !== null || f.maxMedals !== null;
    const tsumSet = f.tsums.length ? new Set(f.tsums) : null;
    const deviceSet = f.devices.length ? new Set(f.devices) : null;
    const skillTypeSet = f.skillTypes.length ? new Set(f.skillTypes) : null;
    const playSets = PLAY_SETTINGS.filter(ps => f.play[ps.param]?.length).map(ps => [ps, new Set(f.play[ps.param])]);
    const skillSet = f.skills?.length ? new Set(f.skills) : null;
    const out = [];
    for (const sh of await monthsFor(f)) {
      const deviceOk = deviceSet ? sh.dict.device.map(d => deviceSet.has(d)) : null;
      const tsumOk = tsumSet ? sh.dict.tsum.map(t => tsumSet.has(t)) : null;
      const buildOk = f.build ? sh.dict.build.map(b => b === f.build) : null;
      const skillTypeOk = skillTypeSet ? sh.dict.skillType.map(s => skillTypeSet.has(s)) : null;
      // Each play setting picked: whether each of the month's settings objects (and none, '') has a value it keeps.
      const playOk = playSets.map(([ps, set]) => [set.has(''), sh.dict.settings.map(o => set.has(playValue(o, ps)))]);
      const medalTsum = sh.dict.tsum.map(t => medalSet.has(t));
      const idx = [];
      const coins = sh[coinsCol];
      for (let i = 0; i < sh.n; i++) {
        const at = sh.at[i];
        if (f.from !== null && at < f.from) continue;
        if (f.to !== null && at >= f.to) continue;
        if (tsumOk && !tsumOk[sh.tsum[i]]) continue;
        if (deviceOk && !deviceOk[sh.device[i]]) continue;
        if (buildOk && !buildOk[sh.build[i]]) continue;
        if (skillTypeOk && !skillTypeOk[sh.skillType[i]]) continue;
        if (playOk.length && !playOk.every(([none, ok]) => (sh.settings[i] === null ? none : ok[sh.settings[i]]))) continue;
        if (skillSet && !skillSet.has(levelOf(sh, i, f))) continue;
        // Complete (queries.go: completeSQL): a Tsum and every figure read; medals only for a medal Tsum.
        if (f.complete && (sh.dict.tsum[sh.tsum[i]] === '' || sh.score[i] === null || sh.baseCoins[i] === null
          || sh.finalCoins[i] === null || sh.duration[i] === null || (sh.medals[i] === null && medalTsum[sh.tsum[i]]))) continue;
        if (!within(coins[i], f.minCoins, f.maxCoins)) continue;
        if (!within(sh.score[i], f.minScore, f.maxScore)) continue;
        if (medalRange && medalTsum[sh.tsum[i]] && !within(sh.medals[i], f.minMedals, f.maxMedals)) continue;
        // Medal figures (queries.go: medalRoundsSQL): a medal Tsum's rounds with medals read, 0s included.
        if ((f.medals || onlyMedals) && !(sh.medals[i] !== null && medalTsum[sh.tsum[i]])) continue;
        if (f.noJackpots && isJackpot(sh, i)) continue;
        idx.push(i);
      }
      if (idx.length) out.push({sh, idx});
    }
    return out;
  }

  const each = (sel, fn) => { for (const {sh, idx} of sel) for (const i of idx) fn(sh, i); };
  const count = sel => sel.reduce((n, {idx}) => n + idx.length, 0);

  // ---- Aggregates (SQL's AVG, SUM, MIN, MAX skip nulls and are null over none) ----

  /** Running figures of one group, for one coin column. */
  const acc = () => ({
    rounds: 0, n: 0, sum: 0, sumSq: 0, min: null, max: null,
    scoreN: 0, scoreSum: 0, scoreMin: null, scoreMax: null,
    baseN: 0, baseSum: 0, finalN: 0, finalSum: 0,
    secsN: 0, secsSum: 0, rateCoins: 0, rateSecs: 0, rateN: 0,
    medalsN: 0, medalsSum: 0, earned: 0, first: null, last: null,
    expN: 0, expSum: 0, expSecs: 0, expSq: 0, betSecs: 0, betKnown: true, rateBet: 0,
  });

  function add(a, sh, i, c) {
    a.rounds++;
    const v = sh[c][i];
    if (v !== null) {
      a.n++; a.sum += v; a.sumSq += v * v;
      if (a.min === null || v < a.min) a.min = v;
      if (a.max === null || v > a.max) a.max = v;
    }
    const s = sh.score[i];
    if (s !== null) {
      a.scoreN++; a.scoreSum += s;
      if (a.scoreMin === null || s < a.scoreMin) a.scoreMin = s;
      if (a.scoreMax === null || s > a.scoreMax) a.scoreMax = s;
    }
    const b = sh.baseCoins[i];
    if (b !== null) { a.baseN++; a.baseSum += b; }
    const fc = sh.finalCoins[i];
    if (fc !== null) { a.finalN++; a.finalSum += fc; }
    const d = sh.duration[i];
    if (d !== null) { a.secsN++; a.secsSum += d; }
    // Rate: coins and seconds over the rounds that have both.
    if (v !== null && d !== null && d > 0) {
      a.rateN++; a.rateCoins += v; a.rateSecs += d;
      if (sh.between) a.rateBet += sh.between[i];
      else a.betKnown = false;
    }
    const e = expectedCoins(b, d, sh.items[i]);
    if (e !== null) {
      a.expN++; a.expSum += e; a.expSecs += d; a.expSq += e * e;
      if (sh.between) a.betSecs += sh.between[i];
      else a.betKnown = false;
    }
    const m = sh.medals[i];
    if (m !== null) { a.medalsN++; a.medalsSum += m; if (m > 0) a.earned++; }
    const at = sh.at[i];
    if (a.first === null || at < a.first) a.first = at;
    if (a.last === null || at > a.last) a.last = at;
  }

  const avg = (sum, n) => (n ? sum / n : null);
  /** The time between rounds of the rounds with expected coins (summary.go: Between); null without, or in an older snapshot. */
  const betweenOf = a => (a.expN && a.betKnown ? a.betSecs : null);
  /** The rate's seconds and its rounds' time between rounds (summary.go: Between); the latter null in an older snapshot. */
  const rateGapsOf = a => ({rateSeconds: a.rateN ? a.rateSecs : null, rateBetweenSeconds: a.rateN && a.betKnown ? a.rateBet : null});
  const rate = a => (a.rateN ? a.rateCoins / a.rateSecs : null);
  /** Population variance of the coins, as the server computes it. */
  const variance = a => (a.n ? a.sumSq / a.n - (a.sum / a.n) ** 2 : null);
  const std = v => (v === null ? null : Math.sqrt(Math.max(0, v)));

  const totalsOf = a => ({
    rounds: a.rounds, avgScore: avg(a.scoreSum, a.scoreN), maxScore: a.scoreMax,
    avgCoins: avg(a.sum, a.n), minCoins: a.min, maxCoins: a.max,
    avgBaseCoins: avg(a.baseSum, a.baseN), avgFinalCoins: avg(a.finalSum, a.finalN),
    coinRounds: a.n, totalCoins: a.n ? a.sum : null,
    totalSeconds: a.secsN ? a.secsSum : null, avgSeconds: avg(a.secsSum, a.secsN),
    coinsPerSec: rate(a), totalMedals: a.medalsN ? a.medalsSum : null, earnedRounds: a.earned,
    first: a.first === null ? null : sqlTime(a.first), last: a.last === null ? null : sqlTime(a.last),
    ...expectedOf(a), expBetweenSeconds: betweenOf(a), ...rateGapsOf(a),
  });

  const tsumOf = (tsum, a) => ({
    tsum, rounds: a.rounds, avgScore: avg(a.scoreSum, a.scoreN), maxScore: a.scoreMax,
    avgCoins: avg(a.sum, a.n), minCoins: a.min, maxCoins: a.max,
    avgBaseCoins: avg(a.baseSum, a.baseN), avgFinalCoins: avg(a.finalSum, a.finalN),
    coins: a.n ? a.sum : null, totalSeconds: a.secsN ? a.secsSum : null, avgSeconds: avg(a.secsSum, a.secsN),
    coinsPerSec: rate(a), earnedRounds: a.earned, ...expectedOf(a), expBetweenSeconds: betweenOf(a), ...rateGapsOf(a),
  });

  /**
   * Quartiles and the 90th percentile of column c per group: the lower nearest
   * rank, so each is a real round (summary.go: coinSpreads).
   */
  function spreads(sel, c, groupOf) {
    const groups = new Map();
    each(sel, (sh, i) => {
      const v = sh[c][i];
      if (v === null) return;
      const g = groupOf(sh, i);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(v);
    });
    const out = new Map();
    for (const [g, values] of groups) {
      values.sort((a, b) => a - b);
      const n = values.length;
      const at = (num, den) => values[Math.floor(((n - 1) * num) / den)];
      out.set(g, {q1Coins: at(1, 4), medianCoins: at(1, 2), q3Coins: at(3, 4), p90Coins: at(9, 10)});
    }
    return out;
  }

  const noSpread = {stdCoins: null, q1Coins: null, medianCoins: null, q3Coins: null, p90Coins: null};
  const noRobust = {expRateQ1: null, expRateMedian: null, expRateQ3: null, expTopShare: null};

  /**
   * The typical round's pace per group (summary.go: robustRates): the lower
   * nearest-rank quartiles of each round's expected coins a second, and the
   * longest round's share of the group's seconds.
   */
  function robustRates(sel, groupOf) {
    const groups = new Map();
    each(sel, (sh, i) => {
      const d = sh.duration[i], e = expectedCoins(sh.baseCoins[i], d, sh.items[i]);
      if (e === null) return;
      const g = groupOf(sh, i);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push([e / d, d]);
    });
    const out = new Map();
    for (const [g, rs] of groups) {
      rs.sort((a, b) => a[0] - b[0]);
      const n = rs.length, at = (num, den) => rs[Math.floor(((n - 1) * num) / den)][0];
      const secs = rs.reduce((t, [, d]) => t + d, 0), top = rs.reduce((m, [, d]) => Math.max(m, d), 0);
      out.set(g, {expRateQ1: at(1, 4), expRateMedian: at(1, 2), expRateQ3: at(3, 4), expTopShare: top / secs});
    }
    return out;
  }

  /**
   * The KPI totals and per-Tsum figures, with spreads, of column c, and the
   * same per Tsum and skill level, levelOf(sh, i), when levelOf is given (summary.go: statSet).
   */
  // extras: the typical round's pace and the time between rounds of expected coins, which the medal set leaves out (summary.go: statSet).
  function statSet(sel, c, levelOf, extras = true) {
    const total = acc();
    const tsumOfRow = (sh, i) => sh.dict.tsum[sh.tsum[i]];
    // A level's group: its Tsum and level (summary.go: levelKey).
    const levelKey = (sh, i) => `${tsumOfRow(sh, i)}\u001f${levelOf(sh, i)}`;
    const byTsum = new Map(), byLevel = new Map();
    each(sel, (sh, i) => {
      add(total, sh, i, c);
      const t = tsumOfRow(sh, i);
      if (!byTsum.has(t)) byTsum.set(t, acc());
      add(byTsum.get(t), sh, i, c);
      if (!levelOf) return;
      const l = levelKey(sh, i);
      if (!byLevel.has(l)) byLevel.set(l, {tsum: t, skill: levelOf(sh, i), a: acc()});
      add(byLevel.get(l).a, sh, i, c);
    });
    const all = spreads(sel, c, () => '');

    const totals = totalsOf(total);
    totals.stdCoins = std(variance(total));
    Object.assign(totals, all.get('') ?? {q1Coins: null, medianCoins: null, q3Coins: null, p90Coins: null});
    if (!extras) totals.expBetweenSeconds = null;

    /** The rows of groups (key → [tsum, acc, extra fields]) with their spreads and pace, by groupOf (summary.go: groupExtras). */
    const rowsOf = (groups, groupOf) => {
      const spread = spreads(sel, c, groupOf);
      const robust = extras ? robustRates(sel, groupOf) : new Map();
      return [...groups].map(([g, [t, a, extra]]) => {
        const row = {...extra, ...tsumOf(t, a)};
        row.stdCoins = std(variance(a));
        Object.assign(row, spread.get(g) ?? {q1Coins: null, medianCoins: null, q3Coins: null, p90Coins: null}, robust.get(g) ?? noRobust);
        if (!extras) row.expBetweenSeconds = null;
        return row;
      }).sort((a, b) => b.rounds - a.rounds);
    };
    const tsums = rowsOf(new Map([...byTsum].map(([t, a]) => [t, [t, a, {}]])), tsumOfRow);
    const tsumLevels = !levelOf ? [] : rowsOf(new Map([...byLevel].map(([k, l]) => [k, [l.tsum, l.a, {skill: l.skill}]])), levelKey);
    return {totals, tsums, tsumLevels};
  }

  // ---- Boost items ----

  const itemsOf = (sh, i) => (sh.items[i] === null ? -1 : sh.items[i]);

  function histogram(sel, c, totals) {
    const h = {width: 0, cap: null, bins: []};
    const bounds = histBounds(totals);
    if (!bounds) return h;
    h.width = bounds.width;
    const limit = bounds.limit;
    if (totals.maxCoins >= limit) h.cap = limit;
    const bins = new Map();
    each(sel, (sh, i) => {
      const v = sh[c][i];
      if (v === null) return;
      const bucket = bucketOf(v, bounds);
      const key = bucket + '\u0000' + sh.dict.tsum[sh.tsum[i]];
      const bin = bins.get(key);
      if (bin) bin.rounds++;
      else bins.set(key, {from: bucket, tsum: sh.dict.tsum[sh.tsum[i]], rounds: 1});
    });
    h.bins = [...bins.values()].sort((a, b) => a.from - b.from);
    return h;
  }

  /**
   * The +Coin rounds of sel per groupOf(sh, i) and multiplier, by group then
   * multiplier (summary.go: bonusStats), each {key, times, rounds, base, extra}.
   */
  function bonusStats(sel, groupOf) {
    const by = new Map();
    each(sel, (sh, i) => {
      const items = itemsOf(sh, i), base = sh.baseCoins[i], final = sh.finalCoins[i];
      if (items < 0 || !(items & 1) || !(base > 0) || !(final > 0)) return;
      const key = groupOf(sh, i), times = bonusTier(base, final);
      const k = key + '\u0000' + times;
      const b = by.get(k) ?? {key, times, rounds: 0, base: 0, extra: 0};
      b.rounds++;
      b.base += base;
      b.extra += final - base;
      by.set(k, b);
    });
    return [...by.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.times - b.times));
  }

  /** The summary's bonus (summary.go: coinBonus): per Tsum and day in the filter, and over every complete round. */
  async function coinBonus(sel, dayOf) {
    const strip = ({key, ...b}) => b;
    return {
      tsums: bonusStats(sel, (sh, i) => sh.dict.tsum[sh.tsum[i]]).map(({key, ...b}) => ({tsum: key, ...b})),
      daily: bonusStats(sel, (sh, i) => dayOf(sh.at[i])).map(({key, ...b}) => ({day: key, ...b})),
      all: bonusStats(await select(parseFilter({})), () => '').map(strip),
    };
  }

  /** Column c per day (dayOf a round's time) and Tsum (summary.go: dayTsums). */
  function dayTsums(sel, c, dayOf) {
    const by = new Map();
    each(sel, (sh, i) => {
      const day = dayOf(sh.at[i]), tsum = sh.dict.tsum[sh.tsum[i]];
      const key = day + '\u0000' + tsum;
      if (!by.has(key)) by.set(key, {a: acc(), day, tsum});
      add(by.get(key).a, sh, i, c);
    });
    return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).map(({a, day, tsum}) => ({
      day, tsum, rounds: a.rounds, coins: a.n ? a.sum : null, avgCoins: avg(a.sum, a.n), coinsPerSec: rate(a), ...expectedOf(a),
    }));
  }

  // ---- The routes ----

  /** /api/stats/summary (summary.go: Summarize). tz is the viewer's minutes east of UTC. */
  async function summary(q, {noJackpots = false} = {}) {
    const f = {...parseFilter(q), noJackpots};
    const shift = (Number(q.tz) || 0) * 60;
    const c = f.medals ? 'medals' : coinCol(f);
    const sel = await select(f);

    const dayOf = at => sqlTime(at + shift).slice(0, 10);
    const levelOfRow = f.tsumLevels ? (sh, i) => levelOf(sh, i, f) : null;
    const main = statSet(sel, c, levelOfRow);
    const dailyTsums = dayTsums(sel, c, dayOf);
    // With medals as the primary stat the two sets are the same rounds and column.
    const medalSel = f.medals ? null : await select(f, {onlyMedals: true});
    const medals = f.medals ? {...main, dailyTsums} : {...statSet(medalSel, 'medals', levelOfRow, false), dailyTsums: dayTsums(medalSel, 'medals', dayOf)};

    const daily = new Map(), mix = new Map(), chains = new Map();
    const [SCAN, CHAIN] = PLAY_SETTINGS;
    each(sel, (sh, i) => {
      const day = dayOf(sh.at[i]);
      const tsum = sh.dict.tsum[sh.tsum[i]];
      if (!daily.has(day)) daily.set(day, {a: acc(), day});
      add(daily.get(day).a, sh, i, c);
      const build = sh.dict.build[sh.build[i]];
      const items = itemsOf(sh, i);
      const o = sh.settings[i] === null ? null : sh.dict.settings[sh.settings[i]];
      const skill = levelOf(sh, i, f);
      const mk = `${build}\u0000${tsum}\u0000${skill}\u0000${items}`;
      if (!mix.has(mk)) mix.set(mk, {build, tsum, skill, items, a: acc()});
      add(mix.get(mk).a, sh, i, c);
      const scan = playValue(o, SCAN), chain = playValue(o, CHAIN);
      const ck = `${build}\u0000${tsum}\u0000${skill}\u0000${scan}\u0000${chain}`;
      if (!chains.has(ck)) chains.set(ck, {build, tsum, skill, scan, chain, a: acc()});
      add(chains.get(ck).a, sh, i, c);
    });

    const byKey = (a, b, k) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);
    return {
      totals: main.totals,
      daily: [...daily.values()].sort((a, b) => byKey(a, b, 'day')).map(({a, day}) => ({
        day, rounds: a.rounds, avgScore: avg(a.scoreSum, a.scoreN), minScore: a.scoreMin, maxScore: a.scoreMax,
        coins: a.n ? a.sum : null, avgCoins: avg(a.sum, a.n), minCoins: a.min, maxCoins: a.max, coinsPerSec: rate(a), ...expectedOf(a),
      })),
      tsums: main.tsums,
      tsumLevels: main.tsumLevels,
      dailyTsums,
      mix: [...mix.values()].sort((a, b) => b.a.rounds - a.a.rounds).map(({a, build, tsum, skill, items}) => ({
        build, tsum, skill, items, rounds: a.rounds, coins: a.n ? a.sum : null, coinRounds: a.n,
        rateCoins: a.rateN ? a.rateCoins : null, rateSeconds: a.rateN ? a.rateSecs : null, ...expectedOf(a),
      })),
      chains: [...chains.values()].sort((a, b) => b.a.rounds - a.a.rounds).map(({a, build, tsum, skill, scan, chain}) => ({
        build, tsum, skill, scan, chain, rounds: a.rounds, coins: a.n ? a.sum : null, coinRounds: a.n,
        rateCoins: a.rateN ? a.rateCoins : null, rateSeconds: a.rateN ? a.rateSecs : null, ...expectedOf(a),
      })),
      histogram: histogram(sel, c, main.totals),
      bonus: await coinBonus(sel, dayOf),
      medals,
      refiled: refiledOf(sel),
      // The rounds the rest of the filter keeps that an unread figure left out (summary.go: Summary.Incomplete).
      incompleteRounds: f.complete ? count(await select({...f, complete: false})) - count(sel) : 0,
    };
  }

  /** The rounds counted at another skill level than recorded, per Tsum and pair of levels (skillfix.go: refiledStats). */
  function refiledOf(sel) {
    const by = new Map();
    each(sel, (sh, i) => {
      if (!sh.skillFix?.[i]) return;
      const tsum = sh.dict.tsum[sh.tsum[i]], from = skillLevelOf(sh.dict.settings[sh.settings[i]]), to = String(sh.skillFix[i]);
      const key = `${tsum}\u0000${from}\u0000${to}`;
      if (by.has(key)) by.get(key).rounds++;
      else by.set(key, {tsum, from, to, rounds: 1});
    });
    const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
    return [...by.values()].sort((x, y) => cmp(x.tsum, y.tsum) || cmp(x.from, y.from) || cmp(x.to, y.to));
  }

  /** The Tsum's rounds per skill level in q less its levels (tsum.go: topLevelOf). */
  async function levelRounds(q) {
    const parsed = parseFilter({...q, tsum: String(q.id ?? '').trim(), skill: ''});
    const f = {...parsed, noJackpots: parsed.finalCoins && !parsed.medals};
    const by = new Map();
    each(await select(f), (sh, i) => {
      const l = levelOf(sh, i, f);
      if (l) by.set(l, (by.get(l) ?? 0) + 1);
    });
    return by;
  }

  /** /api/stats/tsum: one Tsum's page (tsum.go: DescribeTsum), with its top level (withTopLevel). */
  const tsum = q => withTopLevel(q, describeTsum, levelRounds);

  /** /api/stats/tsum without its top level (tsum.go: describeTsum). */
  async function describeTsum(q) {
    const id = String(q.id ?? '').trim();
    if (!id) throw new Error('tsum: id is required');
    // In final coins the coin-bonus jackpots are left out (tsum.go: DescribeTsum), the rank's other Tsums' too.
    const parsed = parseFilter({...q, tsum: id});
    const noJackpots = parsed.finalCoins && !parsed.medals;
    const f = {...parsed, noJackpots};
    const c = coinCol(f);
    const settings = new Map(), chains = new Map(), combos = new Map(), skillTypes = new Map(), versions = new Map(), devices = new Map(), field = new Map(), form = new Map();
    const into = (map, key, sh, i, extra) => {
      if (!map.has(key)) map.set(key, {a: acc(), ...extra});
      add(map.get(key).a, sh, i, c);
    };
    const sel = await select(f);
    // Rounds are in time order, so the position stands for the server's round_id tie-break.
    const total = sel.reduce((n, {idx}) => n + idx.length, 0);
    let pos = 0;
    each(sel, (sh, i) => {
      const back = total - pos++; // 1 for the newest round
      if (back <= 2 * FORM_ROUNDS) into(form, back <= FORM_ROUNDS ? 'recent' : 'before', sh, i, {key: back <= FORM_ROUNDS ? 'recent' : 'before'});
      const s = sh.settings[i] === null ? {} : sh.dict.settings[sh.settings[i]];
      // A re-filed round's skillLevel is the level it counts at (tsum.go: Filter.settingValue).
      const fixed = f.asRecorded ? 0 : sh.skillFix?.[i];
      for (const [setting, v] of Object.entries(s)) {
        const key = fixed && setting === 'skillLevel' ? String(fixed) : settingText(v);
        if (key !== undefined) into(settings, `${setting}\u0000${key}`, sh, i, {setting, key});
      }
      const scan = playValue(s, PLAY_SETTINGS[0]), chain = playValue(s, PLAY_SETTINGS[1]);
      into(chains, `${scan},${chain}`, sh, i, {key: `${scan},${chain}`, scan, chain});
      const skillType = sh.dict.skillType[sh.skillType[i]];
      into(skillTypes, skillType, sh, i, {key: skillType});
      // Every setting a player picks, together (tsum.go: ComboStat).
      const skill = levelOf(sh, i, f), items = itemsOf(sh, i), bubble = playValue(s, PLAY_SETTINGS[2]);
      const ck = `${skill},${items},${scan},${chain},${bubble},${skillType}`;
      into(combos, ck, sh, i, {key: ck, skill, items, scan, chain, bubble, skillType});
      const version = sh.dict.scriptVersion[sh.scriptVersion[i]];
      into(versions, version, sh, i, {key: version});
      const device = sh.dict.device[sh.device[i]];
      into(devices, device, sh, i, {key: device});
    });
    each(await select({...f, tsums: []}), (sh, i) => {
      const t = sh.dict.tsum[sh.tsum[i]];
      into(field, t, sh, i, {tsum: t});
    });

    // What boxes are paid with: final coins (net when asked) and medals, a missing medal figure as 0.
    const ef = {...f, tsums: [], medals: false, finalCoins: true, noJackpots: false};
    const ec = rangeCol(ef);
    const earn = {coins: 0, coinSecs: 0, medals: 0, medalSecs: 0};
    each(await select(ef), (sh, i) => {
      const d = sh.duration[i];
      if (d === null || !(d > 0)) return;
      if (sh[ec][i] !== null) { earn.coins += sh[ec][i]; earn.coinSecs += d; }
      earn.medals += sh.medals[i] ?? 0;
      earn.medalSecs += d;
    });

    // One Tsum's page never shows its summary per skill level (tsum.go: DescribeTsum).
    const summed = await summary({...q, tsum: id, tsumLevels: ''}, {noJackpots});

    // Rounds under the target, of those with the primary stat.
    const goal = intCell(q.target);
    let target = null;
    if (goal !== null) {
      target = {target: goal, rounds: 0, under: 0};
      each(sel, (sh, i) => {
        const v = sh[c][i];
        if (v === null) return;
        target.rounds++;
        if (v < goal) target.under++;
      });
    }

    // The histogram's buckets split by skill level (tsum.go: SkillBins).
    const skillBins = new Map();
    const bounds = histBounds(summed.totals);
    if (bounds) {
      each(sel, (sh, i) => {
        const v = sh[c][i];
        const s = sh.settings[i] === null ? {} : sh.dict.settings[sh.settings[i]];
        if (v === null || !Object.hasOwn(s, 'skillLevel')) return;
        const skill = !f.asRecorded && sh.skillFix?.[i] ? String(sh.skillFix[i]) : settingText(s.skillLevel);
        if (skill === undefined) return;
        const from = bucketOf(v, bounds);
        const key = `${skill}\u0000${from}`;
        if (skillBins.has(key)) skillBins.get(key).rounds++;
        else skillBins.set(key, {skill, from, rounds: 1});
      });
    }

    // The jackpots left out, and where they still count: the highest coins and the items (tsum.go: withJackpots).
    let jackpots = null;
    if (noJackpots) {
      jackpots = {rounds: 0, coins: null};
      each(await select({...f, noJackpots: false}), (sh, i) => {
        if (!isJackpot(sh, i)) return;
        jackpots.rounds++;
        if (sh[c][i] !== null) jackpots.coins = (jackpots.coins ?? 0) + sh[c][i];
      });
      if (jackpots.rounds) {
        const whole = await summary({...q, tsum: id, tsumLevels: ''});
        summed.totals.maxCoins = whole.totals.maxCoins;
        for (const t of summed.tsums) t.maxCoins = whole.totals.maxCoins;
        summed.mix = whole.mix;
      }
    }

    const group = ({a, key}) => ({
      key, rounds: a.rounds, avgCoins: avg(a.sum, a.n), maxCoins: a.max, coinsPerSec: rate(a),
      avgScore: avg(a.scoreSum, a.scoreN), first: sqlTime(a.first), last: sqlTime(a.last), ...expectedOf(a),
    });
    const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
    return {
      summary: summed,
      settings: [...settings.values()].sort((x, y) => cmp(x.setting, y.setting) || cmp(x.key, y.key))
        .map(g => ({setting: g.setting, ...group(g)})),
      chains: [...chains.values()].map(g => ({scan: g.scan, chain: g.chain, ...group(g)}))
        .sort((x, y) => y.rounds - x.rounds || cmp(x.scan, y.scan) || cmp(x.chain, y.chain)),
      combos: [...combos.values()].map(g => ({skill: g.skill, items: g.items, scan: g.scan, chain: g.chain, bubble: g.bubble, skillType: g.skillType, ...group(g)}))
        .sort((x, y) => y.rounds - x.rounds || cmp(x.key, y.key)),
      skillTypes: [...skillTypes.values()].map(group).sort((x, y) => y.rounds - x.rounds || cmp(x.key, y.key)),
      versions: [...versions.values()].map(group).sort((x, y) => cmp(y.last, x.last) || cmp(x.key, y.key)),
      devices: [...devices.values()].map(group).sort((x, y) => y.rounds - x.rounds || cmp(x.key, y.key)),
      field: [...field.values()].sort((x, y) => cmp(x.tsum, y.tsum)).map(({a, tsum: t}) => ({
        tsum: t, rounds: a.rounds, rateCoins: a.rateN ? a.rateCoins : null, rateSeconds: a.rateN ? a.rateSecs : null, coinsPerSec: rate(a), ...expectedOf(a),
      })),
      form: [...form.values()].map(group).sort((x, y) => cmp(y.key, x.key)),
      skillBins: [...skillBins.values()].sort((x, y) => cmp(x.skill, y.skill) || x.from - y.from),
      earn: {coinsPerSec: earn.coinSecs ? earn.coins / earn.coinSecs : null, medalsPerSec: earn.medalSecs ? earn.medals / earn.medalSecs : null},
      target,
      jackpots,
    };
  }

  /**
   * /api/stats/health (health.go: DescribeHealth): each script version's and
   * device's rounds and unread figures, every round the rest of the filter
   * keeps; and each version's expected coins per Tsum × skill level × items,
   * over the complete ones.
   */
  async function health(q) {
    const f = parseFilter(q);
    const medalSet = new Set((await getManifest()).medalTsums ?? []);
    const reads = {versions: new Map(), devices: new Map()};
    each(await select({...f, complete: false}), (sh, i) => {
      const tsum = sh.dict.tsum[sh.tsum[i]], at = sh.at[i];
      const miss = {noTsum: tsum === '', score: sh.score[i] === null, base: sh.baseCoins[i] === null, final: sh.finalCoins[i] === null,
        secs: sh.duration[i] === null, medals: sh.medals[i] === null && medalSet.has(tsum)};
      for (const [map, key] of [[reads.versions, sh.dict.scriptVersion[sh.scriptVersion[i]]], [reads.devices, sh.dict.device[sh.device[i]]]]) {
        const r = map.get(key) ?? {key, rounds: 0, unread: 0, noTsum: 0, score: 0, base: 0, final: 0, secs: 0, medals: 0, first: at, last: at};
        r.rounds++;
        if (Object.values(miss).some(Boolean)) r.unread++;
        for (const k of Object.keys(miss)) if (miss[k]) r[k]++;
        r.first = Math.min(r.first, at);
        r.last = Math.max(r.last, at);
        map.set(key, r);
      }
    });
    const out = map => [...map.values()].map(r => ({...r, first: sqlTime(r.first), last: sqlTime(r.last)}));
    const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
    const cells = new Map();
    each(await select(f), (sh, i) => {
      const o = sh.settings[i] === null ? null : sh.dict.settings[sh.settings[i]];
      const c = {version: sh.dict.scriptVersion[sh.scriptVersion[i]], tsum: sh.dict.tsum[sh.tsum[i]], skill: levelOf(sh, i, f), items: itemsOf(sh, i)};
      const key = `${c.version}\u0000${c.tsum}\u0000${c.skill}\u0000${c.items}`;
      if (!cells.has(key)) cells.set(key, {...c, a: acc()});
      add(cells.get(key).a, sh, i, 'baseCoins');
    });
    return {
      versions: out(reads.versions).sort((x, y) => cmp(x.first, y.first) || cmp(x.key, y.key)),
      devices: out(reads.devices).sort((x, y) => y.rounds - x.rounds || cmp(x.key, y.key)),
      cells: [...cells.values()].map(({a, ...c}) => ({...c, ...expectedOf(a)}))
        .sort((x, y) => cmp(x.version, y.version) || cmp(x.tsum, y.tsum) || cmp(x.skill, y.skill) || x.items - y.items),
    };
  }

  // Sortable columns by the page's names (queries.go: sortColumns).
  const SORTS = {
    playedAt: (sh, i) => sh.at[i], tsum: (sh, i) => sh.dict.tsum[sh.tsum[i]], score: (sh, i) => sh.score[i],
    baseCoins: (sh, i) => sh.baseCoins[i], finalCoins: (sh, i) => sh.finalCoins[i], medals: (sh, i) => sh.medals[i],
    durationSeconds: (sh, i) => sh.duration[i], device: (sh, i) => sh.dict.device[sh.device[i]],
    medalsPerSec: (sh, i) => perSec(sh.medals[i], sh.duration[i]),
  };
  const perSec = (v, d) => (v === null || d === null || d === 0 ? null : v / d);

  const rowOf = (sh, i) => ({
    id: `${sh.month}:${i}`, playedAt: sqlTime(sh.at[i]), tsum: sh.dict.tsum[sh.tsum[i]], build: sh.dict.build[sh.build[i]],
    skillType: sh.dict.skillType[sh.skillType[i]], scriptVersion: sh.dict.scriptVersion[sh.scriptVersion[i]],
    durationSeconds: sh.duration[i], score: sh.score[i], baseCoins: sh.baseCoins[i], finalCoins: sh.finalCoins[i],
    medals: sh.medals[i], device: sh.dict.device[sh.device[i]], source: sh.dict.source[sh.source[i]], items: sh.items[i],
    // The recorded skill level and the one it counts at (store.go: Round.SkillLevel, SkillEff).
    skillLevel: levelOf(sh, i, {asRecorded: true}), skillEffective: levelOf(sh, i, {}),
  });

  /** /api/stats/rounds: one page of the table (queries.go: RoundsPage). */
  async function rounds(q) {
    const f = parseFilter(q);
    const sort = String(q.sort ?? '');
    const desc0 = sort.startsWith('-');
    const name = desc0 ? sort.slice(1) : sort;
    let key = SORTS[name];
    let desc = desc0;
    if (name === 'coinsPerSec') { const c = coinCol(f); key = (sh, i) => perSec(sh[c][i], sh.duration[i]); }
    if (!key) { key = SORTS.playedAt; desc = true; }
    const sortsByTime = key === SORTS.playedAt;

    let perPage = Number(q.perPage);
    if (!(perPage >= 1 && perPage <= MAX_PER_PAGE)) perPage = 50;
    const page = Math.max(1, Math.trunc(Number(q.page)) || 1);

    // Months are in time order and so are their rows, so the position in this
    // list stands for the server's tie-break on round_id.
    const refs = [];
    for (const {sh, idx} of await select(f)) for (const i of idx) refs.push([sh, i]);
    const dir = desc ? -1 : 1;
    const keyed = refs.map((r, pos) => ({r, pos, k: key(r[0], r[1])}));
    keyed.sort((a, b) => {
      // Unread figures sort last either way, except the time, which is never unread.
      if (!sortsByTime && (a.k === null) !== (b.k === null)) return a.k === null ? 1 : -1;
      if (a.k !== b.k && !(a.k === null && b.k === null)) return (a.k < b.k ? -1 : 1) * dir;
      return (a.pos - b.pos) * dir;
    });
    const items = keyed.slice((page - 1) * perPage, page * perPage).map(({r}) => rowOf(r[0], r[1]));
    return {items, page};
  }

  async function tsums() {
    return (await getManifest()).tsums;
  }

  async function roundDevices() {
    return (await getManifest()).devices ?? [];
  }

  /** queries.go: PlayedSkillTypes; an older snapshot lists none. */
  async function skillTypes() {
    return (await getManifest()).skillTypes ?? [];
  }

  /** queries.go: PlayedPlaySettings; an older snapshot lists none. */
  async function playSettings() {
    const ps = (await getManifest()).playSettings ?? {};
    return Object.fromEntries(PLAY_SETTINGS.map(({param}) => [param, ps[param] ?? []]));
  }

  /** queries.go: PlayedSkillLevels; an older snapshot lists none. */
  async function skillLevels(q) {
    const man = await getManifest();
    return (q.levels === 'recorded' ? man.skillLevelsRecorded : null) ?? man.skillLevels ?? [];
  }

  /** skillfix.go: SkillFixes, of one Tsum or all; an older snapshot lists none. */
  async function skillFixes(q) {
    const tsum = String(q.tsum ?? '').trim();
    return ((await getManifest()).skillFixes ?? []).filter(x => !tsum || x.tsum === tsum);
  }

  // One device's newest list for a build; null when it has none.
  async function owned(q) {
    const man = await getManifest();
    const src = (man.owned ?? []).find(o => o.device === (q.device ?? '') && o.build === (q.build === 'jp' ? 'jp' : 'global'));
    return src ? loader.json(fileName(src.file)) : {list: null};
  }

  async function ownedSources() {
    return ((await getManifest()).owned ?? []).map(({device, build, stamp}) => ({device, build, stamp}));
  }

  async function status() {
    const man = await getManifest();
    return {snapshot: true, rounds: man.rounds, generatedAt: man.generatedAt, first: man.first, last: man.last, version: man.version};
  }

  async function themes() {
    return (await getManifest()).themes;
  }

  return {
    async call(path, params = {}) {
      try {
        return await answer(path, params);
      } catch (e) {
        // A file gone after a new publish (404): this manifest is out of date. Read it again, once.
        if (!/: 404$/.test(e.message)) throw e;
        manifest = undefined;
        months.clear();
        return answer(path, params);
      }
    },
  };

  function answer(path, params) {
    // Hoisted: the object above calls it.
    switch (path) {
      case 'summary': return summary(params);
      case 'rounds': return rounds(params);
      case 'tsum': return tsum(params);
      case 'tsums': return tsums();
      case 'round-devices': return roundDevices();
      case 'skill-types': return skillTypes();
      case 'play-settings': return playSettings();
      case 'skill-levels': return skillLevels(params);
      case 'skill-fixes': return skillFixes(params);
      // A snapshot carries the levels the lists and account links gave (skillFix), not the links themselves.
      case 'accounts': return {accounts: [], stretches: []};
      case 'health': return health(params);
      // A snapshot keeps each device's newest Tsum list only.
      case 'owned-history': return [];
      case 'owned': return owned(params);
      case 'owned-sources': return ownedSources();
      case 'status': return status();
      case 'themes': return themes();
      case 'devices': return [];
      default: throw new Error(`${path}: not available in a snapshot`);
    }
  }
}
