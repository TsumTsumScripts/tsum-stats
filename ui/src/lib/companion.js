// The GAP Companion viewer (`vite build --mode companion`): the snapshot page with its data in the
// player's Companion account (internal/stats/companion.go publishes it). Two ways in:
// - the owner: Companion opens this page with ?c=<one-time code>, traded for a 12 h token
//   (gap-companion docs/PAGES.md); the code is dropped from the address, so a reload in the same
//   tab works and a copied address does not;
// - a share link (?s=<link>, § Share links there): anyone holding it, until it expires or its owner
//   turns it off. The link stays in the address (it is what gets passed on), and is traded for an
//   hour's token, renewed from the address as it runs out.
// Each keeps its own session in sessionStorage, so a share link never uses the owner's token, or
// the reverse. The snapshot worker reads the files with the token.

/** True on the viewer build. */
export const isCompanion = () => document.querySelector('meta[name="tsum-companion"]') !== null;

/**
 * True on tsumstats.page (`vite build --mode public`): a player's public page at /@<name>, read
 * from that site's own Worker (../page) with no token. It never names GAP Companion.
 */
export const isPublic = () => document.querySelector('meta[name="tsum-public"]') !== null;

/** The page's name from /@<name> ('' at the site's root or any other path). */
export const publicName = () => {
  const m = /^\/@([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(location.pathname);
  return m && m[1].length <= 30 ? m[1] : '';
};

let publicPage = null;

/** A public page's {base} for the snapshot worker; throws a Gate when there is none to show. */
export async function publicSession() {
  if (publicPage) return {base: publicPage.base};
  const name = publicName();
  if (!name) {
    // tsumstats.page/alice (typed without the @) means /@alice.
    // The site's own folders (and /privacy) are not names, nor are the global site's, which shares
    // the host (its /api and /companion).
    const bare = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/.exec(location.pathname.toLowerCase());
    const site = ['privacy', 'assets', 'data', 'fonts', 'img', 'themes', 'vendor', 'page-data', 'page-report', 'api', 'companion'];
    if (bare && !site.includes(bare[1]) && bare[1].length >= 3 && bare[1].length <= 30) {
      location.replace(`/@${bare[1]}${location.hash}`);
      throw new Gate('moving');
    }
    throw new Gate(location.pathname === '/privacy' ? 'privacy' : 'home');
  }
  const base = new URL(`/page-data/${name}/`, location.origin).href;
  let res;
  try {
    res = await fetch(base, {cache: 'no-cache'});
  } catch {
    throw new Gate('offline');
  }
  if (res.status === 404) throw new Gate('no-page');
  if (!res.ok) throw new Gate('unavailable');
  const body = await res.json();
  // Renamed, and its owner chose to send visitors on.
  if (typeof body.moved === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(body.moved)) {
    location.replace(`/@${body.moved}${location.hash}`);
    throw new Gate('moving');
  }
  publicPage = {base, updatedAt: body.updatedAt, rules: body.rules && typeof body.rules === 'object' ? body.rules : null};
  return {base};
}

/**
 * What the site's public rules changed on this page (page/src/rules.ts), as short phrases for its
 * note; [] when it shows everything.
 */
export function publicRuleNotes() {
  const r = publicPage?.rules;
  if (!r) return [];
  const out = [];
  if (r.time) out.push(`times to the ${r.time}`);
  if (r.rounded) out.push('figures rounded');
  if (r.lengthsRounded) out.push('round lengths rounded');
  if (Number.isInteger(r.delayHours)) out.push(`the last ${r.delayHours} h not shown`);
  if (r.devicesMerged) out.push('devices combined');
  if (Array.isArray(r.hidden) && r.hidden.length) out.push('some details hidden');
  if (r.noCollection) out.push('collection not shown');
  return out;
}

const API = (import.meta.env.VITE_COMPANION_API || 'https://companion.gapapp.app').replace(/\/+$/, '');
const KEY = 'tsum-stats.companion';
const SHARE_KEY = 'tsum-stats.companion.share';

/** The share link in the address (?s=; '' when it is empty), or null when there is none. */
const shareLink = () => new URL(location.href).searchParams.get('s');

/** True when this page was opened from a share link (an empty one too: it is a stranger's page). */
export const isShared = () => isCompanion() && shareLink() !== null;

/** Why the page can't show stats: a reason gate() words. */
class Gate extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const read = key => {
  try {
    return JSON.parse(sessionStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
};
const write = (key, s) => {
  try {
    if (s) sessionStorage.setItem(key, JSON.stringify(s));
    else sessionStorage.removeItem(key);
  } catch {
    // storage blocked: this load still works, a reload asks to open it again
  }
};

let current = null;

const session = () => ({base: current.data, headers: {Authorization: `Bearer ${current.token}`}});

async function post(path, body) {
  try {
    const res = await fetch(`${API}${path}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    return {res, body: await res.json().catch(() => ({}))};
  } catch {
    throw new Gate('offline');
  }
}

const wait = ms => new Promise(r => setTimeout(r, ms));

/**
 * Trades the share link for a token. again: this tab's own renewal (not counted as an open).
 * A busy link (429) is tried again a few times before the page says so.
 */
async function redeemShare(link, again) {
  let r;
  for (const pause of [0, 2000, 5000, 10000]) {
    if (pause) await wait(pause);
    r = await post('/v1/shares/redeem', again ? {share: link, again: true} : {share: link});
    if (r.res.status !== 429) break;
  }
  const {res, body} = r;
  // Only the server's own answers end the link; anything else (an outage, a deploy) may pass.
  if (res.status === 410) throw new Gate('share-gone');
  if (res.status === 403 && body.error === 'share-paused') throw new Gate('share-paused');
  if (res.status === 429) throw new Gate('busy');
  if (!res.ok) throw new Gate('unavailable');
  current = {
    token: body.token,
    data: new URL(body.data, `${API}/`).href,
    title: body.title,
    until: Date.now() + body.expiresIn * 1000, // local ms: when to renew
    share: link,
    shareExpiresAt: body.shareExpiresAt, // the server's ISO time: when the link itself ends
  };
  write(SHARE_KEY, current);
}

/**
 * The worker's {base, headers}: the page's data URL and its token. A share link uses this tab's
 * session for that same link, else redeems it. Otherwise ?c= is redeemed (and dropped from the
 * address bar), else this tab's owner session is used. Throws a Gate when there is none, or it was
 * refused.
 */
export async function companionSession() {
  const link = shareLink();
  if (link !== null) {
    // Only a session for this link: another link opened in this tab before is not this one.
    const live = s => s?.share === link && s.until > Date.now() + 30_000;
    if (live(current)) return session();
    const cached = read(SHARE_KEY);
    if (live(cached)) current = cached;
    else await redeemShare(link, false);
    return session();
  }
  const url = new URL(location.href);
  const code = url.searchParams.get('c');
  if (code) {
    url.searchParams.delete('c');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    const {res, body} = await post('/v1/pages/redeem', {code});
    if (!res.ok) throw new Gate(body.error === 'subscription-inactive' ? 'plan' : 'expired');
    // data is a path on the server this page called.
    current = {token: body.token, data: new URL(body.data, `${API}/`).href, title: body.title, until: Date.now() + body.expiresIn * 1000};
    write(KEY, current);
  }
  current ??= read(KEY);
  if (!current?.token || !(current.until > Date.now())) throw new Gate(current ? 'expired' : 'none');
  return session();
}

let renewing = null;
let renewedAt = 0;

/**
 * A share link's token ran out or was refused: redeems the link in the address again, once for
 * every call that asks meanwhile (and for one whose refusal arrives just after). Resolves the new
 * {base, headers}; rejects with a Gate (the link is gone or paused; the server busy or out of
 * reach), or 'expired' for the owner's session, which can't be renewed here.
 */
export function companionRenew() {
  const link = shareLink();
  if (link === null) return Promise.reject(new Gate('expired'));
  if (!renewing && current && Date.now() - renewedAt < 10_000) return Promise.resolve(session());
  renewing ??= redeemShare(link, true)
    .then(() => {
      renewedAt = Date.now();
      return session();
    })
    .finally(() => { renewing = null; });
  return renewing;
}

/** When the share link itself ends (ISO), for the page's note; null for the owner's session. */
export const shareExpiresAt = () => (isShared() ? current?.shareExpiresAt ?? null : null);

/** The session can't go on: forget it and say why in place of the page. */
export function companionExpired(reason = 'expired') {
  current = null;
  write(shareLink() !== null ? SHARE_KEY : KEY, null);
  gate(reason);
}

const OPEN = 'Open your stats from GAP Companion: on Devices, under Pages, tap Tsum Tsum Stats.';
const WORDS = {
  none: OPEN,
  expired: 'This view has expired. ' + OPEN,
  plan: "Your GAP Companion plan isn't active, so your stats can't be opened.",
  offline: "Couldn't reach GAP Companion. Check your connection, then open your stats again from GAP Companion.",
  'share-gone': 'This link has expired or was turned off. Ask the person who sent it for a new one.',
  'share-paused': "These shared stats aren't available right now.",
  busy: 'Many people are opening this link right now. Try again in a minute.',
  unavailable: "These shared stats can't be opened right now. Try again in a minute.",
};

// tsumstats.page's words: never GAP Companion, and nothing about whose page it was.
// tsumstats.page's privacy notice (/privacy), one paragraph a line.
const PRIVACY = [
  'Privacy on tsumstats.page',
  'Each page here shows the Tsum Tsum stats one player chose to publish, until they make it private. What a page shows is up to that player.',
  'This site sets no cookies and has no accounts. Your browser keeps your choices here (theme, language and other display settings) on your device only.',
  'Like any web server, the site\u2019s host (Cloudflare) sees your IP address and browser with each request. A sample of requests is logged to keep the site running and is deleted within a week. Nothing is sold or shared for advertising.',
  'Tsum art comes from the art server run by the same fan project; fonts are served by this site. Nothing loads from advertisers or trackers.',
  'A report you send keeps only the page name, the kind of problem and what you typed: nothing about you. Its request may appear in the sampled logs above, like any other.',
  'To have a page about you taken down, use Report this page at its foot.',
  'This is a fan-made site, not affiliated with Disney or LINE.',
];

const PUBLIC_WORDS = {
  home: 'Players\u2019 Tsum Tsum Stats pages live here, at tsumstats.page/@name. Ask a player for theirs.',
  'no-page': 'There is no page here. It may have been made private or renamed.',
  moving: 'Opening the page…',
  offline: "Couldn't load this page. Check your connection, then reload it.",
  unavailable: "This page can't be shown right now. Try again in a minute.",
};

/** Shows why there are no stats in place of the page. Text only: nothing here is markup. */
export function gate(reason) {
  if (isPublic() && reason === 'privacy') return gateWith(PRIVACY.slice(1), PRIVACY[0]);
  if (isPublic()) return gateWith(PUBLIC_WORDS[reason] ?? PUBLIC_WORDS.unavailable, 'Tsum Tsum Stats', true);
  // A share link's holder has no Companion to open it from: never tell them to.
  const words = shareLink() !== null
    ? {...WORDS, none: WORDS['share-gone'], expired: WORDS['share-gone'], plan: WORDS['share-paused'],
      offline: "Couldn't reach GAP Companion. Check your connection, then reload this page."}
    : WORDS;
  gateWith(words[reason] ?? words.none);
}

// Text only, never markup: a heading, then each paragraph; links: the privacy notice under it.
function gateWith(text, title = 'Tsum Tsum Stats', links = false) {
  const root = document.getElementById('app');
  const box = document.createElement('div');
  box.className = 'companion-gate';
  const h = document.createElement('h1');
  h.textContent = title;
  box.append(h);
  for (const line of Array.isArray(text) ? text : [text]) {
    const p = document.createElement('p');
    p.textContent = line;
    box.append(p);
  }
  if (links) {
    const p = document.createElement('p');
    const a = document.createElement('a');
    a.href = '/privacy';
    a.textContent = 'Privacy';
    p.append('A fan-made site, not affiliated with Disney or LINE. · ', a);
    box.append(p);
  }
  root.replaceChildren(box);
}

export {Gate};
