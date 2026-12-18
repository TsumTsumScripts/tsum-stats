<!-- The bar over the charts while Tsums are picked: who is in view, and the ways back out. -->
<script>
  import TsumChip from '../../components/TsumChip.svelte';
  import TsumCombo from '../../components/TsumCombo.svelte';
  import {fmt} from '../../lib/util.js';

  // played: [{tsum, rounds}], the Tsums the box suggests (those not in view yet).
  // pageLink: the Tsum page for the one picked Tsum, or null while comparing.
  let {picked, played, canBack, nameOf, colorOf, addTsum, dropTsum, matchTsum, clear, pageLink = null} = $props();

  const options = $derived(played.filter(t => !picked.includes(t.tsum))
    .map(t => ({value: nameOf(t.tsum), sub: `${fmt(t.rounds)} rounds`, id: t.tsum})));
  function add(typed, picked = undefined) {
    const id = picked || matchTsum(typed);
    if (!id) return false;
    addTsum(id);
    return true;
  }
</script>

<!-- The Tsums first, so a phone can read which are in view; the ways out after them. -->
<div class="panel focus-bar">
  <span class="sub focus-label">{picked.length > 1 ? `Comparing ${picked.length}` : 'Focused on'}</span>
  <span class="focus-tsums">
    {#each picked as id (id)}
      <TsumChip {id} name={nameOf(id)} color={colorOf(id)} onremove={picked.length > 1 ? () => dropTsum(id) : null} />
    {/each}
  </span>
  <TsumCombo {options} onpick={add} wrapClass="focus-add" placeholder="+ Compare with…" label="Add a Tsum to compare" />
  <span class="spacer"></span>
  {#if canBack}
    <button type="button" class="btn back" title="The Tsums you had before (the browser's Back does the same)" aria-label="Back" onclick={() => history.back()}>←</button>
  {/if}
  {#if pageLink}<a class="btn go" href={pageLink} title="Skill levels, settings, rank and best rounds for this Tsum">Tsum page →</a>{/if}
  <button type="button" class="btn primary" title="Show every Tsum again (Esc)" aria-label="All Tsums" onclick={clear}>✕<span class="focus-wide"> All Tsums</span></button>
</div>
