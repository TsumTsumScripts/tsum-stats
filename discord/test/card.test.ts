// The card: text measured and fitted, colours readable on the background, every catalog name
// escaped, drawable and fitted in the narrowest column, and the PNG drawn by resvg inside workerd
// with the bundled fonts, over a comparison of real files (test/fixtures/global).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TSUMS } from "../src/autocomplete";
import { W, altText, cardSvg, portrait, toPng } from "../src/card";
import { type Comparison, compare } from "../src/compare";
import { net } from "../src/discord";
import { BASE } from "../src/load";
import { PALETTE, clip, contrast, drawable, esc, fit, hasGlyphs, measure, visible } from "../src/svg";

const files = import.meta.glob("./fixtures/global/*.json", { eager: true, import: "default" }) as Record<string, unknown>;
const serve = async (input: RequestInfo | URL) => {
  const body = files[`./fixtures/global/${String(input).slice(BASE.length)}`];
  return body ? Response.json(structuredClone(body)) : new Response("missing", { status: 404 });
};
const global = { fetch: serve } as unknown as Fetcher;
const realFetch = net.fetch;
beforeEach(() => { net.fetch = serve; });
afterEach(() => { net.fetch = realFetch; });
const NOW = new Date("2026-12-08T22:00:00Z");
const request = { picked: ["arielplus", "minnietrans", "gadget"], unit: "coins" as const, days: 7, skill: null, build: null };

