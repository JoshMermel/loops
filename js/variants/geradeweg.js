// Geradeweg ("Straight Path") constraint module (pure logic, no DOM).
//
// Rules: each clue is a circled positive integer `n` (`n >= 1`, CSV `r:c:GW<n>`) placed on a grid
// intersection `(r, c)`. The single closed loop must pass through every circled number, and every
// straight segment of the loop touching that number must have total length exactly `n`:
//   * Straight through the circle: the single maximal straight segment containing it has length `n`
//     (so `n = 1` can never go straight through — a straight run always has length >= 2).
//   * Turning 90° at the circle: BOTH orthogonal straight arms meeting at that corner have length `n`.

import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import {
  DIR_WORD, PERP_DIRS, CORNERS,
  buildVertexRays, drawnArmLen, buildTwoArmPlacement, twoArmPlacementFeasible,
  collectPlacementWatchEdges, buildEdgeWakeCSR, propagateTwoArmClue, intersectTwoArmClue,
  classifyTwoArmMoves, legFailureReason, legFitsFast, isArmCapped, formatChainEdgeSets,
  findTwoArmPair, describeTwoArmPairForced,
} from './_segment_rays.js';

/** True if edge `x` is in any Geradeweg clue's local watch neighborhood (used for lookahead frontier). */
export function isGeradeEdge(P, x) {
  return Boolean(P.hasGeradeweg && P._gwEdgeMask && P._gwEdgeMask[x]);
}

/**
 * Compile Geradeweg clues onto puzzle `P`.
 * Attaches: `geradeweg`, `hasGeradeweg`, `geradeAtCell`, `geradeImpossible`,
 * `_egwOff`, `_egwData`, `_gwEdgeMask`.
 */
export function compileGeradeweg(P, raw) {
  const { rows, cols, N, numEdges, isVoid, clueAt, midloopAtCell, edgeA } = P;
  const rawGw = Array.isArray(raw.geradeweg) ? raw.geradeweg : [];
  const geradeweg = [];
  let geradeAtCell = null;
  let geradeImpossible = false;
  let _egwOff = null;
  let _egwData = null;
  let _gwEdgeMask = null;

  if (rawGw.length > 0) {
    geradeAtCell = new Int16Array(N).fill(-1);
    for (let k = 0; k < rawGw.length; k++) {
      const { r, c, n } = rawGw[k];
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
        throw new Error(`geradeweg clue out of bounds at ${r},${c}`);
      }
      if (!Number.isInteger(n) || n < 1 || n >= Math.max(rows, cols)) {
        throw new Error(`bad geradeweg number "${n}" at ${r},${c}`);
      }
      const cell = r * cols + c;
      if (isVoid[cell]) throw new Error(`geradeweg clue on void cell at ${r},${c}`);
      if (clueAt[cell] >= 0) throw new Error(`geradeweg clue collides with circle clue at ${r},${c}`);
      if (midloopAtCell && midloopAtCell[cell] >= 0) throw new Error(`geradeweg clue collides with midloop dot at ${r},${c}`);
      if (geradeAtCell[cell] >= 0) throw new Error(`duplicate geradeweg clue at ${r},${c}`);
      geradeAtCell[cell] = k;
      geradeweg.push({ r, c, n, cell, rayE: null, rayV: null, placements: [], watchEdges: null });
    }

    for (let k = 0; k < geradeweg.length; k++) {
      const g = geradeweg[k];
      const { cell, n } = g;
      const { rayE, rayV } = buildVertexRays(P, cell, n + 1);
      g.rayE = rayE;
      g.rayV = rayV;

      const cellOk = (u) => {
        const k2 = geradeAtCell[u];
        return k2 < 0 || geradeweg[k2].n === n;
      };

      const placements = [];
      if (n >= 2) {
        for (let a = 1; a < n; a++) {
          const plV = buildTwoArmPlacement(P, rayE, rayV, 'V', 0, a, 2, n - a, cellOk);
          if (plV) placements.push(plV);
        }
        for (let a = 1; a < n; a++) {
          const plH = buildTwoArmPlacement(P, rayE, rayV, 'H', 1, a, 3, n - a, cellOk);
          if (plH) placements.push(plH);
        }
      }
      for (let ci = 0; ci < 4; ci++) {
        const [d1, d2] = CORNERS[ci];
        const plC = buildTwoArmPlacement(P, rayE, rayV, 'C', d1, n, d2, n, cellOk);
        if (plC) placements.push(plC);
      }

      g.placements = placements;
      if (placements.length === 0) geradeImpossible = true;
      g.watchEdges = collectPlacementWatchEdges(rayE, placements);
    }

    const csr = buildEdgeWakeCSR(numEdges, edgeA, geradeweg);
    _egwOff = csr.off;
    _egwData = csr.data;
    _gwEdgeMask = csr.edgeMask;
  }

  P.geradeweg = geradeweg;
  P.hasGeradeweg = geradeweg.length > 0;
  P.geradeAtCell = geradeAtCell;
  P.geradeImpossible = geradeImpossible;
  P._egwOff = _egwOff;
  P._egwData = _egwData;
  P._gwEdgeMask = _gwEdgeMask;
}

/** Serialize Geradeweg clues into CSV tokens `r:c:GW<n>`. */
function serializeGeradeweg(p, parts) {
  for (const g of p.geradeweg || []) parts.push(`${g.r}:${g.c}:GW${g.n}`);
}

/** Parse a Geradeweg CSV token `(r, c, tag, acc)`. Returns true if matched. */
function parseGeradewegToken(r, c, tag, acc) {
  if (!tag.startsWith('GW') || tag.length < 3) return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 1) return false;
  acc.geradeweg.push({ r, c, n });
  return true;
}

