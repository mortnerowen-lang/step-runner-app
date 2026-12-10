// Types (JSDoc) and shape validators. No DOM, no platform APIs, no imports.

/**
 * @typedef {'prep'|'inject'|'after'} Phase
 * @typedef {{ seconds: number, label: string, alertAt: number[] }} TimerSpec
 * @typedef {{ id: string, phase: Phase, title: string, body: string,
 *             key?: boolean, timer: TimerSpec | null }} Step
 * @typedef {{ id: string, label: string, order: number }} Site
 * @typedef {{ version: number, concentrations: number[], doseChips: number[],
 *             sites: Site[], steps: Step[],
 *             miss: { title: string, body: string, timer: TimerSpec },
 *             flags: string[], phases: Record<Phase, string> }} Content
 *
 * @typedef {{ mg: number, concentration: number, units: number,
 *             overdraw: number, warn: boolean }} Dose
 *
 * @typedef {'idle'|'live'|'done'} TimerState
 * @typedef {{ startedAt: number, updatedAt: number, mg: number,
 *             concentration: number, units: number, overdraw: number,
 *             warn: boolean, site: string, step: number, missed: boolean,
 *             returnIndex: number | null, flags: string[],
 *             timer: TimerState }} Session
 *
 * @typedef {'idle'|'session'|'miss'|'done'|'history'} Screen
 * @typedef {{ screen: Screen, session: Session | null,
 *             last: LogEntry | null, from: Screen | null }} MachineState
 *
 * @typedef {{ ts: number, mg: number, concentration: number, units: number,
 *             site: string, missed: boolean, flags: string[] }} LogEntry
 *
 * Effects are instructions for the shell; core never performs them.
 * @typedef {{ type: 'timer', action: 'start', seconds: number, label: string, alertAt: number[] }
 *         | { type: 'timer', action: 'cancel', silent: true }
 *         | { type: 'save', session: Session }
 *         | { type: 'clear' }
 *         | { type: 'log', entry: LogEntry }
 *         | { type: 'clearLog' }
 *         | { type: 'wipe' }
 *         | { type: 'awake', on: boolean }
 *         | { type: 'haptic', kind: string }
 *         | { type: 'beep', kind: string }} Effect
 *
 * @typedef {{ screen: Screen, state: MachineState, view: object,
 *             effects: Effect[] }} Intent
 */

export const SCREENS = Object.freeze(['idle', 'session', 'miss', 'done', 'history']);
export const PHASES = Object.freeze(['prep', 'inject', 'after']);
export const TIMER_STATES = Object.freeze(['idle', 'live', 'done']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPos = (v) => isNum(v) && v > 0;
const isInt = (v) => Number.isInteger(v);
const isBool = (v) => typeof v === 'boolean';
const isStrArr = (v) => Array.isArray(v) && v.every(isStr);

/** @param {unknown} t @returns {t is TimerSpec} */
export function isTimerSpec(t) {
  return isObj(t) && isPos(t.seconds) && isStr(t.label) &&
    Array.isArray(t.alertAt) && t.alertAt.every((p) => isNum(p) && p > 0 && p < 1);
}

/**
 * Returns a list of problems; empty means valid.
 * @param {unknown} c @returns {string[]}
 */
export function validateContent(c) {
  const errs = [];
  if (!isObj(c)) return ['content is not an object'];
  if (!isInt(c.version)) errs.push('version');
  if (!Array.isArray(c.concentrations) || !c.concentrations.length || !c.concentrations.every(isPos)) {
    errs.push('concentrations');
  }
  if (!Array.isArray(c.doseChips) || !c.doseChips.every(isPos)) errs.push('doseChips');
  if (!Array.isArray(c.sites) || !c.sites.length) errs.push('sites');
  else c.sites.forEach((s, i) => {
    if (!isObj(s) || !isStr(s.id) || !isStr(s.label) || !isInt(s.order)) errs.push(`sites[${i}]`);
  });
  if (!Array.isArray(c.steps) || !c.steps.length) errs.push('steps');
  else c.steps.forEach((s, i) => {
    const ok = isObj(s) && isStr(s.id) && PHASES.includes(s.phase) && isStr(s.title) &&
      isStr(s.body) && (s.timer === null || isTimerSpec(s.timer)) &&
      (s.key === undefined || isBool(s.key));
    if (!ok) errs.push(`steps[${i}]`);
  });
  if (!isObj(c.miss) || !isStr(c.miss.title) || !isStr(c.miss.body) || !isTimerSpec(c.miss.timer)) {
    errs.push('miss');
  }
  if (!isStrArr(c.flags)) errs.push('flags');
  if (!isObj(c.phases) || !PHASES.every((p) => isStr(c.phases[p]))) errs.push('phases');
  if (Array.isArray(c.steps) && !c.steps.some((s) => s && s.id === 'press')) errs.push('steps: no press step');
  return errs;
}

/** @param {unknown} e @returns {e is LogEntry} */
export function isLogEntry(e) {
  return isObj(e) && isNum(e.ts) && isPos(e.mg) && isPos(e.concentration) &&
    isInt(e.units) && isStr(e.site) && isBool(e.missed) && isStrArr(e.flags);
}

/**
 * Keeps valid entries only; anything that isn't an array becomes [].
 * @param {unknown} v @returns {LogEntry[]}
 */
export function sanitizeLog(v) {
  return Array.isArray(v) ? v.filter(isLogEntry) : [];
}

/** @param {unknown} s @returns {s is Session} */
export function isSession(s) {
  return isObj(s) && isNum(s.startedAt) && isNum(s.updatedAt) && isPos(s.mg) &&
    isPos(s.concentration) && isInt(s.units) && isInt(s.overdraw) && isBool(s.warn) &&
    isStr(s.site) && isInt(s.step) && s.step >= 0 && isBool(s.missed) &&
    (s.returnIndex === null || isInt(s.returnIndex)) && isStrArr(s.flags) &&
    TIMER_STATES.includes(s.timer);
}

/** Recursively freezes a parsed JSON value and returns it. @template T @param {T} v @returns {T} */
export function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

/**
 * Validates and freezes a content bundle. Throws on an invalid bundle so a
 * shell fails loudly at boot instead of rendering half a procedure.
 * @param {unknown} c @returns {Content}
 */
export function loadContent(c) {
  const errs = validateContent(c);
  if (errs.length) throw new TypeError(`invalid content: ${errs.join(', ')}`);
  return deepFreeze(/** @type {Content} */ (c));
}
