<!-- The Stats rail: filters and the jump menu. Wide (1180px and up), a sticky
     side column. Narrower, a bar under the top bar: one line saying every filter
     in force, and the jump menu; a Filters button in thumb reach opens the
     filters as a sheet from the bottom (in the top layer, lib/popup.js), with
     Reset at its top and "Show N rounds" at its foot. On the global
     site, skill levels and item sets take the place of devices, and the
     outlier ranges are coins and medals, one at a time.
     The filters are in the order they are used: Tsums, time range, skill level,
     items (devices), primary stat, game; the script's settings and the rare
     ones (dates, min rounds, outliers) are folded, each fold saying what is set. -->
<script>
  import {tick} from 'svelte';
  import {popup} from '../../lib/popup.js';
  import DaysBox from '../../components/DaysBox.svelte';
  import Seg from '../../components/Seg.svelte';
  import TsumChip from '../../components/TsumChip.svelte';
  import TsumCombo from '../../components/TsumCombo.svelte';
  import {isGlobal} from '../../lib/global/client.js';
  import {MIN_ROUNDS, PLAY, byPlayValue, debounce, fmt, itemsLabel, playValue, playValueName, skillTypeName, skillTypeValue} from '../../lib/util.js';

  // skillTypes: the script's skill types with rounds, [{skillType, rounds}]; pickedTypes: the filter's, '-' for none.
  // playChoices: each play setting's values with rounds, {scan: [{value, rounds}], ...}; pickedPlay: the filter's, '-' for not recorded.
  // skills: the skill levels with rounds (the global site's from its status); itemChoices: the global site's item sets, [{items, rounds}].
  let {
    filter, range, outliers, chips, picked, played, playedDevices, pickedDevices, skillTypes = [], pickedTypes = [],
    playChoices = {}, pickedPlay = {}, comparing,
    skills = [], itemChoices = [], pickedItems = [],
    set, reset, addTsum, dropTsum, matchTsum, nameOf, colorOf, open = $bindable(false), rounds = null,
  } = $props();
  // chips: [{key, label, clear?}]: the filters in force; a chip with clear is one set away from its default.
  // rounds: the rounds the filter matches (the summary's), for the open panel's foot.

  /** The filters set away from their defaults (the Tsums picked count as one). */
  const setCount = $derived(chips.filter(c => c.clear).length + (picked.length ? 1 : 0));
  /** Whether Reset changes anything: it keeps the primary stat. */
  const resettable = $derived(picked.length > 0 || chips.some(c => c.clear && c.kind !== 'basis'));
  const globalSite = isGlobal();

  const JUMPS = [
    ['s-overview', 'Overview'], ['s-compare', 'Head to head'], ['s-efficiency', 'Efficiency'], ['s-time', 'Over time'],
    ['s-when', 'Items'], ['s-chains', 'Chains'], ['s-spread', 'Spread'],
    ...(globalSite ? [] : [['s-bonus', 'Coin bonus']]), ['s-tsums', 'Tsum table'],
    ...(globalSite ? [] : [['s-versions', 'Script versions'], ['s-rounds', 'Rounds']]),
  ];
  const jumps = $derived(JUMPS.filter(([id]) => id !== 's-compare' || comparing));

  let rail, nav;
  let current = $state('');

  // The Tsums box adds each Tsum it matches to the picked ones.
  function pickTsum(typed) {
    const id = matchTsum(typed);
    if (!id) return false;
    addTsum(id);
    return true;
  }

  // The time range: the usual ones, or Custom: any number of days, or From and To dates.
  const TIMES = ['7', '30', '90', 'all'];
  let customOpen = $state(false);
  const custom = $derived(customOpen || !TIMES.includes(filter.days));
  function pickTime(v) {
    if (v === 'custom') { customOpen = true; return; }
    customOpen = false;
    set({days: v, from: '', to: ''});
  }

  // What the folds hold, said on them while they are closed.
  const scriptSet = $derived([
    pickedTypes.length ? (pickedTypes.length > 1 ? `${pickedTypes.length} skill types` : skillTypeName(pickedTypes[0])) : '',
    ...PLAY.map(p => ((pickedPlay[p.param] ?? []).length ? `${p.short}: ${pickedPlay[p.param].map(v => playValueName(p.param, v)).join(', ')}` : '')),
  ].filter(Boolean).join(' · '));
  const advancedSet = $derived([
    filter.minRounds !== '' ? `min rounds ${filter.minRounds}` : '',
    boundsSet ? `${boundsSet} ${boundsSet > 1 ? 'ranges' : 'range'}` : '',
    filter.incomplete ? 'incomplete kept' : '',
  ].filter(Boolean).join(' · '));

  /**
   * Opens the panel at one filter (a chip's key): its fold opened, scrolled into view and focused.
   */
  export async function openField(key) {
    open = true;
    await tick();
    const field = rail?.querySelector(`[data-f~="${key}"]`);
    if (!field) return;
    for (let d = field.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    if (field.matches('details')) field.open = true;
    field.scrollIntoView({block: 'nearest'});
    field.querySelector('input, select, summary, button')?.focus({preventScroll: true});
  }

  // Editing a date turns the rolling range into fixed dates; clearing both is all time.
  function dates(from, to) {
    set(from || to ? {days: '', from, to} : {days: 'all', from: '', to: ''});
  }
  // A rolling range in place of the dates.
  function rolling(days) {
    if (days !== filter.days || filter.from || filter.to) set({days, from: '', to: ''});
  }
  // Ticking devices narrows the stats to them; none ticked is every device. Skill types and item sets likewise.
  const toggleIn = (key, list, v, on) => set({[key]: (on ? [...list, v] : list.filter(x => x !== v)).join(',')});
  const toggleDevice = (d, on) => toggleIn('device', pickedDevices, d, on);
  // One debounced setter per outlier bound, so typing in two boxes keeps both.
  const setters = {};
  const setBound = k => (setters[k] ??= debounce(v => set({[k]: v}), 350));
  const boundsSet = $derived(outliers.reduce((n, [, , lo, hi]) => n + (filter[lo] !== '' || filter[hi] !== '' ? 1 : 0), 0));
  const clearOutliers = () => set(Object.fromEntries(outliers.flatMap(([, , lo, hi]) => [[lo, ''], [hi, '']])));
  // The global site cuts by one range at a time (its bins are of one figure each): the others wait while one is set.
  const rangeSet = stat => outliers.some(([s, , lo, hi]) => s === stat && (filter[lo] !== '' || filter[hi] !== ''));
  const otherSet = stat => globalSite && outliers.some(([s]) => s !== stat && rangeSet(s));

  function jump(id) {
    open = false;
    document.getElementById(id)?.scrollIntoView({behavior: 'smooth', block: 'start'});
  }

  // The jump menu marks the section in view.
  $effect(() => {
    const ids = jumps.map(([id]) => id);
    const seen = new Map();
    const io = new IntersectionObserver(entries => {
      for (const e of entries) seen.set(e.target.id, e.isIntersecting);
      current = ids.find(id => seen.get(id)) || '';
    }, {rootMargin: '-35% 0px -60% 0px'});
    for (const id of ids) {
      const node = document.getElementById(id);
      if (node) io.observe(node);
    }
    return () => io.disconnect();
  });
  // Narrow, the jump menu scrolls sideways: keep the marked one on screen. Its own scrollLeft only:
  // scrollIntoView also scrolled the wide rail (a column with its own scroll) down to the menu.
  $effect(() => {
    const b = current && !wide && nav?.querySelector('[aria-current="true"]');
    if (!b) return;
    const n = nav.getBoundingClientRect(), r = b.getBoundingClientRect();
    if (r.left < n.left) nav.scrollLeft -= n.left - r.left + 8;
    else if (r.right > n.right) nav.scrollLeft += r.right - n.right + 8;
  });

  // --rail-h: the rail's height while it is a bar across the top, for sticky offsets below it.
  let railH = $state(0);
  let wide = $state(false);
  $effect(() => {
    const mq = matchMedia('(min-width: 1180px)');
    const update = () => { wide = mq.matches; };
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  });
  $effect(() => {
    document.documentElement.style.setProperty('--rail-h', wide ? '0px' : `${railH}px`);
  });
  // The sheet holds the page still behind it: one scroll, the sheet's own.
  $effect(() => {
    const on = open && !wide;
    document.documentElement.classList.toggle('sheet-open', on);
    return () => document.documentElement.classList.remove('sheet-open');
  });

  /**
   * The bar's line: everything in force, in words; what differs from the default is marked (set).
   * Built from the same chips as the wide rail and the copied card's filter line.
   */
  const lower = t => (/^(Skill|Last|Tsums|Less|Incomplete|Base|Final|Net|Medals|All)\b/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
  const line = $derived([
    {text: picked.length > 2 ? `${picked.length} Tsums` : picked.length ? picked.map(nameOf).join(' vs ') : 'all Tsums', set: picked.length > 0},
    ...chips.filter(c => c.kind === 'time').map(c => ({text: lower(c.label), set: Boolean(c.clear)})),
    ...(chips.some(c => c.key === 'skill') ? [] : [{text: 'highest skill level', set: false}]),
    ...chips.filter(c => !c.kind).map(c => ({text: lower(c.label), set: true})),
    ...(chips.some(c => c.kind === 'basis') ? chips.filter(c => c.kind === 'basis').map(c => ({text: lower(c.label), set: true})) : [{text: 'base coins', set: false}]),
  ]);

  // The item sets as toggles: the most played few, the rest behind More.
  const ITEMS_SHOWN = 4;
  const itemsTop = $derived(itemChoices.filter((c, i) => i < ITEMS_SHOWN || pickedItems.includes(String(c.items))));
  const itemsRest = $derived(itemChoices.filter(c => !itemsTop.includes(c)));
</script>

<svelte:document onkeydown={e => { if (e.key === 'Escape') open = false; }} />

{#snippet checklist(summary, items)}
  <details class="devices">
    <summary>{summary}</summary>
    <div class="device-list">{@render items()}</div>
  </details>
{/snippet}

{#snippet fields()}
      <div class="filters">
        <div class="field span-all" data-f="tsum">
          <label for="f-tsum" title="Pick one Tsum to focus on it, or several to compare them head to head">Tsums</label>
          <TsumCombo id="f-tsum" options={played.map(t => ({value: nameOf(t.tsum), sub: `${fmt(t.rounds)} rounds`}))}
            onpick={pickTsum} placeholder="All Tsums · type to add" />
          {#if picked.length}
            <div class="picked">
              {#each picked as id (id)}<TsumChip {id} name={nameOf(id)} color={colorOf(id)} onremove={() => dropTsum(id)} />{/each}
            </div>
          {/if}
        </div>
        <!-- The time range: the usual ones, or Custom: any number of days up to today, or From and To dates (fixed). -->
        <div class="field span-all days-field" data-f="time">Time range{globalSite ? ' (UTC)' : ''}
          <Seg label="Time range" value={custom ? 'custom' : filter.days} onpick={pickTime} wrap
            options={[['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['all', 'All'], ['custom', 'Custom…']]} />
          {#if custom}
            <div class="custom-range">
              <DaysBox days={filter.days} onpick={rolling} />
              <!-- On the global site a round counts on the UTC day it began, however long it lasted. -->
              <label class="field" title={globalSite ? 'A round counts on the UTC day it began' : undefined}>From <input type="date" value={range.from} onchange={e => dates(e.target.value, range.to)}></label>
              <label class="field" title={globalSite ? 'A round counts on the UTC day it began' : undefined}>To <input type="date" value={range.to} onchange={e => dates(range.from, e.target.value)}></label>
            </div>
          {/if}
        </div>
        {#if skills.length}
          <!-- One level, or Highest: each Tsum at its own highest level with MIN_ROUNDS rounds (lib/topLevel.js). -->
          <div class="field span-all" data-f="skill" title="Highest shows each Tsum at its own highest skill level with {MIN_ROUNDS}+ rounds; a level counts only rounds played at it">Skill level
            <Seg label="Skill level" value={filter.skill} onpick={v => set({skill: v})} wrap
              options={[['', 'Highest'], ...skills.map(s => [String(s), String(s), undefined, `Skill ${s}`]), ['-1', 'Not recorded']]} />
          </div>
        {/if}
        {#if globalSite}
          {#if itemChoices.length}
            <!-- Toggles, no list to scroll: the most played sets, the rest under More. -->
            <div class="field span-all" data-f="items" title="Pick one or more item sets to count only rounds played with them; none is any">Items used
              {#snippet itemToggle(c)}
                <button type="button" class="pick" aria-pressed={String(pickedItems.includes(String(c.items)))} title={c.rounds === null ? '' : `${fmt(c.rounds)} rounds`}
                  onclick={() => toggleIn('items', pickedItems, String(c.items), !pickedItems.includes(String(c.items)))}>{itemsLabel(c.items)}</button>
              {/snippet}
              <div class="picks">
                {#each itemsTop as c (c.items)}{@render itemToggle(c)}{/each}
              </div>
              {#if itemsRest.length}
                <details class="picks-more">
                  <summary>{itemsRest.length} more</summary>
                  <div class="picks">{#each itemsRest as c (c.items)}{@render itemToggle(c)}{/each}</div>
                </details>
              {/if}
            </div>
          {/if}
        {:else if playedDevices.length}
          <div class="field span-all" data-f="device" title="Pick one or more devices to count only their rounds; none is every device">Devices
            <div class="picks">
              {#each playedDevices as d (d.device)}
                <button type="button" class="pick" aria-pressed={String(pickedDevices.includes(d.device))} title="{d.device}: {fmt(d.rounds)} rounds"
                  onclick={() => toggleDevice(d.device, !pickedDevices.includes(d.device))}>{d.device}</button>
              {/each}
            </div>
          </div>
        {/if}
        <!-- The two toggles share a row when there is room and stack when not. -->
        <div class="seg-fields span-all">
          <div class="field" data-f="coins net" title="Base coins are before the coin bonus; final coins are what the round paid; medals counts the rounds of Tsums that earn them, a round that earned none as 0">Primary stat
            <Seg label="Primary stat" value={filter.coins} onpick={v => set({coins: v})}
              options={[['', 'Base', 'coin'], ['final', 'Final', 'coin'], ['medals', 'Medals', 'medal']]} />
            {#if filter.coins !== 'medals'}
              <label class="outlier-check" title="Subtract what each round's boost items cost. Rounds recorded before items were have no net coins.">
                <input type="checkbox" checked={filter.net === '1'} onchange={e => set({net: e.target.checked ? '1' : ''})}> Less item costs</label>
            {/if}
          </div>
          <div class="field" data-f="build">Game
            <Seg label="Game build" value={filter.build} onpick={v => set({build: v})} options={[['', 'All'], ['global', 'INTL'], ['jp', 'JP']]} />
          </div>
        </div>
        <!-- The script's settings: for tuning the script, so folded. -->
        {#if skillTypes.length > 1 || pickedTypes.length || PLAY.some(p => (playChoices[p.param] ?? []).length > 1 || (pickedPlay[p.param] ?? []).length)}
          <details class="fold span-all" data-f="skillType {PLAY.map(p => p.param).join(' ')}">
            <summary><span>Script settings</span><span class="sub">{scriptSet || 'skill type, chains, bubbles · any'}</span></summary>
            <div class="fold-body">
              {#if skillTypes.length > 1 || pickedTypes.length}
                <div class="field devices-field" title="Tick one or more of the script's skill types to count only rounds played with them">Skill type
                  {#snippet typeItems()}
                    {#each skillTypes as t (t.skillType)}
                      <label title={skillTypeName(t.skillType)}><input type="checkbox" checked={pickedTypes.includes(skillTypeValue(t.skillType))}
                        onchange={e => toggleIn('skillType', pickedTypes, skillTypeValue(t.skillType), e.target.checked)}><span class="device-name">{skillTypeName(t.skillType)}</span><span class="sub">{fmt(t.rounds)}</span></label>
                    {/each}
                  {/snippet}
                  {@render checklist(pickedTypes.length > 1 ? `${pickedTypes.length} skill types` : pickedTypes.length ? skillTypeName(pickedTypes[0]) : 'All skill types', typeItems)}
                </div>
              {/if}
              {#each PLAY as p (p.param)}
                {@const choices = [...(playChoices[p.param] ?? [])].sort(byPlayValue)}
                {@const on = pickedPlay[p.param] ?? []}
                {#if choices.length > 1 || on.length}
                  <div class="field devices-field" title="Tick one or more values of the script's {p.name.toLowerCase()} setting to count only rounds played with them">{p.name}
                    {#snippet playItems()}
                      {#each choices as c (c.value)}
                        <label title={playValueName(p.param, c.value)}><input type="checkbox" checked={on.includes(playValue(c.value))}
                          onchange={e => toggleIn(p.param, on, playValue(c.value), e.target.checked)}><span class="device-name">{playValueName(p.param, c.value)}</span><span class="sub">{fmt(c.rounds)}</span></label>
                      {/each}
                    {/snippet}
                    {@render checklist(on.length > 2 ? `${on.length} values` : on.length ? on.map(v => playValueName(p.param, v)).join(', ') : 'Any', playItems)}
                  </div>
                {/if}
              {/each}
            </div>
          </details>
        {/if}
        <!-- The rare ones: who to rank, and rounds to leave out. -->
        <details class="fold span-all" data-f="minRounds incomplete {outliers.map(([s]) => s).join(' ')}">
          <summary><span>Advanced</span><span class="sub">{advancedSet || `min rounds ${MIN_ROUNDS} · no outliers left out`}</span></summary>
          <div class="fold-body">
            <label class="field" title="Leave Tsums with fewer rounds in the filter out of the Tsum table and the efficiency chart ({MIN_ROUNDS} unless set; 0 for any). Every total still counts their rounds.">Min rounds per Tsum
              <input type="number" min="0" step="10" inputmode="numeric" placeholder={String(MIN_ROUNDS)} value={filter.minRounds} oninput={e => setBound('minRounds')(e.target.value)}></label>
            <!-- Global rounds are kept as their sums per day and 2 % bins: a range keeps or leaves out whole bins. -->
            <div class="field outliers" title="Leave out rounds whose {globalSite ? '' : 'score, '}coins or medals fall outside these ranges">Outliers
              <div class="outlier-grid">
                <span></span><span class="sub">Lowest</span><span class="sub">Highest</span>
                {#each outliers as [stat, label, lo, hi, step] (stat)}
                  <span>{label}</span>
                  {#each [lo, hi] as k (k)}
                    <input type="number" min="0" {step} inputmode="numeric" placeholder="Any" aria-label="{k.startsWith('min') ? 'Lowest' : 'Highest'} {stat}"
                      disabled={otherSet(stat)} title={otherSet(stat) ? 'One range at a time on the global site: clear the other first' : undefined}
                      value={filter[k]} oninput={e => setBound(k)(e.target.value)}>
                  {/each}
                {/each}
              </div>
              <p class="sub outlier-note">Rounds outside a range are left out. Coins are {filter.net === '1' && filter.coins !== 'medals' ? 'net ' : ''}{filter.coins === 'final' ? 'final' : 'base'} coins;
                the medal range only judges Tsums that earn medals.</p>
              {#if globalSite}
                <p class="sub outlier-note">Rounds are kept in 2 % wide bins, so a range keeps or leaves out whole bins, by their rounds' average.
                  The lowest, highest and spread are then estimates. One range at a time.</p>
              {:else}
                <label class="outlier-check"><input type="checkbox" checked={filter.incomplete === '1'}
                  onchange={e => set({incomplete: e.target.checked ? '1' : ''})}> Include incomplete rounds</label>
                <p class="sub outlier-note">Incomplete rounds have no Tsum, or a score, coins, time or (for a Tsum that earns medals) medals that could not be read.</p>
              {/if}
              {#if boundsSet}<button type="button" class="btn" onclick={clearOutliers}>Clear ranges</button>{/if}
            </div>
          </div>
        </details>
      </div>
{/snippet}

<aside class="rail" class:open aria-label="Filters and sections" bind:this={rail} bind:offsetHeight={railH}>
  <div class="panel rail-panel">
    <div class="rail-head">
      <!-- Narrow: the filters in force as one line, a tap opens them. -->
      <button type="button" class="rail-line" aria-haspopup="dialog" aria-expanded={String(open)} title="Change the filters" onclick={() => (open = true)}>
        <span class="sub">Showing</span>
        {#each line as part, i (i)}{#if i}<span class="sep" aria-hidden="true">{' · '}</span>{/if}<span class:set={part.set}>{part.text}</span>{/each}
      </button>
      <!-- Wide: the same as chips over the column. -->
      <div class="chips">
        {#each chips as c (c.label)}
          <span class="chip" class:set={c.clear}>
            <button type="button" class="chip-open" title="Change this filter" onclick={() => openField(c.key)}>{c.label}</button>
            {#if c.clear}<button type="button" class="chip-x" title="Remove this filter" aria-label="Remove {c.label}" onclick={c.clear}>×</button>{/if}
          </span>
        {/each}
      </div>
      {#if resettable}<button type="button" class="linkish rail-reset" title="Every filter back to its default (the primary stat stays)" onclick={reset}>Reset</button>{/if}
    </div>
    {#if wide}
      <div class="rail-body" id="rail-body">
        {@render fields()}
        <div class="filter-actions">
          <button type="button" class="btn" onclick={reset}>Reset</button>
        </div>
      </div>
    {/if}
    <nav class="jump" aria-label="Stats sections" bind:this={nav}>
      {#each jumps as [id, label] (id)}
        <button type="button" aria-current={String(id === current)} onclick={() => jump(id)}>{label}</button>
      {/each}
    </nav>
  </div>
  {#if !wide && !open}
    <button type="button" class="btn primary filters-fab" aria-haspopup="dialog" onclick={() => (open = true)}>
      Filters{#if setCount}<span class="count" aria-label="{setCount} set">{setCount}</span>{/if}</button>
  {/if}
  {#if !wide && open}
    <!-- The sheet: in the top layer (lib/popup.js), over a backdrop that closes it. -->
    <div class="sheet-layer" use:popup role="presentation">
      <div class="sheet-backdrop" role="presentation" onclick={() => (open = false)}></div>
      <div class="rail-body sheet" id="rail-body" role="dialog" aria-modal="true" aria-label="Filters">
        <div class="sheet-head">
          <span class="sheet-grip" aria-hidden="true"></span>
          <h2>Filters</h2>
          {#if resettable}<button type="button" class="linkish sheet-reset" title="Every filter back to its default (the primary stat stays)" onclick={reset}>Reset</button>{/if}
          <button type="button" class="btn quiet sheet-close" aria-label="Close" title="Close (Esc)" onclick={() => (open = false)}>✕</button>
        </div>
        <div class="sheet-body">{@render fields()}</div>
        <div class="sheet-foot">
          <button type="button" class="btn primary rail-done" onclick={() => (open = false)}>{rounds === null ? 'Show the figures' : `Show ${fmt(rounds)} ${rounds === 1 ? 'round' : 'rounds'}`}</button>
        </div>
      </div>
    </div>
  {/if}
</aside>
