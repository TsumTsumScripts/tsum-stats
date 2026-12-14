// The Stats section's d3 charts. Each draw function fills an SVG in its box
// and returns the legend items for Legend.svelte ({id?, label, color, value?}).
// Chart.svelte calls them again when the data, the box size or the theme changes.
// A Tsum is always drawn in its own colour, with its portrait where there is room.
// ctx, passed to the Tsum charts: {nameOf(id), colorOf(id), onPick(id, event)}; on the global
// site also approx (its median, quartiles and P90 are estimates) and noSpreads (why they are missing).
import * as d3 from 'd3';
import {IMAGE_URL, chainsLabel, css, fmt, fmtRate, initials, itemsLabel, otherColor, pct} from './util.js';
import {b, dim, hideTip, showTip, sw} from './ui.svelte.js';
import {expErr, expHour} from './expected.js';

const parseDay = d3.timeParse('%Y-%m-%d');
const dayLabel = new Intl.DateTimeFormat(undefined, {weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'});
const hourLabel = new Intl.DateTimeFormat(undefined, {hour: 'numeric'});
const hourName = h => hourLabel.format(new Date(2000, 0, 1, h));
const compact = new Intl.NumberFormat(undefined, {notation: 'compact', maximumFractionDigits: 1});
const OTHER = '__other';

// The primary stat's word in labels: 'coins' or 'medals'. Chart.svelte sets it before drawing.
let U = 'coins';
const cap = w => w[0].toUpperCase() + w.slice(1);
export function setUnit(unit) { U = unit; }

/**
 * Whether a list chart (a row per Tsum, item set, pair) is drawn for a phone: there it shows its
 * first rows only, sized to them, so it never scrolls inside the page's own scroll. The big view
 * (.expanded) and a copied card (.cc-body) are not, and show every row.
 */
const phoneList = container => container.clientWidth < 560 && !container.closest('.expanded, .cc-body');
const PHONE_ROWS = 12;
/** The shortest box Chart.svelte draws in (its h guard); a list chart's box is never sized below it. */
export const MIN_BOX_H = 80;
/** The rows a list chart draws: on a phone the first PHONE_ROWS, unless only a few more would be left out. */
const shownRows = (container, rows) => (phoneList(container) && rows.length > PHONE_ROWS + 3 ? rows.slice(0, PHONE_ROWS) : rows);

/**
 * minHeight makes the svg taller than the box, which then scrolls. With list (a list chart's rows,
 * all of them, and those drawn), the box is sized to its rows instead: on a phone exactly, wider
 * never past its CSS height (a long list scrolls) and never leaving a one-bar chart in a tall box;
 * rows cut on a phone are counted under the axis. Any other chart gets the box's CSS height back.
 */
function frame(container, margin, minHeight = 0, list = null) {
  d3.select(container).selectAll('*').remove();
  const more = list ? list.all - list.shown : 0;
  if (more) { margin = {...margin, bottom: margin.bottom + 20}; minHeight += 20; }
  // A height a list view set is dropped first: the same box may now draw a chart that is not a list
  // (Ranked to Bubbles, the bonus's Tsums to its tiers), which takes the CSS height.
  container.style.height = '';
  if (list) {
    const css = container.clientHeight;
    // Never below MIN_BOX_H: Chart.svelte does not draw in a box shorter than that, so a one-row chart
    // sized to its row would never be drawn again (a second Tsum added, a filter changed).
    const want = Math.max(MIN_BOX_H, phoneList(container) ? minHeight : Math.min(css, Math.max(minHeight, 140)));
    if (!container.closest('.expanded, .cc-body') && want !== css) container.style.height = `${want}px`;
  }
  const width = container.clientWidth, height = Math.max(container.clientHeight, minHeight);
  const svg = d3.select(container).append('svg').attr('viewBox', `0 0 ${width} ${height}`);
  if (minHeight > container.clientHeight) svg.style('height', `${height}px`);
  const inner = {w: Math.max(10, width - margin.left - margin.right), h: Math.max(10, height - margin.top - margin.bottom)};
  const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);
  if (more) {
    svg.append('text').attr('class', 'axis-title').attr('x', width / 2).attr('y', height - 4).attr('text-anchor', 'middle')
      .text(`the first ${fmt(list.shown)} of ${fmt(list.all)} · ⤢ expand for every one`);
  }
  return {svg, g, width, height, inner};
}

function empty(f, text = 'No rounds match these filters') {
  f.svg.append('text').attr('class', 'empty').attr('x', f.width / 2).attr('y', f.height / 2)
    .attr('text-anchor', 'middle').text(text);
  return [];
}

let clipSeq = 0;
/** A round Tsum portrait centred on (x, y): initials under the art, which hides itself if missing. */
function portrait(sel, id, name, r, x = 0, y = 0) {
  const g = sel.append('g').attr('class', 'portrait').attr('transform', `translate(${x},${y})`).style('pointer-events', 'none');
  const clip = `pc${++clipSeq}`;
  g.append('clipPath').attr('id', clip).append('circle').attr('r', r);
  g.append('circle').attr('r', r).attr('fill', css('--avatar-b'));
  g.append('text').attr('text-anchor', 'middle').attr('dy', '0.35em').attr('fill', css('--muted'))
    .style('font', `800 ${Math.max(8, r * 0.8)}px ${css('--font-display')}`)
    .text(initials(name));
  if (id) {
    g.append('image').attr('href', IMAGE_URL(id)).attr('x', -r).attr('y', -r).attr('width', 2 * r).attr('height', 2 * r)
      .attr('clip-path', `url(#${clip})`).attr('preserveAspectRatio', 'xMidYMid meet')
      .on('error', function () { this.remove(); });
  }
  return g;
}

/** The n Tsums with the most of value(), in their colours, then "Other" for the rest. */
function topKeys(ids, value, n, ctx) {
  const totals = new Map();
  for (const id of ids) totals.set(id, (totals.get(id) || 0) + value(id));
  const ranked = [...totals].filter(([id]) => id).sort((a, b) => b[1] - a[1]);
  const keys = ranked.slice(0, n).map(([id]) => id);
  const rest = ranked.length > n || totals.has('');
  return {keys: rest ? [...keys, OTHER] : keys, keyOf: id => (keys.includes(id) ? id : OTHER),
    color: k => (k === OTHER ? otherColor() : ctx.colorOf(k)), label: k => (k === OTHER ? 'Other' : ctx.nameOf(k) || 'Not identified')};
}
const keyLegend = top => top.keys.map(k => ({id: k === OTHER ? null : k, label: top.label(k), color: top.color(k)}));

function hoverable(sel, tip, pick) {
  sel.on('pointermove', (e, d) => showTip(tip(d), e)).on('pointerleave', hideTip);
  // pick(d) returns the click action for d, or nothing when d is not clickable.
  if (pick) sel.style('cursor', d => (pick(d) ? 'pointer' : null)).on('click', (e, d) => { const go = pick(d); if (go) { hideTip(); go(e); } });
  return sel;
}

function dayAxes(f, x, y, fmtY = v => compact.format(v)) {
  const {g, inner} = f;
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  // One tick a day at most: a short range would otherwise get several per day.
  const n = Math.max(2, Math.floor(inner.w / 90));
  const ticks = d3.timeDay.count(...x.domain()) <= n ? d3.timeDay.every(1) : n;
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`)
    .call(d3.axisBottom(x).ticks(ticks).tickFormat(d3.timeFormat('%b %-d')).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(fmtY).tickSizeOuter(0));
}

/** A hover layer that finds the nearest day and hands it to show(). */
function dayHover(f, x, points, show) {
  const {g, inner} = f;
  const rule = g.append('line').attr('y1', 0).attr('y2', inner.h).attr('stroke', css('--chart-rule')).style('display', 'none');
  const bisect = d3.bisector(p => p.date).center;
  g.append('rect').attr('width', inner.w).attr('height', inner.h).attr('fill', 'transparent')
    .on('pointermove', event => {
      const [mx] = d3.pointer(event);
      const p = points[bisect(points, x.invert(mx))];
      if (!p) return;
      rule.attr('x1', x(p.date)).attr('x2', x(p.date)).style('display', null);
      show(p, event);
    })
    .on('pointerleave', () => { rule.style('display', 'none'); hideTip(); });
}

/** A day line, with a band from get.lo to get.hi when given, broken where days are missing. */
function bandLine(f, pts, x, y, color, get) {
  const {g} = f;
  const seg = pts.flatMap((p, i) => (i && d3.timeDay.count(pts[i - 1].date, p.date) > 1 ? [null, p] : [p]));
  if (get.lo) {
    g.append('path').datum(seg).attr('fill', color).attr('fill-opacity', 0.14)
      .attr('d', d3.area().defined(p => p).x(p => x(p.date)).y0(p => y(get.lo(p))).y1(p => y(get.hi(p))).curve(d3.curveMonotoneX));
  }
  g.append('path').datum(seg).attr('fill', 'none').attr('stroke', color).attr('stroke-width', 2)
    .attr('d', d3.line().defined(p => p).x(p => x(p.date)).y(p => y(get.mid(p))).curve(d3.curveMonotoneX));
  if (pts.length <= 60) {
    g.append('g').selectAll('circle').data(pts).join('circle')
      .attr('cx', p => x(p.date)).attr('cy', p => y(get.mid(p))).attr('r', 4)
      .attr('fill', css('--bg')).attr('stroke', color).attr('stroke-width', 2);
  }
}

function dayScale(f, pts) {
  const x = d3.scaleTime().domain(d3.extent(pts, p => p.date)).range([0, f.inner.w]);
  if (pts.length === 1) x.domain([d3.timeDay.offset(pts[0].date, -1), d3.timeDay.offset(pts[0].date, 1)]);
  return x;
}

/** Tooltip lines for a stack: a swatch, name and value per key, largest first. */
const stackLines = (top, p) => top.keys.filter(k => p[k]).sort((a, c) => p[c] - p[a])
  .map(k => [sw(top.color(k)), `${top.label(k)} `, b(fmt(p[k]))]);

// ---- Coins per day: stacked by Tsum, expected coins an hour, the coin rate, or the average ----

/** A day's expected coins an hour, two standard errors either side: where its true figure most likely is. */
const expBand = {mid: p => expHour(p), lo: p => expHour(p) * (1 - 2 * (expErr(p) ?? 0)), hi: p => expHour(p) * (1 + 2 * (expErr(p) ?? 0))};

export function drawDaily(container, daily, dailyTsums, ctx, mode) {
  const f = frame(container, {top: 12, right: 16, bottom: 26, left: 52});
  const {g, inner} = f;
  if (mode === 'rate' || mode === 'hour' || mode === 'avg' || mode === 'exp') {
    // The average has no band: a day's lowest and highest round widen with how much was played, not how steady it was.
    const get = mode === 'rate' ? {mid: p => p.coinsPerSec} : mode === 'hour' ? {mid: p => (p.coinsPerSec == null ? null : p.coinsPerSec * 3600)}
      : mode === 'exp' ? expBand : {mid: p => p.avgCoins};
    const pts = daily.filter(d => get.mid(d) !== null).map(d => ({...d, date: parseDay(d.day)}));
    if (!pts.length) return empty(f);
    const x = dayScale(f, pts);
    const lo = d3.min(pts, get.lo || get.mid), hi = d3.max(pts, get.hi || get.mid);
    const y = d3.scaleLinear().domain([Math.max(0, lo - (hi - lo) * 0.15), hi * 1.03]).nice().range([inner.h, 0]);
    dayAxes(f, x, y, mode === 'rate' ? v => fmtRate(v) : undefined);
    bandLine(f, pts, x, y, css(U === 'medals' && mode !== 'exp' ? '--medal' : '--coin'), get);
    dayHover(f, x, pts, (p, e) => showTip([[b(dayLabel.format(p.date))], [`${fmt(p.rounds)} rounds`], ...(mode === 'rate'
      ? [[b(fmtRate(p.coinsPerSec)), ` ${U} per second`]]
      : mode === 'hour'
        ? [[b(fmt(p.coinsPerSec * 3600)), ` ${U} an hour`]]
      : mode === 'exp'
        ? [[b(fmt(expHour(p))), ' expected coins/h'], ...(expErr(p) === null ? [] : [[dim(`± ${pct(expErr(p))} · band: two standard errors either side`)]])]
        : [['Average ', b(fmt(p.avgCoins)), ` ${U}`], [`Lowest ${fmt(p.minCoins)} · Highest ${fmt(p.maxCoins)}`]])], e));
    return [];
  }

  const rows = dailyTsums.filter(r => r.coins !== null);
  if (!rows.length) return empty(f);
  const top = topKeys(rows.map(r => r.tsum), id => rows.filter(r => r.tsum === id).reduce((s, r) => s + r.coins, 0), 7, ctx);
  const byDay = d3.rollup(rows, rs => {
    const o = {};
    for (const r of rs) o[top.keyOf(r.tsum)] = (o[top.keyOf(r.tsum)] || 0) + r.coins;
    return o;
  }, r => r.day);
  const pts = [...byDay].map(([day, o]) => ({day, date: parseDay(day), ...Object.fromEntries(top.keys.map(k => [k, o[k] || 0]))}))
    .sort((a, c) => a.date - c.date);
  const series = d3.stack().keys(top.keys)(pts);
  const [lo, hi] = d3.extent(pts, p => p.date);
  const x = d3.scaleTime().domain([d3.timeHour.offset(lo, -12), d3.timeHour.offset(hi, 12)]).range([0, inner.w]);
  const days = Math.max(1, d3.timeDay.count(lo, hi) + 1);
  const bw = Math.max(1, Math.min(30, inner.w / days - 2));
  const y = d3.scaleLinear().domain([0, d3.max(series.at(-1), s => s[1])]).nice().range([inner.h, 0]);
  dayAxes(f, x, y);
  // A 2px gap between stacked segments, taken from the top of each.
  g.append('g').selectAll('g').data(series).join('g').attr('fill', s => top.color(s.key))
    .selectAll('rect').data(s => s).join('rect')
    .attr('x', s => x(s.data.date) - bw / 2).attr('width', bw)
    .attr('y', s => y(s[1]) + (s[1] > s[0] ? 1 : 0)).attr('height', s => Math.max(0, y(s[0]) - y(s[1]) - 2))
    .attr('rx', Math.min(3, bw / 4));
  dayHover(f, x, pts, (p, e) => {
    const total = top.keys.reduce((s, k) => s + p[k], 0);
    showTip([[b(dayLabel.format(p.date))], [b(fmt(total)), ` ${U}`], ...stackLines(top, p)], e);
  });
  return keyLegend(top);
}

// ---- Tsum usage per month: rounds stacked by Tsum (top 8 + Other), or each Tsum's share of the month ----

const monthLabel = new Intl.DateTimeFormat(undefined, {month: 'long', year: 'numeric', timeZone: 'UTC'});
const monthTick = new Intl.DateTimeFormat(undefined, {month: 'short', year: '2-digit', timeZone: 'UTC'});
/** "YYYY-MM" → the month after it. */
const nextMonth = m => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};
const monthDate = m => new Date(`${m}-01T00:00:00Z`);

/**
 * dailyTsums: the summary's rounds per day and Tsum, added up by the month of
 * each day (the day a round began; UTC on the global site). Every month from
 * the first to the last is a column, one without rounds empty. mode 'rounds'
 * stacks the rounds; 'share' each Tsum's part of its month. thisMonth
 * ("YYYY-MM") is the month still running, said so in its tooltip.
 */
export function drawUsage(container, dailyTsums, ctx, mode, thisMonth = '') {
  const f = frame(container, {top: 12, right: 16, bottom: 26, left: 52});
  const {g, inner} = f;
  const rows = dailyTsums.filter(r => r.rounds > 0);
  if (!rows.length) return empty(f);
  const totals = d3.rollup(rows, rs => d3.sum(rs, r => r.rounds), r => r.tsum);
  const top = topKeys([...totals.keys()], id => totals.get(id), 8, ctx);
  const byMonth = d3.rollup(rows, rs => {
    const o = {};
    for (const r of rs) o[top.keyOf(r.tsum)] = (o[top.keyOf(r.tsum)] || 0) + r.rounds;
    return o;
  }, r => r.day.slice(0, 7));
  const seen = [...byMonth.keys()].sort();
  const months = [seen[0]];
  while (months.at(-1) < seen.at(-1)) months.push(nextMonth(months.at(-1)));
  const share = mode === 'share';
  const pts = months.map(month => {
    const o = byMonth.get(month) ?? {};
    const total = top.keys.reduce((s, k) => s + (o[k] || 0), 0);
    return {month, total, ...Object.fromEntries(top.keys.map(k => [k, share ? (total ? (o[k] || 0) / total : 0) : o[k] || 0]))};
  });
  const series = d3.stack().keys(top.keys)(pts);
  const x = d3.scaleBand().domain(months).range([0, inner.w]).paddingInner(0.2).paddingOuter(0.1);
  const y = d3.scaleLinear().domain([0, share ? 1 : d3.max(pts, p => p.total) || 1]).nice().range([inner.h, 0]);
  const fmtY = share ? v => pct(v) : v => compact.format(v);
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  // A label every few months when they would crowd: about 64px each.
  const every = Math.max(1, Math.ceil(months.length / Math.max(1, Math.floor(inner.w / 64))));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`)
    .call(d3.axisBottom(x).tickValues(months.filter((m, i) => (months.length - 1 - i) % every === 0))
      .tickFormat(m => monthTick.format(monthDate(m))).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(fmtY).tickSizeOuter(0));

  const bw = x.bandwidth();
  const tip = p => [[b(monthLabel.format(monthDate(p.month))), p.month === thisMonth ? dim(' · so far') : ''],
    [b(fmt(p.total)), ' rounds'],
    ...top.keys.filter(k => p[k]).sort((a, c) => p[c] - p[a])
      .map(k => [sw(top.color(k)), `${top.label(k)} `, b(share ? pct(p[k]) : fmt(p[k]))])];
  // A 2px gap between stacked segments, taken from the top of each; a click on a Tsum's focuses on it.
  hoverable(g.append('g').selectAll('g').data(series).join('g').attr('fill', s => top.color(s.key))
    .selectAll('rect').data(s => s.map(d => Object.assign(d, {key: s.key}))).join('rect')
    .attr('x', d => x(d.data.month)).attr('width', bw)
    .attr('y', d => y(d[1]) + (d[1] > d[0] ? 1 : 0)).attr('height', d => Math.max(0, y(d[0]) - y(d[1]) - 2))
    .attr('rx', Math.min(3, bw / 4)), d => tip(d.data), d => (d.key !== OTHER && ctx.onPick ? e => ctx.onPick(d.key, e) : null));
  return keyLegend(top);
}

