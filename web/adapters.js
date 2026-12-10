// Web implementations of the core adapter contracts (spec A.1, B.1, B.2).

/** True inside the Capacitor native shell. */
export function isNativePlatform() {
  const cap = globalThis.Capacitor;
  return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

/**
 * localStorage adapter. Every JSON.parse is guarded; a corrupt value is
 * removed and reads back as null, so the store falls back to its default.
 * Returns null when localStorage is unavailable (blocked or private mode).
 */
export function createLocalStorageAdapter() {
  let ls;
  try {
    ls = globalThis.localStorage;
    ls.setItem('steprunner.probe', '1');
    ls.removeItem('steprunner.probe');
  } catch {
    return null;
  }
  return {
    async get(k) {
      let raw;
      try { raw = ls.getItem(k); } catch { return null; }
      if (raw === null) return null;
      try {
        return JSON.parse(raw);
      } catch {
        try { ls.removeItem(k); } catch { /* ignore */ }
        return null;
      }
    },
    async set(k, v) {
      try { ls.setItem(k, JSON.stringify(v)); } catch { /* quota or blocked: keep running */ }
    },
    async remove(k) {
      try { ls.removeItem(k); } catch { /* ignore */ }
    }
  };
}

/** 'share' when the Web Share API exists, 'copy' for clipboard only, else null. */
export function shareMode() {
  if (typeof navigator === 'undefined') return null;
  if (typeof navigator.share === 'function') return 'share';
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') return 'copy';
  return null;
}

const VIBRATE = { tap: 10, alert: [80], done: [120, 60, 120], warn: [200, 100, 200] };
// [frequency Hz, start offset s, duration s]
const TONES = { alert: [[880, 0, 0.12]], done: [[660, 0, 0.15], [880, 0.2, 0.25]] };

/**
 * Platform adapter: WebAudio beeps (context created lazily on the first user
 * gesture via unlock()), navigator.vibrate haptics, a screen wake lock that is
 * re-requested whenever the page becomes visible again, and Web Share or
 * clipboard for sharing.
 */
export function createWebPlatform() {
  let ctx = null;
  let wantAwake = false;
  let sentinel = null;

  function unlock() {
    if (!ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return;
      try { ctx = new AC(); } catch { ctx = null; return; }
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  async function acquire() {
    if (!wantAwake || sentinel || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    try {
      sentinel = await navigator.wakeLock.request('screen');
      sentinel.addEventListener('release', () => { sentinel = null; });
    } catch {
      sentinel = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') acquire();
  });

  return {
    unlock,
    haptic(kind) {
      if (typeof navigator.vibrate === 'function' && VIBRATE[kind] !== undefined) {
        try { navigator.vibrate(VIBRATE[kind]); } catch { /* ignore */ }
      }
    },
    beep(kind) {
      const tones = TONES[kind];
      if (!ctx || !tones) return;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const t0 = ctx.currentTime + 0.01;
      for (const [freq, at, len] of tones) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + at);
        gain.gain.exponentialRampToValueAtTime(0.3, t0 + at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0 + at);
        osc.stop(t0 + at + len + 0.02);
      }
    },
    async keepAwake(on) {
      wantAwake = on === true;
      if (wantAwake) return acquire();
      if (sentinel) {
        const s = sentinel;
        sentinel = null;
        await s.release().catch(() => {});
      }
    },
    async share(text) {
      if (typeof navigator.share === 'function') return navigator.share({ text });
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
      throw new Error('sharing unavailable');
    }
  };
}