describe("text", () => {
  it("measures from the fonts' advances", () => {
    expect(measure("", 14)).toBe(0);
    expect(measure("iii", 14)).toBeLessThan(measure("MMM", 14));
    expect(measure("Ariel", 28)).toBeCloseTo(measure("Ariel", 14) * 2);
    expect(measure("Ariel", 14, "bold")).toBeGreaterThan(measure("Ariel", 14));
  });

  it("fits: shrinks, wraps, then clips", () => {
    expect(fit("Ariel+", 100, 14)).toEqual({ lines: ["Ariel+"], size: 14 });
    const long = fit("Magic Wand Minnie (Change)", 100, 14, { min: 11, lines: 2, weight: "bold" });
    expect(long.lines).toHaveLength(2);
    for (const l of long.lines) expect(measure(l, long.size, "bold")).toBeLessThanOrEqual(100);
    expect(clip("A very long name indeed", 60, 14)).toMatch(/…$/);
    expect(measure(clip("A very long name indeed", 60, 14), 14)).toBeLessThanOrEqual(60);
  });

  it("escapes, and swaps what the font can't draw", () => {
    expect(esc(`<a href="x">&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
    expect(drawable("≈ Median ★\u0007")).toBe("~ Median ");
    for (const s of ["·", "—", "±", "…", "~"]) expect(hasGlyphs(s), s).toBe(true);
  });

  it("can draw and fit every catalog name in the narrowest column", () => {
    const narrowest = (W - 20 - 192) / 4 - 12;
    for (const t of TSUMS) {
      expect(hasGlyphs(t.name), t.name).toBe(true);
      const f = fit(t.name, narrowest, 14, { min: 11, lines: 2, weight: "bold" });
      expect(f.lines.length, t.name).toBeLessThanOrEqual(2);
      for (const l of f.lines) expect(measure(l, f.size, "bold"), t.name).toBeLessThanOrEqual(narrowest);
    }
  });
});

describe("colours", () => {
  it("lift every Tsum colour to 3:1 on the background, and the text further", () => {
    for (const hex of ["#000000", "#1a1a2e", "#ff0000", "#ffffff", "#2c3d37"]) expect(contrast(visible(hex), PALETTE.bg), hex).toBeGreaterThanOrEqual(3);
    expect(visible("not a colour")).toBe(PALETTE.dim);
    expect(contrast(PALETTE.text, PALETTE.bg)).toBeGreaterThan(7);
    expect(contrast(PALETTE.dim, PALETTE.bg)).toBeGreaterThan(4.5);
    expect(contrast(PALETTE.faint, PALETTE.bg)).toBeGreaterThan(3);
  });
});

describe("card", () => {
  it("draws the comparison: names, figures, a star for the winner, portraits or initials", async () => {
    const c = await compare(global, request, NOW);
    const svg = cardSvg(c, "Head to head", "Coins · last 7 days", ["data:image/png;base64,AAAA", null, null]);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain(">Ariel+<");
    expect(svg).toContain(">GH<");
    expect(svg).toContain("too few rounds");
    expect(svg).toContain("~ Median coins");
    expect(svg).not.toContain("≈");
    expect(svg.match(/<image /g)).toHaveLength(1);
    // The winner's cell is highlighted (the footer's star is drawn either way).
    const winners = c.rows.filter(r => r.cells.some(x => x.best)).length;
    expect(svg.split(`fill="${PALETTE.best}"`).length - 1).toBe(winners);
    expect(svg).toContain("players");
  });

  it("escapes what it draws", () => {
    const c: Comparison = {
      request, contests: 0, generatedAt: "", link: "https://tsumstats.page/",
      columns: [0, 1].map(i => ({ id: `t${i}`, name: `<b>"x" & y${i}</b>`, color: "#ff0000", rounds: 1, level: i ? "6" : null, players: 1, ranked: true, note: "", wins: 0, leader: false })),
      rows: [{ label: "A & <B>", better: "", cells: [{ value: 1, text: "<1>", best: false, bar: null }, { value: null, text: "—", best: false, bar: null }] }],
    };
    const svg = cardSvg(c, "T & <t>", "f", [null, null]);
    expect(svg).not.toMatch(/<b>|<1>|<B>|<t>/);
    // The level a Tsum's figures are of, beside its rounds; none for every level together.
    expect(svg).toContain("1 rounds · skill 6");
    expect(svg.match(/· skill/g)).toHaveLength(1);
    expect(svg).toContain("A &amp; &lt;B&gt;");
  });

  it("renders a PNG inside workerd with the bundled fonts", async () => {
    const c = await compare(global, request, NOW);
    const png = await toPng(cardSvg(c, "Head to head", "Coins · last 7 days", [null, null, null]));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // The IHDR width: W units drawn at 2×.
    expect(new DataView(png.buffer, png.byteOffset).getUint32(16)).toBe(W * 2);
    expect(altText(c, "Head to head")).toMatch(/^Head to head\. Rounds: Ariel\+ [\d,]+/);
  });

  it("draws a portrait inside its ring", async () => {
    const c = await compare(global, request, NOW);
    // A real PNG to stand for a portrait: a red square drawn by resvg itself.
    const red = await toPng('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#ff0000"/></svg>');
    let s = "";
    for (const b of red) s += String.fromCharCode(b);
    const uri = `data:image/png;base64,${btoa(s)}`;
    const without = await toPng(cardSvg(c, "Head to head", "Coins", [null, null, null]));
    const withOne = await toPng(cardSvg(c, "Head to head", "Coins", [uri, null, null]));
    expect(withOne.length).not.toBe(without.length);
  });

  it("shows no player count when a skill level or build narrows the rounds", async () => {
    const c = await compare(global, { ...request, skill: 6 }, NOW);
    const svg = cardSvg(c, "Head to head", "Coins · skill 6", [null, null, null]);
    expect(svg).not.toMatch(/\d players</);
    expect(svg).toContain("player counts span all levels and builds");
  });

  it("takes a portrait only as a small PNG, else none", async () => {
    const real = net.fetch;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    try {
      net.fetch = async () => new Response(png, { headers: { "content-type": "image/png" } });
      expect(await portrait("arielplus")).toBe("data:image/png;base64,iVBORwECAw==");
      net.fetch = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
      expect(await portrait("arielplus")).toBeNull();
      net.fetch = async () => new Response("x", { status: 404 });
      expect(await portrait("arielplus")).toBeNull();
      net.fetch = async () => { throw new Error("down"); };
      expect(await portrait("arielplus")).toBeNull();
    } finally {
      net.fetch = real;
    }
  });
});
