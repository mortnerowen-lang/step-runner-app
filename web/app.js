// Step Runner web shell. Renders the intents returned by the core session
// machine and performs their effects. Every step, site and flag shown comes
// from core/data/content.json; this file holds only UI chrome.

import { loadContent } from '../core/schema.js';
import { createMachine } from '../core/session.js';
import { createTimer } from '../core/timer.js';
import { createStore, createMemoryStorage } from '../core/storage.js';
import { createPlatform } from '../core/platform.js';
import { dose as calcDose } from '../core/units.js';
import { recommendSite, history as recentHistory, seedLog } from '../core/recommend.js';
import { createLocalStorageAdapter, createWebPlatform, isNativePlatform, shareMode } from './adapters.js';

// ---- UI chrome (labels only; procedure copy lives in content.json) --------

const fmt = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));
const pad = (n) => String(n).padStart(2, '0');
const clock = (s) => `${Math.floor(s / 60)}:${pad(s % 60)}`;
const dur = (s) => (s < 60 ? `${s}s` : clock(s));
const stamp = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const UI = {
  appName: 'Step Runner',
  none: '—',
  overdraw: (u) => `pull to ${u}u`,
  warn: 'Over 100u: more than one barrel.',
  rec: (r) => (r.daysAgo === null
    ? `Suggested: ${r.label}, not used yet`
    : `Suggested: ${r.label}, last used ${r.daysAgo}d ago`),
  stockOut: (c) => `= ${fmt(c)} mg/mL`,
  progress: (n, total) => `STEP ${n} / ${total}`,
  next: 'Next',
  save: 'Save',
  startTimer: (s) => `Start ${dur(s)}`,
  timerStart: 'Start',
  timerPause: 'Pause',
  timerResume: 'Resume',
  timerRestart: 'Restart',
  timerDone: 'Time',
  paused: 'Paused',
  doseLine: (d, site) => `${fmt(d.mg)} mg @ ${fmt(d.concentration)} mg/mL · ${d.units}u · ${site}`,
  share: 'Share',
  copy: 'Copy',
  copied: 'Copied.',
  yes: 'yes',
  no: 'no',
  missed: 'missed',
  installPrompt: 'Install Step Runner to your home screen for quicker access and offline use.',
  installManual: 'Add Step Runner to your home screen: open the browser Share or menu button, then Add to Home Screen.',
  confirmClear: 'Delete every logged session?',
  confirmReset: 'Reset clears the session log and all settings. Continue?',
  bootError: 'Step Runner could not start. Reload to try again.'
};

// ---- State ------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

let content, machine, store, platform;
let rawPlatform = null; // the adapter itself, for shell-only extras (unlock, background alerts)
let state = null;
let prefs = null;
const form = { mg: null, concentration: null, site: null, siteChosen: false };

let timer = null;      // running createTimer() handle
let tspec = null;      // { seconds, label } of the countdown on screen
let tfrac = 1;         // remaining fraction, 1 -> 0
let tpaused = false;
let focusKey = null;
let installEvent = null;
let chain = Promise.resolve();

/** Serialises every state change: run fn(state), perform effects, render. */
function dispatch(fn) {
  chain = chain.then(() => apply(fn(state))).catch((err) => console.error(err));
  return chain;
}
/** Queues shell-only work behind pending transitions. */
function enqueue(fn) {
  chain = chain.then(fn).catch((err) => console.error(err));
  return chain;
}

async function apply(intent) {
  state = intent.state;
  for (const e of intent.effects) await perform(e);
  await render(intent);
}

async function perform(e) {
  switch (e.type) {
    case 'timer':
      if (e.action === 'start') startCountdown(e); else stopCountdown();
      break;
    case 'save': await store.saveSession(e.session); break;
    case 'clear': await store.clearSession(); break;
    case 'log':
      await store.appendLog(e.entry);
      prefs = await store.savePrefs({ completed: prefs.completed + 1 });
      break;
    case 'clearLog': await store.clearLog(); break;
    case 'wipe': await store.wipe(); prefs = await store.loadPrefs(); break;
    case 'awake': platform.keepAwake(e.on); break;
    case 'haptic': platform.haptic(e.kind); break;
    case 'beep': platform.beep(e.kind); break;
    default: break;
  }
}

// ---- Countdown ----------------------------------------------------------------

