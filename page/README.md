# tsumstats.page

Players' public stats pages, at `https://tsumstats.page/@<name>`. The plan, its decisions and
phases are gap-companion's `PUBLIC-PAGES-PLAN.md`; Companion's side is its `docs/PAGES.md`
§ Public pages.

- **The page** is the stats viewer in public mode: `npm run build:public` in `../ui` builds it into
  `site/` (git-ignored), with its `_headers` (CSP, `noindex`) and a `robots.txt` that blocks nothing
  (a blocked crawler would never see the `noindex`). It reads the name from the address. Its bundle is
  `pub/app.js` and `pub/app.css`, never `assets/`: the global site on the same host has its own
  `assets/app.js`.
- **The Worker** (`src/index.ts`) answers `/@<name>` with the page and `/page-data/<name>/[file]`
  from GAP Companion's `GET /v1/public/<name>[/<file>]`, sending the `PUBLIC_PAGES_KEY` secret. The
  file list is cached 60 s per data centre and checked before every file, so a page made private,
  lapsed or deleted is gone within a minute; files are cached by sha. Every page not shown is the
  same 404.
- **The host** is shared with the global stats site (`../global`, the Worker `tsum-global`), whose
  custom domain it is since 2026-12: this Worker has zone routes in front of it for `/@*`,
  `/%40*`, `/page-data/*`, `/page-report` and `/privacy` (so its cache works as on a custom
  domain), and any other path the global site has no file for (the viewer's bundles, `/name`)
  reaches it through the global Worker's `PAGE` binding. `tsumstats.page/` is the global page.
- **Account:** the personal Cloudflare account only (`account_id` pinned in `wrangler.jsonc`), like
  the global site. It holds a key that reads public pages and nothing of the GAP account.

## Running it locally

1. Companion on :8787 with the same key: in gap-companion `cloud/`,
   `npx wrangler dev --var PUBLIC_PAGES_KEY:local-public-key-not-a-secret`.
2. `npm run build:public` in `../ui`, then here `npm ci` and
   `npm run dev -- --var COMPANION_API:http://127.0.0.1:8787` (port 8789; `.dev.vars` comes from
   `.dev.vars.example`).
3. Give a dev account a name and a public page with Companion's admin route
   (`POST /v1/admin/pages/public`), then open `http://127.0.0.1:8789/@<name>`.

## Tests

`npm test` (Companion is a stub of `fetch`), `npm run typecheck`.

## Public rules

`src/rules.ts` can hide or coarsen what every public page shows at once, with no publisher update.
Its header lists each rule and what it also takes with it so it can't be undone from other fields
(a time rule rounds lengths to 10 s and drops the time between rounds; merging devices drops it
too and merges the collection and skill fixes; a delay blanks the manifest's counts and per-Tsum
stats, which include the held-back rounds). Set them as JSON in `PUBLIC_RULES` (`wrangler.jsonc`,
empty today):

```jsonc
"PUBLIC_RULES": "{\"delayHours\":24,\"time\":\"hour\",\"figures\":3,\"drop\":[\"scriptVersion\",\"settings\"],\"keepSettings\":[\"skillLevel\"]}"
```

Empty, every file passes through untouched. A value that isn't exactly right is logged and left
out (check the Worker's logs after a change). With a rule on, a file is changed once per sha and
rule set (and hour, for the manifest and a month the delay can still reach) in each data centre and
cached; the key is a hash of the rules, so any change shows at the next read. The file list says
which rules ran, and the page's note names them. A ruled file is parsed whole: one past 24 MB
unpacked is not shown (`MAX_RULED_BYTES`), so check a big farm's months before turning rules on.
Under a delay, the ETag still changes when the player publishes, and the Tsums tab's all-time list
is empty (its figures come from the manifest, which counts the held-back rounds).
