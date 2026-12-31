# Code map

**Read this before searching the tree.** It exists so a session can start with
one targeted read instead of a sweep: which file owns what, which document
already answers a question, and where a given name is defined. It is
deliberately short -- the depth lives in the documents it points at.

Paths are relative to the repo root. `node tools/codemap-check.js` verifies this
file against the tree: a path that moved, a source file, test, document or tool
nobody listed. Run it after moving or adding anything.

## Repo shape

```
tsum-stats/
├── README.md          what it is, how to install and run it, the short build
├── CLAUDE.md          read this file first; deployments are ../tools/DEPLOYMENTS.md
├── CODEMAP.md         this file
├── VERSION            the release version (tools/build.sh reads it)
├── tsum-stats.txt     the update pin: version, then url/sha256/size per system.
│                      Written by tools/build.sh, never by hand
├── install.sh         the macOS/Linux one-liner installer (curl | sh)
├── tsum-stats.cmd     the Windows launcher: downloads, checks, starts
├── main.go · launch.go · update.go
│                      the program: commands and flags, double-click launch,
│                      self-update
├── internal/stats/    the stats site's server: tables, importers, queries,
│                      snapshot, Share, the forwarder to the global site
├── internal/starter/  the service starter's website (/starter/, --starter)
├── ui/                the page (Svelte 5), built three ways: web/ (local),
│                      a snapshot, global/site/ (vite build --mode global)
├── global/            the global site's Cloudflare Worker at tsumstats.page (D1 + R2, hourly
│                      rollup); CONTRACT.md is the spec all three sides share
├── page/              tsumstats.page's Worker: players' public pages at /@name
│                      (vite build --mode public into page/site/), data from
│                      GAP Companion's public route, cached; src/rules.ts
│                      (public rules: coarsen every page at once); README.md
├── discord/           tsumstats.page's Discord app: Worker tsum-discord at
│                      /discord/interactions (docs/DISCORD-BOT.md); README.md
├── docs/              USING.md (the manual), INTERNALS.md (how it is built),
│                      DISCORD-BOT.md (the Discord stats bot's plan and phases)
├── tools/             build.sh (binaries, pin, release), codemap-check.js,
│                      self-host-fonts.js (themes' Google Fonts copied into ui/public/fonts),
│                      sheet-sync.gs (the group sheet's weekly import),
│                      sync-share-codes.js (the script's share-code table),
│                      ff7-fx/ (the FF7 themes' effect art)
├── web/               build output of ui/, embedded by main.go; git-ignored
└── build/             tools/build.sh output, build/<version>/; git-ignored
```

The server is PocketBase used as a library: its SQLite holds **plain SQL
tables, not collections** (`internal/stats/schema.go`), and the page's live
updates are custom realtime topics. The global site lives on the **personal**
Cloudflare account only, never the GAP one (`global/README.md`,
`global/CLOUDFLARE-SETUP.md`). Not to be confused with **round stats**, the
`stats_*.csv` the Tsum script writes and shares (`roundStats.ts`,
`roundShare.ts` in `../tsum-tsum-script`), which this program imports.

## Which document answers which question