function startCountdown(e) {
  stopCountdown();
  tspec = { seconds: e.seconds, label: e.label, alertAt: e.alertAt };
  tfrac = 1;
  setTimerStatus(dur(e.seconds));
  timer = createTimer({
    ms: e.seconds * 1000,
    alertAt: e.alertAt,
    onTick: (f) => { tfrac = f; drawTimer(); },
    onAlert: () => {
      flashTimer();
      setTimerStatus(tspec.label);
      dispatch((s) => machine.timerAlert(s));
    },
    onDone: () => {
      timer = null;
      tfrac = 0;
      flashTimer();
      setTimerStatus(`${tspec.label}: ${UI.timerDone}`);
      dispatch((s) => machine.timerDone(s, { now: Date.now() }));
    }
  });
}

function stopCountdown() {
  if (timer) { timer.cancel(); timer = null; }
  tpaused = false;
}

// While the app is in the background its JS timers are suspended, so the
// native shell hands the remaining alerts to local notifications and drops
// them again on return; the timestamp-based timer then catches up.
function scheduleBackgroundAlerts() {
  if (!timer || tpaused || !tspec || typeof rawPlatform.scheduleAlerts !== 'function') return;
  const ms = tspec.seconds * 1000;
  const remaining = tfrac * ms;
  const now = Date.now();
  const items = [];
  for (const p of tspec.alertAt || []) {
    const inMs = remaining - ms * (1 - p);
    if (inMs > 0) items.push({ at: now + inMs, title: UI.appName, body: tspec.label });
  }
  items.push({ at: now + remaining, title: UI.appName, body: `${tspec.label}: ${UI.timerDone}` });
  rawPlatform.scheduleAlerts(items);
}

function clearBackgroundAlerts() {
  if (typeof rawPlatform.cancelAlerts === 'function') rawPlatform.cancelAlerts();
}

function drawTimer() {
  if (!tspec) return;
  const left = Math.ceil(tfrac * tspec.seconds - 1e-9);
  $('timer-fill').style.transform = `scaleX(${tfrac})`;
  $('timer-label').textContent = `${tspec.label} ${tpaused ? UI.paused : clock(Math.max(0, left))}`;
}

function setTimerStatus(text) { $('timer-status').textContent = text; }

function flashTimer() {
  const t = $('timer');
  t.classList.remove('flash');
  void t.offsetWidth; // restart the animation
  t.classList.add('flash');
}

function renderTimer(spec, tstate, slotId) {
  const box = $('timer-box');
  if (!spec) { box.hidden = true; return; }
  const slot = $(slotId);
  if (box.parentElement !== slot) slot.appendChild(box);
  box.hidden = false;
  if (tstate !== 'live') {
    tspec = { seconds: spec.seconds, label: spec.label };
    tfrac = tstate === 'done' ? 0 : 1;
    tpaused = false;
  }
  const t = $('timer');
  t.classList.toggle('is-live', tstate === 'live');
  t.classList.toggle('is-paused', tstate === 'live' && tpaused);
  t.classList.toggle('is-done', tstate === 'done');
  $('timer-toggle').textContent = tstate === 'idle' ? UI.timerStart
    : tstate === 'done' ? UI.timerRestart
      : tpaused ? UI.timerResume : UI.timerPause;
  drawTimer();
}

function toggleTimer() {
  const tstate = state.session && state.session.timer;
  if (tstate !== 'live') { dispatch((s) => machine.startTimer(s, { now: Date.now() })); return; }
  if (!timer) return;
  if (tpaused) { timer.resume(); tpaused = false; } else { timer.pause(); tpaused = true; setTimerStatus(UI.paused); }
  $('timer').classList.toggle('is-paused', tpaused);
  $('timer-toggle').textContent = tpaused ? UI.timerResume : UI.timerPause;
  drawTimer();
}

// ---- Rendering --------------------------------------------------------------

async function render(intent) {
  for (const sc of document.querySelectorAll('.screen[data-screen]')) {
    sc.hidden = sc.dataset.screen !== intent.screen;
  }
  const v = intent.view;
  switch (intent.screen) {
    case 'idle': await renderIdle(); break;
    case 'session': renderSession(v); break;
    case 'miss': renderMiss(v); break;
    case 'done': renderDone(v); break;
    case 'history': await renderHistory(); break;
    default: break;
  }
  if (intent.screen !== 'session' && intent.screen !== 'miss') $('timer-box').hidden = true;
  moveFocus(intent);
}

const FOCUS = { idle: 'idle-title', session: 'step-title', miss: 'miss-title', done: 'done-title', history: 'history-title' };

function moveFocus(intent) {
  const key = intent.screen === 'session' ? `session:${intent.view.index}` : intent.screen;
  const first = focusKey === null;
  if (key === focusKey) return;
  focusKey = key;
  if (first && intent.screen === 'idle') return; // plain page load: leave focus alone
  $(FOCUS[intent.screen]).focus();
}

