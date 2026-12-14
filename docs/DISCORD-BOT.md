# Discord stats bot — plan

A serverless Discord app on Cloudflare Workers that answers slash commands with
image cards of the global stats. The alternative considered was an always-on bot
screenshotting the global page in headless Chromium (simpler, but needs a host).

Status: **plan, v3** (2026-12-08); **phase 1 done, go**; **phase 2 built** (`discord/`),
reviewed, deployed (2026-12-08), commands registered in a test server; autocomplete built;
**phase 3 built** (`/tsumstats compare`); **phase 5 built** (the card as a PNG, the text embed
kept as its fallback); **phase 6 built** (rate limit, card cache, docs), reviewed (§ Review summary, phases 3–6). v2 was revised after an adversarial review,
whose findings are cited as [R1]–[R14] and summarised at the end; v3 draws the
card as hand-written SVG with resvg only (no satori), in the bot's own design.
Phase 1 results are recorded under § Phase 1 results.

## Goal

A Discord app whose slash commands answer with a PNG card of global Tsum stats. One command,
`/tsumstats`, with a subcommand per kind of answer, so the app takes one name in a server's
command list and grows without new top-level commands (decided 2026-12-08):

- `/tsumstats compare tsum1 tsum2 [tsum3] [tsum4] [unit] [days] [skill] [build]` (`items`
  comes with phase 3, when the filter mapping is built: item sets need choices of their own)
  — the Stats page's **Head to head** figures (`ui/src/sections/stats/HeadToHead.svelte`) as an image.
- `/tsumstats tsum tsum [...]` — one Tsum's headline figures (later phase).
- `/tsumstats top [unit] [days] [...]` — the top 10 coin or medal earners (later phase; the
  Tsum page's list of best earners, `sections/tsum/Earners.svelte`).
- `/tsumstats ask question` — free-text questions ("is A better than B at farming medals?")
  turned into a compare by Claude (later phase).

Every answer carries a link button to the same view on `tsumstats.page`.

Non-goals (v1): personal/local stats, the rounds table, a gateway connection
(reading chat messages needs the privileged Message Content intent), changing
the published data format.

## Shape

A new Worker, **`tsum-discord`**, in a new folder `discord/`, on the **personal**
Cloudflare account (pinned `account_id`, as `global/` and `page/`). Separate from
`tsum-global` so a bot bug or deploy can't touch uploads or the hourly rollup.
It gets a **zone route on `tsumstats.page/discord/*`**, not just `*.workers.dev`,
because the Cache API does nothing on `workers.dev` [R5] (the same reason
`page/wrangler.jsonc` uses zone routes).

```
Discord ──POST /discord/interactions──▶ tsum-discord
   verify Ed25519 (crypto.subtle — verified working in workerd)
   type 1 PING          → PONG
   type 4 AUTOCOMPLETE  → ≤25 choices, synchronous, no fetch when cold
   type 2 COMMAND       → validate + rate-limit synchronously   [R9]
                            bad input / limited → type 4, ephemeral (flags 64)
                            ok → type 5 (deferred, public)
                          then ctx.waitUntil(race(work, 20 s timer))   [R4]
   work: fresh engine ── GLOBAL service binding → /data/global/*
         summary(filter) → headToHead rows → SVG (by hand) → resvg → PNG
         PATCH /webhooks/{app}/{token}/messages/@original (multipart)
   timer wins → PATCH a short error, so "thinking…" never hangs
```

## Data

- **Service binding `GLOBAL` → `tsum-global`**, fetching `/data/global/*` as the
  page does. Verified: the handler has no host check that would refuse a binding
  call, and only the manifest, part names and `presets.json` are served. No R2
  binding, so the bot can never write the bucket.
- **The engine is reused unchanged** (`ui/src/lib/global/engine.js`; verified free
  of DOM/`Intl`, runs under Node and workerd).
- **A fresh engine per command, no module-scope cache** [R2][R3]. The engine's
  manifest is read once (`manifest ??=`) and only re-read after a part 404, and
  decoded parts are kept for the engine's life: fine for a browser tab, wrong for a
  long-lived isolate (stale data, unbounded growth).
- **The bot's loader slims each part as it loads** [R2]: after `JSON.parse` of a
  file, drop the `cells` and `bins` rows of Tsums not in the command before
  returning it. `decodePart` otherwise decodes every Tsum of every day; a synthetic
  30-day test held ~173 MB of heap against a 128 MB isolate. With slimming, peak
  memory is about one raw file (≤1.5 MB by `VALUE_MAX_BYTES`) plus the kept rows.
- **Range: default 7 days, the site's own default** (`Stats.svelte`: `blank()`);
  `days` choices 7 / 30 / 90, no `all` [R2]. Before loading, sum the manifest's
  file count for the range and refuse ranges over a budget with an ephemeral message.
- **The range is computed exactly as the site does** [R7]: `from` = start of
  (today UTC − (N−1) days), and the link carries `days=N`, not `from`. A test checks
  that the link's params give the bot's filter.
- **If slimming isn't enough** (measured in phase 1): the alternative is a
  published per-Tsum slice from the hourly job. That is a CONTRACT change (§4) and
  touches the Worker, `decodePart` and `tools/sheet-sync.gs`, so it's the fallback,
  not the plan.

## Figures — one source for the site and the bot

- Move HeadToHead's figures block into **`ui/src/lib/headToHead.js`** (pure: rows,
  picked, unit, approx → `{heads, body}`); verified it needs nothing else.
  `HeadToHead.svelte` calls it, so site and bot can't drift.
