<!-- Head to head: a row per figure, a column per picked Tsum, the best in each
     row marked and a bar under each figure scaled to the row's largest. -->
<script>
  import Avatar from '../../components/Avatar.svelte';
  import {headToHead} from '../../lib/headToHead.js';

  // rows: the Tsum table's rows (each with .m, its medal figures). approx marks
  // the median and 90th percentile as estimates (the global site's). The figures
  // and the winners are lib/headToHead.js's, shared with the Discord app's card.
  let {rows, picked, coins, nameOf, colorOf, focusOn, dropTsum, approx = false} = $props();

  const card = $derived(headToHead({rows, picked, coins, approx}));
</script>

<div class="table-wrap">
  <table class="versus">
    <thead>
      <tr>
        <th></th>
        {#each card.heads as h (h.id)}
          <th class={h.leader ? 'leader' : null}>
            <span class="versus-tsum">
              <button type="button" class="linkish" title="{nameOf(h.id)} · focus on it" onclick={e => focusOn(h.id, e)}>
                <span class="tsum-cell">
                  <i class="sw" style:background={colorOf(h.id)}></i><Avatar id={h.id} name={nameOf(h.id)} />
                  <span class="versus-name">{nameOf(h.id) || 'Not identified'}</span>
                </span>
              </button>
              <button type="button" class="linkish dim" title="Take it out of the comparison" onclick={() => dropTsum(h.id)}>×</button>
            </span>
            <span class="sub">{h.note}</span>
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each card.body as row (row.label)}
        <tr>
          <th scope="row">{row.label}</th>
          {#each row.cells as c, i (i)}
            <td class={c.cls}><span>{c.text}</span>{#if c.bar !== null}<i class="bar" style:width="{c.bar}%"></i>{/if}</td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>
