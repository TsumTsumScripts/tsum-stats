// Small helpers shared by every section: number and date formats, the API,
// the Tsum catalog and each Tsum's colour.
import {globalApi, isGlobal} from './global/client.js';
import {isSnapshot, snapshotApi} from './snapshot/client.js';
import {names} from './names.svelte.js';

export const IMAGE_URL = id => `https://tsum-assets.gapscripts.app/tsums/block_${encodeURIComponent(id)}_l.png`;

const nf = new Intl.NumberFormat();
const nf1 = new Intl.NumberFormat(undefined, {maximumFractionDigits: 1});
export const fmt = v => (v === null || v === undefined ? '—' : nf.format(Math.round(v)));
export const fmt1 = v => (v === null || v === undefined ? '—' : nf1.format(v));
// A figure's short form, for a box it does not fit (lib/fit.js): 1.3B, 12M, 4.5K.
const nfShort = new Intl.NumberFormat(undefined, {notation: 'compact'});
export const fmtShort = v => (v === null || v === undefined ? '—' : nfShort.format(Math.round(v)));

export function fmtDuration(sec) {
  if (sec === null || sec === undefined) return '—';
  // Rounded to the second first, so 239.6 s is 4:00, not 3:60.
  const r = Math.round(sec), m = Math.floor(r / 60), s = r % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// played_at is UTC "YYYY-MM-DD HH:MM:SS"; shown in the viewer's time.
export const parseUTC = s => new Date(s.replace(' ', 'T') + 'Z');
const dtf = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
export const fmtWhen = s => (s ? dtf.format(parseUTC(s)) : '—');

export const cap = w => w[0].toUpperCase() + w.slice(1);
export const buildLabel = b => ({global: 'INTL', jp: 'JP'}[b] || '—');

/** A theme token's current value, e.g. css('--coin'). */
export const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// A device is online while it is connected and has been heard from lately;
// the app sends a heartbeat every 15 s.
const STALE_MS = 45000;
export const isOnline = d => d.online && Date.now() - new Date(d.lastSeen).getTime() < STALE_MS;

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// The catalog: every Tsum in either build, with each build's name.
let catalogPromise;
export function loadCatalog() {
  catalogPromise ??= fetch('data/catalog.json').then(r => r.json()).then(c => {
    c.byId = new Map(c.tsums.map(t => [t.id, t]));
    return c;
  });
  return catalogPromise;
}

/**
 * A Tsum's name in a language, 'en' or 'jp' (default: the page's, names.lang),
 * falling back to the other language's, then the id. 'global' is 'en'. English
 * is the global build's name, else the catalog's own (`en`, for a JP-only Tsum).
 */
export function tsumName(catalog, id, lang = names.lang) {
  const t = catalog?.byId.get(id);
  if (!t) return id || 'Unknown';
  const en = englishName(t);
  return (lang === 'jp' ? t.jp || en : en || t.jp) || id;
}

/** A catalog Tsum's English name: the global build's, else our own (`en`); '' when neither. */
export const englishName = t => t.global || t.en || '';

/** "Mickey Mouse" → "MM", for a portrait whose art is missing. */
export function initials(name) {
  const words = (name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
}

export async function api(path, params = {}) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v !== null && v !== undefined));
  // A published snapshot and the global site have no stats server: the same routes are answered in the browser.
  if (isGlobal()) return globalApi(path, Object.fromEntries(q));
  if (isSnapshot()) return snapshotApi(path, Object.fromEntries(q));
  const res = await fetch(`/api/stats/${path}${q.size ? '?' + q : ''}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

// Each Tsum's chart colour is in the catalog. A Tsum the catalog lacks gets a
// hue from its id, in the same lightness band.
export const otherColor = () => css('--chart-other');
export function tsumColor(catalog, id) {
  if (!id) return otherColor();
  const c = catalog?.byId.get(id)?.color;
  if (c) return c;
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `oklch(0.61 0.13 ${h % 360})`;
}

// Boost items, as a bitmask, with what each costs; the server's itemBits has the same list.
export const ITEMS = [
  {bit: 1, label: '+Coin', cost: 500}, {bit: 2, label: '5>4', cost: 1800}, {bit: 4, label: '+Time', cost: 1000},
  {bit: 8, label: '+Exp', cost: 500}, {bit: 16, label: '+Score', cost: 500}, {bit: 32, label: '+Bubble', cost: 1500},
  {bit: 64, label: '+Combo', cost: 1200},
];
/** What a round's items cost, or null for rounds recorded before items were. */
export function itemsCost(mask) {
  if (mask === null || mask === undefined || mask < 0) return null;
  return ITEMS.reduce((sum, i) => (mask & i.bit ? sum + i.cost : sum), 0);
}
/** "+Coin · 5>4", "No items", or "Unknown" for rounds recorded before items were. */
export function itemsLabel(mask) {
  if (mask === null || mask === undefined || mask < 0) return 'Unknown';
  if (!mask) return 'No items';
  return ITEMS.filter(i => mask & i.bit).map(i => i.label).join(' · ');
}

/** A skill type as the skillType filter lists it: '-' for the rounds sent without one (queries.go: NoSkillType). */
export const skillTypeValue = t => (t === '' ? '-' : t);
// The Tsum script's English names for its skill types, by the id a round
// records (SkillType in shared.d.ts, the names in uiEn.ts; 5.0 and 6.0, plus
// ids since retired, so older rounds still read by name). A skill missing here
// shows as its raw id: add each new one when the script adds it.
const SKILLS = {
  burst: 'Burst', burst_bubbles: 'Burst + clear bubbles', donald: 'Donald', donaldx: 'Holiday Donald',
  lukej: 'Jedi Luke', moana: 'Moana', marie: 'Marie', missbunny: 'Miss Bunny', rabbit: 'Rabbit',
  mickeyh2015: 'Horn Hat Mickey', snowwhite: 'Snow White', cinderella: 'Cinderella', woody2: 'Sheriff Woody',
  cabbage_mickey: 'Cabbage Mickey', buzzl: 'Cpt. Lightyear', buzzl_120: 'Cpt. Lightyear 120',
  mcqueenplus: 'Lightning McQueen+', beastda: 'Formal Beast', minnie12thplus: 'Tiara Minnie+',
  elsa_coronation: 'Coronation Day Elsa', elsa_coronation_legacy: 'Coronation Day Elsa (legacy)',
  rapunzelplus: 'Rapunzel+', gaston: 'Gaston', auroraink: 'Lorcana Aurora', mickeysplus: 'Sorcerer Mickey+',
  nbc_set: 'Nightmare Before Christmas (Set)', villains_set: 'Disney Villains (Set)',
  colorful_mickey_set: 'Colorful Mickey (Set)', fb_cpt_hook: 'FB Cpt Hook', magic_wand_change: 'Magic Wand Change', cloud: 'KH2 Cloud',
  pair_tsum: 'Pair Tsum', alice_cheshire: 'Alice & Cheshire', nokill: 'No Skill', unknown_skill: 'Unknown skill',
};
/** A skill type as the script names it, or "Not recorded" ('' or '-'); an id it does not know reads as itself. */
export const skillTypeName = t => (t === '' || t === '-' ? 'Not recorded' : SKILLS[t] ?? t);

/**
 * The play settings the filters go by (the engines' PLAY_SETTINGS), by query
 * parameter: the setting's key, its name and a short one for a chip.
 */
export const PLAY = [
  {param: 'scan', key: 'maxChainsPerScan', name: 'Chains per scan', short: 'Scan'},
  {param: 'chain', key: 'maxChain', name: 'Max chain length', short: 'Chain'},
  {param: 'bubble', key: 'bubbleStrategy', name: 'Bubble strategy', short: 'Bubbles'},
];
// The Tsum script's own names for its bubble strategies (bubbleOptions.ts).
const BUBBLES = {
  one_mid_chain: 'One bubble mid chain', all_mid_chain: 'All bubbles mid chain', save_one_mid_chain: 'Save one mid chain',
  save_one: 'Save one', all_asap: 'All bubbles ASAP',
};
/** A play setting's value as its filter lists it: '-' where it is not recorded. */
export const playValue = v => (v === '' ? '-' : v);
/** A play setting's value as the script names it, or "Not recorded" ('' or '-'). */
export const playValueName = (param, v) => (v === '' || v === '-' ? 'Not recorded' : param === 'bubble' ? BUBBLES[v] ?? v.replace(/_/g, ' ') : v);
/** A chains-per-scan × max-chain pair as the page names it (summary.go: ChainStat), '' parts not recorded. */
export const chainsLabel = (scan, chain) => (scan === '' && chain === '' ? 'Not recorded'
  : `${scan === '' ? '?' : scan} per scan · max ${chain === '' ? '?' : chain}`);
/** Numbers in order, names by their rounds. */
export const byPlayValue = (a, b) => (Number.isFinite(Number(a.value)) && Number.isFinite(Number(b.value)) && a.value !== '' && b.value !== ''
  ? Number(a.value) - Number(b.value) : 0);

// Small rates (medals per second) keep two significant digits instead of rounding to 0;
// the rest always show one decimal (50.0, not 50) so a column of rates lines up.
const sig2 = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 2});
const fixed1 = new Intl.NumberFormat(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1});
export const fmtRate = v => (v === null || v === undefined ? '—' : (Math.abs(v) < 1 ? sig2 : fixed1).format(v));
/**
 * The fewest rounds a Tsum needs in the filter to be ranked by default: the
 * Stats page's Tsum table and efficiency chart, and the Tsum page's rank. Fewer
 * rounds than this rarely pin its figures within a few percent.
 */
export const MIN_ROUNDS = 50;

/** The longest rolling time range, in days (about ten years). */
export const MAX_DAYS = 3650;
/**
 * A time range's `days` as a link or a typed box gives it, made one the filter
 * keeps: a whole number of days from 1 to MAX_DAYS (the rolling range that
 * ends today; more is MAX_DAYS), 'all', or '' (fixed From/To dates). Anything
 * else is `fallback`.
 */
export function cleanDays(v, fallback) {
  if (v === 'all' || v === '') return v;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? String(Math.min(n, MAX_DAYS)) : fallback;
}
/** A rolling range's name ('Today', 'Last 14 days'), or 'All time'. */
export const daysLabel = days => (days === 'all' || !Number(days) ? 'All time' : Number(days) === 1 ? 'Today' : `Last ${days} days`);

/**
 * A Tsum's players on the global site (the manifest's tsums row) over a time
 * range: `days` the filter's, `from` and `to` its first and last UTC days ('',
 * open). A range that runs to today counts the contributors whose newest day
 * with the Tsum is on or after `from` (the row's `newest`, CONTRACT §4.1),
 * whatever its length; any other counts every day's. A manifest from before
 * `newest` has the last 7 and 30 days' and every day's only, and one older
 * still the 30 days'. {n, over}, `over` what it counted over, for titles;
 * null without a row.
 */
export function playersIn(row, {days = '', from = '', to = ''} = {}) {
  if (!row || row.contributors == null) return null;
  // Every day's count can never be under the 30 days': under it, the manifest's counts predate the windows.
  const everyDay = {n: row.contributorsAll >= row.contributors ? row.contributorsAll : row.contributors, over: 'every day'};
  if (!from || (to && to < new Date().toISOString().slice(0, 10))) return everyDay;
  const over = Number(days) === 1 ? 'today' : Number(days) ? `the last ${days} days` : `${from} to today`;
  if (row.newest) return {n: Object.entries(row.newest).reduce((n, [day, c]) => (day >= from ? n + c : n), 0), over};
  if (days === '7') return {n: row.contributors7 ?? row.contributors, over};
  return days === '30' ? {n: row.contributors, over} : everyDay;
}

export const pct = v => (v === null || v === undefined ? '—' : `${nf1.format(v * 100)}%`);

/** A localStorage JSON value; private mode or bad JSON gives fallback. */
export function loadPref(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
export function savePref(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: reset next visit */ }
}