/** Symmetry serialization for Geradeweg clues under dihedral transform `(swap, flipR, flipC)`. */
function symmetryGeradeweg(p, swap, flipR, flipC) {
  const list = p.geradeweg || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|GW:' + list.map((g) => {
    let r = g.r, c = g.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${g.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Geradeweg clues 90° clockwise: `(r, c) -> (c, rows - 1 - r)`. */
function rotateGeradewegCW(P) {
  const R = P.rows;
  return (P.geradeweg || []).map((g) => ({ r: g.c, c: R - 1 - g.r, n: g.n }));
}

// ------------------------------------------------------------ Placement feasibility & exact propagator

/** True if Geradeweg clue `g` has at least one feasible placement in `st`. */
function hasValidGeradePlacement(st, g) {
  const pls = g.placements;
  for (let i = 0; i < pls.length; i++) {
    if (twoArmPlacementFeasible(st, pls[i])) return true;
  }
  return false;
}

/** Exact solver propagator for Geradeweg clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateGeradeClue(P, st, k, setEdge) {
  return propagateTwoArmClue(P, st, P.geradeweg[k], setEdge);
}

// ------------------------------------------------------------ Direct loop satisfaction checks

function isSingleGeradeSatisfied(P, e, g) {
  const { ed, nb } = P;
  const c4 = g.cell * 4;
  let d1 = -1, d2 = -1, cnt = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[c4 + d];
    if (x >= 0 && e[x] === E_ON) {
      if (cnt === 0) d1 = d;
      else if (cnt === 1) d2 = d;
      cnt++;
    }
  }
  if (cnt !== 2) return false;
  const l1 = drawnArmLen(ed, nb, e, g.cell, d1);
  const l2 = drawnArmLen(ed, nb, e, g.cell, d2);
  if ((d1 ^ 2) === d2) return (l1 + l2) === g.n;
  return l1 === g.n && l2 === g.n;
}

/** Return index of first Geradeweg clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedGerade(P, e) {
  if (!P.hasGeradeweg) return -1;
  for (let k = 0; k < P.geradeweg.length; k++) {
    if (!isSingleGeradeSatisfied(P, e, P.geradeweg[k])) return k;
  }
  return -1;
}

/** True if every Geradeweg clue on `P` is satisfied by the completed loop in `e`. */
function isGeradeSatisfied(P, e) {
  return firstUnsatisfiedGerade(P, e) < 0;
}

/** Return first Geradeweg clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedGeradeOnClose(P, st, closingEdge) {
  if (!P.hasGeradeweg) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedGerade(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function geradeContradiction(P, st) {
  if (!P.hasGeradeweg) return null;
  for (let k = 0; k < P.geradeweg.length; k++) {
    const g = P.geradeweg[k];
    if (!hasValidGeradePlacement(st, g)) return { kind: 'geradeweg', gwIdx: k, cell: g.cell, n: g.n };
  }
  return null;
}

// ------------------------------------------------------------ Live error states & Auto-X

/** Zero-false-positive live error & satisfied ('done') states for Geradeweg circles. */
export function geradeStates(P, marks) {
  if (!P.hasGeradeweg) return [];
  const e = marks.edges;
  const autoX = marks.autoE;
  const fakeSt = { e, cell: null };
  const { ed, nb } = P;
  return P.geradeweg.map((g) => {
    if (!hasValidGeradePlacement(fakeSt, g)) return 'bad';
    const c4 = g.cell * 4;
    let d1 = -1, d2 = -1, cnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (cnt === 0) d1 = d;
        else if (cnt === 1) d2 = d;
        cnt++;
      }
    }
    if (cnt !== 2) return '';
    const l1 = drawnArmLen(ed, nb, e, g.cell, d1);
    const l2 = drawnArmLen(ed, nb, e, g.cell, d2);
    const okLen = (d1 ^ 2) === d2 ? (l1 + l2 === g.n) : (l1 === g.n && l2 === g.n);
    if (okLen && isArmCapped(P, e, autoX, g.rayE, g.rayV, d1, l1) && isArmCapped(P, e, autoX, g.rayE, g.rayV, d2, l2)) {
      return 'done';
    }
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Geradeweg (zero spoilers):
 *   1. Edge directly between two adjacent Geradeweg clues with different numbers -> X.
 *   2. `n = 1` clue with 1 drawn edge -> opposite edge X + cap after 1 step X.
 *   3. Known turn (2 perpendicular drawn edges) -> cap at step `n` when `n` edges are drawn along an arm.
 *   4. Known straight (2 opposite drawn edges) whose drawn straight length already equals `n` -> both caps X.
 */
function autoXGerade(P, w, add) {
  if (!P.hasGeradeweg) return;
  const { ed, nb, geradeweg, geradeAtCell } = P;

  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    const c4 = g.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      const u = nb[c4 + d];
      const ok2 = geradeAtCell[u];
      if (ok2 >= 0 && geradeweg[ok2].n !== g.n) add(x);
      if (w[x] === 1) onDirs.push(d);
    }

    if (g.n === 1 && onDirs.length === 1) {
      const d = onDirs[0];
      const opp = ed[c4 + (d ^ 2)];
      if (opp >= 0) add(opp);
      if (g.rayE[d].length > 1) add(g.rayE[d][1]);
    } else if (onDirs.length === 2) {
      const [d1, d2] = onDirs;
      const l1 = drawnArmLen(ed, nb, w, g.cell, d1);
      const l2 = drawnArmLen(ed, nb, w, g.cell, d2);
      if ((d1 ^ 2) === d2) {
        if (l1 + l2 === g.n) {
          if (l1 < g.rayE[d1].length) add(g.rayE[d1][l1]);
          if (l2 < g.rayE[d2].length) add(g.rayE[d2][l2]);
        }
      } else {
        if (l1 === g.n && g.n < g.rayE[d1].length) add(g.rayE[d1][g.n]);
        if (l2 === g.n && g.n < g.rayE[d2].length) add(g.rayE[d2][g.n]);
      }
    }
  }
}

// ------------------------------------------------------------ Human-style Geradeweg rules

function gwLegFits(P, st, g, d, len) {
  const atCell = P.geradeAtCell, gw = P.geradeweg, gn = g.n;
  return legFitsFast(P, st, g.rayE, g.rayV, d, len, (u) => {
    const k2 = atCell[u];
    return k2 >= 0 && gw[k2].n !== gn;
  });
}

function gwLegFail(P, st, g, d, len) {
  return legFailureReason(P, st, g.rayE, g.rayV, d, len, (u) => {
    const k2 = P.geradeAtCell[u];
    return (k2 >= 0 && P.geradeweg[k2].n !== g.n)
      ? { why: 'diffClue', hit: u, otherN: P.geradeweg[k2].n }
      : null;
  });
}

/**
 * Beginner: a `1` clue must always turn 90° (never straight through).
 *   - If one direction `d` on an axis is blocked (border/X), the opposite direction `d^2` must go ON (length 1) and cap at step 1.
 *   - If one direction `d` is already ON, its opposite `d^2` must be OFF and cap at step 1 must be OFF.
 */
export function findGeradeOneWall(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, geradeweg } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    if (g.n !== 1) continue;
    const c4 = g.cell * 4;
    const sets = [];
    const dirs = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      const opp = ed[c4 + (d ^ 2)];
      if (x >= 0 && e[x] === E_ON) {
        if ((opp < 0 || e[opp] !== E_ON) && g.rayE[d].length >= 1 && (g.rayE[d].length < 2 || e[g.rayE[d][1]] !== E_ON)) {
          const before = sets.length;
          if (opp >= 0) pushUnique(opp, E_OFF);
          if (g.rayE[d].length > 1) pushUnique(g.rayE[d][1], E_OFF);
          if (sets.length > before) dirs.push(d);
        }
      } else if ((x < 0 || e[x] === E_OFF) && opp >= 0 && e[opp] !== E_OFF) {
        const oppDir = d ^ 2;
        if (gwLegFits(P, st, g, oppDir, 1)) {
          const before = sets.length;
          pushUnique(opp, E_ON);
          if (g.rayE[oppDir].length > 1) pushUnique(g.rayE[oppDir][1], E_OFF);
          if (sets.length > before) dirs.push(oppDir);
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: 1, dirs } });
    }
  }
  return out;
}

