// The Worker as Discord sees it: requests signed with a key pair the test makes, so a good
// signature passes and every kind of bad one is turned away with 401 (Discord saves the endpoint
// URL only if it is); then each interaction type's answer. Also the real public key in
// wrangler.jsonc, and the command list against Discord's rules.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker, { AUTOCOMPLETE, CHOICES, COMMAND, DEFERRED, clock, EPHEMERAL, MAX_BODY, MESSAGE, PATH, PING, PONG, type Env } from "../src/index";
import { API, net } from "../src/discord";
import { importKey, verify } from "../src/verify";
import { COMMANDS, CONTEXTS, INTEGER, INTEGRATION_TYPES, STRING, SUB_COMMAND } from "../src/commands";
import { resetCounts } from "../src/autocomplete";

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const bytes = (s: string) => new TextEncoder().encode(s);
let keys: CryptoKeyPair;
let testEnv: Env;
const realEnv = env as unknown as Env;

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  testEnv = { ...realEnv, DISCORD_PUBLIC_KEY: hex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer), GLOBAL: stubGlobal };
});

/** What the stub global site answers for manifest.json; null: a 503. */
let manifest: unknown = { tsums: [{ tsum: "arielplus", rounds: 121758 }, { tsum: "minnietrans", rounds: 74538 }, { tsum: "ariel", rounds: 50 }] };
let manifestReads = 0;
const stubGlobal = {
  async fetch(input: RequestInfo | URL) {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.pathname !== "/data/global/manifest.json") return new Response("no parts in the stub", { status: 404 });
    manifestReads++;
    return manifest === null ? new Response("down", { status: 503 }) : Response.json(manifest);
  },
} as unknown as Fetcher;

/** A signature with its last byte changed (always changed: xor, not a fixed value). */
const flipLast = (sig: string) => sig.slice(0, -2) + (parseInt(sig.slice(-2), 16) ^ 0xff).toString(16).padStart(2, "0");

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
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://tsumstats.page" + path, init), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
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
    for (const signature of [null, "", "zz", "00".repeat(64), await sign(ts, body, other.privateKey), flipLast(await sign(ts, body))]) {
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
    const res = await worker.fetch(new Request("https://tsumstats.page" + PATH, { method: "POST", body: stream, headers: { "x-signature-ed25519": "00".repeat(64), "x-signature-timestamp": now() } }), testEnv, createExecutionContext());
    expect(res.status).toBe(413);
  });

  it("refuses signed bodies that aren't an interaction it knows", async () => {
    for (const body of ["not json", "null", "[]", "3", '"x"']) expect((await call(body)).status, body).toBe(400);
    expect((await call({ type: 99, application_id: appId() })).status).toBe(400);
    expect((await call({ type: PING, application_id: "1" })).status).toBe(400);
  });
});

