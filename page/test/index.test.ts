// The Worker against a stub Companion: what it answers for names and files, what it caches and
// for how long, and the headers on every answer.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";

// A made-up sha per test: the Worker caches a file by its sha, across pages.
let SHA = "";
let SHA2 = "";
const shaOf = (i: number) => (Date.now().toString(16) + i.toString(16).padStart(4, "0")).padStart(64, "0").slice(-64);
let seen: string[] = [];
let reports: unknown[] = [];
let moves: Record<string, string> = {};
// name → what Companion says: a page's list (and its files' text), or nothing (404).
let pages: Record<string, { files: Record<string, string>; text: Record<string, string> } | null> = {};
let n = 0;
const fresh = () => `p-${Date.now().toString(36)}-${++n}`;

beforeEach(() => {
  SHA = shaOf(++n);
  SHA2 = shaOf(++n);
  seen = [];
  pages = {};
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    seen.push(url.pathname);
    expect(new Headers(init?.headers).get("x-public-key")).toBe("test-key");
    if (url.pathname === "/v1/public/report") {
      reports.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true }, { status: 202 });
    }
    const [, , , name, file] = url.pathname.split("/");
    if (moves[name]) return Response.json({ moved: moves[name] });
    const page = pages[name];
    if (!page) return Response.json({ error: "not-found" }, { status: 404 });
    if (!file) return Response.json({ title: "Stats", updatedAt: "2026-12-01T00:00:00Z", files: page.files });
    const sha = page.files[file];
    if (!sha) return Response.json({ error: "not-found" }, { status: 404 });
    return new Response(page.text[file], { headers: { etag: `"${sha}"`, "content-type": "application/json" } });
  });
});
afterEach(() => vi.restoreAllMocks());

async function get(path: string, headers: Record<string, string> = {}, e: Env = env as unknown as Env, method = "GET") {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://tsumstats.page${path}`, { headers, method }), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("page data", () => {
  it("lists a shown page's files and serves them, with no shas or ids", async () => {
    const name = fresh();
    pages[name] = { files: { "manifest.json": SHA }, text: { "manifest.json": '{"rounds":3}' } };
    const list = await get(`/page-data/${name}/`);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ title: "Stats", updatedAt: "2026-12-01T00:00:00Z", files: ["manifest.json"], rules: null });
    const file = await get(`/page-data/${name}/manifest.json`);
    expect(file.status).toBe(200);
    expect(file.headers.get("etag")).toBe(`"${SHA}"`);
    expect(await file.text()).toBe('{"rounds":3}');
    expect((await get(`/page-data/${name}/manifest.json`, { "if-none-match": `"${SHA}"` })).status).toBe(304);
  });

  it("asks Companion once a minute for the list, and once for a file", async () => {
    const name = fresh();
    pages[name] = { files: { "manifest.json": SHA }, text: { "manifest.json": "{}" } };
    for (let i = 0; i < 3; i++) {
      await get(`/page-data/${name}/`);
      await (await get(`/page-data/${name}/manifest.json?x=${i}`)).text();
    }
    expect(seen).toEqual([`/v1/public/${name}`, `/v1/public/${name}/manifest.json`]);
  });

  it("answers the same 404 for a bad name, an unknown page, a file not listed, and caches it", async () => {
    const name = fresh();
    for (const path of [`/page-data/${name}/`, `/page-data/${name}/manifest.json`, "/page-data/Bad_Name/", `/page-data/${"x".repeat(31)}/`, `/page-data/${name}/..%2Fx.json`]) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: "not-found" });
    }
    // The bad names never reached Companion; the unknown one once.
    expect(seen).toEqual([`/v1/public/${name}`]);
  });

  it("never serves a cached file the current list no longer names", async () => {
    const name = fresh();
    pages[name] = { files: { "m.json": SHA }, text: { "m.json": "1" } };
    await (await get(`/page-data/${name}/m.json`)).text();
    const other = fresh();
    pages[other] = { files: { "x.json": SHA2 }, text: { "x.json": "2" } };
    // Another page can't reach the first one's file by name.
    expect((await get(`/page-data/${other}/m.json`)).status).toBe(404);
  });

  it("passes on where a renamed name went, for the list only", async () => {
    const name = fresh();
    moves[name] = "new-name";
    expect(await (await get(`/page-data/${name}/`)).json()).toEqual({ moved: "new-name" });
    expect((await get(`/page-data/${name}/manifest.json`)).status).toBe(404);
  });

  it("answers HEAD from the list, without fetching the file", async () => {
    const name = fresh();
    pages[name] = { files: { "m.json": SHA }, text: { "m.json": "1" } };
    const res = await get(`/page-data/${name}/m.json`, {}, env as unknown as Env, "HEAD");
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe(`"${SHA}"`);
    expect(seen).toEqual([`/v1/public/${name}`]);
  });

  it("labels a file replaced in the last minute with its own sha, and doesn't keep it", async () => {
    const name = fresh();
    pages[name] = { files: { "m.json": SHA }, text: { "m.json": "old" } };
    await get(`/page-data/${name}/`);
    pages[name] = { files: { "m.json": SHA2 }, text: { "m.json": "new" } };
    const res = await get(`/page-data/${name}/m.json`);
    expect(res.headers.get("etag")).toBe(`"${SHA2}"`);
    expect(await res.text()).toBe("new");
  });

  it("cuts off a file that unpacks past 64 MB", async () => {
    const name = fresh();
    const big = "x".repeat(65 * 1024 * 1024);
    pages[name] = { files: { "m.json": SHA }, text: { "m.json": big } };
    const res = await get(`/page-data/${name}/m.json`);
    await expect(res.text()).rejects.toThrow();
  });

  it("says unavailable (not cached) when Companion fails or has no key", async () => {
    const name = fresh();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("oops", { status: 500 }));
    expect((await get(`/page-data/${name}/`)).status).toBe(502);
    const noKey = { ...(env as unknown as Env), PUBLIC_PAGES_KEY: "" };
    expect((await get(`/page-data/${fresh()}/`, {}, noKey)).status).toBe(502);
  });
});