- The per-Tsum rows (`tsumRows`: `s.tsums` joined with `s.medals.tsums`) move to
  a pure helper beside it.
- **Dependency cleanup** [R6]: new dependency-free `ui/src/lib/format.js` with
  `fmt`, `fmtRate`, `fmtDuration`, `pct`, `cap`, `playersIn`, `IMAGE_URL`,
  `initials`; `util.js` re-exports them (no call-site changes) and **`expected.js`
  imports from `format.js`**, not `util.js`, which pulls in the Web Worker client
  and Svelte runes. The bot has its own `nameOf` (English name, catalog only),
  since `tsumName` reads the page's language store.
- **Honesty guards, stricter than the panel** [R8]. A Discord card travels without
  the site's context, so:
  - each column shows **rounds and players** (`playersIn` over the same range, as
    `Stats.svelte` does: the manifest's `contributors` is a 30-day count only);
  - **no "best" mark** for a Tsum under a rounds floor (the site's `MIN_ROUNDS`) or
    below `minContributors` players; the column says "too few rounds";
  - the existing luck check (`differs`) applies to expected coins only. Medals have
    no margin yet (`docs/USING.md`); until one exists, medal rows show no winner.
    Adding a medal ± (cells carry `medalsSq`) is a small page-side change worth doing
    for the site too.

## Rendering — the bot's own design, SVG by hand, resvg only

The card does **not** copy the site's look, so there is no HTML/CSS layout step:
the code writes the SVG itself and **`@resvg/resvg-wasm@2.6.2`** turns it into a
PNG (Discord doesn't preview SVG attachments). No satori and no yoga, so the
satori hang [R1] can't happen. Its `.wasm` is imported as a module.

**Spike (Node, same wasm):** a clipped round portrait from a data URI, escaped
text, `★`, a bar and right-aligned numbers rendered correctly at 2×, **~35 ms per
card**, 14 KB PNG. Phase 1 repeats it inside workerd with the real font.

**Layout.** A table is a fixed grid, so every position is arithmetic:

```
┌──────────────────────────────────────────────────────┐
│ Head to head · Coins · last 7 days · skill 6           │  title, filter line
├───────────────────┬──────────────┬───────────────────┤
│                   │ (●) Elsa      │ (●) Mickey         │  portrait, name
│                   │ 12,400 rds·41 │ 8,150 rds·33       │  rounds · players
├───────────────────┼──────────────┼───────────────────┤
│ Exp. coins / h    │   412,000 ★  │   365,000          │  number, right-aligned
│                   │ ▬▬▬▬▬▬▬▬▬▬   │ ▬▬▬▬▬▬▬▬           │  bar in the Tsum's colour
│ …                 │              │                    │
├───────────────────┴──────────────┴───────────────────┤
│ tsumstats.page · data 2026-12-08 14:05 UTC · ≈ estimates │  footer
└──────────────────────────────────────────────────────┘
```

- Width fixed (620 units, drawn at 1240 px); height = rows × row height, so 2–4
  Tsums and any number of figure rows just change the grid.
- **Colours:** each Tsum's column uses its catalog `color` for the portrait ring,
  the bar and a thin header accent; the winner's cell gets a gold `★` and a
  highlighted background. A small fixed palette for the rest (background, text,
  dim text, rules), checked for contrast. One theme for v1.
- **Portraits:** `IMAGE_URL(id)` on catalog-validated ids only (verified: ids are
  `[a-z0-9_]`, ≤16 chars, so no SSRF), fetched in parallel with `cf` caching,
  embedded as `data:image/png;base64` and clipped to a circle. On failure: a circle
  in the Tsum's colour with its initials (as `card.js` does).
- **Bars:** the figure ÷ the row's largest, as `HeadToHead.svelte` already
  computes (`bar`); only rows with a "better" direction get bars, as on the site.
- **Text fitting:** resvg can't measure text, so at build time a script reads the
  TTF's glyph advances into a small JSON table (`discord/tools/metrics.mjs`), and
  `measure(text, size)` uses it. Long names (catalog max 36 chars) shrink one step,
  then wrap to two lines. Numbers are right-aligned with `text-anchor="end"`.
- **Escaping:** every string goes through an XML escape (`& < > "`) before it
  enters the SVG; a test renders the catalog's every name.
- **Fonts** [R10]: one static TTF (regular + bold) passed as `fontBuffers`, with
  `loadSystemFonts: false` (Workers have none). Any open Latin font works since the
  look is the bot's own. Must include `★`, `·`, `≈`, `—`, `±` (checked by a test).
  **No JP font in v1**: every catalog Tsum with a `jp` name also has an English one;
  a 323-character JP subset comes with the locale phase.
- Code: `discord/src/svg.ts` (grid, measure, escape, palette) and `card.ts`
  (head-to-head rows → SVG → PNG). Pure apart from the portrait fetch, so tests can
  snapshot the SVG string and check the PNG decodes.

## Discord side

- Interactions endpoint only; no bot user or gateway. Guild install and **user
  install**, so players can use it anywhere (`integration_types` / `contexts`
  values to confirm against Discord's docs).
- Worker vars: `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`. **No secrets**: the edit uses
  the interaction token. Command registration is a one-off script
  (`discord/tools/register.mjs`) run by hand with the bot token.
- Autocomplete (built, `discord/src/autocomplete.ts`): catalog bundled (as
  `global/src/catalog.ts`; its 36 nameless variants left out, Japan-only Tsums marked),
  the manifest's `tsums` for round counts through `GLOBAL`, kept 10 minutes and waited
  for at most 1 s (names alone without it); exact → prefix → word-start → substring,
  then most rounds; "+" kept when folding names (Ariel and Ariel+ differ); Tsums already
  picked left out; value = catalog id.
- Messages: `allowed_mentions: {parse: []}` on every reply (errors echo user text).
- Link button: `https://tsumstats.page/#/stats?tsum=a,b&days=N&…` (route shape
  verified, `App.svelte`).

## Guard rails

- **Rate limit**: Workers Rate Limiting binding, per Discord user id, period 60 s
  (only 10 or 60 s allowed; counters are per Cloudflare location, so it's
  approximate) [R11]. Checked before the deferral.
- **Image cache**: Cache API on the zone route, keyed by normalised filter +
  manifest `generatedAt`.
- **Timeout**: work raced against 20 s; the error edit always runs [R4]. If real
  timings come near that, move the work to a Queue consumer.

## `/tsumstats ask` (free text, later phase)

`/tsumstats ask question:"…"` → Claude with one strict tool, `compare_tsums` (Tsum names,
unit, skill, items, days) → names resolved against the catalog by code → the same
compare path. The verdict line is computed by code from the engine's figures;
Claude never writes a number. Medal questions: only the catalog's 29 medal Tsums
earn medals ("A doesn't earn medals" otherwise). Needs an Anthropic API key as a
Worker secret (the only secret in the bot). About $0.001–0.05 a question,
depending on the model chosen.

## Repo changes

| Path | What |
|:--|:--|
| `discord/` | `wrangler.jsonc` (zone route, service binding, rate limit), `package.json`, `tsconfig.json`, `vitest.config.ts`, `README.md` |
| `discord/src/` | `index.ts` (routing, signature, PING), `commands.ts`, `autocomplete.ts`, `filter.ts` (options → filter and link), `load.ts` (slimming loader, range budget), `compare.ts`, `svg.ts` (grid, measure, escape, palette), `card.ts`, `discord.ts` (edits, errors, timeout) |
| `discord/tools/` | `register.mjs`, `metrics.mjs` (glyph advances from the TTF; later `subset-font.mjs`) |
| `discord/fonts/` | static TTFs |
| `discord/test/` | signature, autocomplete, filter ↔ link parity, slimming loader, compare over fixture parts, card (SVG snapshot, PNG decodes, every catalog name escaped and fitted, font has every glyph used), timeout path |
| `ui/src/lib/headToHead.js`, `ui/src/lib/format.js` | extracted pure logic; `HeadToHead.svelte`, `Stats.svelte`, `util.js`, `expected.js` updated |
| `tools/codemap-check.js` | walk `discord/src`, `discord/test`, `discord/tools` too [R12] |
| `CODEMAP.md`, `docs/USING.md` | `discord/` section; a short "Discord bot" section for players |
| `../tools` (Devkit) | the card `tsum-discord`: `deploy/tsumdiscord.mjs`, its entry in `deploy/components.mjs` (not in this tree) |

No change to `global/CONTRACT.md` unless the per-Tsum slice fallback is needed.

## Phases

1. **Kill-risks first** [R14]: (a) resvg-wasm 2.6.2 in workerd with the real
   font, a portrait and the measured text (the Node spike passed); (b) real part
   sizes from the live manifest for 7/30/90 days; (c) one cold `summary` for two
   Tsums with the slimming loader inside workerd, memory and CPU logged. Go / no-go
   here; fall back to the per-Tsum slice or the screenshot bot if (c) fails.
2. **App + skeleton** (built: `discord/`, see its README): Discord application,
   signature, PING, `register.mjs`, zone route. Left: deploy, endpoint saved in the
   portal, commands registered in a test server.
3. **Compute**: `format.js` / `headToHead.js` extraction (site unchanged:
   `npm run check`, `npm run test:global`); `/tsumstats compare` with synchronous validation,
   deferral, **timeout and error edit**, replying with a text embed first.
4. **Autocomplete** (built ahead of phase 3, with the `GLOBAL` service binding).
5. **Image**: `svg.ts` grid and metrics, colours, portraits, bars, honesty guards;
   embed → PNG.
6. **Hardening**: rate limit, image cache, docs, codemap (the Devkit card is done).
7. **Later**: `/ask`; medal luck margin (site and bot); `/tsum` (decide whether it
   mirrors the Tsum page, which leaves jackpots out of final coins, or Stats [R13]);
   JP names by Discord locale.

## Costs

Within the existing Workers Paid plan: ~2 requests and well under 1 s CPU per
command after slimming (the card itself ~35 ms); ≈ $0 extra at 1,000–10,000
images/month. `/ask` adds the Claude API cost above.

## Still unverified (docs were unreachable during review)

Verified since (phase 2 review, against Discord's and Cloudflare's docs):
`integration_types` `[0, 1]` and `contexts` `[0, 1, 2]`; guild-scoped registration
takes both; a zone route on `tsumstats.page` runs before the global Worker's custom
domain. Still open: the endpoint's save probe (seen at the first save), multipart
edit of `@original` (`payload_json`, `files[n]`, `attachments`; phase 3), autocomplete
name/value lengths (phase 4), Paid bundle and subrequest limits and whether
`tsum-global`'s edge cache answers service-binding calls (phase 3).

## Phase 1 results

Run 2026-12-08 against the live global data (manifest `generatedAt`
2026-12-08T21:05Z: 650,131 rounds, 93 one-file day parts, format 7). **Go.**

**(b) Real part sizes.** About 230 KB a day (largest 293 KB), far under the
1.66 MB a day the review's synthetic test assumed; about 87 KB gzip on the wire.

| Range | Files | JSON |
|:--|--:|--:|
| 7 days | 7 | 1.5 MB |
| 30 days | 30 | 6.9 MB |
| 90 days | 90 | 16.5 MB |

**(c) A cold two-Tsum `summary`** (Ariel+ and Magic Wand Minnie), the repo's
engine unchanged. Node, from local files, `--expose-gc`:

| Range | Loader | CPU | Peak heap | Retained |
|:--|:--|--:|--:|--:|
| 7 days | full | 48 ms | 24 MB | 8 MB |
| 7 days | slim | 29 ms | 6 MB | 2 MB |
| 30 days | full | 203 ms | 73 MB | 36 MB |
| 30 days | slim | 113 ms | 22 MB | 11 MB |
| 90 days | full | 487 ms | 146 MB | 83 MB |
| 90 days | slim | 210 ms | 52 MB | 20 MB |

The slimmed summary is **identical** to the full one, field by field (coins,
final coins at skill 6, medals). The memory blocker [R2] does not hold at real
sizes: full parts would fit 7 and 30 days; slimming is still kept, because it
makes 90 days safe and the data grows. **`days` may offer 90**; `all` stays out.

**(a) and (c) in workerd** (wrangler 4 local dev, a throwaway Worker fetching the
live parts and the real portraits from the network, resvg-wasm 2.6.2, Figtree
400/700 TTF): every request answered.

| Request | Data (fetch, parse, engine) | Render |
|:--|--:|--:|
| 7 days, first (cold wasm) | 477 ms | 102 ms |
| 7 days, warm | 207 ms | 31 ms |
| 30 days | 492 ms | 30 ms |
| 90 days | 741 ms | 30 ms |
| 30 days, four Tsums | 345 ms | 36 ms |

So a command finishes in about 1 s, far inside the 20 s timeout [R4]; a Queue is
not needed. Local dev can't show workerd's memory; the Node figures above stand
for it. Clipped round portraits, Tsum-coloured bars and accents, the winner's
highlight and right-aligned numbers all render correctly.

**Changes to the plan from phase 1:**
- **Figtree lacks `★` and `≈`.** The star is drawn as an SVG polygon (gold), and
  "approximately" is written `~`. The glyph test stays.
- **Text fitting is needed, as planned**: at four Tsums, long names (Magic Wand
  Minnie, Rapunzel (Chamomile), Disney Villains Set) run into the next column.
- Measured: the bundle with resvg's wasm, two TTFs, the catalog and the engine
  built and ran; its deployed size is checked in phase 2.

## Review summary (v1 → v2)

| # | Severity | Finding | Resolution |
|:--|:--|:--|:--|
| R1 | blocker | satori 0.64 hangs in workerd | v3: no satori at all; hand-written SVG + resvg-wasm 2.6.2 |
| R2 | blocker | decoded parts of every Tsum exceed 128 MB at 30 days | slimming loader, per-command engine, 7-day default, no `all`, range budget |
| R3 | major | manifest never refreshed in a warm isolate | fresh engine per command |
| R4 | major | `waitUntil` ends 30 s after the reply | 20 s race with an error edit; Queue if needed |
| R5 | major | Cache API is a no-op on workers.dev | zone route on tsumstats.page |
| R6 | major | `expected.js` pulls `util.js` (Worker client, runes) | `format.js`, `expected.js` imports it |
| R7 | major | site uses `days=N` (default 7) and today-UTC maths | same maths, `days=` in the link, parity test |
| R8 | major | winners crowned on a handful of rounds | rounds + players per column, floors, no medal winner without a margin |
| R9 | major | ephemeral can't change after deferral | validate and rate-limit before deferring |
| R10 | minor | JP font not needed in v1 | Latin TTF only; JP subset later |
| R11 | minor | rate-limit binding constraints | 60 s period, per-location |
| R12 | minor | codemap check skips new folders | extend it |
| R13 | minor | `/tsum` jackpot handling differs by route | decide when `/tsum` is built |
| R14 | minor | kill-risks too late in phasing | moved to phase 1 |

## Review summary (phase 2 skeleton)

A second adversarial review of `discord/` (commit 727e015) found no blocker. Fixed:
`register.mjs` needs `--guild ID` or `--global` and refuses unknown arguments (a typo
had replaced the global set), prints its target, has `--clear`, reads exactly one app id;
refusals are logged with a reason; the real key is checked by a test; the body cap
counts bytes as it reads; a signed non-object body is a 400, not a 500; the signature is
checked over the bytes as received; the command test covers types, choice values,
unique names and the 8000-character total; the README orders portal setup before
registration and keeps the token out of shell history. The timestamp-age check was
dropped: Discord doesn't ask for it, and a misjudged check would refuse real traffic
silently, while a replay can only re-read public stats. `items` is deferred to phase 3.
The deploy is the Devkit's card `tsum-discord` (added after the review).

## Review summary (phases 3–6)

An adversarial review of the compare path before its first deploy. Fixed:

- **Service binding call cap.** A request may make at most 32 service binding calls
  (Cloudflare's service bindings docs, Limits), and 90 days is about 90 part files. Parts are now
  fetched over the public URL (`load.ts`: `publicFiles`; a same-zone fetch reaches tsum-global's
  custom domain), the manifest alone through `GLOBAL`. A test checks 90 days make one binding call.
- **A failed edit left "thinking…".** Each edit has a 5 s timeout and one retry after a short
  429; a failed card edit is followed by the text embed.
- **Players under a skill or build filter.** The manifest counts players over every level and
  build, so with either filter the card shows no count and its footer says so.
- **Cache.** A card missing a portrait isn't kept; the key carries `CARD_VERSION`.
- **Each Tsum at its highest skill level (2026-12-14, `CARD_VERSION` 3).** As the Stats page's
  Head to head does by default, a card without a `skill` asks the summary for its rows per level
  (`tsumLevels=1`) and shows each Tsum at its highest level with `MIN_ROUNDS` rounds
  (`headToHeadRows`, `ui/src/lib/topLevel.js`), every level together where none has them; the
  level is drawn beside its rounds (*60 rounds · skill 6*). With `skill` it is that level, as before.
- **"best in 1 of 1"** (with luck-tested winners only one row can have one) is gone from the card.
- **Tests:** a fixed clock (the fixtures end 2026-12-08), the winner's highlight asserted (not the
  footer's star), a portrait drawn through resvg.

Left as they are: failure messages are public (the deferral is, and an edit can't change that);
the link can't carry a viewer's "levels as recorded" preference; the link parity test restates
the Stats page's range rule rather than importing it (it lives in a Svelte component).