describe("interactions", () => {
  // The fixtures' days (to 2026-12-08), whatever today is.
  const realNow = clock.now;
  beforeAll(() => { clock.now = () => new Date("2026-12-08T22:00:00Z"); });
  afterAll(() => { clock.now = realNow; });

  it("answers a command privately, mentioning nobody", async () => {
    const res = await call({ type: COMMAND, application_id: appId(), data: { name: "tsumstats", options: [{ name: "compare", type: SUB_COMMAND, options: [] }] } });
    const out = await res.json<{ type: number; data: { flags: number; allowed_mentions: unknown } }>();
    expect(out.type).toBe(MESSAGE);
    expect(out.data.flags).toBe(EPHEMERAL);
    expect(out.data.allowed_mentions).toEqual({ parse: [] });
  });

  const compareCmd = (options: Record<string, unknown>) => ({
    type: COMMAND, application_id: appId(), token: "tok/en", data: { name: "tsumstats", options: [{
      name: "compare", type: SUB_COMMAND, options: Object.entries(options).map(([name, value]) => ({ name, value })) }] },
  });

  it("explains a mistake in the options privately, without deferring", async () => {
    const out = await (await call(compareCmd({ tsum1: "arielplus", tsum2: "Not A Tsum" }))).json<{ type: number; data: { content: string; flags: number } }>();
    expect(out.type).toBe(MESSAGE);
    expect(out.data.flags).toBe(EPHEMERAL);
    expect(out.data.content).toContain('"Not A Tsum"');
  });

  it("defers a good command, then edits the reply once with the card", async () => {
    const fixtures = import.meta.glob("./fixtures/global/*.json", { eager: true, import: "default" }) as Record<string, unknown>;
    const filesGlobal = {
      async fetch(input: RequestInfo | URL) {
        const body = fixtures[`./fixtures/global/${String(input).split("/").pop()}`];
        return body ? Response.json(structuredClone(body)) : new Response("missing", { status: 404 });
      },
    } as unknown as Fetcher;
    const edits: { url: string; method?: string; body: BodyInit | null | undefined }[] = [];
    let portraits = 0;
    const real = net.fetch, realGlobal = testEnv.GLOBAL;
    net.fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://tsumstats.page/data/global/")) return filesGlobal.fetch(url);
      if (!url.startsWith(API)) {
        portraits++;
        return new Response("none", { status: 404 });
      }
      edits.push({ url, method: init?.method, body: init?.body });
      return new Response(null, { status: 200 });
    };
    testEnv.GLOBAL = filesGlobal;
    try {
      const res = await call(compareCmd({ tsum1: "arielplus", tsum2: "Magic Wand Minnie (Change)", days: 30 }));
      expect(await res.json()).toEqual({ type: DEFERRED });
    } finally {
      net.fetch = real;
      testEnv.GLOBAL = realGlobal;
    }
    expect(portraits).toBe(2);
    expect(edits).toHaveLength(1);
    expect(edits[0].url).toBe(`${API}/webhooks/${appId()}/tok%2Fen/messages/@original`);
    expect(edits[0].method).toBe("PATCH");
    const form = edits[0].body as FormData;
    const payload = JSON.parse(form.get("payload_json") as string);
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.content).toBe("**Head to head** · Coins · last 30 days");
    expect(payload.attachments).toEqual([{ id: 0, filename: "tsumstats.png", description: expect.stringMatching(/^Head to head, Coins/) }]);
    expect(JSON.stringify(payload.components)).toContain("https://tsumstats.page/#/stats?tsum=arielplus,minnietrans&days=30");
    const png = new Uint8Array(await (form.get("files[0]") as unknown as Blob).arrayBuffer());
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("answers the same comparison again from the cache, without loading parts or drawing", async () => {
    const fixtures = import.meta.glob("./fixtures/global/*.json", { eager: true, import: "default" }) as Record<string, unknown>;
    const reads: string[] = [];
    const filesGlobal = {
      async fetch(input: RequestInfo | URL) {
        const name = String(input).split("/").pop() as string;
        reads.push(name);
        const body = fixtures[`./fixtures/global/${name}`];
        return body ? Response.json(structuredClone(body)) : new Response("missing", { status: 404 });
      },
    } as unknown as Fetcher;
    const pngs: Uint8Array[] = [];
    const real = net.fetch, realGlobal = testEnv.GLOBAL;
    net.fetch = async (input, init) => {
      if (String(input).startsWith("https://tsumstats.page/data/global/")) return filesGlobal.fetch(input);
      // Portraits that load: a card missing one isn't kept.
      if (!String(input).startsWith(API)) return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), { headers: { "content-type": "image/png" } });
      pngs.push(new Uint8Array(await ((init?.body as FormData).get("files[0]") as unknown as Blob).arrayBuffer()));
      return new Response(null, { status: 200 });
    };
    testEnv.GLOBAL = filesGlobal;
    try {
      const cmd = compareCmd({ tsum1: "arielplus", tsum2: "minnietrans", days: 7, skill: 5 });
      await call(cmd);
      const first = reads.length;
      expect(first).toBeGreaterThan(1);
      await call(cmd);
      expect(reads.slice(first)).toEqual(["manifest.json"]);
    } finally {
      net.fetch = real;
      testEnv.GLOBAL = realGlobal;
    }
    expect(pngs).toHaveLength(2);
    expect(pngs[1]).toEqual(pngs[0]);
  });

  it("limits commands per player, privately and before any work", async () => {
    expect(realEnv.PER_PLAYER).toBeDefined();
    const keys: string[] = [];
    const realLimit = testEnv.PER_PLAYER;
    testEnv.PER_PLAYER = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } } as RateLimit;
    try {
      const inServer = { ...compareCmd({ tsum1: "arielplus", tsum2: "minnietrans" }), member: { user: { id: "111" } } };
      const out = await (await call(inServer)).json<{ type: number; data: { flags: number; content: string } }>();
      expect(out.type).toBe(MESSAGE);
      expect(out.data.flags).toBe(EPHEMERAL);
      expect(out.data.content).toMatch(/try again in a minute/);
      await call({ ...compareCmd({ tsum1: "arielplus", tsum2: "minnietrans" }), user: { id: "222" } });
      // A mistake in the options is answered before the limit is counted.
      await call({ ...compareCmd({ tsum1: "arielplus" }), user: { id: "333" } });
    } finally {
      testEnv.PER_PLAYER = realLimit;
    }
    expect(keys).toEqual(["111", "222"]);
  });

  it("edits the reply with an error when the global site is down", async () => {
    const edits: string[] = [];
    const real = net.fetch;
    net.fetch = async (input, init) => {
      if (String(input).startsWith(API)) edits.push(String(init?.body));
      return new Response("none", { status: 404 });
    };
    const kept = manifest;
    manifest = null;
    try {
      expect(await (await call(compareCmd({ tsum1: "arielplus", tsum2: "minnietrans" }))).json()).toEqual({ type: DEFERRED });
    } finally {
      net.fetch = real;
      manifest = kept;
    }
    expect(edits).toHaveLength(1);
    expect(JSON.parse(edits[0]).content).toMatch(/didn't answer/);
  });

  type Choices = { type: number; data: { choices: { name: string; value: string }[] } };
  const typing = (focused: string, value: string, others: Record<string, string> = {}) => call({
    type: AUTOCOMPLETE, application_id: appId(),
    data: { name: "tsumstats", options: [{ name: "compare", type: SUB_COMMAND,
      options: [...Object.entries(others).map(([name, v]) => ({ name, type: STRING, value: v })), { name: focused, type: STRING, value, focused: true }] }] },
  }).then(r => r.json<Choices>());

  it("suggests Tsums by name, most rounds first, with their counts", async () => {
    resetCounts();
    manifest = { tsums: [{ tsum: "arielplus", rounds: 121758 }, { tsum: "ariel", rounds: 50 }] };
    const out = await typing("tsum1", "ari");
    expect(out.type).toBe(CHOICES);
    expect(out.data.choices[0]).toEqual({ name: "Ariel+ · 121,758 rounds", value: "arielplus" });
    expect(out.data.choices[1].value).toBe("ariel");
    expect(out.data.choices.length).toBeLessThanOrEqual(25);
  });

  it("leaves out the Tsums already picked, and reads the manifest once", async () => {
    resetCounts();
    manifestReads = 0;
    const out = await typing("tsum2", "ari", { tsum1: "arielplus" });
    expect(out.data.choices.map(c => c.value)).not.toContain("arielplus");
    await typing("tsum3", "min", { tsum1: "arielplus" });
    expect(manifestReads).toBe(1);
  });

  it("still suggests by name when the global site can't answer", async () => {
    resetCounts();
    manifest = null;
    const out = await typing("tsum1", "ariel+");
    expect(out.data.choices[0]).toEqual({ name: "Ariel+", value: "arielplus" });
    manifest = { tsums: [] };
  });

  it("answers other options' and commands' autocomplete with nothing", async () => {
    expect((await typing("unit", "c")).data.choices).toEqual([]);
    for (const data of [{ name: "other", options: [] }, { name: "compare", options: [] }, { name: "tsumstats", options: [{ name: "later", type: SUB_COMMAND, options: [{ name: "tsum1", type: STRING, value: "a", focused: true }] }] }]) {
      const res = await call({ type: AUTOCOMPLETE, application_id: appId(), data });
      expect(await res.json()).toEqual({ type: CHOICES, data: { choices: [] } });
    }
  });
});

