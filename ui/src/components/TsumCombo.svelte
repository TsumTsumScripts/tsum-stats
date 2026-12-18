<!-- A text box with a list of suggestions right under it, in place of the browser's
     <datalist>, whose popup the browser places itself and can leave away from its box.
     The list is above the whole page (lib/popup.js).
     options: [{value, sub, id}]. onpick(text, id) is called when a suggestion is
     chosen (id: its Tsum, so two Tsums with one name stay apart), and on Enter or
     shortly after typing; it returns true when it took the text, which then clears
     the box. Typing alone takes only the whole name of the one suggestion left, and
     Enter takes a suggestion when the text names one, else the raw text only when
     nothing is suggested (a full id, the other game's name): a part of several
     names ("jack") waits for a pick, and is never taken as an id. -->
<script>
  import {popup} from '../lib/popup.js';
  import {debounce} from '../lib/util.js';

  let {options, onpick, id = undefined, placeholder = '', label = undefined, wrapClass = ''} = $props();
  let input = $state();
  let text = $state('');
  let open = $state(false);
  let active = $state(-1);

  const shown = $derived.by(() => {
    const q = text.trim().toLowerCase();
    return q ? options.filter(o => o.value.toLowerCase().includes(q)) : options;
  });

  function take(t, id = undefined) {
    if (!onpick(t, id)) return false;
    text = '';
    open = false;
    active = -1;
    input.blur();
    return true;
  }
  const takeOption = o => take(o.value, o.id);
  // While typing, only a name no other suggestion shares: a part of several names, or an id, waits for a pick or Enter.
  const takeSoon = debounce(() => {
    const q = text.trim().toLowerCase();
    if (shown.length === 1 && shown[0].value.toLowerCase() === q) takeOption(shown[0]);
  }, 250);

  /** Enter with no row highlighted: the one suggestion named or left, the raw text when none is suggested, else nothing. */
  function enter() {
    const q = text.trim().toLowerCase();
    const named = shown.filter(o => o.value.toLowerCase() === q);
    if (named.length === 1) return takeOption(named[0]);
    if (named.length > 1) return false;
    if (shown.length === 1) return takeOption(shown[0]);
    return !shown.length && take(text.trim());
  }

  function key(e) {
    // The Enter that confirms an IME conversion (Safari sends it as a plain Enter) is not a pick.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      open = true;
      active = shown.length ? (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length : -1;
      document.getElementById(`${listId}-${active}`)?.scrollIntoView({block: 'nearest'});
    } else if (e.key === 'Enter') {
      const taken = open && active >= 0 && shown[active] ? takeOption(shown[active]) : enter();
      // A list left to pick from stays open.
      if (!taken) open = shown.length > 1;
    } else if (e.key === 'Escape') {
      // An open list takes the Esc: what it is in (the filters sheet) closes on the next one.
      if (open && shown.length) e.preventDefault();
      open = false;
    }
  }

  const listId = `combo-${Math.random().toString(36).slice(2, 8)}`;
</script>

<div class="combo {wrapClass}">
  <input {id} class="search" role="combobox" aria-expanded={String(open && shown.length > 0)} aria-controls={listId}
    aria-label={label} {placeholder} autocomplete="off" bind:this={input} bind:value={text}
    onfocus={() => (open = true)} onblur={() => (open = false)}
    oninput={() => { open = true; active = -1; takeSoon(); }} onkeydown={key}>
  {#if open && shown.length}
    <!-- mousedown, not click: the box would lose focus first and close the list. -->
    <ul class="combo-list" id={listId} role="listbox" use:popup={{align: 'stretch'}}>
      {#each shown as o, i (o.id ?? o.value)}
        <li id="{listId}-{i}" role="option" aria-selected={String(i === active)} class:active={i === active}
          onmousedown={e => { e.preventDefault(); takeOption(o); }}>
          <span>{o.value}</span>{#if o.sub}<span class="sub">{o.sub}</span>{/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>
