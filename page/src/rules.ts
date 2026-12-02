// Public rules (gap-companion PUBLIC-PAGES-PLAN.md, item 5): one rule set for every public page, in
// the PUBLIC_RULES var, that hides or coarsens what a page shows without the publisher changing
// anything. Empty (the default) means every file passes through untouched. Each rule is off until
// set:
//   time: "minute" | "hour" | "day"   round times down: each round's end, the manifest's dates
//   figures: N                        score, coins and medals to N significant figures (1–6)
//   duration: S                       round lengths to S seconds
//   drop: [column]                    blank whole columns: scriptVersion, skillType, source, items,
//                                     between, settings (settings keeps keepSettings' keys)
//   keepSettings: [key]               the settings kept when "settings" is dropped
//   delayHours: H                     leave out rounds that ended in the last H hours (from the hour)
//   devices: "merge"                  every device as one, hiding how many there are
//   owned: false                      leave out the collection (owned-*.json)
// v: the rule set's version, bumped on every change; it keys the cache, so a change reaches every
// page at its next read. Files are the snapshot's (tsum-stats internal/stats/snapshot.go).

export interface Rules {
  v: number;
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

// The var as rules, or null when there are none (or it can't be read: then nothing is changed,
// and the Worker logs it). Unknown keys and bad values are left out.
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
  const out: Rules = { v: Number.isInteger(r.v) ? (r.v as number) : 0 };
  if (typeof r.time === "string" && r.time in UNIT) out.time = r.time as Rules["time"];
  if (Number.isInteger(r.figures) && (r.figures as number) >= 1 && (r.figures as number) <= 6) out.figures = r.figures as number;
  if (Number.isInteger(r.duration) && (r.duration as number) >= 1) out.duration = r.duration as number;
  if (Array.isArray(r.drop)) out.drop = r.drop.filter((c): c is string => typeof c === "string" && DROPPABLE.includes(c));
  if (Array.isArray(r.keepSettings)) out.keepSettings = r.keepSettings.filter((k): k is string => typeof k === "string");
  if (Number.isInteger(r.delayHours) && (r.delayHours as number) >= 1) out.delayHours = r.delayHours as number;
  if (r.devices === "merge") out.devices = "merge";
  if (r.owned === false) out.owned = false;
  const any = out.time || out.figures || out.duration || out.drop?.length || out.delayHours || out.devices || out.owned === false;
  return any ? out : null;
}

// What the viewer is told: the rules that change what it shows, for its note.
export function rulesNote(r: Rules | null) {
  if (!r) return null;
  return {
    ...(r.time ? { time: r.time } : {}),
    ...(r.figures || r.duration ? { rounded: true } : {}),
    ...(r.delayHours ? { delayHours: r.delayHours } : {}),
    ...(r.devices ? { devicesMerged: true } : {}),
    ...(r.drop?.length ? { hidden: r.drop } : {}),
  };
}

// The time before which rounds are shown (unix seconds), from the start of this hour, or null.
export function cutoffOf(r: Rules, now = Date.now()): number | null {
  return r.delayHours ? Math.floor(now / 3_600_000) * 3600 - r.delayHours * 3600 : null;
}

const roundTime = (r: Rules, t: number) => (r.time ? Math.floor(t / UNIT[r.time]) * UNIT[r.time] : t);

const sig = (n: number | null, digits: number) => {
  if (n === null || !Number.isFinite(n) || n === 0) return n;
  const p = Math.pow(10, Math.ceil(Math.log10(Math.abs(n))) - digits);
  return p >= 1 ? Math.round(n / p) * p : Math.round(n);
};

// "2026-08-26 09:42:09" or ISO → rounded and capped the same way, written back in its own style.
function stamp(r: Rules, v: unknown, cutoff: number | null): unknown {
  if (typeof v !== "string") return v;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? v.replace(" ", "T") + "Z" : v;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return v;
  let t = roundTime(r, Math.floor(ms / 1000));
  if (cutoff !== null && t > cutoff) t = roundTime(r, cutoff);
  const out = new Date(t * 1000).toISOString();
  return v.includes("T") ? out.replace(".000Z", "Z") : out.slice(0, 19).replace("T", " ");
}

