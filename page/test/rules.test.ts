// The public rules on their own (src/rules.ts): each rule against a month file and a manifest, and
// the leaks an adversarial review found (gap-companion PUBLIC-PAGES-PLAN.md § Phases).
import { describe, expect, it } from "vitest";
import { changesHourly, cutoffOf, parseRules, ruleFile, ruleManifest, ruleMonth, rulesId, sig } from "../src/rules";

const T0 = 1796170000; // 2026-12-01 21:26:40 UTC
const month = () => ({
  format: 1, month: "2026-12", n: 3,
  dict: { tsum: ["a", "b"], build: ["global"], skillType: ["x"], scriptVersion: ["6.0b3"], device: ["Device 1", "Device 2"], source: ["live"],
    settings: ['{"skillLevel":5,"bonusCoin":true,"maxChain":7}', '{"skillLevel":5,"bonusCoin":false,"maxChain":9}'] },
  at: [T0, 40, 3600 * 30], tsum: [0, 1, 0], build: [0, 0, 0], skillType: [0, 0, 0], scriptVersion: [0, 0, 0], device: [0, 1, 1], source: [0, 0, 0], settings: [0, 1, 1],
  duration: [61.3, 62.9, 3600.4], score: [1234567, 98765, 0], baseCoins: [1234, 999, null], finalCoins: [2345, 1500, 12], medals: [null, null, 3], items: [1, 3, null], between: [0, 22.5, 30],
});
const manifest = () => ({
  rounds: 3, generatedAt: "2026-12-01T21:26:40Z", first: "2026-08-26 09:42:09", last: "2026-12-01 21:26:40",
  months: [{ month: "2026-12", rounds: 3, first: "2026-12-01 00:10:00", last: "2026-12-01 21:26:40" }],
  tsums: [{ tsum: "a", rounds: 123, maxScore: 1234567, coinsPerSec: 0.4234, totalSeconds: 61.3, expSq: 99.5 }],
  devices: [{ device: "Device 1", rounds: 10 }, { device: "Device 2", rounds: 5 }],
  skillLevels: [{ value: "5", rounds: 3 }],
  skillFixes: [{ tsum: "a", first: "2026-11-01 10:11:12", last: "2026-11-02 10:11:12", listStamp: "2026-11-01 09:00:01", listDevice: "Device 2" }],
  playSettings: { maxChain: [{ value: 7 }], bubbleStrategy: [{ value: "x" }] },
  owned: [{ device: "Device 1", build: "global", stamp: "2026-11-01 09:00:01", file: "owned-1.json" }, { device: "Device 2", build: "global", stamp: "2026-11-02 09:00:01", file: "owned-2.json" }],
});
const timesOf = (at: number[]) => at.reduce<number[]>((a, d, i) => [...a, i ? a[i - 1] + d : d], []);

describe("parseRules", () => {
  it("is null when empty or unreadable, keeps valid rules and leaves out bad values only", () => {
    for (const none of [undefined, "", "  ", "{nope", "{}", { v: 1 }]) expect(parseRules(none)).toBeNull();
    expect(parseRules({ v: 1, time: "week", figures: 3, delayHours: "24" })).toEqual({ figures: 3 });
    expect(parseRules('{"time":"day","figures":3,"drop":["items"],"delayHours":24,"devices":"merge","owned":false}')).toEqual({
      time: "day", figures: 3, drop: ["items"], delayHours: 24, devices: "merge", owned: false,
    });
  });

  it("keys the cache on the rules themselves", async () => {
    expect(await rulesId({ figures: 3, time: "day" })).toBe(await rulesId({ time: "day", figures: 3 }));
    expect(await rulesId({ figures: 3 })).not.toBe(await rulesId({ figures: 2 }));
  });
});

describe("sig", () => {
  it("keeps small values, rounds large ones", () => {
    expect(sig(0.4234, 2)).toBe(0.42);
    expect(sig(1234567, 2)).toBe(1200000);
    expect(sig(-98765, 2)).toBe(-99000);
    expect(sig(0, 2)).toBe(0);
  });
});

