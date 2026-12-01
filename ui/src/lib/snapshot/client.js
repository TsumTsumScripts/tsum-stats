// The page's side of a snapshot: it is one when the exported index.html says
// so, and then api() is answered by the engine in a worker instead of the server.
// The GAP Companion viewer is one too, with its data from Companion (lib/companion.js).
import {companionExpired, companionRenew, companionSession, Gate, isCompanion, isPublic, isShared, publicSession} from '../companion.js';

/** True on a published snapshot; the live server's page has no such tag. */
export const isSnapshot = () => document.querySelector('meta[name="tsum-snapshot"]') !== null;

let worker;
let seq = 0;
const pending = new Map();

function start() {
  worker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
  worker.onmessage = ({data: {id, ok, value, error}}) => {
    const {resolve, reject} = pending.get(id);
    pending.delete(id);
    if (ok) resolve(value);
    else reject(new Error(error));
  };
  if (isCompanion()) return companionSession().then(({base, headers}) => send({base, headers}));
  if (isPublic()) return publicSession().then(({base}) => send({base, limit: true}));
  return send({base: new URL('data/snapshot/', document.baseURI).href});
}

let ready;
function send(message) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, {resolve, reject});
    worker.postMessage({id, ...message});
  });
}

// What a call answers once the page is replaced by why it can't go on: nothing, ever (the page
// that asked is gone, and an error would only reach the console).
const gone = new Promise(() => {});

/** api() for a snapshot: same routes and parameters, answered in the browser. */
export async function snapshotApi(path, params) {
  ready ??= start();
  await ready;
  try {
    return await send({path, params});
  } catch (e) {
    if (e.message !== 'companion-expired') throw e;
    // A share link's hour ran out: redeem the link again (once for every call waiting), give the
    // worker the new token (it keeps the months it loaded), and try the call once more. A link
    // turned off or expired meanwhile ends here, with the reason in place of the page.
    if (isShared()) {
      let headers;
      try {
        ({headers} = await companionRenew());
      } catch (g) {
        // The link is over (gone or paused): say so in place of the page. Out of reach or busy:
        // keep the page and the session, and let this call fail like any other.
        if (g instanceof Gate && (g.reason === 'share-gone' || g.reason === 'share-paused')) {
          companionExpired(g.reason);
          return gone;
        }
        throw g;
      }
      await send({headers});
      try {
        return await send({path, params});
      } catch (again) {
        // Refused with a fresh token: the link ended in between. Any other error is just this call's.
        if (again.message !== 'companion-expired') throw again;
        companionExpired('share-gone');
        return gone;
      }
    }
    // The owner's token ran out (12 h) or the app was unlinked: say so in place of the page.
    companionExpired();
    return gone;
  }
}
