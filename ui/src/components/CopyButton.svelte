<!-- With root() instead of from(), copies every section under it as one tall card.
     Copies a stat container to the clipboard as a compact image (lib/card.js).
     from() is the element whose figures the card shows; the page's card
     context adds the Tsum, the filters and the rounds. On a touch screen it
     shows the picture first, with Share, Copy and Save (each a tap of its own). -->
<script>
  import {tick} from 'svelte';
  import {cardImage, cardInfo, copyCard, previewFirst, saveImage} from '../lib/card.js';
  import {shared, toast} from '../lib/ui.svelte.js';
  import {tsumName} from '../lib/util.js';

  let {title, sub = '', from, root, label = '', cls = ''} = $props();
  const info = cardInfo();
  let busy = $state(false);
  let preview = $state(null); // {url, blob, file}: the picture the dialog shows
  let dialog = $state();

  async function copy() {
    if (!info || busy) return;
    busy = true;
    const i = info();
    const nameOf = id => tsumName(shared.catalog, id);
    const opts = {title, sub, from: from?.(), root: root?.(), info: i, nameOf, file: title.toLowerCase().replace(/\W+/g, '-')};
    try {
      if (previewFirst()) {
        const blob = await cardImage(opts);
        preview = {url: URL.createObjectURL(blob), blob, file: opts.file};
        await tick();
        dialog?.showModal();
      } else {
        await copyCard(opts);
      }
    } catch (e) {
      toast(`Could not draw the card: ${e.message}`, 6000);
    }
    busy = false;
  }

  const fileOf = p => new File([p.blob], `${p.file}.png`, {type: 'image/png'});
  const canShare = $derived(!!preview && !!navigator.canShare?.({files: [fileOf(preview)]}));
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.write && typeof ClipboardItem !== 'undefined';

  async function share() {
    try {
      await navigator.share({files: [fileOf(preview)], title});
    } catch (e) {
      if (e.name !== 'AbortError') toast(`Could not share: ${e.message}`, 6000);
    }
  }
  async function copyImage() {
    try {
      await navigator.clipboard.write([new ClipboardItem({'image/png': preview.blob})]);
      toast('Copied as an image');
    } catch {
      toast('This browser would not copy the image. Save it instead.', 6000);
    }
  }
  const save = () => saveImage(preview.blob, preview.file);
  function closed() {
    URL.revokeObjectURL(preview.url);
    preview = null;
  }
</script>

{#if info}
  <button type="button" class="btn copy-btn {label ? 'copy' : 'quiet'} {cls}" title="Copy as an image" aria-label="Copy {title} as an image" disabled={busy} onclick={copy}>
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="2"/></svg>{#if label}<span class="copy-label">{label}</span>{/if}
  </button>
  {#if preview}
    <dialog bind:this={dialog} class="card-preview" aria-label="{title} as a picture" onclose={closed}>
      <div class="panel">
        <img src={preview.url} alt="{title} as a picture">
        <div class="filter-actions">
          {#if canShare}<button type="button" class="btn primary" onclick={share}>Share</button>{/if}
          {#if canCopy}<button type="button" class="btn" onclick={copyImage}>Copy</button>{/if}
          <button type="button" class="btn" onclick={save}>Save</button>
          <button type="button" class="btn" onclick={() => dialog.close()}>Close</button>
        </div>
      </div>
    </dialog>
  {/if}
{/if}

<style>
  .card-preview .panel { max-width: min(92vw, 640px); }
  .card-preview img { display: block; width: 100%; height: auto; border-radius: 8px; margin-bottom: 10px; }
</style>