// ---- Head to head: one line per compared Tsum, per day ----

const COMPARE = {
  exp: {get: r => expHour(r), fmt: v => fmt(v), name: () => 'expected coins per hour'},
  rate: {get: r => r.coinsPerSec, fmt: v => fmtRate(v), name: () => `${U} per second`},
  hour: {get: r => (r.coinsPerSec == null ? null : r.coinsPerSec * 3600), fmt: v => fmt(v), name: () => `${U} per hour`},
  // Medals an hour beside coins: drawn from the medal set's days (summary.medals.dailyTsums).
  medals: {get: r => (r.coinsPerSec == null ? null : r.coinsPerSec * 3600), fmt: v => fmt(v), name: () => 'medals per hour'},
  avg: {get: r => r.avgCoins, fmt: v => fmt(v), name: () => `average ${U}`},
  total: {get: r => r.coins, fmt: v => fmt(v), name: () => `total ${U}`},
  rounds: {get: r => r.rounds, fmt: v => fmt(v), name: () => 'rounds'},
};

export function drawCompare(container, dailyTsums, ids, ctx, metric) {
  const f = frame(container, {top: 12, right: 16, bottom: 26, left: 52});
  const {inner} = f;
  const m = COMPARE[metric] || COMPARE.rate;
  const rows = dailyTsums.filter(r => ids.includes(r.tsum) && m.get(r) !== null).map(r => ({...r, date: parseDay(r.day)}));
  const items = ids.map(id => ({id, label: ctx.nameOf(id) || 'Not identified', color: ctx.colorOf(id)}));
  if (!rows.length) { empty(f); return items; }
  const x = dayScale(f, rows);
  const y = d3.scaleLinear().domain([0, d3.max(rows, m.get) * 1.05]).nice().range([inner.h, 0]);
  dayAxes(f, x, y, metric === 'rate' ? v => fmtRate(v) : undefined);
  for (const id of ids) {
    const pts = rows.filter(r => r.tsum === id).sort((a, c) => a.date - c.date);
    if (pts.length) bandLine(f, pts, x, y, ctx.colorOf(id), {mid: m.get});
  }
  const days = [...d3.group(rows, r => r.day)].map(([day, rs]) => ({date: parseDay(day), rs})).sort((a, c) => a.date - c.date);
  dayHover(f, x, days, (p, e) => showTip([[b(dayLabel.format(p.date)), ` · ${m.name()}`],
    ...[...p.rs].sort((a, c) => m.get(c) - m.get(a)).map(r => [sw(ctx.colorOf(r.tsum)), `${ctx.nameOf(r.tsum) || 'Not identified'} `,
      b(m.fmt(m.get(r))), ' ', dim(`${fmt(r.rounds)} rounds`)])], e));
  return items;
}

