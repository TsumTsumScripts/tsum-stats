// Copy a stat container as an image: a compact card of the panel's figures,
// the Tsum it is about (portrait and name) when the page is about one, the
// filters in a line and the rounds counted. The page says what goes in the
// header and footer through the 'card' context (cardContext); a Chart keeps
// its draw function on its box (box.cardDraw) so the card draws it afresh at
// the card's width instead of shrinking the page's picture.
import {getContext, setContext} from 'svelte';
import {toBlob} from 'html-to-image';
import {refit} from './fit.js';
import {isGlobal} from './global/client.js';
import {isSnapshot} from './snapshot/client.js';
import {IMAGE_URL, fmt, initials} from './util.js';
import {toast} from './ui.svelte.js';

/** The card's width in CSS pixels; it is drawn at twice that. */
const CARD_W = 620;
/** Table rows and columns a card keeps. */
const MAX_ROWS = 10, MAX_COLS = 5;
/** Controls that do nothing in a picture. */
const DROP = '.copy-btn, .toggles, .seg, .table-tools, .pager, .col-menu, .expand-btn, .linkish.dim, .target, .refiled-switch, details:not([open]), input, select, textarea';

/**
 * Sets what a page's cards say: get() returns {tsum, build, unit, filters: [text], rounds}.
 * tsum is the one Tsum the page is about, or ''; build names it in that game;
 * unit is the primary stat's, 'coins' or 'medals', whose columns a cut table keeps.
 */
export const cardContext = get => setContext('card', get);
export const cardInfo = () => getContext('card');

/**
 * The Tsum art's origin answers CORS requests from any origin today, but that is
 * a CDN setting kept in no repo. So the stats server fetches the art for the page
 * (/api/stats/art/<id>, art.go); a snapshot, the global site and the GAP
 * Companion viewer have no server and ask the origin itself, and where the
 * origin refuses, the card shows initials.
 *
 * The fetch skips the browser cache: the page's own <img> loaded the same file
 * without an Origin, and that cached copy has no CORS headers (nor a Vary:
 * Origin to keep it apart), so a CORS fetch served from it fails.
 */
const [ART_PRE, ART_POST] = IMAGE_URL('\u0001').split(encodeURIComponent('\u0001'));
function viaServer(src) {
  if (isGlobal() || isSnapshot() || !src.startsWith(ART_PRE) || !src.endsWith(ART_POST)) return src;
  return `api/stats/art/${src.slice(ART_PRE.length, src.length - ART_POST.length)}`;
}

async function dataURL(src) {
  const res = await fetch(viaServer(src), {mode: 'cors', cache: 'reload'});
  if (!res.ok) throw new Error(String(res.status));
  const blob = await res.blob();
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = fail;
    r.readAsDataURL(blob);
  });
}

/** Every picture in node as a data URL; one that cannot be had is dropped (an avatar then shows its initials). */
async function inlineImages(node) {
  const imgs = [...node.querySelectorAll('img')].map(el => [el, el.getAttribute('src'), v => el.setAttribute('src', v)]);
  const svgImgs = [...node.querySelectorAll('image')].map(el => [el, el.getAttribute('href'), v => el.setAttribute('href', v)]);
  await Promise.all([...imgs, ...svgImgs].map(async ([el, src, set]) => {
    if (!src || src.startsWith('data:')) return;
    try {
      set(await dataURL(src));
      el.removeAttribute('loading');
    } catch {
      el.remove();
    }
  }));
}

/**
 * The panel's tables, cut to their first rows and to the columns that matter
 * most, kept in their order: the first (what the row is), the Tsum, the one
 * they are sorted by, the primary stat's own (cells classed primary), the rest
 * of its unit's (unit: 'coins' or 'medals', cells classed coin or medal), then
 * the rest from the left. Each kept cell carries its rank (data-cc-rank) for
 * fitTables. A note says how
 * many rows were left out, of the table's whole count (data-rows) when it is
 * paged. A column whose cells are controls (the compare ticks) goes, header
 * and all. Head to head keeps every row: they are its figures, not a list.
 */
