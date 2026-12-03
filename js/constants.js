// Shared zero-dependency constants and small pure helpers for the single-loop engine & variants.

export const DR = [-1, 0, 1, 0];
export const DC = [0, 1, 0, -1];
export const DIR_STR = ['U', 'R', 'D', 'L'];
export const DIR_WORD = ['up', 'right', 'down', 'left'];

export const NONE = 0, WHITE = 1, BLACK = 2, GRAY = 3;
export const UNKNOWN = 0, OFF = 1, LOOP = 2;
export const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;

/** True if cell `u` is a plain Swiss-cheese void (not a Castle Wall block or void-backed IN/OUT room). */
export function isPlainVoidCell(P, u) {
  return Boolean(
    P.isVoid && P.isVoid[u]
    && !(P.hasCastle && P.castleAtCell[u] >= 0)
    && !(P.hasInout && P.inoutVoidMask[u]),
  );
}

/** True if puzzle `P` has at least one plain Swiss-cheese void cell. */
export function hasPlainVoids(P) {
  return Boolean(P && P.voids && P.voids.some((v) => isPlainVoidCell(P, v.i !== undefined ? v.i : v.r * P.cols + v.c)));
}

/**
 * Build a flat Compressed Sparse Row (CSR) lookup `{ off: Int32Array(numBuckets + 1), data: Int32Array }`
 * from parallel bucket/value arrays (or an array of per-bucket lists).
 */
export function buildCSRFromLists(numBuckets, lists) {
  const off = new Int32Array(numBuckets + 1);
  for (let b = 0; b < numBuckets; b++) off[b + 1] = off[b] + (lists[b] ? lists[b].length : 0);
  const data = new Int32Array(off[numBuckets]);
  for (let b = 0; b < numBuckets; b++) {
    const list = lists[b];
    if (!list || !list.length) continue;
    let p = off[b];
    for (let i = 0; i < list.length; i++) data[p++] = list[i];
  }
  return { off, data };
}
