<!-- GAP Companion: link this computer to the player's Companion account with a code (typed, or
     its link scanned as a QR code, QrCode.svelte), then the stats' data is published there by
     itself (internal/stats/companion.go) and opens from Companion's Pages in the viewer
     (vite build --mode companion), for the player or anyone they send a share link. A change of
     choices turns those links off (Companion does, when what the page holds changes), so it asks
     first. -->
<script>
  import {onMount} from 'svelte';
  import QrCode from './QrCode.svelte';
  import {toast} from '../lib/ui.svelte.js';
  import {api, fmt} from '../lib/util.js';

  let dialog;
  let st = $state.raw(null);
  let devices = $state('anonymous'), collection = $state(true);
  let busy = $state(false);
  // Share links a change of choices would turn off: asked about before the change is sent, with
  // the choices the player made (pending), whatever the controls show meanwhile.
  let warn = $state(0);
  let checking = $state(false);
  let pending = null;
  const day = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
  const time = new Intl.DateTimeFormat(undefined, {timeStyle: 'short'});

  /** Takes a new state from the server; the choices are only copied while the player is not editing them. */
  export function update(s) {
    const first = !st;
    st = s;
    // Not while a change waits on the share-link question: a publish finishing meanwhile would put
    // the old choices back under the player's confirm.
    if ((first || s.phase === 'done') && !checking && !warn) { devices = s.devices; collection = s.collection; }
  }

  export async function open() {
    dialog.showModal();
    update(await api('companion'));
  }
  const close = () => dialog.close();

  async function post(path, body) {
    busy = true;
    try {
      const res = await fetch(`/api/stats/companion/${path}`, {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || `${res.status}`);
      st = data;
    } catch (e) {
      toast(e.message, 6000);
    } finally {
      busy = false;
    }
  }

  const link = () => post('link');
  const cancel = () => post('cancel');
  const publish = () => post('publish');
  const unlink = () => post('unlink');
  const send = choice => post('options', choice);
  async function choose() {
    const choice = {devices, collection};
    // Companion turns a page's share links off when what it holds changes: ask first.
    checking = true;
    let n = st?.shared ?? 0;
    try {
      n = (await api('companion/links')).shared ?? n;
    } catch {
      // Companion unreachable: the last count it gave
    } finally {
      checking = false;
    }
    if (n > 0) {
      pending = choice;
      warn = n;
    } else send(choice);
  }
  const change = () => { warn = 0; send(pending); pending = null; };
  const keep = () => { warn = 0; pending = null; devices = st.devices; collection = st.collection; };

  const working = $derived(st?.phase === 'publishing');
  // How often it publishes by itself, in the publisher's own numbers (CompanionState afterMin, busyMin).
  const per = m => (m % 60 ? `${m} minutes` : m === 60 ? 'hour' : `${m / 60} hours`);
  const schedule = $derived(st?.afterMin
    ? `While this program runs, it publishes by itself: within ${st.afterMin} minutes once your stats stop changing, and every ${per(st.busyMin)} while rounds keep coming.`
    : 'It publishes by itself when your stats change, while this program runs.');
  const kb = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

  onMount(() => { api('companion').then(update).catch(() => {}); });
</script>

<dialog bind:this={dialog}>
  <div class="panel share">
    <h2>GAP Companion</h2>
    {#if !st}
      <p class="sub">Loading…</p>

    {:else if !st.available}
      <p>GAP Companion is turned off for this computer (<code>--companion-url ""</code>).</p>
      <div class="filter-actions"><button type="button" class="btn" onclick={close}>Close</button></div>

    {:else if st.phase === 'linking' && st.code}
      <p>In GAP Companion, open <b>Devices</b>, press <b>+</b> (Link a device), then tap <b>Scan QR code</b> or type the code.
        Your phone's camera can scan it too.</p>
      <div class="link-pair">
        {#if st.linkUrl}<QrCode text={st.linkUrl} label="QR code to link this computer"/>{/if}
        <p class="link-code" aria-label="Link code {st.code}"><code>{st.code}</code></p>
      </div>
      <p class="sub">Or open <a href={st.linkUrl} target="_blank" rel="noopener">this link</a> where you are signed in to GAP Companion.
        Companion asks you to confirm “Link Tsum Tsum Stats?”.
        {#if st.codeUntil}The code works until {time.format(new Date(st.codeUntil))}.{/if}</p>
      <p class="sub" aria-live="polite">Waiting for you to confirm…</p>
      <div class="filter-actions">
        <button type="button" class="btn" onclick={cancel} disabled={busy}>Cancel</button>
      </div>

    {:else if !st.linked}
      <p>Keep a private copy of your stats in your GAP Companion account, to look at and share from your phone or any browser.</p>
      <p class="sub">{schedule}</p>
      <p class="sub">Only you can open it, from GAP Companion, unless you share it there with a link. Unlink deletes it and its links.</p>
      {#if st.phase === 'error'}<p class="error">{st.error}</p>{/if}
      {#if st.phase === 'linking'}<p class="sub" aria-live="polite">{st.message}…</p>{/if}
      <div class="filter-actions">
        <button type="button" class="btn primary" onclick={link} disabled={busy || st.phase === 'linking'}>Link this computer</button>
        <button type="button" class="btn" onclick={close}>Close</button>
      </div>

    {:else}
      <p class="sub" style="margin:0">Linked to GAP Companion. Open or share your stats there, under <b>Pages</b>.</p>
      {#if st.publishedAt}
        <p>Last published {day.format(new Date(st.publishedAt))}: {fmt(st.rounds)} rounds, {kb(st.bytes)}.</p>
      {:else if !working}
        <p>Nothing published yet. It starts in a moment.</p>
      {/if}
      <p class="sub" style="margin:0">{schedule} <b>Publish now</b> sends it at once.</p>

      <fieldset class="share-choices" disabled={working || busy || checking || warn > 0}>
        <label class="field"><span>Device names</span>
          <select bind:value={devices} onchange={choose}>
            <option value="anonymous">Hidden: “Device 1”, “Device 2”</option>
            <option value="hide">Not shown at all</option>
            <option value="keep">Shown as they are</option>
          </select></label>
        <label class="check"><input type="checkbox" bind:checked={collection} onchange={choose}> Include which Tsums I own (the Catalog)</label>
      </fieldset>

      {#if warn}
        <p class="error" role="alert">This turns off your {warn === 1 ? 'share link' : `${warn} share links`} in GAP Companion. People you sent {warn === 1 ? 'it' : 'them'} to can't open your stats any more.</p>
        <div class="filter-actions">
          <button type="button" class="btn primary" onclick={change}>Change and turn off</button>
          <button type="button" class="btn" onclick={keep}>Keep as it was</button>
        </div>
      {/if}
      {#if st.phase === 'error'}<p class="error">{st.error}</p>{/if}
      {#if working}<p class="sub" style="margin:0" aria-live="polite">{st.message}…</p>{/if}
      {#if st.phase === 'done' && st.message}<p class="sub" style="margin:0">{st.message}.</p>{/if}

      <div class="filter-actions">
        <button type="button" class="btn primary" onclick={publish} disabled={busy || working}>{working ? 'Publishing…' : 'Publish now'}</button>
        <button type="button" class="btn" onclick={close}>Close</button>
        <button type="button" class="btn" onclick={unlink} disabled={busy || working}>Unlink</button>
      </div>
    {/if}
  </div>
</dialog>

<style>
  .link-pair { display: grid; justify-items: center; gap: 10px; margin: 4px 0 8px; }
  .link-code { margin: 0; text-align: center; }
  .link-code code { font-size: 1.8em; letter-spacing: .08em; padding: 6px 14px; }
</style>
