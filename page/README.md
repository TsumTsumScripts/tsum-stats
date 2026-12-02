# tsumstats.page

Players' public stats pages, at `https://tsumstats.page/@<name>`. The plan, its decisions and
phases are gap-companion's `PUBLIC-PAGES-PLAN.md`; Companion's side is its `docs/PAGES.md`
§ Public pages.

- **The page** is the stats viewer in public mode: `npm run build:public` in `../ui` builds it into
  `site/` (git-ignored), with its `_headers` (CSP, `noindex`) and a `robots.txt` that blocks nothing
  (a blocked crawler would never see the `noindex`). It reads the name from the address.
- **The Worker** (`src/index.ts`) answers `/@<name>` with the page and `/page-data/<name>/[file]`
  from GAP Companion's `GET /v1/public/<name>[/<file>]`, sending the `PUBLIC_PAGES_KEY` secret. The
  file list is cached 60 s per data centre and checked before every file, so a page made private,
  lapsed or deleted is gone within a minute; files are cached by sha. Every page not shown is the
  same 404.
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

`src/rules.ts` can hide or coarsen what every public page shows at once, with no publisher update:
round times (minute, hour, day), round score/coins/medals to N significant figures and lengths to
N seconds, blank columns (script version, skill type, source, items, time between rounds, settings
but an allow-list), leave out the last N hours, merge devices, leave out the collection. Set them as
JSON in `PUBLIC_RULES` (`wrangler.jsonc`, empty today), and bump its `v` on every change:

```jsonc
"PUBLIC_RULES": "{\"v\":1,\"delayHours\":24,\"time\":\"hour\",\"figures\":3}"
```

Empty, every file passes through untouched. With a rule on, a file is changed once per sha, rule
version (and hour, with a delay) in each data centre and cached; the file list says which rules
ran, and the page's note names them. The manifest's round count and per-Tsum counts are not cut by
the delay. A file is parsed whole: a big farm's month (about 9 MB gzip) is the size to test first.
