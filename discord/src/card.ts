// The head-to-head card: a comparison (compare.ts) drawn as SVG by hand, a fixed grid where every
// position is arithmetic, then turned into a PNG by resvg (Discord doesn't preview SVG). The
// bot's own design, not the site's (docs/DISCORD-BOT.md: Rendering): a column per Tsum with its
// portrait, name, rounds and players, the Tsum's colour on its accent, ring and bars; a row per
// figure, the winning cell highlighted with a drawn gold star; a footer with the data's time and
// what a star means.
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import regular from "../fonts/Figtree_400Regular.ttf";
import bold from "../fonts/Figtree_700Bold.ttf";
import { IMAGE_URL, MIN_ROUNDS, initials } from "../../ui/src/lib/format.js";
import type { Comparison } from "./compare";
import { net, whenOf } from "./discord";
import { PALETTE as C, clip, drawable, esc, fit, measure, star, visible } from "./svg";

/** The card's width in SVG units, and in pixels as drawn (2×, sharp on phones). */
export const W = 640, SCALE = 2;
const P = 20, LABEL = 172, HEAD_TOP = 78, HEAD_H = 160, ROW_H = 40;
const nf = new Intl.NumberFormat("en-US");

type Attrs = Record<string, string | number | undefined>;
const attrs = (a: Attrs) => Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => ` ${k}="${typeof v === "number" ? +v.toFixed(2) : esc(String(v))}"`).join("");
const text = (s: string, a: Attrs) => `<text${attrs(a)}>${esc(drawable(s))}</text>`;

/** The card as SVG; `portraits` are data URIs (or null: initials instead), in the columns' order. */
export function cardSvg(c: Comparison, title: string, filterLine: string, portraits: (string | null)[]): string {
  const n = c.columns.length;
  const x0 = P + LABEL, colW = (W - P - x0) / n;
  const rowsTop = HEAD_TOP + HEAD_H;
  const rows = c.rows.length ? c.rows : null;
  const rowsEnd = rowsTop + (rows ? rows.length : 1) * ROW_H;
  const H = rowsEnd + 64;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Figtree">`);
  out.push(`<rect width="${W}" height="${H}" rx="16" fill="${C.bg}"/>`);
  out.push(text(clip(title, W - 2 * P, 20, "bold"), { x: P, y: 38, "font-size": 20, "font-weight": 700, fill: C.text }));
  out.push(text(clip(filterLine, W - 2 * P, 13), { x: P, y: 60, "font-size": 13, fill: C.dim }));

  // Columns: accent, portrait, name, rounds and players, wins or why it can't win.
  c.columns.forEach((col, i) => {
    const x = x0 + i * colW, cx = x + colW / 2, color = visible(col.color), cy = HEAD_TOP + 38;
    out.push(`<rect x="${x + 6}" y="${HEAD_TOP}" width="${colW - 12}" height="3" rx="1.5" fill="${color}"/>`);
    out.push(`<circle cx="${cx}" cy="${cy}" r="26" fill="${color}"/><circle cx="${cx}" cy="${cy}" r="23.5" fill="${C.band}"/>`);
    if (portraits[i]) {
      out.push(`<defs><clipPath id="p${i}"><circle cx="${cx}" cy="${cy}" r="23.5"/></clipPath></defs>`);
      out.push(`<image x="${cx - 23.5}" y="${cy - 23.5}" width="47" height="47" href="${portraits[i]}" clip-path="url(#p${i})"/>`);
    } else {
      out.push(text(initials(col.name), { x: cx, y: cy + 6, "font-size": 17, "font-weight": 700, "text-anchor": "middle", fill: C.text }));
    }
    const name = fit(col.name, colW - 12, 14, { min: 11, lines: 2, weight: "bold" });
    name.lines.forEach((line, j) => out.push(text(line, { x: cx, y: HEAD_TOP + 84 + j * (name.size + 2), "font-size": name.size, "font-weight": 700, "text-anchor": "middle", fill: C.text })));
    const small = { "font-size": 11, "text-anchor": "middle" };
    out.push(text(clip(`${nf.format(col.rounds)} rounds`, colW - 8, 11), { ...small, x: cx, y: HEAD_TOP + 122, fill: C.dim }));
    // Players come from the manifest, over every skill level and build: beside no rounds they mislead.
    if (col.players !== null && col.rounds) out.push(text(clip(`${nf.format(col.players)} players`, colW - 8, 11), { ...small, x: cx, y: HEAD_TOP + 136, fill: C.dim }));
    if (col.note) {
      out.push(text(clip(col.note, colW - 8, 11), { ...small, x: cx, y: HEAD_TOP + 152, fill: C.faint }));
    } else if (c.contests) {
      const line = clip(`best in ${col.wins} of ${c.contests}`, colW - 26, 11, col.leader ? "bold" : "regular");
      out.push(text(line, { ...small, x: cx + (col.leader ? 7 : 0), y: HEAD_TOP + 152, fill: col.leader ? C.gold : C.dim, "font-weight": col.leader ? 700 : undefined }));
      if (col.leader) out.push(star(cx + 7 - measure(line, 11, "bold") / 2 - 9, HEAD_TOP + 148, 5.5, C.gold));
    }
  });

  // Rows: label, then each cell's figure right-aligned, a bar under it where a row has a better end.
  out.push(`<line x1="${P}" x2="${W - P}" y1="${rowsTop}" y2="${rowsTop}" stroke="${C.rule}"/>`);
  if (!rows) out.push(text("No rounds for these Tsums in this range.", { x: P, y: rowsTop + 25, "font-size": 13, fill: C.dim }));
  rows?.forEach((row, j) => {
    const y = rowsTop + j * ROW_H;
    if (j % 2) out.push(`<rect x="${P / 2}" y="${y}" width="${W - P}" height="${ROW_H}" fill="${C.band}"/>`);
    const label = fit(row.label, LABEL - 12, 12.5, { min: 10.5, lines: 2 });
    label.lines.forEach((line, k) => out.push(text(line, {
      x: P, y: label.lines.length > 1 ? y + 17 + k * (label.size + 1.5) : y + 24.5, "font-size": label.size, fill: C.dim,
    })));
    const barred = row.cells.some(cell => cell.bar !== null);
    row.cells.forEach((cell, i) => {
      const x = x0 + i * colW, color = visible(c.columns[i].color);
      if (cell.best) {
        out.push(`<rect x="${x + 4}" y="${y + 4}" width="${colW - 8}" height="${ROW_H - 8}" rx="7" fill="${C.best}"/>`);
        out.push(star(x + 17, y + (barred ? 17 : 20), 6.5, C.gold));
      }
      const empty = cell.value === null;
      out.push(text(clip(cell.text || "—", colW - (cell.best ? 40 : 22), 14, cell.best ? "bold" : "regular"), {
        x: x + colW - 12, y: y + (barred ? 21 : 25), "font-size": 14, "text-anchor": "end",
        "font-weight": cell.best ? 700 : undefined, fill: empty ? C.faint : C.text,
      }));
      if (barred) {
        const bx = x + 12, bw = colW - 24;
        out.push(`<rect x="${bx}" y="${y + 28}" width="${bw}" height="4" rx="2" fill="${C.rule}"/>`);
        if (cell.bar) out.push(`<rect x="${bx}" y="${y + 28}" width="${+((bw * Math.min(cell.bar, 100)) / 100).toFixed(1)}" height="4" rx="2" fill="${color}"/>`);
      }
    });
  });

  // Footer.
  out.push(`<line x1="${P}" x2="${W - P}" y1="${rowsEnd}" y2="${rowsEnd}" stroke="${C.rule}"/>`);
  const when = whenOf(c.generatedAt);
  out.push(text(clip(["tsumstats.page", when && `data ${when}`, "~ estimate"].filter(Boolean).join(" · "), W - 2 * P, 11), { x: P, y: rowsEnd + 24, "font-size": 11, fill: C.faint }));
  out.push(star(P + 5, rowsEnd + 40, 5, C.gold));
  out.push(text(clip(`only where the gap is more than luck, and a Tsum needs ${MIN_ROUNDS} rounds and enough players to win`, W - 2 * P - 14, 11), { x: P + 14, y: rowsEnd + 44, "font-size": 11, fill: C.faint }));
  out.push("</svg>");
  return out.join("");
}

