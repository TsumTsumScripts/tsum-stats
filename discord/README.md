# tsumstats.page's Discord app

Slash commands that answer with cards of the global stats. The design, its reviews and the
phases are [`../docs/DISCORD-BOT.md`](../docs/DISCORD-BOT.md); how players use it is
[`../docs/USING.md`](../docs/USING.md#the-discord-app). One command, `/tsumstats compare`: two to
four Tsums head to head, as a PNG card with a link to the same view on tsumstats.page.

- **The Worker** (`src/index.ts`, Worker `tsum-discord`) answers Discord's interactions at
  `https://tsumstats.page/discord/interactions`, on a zone route in front of the global site
  (`../global`), as `../page`'s routes are. Every request is checked first (`src/verify.ts`):
  Ed25519 over the timestamp and the body's bytes with the app's public key; anything else is a
  401, logged with the reason (`interaction refused: missing|format|signature`).
- **The commands** (`src/commands.ts`) are sent to Discord by `tools/register.mjs`, by hand.
- **A command** is checked at once (a mistake, or a player past 5 a minute, is answered
  privately), then deferred ("thinking…"); the work runs in `waitUntil`: the global site's files
  through the `GLOBAL` service binding, the page's own engine and head-to-head figures
  (`src/compare.ts`), the card drawn as SVG and turned into a PNG by resvg-wasm (`src/card.ts`),
  then an edit of the reply through the interaction's webhook (`src/discord.ts`). Past 20
  seconds, or on any error, the reply is edited to say so instead. Cards are kept in the Cache
  API until the global site's next files (`src/cache.ts`).
- **The fonts** (`fonts/`, Figtree, OFL) are bundled; `src/metrics.json` holds their glyph
  advances for measuring text. Run `node tools/metrics.mjs` after changing a font.
- **No secrets in the Worker.** `DISCORD_APP_ID` and `DISCORD_PUBLIC_KEY` are public and live in
  `wrangler.jsonc` (a test checks the key is a valid Ed25519 key). Replies will use each
  interaction's own token. The **bot token** is needed only to register commands, and is never
  stored here.
- **Account:** the personal Cloudflare account only (`account_id` pinned in `wrangler.jsonc`),
  like the global site.

## Setting it up

1. `npm ci`, `npm test`, `npm run typecheck` (Node 22.6 or later).
2. In the developer portal, **Installation**: tick **User Install** and **Guild Install**, scope
   `applications.commands` only for both (no `bot` scope, no permissions). Do this before
   registering: the commands ask for both install types. **Bot**: all privileged intents off.
3. Deploy the Worker with the GAP Devkit's **Discord app** card (`tsum-discord`; the
   `gap-deploy` skill, `references/tsum-global.md`). It deploys a commit on origin, so push it
   first. The card checks the config, runs `npm ci` and `wrangler deploy` on the personal
   account's token, then checks from outside that a bad signature is turned away.
4. **General Information → Interactions Endpoint URL**:
   `https://tsumstats.page/discord/interactions`. Discord sends a PING and a badly signed request
   when it is saved, and keeps the URL only if the Worker answers both correctly. If it refuses,
   look at the Worker's logs (`interaction refused: …`), then at the zone's Security Events (a
   WAF or bot rule could challenge Discord's requests before they reach the Worker).
5. Add the app to the test server first, with the install link on **Installation** (Add to
   Server; it needs Manage Server there): registering commands for a server the app isn't in
   fails with `403 Missing Access (50001)`. Then register the commands. Type the token without
   echo, so it stays out of the shell history:

   ```sh
   read -s DISCORD_BOT_TOKEN && export DISCORD_BOT_TOKEN
   npm run register -- --guild <server id>          # one test server, shows at once
   npm run register -- --guild <server id> --clear  # take those copies away again
   npm run register -- --global                     # everywhere (can take a while to show)
   ```

   Clear the test server's copies before or after registering globally, or that server lists
   each command twice.
6. Install the app anywhere else with the same link: to a server, or to your own account (user
   install: the commands then work in any server and DM).

## Running it locally

`npm run dev` serves it on `127.0.0.1:8790`. Discord can't reach that, so try it with the tests,
which sign their own requests with a key pair they make (`test/index.test.ts`), and compare and
draw over seven real days of the global site's files (`test/fixtures/global/`, cut down to three
Tsums).
