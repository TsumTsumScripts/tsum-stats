// The starter page: the device list, the chosen device's actions, the export,
// and the activity log. Talks only to /api/starter (internal/starter).
'use strict';

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

const state = {
  status: null,
  devices: [],
  current: '', // the chosen serial
  busy: false, // an action is running; one at a time, as in the terminal menu
  follow: null, // AbortController of the live service log
  dots: {}, // serial -> badge colour
  update: null, // GET /api/starter/update
  watch: null, // GET /api/starter/watch
};

// ------------------------------------------------------------------- the API

async function api(path) {
  const r = await fetch('/api/starter/' + path);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || r.statusText);
  return r.json();
}

function post(path, body, opts = {}) {
  return fetch('/api/starter/' + path, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), ...opts,
  });
}

// Reads an NDJSON action stream: each {log} line goes to onLine, the last
// {done} line is the verdict.
async function readStream(resp, onLine) {
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    return {ok: false, msg: err.message || resp.statusText};
  }
  const reader = resp.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '', verdict = {ok: false, msg: 'The action ended without a verdict.'};
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    buf += value;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.done) verdict = msg;
      else onLine(msg.log);
    }
  }
  return verdict;
}

// ------------------------------------------------------------- what to say

// The service state as a word, a tone and what to do next. Worded as the
// terminal menu's "Next:" line (bin/posix/gap-menu.sh menu_next_step).
function describe(d) {
  const hasApks = state.status?.hasApks;
  switch (d.service) {
    case 'running':
      return {tone: 'ok', next: 'Nothing to do: the service is up. Use the app on the device. After the device restarts, come back and press Start service again.'};
    case 'stopped':
      return {tone: 'warn', next: 'Press Start service. The app needs it running before a script can run.'};
    case 'not installed':
      return {tone: 'bad', next: hasApks
        ? 'Install the app (the APK in this bundle, or the latest published one), then press Start service.'
        : 'Press Install the latest APK, then Start service.'};
    case 'wrong ABI':
      return {tone: 'bad', next: `The installed app was built for another processor. Install the latest APK, which fetches the build for ${d.abi}, then press Start service.`};
    case 'unreadable':
      return {tone: 'bad', next: 'The device answered, but not in a way this tool could read. Refresh; if it stays like this, reconnect the device.'};
    case 'unauthorized':
      return {tone: 'bad', next: 'Look at the device and tap Allow on the "Allow USB debugging?" prompt, then Refresh.'};
    case 'offline':
      return {tone: 'bad', next: 'Press Reconnect, then Refresh. If it stays offline, restart the emulator, or unplug the phone and plug it in again.'};
    case 'busy':
      return {tone: '', next: 'An action is running on this device.'};
    default:
      return {tone: 'bad', next: `adb reports this device as "${d.state}". Put that right on the device, then Refresh.`};
  }
}

// How a device is told apart. Emulators left on their defaults all report the
// same model, so the port (or USB serial) is the name, and a known port range
// names the emulator family: MuMu 16384 + 32i, Nox 62001 then 62025 + i,
// MEmu 21503 + 10i. Ambiguous ports (5555, used by several) get no family.
function identity(d) {
  const model = d.model && d.model !== '-' ? d.model : '';
  let m = /^(?:127\.0\.0\.1|localhost):(\d+)$/.exec(d.serial);
  if (m) {
    const port = Number(m[1]);
    let family = 'Emulator';
    if (port >= 16384 && port < 16384 + 32 * 16 && (port - 16384) % 32 === 0) family = `MuMu #${(port - 16384) / 32 + 1}`;
    else if (port === 7555) family = 'MuMu';
    else if (port === 62001) family = 'Nox #1';
    else if (port >= 62025 && port < 62040) family = `Nox #${port - 62023}`;
    else if (port >= 21503 && port < 21503 + 10 * 16 && (port - 21503) % 10 === 0) family = `MEmu #${(port - 21503) / 10 + 1}`;
    return {name: family, badge: `port ${port}`, model};
  }
  if ((m = /^emulator-(\d+)$/.exec(d.serial))) return {name: 'Emulator', badge: `port ${Number(m[1]) + 1}`, model};
  if ((m = /^([\d.]+):(\d+)$/.exec(d.serial))) return {name: 'Wi-Fi device', badge: `${m[1]}:${m[2]}`, model};
  return {name: model || 'USB phone', badge: `USB ${d.serial.slice(-6)}`, model: model ? 'USB' : ''};
}

// "MuMu #1 (port 16384)", for log lines and dialogs.
const label = d => { const id = identity(d); return `${id.name} (${id.badge})`; };

// One colour per device, kept for the session, on every badge for it.
const BADGE_DOTS = ['#ffb454', '#9db4ff', '#ff8fab', '#5cc9a7', '#c9a3ff', '#7fd6e8'];
const dotOf = serial => {
  if (!(serial in state.dots)) state.dots[serial] = BADGE_DOTS[Object.keys(state.dots).length % BADGE_DOTS.length];
  return state.dots[serial];
};