/** Beginner: adjacent Geradeweg clues with different numbers cannot connect directly. */
export function findGeradeDiffAdj(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, nb, geradeweg, geradeAtCell } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    for (const d of [1, 2]) {
      const x = ed[g.cell * 4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const u = nb[g.cell * 4 + d];
      const k2 = geradeAtCell[u];
      if (k2 >= 0 && geradeweg[k2].n !== g.n) {
        out.push({ sets: [['e', x, E_OFF]], info: { gwIdx: k, cell: g.cell, otherCell: u, n: g.n, otherN: geradeweg[k2].n, edge: x } });
      }
    }
  }
  return out;
}

/** Beginner: clue `n >= 2` known to turn extends each drawn arm to exact length `n` and caps at `n`. */
export function findGeradeTurnExtend(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, geradeweg } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    if (g.n < 2) continue;
    const c4 = g.cell * 4;
    const sets = [];
    const dirs = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_ON) continue;
      const opp = ed[c4 + (d ^ 2)];
      const oppBlocked = opp < 0 || e[opp] === E_OFF;
      const p0 = ed[c4 + PERP_DIRS[d][0]], p1 = ed[c4 + PERP_DIRS[d][1]];
      const hasPerpOn = (p0 >= 0 && e[p0] === E_ON) || (p1 >= 0 && e[p1] === E_ON);
      if (oppBlocked || hasPerpOn) {
        if (opp >= 0 && e[opp] === E_ON) continue;
        if (!gwLegFits(P, st, g, d, g.n)) continue;
        const re = g.rayE[d];
        const before = sets.length;
        if (opp >= 0) pushUnique(opp, E_OFF);
        for (let s = 0; s < g.n; s++) pushUnique(re[s], E_ON);
        if (g.n < re.length) pushUnique(re[g.n], E_OFF);
        if (sets.length > before) dirs.push(d);
      }
    }
    if (sets.length) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, dirs } });
    }
  }
  return out;
}

/**
 * Beginner: clue `n >= 2` known to go straight along an axis spans remaining required segments
 * when one side's max reach is `< n`, or caps an end once its exact length is pinned.
 */
export function findGeradeStraightSpan(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, nb, geradeweg } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    if (g.n < 2) continue;
    const c4 = g.cell * 4;
    const u = ed[c4], r = ed[c4 + 1], dn = ed[c4 + 2], l = ed[c4 + 3];
    const vStraight = (u >= 0 && dn >= 0) && ((e[u] === E_ON && e[dn] === E_ON)
      || ((r < 0 || e[r] === E_OFF) && (l < 0 || e[l] === E_OFF)));
    const hStraight = (r >= 0 && l >= 0) && ((e[r] === E_ON && e[l] === E_ON)
      || ((u < 0 || e[u] === E_OFF) && (dn < 0 || e[dn] === E_OFF)));
    for (let ai = 0; ai < 2; ai++) {
      if (ai === 0 ? !vStraight : !hStraight) continue;
      const d1 = ai === 0 ? 0 : 1;
      const d2 = ai === 0 ? 2 : 3;
      const axisKind = ai === 0 ? 'V' : 'H';
      let minL1 = 999, maxL1 = 0, minL2 = 999, maxL2 = 0, cnt = 0;
      for (let pi = 0; pi < g.placements.length; pi++) {
        const pl = g.placements[pi];
        if (pl.kind !== axisKind || !twoArmPlacementFeasible(st, pl)) continue;
        cnt++;
        if (pl.len1 < minL1) minL1 = pl.len1;
        if (pl.len1 > maxL1) maxL1 = pl.len1;
        if (pl.len2 < minL2) minL2 = pl.len2;
        if (pl.len2 > maxL2) maxL2 = pl.len2;
      }
      if (cnt === 0) continue;

      const sets = [];
      const pushUnique = (x, val) => {
        if (x < 0 || e[x] !== E_UNKNOWN) return;
        for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
        sets.push(['e', x, val]);
      };
      const l1 = drawnArmLen(ed, nb, e, g.cell, d1);
      const l2 = drawnArmLen(ed, nb, e, g.cell, d2);
      pushUnique(ed[c4 + d1], E_ON);
      pushUnique(ed[c4 + d2], E_ON);
      for (let s = 0; s < minL1; s++) pushUnique(g.rayE[d1][s], E_ON);
      if ((minL1 === maxL1 || l1 === maxL1) && maxL1 < g.rayE[d1].length) pushUnique(g.rayE[d1][maxL1], E_OFF);
      for (let s = 0; s < minL2; s++) pushUnique(g.rayE[d2][s], E_ON);
      if ((minL2 === maxL2 || l2 === maxL2) && maxL2 < g.rayE[d2].length) pushUnique(g.rayE[d2][maxL2], E_OFF);
      if (l1 >= 1 && l2 >= 1 && l1 + l2 === g.n) {
        if (l1 < g.rayE[d1].length) pushUnique(g.rayE[d1][l1], E_OFF);
        if (l2 < g.rayE[d2].length) pushUnique(g.rayE[d2][l2], E_OFF);
      }
      if (sets.length) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, axis: axisKind === 'V' ? 'v' : 'h' } });
      }
    }
  }
  return out;
}

