#!/usr/bin/env node
//
// Copies the themes' Google Fonts into ui/public/fonts/ and points the themes at the copies, so no
// page (the public one above all) sends its visitors to Google. For each `@import` of
// fonts.googleapis.com in ui/public/themes/*.css: fetch the CSS as a current browser gets it (woff2),
// keep the latin and latin-ext faces, download their files, write fonts/<name>.css, and replace the
// import with that file. Run it again after adding a theme that imports a Google font.
//
//   node tools/self-host-fonts.js
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const UI = path.join(__dirname, '..', 'ui', 'public');
const THEMES = path.join(UI, 'themes');
const FONTS = path.join(UI, 'fonts');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const IMPORT = /@import url\('(https:\/\/fonts\.googleapis\.com\/css2\?[^']+)'\);/;
const KEEP = new Set(['latin', 'latin-ext']);

async function main() {
  fs.mkdirSync(FONTS, {recursive: true});
  for (const file of fs.readdirSync(THEMES).filter(f => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(THEMES, file), 'utf8');
    const m = IMPORT.exec(css);
    if (!m) continue;
    // One CSS per distinct import, named by a hash of it (two themes may share one).
    const name = 'g-' + crypto.createHash('sha256').update(m[1]).digest('hex').slice(0, 10);
    const out = path.join(FONTS, name + '.css');
    if (!fs.existsSync(out)) {
      const res = await fetch(m[1], {headers: {'user-agent': UA}});
      if (!res.ok) throw new Error(`${file}: Google Fonts answered ${res.status}`);
      const google = await res.text();
      // Google's answer: "/* <subset> */ @font-face {...}" blocks.
      const faces = [...google.matchAll(/\/\* ([a-z-]+) \*\/\s*(@font-face \{[^}]+\})/g)].filter(([, subset]) => KEEP.has(subset));
      if (!faces.length) throw new Error(`${file}: no latin faces in Google's answer`);
      let own = `/* Self-hosted copy of ${m[1]} (tools/self-host-fonts.js): latin and latin-ext only. SIL Open Font License. */\n`;
      for (const [, subset, face] of faces) {
        const url = /url\((https:[^)]+\.woff2)\)/.exec(face)[1];
        const got = await fetch(url);
        if (!got.ok) throw new Error(`${file}: ${url} answered ${got.status}`);
        const font = Buffer.from(await got.arrayBuffer());
        const fname = crypto.createHash('sha256').update(font).digest('hex').slice(0, 16) + '.woff2';
        fs.writeFileSync(path.join(FONTS, fname), font);
        own += `/* ${subset} */\n${face.replace(url, fname)}\n`;
      }
      fs.writeFileSync(out, own);
      console.log(`${file}: ${faces.length} faces → fonts/${name}.css`);
    }
    fs.writeFileSync(path.join(THEMES, file), css.replace(m[0], `@import url('../fonts/${name}.css');`));
  }
}

main().catch(e => {
  console.error(e.message);
  process.exit(1);
});