function badge(d) {
  const b = el('span', {class: 'port-badge', title: d.serial}, identity(d).badge);
  b.style.setProperty('--badge-dot', dotOf(d.serial));
  return b;
}

const svcClass = d => ({running: 'svc--ok', stopped: 'svc--warn', busy: 'svc--busy'})[d.service] || (d.busy ? 'svc--busy' : 'svc--bad');
const usable = d => d.state === 'device';
const current = () => state.devices.find(d => d.serial === state.current);

// ------------------------------------------------------------------ rendering

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  n.append(...kids.filter(k => k !== null && k !== undefined));
  return n;
}

function renderStatus() {
  const s = state.status;
  const adb = s.adb;
  const line = $('#adb-line');
  line.hidden = adb.missing;
  line.textContent = adb.missing ? '' : `adb: ${adb.source}  ·  ${adb.path}`;
  $('#adb-card').hidden = !adb.missing;
  $$('[data-adb="revision"]').forEach(n => { n.textContent = adb.revision ? 'r' + adb.revision : ''; });
  $$('[data-adb="size"]').forEach(n => { n.textContent = adb.sizeMB || '8 to 16'; });
  $('#adb-older').hidden = !adb.older;
  $('#adb-older').textContent = adb.older ? `An older adb is on this computer, ${adb.older}; this tool wants r${adb.revision} or newer. Set GAP_ADB to use it anyway.` : '';
  $('#adb-warning').hidden = !adb.warning;
  $('#adb-warning').textContent = adb.warning || '';
  $('#channel-line').textContent = s.channel
    ? `Pre-release channel: ${s.channel}`
    : 'Published releases: the build made for this device, checked against its published checksum.';
  $('#update-btn').textContent = s.channel ? 'Install the latest pre-release APK' : 'Install the latest APK';
  $('#channel-summary').textContent = s.channel ? `on: ${s.channel}` : 'channel URL';
  $('#channel-url').value = s.channel || '';
  $('#collected-path').textContent = s.collected;
  renderAutostart(s.autostart);
  $('#foot').replaceChildren(
    `Tsum Tsum Starter ${s.starterVersion || ''}  ·  tsum-stats ${s.version}  ·  this folder: `, el('code', {}, s.bundle),
    '  ·  device storage: ', el('code', {}, s.storage), '  ·  ', el('a', {href: '/', target: '_blank', rel: 'noopener'}, 'Stats site'));
}

function renderDevices(scanning = false) {
  const list = $('#device-list');
  if (scanning && !state.devices.length) {
    list.replaceChildren(el('p', {class: 'scanning muted'}, 'Looking for devices …'));
    return;
  }
  if (!state.devices.length) {
    list.replaceChildren(el('div', {class: 'patch patch--surface empty'},
      el('h3', {}, 'No device found'),
      el('p', {class: 'small'}, 'Start your emulator, or plug the phone in with USB debugging turned on, then press Refresh.'),
      el('p', {class: 'small'}, 'Emulators are looked for on 127.0.0.1, the usual ports of MuMu, LDPlayer, Nox and MEmu. Another port: set GAP_EXTRA_PORTS before starting. Emulators on another computer: set GAP_REMOTE_HOSTS to its address.'),
      el('p', {class: 'small'}, 'Still missing one that is on and connected? Restart adb.'),
      el('div', {class: 'row'}, el('button', {class: 'patch patch--paper fbtn fbtn--sm', type: 'button', onclick: restartADB}, 'Restart adb'))));
    return;
  }
  list.replaceChildren(...state.devices.map(d => {
    const id = identity(d);
    const picked = d.serial === state.current;
    return el('button', {
      class: 'patch patch--surface device', type: 'button', 'aria-pressed': String(picked),
      'aria-label': `${label(d)}${id.model ? ', ' + id.model : ''}, service ${d.service}${picked ? ', selected' : ''}`,
      onclick: () => choose(d.serial),
    },
    el('span', {class: 'device__top'}, el('span', {class: 'device__model'}, id.name), badge(d)),
    el('span', {class: 'device__serial'}, [id.model, d.serial].filter(Boolean).join('  ·  ')),
    el('span', {class: 'device__meta'},
      el('span', {class: 'svc ' + svcClass(d)}, d.busy ? 'busy' : d.service),
      d.abi && d.abi !== '-' ? el('span', {class: 'abi'}, d.abi) : null));
  }));
}

