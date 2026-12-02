// Builds the Tsum Tsum Stats site into ../web, which the tsum-stats binary embeds.
// `npm run dev` serves it with hot reload and sends /api to a running tsum-stats.
// `--mode global` builds the global site instead (global/CONTRACT.md §6): into
// ../global/site, tagged so api() reads data/global/; its dev server gets those
// files from global's `npm run dev` (wrangler dev on 127.0.0.1:8788).
// `--mode companion` builds the GAP Companion viewer: the snapshot page, into
// ../global/site/companion (served by the global site at /companion/), reading its
// data from the player's Companion account (lib/companion.js). Build it after the
// global site, which empties ../global/site (`npm run build:global` does both).
// `--mode public` builds tsumstats.page: the same viewer for a player's public page at
// /@<name>, reading /page-data/<name>/ from its own Worker (../page), into ../page/site.
import {execSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import {defineConfig, loadEnv} from 'vite';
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

// The tags that make the page a public page (tsumstats.page, lib/companion.js isPublic): a snapshot
// read from its own Worker. Never indexed; theme-boot.js from the root, since /@<name> is not a folder.
const publicSite = {
  name: 'tsum-public',
  transformIndexHtml: html => html
    .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' +
      '<meta name="tsum-snapshot" content="1">\n<meta name="tsum-public" content="1">\n' +
      '<meta name="robots" content="noindex, nofollow">\n<meta name="referrer" content="no-referrer">')
    .replace('<script src="theme-boot.js">', '<script src="/theme-boot.js">'),
};

// The themes in public/themes, named and ordered the way the binary lists them (Themes in
// internal/stats/site.go): `@name` in the file, else its name; `_` files are partials.
function builtThemes(skip = []) {
  const dir = new URL('./public/themes/', import.meta.url);
  const order = (readFileSync(new URL('../internal/stats/site.go', import.meta.url), 'utf8')
    .match(/var themeOrder = \[\]string\{([^}]*)\}/)?.[1].match(/"[^"]+"/g) || []).map(s => s.slice(1, -1));
  return readdirSync(dir)
    .filter(f => f.endsWith('.css') && !f.startsWith('_') && !skip.includes(f))
    .map(file => {
      const named = readFileSync(new URL(file, dir), 'utf8').slice(0, 1024).match(/@name[ \t]+([^\r\n*]+)/);
      const name = named ? named[1].trim() : file.slice(0, -4).replaceAll('-', ' ').replace(/^./, c => c.toUpperCase());
      return {file, name};
    })
    .map(t => ({...t, rank: order.includes(t.file) ? order.indexOf(t.file) : order.length}));
}

const ordered = list => list.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
  .map(({file, name}) => ({file, name}));

// The Companion viewer's Content-Security-Policy. Its data can come from someone else's program (a
// share link, gap-companion docs/PAGES.md), so it runs only this site's own script files and
// reaches only its own files, GAP Companion's API and the Tsum art host. Sent as a header (global build's _headers, which also covers
// the worker), and as a <meta> in the page for a host that drops headers.
// The public page's is the same with no Companion API: it reads only its own origin.
function companionCsp(api = new URL(loadEnv('companion', process.cwd(), 'VITE_').VITE_COMPANION_API || 'https://companion.gapapp.app').origin) {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "worker-src 'self'",
    // Svelte sets style attributes.
    "style-src 'self' 'unsafe-inline'",
    // Fonts are this site's own copies (public/fonts, tools/self-host-fonts.js).
    "font-src 'self' data:",
    "img-src 'self' data: blob: https://tsum-assets.gapscripts.app",
    `connect-src 'self'${api ? ' ' + api : ''} https://tsum-assets.gapscripts.app`,
    "manifest-src 'self'",
    // html-to-image resolves a stylesheet's URLs with a <base> of that (same-origin) sheet.
    "base-uri 'self'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

// The viewer's policy as a <meta>, in builds only (vite dev serves its own scripts).
const companionCspMeta = {
  name: 'tsum-companion-csp',
  apply: 'build',
  transformIndexHtml: html => html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${companionCsp()}">`),
};

const publicCspMeta = {
  name: 'tsum-public-csp',
  apply: 'build',
  transformIndexHtml: html => html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${companionCsp('')}">`),
};

// tsumstats.page's _headers and robots.txt. Nothing on the site is indexed: every answer says so,
// and robots.txt blocks nothing, since a blocked crawler never sees the noindex.
const publicFiles = {
  name: 'tsum-public-files',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: '_headers',
      source: [
        '# Built by ui/vite.config.js (public mode): see companionCsp there.',
        '/*',
        `  Content-Security-Policy: ${companionCsp('')}; frame-ancestors 'none'`,
        '  X-Content-Type-Options: nosniff',
        '  Referrer-Policy: no-referrer',
        '  X-Robots-Tag: noindex, nofollow, noarchive',
        '',
      ].join('\n'),
    });
    this.emitFile({type: 'asset', fileName: 'robots.txt', source: 'User-agent: *\nDisallow:\n'});
  },
};

