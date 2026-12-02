// Public rules (gap-companion PUBLIC-PAGES-PLAN.md, item 5): one rule set for every public page, in
// the PUBLIC_RULES var, that hides or coarsens what a page shows without the publisher changing
// anything. Empty (the default) means every file passes through untouched. Each rule is off until
// set:
//   time: "minute" | "hour" | "day"   round every time down (rounds' ends, the manifest's dates,
//                                     skill fixes, the collection's stamps); lengths go to at least
//                                     10 s and the time between rounds goes, so no gap is exact
//   figures: N                        score, coins, medals and the manifest's per-Tsum figures to N
//                                     significant figures (1–6); variance sums go
//   duration: S                       round lengths (and the manifest's seconds) to S seconds
//   drop: [column]                    blank whole columns: scriptVersion, skillType, source, items,
//                                     between, settings (settings keeps keepSettings' keys; items
//                                     also takes the item keys out of the settings)
//   keepSettings: [key]               the settings kept when "settings" is dropped
//   delayHours: H                     leave out rounds that ended in the last H hours (from the hour),
//                                     and the manifest's counts and per-Tsum stats, which include them
//   devices: "merge"                  every device as one (the time between rounds goes too: it is
//                                     per device and would link rounds back into devices)
//   owned: false                      leave out the collection (owned-*.json)
// The cache key is a hash of the rules as read, so any change reaches every page at its next read.
// Files are the snapshot's (tsum-stats internal/stats/snapshot.go).

export interface Rules {
  time?: "minute" | "hour" | "day";
  figures?: number;
  duration?: number;
  drop?: string[];
  keepSettings?: string[];
  delayHours?: number;
  devices?: "merge";
  owned?: false;
}

const DROPPABLE = ["scriptVersion", "skillType", "source", "items", "between", "settings"];
const UNIT: Record<string, number> = { minute: 60, hour: 3600, day: 86_400 };
// The settings that say which boost items a round used (summary.go itemBits).
const ITEM_KEYS = ["bonusCoin", "bonus5to4", "bonusTime", "bonusExp", "bonusScore", "bonusBubble", "bonusCombo"];
// The month files a snapshot's manifest names and the viewer's engine reads.
const MONTH = /^rounds-\d{4}-\d{2}\.json$/;
const OWNED = /^owned-\d+\.json$/;

// The var as rules, or null when there are none. A value that isn't set exactly right is logged and
// left out; the rest still apply. Non-JSON logs and applies nothing.
export function parseRules(raw: unknown): Rules | null {
  let o: unknown = raw;
  if (typeof o === "string") {
    if (!o.trim()) return null;
    try {
      o = JSON.parse(o);
    } catch {
      console.error("PUBLIC_RULES is not JSON: no rules apply");
      return null;
    }
  }
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  const out: Rules = {};
  const bad = (k: string) => console.error(`PUBLIC_RULES: ${k} = ${JSON.stringify(r[k])} is not valid, left out`);
  for (const k of Object.keys(r)) {
    const v = r[k];
    if (k === "v") continue; // a label for people; the cache keys on the rules themselves
    else if (k === "time" && typeof v === "string" && v in UNIT) out.time = v as Rules["time"];
    else if (k === "figures" && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 6) out.figures = v as number;
    else if (k === "duration" && Number.isInteger(v) && (v as number) >= 1) out.duration = v as number;
    else if (k === "drop" && Array.isArray(v) && v.every((c) => DROPPABLE.includes(c as string))) out.drop = v as string[];
    else if (k === "keepSettings" && Array.isArray(v) && v.every((s) => typeof s === "string")) out.keepSettings = v as string[];
    else if (k === "delayHours" && Number.isInteger(v) && (v as number) >= 1) out.delayHours = v as number;
    else if (k === "devices" && v === "merge") out.devices = "merge";
    else if (k === "owned" && v === false) out.owned = false;
    else bad(k);
  }
  const any = out.time || out.figures || out.duration || out.drop?.length || out.delayHours || out.devices || out.owned === false;
  return any ? out : null;
}

