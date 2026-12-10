// The only two formulas (spec A.2), at the app's single concentration of
// 100 mg/mL: units = mg / concentration * 100, so 1 unit is 1 mg and both
// formulas reduce to rounding. Nothing else in the app computes a dose.

/** The fixed concentration, mg/mL. content.json carries the same value. */
const CONCENTRATION = 100;

function check(mg) {
  if (!Number.isFinite(mg) || mg <= 0) throw new RangeError('mg must be a positive number');
}

/** @param {number} mg @returns {number} units on a 100-unit (1 mL) barrel */
export function units(mg) {
  check(mg);
  return Math.max(1, Math.round(mg));
}

/** @param {number} mg @returns {number} units to pull to: the dose plus 10% */
export function overdraw(mg) {
  check(mg);
  return Math.max(1, Math.round(mg * 1.1));
}

/** @param {number} u units @returns {boolean} */
export function barrelWarn(u) {
  return u > 100;
}

/**
 * Convenience for readouts that update on every keystroke: returns null
 * instead of throwing when the input is not yet a valid dose. Keeps the
 * stored `concentration` field so sessions and log entries keep their shape.
 * @param {number} mg
 * @returns {import('./schema.js').Dose | null}
 */
export function dose(mg) {
  if (!(mg > 0) || !Number.isFinite(mg)) return null;
  const u = units(mg);
  return { mg, concentration: CONCENTRATION, units: u, overdraw: overdraw(mg), warn: barrelWarn(u) };
}