function siteLabel(id) {
  const s = content.sites.find((x) => x.id === id);
  return s ? s.label : id;
}

async function renderIdle() {
  const log = await store.loadLog();
  const rec = recommendSite(log, content.sites, Date.now());
  if (!form.siteChosen || !content.sites.some((s) => s.id === form.site)) form.site = rec.id;
  $('site-rec').textContent = UI.rec(rec);
  for (const dot of document.querySelectorAll('#arm .site-dot')) {
    dot.classList.toggle('rec', dot.dataset.site === rec.id);
  }
  renderForm();
  renderInstallHint();
}

function renderForm() {
  const custom = $('conc-custom');
  const isPreset = content.concentrations.includes(form.concentration);
  custom.hidden = isPreset;
  if (!isPreset) {
    custom.textContent = fmt(form.concentration);
    custom.dataset.c = String(form.concentration);
  }
  for (const b of $('conc').children) b.setAttribute('aria-pressed', String(Number(b.dataset.c) === form.concentration));
  for (const b of $('chips').children) b.setAttribute('aria-pressed', String(Number(b.dataset.mg) === form.mg));
  for (const b of $('sites').children) b.setAttribute('aria-pressed', String(b.dataset.site === form.site));
  for (const dot of document.querySelectorAll('#arm .site-dot')) dot.classList.toggle('sel', dot.dataset.site === form.site);

  const d = calcDose(form.mg, form.concentration);
  $('units').textContent = d ? `${d.units}u` : UI.none;
  $('overdraw').textContent = d ? UI.overdraw(d.overdraw) : '';
  const w = d && d.warn ? UI.warn : '';
  if ($('warn').textContent !== w) $('warn').textContent = w;
  $('start').disabled = !d || !form.site;
}

function renderInstallHint() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const show = !isNativePlatform() && !standalone && prefs.completed >= 2 && !prefs.installHintDismissed;
  $('install-hint').hidden = !show;
  $('install-go').hidden = !installEvent;
  $('install-text').textContent = installEvent ? UI.installPrompt : UI.installManual;
}

function renderSession(v) {
  $('progress').textContent = UI.progress(v.n, v.total);
  $('phase').textContent = v.phase.toUpperCase();
  $('phase').style.color = v.color;
  const card = $('card');
  card.style.setProperty('--stripe', v.color);
  card.classList.toggle('key', v.key);
  $('step-title').textContent = v.title;
  $('step-body').textContent = v.body;
  $('step-body').hidden = !v.body;

  $('flags-box').hidden = !v.isLast;
  for (const b of $('flags').children) b.setAttribute('aria-pressed', String(v.flags.includes(b.dataset.flag)));

  renderTimer(v.timer, v.timerState, 'timer-slot');
  $('back').disabled = !v.canBack;
  $('miss').hidden = !v.canMiss;
  $('next').textContent = v.isLast ? UI.save
    : v.timer && v.timerState === 'idle' ? UI.startTimer(v.timer.seconds) : UI.next;
  const line = $('dose-line');
  line.textContent = UI.doseLine(v.dose, siteLabel(v.site));
  line.classList.toggle('warn', v.dose.warn);
}

function renderMiss(v) {
  $('miss-title').textContent = v.title;
  $('miss-body').textContent = v.body;
  renderTimer(v.timer, v.timerState, 'miss-timer-slot');
}

function summaryText(e) {
  return [
    UI.appName,
    stamp(e.ts),
    `${fmt(e.mg)} mg @ ${fmt(e.concentration)} mg/mL = ${e.units}u`,
    `Site: ${siteLabel(e.site)}`,
    `Missed: ${e.missed ? UI.yes : UI.no}`,
    `Flags: ${e.flags.length ? e.flags.join(', ') : UI.none}`
  ].join('\n');
}

function renderDone(v) {
  $('summary').textContent = summaryText(v.entry);
  const mode = shareMode();
  $('share').hidden = !mode;
  $('share').textContent = mode === 'copy' ? UI.copy : UI.share;
  $('share-status').textContent = '';
}

async function renderHistory() {
  const entries = recentHistory(await store.loadLog(), 20);
  $('history-empty').hidden = entries.length > 0;
  $('history-clear').disabled = entries.length === 0;
  $('history-list').replaceChildren(...entries.map(historyItem));
}