// A short stable id of the rules as read: the cache key and ETag part.
export async function rulesId(r: Rules): Promise<string> {
  const canon = JSON.stringify(Object.keys(r).sort().map((k) => [k, (r as Record<string, unknown>)[k]]));
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canon)));
  return [...d.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// What the viewer is told, for its note.
export function rulesNote(r: Rules | null) {
  if (!r) return null;
  return {
    ...(r.time ? { time: r.time } : {}),
    ...(r.figures ? { rounded: true } : {}),
    ...(r.duration || r.time ? { lengthsRounded: true } : {}),
    ...(r.delayHours ? { delayHours: r.delayHours } : {}),
    ...(r.devices ? { devicesMerged: true } : {}),
    ...(r.drop?.length ? { hidden: r.drop } : {}),
    ...(r.owned === false ? { noCollection: true } : {}),
  };
}

// The time before which rounds are shown (unix seconds), from the start of this hour, or null.
export function cutoffOf(r: Rules, now = Date.now()): number | null {
  return r.delayHours ? Math.floor(now / 3_600_000) * 3600 - r.delayHours * 3600 : null;
}

// Whether a file can change with the hour under these rules: the manifest, and a month that may
// hold rounds after the cutoff (a month that ended before it never changes again).
export function changesHourly(r: Rules, file: string, cutoff: number | null): boolean {
  if (cutoff === null) return false;
  if (file === "manifest.json") return true;
  const m = /^rounds-(\d{4})-(\d{2})\.json$/.exec(file);
  if (!m) return false;
  // Rounds are filed by the month they ended in (UTC); the month after's start bounds them.
  const next = Date.UTC(Number(m[1]), Number(m[2]), 1) / 1000;
  return next > cutoff;
}

const roundTime = (r: Rules, t: number) => (r.time ? Math.floor(t / UNIT[r.time]) * UNIT[r.time] : t);

// n to `digits` significant figures, whatever its size (0.42 to 2 is 0.42, not 0).
export const sig = (n: number | null, digits: number) => (n === null || !Number.isFinite(n) || n === 0 ? n : Number(n.toPrecision(digits)));

// The length step in seconds: the duration rule, else 10 s under a time rule.
const lengthStep = (r: Rules) => r.duration ?? (r.time ? 10 : 0);

// "2026-08-26 09:42:09" or ISO → rounded and capped, written back in its own style.
function stamp(r: Rules, v: unknown, cutoff: number | null): unknown {
  if (typeof v !== "string" || (!r.time && cutoff === null)) return v;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? v.replace(" ", "T") + "Z" : v;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return v;
  let t = roundTime(r, Math.floor(ms / 1000));
  if (cutoff !== null && t > cutoff) t = roundTime(r, cutoff);
  const out = new Date(t * 1000).toISOString();
  return v.includes("T") ? out.replace(".000Z", "Z") : out.slice(0, 19).replace("T", " ");
}

// The per-Tsum figures that are counts, kept; sums of squares, dropped when figures are rounded
// (rounded apart from their sums they'd give nonsense).
const COUNTS = new Set(["rounds", "earnedRounds", "expRounds"]);
const SQUARES = new Set(["expSq", "stdCoins"]);
const SECONDS = /seconds$|Seconds$|^coinsPerSec$/;

// manifest.json under the rules.
export function ruleManifest(r: Rules, m: Record<string, unknown>, cutoff: number | null): Record<string, unknown> {
  const out: Record<string, unknown> = { ...m, public: rulesNote(r) };
  for (const k of ["generatedAt", "first", "last"]) out[k] = stamp(r, m[k], cutoff);
  if (Array.isArray(m.months)) {
    out.months = (m.months as Record<string, unknown>[]).map((mo) => ({
      ...mo,
      first: stamp(r, mo.first, cutoff),
      last: stamp(r, mo.last, cutoff),
      ...(cutoff !== null ? { rounds: null } : {}),
    }));
  }
  if (Array.isArray(m.tsums)) {
    if (cutoff !== null) {
      // They count the rounds the delay holds back: none are shown.
      out.tsums = [];
    } else if (r.figures || lengthStep(r)) {
      const digits = r.figures ?? 6;
      out.tsums = (m.tsums as Record<string, unknown>[]).map((t) =>
        Object.fromEntries(
          Object.entries(t)
            .filter(([k]) => !(r.figures && SQUARES.has(k)))
            .map(([k, v]) => {
              if (COUNTS.has(k) || typeof v !== "number") return [k, v];
              if (SECONDS.test(k) && lengthStep(r) && !r.figures) return [k, sig(v, 2)];
              return [k, sig(v, digits)];
            }),
        ),
      );
    }
  }
  if (cutoff !== null) {
    out.rounds = null;
    for (const k of ["skillLevels", "skillLevelsRecorded"]) {
      if (Array.isArray(m[k])) out[k] = (m[k] as Record<string, unknown>[]).map((x) => ({ ...x, rounds: null }));
    }
  }
  if (Array.isArray(m.devices)) {
    const ds = m.devices as Record<string, unknown>[];
    if (r.devices === "merge") out.devices = ds.length ? [{ device: "Device 1", rounds: cutoff !== null ? null : ds.reduce((n, d) => n + (Number(d.rounds) || 0), 0) }] : [];
    else if (cutoff !== null) out.devices = ds.map((d) => ({ ...d, rounds: null }));
  }
  if (Array.isArray(m.skillFixes)) {
    out.skillFixes = (m.skillFixes as Record<string, unknown>[])
      .filter((x) => cutoff === null || !(typeof x.first === "string" && Number(Date.parse(String(x.first).replace(" ", "T") + "Z")) / 1000 > cutoff))
      .map((x) => ({
        ...x,
        first: stamp(r, x.first, cutoff),
        last: stamp(r, x.last, cutoff),
        listStamp: stamp(r, x.listStamp, cutoff),
        ...(r.devices === "merge" && "listDevice" in x ? { listDevice: "Device 1" } : {}),
      }));
  }
  if (r.drop?.includes("skillType")) out.skillTypes = [];
  if (r.drop?.includes("settings") && m.playSettings && typeof m.playSettings === "object") {
    const keep = new Set(r.keepSettings ?? []);
    out.playSettings = Object.fromEntries(Object.entries(m.playSettings as Record<string, unknown>).filter(([k]) => keep.has(k)));
  }
  if (r.owned === false) out.owned = [];
  else if (Array.isArray(m.owned)) {
    let owned: Record<string, unknown>[] = (m.owned as Record<string, unknown>[]).map((o) => ({ ...o, stamp: stamp(r, o.stamp, cutoff) }));
    // One list per game, as one device's: which devices have lists would count them.
    if (r.devices === "merge") {
      const seen = new Set<unknown>();
      owned = owned.filter((o) => !seen.has(o.build) && seen.add(o.build)).map((o) => ({ ...o, device: "Device 1" }));
    }
    out.owned = owned;
  }
  return out;
}

// A month file (rounds-YYYY-MM.json, column-wise; `at` is the first round's time, then each next
// one's gap) under the rules.
export function ruleMonth(r: Rules, m: Record<string, unknown>, cutoff: number | null): Record<string, unknown> {
  const out: Record<string, unknown> = { ...m };
  const at = Array.isArray(m.at) ? (m.at as number[]) : [];
  const times: number[] = [];
  let t = 0;
  for (let i = 0; i < at.length; i++) times.push((t = i === 0 ? at[0] : t + at[i]));
  // The rounds kept: rounds are in time order, so the delay cuts off the end.
  let n = times.length;
  if (cutoff !== null) while (n > 0 && times[n - 1] > cutoff) n--;
  const cols = ["tsum", "build", "skillType", "scriptVersion", "device", "source", "settings", "duration", "score", "baseCoins", "finalCoins", "medals", "items", "between", "skillFix"];
  if (n < times.length) for (const c of cols) if (Array.isArray(m[c])) out[c] = (m[c] as unknown[]).slice(0, n);
  out.n = n;
  const kept = times.slice(0, n).map((x) => roundTime(r, x));
  out.at = kept.map((x, i) => (i === 0 ? x : x - kept[i - 1]));
  const dict = { ...((m.dict ?? {}) as Record<string, unknown[]>) };
  out.dict = dict;
  const drop = new Set(r.drop ?? []);
  for (const c of ["scriptVersion", "skillType", "source"]) {
    if (!drop.has(c)) continue;
    dict[c] = [""];
    if (Array.isArray(out[c])) out[c] = (out[c] as unknown[]).map(() => 0);
  }
  if (drop.has("items") && Array.isArray(out.items)) out.items = (out.items as unknown[]).map(() => null);
  // Settings: keep only what may be shown, then merge the entries that became the same, so the
  // column no longer tells the original settings apart.
  if ((drop.has("settings") || drop.has("items")) && Array.isArray(dict.settings)) {
    const keep = drop.has("settings") ? new Set(r.keepSettings ?? []) : null;
    const allowed = (k: string) => (keep ? keep.has(k) : true) && !(drop.has("items") && ITEM_KEYS.includes(k));
    const cleaned = dict.settings.map((s) => {
      try {
        const o = JSON.parse(String(s)) as Record<string, unknown>;
        return JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => allowed(k))));
      } catch {
        return "{}";
      }
    });
    const index = new Map<string, number>();
    const remap = cleaned.map((s) => {
      if (!index.has(s)) index.set(s, index.size);
      return index.get(s)!;
    });
    dict.settings = [...index.keys()];
    if (Array.isArray(out.settings)) out.settings = (out.settings as (number | null)[]).map((i) => (i === null ? null : remap[i] ?? 0));
  }
  // The time between rounds goes when asked, under a time rule (it would give exact gaps), and when
  // devices merge (it is per device and would link rounds back into devices).
  if (drop.has("between") || r.time || r.devices === "merge") delete out.between;
  if (r.devices === "merge") {
    dict.device = ["Device 1"];
    if (Array.isArray(out.device)) out.device = (out.device as unknown[]).map(() => 0);
  }
  if (r.figures) {
    for (const c of ["score", "baseCoins", "finalCoins", "medals"]) {
      if (Array.isArray(out[c])) out[c] = (out[c] as (number | null)[]).map((v) => (v === null ? v : Math.round(sig(v, r.figures!)!)));
    }
  }
  const step = lengthStep(r);
  if (step && Array.isArray(out.duration)) {
    out.duration = (out.duration as (number | null)[]).map((v) => (v === null ? v : Math.max(step, Math.round(v / step) * step)));
  }
  return out;
}

// A collection file under the rules: its device's name merged when devices are.
export function ruleOwned(r: Rules, o: Record<string, unknown>): Record<string, unknown> {
  if (r.devices !== "merge") return o;
  const out: Record<string, unknown> = { ...o };
  if (out.list && typeof out.list === "object") out.list = { ...(out.list as Record<string, unknown>), device: "Device 1" };
  if ("device" in out) out.device = "Device 1";
  return out;
}

// A file under the rules, by its name. null: the rules leave it out (owned files when owned is off).
export function ruleFile(r: Rules, file: string, json: Record<string, unknown>, cutoff: number | null): Record<string, unknown> | null {
  if (file === "manifest.json") return ruleManifest(r, json, cutoff);
  if (MONTH.test(file)) return ruleMonth(r, json, cutoff);
  if (OWNED.test(file)) return r.owned === false ? null : ruleOwned(r, json);
  return json;
}

// Whether the rules hide a file outright (so the list leaves it out).
export const ruleHides = (r: Rules | null, file: string) => !!r && r.owned === false && OWNED.test(file);
