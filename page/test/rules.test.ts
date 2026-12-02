// The public rules on their own (src/rules.ts): each rule against a month file and a manifest.
import { describe, expect, it } from "vitest";
import { cutoffOf, parseRules, ruleFile, ruleManifest, ruleMonth } from "../src/rules";

const T0 = 1796170000; // 2026-12-01 21:26:40 UTC
const month = () => ({
  format: 1, month: "2026-12", n: 3,
  dict: { tsum: ["a", "b"], build: ["global"], skillType: ["x"], scriptVersion: ["6.0b3"], device: ["Device 1", "Device 2"], source: ["live"], settings: ['{"skillLevel":5,"bonusCoin":true,"maxChain":7}'] },
  at: [T0, 40, 3600 * 30], tsum: [0, 1, 0], build: [0, 0, 0], skillType: [0, 0, 0], scriptVersion: [0, 0, 0], device: [0, 1, 1], source: [0, 0, 0], settings: [0, 0, 0],
  duration: [61.3, 62.9, 3600.4], score: [1234567, 98765, 0], baseCoins: [1234, 999, null], finalCoins: [2345, 1500, 12], medals: [null, null, 3], items: [1, 3, null], between: [0, 22.5, 30],
});

describe("parseRules", () => {
  it("is null when empty or unreadable, and keeps only known rules", () => {
    for (const none of [undefined, "", "  ", "{nope", "{}", { v: 1 }, { v: 1, time: "week", figures: 9, drop: ["tsum"] }]) expect(parseRules(none)).toBeNull();
    expect(parseRules('{"v":2,"time":"day","figures":3,"drop":["items","tsum"],"delayHours":24,"devices":"merge","owned":false,"zzz":1}')).toEqual({
      v: 2, time: "day", figures: 3, drop: ["items"], delayHours: 24, devices: "merge", owned: false,
    });
  });
});

describe("ruleMonth", () => {
  it("rounds times and keeps the gaps column-wise", () => {
    const m = ruleMonth({ v: 1, time: "hour" }, month(), T0 * 1000);
    const times = (m.at as number[]).reduce<number[]>((a, d, i) => [...a, i ? a[i - 1] + d : d], []);
    expect(times.every((t) => t % 3600 === 0)).toBe(true);
    expect(m.between).toBeUndefined(); // meaningless past a minute
  });

  it("rounds figures and durations, nulls kept", () => {
    const m = ruleMonth({ v: 1, figures: 2, duration: 10 }, month());
    expect(m.score).toEqual([1200000, 99000, 0]);
    expect(m.baseCoins).toEqual([1200, 1000, null]);
    expect(m.duration).toEqual([60, 60, 3600]);
  });

  it("blanks dropped columns, keeps chosen settings, merges devices", () => {
    const m = ruleMonth({ v: 1, drop: ["scriptVersion", "items", "settings", "between"], keepSettings: ["skillLevel", "bonusCoin"], devices: "merge" }, month());
    const d = m.dict as Record<string, string[]>;
    expect(d.scriptVersion).toEqual([""]);
    expect(m.items).toEqual([null, null, null]);
    expect(JSON.parse(d.settings[0])).toEqual({ skillLevel: 5, bonusCoin: true });
    expect(m.between).toBeUndefined();
    expect(d.device).toEqual(["Device 1"]);
    expect(m.device).toEqual([0, 0, 0]);
  });

  it("leaves out rounds newer than the delay, every column alike", () => {
    // The third round is 30 h after the first; now is just after it.
    const now = (T0 + 40 + 3600 * 30 + 60) * 1000;
    const m = ruleMonth({ v: 1, delayHours: 24 }, month(), now);
    expect(m.n).toBe(2);
    for (const c of ["at", "score", "device", "between", "items"]) expect((m[c] as unknown[]).length, c).toBe(2);
    expect(cutoffOf({ v: 1, delayHours: 24 }, now)).toBe(Math.floor(now / 3_600_000) * 3600 - 86_400);
  });
});

describe("ruleManifest", () => {
  it("rounds dates and per-Tsum figures, merges devices, drops the collection and says what ran", () => {
    const man = {
      generatedAt: "2026-12-01T21:26:40Z", first: "2026-08-26 09:42:09", last: "2026-12-01 21:26:40",
      months: [{ month: "2026-12", first: "2026-12-01 00:10:00", last: "2026-12-01 21:26:40" }],
      tsums: [{ tsum: "a", rounds: 123, maxScore: 1234567, coinsPerSec: 12.345 }],
      devices: [{ device: "Device 1", rounds: 10 }, { device: "Device 2", rounds: 5 }],
      owned: [{ device: "Device 1", file: "owned-1.json" }],
    };
    const m = ruleManifest({ v: 4, time: "day", figures: 2, devices: "merge", owned: false }, man);
    expect(m.first).toBe("2026-08-26 00:00:00");
    expect(m.generatedAt).toBe("2026-12-01T00:00:00Z");
    expect(m.tsums).toEqual([{ tsum: "a", rounds: 123, maxScore: 1200000, coinsPerSec: 12 }]);
    expect(m.devices).toEqual([{ device: "Device 1", rounds: 15 }]);
    expect(m.owned).toEqual([]);
    expect(m.public).toEqual({ v: 4, time: "day", rounded: true, devicesMerged: true });
  });

  it("leaves other files alone, and the collection out when it is off", () => {
    expect(ruleFile({ v: 1, owned: false }, "owned-2.json", { a: 1 })).toBeNull();
    expect(ruleFile({ v: 1, time: "hour" }, "owned-2.json", { a: 1 })).toEqual({ a: 1 });
  });
});