async function renderDevice() {
  const d = current();
  $$('[data-device-part]').forEach(n => { n.hidden = !d; });
  if (!d) {
    $$('[data-needs-device]').forEach(n => { n.hidden = true; });
    return;
  }
  const {tone, next} = describe(d);
  const id = identity(d);
  $('#device-title').textContent = id.name;
  $('#device-sub').textContent = [id.model, d.serial, d.abi !== '-' ? d.abi : ''].filter(Boolean).join('  ·  ');
  $('#device-badge').replaceChildren(badge(d));
  $('#status-card').dataset.tone = tone;
  $('#status-text').textContent = d.busy ? 'busy' : d.service;
  $('#next-step').textContent = next;
  $('#service-actions').hidden = !usable(d);
  $('#offline-actions').hidden = d.state !== 'offline';
  $('#root-note').hidden = !usable(d);
  $$('[data-needs-device]').forEach(n => { n.hidden = !usable(d); });
  $('#all-devices-label').hidden = state.devices.filter(usable).length < 2;
  setBusy(state.busy);

  if (state.status.hasApks && usable(d)) {
    const {apks} = await api('apks?abi=' + encodeURIComponent(d.abi));
    $('#apk-select').replaceChildren(...apks.map(a => el('option', {value: a.name},
      a.name + (a.default ? '  (built for this device)' : a.universal ? '  (every ABI)' : ''))));
    $('#install-row').hidden = !apks.length;
  } else {
    $('#install-row').hidden = true;
  }
}

function setBusy(busy) {
  state.busy = busy;
  $$('[data-action], [data-delete], [data-update-apply], #export-btn, #refresh, #adb-restart').forEach(b => { b.disabled = busy; });
  renderWatch();
}

// ------------------------------------------------------------- the activity

function logLine(line) {
  const c = $('#console');
  const atEnd = c.scrollTop + c.clientHeight >= c.scrollHeight - 8;
  c.append(line + '\n');
  if (atEnd) c.scrollTop = c.scrollHeight;
}

function showVerdict(v) {
  $('#activity').hidden = false;
  const box = $('#verdict');
  box.hidden = !v.msg;
  box.dataset.ok = String(Boolean(v.ok));
  $('#verdict-text').textContent = (v.ok ? 'Done: ' : 'Problem: ') + v.msg;
  const open = $('#verdict-open');
  open.hidden = !v.path;
  open.dataset.path = v.path || '';
  open.textContent = v.path?.endsWith('.zip') ? 'Show the file' : 'Open the folder';
}

function startActivity(title) {
  const a = $('#activity');
  a.hidden = false;
  $('#verdict').hidden = true;
  logLine('');
  logLine('▸ ' + title);
}

// ------------------------------------------------------------- the actions

const LABELS = {
  start: 'Start service', restart: 'Restart service', stop: 'Stop service', log: 'Show service log',
  install: 'Install APK', update: 'Install the latest APK', 'add-source': 'Add the Tsum Tsum library',
  reconnect: 'Reconnect', reboot: 'Restart Android', 'restart-emulator': 'Restart the emulator',
  'copy-script': 'Copy the script log', 'copy-companion': 'Copy the GAP Companion log', 'import-stats': 'Import round stats into Stats',
  'delete-script': 'Delete the script log', 'delete-stats': 'Delete round stats',
};

async function runAction(action, options = {}) {
  const d = current();
  if (!d || state.busy) return;
  setBusy(true);
  const toLog = action === 'log';
  if (toLog) {
    $('#service-log').hidden = false;
    $('#service-log').textContent = '';
  } else {
    startActivity(`${LABELS[action] || action} on ${label(d)}`);
  }
  try {
    const resp = await post('action', {serial: d.serial, action, options});
    const v = await readStream(resp, toLog ? line => { $('#service-log').append(line + '\n'); } : logLine);
    if (toLog) {
      if (!$('#service-log').textContent) $('#service-log').textContent = '(the service log is empty)';
    } else {
      showVerdict(v);
      $('#activity').scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }
  } catch (e) {
    showVerdict({ok: false, msg: e.message});
  } finally {
    setBusy(false);
  }
  await refreshCurrent();
}

// The live service log runs beside other actions: it holds no device lock.
async function toggleFollow() {
  const btn = $('#follow-btn');
  if (state.follow) {
    state.follow.abort();
    return;
  }
  const d = current();
  if (!d) return;
  const out = $('#service-log');
  out.hidden = false;
  out.textContent = '';
  state.follow = new AbortController();
  btn.textContent = 'Stop following';
  try {
    const resp = await post('action', {serial: d.serial, action: 'follow'}, {signal: state.follow.signal});
    await readStream(resp, line => {
      const atEnd = out.scrollTop + out.clientHeight >= out.scrollHeight - 8;
      out.append(line + '\n');
      if (atEnd) out.scrollTop = out.scrollHeight;
    });
  } catch (e) {
    if (e.name !== 'AbortError') out.append('\n' + e.message + '\n');
  } finally {
    state.follow = null;
    btn.textContent = 'Follow live';
  }
}

