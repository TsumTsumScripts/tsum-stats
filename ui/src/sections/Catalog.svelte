<!-- The Catalog: every Tsum the chosen build has, marked with what the
     player's latest Tsum List export says they own, from any device or one.
     The global site is no one's collection: there it is the roster, with the
     rounds every contributor has played of each Tsum, under the Tsums new in
     the last 30 days. A search also names the Tsums it finds that only the
     other build has, with a button to show that build. -->
<script>
  import {onMount, untrack} from 'svelte';
  import {everyoneApi, isGlobal} from '../lib/global/client.js';
  import {levelGains} from '../lib/skillCurve.js';
  import {isSnapshot} from '../lib/snapshot/client.js';
  import Avatar from '../components/Avatar.svelte';
  import NewTsums from '../components/NewTsums.svelte';
  import Seg from '../components/Seg.svelte';
  import MaxOut from './catalog/MaxOut.svelte';
  import Progress from './catalog/Progress.svelte';
  import {maxOutTotals, toMax, toNext} from '../lib/boxes.js';
  import {names} from '../lib/names.svelte.js';
  import {shared} from '../lib/ui.svelte.js';
  import {api, debounce, englishName, fmt, loadPref, savePref, tsumColor} from '../lib/util.js';

  let {hidden, initial, onStateChange} = $props();
  const globalSite = isGlobal();

  // Levels show out of the game's top level, not the Tsum's current cap.
  const MAX_LEVEL = 50;
  const blank = () => ({build: 'global', device: '', owned: 'all', q: ''});

  // Sort keys, their labels and the direction a first click gives. The global site sorts by name or rounds played.
  const SORTS = globalSite ? {name: {label: 'Name', dir: 'asc'}, rounds: {label: 'Rounds played', dir: 'desc'}} : {
    name: {label: 'Name', dir: 'asc'},
    order: {label: 'Date acquired', dir: 'asc'},
    level: {label: 'Level', dir: 'desc'},
    skill: {label: 'Skill level', dir: 'desc'},
    left: {label: 'Boxes to max', dir: 'desc'},
    payback: {label: 'Next skill pays back', dir: 'asc'},
  };
  const VIEWS = ['card', 'list'];
  /** Names the "Only in JP/INTL" line spells out before "and N more". */
  const ELSEWHERE_NAMES = 4;

  // Sort, view and showing both names are per-browser preferences, not part of the link;
  // the language comes first is the page's (names.lang, the top bar).
  const PREF_KEY = 'tsum-stats.catalog';
  function loadPrefs() {
    const d = {sorts: [{key: 'name', dir: 'asc'}], view: 'card', both: true};
    const p = loadPref(PREF_KEY, {});
    const sorts = (Array.isArray(p.sorts) ? p.sorts : []).filter((s, i, all) =>
      s && s.key in SORTS && (s.dir === 'asc' || s.dir === 'desc') && all.findIndex(o => o.key === s.key) === i);
    return {
      sorts: sorts.length ? sorts : d.sorts,
      view: VIEWS.includes(p.view) ? p.view : d.view,
      // Before the page-wide language, names was 'en', 'jp' or 'all' (both).
      both: typeof p.both === 'boolean' ? p.both : p.names ? p.names === 'all' : d.both,
    };
  }

  // ---- What the next skill level earns, over everyone's rounds (the global site's, through the local server) ----

  /** Days of the global site's rounds the next-skill figures are worked out from. */
  const GAIN_DAYS = 90;
  /** levelGains over everyone's rounds of the build, or null when they cannot be had (contributing off, offline, a snapshot). */
  let gains = $state.raw(null);
  $effect(() => {
    if (globalSite || isSnapshot()) return;
    const b = filter.build;
    const from = new Date(Date.now() - GAIN_DAYS * 864e5).toISOString();
    everyoneApi('summary', {build: b, from}).then(s => { if (b === filter.build) gains = levelGains(s.mix); }, () => { gains = null; });
  });
  /**
   * An owned coin Tsum's next skill level: what it earns an hour more and the
   * hours of play that take to pay back its boxes, when that gain is more than
   * luck explains; null without the figures.
   */
  function nextPay(id, own) {
    const n = toNext(catalog.byId.get(id), own);
    const g = n && n.unit === 'coins' ? gains?.get(id)?.get(own.skill) : null;
    if (!g) return null;
    const sure = g.err !== null && Math.abs(g.gain) > 2 * g.err;
    return {...g, sure, cost: n.cost, hours: sure && g.gain > 0 ? n.cost / g.gain : null};
  }

  // "20260920-140211" → a Date in the viewer's zone. The script names the file in
  // device local time, so this is approximate across zones.
  function stampDate(stamp) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp || '');
    return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  }
  const dateFmt = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
  const monthFmt = new Intl.DateTimeFormat(undefined, {year: 'numeric', month: 'short'});
  const acquiredLabel = a => {
    const m = /^(\d{4})-(\d{2})$/.exec(a || '');
    return m ? monthFmt.format(new Date(+m[1], m[2] - 1, 1)) : '';
  };
  const buildName = b => (b === 'jp' ? 'JP' : 'INTL');

  const filter = $state(blank());
  const prefs = $state(loadPrefs());
  // Each build|device's latest Tsum list; absent until fetched, null when there is none.
  const lists = $state({});
  // Every device's lists, one per build: what the Device menu offers. Undefined until fetched.
  let sources = $state();
  const catalog = shared.catalog;

  function set(patch) {
    Object.assign(filter, patch);
    onStateChange({...filter});
  }
  function setPrefs(patch) {
    Object.assign(prefs, patch);
    savePref(PREF_KEY, $state.snapshot(prefs));
  }
  const setQuery = debounce(q => set({q}), 150);

  // Click a sort: flip it if it is the only one, else make it the only one.
  // Shift/add: append it, or flip it when already there.
  function toggleSort(key, add) {
    const cur = prefs.sorts.find(s => s.key === key);
    const flip = s => ({key: s.key, dir: s.dir === 'asc' ? 'desc' : 'asc'});
    if (add) {
      setPrefs({sorts: cur ? prefs.sorts.map(s => (s.key === key ? flip(s) : s)) : [...prefs.sorts, {key, dir: SORTS[key].dir}]});
    } else {
      setPrefs({sorts: [cur && prefs.sorts.length === 1 ? flip(cur) : {key, dir: cur ? cur.dir : SORTS[key].dir}]});
    }
  }

  const listKey = $derived(`${filter.build}|${filter.device}`);
  async function loadList(build, device, key) {
    lists[key] = (await api('owned', {build, device})).list;
  }
  async function loadSources() {
    sources = await api('owned-sources');
  }
  // Rounds played per Tsum, so a played Tsum links to its Tsum page.
  let played = $state.raw(new Map());
  async function loadPlayed() {
    played = new Map((await api('tsums').catch(() => [])).map(t => [t.tsum, t.rounds]));
  }
  const tsumPage = id => `#/tsum?id=${encodeURIComponent(id)}`;
  $effect(() => {
    if (sources && !(listKey in lists)) loadList(filter.build, filter.device, listKey);
  });

  const list = $derived(lists[listKey]);
  // The global site has no Tsum lists to wait for.
  const loaded = $derived(globalSite || (sources !== undefined && listKey in lists));

  // The menu: a device is named once, with its build added only when it has a list for both.
  const deviceName = d => d || 'Unknown device';
  const options = $derived.by(() => {
    const builds = new Map();
    for (const s of sources ?? []) builds.set(s.device, (builds.get(s.device) ?? 0) + 1);
    return (sources ?? []).map(s => ({
      value: `${s.build}|${s.device}`, build: s.build, device: s.device,
      label: builds.get(s.device) > 1 ? `${deviceName(s.device)} · ${buildName(s.build)}` : deviceName(s.device),
    }));
  });
  const pick = value => {
    const o = options.find(x => x.value === value);
    if (o) set({build: o.build, device: o.device});
  };
  // The other build's roster: on the global site just the build, here the newest Tsum list of that build.
  // Without one the effect below would move back to this build, so it is offered only when one exists.
  const canShow = b => globalSite || !sources?.length || sources.some(s => s.build === b);
  function showBuild(b) {
    const best = (sources ?? []).filter(s => s.build === b).sort((x, y) => y.stamp.localeCompare(x.stamp))[0];
    set({build: b, device: best?.device ?? ''});
  }
  // A link, or a device that has gone, may name no list: take the newest one of the build, else the first.
  $effect(() => {
    if (!sources?.length || options.some(o => o.value === listKey)) return;
    const mine = sources.filter(s => s.build === filter.build);
    const best = [...(mine.length ? mine : sources)].sort((a, b) => b.stamp.localeCompare(a.stamp))[0];
    set({build: best.build, device: best.device});
  });

  // The cards are drawn PAGE at a time (690 of them made a page tens of thousands of pixels long);
  // a new search, sort or list starts from the first page again.
  const PAGE = 60;
  let limit = $state(PAGE);
  $effect(() => {
    filter.q; filter.owned; filter.build; filter.device; JSON.stringify(prefs.sorts); prefs.view;
    untrack(() => { limit = PAGE; });
  });
  const paged = $derived(view.shown.slice(0, limit));

  // This build's roster, plus anything owned that the roster has no name for.
  // Names: the page's language (falling back to the other); with both, the other under it.
  const view = $derived.by(() => {
    const build = filter.build;
    const owned = new Map((list?.items ?? []).filter(t => t.tsum).map(t => [t.tsum, t]));
    const first = names.lang === 'jp' ? 'jp' : 'global';
    const second = first === 'jp' ? 'global' : 'jp';
    const named = (id, t, own) => {
      // English is the global build's name, else our own (`en`); `t[build]` above still says which builds have it.
      const n = {global: englishName(t), jp: t.jp};
      const name = n[first] || n[second] || id;
      const alt = prefs.both && n[second] && n[second] !== n[first] ? n[second] : '';
      return {id, name, alt, search: `${n.global} ${n.jp}`.toLowerCase(), own, color: tsumColor(catalog, id),
        left: toMax(catalog.byId.get(id), own), next: nextPay(id, own)};
    };
    const entries = catalog.tsums.filter(t => t[build] || owned.has(t.id)).map(t => named(t.id, t, owned.get(t.id) ?? null));
    for (const [id, o] of owned) {
      if (!catalog.byId.has(id)) entries.push(named(id, {global: o.name || '', jp: o.name || ''}, o));
    }

    const ownedCount = entries.filter(e => e.own).length;
    const q = filter.q.trim().toLowerCase();
    const shown = entries.filter(e =>
      (filter.owned === 'all' || (filter.owned === 'owned') === Boolean(e.own)) &&
      (!q || e.search.includes(q) || e.id.includes(q)));
    const collator = new Intl.Collator(first === 'jp' ? 'ja' : undefined);
    const value = (e, key) => (key === 'name' ? e.name : key === 'left' ? e.left?.boxes ?? null
      : key === 'payback' ? e.next?.hours ?? null
      : key === 'rounds' ? played.get(e.id) ?? null : e.own?.[key] ?? null);
    // A Tsum with no figure for a key goes last whichever way it sorts.
    const compare = ({key, dir}) => (a, b) => {
      const x = value(a, key), y = value(b, key);
      if (x === null || y === null) return (x === null) - (y === null);
      const r = key === 'name' ? collator.compare(x, y) : x - y;
      return dir === 'desc' ? -r : r;
    };
    const chain = prefs.sorts.map(compare);
    shown.sort((a, b) => { for (const c of chain) { const r = c(a, b); if (r) return r; } return collator.compare(a.name, b.name); });

    // What the search finds that only the other build has: the roster above leaves those out, so the
    // Catalog says where they are (a JP-only Tsum searched for on INTL), most played first.
    const other = build === 'jp' ? 'global' : 'jp';
    const elsewhere = !q ? [] : catalog.tsums
      .filter(t => t[other] && !t[build] && !owned.has(t.id))
      .map(t => named(t.id, t, null))
      .filter(e => e.search.includes(q) || e.id.includes(q))
      .sort((a, b) => (played.get(b.id) ?? 0) - (played.get(a.id) ?? 0) || collator.compare(a.name, b.name));

    const when = stampDate(list?.stamp);
    return {
      shown,
      other,
      elsewhere,
      totals: maxOutTotals(shown),
      count: list ? `Owned ${fmt(ownedCount)} / ${fmt(entries.length)}`
        : globalSite ? `${fmt(entries.filter(e => played.has(e.id)).length)} of ${fmt(entries.length)} Tsums played` : `${fmt(entries.length)} Tsums`,
      progress: entries.length ? (ownedCount / entries.length) * 100 : 0,
      source: list ? `From ${list.file}${when ? ` · exported ${dateFmt.format(when)}` : ''}` : 'No Tsum list imported yet',
    };
  });

  const sortArrow = key => {
    const i = prefs.sorts.findIndex(s => s.key === key);
    return i < 0 ? '' : `${prefs.sorts[i].dir === 'asc' ? '↑' : '↓'}${prefs.sorts.length > 1 ? i + 1 : ''}`;
  };
  const ariaSort = key => {
    const s = prefs.sorts.find(o => o.key === key);
    return s ? (s.dir === 'asc' ? 'ascending' : 'descending') : 'none';
  };
  // Max level and max skill: themes style these through `.maxed` (see docs/USING.md).
  const isMaxed = o => Boolean(o) && o.level >= MAX_LEVEL && o.skillMax > 0 && o.skill >= o.skillMax;
  const compact = new Intl.NumberFormat(undefined, {notation: 'compact', maximumFractionDigits: 1});
  const leftTitle = l => `${fmt(l.boxes)} boxes · ${fmt(l.cost)} ${l.unit} to max the skill`;
  const skillText = o => (o.skill === null ? '?' : o.skillMax ? `${o.skill}/${o.skillMax}` : String(o.skill));

  onMount(() => {
    // Only the filters travel in the link; the rest is a saved preference.
    const p = Object.fromEntries(Object.keys(blank()).filter(k => k in initial).map(k => [k, initial[k]]));
    Object.assign(filter, p);
    if (filter.build !== 'jp') filter.build = 'global';
    onStateChange({...filter});
    if (!globalSite) loadSources();
    loadPlayed();
  });

  /** A Tsum list was imported: fetch the lists again. */
  export function listsChanged() {
    for (const k of Object.keys(lists)) delete lists[k];
    loadSources();
  }

  /** Rounds were imported or played: refresh which Tsums link to their page. */
  export function roundsChanged() {
    loadPlayed();
  }
