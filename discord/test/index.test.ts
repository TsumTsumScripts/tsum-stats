// The Worker as Discord sees it: requests signed with a key pair the test makes, so a good
// signature passes and every kind of bad one is turned away with 401 (Discord saves the endpoint
// URL only if it is); then each interaction type's answer. Also the real public key in
// wrangler.jsonc, and the command list against Discord's rules.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import worker, { AUTOCOMPLETE, CHOICES, COMMAND, EPHEMERAL, MAX_BODY, MESSAGE, PATH, PING, PONG, type Env } from "../src/index";
import { importKey, verify } from "../src/verify";
import { COMMANDS, CONTEXTS, INTEGER, INTEGRATION_TYPES, STRING } from "../src/commands";

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const bytes = (s: string) => new TextEncoder().encode(s);
let keys: CryptoKeyPair;
let testEnv: Env;
const realEnv = env as unknown as Env;

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  testEnv = { ...realEnv, DISCORD_PUBLIC_KEY: hex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer) };
});

const now = () => String(Math.floor(Date.now() / 1000));
const sign = async (timestamp: string, body: string, key = keys.privateKey) =>
  hex(await crypto.subtle.sign("Ed25519", key, bytes(timestamp + body)));

type Opts = { timestamp?: string | null; signature?: string | null; path?: string; method?: string };
async function call(body: unknown, { timestamp = now(), signature, path = PATH, method = "POST" }: Opts = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (timestamp !== null) headers["x-signature-timestamp"] = timestamp;
  if (signature !== null) headers["x-signature-ed25519"] = signature ?? (await sign(timestamp ?? "", text));
  const init: RequestInit = method === "POST" ? { method, headers, body: text } : { method, headers };
  return worker.fetch(new Request("https://tsumstats.page" + path, init), testEnv);
}

const appId = () => testEnv.DISCORD_APP_ID;

describe("the real key", () => {
  it("in wrangler.jsonc is a 32-byte Ed25519 public key", async () => {
    expect(realEnv.DISCORD_PUBLIC_KEY).toMatch(/^[0-9a-f]{64}$/);
    await expect(importKey(realEnv.DISCORD_PUBLIC_KEY)).resolves.toBeTruthy();
    expect(realEnv.DISCORD_APP_ID).toMatch(/^\d{15,22}$/);
  });
});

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
    for (const signature of [null, "", "zz", "00".repeat(64), await sign(ts, body, other.privateKey), (await sign(ts, body)).slice(0, -2) + "00"]) {
      expect((await call(body, { timestamp: ts, signature })).status, String(signature)).toBe(401);
    }
    expect((await call(body, { timestamp: null, signature: await sign("", body) })).status).toBe(401);
  });

  it("turns away a body or timestamp changed after signing", async () => {
    const ts = now();
    const signature = await sign(ts, JSON.stringify({ type: PING }));
    expect((await call({ type: COMMAND }, { timestamp: ts, signature })).status).toBe(401);
    expect((await call({ type: PING }, { timestamp: String(Number(ts) + 1), signature })).status).toBe(401);
  });

  it("checks the bytes as sent, not re-encoded text", async () => {
    const ts = now(), text = JSON.stringify({ type: PING, application_id: appId(), note: "Évêque ✓" });
    expect(await verify(testEnv.DISCORD_PUBLIC_KEY, await sign(ts, text), ts, bytes(text))).toBeNull();
    expect((await call(text, { timestamp: ts })).status).toBe(200);
  });

  it("says why it refused", async () => {
    const ts = now(), body = bytes("{}");
    expect(await verify(testEnv.DISCORD_PUBLIC_KEY, null, ts, body)).toBe("missing");
    expect(await verify(testEnv.DISCORD_PUBLIC_KEY, "zz", ts, body)).toBe("format");
    expect(await verify(testEnv.DISCORD_PUBLIC_KEY, "00".repeat(64), ts, body)).toBe("signature");
    expect(await verify("ab", await sign(ts, "{}"), ts, body)).toBe("signature");
  });
});

