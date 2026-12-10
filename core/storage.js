// Persistence over an injected adapter (spec A.1):
//   { get(k): Promise<any>, set(k, v): Promise<void>, remove(k): Promise<void> }
// Adapters store JSON-safe values. Anything that comes back malformed is
// treated as missing and reset, so a corrupt key can never stop a boot.

import { isSession, isLogEntry, sanitizeLog } from './schema.js';

export const KEYS = Object.freeze({
  session: 'steprunner.session',
  log: 'steprunner.log',
  prefs: 'steprunner.prefs'
});

/** @typedef {{ concentration: number|null, mg: number|null, completed: number, installHintDismissed: boolean }} Prefs */

/** @type {Readonly<Prefs>} */
export const DEFAULT_PREFS = Object.freeze({
  concentration: null,
  mg: null,
  completed: 0,
  installHintDismissed: false
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const PREF_CHECKS = {
  concentration: (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0),
  mg: (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0),
  completed: (v) => Number.isInteger(v) && v >= 0,
  installHintDismissed: (v) => typeof v === 'boolean'
};

/** @param {unknown} v @returns {Prefs} */
export function sanitizePrefs(v) {
  const out = { ...DEFAULT_PREFS };
  if (!isObj(v)) return out;
  for (const k of Object.keys(PREF_CHECKS)) if (PREF_CHECKS[k](v[k])) out[k] = v[k];
  return out;
}

/**
 * @param {{ get(k: string): Promise<any>, set(k: string, v: any): Promise<void>, remove(k: string): Promise<void> }} adapter
 */
export function createStore(adapter) {
  async function read(key) {
    try { return await adapter.get(key); } catch { return undefined; }
  }
  async function drop(key) {
    try { await adapter.remove(key); } catch { /* nothing left to do */ }
  }
  const present = (v) => v !== undefined && v !== null;

  const store = {
    /** @returns {Promise<import('./schema.js').Session|null>} */
    async loadSession() {
      const v = await read(KEYS.session);
      if (isSession(v)) return v;
      if (present(v)) await drop(KEYS.session);
      return null;
    },
    async saveSession(session) {
      if (!isSession(session)) throw new TypeError('not a session');
      await adapter.set(KEYS.session, session);
    },
    async clearSession() {
      await drop(KEYS.session);
    },

    /** Oldest first, as written. Invalid entries are skipped; a non-array is reset. */
    async loadLog() {
      const v = await read(KEYS.log);
      if (present(v) && !Array.isArray(v)) await drop(KEYS.log);
      return sanitizeLog(v);
    },
    /** @param {import('./schema.js').LogEntry[]} entries replaces the whole log */
    async saveLog(entries) {
      const log = sanitizeLog(entries);
      await adapter.set(KEYS.log, log);
      return log;
    },
    async appendLog(entry) {
      if (!isLogEntry(entry)) throw new TypeError('not a log entry');
      const log = await store.loadLog();
      log.push(entry);
      await adapter.set(KEYS.log, log);
      return log;
    },
    /** Replaces the flags of the entry with timestamp ts. */
    async setEntryFlags(ts, flags) {
      const log = await store.loadLog();
      const e = log.find((x) => x.ts === ts);
      if (!e) return log;
      e.flags = flags.filter((f) => typeof f === 'string');
      await adapter.set(KEYS.log, log);
      return log;
    },
    async clearLog() {
      await drop(KEYS.log);
    },

    /** @returns {Promise<Prefs>} */
    async loadPrefs() {
      return sanitizePrefs(await read(KEYS.prefs));
    },
    /** Merges a patch over the stored prefs. @param {Partial<Prefs>} patch */
    async savePrefs(patch) {
      const prefs = sanitizePrefs({ ...(await store.loadPrefs()), ...patch });
      await adapter.set(KEYS.prefs, prefs);
      return prefs;
    },

    /** Removes every key this app writes. */
    async wipe() {
      for (const k of Object.values(KEYS)) await drop(k);
    }
  };
  return store;
}

/**
 * In-memory adapter for tests and as a fallback when no persistent storage
 * exists. Values round-trip through JSON, like the real adapters.
 * @param {Record<string, any>} [initial]
 */
export function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async get(k) { return data.has(k) ? JSON.parse(data.get(k)) : null; },
    async set(k, v) { data.set(k, JSON.stringify(v)); },
    async remove(k) { data.delete(k); },
    keys: () => [...data.keys()]
  };
}
