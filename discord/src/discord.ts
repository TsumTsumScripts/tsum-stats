// Answering a deferred command: the Worker first tells Discord "thinking…" (type 5), then does
// the work in waitUntil and edits that reply with the result through the interaction's webhook
// (no bot token: the interaction token, good for 15 minutes, is the credential). The work races a
// deadline so the reply never stays on "thinking…": waitUntil ends 30 s after the response, so at
// DEADLINE_MS the reply is edited to an error whatever the work is still doing.
import type { Comparison } from "./compare";

export const API = "https://discord.com/api/v10";
/** How long the work may take before the reply says it gave up. */
export const DEADLINE_MS = 20_000;
/** Mentions nobody, whatever the text says. */
export const NO_MENTIONS = { parse: [] as string[] };

/** The fetch used for Discord's API; the tests swap it. */
export const net = { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init) };

export interface Payload {
  content?: string;
  embeds?: unknown[];
  components?: unknown[];
  attachments?: { id: number; filename: string; description?: string }[];
}
export interface File { name: string; type: string; data: Uint8Array; /** Alt text. */ description?: string }

/** Edits the deferred reply: JSON, or multipart with `files` (payload_json + files[n]). */
export async function editOriginal(appId: string, token: string, payload: Payload, files: File[] = []): Promise<boolean> {
  const url = `${API}/webhooks/${appId}/${encodeURIComponent(token)}/messages/@original`;
  const body = { ...payload, allowed_mentions: NO_MENTIONS };
  let init: RequestInit;
  if (files.length) {
    const form = new FormData();
    form.set("payload_json", JSON.stringify({ ...body, attachments: files.map((f, id) => ({ id, filename: f.name, ...(f.description ? { description: f.description.slice(0, 1024) } : {}) })) }));
    files.forEach((f, i) => form.set(`files[${i}]`, new Blob([f.data], { type: f.type }), f.name));
    init = { method: "PATCH", body: form };
  } else {
    init = { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } };
  }
  const res = await net.fetch(url, init);
  if (!res.ok) console.error(`edit reply: Discord answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.ok;
}

/** A link button to the same view on tsumstats.page. */
export const linkButton = (url: string, label = "Open on tsumstats.page") =>
  [{ type: 1, components: [{ type: 2, style: 5, label, url }] }];

/**
 * Runs `work` and edits the reply with what it gives; if it throws, or runs past `ms`, edits the
 * reply with `failure(error or "timeout")` instead. Exactly one edit is sent.
 */
export async function answer(
  edit: (p: Payload, files?: File[]) => Promise<unknown>,
  work: () => Promise<{ payload: Payload; files?: File[] }>,
  failure: (why: unknown) => Payload,
  ms = DEADLINE_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> = 0 as never;
  const late = new Promise<{ late: true }>(r => { timer = setTimeout(() => r({ late: true }), ms); });
  const done = work().then(ok => ({ ok }), (error: unknown) => ({ error }));
  const result = await Promise.race([done, late]);
  clearTimeout(timer);
  if ("ok" in result) {
    await edit(result.ok.payload, result.ok.files);
    return;
  }
  const why = "late" in result ? "timeout" : result.error;
  console.error(`command failed: ${why instanceof Error ? why.stack ?? why.message : String(why)}`);
  await edit(failure(why));
}

const nf = new Intl.NumberFormat("en-US");
const STAR = "★";

/** "2026-12-08 21:05 UTC" from an ISO time; "" without one. */
export const whenOf = (iso: string) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : "");

/** The comparison as a text embed (the card's words without its picture). */
export function embedOf(c: Comparison, title: string): Payload {
  const cols = c.columns;
  const lines = c.rows.map(r => {
    const cells = r.cells.map((cell, i) => `${cols[i].name} ${cell.best ? `**${cell.text}** ${STAR}` : cell.text}`);
    return `**${r.label}**\n${cells.join(" · ")}`;
  });
  const fields = cols.map(col => ({
    name: `${col.leader ? `${STAR} ` : ""}${col.name}`.slice(0, 256),
    value: [`${nf.format(col.rounds)} rounds${col.players !== null ? ` · ${nf.format(col.players)} players` : ""}`,
      col.note || (c.contests ? `best in ${col.wins} of ${c.contests}` : "")].filter(Boolean).join("\n"),
    inline: true,
  }));
  return {
    embeds: [{
      title, url: c.link, color: 0x2f8f6b,
      fields,
      description: lines.join("\n\n").slice(0, 4000),
      footer: { text: [`tsumstats.page`, whenOf(c.generatedAt) && `data ${whenOf(c.generatedAt)}`, `~ estimates; ${STAR} only where luck is ruled out`].filter(Boolean).join(" · ") },
    }],
    components: linkButton(c.link),
  };
}