// manifest.json under the rules.
export function ruleManifest(r: Rules, m: Record<string, unknown>, now = Date.now()): Record<string, unknown> {
  const cutoff = cutoffOf(r, now);
  const out: Record<string, unknown> = { ...m, public: { v: r.v, ...rulesNote(r) } };
  for (const k of ["generatedAt", "first", "last"]) out[k] = stamp(r, m[k], cutoff);
  if (Array.isArray(m.months)) {
    out.months = (m.months as Record<string, unknown>[]).map((mo) => ({ ...mo, first: stamp(r, mo.first, cutoff), last: stamp(r, mo.last, cutoff) }));
  }
  if (r.figures && Array.isArray(m.tsums)) {
    // Per-Tsum figures, best and lowest included; counts and Tsum ids stay.
    const keep = new Set(["tsum", "rounds", "earnedRounds", "expRounds"]);
    out.tsums = (m.tsums as Record<string, unknown>[]).map((t) =>
      Object.fromEntries(Object.entries(t).map(([k, v]) => [k, !keep.has(k) && typeof v === "number" ? sig(v, r.figures!) : v])),
    );
  }
  if (r.devices === "merge" && Array.isArray(m.devices)) {
    const ds = m.devices as Record<string, unknown>[];
    const rounds = ds.reduce((n, d) => n + (typeof d.rounds === "number" ? d.rounds : 0), 0);
    out.devices = ds.length ? [{ ...ds[0], device: "Device 1", rounds }] : [];
  }
  if (r.drop?.includes("skillType")) out.skillTypes = [];
  if (r.drop?.includes("settings")) out.playSettings = {};
  if (r.owned === false) out.owned = [];
  return out;
}

// A month file (rounds-YYYY-MM.json, column-wise; `at` is the first round's time, then each next
// one's gap) under the rules.
export function ruleMonth(r: Rules, m: Record<string, unknown>, now = Date.now()): Record<string, unknown> {
  const out: Record<string, unknown> = { ...m };
  const at = Array.isArray(m.at) ? (m.at as number[]) : [];
  const times: number[] = [];
  let t = 0;
  for (let i = 0; i < at.length; i++) times.push((t = i === 0 ? at[0] : t + at[i]));
  const cutoff = cutoffOf(r, now);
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
  const blank = (c: string) => {
    if (!Array.isArray(out[c])) return;
    dict[c] = [""];
    out[c] = (out[c] as unknown[]).map(() => 0);
  };
  for (const c of r.drop ?? []) {
    if (c === "settings") {
      const keep = new Set(r.keepSettings ?? []);
      dict.settings = (dict.settings ?? []).map((s) => {
        try {
          const o = JSON.parse(String(s)) as Record<string, unknown>;
          return JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => keep.has(k))));
        } catch {
          return "{}";
        }
      });
    } else if (c === "items") {
      if (Array.isArray(out.items)) out.items = (out.items as unknown[]).map(() => null);
    } else if (c === "between") {
      delete out.between; // as a snapshot from before it: no such figure
    } else {
      blank(c);
    }
  }
  // Times coarser than a minute make the time between rounds meaningless.
  if (r.time && r.time !== "minute") delete out.between;
  if (r.devices === "merge" && Array.isArray(out.device)) {
    dict.device = ["Device 1"];
    out.device = (out.device as unknown[]).map(() => 0);
  }
  if (r.figures) {
    for (const c of ["score", "baseCoins", "finalCoins", "medals"]) {
      if (Array.isArray(out[c])) out[c] = (out[c] as (number | null)[]).map((v) => sig(v, r.figures!));
    }
  }
  if (r.duration && Array.isArray(out.duration)) {
    out.duration = (out.duration as (number | null)[]).map((v) => (v === null ? v : Math.max(r.duration!, Math.round(v / r.duration!) * r.duration!)));
  }
  return out;
}

// A file under the rules, by its name. null: the rules leave it out (owned files when owned is off).
export function ruleFile(r: Rules, file: string, json: Record<string, unknown>, now = Date.now()): Record<string, unknown> | null {
  if (file === "manifest.json") return ruleManifest(r, json, now);
  if (/^rounds-\d{4}-\d{2}\.json$/.test(file)) return ruleMonth(r, json, now);
  if (/^owned-\d+\.json$/.test(file)) return r.owned === false ? null : json;
  return json;
}

// Whether the rules hide a file outright (so the list leaves it out).
export const ruleHides = (r: Rules | null, file: string) => !!r && r.owned === false && /^owned-\d+\.json$/.test(file);