describe("commands", () => {
  type Choice = { name: string; value: unknown };
  type Option = { type: number; name: string; description: string; required?: boolean; choices?: Choice[]; autocomplete?: boolean; min_value?: number; max_value?: number; options?: Option[] };

  /** Checks one level of options (a command's, or a subcommand's) and returns their characters. */
  function checkOptions(options: Option[], where: string): number {
    expect(options.length, where).toBeLessThanOrEqual(25);
    const names = new Set<string>();
    let chars = 0, optional = false;
    const subs = options.filter(o => o.type === SUB_COMMAND);
    // A level holds subcommands only, or plain options only.
    expect(subs.length === 0 || subs.length === options.length, where).toBe(true);
    for (const o of options) {
      expect([SUB_COMMAND, STRING, INTEGER]).toContain(o.type);
      expect(o.name).toMatch(/^[a-z0-9_-]{1,32}$/);
      expect(names.has(o.name), `${where} ${o.name}`).toBe(false);
      names.add(o.name);
      expect(o.description.length).toBeGreaterThan(0);
      expect(o.description.length).toBeLessThanOrEqual(100);
      chars += o.name.length + o.description.length;
      if (o.type === SUB_COMMAND) {
        expect(o.options?.length ?? 0, `${o.name} has options`).toBeGreaterThan(0);
        chars += checkOptions(o.options ?? [], `${where} ${o.name}`);
        continue;
      }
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
    return chars;
  }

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
      // Names, descriptions, choice names and values together: at most 8000 characters.
      expect(c.name.length + c.description.length + checkOptions(c.options as Option[], c.name)).toBeLessThanOrEqual(8000);
    }
  });
});
