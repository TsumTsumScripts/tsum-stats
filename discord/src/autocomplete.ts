// Tsum suggestions for /compare's tsum options, as the player types. Names come from the page's
// own catalog (ui/public/data/catalog.json, bundled, as global/src/catalog.ts does); round
// counts from the global site's manifest (manifest.json's `tsums`), read through the GLOBAL
// service binding and kept a few minutes. Discord gives autocomplete 3 seconds, so the manifest
// is waited for only briefly: without it the suggestions are by name alone.
import catalog from "../../ui/public/data/catalog.json";

export interface Tsum {
  id: string;
  /** The name shown: the Global build's, else the English one (a Japan-only Tsum). */
  name: string;
  japanOnly: boolean;
  /** Every name it can be found by, folded (fold()). */
  keys: string[];
}

/**
 * Lower case, accents and full-width forms folded, anything but letters, digits and "+" dropped:
 * "+" tells Tsums apart (Ariel and Ariel+).
 */
export const fold = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, " ").trim();

type Entry = { id: string; global?: string; en?: string; jp?: string };

/** The catalog's Tsums that have a name (the nameless ones are internal variants). */
export const TSUMS: Tsum[] = (catalog.tsums as Entry[])
  .filter(t => t.global || t.en)
  .map(t => ({
    id: t.id,
    name: (t.global || t.en) as string,
    japanOnly: !t.global,
    keys: [...new Set([t.global, t.en, t.jp, t.id].filter((n): n is string => Boolean(n)).map(fold).filter(Boolean))],
  }));
export const BY_ID = new Map(TSUMS.map(t => [t.id, t]));

/** How well folded `q` matches a Tsum: 0 for none, else higher is better. */
function score(t: Tsum, q: string): number {
  if (!q) return 1;
  let best = 0;
  for (const k of t.keys) {
    if (k === q) return 5;
    if (k.startsWith(q)) best = Math.max(best, 4);
    else if (k.split(" ").some(w => w.startsWith(q))) best = Math.max(best, 3);
    else if (k.replace(/ /g, "").includes(q.replace(/ /g, ""))) best = Math.max(best, 2);
  }
  return best;
}

/** Discord's limits on a choice. */
export const MAX_CHOICES = 25, MAX_NAME = 100;
const nf = new Intl.NumberFormat("en-US");

/**
 * Up to 25 choices for what the player typed, leaving out the ids in `picked`: best match first,
 * then most rounds (Tsums without rounds last). `rounds` is the manifest's per Tsum, or null
 * when it couldn't be read; the choice then has no count.
 */
export function suggest(typed: string, picked: Set<string>, rounds: Map<string, number> | null) {
  const q = fold(typed.slice(0, 100));
  return TSUMS
    .filter(t => !picked.has(t.id))
    .map(t => ({ t, s: score(t, q), r: rounds?.get(t.id) ?? 0 }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || b.r - a.r || a.t.name.localeCompare(b.t.name))
    .slice(0, MAX_CHOICES)
    .map(({ t, r }) => {
      const tags = [t.japanOnly ? "Japan" : "", rounds ? (r ? `${nf.format(r)} rounds` : "no rounds yet") : ""].filter(Boolean);
      return { name: (tags.length ? `${t.name} · ${tags.join(" · ")}` : t.name).slice(0, MAX_NAME), value: t.id };
    });
}

// ---- The manifest's round counts ----

const MANIFEST = "https://tsumstats.page/data/global/manifest.json";
/** How long counts are kept, and how long a suggestion waits for them. */
export const KEEP_MS = 10 * 60_000, WAIT_MS = 1_000;
let counts: { at: number; map: Map<string, number> } | null = null;
let loading: Promise<Map<string, number> | null> | null = null;

async function load(global: Fetcher): Promise<Map<string, number> | null> {
  try {
    const res = await global.fetch(MANIFEST);
    if (!res.ok) throw new Error(`manifest: ${res.status}`);
    const m = await res.json<{ tsums?: { tsum: string; rounds: number }[] }>();
    const map = new Map((m.tsums ?? []).map(t => [t.tsum, t.rounds]));
    counts = { at: Date.now(), map };
    return map;
  } catch (e) {
    console.warn(`autocomplete: no round counts (${(e as Error).message})`);
    return counts?.map ?? null;
  } finally {
    loading = null;
  }
}

/**
 * The round counts: fresh ones at once; else a read, waited for up to WAIT_MS (it goes on in
 * waitUntil to fill the cache for the next keystroke); stale ones or null meanwhile.
 */
export async function roundCounts(global: Fetcher, ctx: ExecutionContext): Promise<Map<string, number> | null> {
  if (counts && Date.now() - counts.at < KEEP_MS) return counts.map;
  loading ??= load(global);
  ctx.waitUntil(loading);
  const timeout = new Promise<null>(r => setTimeout(() => r(null), WAIT_MS));
  return (await Promise.race([loading, timeout])) ?? counts?.map ?? null;
}

/** For the tests: forget the kept counts. */
export const resetCounts = () => { counts = null; loading = null; };

// ---- The interaction ----

type Opt = { name: string; type: number; value?: unknown; focused?: boolean };

/** The focused option's text and the Tsum ids already in the command's other tsum options. */
export function focusOf(options: Opt[] | undefined): { name: string; typed: string; picked: Set<string> } | null {
  const opts = options ?? [];
  const f = opts.find(o => o.focused);
  if (!f) return null;
  const picked = new Set(opts.filter(o => o !== f && /^tsum\d$/.test(o.name) && typeof o.value === "string")
    .map(o => o.value as string).filter(v => BY_ID.has(v)));
  return { name: f.name, typed: typeof f.value === "string" ? f.value : "", picked };
}