// ---- Coin efficiency per Tsum: ranked bars, box plot, bubbles ----

const METRICS = {
  exp: {get: t => expHour(t), fmt, name: () => 'expected coins per hour'},
  rate: {get: t => t.coinsPerSec, fmt: fmtRate, name: () => `${U} per second`},
  hour: {get: t => (t.coinsPerSec == null ? null : t.coinsPerSec * 3600), fmt, name: () => `${U} per hour`},
  avg: {get: t => t.avgCoins, fmt, name: () => `average ${U}`},
  median: {get: t => t.medianCoins, fmt, name: () => `median ${U}`},
  max: {get: t => t.maxCoins, fmt, name: () => `best ${U}`},
};

/** '≈ ' before an estimated spread figure, else nothing. */
const ap = ctx => (ctx?.approx ? '≈ ' : '');

const tsumTip = (t, ctx) => [
  [sw(ctx.colorOf(t.tsum)), b(ctx.nameOf(t.tsum) || 'Not identified')],
  [`${fmt(t.rounds)} rounds`],
  ...(expHour(t) === null ? [] : [[b(fmt(expHour(t))), ' expected coins/h']]),
  [b(fmtRate(t.coinsPerSec)), ` ${U}/s · ${fmt(t.coinsPerSec === null ? null : t.coinsPerSec * 3600)} ${U}/h`],
  ['Average ', b(fmt(t.avgCoins)), ` · median ${ap(ctx)}${fmt(t.medianCoins)}`],
  [`Lowest ${fmt(t.minCoins)} · highest ${fmt(t.maxCoins)}`],
];

const ROW_H = 32; // px per Tsum row in the ranked and spread charts

/** Tsum rows down the left: portrait and name, clickable to filter. */
function tsumAxis(f, rows, y, ctx) {
  const r = Math.min(13, y.bandwidth() / 2);
  const lab = f.g.append('g').selectAll('g').data(rows).join('g')
    .attr('transform', t => `translate(0,${y(t.tsum) + y.bandwidth() / 2})`);
  hoverable(lab, t => tsumTip(t, ctx), t => t.tsum && (e => ctx.onPick(t.tsum, e)));
  lab.each(function (t) { portrait(d3.select(this), t.tsum, ctx.nameOf(t.tsum), r, -r - 6, 0); });
  const maxChars = Math.max(6, Math.floor((f.margin - 2 * r - 20) / 7));
  lab.append('text').attr('x', -2 * r - 12).attr('dy', '0.35em').attr('text-anchor', 'end').attr('class', 'tick-label')
    .text(t => shorten(ctx.nameOf(t.tsum) || 'Not identified', maxChars));
}

/** A name cut to max characters; a level it ends with (· SL6) stays whole and the name gives way. */
function shorten(n, max) {
  if (n.length <= max) return n;
  const m = n.match(/^(.*?)( · SL\d+)$/);
  if (!m || m[2].length + 4 > max) return n.slice(0, max - 1) + '…';
  return m[1].slice(0, max - m[2].length - 1).trimEnd() + '…' + m[2];
}

function drawRate(container, tsums, ctx, metric) {
  const m = METRICS[metric] || METRICS.rate;
  const all = tsums.filter(t => m.get(t) !== null).sort((a, c) => m.get(c) - m.get(a));
  const rows = shownRows(container, all);
  const left = Math.min(200, container.clientWidth * 0.42);
  const f = frame(container, {top: 4, right: 52, bottom: 24, left}, rows.length * ROW_H + 28, {all: all.length, shown: rows.length});
  f.margin = left;
  const {g, inner} = f;
  if (!rows.length) return empty(f, (metric === 'median' && ctx.noSpreads) || undefined);
  const y = d3.scaleBand().domain(rows.map(t => t.tsum)).range([0, Math.min(inner.h, rows.length * ROW_H)]).padding(0.2);
  const x = d3.scaleLinear().domain([0, d3.max(rows, m.get)]).nice().range([0, inner.w]);
  g.append('g').attr('class', 'grid').attr('transform', `translate(0,${y.range()[1]})`)
    .call(d3.axisBottom(x).ticks(5).tickSize(-y.range()[1]).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${y.range()[1]})`)
    .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(inner.w / 80))).tickFormat(v => (metric === 'rate' ? fmtRate(v) : compact.format(v))).tickSizeOuter(0));
  tsumAxis(f, rows, y, ctx);
  const bars = g.append('g').selectAll('g').data(rows).join('g').attr('transform', t => `translate(0,${y(t.tsum)})`);
  hoverable(bars, t => tsumTip(t, ctx), t => t.tsum && (e => ctx.onPick(t.tsum, e)));
  bars.append('rect').attr('width', inner.w + 50).attr('height', y.bandwidth()).attr('fill', 'transparent');
  bars.append('rect').attr('height', y.bandwidth()).attr('width', t => Math.max(2, x(m.get(t))))
    .attr('rx', Math.min(4, y.bandwidth() / 2)).attr('fill', t => ctx.colorOf(t.tsum));
  bars.append('text').attr('x', t => x(m.get(t)) + 6).attr('y', y.bandwidth() / 2).attr('dy', '0.35em').attr('class', 'value-label')
    .text(t => (metric === 'median' ? ap(ctx) : '') + m.fmt(m.get(t)));
  return [];
}

function drawBox(container, tsums, ctx) {
  const all = tsums.filter(t => t.medianCoins !== null);
  const rows = shownRows(container, all);
  const left = Math.min(200, container.clientWidth * 0.42);
  const f = frame(container, {top: 4, right: 16, bottom: 24, left}, rows.length * ROW_H + 28, {all: all.length, shown: rows.length});
  f.margin = left;
  const {g, inner} = f;
  if (!rows.length) return empty(f, ctx.noSpreads || undefined);
  const y = d3.scaleBand().domain(rows.map(t => t.tsum)).range([0, Math.min(inner.h, rows.length * ROW_H)]).padding(0.28);
  // The scale stops a little past the highest 90th percentile, so one freak
  // round does not squash every box; a highest round beyond it is an arrow.
  const x = d3.scaleLinear().domain([0, d3.max(rows, t => t.p90Coins) * 1.12]).nice().range([0, inner.w]);
  const h = y.range()[1];
  g.append('g').attr('class', 'grid').attr('transform', `translate(0,${h})`).call(d3.axisBottom(x).ticks(6).tickSize(-h).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${h})`)
    .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(inner.w / 80))).tickFormat(v => compact.format(v)).tickSizeOuter(0));
  tsumAxis(f, rows, y, ctx);
  const ink = css('--ink'), well = css('--well');
  const box = g.append('g').selectAll('g').data(rows).join('g').attr('transform', t => `translate(0,${y(t.tsum)})`);
  hoverable(box, t => [...tsumTip(t, ctx), [`Middle half ${ap(ctx)}${fmt(t.q1Coins)}–${fmt(t.q3Coins)} · 90th percentile ${ap(ctx)}${fmt(t.p90Coins)}`]],
    t => t.tsum && (e => ctx.onPick(t.tsum, e)));
  const mid = y.bandwidth() / 2;
  box.append('rect').attr('width', inner.w).attr('height', y.bandwidth()).attr('fill', 'transparent');
  box.append('line').attr('x1', t => x(t.minCoins)).attr('x2', t => x(t.p90Coins)).attr('y1', mid).attr('y2', mid)
    .attr('stroke', t => ctx.colorOf(t.tsum)).attr('stroke-width', 2);
  for (const k of ['minCoins', 'p90Coins']) {
    box.append('line').attr('x1', t => x(t[k])).attr('x2', t => x(t[k])).attr('y1', mid - 5).attr('y2', mid + 5)
      .attr('stroke', t => ctx.colorOf(t.tsum)).attr('stroke-width', 2);
  }
  box.append('rect').attr('x', t => x(t.q1Coins)).attr('width', t => Math.max(3, x(t.q3Coins) - x(t.q1Coins)))
    .attr('height', y.bandwidth()).attr('rx', 4).attr('fill', t => ctx.colorOf(t.tsum));
  box.append('line').attr('x1', t => x(t.medianCoins)).attr('x2', t => x(t.medianCoins)).attr('y1', 2).attr('y2', y.bandwidth() - 2)
    .attr('stroke', well).attr('stroke-width', 3);
  box.append('circle').attr('cx', t => Math.min(inner.w, x(t.avgCoins))).attr('cy', mid).attr('r', 4)
    .attr('fill', ink).attr('stroke', well).attr('stroke-width', 2);
  const [, top] = x.domain();
  box.filter(t => t.maxCoins > t.p90Coins).append('circle').attr('cx', t => x(Math.min(t.maxCoins, top))).attr('cy', mid).attr('r', 3.5)
    .attr('fill', 'none').attr('stroke', t => ctx.colorOf(t.tsum)).attr('stroke-width', 2);
  box.filter(t => t.maxCoins > top).append('text').attr('class', 'value-label').attr('x', inner.w - 8).attr('y', mid).attr('dy', '0.35em')
    .attr('text-anchor', 'end').text(t => `▸ ${compact.format(t.maxCoins)}`);
  return [];
}

