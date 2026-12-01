// Runs the snapshot engine off the page's thread: the page posts a route and
// its parameters, and gets the server's answer back. It also keeps the months
// it has loaded, so a filter change does not fetch or parse them again.
import {createEngine} from './engine.js';

let engine;

// headers: the GAP Companion viewer's token (lib/companion.js); a published snapshot has none.
self.onmessage = async ({data: {id, base, headers, path, params}}) => {
  try {
    if (base) {
      engine = createEngine({
        async json(name) {
          const res = await fetch(new URL(name, base), headers ? {headers} : undefined);
          if (res.status === 401 && headers) throw new Error('companion-expired');
          if (!res.ok) throw new Error(`${name}: ${res.status}`);
          return res.json();
        },
      });
      self.postMessage({id, ok: true});
    } else {
      self.postMessage({id, ok: true, value: await engine.call(path, params)});
    }
  } catch (e) {
    self.postMessage({id, ok: false, error: e.message});
  }
};
