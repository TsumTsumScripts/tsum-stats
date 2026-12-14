<!-- A d3 chart box. draw(box, ...args) fills it and returns legend items; it
     runs again when args, the box size, the unit, the theme or the Tsum name language change. A copied
     card draws it again in its own box (box.cardDraw), from cardArgs when the
     page gives a shorter version of args for it. -->
<script>
  import {untrack} from 'svelte';
  import {MIN_BOX_H, setUnit} from '../lib/charts.js';
  import {names} from '../lib/names.svelte.js';
  import {theme} from '../lib/ui.svelte.js';

  let {draw, args, cardArgs = null, unit = 'coins', size = '', legend = $bindable([])} = $props();
  let box;
  let w = $state(0), h = $state(0);

  $effect(() => {
    const a = cardArgs ?? args;
    box.cardDraw = {redraw: target => a && (setUnit(unit), draw(target, ...a))};
  });

  $effect(() => {
    const a = args;
    theme.version;
    // Labels name Tsums (tsumName), read inside untrack: track the language here.
    names.lang;
    // A hidden or still-laying-out box is too small to draw in.
    if (!a || w < 120 || h < MIN_BOX_H) return;
    untrack(() => {
      setUnit(unit);
      legend = draw(box, ...a) ?? [];
    });
  });
</script>

<div class="chart {size}" bind:this={box} bind:clientWidth={w} bind:clientHeight={h}></div>