function drawBubble(container, tsums, ctx) {
  const pts = tsums.filter(t => t.avgCoins !== null && t.coinsPerSec !== null);
  const f = frame(container, {top: 16, right: 24, bottom: 40, left: 56});
  const {g, inner} = f;
  if (!pts.length) return empty(f);
  const pad = (lo, hi) => { const d = (hi - lo) || Math.max(1, hi * 0.2); return [Math.max(0, lo - d * 0.15), hi + d * 0.15]; };
  const x = d3.scaleLinear().domain(pad(...d3.extent(pts, t => t.avgCoins))).nice().range([0, inner.w]);
  const y = d3.scaleLinear().domain(pad(...d3.extent(pts, t => t.coinsPerSec))).nice().range([inner.h, 0]);
  const r = d3.scaleSqrt().domain([0, d3.max(pts, t => t.rounds)]).range([6, Math.max(14, Math.min(40, inner.w / 12))]);
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`)
    .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(inner.w / 80))).tickFormat(v => compact.format(v)).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(v => fmtRate(v)).tickSizeOuter(0));
  g.append('text').attr('class', 'axis-title').attr('x', inner.w).attr('y', inner.h + 34).attr('text-anchor', 'end').text(`Average ${U} per round →`);
  g.append('text').attr('class', 'axis-title').attr('x', -48).attr('y', -6).text(`↑ ${cap(U)} per second`);
  const bub = g.append('g').selectAll('g').data([...pts].sort((a, c) => c.rounds - a.rounds)).join('g')
    .attr('transform', t => `translate(${x(t.avgCoins)},${y(t.coinsPerSec)})`);
  hoverable(bub, t => tsumTip(t, ctx), t => t.tsum && (e => ctx.onPick(t.tsum, e)));
  // A 2px surface ring keeps overlapping bubbles apart.
  bub.append('circle').attr('r', t => Math.max(12, r(t.rounds))).attr('fill', 'transparent');
  bub.append('circle').attr('r', t => r(t.rounds)).attr('fill', t => ctx.colorOf(t.tsum)).attr('stroke', css('--panel')).attr('stroke-width', 2);
  bub.filter(t => r(t.rounds) >= 15).each(function (t) { portrait(d3.select(this), t.tsum, ctx.nameOf(t.tsum), r(t.rounds) - 4); });
  return [];
}

/** One box, three views: 'rate' (ranked), 'box' or 'bubble'. */
export function drawEfficiency(container, view, tsums, ctx, metric) {
  if (view === 'box') return drawBox(container, tsums, ctx);
  if (view === 'bubble') return drawBubble(container, tsums, ctx);
  return drawRate(container, tsums, ctx, metric);
}

// ---- Share of coins: donut and sunburst ----

const SHARE = {
  coins: {name: () => U, tsum: t => t.coins ?? 0, mix: m => m.coins ?? 0, fmt},
  rounds: {name: () => 'rounds', tsum: t => t.rounds, mix: m => m.rounds, fmt},
  time: {name: () => 'hours played', tsum: t => (t.totalSeconds ?? 0) / 3600, mix: m => (m.rateSeconds ?? 0) / 3600, fmt: fmtRate},
};

function drawDonut(container, tsums, ctx, metric) {
  const m = SHARE[metric] || SHARE.coins;
  const f = frame(container, {top: 0, right: 0, bottom: 0, left: 0});
  const {svg, width, height} = f;
  const total = d3.sum(tsums, m.tsum);
  if (!total) return empty(f);
  const top = topKeys(tsums.map(t => t.tsum), id => m.tsum(tsums.find(t => t.tsum === id)), 8, ctx);
  const slices = top.keys.map(k => ({key: k, value: d3.sum(tsums.filter(t => top.keyOf(t.tsum) === k), m.tsum)})).filter(s => s.value > 0);
  const R = Math.min(width, height) / 2 - 6, r0 = R * 0.56;
  const g = svg.append('g').attr('transform', `translate(${width / 2},${height / 2})`);
  const arcs = d3.pie().value(s => s.value).sort(null).padAngle(0.012)(slices);
  const arc = d3.arc().innerRadius(r0).outerRadius(R).cornerRadius(3);
  const tip = a => [[sw(top.color(a.data.key)), b(top.label(a.data.key))], [`${m.fmt(a.data.value)} ${m.name()} · `, b(pct(a.data.value / total))]];
  const pieces = g.selectAll('path').data(arcs).join('path').attr('d', arc).attr('fill', a => top.color(a.data.key));
  hoverable(pieces, tip, a => a.data.key !== OTHER && (e => ctx.onPick(a.data.key, e)));
  const pr = Math.min(20, (R - r0) / 2 - 4);
  for (const a of arcs) {
    if (a.data.key !== OTHER && a.endAngle - a.startAngle > 0.35 && pr >= 9) {
      const [cx, cy] = arc.centroid(a);
      portrait(g, a.data.key, top.label(a.data.key), pr, cx, cy);
    }
  }
  g.append('text').attr('class', 'center-value').attr('text-anchor', 'middle').attr('dy', '0.1em').text(metric === 'time' ? fmtRate(total) : compact.format(total));
  g.append('text').attr('class', 'center-label').attr('text-anchor', 'middle').attr('dy', '1.7em').text(m.name());
  return slices.map(s => ({id: s.key === OTHER ? null : s.key, label: top.label(s.key), color: top.color(s.key), value: pct(s.value / total)}));
}

function drawSunburst(container, mix, ctx, metric) {
  const m = SHARE[metric] || SHARE.coins;
  const f = frame(container, {top: 0, right: 0, bottom: 0, left: 0});
  const {svg, width, height} = f;
  const rows = mix.filter(r => m.mix(r) > 0);
  if (!rows.length) return empty(f);
  const builds = new Set(rows.map(r => r.build));
  const levels = builds.size > 1 ? [r => r.build, r => r.tsum, r => r.items] : [r => r.tsum, r => r.items];
  // Nodes are [key, value] entries; a leaf's value is its rows.
  const root = d3.hierarchy([null, d3.group(rows, ...levels)], ([, v]) => (v instanceof Map ? [...v] : null))
    .sum(([, v]) => (Array.isArray(v) ? d3.sum(v, m.mix) : 0))
    .sort((a, c) => c.value - a.value);
  const R = Math.min(width, height) / 2 - 6;
  // y runs in depth units; depth 0 is the hole in the middle, for the total.
  d3.partition().size([2 * Math.PI, root.height + 1])(root);
  const hole = R * 0.3;
  const ring = y => hole + ((y - 1) / root.height) * (R - hole);
  const arc = d3.arc().startAngle(d => d.x0).endAngle(d => d.x1).padAngle(0.006).padRadius(R / 2)
    .innerRadius(d => ring(d.y0) + 1).outerRadius(d => ring(d.y1) - 1).cornerRadius(2);
  const kind = d => (builds.size > 1 ? ['root', 'build', 'tsum', 'items'] : ['root', 'tsum', 'items'])[d.depth];
  const tsumOf = d => (kind(d) === 'tsum' ? d.data[0] : kind(d) === 'items' ? d.parent.data[0] : null);
  const buildName = bd => ({global: 'INTL', jp: 'JP'}[bd] || 'Game not recorded');
  // Games are not Tsums, so they get muted tones of their own.
  const buildColor = bd => css({global: '--build-intl', jp: '--build-jp'}[bd] || '--build-none');
  const label = d => ({build: buildName(d.data[0]), tsum: ctx.nameOf(d.data[0]) || 'Not identified', items: itemsLabel(d.data[0])}[kind(d)]);
  const g = svg.append('g').attr('transform', `translate(${width / 2},${height / 2})`);
  const nodes = root.descendants().filter(d => d.depth);
  const paths = g.selectAll('path').data(nodes).join('path').attr('d', arc)
    .attr('fill', d => (kind(d) === 'build' ? buildColor(d.data[0]) : ctx.colorOf(tsumOf(d))))
    .attr('fill-opacity', d => (kind(d) === 'items' ? 0.55 : 1));
  hoverable(paths, d => {
    const t = tsumOf(d);
    return [[...(t ? [sw(ctx.colorOf(t))] : []), b(d.ancestors().reverse().slice(1).map(label).join(' › '))],
      [`${m.fmt(d.value)} ${m.name()} · `, b(pct(d.value / root.value))],
      ...(kind(d) === 'items' ? [rateLine(d.data[1])] : [])];
  }, d => tsumOf(d) && (e => ctx.onPick(tsumOf(d), e)));
  // Tsum portraits sit on their ring where the arc is long enough.
  for (const d of nodes) {
    const a = (d.x0 + d.x1) / 2, rr = (ring(d.y0) + ring(d.y1)) / 2;
    const cx = Math.sin(a) * rr, cy = -Math.cos(a) * rr;
    const room = Math.min((ring(d.y1) - ring(d.y0)) / 2 - 3, ((d.x1 - d.x0) * rr) / 2 - 3);
    if (kind(d) === 'tsum' && room >= 9) portrait(g, d.data[0], label(d), Math.min(18, room), cx, cy);
  }
  g.append('text').attr('class', 'center-value').attr('text-anchor', 'middle').attr('dy', '0.1em').text(metric === 'time' ? fmtRate(root.value) : compact.format(root.value));
  g.append('text').attr('class', 'center-label').attr('text-anchor', 'middle').attr('dy', '1.7em').text(m.name());
  const games = builds.size > 1 ? root.children.map(d => ({label: label(d), color: buildColor(d.data[0]), value: pct(d.value / root.value)})) : [];
  const tsumNodes = root.descendants().filter(d => kind(d) === 'tsum');
  const byTsum = d3.rollups(tsumNodes, ds => d3.sum(ds, d => d.value), d => d.data[0]).sort((a, c) => c[1] - a[1]).slice(0, 8);
  return [...games, ...byTsum.map(([id, v]) => ({id, label: ctx.nameOf(id) || 'Not identified', color: ctx.colorOf(id), value: pct(v / root.value)}))];
}

function rateLine(rows) {
  const coins = rows.reduce((s, r) => s + (r.rateCoins ?? 0), 0), secs = rows.reduce((s, r) => s + (r.rateSeconds ?? 0), 0);
  const n = rows.reduce((s, r) => s + r.rounds, 0), withCoins = rows.reduce((s, r) => s + r.coinRounds, 0);
  const avg = withCoins ? rows.reduce((s, r) => s + (r.coins ?? 0), 0) / withCoins : null;
  return [`${fmt(n)} rounds · average ${fmt(avg)} ${U}${secs ? ` · ${fmtRate(coins / secs)}/s` : ''}`];
}

/** 'donut' by Tsum, or 'sunburst' by game, Tsum and items (rows are then the summary's mix). */
export function drawShare(container, view, rows, ctx, metric) {
  return view === 'sunburst' ? drawSunburst(container, rows, ctx, metric) : drawDonut(container, rows, ctx, metric);
}

// ---- Radial rings: coins by boost items used ----

const ITEM_METRIC = {
  exp: {get: s => (s.expSeconds ? (s.expCoins / s.expSeconds) * 3600 : null), fmt: v => `${fmt(v)}/h`},
  rate: {get: s => (s.secs ? s.rateCoins / s.secs : null), fmt: v => `${fmtRate(v)}/s`},
  hour: {get: s => (s.secs ? (s.rateCoins / s.secs) * 3600 : null), fmt: v => `${fmt(v)}/h`},
  avg: {get: s => (s.coinRounds ? s.coins / s.coinRounds : null), fmt: v => fmt(v)},
  rounds: {get: s => s.rounds, fmt: v => fmt(v)},
};

/** Horizontal bars, one per item set, longest first; the box scrolls when they don't fit. */
export function drawItems(container, mix, metric) {
  return drawRanked(container, mix, r => r.items, itemsLabel, metric);
}

/** The same, one bar per chains-per-scan × max-chain pair (summary.go: ChainStat), every Tsum's rounds of it together. */
export function drawChains(container, chains, metric) {
  return drawRanked(container, chains, r => `${r.scan},${r.chain}`, k => chainsLabel(...k.split(',')), metric);
}

/** One bar per key of rows (summed over the rest: Tsums, builds), best by the metric first; label names a key. */
function drawRanked(container, data, keyOf, label, metric) {
  const m = ITEM_METRIC[metric] || ITEM_METRIC.rate;
  let groups = [...d3.rollup(data, rs => ({
    rounds: d3.sum(rs, r => r.rounds), coins: d3.sum(rs, r => r.coins ?? 0), coinRounds: d3.sum(rs, r => r.coinRounds),
    rateCoins: d3.sum(rs, r => r.rateCoins ?? 0), secs: d3.sum(rs, r => r.rateSeconds ?? 0), tsums: new Set(rs.map(r => r.tsum)).size,
    expCoins: d3.sum(rs, r => r.expCoins ?? 0), expSeconds: d3.sum(rs, r => r.expSeconds ?? 0),
  }), keyOf)].map(([key, s]) => ({key, ...s})).filter(s => m.get(s) !== null)
    .sort((a, c) => m.get(c) - m.get(a));
  const every = groups.length;
  groups = shownRows(container, groups);
  // A phone puts each label on its own line over its bar: in a gutter, item sets that differ only
  // at their end were cut to the same words.
  const stacked = phoneList(container);
  const rowH = stacked ? 46 : ROW_H, top = stacked ? 16 : 0;
  const left = stacked ? 4 : Math.min(240, container.clientWidth * 0.45);
  const f = frame(container, {top: 4, right: 64, bottom: 24, left}, groups.length * rowH + 28, {all: every, shown: groups.length});
  const {g, inner} = f;
  if (!groups.length) return empty(f);
  const h = groups.length * rowH;
  const y = d3.scaleBand().domain(groups.map(s => s.key)).range([0, h]).padding(stacked ? 0.1 : 0.2);
  const barH = y.bandwidth() - top;
  // Expected coins an hour, item costs taken off, can be below nothing: those bars run left of 0.
  const x = d3.scaleLinear().domain([Math.min(0, d3.min(groups, m.get)), Math.max(0, d3.max(groups, m.get))]).nice().range([0, inner.w]);
  const x0 = x(0);
  g.append('g').attr('class', 'grid').attr('transform', `translate(0,${h})`).call(d3.axisBottom(x).ticks(5).tickSize(-h).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${h})`)
    .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(inner.w / 80))).tickFormat(v => compact.format(v)).tickSizeOuter(0));
  const rows = g.append('g').selectAll('g').data(groups).join('g').attr('transform', s => `translate(0,${y(s.key)})`);
  hoverable(rows, s => [[b(label(s.key))], [`${fmt(s.rounds)} rounds`, s.tsums > 1 ? ` of ${fmt(s.tsums)} Tsums` : ''],
    ['Average ', b(fmt(s.coinRounds ? s.coins / s.coinRounds : null)), ` ${U}`],
    [b(fmtRate(s.secs ? s.rateCoins / s.secs : null)), ` ${U}/s`],
    ...(s.expSeconds ? [[b(fmt((s.expCoins / s.expSeconds) * 3600)), ' expected coins/h']] : [])]);
  rows.append('rect').attr('x', -left).attr('width', inner.w + left + 60).attr('height', y.bandwidth()).attr('fill', 'transparent');
  rows.append('rect').attr('y', top).attr('height', barH)
    .attr('x', s => Math.min(x0, x(m.get(s)))).attr('width', s => Math.max(2, Math.abs(x(m.get(s)) - x0)))
    .attr('rx', Math.min(4, barH / 2)).attr('fill', css(U === 'medals' && metric !== 'exp' ? '--medal' : '--coin'));
  // A figure goes right of its bar, or right of 0 for a bar below nothing, never into the names.
  rows.append('text').attr('x', s => Math.max(x0, x(m.get(s))) + 6).attr('y', top + barH / 2).attr('dy', '0.35em').attr('class', 'value-label')
    .text(s => m.fmt(m.get(s)));
  const maxChars = Math.max(8, Math.floor(((stacked ? inner.w + 60 : left) - 12) / 7));
  rows.append('text').attr('x', stacked ? 0 : -8).attr('y', stacked ? 12 : y.bandwidth() / 2).attr('dy', stacked ? null : '0.35em')
    .attr('text-anchor', stacked ? 'start' : 'end').attr('class', 'tick-label')
    .text(s => { const n = label(s.key); return n.length > maxChars ? n.slice(0, maxChars - 1) + '…' : n; });
  return [];
}

