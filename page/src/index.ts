// tsumstats.page's Worker (wrangler.jsonc): a player's page is /@<name>, the viewer's index.html
// from static assets. The viewer reads its data here:
//   GET /page-data/<name>/        → {"title", "updatedAt", "files": [name]}
//   GET /page-data/<name>/<file>  → the file (JSON), ETag its sha
// (/@<name> itself is answered here too, with the viewer's index.html.)
// The host is the global site's (../global): these paths reach this Worker by its routes, and any
// file the global site doesn't have by its PAGE binding (page/README.md).
// both from GAP Companion's public route (GET /v1/public/<name>[/<file>], x-public-key), cached in
// this data centre. The file list is kept 60 s and checked before every file, so a page made
// private, lapsed or deleted is gone within a minute; a file is kept by its sha (content never
// changes under a sha). Any page not shown is the same 404. Nothing here is ever indexed.

import { changesHourly, cutoffOf, parseRules, ruleFile, ruleHides, rulesId, rulesNote, type Rules } from "./rules";

export interface Env {
  ASSETS: Fetcher;
  // The public rules (src/rules.ts): JSON text or an object; empty means none.
  PUBLIC_RULES?: string | Record<string, unknown>;
  COMPANION_API: string;
  PUBLIC_PAGES_KEY?: string;
  REPORT_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NAME_MAX = 30;
const FILE = /^[a-z0-9][a-z0-9-]{0,80}\.json$/;
const LIST_SECONDS = 60;
const FILE_SECONDS = 86_400;
// The viewer reads a file up to the same size (ui/src/lib/snapshot/worker.js MAX_BYTES).
const MAX_BYTES = 64 * 1024 * 1024;
// The largest file the rules change: parse, change and write fit the Worker's 128 MB at about 4x.
const MAX_RULED_BYTES = 24 * 1024 * 1024;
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
    // A report from a page's form, passed on to Companion (nothing about the sender goes with it).
    if (url.pathname === "/page-report") return req.method === "POST" ? report(req, env) : answer(null, 405, { allow: "POST" });
    if (req.method !== "GET" && req.method !== "HEAD") return answer(null, 405, { allow: "GET, HEAD" });
    // /@<name> (or /%40<name>, as some apps write it) with anything after → /@<name>; no name → /.
    // Names are lower-case: /@Alice → /@alice.
    const page = /^\/(?:@|%40)([^/]*)(\/.*)?$/i.exec(url.pathname);
    if (page && (!page[1] || page[2] !== undefined || !url.pathname.startsWith("/@") || page[1] !== page[1].toLowerCase())) {
      return answer(null, 301, { location: page[1] ? `/@${page[1].toLowerCase()}` : "/", "cache-control": "public, max-age=3600" });
    }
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
    // An old name its owner chose to redirect: the list says where to (the viewer goes there).
    if ("moved" in list) return file ? notFound() : jsonAnswer({ moved: list.moved }, 200, { "cache-control": "no-cache" });
    const rules = parseRules(env.PUBLIC_RULES);
    if (!file) {
      const files = Object.keys(list.files).filter((f) => !ruleHides(rules, f));
      // Under a time or delay rule, when it last published would say more than the page does.
      const updatedAt = rules?.time || rules?.delayHours ? null : list.updatedAt;
      return jsonAnswer({ title: list.title, updatedAt, files, rules: rulesNote(rules) }, 200, { "cache-control": "no-cache" });
    }
    const sha = list.files[file];
    if (!sha || ruleHides(rules, file)) return notFound();
    if (rules) return ruled(req, env, ctx, rules, name, file, sha);
    const etag = `"${sha}"`;
    const match = (req.headers.get("if-none-match") || "").split(",").map((s) => s.trim().replace(/^W\//, ""));
    if (match.includes(etag)) return answer(null, 304, { etag, "cache-control": "no-cache" });
    // HEAD: what the list says, with no fetch.
    if (req.method === "HEAD") return answer(null, 200, { etag, "cache-control": "no-cache", "content-type": "application/json; charset=utf-8" });
    const got = await fileBody(env, ctx, name, file, sha);
    if (got === "unavailable") return unavailable();
    if (!got) return notFound();
    // The tag of what is sent: a publish in the last minute may have replaced the listed file.
    return answer(got.body, 200, { etag: `"${got.sha}"`, "cache-control": "no-cache", "content-type": "application/json; charset=utf-8" });
  },
};

const cacheKey = (path: string) => new Request(`${KEY_HOST}/${path}`);

// A file under the rules: made once per file, rule set (and, with a delay, hour, for the files the
// hour can change) in this data centre, and kept like a file. Its tag names all of them, so a
// browser's copy follows a rule change.
async function ruled(req: Request, env: Env, ctx: ExecutionContext, rules: Rules, name: string, file: string, sha: string): Promise<Response> {
  const cutoff = cutoffOf(rules);
  const variant = `${sha}-${await rulesId(rules)}${changesHourly(rules, file, cutoff) ? `-${cutoff}` : ""}`;
  const etag = `"${variant}"`;
  const headers = { etag, "cache-control": "no-cache", "content-type": "application/json; charset=utf-8" };
  const match = (req.headers.get("if-none-match") || "").split(",").map((s) => s.trim().replace(/^W\//, ""));
  if (match.includes(etag)) return answer(null, 304, headers);
  if (req.method === "HEAD") return answer(null, 200, headers);
  const key = cacheKey(`ruled/${file}/${variant}`);
  const hit = await caches.default.match(key);
  if (hit?.body) return answer(hit.body, 200, headers);
  const got = await fileBody(env, ctx, name, file, sha);
  if (got === "unavailable") return unavailable();
  if (!got) return notFound();
  // Parsed whole: past MAX_RULED_BYTES the Worker's memory isn't enough, so the page can't show it
  // (better than showing it unruled).
  let text: string;
  try {
    text = await new Response(got.body.pipeThrough(capped(MAX_RULED_BYTES))).text();
  } catch {
    console.error(`rules: ${file} of ${name} is past ${MAX_RULED_BYTES} bytes, not shown`);
    return unavailable();
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return unavailable();
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return unavailable();
  const out = ruleFile(rules, file, json as Record<string, unknown>, cutoff);
  if (!out) return notFound();
  const body = JSON.stringify(out);
  // Kept only when it is the file the list named (not one replaced in the last minute).
  if (got.sha === sha) {
    ctx.waitUntil(caches.default.put(key, new Response(body, { headers: { "cache-control": `public, max-age=${FILE_SECONDS}` } })).catch(() => {}));
  }
  return answer(body, 200, { ...headers, etag: got.sha === sha ? etag : `"${got.sha}-${await rulesId(rules)}"` });
}

// The page's file list: from this data centre's cache (60 s), else from Companion. null: not shown
// (cached too, so a stream of requests for one name asks Companion once a minute).
async function fileList(env: Env, ctx: ExecutionContext, name: string): Promise<List | { moved: string } | null | "unavailable"> {
  const key = cacheKey(`list/${name}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit.status === 200 ? ((await hit.json()) as List | { moved: string }) : null;
  const res = await companion(env, `/v1/public/${name}`);
  if (!res) return "unavailable";
  if (res.status !== 200 && res.status !== 404) return "unavailable";
  const got = res.status === 200 ? await res.json().catch(() => null) : null;
  const moved = got && typeof got === "object" && typeof (got as { moved?: unknown }).moved === "string" ? (got as { moved: string }).moved : null;
  const list = moved !== null ? (NAME.test(moved) && moved.length <= NAME_MAX ? { moved } : null) : res.status === 200 ? listOf(got) : null;
  if (res.status === 200 && !list) return "unavailable";
  const stored = new Response(list ? JSON.stringify(list) : null, {
    status: list ? 200 : 404,
    headers: { "cache-control": `public, max-age=${LIST_SECONDS}` },
  });
  ctx.waitUntil(cache.put(key, stored));
  return list;
}

// A file's JSON text and the sha it is: from cache, else from Companion (which still checks the page
// is shown). null: Companion says it is not (the page changed in the last minute). A file that
// unpacks past MAX_BYTES is cut off with an error and never kept.
async function fileBody(
  env: Env,
  ctx: ExecutionContext,
  name: string,
  file: string,
  sha: string,
): Promise<{ body: ReadableStream; sha: string } | null | "unavailable"> {
  const key = cacheKey(`file/${sha}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit?.body) return { body: hit.body, sha };
  const res = await companion(env, `/v1/public/${name}/${file}`);
  if (!res) return "unavailable";
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.body) return "unavailable";
  const got = (res.headers.get("etag") || "").replace(/^W\//, "").replace(/"/g, "");
  if (!/^[0-9a-f]{64}$/.test(got)) return "unavailable";
  // fetch hands the body back unzipped; it is stored and sent as JSON (the edge compresses it).
  const body = res.body.pipeThrough(capped(MAX_BYTES));
  // A newer publish in between: another file than the list names, so it is not kept under this sha.
  if (got !== sha) return { body, sha: got };
  const [mine, keep] = body.tee();
  const stored = new Response(keep, { headers: { "cache-control": `public, max-age=${FILE_SECONDS}`, "content-type": "application/json" } });
  ctx.waitUntil(cache.put(key, stored).catch(() => {}));
  return { body: mine, sha };
}

// Passes bytes through until `max`, then errors the stream (a small gzip can unpack to gigabytes).
function capped(max: number): TransformStream<Uint8Array, Uint8Array> {
  let total = 0;
  return new TransformStream({
    transform(chunk, out) {
      total += chunk.byteLength;
      if (total > max) throw new Error("too large");
      out.enqueue(chunk);
    },
  });
}

// POST /page-report {"name", "kind", "text"}: a small JSON body only, checked again by Companion.
async function report(req: Request, env: Env): Promise<Response> {
  if (!/^application\/json\b/i.test(req.headers.get("content-type") || "")) return jsonAnswer({ error: "content-type" }, 415);
  if (Number(req.headers.get("content-length") || 0) > 2048) return jsonAnswer({ error: "too-large" }, 413);
  // The limiter keys on the address in memory only; nothing about the sender is kept or sent on.
  const ip = req.headers.get("cf-connecting-ip") || "";
  if (env.REPORT_LIMIT && !(await env.REPORT_LIMIT.limit({ key: ip })).success) return jsonAnswer({ error: "rate-limited" }, 429, { "retry-after": "60" });
  const text = await readCapped(req, 2048);
  if (text === null) return jsonAnswer({ error: "too-large" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonAnswer({ error: "bad-body" }, 400);
  }
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (typeof o.name !== "string" || !NAME.test(o.name) || o.name.length > NAME_MAX) return jsonAnswer({ error: "bad-body" }, 400);
  const res = await companion(env, "/v1/public/report", { name: o.name, kind: o.kind, text: typeof o.text === "string" ? o.text.slice(0, 500) : "" });
  if (!res) return unavailable();
  return jsonAnswer(res.status === 202 ? { ok: true } : { error: res.status === 400 ? "bad-body" : "unavailable" }, res.status === 202 ? 202 : res.status === 400 ? 400 : 502, {
    "cache-control": "no-store",
  });
}

// The body as text, or null past `max` bytes (stops reading there).
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}

// A GET (or, with `body`, a POST of JSON) to Companion with the key; null when it can't be reached.
async function companion(env: Env, path: string, body?: unknown): Promise<Response | null> {
  if (!env.PUBLIC_PAGES_KEY) return null;
  try {
    return await fetch(env.COMPANION_API.replace(/\/+$/, "") + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-public-key": env.PUBLIC_PAGES_KEY, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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
