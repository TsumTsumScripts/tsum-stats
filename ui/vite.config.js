// Builds the Tsum Tsum Stats site into ../web, which the tsum-stats binary embeds.
// `npm run dev` serves it with hot reload and sends /api to a running tsum-stats.
// `--mode global` builds the global site instead (global/CONTRACT.md §6): into
// ../global/site, tagged so api() reads data/global/; its dev server gets those
// files from global's `npm run dev` (wrangler dev on 127.0.0.1:8788).
// `--mode companion` builds the GAP Companion viewer: the snapshot page, into
// ../global/site/companion (served by the global site at /companion/), reading its
// data from the player's Companion account (lib/companion.js). Build it after the
// global site, which empties ../global/site (`npm run build:global` does both).
import {execSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import {defineConfig} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';

/**
 * What the page says it was built from, in its footer: the date and time (UTC,
 * to the minute, as a day may see several) and short hash of the commit, and
 * whether the working tree had changes besides. Without git (a source
 * download), when it was built.
 */
function siteBuild() {
  const git = cmd => execSync(`git ${cmd}`, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: {...process.env, TZ: 'UTC'}}).trim();
  try {
    return {
      date: git("log -1 --format=%cd '--date=format-local:%Y-%m-%d %H:%M'"),
      commit: git('rev-parse --short HEAD'),
      changed: git('status --porcelain') !== '',
    };
  } catch {
    return {date: new Date().toISOString().slice(0, 16).replace('T', ' '), commit: '', changed: false};
  }
}

// The tag that makes the page the global site (lib/global/client.js: isGlobal),
// early in <head> so index.html's theme script sees it.
const globalSite = {
  name: 'tsum-global',
  transformIndexHtml: html => html
    .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="tsum-global" content="1">')
    .replace('<title>Tsum Tsum Stats</title>', '<title>Tsum Tsum Global Stats</title>'),
};

// The tags that make the page the GAP Companion viewer: a snapshot (lib/snapshot/client.js)
// whose data comes from Companion (lib/companion.js). Never indexed, and never sending its
// address (with the one-time ?c= code) to the art host as a referrer.
const companionSite = {
  name: 'tsum-companion',
  transformIndexHtml: html => html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' +
    '<meta name="tsum-snapshot" content="1">\n<meta name="tsum-companion" content="1">\n' +
    '<meta name="robots" content="noindex">\n<meta name="referrer" content="no-referrer">'),
};

// In `npm run dev`, the running tsum-stats lists the themes built into it, which
// leaves out any added in public/themes since it was built. This adds those, named
// and ordered the way the next build will (Themes in internal/stats/site.go).
const sourceThemes = {
  name: 'source-themes',
  configureServer(server) {
    server.middlewares.use('/api/stats/themes', async (req, res, next) => {
      let listed;
      try {
        listed = await (await fetch('http://127.0.0.1:8090/api/stats/themes')).json();
      } catch {
        return next();
      }
      const dir = new URL('./public/themes/', import.meta.url);
      const order = (readFileSync(new URL('../internal/stats/site.go', import.meta.url), 'utf8')
        .match(/var themeOrder = \[\]string\{([^}]*)\}/)?.[1].match(/"[^"]+"/g) || []).map(s => s.slice(1, -1));
      const added = readdirSync(dir)
        .filter(f => f.endsWith('.css') && !f.startsWith('_') && !listed.some(t => t.file === f))
        .map(file => {
          const named = readFileSync(new URL(file, dir), 'utf8').slice(0, 1024).match(/@name[ \t]+([^\r\n*]+)/);
          const name = named ? named[1].trim() : file.slice(0, -4).replaceAll('-', ' ').replace(/^./, c => c.toUpperCase());
          return {file, name};
        });
      const rank = t => (order.includes(t.file) ? order.indexOf(t.file) : order.length);
      const themes = [...listed, ...added].sort((a, b) => rank(a) - rank(b) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(themes));
    });
  },
};

export default defineConfig(({mode}) => {
  const global = mode === 'global', companion = mode === 'companion';
  return {
    plugins: [svelte(), global ? globalSite : companion ? companionSite : sourceThemes],
    // __LOCAL_ONLY__ is false in the global build, so code behind it (the devices chip,
    // importing, the dialogs, Help) is folded away there instead of shipped unused.
    define: {__SITE_BUILD__: JSON.stringify(siteBuild()), __LOCAL_ONLY__: JSON.stringify(!global)},
    base: './',
    build: {
      outDir: global ? '../global/site' : companion ? '../global/site/companion' : '../web',
      emptyOutDir: true,
      // Fixed names, so a --web-dir file can stand in for a built one.
      rollupOptions: {
        output: {entryFileNames: 'assets/app.js', chunkFileNames: 'assets/[name].js', assetFileNames: a => (a.names?.[0]?.endsWith('.css') ? 'assets/app.css' : 'assets/[name][extname]')},
      },
    },
    server: {
      proxy: global
        ? {'/data/global': {target: 'http://127.0.0.1:8788'}}
        : {'/api': {target: 'http://127.0.0.1:8090', ws: true}},
    },
  };
});