// ---- Coin histogram, stacked by Tsum ----

export function drawHistogram(container, hist, totals, ctx) {
  const f = frame(container, {top: 34, right: 16, bottom: 26, left: 44});
  const {g, inner} = f;
  if (!hist.bins.length) return empty(f, ctx?.noSpreads || undefined);
  const w = hist.width;
  const top = topKeys(hist.bins.map(bn => bn.tsum), id => d3.sum(hist.bins.filter(bn => bn.tsum === id), bn => bn.rounds), 7, ctx);
  const byBin = d3.rollup(hist.bins, bs => {
    const o = {};
    for (const bn of bs) o[top.keyOf(bn.tsum)] = (o[top.keyOf(bn.tsum)] || 0) + bn.rounds;
    return o;
  }, bn => bn.from);
  const pts = [...byBin].map(([from, o]) => ({from, ...Object.fromEntries(top.keys.map(k => [k, o[k] || 0]))})).sort((a, c) => a.from - c.from);
  const series = d3.stack().keys(top.keys)(pts);
  const x = d3.scaleLinear().domain([pts[0].from, pts.at(-1).from + w]).range([0, inner.w]);
  const y = d3.scaleLinear().domain([0, d3.max(series.at(-1), s => s[1])]).nice().range([inner.h, 0]);
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`)
    .call(d3.axisBottom(x).tickValues(x.ticks(Math.max(2, Math.floor(inner.w / 70))).filter(v => hist.cap === null || x(hist.cap) - x(v) > 34))
      .tickFormat(v => compact.format(v)).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(v => compact.format(v)).tickSizeOuter(0));
  const bw = Math.max(1, x(w) - x(0) - 2);
  g.append('g').selectAll('g').data(series).join('g').attr('fill', s => top.color(s.key))
    .selectAll('rect').data(s => s).join('rect')
    .attr('x', s => x(s.data.from) + 1).attr('width', bw)
    .attr('y', s => y(s[1]) + (s[1] > s[0] ? 1 : 0)).attr('height', s => Math.max(0, y(s[0]) - y(s[1]) - 2)).attr('rx', Math.min(3, bw / 4));
  const hit = g.append('g').selectAll('rect').data(pts).join('rect').attr('x', p => x(p.from)).attr('width', Math.max(1, x(w) - x(0)))
    .attr('height', inner.h).attr('fill', 'transparent');
  // The last bucket holds every round at or over the cap.
  const range = p => (hist.cap !== null && p.from >= hist.cap ? `${fmt(hist.cap)} ${U} or more` : `${fmt(p.from)}–${fmt(p.from + w - 1)} ${U}`);
  if (hist.cap !== null) {
    g.append('text').attr('class', 'value-label').attr('x', x(hist.cap) + (x(w) - x(0)) / 2).attr('y', inner.h + 20)
      .attr('text-anchor', 'middle').text(`${compact.format(hist.cap)}+`);
  }
  hoverable(hit, p => [[b(range(p))], [b(fmt(top.keys.reduce((s, k) => s + p[k], 0))), ' rounds'], ...stackLines(top, p)]);
  // Reference lines: median, average and the 90th percentile, labelled once.
  const marks = [['median', totals.medianCoins], ['avg', totals.avgCoins], ['p90', totals.p90Coins]]
    .filter(([, v]) => v !== null && (hist.cap === null || v < hist.cap));
  let lastX = -Infinity, row = 0;
  for (const [name, v] of marks.sort((a, c) => a[1] - c[1])) {
    const px = x(v);
    row = px - lastX < 80 ? row + 1 : 0;
    lastX = px;
    g.append('line').attr('x1', px).attr('x2', px).attr('y1', -18 + row * 12).attr('y2', inner.h).attr('class', 'ref-line').style('pointer-events', 'none');
    g.append('text').attr('class', 'ref-label').attr('x', px + 4).attr('y', -22 + row * 12).attr('text-anchor', 'start')
      .text(`${name} ${name === 'avg' ? '' : ap(ctx)}${compact.format(v)}`);
  }
  return keyLegend(top);
}

// ---- The +Coin item's coin bonus ----

/**
 * The commonly cited odds of each +Coin multiplier, as shares of rounds. They
 * leave 4× out and add up to 98.91 %; a multiplier without one gets no marker.
 */
export const BONUS_ODDS = new Map([[1.1, 0.283], [1.3, 0.414], [1.5, 0.248], [2, 0.0288], [2.5, 0.0036], [3, 0.0031],
  [5, 0.0021], [6, 0.0037], [11, 0.0013], [21, 0.001], [51, 0.0005]]);

/** A share to two significant figures under 1 %, so the rare multipliers do not read 0 %. */
const sharePct = v => `${v < 0.01 ? v * 100 < 0.1 ? (v * 100).toPrecision(1) : (v * 100).toPrecision(2) : (v * 100).toFixed(1)}%`;
const timesLabel = t => `${t}×`;
/** 11× and over: the jackpots (queries.go: JackpotTimes). */
const isJackpotTier = t => t > 10;

/** Rows of {times, rounds, base, extra} summed per multiplier, least first. */
export function bonusTiers(rows) {
  return [...d3.rollup(rows, rs => ({rounds: d3.sum(rs, r => r.rounds), base: d3.sum(rs, r => r.base), extra: d3.sum(rs, r => r.extra)}), r => r.times)]
    .map(([times, s]) => ({times, ...s})).sort((a, c) => a.times - c.times);
}

/**
 * bonus: the summary's {tsums, daily, all} (summary.go: CoinBonus). view:
 * 'tiers' a column per multiplier against all time and the cited odds, by
 * metric ('rounds' or 'extra', the coins the bonus added); 'time' the bonus
 * per day; 'waterfall' base coins up to final coins, a step per multiplier;
 * 'tsums' each Tsum's multipliers, to see whether they are luck alone.
 */
export function drawBonus(container, view, bonus, metric, ctx) {
  if (view === 'time') return drawBonusDays(container, bonus.daily);
  if (view === 'waterfall') return drawBonusWaterfall(container, bonusTiers(bonus.tsums));
  if (view === 'tsums') return drawBonusTsums(container, bonus, ctx);
  return drawBonusTiers(container, bonusTiers(bonus.tsums), bonusTiers(bonus.all), metric);
}

function drawBonusTiers(container, tiers, all, metric) {
  const f = frame(container, {top: 24, right: 12, bottom: 26, left: 44});
  const {g, inner} = f;
  const extra = metric === 'extra';
  // Each set's shares by multiplier: of its rounds, or of the coins its bonus added.
  const shares = set => {
    const total = d3.sum(set, s => (extra ? s.extra : s.rounds));
    return new Map(set.map(s => [s.times, total ? (extra ? s.extra : s.rounds) / total : 0]));
  };
  const mine = shares(tiers), base = shares(all);
  // The odds as coins added: each multiplier's chance times what it adds.
  const oddsWeight = [...BONUS_ODDS].reduce((n, [t, p]) => n + p * (extra ? t - 1 : 1), 0);
  const odds = new Map([...BONUS_ODDS].map(([t, p]) => [t, p * (extra ? t - 1 : 1) / oddsWeight]));
  const rounds = d3.sum(tiers, s => s.rounds), allRounds = d3.sum(all, s => s.rounds);
  if (!rounds) return empty(f, 'No +Coin rounds match these filters');
  const byTimes = new Map(tiers.map(s => [s.times, s]));
  const domain = [...new Set([...tiers, ...all].map(s => s.times).concat([...BONUS_ODDS.keys()]))].sort((a, c) => a - c);
  const x = d3.scaleBand().domain(domain).range([0, inner.w]).padding(0.14);
  const y = d3.scaleLinear().domain([0, d3.max([...mine.values(), ...base.values(), ...odds.values()])]).nice().range([inner.h, 0]);
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`)
    .call(d3.axisBottom(x).tickFormat(timesLabel).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(d3.format('.0%')).tickSizeOuter(0));
  const bw = x.bandwidth(), inset = bw * 0.2;
  const cols = g.append('g').selectAll('g').data(domain).join('g').attr('transform', t => `translate(${x(t)},0)`);
  cols.append('rect').attr('width', bw).attr('y', -20).attr('height', inner.h + 20).attr('fill', 'transparent');
  const top = v => Math.min(y(v), inner.h - 2), height = v => Math.max(2, inner.h - y(v));
  // All time behind, full width; this filter in front, narrower; the odds a rule across.
  cols.filter(t => base.has(t)).append('rect').attr('width', bw).attr('rx', Math.min(4, bw / 4))
    .attr('y', t => top(base.get(t))).attr('height', t => height(base.get(t))).attr('fill', css('--faint')).attr('fill-opacity', 0.35);
  cols.filter(t => mine.has(t)).append('rect').attr('x', inset).attr('width', bw - 2 * inset).attr('rx', Math.min(4, bw / 4))
    .attr('y', t => top(mine.get(t))).attr('height', t => height(mine.get(t))).attr('fill', css('--coin'));
  cols.filter(t => odds.has(t)).append('line').attr('x1', -1).attr('x2', bw + 1).attr('y1', t => y(odds.get(t))).attr('y2', t => y(odds.get(t)))
    .attr('stroke', css('--ink')).attr('stroke-width', 2).attr('stroke-linecap', 'round');
  if (bw >= 30) {
    const peak = t => Math.min(...[mine, base, odds].filter(m => m.has(t)).map(m => y(m.get(t))), inner.h - 2);
    cols.filter(t => mine.has(t)).append('text').attr('class', 'value-label').attr('x', bw / 2).attr('y', t => peak(t) - 5)
      .attr('text-anchor', 'middle').text(t => sharePct(mine.get(t)));
  }
  const what = extra ? 'of the coins added' : 'of rounds';
  hoverable(cols, t => {
    const s = byTimes.get(t);
    return [[b(`${timesLabel(t)} coin bonus`)],
      s ? [b(fmt(s.rounds)), ` rounds · ${sharePct(mine.get(t))} ${what}`] : ['None in this filter'],
      ...(s && !extra && s.rounds < rounds ? [[`1 in ${fmt(rounds / s.rounds)} rounds`]] : []),
      ...(s ? [[b(fmt(s.extra)), ' coins added · ', b(fmt(s.extra / s.rounds)), ' a round']] : []),
      [sw(css('--faint')), 'All time ', b(base.has(t) ? sharePct(base.get(t)) : '—'), dim(` of ${fmt(allRounds)}`)],
      [sw(css('--ink')), 'Cited odds ', b(odds.has(t) ? sharePct(odds.get(t)) : 'none given')]];
  });
  return [{label: 'This filter', color: css('--coin')}, {label: 'All time', color: css('--faint')}, {label: 'Commonly cited odds', color: css('--ink')}];
}

