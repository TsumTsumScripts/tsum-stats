<!-- A published snapshot's footnote: when it was taken. On a public page (tsumstats.page), when it
     was last updated, with no word of GAP Companion. In the GAP Companion viewer, it says so;
     opened from a share link, it says the stats were shared through GAP Companion, until when the
     link works, and where to report the page. -->
<script>
  import {onMount} from 'svelte';
  import {isCompanion, isPublic, isShared, publicRuleNotes, shareExpiresAt} from '../lib/companion.js';
  import {api, fmt} from '../lib/util.js';

  const companion = isCompanion();
  const pub = isPublic();
  // What the site coarsened on every public page, if anything.
  const ruleNotes = pub ? publicRuleNotes() : [];
  const shared = isShared();
  // GAP Companion's support page, which takes reports of a shared page.
  const REPORT = 'https://www.gapapp.app/companion/support.html';

  let status = $state.raw(null);
  onMount(async () => { status = await api('status'); });

  const day = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'});
  // A date from the data: one that doesn't parse shows as a dash instead of breaking the page.
  const dayOf = v => {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '—' : day.format(d);
  };
  const until = shared ? shareExpiresAt() : null;
</script>

{#if pub}
  <p class="global-note" title="This player's stats, updated as they publish them.">
    {#if status}Updated {dayOf(status.generatedAt)}{#if status.rounds != null}{' · '}{fmt(status.rounds)} rounds{/if}{:else}Tsum Tsum Stats{/if}{#if ruleNotes.length}{' · '}{ruleNotes.join(' · ')}{/if}
  </p>
{:else if shared}
  <p class="global-note" title="Someone shared their stats with you through GAP Companion. The page updates as they publish, until the link expires or they turn it off.">
    <!-- {' · '}: Svelte trims the spaces at a block's edge. -->
    Shared from GAP Companion{#if status}{' · '}updated {dayOf(status.generatedAt)} · {fmt(status.rounds)} rounds{/if}{#if until}{' · '}link works until {dayOf(until)}{/if}{' · '}<a href={REPORT} target="_blank" rel="noopener noreferrer">Report this page</a>
  </p>
{:else}
  <p class="global-note" title={companion ? 'Your stats as Tsum Tsum Stats last published them to GAP Companion.' : "A copy of the player's stats taken at that time; it does not update by itself."}>
    {#if status}{companion ? 'GAP Companion' : 'Snapshot'} · {dayOf(status.generatedAt)} · {fmt(status.rounds)} rounds{:else}{companion ? 'GAP Companion' : 'Snapshot'}{/if}
  </p>
{/if}
