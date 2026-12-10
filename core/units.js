// The only two formulas (spec A.2). Nothing else in the app computes a dose.

function check(mg, concentration) {
  if (!Number.isFinite(mg) || mg <= 0) throw new RangeError('mg must be a positive number');
  if (!Number.isFinite(concentration) || concentration <= 0) {
    throw new RangeError('concentration must be a positive number');
  }
}

/** @param {number} mg @param {number} concentration mg/mL @returns {number} */
export function units(mg, concentration) {
  check(mg, concentration);
  return Math.max(1, Math.round(mg / concentration * 100));
}

/** @param {number} mg @param {number} concentration mg/mL @returns {number} */
export function overdraw(mg, concentration) {
  check(mg, concentration);
  return Math.max(1, Math.round(mg * 1.1 / concentration * 100));
}

/** @param {number} u units @returns {boolean} */
export function barrelWarn(u) {
  return u > 100;
}

/**
 * Convenience for readouts that update on every keystroke: returns null
 * instead of throwing when the input is not yet a valid dose.
 * @param {number} mg @param {number} concentration
 * @returns {import('./schema.js').Dose | null}
 */
export function dose(mg, concentration) {
  if (!(mg > 0) || !(concentration > 0) || !Number.isFinite(mg) || !Number.isFinite(concentration)) {
    return null;
  }
  const u = units(mg, concentration);
  return { mg, concentration, units: u, overdraw: overdraw(mg, concentration), warn: barrelWarn(u) };
}
