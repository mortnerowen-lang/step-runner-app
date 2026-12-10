// Platform services over an injected adapter (spec A.1):
//   { haptic(kind): void, beep(kind): void,
//     keepAwake(on): Promise<void>, share(text): Promise<void> }
// createPlatform() wraps an adapter so that a missing capability or a thrown
// error never breaks a session: feedback is best-effort by design.

export const HAPTIC_KINDS = Object.freeze(['tap', 'alert', 'done', 'warn']);
export const BEEP_KINDS = Object.freeze(['alert', 'done']);

/**
 * @param {Partial<{ haptic(k: string): void, beep(k: string): void,
 *   keepAwake(on: boolean): Promise<void>, share(t: string): Promise<void> }>} adapter
 */
export function createPlatform(adapter = {}) {
  const call = (name, ...args) => {
    try { return typeof adapter[name] === 'function' ? adapter[name](...args) : undefined; } catch { return undefined; }
  };
  return {
    haptic(kind) { if (HAPTIC_KINDS.includes(kind)) call('haptic', kind); },
    beep(kind) { if (BEEP_KINDS.includes(kind)) call('beep', kind); },
    async keepAwake(on) {
      try { await call('keepAwake', on === true); } catch { /* best-effort */ }
    },
    /** @returns {Promise<boolean>} false if sharing failed or was cancelled */
    async share(text) {
      if (typeof adapter.share !== 'function') return false;
      try { await adapter.share(String(text)); return true; } catch { return false; }
    }
  };
}

/** Records every call; for tests and for shells with no capabilities. */
export function createStubPlatform() {
  const calls = [];
  return {
    calls,
    haptic(kind) { calls.push(['haptic', kind]); },
    beep(kind) { calls.push(['beep', kind]); },
    async keepAwake(on) { calls.push(['keepAwake', on]); },
    async share(text) { calls.push(['share', text]); }
  };
}
