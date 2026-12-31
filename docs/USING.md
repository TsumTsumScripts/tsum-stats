# Using Tsum Tsum Stats

**A local website for your own Tsum Tsum data: every round played, and which
Tsums you own.** One program, `tsum-stats`, serves it on
<http://127.0.0.1:8090>. Download the binary and run it; nothing is sent
anywhere unless you publish a snapshot or join the global stats yourself.

This is the manual. For how the program is built and how to change it, see
[INTERNALS.md](INTERNALS.md).

- **Stats.** Coin efficiency first, then charts and two tables, all filterable.
  See [The Stats page](#the-stats-page).
- **Tsums.** Every Tsum together with few filters (the best earners, the most
  played, usage per month, where the coins come from), or everything about one.
  See [The Tsum page](#the-tsum-page).
- **Catalog.** Every Tsum, what your latest Tsum List export says about it, and
  what it costs to max. See [The catalog](#the-catalog).
- **Help.** How to get data in: the address to paste into the app's Script
  events, Record round stats, **Import from devices**, and the Tsum List chore.
- **Contribute.** Optional: add your rounds to the global stats, figures
  pooled from many players' rounds. See
  [Contributing to the global stats](#contributing-to-the-global-stats).

## Running it

`tsum-stats` with no command (a double-click) does four things:

1. Checks for a newer version and, when there is one, downloads it, verifies
   its sha256, replaces itself and restarts. Skipped when offline, when the
   build has no update address, or with `TSUM_STATS_NO_UPDATE=1`.
   `tsum-stats update` does it on demand.
2. Serves the site on `127.0.0.1:8090`.
3. Keeps its database in your user config folder
   (`<UserConfigDir>/TsumTsumStats/data`; `--dir` overrides).
4. Opens the site in your default browser.

Stop it with Ctrl+C in its window. Starting it again while it runs just opens
the page.

While it runs it looks for a newer version every hour. One that is out is
downloaded and checked at once, and the program restarts onto it at the first
moment that cuts nothing short (see [Updating while it runs](#updating-while-it-runs));
the open page reloads by itself. `TSUM_STATS_NO_UPDATE=1` turns this off too.

It needs no adb and no device of its own: **Import from devices** finds adb
itself (`--adb` points it at one). When none is on the PC, the program
downloads Google's platform-tools for your system in the background on start,
and Import from devices works once that finishes.

Databases made by 0.6 and earlier are migrated on first start.

### Options

| Flag | Default |
|:--|:--|
| `--dir DIR` | the data folder, under your user config folder |
| `--http` | `127.0.0.1:8090` |
| `--events-addr` | `0.0.0.0:21025`: devices on this computer and on the network. `127.0.0.1:21025` keeps it to this computer; `""` turns the live listener off |
| `--events-token` | none. Refuses any device whose `hello` does not carry it. Events are plain text, so **set one on a network you do not trust** |
| `--events-connect HOST:PORT` | none. Repeatable |
| `--import-dir DIR` | none. Repeatable |
| `--scan-interval` | `10s` |
| `--device-import-interval` | `30m`: how often round stats and Tsum lists are imported again from connected devices you have imported from before. `0` turns it off |
| `--web-dir DIR` | none. Files here replace the built-in site's — see [Changing the site](#changing-the-site) |
| `--companion-url URL` | `https://companion.gapapp.app`: GAP Companion's server, for keeping a private copy of your stats in your Companion account once you link this computer. A link belongs to one server, so a test server takes another `--dir`. `""` turns it off — see [Publishing to GAP Companion](#publishing-to-gap-companion) |
| `--global-url URL` | `https://tsumstats.page`: the global stats site that contributing sends rounds to, and only once you join. A data folder contributes to one site, so a test site takes another `--dir`. `""` turns contributing off — see [Contributing to the global stats](#contributing-to-the-global-stats) |
| `--adb PATH` | adb on `PATH`, else the Android SDK's, else Google's platform-tools |
| `--device-storage DIR` | `/sdcard/Download/GeneralAutomationPlatform` |
| `--starter DIR` | none. Also serves the service starter for that starter bundle at `/starter/` — see [The service starter](#the-service-starter) |
| `--open` | off. Opens the site in the browser once it is up |

### The service starter

The Tsum Tsum script's starter bundle runs this program with `--starter
<bundle>` (its `Start-Linux.sh` and `Start-Windows.cmd` download it). The
starter page is then at <http://127.0.0.1:8090/starter/> and this site at `/`,
each linking to the other. The starter uses the bundle's adb for Import from
devices too, and imports what it copies into the bundle's `collected/` folder.
Without `--starter` nothing changes. The page's **Stop** button ends the
program (exit 0), which also ends the launcher and closes its window.

On Windows, the page's **Start with Windows** card puts `Tsum Tsum
Starter.cmd` in the user's Startup folder, which runs the bundle's
`Start-Windows.cmd` minimized at sign-in with `GAP_STARTER_NO_BROWSER=1` (no
browser tab). **Turn off** deletes it. The bundle's `-Autostart on|off` writes
the same file.

On a Mac the card is **Start at login**. It writes a LaunchAgent,
`~/Library/LaunchAgents/app.gap.tsum-starter.plist`, that runs the bundle's
`Start-Linux.sh` in the background at the next login; its output goes to the
bundle's `autostart.log`. **Turn off** deletes the file and leaves a running
starter alone.

The starter keeps this program and its own scripts current by itself. Each
launch runs `tsum-stats update` first, and while it runs it looks for newer
versions every hour and puts them in with no button pressed:

- **tsum-stats**: the new version is downloaded, its sha256 checked and put in
  place at once; the running copy carries on until the restart. The restart
  exits with `TSUM_STATS_RESTART_CODE`, and the launcher starts the new version.
- **The starter's scripts**: the bundle's `starter-version.txt` (`version=`,
  `update_url=`) names a `starter.txt`, whose scripts `.tar.gz` is downloaded,
  checked against its sha256 and unpacked into the bundle's `.update/` folder
  ahead of time. At the restart its files are moved into the bundle (never
  `adb/`, `apk/`, `collected/`, `server/`, `channel.txt`, `last-device.txt`,
  `watch.json`, `watch.log`, `watch.1.log` or `Start-Windows.cmd`), and the
  program exits with `GAP_STARTER_RELOAD_CODE`; the launcher starts itself
  again. They wait for the restart because the running program pushes them to
  devices.

The restart waits for a moment that cuts nothing short (below); the Updates
section says what it is waiting for. Its **Update** buttons do the same at
once, an installed tsum-stats that is waiting has **Restart now**, and **Check
for updates** looks now rather than within the hour. The page
reloads once the new process answers. Without those variables (a hand-started
`serve --starter`) a new tsum-stats is put in place and used from the next
start, and the scripts wait for the button. A bundle with no `update_url`, or
the source tree (it still has `build-starter.sh`), does not update its scripts.
`TSUM_STATS_NO_UPDATE=1` turns off the launch update and the hourly one; the
buttons still work.

#### Updating while it runs

With or without the starter, the restart onto an update waits until all of
these hold, looking again every second:

- no page is waiting on something it asked for (an import, an action, an
  export, a **Follow live** log left running), and nothing was asked for in the
  last minute;
- no publish to GitHub Pages is running;
- watch mode is not checking or acting on a device;
- no device sending events is more than 30 seconds into a round, or counting
  its score. A device does not hold events back while it dials in again, so a
  round ending during the restart would reach Stats only when its CSV is
  imported. A round lasts over a minute after `round.start`, so one under 30
  seconds old cannot end before the program is back and the device has dialled
  in again. A paused device sends nothing until it resumes, so it never holds
  the restart back. A device first heard from with its script running counts
  as mid-round until a round event says otherwise, for up to five minutes.

Everything that needs the network is done before that moment. Then requests
that would change something are refused ("restarting on a new version") and
watch mode starts nothing, for the second or two the restart takes. The
program hangs up on the devices, so they dial the new one, and the open pages
reload (after a dialog is closed or a field loses focus, if one is in use).

Many devices playing round after round line up like that less often: with
eight or more it can take hours. The new tsum-stats is already on disk by then
and is used from the next start anyway; **Restart now** puts it in use at once.
Without the starter, tsum-stats restarts itself in place (macOS and Linux) or
starts the new version from the old one (Windows).

#### Watch mode

The device panel's **Keep GAP running (watch mode)** card turns it on per
device (off by default). While this program runs it checks each watched
device every 15 s through the device script's `watch` verb and, in this order:

1. takes GAP's request to restart the device (GAP writes it when it wants a
   restart and a watcher is present, and waits 60 s for it to be taken), then
   restarts the emulator from this computer, or runs `adb reboot` when it
   cannot or the emulator restart fails. A request older than
   `requestMaxAgeSec` (50 s) is left to GAP, which then restarts by itself, and
   one that cannot be deleted is never acted on, so the device is not
   restarted twice;
2. starts GAP once Android is up and GAP is not running (not on a rooted
   device, whose app does it, and not after **Stop** until the next boot,
   which this program remembers across its own restarts);
3. restarts GAP (`start --force`) when its alive stamp is over 3 minutes old;
4. when adb loses the device for 90 s: `adb connect`, then `adb reboot`, then
   the emulator restarted from this computer. A device that answers but whose
   reply cannot be used (the device script could not be copied, say) is only
   reported, never restarted;
5. when Android is still starting after `bootStuckSec` (5 minutes): the
   emulator restarted, else `adb reboot`, at most once an hour.

Emulators it can restart: MuMu Player 12 (`MuMuManager.exe`), LDPlayer 9
(`ldconsole.exe`) and BlueStacks 5 on Windows, BlueStacks Air on a Mac. The
device is matched to an instance by its adb port, and an instance is never
restarted when two share the port. MuMu's second ports (5555, 5557, 7555, also
listed as `emulator-5554`) follow no fixed order, so they are matched by boot
id: the instance whose own port (16384 + 32i) shows the same one, checked again
just before a restart. Emulators on another computer (and USB
phones) get adb actions only. If a tool is not found, point
`GAP_MUMU_MANAGER`, `GAP_LDCONSOLE`, `GAP_BLUESTACKS_CONF`,
`GAP_BLUESTACKS_PLAYER` or `GAP_BLUESTACKS_APP` at it.

Settings are in the bundle's `watch.json` (written with the defaults on first
start, re-read when it changes; a broken file is left alone and the page says
so). Its `limits` bound every action: starts per hour, restarts of a frozen GAP
per hour, at most 3 emulator restarts in 6 hours at least 10 minutes apart
(doubled after each failure), giving up after 3 that did not bring the device
back until **Restart emulator now**. Each key is explained in the file's
`help`. What it did goes to `watch.log` (rotated to `watch.1.log` at 1 MB). The card also has confirmed **Restart emulator now** and
**Restart Android** buttons. Watch mode stops when this program does.

#### Restart help (MuMu and BlueStacks Air, on by default)

Without watch mode, a running MuMu Player 12 or BlueStacks Air instance with GAP installed still
gets restart help while this program runs: the companion's **Restart** works on
it. Every 15 s it stamps the instance (through its own port, 16384 + 32i on MuMu, 5555 for the first BlueStacks) so GAP
knows a restart can be served, takes GAP's restart request and restarts the
instance (with `MuMuManager.exe`, or by closing and reopening that BlueStacks
player), and starts GAP once the instance is back. That
is all: it never starts GAP after an ordinary boot, never restarts a frozen GAP,
never recovers a lost or stuck device, never runs `adb reboot` and never opens
an instance that is not running. Watch mode does those, per device.

The card shows **Restart help (automatic)** with its status, and **Turn off
restart help** for that emulator (kept in `watch.json` as `"on": false`, for its
emulator instance too, so it stays off whichever serial it shows up as); **Use
restart help again** removes that. The watch mode switch only turns watch mode
on and off: off brings restart help back. `"restartHelp": "off"` in `watch.json` turns
it off everywhere, and a `watch.json` that does not parse leaves it off. Only
one starter on a computer runs it (a lease in the user's config folder,
`gap-starter/restart-help.lease`); another says which one does. Each device's
state (Stop, restart counts) is kept in `watch-state.json` beside it.

A Mac has to be awake and logged in for this. When another program also listens
on BlueStacks' adb port (an Android Studio emulator can take 5555), BlueStacks is
not restarted from here until that one is closed.

To find them it runs `MuMuManager.exe info` (on a Mac it reads `bluestacks.conf`
and the running programs) once a minute and, while such an
instance runs, `adb connect 127.0.0.1:<own port>` for each running instance and
reads the boot id of every device on this computer (so an entry on `5555` counts
for the instance it is), and whether GAP is installed (an instance without GAP
is asked again after 10 minutes). So `adb devices` lists those own ports while
this program runs. On a computer without a running one, restart help runs no adb (the
[automatic import](#getting-your-data-in) does, once you have imported from a device).
The page's switches take effect at once; a hand edit to `watch.json` within a
minute.

## Getting your data in

| Source | How |
|:--|:--|
| Live rounds | A device dials port `21025` (`--events-addr`): an emulator on the same PC as `10.0.2.2:21025`, a phone or another PC at this computer's network address, such as `192.168.1.50:21025`. Each finished round becomes a row. `--events-connect` dials a device's own listener through `adb forward` instead |
| `stats_*.csv` | Found under your `--import-dir` folders, and under `~/Documents/MuMuSharedFolder` when it exists. Rescanned every few seconds, skipping files that have not changed |
| `tsum_list_*.csv` | Found the same way. The script rewrites the file after every page, so a re-import replaces the list; the newest export per device and build is the one shown |
| Dropped or picked files | Drag them onto the page, or use the file picker |
| Help › Import from devices | Lists the devices adb can see, pulls both kinds of CSV from each, and imports them |
| Automatic import from devices | The same import, by itself, from each connected device you have imported from once with the button or the starter: a minute after the program starts and then every 30 minutes (`--device-import-interval`). Only files that changed since the last copy are copied |

**A live round and its CSV row are one row**, matched on the round's id, so
recording live and importing the CSV later does not double-count. The import
fills in any figure the live event did not carry.

**Builds.** INTL or JP is on every round and in the Tsum List export. For
exports older than that column, the build is guessed from the Tsum names.

**Device names** come from the export's `device` column, the same name the
live events carry, so a list and its rounds are filed together. An export
without one is filed under the folder it was found in, else *Unknown device*.
After a device is updated and exports again it appears under its real name;
the old entry stays until its lists are deleted.

**Renaming a device** in the app's settings shows here within about 15
seconds while it is connected. Its rounds and lists from then on are filed
under the new name; the ones already here keep the old one.

## The Stats page

**Expected coins an hour leads.** It is what an hour of play earns you with
the luck taken out: each round's base coins, times 1.407 when it used +Coin
(the coin bonus at its average, 40.7 % of base coins over the global site's
515,868 +Coin rounds, jackpots included; the commonly cited odds give 41 %), less what its items cost, over the
rounds' play time (`Expected` and `ExpectedBonus` in `summary.go`). The
multiplier a round happened to draw does not move it, so it is four or five
times steadier than final coins, and it is the same figure whatever the
primary stat. It is the first tile, the Tsums table's *Expected/h* column and
default sort, the first measure of the efficiency, items, chain and Head to
head charts, and what the Tsum page ranks by. Rounds whose items were never
recorded have none.

**How sure a figure is.** Expected coins carry a **±**: one standard error,
how far the figure could be from the Tsum's true one by the luck of which
rounds were played (`expErr` in `ui/src/lib/expected.js`, from the rounds'
sum of squares; it errs on the safe side for the rate). A change is coloured
up or down, and a row marked best, only when the gap is more than two
standard errors of the difference: more than luck explains, about 95 % sure.
A row not yet known within ± 5 % says *uncertain*. Medals have no such error
yet, so in Medals mode a change past half a percent is coloured and a row
needs 20 rounds, as before.

**One long round.** Expected coins an hour is all the coins over all the
time, so one hours-long round can own it (rounds are never capped or cut for
their length). The Tsums table's **Typical/h** is the median round's own pace
(`expRateMedian`, with `expRateQ1` and `expRateQ3`), and a Tsum is flagged
*one long round* when its longest round holds over 10 % of its play time and
over five average rounds' share (`expTopShare`). The global site has the
flag (from each cell's longest round) but not *Typical/h*, which needs each
round's pace.

**Expected/h, between rounds included.** Expected coins an hour counts play
time only. Between two rounds the script also spends time on the results
screen, collecting coins, picking items and loading, and that time earns
nothing. The second tile, and the Tsums table's *Expected/h incl. between
rounds*, add it back: an hour of the script running, not only of play. A
round's time between rounds is the gap from the previous round's end on the
same device to its own start, when that gap is 5 minutes or less
(`BreakSeconds` in `summary.go`); a longer gap is a break (the script
stopped, the emulator was off, the game was down) and counts for nothing. The
device is the one in the round's id, so rounds sent without a device name
count too. Only the gap is judged, never a round's own length. On the global
site it is an estimate (≈): the Worker works out each round's gap when it is
sent, against the round before it on its device, and the page takes the
average gap of the rounds that have one for every round (rounds sent before
it, a device's first and any sent out of order have none).

Medals get the same. In Medals mode the tiles lead with **medals an hour of
play** (per second in its note), then **Medals/h, between rounds included**,
whose note says how much the time between rounds adds to play time; the
Tsums table has the same column. With coins primary, the *Medals per hour*
tile's note gives the between-rounds figure, and the table has it as a
hidden column. The summary carries it for any primary stat as `rateSeconds`
(the rate's play time) and `rateBetweenSeconds` (the time between rounds of
the same rounds): the rate times `rateSeconds / (rateSeconds +
rateBetweenSeconds)`.

**Script versions** (local site and snapshots) checks the script itself.
By script version, or by device: the share of rounds with a figure the
script could not read (left out of every other figure; red over 2 %, the
figures it missed in the tooltip). And each version against the latest
earlier one, in expected coins an hour, compared only on the Tsums, skill
levels and item sets both played, weighted by the smaller side (the latest
earlier version sharing 20 such rounds or more): *Slower* or
*Faster* when the change is more than two standard errors, else *within
luck*. A version that costs coins shows here before it shows anywhere else.
It reads `/api/stats/health` (`health.go`).

**The tiles.** Beside expected coins of play and between rounds included: the primary stat per second (medals an hour, in Medals), the
average and median, the **typical round** (the middle half of rounds, Q1 to
Q3, with the best round as a note: the extremes are misreads and jackpots),
**consistency** (half the rounds land within ± this of the median), the
totals, and the rounds, with how many an unread figure left out
(`incompleteRounds`).

**Coin efficiency is coins per second of play:** total coins over total
round time, counting only rounds that have both. The rail's **Primary stat**
switch picks what every figure and chart count:
**Base coins** (before the coin bonus, the default), **Final coins**
(`coins=final` in the link and the `/api/stats/summary` and `/api/stats/rounds`
queries) or **Medals** (`coins=medals`), which also keeps only medal Tsums'
rounds with medals read, and relabels the page. A round that earned no medals
counts as 0, so medals an hour is what the Tsum pays over all its play, not
over its lucky rounds; the Rounds tile says what share earned any. Coins per
hour is the same
rate × 3600. The spread figures (quartiles, median, 90th percentile) are
nearest-rank values, so each is a real round's coins.

**A number too long for its tile** (or the Catalog's *Cost to max* tile) shows
in short, 1.3B or 12M; point at it for the full figure. A copied image does the
same for its own, narrower tiles.

**Less item costs** under the switch (`net=1`) subtracts what each round's
boost items cost from its coins, base or final, in every figure, chart, the
coin range and the Rounds table's rate and *Net coins* column: +Score, +Coin
and +Exp 500, +Time 1,000, +Combo 1,200, +Bubble 1,500 and 5>4 1,800
(`itemBits` in `summary.go`). A round recorded before items were has no net
coins, so it drops out of the coin figures like an unread one. Medals mode
hides the box and ignores it.

**Incomplete rounds are left out** of every figure and both tables: a round
with no Tsum, or no score, base coins, final coins or time. Medals count too,
but only for a medal Tsum: one that has earned medals in any round
(`medalTsumsSQL` in `queries.go`; a snapshot lists them as the manifest's
`medalTsums`). The script writes 0 for a round without medals, so a blank is
an unread figure, but older rows left it blank for Tsums that never earn any.
The **Include incomplete rounds** box under *Advanced* (`incomplete=1`) keeps them.

**Outliers.** The Outliers ranges under *Advanced* set a lowest and highest score
(`minScore`/`maxScore`), coins (`minCoins`/`maxCoins`) and medals
(`minMedals`/`maxMedals`); rounds outside a set bound are left out. The coin
range is base or final coins even in Medals mode, and the medal range only
judges medal Tsums' rounds, so it does not drop other Tsums' 0-medal rounds.

**Skill level.** One level, as on the Tsum page. *Highest*, the default,
shows each Tsum at its own highest level with 50 rounds (below); a level
(1 to 10, as the global site reads them; `skill` in the link) keeps only the
rounds played at it, so Tsums, items and chain pairs compare at one level;
*Not recorded* (`-1`) is the rounds that recorded none, offered only on
your own site when there are such rounds. A link from before,
when several levels could be ticked (`skill=4,6`), opens at the highest one
listed. Opening the Tsum page carries the level across.

**Skill type.** The Skill type list, under *Script settings* (`skillType` in the link, a comma
list) keeps the rounds the script played with the skill types ticked: the
script's way of playing the skill, such as `burst` or a Tsum's own
(`beastda`). *Not recorded* (`-`) is the rounds that came without one. It
shows when the rounds have more than one.

**Chains per scan, max chain length, bubble strategy.** Three of the script's
settings have lists of their own under *Script settings*, the same way (`scan`, `chain`
and `bubble` in the link): how many chains the script takes from one look at
the board (*Chains per board scan*), the longest chain it draws (*Maximum
Chain Number*) and how it spends bubbles (*One Bubble Mid Chain*, *All
Bubbles Mid Chain* and so on). *Not recorded* (`-`) is the rounds without
the setting, or with a value that is not a whole number up to 999 (a strategy:
not a plain name). Each shows when the rounds have more than one value.

**Min rounds per Tsum.** The box under *Advanced* (`minRounds` in the link) leaves
Tsums with fewer rounds in the filter out of the Tsum table and the efficiency
chart, so a Tsum played a handful of times does not top the rankings. It is
50 unless set (`MIN_ROUNDS` in `ui/src/lib/util.js`); `0` shows every Tsum. It
is the page's alone: every total, share and other chart still counts their
rounds. The Tsum page ranks among the Tsums with 50 rounds or more too.

**Each Tsum at its highest skill level.** By default the Tsum table, the
efficiency chart and Head to head show each Tsum's figures at its highest
skill level with 50 rounds or more in the filter, not every level averaged
together, so a Tsum is ranked as it plays now and its rounds from before a
level-up do not drag it down. The table's *Skill* column says which level a
row is of, the efficiency chart and Head to head name it (*Mickey · skill 7*),
and a Tsum with no level at 50 rounds shows every level together (*All
levels*). The table's *Skill level* switch, *Highest with 50+* or *All
levels*, is kept per browser; with a level picked in the filters, every Tsum
is shown at that level instead. The KPI tiles, the shares, *Min rounds per
Tsum* (a Tsum's rounds over every level) and the per-day (Head to head's
too), items, chains and spread charts still count every round. The summary carries
the per-level rows as `tsumLevels` (and `medals.tsumLevels`), beside `tsums`,
when asked with `tsumLevels=1`;
`ui/src/lib/topLevel.js` picks the level.

With coins as the primary stat, the summary also carries `medals`: the same
totals and per-Tsum figures for medals, over the same medal Tsums' rounds,
0s included, with `earnedRounds` the rounds that earned any. They
fill the medal KPI tiles and the Tsum table's medal columns, which drop out in
Medals mode because the coin columns already show medals.

**The time range** opens on the last 7 days. *Time range* has 7 days, 30
days, 90 days, All and *Custom…*; Custom opens a *Last N days* box for any
number of days up to 3650 (1 is today alone; typing takes a moment to apply,
or press Enter) and the From and To dates. Editing From or To turns it into
fixed dates. `days` in the link is that
number (a rolling window that ends today), `all`, or absent when fixed From/To
dates are set. A link with dates but no `days` keeps its dates; one whose
`days` is not a number of days opens on the last 7.

**Picking Tsums.** `tsum` in the link is a comma list. Clicking a Tsum in a
chart or table focuses on it. Ctrl, ⌘ or Shift with the click adds it to the
selection instead. The rail's Tsums box adds each Tsum it matches. While any
Tsum is picked, a sticky bar over the charts shows which ones, with three ways
out:
- **✕ All Tsums**, or Esc;
- **← Back**, which restores the previous selection. Each change of Tsums is a
  browser history entry, so the browser's Back does the same;
- × on a Tsum, which takes it out of a comparison.

**Head to head** appears once two or more Tsums are picked:
- A scorecard puts each figure in a row and each Tsum in a column, one row per
  idea. Three rows are scored, a bar under each scaled to the row's largest
  and a ★ on the best: expected coins an hour (only when the gap is more than
  luck explains), consistency (lower wins) and medals an hour. The header
  counts each Tsum's wins of those. In Medals mode medals an hour takes the
  place of medals per second.
- A line per Tsum per day shows expected coins an hour, the primary stat per
  second, medals an hour (with coins as the primary stat, once a medal Tsum is
  among those compared), the average, the total or the number of rounds. In
  Medals mode the first two are medals an hour.

To compare Tsums from the Tsum table, tick them and press *Compare ticked*. The
summary's `dailyTsums` rows carry `avgCoins` and `coinsPerSec` for the chart;
`medals.dailyTsums` are the same for medals, over medal Tsums' rounds, a round
that earned none counting as 0.

Each chart and table panel's ⤢ button blows it up to fill the window; Esc
closes it. A table's pager sticks to the bottom of the window while the table is
on screen. Column choices (and the Tsum table's sort and page size) are kept per
browser in `localStorage` under `tsum-stats.tables`.

The copy button beside it (and in the bottom corner of the overview's first
tile) copies the panel to the clipboard as a picture, ready to paste into a chat. The
picture is a compact card: the panel's title and the view picked in it, its
chart drawn again at the card's width (the efficiency chart's top 10) or its
table's first 10 rows and 5 columns (always with the sorted one), then the
filters in a line (always the time range and primary stat), the rounds they
count, and the date. With one Tsum focused, the card shows its portrait and
name, as on the Tsum page; compared Tsums are named in the filter line. A
browser that cannot put pictures on the clipboard downloads it as a PNG.
Portraits come through the stats server (`/api/stats/art/{id}`, `art.go`), as
their site does not let pages read them; in a snapshot or on the global site
a card shows initials in their place until it does.

| Panel | Views |
|:--|:--|
| Head to head | Only with 2+ Tsums picked: a scorecard with expected coins, consistency and medals an hour scored, and a per-day line per Tsum |
| Coin efficiency by Tsum | Ranked bars (coins/s, average, median or best); Spread, a box plot of the 12 most played; Bubbles, average coins × coins/s sized by rounds |
| Coins per day | Stacked by Tsum (top 7 + Other); coins/s; average with the day's range |
| By items used | A bar per item set over every Tsum and skill level in the filter (expected coins an hour, coins/s, average or rounds); pick one Tsum, and see its page, to compare like with like |
| By chain settings | Chains per scan and max chain length taken as one pair, the way an item set is: *Every pair*, a bar per pair over every Tsum and skill level in the filter (expected coins an hour, coins/s, average or rounds); *Best per Tsum*, each Tsum's best pair at its highest skill level with 50 rounds, in expected coins an hour, of the pairs known within ± 5 %, against its most played pair there; *not clear yet* when the next pair is within luck. With Medals as the primary stat, both views measure medals an hour, and in *Best per Tsum* a pair needs 20 rounds to be the best |
| Coins per round | Histogram stacked by Tsum, with median, average and P90 lines |
| Coin bonus | The rounds played with the +Coin item (a round's multiplier is its final over base coins, snapped to the nearest of 1.1× to 51×). Above the chart: what the bonus adds over base coins and a round on average, against the 500 coins +Coin costs, the base coins from which it pays for itself, and how often 11× or more comes. *Multipliers*: a column per multiplier for the filter, with all time behind it (every complete round) and a rule at the commonly cited odds (none is cited for 4×), by share of rounds or of the coins added. *Over time*: the bonus per day, with and without 11× and over. *Waterfall*: base coins, a step per multiplier, final coins. *By Tsum*: each Tsum with 50+ rounds with +Coin as a bar of its multipliers under the odds and all time; the multiplier is luck, so they should match. Not on the global site, whose cells keep no multipliers |
| Tsums | Table: every statistic per Tsum; search, sort, choose columns, tick rows to compare |
| Rounds | Table: one page of rounds, sorted and paged by the server |

How it is put together:

- **Views** are remembered per browser (`localStorage`), not put in the
  link. The filters, the rounds sort and the page are in the link. The top
  bar's section buttons return to each section's last link.
- **Tables** use TanStack Table's framework-free core
  (`@tanstack/table-core` v8, MIT). The Tsums table sorts and pages in the
  page; the Rounds table hands both to the server.
- **Items used** come from the round's settings (`bonusCoin`, `bonus5to4`
  …). Rounds recorded before those settings existed show as *Unknown*.
- **Chain pairs** come from `maxChainsPerScan` and `maxChain` (the summary's
  `chains`). A part not recorded shows as `?`; a round with neither is *Not
  recorded*, which is drawn but never a Tsum's best pair. Rounds of several
  Tsums are pooled in *Every pair*, so pick one Tsum, or use *Best per Tsum*,
  to choose settings for it.
- **Outliers:** the box plot's scale stops past the highest P90 (the highest
  round is marked). The histogram's last bucket gathers every round from
  Q3 + 1.5 × IQR up (`cap` in the summary).
- **The filters** are in the order they are used: Tsums, time range, skill
  level, items used (devices on your own site), primary stat, game. The
  script's settings (skill type, chains per scan, max chain length, bubble
  strategy) fold under *Script settings*, and the rare ones (min rounds per
  Tsum, outliers, incomplete rounds) under *Advanced*; each fold says what
  is set in it while closed. Items and devices are toggles: the four most
  played item sets, the rest under *N more*.
- **Filters and navigation stay on screen.** At 1180 px and wider they are a
  sticky side column with a jump menu, the filters in force as chips at its
  top: a chip opens its filter, and one set away from its default has a × that
  puts the default back (the time range's goes back to 7 days); *Reset* puts
  every filter back but the primary stat. Narrower, the bar under the top bar
  is one line saying every filter in force (*all Tsums · last 7 days ·
  highest skill level · base coins*, what differs from the default marked),
  with *Reset* beside it and the jump menu under it. A **Filters** button at
  the bottom right, with the number set, opens the filters as a sheet from the
  bottom; it ends in *Show N rounds*, which closes it (so does a tap on the
  page above it, ✕, Esc or the phone's Back, and the filters set in it
  stay). On a phone the top bar is one row: EN/JP, the
  theme, Contribute and Website are in its **⋯** menu. The top bar is sticky
  everywhere but on a phone. Its device chip
  names the one device and what it is doing, or counts several (*2/3 online ·
  1 playing*); click it for each device's status, script and when an offline
  one was last seen. **Share a snapshot**, the theme and the service starter
  are in its **⋯** menu.

**Every Tsum has its own colour,** `color` in `ui/public/data/catalog.json`. Charts,
legends, tables and the Catalog's cards all use it.

With hundreds of Tsums some colours are close. So a colour never stands alone:
charts show the portrait where the mark has room, and a named legend or
tooltip everywhere else.

### Skill level correction

A round's skill level is the script's `skillLevel` setting. Since script
6.0a19 the script reads it from the Tsum List each round (*Auto Set Skill
Level*); before that it was typed in, started at 3, and stayed as it was
through a level-up, a preset or a change of Tsum. So old rounds are often
filed under a level the Tsum was not at, and every figure by skill level mixed
them in.

The site works out which rounds those most likely are and **counts them at the
level they were played at**. What was recorded is never changed: the round
keeps its recorded level, and the level it counts at is worked out again from
all of the Tsum's rounds whenever rounds arrive.

**Tsum Lists come first.** A Tsum List says what level each Tsum was at, and
a level never goes down. So on the account a list was read from, a list
reading level N means every earlier round of that Tsum was at N at most, and
every later round at N at least. A round recorded outside that counts at the
nearest level it could have been: recorded 6 with a later list reading 1
counts at 1; recorded 3 after a list read 4 counts at 4. A round recorded
inside it stands (the Tsum may have levelled up in between), and the coin
rules below can still judge it, but never past what the lists read.

For that the site has to know which **game account** rounds were played on,
and a list only names the device folder it came from. One emulator can hold
another account later, so the site groups lists by what they say: lists are
one account's when no Tsum's skill or level goes down from one to the next
and most Tsums are at the very same skill. Rounds are linked to an account
when their device name has lists of one account only, or when their game
(INTL or JP) has lists of one account only. Everything else is left unlinked
rather than guessed. **Data → Game accounts** shows the accounts and every
stretch of rounds (a game, a device name and a device, with its dates and
Tsums); for a stretch with no account, pick the account by its lists' device
names, or *Not known*. The answer is kept in its own table and applies at
once; the rounds themselves are not touched. Import a Tsum List now and then
(Help → Tsum list) and old rounds get more exact.

How the coin rules decide. They never judge one round, only a **run**: one device's
consecutive rounds of one Tsum under one recorded level. A run needs 20 rounds
with the same play items (5>4, +Time, +Bubble, +Combo; +Coin, +Exp and +Score
do not change base coins) before its coins are compared with anything. Medal
Tsums are compared on medals, the rest on base coins, by the run's median.
Two rules, and a run stays as recorded unless one of them is clear:

- **A level never goes down.** Where one device's recorded levels for a Tsum
  do go down, something was recorded wrong. The site looks for the fewest
  rounds to re-file that put the levels in order (a round with Auto Set Skill
  Level counts three times, a round at the default 3 half), and moves a run
  only when the alternative would cost at least twice as much **and** its
  coins are within 12 % of a run of the same device that kept the level it
  moves to. So 90 rounds at "3" between two long runs at 5, earning what the 5
  runs earn, count as 5. A run that earned half as much stays where it is,
  whatever it was.
- **The same coins as your own later trusted rounds.** A run from before
  6.0a19 moves **up** to the level of the same device's later run with Auto
  Set Skill Level when the two earn the same (within 12 %), and rounds with
  Auto Set Skill Level show those two levels at least 28 % apart for the Tsum.
  A real level-up shows as a step in the coins and stays; a Tsum whose level
  barely changes its coins moves nothing.

One device is never held to another's coins: devices and script versions
differ by more than a level's worth. Coins also cannot show a level that was
never played: 800 rounds recorded at 6 on a level 1 Tsum look like nothing but
themselves. Only a Tsum List settles those. A handful of rounds is never moved, nor a
run that used other items than everything around it.

Where you see it:

- **A note** under the Stats totals, and in the Tsum page's *By skill level*
  panel: "208 rounds counted at another skill level than recorded". *Which
  rounds* lists them per Tsum and pair of levels, with why each run moved: the
  Tsum List that says so ("the JP-Tsum Tsum List of Oct 6 read skill 1 after
  them"), or the coins and how close the match was.
- **⇄ N re-filed** beside a Tsum in the per-Tsum table, and **⇄ N recorded as
  skill 3** on a *By skill level* row that holds such rounds.
- The Rounds table's **Level** column: `3 → 5` is a round recorded as 3 and
  counted as 5.
- **Show as recorded**, on the note, turns the correction off for every figure
  on the site (the skill filter included) so the two can be compared; **Apply
  the correction** turns it back on. The choice is kept in your browser. As
  recorded, the note says how many rounds the correction would move.

A snapshot carries the levels its rounds count at. The global site corrects
every player's rounds the same way, a day behind (§ The global page).

## The Tsum page

**Tsums** in the top bar (`#/tsum?id=<tsum>`) is everything about one Tsum. Open
it from there, or with **Tsum page →** in the Stats focus bar, which carries the
range, primary stat, game and a single device across. Without a Tsum picked
(`#/tsum`) it is the list of Tsums, over its own time range and game (and
device, with more than one), a click each to its page:

- **Best coin earners:** the ten Tsums earning the most expected net coins an
  hour of play (base coins with +Coin's bonus at its average, less what the
  items cost), of those with 50 rounds or more in the range, each at its
  highest skill level with 50 rounds or more (said under its name), every
  level together where none has them.
- **Best medal earners:** the same for the medal Tsums, by medals an hour, a
  round that earned none counting as 0.
- **Most played:** by rounds in the range.
- **Tsum usage per month:** rounds a month stacked by Tsum (top 8 by rounds
  in the range + Other), or each Tsum's share of its month; every month the
  time range covers (All time, the default, for every one), the running month
  marked *so far*; by the day a round began (UTC on the global site).
- **Where the coins come from:** a donut by Tsum (top 8 + Other), or a
  sunburst of game › Tsum › items used; by base coins, rounds or time, or by
  the medal Tsums' medals (a donut only).

These are every Tsum together, so they take only the time range, game and
device; the Stats page has every filter.

On the global site a Tsum too few players sent rounds of over the range is
marked *few players*, as on Stats. On a Tsum's page, **← All Tsums** goes back
to the list, keeping the filters. It has its own time range
(7, 30 or 90 days, any number in its *Last N days* box, or all time, the
default: Stats opens on 7 days), the same primary stat and *Less
item costs* switches, and game (*All*, INTL, JP), skill type and device pickers when there is more
than one. Once the header has scrolled away, a line under the top bar names
the Tsum and the filters its figures are of; a tap on it goes back to the top.
Incomplete rounds are left out, as on Stats.

**Coin-bonus jackpots are left out in final coins.** The +Coin item adds a
bonus to a round's coins, one of a few multipliers: 1.1, 1.3, 1.5, 2, 2.5,
3, 4, 5 or 6 times, and rarely 11, 21 or 51 times. Those last three come
about once in 400 rounds and are luck, not the Tsum, yet one of them can move a few
hundred rounds' average by a tenth. So with final coins as the primary stat,
the page leaves out every round whose final coins are over 10 times its
base coins (`JackpotTimes` in `queries.go`), from every figure, the rank
among Tsums included, and says how many it left out. Some figures still
count them, since a jackpot is real coins: the highest coins tile, the items
charts and *Do the items pay?* (a jackpot is what +Coin pays out), the best rounds and the coins a
second that box times are worked out from. Base coins and medals never take the bonus, so
nothing is left out of them. Stats keeps every round.

- **Skill level:** the page's figures are of the Tsum's highest skill level
  with 50 rounds or more in the filter by default, and the header's picker
  says which (*Highest (skill 7)*, and the rank beside it *at skill 7*); with no level at 50 rounds
  they are of every level together. The picker (`skill` in the link and the
  API) can pick one level 1 to 10 instead, or *All skill levels* (`all`) for
  every level together; with several levels mixed, each breakdown says so.
  *By skill level* and its chart always show every level, the one shown
  marked *shown*. The rank in the header and the *vs all Tsums* beside it are
  among the Tsums' rounds at that level (both say *at skill 7*); the share of
  rounds is of every level's. *Open in Stats* carries a level only when one
  is picked here, since Stats shows each Tsum at its highest by itself.
- **Header:** where the Tsum ranks by expected coins an hour (medals an hour
  in Medals) among the Tsums in the same filter, that against all of them together, its share of your rounds, and, from the
  newest Tsum list for the build, its level, skill and boxes to max.
- **Recent form:** the newest 50 rounds' expected coins an hour (medals an
  hour in Medals), with its ±, against all the rounds in the filter and
  against the 50 before them, coloured only beyond luck.
- **To the next skill:** boxes and their cost to the next skill level and to full
  skill, from the catalog's box counts and the Tsum list's progress, as play
  time at what all your Tsums earned a second in the filter: expected net
  coins, or medals for a medal Tsum. When the filter has rounds at both your
  level and the next, it says what the next level earns an hour more and how
  many hours of play that takes to pay back its boxes (only when the gain is
  more than luck explains).
- **Consistency:** half the rounds land within ± this share of the median (half
  the middle half's width over the median, so a misread round does not stretch
  it). Type a target to see what share of rounds fell under it; the target is
  kept per Tsum and primary stat in this browser (`target=` in the API).
- **Best settings:** every setting picked for the Tsum taken together, at one
  skill level: a row per combination of item set, chains per scan and max
  chain length, bubble strategy and skill type, the ten best by expected net
  coins an hour (each item set's cost taken off, so a dearer set has to earn
  it), of those with 50 rounds or more known within ± 5 % (a few alike rounds
  can look precise by chance), each against the most played combination at
  that level. The first is marked *best* only when it beats the next by more
  than luck explains. It opens at the highest skill level with a ranked
  combination, the other levels and all of them together a click away; a
  level picked in the header is the one it shows. In Medals it ranks by medals
  an hour, of the combinations with 50 rounds or more. A setting no row
  recorded is left out as a column; with none ranked yet, it shows the five
  most played, flagged. The ± is the luck of which rounds were played, not
  changes over time (events, the game's own updates).
- **By skill level:** the figures per skill level the rounds count at (the
  script's `skillLevel`, unless the skill level correction re-filed the round:
  § Skill level correction; such a row says how many), each
  against the level below. *Pays back in* is the hours of play a level's gain
  in expected coins takes to earn back the boxes from the level below (30,000
  coins each; not for medal Tsums), where the gain is more than luck explains:
  the skill curve, and which level-up is worth its boxes. The global site's,
  over every player's rounds, usually has the levels yours lacks. The level the Tsum list says it is at is marked
  *now*. Below it, each level with 20 rounds or more is a line of its share of
  rounds per coin bucket (the histogram's buckets).
- **Do the items pay?** Each boost item in expected net coins an hour, against
  the same other items without it at the same skill level: only item sets that
  differ by that item alone are compared, level by level, weighted by the
  smaller side. The item's cost is already taken off and the coin bonus is at
  its average, so an item that makes rounds longer is charged for the time,
  which a per-round figure misses. *Pays* or *Costs* needs the change to be
  more than two standard errors (±); within that it says *Unclear*. +Exp and
  +Score say *For exp* and *For score*: their coin figure is only their cost.
  The note gives +Coin's break-even: it pays in any round over 500 / 0.407 ≈
  1,229 base coins. The script version is not held equal, so rounds without an
  item may still be from an older script. Hidden in Medals mode.
- **By chain settings:** chains per scan and max chain length taken together,
  a row per pair the Tsum was played with, against the most played pair; the
  best pair is marked when it clearly beats the next. The pairs answer which
  combination suits the Tsum, which the two settings' own tables below cannot.
- **By script setting:** every other setting that took more than one value
  for this Tsum (the boost items have their own chart), against the most played
  value; chains per scan, max chain length and bubble strategy first. Settings often changed together, so a difference is not proof of cause.
- **By skill type**, **By script version** and **By device**, when there is
  more than one.
- The KPI tiles, histogram and items charts, as on Stats, for
  this Tsum alone, and its ten best rounds by coins, rate or score. Its figures
  per day are on Stats, with the Tsum focused (**Open in Stats**).

Every panel, and the overview tiles with the insights under them, can be copied
as a picture as on Stats; on this page the card always shows the Tsum's
portrait and name.

Each breakdown ranks by expected coins an hour with its ± (medals an hour in
Medals): a row not yet
known within ± 5 % (in Medals, under 20 rounds) is dimmed and never marked
best, and a change is coloured only when it is more than luck explains. Catalog cards
of Tsums you have played link to their page (the whole card). The page reads
`/api/stats/tsum?id=…` with the Stats filter parameters (`tsum.go`).

## The catalog

`ui/public/data/catalog.json` lists every Tsum with its global and its JP name. It is
generated from the Tsum script's portrait library (a tool that lives with the
scripts, not here) and committed, so building the site needs nothing else.

The catalog draws 60 Tsums at a time: *Show 60 more* or *Show all* under
them; a new search, sort or filter starts from the first 60 again.

A blank name means that build does not have the Tsum. The INTL/JP toggle
filters on this. A search names what it finds that only the other build has
(*Only in JP: Lorcana Cruella…*), played ones linking to their Tsum page, with
a button to show that build: on the local site only when a Tsum list of that
build is there to show. The top bar's **EN/JP** toggle (a per-browser
preference, on the local and global sites and in snapshots) picks the language
every page names Tsums in: EN shows the English name, or the JP one where a
Tsum has no English name yet; JP shows the JP name, or the English one for a
Tsum JP never had. The Catalog's *Both names* adds the other language under each. 36 rows have neither name and are hidden.

Tsum art comes from `https://tsum-assets.gapscripts.app/tsums/block_<id>_l.png`,
where `<id>` is the catalog id (the CSVs' `tsum` column). While an image is
missing, its initials show instead. The CDN refuses non-browser user agents,
so `curl` without `-A` gets a 404 for a URL that works in the page.

### Cost to max

`boxes` in the catalog is how many boxes each skill level takes: `boxes[0]`
gets the Tsum, `boxes[i]` takes skill *i* to *i*+1. `medal: true` marks a medal
Tsum.

Boxes left (`ui/src/lib/boxes.js`): a Tsum not owned needs every box; an owned
one needs the rest of its current level, less the Tsum List's `skill_progress`
(the percent through that level; a list from before that column counts as 0%),
plus every level above. A box is 30,000 coins, or 10,000 medals for a medal
Tsum.

The **Cost to max** panel totals coins and medals over the Tsums shown (build,
Owned filter and search), takes away what you type as on hand, and divides by
your pace: this build's coins (after the coin bonus, less what the items
cost) and medals per calendar day over the last 7 or 30 days or every round, so
the time between rounds and away from the game is in it. Every device's rounds count, so devices
playing other accounts make the pace look too fast. The chart draws each Tsum's
share still to earn down to its finish date. Pace window and on-hand figures
are saved in the browser.

**What to max next.** On the local site, an owned coin Tsum's card (and the
list's *Next skill* column) says what its next skill level earns an hour
more and how many hours of play that takes to pay back its boxes, and the
*Next skill pays back* sort puts the quickest first. One player's rounds
rarely cover two levels of one Tsum, so this is over **every player's**
rounds of the last 90 days: the page runs the global site's engine on its
published files, which the local server fetches for it
(`/api/stats/global-data/`, `globaldata.go`; nothing is sent, and nothing
shows with `--global-url ""` or offline). The levels are compared within each
item set both were played with (`ui/src/lib/skillCurve.js`), and a figure shows
only when the gain is more than luck explains; otherwise *within luck*. It
fills in a few seconds after the page.

**Skill progress**, under it on the local site, reads every Tsum list the
picked device sent (`/api/stats/owned-history`), oldest first. Between one
list and the next: the boxes opened (each Tsum's boxes left before, less
after), their coins and medals, the Tsums new in the list, and the skill-ups;
above them, the coins and medals a day that went on boxes, to set beside the
pace. Only Tsums in both lists count, so a list cut short does not read as
boxes opened, and progress within a level counts only when both lists keep
it (lists from before `skill_progress` was read do not). A snapshot keeps only
the newest list, so it has no such panel.

## Publishing a snapshot

`tsum-stats snapshot DIR` writes the site and its data as plain files, for a
host that only serves files (GitHub Pages, Netlify, any web server). The
result is read-only and does not update by itself; run it again to refresh.

```
tsum-stats snapshot ./my-stats --dir path/to/stats/data
tsum-stats snapshot ./my-stats --devices keep --no-collection
```

| Flag | Does |
|:--|:--|
| `--devices` | How device names appear: `anonymous` (the default: *Device 1*, *Device 2*), `keep`, or `hide`. A public page shows them to anyone |
| `--no-collection` | Leaves out the Tsum lists, which say which Tsums the player owns |

**Layout.** The built site, plus `data/snapshot/`:

| File | Holds |
|:--|:--|
| `manifest.json` | Format, when it was taken, the months (rounds, first/last time, a hash each), every played Tsum with its count, the devices (named as `--devices` says), the theme list, and which `owned-<n>.json` file holds each device's Tsum list per game |
| `rounds-YYYY-MM.json` | One UTC month of rounds |
| `owned-<n>.json` | One device's newest Tsum list for one game (with `--devices hide`, only the newest per game) |

A month file is column by column: each figure is one array, repeated text is
a small dictionary the columns index into, and the time is the gap in seconds
after the round before. The dictionaries are the Tsum, build, skill type,
script version, device, source (live or CSV) and each round's script settings
as stored, which the Tsum page's *By script setting* reads, so a published
page shows them. Rounds are in time order. `null` is a figure the script could
not read. `between` is each round's time between rounds (0 for none), worked
out from the round ids when the snapshot is taken, so the ids themselves can
stay out: they and anything else the page does not show are left out.

**Why months.** A finished month never changes, so a host caches it for good,
and a repo grows by the current month per publish, not by the whole history.
Unchanged files are not rewritten (the command prints how many it wrote), so
DIR can be a git checkout that is updated in place. The page loads only the
months a filter's date range touches: its default 7 days is one or two files.

### Sharing it on GitHub Pages

**Share a snapshot** in the top bar's **⋯** menu publishes a snapshot to the player's own
GitHub Pages site, at `https://<account>.github.io/tsum-stats/`. It needs no
git and no command line:

1. **Connect.** Help section 4 walks the player through it: a link opens
   GitHub's token page with `public_repo` and the name filled in; the player
   generates a token and pastes it into the dialog (`POST /publish/token`,
   `Publisher.SaveToken`, which checks it against GitHub first). The player's
   password never reaches Tsum Tsum Stats. Each time the dialog opens it asks
   GitHub whether the saved token still works (`POST /publish/check`); one
   that has expired or been revoked is forgotten, and the dialog asks for a
   new one.
2. **Choose.** Device names (hidden as *Device 1*, not shown, or shown), and
   whether the Tsum lists go on the page. The player ticks *I understand that
   anyone with the link can see this page* before Publish is enabled.
3. **Publish.** Tsum Tsum Stats exports the snapshot, creates the public repo
   `tsum-stats` if it is missing, uploads what changed as **one commit**
   through GitHub's API, and turns Pages on. Later presses of **Update my
   page** upload only the changed files (each is compared by git's own hash
   first): usually the current month and the manifest, which records when the
   snapshot was taken. Months that no longer have rounds are removed.

The first time, GitHub takes a minute or two before the page answers. The
dialog says so.

What it will and will not touch:

- The token asks for the `public_repo` scope: it can create and write to
  public repos, nothing else. It is saved in `github.json` in the data folder
  (owner-readable only) and forgotten by **Sign out**. The state the page
  reads never contains it.
- A repo that already exists is only written to when it holds a published
  snapshot (or nothing but the README GitHub adds). Any other repo is refused
  (*that repository already exists and holds something else*), so a publish
  can never delete someone's other files. `README.md`, `LICENSE`, `CNAME` and
  `.gitignore` are always left alone.
- Signing out, or deleting `github.json`, leaves the published page up: it is
  the player's repo, and removing it is done on github.com.

## Publishing to GAP Companion

**GAP Companion** (the phone app and web dashboard that watch and run GAP) can
keep a private copy of your stats, to look at and share from your phone or any
browser. It is the same page as this one, with your data. Only you can open it,
from GAP Companion, unless you make a share link there ([Sharing it](#sharing-it)).
It needs a GAP Companion account with an active plan.

1. Open **⋯ → GAP Companion** and press **Link this computer**. It shows a QR
   code and a code like `K7Q3-9MZD`.
2. In GAP Companion, open **Devices**, press **+** (Link a device), then tap
   **Scan QR code** or type the code. Your phone's camera can scan the QR code
   too, and you can also open the link the dialog shows where you are signed in.
   Companion asks **Link Tsum Tsum Stats?**: confirm it.
3. That's all. The first publish follows within a minute. After that it
   publishes by itself while this program runs: within twenty minutes once your
   stats stop changing, and every hour while rounds keep coming. The dialog says
   so too. **Publish now** sends it at once.

In GAP Companion your stats are under **Pages** on the Devices screen: tap
**Tsum Tsum Stats** and they open in the browser, with every page of this site
(Stats, a Tsum, the Catalog) except the ones that change things here (Data,
Share, Contribute, Presets). On a phone, a card's copy button opens a preview of
the picture with **Share**, **Copy** and **Save**.

What it sends and keeps:

- Only the snapshot's data (the same files as [Publishing a snapshot](#publishing-a-snapshot)),
  compressed, and only the files that changed: usually the current month,
  a few tens of KB. Device names follow **Device names** (hidden by default);
  the collection goes only with **Include which Tsums I own**.
- The link is saved in `companion.json` in the data folder (owner-readable
  only). **Unlink** removes it here and in GAP Companion, which deletes the
  copy. Unlinking in GAP Companion (Account → Linked apps) does the same, and
  this dialog then says so.
- GAP Companion deletes a copy nobody has published to for 90 days.

### Sharing it

In GAP Companion, **Share** on the page makes a link anyone can open, without
signing in, for 1, 7 or 30 days. It shows the page read-only, with every
publish after it too, until it expires or you turn it off (Share → Turn off).
Sharing needs a paid plan (not the free trial).

- Companion lists what this program says the page holds (**Device names** and
  **Include which Tsums I own**). Changing either here turns your links off,
  so a link never shows more than you agreed to: the GAP Companion dialog asks
  first.
- A round's exact score, coins and time can identify your game account to
  anyone who can match them against the game's records, whatever the link
  says. Share with people you would show your game account to.
- Whoever opens a link sees "Shared from GAP Companion", until when it works,
  and a link to report the page.

## Contributing to the global stats

**The global stats** at <https://tsumstats.page> pool the rounds of
every player who chooses to send them: coin efficiency for each Tsum by skill
level, boost items and game, from far more rounds than one account plays. They
are worked out again every hour. Nothing is sent until you join.

**Joining.** Press **Contribute** in the top bar. The dialog says what is
sent and what the global site keeps; tick *I agree…* and press **Join**. The
first upload starts about two minutes later, so you can still back out. After
that, Tsum Tsum Stats sends your new rounds about once an hour, in the
background, while it runs. **Upload now** sends at once. The dialog shows your
contributor number, the rounds sent and waiting, when rounds were last sent,
when it last checked for new ones (every hourly pass, even with nothing to
send), when the next upload is due, and the global site's own count of your
rounds, devices and days.

**What is sent** is each round's stats CSV row as the script writes it: the
round id (which carries when the round began and a code for the device that
played it), when it ended, the script version, skill type, Tsum, game, round
time, score, base and final coins, medals, and every script setting (skill
level, boost items and the rest), with this app's version. Only rounds that:

- ended in the last 60 days, and at least 20 minutes ago (by then its CSV row
  has usually replaced the live event's);
- are complete: score, both coin figures and the round time, and medals for a
  medal Tsum;
- say their game, INTL or JP, directly or through the `jpVersion` setting.

A round is sent once, and again only if its figures change, such as when a
CSV import fills in what the live event lacked (`ts_global_sent` in the
database records what was sent), or when the global site starts keeping more
of each round, or asks every contributor to send everything again (after a
fault on its side, say): then every round of the last 60 days goes once more,
with the next upload. The global
site keeps every field of a round as it was sent. A round the global site cannot take yet,
because by its clock the round has not happened (this computer's or the
device's clock is ahead), is sent again with the next upload.

**Never sent**: device names, where a round came from (live or CSV), your
Tsum lists, and the names of files and folders.

**What the global site keeps:**

- Your rounds, for good, under a contributor number with no name or account.
  Numbers are given out in order as players join; yours is not published, and
  the dialog shows your own totals.
- What the public page shows of them: figures added up over the rounds of the
  same day, Tsum, game, skill level and boost items (counts, totals, best and
  lowest, the first and last end time), and how many contributors (in all and
  per Tsum) and devices sent rounds in the last 30 days. Where only you, or a
  few players, send a Tsum, those figures can come close to your own rounds:
  a group of one round shows that round's score, coins and end time. The page
  marks such Tsums *few players*.
- A hashed form of each round's device code. A round id ends with a code for
  the device that played it; the site keeps only a keyed hash of it, to tell
  devices apart and to count a round sent twice only once. The first sender
  keeps it: a round you send that another player already sent (from the same
  CSV files) counts once, under them.
- When you join, a hashed form of your internet address, for about a day, to
  limit how many joins one address makes.
- Rounds of a Tsum newer than the global site: kept, and counted as yours, but
  in no public figure until the site is updated to know that Tsum.
- Nothing of the rounds it turns away, which are counted and not sent again:
  a Tsum name that is not one, settings past their limits, figures out of
  range, a round that started more than 60 days ago, or one that starts less
  than 40 s after the device's previous round in the same upload. A round is
  never turned away for its length: some Tsums' rounds last hours.

Each contributor may add 5,000 rounds a UTC day, and the site has a daily
total for everyone. Past either, uploads wait until 00:00 UTC, and the dialog
says when they carry on. Any other trouble reaching the site shows in the
dialog as an error, and the next hourly upload tries again.

**Stop or unlink:**

- **Stop contributing** stops the uploads and keeps your key. **Join again**
  carries on under the same number.
- **Stop and unlink my rounds** also forgets the key and asks the global site
  to take your number off every round you sent, which it does over the
  following hours (a day or more if you have sent many rounds). An upload in
  progress finishes first. The rounds stay in the global figures, with their
  hashed device codes, and cannot be taken out of them. It cannot be undone:
  joining again makes you a new contributor, and rounds already sent are not
  sent again.

**The key** is in `global.json` in the data folder, readable only by you. It
is sent only to the site it came from, and the state the page reads never
contains it. `--global-url` picks the site (default
`https://tsumstats.page`): it must be `https`, or plain `http` to
this computer for a local test copy. A data folder contributes to one site,
so joining another while a key for the first is saved is refused: start a
test copy with its own `--dir` too. `""` turns contributing off.

### The global page

The global site opens on the list of Tsums (*Tsums*, first in its top bar).
It is this program's Stats and Tsums pages and Catalog, read-only, over
everyone's rounds, and in the *Winter Village* theme until you pick another:

- **Days are UTC days, and a round counts on the day it started.** Here a
  round counts on the day it ended, in your time zone, so day totals and date
  ranges differ a little where rounds cross midnight. The From and To fields
  say UTC.
- **The overview leads with the total** base or final coins, or medals, earned
  in the filter, where the Stats page here leads with the rate: one rate over
  everyone's play together says nothing. The rate tiles (coins per second,
  medals per hour) are not there; the Tsums table, the charts and the Tsum page
  keep each Tsum's rate.
- **The quartiles, median and P90 are approximate**, marked ≈. They come from
  bins 2 % wide, so each is within 2 % of the exact figure, and exact under
  100. Every count, total, average, best and rate is exact.
- **Filters:** Tsums, game, dates, skill type, primary stat, *Less item costs*
  and min rounds per Tsum, as here (chains per scan, max chain length and
  bubble strategy too), plus **skill level** and **items used**. No
  device or incomplete-round filters. Rounds sent before the global site kept
  skill types have none (*Not recorded*) until their player's app sends them
  again, which it does once by itself; rounds older than 60 days by then keep
  none.
- **Skill level correction:** as on your own site (§ Skill level correction),
  per device, once a day: a round sent today is filed as recorded until the
  next day's pass. Your Tsum Lists count there too: once you contribute, the
  app sends each list (every Tsum's level and the rest of its row, never the
  device's name) and the account you named for a stretch of rounds, and the
  site bounds the levels of your rounds with them, the ones this computer no
  longer has included. A list imported later still corrects rounds of months
  ago. Unlinking takes your id off your lists as it does off your rounds; both
are kept, and the lists go on bounding those rounds. The global site judges a run on the average of its coins
  where your site has the median, and by whole days. The note says how many
  rounds count at another level, and *Show as recorded* works; why a run moved
  is not published, since that is one device's history.
- **Outliers:** coin and medal ranges, one at a time; no score range. Rounds
  are kept in their 2 % bins, so a range keeps or leaves out whole bins, by
  their rounds' average: the rounds, totals, averages and rates of what it
  keeps are exact for that, the lowest, highest and standard deviation are
  estimates, and the best score and first and last rounds are those of every
  round. Only the range's own figure keeps its median and histogram: with a
  coin range the medal spreads go, and with a medal range the coin ones
  (except in Medals mode).
- **Players.** The Tsums table's Players column (and the Tsum page's) counts
  the contributors who sent rounds of that Tsum over the time range, whatever
  its length, when it runs to today; over every day when it ends earlier. Under
  3, the row is dimmed and marked *few players*.
- **The Tsum page** is there, over everyone's rounds of the Tsum: its rank by
  rate among every Tsum, its share of all rounds and its players, the KPI
  tiles, consistency and rounds under a target (≈, from the bins), by skill
  level with its spread chart, the histogram, by items and *Do the
  items pay?*, *Best settings* (every setting the cells keep: all six), *By chain settings*, and *By script setting* for chains per scan, max chain length
  and bubble strategy. Coin-bonus jackpots are left out in final coins as
  here; days the site archived before it told jackpots apart keep theirs in. Not there: recent form, boxes to the next skill, other settings,
  versions, devices and best rounds. The Catalog links each
  played Tsum to it.
- **New Tsums.** The Tsum page's list of Tsums (before one is picked), under
  its header, and the Catalog, above the roster, list the Tsums added to the game in the last
  30 days, on INTL or JP, newest first: each with the build and day it came out
  there, and its rounds, and a link to its Tsum page. The day is the first time
  the game's files had the Tsum, its art and that build's name (`released` in
  the catalog); INTL often has a Tsum's art weeks before its English name, and
  it counts from the name. With none in the last 30 days, the list is not shown.
- **Not there:** the Rounds table, Help, and anything about
  one player's collection. The Catalog lists every Tsum with its global
  rounds.

### The Discord app

`/tsumstats compare` in Discord answers with a card of the global stats:
two to four Tsums head to head, with their portraits, rounds and players,
and the same figures as the Stats page's head-to-head panel, each with a
bar in the Tsum's colour. Pick the Tsums from the list as you type (`tsum1`
and `tsum2`, then `tsum3` and `tsum4` if you want them); the other options are
`unit` (coins or medals), `days` (the last 7, 30 or 90 days, as on the page),
`skill` (one skill level) and `build` (Global or Japan). The button under the
card opens the same view on tsumstats.page.

The card is stricter than the panel, as it travels without the page around
it:

- A row has a winner (★) only where the gap is more than the rounds' luck
  explains: today that is expected coins per hour only. Medals have no margin
  yet, so their rows never have one.
- A Tsum with under 50 rounds, or fewer players than the page asks for, shows
  its figures but can't win a row; its column says why. In Medals mode a Tsum
  that earns no medals says so.
- Players are counted over the range, across every skill level and build, as
  on the Stats page; with a `skill` or `build` filter the card leaves the
  count out, as it would not match the rounds shown.

A card is made once an hour at most for the same question (the global
figures change hourly); a player can ask five a minute. With the app's
install link, add it to a server, or to your own account to use it in any
server and DM.

## Changing the site

**Which version of the site is this?** The foot of every page, on this
program's site, a snapshot and the global site alike, says when its code
was last changed: `Site 2026-10-15 17:20 UTC · 64160c4`, the date and time
of the commit it was built from and its short hash, and `· with local changes` when it was built
from a working tree with changes not yet committed.

`--web-dir DIR` puts files on disk in front of the embedded site, path by
path (`internal/stats/site.go`):

- `DIR/assets/app.css` is served in place of the built-in `assets/app.css`.
  The build keeps these names fixed (`assets/app.js`, `assets/app.css`).
- A file not in `DIR` still comes from the binary, so one edited file needs no
  copy of the rest.
- Files are read on every request and sent with `Cache-Control: no-cache`, so
  an edit shows on a browser refresh with no restart.
- `DIR` is created with a `README.txt` when missing.

**`DIR/override.json` lists the tsum-stats versions the files were written
for.** A copy in `DIR` shadows the built-in file, and a newer server may need
the newer file (a changed API, a renamed element). So the whole folder is
ignored unless the running version is listed:

```json
{"supports": ["0.2.0", "0.3.*"]}
```

- An entry is an exact version, a prefix ending in `*`, or `*` for any.
- A source build (`dev`) accepts any manifest.
- The manifest is re-read on every request, so a fix applies on refresh.

Themes in `DIR/themes/` are the exception: they are served and listed
whatever the manifest says, since a theme only sets tokens and cannot break a
newer page. See [Themes](#themes).

When the folder is ignored, the page shows why in a toast and in the Data
dialog (`override` in `/api/stats/status`), and the server logs it once. A folder
holding only the README is unused, not a mismatch, and says nothing.

`tsum-stats web export DIR` copies the embedded site out as a starting point,
with an `override.json` listing the exporting version. It keeps files already
there unless given `--force`. After an update, compare your copies with a fresh
export before adding the new version to `supports`.

## Themes

**A theme is a CSS file in `themes/` that overrides the colour and font
tokens on `:root`, and nothing else.** The Theme picker in the top bar's **⋯** menu lists them.
The choice is saved in the browser (`localStorage`, `tsum-stats.theme`) and
applied in `index.html` before the page draws.

- **Built in:** `ui/public/themes/`, listed Winter Village, Frosted Hearth, Halloween, FF7 Remake, FF7 Sector 5 Church, Midnight Felt, Daylight Felt, Ember (`themeOrder` in
  `internal/stats/site.go`, and `THEMES` in `ui/src/lib/global/engine.js` for the global site;
  a new built-in theme goes in both), then a player's own by name. *Winter Village* is the
  default (`DEFAULT_THEME` in `ui/src/lib/ui.svelte.js`, and `ui/index.html`), on the
  global site too.
  The first visit after Winter Village came out switches a browser to it once,
  whatever it had picked before (`tsum-stats.theme-reset` in `ui/index.html`;
  change its value to do that again for a later default).
  The tokens in `ui/src/styles.css` sit under every theme and show only if its
  file fails to load. *Midnight Felt* is the Tsum
  Tsum website's dark look: indigo felt, dashed stitching and a marigold accent.
  *Daylight Felt* is the same patches on a cream ground. Both set tokens only,
  and their fonts (Caprasimo, Figtree) are the site's own copies (`ui/public/fonts`,
  `tools/self-host-fonts.js`). Text is 7:1 or better on its panel; keep that if you change a colour.
- **Ember:** a warm dark theme. Besides tokens it restyles
  classes (panels, toggles, KPI tiles, the logo badge), so it may need a touch-up
  when the page's markup changes. It meets WCAG AA contrast (4.5:1 text, 3:1
  borders and focus rings), checked with the glass cards over the brightest
  glow; keep that if you change its colours. Its fonts are the site's own copies
  (`ui/public/fonts`).
- **Halloween:** a haunted-manor look from the October event's art (`gameres`
  event 144, "Villains Halloween"; Pumpkin King and Vampire Teddy from
  `gameres_jp`). Unlike *Ember* it is not glass cards: dark stone panels with
  scroll corners, leaf-cut buttons, ghost-fire green toggles, a green web under
  each title, the event's six pumpkins as nav and step markers, and a fixed
  night scene (moon, stars, forest, fog, two bats; the venue's monuments beside
  the page on screens over 1650px). The art is embedded once as `--i-*` custom
  properties at the top of the file; it is about 320 KB. Text meets WCAG AA.
  Cinzel and Alegreya Sans are the site's own copies (`ui/public/fonts`). Motion stops for people who
  prefer reduced motion. A maxed Tsum's portrait in the Catalog pulses
  green to violet.
- **FF7 Remake:** the Final Fantasy VII Remake menus over a rainy Midgar night.
  The background is an official FINAL FANTASY VII REBIRTH screenshot from its
  Steam store page (`themes/ff7/remake-bg.webp`, 1920px, about 105 KB; a 960px
  copy for screens under 960px), dimmed under a gradient, with rain falling
  across it. Panels are smoked glass with a hairline cyan edge, corner brackets
  and a numbered title after a cyan diamond; the top bar is hex-textured glass
  with a notched edge, the sections are L1/R1 tabs, and a selected toggle or
  rail item gets the white-to-cyan selection bar. The rail's sections are
  materia, the current one crackling in a ring of light; buttons are slanted
  plates (drawn by `::before`, so focus rings stay whole), a primary one turning
  Tifa's spiral under the pointer; progress bars are the green HP gauge. The
  hero tile has Cloud in its corner inside his skill's flickering lightning
  crown, his face lighting up every few seconds as his skill button does, and an
  ATB gauge charging under the figure (animated through `@property --atb`).
  Empty states, and a section while it loads, spin his Buster Sword. A maxed
  Tsum's card is a charged Limit Break card: a white-hot surge racing round a
  gold frame, flaring corner brackets, embers rising, a target ring and his
  lightning crown round the portrait, the Limit Break's flash, shock ring and
  slash every 4 s, a full Limit gauge flashing at its foot and the slanted
  LIMIT BREAK tag over the corner. Cloud and the effects (`themes/ff7/fx`) are
  the KH2 versions' art from `gameres_jp` (skills 953 and 958), cut by
  `tools/ff7-fx/sprites.py`. Barlow and Barlow Condensed are the site's own copies
  (`ui/public/fonts`). Text meets WCAG AA on the glass. Motion stops for people
  who prefer reduced motion.
- **FF7 Sector 5 Church:** a light theme in Aerith's church. Ivory panels over
  an official FINAL FANTASY VII REMAKE INTERGRADE screenshot from its Steam
  store page (`themes/ff7/church-bg.webp`, 1920px, about 200 KB; a 960px copy
  for screens under 960px) under a warm veil, with slow shafts of light and
  petals drifting down, each spinning and turning over as it falls. The top bar is gothic: a strip of stained glass with
  light running along it, a lace edge of pointed arches and Aerith's bow with
  ribbon tails swaying under its middle; the badge is Aerith in a rose window
  with her healing ring spreading behind it. Section titles carry her bow, and
  a vine grows out of each as the page opens; KPI tiles and Catalog cards are
  arched like the church's windows (a card's arch in its Tsum's colour), with a
  lily opening at each tile's keystone; empty states have a lily that opens and
  closes; the hero is Aerith in rose. A maxed Tsum's card is Holy, the white
  materia: a gilded frame with a glint running round it, light rays turning
  behind the portrait, her healing ring and stars, motes of light rising, and a
  pearl on the arch's keystone over a rose HOLY ribbon. The footer gets an
  ivory plate, since it sits on the photo. Aerith, her flower, ring and stars
  are the KH2 version's art from `gameres_jp`; the petals, lilies and vine are
  SVGs drawn for the theme that animate inside themselves (`themes/ff7/fx`,
  made by `tools/ff7-fx`). Cormorant
  Garamond and Nunito Sans are the site's own copies (`ui/public/fonts`). Text
  is 4.5:1 or better on what it sits on. Motion stops for people who prefer
  reduced motion (its own rule, since the page's does not reach `::before`
  and `::after`).
- **Winter Village** and **Frosted Hearth:** two themes over one shared look,
  `themes/_winter.css`, which both `@import` (its `_` keeps it out of the
  picker). A pine-green night with gold bokeh, falling snow and four clay
  snowflakes drifting at three depths; teal panels (hue 185) that frost from
  the bottom up, each with a clay snow cap and window frost growing in from its
  lower corners; KPI tiles coloured by kind (the hero cranberry, coins gold,
  medals icy blue, score pine teal); Nunito throughout; a maxed Tsum's card is
  a block of ice with cracks and frost that shimmers (a sweep of light,
  twinkling glints, drifting colour). *Winter Village* adds a clay winter
  village standing on a snow ledge under the top bar, which scrolls with the
  page; *Frosted Hearth* is the same without it. Unlike *Halloween*, the art is
  not embedded: it sits beside the CSS in `themes/winter/` (the village and
  snowflakes, made in Midjourney and cut out, as WebP; the snow ledge and frost
  as drawn SVG), about 470 KB, and loads without holding up the first paint.
  Text is 4.5:1 or better on the lightest part of every panel and tile. Motion
  stops for people who prefer reduced motion.
- **A player's own:** `--web-dir DIR`, then `DIR/themes/mine.css` . `/api/stats/themes` lists both; a file
  with a built-in one's name replaces it. A file starting with `_` is left out
  of the list but still served, so themes can `@import` a shared part. A built-in
  theme's art can sit in a folder under `themes/` (as `themes/winter/`), referred
  to relative to the CSS; only `themes/*.css` are listed. A player's own art in
  `DIR` is served only while `override.json` allows the overrides (themes'
  `.css` files are served either way), so a theme meant to outlast an update
  embeds its art as `data:` URIs, as `halloween.css` does.
- **Name:** `/* @name My theme */` near the top, else the file name.
- **Start from:** `themes/daylight-felt.css`, which sets every token. A theme
  may set only what it changes.

A theme's `<link>` loads *before* the page's own styles, so a theme that
restyles classes (as `ember.css` does) must start each rule with `:root` for the
extra specificity; token overrides do not need it.

The base tokens are declared on `:where(:root)`, which has no specificity, so
a theme's `:root` wins wherever its `<link>` lands. Charts read the tokens
when they draw, and redraw when the theme changes.

| Tokens | Colour |
|:--|:--|
| `--font-body`, `--font-display`, `--radius` | Text and headings; panel corners |
| `--bg`, `--bg-top`, `--bg-mid`, `--bg-bottom`, `--dots`, `--noise` | The page background: a gradient, a dot grid and a noise texture |
| `--topbar-bg`, `--hairline`, `--backdrop` | The sticky top bar; the dimming behind dialogs and expanded panels |
| `--panel`, `--panel-hi`, `--panel-top`, `--panel-bottom`, `--panel-edge`, `--seam` | Panels: fill, gradient, border, the stitched inner seam; quiet buttons unless set (below) |
| `--well`, `--cell`, `--sticky-bg`, `--tip-bg` | Inputs and toggles; table cells; the sticky pager; tooltips |
| `--ink`, `--muted`, `--faint` | Text, from strongest to faintest |
| `--drop`, `--press`, `--lift`, `--inset`, `--float` | Shadows: under panels, pressed buttons, top highlight, sunken wells, popovers |
| `--accent-a`, `--accent-b`, `--accent-edge`, `--accent-shadow`, `--accent-ink` | Pressed toggles, primary buttons, progress, focus rings |
| `--btn-<role>-a`, `-b`, `-ink`, `-edge` for `act`, `back`, `go`, `copy`, `quiet` | Buttons by role: fill gradient, text, border (§ Buttons, below) |
| `--link` | The accent as text: links, sort arrows, the head-to-head leader. `--accent-a` unless set; a light theme sets a darker one, since a fill colour is too pale to read as type |
| `--badge-a`, `--badge-b`, `--hero-top` | The logo badge and Help's step numbers; the hero KPI tile |
| `--score`, `--coin`, `--medal` (each with `-shadow`), `--good`, `--bad` | Figures by kind; online dots |
| `--axis-line`, `--grid-line`, `--chart-rule`, `--chart-track` | Chart axes, gridlines, the hover rule, the empty part of radial bars |
| `--chart-other`, `--build-intl`, `--build-jp`, `--build-none`, `--avatar-a`, `--avatar-b` | "Other" slices; the sunburst's game ring; a portrait's backing |

Tsums keep their own colours (`color` in the catalog) in every theme.

### Buttons

**A button never takes its panel's colours unless it is meant to sit quietly in
them.** Each button has a role, a class on `.btn`, and each role has its own
colour in every theme:

| Role | Class | Which buttons | Base theme / Winter |
|:--|:--|:--|:--|
| Primary | `.btn.primary` | The one call to action: Contribute, Join, Import | The accent (Winter: cranberry) |
| Action | `.btn` alone | Everything else: Website, Show all time, the pager, Reset, Close, Cancel | Snow cream |
| Back | `.btn.back` | The way back: ← All Tsums, ← Back | Violet |
| Go | `.btn.go` | Opens another page: Open in Stats, Tsum page →, All rounds, Add to GAP Companion | Icy blue |
| Copy | `.btn.copy` | A copy with a label: Copy all, Copy code, Copy link | Mint |
| Quiet | `.btn.quiet` | Tiles and icon buttons that belong to their panel: Tsum tiles, the earners, a panel's copy and expand icons | The panel's own colours |

The rules every theme keeps, a new one included:

- **Each role its own hue family**, apart from the others, from the panels and
  from the accent. *Back* is the one hue no other button uses; it is violet
  where the panels are not (Halloween's panels are violet, so its *back* is pink).
- **3:1 against the panel**, for the fill or, where the fill is close to the
  panel (the felt themes on cream), for the border. **4.5:1** for the
  button's text on its fill.
- **Set colours, not rules.** A theme sets `--btn-<role>-a`, `-b` (the fill's
  gradient; the same twice for a flat fill), `-ink` and `-edge` on `:root`. A
  theme that restyles `.btn` paints it with `var(--btn-a)`, `var(--btn-b)`,
  `var(--btn-ink)` and `var(--btn-edge)`, which each role points at its own
  tokens, so the roles reach every theme. A role a theme leaves unset keeps the
  base value in `ui/src/styles.css`.
- **Quiet follows the panel.** `--btn-quiet-*` are unset in the base, and
  `.btn.quiet` falls back to `--panel-hi`, `--panel`, `--ink` and
  `--panel-edge` where the button sits, so an icon in a tile that recolours
  those (Winter's and the felt themes' KPI tiles) follows the tile. Set them
  only to fixed colours; one set to `var(...)` is read at `:root`.
- **A new button gets a role** when it is added: `back`, `go` or `copy` by what
  it does, `quiet` only for tiles and icons, `primary` for the one action the
  view is for. A plain `.btn` is an *action*.

Text in the built-in felt themes is at least 4.5:1 against what it sits on
(3:1 for large type), disabled buttons aside. Under 720px wide (phones) the
top bar scrolls away with the page and only the Stats rail stays pinned; a
theme that restyles padding or type sizes should give them a phone size in
its own `@media (max-width: 719px)` block, as the felt themes do.

**Maxed Tsums** (level 50 and full skill) get a `maxed` class in the Catalog,
so a theme can restyle them completely. Hooks, all optional:

| Hook | Where |
|:--|:--|
| `--maxed-a`, `--maxed-b`, `--maxed-glow`, `--maxed-ink` | Tokens: main and highlight colour, glow, text on the badge. |
| `.card.maxed` | The card (Cards layout). |
| `.card.maxed .maxed-shine` | A full-card overlay for sheens and sparkles; ignores the pointer. |
| `.maxed-badge` | An empty mark: a corner badge in a card, inline after the name in a list. Fill it with `::before`/`::after` or a background. |
| `.tsum-list tr.maxed`, `tr.maxed td` | The list row (List layout). |

Start each rule with `:root` (see above). The default is a gold border, glow,
sheen and star badge.

**Favourite Tsums** (the Tsum List's `favorite` column, the game's gold star)
show a `.fav-star` at the portrait's lower left in a card and after the name in
a list, coloured by `--fav`. The shape is drawn by its `::before`.

## Where to go next

- The program's own **Help** section walks through getting data in, with
  screenshots.
- [INTERNALS.md](INTERNALS.md) — how it is built, and how to change it.
- [global/README.md](../global/README.md) — the global stats site's Worker.