function historyItem(e) {
  const li = document.createElement('li');
  const head = document.createElement('p');
  head.className = 'h-head';
  const time = document.createElement('time');
  time.dateTime = new Date(e.ts).toISOString();
  time.textContent = stamp(e.ts);
  const site = document.createElement('span');
  site.textContent = siteLabel(e.site);
  head.append(time, site);

  const meta = document.createElement('p');
  meta.className = 'muted';
  meta.textContent = `${fmt(e.mg)} mg · ${fmt(e.concentration)} mg/mL · ${e.units}u`;
  if (e.missed) {
    const m = document.createElement('span');
    m.className = 'missed';
    m.textContent = ` · ${UI.missed}`;
    meta.append(m);
  }

  const flags = document.createElement('div');
  flags.className = 'chips small';
  flags.setAttribute('role', 'group');
  flags.setAttribute('aria-label', `Flags, ${stamp(e.ts)}`);
  for (const f of content.flags) {
    const b = chip(f, () => enqueue(async () => {
      const next = e.flags.includes(f) ? e.flags.filter((x) => x !== f)
        : content.flags.filter((x) => x === f || e.flags.includes(x));
      await store.setEntryFlags(e.ts, next);
      e.flags = next;
      b.setAttribute('aria-pressed', String(next.includes(f)));
    }));
    b.setAttribute('aria-pressed', String(e.flags.includes(f)));
    flags.append(b);
  }
  li.append(head, meta, flags);
  return li;
}

// ---- Static UI built once from content ------------------------------------------

function chip(text, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function build() {
  const conc = $('conc');
  for (const c of content.concentrations) {
    const b = chip(fmt(c), () => setConcentration(c));
    b.dataset.c = String(c);
    conc.append(b);
  }
  const custom = chip('', () => {});
  custom.id = 'conc-custom';
  custom.hidden = true;
  conc.append(custom);

  for (const mg of content.doseChips) {
    const b = chip(fmt(mg), () => {
      form.mg = mg;
      $('dose').value = fmt(mg);
      renderForm();
    });
    b.dataset.mg = String(mg);
    $('chips').append(b);
  }

  const sites = [...content.sites].sort((a, b) => a.order - b.order);
  for (const s of sites) {
    const b = chip(s.label, () => chooseSite(s.id));
    b.dataset.site = s.id;
    $('sites').append(b);
  }
  const known = new Set(sites.map((s) => s.id));
  for (const dot of document.querySelectorAll('#arm .site-dot')) {
    if (!known.has(dot.dataset.site)) dot.remove();
    else dot.addEventListener('click', () => chooseSite(dot.dataset.site));
  }

  for (const f of content.flags) {
    const b = chip(f, () => dispatch((s) => machine.toggleFlag(s, f, { now: Date.now() })));
    b.dataset.flag = f;
    $('flags').append(b);
  }
}

function setConcentration(c) {
  form.concentration = c;
  enqueue(async () => { prefs = await store.savePrefs({ concentration: c }); });
  renderForm();
}

function chooseSite(id) {
  form.site = id;
  form.siteChosen = true;
  renderForm();
}

const parseNum = (s) => {
  const n = Number(String(s).trim().replace(',', '.'));
  return s.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null;
};

function stockValue() {
  const g = parseNum($('stock-g').value);
  const ml = parseNum($('stock-ml').value);
  return g && ml ? g * 1000 / ml : null;
}

function resetForm() {
  form.mg = null;
  form.siteChosen = false;
  $('dose').value = '';
}

// ---- Events -----------------------------------------------------------------

function bind() {
  $('dose').addEventListener('input', () => {
    form.mg = parseNum($('dose').value);
    renderForm();
  });
  $('start').addEventListener('click', () => {
    if (!calcDose(form.mg, form.concentration) || !form.site) return;
    const opts = { mg: form.mg, concentration: form.concentration, site: form.site, now: Date.now() };
    if (typeof rawPlatform.prepare === 'function') rawPlatform.prepare();
    dispatch((s) => machine.start(s, opts));
  });
  for (const id of ['stock-g', 'stock-ml']) {
    $(id).addEventListener('input', () => {
      const c = stockValue();
      $('stock-out').textContent = c ? UI.stockOut(c) : UI.none;
      $('stock-use').disabled = !c;
    });
  }
  $('stock-use').addEventListener('click', () => {
    const c = stockValue();
    if (c) setConcentration(c);
  });
  $('go-history').addEventListener('click', () => dispatch((s) => machine.showHistory(s)));
  $('reset').addEventListener('click', () => {
    if (!confirm(UI.confirmReset)) return;
    resetForm();
    form.concentration = content.concentrations[0];
    dispatch((s) => machine.reset(s));
  });
  $('install-dismiss').addEventListener('click', () => enqueue(async () => {
    prefs = await store.savePrefs({ installHintDismissed: true });
    renderInstallHint();
  }));
  $('install-go').addEventListener('click', async () => {
    if (!installEvent) return;
    const ev = installEvent;
    installEvent = null;
    ev.prompt();
    await ev.userChoice.catch(() => null);
    renderInstallHint();
  });

  $('next').addEventListener('click', () => dispatch((s) => machine.next(s, { now: Date.now() })));
  $('back').addEventListener('click', () => dispatch((s) => machine.back(s, { now: Date.now() })));
  $('miss').addEventListener('click', () => dispatch((s) => machine.miss(s, { now: Date.now() })));
  $('timer-toggle').addEventListener('click', toggleTimer);
  $('miss-resume').addEventListener('click', () => dispatch((s) => machine.resumeFromMiss(s, { now: Date.now() })));

  $('new-session').addEventListener('click', () => { resetForm(); dispatch((s) => machine.newSession(s)); });
  $('done-history').addEventListener('click', () => dispatch((s) => machine.showHistory(s)));
  $('share').addEventListener('click', async () => {
    if (!state.last) return;
    const ok = await platform.share(summaryText(state.last));
    $('share-status').textContent = ok && shareMode() === 'copy' ? UI.copied : '';
  });

  $('history-back').addEventListener('click', () => dispatch((s) => machine.closeHistory(s)));
  $('history-clear').addEventListener('click', () => {
    if (confirm(UI.confirmClear)) dispatch((s) => machine.clearHistory(s));
  });

  document.addEventListener('keydown', onKey);
  // Audio may only start from a user gesture: create and resume it on the first one.
  const unlock = () => rawPlatform.unlock();
  document.addEventListener('click', unlock, { once: true, capture: true });
  document.addEventListener('keydown', unlock, { once: true, capture: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') scheduleBackgroundAlerts(); else clearBackgroundAlerts();
  });
  // Capacitor fires these on the document when the app leaves or returns.
  document.addEventListener('pause', scheduleBackgroundAlerts);
  document.addEventListener('resume', clearBackgroundAlerts);

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    installEvent = ev;
    if (state && state.screen === 'idle') renderInstallHint();
  });
}