describe("routing", () => {
  it("is only at the interactions path, by POST", async () => {
    expect((await call({ type: PING }, { path: "/discord/other" })).status).toBe(404);
    expect((await call({ type: PING }, { path: "/" })).status).toBe(404);
    expect((await call({ type: PING }, { method: "GET" })).status).toBe(405);
  });

  it("stops reading a body past the limit in bytes, before checking it", async () => {
    // Under the limit in UTF-16 units, over it in bytes.
    const big = "é".repeat(MAX_BODY / 2 + 1);
    expect(big.length).toBeLessThan(MAX_BODY);
    expect((await call(big, { signature: "00".repeat(64) })).status).toBe(413);
    const stream = new ReadableStream({ start(c) { c.enqueue(bytes("x".repeat(MAX_BODY))); c.enqueue(bytes("x")); c.close(); } });
    const res = await worker.fetch(new Request("https://tsumstats.page" + PATH, { method: "POST", body: stream, headers: { "x-signature-ed25519": "00".repeat(64), "x-signature-timestamp": now() } }), testEnv);
    expect(res.status).toBe(413);
  });

  it("refuses signed bodies that aren't an interaction it knows", async () => {
    for (const body of ["not json", "null", "[]", "3", '"x"']) expect((await call(body)).status, body).toBe(400);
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
  type Choice = { name: string; value: unknown };
  type Option = { type: number; name: string; description: string; required?: boolean; choices?: Choice[]; autocomplete?: boolean; min_value?: number; max_value?: number };

  // Discord's limits on a command (its API reference), so a PUT can't be refused for them.
  it("fit Discord's rules", () => {
    const names = new Set<string>();
    for (const c of COMMANDS) {
      expect(names.has(c.name)).toBe(false);
      names.add(c.name);
      expect(c.name).toMatch(/^[a-z0-9_-]{1,32}$/);
      expect(c.description.length).toBeGreaterThan(0);
      expect(c.description.length).toBeLessThanOrEqual(100);
      expect(c.integration_types).toEqual(INTEGRATION_TYPES);
      expect([...INTEGRATION_TYPES].every(t => t === 0 || t === 1)).toBe(true);
      expect([...CONTEXTS].every(t => t === 0 || t === 1 || t === 2)).toBe(true);
      expect(c.options.length).toBeLessThanOrEqual(25);
      // Names, descriptions, choice names and values together: at most 8000 characters.
      let chars = c.name.length + c.description.length;
      const optionNames = new Set<string>();
      let optional = false;
      for (const o of c.options as Option[]) {
        expect([STRING, INTEGER]).toContain(o.type);
        expect(o.name).toMatch(/^[a-z0-9_-]{1,32}$/);
        expect(optionNames.has(o.name), o.name).toBe(false);
        optionNames.add(o.name);
        expect(o.description.length).toBeGreaterThan(0);
        expect(o.description.length).toBeLessThanOrEqual(100);
        chars += o.name.length + o.description.length;
        if (!o.required) optional = true;
        else expect(optional, `${o.name} is required after an optional one`).toBe(false);
        expect(Boolean(o.choices && o.autocomplete), o.name).toBe(false);
        if (o.min_value !== undefined && o.max_value !== undefined) expect(o.min_value).toBeLessThanOrEqual(o.max_value);
        expect((o.choices ?? []).length).toBeLessThanOrEqual(25);
        for (const ch of o.choices ?? []) {
          expect(ch.name.length).toBeLessThanOrEqual(100);
          if (o.type === INTEGER) expect(Number.isInteger(ch.value), `${o.name}: ${ch.name}`).toBe(true);
          else expect(typeof ch.value === "string" && ch.value.length <= 100, `${o.name}: ${ch.name}`).toBe(true);
          chars += ch.name.length + String(ch.value).length;
        }
      }
      expect(chars).toBeLessThanOrEqual(8000);
    }
  });
});
