// Glyph advances of the card's fonts (discord/fonts), for measuring text: resvg draws text but
// can't say how wide it is, and the card has to fit names and right-align numbers. Reads each
// TTF's cmap (format 4) and hmtx tables and writes src/metrics.json: {em, fonts: {regular, bold}},
// each a map of code point → advance in font units, for every character the font has in Basic
// Latin, Latin-1, Latin Extended-A and General Punctuation, plus the few symbols the card uses.
// Run after changing a font:  node tools/metrics.mjs
import {readFileSync, writeFileSync} from 'node:fs';

const here = new URL('..', import.meta.url);
const FONTS = {regular: 'fonts/Figtree_400Regular.ttf', bold: 'fonts/Figtree_700Bold.ttf'};
const RANGES = [[0x20, 0x7e], [0xa0, 0x17f], [0x2010, 0x2044], [0x2212, 0x2212], [0x2248, 0x2248], [0x2605, 0x2605]];

/** The font's tables by tag: {offset, length}. */
function tables(b) {
  const out = {};
  for (let i = 0, n = b.getUint16(4); i < n; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(b.getUint8(at), b.getUint8(at + 1), b.getUint8(at + 2), b.getUint8(at + 3));
    out[tag] = {offset: b.getUint32(at + 8), length: b.getUint32(at + 12)};
  }
  return out;
}

/** Code point → glyph id, from the cmap's Unicode BMP subtable (format 4). */
function cmap4(b, t) {
  const base = t.cmap.offset;
  for (let i = 0, n = b.getUint16(base + 2); i < n; i++) {
    const platform = b.getUint16(base + 4 + i * 8), encoding = b.getUint16(base + 6 + i * 8);
    const sub = base + b.getUint32(base + 8 + i * 8);
    if (!((platform === 3 && encoding === 1) || platform === 0) || b.getUint16(sub) !== 4) continue;
    const segs = b.getUint16(sub + 6) / 2;
    const ends = sub + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
    return cp => {
      for (let s = 0; s < segs; s++) {
        if (cp > b.getUint16(ends + s * 2)) continue;
        const start = b.getUint16(starts + s * 2);
        if (cp < start) return 0;
        const delta = b.getInt16(deltas + s * 2), ro = b.getUint16(ranges + s * 2);
        if (!ro) return (cp + delta) & 0xffff;
        const g = b.getUint16(ranges + s * 2 + ro + (cp - start) * 2);
        return g ? (g + delta) & 0xffff : 0;
      }
      return 0;
    };
  }
  throw new Error('no format 4 Unicode cmap');
}

function read(path) {
  const buf = readFileSync(new URL(path, here));
  const b = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const t = tables(b);
  const em = b.getUint16(t.head.offset + 18);
  const metrics = b.getUint16(t.hhea.offset + 34);
  const advance = g => b.getUint16(t.hmtx.offset + Math.min(g, metrics - 1) * 4);
  const glyph = cmap4(b, t);
  const widths = {};
  for (const [lo, hi] of RANGES) for (let cp = lo; cp <= hi; cp++) {
    const g = glyph(cp);
    if (g) widths[cp] = advance(g);
  }
  return {em, widths};
}

const fonts = Object.fromEntries(Object.entries(FONTS).map(([k, p]) => [k, read(p)]));
const em = fonts.regular.em;
if (fonts.bold.em !== em) throw new Error('the fonts differ in units per em');
const out = {em, fonts: Object.fromEntries(Object.entries(fonts).map(([k, f]) => [k, f.widths]))};
writeFileSync(new URL('src/metrics.json', here), JSON.stringify(out) + '\n');
console.log(`src/metrics.json: em ${em}, ${Object.keys(out.fonts.regular).length} regular and ${Object.keys(out.fonts.bold).length} bold glyphs`);
for (const [name, cp] of [['★', 0x2605], ['≈', 0x2248], ['·', 0xb7], ['—', 0x2014], ['±', 0xb1]]) {
  console.log(`  ${name} ${out.fonts.regular[cp] ? 'in the font' : 'MISSING'}`);
}