</script>

{#snippet more()}
  {#if view.shown.length > limit}
    <div class="cat-more" style="grid-column:1/-1">
      <span class="sub">{fmt(limit)} of {fmt(view.shown.length)} shown</span>
      <button type="button" class="btn" onclick={() => (limit += PAGE)}>Show {fmt(Math.min(PAGE, view.shown.length - limit))} more</button>
      <button type="button" class="btn quiet" onclick={() => (limit = Infinity)}>Show all</button>
    </div>
  {/if}
{/snippet}
{#snippet meter(label, value, max, cls)}
  <div class="meter {cls}">
    <span>{label}</span>
    <div class="bar"><div style:width="{value !== null && max ? Math.min(100, (value / max) * 100) : 0}%"></div></div>
    <b>{value === null ? '?' : max ? `${value}/${max}` : String(value)}</b>
  </div>
{/snippet}

<!-- A list cell: a bar (hidden when the list is narrow) beside the figure. -->
{#snippet figure(o, value, max, text, cls)}
  {#if o}
    <span class="fig meter {cls}">
      <span class="bar"><span style:width="{value !== null && value !== undefined && max ? Math.min(100, (value / max) * 100) : 0}%"></span></span>
      <b>{text}</b>
    </span>
  {:else}—{/if}
{/snippet}

<!-- Skill boxes left and what they cost; a coin or medal icon says which. -->
{#snippet toMaxText(l)}
  {#if !l}<span class="sub">—</span>
  {:else if !l.boxes}<span class="sub">Skill maxed</span>
  {:else}<span class="to-max {l.unit}" title={leftTitle(l)}>{fmt(l.boxes)} {l.boxes === 1 ? 'box' : 'boxes'} · <b>{compact.format(l.cost)}</b></span>{/if}
{/snippet}

<!-- The next skill level over everyone's rounds: what it earns an hour more, and the hours of play that pay back its boxes. -->
{#snippet nextText(n)}
  {#if n}
    <span class="next-skill sub" title="Over every player's rounds of the last {GAIN_DAYS} days at this level and the next, with the same items: {fmt(n.rounds)} rounds at the next level. ± {n.err === null ? '?' : fmt(n.err)} coins/h">
      {#if n.hours !== null}next skill +{compact.format(n.gain)}/h · pays back in <b>{fmt(n.hours)} h</b> of play
      {:else if n.sure}next skill earns less here
      {:else}next skill: within luck{/if}
    </span>
  {/if}
{/snippet}

{#snippet emptyState()}
  <div class="panel empty-state" style="grid-column:1/-1">
    <h2>No Tsum list yet</h2>
    {#if isSnapshot()}<p>This snapshot has no Tsum list.</p>{:else}
    <p>In the Tsum script, run Chores › Tsum List › Now. The export lands in tsum_record/ and is picked
      up from the import folders, or drop the tsum_list_*.csv file here. <a href="#/help?topic=tsums">Step by step</a></p>{/if}
  </div>
{/snippet}

<section id="catalog" class="stack" {hidden}>
  <div class="panel">
    <div class="cat-controls">
      {#if globalSite}
        <!-- No device's list: the build picks the roster. -->
        <Seg label="Game build" value={filter.build} onpick={v => set({build: v})} options={[['global', 'INTL'], ['jp', 'JP']]} />
      {:else}
        <!-- A labelled box, not a pill: a device may be named INTL or JP, like the game's builds. -->
        <label class="cat-device" title="Whose Tsum list to show: each device's newest export">
          <span>Device</span>
          <select value={listKey} onchange={e => pick(e.target.value)} disabled={!options.length}>
            {#each options as o (o.value)}<option value={o.value}>{o.label}</option>{:else}<option value={listKey}>No Tsum lists yet</option>{/each}
          </select>
        </label>
        <Seg label="Owned" value={filter.owned} onpick={v => set({owned: v})} options={[['all', 'All'], ['owned', 'Owned'], ['missing', 'Missing']]} />
      {/if}
      <input class="search" type="search" placeholder="Search Tsums" autocomplete="off" value={filter.q} oninput={e => setQuery(e.target.value)}>
      <Seg label="Names" value={prefs.both ? 'both' : 'one'} onpick={v => setPrefs({both: v === 'both'})}
        options={[['one', 'One name'], ['both', 'Both names']]} />
      <Seg label="Layout" value={prefs.view} onpick={v => setPrefs({view: v})} options={[['card', 'Cards'], ['list', 'List']]} />
    </div>
    <!-- Every sort is always shown: grey when off, green ascending, gold descending. Shift-click adds one to the chain. -->
    <div class="cat-sort" style="margin-top:10px">
      <span class="sub">Sort</span>
      {#each Object.keys(SORTS) as k (k)}
        {@const i = prefs.sorts.findIndex(s => s.key === k)}
        {@const dir = i < 0 ? '' : prefs.sorts[i].dir}
        <button type="button" class="sort-btn {dir}" aria-pressed={i >= 0}
          title="Click to sort, click again to flip, Shift-click to add a sort"
          onclick={e => toggleSort(k, e.shiftKey)}>
          {prefs.sorts.length > 1 && i >= 0 ? `${i + 1}. ` : ''}{SORTS[k].label}{dir ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
        </button>
      {/each}
    </div>
    <div class="cat-summary" style="margin-top:14px">
      <h2>{view.count}</h2>
      {#if !globalSite}
        <div class="progress"><div style:width="{view.progress}%"></div></div>
        <span class="sub">{view.source}</span>
      {/if}
    </div>
    {#if view.elsewhere.length}
      {@const more = view.elsewhere.length - ELSEWHERE_NAMES}
      <!-- The search's matches only the other build has; played ones link to their Tsum page. -->
      <p class="cat-elsewhere">
        <span>Only in {buildName(view.other)}:
          {#each view.elsewhere.slice(0, ELSEWHERE_NAMES) as e, i (e.id)}{i ? ', ' : ''}<b>{#if played.has(e.id)}<a href={tsumPage(e.id)} title="{fmt(played.get(e.id))} rounds · its Tsum page">{e.name}</a>{:else}{e.name}{/if}</b>{/each}{#if more > 0}{' '}and {fmt(more)} more{/if}</span>
        {#if canShow(view.other)}<button type="button" class="btn" onclick={() => showBuild(view.other)}>Show {buildName(view.other)}</button>{/if}
      </p>
    {/if}
  </div>

  {#if globalSite && loaded}
    <NewTsums {played} />
    <!-- The roster, with what every contributor has played of each Tsum. -->
    <div class="grid" class:list={prefs.view === 'list'}>
      {#if !view.shown.length}
        <div class="panel empty-state" style="grid-column:1/-1">No Tsums match.</div>
      {:else if prefs.view === 'list'}
        <div class="panel list-wrap">
          <table class="tsum-list">
            <thead>
              <tr>
                {#each [['Tsum', 'name'], ['Rounds', 'rounds']] as [label, key] (key)}
                  <th class:num={key === 'rounds'} aria-sort={ariaSort(key)} title="Click to sort, Shift-click to add a sort">
                    <button type="button" onclick={e => toggleSort(key, e.shiftKey)}>{label}{#if sortArrow(key)}<span class="arrow">{sortArrow(key)}</span>{/if}</button>
                  </th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each paged as e (e.id)}
                <tr style:--tsum={e.color}>
                  <td class="who"><Avatar id={e.id} name={e.name} /><span class="names"><b>{#if played.has(e.id)}<a href={tsumPage(e.id)} title="{fmt(played.get(e.id))} rounds · its Tsum page">{e.name}</a>{:else}{e.name}{/if}</b>{#if e.alt}<span class="alt">{e.alt}</span>{/if}</span></td>
                  <td class="num">{played.has(e.id) ? fmt(played.get(e.id)) : '—'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        {#each paged as e (e.id)}
          <div class="panel card" style:--tsum={e.color}>
            <span class="portrait"><Avatar id={e.id} name={e.name} large /></span>
            <div class="name">{e.name}</div>
            {#if e.alt}<div class="alt">{e.alt}</div>{/if}
            {#if played.has(e.id)}<a class="played-link" href={tsumPage(e.id)} title="Its Tsum page">{fmt(played.get(e.id))} rounds →</a>{:else}<div class="sub">No rounds yet</div>{/if}
          </div>
        {/each}
      {/if}
      {@render more()}
    </div>
  {:else if loaded}
    <MaxOut build={filter.build} totals={view.totals} shown={view.shown.length} />
    <Progress build={filter.build} device={filter.device} />
    <div class="grid" class:list={prefs.view === 'list'}>
      {#if !list}{@render emptyState()}{/if}
      {#if !list && filter.owned !== 'all'}
        <!-- Nothing owned to show without a list. -->
      {:else if !view.shown.length}
        <div class="panel empty-state" style="grid-column:1/-1">No Tsums match.</div>
      {:else if prefs.view === 'list'}
        <div class="panel list-wrap">
          <table class="tsum-list">
            <thead>
              <tr>
                {#each [['Tsum', 'name'], ['Lv', 'level'], ['Skill', 'skill'], ['To max', 'left'], ...(gains ? [['Next skill', 'payback']] : []), ['Acquired', 'order']] as [label, key] (key)}
                  <th class:num={key === 'level' || key === 'skill' || key === 'left'} aria-sort={ariaSort(key)} title="Click to sort, Shift-click to add a sort">
                    <button type="button" onclick={e => toggleSort(key, e.shiftKey)}>{label}{#if sortArrow(key)}<span class="arrow">{sortArrow(key)}</span>{/if}</button>
                  </th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each paged as e (e.id)}
                {@const o = e.own}
                <tr class:missing={!o} class:maxed={isMaxed(o)} style:--tsum={e.color}>
                  <td class="who"><Avatar id={e.id} name={e.name} /><span class="names"><b>{#if played.has(e.id)}<a href={tsumPage(e.id)} title="{fmt(played.get(e.id))} rounds · its Tsum page">{e.name}</a>{:else}{e.name}{/if}{#if o?.favorite}<span class="fav-star" title="Favorite" role="img" aria-label="Favorite"></span>{/if}</b>{#if e.alt}<span class="alt">{e.alt}</span>{/if}</span>{#if isMaxed(o)}<span class="maxed-badge" title="Max level and skill" role="img" aria-label="Max level and skill"></span>{/if}</td>
                  <td class="num">{@render figure(o, o?.level, MAX_LEVEL, o ? `${o.level ?? '?'}/${MAX_LEVEL}` : '', 'level')}</td>
                  <td class="num">{@render figure(o, o?.skill, o?.skillMax, o ? skillText(o) : '', 'skill')}</td>
                  <td class="num">{@render toMaxText(e.left)}</td>
                  {#if gains}<td>{@render nextText(e.next)}</td>{/if}
                  <td>{o ? `${acquiredLabel(o.acquired) || '—'}${o.order ? ` · #${o.order}` : ''}` : 'Not owned'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        {#each paged as e (e.id)}
          {@const o = e.own}
          <div class="panel card" class:missing={!o} class:maxed={isMaxed(o)} style:--tsum={e.color}>
            {#if isMaxed(o)}<span class="maxed-shine" aria-hidden="true"></span><span class="maxed-badge" title="Max level and skill" role="img" aria-label="Max level and skill"></span>{/if}
            <span class="portrait"><Avatar id={e.id} name={e.name} large />{#if o?.favorite}<span class="fav-star" title="Favorite" role="img" aria-label="Favorite"></span>{/if}</span>
            <div class="name">{e.name}</div>
            {#if e.alt}<div class="alt">{e.alt}</div>{/if}
            {#if played.has(e.id)}<a class="played-link" href={tsumPage(e.id)} title="Its Tsum page">{fmt(played.get(e.id))} rounds →</a>{/if}
            {#if o}
              <div class="stats">
                {@render meter('Lv', o.level, MAX_LEVEL, 'level')}
                {@render meter('Skill', o.skill, o.skillMax, 'skill')}
                <div class="meta-left">{@render toMaxText(e.left)}</div>
                {#if e.next}<div class="meta-left">{@render nextText(e.next)}</div>{/if}
                <div class="meta"><span>{acquiredLabel(o.acquired) || '—'}</span><span title="Order acquired">{o.order ? `#${o.order}` : ''}</span></div>
              </div>
            {:else}
              <div class="sub">Not owned</div>
              <div class="stats"><div class="meta-left">{@render toMaxText(e.left)}</div></div>
            {/if}
          </div>
        {/each}
      {/if}
      {@render more()}
    </div>
  {/if}
</section>