function condenseTables(body, unit) {
  for (const table of body.querySelectorAll('table')) {
    const rows = [...table.tBodies].flatMap(b => [...b.rows]);
    const maxRows = table.classList.contains('versus') ? Infinity : MAX_ROWS;
    const cut = Math.max(rows.length, Number(table.dataset.rows) || 0) - maxRows;
    rows.slice(maxRows).forEach(r => r.remove());
    const first = table.tBodies[0]?.rows[0];
    const heads = table.tHead?.rows[0] ? [...table.tHead.rows[0].cells] : [];
    const n = Math.max(heads.length, first?.cells.length ?? 0);
    const cells = first ? [...first.cells] : [];
    const controls = new Set(cells.flatMap((c, i) => (c.classList.contains('pick') ? [i] : [])));
    const cols = [...Array(n).keys()].filter(i => !controls.has(i));
    const sorted = heads.findIndex(h => ['ascending', 'descending'].includes(h.getAttribute('aria-sort')));
    const unitCls = unit === 'medals' ? 'medal' : 'coin';
    const ranked = [
      cols[0],
      ...cols.filter(i => cells[i]?.querySelector('.tsum-cell')),
      ...(cols.includes(sorted) ? [sorted] : []),
      ...cols.filter(i => cells[i]?.classList.contains('primary')),
      ...cols.filter(i => cells[i]?.classList.contains(unitCls)),
      ...cols,
    ];
    const order = [...new Set(ranked)].slice(0, MAX_COLS);
    const keep = new Set(order);
    for (const r of table.rows) {
      // A row of one wide cell (an empty table's note) stays as it is.
      if (r.cells.length < n) continue;
      [...r.cells].forEach((c, i) => (keep.has(i) ? (c.dataset.ccRank = order.indexOf(i)) : c.remove()));
    }
    // A fixed layout's column widths go with their columns.
    const colEls = [...table.querySelectorAll(':scope > colgroup > col')];
    if (colEls.length === n) colEls.forEach((c, i) => !keep.has(i) && c.remove());
    if (cut > 0) {
      const td = table.tBodies[0].insertRow().insertCell();
      td.colSpan = keep.size;
      td.className = 'dim cc-more';
      td.textContent = `and ${fmt(cut)} more`;
    }
  }
}

/**
 * A cut table still wider than the card (long Tsum names, wide figures) loses
 * its least important column, by rank, until it fits; the first two stay.
 * Run once the card is in the page, so the table can be measured.
 */
function fitTables(body) {
  for (const table of body.querySelectorAll('table')) {
    for (;;) {
      if (table.offsetWidth <= body.clientWidth) break;
      const ranks = [...(table.tBodies[0]?.rows[0]?.cells ?? [])].map(c => Number(c.dataset.ccRank ?? -1));
      const worst = Math.max(...ranks);
      if (ranks.length <= 2 || worst < 2) break;
      table.querySelectorAll(`[data-cc-rank="${worst}"]`).forEach(c => c.remove());
      table.querySelectorAll('.cc-more').forEach(c => (c.colSpan -= 1));
    }
  }
}

/** The card's chart boxes, drawn again at the card's width from the page's own (box.cardDraw). */
function redrawCharts(body, from) {
  const originals = [...from.querySelectorAll('.chart')];
  [...body.querySelectorAll('.chart')].forEach((box, i) => {
    const src = originals[i]?.cardDraw;
    box.replaceChildren();
    if (!src) return;
    src.redraw(box);
    // A chart taller than its box (one row per Tsum) scrolls in the page; the card shows all of it.
    const svg = box.querySelector('svg');
    if (svg?.style.height) box.style.height = svg.style.height;
  });
}

/**
 * A chart drawn in rows from the top (items, ranked Tsums) fills only part of
 * its box; the card ends it below what was drawn instead of keeping the box's
 * empty height. Run once the card is in the page, so the shapes can be measured.
 */
