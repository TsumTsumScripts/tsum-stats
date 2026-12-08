// The Discord app's Worker (docs/DISCORD-BOT.md): Discord POSTs every interaction to
// /discord/interactions. Each is checked against the app's public key (verify.ts) before
// anything else, then answered by its type: PING (Discord checking the URL), a slash command,
// or autocomplete. Phase 2 of the plan: the skeleton, so commands answer "not ready yet".
import { verify } from "./verify";

export interface Env {
  DISCORD_APP_ID: string;
  DISCORD_PUBLIC_KEY: string;
}

export const PATH = "/discord/interactions";

/** Interaction types (Discord's API). */
export const PING = 1, COMMAND = 2, AUTOCOMPLETE = 4;
/** Response types. */
export const PONG = 1, MESSAGE = 4, CHOICES = 8;
/** Message flag: only the player who asked sees it. */
export const EPHEMERAL = 64;
/** The largest body read: real interactions are a few KB. */
export const MAX_BODY = 64 * 1024;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A message only the asker sees, mentioning nobody whatever its text says. */
export const privately = (content: string) =>
  json({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== PATH) return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });

    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_BODY) return new Response("Too large", { status: 413 });
    const body = await request.text();
    if (body.length > MAX_BODY) return new Response("Too large", { status: 413 });

    const ok = await verify(env.DISCORD_PUBLIC_KEY, request.headers.get("x-signature-ed25519"), request.headers.get("x-signature-timestamp"), body);
    if (!ok) return new Response("Bad signature", { status: 401 });

    let interaction: { type?: number; application_id?: string; data?: { name?: string } };
    try {
      interaction = JSON.parse(body);
    } catch {
      return new Response("Bad JSON", { status: 400 });
    }
    // A cheap second check that the interaction is this app's (wrong vars would show up here).
    if (interaction.application_id && interaction.application_id !== env.DISCORD_APP_ID) return new Response("Wrong app", { status: 400 });

    switch (interaction.type) {
      case PING:
        return json({ type: PONG });
      case AUTOCOMPLETE:
        return json({ type: CHOICES, data: { choices: [] } });
      case COMMAND:
        return privately("Tsum Tsum Stats isn't answering commands yet: it's still being built.");
      default:
        return new Response("Unknown interaction", { status: 400 });
    }
  },
} satisfies ExportedHandler<Env>;
