// Session state machine (spec A.5). Pure: every transition takes a state and
// returns an Intent { screen, state, view, effects }. The shell renders the
// view and performs the effects (timers, persistence, haptics). Nothing here
// touches storage, timers, the DOM or any platform API.

import { units as calcUnits, overdraw as calcOverdraw, barrelWarn } from './units.js';
import { isSession } from './schema.js';

/** Sessions older than this are discarded by resume(). */
export const MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Replaces {name} placeholders with values from vars; unknown names are left as-is.
 * @param {string} text @param {Record<string, string|number>} vars
 */
export function interpolate(text, vars) {
  return text.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m));
}

const CANCEL = Object.freeze({ type: 'timer', action: 'cancel', silent: true });

/**
 * @param {import('./schema.js').Content} content a bundle that passed loadContent()
 */
export function createMachine(content) {
  const steps = content.steps;
  const total = steps.length;
  const pressIndex = steps.findIndex((s) => s.id === 'press');
  const siteIds = new Set(content.sites.map((s) => s.id));

  /** @returns {import('./schema.js').MachineState} */
  const idleState = () => ({ screen: 'idle', session: null, last: null, from: null });

  const timerStart = (spec) => ({
    type: 'timer', action: 'start', seconds: spec.seconds, label: spec.label, alertAt: [...spec.alertAt]
  });

  /** @param {import('./schema.js').Session} s */
  function stepView(s) {
    const step = steps[s.step];
    return {
      index: s.step,
      n: s.step + 1,
      total,
      id: step.id,
      phase: step.phase,
      color: content.phases[step.phase],
      title: step.title,
      body: interpolate(step.body, { units: s.units, overdraw: s.overdraw }),
      key: step.key === true,
      timer: step.timer,
      timerState: s.timer,
      canBack: s.step > 0,
      canMiss: step.phase === 'inject',
      isLast: s.step === total - 1,
      flags: [...s.flags],
      dose: { mg: s.mg, concentration: s.concentration, units: s.units, overdraw: s.overdraw, warn: s.warn },
      site: s.site
    };
  }

  /** @param {import('./schema.js').MachineState} state */
  function viewFor(state) {
    switch (state.screen) {
      case 'session': return stepView(state.session);
      case 'miss': return {
        title: content.miss.title,
        body: content.miss.body,
        timer: content.miss.timer,
        timerState: state.session.timer,
        returnIndex: state.session.returnIndex
      };
      case 'done': return { entry: state.last };
      case 'history': return { from: state.from };
      default: return {};
    }
  }

  /**
   * @param {import('./schema.js').MachineState} state
   * @param {import('./schema.js').Effect[]} [effects]
   * @returns {import('./schema.js').Intent}
   */
  function intent(state, effects = []) {
    return { screen: state.screen, state, view: viewFor(state), effects };
  }

  /** A state change that keeps the session; always persists it. */
  function withSession(state, screen, session, effects = []) {
    const next = { ...state, screen, session };
    return intent(next, [...effects, { type: 'save', session }]);
  }

  const touch = (s, now, patch) => ({ ...s, ...patch, updatedAt: now });

  function finish(state, now) {
    const s = state.session;
    const entry = {
      ts: now, mg: s.mg, concentration: s.concentration, units: s.units,
      site: s.site, missed: s.missed, flags: [...s.flags]
    };
    const effects = [];
    if (s.timer === 'live') effects.push(CANCEL);
    effects.push({ type: 'log', entry }, { type: 'clear' }, { type: 'awake', on: false });
    return intent({ screen: 'done', session: null, last: entry, from: null }, effects);
  }

  const machine = {
    /** Fresh idle state. */
    init() {
      return intent(idleState());
    },

    /**
     * Restores a persisted session. Discards anything invalid or older than
     * 6 h. A timer that was running is cleared: the step is kept, the count is not.
     * @param {unknown} saved @param {{ now?: number }} [opts]
     */
    resume(saved, { now = Date.now() } = {}) {
      if (saved === null || saved === undefined) return intent(idleState());
      const valid = isSession(saved) && saved.step < total && siteIds.has(saved.site) &&
        (saved.returnIndex === null || (saved.returnIndex >= 0 && saved.returnIndex < total));
      if (!valid || now - saved.startedAt > MAX_AGE_MS) {
        return intent(idleState(), [{ type: 'clear' }]);
      }
      const session = touch(saved, now, {
        timer: saved.timer === 'live' ? 'idle' : saved.timer,
        flags: saved.flags.filter((f) => content.flags.includes(f))
      });
      const screen = session.returnIndex !== null ? 'miss' : 'session';
      return withSession(idleState(), screen, session, [{ type: 'awake', on: true }]);
    },

    /**
     * @param {import('./schema.js').MachineState} state
     * @param {{ mg: number, concentration: number, site: string, now?: number }} opts
     */
    start(state, { mg, concentration, site, now = Date.now() }) {
      if (state.screen === 'session' || state.screen === 'miss') return intent(state);
      if (!(mg > 0) || !Number.isFinite(mg)) throw new RangeError('mg must be > 0');
      // Any positive concentration: the presets come from content.concentrations,
      // and the stock calculator can supply others.
      if (!(concentration > 0) || !Number.isFinite(concentration)) throw new RangeError('concentration must be > 0');
      if (!siteIds.has(site)) throw new RangeError('unknown site');
      const u = calcUnits(mg, concentration);
      const session = {
        startedAt: now, updatedAt: now, mg, concentration,
        units: u, overdraw: calcOverdraw(mg, concentration), warn: barrelWarn(u),
        site, step: 0, missed: false, returnIndex: null, flags: [], timer: 'idle'
      };
      return withSession({ ...state, last: null, from: null }, 'session', session, [{ type: 'awake', on: true }]);
    },

    /**
     * Primary action. On a timer step whose timer has not run, starts it.
     * Otherwise advances (cancelling a live timer silently); on the last
     * step, finishes and logs.
     */
    next(state, { now = Date.now() } = {}) {
      if (state.screen !== 'session') return intent(state);
      const s = state.session;
      const step = steps[s.step];
      if (step.timer && s.timer === 'idle') {
        return withSession(state, 'session', touch(s, now, { timer: 'live' }), [timerStart(step.timer)]);
      }
      if (s.step === total - 1) return finish(state, now);
      const effects = s.timer === 'live' ? [CANCEL] : [];
      return withSession(state, 'session', touch(s, now, { step: s.step + 1, timer: 'idle' }), effects);
    },

    /** Back one step. A live timer is cancelled silently. In miss, same as resumeFromMiss. */
    back(state, { now = Date.now() } = {}) {
      if (state.screen === 'miss') return machine.resumeFromMiss(state, { now });
      if (state.screen === 'history') return machine.closeHistory(state);
      if (state.screen !== 'session' || state.session.step === 0) return intent(state);
      const s = state.session;
      const effects = s.timer === 'live' ? [CANCEL] : [];
      return withSession(state, 'session', touch(s, now, { step: s.step - 1, timer: 'idle' }), effects);
    },

    /** Starts (or restarts) the timer of the current step or of the miss screen. */
    startTimer(state, { now = Date.now() } = {}) {
      const s = state.session;
      if (!s || s.timer === 'live') return intent(state);
      const spec = state.screen === 'miss' ? content.miss.timer
        : state.screen === 'session' ? steps[s.step].timer : null;
      if (!spec) return intent(state);
      return withSession(state, state.screen, touch(s, now, { timer: 'live' }), [timerStart(spec)]);
    },

    /** Called by the shell when the running timer crosses an alertAt threshold. */
    timerAlert(state) {
      if (!state.session || state.session.timer !== 'live') return intent(state);
      return intent(state, [{ type: 'haptic', kind: 'alert' }, { type: 'beep', kind: 'alert' }]);
    },

    /** Called by the shell when the running timer reaches zero. */
    timerDone(state, { now = Date.now() } = {}) {
      const s = state.session;
      if (!s || s.timer !== 'live') return intent(state);
      return withSession(state, state.screen, touch(s, now, { timer: 'done' }), [
        { type: 'haptic', kind: 'done' }, { type: 'beep', kind: 'done' }
      ]);
    },

    /** Inject phase only. Sets missed and remembers the press step to return to. */
    miss(state, { now = Date.now() } = {}) {
      if (state.screen !== 'session') return intent(state);
      const s = state.session;
      if (steps[s.step].phase !== 'inject') return intent(state);
      const effects = s.timer === 'live' ? [CANCEL] : [];
      effects.push({ type: 'haptic', kind: 'warn' }, timerStart(content.miss.timer));
      const session = touch(s, now, { missed: true, returnIndex: pressIndex, timer: 'live' });
      return withSession(state, 'miss', session, effects);
    },

    /** Leaves the miss screen for the remembered press step. */
    resumeFromMiss(state, { now = Date.now() } = {}) {
      if (state.screen !== 'miss') return intent(state);
      const s = state.session;
      const effects = s.timer === 'live' ? [CANCEL] : [];
      const session = touch(s, now, { step: s.returnIndex, returnIndex: null, timer: 'idle' });
      return withSession(state, 'session', session, effects);
    },

    /** Toggles one of content.flags on the live session. */
    toggleFlag(state, flag, { now = Date.now() } = {}) {
      const s = state.session;
      if (!s || state.screen !== 'session' || !content.flags.includes(flag)) return intent(state);
      const flags = s.flags.includes(flag) ? s.flags.filter((f) => f !== flag)
        : content.flags.filter((f) => f === flag || s.flags.includes(f));
      return withSession(state, 'session', touch(s, now, { flags }));
    },

    /** From idle or done. */
    showHistory(state) {
      if (state.screen !== 'idle' && state.screen !== 'done') return intent(state);
      return intent({ ...state, screen: 'history', from: state.screen });
    },

    closeHistory(state) {
      if (state.screen !== 'history') return intent(state);
      return intent({ ...state, screen: state.from || 'idle', from: null });
    },

    clearHistory(state) {
      if (state.screen !== 'history') return intent(state);
      return intent(state, [{ type: 'clearLog' }]);
    },

    /** From done back to idle. */
    newSession(state) {
      if (state.screen !== 'done') return intent(state);
      return intent(idleState());
    },

    /** Drops the live session (if any) and all stored data. */
    reset(state) {
      const effects = state.session && state.session.timer === 'live' ? [CANCEL] : [];
      effects.push({ type: 'wipe' }, { type: 'awake', on: false });
      return intent(idleState(), effects);
    }
  };
  return machine;
}