// ---- Portraits ----

/** The most bytes of one portrait, and how long one may take. */
export const MAX_PORTRAIT = 256 * 1024, PORTRAIT_MS = 4000;

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A Tsum's portrait as a data URI, or null (missing, slow, too big or not a PNG). `id` is a catalog id. */
export async function portrait(id: string): Promise<string | null> {
  try {
    const res = await net.fetch(IMAGE_URL(id), { signal: AbortSignal.timeout(PORTRAIT_MS), cf: { cacheTtl: 86400, cacheEverything: true } } as RequestInit);
    if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/png")) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    // A PNG starts with \x89PNG.
    if (bytes.length > MAX_PORTRAIT || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
    return `data:image/png;base64,${base64(bytes)}`;
  } catch {
    return null;
  }
}

// ---- PNG ----

let ready: Promise<void> | null = null;

/** The SVG as a PNG, drawn at SCALE× with the bundled fonts only. */
export async function toPng(svg: string): Promise<Uint8Array> {
  ready ??= initWasm(wasm).catch(e => { ready = null; throw e; });
  await ready;
  const r = new Resvg(svg, {
    font: { fontBuffers: [new Uint8Array(regular), new Uint8Array(bold)], loadSystemFonts: false, defaultFontFamily: "Figtree" },
    fitTo: { mode: "width", value: W * SCALE },
  });
  try {
    const img = r.render();
    const png = img.asPng();
    img.free();
    return png;
  } finally {
    r.free();
  }
}

/** The card's words, for its alt text: the filter, then each row with every Tsum's figure. */
export function altText(c: Comparison, title: string): string {
  const names = c.columns.map(col => col.name);
  const lines = c.rows.map(r => `${r.label}: ${r.cells.map((cell, i) => `${names[i]} ${cell.text || "—"}${cell.best ? " (best)" : ""}`).join(", ")}`);
  return [title, ...lines].join(". ").slice(0, 1000);
}