/** The bonus over base coins per day, with and without the 11×-and-over rounds, and the filter's own. */
function drawBonusDays(container, daily) {
  const f = frame(container, {top: 12, right: 16, bottom: 26, left: 44});
  const {g, inner} = f;
  const pts = [...d3.group(daily, r => r.day)].map(([day, rs]) => {
    const jp = rs.filter(r => isJackpotTier(r.times));
    const base = d3.sum(rs, r => r.base), extra = d3.sum(rs, r => r.extra);
    const jpBase = d3.sum(jp, r => r.base), jpExtra = d3.sum(jp, r => r.extra);
    return {day, date: parseDay(day), rounds: d3.sum(rs, r => r.rounds), jackpots: d3.sum(jp, r => r.rounds), base, extra,
      lift: base ? extra / base : null, steady: base > jpBase ? (extra - jpExtra) / (base - jpBase) : null};
  }).filter(p => p.lift !== null).sort((a, c) => a.date - c.date);
  if (!pts.length) return empty(f, 'No +Coin rounds match these filters');
  const avg = d3.sum(pts, p => p.extra) / d3.sum(pts, p => p.base);
  const x = dayScale(f, pts);
  const y = d3.scaleLinear().domain([0, Math.max(avg, d3.max(pts, p => Math.max(p.lift, p.steady ?? 0))) * 1.05]).nice().range([inner.h, 0]);
  dayAxes(f, x, y, d3.format('.0%'));
  g.append('line').attr('class', 'ref-line').attr('x1', 0).attr('x2', inner.w).attr('y1', y(avg)).attr('y2', y(avg)).attr('stroke-dasharray', '4 4');
  g.append('text').attr('class', 'ref-label').attr('x', 4).attr('y', y(avg) - 5).attr('text-anchor', 'start').text(`avg ${pct(avg)}`);
  bandLine(f, pts.filter(p => p.steady !== null), x, y, css('--score'), {mid: p => p.steady});
  bandLine(f, pts, x, y, css('--coin'), {mid: p => p.lift});
  dayHover(f, x, pts, (p, e) => showTip([[b(dayLabel.format(p.date))], [`${fmt(p.rounds)} rounds with +Coin`],
    [sw(css('--coin')), 'Bonus ', b(pct(p.lift)), ' of base coins'],
    [sw(css('--score')), 'Without 11× and over ', b(pct(p.steady))],
    ...(p.jackpots ? [[b(fmt(p.jackpots)), ` at 11× or more`]] : [])], e));
  return [{label: 'Every +Coin round', color: css('--coin')}, {label: 'Without 11× and over', color: css('--score')}];
}

