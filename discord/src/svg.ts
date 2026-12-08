// What the card's SVG is drawn with: escaping, text measured from the fonts' glyph advances
// (src/metrics.json, from tools/metrics.mjs; resvg draws text but can't measure it), fitting a
// string to a width, a drawn star (the font has no ★), the palette, and Tsum colours made light
// enough to read on it.
import metrics from "./metrics.json";

/** Escapes text for SVG content and attribute values. */
export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/**
 * Text as the fonts can draw it: "≈" (not in Figtree) becomes "~", control characters go.
 * A character the font lacks otherwise is drawn as nothing, so names are checked by a test.
 */
export const drawable = (s: string) => s.replace(/≈/g, "~").replace(/★/g, "").replace(/[\u0000-\u001f\u007f]/g, "");

type Weight = "regular" | "bold";
const WIDTHS = metrics.fonts as Record<Weight, Record<string, number>>;
/** The width of a character the metrics lack (an average letter's). */
const UNKNOWN = 560;

/** Whether the fonts have a glyph for every character of `s`. */
export const hasGlyphs = (s: string) => [...s].every(c => c === " " || WIDTHS.regular[c.codePointAt(0) as number] !== undefined);

/** The width of `text` at `size` units. */
export function measure(text: string, size: number, weight: Weight = "regular"): number {
  const w = WIDTHS[weight];
  let sum = 0;
  for (const c of text) sum += w[c.codePointAt(0) as number] ?? UNKNOWN;
  return (sum / metrics.em) * size;
}

/** `text` cut to fit `width` at `size`, ending in "…" when cut. */
export function clip(text: string, width: number, size: number, weight: Weight = "regular"): string {
  if (measure(text, size, weight) <= width) return text;
  const chars = [...text];
  while (chars.length && measure(chars.join("").trimEnd() + "…", size, weight) > width) chars.pop();
  return chars.join("").trimEnd() + "…";
}

/**
 * `text` in at most `lines` lines of `width`: at `size`, else a step smaller down to `min`, then
 * wrapped at spaces, the last line clipped. Returns the lines and the size used.
 */
export function fit(text: string, width: number, size: number, { min = size, lines = 1, weight = "regular" as Weight } = {}) {
  for (let s = size; s >= min; s--) if (measure(text, s, weight) <= width) return { lines: [text], size: s };
  const out: string[] = [];
  let rest = text.split(/\s+/).filter(Boolean);
  while (rest.length && out.length < lines - 1) {
    let n = rest.length;
    while (n > 1 && measure(rest.slice(0, n).join(" "), min, weight) > width) n--;
    out.push(rest.slice(0, n).join(" "));
    rest = rest.slice(n);
  }
  if (rest.length) out.push(clip(rest.join(" "), width, min, weight));
  return { lines: out.map(l => clip(l, width, min, weight)), size: min };
}

/** A five-pointed star centred on (cx, cy), `r` to its points. */
export function star(cx: number, cy: number, r: number, fill: string): string {
  const p: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, q = i % 2 ? r * 0.45 : r;
    p.push(`${(cx + q * Math.cos(a)).toFixed(1)},${(cy + q * Math.sin(a)).toFixed(1)}`);
  }
  return `<polygon points="${p.join(" ")}" fill="${fill}"/>`;
}

/** The card's colours (dark felt, as the site's Midnight Felt). */
export const PALETTE = {
  bg: "#14211d",
  band: "#192a25",
  text: "#f3efe6",
  dim: "#a9b8b2",
  faint: "#7f8f89",
  rule: "#2c3d37",
  best: "#24463b",
  gold: "#f4c542",
};

const hexRgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const luminance = ([r, g, b]: number[]) => {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
/** WCAG contrast of two colours. */
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(hexRgb(a)), luminance(hexRgb(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** A Tsum's colour, lightened towards white until it stands out from the background (3:1). */
export function visible(hex: string, on = PALETTE.bg): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return PALETTE.dim;
  let rgb = hexRgb(hex);
  for (let i = 0; i < 10 && contrast(`#${rgb.map(v => v.toString(16).padStart(2, "0")).join("")}`, on) < 3; i++) {
    rgb = rgb.map(v => Math.round(v + (255 - v) * 0.25));
  }
  return `#${rgb.map(v => v.toString(16).padStart(2, "0")).join("")}`;
}