function trimCharts(body) {
  for (const box of body.querySelectorAll('.chart')) {
    const svg = box.querySelector(':scope > svg');
    const vb = svg?.viewBox.baseVal;
    if (!vb?.height || !svg.children.length) continue;
    const r = svg.getBoundingClientRect();
    const bottom = Math.max(...[...svg.querySelectorAll('rect, text, line, path, circle, image')].map(c => c.getBoundingClientRect().bottom));
    const h = Math.ceil((bottom - r.top) * (vb.width / r.width) + 12);
    if (h >= vb.height - 24) continue;
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.width} ${h}`);
    svg.style.height = box.style.height = `${h}px`;
  }
}

/** What the charts' stylesheet rules set on svg shapes and text, which the picture library leaves out: copied onto each. */
const SVG_PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'opacity', 'display',
  'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-anchor', 'dominant-baseline', 'paint-order'];
function inlineSvgStyles(node) {
  for (const n of node.querySelectorAll('svg *')) {
    const cs = getComputedStyle(n);
    for (const p of SVG_PROPS) n.style.setProperty(p, cs.getPropertyValue(p));
  }
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function avatar(id, name) {
  const a = el('span', 'avatar lg');
  a.append(el('span', 'ini', initials(name)));
  const img = el('img');
  img.alt = '';
  img.src = IMAGE_URL(id);
  a.append(img);
  return a;
}

/** A stat container cloned for the card: no title row or frame, tables cut, controls gone. */
function cardBody(from, info) {
  // The panel's own title row is the card's head; its frame is the card's.
  const body = from.cloneNode(true);
  body.removeAttribute('id');
  body.removeAttribute('style');
  body.querySelector(':scope > .panel-head')?.remove();
  body.classList.remove('panel', 'expanded', 'anchor', 'wide');
  body.classList.add('cc-body');
  condenseTables(body, info.unit);
  body.querySelectorAll(DROP).forEach(n => n.remove());
  // A button is a span in the picture, keeping its class: a Tsum name's
  // (linkish, all: unset) stays plain text, and a row that is a button (the
  // best earners) keeps its layout instead of its parts stacking as blocks.
  body.querySelectorAll('button').forEach(b => {
    const s = el('span', b.getAttribute('class') ?? '');
    if (b.hasAttribute('style')) s.setAttribute('style', b.getAttribute('style'));
    s.append(...b.childNodes);
    b.replaceWith(s);
  });
  return body;
}

/** The footer: filters and rounds counted, then the brand line. */
function cardFoot(info) {
  const foot = el('div', 'cc-foot');
  foot.append(el('span', 'cc-filters', info.filters.filter(Boolean).join(' · ')));
  const rounds = el('span', 'cc-rounds');
  rounds.append(el('b', '', fmt(info.rounds ?? 0)), ` ${info.rounds === 1 ? 'round' : 'rounds'}`);
  foot.append(rounds);
  const brand = el('div', 'cc-brand', `${isGlobal() ? 'Tsum Tsum Global Stats' : 'Tsum Tsum Stats'} · ${new Date().toLocaleDateString(undefined, {dateStyle: 'medium'})}`);
  return [foot, brand];
}

/**
 * The card for a stat container: title, the cloned content (from), and what the
 * page's card context says. nameOf names the Tsum.
 */
function buildCard({title, sub, from, info, nameOf}) {
  // The views picked in the panel's own toggles (Ranked, Coins/s) say what its chart measures.
  sub ||= [...from.querySelectorAll(':scope > .panel-head .seg:not([hidden]) [aria-pressed="true"]')]
    .map(b => b.textContent.trim() || b.getAttribute('aria-label')).filter(Boolean).join(' · ');
  const card = el('div', 'copy-card');
  card.style.width = `${CARD_W}px`;
  const head = el('div', 'cc-head');
  if (info.tsum) head.append(avatar(info.tsum, nameOf(info.tsum)));
  const words = el('div', 'cc-title');
  if (info.tsum) words.append(el('div', 'cc-tsum', nameOf(info.tsum)));
  words.append(el('h2', '', title));
  if (sub) words.append(el('div', 'cc-sub', sub));
  head.append(words);

  const body = cardBody(from, info);

  const [foot, brand] = cardFoot(info);
  card.append(head, body, foot, brand);
  return {card, body};
}


/**
 * Every stat of a page in one tall card: the Tsum's name and facts, then each
 * section (the overview tiles, then each panel) under its own heading. Panels
 * that are hidden or still empty are left out. Each section's charts and
 * tables are fitted on their own, as in a single card.
 */
function buildFullCard({root, info, nameOf}) {
  const card = el('div', 'copy-card full');
  card.style.width = `${CARD_W}px`;
  const head = el('div', 'cc-head');
  if (info.tsum) head.append(avatar(info.tsum, nameOf(info.tsum)));
  const words = el('div', 'cc-title');
  words.append(el('div', 'cc-tsum', info.tsum ? nameOf(info.tsum) : 'Tsum Tsum'));
  words.append(el('h2', '', 'Everything'));
  head.append(words);
  card.append(head);
  const facts = root.querySelector('.tsum-facts')?.cloneNode(true);
  if (facts) {
    facts.querySelectorAll('[title]').forEach(n => n.removeAttribute('title'));
    card.append(facts);
    facts.classList.add('cc-facts');
  }

  const sections = [];
  for (const from of root.querySelectorAll(':scope > .tsum-overview, :scope > .panel:not(.tsum-head):not(.tsum-sticky), :scope > .charts > .panel')) {
    if (from.hidden || from.classList.contains('empty-state')) continue;
    const title = from.querySelector(':scope > .panel-head h2')?.textContent ?? '';
    const sub = from.querySelector(':scope > .panel-head .sub')?.textContent ?? '';
    const sec = el('section', 'cc-section');
    if (title) {
      const h = el('div', 'cc-sec-head');
      h.append(el('h3', '', title));
      if (sub) h.append(el('div', 'cc-sub', sub));
      sec.append(h);
    }
    const body = cardBody(from, info);
    sec.append(body);
    card.append(sec);
    sections.push({body, from});
  }
  const [foot, brand] = cardFoot(info);
  card.append(foot, brand);
  return {card, sections};
}

/**
 * The coin and medal icons drawn by ::before rules. The picture library copies a
 * pseudo-element's style as text and does not fetch the files it names, so the
 * card gets the same rules with the files as data URLs.
 */
let iconStyle = null;
async function icons() {
  if (iconStyle) return iconStyle;
  const [coin, medal] = await Promise.all(['img/coin.png', 'img/medal.png'].map(f => dataURL(new URL(f, document.baseURI).href).catch(() => 'none')));
  iconStyle = `.copy-card .kpi.coin .value::before, .copy-card .to-max b::before { background-image: url("${coin}"); }
.copy-card .kpi.medal .value::before, .copy-card .to-max.medals b::before { background-image: url("${medal}"); }`;
  return iconStyle;
}

/**
 * The page's web fonts as @font-face rules with the files inline, for the picture.
 * The picture library finds fonts itself, but it cannot follow a theme's
 * @import of its fonts (a relative URL: "Invalid base URL"), so a theme with
 * fonts of its own was drawn in a fallback font, wider than the one its rows
 * were measured in, and figures ran into each other. Only the faces the page
 * has loaded and the card uses go in. Kept per face, so a theme switch fetches
 * only its own files.
 */
const faceCache = new Map();
function fontFaces(sheets, out = []) {
  for (const s of sheets) {
    let rules;
    try {
      rules = s.cssRules;
    } catch {
      continue;
    }
    for (const r of rules) {
      if (r.type === CSSRule.IMPORT_RULE && r.styleSheet) fontFaces([r.styleSheet], out);
      else if (r.type === CSSRule.FONT_FACE_RULE) out.push(r);
    }
  }
  return out;
}
const unquote = f => f.trim().replace(/["']/g, '');
async function fontCSS(card) {
  const used = new Set();
  for (const n of [card, ...card.querySelectorAll('*')]) getComputedStyle(n).fontFamily.split(',').forEach(f => used.add(unquote(f)));
  const loaded = [...document.fonts].filter(f => f.status === 'loaded');
  const isLoaded = st => loaded.some(f => unquote(f.family) === unquote(st.fontFamily)
    && (f.unicodeRange || 'U+0-10FFFF').replace(/\s/g, '').toUpperCase() === (st.getPropertyValue('unicode-range') || 'U+0-10FFFF').replace(/\s/g, '').toUpperCase()
    && (f.style || 'normal') === (st.fontStyle || 'normal')
    && (f.weight || 'normal') === (st.fontWeight || 'normal'));
  const faces = fontFaces(document.styleSheets).filter(r => used.has(unquote(r.style.fontFamily)) && isLoaded(r.style));
  const texts = await Promise.all(faces.map(async r => {
    const base = r.parentStyleSheet?.href || document.baseURI;
    let text = r.cssText;
    for (const [whole, , src] of r.cssText.matchAll(/url\((["']?)([^"')]+)\1\)/g)) {
      if (src.startsWith('data:')) continue;
      const abs = new URL(src, base).href;
      if (!faceCache.has(abs)) faceCache.set(abs, dataURL(abs).catch(() => null));
      const data = await faceCache.get(abs);
      if (!data) return '';
      text = text.replace(whole, `url("${data}")`);
    }
    return text;
  }));
  return texts.filter(Boolean).join('\n');
}

/** A host off screen, in the page so the theme's tokens and fonts apply. */
async function host() {
  const h = el('div', 'cc-host');
  h.append(el('style', '', await icons()));
  document.body.append(h);
  return h;
}

/** The card as a PNG blob, built in a host off screen and removed after. */
async function render(opts) {
  const h = await host();
  try {
    const {card, body, sections} = opts.root ? buildFullCard(opts) : buildCard(opts);
    h.append(card);
    // A figure measured for the page's tile is measured again for the card's narrower one.
    card.querySelectorAll('.fit').forEach(refit);
    for (const {body: b, from} of sections ?? [{body, from: opts.from}]) {
      redrawCharts(b, from);
      trimCharts(b);
      fitTables(b);
    }
    await inlineImages(card);
    inlineSvgStyles(card);
    const blob = await toBlob(card, {pixelRatio: 2, fontEmbedCSS: await fontCSS(card)});
    if (!blob) throw new Error('nothing drawn');
    return blob;
  } finally {
    h.remove();
  }
}

/** Saves a PNG as a download named file.png. */
export function saveImage(blob, file) {
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${file || 'tsum-stats'}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The card as a PNG: the phone's preview (CopyButton) shares, copies or saves it from there. */
export const cardImage = opts => render(opts);

/**
 * Touch screens draw the card first and show it with Share, Copy and Save: a share has to
 * start from a tap of its own (iOS refuses one that waited for the picture), and some phone
 * browsers copy only text.
 */
export const previewFirst = () => matchMedia('(pointer: coarse)').matches;

/**
 * Copies a stat container to the clipboard as a PNG; where the browser cannot, or
 * refuses, saves it instead. from: the element whose content the card shows. The
 * clipboard is asked at once, with the image to come, so the click still counts as
 * the user's when the picture is ready.
 */
export async function copyCard(opts) {
  const blob = render(opts);
  try {
    if (navigator.clipboard?.write && window.ClipboardItem) {
      try {
        await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
        toast('Copied as an image');
        return;
      } catch {
        // Refused (a browser that copies only text, a permission): saved below, if it was drawn.
      }
      saveImage(await blob, opts.file);
      toast('This browser would not copy the image, so it was saved');
      return;
    }
    saveImage(await blob, opts.file);
    toast('This browser cannot copy images, so it was downloaded');
  } catch (e) {
    toast(`Could not copy: ${e.message}`, 6000);
  }
}