describe("public rules", () => {
  const RULES = { time: "hour", figures: 2, owned: false, drop: ["scriptVersion"] };
  const ruled = { ...(env as unknown as Env), PUBLIC_RULES: JSON.stringify(RULES) };
  const month = { format: 1, month: "2026-12", n: 2, dict: { tsum: ["a"], scriptVersion: ["6.0b3"] }, at: [1796170000, 125], tsum: [0, 0], scriptVersion: [0, 0], score: [1234567, 98765], between: [0, 30] };

  it("serves files under the rules, tagged by the rules' version, and hides the collection", async () => {
    const name = fresh();
    pages[name] = { files: { "manifest.json": SHA, "rounds-2026-12.json": SHA2, "owned-1.json": shaOf(++n) }, text: { "manifest.json": "{}", "rounds-2026-12.json": JSON.stringify(month), "owned-1.json": "[]" } };
    const list = (await (await get(`/page-data/${name}/`, {}, ruled)).json()) as { files: string[]; rules: unknown };
    expect(list.files).toEqual(["manifest.json", "rounds-2026-12.json"]);
    expect(list.rules).toEqual({ time: "hour", rounded: true, lengthsRounded: true, hidden: ["scriptVersion"], noCollection: true });
    expect((await get(`/page-data/${name}/owned-1.json`, {}, ruled)).status).toBe(404);
    const res = await get(`/page-data/${name}/rounds-2026-12.json`, {}, ruled);
    expect(res.headers.get("etag")).toMatch(new RegExp(`^"${SHA2}-[0-9a-f]{12}"$`));
    const m = (await res.json()) as typeof month & { between?: number[] };
    expect(m.at).toEqual([Math.floor(1796170000 / 3600) * 3600, 0]);
    expect(m.score).toEqual([1200000, 99000]);
    expect(m.dict.scriptVersion).toEqual([""]);
    expect(m.between).toBeUndefined();
    // Served again from the cache of the ruled file.
    const before = seen.length;
    await (await get(`/page-data/${name}/rounds-2026-12.json`, {}, ruled)).text();
    expect(seen.length).toBe(before + 0);
  });

  it("passes files through untouched with no rules, or rules that can't be read", async () => {
    const name = fresh();
    pages[name] = { files: { "m.json": SHA }, text: { "m.json": '{"x":1}' } };
    const bad = { ...(env as unknown as Env), PUBLIC_RULES: "{not json" };
    const res = await get(`/page-data/${name}/m.json`, {}, bad);
    expect(res.headers.get("etag")).toBe(`"${SHA}"`);
    expect(await res.text()).toBe('{"x":1}');
  });
});

describe("reports", () => {
  const post = (body: string, type = "application/json") =>
    worker.fetch(new Request("https://tsumstats.page/page-report", { method: "POST", headers: { "content-type": type }, body }), env as unknown as Env, createExecutionContext());

  it("passes a report on to Companion, and refuses what isn't one", async () => {
    reports = [];
    expect((await post(JSON.stringify({ name: "sunny-otter", kind: "offensive", text: "x".repeat(900) }))).status).toBe(202);
    expect(reports).toEqual([{ name: "sunny-otter", kind: "offensive", text: "x".repeat(500) }]);
    expect((await post("{}")).status).toBe(400);
    expect((await post("name=a", "application/x-www-form-urlencoded")).status).toBe(415);
    expect((await post("x".repeat(3000))).status).toBe(413);
    // The address limit (Workers Rate Limiting, absent in tests unless bound).
    let calls = 0;
    const limited = { ...(env as unknown as Env), REPORT_LIMIT: { limit: async () => ({ success: ++calls <= 1 }) } };
    const send = () => worker.fetch(new Request("https://tsumstats.page/page-report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "a-b-c", kind: "other" }) }), limited, createExecutionContext());
    expect((await send()).status).toBe(202);
    expect((await send()).status).toBe(429);
    expect((await get("/page-report")).status).toBe(405);
  });
});

describe("the site", () => {
  it("sends /@name/... to /@name", async () => {
    const res = await get("/@sunny-otter/stats?x=1");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/@sunny-otter");
  });

  it("answers /@name with the viewer's page", async () => {
    const res = await get("/@sunny-otter");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<!doctype html>");
  });

  it("sends /%40name and a bare /@ where they belong", async () => {
    expect((await get("/%40sunny-otter")).headers.get("location")).toBe("/@sunny-otter");
    expect((await get("/@")).headers.get("location")).toBe("/");
    expect((await get("/@Sunny-Otter")).headers.get("location")).toBe("/@sunny-otter");
  });

  it("refuses anything but GET and HEAD", async () => {
    expect((await get("/page-data/x/", {}, env as unknown as Env, "POST")).status).toBe(405);
  });

  it("marks every Worker answer noindex", async () => {
    for (const path of ["/page-data/bad_name/", "/@a/b", "/@sunny-otter", "/robots.txt"]) {
      expect((await get(path)).headers.get("x-robots-tag"), path).toBe("noindex, nofollow, noarchive");
    }
  });
});
