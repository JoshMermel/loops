// Shared zero-dependency constants and small pure helpers for the single-loop engine & variants.

export const DR = [-1, 0, 1, 0];
export const DC = [0, 1, 0, -1];
export const DIR_STR = ['U', 'R', 'D', 'L'];
export const DIR_WORD = ['up', 'right', 'down', 'left'];
export const DIR_IDX = { U: 0, R: 1, D: 2, L: 3 };
export const DIR_ARROW = { U: '↑', R: '→', D: '↓', L: '←', '': '' };

export const NONE = 0, WHITE = 1, BLACK = 2, GRAY = 3;
export const UNKNOWN = 0, OFF = 1, LOOP = 2;
export const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;
export const FACE_UNKNOWN = 0, FACE_IN = 1, FACE_OUT = 2;

export const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert'];

export const TIER_INFO = {
  Beginner: { name: 'Beginner', blurb: 'direct clue deductions, dead ends, forced exits, and avoiding early loop closures' },
  Medium: { name: 'Medium', blurb: 'local multi-segment inferences, basic inside/outside shading, and 1-step local lookahead' },
  Hard: { name: 'Hard', blurb: 'advanced clue-parity shading, global topology (pockets, chokepoints, paired ends), and short single-thread lookahead' },
  Expert: { name: 'Expert', blurb: 'long or multi-front lookahead chains, full multi-rule trial and error, or beyond what Hint can explain' },
};

export const beyondHints = (puzzle) => puzzle.rules === 'unsolved';

/** True if cell `u` is a plain Swiss-cheese void (not occupied by a void-backed variant such as Castle Wall or IN/OUT). */
export function isPlainVoidCell(P, u) {
  if (!P || !P.isVoid || !P.isVoid[u]) return false;
  if (P.plainVoidMask) return P.plainVoidMask[u] === 1;
  return true;
}

/** True if puzzle `P` has at least one plain Swiss-cheese void cell. */
export function hasPlainVoids(P) {
  if (!P) return false;
  if (typeof P.hasPlainVoids === 'boolean') return P.hasPlainVoids;
  return Boolean(P.voids && P.voids.some((v) => isPlainVoidCell(P, v.r * P.cols + v.c)));
}
