<!-- A published snapshot's footnote: when it was taken. In the GAP Companion viewer, it says so. -->
<script>
  import {onMount} from 'svelte';
  import {isCompanion} from '../lib/companion.js';
  import {api, fmt} from '../lib/util.js';

  const companion = isCompanion();

  let status = $state.raw(null);
  onMount(async () => { status = await api('status'); });

  const day = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'});
</script>

<p class="global-note" title={companion ? 'Your stats as Tsum Tsum Stats last published them to GAP Companion.' : "A copy of the player's stats taken at that time; it does not update by itself."}>
  {#if status}{companion ? 'GAP Companion' : 'Snapshot'} · {day.format(new Date(status.generatedAt))} · {fmt(status.rounds)} rounds{:else}{companion ? 'GAP Companion' : 'Snapshot'}{/if}
</p>
