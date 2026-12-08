// The Tsum suggestions on their own (src/autocomplete.ts): matching, order, the 25-choice and
// 100-character limits, and the catalog they come from.
import { describe, expect, it } from "vitest";
import { BY_ID, MAX_CHOICES, MAX_NAME, TSUMS, focusOf, fold, suggest } from "../src/autocomplete";

const rounds = new Map([["arielplus", 121758], ["minnietrans", 74538], ["mickey", 900]]);
const ids = (typed: string, picked: string[] = [], r: Map<string, number> | null = rounds) => suggest(typed, new Set(picked), r).map(c => c.value);

describe("suggest", () => {
  it("matches the start of a name, a word in it, or a run of letters, best first", () => {
    expect(ids("magic wand")[0]).toBe("minnietrans");
    expect(ids("wand")).toContain("minnietrans");
    expect(ids("ArIeL+")[0]).toBe("arielplus");
    expect(ids("zzzzqqq")).toEqual([]);
  });

  it("finds a Tsum by its Japanese name and by its id", () => {
    const withJp = TSUMS.find(t => BY_ID.get(t.id) && t.keys.length > 2 && t.id === "arielplus") ?? TSUMS[0];
    const jp = withJp.keys.find(k => /[^\x00-\x7f]/.test(k));
    if (jp) expect(ids(jp)).toContain(withJp.id);
    expect(ids("arielplus")[0]).toBe("arielplus");
  });

  it("with nothing typed, lists the most played", () => {
    expect(ids("").slice(0, 3)).toEqual(["arielplus", "minnietrans", "mickey"]);
  });

  it("marks Japan-only Tsums and Tsums without rounds", () => {
    const jp = TSUMS.find(t => t.japanOnly)!;
    const c = suggest(jp.name, new Set(), rounds).find(x => x.value === jp.id)!;
    expect(c.name).toContain("Japan");
    expect(c.name).toContain("no rounds yet");
  });

  it("keeps to Discord's limits for every name in the catalog", () => {
    expect(suggest("a", new Set(), rounds).length).toBeLessThanOrEqual(MAX_CHOICES);
    for (const t of TSUMS) {
      for (const c of suggest(t.name, new Set(), rounds)) {
        expect(c.name.length).toBeLessThanOrEqual(MAX_NAME);
        expect(c.value.length).toBeLessThanOrEqual(100);
      }
      expect(ids(t.name, [], null), t.name).toContain(t.id);
    }
  });

  it("skips the catalog's nameless variants", () => {
    expect(TSUMS.every(t => t.name)).toBe(true);
    expect(BY_ID.has("arielplus_f")).toBe(false);
  });
});

describe("focusOf", () => {
  it("finds the focused option and the ids picked in the other tsum options", () => {
    const f = focusOf([
      { name: "tsum1", type: 3, value: "arielplus" }, { name: "tsum2", type: 3, value: "not-a-tsum" },
      { name: "unit", type: 3, value: "coins" }, { name: "tsum3", type: 3, value: "mi", focused: true },
    ]);
    expect(f).toEqual({ name: "tsum3", typed: "mi", picked: new Set(["arielplus"]) });
    expect(focusOf([{ name: "tsum1", type: 3, value: "x" }])).toBeNull();
  });

  it("folds accents, case and punctuation", () => {
    expect(fold("Évêque, Jr.!")).toBe("eveque jr");
    expect(fold("Ariel+")).toBe("ariel+");
    expect(ids("ariel+", [], null)[0]).toBe("arielplus");
  });
});