| Question | Read |
|:--|:--|
| What a change has to touch before it is finished | [§ Adding something](#adding-something--what-a-change-has-to-touch), below |
| What it is, installing it, the one-paragraph build | `README.md` |
| Every flag; the starter page and watch mode as a player sees them | `docs/USING.md` § Running it, § Options, § The service starter, § Watch mode |
| Getting rounds and Tsum lists in (live events, CSVs, adb) | `docs/USING.md` § Getting your data in; the code side `docs/INTERNALS.md` § Where the data comes from |
| What a figure on Stats, the Tsum page or the Catalog means | `docs/USING.md` § The Stats page, § The Tsum page, § The catalog (§ Cost to max) |
| Snapshots and GitHub Pages | `docs/USING.md` § Publishing a snapshot, § Sharing it on GitHub Pages; `docs/INTERNALS.md` § The snapshot engine, § Publishing to GitHub Pages |
| `--web-dir` overrides; themes | `docs/USING.md` § Changing the site, § Themes |
| Contributing to the global stats, as a player | `docs/USING.md` § Contributing to the global stats, § The global page |
| Why PocketBase, why plain tables, the realtime topics | `docs/INTERNALS.md` § The server |
| The starter's adb, actions, watch mode and updates, inside | `docs/INTERNALS.md` § The service starter |
| Why the server pages and aggregates; where queries and indexes live | `docs/INTERNALS.md` § Querying |
| The global site's three parts, its days, the rollup, its tests; **changing a figure on every side** | `docs/INTERNALS.md` § The global site (its "Changing a query") |
| Upload format, Worker API, write budget, D1 schema, hourly job, R2 layout, published files, bins, page routes, forwarder settings | `global/CONTRACT.md` §1--§7 (code cites it as `CONTRACT §n`) |
| The Worker's files, tests, running it locally, admin routes, Free vs Paid, tunables | `global/README.md` § Layout, § Tests, § Running it locally, § Admin routes, § Designed for Workers Free, § Tunables |
| The Cloudflare account, token, D1/R2, secrets, deploy, checks, limits, the move to tsumstats.page, what never to do | `global/CLOUDFLARE-SETUP.md` §1--§9, § Never |
| The website edits that link to the global site | `global/WEBSITE-LINKS.md` |
| Where `catalog.json` comes from; a Tsum the Worker does not know | `docs/INTERNALS.md` § The catalog; `global/README.md` (a Tsum newer than the deploy) |
| Building the binaries, the pin, publishing a release | `docs/INTERNALS.md` § Building and shipping; the header of `tools/build.sh` |
| Releasing either part (binaries, Worker) the way it is actually done | `../tools/DEPLOYMENTS.md` § Tsum Tsum Stats, § Tsum Tsum global stats -- the GAP Devkit's cards |
| Working on the page; running it by hand; what `go test` covers | `docs/INTERNALS.md` § Working on the page, § Running it by hand |
| The Discord stats bot: design, review findings, phases, phase 1 results; setting it up | `docs/DISCORD-BOT.md`; `discord/README.md` |
| What one `ui/` or `global/` file owns, in depth | That file's header comment; the tables below index them. Most Go files have none, so their rows below say it |

## Source map -- Go

### The program -- repo root

| File | Owns |
|:--|:--|
| `main.go` | The command line: PocketBase app, every flag (`--events-addr`, `--import-dir`, `--web-dir`, `--global-url`, `--starter`, ...), `serve` when launched bare, the `web export`, `snapshot` and `update` commands; embeds `web/` |
| `launch.go` | The data folder (`dataDir`), opening the browser, the already-running checks |
| `update.go` | Self-update from the pin (`updateURL`, set by the build): compare versions, download, check sha256, swap (retries a locked rename, steps around a locked `.old`), restart (in place where the system can; `exePath`, read at start); `autoUpdate`, the hourly update while serving without the starter |
| `update_test.go` | Version order, pin parsing, and swapping the binary (locked `.old`, retries, access denied) |

### `internal/stats/` -- the stats server

| File | Owns |
|:--|:--|
| `internal/stats/schema.go` | The tables (`ts_rounds`, `ts_tsum_lists`, `ts_owned`, `ts_imports`, `ts_global_sent`) and indexes; legacy table renames; columns added later (`addListColumn`). The package doc |
| `internal/stats/store.go` | `Round`, `OwnedTsum`; the round upserts (an event and its CSV row are one row), time normalising, replacing a Tsum list |
| `internal/stats/csv.go` | Reading `stats_*.csv` and `tsum_list_*.csv`: header-keyed cells, `T`/`F`, setting values |
| `internal/stats/importer.go` | `Importer`: scanning the import folders, files already seen, the device name from the folder, dropped files |
| `internal/stats/events.go` | `Events`: the TCP listener (and dialler) for the script's live events, live devices, a round end stored as a row |
| `internal/stats/adb.go` | `Puller`: Import from devices over adb -- find adb, connect emulators, pull the device's files into the importer; `Run`, the same on a timer for devices imported from before |
| `internal/stats/adb_install.go` | Downloading platform-tools when no adb is found |
| `internal/stats/queries.go` | `Filter` (`ParseFilter`, the WHERE), the play settings (`PlaySettings`, `playSettingSQL`), the rounds page and its sort columns, played Tsums, devices, skill types and play settings, the latest Tsum list |
| `internal/stats/summary.go` | `Summarize`: everything above the tables (KPIs, per day / hour / Tsum / mix, spreads, the coin histogram); item sets and their cost (`itemBits`) |
| `internal/stats/health.go` | `DescribeHealth`: the Script versions panel's answer (unread figures by version and device, expected coins per version × Tsum × skill × items) |
| `internal/stats/accounts.go` | Game accounts from the Tsum Lists (`loadAccounts`: lists grouped by what they say), which account each stretch of rounds was played on (`linker`: the player's answer in `ts_account_links`, else the device name, else the game's one account), a list's bounds on a Tsum's level (`Account.bound`); `DescribeAccounts`, `LinkAccount` for the page's picker |
| `internal/stats/skillfix.go` | The skill level correction: `Refile` works out the level each round counts at (`ts_rounds.skill_eff`) from all of its Tsum's rounds (the account's Tsum Lists first, then the coin rules), `SkillFixes` the runs that moved and why (`ts_skill_fixes`), `refiledStats` a filter's moved rounds. The Go port of `ui/src/lib/skillFix.js` |
| `internal/stats/tsum.go` | `DescribeTsum`: the Tsum page's answer (by setting, every setting together (`ComboStat`), version, device; form, skill bins, rank) |
| `internal/stats/art.go` | `Art`: Tsum portraits fetched for the page at `/api/stats/art/{id}` (their origin sends no CORS headers), kept in memory |
| `internal/stats/server.go` | `Register`, `Config`, `StarterHook`: wiring into PocketBase, the `/api/stats` routes (`registerRoutes`, `registerGlobalRoutes`), the topics `ts/devices`, `ts/rounds`, `ts/imports` and their broadcaster, the loopback and same-origin guards |
| `internal/stats/site.go` | The site's files: the embedded build, `--web-dir` overrides gated by `override.json` (`Manifest`), themes and `themeOrder`, `ExportSite` |
| `internal/stats/snapshot.go` | `ExportSnapshot`: the `snapshot` command's static site and monthly data files (`SnapshotFormat`) |
| `internal/stats/github.go` | GitHub API calls for Share: who is signed in, the repo, one commit of the snapshot, Pages |
| `internal/stats/publish.go` | `Publisher`: Share's saved token and choices, the background publish, topic `ts/publish` |
| `internal/stats/companion.go` | `CompanionPublisher`: GAP Companion (its server contract: gap-companion docs, PAGES.md) -- linking this computer with a code, `companion.json`, the publish loop (a fingerprint every 5 min; publish once the stats rest, hourly while rounds come, daily anyway), the snapshot's data only (`DataOnly`), gzip blobs by sha so only changed files go, the credential renewed, forgotten only on `revoked`, topic `ts/companion`; what the page holds (`companionAbout`, sent with every commit: Companion turns share links off when it changes) and the page's share links (`Links`, `/api/stats/companion/links`) |
| `internal/stats/quiet.go` | `Quiet`: when a restart onto an update cuts nothing short (requests running or just made, a publish, a round underway, the starter's checks), `Hold` and the 503 while it restarts; `StopServing` |
| `internal/stats/presets.go` | The preset gallery from this computer (CONTRACT §2.7, §7.3): submit, mine and delete with the saved contributor key; `galleryError` (the site's code for the page) |
| `internal/stats/globaldata.go` | `GlobalData`: the global site's published files, fetched and kept a while for the page's own global engine (`/api/stats/global-data/`) |
| `internal/stats/globallists.go` | The forwarder's Tsum Lists and account links (CONTRACT §2.8, §7.2): every list once (`ts_global_lists`), a link per device tag this computer knows the account of (`ts_global_links`), `GlobalEvidence` |
| `internal/stats/global.go` | `Contributor`: the forwarder to the global site (CONTRACT §7) -- join, leave and unlink, the hourly passes, refusals and `Retry-After`, `GlobalRecord`, `RoundBatch`, topic `ts/global` |

Tests: `stats_test.go` (CSV parsing, event + CSV merge, filters, summary, Tsum
lists, heartbeats), `stats/adb_test.go` and `adb_install_test.go` (device import
through a fake adb; unzip refusing escapes), `legacy_test.go`, `site_test.go`
(overrides, themes), `snapshot_test.go` (`TestSnapshotParity` runs
`ui/tests/parity.mjs`), `publish_test.go` (a fake GitHub;
`TestPageSubscribesToEveryTopic`), `art_test.go` (portraits through a fake
origin), `global_test.go` (the forwarder against a
fake Worker), `skillfix_test.go` (`TestSkillFixParity` runs
`ui/tests/skill-fix-parity.mjs`; `TestRefile`, the correction through the
tables and the figures), `accounts_test.go` (lists into accounts, list bounds,
linking, the player's answers; `TestAccountsParity` runs `ui/tests/accounts-parity.mjs`), `quiet_test.go` (the request count and the hold through the router, rounds that hold a restart back), `presets_test.go` (the gallery calls, same fake), `companion_test.go` (the Companion publisher against a fake Companion: linking, only changed files sent, renewal, forgetting only when revoked, the publish timing), `globaldata_test.go` (the global files kept and passed on), `global_parity_test.go` (`TestGlobalParity`, which runs
`global/test/parity.test.ts`).

### `internal/starter/` -- the service starter's website

Package doc in `internal/starter/starter.go`; `docs/INTERNALS.md` § The service
starter is the long form.

| File | Owns |
|:--|:--|
| `internal/starter/starter.go` | `Starter`, `New`, `Mount`: the `/starter/` page and `/api/starter` routes (loopback only, NDJSON action streams) |
| `internal/starter/actions.go` | `Run`: a device's actions (start, stop, reboot, log, install, update, copy, import stats, delete) |
| `internal/starter/adb.go` | Choosing adb, downloading it against the bundle's `platform-tools.txt`, restarting the adb server |
| `internal/starter/device.go` | Listing and probing devices, emulator ports, the bundle's `gap-service.sh` verbs, the per-device lock, the catalogue source |
| `internal/starter/apk.go` | The bundled APKs per ABI, installing one, the release channel and its manifest |
| `internal/starter/autostart.go` | Start with Windows: the `Tsum Tsum Starter.cmd` in the Startup folder (same file as the bundle's `-Autostart`); Start at login on a Mac: a LaunchAgent |
| `internal/starter/export.go` | The zip export (script, service, stats, lists), the save dialog, reveal in folder |
| `internal/starter/update.go` | `Updater` and the `/update` routes: the program's and the bundle's updates, the restart code; `autoUpdate`, the hourly install and the restart at a quiet moment |
| `internal/starter/bundle.go` | Updating the bundle's own scripts from `starter-version.txt`: staged, then swapped in |
| `internal/starter/watch.go` | `Watcher`: watch mode's loop over `watch.json`, `gap-service.sh watch`, acting on a decision |
| `internal/starter/watchhelp.go` | Restart help: which MuMu and BlueStacks Air instances get it, the one-per-computer lease, `watch-state.json`, the `watch.log` migration |
| `internal/starter/watchpolicy.go` | `observe`, `decide`, `record`, `WatchLimits`: watch mode's pure, table-tested policy |
| `internal/starter/emulators.go` | The `Emulator` interface, serial → instance mapping, the emulators' list parsers |
| `internal/starter/emu_windows.go` | Windows: PowerShell, processes, finding a tool, the emulator list |
| `emu_mumu_windows.go`, `emu_ldplayer_windows.go`, `emu_bluestacks_windows.go`, `emu_bluestacks_darwin.go` | One emulator family each: MuMu Player 12, LDPlayer 9, BlueStacks 5, BlueStacks Air |
| `internal/starter/emu_other.go` | No emulator back ends on other systems |
| `internal/starter/site/` | The page, plain files embedded as they are: `site/index.html`, `app.js` (devices, actions, export, log), `appearance.js` (style, theme, size), `a11y.css` (the default style), `felt.css` (the website's felt, keep in step), `app.css`, `coin.svg` |
| `internal/starter/testdata/` | Emulator and watch-reply fixtures for the parsers |

Tests: `autostart_test.go` (the Startup file and the LaunchAgent on, off and for another bundle), `starter_test.go` (protocol parsing, channel, device probe, export zip,
adb restart -- through a fake adb), `starter/adb_test.go`, `emulators_test.go`,
`starter/update_test.go`, `watch_test.go`, `watchhelp_test.go` (restart help:
the instances it helps, the lease, offs kept, the migration).

## Source map -- the page, `ui/`

`ui/vite.config.js` stamps the build with its commit (`siteBuild`, shown in
the page footer; typed in `ui/src/env.d.ts`) and builds into `web/` (local; the binary embeds it) or, with
`--mode global`, into `global/site/` tagged `<meta name="tsum-global">` (with
`_headers`: the GAP Companion viewer's Content-Security-Policy, `companionCsp`), or with
`--mode companion`, the viewer into `global/site/companion/` (its themes fixed at build time,
`__BUILT_THEMES__`, and the CSP as a `<meta>` too). A snapshot is the local build tagged
`<meta name="tsum-snapshot">` by `snapshot.go`. `ui/public/` holds `data/catalog.json`, the
themes, art, fonts and `theme-boot.js` (the saved theme before the page draws; a file, so the CSP
allows it).

| File | Owns |
|:--|:--|
| `ui/src/main.js`, `ui/src/styles.css` | Mounting `App.svelte`; the page-wide styles |
| `ui/src/App.svelte` | The shell: hash routing (the global site opens on the list of Tsums, the rest on Stats), the top bar, live updates, importing CSVs. Read-only in a snapshot and on the global site |
| `ui/src/sections/Stats.svelte` | Filter rail, KPIs, charts, per-Tsum and rounds tables. Global: no rounds table or hours |
| `sections/stats/` | `FilterRail.svelte` (filters, jump menu), `FocusBar.svelte` (picked Tsums), `HeadToHead.svelte`, `Kpis.svelte`, `ChainBest.svelte` (each Tsum's best chain pair), `Versions.svelte` (script versions and devices: unread figures, the regression check) |
| `ui/src/sections/Tsum.svelte` | The Tsum page: one Tsum's figures, settings, rank, ownership, best rounds (on the global site: everyone's rounds of it, by skill level and items); without one, the list of Tsums, every Tsum together with few filters (best earners, most played, usage per month, where the coins come from) |
| `sections/tsum/` | `Breakdown.svelte` (by skill, setting, version, device), `Insights.svelte` (form, pace, steadiness), `ItemPayback.svelte`, `Earners.svelte` (the list of Tsums' best coin and medal earners), `BestSettings.svelte` (a Tsum's best combinations of settings) |
| `ui/src/sections/Catalog.svelte` | Every Tsum against the latest Tsum list; the roster on the global site. `catalog/MaxOut.svelte`: cost and time to max; `catalog/Progress.svelte`: boxes opened between a device's Tsum lists |
| `ui/src/sections/Presets.svelte` | Presets: the gallery (global site, `presets.json`), Convert (pasted share codes, or presets GAP Companion sent in `#/presets?p=`) with Copy code and Add to GAP Companion; on the local app, Share to the gallery and the contributor's own (CONTRACT §2.7, §7.3). Not in a snapshot |
| `ui/src/sections/Help.svelte` | How to get data in |
| `components/` dialogs | `DataDialog.svelte` (what is stored, importing, and `Accounts.svelte` in it: the game accounts the Tsum Lists show and the picker for the stretches of rounds no account is known for), `PublishDialog.svelte` (Share), `ContributeDialog.svelte` (the global stats), `CompanionDialog.svelte` (GAP Companion: link with a code and its QR code, then the publish state and choices) |
| `components/PublicFoot.svelte` | A public page's foot (tsumstats.page): fan-made, Privacy, and the report form sent to the page Worker's `/page-report` |
| `components/` top bar | `LivePills.svelte` (live devices), `SnapshotNote.svelte`, `GlobalNote.svelte`, `ThemePicker.svelte`, `Dropdown.svelte` |
| `components/` building blocks | `CopyButton.svelte` (copy as an image; a preview with Share, Copy and Save on touch screens), `Panel.svelte`, `Chart.svelte`, `Legend.svelte`, `Tip.svelte`, `DataTable.svelte` (TanStack core; client or server paging), `Seg.svelte`, `DaysBox.svelte` ("Last [N] days", any rolling time range; the Stats rail and the Tsum page), `Toasts.svelte`, `Avatar.svelte`, `TsumCell.svelte`, `TsumChip.svelte`, `TsumCombo.svelte` (text box with its own suggestion list, in place of `<datalist>`), `Refiled.svelte` (the note where rounds count at another skill level than recorded: how many, which, why, and the switch to the figures as recorded), `NewTsums.svelte` (the global site's Tsums out in the last 30 days, from the catalog's `released`; on the Tsum page's list of Tsums and the Catalog), `QrCode.svelte` (a QR code as one SVG path, dark on white; loads `uqr` only when shown) |
| `ui/src/lib/util.js` | `api()`, the catalog, `tsumName`, Tsum colours; re-exports `format.js` |
| `ui/src/lib/format.js` | Pure formats (`fmt`, `fmtRate`, `pct`, ...), `IMAGE_URL`, `englishName`, `initials`, `MIN_ROUNDS`; time ranges (`cleanDays`, `daysLabel`) and the global site's players over one (`playersIn`). No imports, so the Discord app shares it |
| `ui/src/lib/headToHead.js` | The head-to-head card's figures (`headToHeadRows`, `headToHead`): rows, best cell, bars, leaders. Shared by `HeadToHead.svelte` and the Discord app |
| `ui/src/lib/names.svelte.js` | The page-wide Tsum name language (`names.lang`: `en`, English else JP; `jp`), set from the top bar's EN/JP toggle, a per-browser preference |
| `ui/src/lib/levels.svelte.js` | Skill levels as recorded or corrected, page-wide (`levels.recorded`, a per-browser preference; `levelsParam`, the `levels` parameter of every stats route), and a summary's re-filed rounds added up (`refiledTotals`, `refiledInLevel`) |
| `ui/src/lib/topLevel.js` | Each Tsum at its highest skill level with `MIN_ROUNDS` rounds (`topLevels`, `atTopLevel`): what the Stats page's per-Tsum figures and the Tsum page's rankings show by default, from a summary's `tsumLevels` |
| `ui/src/lib/expected.js` | Expected net coins (`EXPECTED_BONUS`, `expRate`, `expHour`, `sumExp`): the page's side of `summary.go`'s `Expected` sums |
| `ui/src/lib/skillCurve.js` | `levelGains`: each Tsum's gain from one skill level to the next, within item sets (the Catalog's what to max next) |
| `ui/src/lib/accounts.js` | **Game accounts from Tsum Lists, and a list's bounds on a round's level** (`groupAccounts`, `ACCOUNT` its thresholds, `boundAt`, `clamp`, `segmentsOf`). The Worker runs it (`global/src/lists.ts`); the server's port is `internal/stats/accounts.go` |
| `ui/src/lib/skillFix.js` | **The skill level correction's rules** (`refile`, `runsOf`, `FIX` its thresholds, `trustedVersion`): which runs of rounds count at another level than recorded. Shared with the Worker; the server's port is `internal/stats/skillfix.go` |
| `ui/src/lib/fit.js` | A number too long for its box shows its short form, 1.3B (`fit`, the action; `refit`, which the copy card calls too) |
| `ui/src/lib/popup.js` | `popup`, the action every popup uses (menus, suggestion lists, the column picker, the tooltip, toasts): the browser's top layer, above every panel and dialog whatever its z-index, placed at its anchor |
| `ui/src/lib/ui.svelte.js` | Shared page state: catalog, devices, tooltip, toasts, expanded panel, theme |
| `ui/src/lib/realtime.js` | PocketBase realtime over SSE, resubscribing on reconnect |
| `ui/src/lib/card.js` | Copy as an image: the compact card, or the Tsum page's one tall card of every panel (Copy all) (title, condensed panel, the page's `cardContext`: Tsum, filters, rounds), drawn with html-to-image, onto the clipboard, saved when the browser refuses; on a touch screen `CopyButton.svelte` shows it first with Share, Copy and Save |
| `ui/src/lib/companion.js` | Also the public page (`vite build --mode public`, `page/site/`, `isPublic`): the name from `/@<name>`, its file list from `/page-data/<name>/`, its own words (never GAP Companion). The GAP Companion viewer (`vite build --mode companion`, `global/site/companion/`): trades Companion's one-time `?c=` code for a page token, or a share link (`?s=`, kept in the address) for an hour's token renewed as it runs out (gap-companion docs, PAGES.md); each in its own sessionStorage key; gives the snapshot worker its data URL and token, and says why there are no stats (expired, turned off, paused, busy) |
| `ui/src/lib/charts.js` | The d3 charts; each returns legend items |
| `ui/src/lib/boxes.js` | Skill boxes left to max a Tsum, from the catalog's `boxes` |
| `ui/src/lib/snapshot/engine.js` | **The server's `/api/stats` answers in the browser**, from a snapshot's monthly files. Held to Go by `TestSnapshotParity` |
| `snapshot/client.js`, `snapshot/worker.js` | Is this a snapshot; run the engine in a Web Worker and keep loaded months; a share link's new token without reloading; in the Companion viewer, file names only, 429 waited for, a file read up to 64 MB |
| `ui/src/lib/global/engine.js` | The same answers from the global site's part files (cells, not rounds; quartiles, P90 and the outlier ranges from each cell's bins), the Tsum page's included. Reuses the snapshot engine's helpers |
| `global/client.js`, `global/worker.js` | Is this the global site (`isGlobal`); run the engine in a Web Worker, keep parts, refetch a replaced part; `everyoneApi`, the same engine on the local site through `/api/stats/global-data/` |
| `ui/src/lib/presets/shareCode.js` | **Tsum share codes** (`Name: TSUM4-…~`) read and written as the script's settings page does, over the script's own table `shareCodes.json` (synced by `tools/sync-share-codes.js`, never edited). The page and the Worker (submit check) both use it; `clean` keeps only values the script applies as is (ranges from the table) |
| `presets/links.js` | Presets to and from GAP Companion: a `gap-presets` document in a link's fragment (`companionLink`, `unpackPresets`) |
| `presets/text.js` | Cleaning a preset's name and description (control and format characters dropped), for the Worker's submit and presets GAP Companion sent |
| `ui/tests/parity.mjs` | The snapshot engine against the server's answers, run by `TestSnapshotParity` |
| `ui/tests/share-codes.test.mjs` | The codec against the script's golden codes, and the companion links (`npm run test:codes`) |
| `ui/tests/skill-fix.test.mjs` | The correction's rules on made-up rounds: what moves and what must not (`npm run test:fix`) |
| `ui/tests/skill-fix-parity.mjs` | The correction over rounds Go wrote, run by `TestSkillFixParity` |
| `ui/tests/accounts-parity.mjs` | `accounts.js` over lists Go wrote, run by `TestAccountsParity` |
| `ui/tests/global-engine.test.mjs` | The global engine against the snapshot engine over the same rounds (`npm run test:global`) |
| `ui/tests/snapshot-hostile.test.mjs` | The snapshot engine against a hostile manifest (the Companion viewer shows files someone's program uploaded, to anyone with a share link): file names only, month sizes checked, no failed load kept, the manifest read again after a 404 (`npm run test:hostile`) |

## Source map -- the Worker, `global/`

`global/README.md` § Layout is the file table, one row per `global/src/` file;
this is its index. `migrations/0001_init.sql` is the D1 schema (CONTRACT §3.1),
`migrations/0002_cell_bins.sql` its bins per cell, `migrations/0005_presets.sql` the preset gallery (`0006_preset_limits.sql` its limits), `migrations/0007_gaps.sql` the time between rounds, `migrations/0008_skill_fix.sql` the skill level correction's tables (`cells4`, `skill_units`, `skill_fix`), `migrations/0009_tsum_lists.sql` Tsum Lists as evidence (`tsum_lists`, `device_links`, `skill_bound`),
`wrangler.jsonc` the bindings, route, cron and tunables, `deploy.sh` the
by-hand deploy when the Devkit is not available.

| File | Owns |
|:--|:--|
| `global/src/index.ts` | Routing, the JSON-only POST rule, the cron entry; the old host's redirect, and files it lacks passed to the pages' Worker (`PAGE`) |
| `global/src/env.ts`, `global/src/http.ts`, `global/src/crypto.ts`, `global/src/days.ts` | Bindings and tunables; replies and bodies; hashes, HMAC and keys; UTC days, keys, bins |
| `global/src/catalog.ts` | Tsum ids and medal Tsums, bundled from `ui/public/data/catalog.json` |
| `global/src/records.ts`, `global/src/ingest.ts` | An upload's records → rounds (read as `csv.go` reads them); `POST /api/v1/rounds` in one D1 batch, sums to `pending`; a keyless upload (the Tsum script) joins first and gets its key back (CONTRACT §2.2.1) |
| `global/src/presets.ts` | The preset gallery (CONTRACT §2.7): submit (codes read with `ui/src/lib/presets/shareCode.js`, refused when not read whole), mine, delete, takedown; publishing `presets.json` |
| `global/src/contributors.ts`, `global/src/admin.ts` | Join (`makeContributor`, shared with keyless uploads), bearer check, `/me`, unlink; the admin routes |
| `global/src/uploadlog.ts` | The upload log (`upload_log`: per hour and contributor, what came in and what became of it), carried by merge and unlink; the job's run records (`state` `run:<ms>`); both read by the Devkit's Tsum Stats tab (`../tools/devkit/tsumstats.mjs`) |
| `global/src/budget.ts`, `global/src/run.ts` | The day's write and read budget (§2.6); one invocation's D1/R2 share |
| `global/src/job.ts` | The hourly job: claims dirty days, runs each step on its own |
| `global/src/rollup.ts`, `global/src/parts.ts`, `global/src/unlink.ts`, `global/src/archive.ts` | Steps: `cells`/`cell_bins`/`contrib_cells`/`skill_units`; part files, compaction and the manifest; finishing unlinks; archive, drop and restore |
| `global/src/lists.ts` | Tsum Lists as evidence (CONTRACT §1.3): `POST /api/v1/lists` (§2.8), and the job's step 1b' that groups a contributor's lists into accounts with `ui/src/lib/accounts.js`, links its devices, keeps their bounds in `skill_bound` and archives the lists |
| `global/src/refile.ts` | The skill level correction's step (CONTRACT §3.2, 1c): a Tsum's `skill_units` as runs, judged by `ui/src/lib/skillFix.js`, kept in `skill_fix`, at most once a day |
| `global/src/data.ts` | `GET /data/global/*` from R2 through the edge cache |

Tests (vitest in workerd; `vitest.config.ts` binds `test/tunables.json`, the
Free numbers, in place of `wrangler.jsonc`'s): `admin.test.ts`,
`archive.test.ts`, `refile.test.ts` (the skill level correction), `lists.test.ts` (Tsum Lists as evidence: storage, accounts and links, bounds, the order of evidence, final days, an unlink), `data.test.ts`, `host.test.ts` (tsumstats.page and the old address), `deploy.test.ts` (the token reaches wrangler
only), `ingest.test.ts`, `presets.test.ts` (the gallery), `records.test.ts`, `rollup.test.ts`,
`unlink.test.ts`, `uploadlog.test.ts` (the upload log, `pending`'s keys, the job's run records), `tunables.test.ts`, `volume.test.ts` (a day of 80,000
rounds), `recompute-cost.test.ts` (the rows a day's full recompute reads), `parity.test.ts` (driven by Go's `TestGlobalParity`; skipped by `npm
test` alone). Support: `setup.ts` (migrates D1), `helpers.ts` (the Worker at a
chosen clock, rounds as the script makes them), `reference.ts` (the rollup in
plain JS, counting D1), `env.d.ts`.

## Source map -- the Discord app, `discord/`

The plan and its phases are `docs/DISCORD-BOT.md`; setting it up is `discord/README.md`.
Phase 2, the skeleton (signature, PING, commands answered "not ready yet"), and autocomplete.

| File | Owns |
|:--|:--|
| `discord/src/index.ts` | Routing (`/discord/interactions`, POST only, the body read up to `MAX_BODY` bytes), the signature check first, refusals logged with their reason, then each interaction type's answer (`subcommandOf`: `/tsumstats`' subcommand) (`privately`: ephemeral, no mentions); a command checked at once and limited per player (`PER_PLAYER`, `PER_MINUTE`), deferred (`DEFERRED`) and answered in `waitUntil` (`compareReply`: the cached card or a new one, `failureOf`) |
| `discord/src/verify.ts` | Discord's Ed25519 signature over the timestamp and the body's bytes (`verify`: null or why not), the key's import (`importKey`) |
| `discord/src/commands.ts` | The slash commands as Discord's API takes them: `/tsumstats` with a subcommand each (`compare`); `tools/register.mjs` sends them |
| `discord/src/autocomplete.ts` | Tsum suggestions: the catalog's names (`TSUMS`, `fold`), matching and order (`suggest`), the manifest's round counts through `GLOBAL` (`roundCounts`), the focused option (`focusOf`) |
| `discord/src/filter.ts` | `/tsumstats compare`'s options checked (`parseCompare`, `resolveTsum`: ids or names typed in full, "did you mean"), the engine's filter (`filterOf`, the Stats page's UTC rolling range, `firstDay`) and the same view's link (`linkOf`), the filter line (`describe`) |
| `discord/src/load.ts` | The engine's loader for one command (`slimLoader`): the manifest through `GLOBAL`, parts over the public URL (`publicFiles`: a request may make only 32 binding calls), slimmed to the command's Tsums as they are parsed (`slim`), the manifest read once; `MAX_PARTS` per command (`partsFrom`) |
| `discord/src/compare.ts` | A comparison (`compare`): a fresh engine's `summary`, then `ui/src/lib/headToHead.js` with the card's rules (`MIN_ROUNDS`, the manifest's `minContributors`, winners only where luck is ruled out); columns with rounds, players (`playersIn`), colour and why a Tsum can't win |
| `discord/src/discord.ts` | Editing the deferred reply through the interaction's webhook (`editOriginal`, JSON or multipart, a timeout and one 429 retry), the deadline race (`answer`, `DEADLINE_MS`: the result, its text fallback if that edit fails, or a failure), the link button, the text embed (`embedOf`); `net.fetch` swapped by the tests |
| `discord/src/cache.ts` | Drawn cards kept in the Cache API (`getCard`, `putCard`), keyed by the request, the range's first day and the manifest's `generatedAt` (`cardKey`), for an hour |
| `discord/src/card.ts` | The head-to-head card drawn as SVG by hand (`cardSvg`: a column per Tsum with portrait, name, rounds and players, a row per figure with bars, the winner's cell and a drawn star, the footer), portraits as data URIs (`portrait`, initials without one), the PNG by resvg-wasm with the bundled fonts (`toPng`), its alt text (`altText`) |
| `discord/src/svg.ts` | What the card is drawn with: escaping (`esc`), text the fonts can draw (`drawable`, `hasGlyphs`), measuring from `src/metrics.json` (`measure`, `clip`, `fit`: shrink, wrap, clip), the star, the palette, Tsum colours lifted to 3:1 (`visible`, `contrast`) |
| `discord/src/metrics.json`, `discord/tools/metrics.mjs` | The fonts' glyph advances, and the script that reads them from the TTFs' cmap and hmtx (run after changing a font) |
| `discord/fonts/` | Figtree regular and bold (TTF, bundled as bytes by `wrangler.jsonc`'s rule) and their licence (`OFL.txt`) |
| `discord/src/modules.d.ts` | Types for the bundled `.ttf` and `.wasm` modules |
| `discord/tools/register.mjs` | Registers the commands with Discord, by hand, with the bot token from the environment: `--guild ID` (one test server) or `--global`, `--clear` to empty either |
| `discord/wrangler.jsonc` | Zone route `tsumstats.page/discord/*`, the `GLOBAL` service binding to `tsum-global`, the `PER_PLAYER` rate limit, the fonts' bundling rule, the app id and public key (public), the local port |

Tests (vitest in workerd; `GLOBAL` stubbed): `discord/test/autocomplete.test.ts` (matching, order, Discord's limits over the whole catalog), `discord/test/index.test.ts` (the real key in `wrangler.jsonc`; requests signed with a key pair the test makes: bad and missing signatures, bodies changed after signing, the byte limit, routing, each interaction type, a command deferred then edited once through the webhook; the commands against Discord's limits), `discord/test/compare.test.ts` (options, the filter against the link as the Stats page reads it, slimming gives the unslimmed figures, comparisons and their rules over `discord/test/fixtures/global/`: seven real days cut down to three Tsums, the part budget, the deadline), `discord/test/card.test.ts` (measuring and fitting, every catalog name drawable and fitted in the narrowest column, colour contrast, escaping, the PNG drawn by resvg inside workerd, portraits).

## Commands

| Command | What |
|:--|:--|
| `cd ui && npm ci && npm run build` | The page into `web/`. Needed before `go vet`, `go test` or `go build` on a fresh clone |
| `go test ./...` | Every Go test, including `TestSnapshotParity` (needs node) and `TestGlobalParity` (needs `npm ci` in `global/`; both skip without) |
| `go test ./internal/stats -run TestGlobalParity -count=1 -v` | Forwarder → Worker → global engine, end to end, against `Summarize` |
| `go run . serve --dir /tmp/tsum-stats-data` | Run it by hand (`--import-dir`, `--global-url` and the rest: `docs/USING.md` § Options) |
| `cd ui && npm run dev` / `npm run check` | Hot reload on :5173 proxying `/api` to :8090 / svelte-check |
| `cd ui && npm run build:global` / `npm run test:global` | The global page into `global/site/` / the global engine's tests |
| `cd ui && npm run test:fix` | The skill level correction's rules (`ui/tests/skill-fix.test.mjs`) |
| `cd global && npm ci && npm test` / `npm run typecheck` | The Worker's tests in workerd / tsc |
| `cd global && npm run dev` | The Worker locally on 127.0.0.1:8788 (`global/README.md` § Running it locally) |
| `cd discord && npm ci && npm test` / `npm run typecheck` / `npm run dev` | The Discord app's tests in workerd / tsc / locally on 127.0.0.1:8790 |
| `cd discord && npm run register -- --guild ID` / `--global` [`--clear`] | Send the slash commands to Discord, bot token in `DISCORD_BOT_TOKEN` (`discord/README.md`) |
| `tools/build.sh [--publish]` | Builds the page, vets and tests, five binaries, archives and the pin into `build/<version>/`, copies the pin to `tsum-stats.txt`; `--publish` makes the GitHub release |
| `node tools/codemap-check.js` | Checks this file against the tree |
| `tools/ff7-fx/` | Makes the FF7 themes' effect art in `ui/public/themes/ff7/fx`: `sprites.py` cuts the Tsums' skill effects from `../gameres_jp` (ImageMagick), `petals.py`, `lily.py` and `vine.py` draw the animated SVGs. Rerun after changing one; the output is deterministic |
| `tools/sheet-sync.gs` | Not run here: a Google Apps Script pasted into the group's "Tsum Stats Recording" sheet. Weekly, it adds up the global site's part files (CONTRACT.md §4) per Tsum and skill level and fills or raises the sheet's Rounds recorded; setup steps in its header. A change to the part format must keep `cells.tsum`, `skill`, `rounds`, `day` or update this script |
| Releases | The GAP Devkit (`../tools/devkit`), cards **Tsum Tsum Stats** and **Tsum Tsum global stats**: read `../tools/DEPLOYMENTS.md` first. `tools/build.sh --publish` and `global/deploy.sh` only without the Devkit |

## Where a name lives

| Name | Defined in |
|:--|:--|
| Commands `serve`, `snapshot`, `web export`, `update`; `siteURL`, `version`, every flag | `main.go`; `updateURL`, `selfUpdate` in `update.go`; `dataDir` in `launch.go` |
| `Config`, `StarterHook`, `Register`, the `/api/stats` routes, `TopicDevices` / `TopicRounds` / `TopicImports` | `internal/stats/server.go`; `TopicPublish` in `publish.go`, `TopicGlobal` in `global.go`; the page side `ui/src/lib/realtime.js`, `App.svelte` |
| `Round`, `OwnedTsum`, `roundColumns`; the `ts_*` tables | `internal/stats/store.go`; `internal/stats/schema.go` |
| `Filter`, `ParseFilter`, `RoundsPage`; `Summary`, `Summarize`, `itemBits`; `TsumDetail`, `ComboStat`, `DescribeTsum` | `internal/stats/queries.go`; `summary.go`; `tsum.go` |
| `Events`, `Device`, `LiveRound`; `Importer`; `Puller`, `FindADB`, `InstallADB` | `internal/stats/events.go`; `importer.go`; `stats/adb.go`, `adb_install.go` |
| `ExportSnapshot`, `SnapshotFormat`; `Publisher`, `GitHub`; `Contributor`, `GlobalRecord`, `RoundBatch`, `DefaultGlobalURL` | `internal/stats/snapshot.go`; `publish.go`, `github.go`; `global.go` |
| `SiteFS`, `Overlay`, `Manifest`, `ExportSite`, `Themes`, `themeOrder` | `internal/stats/site.go` |
| `Starter`, `Mount`; `Watcher`; `observe` / `decide` / `record`, `WatchLimits`; `Emulator`, `EmuInstance`, `mapSerial`; `Updater` | `internal/starter/starter.go`; `watch.go`; `watchpolicy.go`; `emulators.go`; `starter/update.go` |
| `api()`, `IMAGE_URL`; `isSnapshot`; `isGlobal` | `ui/src/lib/util.js` (`IMAGE_URL` in `format.js`); `snapshot/client.js`; `global/client.js` |
| `parseFilter`, `parseTime`, `sqlTime`, `itemCost`, `histBounds`, `bucketOf` (the global engine reuses them; the Worker imports `parseTime` and `sqlTime`) | `ui/src/lib/snapshot/engine.js` |
| `decodePart`, `cutCell` (an outlier range on a cell's bins), `THEMES` (the global site's theme list) | `ui/src/lib/global/engine.js` |
| `refile`, `runsOf`, `FIX`, `trustedVersion`; `Refile`, `SkillFixes`, `SkillFixVersion`, `Filter.AsRecorded` | `ui/src/lib/skillFix.js`; `internal/stats/skillfix.go`; `queries.go` |
| `Account`, `Stretch`, `DescribeAccounts`, `LinkAccount`, `loadAccounts`, `linker`; the `ts_account_links` table | `internal/stats/accounts.go`; `schema.go` |
| `aggregate`; `CELLS`; `CELL_COLUMNS`; `Run`; `limits`; `refileStep`, `decide`, `unitRuns`; `trustedSQL` | `global/src/ingest.ts`; `rollup.ts`; `parts.ts`; `run.ts`; `env.ts`; `refile.ts`; `records.ts` |

## Adding something -- what a change has to touch

| Adding | Touch, in this order | Then run |
|:--|:--|:--|
| a figure or field in an `/api/stats` answer | `internal/stats/summary.go` (or `queries.go`, `tsum.go`) → `ui/src/lib/snapshot/engine.js` → `ui/src/lib/global/engine.js`, or hide it on the global site; a sum the cells lack is a new cell column everywhere at once (`docs/INTERNALS.md` § The global site, "Changing a query") → the section that shows it → `docs/USING.md` if a player sees it | `go test ./internal/stats` (both parity tests), `npm run test:global` |
| a new `/api/stats` route | its handler in `registerRoutes`, `internal/stats/server.go` → a `case` in the snapshot engine's and the global engine's route switch (an empty answer where it has no meaning) → cases in `snapshot_test.go` and, when the global site answers it, `global_parity_test.go` | as above |
| a change to the **published global format** or the upload | `global/CONTRACT.md` first → the Worker (`global/src/`, a new file in `global/migrations/` for D1) → the global engine (`decodePart`) → `global/test/reference.ts` and the parity fixture → the forwarder (`internal/stats/global.go`) if the upload changed | `cd global && npm test`, `npm run test:global`, `TestGlobalParity` |
| a column the script's stats CSV gained | `csv.go` (`parseStatsCSV`) → `Round` and `roundColumns` in `store.go` → `schema.go` (and a migration for existing databases) → `snapshot.go` and the snapshot engine if the page reads it → `global/CONTRACT.md` §1.2 and `global/src/records.ts` if the global site keeps it | `go test ./...` |
| a change to the **skill level correction's rules** | `ui/src/lib/skillFix.js` (and `ui/tests/skill-fix.test.mjs`) → the same change in `internal/stats/skillfix.go`, with `SkillFixVersion` raised so stored rounds are corrected again → `docs/USING.md` § Skill level correction, `docs/INTERNALS.md` § The skill level correction | `npm run test:fix`, `go test ./internal/stats -run 'SkillFix\|Refile'` |
| a realtime topic | a `Topic*` constant and its sends in `internal/stats/` → its subscription in `App.svelte` → `docs/INTERNALS.md` § The server | `TestPageSubscribesToEveryTopic` |
| a new Tsum | `ui/public/data/catalog.json`, regenerated by `stats-catalog.js` (External trees) → commit, push, deploy the Worker (the Devkit card) → `POST /api/v1/admin/rebuild` to bring its days in (`global/README.md`) | `npm test` in `global/` |
| a built-in theme | `ui/public/themes/<name>.css` with an `@name` line → `themeOrder` in `internal/stats/site.go` → `THEMES` in `ui/src/lib/global/engine.js` → `docs/USING.md` § Themes | `go test ./internal/stats` |
| a Worker tunable | `wrangler.jsonc` `vars` (deployed, Paid) → its fallback in `global/src/env.ts` and `test/tunables.json` (Free) → `global/README.md` § Tunables, and `global/CONTRACT.md` §2.6 when it is a budget | `npm test`, `npm run typecheck` |
| a starter action or route | `internal/starter/actions.go` (or a route in `starter.go`) → `internal/starter/site/app.js` → `docs/USING.md` § The service starter | `go test ./internal/starter` |
| a new source file, test, document or tool | a row or mention here | `node tools/codemap-check.js` |
| a **release** | `VERSION` (commit "Bump to x.y") → `tools/build.sh --publish` → commit the rewritten `tsum-stats.txt` ("Pin for x.y"). The Devkit's **Tsum Tsum Stats** card does the build and release; deploy the global Worker first when the release changes what the forwarder sends | `go test ./...` (the build runs it) |

## External trees

<!-- map:external -->

Paths here are in other checkouts beside this one, under `~/Projects/GAP/`.

| Tree | Path | Relationship |
|:--|:--|:--|
| **tsum-tsum-script** | `../tsum-tsum-script` | Writes what this imports: `app.gap.Tsum/src/roundStats.ts` (the stats CSV, the round's UUIDv7 id), `tsumList.ts` (`tsum_list_*.csv`), the live events (`EVENTS.md` there). `roundShare.ts` is the `gap.round-stats/1` upload format the forwarder and Worker reuse (`global/CONTRACT.md` §1), and posts it straight to the Worker with no key at first (§2.2.1). `starter/build-starter.sh` copies `tsum-stats.txt` into the starter bundle (`MIN_STATS` is the oldest version it accepts); its `starter/device/gap-service.sh` is what `internal/starter` drives |
| **general-automation-app** | `../general-automation-app` | GAP, the host app: dials the events listener, keeps the device files the importer pulls. Its `tools/stats-catalog.js` regenerates `ui/public/data/catalog.json` from the script's `tsums.dat` and `../tools/tsum_box_counts.json` |
| **tsum-tsum-website** | `../tsum-tsum-website` | The public site: its felt design (`src/css/felt.css`, mirrored by the starter page) and the links to the global site (`global/WEBSITE-LINKS.md`) |
| **tools** (GAP Devkit) | `../tools` | `DEPLOYMENTS.md` § Tsum Tsum Stats and § Tsum Tsum global stats: the cards that release the binaries (`deploy/components.mjs`, `tsum-stats`) and deploy the Worker (`deploy/tsumglobal.mjs`), on the personal Cloudflare account only. The Devkit itself is `devkit/` |
| **tsum-tsum-catalogue** | GitHub Pages | The script catalogue the starter offers as a source (`sourceURL`, `internal/starter/device.go`) |

## Keeping this file true

`node tools/codemap-check.js` checks that every path named here exists (build
output such as `web/` and `global/site/` excepted), and that every Go file,
`ui/src` and `ui/tests` file, `global/src` and `global/test` file, starter page
file, document under `docs/` and `global/`, and tool is mentioned. A basename
shared by two of them (`engine.js`, `adb.go`, `update.go`) has to carry its
folder. A section that talks in another tree's paths marks itself
`<!-- map:external -->` and is skipped until the next heading.

A row here is a clause, not a paragraph: the reasoning belongs in the file's
header comment or the document the row points at.