async function confirmDelete(kind) {
  const d = current();
  if (!d || state.busy) return;
  setBusy(true);
  let files = [];
  try {
    ({files} = await api(`files?serial=${encodeURIComponent(d.serial)}&kind=${kind}`));
  } catch (e) {
    showVerdict({ok: false, msg: e.message});
  }
  setBusy(false);
  const what = kind === 'script' ? 'script log' : 'round stats';
  if (!files.length) {
    showVerdict({ok: false, msg: `No ${what} on this device: nothing matched under ${state.status.storage}.`});
    return;
  }
  ask({
    title: `Delete ${files.length} file(s) from ${label(d)}?`,
    body: kind === 'script'
      ? 'The service holds script.log open, so it is stopped for the delete and started again afterwards. Anything the script was doing is ended.'
      : 'Round stats not imported into Stats or exported first are gone for good.',
    files, yes: 'Delete them',
  }, () => runAction('delete-' + kind, {confirm: true}));
}

// The confirm dialog: onYes runs only when its yes button closed it.
function ask({title, body, files = [], yes}, onYes) {
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  $('#confirm-files').replaceChildren(...files.map(f => el('li', {}, f)));
  $('#confirm-files').hidden = !files.length;
  $('#confirm-yes').textContent = yes;
  const dlg = $('#confirm');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'yes') onYes();
  }, {once: true});
}

// ------------------------------------------------------------ watch mode

let watchSeq = 0; // the newest loadWatch; an older reply that lands later is dropped

async function loadWatch() {
  const d = current();
  const seq = ++watchSeq;
  let w;
  try {
    w = await api('watch' + (d ? '?serial=' + encodeURIComponent(d.serial) : ''));
  } catch { return; /* the page still works without it */ }
  if (seq !== watchSeq || (w.device && w.device.serial !== current()?.serial)) return;
  state.watch = w;
  renderWatch();
}

// "12 s ago", "4 min ago", for the status line.
function since(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : new Date(iso).toLocaleString();
}

function renderWatch() {
  const w = state.watch;
  if (!w) return;
  const n = w.on.length;
  const pill = $('#watch-pill');
  pill.hidden = !n;
  pill.textContent = `Watch mode on · ${n} device${n === 1 ? '' : 's'}`;
  pill.title = 'Watched: ' + w.on.map(s => { const d = state.devices.find(x => x.serial === s); return d ? label(d) : s; }).join(', ');

  const d = current();
  const v = w.device;
  // Another device's card until this one's view arrives: blank and inert.
  const mine = !!(d && v && v.serial === d.serial);
  $('#watch-on').disabled = !mine;
  if (!mine) {
    $('#watch-status').textContent = 'Checking …';
    $('#watch-mapping').textContent = '';
    $('#watch-events').hidden = true;
    $('#watch-restart-emu').disabled = true;
    $('#watch-reboot').disabled = true;
    return;
  }
  $('#watch-on').checked = v.on;
  $('#watch-on-label').textContent = v.on ? 'On' : 'Off';
  $('#watch-summary').textContent = v.on ? 'on for this device' : v.help === 'on' ? 'restart help' : 'off';
  // Restart help: what a running MuMu or BlueStacks Air emulator gets without watch mode.
  const help = !v.on && (v.help || v.helpWhy);
  $('#watch-help-row').hidden = !help;
  $('#watch-help').textContent = v.help === 'on' ? `Restart help (automatic): ${v.helpStatus || 'Checking …'}`
    : v.help === 'off' ? 'Restart help is off for this emulator.'
    : `No restart help: ${v.helpWhy || ''}`;
  $('#watch-auto').hidden = !v.help;
  $('#watch-auto').textContent = v.help === 'on' ? 'Turn off restart help' : 'Use restart help again';
  $('#watch-auto').disabled = state.busy;
  const m = v.mapping.match;
  $('#watch-mapping').textContent = m
    ? `Emulator: ${m.label}, instance ${m.id}${m.name && m.name !== m.id ? ` “${m.name}”` : ''} (adb port ${m.port}).`
    : `Emulator: ${v.mapping.why || 'none'}`;
  $('#watch-status').textContent = !v.on
    ? 'Watch mode is off. Turn it on to keep GAP running on this device while this program runs.'
    : (v.status || 'Checking …') + (v.checked ? ` Checked ${since(v.checked)}.` : '');
  const events = $('#watch-events');
  events.hidden = !v.events.length;
  events.replaceChildren(...v.events.map(e => el('li', {'data-ok': String(e.ok)},
    el('time', {datetime: e.at}, new Date(e.at).toLocaleTimeString()), el('span', {}, e.msg))));
  $('#watch-restart-emu').disabled = state.busy || !m;
  $('#watch-restart-emu').title = m ? '' : v.mapping.why || '';
  $('#watch-reboot').hidden = !usable(d);
  $('#watch-reboot').disabled = state.busy;
  $('#watch-file').title = w.file;
  $('#watch-error').hidden = !w.error;
  $('#watch-error').textContent = w.error || '';
}

