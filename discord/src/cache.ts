// Drawn cards kept in the Cache API (this data centre's; it works on the zone route, not on
// workers.dev), so the same comparison asked again before the global site's next hourly files is
// answered without loading parts or drawing. The key holds everything the card depends on: the
// request (the link's params), the range's first day (the range moves at 00:00 UTC) and the
// manifest's generatedAt (new files, new figures), and the card's version.
import type { CompareRequest } from "./filter";
import { firstDay, linkParams } from "./filter";

/** Bumped when the card's drawing or rules change, so cards drawn before aren't served after a deploy. */
export const CARD_VERSION = 2;

/** How long a card is kept: the global site's files are made hourly. */
export const KEEP_S = 3600;

/** The cache key, a URL on the Worker's own route (never fetched). */
export function cardKey(r: CompareRequest, generatedAt: string, now = new Date()): string {
  const p = linkParams(r);
  p.set("first", firstDay(r.days, now));
  p.set("at", generatedAt);
  p.set("v", String(CARD_VERSION));
  return `https://tsumstats.page/discord/cache/card?${p}`;
}

export interface Kept { png: Uint8Array; alt: string }

const cache = () => (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default ?? null;

/** The kept card for `key`, or null; a cache error is a miss. */
export async function getCard(key: string): Promise<Kept | null> {
  try {
    const res = await cache()?.match(key);
    if (!res) return null;
    return { png: new Uint8Array(await res.arrayBuffer()), alt: decodeURIComponent(res.headers.get("x-alt") ?? "") };
  } catch (e) {
    console.warn(`card cache: ${(e as Error).message}`);
    return null;
  }
}

/** Keeps a card; a cache error only logs. */
export async function putCard(key: string, card: Kept): Promise<void> {
  try {
    await cache()?.put(key, new Response(card.png, {
      headers: { "content-type": "image/png", "cache-control": `public, max-age=${KEEP_S}`, "x-alt": encodeURIComponent(card.alt) },
    }));
  } catch (e) {
    console.warn(`card cache: ${(e as Error).message}`);
  }
}
