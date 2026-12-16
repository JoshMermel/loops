// Shared zero-dependency constants and small pure helpers for the single-loop engine & variants.

export const DR = [-1, 0, 1, 0];
export const DC = [0, 1, 0, -1];
export const DIR_STR = ['U', 'R', 'D', 'L'];
export const DIR_WORD = ['up', 'right', 'down', 'left'];

export const NONE = 0, WHITE = 1, BLACK = 2, GRAY = 3;
export const UNKNOWN = 0, OFF = 1, LOOP = 2;
export const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;
export const FACE_UNKNOWN = 0, FACE_IN = 1, FACE_OUT = 2;

/** True if cell `u` is a plain Swiss-cheese void (not a Castle Wall, Nagareru, Slalom block, or void-backed IN/OUT room). */
export function isPlainVoidCell(P, u) {
  return Boolean(
    P.isVoid && P.isVoid[u]
    && !(P.hasCastle && P.castleAtCell[u] >= 0)
    && !(P.hasNagareru && P.nagareruWindAt[u] >= 0)
    && !(P.hasSlalom && P.slalomBlockAt[u] >= 0)
    && !(P.hasLinesweeper && P.lsAtCell[u] >= 0)
    && !(P.hasTapaLoop && P.tlAtCell[u] >= 0)
    && !(P.hasInout && P.inoutVoidMask[u]),
  );
}

/** True if puzzle `P` has at least one plain Swiss-cheese void cell. */
export function hasPlainVoids(P) {
  return Boolean(P && P.voids && P.voids.some((v) => isPlainVoidCell(P, v.r * P.cols + v.c)));
}
