// The site's two addresses: tsumstats.page, and tsum-stats.gapscripts.app, which still answers
// the API and the published files (old binaries upload there) and sends every page to the new one.
// A file the site doesn't have goes to the pages' Worker (PAGE).
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { call, env, joinNew, json } from "./helpers";

const OLD = "https://tsum-stats.gapscripts.app";

const asked: string[] = [];
const pages = {
  ...env,
  ASSETS: { fetch: async (req: Request) => new URL(req.url).pathname === "/" ? new Response("site") : new Response("no", { status: 404 }) },
  PAGE: { fetch: async (req: Request) => (asked.push(new URL(req.url).pathname), new Response("page " + new URL(req.url).pathname)) },
} as unknown as Env;

describe("the old address", () => {
  it("sends pages to tsumstats.page, path, query and all", async () => {
    for (const [path, to] of [
      ["/", "https://tsumstats.page/"],
      ["/companion/?c=abc", "https://tsumstats.page/companion/?c=abc"],
      ["/data/catalog.json", "https://tsumstats.page/data/catalog.json"],
      ["/@alice", "https://tsumstats.page/@alice"],
    ]) {
      const res = await call(path, { host: OLD, env: pages });
      expect(res.status, path).toBe(301);
      expect(res.headers.get("location"), path).toBe(to);
    }
  });

  it("still answers the API, key and all, and the published files", async () => {
    const res = await call("/api/v1/join", { host: OLD, body: { client: "tsum-stats/0.55" }, ip: "192.0.2.77" });
    expect(res.status).toBe(201);
    const { key } = await json<{ key: string }>(res);
    expect((await call("/api/v1/me", { host: OLD, key })).status).toBe(200);
    expect((await call("/data/global/manifest.json", { host: OLD })).status).not.toBe(301);
  });
});

describe("tsumstats.page", () => {
  it("answers the API", async () => {
    const { key } = await joinNew();
    expect((await call("/api/v1/me", { key })).status).toBe(200);
  });

  it("serves its own files and passes the rest to the pages' Worker", async () => {
    asked.length = 0;
    expect(await (await call("/", { env: pages })).text()).toBe("site");
    expect(await (await call("/assets/page-1234.js", { env: pages })).text()).toBe("page /assets/page-1234.js");
    expect(await (await call("/alice", { env: pages })).text()).toBe("page /alice");
    expect(asked).toEqual(["/assets/page-1234.js", "/alice"]);
  });

  it("answers a 404 itself without the pages' Worker bound", async () => {
    expect((await call("/nothing", { env: { ...pages, PAGE: undefined } })).status).toBe(404);
  });
});