/**
 * Beginner (single-axis only): direction `d` from clue `n` has no room for a length-`n` arm
 * AND the clue cannot go straight along `d`'s axis -> cross out `rayE[d][0]`.
 */
export function findGeradeNoRoom(P, st, opts = null) {
  if (!P.hasGeradeweg) return [];
  const { ed, geradeweg } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    const c4 = g.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const hasUnkV = (e0 >= 0 && e[e0] === E_UNKNOWN) || (e2 >= 0 && e[e2] === E_UNKNOWN);
    const hasUnkH = (e1 >= 0 && e[e1] === E_UNKNOWN) || (e3 >= 0 && e[e3] === E_UNKNOWN);
    if (!hasUnkV && !hasUnkH) continue;
    let canStraightV = !hasUnkV, canStraightH = !hasUnkH;
    if (g.n >= 2) {
      for (let pi = 0; pi < g.placements.length; pi++) {
        const pl = g.placements[pi];
        if (pl.kind === 'V' && !canStraightV && twoArmPlacementFeasible(st, pl)) canStraightV = true;
        else if (pl.kind === 'H' && !canStraightH && twoArmPlacementFeasible(st, pl)) canStraightH = true;
        if (canStraightV && canStraightH) break;
      }
    }
    if (canStraightV && canStraightH) continue;
    const sets = [];
    const blockedDirs = [];
    const reasons = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const canStraight = (d & 1) === 0 ? canStraightV : canStraightH;
      if (canStraight) continue;
      if (fast) {
        if (!gwLegFits(P, st, g, d, g.n)) {
          sets.push(['e', x, E_OFF]);
          blockedDirs.push(d);
        }
      } else {
        const fail = gwLegFail(P, st, g, d, g.n);
        if (fail) {
          sets.push(['e', x, E_OFF]);
          blockedDirs.push(d);
          reasons.push({ dir: d, ...fail });
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, blockedDirs, reasons } });
    }
  }
  return out;
}

function scanGeradeAll(P, st, opts) {
  const sc = opts && opts.stepCache;
  if (sc && sc.geradeScan) return sc.geradeScan;
  const rows = [];
  for (let k = 0; k < P.geradeweg.length; k++) {
    const g = P.geradeweg[k];
    const res = intersectTwoArmClue(P, st, g);
    if (res.count === 0 || !res.sets.length) continue;
    const mv = classifyTwoArmMoves(P, st, g, res.sets);
    rows.push({ k, g, ...res, mv });
  }
  if (sc) sc.geradeScan = rows;
  return rows;
}

function findGeradeByKind(P, st, kind, opts) {
  if (!P.hasGeradeweg) return [];
  const rows = scanGeradeAll(P, st, opts);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const { k, g, count, hasH, hasV, hasC, sets, mv } = rows[i];
    if (kind === 'mustStraight') {
      if (!hasC && (hasH || hasV)) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, axis: hasV ? 'v' : 'h', fromOneArm: mv.cntOn === 1, count } });
      }
    } else if (kind === 'mustTurn') {
      if (hasC && !hasH && !hasV) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, fromOneArm: mv.cntOn === 1, count } });
      }
    } else if (kind === 'sharedExit') {
      if (hasC && (hasH || hasV) && mv.incOnDirs.length > 0) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, dirs: mv.incOnDirs, count } });
      }
    } else {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, count } });
    }
  }
  return out;
}

/** Medium (weight 9): turning 90° cannot fit length n on both arms, so the loop must go straight. */
export function findGeradeMustStraight(P, st, opts) { return findGeradeByKind(P, st, 'mustStraight', opts); }

/** Medium (weight 10): neither straight axis can fit exact length n, so the loop must turn 90°. */
export function findGeradeMustTurn(P, st, opts) { return findGeradeByKind(P, st, 'mustTurn', opts); }

/** Medium (weight 12): both surviving straight and corner layouts require the same exit. */
export function findGeradeSharedExit(P, st, opts) { return findGeradeByKind(P, st, 'sharedExit', opts); }

/**
 * Medium (weight 13): two orthogonally adjacent Geradeweg 2s cannot both go straight along their
 * shared axis (that would make a length-3+ segment). If neither can exit toward one perpendicular
 * side, at least one must turn toward the other side for length 2, blocking the parallel edge 1 step away.
 */
export function findGeradeAdj2Wall(P, st) {
  if (!P.hasGeradeweg || P.geradeweg.length < 2) return [];
  const { ed, nb, geradeweg, geradeAtCell } = P;
  const e = st.e;
  const out = [];
  const seen = new Set();
  const hasDirPlacement = (g, dir) => {
    const pls = g.placements;
    for (let i = 0; i < pls.length; i++) {
      const pl = pls[i];
      if ((pl.d1 === dir || pl.d2 === dir) && twoArmPlacementFeasible(st, pl)) return true;
    }
    return false;
  };
  for (let k = 0; k < geradeweg.length; k++) {
    const g1 = geradeweg[k];
    if (g1.n !== 2) continue;
    for (let ai = 0; ai < 2; ai++) {
      const axisDir = ai === 0 ? 1 : 2; // R (horizontal pair) or D (vertical pair)
      const x12 = ed[g1.cell * 4 + axisDir];
      if (x12 < 0) continue;
      const u2 = nb[g1.cell * 4 + axisDir];
      const k2 = geradeAtCell[u2];
      if (k2 < 0 || geradeweg[k2].n !== 2) continue;
      const g2 = geradeweg[k2];
      const p0 = axisDir === 1 ? 0 : 1;
      const p1 = axisDir === 1 ? 2 : 3;
      for (let pi = 0; pi < 2; pi++) {
        const dSide = pi === 0 ? p0 : p1;
        const dOpp = pi === 0 ? p1 : p0;
        const e1s = ed[g1.cell * 4 + dSide];
        const e2s = ed[g2.cell * 4 + dSide];
        if (e1s < 0 || e2s < 0) continue;
        const n1 = nb[g1.cell * 4 + dSide];
        const n2 = nb[g2.cell * 4 + dSide];
        const parEdge = ed[n1 * 4 + axisDir];
        if (parEdge < 0 || nb[n1 * 4 + axisDir] !== n2 || e[parEdge] !== E_UNKNOWN) continue;
        if (seen.has(parEdge)) continue;
        if (hasDirPlacement(g1, dOpp) || hasDirPlacement(g2, dOpp)) continue;
        seen.add(parEdge);
        out.push({
          sets: [['e', parEdge, E_OFF]],
          info: {
            gwIdx: k,
            cell: g1.cell,
            otherCell: g2.cell,
            n: 2,
            edge: parEdge,
            axis: axisDir === 1 ? 'h' : 'v',
            sideDir: dSide,
            oppDir: dOpp,
          },
        });
      }
    }
  }
  return out;
}

