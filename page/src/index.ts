// tsumstats.page's Worker (wrangler.jsonc): a player's page is /@<name>, the viewer's index.html
// from static assets. The viewer reads its data here:
//   GET /page-data/<name>/        → {"title", "updatedAt", "files": [name]}
//   GET /page-data/<name>/<file>  → the file (JSON), ETag its sha
// (/@<name> itself is answered here too, with the viewer's index.html.)
// both from GAP Companion's public route (GET /v1/public/<name>[/<file>], x-public-key), cached in
// this data centre. The file list is kept 60 s and checked before every file, so a page made
// private, lapsed or deleted is gone within a minute; a file is kept by its sha (content never
// changes under a sha). Any page not shown is the same 404. Nothing here is ever indexed.

export interface Env {
  ASSETS: Fetcher;
  COMPANION_API: string;
  PUBLIC_PAGES_KEY?: string;
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NAME_MAX = 30;
const FILE = /^[a-z0-9][a-z0-9-]{0,80}\.json$/;
const LIST_SECONDS = 60;
const FILE_SECONDS = 86_400;
// Cache keys live under a host no one requests, so a visitor's URL (or query) never picks one.
const KEY_HOST = "https://cache.tsumstats.page.internal";

// On every answer from this Worker (static assets get theirs from site/_headers).
const BASE_HEADERS: Record<string, string> = {
  "x-robots-tag": "noindex, nofollow, noarchive",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
};

interface List {
  title: string;
  updatedAt: string;
  files: Record<string, string>;
}

const answer = (body: BodyInit | null, status: number, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...BASE_HEADERS, ...headers } });

const jsonAnswer = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  answer(JSON.stringify(v), status, { "content-type": "application/json; charset=utf-8", ...headers });

// The same answer for every page not shown, browsers may keep it a minute.
const notFound = () => jsonAnswer({ error: "not-found" }, 404, { "cache-control": "public, max-age=60" });
const unavailable = () => jsonAnswer({ error: "unavailable" }, 502, { "cache-control": "no-store" });

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return answer(null, 405, { allow: "GET, HEAD" });
    // /@<name>/anything → /@<name> (the query and hash too: the hash never reaches here anyway).
    const page = /^\/@([^/]+)(\/.*)?$/.exec(url.pathname);
    if (page?.[2] !== undefined) return answer(null, 301, { location: `/@${page[1]}`, "cache-control": "public, max-age=3600" });
    // The viewer's page, whatever the name: it reads it from the address and asks /page-data/.
    if (page) return env.ASSETS.fetch(new Request(new URL("/", url), { method: req.method, headers: req.headers }));
    const m = /^\/page-data\/([^/]+)\/([^/]*)$/.exec(url.pathname);
    if (!m) return env.ASSETS.fetch(req);
    const name = m[1];
    const file = m[2];
    if (name.length > NAME_MAX || !NAME.test(name) || (file && !FILE.test(file))) return notFound();
    const list = await fileList(env, ctx, name);
    if (list === "unavailable") return unavailable();
    if (!list) return notFound();
    if (!file) {
      return jsonAnswer({ title: list.title, updatedAt: list.updatedAt, files: Object.keys(list.files) }, 200, { "cache-control": "no-cache" });
    }
    const sha = list.files[file];
    if (!sha) return notFound();
    const etag = `"${sha}"`;
    const headers = { etag, "cache-control": "no-cache" };
    const match = (req.headers.get("if-none-match") || "").split(",").map((s) => s.trim().replace(/^W\//, ""));
    if (match.includes(etag)) return answer(null, 304, headers);
    const body = await fileBody(env, ctx, name, file, sha);
    if (body === "unavailable") return unavailable();
    if (!body) return notFound();
    return answer(body, 200, { ...headers, "content-type": "application/json; charset=utf-8" });
  },
};

const cacheKey = (path: string) => new Request(`${KEY_HOST}/${path}`);

// The page's file list: from this data centre's cache (60 s), else from Companion. null: not shown
// (cached too, so a stream of requests for one name asks Companion once a minute).
async function fileList(env: Env, ctx: ExecutionContext, name: string): Promise<List | null | "unavailable"> {
  const key = cacheKey(`list/${name}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit.status === 200 ? ((await hit.json()) as List) : null;
  const res = await companion(env, `/v1/public/${name}`);
  if (!res) return "unavailable";
  if (res.status !== 200 && res.status !== 404) return "unavailable";
  const list = res.status === 200 ? listOf(await res.json().catch(() => null)) : null;
  if (res.status === 200 && !list) return "unavailable";
  const stored = new Response(list ? JSON.stringify(list) : null, {
    status: list ? 200 : 404,
    headers: { "cache-control": `public, max-age=${LIST_SECONDS}` },
  });
  ctx.waitUntil(cache.put(key, stored));
  return list;
}

// A file's JSON text by its sha: from cache, else from Companion (which still checks the page is
// shown). null: Companion says it is not (the page changed in the last minute).
async function fileBody(env: Env, ctx: ExecutionContext, name: string, file: string, sha: string): Promise<ReadableStream | null | "unavailable"> {
  const key = cacheKey(`file/${sha}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit?.body) return hit.body;
  const res = await companion(env, `/v1/public/${name}/${file}`);
  if (!res) return "unavailable";
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.body) return "unavailable";
  // A newer publish in between: this is another file than the list names, so it is not kept.
  if (res.headers.get("etag") !== `"${sha}"`) return res.body;
  // fetch hands the body back unzipped; it is stored and sent as JSON (the edge compresses it).
  const [mine, keep] = res.body.tee();
  const stored = new Response(keep, { headers: { "cache-control": `public, max-age=${FILE_SECONDS}`, "content-type": "application/json" } });
  ctx.waitUntil(cache.put(key, stored));
  return mine;
}

async function companion(env: Env, path: string): Promise<Response | null> {
  if (!env.PUBLIC_PAGES_KEY) return null;
  try {
    return await fetch(env.COMPANION_API.replace(/\/+$/, "") + path, { headers: { "x-public-key": env.PUBLIC_PAGES_KEY } });
  } catch {
    return null;
  }
}

// Companion's {title, updatedAt, files: {name: sha}}, checked; null when it isn't that.
function listOf(v: unknown): List | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.title !== "string" || typeof o.updatedAt !== "string" || !o.files || typeof o.files !== "object") return null;
  const files: Record<string, string> = {};
  for (const [k, s] of Object.entries(o.files as Record<string, unknown>)) {
    if (FILE.test(k) && typeof s === "string" && /^[0-9a-f]{64}$/.test(s)) files[k] = s;
  }
  return { title: o.title, updatedAt: o.updatedAt, files };
}