// The global site's _headers (Workers static assets apply it; /companion/* never reaches the
// Worker): the viewer's policy as a real header, plus what a meta can't say (frame-ancestors).
const globalHeaders = {
  name: 'tsum-global-headers',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: '_headers',
      source: [
        '# Built by ui/vite.config.js (global mode). The GAP Companion viewer: see companionCsp there.',
        '/companion/*',
        `  Content-Security-Policy: ${companionCsp()}; frame-ancestors 'none'`,
        '  X-Content-Type-Options: nosniff',
        '  Referrer-Policy: no-referrer',
        '  X-Robots-Tag: noindex',
        '',
      ].join('\n'),
    });
  },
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
      const added = builtThemes(listed.map(t => t.file));
      const ranks = new Map(builtThemes().map(t => [t.file, t.rank]));
      const themes = ordered([...listed.map(t => ({...t, rank: ranks.get(t.file)})), ...added]);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(themes));
    });
  },
};

export default defineConfig(({mode}) => {
  const global = mode === 'global', companion = mode === 'companion', pub = mode === 'public';
  return {
    plugins: [svelte(), ...(global ? [globalSite, globalHeaders] : companion ? [companionSite, companionCspMeta]
      : pub ? [publicSite, publicCspMeta, publicFiles] : [sourceThemes])],
    // __LOCAL_ONLY__ is false in the global build, so code behind it (the devices chip,
    // importing, the dialogs, Help) is folded away there instead of shipped unused.
    // __BUILT_THEMES__: the Companion viewer's themes, fixed at build time; it never takes a theme
    // list from the data it shows (lib/ui.svelte.js loadThemes).
    define: {
      __SITE_BUILD__: JSON.stringify(siteBuild()),
      __LOCAL_ONLY__: JSON.stringify(!global),
      __BUILT_THEMES__: JSON.stringify(companion || pub ? ordered(builtThemes()) : null),
    },
    // A public page is /@<name>, not a folder: its assets are found from the root.
    base: pub ? '/' : './',
    build: {
      outDir: global ? '../global/site' : companion ? '../global/site/companion' : pub ? '../page/site' : '../web',
      emptyOutDir: true,
      // Fixed names, so a --web-dir file can stand in for a built one. The public build's go in
      // pub/: it shares tsumstats.page with the global site, whose assets/app.js is another build
      // (a file the global site doesn't have reaches the pages' Worker, global/wrangler.jsonc).
      rollupOptions: {
        output: (dir => ({entryFileNames: `${dir}/app.js`, chunkFileNames: `${dir}/[name].js`, assetFileNames: a => (a.names?.[0]?.endsWith('.css') ? `${dir}/app.css` : `${dir}/[name][extname]`)}))(pub ? 'pub' : 'assets'),
      },
    },
    server: {
      proxy: global
        ? {'/data/global': {target: 'http://127.0.0.1:8788'}}
        : {'/api': {target: 'http://127.0.0.1:8090', ws: true}},
    },
  };
});
