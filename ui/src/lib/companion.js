// The GAP Companion viewer (`vite build --mode companion`): the snapshot page with its data in the
// player's Companion account (internal/stats/companion.go publishes it). Companion opens this page
// with ?c=<one-time code>; the page trades it for a 12 h token (gap-companion docs/PAGES.md) and
// the snapshot worker reads the files with it. The token lives in sessionStorage, so a reload in
// the same tab works and a shared link does not.

/** True on the viewer build. */
export const isCompanion = () => document.querySelector('meta[name="tsum-companion"]') !== null;

const API = (import.meta.env.VITE_COMPANION_API || 'https://companion.gapapp.app').replace(/\/+$/, '');
const KEY = 'tsum-stats.companion';

/** Why the page can't show stats: a reason gate() words. */
class Gate extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const read = () => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
};
const write = s => {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    // storage blocked: this load still works, a reload asks to open it again
  }
};

let current = null;

/**
 * The worker's {base, headers}: the page's data URL and its token. Redeems ?c= first when the
 * address has one (and drops it from the address bar); else the token this tab already has.
 * Throws a Gate when there is neither, or it was refused.
 */
export async function companionSession() {
  const url = new URL(location.href);
  const code = url.searchParams.get('c');
  if (code) {
    url.searchParams.delete('c');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    let res, body;
    try {
      res = await fetch(`${API}/v1/pages/redeem`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({code})});
      body = await res.json().catch(() => ({}));
    } catch {
      throw new Gate('offline');
    }
    if (!res.ok) throw new Gate(body.error === 'subscription-inactive' ? 'plan' : 'expired');
    // data is a path on the server this page called.
    current = {token: body.token, data: new URL(body.data, `${API}/`).href, title: body.title, until: Date.now() + body.expiresIn * 1000};
    write(current);
  }
  current ??= read();
  if (!current?.token || !(current.until > Date.now())) throw new Gate(current ? 'expired' : 'none');
  return {base: current.data, headers: {Authorization: `Bearer ${current.token}`}};
}

/** The token was refused (it expired, or the app was unlinked): forget it and say so. */
export function companionExpired() {
  current = null;
  write(null);
  gate('expired');
}

const WORDS = {
  none: 'Open your stats from GAP Companion: on Devices, under Pages, tap Tsum Tsum Stats.',
  expired: 'This view has expired. Open your stats again from GAP Companion: on Devices, under Pages, tap Tsum Tsum Stats.',
  plan: "Your GAP Companion plan isn't active, so your stats can't be opened.",
  offline: "Couldn't reach GAP Companion. Check your connection, then open your stats again from GAP Companion.",
};

/** Shows why there are no stats in place of the page. Text only: nothing here is markup. */
export function gate(reason) {
  const root = document.getElementById('app');
  const box = document.createElement('div');
  box.className = 'companion-gate';
  const h = document.createElement('h1');
  h.textContent = 'Tsum Tsum Stats';
  const p = document.createElement('p');
  p.textContent = WORDS[reason] ?? WORDS.none;
  box.append(h, p);
  root.replaceChildren(box);
}

export {Gate};
