// The Worker as Discord sees it: requests signed with a key pair the test makes, so a good
// signature passes and every kind of bad one is turned away with 401 (Discord saves the endpoint
// URL only if it is); then each interaction type's answer. Also the command list's shape.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import worker, { AUTOCOMPLETE, CHOICES, COMMAND, EPHEMERAL, MAX_BODY, MESSAGE, PATH, PING, PONG, type Env } from "../src/index";
import { MAX_SKEW_S, verify } from "../src/verify";
import { COMMANDS } from "../src/commands";

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
let keys: CryptoKeyPair;
let testEnv: Env;

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  testEnv = { ...(env as unknown as Env), DISCORD_PUBLIC_KEY: hex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer) };
});

const now = () => String(Math.floor(Date.now() / 1000));
const sign = async (timestamp: string, body: string, key = keys.privateKey) =>
  hex(await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(timestamp + body)));

async function call(body: unknown, { timestamp = now(), signature, path = PATH, method = "POST" }: { timestamp?: string; signature?: string; path?: string; method?: string } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json", "x-signature-timestamp": timestamp };
  headers["x-signature-ed25519"] = signature ?? (await sign(timestamp, text));
  const init: RequestInit = method === "POST" ? { method, headers, body: text } : { method, headers };
  return worker.fetch(new Request("https://tsumstats.page" + path, init), testEnv);
}

const appId = () => testEnv.DISCORD_APP_ID;

describe("signature", () => {
  it("answers a signed PING with PONG", async () => {
    const res = await call({ type: PING, application_id: appId() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: PONG });
  });

  it("turns away a missing, malformed, wrong or other-key signature", async () => {
    const body = JSON.stringify({ type: PING });
    const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const ts = now();
    for (const signature of ["", "zz", "00".repeat(64), await sign(ts, body, other.privateKey), (await sign(ts, body)).slice(0, -2) + "00"]) {
      expect((await call(body, { timestamp: ts, signature })).status, signature).toBe(401);
    }
  });

  it("turns away a body changed after signing", async () => {
    const ts = now();
    const signature = await sign(ts, JSON.stringify({ type: PING }));
    expect((await call({ type: COMMAND }, { timestamp: ts, signature })).status).toBe(401);
  });

  it("turns away an old or future timestamp, and a malformed one", async () => {
    const t = Math.floor(Date.now() / 1000);
    for (const timestamp of [String(t - MAX_SKEW_S - 60), String(t + MAX_SKEW_S + 60), "abc", "", "1e9"]) {
      expect((await call({ type: PING }, { timestamp })).status, timestamp).toBe(401);
    }
  });

  it("verify() itself refuses a short key", async () => {
    const ts = now(), body = "{}";
    expect(await verify("ab", await sign(ts, body), ts, body)).toBe(false);
  });
});

describe("routing", () => {
  it("is only at the interactions path, by POST", async () => {
    expect((await call({ type: PING }, { path: "/discord/other" })).status).toBe(404);
    expect((await call({ type: PING }, { path: "/" })).status).toBe(404);
    expect((await call({ type: PING }, { method: "GET" })).status).toBe(405);
  });

  it("refuses a body over the limit before checking it", async () => {
    expect((await call("x".repeat(MAX_BODY + 1), { signature: "00".repeat(64) })).status).toBe(413);
  });

  it("refuses signed bodies that aren't an interaction it knows", async () => {
    expect((await call("not json")).status).toBe(400);
    expect((await call({ type: 99, application_id: appId() })).status).toBe(400);
    expect((await call({ type: PING, application_id: "1" })).status).toBe(400);
  });
});

describe("interactions", () => {
  it("answers a command privately, mentioning nobody", async () => {
    const res = await call({ type: COMMAND, application_id: appId(), data: { name: "compare" } });
    const out = await res.json<{ type: number; data: { flags: number; allowed_mentions: unknown } }>();
    expect(out.type).toBe(MESSAGE);
    expect(out.data.flags).toBe(EPHEMERAL);
    expect(out.data.allowed_mentions).toEqual({ parse: [] });
  });

  it("answers autocomplete with an empty list for now", async () => {
    const res = await call({ type: AUTOCOMPLETE, application_id: appId(), data: { name: "compare" } });
    expect(await res.json()).toEqual({ type: CHOICES, data: { choices: [] } });
  });
});

describe("commands", () => {
  // Discord's limits on a command (its API reference): checked here, not at registration time.
  it("fit Discord's rules", () => {
    for (const c of COMMANDS) {
      expect(c.name).toMatch(/^[a-z0-9_-]{1,32}$/);
      expect(c.description.length).toBeLessThanOrEqual(100);
      expect(c.options.length).toBeLessThanOrEqual(25);
      let optional = false;
      for (const o of c.options as { name: string; description: string; required?: boolean; choices?: unknown[]; autocomplete?: boolean }[]) {
        expect(o.name).toMatch(/^[a-z0-9_-]{1,32}$/);
        expect(o.description.length).toBeLessThanOrEqual(100);
        // Required options come first; choices and autocomplete don't mix.
        if (!o.required) optional = true;
        else expect(optional, `${o.name} is required after an optional one`).toBe(false);
        expect(Boolean(o.choices && o.autocomplete)).toBe(false);
        expect((o.choices ?? []).length).toBeLessThanOrEqual(25);
      }
    }
  });
});