/** Base coins, a step per multiplier of the coins it added, and the final coins they make. */
function drawBonusWaterfall(container, tiers) {
  const f = frame(container, {top: 24, right: 12, bottom: 26, left: 52});
  const {g, inner} = f;
  if (!tiers.length) return empty(f, 'No +Coin rounds match these filters');
  const base = d3.sum(tiers, s => s.base), final = base + d3.sum(tiers, s => s.extra);
  let at = base;
  const steps = [{key: 'Base', from: 0, to: base, kind: 'total'},
    ...tiers.filter(s => s.extra > 0).map(s => ({key: timesLabel(s.times), from: at, to: (at += s.extra), kind: 'step', s})),
    {key: 'Final', from: 0, to: final, kind: 'total'}];
  const x = d3.scaleBand().domain(steps.map(s => s.key)).range([0, inner.w]).padding(0.2);
  const y = d3.scaleLinear().domain([0, final]).nice().range([inner.h, 0]);
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`).call(d3.axisBottom(x).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(v => compact.format(v)).tickSizeOuter(0));
  const bw = x.bandwidth();
  // A rule from each bar's top to the next one's foot.
  g.append('g').selectAll('line').data(steps.slice(0, -1)).join('line').attr('class', 'ref-line')
    .attr('x1', s => x(s.key) + bw).attr('x2', s => x(s.key) + x.step()).attr('y1', s => y(s.to)).attr('y2', s => y(s.to)).style('pointer-events', 'none');
  const cols = g.append('g').selectAll('g').data(steps).join('g').attr('transform', s => `translate(${x(s.key)},0)`);
  cols.append('rect').attr('width', bw).attr('y', -20).attr('height', inner.h + 20).attr('fill', 'transparent');
  cols.append('rect').attr('width', bw).attr('rx', Math.min(4, bw / 4)).attr('y', s => Math.min(y(s.to), y(s.from) - 2))
    .attr('height', s => Math.max(2, y(s.from) - y(s.to))).attr('fill', s => css(s.kind === 'step' ? '--coin' : '--faint'))
    .attr('fill-opacity', s => (s.kind === 'step' ? 1 : 0.6));
  if (bw >= 30) {
    cols.append('text').attr('class', 'value-label').attr('x', bw / 2).attr('y', s => Math.min(y(s.to), y(s.from) - 2) - 5).attr('text-anchor', 'middle')
      .text(s => (s.kind === 'step' ? `+${compact.format(s.to - s.from)}` : compact.format(s.to)));
  }
  hoverable(cols, s => (s.kind === 'step'
    ? [[b(`${s.key} coin bonus`)], [b(`+${fmt(s.s.extra)}`), ` coins · ${pct(s.s.extra / (final - base))} of the bonus`],
      [`${fmt(s.s.rounds)} rounds · `, b(fmt(s.s.extra / s.s.rounds)), ' a round']]
    : [[b(s.key === 'Base' ? 'Base coins' : 'Final coins')], [b(fmt(s.to)), ' coins'],
      ...(s.key === 'Final' ? [['The bonus added ', b(pct((final - base) / base))]] : [])]));
  return [];
}

/** The multipliers grouped for the per-Tsum stacks, least first. */
const BONUS_GROUPS = [['1.1× or less', t => t <= 1.1], ['1.3×', t => t === 1.3], ['1.5×', t => t === 1.5], ['2×', t => t === 2],
  ['2.5–6×', t => t >= 2.5 && t <= 6], ['11× and over', isJackpotTier]];
/** Rounds with +Coin a Tsum needs to get a row. */
export const BONUS_TSUM_ROUNDS = 50;

/** A 100 % bar per Tsum of its multipliers, under the cited odds and all time; a Tsum's should look like them. */
function drawBonusTsums(container, bonus, ctx) {
  const rowOf = (key, label, tiers, id = null) => {
    const rounds = d3.sum(tiers, s => s.rounds);
    return {key, label, id, rounds, lift: d3.sum(tiers, s => s.base) ? d3.sum(tiers, s => s.extra) / d3.sum(tiers, s => s.base) : null,
      shares: BONUS_GROUPS.map(([, has]) => (rounds ? d3.sum(tiers.filter(s => has(s.times)), s => s.rounds) / rounds : 0))};
  };
  const oddsTotal = d3.sum(BONUS_ODDS.values());
  const odds = {key: 'odds', label: 'Cited odds', id: null, rounds: null,
    lift: d3.sum([...BONUS_ODDS], ([t, p]) => p * (t - 1)) / oddsTotal,
    shares: BONUS_GROUPS.map(([, has]) => d3.sum([...BONUS_ODDS].filter(([t]) => has(t)), ([, p]) => p) / oddsTotal)};
  const tsums = [...d3.group(bonus.tsums, r => r.tsum)].map(([id, rs]) => rowOf(id, ctx.nameOf(id) || 'Not identified', rs, id))
    .filter(r => r.rounds >= BONUS_TSUM_ROUNDS).sort((a, c) => c.rounds - a.rounds);
  const every = [odds, rowOf('all', 'All time', bonus.all), ...tsums];
  const rows = shownRows(container, every);
  const left = Math.min(200, container.clientWidth * 0.38);
  const f = frame(container, {top: 4, right: 56, bottom: 8, left}, rows.length * ROW_H + 12, {all: every.length, shown: rows.length});
  const {g, inner} = f;
  if (!tsums.length) return empty(f, `No Tsum has ${BONUS_TSUM_ROUNDS} +Coin rounds in these filters`);
  const y = d3.scaleBand().domain(rows.map(r => r.key)).range([0, rows.length * ROW_H]).padding(0.22);
  const x = d3.scaleLinear().domain([0, 1]).range([0, inner.w]);
  const coin = css('--coin');
  const color = i => d3.interpolateRgb(css('--panel'), coin)(0.3 + 0.7 * i / (BONUS_GROUPS.length - 1));
  const rg = g.append('g').selectAll('g').data(rows).join('g').attr('transform', r => `translate(0,${y(r.key)})`);
  rg.append('rect').attr('x', -left).attr('width', inner.w + left + 50).attr('height', y.bandwidth()).attr('fill', 'transparent');
  rg.each(function (r) {
    let at = 0;
    r.shares.forEach((v, i) => {
      const w = x(v);
      if (w > 0) {
        d3.select(this).append('rect').attr('x', x(at) + (at ? 1 : 0)).attr('width', Math.max(1, w - (at ? 2 : 0)))
          .attr('height', y.bandwidth()).attr('rx', 3).attr('fill', color(i));
        if (w > 38) {
          d3.select(this).append('text').attr('x', x(at) + w / 2).attr('y', y.bandwidth() / 2).attr('dy', '0.35em').attr('text-anchor', 'middle')
            .attr('class', 'value-label').style('fill', i >= 3 ? css('--accent-ink') : null).text(`${Math.round(v * 100)}%`);
        }
      }
      at += v;
    });
  });
  rg.append('text').attr('x', inner.w + 6).attr('y', y.bandwidth() / 2).attr('dy', '0.35em').attr('class', 'value-label').text(r => `+${pct(r.lift)}`);
  const maxChars = Math.max(8, Math.floor((left - 12) / 7));
  rg.append('text').attr('x', -8).attr('y', y.bandwidth() / 2).attr('dy', '0.35em').attr('text-anchor', 'end').attr('class', 'tick-label')
    .style('font-weight', r => (r.id ? null : 800))
    .text(r => (r.label.length > maxChars ? r.label.slice(0, maxChars - 1) + '…' : r.label));
  hoverable(rg, r => [[b(r.label)], r.rounds === null ? ['The commonly cited odds'] : [`${fmt(r.rounds)} rounds with +Coin`],
    ['Bonus ', b(pct(r.lift)), ' of base coins'],
    ...BONUS_GROUPS.map(([name], i) => [sw(color(i)), `${name} `, b(sharePct(r.shares[i]))])], r => (r.id ? e => ctx.onPick(r.id, e) : null));
  return BONUS_GROUPS.map(([label], i) => ({label, color: color(i)}));
}

// ---- One Tsum's coins per round, a line per skill level ----

/**
 * bins: [{skill, from, rounds}] on hist's buckets. Each skill level is a line of
 * its share of rounds per bucket, so levels with more rounds do not tower over
 * the rest. Levels with fewer than few rounds are left out. Skill levels are
 * ordered, so they are one hue, lightest for the lowest.
 */
/**
 * One hue per skill level, cool to warm as the level rises, the same for a level
 * on every Tsum and in every theme, and far enough apart to tell side by side
 * on light and dark panels. A level past the list, or one not recorded, is grey.
 */
const LEVEL_COLORS = ['#3d7bff', '#17b6c9', '#3cb853', '#d9a400', '#ff7a1a', '#ec2f6c', '#a35bff', '#8d6e63', '#5d6bd6'];
const levelColor = skill => LEVEL_COLORS[Number(skill) - 1] ?? '#8a8f98';

export function drawSkillSpread(container, bins, hist, few = 20) {
  const f = frame(container, {top: 16, right: 16, bottom: 26, left: 44});
  const {g, inner} = f;
  const w = hist.width;
  const bySkill = d3.group(bins, bn => bn.skill);
  const skills = [...bySkill].map(([skill, bs]) => ({skill, total: d3.sum(bs, bn => bn.rounds), at: new Map(bs.map(bn => [bn.from, bn.rounds]))}))
    .filter(s => s.total >= few).sort((a, c) => Number(a.skill) - Number(c.skill) || a.skill.localeCompare(c.skill));
  if (skills.length < 2) return empty(f, 'Needs two skill levels with 20 rounds or more');
  const froms = [...new Set(bins.map(bn => bn.from))].sort((a, c) => a - c);
  const steps = d3.range(froms[0], froms.at(-1) + w, w);
  const lines = skills.map(s => ({...s, color: levelColor(s.skill), pts: steps.map(from => ({from, n: s.at.get(from) || 0, share: (s.at.get(from) || 0) / s.total}))}));
  const x = d3.scaleLinear().domain([steps[0], steps.at(-1) + w]).range([0, inner.w]);
  const y = d3.scaleLinear().domain([0, d3.max(lines, l => d3.max(l.pts, p => p.share))]).nice().range([inner.h, 0]);
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`)
    .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(inner.w / 70))).tickFormat(v => compact.format(v)).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(v => pct(v)).tickSizeOuter(0));
  const mid = p => x(p.from + w / 2);
  for (const l of lines) {
    g.append('path').datum(l.pts).attr('fill', 'none').attr('stroke', l.color).attr('stroke-width', 2.5)
      .attr('d', d3.line().x(mid).y(p => y(p.share)).curve(d3.curveMonotoneX));
  }
  // A label at each line's peak, when there are few enough lines to keep them apart.
  if (lines.length <= 4) {
    const placed = [];
    for (const l of lines) {
      const top = l.pts.reduce((a, p) => (p.share > a.share ? p : a));
      const lx = mid(top);
      let ly = y(top.share) - 6;
      // Step up past any label already placed close by.
      while (placed.some(([px, py]) => Math.abs(px - lx) < 56 && Math.abs(py - ly) < 14)) ly -= 14;
      placed.push([lx, ly]);
      g.append('text').attr('class', 'value-label').attr('x', lx).attr('y', ly).attr('text-anchor', 'middle').text(`SL${l.skill}`);
    }
  }
  const range = from => (hist.cap !== null && from >= hist.cap ? `${fmt(hist.cap)} ${U} or more` : `${fmt(from)}–${fmt(from + w - 1)} ${U}`);
  const rule = g.append('line').attr('y1', 0).attr('y2', inner.h).attr('stroke', css('--chart-rule')).style('display', 'none');
  g.append('rect').attr('width', inner.w).attr('height', inner.h).attr('fill', 'transparent')
    .on('pointermove', e => {
      const [mx] = d3.pointer(e);
      const i = Math.max(0, Math.min(steps.length - 1, Math.floor((x.invert(mx) - steps[0]) / w)));
      rule.attr('x1', mid({from: steps[i]})).attr('x2', mid({from: steps[i]})).style('display', null);
      showTip([[b(range(steps[i]))], ...[...lines].reverse().map(l => [sw(l.color), `SL${l.skill} `, b(pct(l.pts[i].share)), ` · ${fmt(l.pts[i].n)} rounds`])], e);
    })
    .on('pointerleave', () => { rule.style('display', 'none'); hideTip(); });
  return lines.map(l => ({label: `SL${l.skill} · ${fmt(l.total)} rounds`, color: l.color}));
}

