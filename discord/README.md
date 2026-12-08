# tsumstats.page's Discord app

Slash commands that answer with cards of the global stats. The design, its review and the
phases are [`../docs/DISCORD-BOT.md`](../docs/DISCORD-BOT.md); this is phase 2, the skeleton:
the Worker checks Discord's signature, answers Discord's PING, and answers commands with a
private "not ready yet".

- **The Worker** (`src/index.ts`, Worker `tsum-discord`) answers Discord's interactions at
  `https://tsumstats.page/discord/interactions`, on a zone route in front of the global site
  (`../global`), as `../page`'s routes are. Every request is checked first (`src/verify.ts`):
  Ed25519 over the timestamp and body with the app's public key, and a timestamp within five
  minutes; anything else is a 401.
- **The commands** (`src/commands.ts`) are sent to Discord by `tools/register.mjs`, by hand.
- **No secrets in the Worker.** `DISCORD_APP_ID` and `DISCORD_PUBLIC_KEY` are public and live in
  `wrangler.jsonc`. Replies will use each interaction's own token. The **bot token** is needed
  only to register commands, and is never stored here.
- **Account:** the personal Cloudflare account only (`account_id` pinned in `wrangler.jsonc`),
  like the global site.

## Setting it up

1. `npm ci`, `npm test`, `npm run typecheck`.
2. Deploy the Worker (`npx wrangler deploy`, until it has a Devkit card).
3. In the developer portal, **General Information → Interactions Endpoint URL**:
   `https://tsumstats.page/discord/interactions`. Discord sends a PING and a badly signed request
   when it is saved, and keeps the URL only if the Worker answers both correctly.
4. Register the commands, first in a test server (shows at once), then everywhere:

   ```sh
   DISCORD_BOT_TOKEN=... npm run register -- --guild <server id>
   DISCORD_BOT_TOKEN=... npm run register
   ```

5. Install the app: **Installation** in the portal gives the install link, for a server or for
   your own account (user install: the commands then work in any server and DM).

## Running it locally

`npm run dev` serves it on `127.0.0.1:8790`. Discord can't reach that, so try it with the tests,
which sign their own requests with a key pair they make (`test/index.test.ts`).
