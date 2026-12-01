// Runs the snapshot engine off the page's thread: the page posts a route and
// its parameters, and gets the server's answer back. It also keeps the months
// it has loaded, so a filter change does not fetch or parse them again.
//
// In the GAP Companion viewer and on a public page the files come from a program the viewer may not trust (a share
// link shows them to anyone): only a page's own file names are fetched, a busy server (429) is
// waited for, and a file is read up to MAX_BYTES (a small gzip file can unpack to gigabytes).
import {createEngine} from './engine.js';

// Real month files unpack to about 4x their gzip size, and Companion takes at most 16 MB gzip a file.
const MAX_BYTES = 64 * 1024 * 1024;
const wait = ms => new Promise(r => setTimeout(r, ms));

let engine;
let headers; // the GAP Companion viewer's token (lib/companion.js); a published snapshot has none
let limited = false; // files from someone else's program (the Companion viewer, a public page): read up to MAX_BYTES

/** The body as JSON, refusing one past `max` bytes as it streams in. */
async function readJson(res, name, max) {
  if (!max || !res.body) return res.json();
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new Error(`${name}: too large`);
    }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks).text());
}

function loader(base) {
  return {
    async json(name) {
      // A file name, never a URL or a path: one from another host would get the token.
      if (typeof name !== 'string' || /[:/\\]|\.\./.test(name)) throw new Error('bad file name');
      let res;
      for (const pause of [0, 2000, 5000, 15000]) {
        if (pause) await wait(pause);
        res = await fetch(new URL(name, base), headers ? {headers} : undefined);
        if (res.status !== 429) break;
      }
      if (res.status === 401 && headers) throw new Error('companion-expired');
      if (!res.ok) throw new Error(`${name}: ${res.status}`);
      return readJson(res, name, limited ? MAX_BYTES : 0);
    },
  };
}

// {base, headers}: start (or start again) on these files; {headers}: a new token for the same
// files, keeping what is loaded; {path, params}: a route to answer.
self.onmessage = async ({data: {id, base, headers: h, limit, path, params}}) => {
  try {
    if (base) {
      headers = h;
      limited = !!h || !!limit;
      engine = createEngine(loader(base));
      self.postMessage({id, ok: true});
    } else if (h) {
      headers = h;
      self.postMessage({id, ok: true});
    } else {
      self.postMessage({id, ok: true, value: await engine.call(path, params)});
    }
  } catch (e) {
    self.postMessage({id, ok: false, error: e.message});
  }
};
