// Head to head: a row per figure, a column per picked Tsum, the best in each row marked and a
// bar under each figure scaled to the row's largest. The Stats page's panel
// (sections/stats/HeadToHead.svelte) draws it; the Discord app's card (discord/) draws the same
// figures, with stricter rules for a winner, as its picture travels without the page around it.
// No dependency on the page.

import {cap, fmt, fmtDuration, fmtRate, pct} from './format.js';
import {differs, expErr, expHour} from './expected.js';
import {atTopLevel, topLevels} from './topLevel.js';

const perHour = r => (r?.coinsPerSec == null ? null : r.coinsPerSec * 3600);

/** Half the middle half's width over the median: how far half the rounds land from it (Insights' consistency). */
const steadiness = r => (r?.q1Coins != null && r.q3Coins != null && r.medianCoins ? (r.q3Coins - r.q1Coins) / 2 / Math.abs(r.medianCoins) : null);

/**
 * The summary's Tsum rows, each with its medal figures (`m`, from summary.medals.tsums): what
 * headToHead() reads. With the summary's rows per skill level (`tsumLevels=1`), each Tsum is at
 * its highest level with MIN_ROUNDS rounds (lib/topLevel.js), `level` saying which (null: every
 * level together), as the Stats page shows them by default. The page builds its own rows (with
 * names and shares) the same way.
 */
export function headToHeadRows(summary) {
  const top = topLevels(summary.tsumLevels);
  const medalsOf = new Map(atTopLevel(summary.medals, top).map(t => [t.tsum, t]));
  return atTopLevel(summary, top).map(t => ({...t, m: medalsOf.get(t.tsum)}));
}

/**
 * The figures for `picked` (Tsum ids) from `rows` (headToHeadRows'), with `coins` the filter's
 * primary stat ('', 'final' or 'medals'); `approx` marks the median as an estimate (the global
 * site's). Two rules the Discord card adds, both off for the page:
 * - `ranked(id)`: whether a Tsum may win a row (enough rounds and players); one that may not
 *   still shows its figures and bars.
 * - `sureOnly`: a row has a winner only where luck is ruled out (its `sure` test, expected
 *   coins'), so a gap a few rounds could make is never crowned.
 * Returns {heads: [{id, leader, wins, contests, note}], body: [{label, better, cells: [{value,
 * text, cls, best, bar}]}]}.
 */
export function headToHead({rows, picked, coins, approx = false, ranked = () => true, sureOnly = false}) {
  const byId = new Map(rows.map(r => [r.tsum, r]));
  const u = coins === 'medals' ? 'medals' : 'coins', U = cap(u);
  // The primary stat's own rows: medals take their colour, coins stay plain.
  const own = coins === 'medals' ? 'medal' : '';
  // One row per idea. [label, value(row), format, which end wins: 'high', 'low' or none, class, sure(winner, runner-up)].
  // Only the rows with a winner count towards "best in"; expected coins only when the gap is more than luck explains.
  const figures = [
    ['Rounds', r => r.rounds, fmt],
    ['Expected coins per hour', expHour, v => fmt(v), 'high', 'coin', differs],
    ['± (luck of the rounds played)', r => expErr(r), v => (v === null ? '' : `± ${pct(v)}`)],
    // In Medals mode medals an hour, below, stands for the per-second rate, as on the charts (Stats.svelte: mv).
    ...(coins !== 'medals' ? [[`${U} per second`, r => r.coinsPerSec, fmtRate, '', own]] : []),
    [`Average ${u}`, r => r.avgCoins, fmt, '', own],
    [`${approx ? '≈ ' : ''}Median ${u}`, r => r.medianCoins, fmt, '', own],
    ['Consistency (lower is steadier)', steadiness, v => `± ${pct(v)}`, 'low'],
    ['Average round', r => r.avgSeconds, fmtDuration],
    ['Average score', r => r.avgScore, fmt],
    ['Medals per hour', r => perHour(r.m), fmt, 'high', 'medal'],
    ['Rounds that earn medals', r => (r.m?.rounds ? r.m.earnedRounds / r.m.rounds : null), pct, '', 'medal'],
  ];
  const wins = new Map(picked.map(id => [id, 0]));
  let contests = 0;
  const body = [];
  for (const [label, get, format, better, cls, sure] of figures) {
    const vals = picked.map(id => (byId.has(id) ? get(byId.get(id)) ?? null : null));
    const nums = vals.filter(v => v !== null);
    if (!nums.length) continue;
    const max = Math.max(0, ...nums);
    let best = null;
    if (better && nums.length > 1 && (!sureOnly || sure)) {
      const order = picked.map((id, i) => ({id, row: byId.get(id), v: vals[i]})).filter(x => x.v !== null && ranked(x.id))
        .sort((a, b) => (better === 'high' ? b.v - a.v : a.v - b.v));
      if (order.length > 1 && (!sure || sure(order[0].row, order[1].row))) best = order[0].v;
      if (order.length > 1) contests++;
    }
    body.push({label, better: better || '', cells: vals.map((v, i) => {
      const top = best !== null && v === best && ranked(picked[i]);
      if (top) wins.set(picked[i], wins.get(picked[i]) + 1);
      return {value: v, text: format(v), cls: ['num', cls || '', top ? 'best' : ''].join(' ').trim(), best: top,
        bar: v !== null && max > 0 && better ? (v / max) * 100 : null};
    })});
  }
  const most = Math.max(...wins.values());
  const heads = picked.map(id => ({id, leader: wins.get(id) === most && most > 0, wins: wins.get(id), contests,
    note: byId.has(id) ? `best in ${wins.get(id)} of ${contests}` : 'no rounds in the filter'}));
  return {heads, body};
}
