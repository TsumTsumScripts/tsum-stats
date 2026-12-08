// The global engine's files for one command, read from the global site's Worker (the GLOBAL
// service binding), as the page reads them. Each part is slimmed as it is parsed: the cells and
// bins of Tsums the command doesn't name are dropped before the engine decodes them, so a
// command holds its own Tsums' rows only (docs/DISCORD-BOT.md: Data; phase 1 measured ~20 MB for
// 90 days, and the same figures as unslimmed). A loader lives for one command: the engine keeps
// what it decodes, and a long-lived isolate would grow and go stale.

import { net } from "./discord";

export const BASE = "https://tsumstats.page/data/global/";
/** The most part files a command may load (90 days is about 90). */
export const MAX_PARTS = 120;

export interface ManifestTsum {
  tsum: string;
  rounds: number;
  contributors?: number;
  contributors7?: number;
  contributorsAll?: number;
  newest?: Record<string, number>;
}
export interface Manifest {
  generatedAt?: string;
  minContributors?: number;
  medalTsums?: string[];
  parts?: { from: string; to: string; file: string }[];
  tsums?: ManifestTsum[];
}

/** A file the global site doesn't have (the engine re-reads the manifest on a 404). */
export class Missing extends Error {
  status = 404;
}

type Table = { n: number; tsum?: unknown[] } & Record<string, unknown>;

/** Keeps the rows of `keep`'s Tsums in a part's cells and bins tables, in place. */
export function slim(part: Record<string, unknown>, keep: Set<string>): Record<string, unknown> {
  for (const key of ["cells", "bins"]) {
    const t = part[key] as Table | undefined;
    if (!t || !Array.isArray(t.tsum) || typeof t.n !== "number") continue;
    const rows: number[] = [];
    for (let i = 0; i < t.n; i++) if (keep.has(t.tsum[i] as string)) rows.push(i);
    for (const [k, v] of Object.entries(t)) if (Array.isArray(v) && v.length === t.n) t[k] = rows.map(i => v[i]);
    t.n = rows.length;
  }
  return part;
}

/** How many of the manifest's part files cover `from` ("YYYY-MM-DD") onwards. */
export const partsFrom = (m: Manifest, from: string) => (m.parts ?? []).filter(p => p.to > from).length;

/**
 * The global site's files over the public URL (same zone: it reaches tsum-global's custom domain
 * without the binding). Part names carry their hash, so they are cached at the edge.
 */
export const publicFiles = {
  fetch: (url: string) => net.fetch(url, { cf: { cacheEverything: true, cacheTtl: 86400 } } as RequestInit),
} as unknown as Fetcher;

/**
 * The engine's loader ({json(name, {fresh})}) for the Tsums in `keep`, and the manifest it read
 * (the first read is kept, so the bot and the engine see the same one). The manifest comes
 * through the GLOBAL binding; parts through `parts` (the public URL): a request may make at most
 * 32 service binding calls, and 90 days is about 90 parts.
 */
export function slimLoader(global: Fetcher, keep: Set<string>, parts: Fetcher = publicFiles) {
  let manifest: Promise<Manifest> | null = null;
  // `fresh` (the engine's re-read after a 404) is a plain second read: the binding has no cache of its own.
  const read = async (from: Fetcher, name: string) => {
    const res = await from.fetch(BASE + name);
    if (res.status === 404) throw new Missing(`${name}: 404`);
    if (!res.ok) throw new Error(`${name}: ${res.status}`);
    return res.json<Record<string, unknown>>();
  };
  const first = () => (manifest ??= read(global, "manifest.json") as Promise<Manifest>);
  return {
    manifest: first,
    async json(name: string, { fresh = false } = {}): Promise<unknown> {
      if (name === "manifest.json") return fresh ? (manifest = read(global, name) as Promise<Manifest>) : first();
      return slim(await read(parts, name), keep);
    },
  };
}