async function toggleWatch(e) {
  const box = e.currentTarget; // null once the event is over, so kept here
  const d = current();
  const on = box.checked;
  if (!d) return;
  const refuse = msg => {
    box.checked = !on;
    $('#watch-on-label').textContent = !on ? 'On' : 'Off';
    $('#watch-error').hidden = false;
    $('#watch-error').textContent = msg;
  };
  let r, j;
  try {
    r = await post('watch', {serial: d.serial, on});
    j = await r.json().catch(() => ({}));
  } catch (err) {
    return refuse('Could not save watch mode: ' + err.message);
  }
  if (!r.ok) return refuse(j.message || r.statusText);
  ++watchSeq; // this reply is newer than any loadWatch in flight
  if (j.device?.serial !== current()?.serial) return loadWatch();
  state.watch = j;
  renderWatch();
}

// Turns restart help off for this device (an explicit off), or back to automatic.
async function toggleHelp() {
  const d = current();
  const v = state.watch?.device;
  if (!d || !v || v.serial !== d.serial) return;
  const body = {serial: d.serial, help: v.help !== 'on'};
  let r, j;
  try {
    r = await post('watch', body);
    j = await r.json().catch(() => ({}));
  } catch (err) {
    j = {message: 'Could not save: ' + err.message};
  }
  if (!r?.ok) {
    $('#watch-error').hidden = false;
    $('#watch-error').textContent = j.message || r?.statusText || '';
    return;
  }
  ++watchSeq;
  if (j.device?.serial !== current()?.serial) return loadWatch();
  state.watch = j;
  renderWatch();
}

function confirmRestartEmulator() {
  const d = current();
  const v = state.watch?.device;
  const m = v?.mapping.match;
  if (!d || !m || state.busy) return;
  ask({
    title: `Restart the emulator for ${label(d)}?`,
    body: `${m.label} instance ${m.id}${m.name && m.name !== m.id ? ` “${m.name}”` : ''} is closed and opened again on this computer. Whatever runs on it stops. ` +
      (v.on ? 'Watch mode starts GAP again once Android is up.' : 'Press Start service once it is back, or turn on watch mode.'),
    yes: 'Restart the emulator',
  }, () => runAction('restart-emulator', {confirm: true}).then(loadWatch));
}

function confirmReboot() {
  const d = current();
  if (!d || state.busy) return;
  ask({
    title: `Restart Android on ${label(d)}?`,
    body: 'Runs adb reboot. GAP stops, and the device is offline for a minute or two. ' +
      (state.watch?.device?.on ? 'Watch mode starts GAP again once Android is up.' : 'Press Start service once it is back, or turn on watch mode.'),
    yes: 'Restart Android',
  }, () => runAction('reboot', {confirm: true}).then(loadWatch));
}

// Stops the program; the launcher then exits and its window closes.
function confirmQuit() {
  ask({
    title: 'Stop the starter?',
    body: 'The starter and the Stats site stop, and the starter\'s terminal window closes. ' +
      (state.watch?.device?.on ? 'Watch mode stops with it. ' : '') +
      'The service on your devices keeps running. Run Start-Windows or Start-Linux to open it again.',
    yes: 'Stop the starter',
  }, async () => {
    if (state.follow) state.follow.abort();
    try {
      await post('quit', {});
    } catch { /* already gone */ }
    document.querySelector('.felt').replaceChildren(el('main', {class: 'felt-wrap'},
      el('div', {class: 'patch patch--surface card'},
        el('h3', {}, 'The starter has stopped'),
        el('p', {class: 'small'}, 'You can close this tab. Run Start-Windows or Start-Linux to open it again.'))));
  });
}

// -------------------------------------------------------------- the export

function exportName(serials) {
  const p = n => String(n).padStart(2, '0');
  const t = new Date();
  const who = serials.length === 1 ? serials[0].replace(/[^A-Za-z0-9._-]/g, '_') : 'devices';
  return `tsum-export-${who}-${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}.zip`;
}