/** Medium (weight 14): fallback when all remaining valid layouts of clue `g` agree on a forced segment or X. */
export function findGeradePlacements(P, st, opts) { return findGeradeByKind(P, st, 'fallback', opts); }

let gwDegBuf = new Uint8Array(0);
const gwFeasBuf = [];

/**
 * Medium (weight 15): drawing an edge `x` in a Geradeweg clue's watch neighborhood completes
 * degree 2 at a degree-1 endpoint (crossing out its remaining open exits), leaving that single
 * Geradeweg clue with zero valid length-n layouts -> cross out `x`.
 */
export function findGeradeEndConflict(P, st, opts = null) {
  if (!P.hasGeradeweg) return [];
  const fast = Boolean(opts && opts.fast);
  const { N, ed, edgeA, edgeB, geradeweg } = P;
  const e = st.e;
  if (gwDegBuf.length < N) gwDegBuf = new Uint8Array(N);
  gwDegBuf.fill(0, 0, N);
  for (let x = 0; x < P.numEdges; x++) {
    if (e[x] === E_ON) {
      gwDegBuf[edgeA[x]]++;
      gwDegBuf[edgeB[x]]++;
    }
  }
  const out = [];
  const seen = new Set();
  const undo = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    const pls = g.placements;
    let feasLen = 0;
    for (let i = 0; i < pls.length; i++) {
      if (twoArmPlacementFeasible(st, pls[i])) gwFeasBuf[feasLen++] = pls[i];
    }
    if (feasLen < 2) continue;
    const we = g.watchEdges;
    for (let i = 0; i < we.length; i++) {
      const x = we[i];
      if (e[x] !== E_UNKNOWN || seen.has(x)) continue;
      const a = edgeA[x], b = edgeB[x];
      const aOne = gwDegBuf[a] === 1, bOne = gwDegBuf[b] === 1;
      if (!aOne && !bOne) continue;

      undo.length = 0;
      e[x] = E_ON;
      undo.push(x);
      let anyClosedOff = false;
      if (aOne) {
        const a4 = a * 4;
        for (let d = 0; d < 4; d++) {
          const ux = ed[a4 + d];
          if (ux >= 0 && e[ux] === E_UNKNOWN) { e[ux] = E_OFF; undo.push(ux); anyClosedOff = true; }
        }
      }
      if (bOne) {
        const b4 = b * 4;
        for (let d = 0; d < 4; d++) {
          const ux = ed[b4 + d];
          if (ux >= 0 && e[ux] === E_UNKNOWN) { e[ux] = E_OFF; undo.push(ux); anyClosedOff = true; }
        }
      }
      let anyOk = false;
      if (anyClosedOff) {
        for (let j = 0; j < feasLen; j++) {
          if (twoArmPlacementFeasible(st, gwFeasBuf[j])) { anyOk = true; break; }
        }
      } else {
        anyOk = true;
      }
      const closedOff = !anyOk ? undo.slice(1) : null;
      for (let u = 0; u < undo.length; u++) e[undo[u]] = E_UNKNOWN;

      if (!anyOk) {
        seen.add(x);
        const closedVerts = [];
        if (aOne) closedVerts.push(a);
        if (bOne) closedVerts.push(b);
        out.push({
          sets: [['e', x, E_OFF]],
          info: { gwIdx: k, cell: g.cell, n: g.n, edge: x, closedVerts, closedOff },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

export function findGeradePair(P, st, opts) {
  if (!P.hasGeradeweg) return [];
  return findTwoArmPair(P, st, P.geradeweg, P._egwOff, P._egwData, opts);
}

/** Easy Geradeweg step helper for `js/imagine.js` lookahead chains. */
export function findEasyGeradeStep(P, st, tryEmit) {
  for (const h of findGeradeOneWall(P, st)) {
    const step = tryEmit('geradeOneWall', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeDiffAdj(P, st)) {
    const step = tryEmit('geradeDiffAdj', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeTurnExtend(P, st)) {
    const step = tryEmit('geradeTurnExtend', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeStraightSpan(P, st)) {
    const step = tryEmit('geradeStraightSpan', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeNoRoom(P, st, { fast: true })) {
    const step = tryEmit('geradeNoRoom', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

/** Medium Geradeweg step helper for `js/imagine.js` lookahead chains. */
export function findMediumGeradeStep(P, st, tryEmit) {
  const opts = { fast: true, stepCache: Object.create(null) };
  for (const [id, fn] of [
    ['geradeMustStraight', findGeradeMustStraight],
    ['geradeMustTurn', findGeradeMustTurn],
    ['geradeSharedExit', findGeradeSharedExit],
    ['geradeAdj2Wall', findGeradeAdj2Wall],
    ['geradePlacements', findGeradePlacements],
    ['geradeEndConflict', findGeradeEndConflict],
  ]) {
    for (const h of fn(P, st, opts)) {
      const step = tryEmit(id, h.sets, h.info);
      if (step) return step;
    }
  }
  return null;
}

const GERADEWEG_RULES = [
  {
    id: 'geradeOneWall',
    tier: 'Beginner',
    weight: 3,
    find: findGeradeOneWall,
    label: 'a Geradeweg 1 must always turn 90°, so blocking one side forces a length-1 arm the opposite way and caps it',
  },
  {
    id: 'geradeDiffAdj',
    tier: 'Beginner',
    weight: 4,
    find: findGeradeDiffAdj,
    label: 'two orthogonally adjacent Geradeweg clues with different numbers cannot connect directly',
  },
  {
    id: 'geradeTurnExtend',
    tier: 'Beginner',
    weight: 4,
    find: findGeradeTurnExtend,
    label: 'a Geradeweg clue turning 90° extends each active arm to exact length n and turns at step n',
  },
  {
    id: 'geradeStraightSpan',
    tier: 'Beginner',
    weight: 5,
    find: findGeradeStraightSpan,
    label: 'a Geradeweg clue going straight along an axis pins the forced overlap or cap of its length-n run',
  },
  {
    id: 'geradeNoRoom',
    tier: 'Beginner',
    weight: 5,
    find: findGeradeNoRoom,
    label: 'a Geradeweg clue that cannot go straight along an axis blocks any exit on that axis without room for length n',
  },
  {
    id: 'geradeMustStraight',
    tier: 'Medium',
    weight: 9,
    find: findGeradeMustStraight,
    label: 'turning 90° at a Geradeweg circle cannot fit length n on both arms, forcing it to go straight',
  },
  {
    id: 'geradeMustTurn',
    tier: 'Medium',
    weight: 10,
    find: findGeradeMustTurn,
    label: 'neither straight axis can fit exact length n through a Geradeweg circle, forcing a 90° turn',
  },
  {
    id: 'geradeSharedExit',
    tier: 'Medium',
    weight: 12,
    find: findGeradeSharedExit,
    label: 'every surviving straight and 90°-turn layout for a Geradeweg circle shares a forced exit',
  },
  {
    id: 'geradeAdj2Wall',
    tier: 'Medium',
    weight: 13,
    find: findGeradeAdj2Wall,
    label: 'two orthogonally adjacent Geradeweg 2s cannot both go straight along their shared line, so when neither can exit one side, the parallel edge 1 step away on the other side is blocked',
  },
  {
    id: 'geradePlacements',
    tier: 'Medium',
    weight: 14,
    find: findGeradePlacements,
    label: 'every remaining valid straight or corner length-n layout for a Geradeweg clue agrees on a forced edge',
  },
  {
    id: 'geradeEndConflict',
    tier: 'Medium',
    weight: 15,
    find: findGeradeEndConflict,
    label: 'drawing an edge near a Geradeweg clue closes a degree-1 endpoint and leaves that clue with no valid length-n layout',
  },
  {
    id: 'geradePair',
    tier: 'Hard',
    weight: 42,
    find: findGeradePair,
    label: 'two neighboring Geradeweg clues interact: choosing or ruling out an exit on one forces straight segments that leave its neighbor with no valid length-n fit',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

function describeGeradeChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('gerade')) return null;
  const loc = cellName(P, info.cell);
  const act = formatChainEdgeSets(P, sets, edgeName, joinList);
  switch (rule) {
    case 'geradeOneWall':
      return `Geradeweg 1 at ${loc} must turn, so it ${act}`;
    case 'geradeDiffAdj':
      return `mismatched Geradeweg clues ${info.n} at ${loc} and ${info.otherN} at ${cellName(P, info.otherCell)} block ${edgeName(P, info.edge)}`;
    case 'geradeTurnExtend': {
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      return `Geradeweg ${info.n} turning at ${loc} runs ${info.n} straight ${ds} and turns (${act})`.replace(/\s+/g, ' ');
    }
    case 'geradeStraightSpan':
      return `Geradeweg ${info.n} going straight ${info.axis === 'v' ? 'vertically' : 'horizontally'} at ${loc} ${act}`;
    case 'geradeNoRoom':
      return `Geradeweg ${info.n} at ${loc} has no room for length ${info.n} ${info.blockedDirs.map((d) => DIR_WORD[d]).join(' or ')} (${act})`;
    case 'geradeMustStraight':
      return `Geradeweg ${info.n} at ${loc} cannot turn with two length-${info.n} arms, so it goes straight (${act})`;
    case 'geradeMustTurn':
      return info.n === 1
        ? `Geradeweg 1 at ${loc} must turn (${act})`
        : `Geradeweg ${info.n} at ${loc} cannot fit a straight length-${info.n} segment, so it must turn (${act})`;
    case 'geradeSharedExit':
      return `both straight and corner layouts for Geradeweg ${info.n} at ${loc} require leaving ${(info.dirs || []).map((d) => DIR_WORD[d]).join(' and ')} (${act})`;
    case 'geradeAdj2Wall':
      return `adjacent Geradeweg 2s at ${loc} and ${cellName(P, info.otherCell)} cannot both go straight, so one must turn ${DIR_WORD[info.sideDir]} (${act})`;
    case 'geradePlacements':
      return `every remaining length-${info.n} layout for Geradeweg ${info.n} at ${loc} ${act}`;
    case 'geradeEndConflict':
      return `drawing ${edgeName(P, info.edge)} closes ${joinList((info.closedVerts || []).map((v) => cellName(P, v)))} and leaves Geradeweg ${info.n} at ${loc} with no valid layout (${act})`;
    case 'geradePair':
      return `Geradeweg ${info.clueA.n} at ${loc} and neighboring Geradeweg ${info.clueB.n} at ${cellName(P, info.otherCell)} force an edge (${act})`;
    default:
      return null;
  }
}

function explainGeradeStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, joinList, roles, nudgeRoles }) {
  if (!rule.startsWith('gerade')) return null;
  if (roles && info.cell !== undefined) {
    roles.clue.push(info.cell);
    nudgeRoles?.clue.push(info.cell);
    if (info.otherCell !== undefined) {
      if (rule === 'geradePair') {
        roles.problem.push(info.otherCell);
        nudgeRoles?.focus.push(info.otherCell);
      } else {
        roles.clue.push(info.otherCell);
        nudgeRoles?.clue.push(info.otherCell);
      }
    }
  }
  const loc = cellName(P, info.cell);
  switch (rule) {
    case 'geradeOneWall':
      return {
        nudge: `Look at the Geradeweg 1 at ${loc} — a 1 must always turn 90°.`,
        text: `A Geradeweg 1 cannot go straight through ${loc}, so it must turn with two length-1 arms: ${describeMarks(P, targets)}.`,
      };
    case 'geradeDiffAdj': {
      const other = cellName(P, info.otherCell);
      return {
        nudge: `Look at the neighboring Geradeweg squares at ${loc} and ${other}.`,
        text: `The Geradeweg ${info.n} at ${loc} and ${info.otherN} at ${other} require different straight-segment lengths, so they cannot share a segment: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeTurnExtend':
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — it turns here.`,
        text: `Because the loop turns at the Geradeweg ${info.n} at ${loc}, each arm leaving it must run straight for exactly ${info.n} segments and then turn: ${describeMarks(P, targets)}.`,
      };
    case 'geradeStraightSpan': {
      const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check how far its straight run can reach on each side.`,
        text: `The Geradeweg ${info.n} at ${loc} runs straight ${ax} with total length ${info.n}, which pins down these segments: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeNoRoom': {
      const fmtFail = (r) => {
        const dir = DIR_WORD[r.dir];
        switch (r.why) {
          case 'endDead':
            return `going ${dir} lands at ${cellName(P, r.end)} with no way to turn 90°`;
          case 'endFull':
            return `going ${dir} runs into an existing corner at ${cellName(P, r.end)}`;
          case 'overshoot':
            return `going ${dir} would continue past ${cellName(P, r.end)} (longer than ${info.n})`;
          case 'perpLine':
            return `going ${dir} hits an existing line at ${cellName(P, r.hit)} before length ${info.n}`;
          case 'diffClue':
            return `going ${dir} runs into the Geradeweg ${r.otherN} at ${cellName(P, r.hit)}`;
          default:
            return `there aren't ${info.n} open segments going ${dir}`;
        }
      };
      const reasons = info.reasons && info.reasons.length
        ? info.reasons
        : info.blockedDirs.map((d) => ({ dir: d, why: 'wall' }));
      const detail = reasons.map(fmtFail).join(', and ');
      if (info.n === 1) {
        return {
          nudge: `Look at the Geradeweg 1 at ${loc} — check which neighbor lets it turn 90° after 1 segment.`,
          text: `A Geradeweg 1 at ${loc} must turn after 1 segment, and ${detail}: ${describeMarks(P, targets)}.`,
        };
      }
      const axes = new Set(reasons.map((r) => (r.dir & 1)));
      const axisText = axes.size === 2 ? 'straight horizontally or vertically'
        : axes.has(1) ? 'straight horizontally' : 'straight vertically';
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check which directions can fit a length-${info.n} segment.`,
        text: `The Geradeweg ${info.n} at ${loc} cannot go ${axisText}, and ${detail}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeMustStraight': {
      const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check whether a 90° turn can fit two length-${info.n} arms.`,
        text: info.fromOneArm
          ? `Turning 90° at the Geradeweg ${info.n} at ${loc} cannot fit a perpendicular length-${info.n} arm, so the loop must continue straight ${ax}: ${describeMarks(P, targets)}.`
          : `The Geradeweg ${info.n} at ${loc} cannot turn 90° (no corner can fit two length-${info.n} arms), so it must run straight ${ax}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeMustTurn':
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check whether a straight length-${info.n} run can still fit through it.`,
        text: `The Geradeweg ${info.n} at ${loc} cannot form a valid straight length-${info.n} segment on either axis, so it must turn 90° here: ${describeMarks(P, targets)}.`,
      };
    case 'geradeSharedExit': {
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — compare the exits used if it goes straight vs. turns 90°.`,
        text: `Whether the Geradeweg ${info.n} at ${loc} goes straight or turns 90°, every valid length-${info.n} layout must leave ${ds}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeAdj2Wall': {
      const other = cellName(P, info.otherCell);
      const ax = info.axis === 'h' ? 'horizontally' : 'vertically';
      const oppWord = DIR_WORD[info.oppDir];
      const sideWord = DIR_WORD[info.sideDir];
      return {
        nudge: `Look at the adjacent Geradeweg 2s at ${loc} and ${other} — they cannot both go straight ${ax}.`,
        text: `The adjacent Geradeweg 2s at ${loc} and ${other} cannot both run straight ${ax} (that would make a length-3 segment), and neither can exit ${oppWord} — so at least one must turn ${sideWord} for length 2, blocking ${edgeName(P, info.edge)}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradePlacements':
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — compare all remaining ways to place its length-${info.n} segment(s).`,
        text: `All ${info.count} remaining valid length-${info.n} layouts for the Geradeweg ${info.n} at ${loc} agree on this move: ${describeMarks(P, targets)}.`,
      };
    case 'geradeEndConflict': {
      const cvs = info.closedVerts || [];
      if (roles) {
        for (const v of cvs) { roles.focus.push(v); nudgeRoles?.focus.push(v); }
      }
      const vList = cvs.length && joinList ? joinList(cvs.map((v) => cellName(P, v))) : 'that corner';
      const offList = info.closedOff && info.closedOff.length && info.closedOff.length <= 3 && joinList
        ? `crossing out ${joinList(info.closedOff.map((x) => edgeName(P, x)))}`
        : 'blocking its other exits';
      return {
        nudge: `Check what drawing ${edgeName(P, info.edge)} does to ${vList} and the Geradeweg ${info.n} at ${loc}.`,
        text: `Drawing ${edgeName(P, info.edge)} completes degree 2 at ${vList} (${offList}), leaving the Geradeweg ${info.n} at ${loc} with no valid length-${info.n} layout: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradePair': {
      const clA = info.clueA, clB = info.clueB;
      const locB = cellName(P, info.otherCell);
      const hyp = info.forceVal === E_ON
        ? `Leaving ${edgeName(P, info.edge)} blank`
        : `Drawing ${edgeName(P, info.edge)}`;
      const forcedA = describeTwoArmPairForced(info);
      const breakB = clB.n === 1
        ? 'unable to turn with two length-1 arms'
        : `unable to fit length-${clB.n} straight segments`;
      return {
        nudge: `Check how the Geradeweg ${clA.n} at ${loc} and Geradeweg ${clB.n} at ${locB} interact if ${loc} ${info.forceVal === E_ON ? 'avoids going' : 'goes'} ${DIR_WORD[info.dir]}.`,
        text: `${hyp} forces the Geradeweg ${clA.n} at ${loc} ${forcedA}, leaving the Geradeweg ${clB.n} at ${locB} ${breakB}: ${describeMarks(P, targets)}.`,
      };
    }
    default:
      return null;
  }
}

export const geradewegVariant = {
  id: 'geradeweg',
  name: 'Geradeweg',
  field: 'geradeweg',
  ruleFlag: 'geradeOnly',
  closeInfoKey: 'gwIdx',
  active: (P) => Boolean(P && P.hasGeradeweg),
  stateKey: 'geradeState',
  helpCardId: 'help-card-geradeweg',
  helpClause: 'visiting every Geradeweg square',
  guideAnchor: '#variant-geradeweg',
  hintClueLabel: 'the Geradeweg square',
  hasVertexClueAt: (P, i) => Boolean(P.hasGeradeweg && P.geradeAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasGeradeweg
    && (rule.startsWith('gerade') || (roles && roles.clue && roles.clue.some((i) => P.geradeAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-geradeweg',
    title: 'Geradeweg',
    icon: '📏',
    summaryMd: 'Every numbered square sits on an intersection that the single closed loop must visit. If the loop goes **straight through** a numbered `n`, that straight segment must have total length `n`. If the loop **turns 90°** at a numbered `n`, **both** orthogonal arms meeting at that corner must each have length `n` (so a `1` must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
    summaryHtml: 'Every numbered square sits on an intersection that the single closed loop must visit. If the loop goes <b>straight through</b> a numbered <code>n</code>, that straight segment must have total length <code>n</code>. If the loop <b>turns 90°</b> at a numbered <code>n</code>, <b>both</b> orthogonal arms meeting at that corner must each have length <code>n</code> (so a <code>1</code> must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
  },
  compile: compileGeradeweg,
  serialize: serializeGeradeweg,
  parseToken: parseGeradewegToken,
  symmetry: symmetryGeradeweg,
  rotateCW: rotateGeradewegCW,
  isSatisfied: isGeradeSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedGeradeOnClose,
  propagateClue: propagateGeradeClue,
  clueStates: geradeStates,
  autoX: autoXGerade,
  autoXIterative: false,
  requiredCells: (P) => P.geradeweg.map((g) => g.cell),
  rules: GERADEWEG_RULES,
  explain: explainGeradeStep,
  describeChainStep: describeGeradeChainStep,
  vertexParity(P) {
    if (!P.hasGeradeweg) return null;
    const turn = [];
    for (let k = 0; k < P.geradeweg.length; k++) {
      const g = P.geradeweg[k];
      if (g.n === 1) turn.push({ cell: g.cell, r: g.r, c: g.c, kind: 'geradeOneDiag' });
    }
    return turn.length ? { turn } : null;
  },
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT }) {
    if (reason.kind !== 'geradeOneDiag') return null;
    const cn = cellName(P, reason.cell);
    if (reason.from && reason.from.length === 2) {
      const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
      const [u, v] = reason.from;
      const rel = reason.sameKnown ? 'the same side' : 'opposite sides';
      return `Geradeweg 1 at ${cn} must turn (3-to-1 corner), and ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
    }
    return `by the 3-to-1 corner rule at Geradeweg 1 ${cn}, ${dst} is ${col}`;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasGeradeweg || !clueCells.some((c) => P.geradeAtCell[c] >= 0)) return null;
    return {
      heading: 'Geradeweg shading',
      nudge: `Look at ${edgeStr} and the highlighted Geradeweg 1 — use the 3-to-1 corner Inside/Outside rule around it.`,
    };
  },
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.geradeweg?.length)) return null;
    return {
      id: 'geradeweg',
      cardId: 'help-card-geradeweg',
      icon: icon('<rect x="2.5" y="2.5" width="11" height="11" rx="2.4" fill="#fff" stroke="#111" stroke-width="1.5"/><text x="8" y="8.4" font-size="8.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">2</text>'),
      text: 'Straight segment length (both arms if turning)',
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const g = info.gwIdx !== undefined && info.gwIdx >= 0 && P.geradeweg ? P.geradeweg[info.gwIdx] : null;
    if (!g) return null;
    return { label: `the Geradeweg ${g.n} at ${cellName(P, g.cell)}`, cells: [g.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'geradeweg') return null;
    const g = P.geradeweg && P.geradeweg[broke.gwIdx];
    const cell = g ? g.cell : broke.cell;
    const n = g ? g.n : broke.n;
    return {
      text: `the Geradeweg ${n} at ${cellName(P, cell)} has no valid length-${n} segment layout`,
      cells: [cell],
      area: [],
    };
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.geradeAtCell[i];
      const k2 = P.geradeAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && P.geradeweg[k1].n !== P.geradeweg[k2].n) return false;
    }
    return true;
  },
  auditLabel: 'Geradeweg circles',
  auditSeed: 67897,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seenG = new Set();
    const maxLen = Math.max(raw.rows, raw.cols) - 1;
    for (const g of raw.geradeweg || []) {
      if (!Number.isInteger(g.r) || !Number.isInteger(g.c) || g.r < 0 || g.r >= raw.rows || g.c < 0 || g.c >= raw.cols) {
        return 'geradeweg clue outside the board';
      }
      if (!Number.isInteger(g.n) || g.n < 1 || g.n > maxLen) return `bad geradeweg number ${g.n}`;
      const idx = g.r * raw.cols + g.c;
      if (seenG.has(idx)) return 'duplicate geradeweg clue';
      seenG.add(idx);
      if (allVoids.has(idx)) return 'geradeweg clue on void/castle cell';
      if (seenCircles.has(idx)) return 'geradeweg clue collides with circle clue';
    }
    return null;
  },
  badKeyPrefix: 'gw',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const h = S * 0.275;
    const rx = (S * 0.085).toFixed(2);
    for (let k = 0; k < P.geradeweg.length; k++) {
      const cl = P.geradeweg[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      const st = states[k] === 'bad' && show.has(`gw${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += `<rect class="gerade-circle${st}" x="${cx - h}" y="${cy - h}" width="${2 * h}" height="${2 * h}" rx="${rx}"/>`;
      g += `<text class="gerade-text${st}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const h = 0.28;
    for (const cl of P.geradeweg) {
      const fs = cl.n >= 10 ? 0.34 : 0.40;
      g += `<rect class="gerade-circle" x="${(cl.c - h).toFixed(3)}" y="${(cl.r - h).toFixed(3)}" width="${(2 * h).toFixed(3)}" height="${(2 * h).toFixed(3)}" rx="0.085" fill="#fff" stroke="${INK}" stroke-width="0.065"/>`;
      g += `<text class="gerade-text" x="${cl.c}" y="${cl.r}" font-size="${fs}" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">${cl.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const h = S * 0.275;
    const rx = (S * 0.085).toFixed(2);
    for (const cl of P.geradeweg) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      g += `<rect x="${cx - h}" y="${cy - h}" width="${2 * h}" height="${2 * h}" rx="${rx}" fill="#fffbeb" stroke="#b45309" stroke-width="2"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="#78350f" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
    }
    return g;
  },
};
