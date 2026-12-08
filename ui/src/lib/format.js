// Number and name formats, and the global site's player counts, with no dependency on the page:
// util.js re-exports all of it for the page, and the Discord app's Worker (discord/) imports it
// directly, so the two show every figure the same way.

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

// Small rates (medals per second) keep two significant digits instead of rounding to 0;
// the rest always show one decimal (50.0, not 50) so a column of rates lines up.
const sig2 = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 2});
const fixed1 = new Intl.NumberFormat(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1});
export const fmtRate = v => (v === null || v === undefined ? '—' : (Math.abs(v) < 1 ? sig2 : fixed1).format(v));

export const pct = v => (v === null || v === undefined ? '—' : `${nf1.format(v * 100)}%`);

export const cap = w => w[0].toUpperCase() + w.slice(1);

/** A catalog Tsum's English name: the global build's, else our own (`en`); '' when neither. */
export const englishName = t => t.global || t.en || '';

/** "Mickey Mouse" → "MM", for a portrait whose art is missing. */
export function initials(name) {
  const words = (name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
}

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
