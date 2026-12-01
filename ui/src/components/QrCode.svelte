<!-- A QR code of `text`, drawn as one SVG path. Dark on white in every theme, with the 4-module
     quiet zone around it, so phone cameras and GAP Companion's scanner read it. The encoder (uqr)
     loads only when a code is shown, so it stays out of the page's main bundle. -->
<script>
  let {text, size = 168, label = 'QR code'} = $props();
  // {n, d}: modules per side and the dark modules' path; undefined while it loads, null if it can't
  let qr = $state.raw(undefined);

  // One subpath per run of dark modules in a row: far shorter than one square per module.
  function pathOf(rows) {
    let d = '';
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (!row[x]) continue;
        let w = 1;
        while (row[x + w]) w++;
        d += `M${x} ${y}h${w}v1h-${w}z`;
        x += w - 1;
      }
    });
    return d;
  }

  $effect(() => {
    const t = text;
    let live = true;
    qr = undefined;
    import('uqr')
      .then(({encode}) => {
        if (!live) return;
        if (!t) return void (qr = null);
        const {data, size: n} = encode(t, {ecc: 'M', border: 0});
        qr = {n, d: pathOf(data)};
      })
      .catch(() => { if (live) qr = null; }); // no QR: the code beside it still works
    return () => { live = false; };
  });
</script>

{#if qr}
  <svg class="qr" role="img" aria-label={label} width={size} height={size}
    viewBox="-4 -4 {qr.n + 8} {qr.n + 8}" shape-rendering="crispEdges">
    <rect x="-4" y="-4" width={qr.n + 8} height={qr.n + 8} fill="#fff"/>
    <path d={qr.d} fill="#000"/>
  </svg>
{:else if qr === undefined}
  <div class="qr" style="width:{size}px;height:{size}px" aria-hidden="true"></div>
{/if}

<style>
  .qr { display: block; border-radius: 8px; background: #fff; }
</style>