// ---- Catalog: how long until every Tsum is maxed, at the player's pace ----

const MAX_DAYS = 3650; // past ten years, a line is cut at the edge
const finishLabel = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', year: 'numeric'});

/**
 * series: [{label, color, need, left, rate}] -- need is the full cost, left what
 * is still to earn, rate earned per day. Coins and medals differ in scale, so y
 * is the share of each one's cost still to earn.
 */
export function drawMaxOut(container, series) {
  const f = frame(container, {top: 22, right: 20, bottom: 26, left: 44});
  const {g, inner} = f;
  const live = series.filter(s => s.need > 0 && s.left > 0 && s.rate > 0)
    .map(s => ({...s, days: s.left / s.rate}));
  if (!live.length) return empty(f, 'Nothing left to earn, or no rounds to set a pace');
  const today = new Date();
  const span = Math.min(MAX_DAYS, Math.ceil(d3.max(live, s => s.days)) + 1);
  const x = d3.scaleTime().domain([today, d3.timeDay.offset(today, span)]).range([0, inner.w]);
  const y = d3.scaleLinear().domain([0, 1]).range([inner.h, 0]);
  // Evenly spaced date ticks: d3's own restart at each month and collide there.
  const n = Math.max(2, Math.min(span, Math.floor(inner.w / 90)));
  const ticks = d3.range(n + 1).map(i => d3.timeDay.offset(today, Math.round((span * i) / n)));
  g.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(5).tickSize(-inner.w).tickFormat(''));
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${inner.h})`)
    .call(d3.axisBottom(x).tickValues(ticks).tickFormat(d3.timeFormat(span > 300 ? '%b %Y' : '%b %-d')).tickSizeOuter(0));
  g.append('g').attr('class', 'axis').call(d3.axisLeft(y).ticks(5).tickFormat(v => `${Math.round(v * 100)}%`).tickSizeOuter(0));
  const share = (s, d) => Math.max(0, s.left - s.rate * d) / s.need;
  for (const s of live) {
    const end = Math.min(s.days, span);
    g.append('path').attr('fill', 'none').attr('stroke', s.color).attr('stroke-width', 2)
      .attr('d', d3.line()([[x(today), y(share(s, 0))], [x(d3.timeHour.offset(today, end * 24)), y(share(s, end))]]));
  }
  // Each finish date marked on the baseline and labelled above it, in the lowest
  // row where the label (measured, as set) clears every label already there.
  const placed = [];
  for (const s of [...live].sort((a, c) => a.days - c.days)) {
    if (s.days > span) continue;
    const px = x(d3.timeHour.offset(today, s.days * 24));
    g.append('circle').attr('cx', px).attr('cy', y(0)).attr('r', 4).attr('fill', css('--bg')).attr('stroke', s.color).attr('stroke-width', 2);
    const label = g.append('text').attr('class', 'value-label').attr('x', Math.min(px, inner.w)).attr('y', y(0) - 10)
      .attr('text-anchor', px > inner.w - 60 ? 'end' : 'middle').text(`${s.label} ${finishLabel.format(d3.timeHour.offset(today, s.days * 24))}`);
    const box = label.node().getBBox();
    const [x0, x1] = [box.x - 6, box.x + box.width + 6];
    let row = 0;
    while (placed.some(p => p.row === row && p.x0 < x1 && x0 < p.x1)) row++;
    placed.push({row, x0, x1});
    label.attr('y', y(0) - 10 - row * 16);
  }
  const pts = d3.range(span + 1).map(d => ({d, date: d3.timeDay.offset(today, d)}));
  dayHover(f, x, pts, (p, e) => showTip([[b(dayLabel.format(p.date))], ...live.map(s => [sw(s.color), `${s.label} still to earn `,
    b(fmt(Math.max(0, s.left - s.rate * p.d))), dim(` (${pct(share(s, p.d))})`)])], e));
  return live.map(s => ({label: s.label, color: s.color,
    value: s.days > MAX_DAYS ? 'over 10 years' : finishLabel.format(d3.timeHour.offset(today, s.days * 24))}));
}
