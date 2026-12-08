// The Discord app's Worker (docs/DISCORD-BOT.md): Discord POSTs every interaction to
// /discord/interactions. Each is checked against the app's public key (verify.ts) before
// anything else, then answered by its type: PING (Discord checking the URL), a slash command,
// or autocomplete (autocomplete.ts suggests Tsums). A command's options are checked at once (a
// mistake is answered privately); then the reply is deferred and the work runs in waitUntil,
// editing the reply with the card when done (compare.ts, card.ts, discord.ts).
import { focusOf, roundCounts, suggest } from "./autocomplete";
import { COMMAND_NAME, SUB_COMMAND } from "./commands";
import { type Kept, cardKey, getCard, putCard } from "./cache";
import { TooMuch, compare } from "./compare";
import { altText, cardSvg, portrait, toPng } from "./card";
import { type File, type Payload, answer, editOriginal, embedOf, linkButton } from "./discord";
import { type CompareRequest, describe, linkOf, parseCompare } from "./filter";
import { slimLoader } from "./load";
import { verify } from "./verify";

export interface Env {
  DISCORD_APP_ID: string;
  DISCORD_PUBLIC_KEY: string;
  /** The global site's Worker (tsum-global), for its published files. */
  GLOBAL: Fetcher;
  /** Commands per player per minute (wrangler.jsonc: ratelimits); absent, no limit. */
  PER_PLAYER?: RateLimit;
}

export const PATH = "/discord/interactions";