describe("ruleMonth", () => {
  it("rounds times, lengths to 10 s, and drops the time between rounds", () => {
    const m = ruleMonth({ time: "hour" }, month(), null);
    expect(timesOf(m.at as number[]).every((t) => t % 3600 === 0)).toBe(true);
    expect(m.duration).toEqual([60, 60, 3600]);
    expect(m.between).toBeUndefined();
  });

  it("rounds figures to whole numbers, nulls kept", () => {
    const m = ruleMonth({ figures: 2 }, month(), null);
    expect(m.score).toEqual([1200000, 99000, 0]);
    expect(m.baseCoins).toEqual([1200, 1000, null]);
  });

  it("blanks dropped columns (dict too), keeps chosen settings merged, takes item keys out with items", () => {
    const base = month() as Record<string, unknown>;
    delete base.scriptVersion; // a column absent still has its dict blanked
    const m = ruleMonth({ drop: ["scriptVersion", "settings"], keepSettings: ["skillLevel", "bonusCoin"] }, base, null);
    const d = m.dict as Record<string, string[]>;
    expect(d.scriptVersion).toEqual([""]);
    expect(d.settings.map((x) => JSON.parse(x))).toEqual([{ skillLevel: 5, bonusCoin: true }, { skillLevel: 5, bonusCoin: false }]);
    const items = ruleMonth({ drop: ["settings", "items"], keepSettings: ["skillLevel", "bonusCoin"] }, month(), null);
    // Without the item keys both settings are the same: one entry, one index.
    expect((items.dict as Record<string, string[]>).settings).toEqual(['{"skillLevel":5}']);
    expect(items.settings).toEqual([0, 0, 0]);
    expect(items.items).toEqual([null, null, null]);
  });

  it("merges devices and drops the per-device time between rounds", () => {
    const m = ruleMonth({ devices: "merge" }, month(), null);
    expect((m.dict as Record<string, string[]>).device).toEqual(["Device 1"]);
    expect(m.device).toEqual([0, 0, 0]);
    expect(m.between).toBeUndefined();
  });

  it("leaves out rounds after the cutoff, every column alike", () => {
    const now = (T0 + 40 + 3600 * 30 + 60) * 1000;
    const cutoff = cutoffOf({ delayHours: 24 }, now);
    expect(cutoff).toBe(Math.floor(now / 3_600_000) * 3600 - 86_400);
    const m = ruleMonth({ delayHours: 24 }, month(), cutoff);
    expect(m.n).toBe(2);
    for (const c of ["at", "score", "device", "between", "items", "settings"]) expect((m[c] as unknown[]).length, c).toBe(2);
  });

  it("changes hourly only for files the cutoff can reach", () => {
    const cutoff = Date.UTC(2026, 11, 1) / 1000 - 3600;
    expect(changesHourly({ delayHours: 24 }, "manifest.json", cutoff)).toBe(true);
    expect(changesHourly({ delayHours: 24 }, "rounds-2026-12.json", cutoff)).toBe(true);
    expect(changesHourly({ delayHours: 24 }, "rounds-2026-10.json", cutoff)).toBe(false);
    expect(changesHourly({ figures: 2 }, "manifest.json", null)).toBe(false);
  });
});

describe("ruleManifest", () => {
  it("rounds every time it holds, the collection's and skill fixes' too", () => {
    const m = ruleManifest({ time: "day" }, manifest(), null);
    expect(m.first).toBe("2026-08-26 00:00:00");
    expect(m.generatedAt).toBe("2026-12-01T00:00:00Z");
    expect((m.skillFixes as Record<string, string>[])[0]).toMatchObject({ first: "2026-11-01 00:00:00", listStamp: "2026-11-01 00:00:00" });
    expect((m.owned as Record<string, string>[])[1].stamp).toBe("2026-11-02 00:00:00");
  });

  it("rounds per-Tsum figures, drops sums of squares, keeps counts", () => {
    const m = ruleManifest({ figures: 2 }, manifest(), null);
    expect(m.tsums).toEqual([{ tsum: "a", rounds: 123, maxScore: 1200000, coinsPerSec: 0.42, totalSeconds: 61 }]);
  });

  it("under a delay, says no counts or per-Tsum stats (they include held-back rounds)", () => {
    const m = ruleManifest({ delayHours: 24 }, manifest(), T0 - 86_400);
    expect(m.rounds).toBeNull();
    expect(m.tsums).toEqual([]);
    expect((m.months as Record<string, unknown>[])[0].rounds).toBeNull();
    expect((m.devices as Record<string, unknown>[])[0].rounds).toBeNull();
    expect((m.skillLevels as Record<string, unknown>[])[0].rounds).toBeNull();
  });

  it("merges devices everywhere they show: counts, skill fixes, one list per game", () => {
    const m = ruleManifest({ devices: "merge" }, manifest(), null);
    expect(m.devices).toEqual([{ device: "Device 1", rounds: 15 }]);
    expect((m.skillFixes as Record<string, string>[])[0].listDevice).toBe("Device 1");
    expect(m.owned).toEqual([{ device: "Device 1", build: "global", stamp: "2026-11-01 09:00:01", file: "owned-1.json" }]);
    expect(ruleFile({ devices: "merge" }, "owned-1.json", { list: { device: "Device 2", tsums: [] } }, null)).toEqual({ list: { device: "Device 1", tsums: [] } });
  });

  it("keeps the chosen play settings, drops the collection, and says what ran", () => {
    const m = ruleManifest({ drop: ["settings"], keepSettings: ["maxChain"], owned: false, duration: 10 }, manifest(), null);
    expect(m.playSettings).toEqual({ maxChain: [{ value: 7 }] });
    expect(m.owned).toEqual([]);
    expect(m.public).toEqual({ lengthsRounded: true, hidden: ["settings"], noCollection: true });
    expect(ruleFile({ owned: false }, "owned-2.json", { a: 1 }, null)).toBeNull();
  });
});