// Asks where to save, then zips. Chrome and Edge have a save picker; elsewhere
// the server shows this computer's own save dialog, and a plain download is
// the last resort.
async function exportZip() {
  const d = current();
  if (!d || state.busy) return;
  const parts = $$('input[name="part"]:checked').map(i => i.value);
  const status = $('#export-status');
  if (!parts.length) {
    status.textContent = 'Tick at least one thing to export.';
    return;
  }
  const serials = $('#all-devices').checked ? state.devices.filter(usable).map(x => x.serial) : [d.serial];
  const name = exportName(serials);
  const body = {serials, parts};

  // The picker has to open straight from the click, before anything is awaited.
  let handle = null;
  if (window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({suggestedName: name, types: [{description: 'Zip archive', accept: {'application/zip': ['.zip']}}]});
    } catch (e) {
      if (e.name === 'AbortError') return;
      handle = null;
    }
  }
  setBusy(true);
  status.textContent = 'Copying files off the device and zipping them …';
  try {
    if (handle) {
      const resp = await post('export', {...body, mode: 'download'});
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).message || resp.statusText);
      await resp.body.pipeTo(await handle.createWritable());
      done(`Saved ${handle.name}.`, '');
      return;
    }
    const r = await (await post('export', {...body, mode: 'dialog'})).json();
    if (r.path) return done(`Saved ${r.path}`, r.path);
    if (r.cancelled) {
      status.textContent = 'Nothing was saved.';
      return;
    }
    if (r.message) throw new Error(r.message);
    // No dialog here either: the browser's own download.
    const resp = await post('export', {...body, mode: 'download'});
    if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).message || resp.statusText);
    const url = URL.createObjectURL(await resp.blob());
    el('a', {href: url, download: name}).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    done(`Downloaded ${name} to your browser's download folder.`, '');
  } catch (e) {
    status.textContent = '';
    showVerdict({ok: false, msg: 'The export failed: ' + e.message});
  } finally {
    setBusy(false);
  }

  function done(msg, path) {
    status.textContent = msg;
    showVerdict({ok: true, msg, path});
  }
}

// ------------------------------------------------------------ the devices

async function loadDevices() {
  if (state.status.adb.missing) return;
  renderDevices(true);
  $('#refresh').disabled = true;
  try {
    const {devices} = await api('devices');
    state.devices = devices;
  } catch (e) {
    showVerdict({ok: false, msg: 'Could not list devices: ' + e.message});
  } finally {
    $('#refresh').disabled = state.busy;
  }
  // Keep the chosen device; else the one chosen last time, when it is usable;
  // else the first usable one, so the actions and the export are on screen.
  if (!current()) {
    const last = state.devices.find(d => d.serial === state.status.lastDevice && usable(d));
    state.current = (last || state.devices.find(usable) || state.devices[0])?.serial || '';
  }
  renderDevices();
  renderDevice();
  loadWatch();
}

async function refreshCurrent() {
  const d = current();
  if (!d) return;
  const r = await api('device?serial=' + encodeURIComponent(d.serial)).catch(() => null);
  if (!r) return;
  if (r.gone) {
    showVerdict({ok: false, msg: `${d.serial} is no longer listed by adb.`});
    state.devices = state.devices.filter(x => x.serial !== d.serial);
    state.current = '';
  } else {
    state.devices = state.devices.map(x => (x.serial === d.serial ? r.device : x));
  }
  renderDevices();
  renderDevice();
}

function choose(serial) {
  if (state.follow) state.follow.abort();
  state.current = serial;
  $('#service-log').hidden = true;
  post('remember', {serial}).catch(() => {});
  renderDevices();
  renderDevice().then(() => $('#working-on').scrollIntoView({behavior: 'smooth', block: 'nearest'}));
  loadWatch();
}

// ------------------------------------------------------------------- start

async function downloadADB() {
  const btn = $('#adb-download');
  const out = $('#adb-log');
  btn.disabled = true;
  out.hidden = false;
  out.textContent = '';
  const v = await readStream(await post('adb/download', {}), line => out.append(line + '\n'));
  out.append('\n' + v.msg + '\n');
  btn.disabled = false;
  if (v.ok) {
    state.status = await api('status');
    renderStatus();
    loadDevices();
  }
}

// kill-server + start-server, for devices adb should list but does not.
async function restartADB() {
  if (state.busy) return;
  if (!confirm('Restart adb?\n\nAndroid Studio, scrcpy or your emulator manager lose their device for a moment, and reconnect by themselves. A live service log stops.')) return;
  if (state.follow) state.follow.abort();
  setBusy(true);
  startActivity('Restart adb');
  try {
    showVerdict(await readStream(await post('adb/restart', {}), logLine));
  } catch (e) {
    showVerdict({ok: false, msg: e.message});
  } finally {
    setBusy(false);
  }
  state.devices = [];
  await loadDevices();
}

async function setChannel(url) {
  const r = await post('channel', {url});
  const j = await r.json();
  if (!r.ok) {
    showVerdict({ok: false, msg: j.message});
    return;
  }
  state.status.channel = j.channel;
  renderStatus();
  showVerdict({ok: true, msg: j.channel ? `Pre-release channel set: ${j.channel}` : 'Back to the published releases.'});
}

function renderAutostart(a) {
  $('#autostart').hidden = !a?.supported;
  if (!a?.supported) return;
  $('#autostart-summary').textContent = a.on ? 'on' : 'off';
  $('#autostart-title').textContent = a.mac ? 'Start at login' : 'Start with Windows';
  $('#autostart-mac').hidden = !a.mac;
  $('#autostart-win').hidden = a.mac;
  $('#autostart-path').textContent = $('#autostart-path-mac').textContent = a.path;
  $('#autostart-on').textContent = a.mac ? 'Start at login' : 'Start at sign-in';
  $('#autostart-other').hidden = !a.other;
  $('#autostart-other').textContent = a.other ? `Set for another copy of the starter: ${a.other}. ${a.mac ? 'Start at login' : 'Start at sign-in'} moves it to this one.` : '';
  $('#autostart-on').hidden = a.on;
  $('#autostart-off').hidden = !a.on && !a.other;
}