/** Interaction types (Discord's API). */
export const PING = 1, COMMAND = 2, AUTOCOMPLETE = 4;
/** Response types. */
export const PONG = 1, MESSAGE = 4, DEFERRED = 5, CHOICES = 8;
/** Message flag: only the player who asked sees it. */
export const EPHEMERAL = 64;
/** The most bytes of body read: real interactions are a few KB. */
export const MAX_BODY = 64 * 1024;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A message only the asker sees, mentioning nobody whatever its text says. */
export const privately = (content: string) =>
  json({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

/** The body's bytes, or null past max: stops reading there, whatever content-length says. */
async function readUpTo(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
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
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

type Option = { name: string; type: number; value?: unknown; focused?: boolean; options?: Option[] };

/** The subcommand an interaction for /tsumstats names, with its options; null for anything else. */
export function subcommandOf(data: { name?: unknown; options?: unknown } | undefined): { name: string; options: Option[] } | null {
  if (data?.name !== COMMAND_NAME || !Array.isArray(data.options)) return null;
  const sub = (data.options as Option[]).find(o => o?.type === SUB_COMMAND);
  return sub && typeof sub.name === "string" ? { name: sub.name, options: Array.isArray(sub.options) ? sub.options : [] } : null;
}

/** What a failed comparison's reply says instead. */
export function failureOf(request: CompareRequest) {
  return (why: unknown): Payload => ({
    content: why === "timeout" ? "That took too long to work out. Try a shorter range, or open it on the site."
      : why instanceof TooMuch ? "That range is too long for me. Try a shorter one, or open it on the site."
      : "The global stats didn't answer. Try again in a minute, or open it on the site.",
    embeds: [],
    components: linkButton(linkOf(request)),
  });
}

/**
 * The comparison's reply: the card as a PNG, with a link to the same view; the same figures as a
 * text embed if the card can't be drawn. A card drawn since the global site's last files is
 * taken from the cache.
 */
export async function compareReply(env: Env, request: CompareRequest): Promise<{ payload: Payload; files?: File[]; fallback?: Payload }> {
  const now = clock.now();
  const title = "Head to head", line = describe(request);
  const payload = { content: `**${title}** · ${line}`, embeds: [], components: linkButton(linkOf(request)) };
  const reply = (card: Kept, fallback?: Payload) =>
    ({ payload, files: [{ name: "tsumstats.png", type: "image/png", data: card.png, description: card.alt }], fallback });

  const loader = slimLoader(env.GLOBAL, new Set(request.picked));
  const key = cardKey(request, (await loader.manifest()).generatedAt ?? "", now);
  const kept = await getCard(key);
  if (kept) return reply(kept);

  const [c, pictures] = await Promise.all([compare(env.GLOBAL, request, now, loader), Promise.all(request.picked.map(portrait))]);
  const fallback = embedOf(c, `${title} · ${line}`);
  let card: Kept;
  try {
    card = { png: await toPng(cardSvg(c, title, line, pictures)), alt: altText(c, `${title}, ${line}`) };
  } catch (e) {
    console.error(`card not drawn: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    return { payload: fallback };
  }
  // A card missing a portrait (slow or down for a moment) isn't kept: the next one may have it.
  if (pictures.every(Boolean)) await putCard(key, card);
  return reply(card, fallback);
}

/** The time a command is answered at; the tests set it. */
export const clock = { now: () => new Date() };

/** Commands a player may send a minute (the binding's own limit, wrangler.jsonc, is the real one). */
export const PER_MINUTE = 5;

/** Whether the player may send another command now; true without the binding or when it fails. */
async function allowed(env: Env, player: string): Promise<boolean> {
  if (!env.PER_PLAYER || !player) return true;
  try {
    return (await env.PER_PLAYER.limit({ key: player })).success;
  } catch (e) {
    console.warn(`rate limit: ${(e as Error).message}`);
    return true;
  }
}

/** Refused before or at the signature: logged, as a wrong key and a probe look alike to Discord. */
const refuse = (status: number, why: string) => {
  console.warn(`interaction refused: ${why}`);
  return new Response(status === 401 ? "Bad signature" : "Refused", { status });
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== PATH) return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });

    const body = await readUpTo(request, MAX_BODY);
    if (!body) return refuse(413, "body too large");

    const why = await verify(env.DISCORD_PUBLIC_KEY, request.headers.get("x-signature-ed25519"), request.headers.get("x-signature-timestamp"), body);
    if (why) return refuse(401, why);

    let interaction: unknown;
    try {
      interaction = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return refuse(400, "not JSON");
    }
    if (!interaction || typeof interaction !== "object" || Array.isArray(interaction)) return refuse(400, "not an object");
    const { type, application_id, data, token, member, user } = interaction as {
      type?: unknown; application_id?: unknown; token?: unknown; data?: { name?: unknown; options?: unknown };
      member?: { user?: { id?: unknown } }; user?: { id?: unknown };
    };
    // The player: a server member's user, or the user in a DM.
    const player = String(member?.user?.id ?? user?.id ?? "");
    // A cheap second check that the interaction is this app's (wrong vars would show up here).
    if (application_id !== undefined && application_id !== env.DISCORD_APP_ID) return refuse(400, "another app's interaction");

    switch (type) {
      case PING:
        return json({ type: PONG });
      case AUTOCOMPLETE: {
        const sub = subcommandOf(data);
        const focus = sub?.name === "compare" ? focusOf(sub.options) : null;
        if (!focus || !/^tsum\d$/.test(focus.name)) return json({ type: CHOICES, data: { choices: [] } });
        const rounds = await roundCounts(env.GLOBAL, ctx);
        return json({ type: CHOICES, data: { choices: suggest(focus.typed, focus.picked, rounds) } });
      }
      case COMMAND: {
        const sub = subcommandOf(data);
        if (sub?.name !== "compare") return privately("I don't know that command yet.");
        const parsed = parseCompare(sub.options);
        if ("error" in parsed) return privately(parsed.error);
        if (typeof token !== "string" || !token) return refuse(400, "command without a token");
        if (!(await allowed(env, player))) return privately(`That's a lot of questions at once: try again in a minute (up to ${PER_MINUTE} a minute).`);
        const { request } = parsed;
        ctx.waitUntil(answer(
          (payload, files) => editOriginal(env.DISCORD_APP_ID, token, payload, files),
          () => compareReply(env, request),
          failureOf(request),
        ));
        return json({ type: DEFERRED });
      }
      default:
        return refuse(400, `unknown interaction type ${String(type)}`);
    }
  },
} satisfies ExportedHandler<Env>;