function onKey(ev) {
  if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || !state) return;
  const t = ev.target;
  const typing = t instanceof Element && t.closest('input, textarea, select, [contenteditable="true"]');
  if (typing) return; // never steal keys from #dose or any other field
  if (ev.key === ' ' && state.screen === 'session') {
    if (t instanceof Element && t.closest('button, summary, a')) return; // Space activates the focused control
    ev.preventDefault();
    dispatch((s) => machine.next(s, { now: Date.now() }));
  } else if (ev.key === 'Backspace' && ['session', 'miss', 'history'].includes(state.screen)) {
    ev.preventDefault();
    dispatch((s) => machine.back(s, { now: Date.now() }));
  }
}

// ---- Service worker and update prompt -------------------------------------------

function registerServiceWorker() {
  if (isNativePlatform() || !('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  let asked = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (asked) location.reload();
  });
  const offer = (worker) => {
    if (!worker || !navigator.serviceWorker.controller) return; // first install: nothing to update
    $('update').hidden = false;
    $('update-go').onclick = () => {
      asked = true;
      worker.postMessage({ type: 'SKIP_WAITING' });
    };
  };
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
    });
  }).catch(() => { /* offline support is optional */ });
}

// ---- Boot -------------------------------------------------------------------

async function boot() {
  const res = await fetch('../core/data/content.json');
  content = loadContent(await res.json());
  let storageAdapter;
  if (isNativePlatform()) {
    const native = await import('./native.js');
    storageAdapter = native.createPreferencesStorage();
    rawPlatform = native.createNativePlatform();
  } else {
    storageAdapter = createLocalStorageAdapter();
    rawPlatform = createWebPlatform();
  }
  store = createStore(storageAdapter || createMemoryStorage());
  platform = createPlatform(rawPlatform);
  machine = createMachine(content);

  const params = new URLSearchParams(location.search);
  if (params.get('seed') === '1') {
    await store.saveLog(seedLog(content, Date.now()));
    params.delete('seed');
    const q = params.toString();
    window.history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
  }

  prefs = await store.loadPrefs();
  form.concentration = prefs.concentration ?? content.concentrations[0];
  build();
  bind();
  const saved = await store.loadSession();
  await dispatch(() => machine.resume(saved, { now: Date.now() }));
  registerServiceWorker();
}

boot().catch((err) => {
  console.error(err);
  const el = $('boot-error');
  el.textContent = UI.bootError;
  el.hidden = false;
});
