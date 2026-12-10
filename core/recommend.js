// Site rotation and log queries. Pure functions over a LogEntry[].

import { units as calcUnits } from './units.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Most recent use of a site, or null if never used.
 * @param {import('./schema.js').LogEntry[]} log @param {string} siteId @returns {number|null}
 */
export function lastUsed(log, siteId) {
  let t = null;
  for (const e of log) if (e.site === siteId && (t === null || e.ts > t)) t = e.ts;
  return t;
}

/**
 * Least recently used site. A never-used site wins; ties go to the lower
 * `order`, so an empty log starts at the first site and a full cycle wraps.
 * @param {import('./schema.js').LogEntry[]} log
 * @param {import('./schema.js').Site[]} sites
 * @param {number} [now]
 * @returns {{ id: string, label: string, lastUsed: number|null, daysAgo: number|null }}
 */
export function recommendSite(log, sites, now = Date.now()) {
  const ordered = [...sites].sort((a, b) => a.order - b.order);
  let best = null;
  for (const s of ordered) {
    const t = lastUsed(log, s.id);
    if (t === null) return { id: s.id, label: s.label, lastUsed: null, daysAgo: null };
    if (best === null || t < best.t) best = { s, t };
  }
  return {
    id: best.s.id,
    label: best.s.label,
    lastUsed: best.t,
    daysAgo: Math.max(0, Math.floor((now - best.t) / DAY_MS))
  };
}

/**
 * Newest first, at most `limit` entries.
 * @param {import('./schema.js').LogEntry[]} log @param {number} [limit]
 */
export function history(log, limit = 20) {
  return [...log].sort((a, b) => b.ts - a.ts).slice(0, limit);
}

/**
 * The `?seed=1` fixture: one entry per site, oldest first in site order,
 * at N..1 days ago (4, 3, 2, 1 for the four bundled sites). Dose values come
 * from the bundle (first chip, first concentration) through the units formula.
 * @param {import('./schema.js').Content} content @param {number} [now]
 * @returns {import('./schema.js').LogEntry[]}
 */
export function seedLog(content, now = Date.now()) {
  const ordered = [...content.sites].sort((a, b) => a.order - b.order);
  const mg = content.doseChips[0];
  const concentration = content.concentrations[0];
  return ordered.map((s, i) => ({
    ts: now - (ordered.length - i) * DAY_MS,
    mg,
    concentration,
    units: calcUnits(mg, concentration),
    site: s.id,
    missed: false,
    flags: []
  }));
}
