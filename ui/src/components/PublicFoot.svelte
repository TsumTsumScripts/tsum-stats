<!-- A public page's foot (tsumstats.page, lib/companion.js isPublic): fan-made, the privacy notice,
     and a report form sent through the site's Worker (gap-companion docs/PAGES.md § Public pages).
     Never names GAP Companion. -->
<script>
  import {publicName} from '../lib/companion.js';

  const KINDS = [
    ['impersonation', 'Pretends to be someone else'],
    ['offensive', 'Offensive name or title'],
    ['personal', 'Shows my personal information'],
    ['other', 'Something else'],
  ];
  let open = $state(false);
  let kind = $state('impersonation');
  let text = $state('');
  let state = $state('');  // '' | sending | sent | failed

  async function send(e) {
    e.preventDefault();
    if (state === 'sending') return;
    state = 'sending';
    try {
      const res = await fetch('/page-report', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: publicName(), kind, text: text.slice(0, 500)}),
      });
      state = res.status === 202 ? 'sent' : 'failed';
    } catch {
      state = 'failed';
    }
  }
</script>

<div class="public-foot">
  <p>A fan-made page, not affiliated with Disney or LINE. · <a href="/privacy">Privacy</a> · <button type="button" class="linkish" onclick={() => (open = !open)} aria-expanded={open}>Report this page</button></p>
  {#if open}
    {#if state === 'sent'}
      <p role="status">Thanks. The report was sent.</p>
    {:else}
      <form class="report" onsubmit={send}>
        <label>What's wrong?
          <select bind:value={kind}>
            {#each KINDS as [value, label] (value)}<option {value}>{label}</option>{/each}
          </select>
        </label>
        <label>Details (optional)
          <textarea bind:value={text} maxlength="500" rows="3"></textarea>
        </label>
        <button type="submit" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Send report'}</button>
        {#if state === 'failed'}<p role="alert">Couldn't send it. Try again in a minute.</p>{/if}
      </form>
    {/if}
  {/if}
</div>

<style>
  .public-foot { margin-top: 24px; text-align: center; font-size: 12px; color: var(--muted); }
  .public-foot a, .linkish { color: inherit; text-decoration: underline; }
  .linkish { background: none; border: 0; padding: 0; font: inherit; cursor: pointer; }
  .report { display: grid; gap: 8px; max-width: 26rem; margin: 8px auto 0; text-align: left; }
  .report label { display: grid; gap: 4px; }
  .report select, .report textarea { font: inherit; }
  .report button { justify-self: start; }
</style>