async function setAutostart(on) {
  const r = await post('autostart', {on});
  const j = await r.json();
  if (!r.ok) {
    showVerdict({ok: false, msg: j.message});
    return;
  }
  state.status.autostart = j;
  renderAutostart(j);
  showVerdict({ok: true, msg: on ? 'The starter will start when you sign in to Windows.' : 'The starter no longer starts at sign-in.'});
}

// ------------------------------------------------------------------ updates

const UPDATE_NAMES = {stats: 'tsum-stats', starter: 'the starter'};

// auto: the starter puts this update in and restarts onto it by itself.
function updateLine(u, auto) {
  return u.disabled ? `${u.current || 'this copy'}: does not update itself (a local build or the source folder).`
    : u.installed ? (auto ? `${u.latest} is installed. The starter restarts on it by itself once nothing is running.`
      : `${u.latest} is installed. Close this window's terminal and start the starter again to use it.`)
    : u.available ? `${u.current || '?'}, and ${u.latest} is available.${auto ? ' It goes in by itself once nothing is running.' : ''}`
    : u.error ? `${u.current || '?'}. Could not check: ${u.error}`
    : u.latest ? `${u.current}, the newest version.`
    : `${u.current || '?'}.`;
}

function renderUpdate() {
  const all = state.update;
  if (!all) return;
  const auto = k => all.auto && all[k].canRestart && !all[k].disabled;
  const ready = Object.keys(UPDATE_NAMES).filter(k => !all[k].disabled && (all[k].available || (all[k].installed && auto(k))));
  $('#update-banner').hidden = !ready.length;
  $('#update-banner').title = ready.map(k => `${k === 'stats' ? 'tsum-stats' : 'The starter'} ${all[k].latest} is out.`).join(' ');
  for (const row of $$('[data-update]')) {
    const u = all[row.dataset.update];
    const btn = row.querySelector('[data-update-apply]');
    // An installed tsum-stats waiting for its quiet moment can be put in use now.
    const waiting = row.dataset.update === 'stats' && u.installed && auto('stats');
    row.querySelector('[data-update-line]').textContent = updateLine(u, auto(row.dataset.update));
    btn.hidden = !((u.available && !u.disabled) || waiting);
    btn.textContent = waiting ? 'Restart now' : 'Update';
  }
  $('#update-check').hidden = all.stats.disabled && all.starter.disabled;
  $('#update-checked').textContent = [
    all.checked ? `Checked ${since(all.checked)}${all.auto ? ', and every hour by itself' : ''}.` : '',
    all.waiting ? `The restart waits for now: ${all.waiting}.` : '',
  ].filter(Boolean).join(' ');
}

// Someone is in the middle of something a reload would throw away: a dialog
// is open, or a field they type in has the focus.
function editing() {
  return !!document.querySelector('dialog[open]')
    || !!document.activeElement?.matches?.('textarea, select, [contenteditable], input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit])');
}

// Reloads onto the restarted starter, once nobody is typing.
function reloadWhenFree() {
  if (editing()) setTimeout(reloadWhenFree, 2000);
  else location.reload();
}

// Also how the page notices the starter restarted onto an update by itself:
// a new process answers with a new boot, and the page reloads onto it.
async function loadUpdate() {
  try {
    const u = await api('update');
    if (state.update && u.boot !== state.update.boot) {
      if (!state.reloading) {
        state.reloading = true;
        reloadWhenFree();
      }
      return;
    }
    state.update = u;
    renderUpdate();
  } catch { /* down while it restarts; the page still works without it */ }
}

async function checkUpdate() {
  const btn = $('#update-check');
  btn.disabled = true;
  btn.textContent = 'Checking …';
  try {
    const r = await post('update/check', {});
    if (r.ok) state.update = await r.json();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Check for updates';
    renderUpdate();
  }
}


async function applyUpdate(kind) {
  const u = state.update?.[kind];
  if (u?.installed && !u.available) return restartNow(u);
  if (state.busy || !u?.available) return;
  if (!confirm(`Update ${UPDATE_NAMES[kind]} to ${u.latest}?\n\n${u.canRestart
    ? 'The starter restarts, and this page and Stats reload in a few seconds.'
    : 'You restart the starter yourself afterwards.'}`)) return;
  if (state.follow) state.follow.abort();
  const before = state.update.boot;
  setBusy(true);
  const out = $('#update-log');
  out.hidden = false;
  out.textContent = '';
  $('#updates').scrollIntoView({behavior: 'smooth', block: 'nearest'});
  let v;
  try {
    v = await readStream(await post(kind === 'stats' ? 'update/apply' : 'update/starter', {}), line => out.append(line + '\n'));
  } catch (e) {
    v = {ok: false, msg: e.message};
  }
  out.append('\n' + v.msg + '\n');
  if (v.restart) {
    await waitForRestart(before, out);
    return;
  }
  setBusy(false);
  await loadUpdate();
}

