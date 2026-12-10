// Native adapters for the Capacitor iOS shell (spec C.2, C.4). Loaded by
// app.js only when Capacitor reports a native platform. Uses the plugin
// proxies the native bridge injects as Capacitor.Plugins, so no bundler and
// no plugin JavaScript are needed.
//
//   storage   -> Preferences (@capacitor/preferences)
//   haptic    -> Haptics impact / notification (@capacitor/haptics)
//   keepAwake -> KeepAwake (@capacitor-community/keep-awake)
//   share     -> StepShare, the app's own UIActivityViewController plugin
//   beep      -> WebAudio, shared with the web adapter
//   alerts    -> LocalNotifications while the app is in the background

import { createWebPlatform } from './adapters.js';

const plugins = () => (globalThis.Capacitor && globalThis.Capacitor.Plugins) || {};

/** Storage adapter over Preferences. Values are JSON; corrupt ones reset. */
export function createPreferencesStorage() {
  const { Preferences } = plugins();
  if (!Preferences) return null;
  return {
    async get(key) {
      let value;
      try { ({ value } = await Preferences.get({ key })); } catch { return null; }
      if (value === null || value === undefined) return null;
      try {
        return JSON.parse(value);
      } catch {
        await Preferences.remove({ key }).catch(() => {});
        return null;
      }
    },
    async set(key, v) {
      await Preferences.set({ key, value: JSON.stringify(v) });
    },
    async remove(key) {
      await Preferences.remove({ key });
    }
  };
}

const HAPTICS = {
  tap: ['impact', { style: 'LIGHT' }],
  alert: ['impact', { style: 'HEAVY' }],
  done: ['notification', { type: 'SUCCESS' }],
  warn: ['notification', { type: 'WARNING' }]
};

// Local notification ids reserved for countdown alerts.
const NOTE_IDS = [9101, 9102, 9103, 9104, 9105, 9106];

export function createNativePlatform() {
  const web = createWebPlatform();
  const { Haptics, KeepAwake, LocalNotifications, StepShare } = plugins();
  let pending = [];
  let asked = false;

  async function cancelAlerts() {
    if (!LocalNotifications || !pending.length) return;
    const notifications = pending;
    pending = [];
    try { await LocalNotifications.cancel({ notifications }); } catch { /* already delivered */ }
  }

  return {
    unlock: web.unlock,
    beep: web.beep,

    haptic(kind) {
      const h = HAPTICS[kind];
      if (!Haptics || !h) return;
      Promise.resolve(Haptics[h[0]](h[1])).catch(() => {});
    },

    async keepAwake(on) {
      if (!KeepAwake) return;
      await (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep());
    },

    async share(text) {
      if (StepShare) return StepShare.share({ text });
      return web.share(text);
    },

    /** Asks once for notification permission (at the first session start). */
    async prepare() {
      if (asked || !LocalNotifications) return;
      asked = true;
      try {
        const { display } = await LocalNotifications.checkPermissions();
        if (display === 'prompt' || display === 'prompt-with-rationale') await LocalNotifications.requestPermissions();
      } catch { /* the countdown still works in the foreground */ }
    },

    /**
     * Schedules the remaining countdown alerts while the app is in the
     * background. items: [{ at: epoch ms, title, body }].
     */
    async scheduleAlerts(items) {
      if (!LocalNotifications) return;
      await cancelAlerts();
      const notifications = items.slice(0, NOTE_IDS.length).map((it, i) => ({
        id: NOTE_IDS[i],
        title: it.title,
        body: it.body,
        schedule: { at: new Date(it.at), allowWhileIdle: true }
      }));
      if (!notifications.length) return;
      pending = notifications.map((n) => ({ id: n.id }));
      try { await LocalNotifications.schedule({ notifications }); } catch { pending = []; }
    },

    cancelAlerts
  };
}