// Restarts onto an installed tsum-stats now, rather than at the quiet moment
// the starter waits for by itself.
async function restartNow(u) {
  if (state.busy) return;
  const why = state.update.waiting;
  if (!confirm(`Restart the starter on tsum-stats ${u.latest} now?\n\n${why
    ? `It is waiting because ${why}, which a restart now may cut short. `
    : ''}This page and Stats reload in a few seconds.`)) return;
  if (state.follow) state.follow.abort();
  const before = state.update.boot;
  setBusy(true);
  const out = $('#update-log');
  out.hidden = false;
  out.textContent = 'Restarting ...\n';
  let r;
  try {
    r = await post('update/restart', {});
  } catch (e) {
    r = {ok: false, json: async () => ({message: e.message})};
  }
  if (!r.ok) {
    out.append(((await r.json().catch(() => ({}))).message || r.statusText) + '\n');
    setBusy(false);
    await loadUpdate();
    return;
  }
  await waitForRestart(before, out);
}

// Polls until a new process answers, then reloads.
async function waitForRestart(before, out) {
  for (let i = 0; i < 90; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try {
      if ((await api('update')).boot !== before) {
        location.reload();
        return;
      }
    } catch { /* down between the two */ }
  }
  out.append('The starter has not come back. Look at its terminal window for what went wrong.\n');
}

function wire() {
  $('#refresh').addEventListener('click', loadDevices);
  $('#adb-restart').addEventListener('click', restartADB);
  $('#adb-download').addEventListener('click', downloadADB);
  $('#follow-btn').addEventListener('click', toggleFollow);
  $('#export-btn').addEventListener('click', exportZip);
  $('#clear-log').addEventListener('click', () => { $('#console').textContent = ''; $('#verdict').hidden = true; });
  $('#open-collected').addEventListener('click', () => {
    const d = current();
    post('reveal', {path: d ? state.status.collected + sep() + d.serial.replace(/[^A-Za-z0-9._-]/g, '_') : state.status.collected});
  });
  $('#verdict-open').addEventListener('click', e => post('reveal', {path: e.currentTarget.dataset.path}));
  $('#channel-form').addEventListener('submit', e => { e.preventDefault(); setChannel($('#channel-url').value.trim()); });
  $('#channel-off').addEventListener('click', () => setChannel('off'));
  $('#autostart-on').addEventListener('click', () => setAutostart(true));
  $('#autostart-off').addEventListener('click', () => setAutostart(false));
  $('#update-check').addEventListener('click', checkUpdate);
  $$('[data-update]').forEach(row => row.querySelector('[data-update-apply]')
    .addEventListener('click', () => applyUpdate(row.dataset.update)));
  for (const b of $$('[data-action]')) {
    b.addEventListener('click', () => {
      const action = b.dataset.action;
      runAction(action, action === 'install' ? {apk: $('#apk-select').value} : {});
    });
  }
  for (const b of $$('[data-delete]')) b.addEventListener('click', () => confirmDelete(b.dataset.delete));
  $('#watch-on').addEventListener('change', toggleWatch);
  $('#watch-auto').addEventListener('click', toggleHelp);
  $('#watch-restart-emu').addEventListener('click', confirmRestartEmulator);
  $('#watch-reboot').addEventListener('click', confirmReboot);
  $('#quit').addEventListener('click', confirmQuit);
  $$('a[href^="#"]').forEach(a => a.addEventListener('click', () => openFold(a.getAttribute('href'))));
  openFold(location.hash);
}

// A link to a folded section (Help in the header) opens it.
function openFold(hash) {
  const t = hash && document.getElementById(hash.slice(1));
  if (t instanceof HTMLDetailsElement) t.open = true;
}

// The bundle path's own separator, so a Windows path stays one.
const sep = () => (state.status.bundle.includes('\\') ? '\\' : '/');

async function init() {
  wire();
  try {
    state.status = await api('status');
  } catch (e) {
    $('#device-list').replaceChildren(el('p', {class: 'muted'}, 'The starter is not answering: ' + e.message));
    return;
  }
  renderStatus();
  loadDevices();
  loadUpdate();
  setInterval(() => { if (!document.hidden) loadUpdate(); }, 10 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadUpdate(); });
  // Watch mode works in the background; its state is re-read while the page is open.
  setInterval(() => { if (!document.hidden) loadWatch(); }, 10 * 1000);
}

init();
