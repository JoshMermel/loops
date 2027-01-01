// Human-style single-loop scorer and rule table (pure logic, no DOM).
// The same RULES table drives both puzzle difficulty rating and the Hint button.
//
// Each step applies the cheapest applicable rule and never looks at the stored solution.
// A puzzle's `tier` is the tier of the hardest rule it needed; its `score` is the sum of step costs
// (+100 per undecided cell if the rules get stuck, which makes it Expert, "beyond the hints").
import {
  WHITE, BLACK, GRAY, UNKNOWN, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT,
  initialState, cloneState, isSolved,
} from './logic.js';
import { bestImagine, easyContradiction, isFoldedAtomicStep0, LOCAL_MAX, HARD_MAX } from './imagine.js';
import {
  onCount, availCount, availAtLeast2, applySets, onComponents, openEndGroups,
  oddOpenEnds, checkerImbalance, chokepointCheck, classifyCutTrap, markUnknownBridgesAndArtic, areaContradiction,
} from './topology.js';
import { getDualEdges } from './dual.js';
import {
  syncAutoFace, hasFaceEdgeConflict, findFaceSameOff, findFaceBorder,
  findFaceShade, findShadePocket, findShadePocketWall, findClueShade, findFaceClue, findFaceClueChain, findFaceSlither, findFaceSlitherChain, findFaceBlockSlither, findShadeConnect, findShadeConnectLinked, findShadeConnectClue, findStraightFaceCut, findBlackStraightShade, findGraySameDiag,
} from './faceparity.js';
import { findSymmetry } from './symmetry.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from './variants/rules_index.js';
import { hybridRulesFor } from './variants/hybrids.js';
import { isSlitherEdge } from './variants/slitherlink.js';
export { detectSymmetries, findSymmetry } from './symmetry.js';
export { onCount, availCount, applySets, oddOpenEnds, checkerImbalance, chokepointCheck } from './topology.js';

import { TIERS, TIER_INFO, beyondHints } from './constants.js';
export { TIERS, TIER_INFO, beyondHints };
const UNDETERMINED_WEIGHT = 100;

// ------------------------------------------------------------ helpers

/** Dynamic clue helpers: zero allocation on standard puzzles (!st.hasGray). */
const clueOf = (P, st) => st.clue || P.clue;
const whitesOf = (P, st) => {
  if (!st.hasGray) return P.whites;
  const out = [...P.whites];
  const cl = st.clue;
  for (let k = 0; k < P.grays.length; k++) if (cl[P.grays[k]] === WHITE) out.push(P.grays[k]);
  return out;
};
const blacksOf = (P, st) => {
  if (!st.hasGray) return P.blacks;
  const out = [...P.blacks];
  const cl = st.clue;
  for (let k = 0; k < P.grays.length; k++) if (cl[P.grays[k]] === BLACK) out.push(P.grays[k]);
  return out;
};
const graysOf = (P, st) => {
  if (!st.hasGray) return [];
  const out = [];
  const cl = st.clue;
  for (let k = 0; k < P.grays.length; k++) if (cl[P.grays[k]] === GRAY) out.push(P.grays[k]);
  return out;
};

let scratchBkQ = new Int32Array(0);
let scratchBkInQ = new Uint8Array(0);
let scratchBkMask = 0;

function ensureBkScratch(N) {
  if (scratchBkInQ.length < N) {
    let cap = 64;
    while (cap <= N) cap <<= 1;
    scratchBkQ = new Int32Array(cap);
    scratchBkMask = cap - 1;
    scratchBkInQ = new Uint8Array(N);
  }
}

/** Full contradiction check: easy contradictions + face/edge conflicts + odd open-end parity + full-board checkerboard parity + disconnected/chokepoint loop cells. */
export function contradiction(P, st, skipEasy = false) {
  if (!skipEasy && easyContradiction(P, st)) return true;
  if (st.face && hasFaceEdgeConflict(P, st)) return true;
  return areaContradiction(P, st);
}

// ------------------------------------------------------------ rule finders

function findEdgesOffCellOff(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== OFF) continue;
    const sets = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
    }
    if (sets.length) out.push({ sets, info: { cell: i } });
  }
  return out;
}

function findEdgeEnds(P, st) {
  const out = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_ON) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    const sets = [];
    if (st.cell[a] === UNKNOWN) sets.push(['c', a, LOOP]);
    if (st.cell[b] === UNKNOWN) sets.push(['c', b, LOOP]);
    if (sets.length) out.push({ sets, info: { edge: x } });
  }
  return out;
}

function findFullCell(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (onCount(P, st, i) !== 2) continue;
    const sets = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
    }
    if (sets.length) out.push({ sets, info: { cell: i } });
  }
  return out;
}

function findIsolatedCellOff(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    let hasOpen = false;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] !== E_OFF) { hasOpen = true; break; }
    }
    if (!hasOpen) out.push({ sets: [['c', i, OFF]], info: { cell: i } });
  }
  return out;
}

function findClosedLoopRestOff(P, st) {
  if (!isSolved(P, st.e)) return [];
  const sets = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] === UNKNOWN) sets.push(['c', i, OFF]);
  }
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0 && st.e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
  }
  return sets.length ? [{ sets, info: {} }] : [];
}

function findGrayFromShape(P, st) {
  if (!st.hasGray && !st.hasGrayShingoki) return [];
  const sets = [];
  if (st.hasGray) {
    for (const i of graysOf(P, st)) {
      if (onCount(P, st, i) !== 2) continue;
      const u = P.ed[i * 4], r = P.ed[i * 4 + 1], dn = P.ed[i * 4 + 2], l = P.ed[i * 4 + 3];
      const straight = (u >= 0 && dn >= 0 && st.e[u] === E_ON && st.e[dn] === E_ON)
        || (r >= 0 && l >= 0 && st.e[r] === E_ON && st.e[l] === E_ON);
      sets.push(['g', i, straight ? WHITE : BLACK]);
    }
  }
  if (st.hasGrayShingoki) {
    for (let k = 0; k < P.shGrays.length; k++) {
      const i = P.shGrays[k];
      if (st.shColor[i] !== GRAY || onCount(P, st, i) !== 2) continue;
      const u = P.ed[i * 4], r = P.ed[i * 4 + 1], dn = P.ed[i * 4 + 2], l = P.ed[i * 4 + 3];
      const straight = (u >= 0 && dn >= 0 && st.e[u] === E_ON && st.e[dn] === E_ON)
        || (r >= 0 && l >= 0 && st.e[r] === E_ON && st.e[l] === E_ON);
      sets.push(['sg', i, straight ? WHITE : BLACK]);
    }
  }
  return sets.length ? [{ sets, info: {} }] : [];
}

function canGrayBeBlackLeg(P, st, i, d) {
  const cl = clueOf(P, st);
  const x1 = P.ed[i * 4 + d], x2 = P.ed2[i * 4 + d], n1 = P.nb[i * 4 + d], n2 = P.step2[i * 4 + d];
  if (x1 < 0 || x2 < 0 || n1 < 0 || n2 < 0) return false;
  if (st.e[x1] === E_OFF || st.e[x2] === E_OFF || st.cell[n1] === OFF || st.cell[n2] === OFF) return false;
  const opp = P.ed[i * 4 + (d ^ 2)];
  if (opp >= 0 && st.e[opp] === E_ON) return false;
  if (cl[n1] === BLACK) return false;
  const p1 = P.ed[n1 * 4 + ((d + 1) & 3)], p2 = P.ed[n1 * 4 + ((d + 3) & 3)];
  return !((p1 >= 0 && st.e[p1] === E_ON) || (p2 >= 0 && st.e[p2] === E_ON));
}

function findGrayMustBeBlack(P, st) {
  if (!st.hasGray) return [];
  const out = [];
  for (const i of graysOf(P, st)) {
    const u = P.ed[i * 4 + 0], r = P.ed[i * 4 + 1], dn = P.ed[i * 4 + 2], l = P.ed[i * 4 + 3];
    const u2 = P.ed2[i * 4 + 0], r2 = P.ed2[i * 4 + 1], d2 = P.ed2[i * 4 + 2], l2 = P.ed2[i * 4 + 3];
    let vOk = u >= 0 && dn >= 0 && st.e[u] !== E_OFF && st.e[dn] !== E_OFF;
    let hOk = r >= 0 && l >= 0 && st.e[r] !== E_OFF && st.e[l] !== E_OFF;
    if ((r >= 0 && st.e[r] === E_ON) || (l >= 0 && st.e[l] === E_ON)) vOk = false;
    if ((u >= 0 && st.e[u] === E_ON) || (dn >= 0 && st.e[dn] === E_ON)) hOk = false;
    if (vOk && u2 >= 0 && st.e[u2] === E_ON && d2 >= 0 && st.e[d2] === E_ON) vOk = false;
    if (hOk && r2 >= 0 && st.e[r2] === E_ON && l2 >= 0 && st.e[l2] === E_ON) hOk = false;
    if (!vOk && !hOk) {
      const corner = (u < 0 || dn < 0) && (r < 0 || l < 0);
      let inward = false;
      for (let d = 0; d < 4; d++) {
        const x = P.ed[i * 4 + d], opp = P.ed[i * 4 + (d ^ 2)];
        if (x >= 0 && st.e[x] === E_ON && (opp < 0 || st.e[opp] === E_OFF)) inward = true;
      }
      const reason = corner ? 'corner' : inward ? 'inward' : 'blocked';
      out.push({ sets: [['g', i, BLACK]], info: { cell: i, reason } });
    }
  }
  return out;
}

function findGrayMustBeWhite(P, st) {
  if (!st.hasGray) return [];
  const out = [];
  for (const i of graysOf(P, st)) {
    const can0 = canGrayBeBlackLeg(P, st, i, 0);
    const can1 = canGrayBeBlackLeg(P, st, i, 1);
    const can2 = canGrayBeBlackLeg(P, st, i, 2);
    const can3 = canGrayBeBlackLeg(P, st, i, 3);
    const canV = can0 || can2, canH = can1 || can3;
    if (!canV || !canH) {
      let shortDir = -1;
      const canArr = [can0, can1, can2, can3];
      for (let d = 0; d < 4; d++) {
        const x = P.ed[i * 4 + d];
        if (x >= 0 && st.e[x] === E_ON && !canArr[d]) { shortDir = d; break; }
      }
      const reason = shortDir >= 0 ? 'shortLeg' : 'axisBlocked';
      const axis = !canV && !canH ? 'both' : (!canV ? 'v' : 'h');
      out.push({ sets: [['g', i, WHITE]], info: { cell: i, reason, axis, dir: shortDir } });
    }
  }
  return out;
}

/**
 * Check why gray circle `i` cannot be a valid White circle along axis `(d1, d2)` (with perpendiculars `p1, p2`).
 * Returns `null` if the axis is locally viable for White, or a fail object:
 *   - `{ kind: 'blocked' }`: wall/X on axis or perpendicular segment already ON
 *   - `{ kind: 'ownNoTurn' }`: both neighbors along `d1` and `d2` are forced straight
 *   - `{ kind: 'neighborNoTurn', neighborCell, farCell, reason, isGrayNeighbor }`:
 *     an adjacent White circle (or Gray circle with its far continuing edge already ON) along `d1`/`d2`
 *     would be forced straight through `i` on one side and unable to turn on its far side.
 */
function grayWhiteAxisFail(P, st, i, d1, d2, p1, p2) {
  const e1 = P.ed[i * 4 + d1], e2 = P.ed[i * 4 + d2];
  if (e1 < 0 || e2 < 0 || st.e[e1] === E_OFF || st.e[e2] === E_OFF) return { kind: 'blocked' };
  const ep1 = P.ed[i * 4 + p1], ep2 = P.ed[i * 4 + p2];
  if ((ep1 >= 0 && st.e[ep1] === E_ON) || (ep2 >= 0 && st.e[ep2] === E_ON)) return { kind: 'blocked' };
  const r1 = forcedStraightReason(P, st, i, d1);
  const r2 = r1 ? forcedStraightReason(P, st, i, d2) : null;
  if (r1 && r2) return { kind: 'ownNoTurn' };

  const cl = clueOf(P, st);
  for (const d of [d1, d2]) {
    const n1 = P.nb[i * 4 + d];
    if (n1 < 0) continue;
    const c1 = cl[n1];
    const farE = P.ed[n1 * 4 + d];
    const isStraightWhite = c1 === WHITE || (c1 === GRAY && farE >= 0 && st.e[farE] === E_ON);
    if (!isStraightWhite) continue;
    if (farE < 0 || st.e[farE] === E_OFF) return { kind: 'blocked' };
    const nbReason = forcedStraightReason(P, st, n1, d);
    if (nbReason) {
      return {
        kind: 'neighborNoTurn',
        neighborCell: n1,
        farCell: P.nb[n1 * 4 + d],
        reason: nbReason,
        isGrayNeighbor: c1 === GRAY,
      };
    }
  }
  return null;
}

function findGrayWhiteNoTurn(P, st) {
  if (!st.hasGray) return [];
  const out = [];
  for (const i of graysOf(P, st)) {
    const vFail = grayWhiteAxisFail(P, st, i, 0, 2, 1, 3);
    const hFail = vFail ? grayWhiteAxisFail(P, st, i, 1, 3, 0, 2) : null;
    if (vFail && hFail) {
      const nbFail = vFail.kind === 'neighborNoTurn' ? vFail : (hFail.kind === 'neighborNoTurn' ? hFail : null);
      const otherFail = nbFail ? (nbFail === vFail ? hFail : vFail) : null;
      out.push({
        sets: [['g', i, BLACK]],
        info: nbFail
          ? {
            cell: i,
            neighborCell: nbFail.neighborCell,
            farCell: nbFail.farCell,
            nbReason: nbFail.reason,
            isGrayNeighbor: nbFail.isGrayNeighbor,
            otherBlocked: otherFail.kind === 'blocked',
          }
          : { cell: i },
      });
    }
  }
  return out;
}

function findGrayCommonEdge(P, st) {
  if (!st.hasGray) return [];
  const out = [];
  for (const i of graysOf(P, st)) {
    const vWhite = !grayWhiteAxisFail(P, st, i, 0, 2, 1, 3);
    const hWhite = !grayWhiteAxisFail(P, st, i, 1, 3, 0, 2);
    if (!vWhite && !hWhite) continue;
    const canB = [
      canGrayBeBlackLeg(P, st, i, 0),
      canGrayBeBlackLeg(P, st, i, 1),
      canGrayBeBlackLeg(P, st, i, 2),
      canGrayBeBlackLeg(P, st, i, 3),
    ];
    if (!(canB[0] || canB[2]) || !(canB[1] || canB[3])) continue;

    const sets = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x < 0 || st.e[x] !== E_UNKNOWN) continue;
      const isV = d === 0 || d === 2;
      const wOn = (vWhite && !hWhite && isV) || (hWhite && !vWhite && !isV);
      const wOff = (vWhite && !hWhite && !isV) || (hWhite && !vWhite && isV);
      const bOn = canB[d] && !canB[d ^ 2];
      const bOff = !canB[d];
      if (wOn && bOn) sets.push(['e', x, E_ON]);
      else if (wOff && bOff) sets.push(['e', x, E_OFF]);
    }
    if (sets.length) out.push({ sets, info: { cell: i } });
  }
  return out;
}

function findWhiteStraight(P, st) {
  const out = [];
  for (const i of whitesOf(P, st)) {
    const u = P.ed[i * 4 + 0], r = P.ed[i * 4 + 1], dn = P.ed[i * 4 + 2], l = P.ed[i * 4 + 3];
    let vOk = u >= 0 && dn >= 0 && st.e[u] !== E_OFF && st.e[dn] !== E_OFF;
    let hOk = r >= 0 && l >= 0 && st.e[r] !== E_OFF && st.e[l] !== E_OFF;
    if ((r >= 0 && st.e[r] === E_ON) || (l >= 0 && st.e[l] === E_ON)) vOk = false;
    if ((u >= 0 && st.e[u] === E_ON) || (dn >= 0 && st.e[dn] === E_ON)) hOk = false;
    if (vOk && !hOk) {
      const sets = [];
      if (st.e[u] === E_UNKNOWN) sets.push(['e', u, E_ON]);
      if (st.e[dn] === E_UNKNOWN) sets.push(['e', dn, E_ON]);
      if (r >= 0 && st.e[r] === E_UNKNOWN) sets.push(['e', r, E_OFF]);
      if (l >= 0 && st.e[l] === E_UNKNOWN) sets.push(['e', l, E_OFF]);
      if (sets.length) out.push({ sets, info: { cell: i, axis: 'v' } });
    } else if (hOk && !vOk) {
      const sets = [];
      if (st.e[r] === E_UNKNOWN) sets.push(['e', r, E_ON]);
      if (st.e[l] === E_UNKNOWN) sets.push(['e', l, E_ON]);
      if (u >= 0 && st.e[u] === E_UNKNOWN) sets.push(['e', u, E_OFF]);
      if (dn >= 0 && st.e[dn] === E_UNKNOWN) sets.push(['e', dn, E_OFF]);
      if (sets.length) out.push({ sets, info: { cell: i, axis: 'h' } });
    }
  }
  return out;
}

function findBlackExtend(P, st) {
  const out = [];
  for (const i of blacksOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const x1 = P.ed[i * 4 + d];
      if (x1 < 0 || st.e[x1] !== E_ON) continue;
      const x2 = P.ed2[i * 4 + d], opp = P.ed[i * 4 + (d ^ 2)];
      const sets = [];
      if (x2 >= 0 && st.e[x2] === E_UNKNOWN) sets.push(['e', x2, E_ON]);
      if (opp >= 0 && st.e[opp] === E_UNKNOWN) sets.push(['e', opp, E_OFF]);
      if (sets.length) out.push({ sets, info: { cell: i, dir: d } });
    }
  }
  return out;
}

function findBlackWall(P, st) {
  const out = [];
  for (const i of blacksOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const x1 = P.ed[i * 4 + d], x2 = P.ed2[i * 4 + d], n1 = P.nb[i * 4 + d], n2 = P.step2[i * 4 + d];
      const opp1 = P.ed[i * 4 + (d ^ 2)], opp2 = P.ed2[i * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      const blocked = x1 < 0 || x2 < 0 || st.e[x1] === E_OFF || st.e[x2] === E_OFF || st.cell[n1] === OFF || st.cell[n2] === OFF;
      if (!blocked) continue;
      const sets = [];
      if (x1 >= 0 && st.e[x1] === E_UNKNOWN) sets.push(['e', x1, E_OFF]);
      if (st.e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (st.e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      if (sets.length) out.push({ sets, info: { cell: i, dir: d ^ 2, blockedDir: d, nearEdge: x1 < 0 || x2 < 0 } });
    }
  }
  return out;
}

function findBlackAdjacent(P, st) {
  const out = [];
  const cl = clueOf(P, st);
  for (const i of blacksOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const n1 = P.nb[i * 4 + d];
      if (n1 < 0 || cl[n1] !== BLACK) continue;
      const x1 = P.ed[i * 4 + d], opp1 = P.ed[i * 4 + (d ^ 2)], opp2 = P.ed2[i * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      const sets = [];
      if (st.e[x1] === E_UNKNOWN) sets.push(['e', x1, E_OFF]);
      if (st.e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (st.e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      if (sets.length) out.push({ sets, info: { cell: i, other: n1, dir: d ^ 2 } });
    }
  }
  return out;
}

function findWhiteMustTurn(P, st) {
  const out = [];
  for (const i of whitesOf(P, st)) {
    for (const [d1, d2] of [[0, 2], [1, 3]]) {
      const e1 = P.ed[i * 4 + d1], e2 = P.ed[i * 4 + d2];
      if (e1 < 0 || e2 < 0 || st.e[e1] !== E_ON || st.e[e2] !== E_ON) continue;
      const ext1 = P.ed2[i * 4 + d1], ext2 = P.ed2[i * 4 + d2];
      if (ext1 >= 0 && st.e[ext1] === E_ON && ext2 >= 0 && st.e[ext2] === E_UNKNOWN) {
        out.push({ sets: [['e', ext2, E_OFF]], info: { cell: i, straightEnd: P.nb[i * 4 + d1], turnEnd: P.nb[i * 4 + d2], edge: ext2 } });
      }
      if (ext2 >= 0 && st.e[ext2] === E_ON && ext1 >= 0 && st.e[ext1] === E_UNKNOWN) {
        out.push({ sets: [['e', ext1, E_OFF]], info: { cell: i, straightEnd: P.nb[i * 4 + d2], turnEnd: P.nb[i * 4 + d1], edge: ext1 } });
      }
    }
  }
  return out;
}

function findDeadEnd(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    if (!availAtLeast2(P, st, i)) {
      const edgeSets = [];
      for (let d = 0; d < 4; d++) {
        const x = P.ed[i * 4 + d];
        if (x >= 0 && st.e[x] === E_UNKNOWN) edgeSets.push(['e', x, E_OFF]);
      }
      if (edgeSets.length) out.push({ sets: [['c', i, OFF], ...edgeSets], info: { cell: i } });
    }
  }
  return out;
}

function findForcedExits(P, st) {
  const out = [];
  const { N, ed, nb } = P;
  const { cell, e } = st;
  for (let i = 0; i < N; i++) {
    if (cell[i] !== LOOP) continue;
    const i4 = i * 4;
    let on = 0, uCnt = 0, u0 = -1, u1 = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x < 0) continue;
      const ev = e[x];
      if (ev === E_ON) on++;
      else if (ev === E_UNKNOWN && cell[nb[i4 + d]] !== OFF) {
        if (uCnt === 0) u0 = x;
        else if (uCnt === 1) u1 = x;
        uCnt++;
      }
    }
    if (uCnt > 0 && on + uCnt === 2) {
      if (uCnt === 1) out.push({ sets: [['e', u0, E_ON]], info: { cell: i, edges: [u0] } });
      else out.push({ sets: [['e', u0, E_ON], ['e', u1, E_ON]], info: { cell: i, edges: [u0, u1] } });
    }
  }
  return out;
}

function findBlackPerp(P, st) {
  const out = [];
  for (const i of blacksOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const n1 = P.nb[i * 4 + d], x1 = P.ed[i * 4 + d];
      if (n1 < 0 || x1 < 0) continue;
      const p1 = P.ed[n1 * 4 + ((d + 1) & 3)], p2 = P.ed[n1 * 4 + ((d + 3) & 3)];
      if (!((p1 >= 0 && st.e[p1] === E_ON) || (p2 >= 0 && st.e[p2] === E_ON))) continue;
      const opp1 = P.ed[i * 4 + (d ^ 2)], opp2 = P.ed2[i * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      const sets = [];
      if (st.e[x1] === E_UNKNOWN) sets.push(['e', x1, E_OFF]);
      if (st.e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (st.e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      if (sets.length) out.push({ sets, info: { cell: i, sideCell: n1, dir: d ^ 2 } });
    }
  }
  return out;
}

function findWhiteBothStraight(P, st) {
  const out = [];
  for (const i of whitesOf(P, st)) {
    const u = P.ed[i * 4 + 0], r = P.ed[i * 4 + 1], dn = P.ed[i * 4 + 2], l = P.ed[i * 4 + 3];
    const u2 = P.ed2[i * 4 + 0], r2 = P.ed2[i * 4 + 1], d2 = P.ed2[i * 4 + 2], l2 = P.ed2[i * 4 + 3];
    if (u2 >= 0 && st.e[u2] === E_ON && d2 >= 0 && st.e[d2] === E_ON && r >= 0 && l >= 0) {
      const sets = [];
      if (st.e[r] === E_UNKNOWN) sets.push(['e', r, E_ON]);
      if (st.e[l] === E_UNKNOWN) sets.push(['e', l, E_ON]);
      if (u >= 0 && st.e[u] === E_UNKNOWN) sets.push(['e', u, E_OFF]);
      if (dn >= 0 && st.e[dn] === E_UNKNOWN) sets.push(['e', dn, E_OFF]);
      if (sets.length) out.push({ sets, info: { cell: i, axis: 'h', blockedAxis: 'v' } });
    }
    if (r2 >= 0 && st.e[r2] === E_ON && l2 >= 0 && st.e[l2] === E_ON && u >= 0 && dn >= 0) {
      const sets = [];
      if (st.e[u] === E_UNKNOWN) sets.push(['e', u, E_ON]);
      if (st.e[dn] === E_UNKNOWN) sets.push(['e', dn, E_ON]);
      if (r >= 0 && st.e[r] === E_UNKNOWN) sets.push(['e', r, E_OFF]);
      if (l >= 0 && st.e[l] === E_UNKNOWN) sets.push(['e', l, E_OFF]);
      if (sets.length) out.push({ sets, info: { cell: i, axis: 'v', blockedAxis: 'h' } });
    }
  }
  return out;
}

function firstUnsatisfiedVariantOnClose(P, st, closingEdge) {
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const v = VARIANTS_CANONICAL[vi];
    if (!v.active(P) || !v.firstUnsatisfiedOnClose) continue;
    const idx = v.firstUnsatisfiedOnClose(P, st, closingEdge);
    if (idx >= 0) return { [v.closeInfoKey]: idx };
  }
  return null;
}

function findNoEarlyClose(P, st, opts) {
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a < 0) continue;
    const ra = find(a);
    if (ra !== find(b)) continue;
    const missesLoop = size[ra] < loopCount;
    const unsat = missesLoop ? null : firstUnsatisfiedVariantOnClose(P, st, x);
    if (missesLoop || unsat) {
      out.push({ sets: [['e', x, E_OFF]], info: unsat ? { edge: x, a, b, ...unsat } : { edge: x, a, b } });
    }
  }
  return out;
}

function findSamePathExits(P, st, opts) {
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== LOOP || onCount(P, st, i) !== 0) continue;
    const exits = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_UNKNOWN && st.cell[P.nb[i * 4 + d]] !== OFF) exits.push([x, P.nb[i * 4 + d]]);
    }
    if (exits.length !== 3) continue;
    for (const [p, q, r] of [[0, 1, 2], [0, 2, 1], [1, 2, 0]]) {
      const ra = find(exits[p][1]), rb = find(exits[q][1]);
      if (ra === rb && size[ra] >= 2 && size[ra] + 1 < loopCount) {
        out.push({ sets: [['e', exits[r][0], E_ON]], info: { cell: i, a: exits[p][1], b: exits[q][1], edge: exits[r][0] } });
        break;
      }
    }
  }
  return out;
}

/** Check whether turning all edges in `closeEdges` ON would leave any variant clue unsatisfied. */
function unsatisfiedOnCloseEdges(P, st, closeEdges) {
  if (!closeEdges.length) return null;
  let anyActive = false;
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    if (VARIANTS_CANONICAL[vi].active(P)) { anyActive = true; break; }
  }
  if (!anyActive) return null;
  const e = st.e;
  const lastIdx = closeEdges.length - 1;
  const prev = new Int8Array(lastIdx);
  for (let i = 0; i < lastIdx; i++) {
    prev[i] = e[closeEdges[i]];
    e[closeEdges[i]] = E_ON;
  }
  const unsat = firstUnsatisfiedVariantOnClose(P, st, closeEdges[lastIdx]);
  for (let i = 0; i < lastIdx; i++) e[closeEdges[i]] = prev[i];
  return unsat;
}

function findClosingCell(P, st, opts) {
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    const exits = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_UNKNOWN && st.cell[P.nb[i * 4 + d]] !== OFF) exits.push([x, P.nb[i * 4 + d]]);
    }
    if (exits.length !== 2) continue;
    const ra = find(exits[0][1]), rb = find(exits[1][1]);
    if (ra === rb && size[ra] >= 2) {
      const unsat = size[ra] < loopCount ? null : unsatisfiedOnCloseEdges(P, st, [exits[0][0], exits[1][0]]);
      if (size[ra] < loopCount || unsat) {
        out.push({
          sets: [['c', i, OFF], ['e', exits[0][0], E_OFF], ['e', exits[1][0], E_OFF]],
          info: { cell: i, a: exits[0][1], b: exits[1][1], ...(unsat || {}) },
        });
      }
    }
  }
  return out;
}

function findThreeWhites(P, st) {
  const out = [];
  const cl = clueOf(P, st);
  for (const mid of whitesOf(P, st)) {
    for (const [d1, d2, p1, p2] of [[1, 3, 0, 2], [0, 2, 1, 3]]) {
      const a = P.nb[mid * 4 + d1], b = P.nb[mid * 4 + d2];
      if (a < 0 || b < 0 || cl[a] !== WHITE || cl[b] !== WHITE) continue;
      // All three must cross along (p1, p2); push each shared (d1,d2) edge once
      const sets = [];
      let ok = true;
      for (const c of [a, mid, b]) {
        const ep1 = P.ed[c * 4 + p1], ep2 = P.ed[c * 4 + p2];
        if (ep1 < 0 || ep2 < 0) { ok = false; break; }
        if (st.e[ep1] === E_UNKNOWN) sets.push(['e', ep1, E_ON]);
        if (st.e[ep2] === E_UNKNOWN) sets.push(['e', ep2, E_ON]);
      }
      if (!ok) continue;
      for (const x of [P.ed[a * 4 + d1], P.ed[mid * 4 + d1], P.ed[mid * 4 + d2], P.ed[b * 4 + d2]]) {
        if (x >= 0 && st.e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      }
      if (sets.length) out.push({ sets, info: { cells: [a, mid, b], axis: p1 === 0 ? 'v' : 'h' } });
    }
  }
  return out;
}

function findTwoWhitesStraight(P, st) {
  const out = [];
  const cl = clueOf(P, st);
  for (const w1 of whitesOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const w2 = P.nb[w1 * 4 + d];
      if (w2 < 0 || cl[w2] !== WHITE) continue;
      // If edge continuing straight past w1 (opposite side from w2) is ON, w1 and w2 cannot connect along d
      const far = P.ed2[w1 * 4 + (d ^ 2)];
      if (far < 0 || st.e[far] !== E_ON) continue;
      const p1 = (d + 1) & 3, p2 = (d + 3) & 3;
      const sets = [];
      let ok = true;
      for (const c of [w1, w2]) {
        const ep1 = P.ed[c * 4 + p1], ep2 = P.ed[c * 4 + p2];
        if (ep1 < 0 || ep2 < 0) { ok = false; break; }
        if (st.e[ep1] === E_UNKNOWN) sets.push(['e', ep1, E_ON]);
        if (st.e[ep2] === E_UNKNOWN) sets.push(['e', ep2, E_ON]);
      }
      if (!ok) continue;
      for (const x of [P.ed[w1 * 4 + (d ^ 2)], P.ed[w1 * 4 + d], P.ed[w2 * 4 + d]]) {
        if (x >= 0 && st.e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      }
      if (sets.length) out.push({ sets, info: { w1, w2, farEdge: far, axis: p1 === 0 || p2 === 0 ? 'v' : 'h' } });
    }
  }
  return out;
}

/** Why cell `n` cannot turn 90° if entered from direction `d` (moving along `d`), or null if it can turn. */
function forcedStraightReason(P, st, i, d) {
  const n = P.nb[i * 4 + d];
  if (n < 0) return null;
  const ext = P.ed[n * 4 + d];
  if (ext >= 0 && st.e[ext] === E_ON) return 'straight';
  if (clueOf(P, st)[n] === WHITE) return 'white';
  const p1 = P.ed[n * 4 + ((d + 1) & 3)], p2 = P.ed[n * 4 + ((d + 3) & 3)];
  const can1 = p1 >= 0 && st.e[p1] !== E_OFF && st.cell[P.nb[n * 4 + ((d + 1) & 3)]] !== OFF;
  const can2 = p2 >= 0 && st.e[p2] !== E_OFF && st.cell[P.nb[n * 4 + ((d + 3) & 3)]] !== OFF;
  return !can1 && !can2 ? 'blocked' : null;
}

function findWhiteNoTurnAxis(P, st) {
  const out = [];
  for (const i of whitesOf(P, st)) {
    for (const [d1, d2, p1, p2] of [[0, 2, 1, 3], [1, 3, 0, 2]]) {
      const e1 = P.ed[i * 4 + d1], e2 = P.ed[i * 4 + d2];
      if (e1 < 0 || e2 < 0 || st.e[e1] === E_OFF || st.e[e2] === E_OFF) continue;
      const r1 = forcedStraightReason(P, st, i, d1);
      const r2 = r1 ? forcedStraightReason(P, st, i, d2) : null;
      if (r1 && r2) {
        const ep1 = P.ed[i * 4 + p1], ep2 = P.ed[i * 4 + p2];
        if (ep1 < 0 || ep2 < 0) continue;
        const sets = [];
        if (st.e[ep1] === E_UNKNOWN) sets.push(['e', ep1, E_ON]);
        if (st.e[ep2] === E_UNKNOWN) sets.push(['e', ep2, E_ON]);
        if (st.e[e1] === E_UNKNOWN) sets.push(['e', e1, E_OFF]);
        if (st.e[e2] === E_UNKNOWN) sets.push(['e', e2, E_OFF]);
        if (sets.length) {
          out.push({
            sets,
            info: {
              cell: i,
              ends: [P.nb[i * 4 + d1], P.nb[i * 4 + d2]],
              reasons: [r1, r2],
              axis: p1 === 0 ? 'v' : 'h',
              blockedAxis: p1 === 0 ? 'h' : 'v',
            },
          });
        }
      }
    }
  }
  return out;
}


/**
 * L1 (`blackSandwich`, Medium 13): two black circles two cells apart in a row or column (`i` and `j`)
 * prevent the midpoint `mid` from turning (a turn would end a black circle's leg after 1 step).
 * So `mid`'s two sideways exits must match (both ON or both OFF): if one is blocked by a border or X,
 * cross out the other.
 */
function findBlackSandwich(P, st) {
  const out = [];
  const cl = clueOf(P, st);
  const { ed, nb, step2 } = P;
  const e = st.e;
  const seen = new Set();
  for (const i of blacksOf(P, st)) {
    for (let d = 1; d <= 2; d++) { // only R (1) and D (2) to visit each pair once
      const j = step2[i * 4 + d];
      if (j < 0 || cl[j] !== BLACK) continue;
      const mid = nb[i * 4 + d];
      if (mid < 0) continue;
      const pA = ed[mid * 4 + ((d + 1) & 3)];
      const pB = ed[mid * 4 + ((d + 3) & 3)];
      const blkA = pA < 0 || e[pA] === E_OFF;
      const blkB = pB < 0 || e[pB] === E_OFF;
      if (blkA && pB >= 0 && e[pB] === E_UNKNOWN && !seen.has(pB)) {
        seen.add(pB);
        out.push({ sets: [['e', pB, E_OFF]], info: { b1: i, b2: j, cell: mid, edge: pB, blockedEdge: pA } });
      } else if (blkB && pA >= 0 && e[pA] === E_UNKNOWN && !seen.has(pA)) {
        seen.add(pA);
        out.push({ sets: [['e', pA, E_OFF]], info: { b1: i, b2: j, cell: mid, edge: pA, blockedEdge: pB } });
      }
    }
  }
  return out;
}

/**
 * A black circle flanked by two diagonally adjacent white circles on one side (e.g. NW and NE)
 * cannot extend between them: doing so would force both whites perpendicular into the black's
 * side neighbors, leaving no room for the black's second leg. So it extends two cells the opposite way.
 */
function findBlackTwoDiagWhites(P, st) {
  const out = [];
  const cl = clueOf(P, st);
  for (const i of blacksOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const mid = P.nb[i * 4 + d];
      if (mid < 0) continue;
      const w1 = P.nb[mid * 4 + ((d + 1) & 3)];
      const w2 = P.nb[mid * 4 + ((d + 3) & 3)];
      if (w1 < 0 || w2 < 0 || cl[w1] !== WHITE || cl[w2] !== WHITE) continue;
      const x = P.ed[i * 4 + d];
      if (x < 0 || st.e[x] === E_ON) continue;
      const opp1 = P.ed[i * 4 + (d ^ 2)], opp2 = P.ed2[i * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      const sets = [];
      if (st.e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      if (st.e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (st.e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      if (sets.length) out.push({ sets, info: { cell: i, whites: [w1, w2], blockedDir: d, dir: d ^ 2 } });
    }
  }
  return out;
}

/**
 * L2 (`blackDiagWhite`, Medium 16): a black circle `B` with a diagonally adjacent white circle `W`
 * in quadrant `(d1, d2)` can never take both legs `d1` and `d2` (taking both would run straight past
 * both touching sides of `W`, leaving `W` unable to go straight on either axis).
 * Three direct consequences:
 *   1. `forcedSide`: if `B` is already forced to take `d2` (`d2` ON or `d2^2` blocked), `B` cannot take `d1` -> go 2 cells `d1^2`.
 *   2. `oppCorner`: opposite diagonal corner `C` cannot turn into both `nb(B, d1^2)` and `nb(B, d2^2)` (that blocks both `d1^2` and `d2^2`, forcing `B` into `d1+d2`).
 *   3. `oppDiagWhites`: if `B` also has an opposite-diagonal white `W2` at `(d1^2, d2^2)` and `m = nb(B, d1^2)` is blocked away from `W2`, then `ed2[B, d1^2]` is forced ON whether `B` takes `d1^2` or `d1+d2^2`.
 */
function findBlackDiagWhite(P, st) {
  const out = [];
  const cl = clueOf(P, st);
  const { ed, ed2, nb } = P;
  const e = st.e;
  const isLegBlocked = (u, d) => {
    const x1 = ed[u * 4 + d], x2 = ed2[u * 4 + d];
    if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF) return true;
    const m = nb[u * 4 + d];
    if (m < 0) return true;
    const p1 = ed[m * 4 + ((d + 1) & 3)], p2 = ed[m * 4 + ((d + 3) & 3)];
    return (p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON);
  };
  const seenKey = new Set();
  for (const i of blacksOf(P, st)) {
    for (let d1 = 0; d1 < 4; d1++) {
      const m1 = nb[i * 4 + d1];
      if (m1 < 0) continue;
      for (const d2 of [(d1 + 1) & 3, (d1 + 3) & 3]) {
        const m2 = nb[i * 4 + d2];
        if (m2 < 0) continue;
        const w = nb[m1 * 4 + d2];
        if (w < 0 || cl[w] !== WHITE) continue;
        // Require edges m1-w and m2-w to exist (grid non-void)
        if (ed[m1 * 4 + d2] < 0 || ed[m2 * 4 + d1] < 0) continue;
        const od1 = d1 ^ 2, od2 = d2 ^ 2;

        // Subcase 1: B already forced to go d2 -> B cannot go d1 -> draw 2 cells along od1
        const forcedD2 = (ed[i * 4 + d2] >= 0 && e[ed[i * 4 + d2]] === E_ON) || isLegBlocked(i, od2);
        if (forcedD2) {
          const x1 = ed[i * 4 + d1], opp1 = ed[i * 4 + od1], opp2 = ed2[i * 4 + od1];
          if (x1 >= 0 && e[x1] !== E_ON && opp1 >= 0 && opp2 >= 0) {
            const sets = [];
            if (e[x1] === E_UNKNOWN) sets.push(['e', x1, E_OFF]);
            if (e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
            if (e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
            if (sets.length) {
              const key = `fs:${i}:${d1}`;
              if (!seenKey.has(key)) {
                seenKey.add(key);
                out.push({ sets, info: { mode: 'forcedSide', cell: i, white: w, forcedDir: d2, blockedDir: d1, dir: od1 } });
              }
            }
          }
        }

        // Subcase 2: opposite diagonal corner C cannot turn into both nb(B, od1) and nb(B, od2) (check once per quadrant: d1 < d2)
        if (d1 < d2) {
          const om1 = nb[i * 4 + od1], om2 = nb[i * 4 + od2];
          if (om1 >= 0 && om2 >= 0) {
            const c = nb[om1 * 4 + od2];
            if (c >= 0 && nb[om2 * 4 + od1] === c) {
              const e1 = ed[c * 4 + d2]; // C <-> om1 (perp to od1 at om1)
              const e2 = ed[c * 4 + d1]; // C <-> om2 (perp to od2 at om2)
              if (e1 >= 0 && e2 >= 0) {
                const sets = [];
                if (e[e1] === E_ON && e[e2] === E_UNKNOWN) {
                  sets.push(['e', e2, E_OFF]);
                } else if (e[e2] === E_ON && e[e1] === E_UNKNOWN) {
                  sets.push(['e', e1, E_OFF]);
                } else if (st.cell[c] !== LOOP) {
                  const o1 = ed[c * 4 + od1], o2 = ed[c * 4 + od2];
                  if ((o1 < 0 || e[o1] === E_OFF) && (o2 < 0 || e[o2] === E_OFF)) {
                    if (e[e1] === E_UNKNOWN) sets.push(['e', e1, E_OFF]);
                    if (e[e2] === E_UNKNOWN) sets.push(['e', e2, E_OFF]);
                  }
                }
                if (sets.length) {
                  const key = `oc:${i}:${c}`;
                  if (!seenKey.has(key)) {
                    seenKey.add(key);
                    out.push({ sets, info: { mode: 'oppCorner', cell: i, white: w, corner: c, d1, d2 } });
                  }
                }
              }
            }
          }
        }

        // Subcase 3: opposite diagonal white W2 at (od1, od2); if om1 = nb(B, od1) is blocked on side d2, then ed2[B, od1] is ON
        const om1 = nb[i * 4 + od1], om2 = nb[i * 4 + od2];
        if (om1 >= 0 && om2 >= 0) {
          const w2 = nb[om1 * 4 + od2];
          if (w2 >= 0 && cl[w2] === WHITE && ed[om1 * 4 + od2] >= 0 && ed[om2 * 4 + od1] >= 0) {
            const awayE = ed[om1 * 4 + d2];
            const extE = ed2[i * 4 + od1];
            if ((awayE < 0 || e[awayE] === E_OFF) && extE >= 0 && e[extE] === E_UNKNOWN) {
              const key = `od:${i}:${extE}`;
              if (!seenKey.has(key)) {
                seenKey.add(key);
                out.push({
                  sets: [['e', extE, E_ON]],
                  info: { mode: 'oppDiagWhites', cell: i, whites: [w, w2], mid: om1, edge: extE, dir: od1 },
                });
              }
            }
          }
        }
      }
    }
  }
  return out;
}

/**
 * A black circle cannot send its 2-step ray into a white circle 2 cells away if the intersection
 * beyond that white cannot turn (e.g. another white circle, already straight, or both turns blocked).
 */
function findBlackWhiteNoTurn(P, st) {
  const out = [];
  const cl = clueOf(P, st);
  for (const i of blacksOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const x1 = P.ed[i * 4 + d], x2 = P.ed2[i * 4 + d], n2 = P.step2[i * 4 + d];
      if (x1 < 0 || x2 < 0 || n2 < 0 || cl[n2] !== WHITE) continue;
      if (st.e[x1] === E_ON || st.e[x1] === E_OFF || st.e[x2] === E_OFF) continue;
      const nextE = P.ed[n2 * 4 + d];
      if (nextE < 0 || st.e[nextE] === E_OFF) continue; // handled by whiteStraight / blackExtend
      const reason = forcedStraightReason(P, st, n2, d);
      if (!reason) continue;
      const opp1 = P.ed[i * 4 + (d ^ 2)], opp2 = P.ed2[i * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      const sets = [];
      if (st.e[x1] === E_UNKNOWN) sets.push(['e', x1, E_OFF]);
      if (st.e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (st.e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      if (sets.length) {
        out.push({ sets, info: { cell: i, target: n2, farCell: P.nb[n2 * 4 + d], dir: d ^ 2, reason } });
      }
    }
  }
  return out;
}

/**
 * Hybrid rule: when a must-visit dot (Hamilton cycle or Mid-loop vertex dot) sits immediately
 * adjacent to a black Masyu circle and has one perpendicular side blocked, the straight edge
 * continuing away from the black circle must be ON — otherwise the black circle could not enter
 * the dot either, stranding it with at most one exit.
 */
function findBlackMustVisitReach(P, st) {
  if (!P.fullBoard && !P.hasMidloop && !P.hasGeradeweg && !P.hasShingoki && !P.hasBalance && !P.hasSwitchback && !P.hasInnieOutie && !P.hasTurncoat) return [];
  const { ed, nb, fullBoard, midloopAtCell, geradeAtCell, shingokiAtCell, balanceAtCell, switchbackAtCell, innieoutieAtCell, turncoatAtCell } = P;
  const clue = st.clue || P.clue;
  const e = st.e;
  const out = [];
  for (const b of blacksOf(P, st)) {
    for (let d = 0; d < 4; d++) {
      const eTo = ed[b * 4 + d];
      if (eTo < 0 || e[eTo] !== E_UNKNOWN) continue;
      const j = nb[b * 4 + d];
      if (st.cell[j] === OFF) continue;
      let kind = null;
      if (midloopAtCell && midloopAtCell[j] >= 0) kind = 'midloop';
      else if (geradeAtCell && geradeAtCell[j] >= 0) kind = 'geradeweg';
      else if (shingokiAtCell && shingokiAtCell[j] >= 0) kind = 'shingoki';
      else if (balanceAtCell && balanceAtCell[j] >= 0) kind = 'balance';
      else if (switchbackAtCell && switchbackAtCell[j] >= 0) kind = 'switchback';
      else if (innieoutieAtCell && innieoutieAtCell[j] >= 0) kind = 'innieoutie';
      else if (turncoatAtCell && turncoatAtCell[j] >= 0) kind = 'turncoat';
      else if (clue[j] === WHITE || clue[j] === GRAY) kind = 'circle';
      else if (fullBoard) kind = 'full';
      if (!kind) continue;
      const eOpp = ed[j * 4 + d];
      if (eOpp < 0 || e[eOpp] !== E_UNKNOWN) continue;
      const p0 = ed[j * 4 + ((d + 1) & 3)], p1 = ed[j * 4 + ((d + 3) & 3)];
      const n0 = nb[j * 4 + ((d + 1) & 3)], n1 = nb[j * 4 + ((d + 3) & 3)];
      const p0Off = p0 < 0 || e[p0] === E_OFF || (n0 >= 0 && st.cell[n0] === OFF);
      const p1Off = p1 < 0 || e[p1] === E_OFF || (n1 >= 0 && st.cell[n1] === OFF);
      if (p0Off !== p1Off) {
        out.push({ sets: [['e', eOpp, E_ON]], info: { b, j, eTo, edge: eOpp, kind } });
      }
    }
  }
  return out;
}

/**
 * A black circle at one end of an open path cannot extend two cells straight into the other end
 * of that same path while other loop cells lie outside (closing the loop early).
 */
function findMidNoEarlyClose(P, st, opts) {
  if (!P.hasMidloop) return [];
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const { ed, nb } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.midloop.length; k++) {
    const m = P.midloop[k];
    let axis = -1;
    if (m.dir === 'H') {
      if (e[m.edge] !== E_ON) continue;
      axis = 1;
    } else if (m.dir === 'V') {
      if (e[m.edge] !== E_ON) continue;
      axis = 0;
    } else {
      const i4 = m.cell * 4;
      const vOn = (ed[i4] >= 0 && e[ed[i4]] === E_ON) && (ed[i4 + 2] >= 0 && e[ed[i4 + 2]] === E_ON);
      const hOn = (ed[i4 + 1] >= 0 && e[ed[i4 + 1]] === E_ON) && (ed[i4 + 3] >= 0 && e[ed[i4 + 3]] === E_ON);
      if (vOn) axis = 0;
      else if (hOn) axis = 1;
      else continue;
    }
    const dNeg = axis === 0 ? 0 : 3;
    const dPos = axis === 0 ? 2 : 1;
    let lenN = 0, endN = m.a;
    while (true) {
      const x = ed[endN * 4 + dNeg];
      if (x < 0 || e[x] !== E_ON) break;
      lenN++;
      endN = nb[endN * 4 + dNeg];
    }
    let lenP = 0, endP = m.b;
    while (true) {
      const x = ed[endP * 4 + dPos];
      if (x < 0 || e[x] !== E_ON) break;
      lenP++;
      endP = nb[endP * 4 + dPos];
    }
    if (lenN !== lenP) continue;
    if (onCount(P, st, endN) !== 1 || onCount(P, st, endP) !== 1) continue;
    const eNeg = ed[endN * 4 + dNeg], ePos = ed[endP * 4 + dPos];
    if (eNeg < 0 || ePos < 0 || e[eNeg] !== E_UNKNOWN || e[ePos] !== E_UNKNOWN) continue;
    const nNeg = nb[endN * 4 + dNeg], nPos = nb[endP * 4 + dPos];
    if (st.cell[nNeg] === OFF || st.cell[nPos] === OFF) continue;
    const onN = onCount(P, st, nNeg), onP = onCount(P, st, nPos);
    if (onN > 1 || onP > 1) continue;
    const rm = find(endN);
    let covered = -1;
    if (nNeg === nPos && onN === 0) {
      covered = size[rm] + (st.cell[nNeg] === LOOP ? 1 : 0);
    } else if (onN === 1 && onP === 1 && find(nNeg) === find(nPos) && find(nNeg) !== rm) {
      covered = size[rm] + size[find(nNeg)];
    } else {
      continue;
    }
    const edges = [eNeg, ePos];
    const unsat = covered < loopCount ? null : unsatisfiedOnCloseEdges(P, st, edges);
    if (covered >= loopCount && !unsat) continue;
    out.push({
      sets: [['e', eNeg, E_OFF], ['e', ePos, E_OFF]],
      info: { dotIdx: k, edges, ...(unsat || {}) },
    });
  }
  return out;
}

function findBlackNoEarlyClose(P, st, opts) {
  const blacks = blacksOf(P, st);
  if (!blacks.length) return [];
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (const i of blacks) {
    if (onCount(P, st, i) !== 1) continue;
    const ra = find(i);
    if (size[ra] < 2) continue;
    for (let d = 0; d < 4; d++) {
      const x1 = P.ed[i * 4 + d], x2 = P.ed2[i * 4 + d];
      const n1 = P.nb[i * 4 + d], n2 = P.step2[i * 4 + d];
      if (x1 < 0 || x2 < 0 || n1 < 0 || n2 < 0) continue;
      if (st.e[x1] !== E_UNKNOWN || st.e[x2] !== E_UNKNOWN) continue;
      if (onCount(P, st, n1) !== 0 || onCount(P, st, n2) !== 1) continue;
      if (find(n2) !== ra) continue;
      const covered = size[ra] + (st.cell[n1] === LOOP ? 1 : 0);
      if (covered >= loopCount) continue;
      const opp1 = P.ed[i * 4 + (d ^ 2)], opp2 = P.ed2[i * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      const sets = [['e', x1, E_OFF]];
      if (st.e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (st.e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      out.push({ sets, info: { cell: i, target: n2, mid: n1, blockedDir: d, dir: d ^ 2 } });
    }
  }
  return out;
}

/**
 * Gray 2-step turn early mini-loop (`grayNoEarlyClose`):
 * If an unresolved gray circle at one end of an open path turns 90° into a perpendicular direction,
 * it must be black and extend two straight cells in that direction — if that 2-step leg reaches the
 * other end of its own path and closes a mini-loop early, the perpendicular edge must be crossed out.
 */
function findGrayNoEarlyClose(P, st, opts) {
  if (!st.hasGray) return [];
  const grays = graysOf(P, st);
  if (!grays.length) return [];
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (let gi = 0; gi < grays.length; gi++) {
    const i = grays[gi];
    if (onCount(P, st, i) !== 1) continue;
    const ra = find(i);
    if (size[ra] < 2) continue;
    let dOn = -1;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_ON) { dOn = d; break; }
    }
    if (dOn < 0) continue;
    for (const d of [(dOn + 1) & 3, (dOn + 3) & 3]) {
      const x1 = P.ed[i * 4 + d], x2 = P.ed2[i * 4 + d];
      const n1 = P.nb[i * 4 + d], n2 = P.step2[i * 4 + d];
      if (x1 < 0 || x2 < 0 || n1 < 0 || n2 < 0) continue;
      if (st.e[x1] !== E_UNKNOWN || st.e[x2] !== E_UNKNOWN) continue;
      if (onCount(P, st, n1) !== 0 || onCount(P, st, n2) !== 1) continue;
      if (find(n2) !== ra) continue;
      const covered = size[ra] + (st.cell[n1] === LOOP ? 1 : 0);
      const fullMiss = P.fullBoard && (size[ra] + 1 < P.activeCount);
      const unsat = (covered < loopCount || fullMiss) ? null : unsatisfiedOnCloseEdges(P, st, [x1, x2]);
      if (covered >= loopCount && !fullMiss && !unsat) continue;
      out.push({
        sets: [['e', x1, E_OFF]],
        info: { cell: i, target: n2, mid: n1, edge: x1, blockedDir: d, ...(unsat || {}) },
      });
    }
  }
  return out;
}

/**
 * White corner pinch: if an empty corner intersection diagonally adjacent to a white circle has only
 * two exits left — pointing to the white's two orthogonal neighbors — and both of those neighbors
 * already have a drawn segment (not touching the white), entering the corner would fill both
 * neighbors to degree 2 and block the white circle on both axes. So the corner cannot be visited.
 */
function findWhiteCornerPinch(P, st) {
  const out = [];
  for (const w of whitesOf(P, st)) {
    for (const d1 of [0, 2]) {
      const u = P.nb[w * 4 + d1];
      if (u < 0) continue;
      const wu = P.ed[w * 4 + d1];
      if (st.e[wu] !== E_UNKNOWN || onCount(P, st, u) < 1) continue;
      for (const d2 of [1, 3]) {
        const v = P.nb[w * 4 + d2];
        if (v < 0) continue;
        const wv = P.ed[w * 4 + d2];
        if (st.e[wv] !== E_UNKNOWN || onCount(P, st, v) < 1) continue;
        const k = P.nb[u * 4 + d2];
        if (k < 0 || st.cell[k] !== UNKNOWN || onCount(P, st, k) !== 0) continue;
        const eku = P.ed[k * 4 + (d2 ^ 2)], ekv = P.ed[k * 4 + (d1 ^ 2)];
        if (st.e[eku] !== E_UNKNOWN || st.e[ekv] !== E_UNKNOWN) continue;
        const eo1 = P.ed[k * 4 + d1], eo2 = P.ed[k * 4 + d2];
        if ((eo1 >= 0 && st.e[eo1] !== E_OFF) || (eo2 >= 0 && st.e[eo2] !== E_OFF)) continue;
        out.push({
          sets: [['e', eku, E_OFF], ['e', ekv, E_OFF], ['c', k, OFF]],
          info: { cell: k, white: w, neighbors: [u, v] },
        });
      }
    }
  }
  return out;
}

/**
 * White dead-end pinch (twin of whiteCornerPinch): in a 2x2 square (w, u, v, k) around white circle w,
 * if v and diagonal corner k each already have 1 segment while empty neighbor u has only 2 exits left
 * (u-k and u-w), drawing v-k fills v (blocking w on one axis) and turns u into a dead end (blocking w
 * on the other axis). So v-k must be crossed out.
 */
function findWhiteDeadEndPinch(P, st) {
  const out = [];
  const seen = new Set();
  for (const w of whitesOf(P, st)) {
    for (let d1 = 0; d1 < 4; d1++) {
      const u = P.nb[w * 4 + d1];
      if (u < 0 || st.cell[u] !== UNKNOWN || onCount(P, st, u) !== 0 || availCount(P, st, u) !== 2) continue;
      const wu = P.ed[w * 4 + d1];
      if (st.e[wu] !== E_UNKNOWN) continue;
      for (const d2 of [(d1 + 1) & 3, (d1 + 3) & 3]) {
        const v = P.nb[w * 4 + d2];
        if (v < 0 || onCount(P, st, v) !== 1) continue;
        const wv = P.ed[w * 4 + d2];
        if (st.e[wv] !== E_UNKNOWN) continue;
        const k = P.nb[u * 4 + d2];
        if (k < 0 || onCount(P, st, k) !== 1) continue;
        const uk = P.ed[u * 4 + d2], vk = P.ed[v * 4 + d1];
        if (st.e[uk] !== E_UNKNOWN || st.e[vk] !== E_UNKNOWN) continue;
        if (seen.has(vk)) continue;
        seen.add(vk);
        out.push({
          sets: [['e', vk, E_OFF]],
          info: { edge: vk, white: w, dead: u, active: [v, k] },
        });
      }
    }
  }
  return out;
}

/**
 * 2x2 box strand: for an unknown edge a-b where a and b each already have 1 segment, look at an adjacent
 * 2x2 square (a, b, c, d) whose opposite cells c and d each have only 2 unknown exits left (a-c, c-d, b-d)
 * and exactly one of {c, d} already has 1 segment. Drawing a-b fills both a and b, cutting off both escapes
 * a-c and b-d simultaneously and stranding the open end inside {c, d}. So a-b must be crossed out.
 */
function findBoxStrand(P, st) {
  const out = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a < 0) continue;
    if (onCount(P, st, a) !== 1 || onCount(P, st, b) !== 1) continue;
    const horiz = (x & 1) === 0;
    const pds = horiz ? [0, 2] : [1, 3];
    for (const pd of pds) {
      const c = P.nb[a * 4 + pd], d = P.nb[b * 4 + pd];
      if (c < 0 || d < 0 || st.cell[c] === OFF || st.cell[d] === OFF) continue;
      const eac = P.ed[a * 4 + pd], ebd = P.ed[b * 4 + pd];
      const ecd = horiz ? P.ed[c * 4 + 1] : P.ed[c * 4 + 2];
      if (eac < 0 || ebd < 0 || ecd < 0) continue;
      if (st.e[eac] !== E_UNKNOWN || st.e[ebd] !== E_UNKNOWN || st.e[ecd] !== E_UNKNOWN) continue;
      const onc = onCount(P, st, c), ond = onCount(P, st, d);
      if ((onc === 1 && ond === 0) || (onc === 0 && ond === 1)) {
        if (availCount(P, st, c) - onc !== 2 || availCount(P, st, d) - ond !== 2) continue;
        out.push({
          sets: [['e', x, E_OFF]],
          info: { edge: x, a, b, active: onc === 1 ? c : d, stranded: onc === 1 ? d : c },
        });
        break;
      }
    }
  }
  return out;
}

/**
 * Forced corridor early close (multi-cell generalization of closingCell): a chain of 2+ empty 2-exit
 * cells connecting the two ends of one open path while other loop cells lie outside cannot be entered,
 * so every edge and cell in the corridor is off the loop.
 */
function findCorridorNoEarlyClose(P, st, opts) {
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const isCorr = new Uint8Array(P.N);
  const exitsOf = new Array(P.N);
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN || onCount(P, st, i) !== 0) continue;
    const ex = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_UNKNOWN && st.cell[P.nb[i * 4 + d]] !== OFF) ex.push([x, P.nb[i * 4 + d]]);
    }
    if (ex.length === 2) { isCorr[i] = 1; exitsOf[i] = ex; }
  }

  const visited = new Uint8Array(P.N);
  const out = [];
  for (let start = 0; start < P.N; start++) {
    if (!isCorr[start] || visited[start]) continue;
    const walk = (firstEdge, firstNbr) => {
      const cells = [], edges = [firstEdge];
      let prev = start, cur = firstNbr;
      while (isCorr[cur]) {
        if (cur === start) return { closed: true, term: start, cells, edges };
        visited[cur] = 1;
        cells.push(cur);
        const [e0, e1] = exitsOf[cur];
        const next = e0[1] === prev ? e1 : e0;
        edges.push(next[0]);
        prev = cur;
        cur = next[1];
      }
      return { closed: false, term: cur, cells, edges };
    };
    visited[start] = 1;
    const w1 = walk(exitsOf[start][0][0], exitsOf[start][0][1]);
    if (w1.closed) {
      const cells = [start, ...w1.cells];
      const edges = w1.edges;
      const unsat = loopCount > 0 ? null : unsatisfiedOnCloseEdges(P, st, edges);
      if (loopCount > 0 || unsat) {
        const sets = [];
        for (const c of cells) sets.push(['c', c, OFF]);
        for (const x of edges) sets.push(['e', x, E_OFF]);
        out.push({ sets, info: { cells, edges, closed: true, ...(unsat || {}) } });
      }
      continue;
    }
    const w2 = walk(exitsOf[start][1][0], exitsOf[start][1][1]);
    if (w2.closed) continue;
    const cells = [...w1.cells.reverse(), start, ...w2.cells];
    if (cells.length < 2) continue; // length 1 handled by closingCell
    const t1 = w1.term, t2 = w2.term;
    if (t1 === t2 || onCount(P, st, t1) !== 1 || onCount(P, st, t2) !== 1) continue;
    const ra = find(t1);
    if (ra !== find(t2) || size[ra] < 2) continue;
    const edges = [...w1.edges.reverse(), ...w2.edges];
    const unsat = size[ra] < loopCount ? null : unsatisfiedOnCloseEdges(P, st, edges);
    if (size[ra] >= loopCount && !unsat) continue;
    const sets = [];
    for (const c of cells) sets.push(['c', c, OFF]);
    for (const x of edges) sets.push(['e', x, E_OFF]);
    out.push({ sets, info: { cells, edges, a: t1, b: t2, ...(unsat || {}) } });
  }
  return out;
}

function findTwoEndsJoin(P, st, opts) {
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (const g of openEndGroups(P, st)) {
    if (g.ends.length !== 2) continue;
    const [u, v] = g.ends;
    const ru = find(u), rv = find(v);
    if (ru === rv) continue; // already same path (contradiction handled elsewhere)
    // Count distinct LOOP cells in path(u) U path(v) U g.cells
    const inArea = new Set(g.cells);
    let covered = size[ru] + size[rv];
    for (const c of g.cells) if (st.cell[c] === LOOP && find(c) !== ru && find(c) !== rv) covered++;
    if (covered >= loopCount) continue; // joining their far ends wouldn't leave any LOOP cell outside
    // Find the far ends of path(u) and path(v)
    const farEnd = (start, root) => {
      for (let i = 0; i < P.N; i++) {
        if (i !== start && st.cell[i] === LOOP && find(i) === root && onCount(P, st, i) === 1) return i;
      }
      return -1;
    };
    const uFar = farEnd(u, ru), vFar = farEnd(v, rv);
    if (uFar < 0 || vFar < 0) continue;
    // If there is an undecided edge directly between uFar and vFar (and outside g), it cannot be ON
    for (let d = 0; d < 4; d++) {
      if (P.nb[uFar * 4 + d] === vFar) {
        const x = P.ed[uFar * 4 + d];
        if (x >= 0 && st.e[x] === E_UNKNOWN && !(inArea.has(uFar) && inArea.has(vFar))) {
          out.push({ sets: [['e', x, E_OFF]], info: { edge: x, u, v, uFar, vFar, area: g.cells } });
        }
      }
    }
  }
  return out;
}

function computeAllChokepoints(P, st) {
  const { N, numEdges, ed, edgeA, edgeB } = P;
  const out = [];
  const onc = new Int8Array(N);
  const isLoop = new Uint8Array(N);
  const canOpen = new Uint8Array(N);
  for (let x = 0; x < numEdges; x++) if (st.e[x] === E_ON) { onc[edgeA[x]]++; onc[edgeB[x]]++; }
  let firstLoop = -1, totalLoops = 0;
  for (let i = 0; i < N; i++) {
    const s = st.cell[i];
    if (s === LOOP || onc[i] > 0) { if (firstLoop < 0) firstLoop = i; totalLoops++; isLoop[i] = 1; }
    canOpen[i] = (s !== OFF && onc[i] < 2) ? 1 : 0;
  }
  if (totalLoops < 2) return out;
  const reach = new Uint8Array(N);
  const precomp = { isLoop, canOpen, firstLoop, totalLoops, reach };
  if (chokepointCheck(P, st, true, precomp)) return out;
  precomp.reach = null;
  const s2 = cloneState(st);
  for (let i = 0; i < N; i++) if (onc[i] > 0 && s2.cell[i] !== OFF) s2.cell[i] = LOOP;
  const savedEdges = [];
  for (let x = 0; x < numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    if (!canOpen[a] || !canOpen[b]) continue;
    // 1. Test E_OFF (removing an edge unreachable from firstLoop cannot change its component or cut vertices)
    if (reach[a]) {
      s2.e[x] = E_OFF;
      const hitOff = chokepointCheck(P, s2, true, precomp);
      if (hitOff) {
        const ck = chokepointCheck(P, s2, false, precomp);
        if (ck) {
          const trap = classifyCutTrap(P, s2, ck);
          out.push({ sets: [['e', x, E_ON]], info: { edge: x, hyp: E_OFF, kind: ck.kind, cut: ck.cut, area: ck.area, ...(trap || {}) } });
        }
      }
      s2.e[x] = E_UNKNOWN;
    }

    // 2. Test E_ON (drawing this edge seals a degree-2 wall or marks a trapped pocket LOOP)
    if (onc[a] === 1 || onc[b] === 1) {
      const ca = s2.cell[a], cb = s2.cell[b];
      const oldLA = isLoop[a], oldLB = isLoop[b];
      const oldOA = canOpen[a], oldOB = canOpen[b];
      const oldTotal = precomp.totalLoops;
      s2.e[x] = E_ON;
      s2.cell[a] = LOOP;
      s2.cell[b] = LOOP;
      if (!oldLA) { isLoop[a] = 1; precomp.totalLoops++; }
      if (!oldLB) { isLoop[b] = 1; precomp.totalLoops++; }
      if (onc[a] === 1) canOpen[a] = 0;
      if (onc[b] === 1) canOpen[b] = 0;
      savedEdges.length = 0;
      if (onc[a] === 1) {
        const a4 = a * 4;
        for (let d = 0; d < 4; d++) {
          const ex = ed[a4 + d];
          if (ex >= 0 && s2.e[ex] === E_UNKNOWN) { s2.e[ex] = E_OFF; savedEdges.push(ex); }
        }
      }
      if (onc[b] === 1) {
        const b4 = b * 4;
        for (let d = 0; d < 4; d++) {
          const ex = ed[b4 + d];
          if (ex >= 0 && s2.e[ex] === E_UNKNOWN) { s2.e[ex] = E_OFF; savedEdges.push(ex); }
        }
      }
      if (chokepointCheck(P, s2, true, precomp) && !easyContradiction(P, s2)) {
        const ck = chokepointCheck(P, s2, false, precomp);
        if (ck) {
          const trap = classifyCutTrap(P, s2, ck);
          out.push({ sets: [['e', x, E_OFF]], info: { edge: x, hyp: E_ON, kind: ck.kind, cut: ck.cut, area: ck.area, ...(trap || {}) } });
        }
      }
      for (let k = 0; k < savedEdges.length; k++) s2.e[savedEdges[k]] = E_UNKNOWN;
      s2.e[x] = E_UNKNOWN;
      s2.cell[a] = ca;
      s2.cell[b] = cb;
      isLoop[a] = oldLA;
      isLoop[b] = oldLB;
      canOpen[a] = oldOA;
      canOpen[b] = oldOB;
      precomp.totalLoops = oldTotal;
    }
  }
  out.sort((p, q) => p.info.area.length - q.info.area.length);
  return out;
}

function findChokepoint(smallOnly) {
  return (P, st, opts) => {
    const cache = opts && opts.stepCache;
    const all = cache ? (cache.chokepoints || (cache.chokepoints = computeAllChokepoints(P, st))) : computeAllChokepoints(P, st);
    return all.filter((f) => (f.info.area.length <= 12) === smallOnly);
  };
}

// Reusable scratch buffers for computeAllParities / computeAllChecker
let chkOnc = new Int8Array(0);
let chkPrefNL = new Int16Array(0), chkPrefND = new Int16Array(0);
let chkTopL = new Int16Array(0), chkTopD = new Int16Array(0);
let chkBotL = new Int16Array(0), chkBotD = new Int16Array(0);
let chkLeftL = new Int16Array(0), chkLeftD = new Int16Array(0);
let chkRightL = new Int16Array(0), chkRightD = new Int16Array(0);

function ensureCheckerScratch(rows, cols) {
  const N = rows * cols;
  const rc1 = (rows + 1) * (cols + 1);
  const rcR = rows * (cols + 1);
  const rcC = cols * (rows + 1);
  if (chkOnc.length < N) chkOnc = new Int8Array(N);
  if (chkPrefNL.length < rc1) { chkPrefNL = new Int16Array(rc1); chkPrefND = new Int16Array(rc1); }
  if (chkTopL.length < rcR) {
    chkTopL = new Int16Array(rcR); chkTopD = new Int16Array(rcR);
    chkBotL = new Int16Array(rcR); chkBotD = new Int16Array(rcR);
  }
  if (chkLeftL.length < rcC) {
    chkLeftL = new Int16Array(rcC); chkLeftD = new Int16Array(rcC);
    chkRightL = new Int16Array(rcC); chkRightD = new Int16Array(rcC);
  }
}

function computeAllParities(P, st) {
  const { N, numEdges, edgeA, edgeB } = P;
  const out = [];
  if (chkOnc.length < N) chkOnc = new Int8Array(N);
  const onc = chkOnc;
  onc.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) if (st.e[x] === E_ON) { onc[edgeA[x]]++; onc[edgeB[x]]++; }
  if (oddOpenEnds(P, st) !== null) return out;
  const { bridge, artic } = markUnknownBridgesAndArtic(P, st, onc);
  for (let x = 0; x < numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    if (st.cell[a] === OFF || st.cell[b] === OFF || onc[a] >= 2 || onc[b] >= 2) continue;
    const isB = bridge[x] === 1;
    // Drawing x changes open-end count by an even delta (-2, 0, or +2), so parity can only break if the component splits
    const tryOn = isB || (onc[a] === 1 && artic[a] === 1) || (onc[b] === 1 && artic[b] === 1) || (onc[a] === 1 && onc[b] === 1);
    const tryOff = isB;
    if (tryOn) {
      st.e[x] = E_ON;
      const odd = oddOpenEnds(P, st);
      const valid = odd && !easyContradiction(P, st);
      st.e[x] = E_UNKNOWN;
      if (valid) {
        out.push({ sets: [['e', x, E_OFF]], info: { edge: x, hyp: E_ON, ends: odd.ends, area: odd.cells } });
      }
    }
    if (tryOff) {
      st.e[x] = E_OFF;
      const odd = oddOpenEnds(P, st);
      const valid = odd && !easyContradiction(P, st);
      st.e[x] = E_UNKNOWN;
      if (valid) {
        out.push({ sets: [['e', x, E_ON]], info: { edge: x, hyp: E_OFF, ends: odd.ends, area: odd.cells } });
      }
    }
  }
  out.sort((p, q) => p.info.area.length - q.info.area.length);
  return out;
}

function findParity(smallOnly) {
  return (P, st, opts) => {
    const cache = opts && opts.stepCache;
    const all = cache ? (cache.parities || (cache.parities = computeAllParities(P, st))) : computeAllParities(P, st);
    return all.filter((f) => (f.info.ends.length <= 3 && f.info.area.length <= 9) === smallOnly);
  };
}

/**
 * Full-board checkerboard (bipartite) parity deductions:
 *   1. Single-edge seal: if drawing/crossing an edge seals off a component with unequal light/dark needed ends.
 *   2. Rectangle/band saturation: on a row/col band, corner quadrant, or small rectangle (<= 4x4),
 *      if `diff = needLight - needDark` equals `kL` (all light exits ON, all dark exits OFF)
 *      or `-kD` (all dark exits ON, all light exits OFF).
 */
function computeAllChecker(P, st) {
  if (!P.fullBoard) return [];
  const { rows, cols, N, numEdges, ed, nb, edgeA, edgeB } = P;
  if (checkerImbalance(P, st) !== null) return [];
  ensureCheckerScratch(rows, cols);
  const onc = chkOnc;
  onc.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) if (st.e[x] === E_ON) { onc[edgeA[x]]++; onc[edgeB[x]]++; }
  for (let i = 0; i < N; i++) if (onc[i] > 2) return [];

  const out = [];
  const seenSig = new Set();
  const pushUnique = (sets, info) => {
    const sig = sets.map(([k, x, v]) => `${k}:${x}:${v}`).sort().join('|');
    if (seenSig.has(sig)) return;
    seenSig.add(sig);
    out.push({ sets, info });
  };

  // 1. Single-edge seal (mirrors computeAllParities using Tarjan bridges + articulation points)
  const { bridge, artic } = markUnknownBridgesAndArtic(P, st, onc);
  for (let x = 0; x < numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    if (onc[a] >= 2 || onc[b] >= 2) continue;
    const isB = bridge[x] === 1;
    // Drawing x removes 1 light + 1 dark needed end, so imbalance can only appear if the active component splits
    if (isB || (onc[a] === 1 && artic[a] === 1) || (onc[b] === 1 && artic[b] === 1) || (onc[a] === 1 && onc[b] === 1)) {
      st.e[x] = E_ON;
      const imb = checkerImbalance(P, st);
      const valid = imb && !easyContradiction(P, st);
      st.e[x] = E_UNKNOWN;
      if (valid) {
        pushUnique([['e', x, E_OFF]], {
          mode: 'hyp', edge: x, hyp: E_ON, area: imb.cells,
          needLight: imb.needLight, needDark: imb.needDark,
        });
      }
    }
    if (isB) {
      st.e[x] = E_OFF;
      const imb = checkerImbalance(P, st);
      const valid = imb && !easyContradiction(P, st);
      st.e[x] = E_UNKNOWN;
      if (valid) {
        pushUnique([['e', x, E_ON]], {
          mode: 'hyp', edge: x, hyp: E_OFF, area: imb.cells,
          needLight: imb.needLight, needDark: imb.needDark,
        });
      }
    }
  }

  // 2. Multi-exit rectangle / band saturation (row cuts, col cuts, corner quadrants, small rects <= 4x4)
  // Precompute O(N) 2D prefix sums for needLight/needDark and 1D boundary exit prefix sums in reused scratch buffers.
  const cw = cols + 1;
  const rh = rows + 1;
  const prefNL = chkPrefNL, prefND = chkPrefND;
  const topL = chkTopL, topD = chkTopD, botL = chkBotL, botD = chkBotD;
  const leftL = chkLeftL, leftD = chkLeftD, rightL = chkRightL, rightD = chkRightD;
  prefNL.fill(0, 0, cw);
  prefND.fill(0, 0, cw);
  for (let r = 0; r < rows; r++) {
    prefNL[(r + 1) * cw] = 0;
    prefND[(r + 1) * cw] = 0;
    topL[r * cw] = 0; topD[r * cw] = 0;
    botL[r * cw] = 0; botD[r * cw] = 0;
    let rNL = 0, rND = 0, rTL = 0, rTD = 0, rBL = 0, rBD = 0;
    for (let c = 0; c < cols; c++) {
      const u = r * cols + c;
      const active = st.cell[u] !== OFF && onc[u] < 2;
      const isLight = ((r + c) & 1) === 0;
      if (active) {
        const need = 2 - onc[u];
        if (isLight) rNL += need; else rND += need;
        const u4 = u * 4;
        if (r > 0) {
          const x = ed[u4 + 0];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u4 + 0]] < 2) { if (isLight) rTL++; else rTD++; }
        }
        if (r + 1 < rows) {
          const x = ed[u4 + 2];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u4 + 2]] < 2) { if (isLight) rBL++; else rBD++; }
        }
      }
      prefNL[(r + 1) * cw + (c + 1)] = prefNL[r * cw + (c + 1)] + rNL;
      prefND[(r + 1) * cw + (c + 1)] = prefND[r * cw + (c + 1)] + rND;
      topL[r * cw + (c + 1)] = rTL; topD[r * cw + (c + 1)] = rTD;
      botL[r * cw + (c + 1)] = rBL; botD[r * cw + (c + 1)] = rBD;
    }
  }
  for (let c = 0; c < cols; c++) {
    leftL[c * rh] = 0; leftD[c * rh] = 0;
    rightL[c * rh] = 0; rightD[c * rh] = 0;
    let cLL = 0, cLD = 0, cRL = 0, cRD = 0;
    for (let r = 0; r < rows; r++) {
      const u = r * cols + c;
      if (st.cell[u] !== OFF && onc[u] < 2) {
        const isLight = ((r + c) & 1) === 0;
        const u4 = u * 4;
        if (c > 0) {
          const x = ed[u4 + 3];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u4 + 3]] < 2) { if (isLight) cLL++; else cLD++; }
        }
        if (c + 1 < cols) {
          const x = ed[u4 + 1];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u4 + 1]] < 2) { if (isLight) cRL++; else cRD++; }
        }
      }
      leftL[c * rh + (r + 1)] = cLL; leftD[c * rh + (r + 1)] = cLD;
      rightL[c * rh + (r + 1)] = cRL; rightD[c * rh + (r + 1)] = cRD;
    }
  }

  const checkRect = (r1, r2, c1, c2) => {
    const needLight = prefNL[(r2 + 1) * cw + (c2 + 1)] - prefNL[r1 * cw + (c2 + 1)]
      - prefNL[(r2 + 1) * cw + c1] + prefNL[r1 * cw + c1];
    const needDark = prefND[(r2 + 1) * cw + (c2 + 1)] - prefND[r1 * cw + (c2 + 1)]
      - prefND[(r2 + 1) * cw + c1] + prefND[r1 * cw + c1];
    const kL = (topL[r1 * cw + c2 + 1] - topL[r1 * cw + c1])
      + (botL[r2 * cw + c2 + 1] - botL[r2 * cw + c1])
      + (leftL[c1 * rh + r2 + 1] - leftL[c1 * rh + r1])
      + (rightL[c2 * rh + r2 + 1] - rightL[c2 * rh + r1]);
    const kD = (topD[r1 * cw + c2 + 1] - topD[r1 * cw + c1])
      + (botD[r2 * cw + c2 + 1] - botD[r2 * cw + c1])
      + (leftD[c1 * rh + r2 + 1] - leftD[c1 * rh + r1])
      + (rightD[c2 * rh + r2 + 1] - rightD[c2 * rh + r1]);
    if (kL + kD === 0) return;
    const diff = needLight - needDark;
    if (diff !== kL && diff !== -kD) return;
    const lightExits = [], darkExits = [];
    for (let c = c1; c <= c2; c++) {
      if (r1 > 0) {
        const u = r1 * cols + c;
        if (st.cell[u] !== OFF && onc[u] < 2) {
          const x = ed[u * 4 + 0];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u * 4 + 0]] < 2) ((((r1 + c) & 1) === 0) ? lightExits : darkExits).push(x);
        }
      }
      if (r2 + 1 < rows) {
        const u = r2 * cols + c;
        if (st.cell[u] !== OFF && onc[u] < 2) {
          const x = ed[u * 4 + 2];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u * 4 + 2]] < 2) ((((r2 + c) & 1) === 0) ? lightExits : darkExits).push(x);
        }
      }
    }
    for (let r = r1; r <= r2; r++) {
      if (c1 > 0) {
        const u = r * cols + c1;
        if (st.cell[u] !== OFF && onc[u] < 2) {
          const x = ed[u * 4 + 3];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u * 4 + 3]] < 2) ((((r + c1) & 1) === 0) ? lightExits : darkExits).push(x);
        }
      }
      if (c2 + 1 < cols) {
        const u = r * cols + c2;
        if (st.cell[u] !== OFF && onc[u] < 2) {
          const x = ed[u * 4 + 1];
          if (x >= 0 && st.e[x] === E_UNKNOWN && onc[nb[u * 4 + 1]] < 2) ((((r + c2) & 1) === 0) ? lightExits : darkExits).push(x);
        }
      }
    }
    const sets = diff === kL
      ? [...lightExits.map((x) => ['e', x, E_ON]), ...darkExits.map((x) => ['e', x, E_OFF])]
      : [...darkExits.map((x) => ['e', x, E_ON]), ...lightExits.map((x) => ['e', x, E_OFF])];
    if (!sets.length) return;
    const area = [];
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) area.push(r * cols + c);
    pushUnique(sets, { mode: 'rect', rect: [r1, r2, c1, c2], area, needLight, needDark, diff });
  };

  for (let r1 = 0; r1 < rows; r1++) {
    for (let c1 = 0; c1 < cols; c1++) {
      for (let h = 1; h <= 4 && r1 + h <= rows; h++) {
        for (let w = 1; w <= 4 && c1 + w <= cols; w++) {
          if (h === 1 && w === 1) continue;
          checkRect(r1, r1 + h - 1, c1, c1 + w - 1);
        }
      }
    }
  }
  for (let r = 0; r < rows - 1; r++) checkRect(0, r, 0, cols - 1);
  for (let c = 0; c < cols - 1; c++) checkRect(0, rows - 1, 0, c);
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
    checkRect(0, r, 0, c);
    checkRect(0, r, c + 1, cols - 1);
    checkRect(r + 1, rows - 1, 0, c);
    checkRect(r + 1, rows - 1, c + 1, cols - 1);
  }

  out.sort((p, q) => p.info.area.length - q.info.area.length || p.sets.length - q.sets.length);
  return out;
}

function findChecker(smallOnly) {
  return (P, st, opts) => {
    if (!P.fullBoard) return [];
    const cache = opts && opts.stepCache;
    const all = cache ? (cache.checkers || (cache.checkers = computeAllChecker(P, st))) : computeAllChecker(P, st);
    return all.filter((f) => (f.info.area.length <= 6) === smallOnly);
  };
}

/**
 * Named Hard Masyu rule (`blackBothTurnsFail`):
 * Centered purely on a single black circle `b`: if extending 2 cells in direction `d` leaves BOTH
 * perpendicular 2-cell turn options (`(d+1)&3` and `(d+3)&3`) immediately breaking a local rule
 * (e.g. stranding a neighbor cell, breaking a circle, or closing the loop early), then `b` cannot
 * go in direction `d` and must extend 2 cells in the opposite direction `d^2`.
 */
function findBlackBothTurnsFail(P, st) {
  const { ed, ed2, nb, step2 } = P;
  const blacks = blacksOf(P, st);
  if (!blacks.length) return [];
  const out = [];

  const applyBlackLeg = (s, b, dir) => {
    const x1 = ed[b * 4 + dir], x2 = ed2[b * 4 + dir];
    const n1 = nb[b * 4 + dir], n2 = step2[b * 4 + dir];
    if (x1 < 0 || x2 < 0 || n1 < 0 || n2 < 0) return false;
    if (s.e[x1] === E_OFF || s.e[x2] === E_OFF || s.cell[n1] === OFF || s.cell[n2] === OFF) return false;
    s.e[x1] = E_ON; s.e[x2] = E_ON;
    s.cell[b] = LOOP; s.cell[n1] = LOOP; s.cell[n2] = LOOP;
    const opp = ed[b * 4 + (dir ^ 2)];
    if (opp >= 0) {
      if (s.e[opp] === E_ON) return false;
      s.e[opp] = E_OFF;
    }
    const p1 = ed[n1 * 4 + ((dir + 1) & 3)], p2 = ed[n1 * 4 + ((dir + 3) & 3)];
    if ((p1 >= 0 && s.e[p1] === E_ON) || (p2 >= 0 && s.e[p2] === E_ON)) return false;
    if (p1 >= 0 && s.e[p1] === E_UNKNOWN) s.e[p1] = E_OFF;
    if (p2 >= 0 && s.e[p2] === E_UNKNOWN) s.e[p2] = E_OFF;
    // Also mark any newly degree-2 endpoints' remaining unknown edges OFF
    for (const u of [b, n1, n2]) {
      if (onCount(P, s, u) > 2) return false;
      if (onCount(P, s, u) === 2) {
        const u4 = u * 4;
        for (let dd = 0; dd < 4; dd++) {
          const ex = ed[u4 + dd];
          if (ex >= 0 && s.e[ex] === E_UNKNOWN) s.e[ex] = E_OFF;
        }
      }
    }
    return true;
  };

  for (let bi = 0; bi < blacks.length; bi++) {
    const b = blacks[bi];
    for (let d = 0; d < 4; d++) {
      const x1 = ed[b * 4 + d], x2 = ed2[b * 4 + d];
      if (x1 < 0 || x2 < 0 || st.e[x1] !== E_UNKNOWN || st.e[x2] === E_OFF) continue;
      const opp1 = ed[b * 4 + (d ^ 2)], opp2 = ed2[b * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      const pDir1 = (d + 1) & 3, pDir2 = (d + 3) & 3;
      // Both perpendicular directions must currently be open (neither already forced)
      const pe1 = ed[b * 4 + pDir1], pe2 = ed[b * 4 + pDir2];
      if (pe1 < 0 || pe2 < 0 || st.e[pe1] !== E_UNKNOWN || st.e[pe2] !== E_UNKNOWN) continue;

      const sBase = cloneState(st);
      if (!applyBlackLeg(sBase, b, d) || easyContradiction(P, sBase)) continue;

      const testTurn = (pDir) => {
        const sT = cloneState(sBase);
        if (!applyBlackLeg(sT, b, pDir)) return { kind: 'blocked' };
        return easyContradiction(P, sT);
      };
      const c1 = testTurn(pDir1);
      if (!c1) continue;
      const c2 = testTurn(pDir2);
      if (!c2) continue;

      // Ensure at least one turn was NOT already broken without direction `d` (genuine interaction with `d`)
      const testSolo = (pDir) => {
        const sS = cloneState(st);
        if (!applyBlackLeg(sS, b, pDir)) return { kind: 'blocked' };
        return easyContradiction(P, sS);
      };
      if (testSolo(pDir1) || testSolo(pDir2)) continue;

      const sets = [['e', x1, E_OFF]];
      if (st.e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (st.e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      out.push({
        sets,
        info: {
          cell: b,
          blockedDir: d,
          dir: d ^ 2,
          legEdges: [x1, x2],
          pDir1,
          pDir2,
          broke1: c1,
          broke2: c2,
        },
      });
    }
  }
  return out;
}

function resetTrialState(dst, src) {
  dst.cell.set(src.cell);
  dst.e.set(src.e);
  dst.cycle = src.cycle;
  dst.hasGray = src.hasGray;
  if (dst.clue && src.clue) dst.clue.set(src.clue);
  dst.hasGrayShingoki = src.hasGrayShingoki;
  if (dst.shColor && src.shColor) dst.shColor.set(src.shColor);
  dst.hasGrayTurncoat = src.hasGrayTurncoat;
  if (dst.tcColor && src.tcColor) dst.tcColor.set(src.tcColor);
  if (dst.face && src.face) dst.face.set(src.face);
}

function findTryEdge(P, st, { upto }) {
  // Prefer edges touching LOOP cells or nonzero Slitherlink faces first, then fall back to remaining edges
  const primary = [];
  const rest = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a < 0) continue;
    if (st.cell[a] === LOOP || st.cell[b] === LOOP || isSlitherEdge(P, x)) primary.push(x);
    else rest.push(x);
  }
  const s2 = cloneState(st);
  ensureFaceState(P, s2);
  const seedPair = [0, 0];
  const seedOne = [0];
  let best = null;
  const tryList = (list) => {
    for (let li = 0; li < list.length; li++) {
      const x = list[li];
      seedPair[0] = P.edgeA[x];
      seedPair[1] = P.edgeB[x];
      for (let vi = 0; vi < 2; vi++) {
        const val = vi === 0 ? E_ON : E_OFF;
        resetTrialState(s2, st);
        s2.e[x] = val;
        const r = closure(P, s2, upto, best ? best.info.steps - 1 : Infinity, true, seedPair);
        if (r.contradiction) {
          const cand = {
            sets: [['e', x, val === E_ON ? E_OFF : E_ON]],
            info: { edge: x, hyp: val, steps: r.steps, trace: r.trace },
          };
          if (!best || r.steps < best.info.steps) best = cand;
          if (r.steps <= 2) return true;
        }
      }
    }
    return false;
  };
  if (tryList(primary)) return [best];
  if (!best && rest.length && tryList(rest)) return [best];
  if (st.hasGray) {
    for (const i of graysOf(P, st)) {
      seedOne[0] = i;
      for (const val of [WHITE, BLACK]) {
        resetTrialState(s2, st);
        s2.clue[i] = val;
        const r = closure(P, s2, upto, best ? best.info.steps - 1 : Infinity, true, seedOne);
        if (r.contradiction) {
          const cand = {
            sets: [['g', i, val === WHITE ? BLACK : WHITE]],
            info: { grayCell: i, hyp: val, steps: r.steps, trace: r.trace },
          };
          if (!best || r.steps < best.info.steps) best = cand;
          if (r.steps <= 2) return [best];
        }
      }
    }
  }
  if (st.hasGrayShingoki) {
    for (let k = 0; k < P.shGrays.length; k++) {
      const i = P.shGrays[k];
      if (st.shColor[i] !== GRAY) continue;
      seedOne[0] = i;
      for (const val of [WHITE, BLACK]) {
        resetTrialState(s2, st);
        s2.shColor[i] = val;
        const r = closure(P, s2, upto, best ? best.info.steps - 1 : Infinity, true, seedOne);
        if (r.contradiction) {
          const cand = {
            sets: [['sg', i, val === WHITE ? BLACK : WHITE]],
            info: { grayCell: i, hyp: val, steps: r.steps, trace: r.trace },
          };
          if (!best || r.steps < best.info.steps) best = cand;
          if (r.steps <= 2) return [best];
        }
      }
    }
  }
  if (st.hasGrayTurncoat) {
    for (let k = 0; k < P.tcGrays.length; k++) {
      const i = P.tcGrays[k];
      if (st.tcColor[i] !== GRAY) continue;
      seedOne[0] = i;
      for (const val of [WHITE, BLACK]) {
        resetTrialState(s2, st);
        s2.tcColor[i] = val;
        const r = closure(P, s2, upto, best ? best.info.steps - 1 : Infinity, true, seedOne);
        if (r.contradiction) {
          const cand = {
            sets: [['tcg', i, val === WHITE ? BLACK : WHITE]],
            info: { grayCell: i, hyp: val, steps: r.steps, trace: r.trace },
          };
          if (!best || r.steps < best.info.steps) best = cand;
          if (r.steps <= 2) return [best];
        }
      }
    }
  }
  // Keelin's face-trial fallback: only runs if all edge & gray trials failed (zero cost on 99.8% of puzzles).
  // Tests shading an unshaded canonical face Inside/Outside (preferring X-linked unshaded pairs first).
  if (!best && st.face && P.rows > 1 && P.cols > 1) {
    const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
    const xLinked = [], other = [];
    for (let f = 0; f < F; f++) {
      if (st.face[f] !== 0) continue;
      if (P.faceExterior && P.faceExterior[f]) continue;
      if (P.faceRep && P.faceRep[f] !== f) continue;
      const r = (f / fc) | 0, c = f % fc;
      const eU = P.faceEdges[f * 4 + 0], eR = P.faceEdges[f * 4 + 1], eD = P.faceEdges[f * 4 + 2], eL = P.faceEdges[f * 4 + 3];
      let hasX = false;
      if (r > 0 && eU >= 0 && st.e[eU] === E_OFF && st.face[f - fc] === 0) hasX = true;
      else if (c + 1 < fc && eR >= 0 && st.e[eR] === E_OFF && st.face[f + 1] === 0) hasX = true;
      else if (r + 1 < fr && eD >= 0 && st.e[eD] === E_OFF && st.face[f + fc] === 0) hasX = true;
      else if (c > 0 && eL >= 0 && st.e[eL] === E_OFF && st.face[f - 1] === 0) hasX = true;
      (hasX ? xLinked : other).push(f);
    }
    const order = [...xLinked, ...other];
    for (let oi = 0; oi < order.length; oi++) {
      const f = order[oi];
      for (const val of [FACE_IN, FACE_OUT]) {
        resetTrialState(s2, st);
        if (P.faceRep) {
          for (let pf = 0; pf < F; pf++) if (P.faceRep[pf] === f) s2.face[pf] = val;
        } else {
          s2.face[f] = val;
        }
        const r = closure(P, s2, upto, best ? best.info.steps - 1 : Infinity);
        if (r.contradiction) {
          const deduce = val === FACE_IN ? FACE_OUT : FACE_IN;
          const sets = [];
          if (P.faceRep) {
            for (let pf = 0; pf < F; pf++) if (P.faceRep[pf] === f && st.face[pf] === 0) sets.push(['f', pf, deduce]);
          } else {
            sets.push(['f', f, deduce]);
          }
          const cand = { sets, info: { face: f, hyp: val, steps: r.steps, trace: r.trace } };
          if (!best || r.steps < best.info.steps) best = cand;
          if (r.steps <= 2) return [best];
        }
      }
    }
  }
  return best ? [best] : [];
}

// ------------------------------------------------------------ rule table

const extraFaceClue = (P, st, f) => Math.max(0, (f.info.hops || 1) - 3) * 2;
const extraParity = (P, st, f) => Math.max(0, (f.info.ends ? f.info.ends.length : 0) - 3) * 2;
const extraTrial = (P, st, f) => (f.info.steps || 0) * 2;

function imagineFind(P, st) {
  const f = bestImagine(P, st);
  return f ? [imagineFiring(f, P, st)] : [];
}

function imagineFiring(f, P = null, st = null) {
  const isGray = f.grayCell !== undefined && f.grayCell >= 0;
  const isShGray = isGray && P && P.hasGrayShingoki && P.shGrayAt[f.grayCell] >= 0;
  const isTcGray = isGray && !isShGray && P && P.hasGrayTurncoat && P.tcGrayAt[f.grayCell] >= 0;
  const sets = isGray ? [[isTcGray ? 'tcg' : isShGray ? 'sg' : 'g', f.grayCell, f.deduce]] : [['e', f.edge, f.deduce]];
  // When refuting an atomic symmetric hypothesis (whiteStraight or midSymExtend), also emit the symmetric partner X
  // so both sides of the white circle / Mid-loop dot receive clean symmetric ghost X's.
  if (!isGray && P && st && f.hyp === E_ON && f.deduce === E_OFF && f.steps && f.steps.length) {
    const s0 = f.steps[0];
    if (isFoldedAtomicStep0(P, f.edge, s0, -1)) {
      if (s0.rule === 'whiteStraight' && s0.info) {
        const wc = s0.info.cell;
        const dirs = s0.info.axis === 'v' ? [0, 2] : [1, 3];
        for (const d of dirs) {
          const ex = P.ed[wc * 4 + d];
          if (ex >= 0 && ex !== f.edge && st.e[ex] === E_UNKNOWN) sets.push(['e', ex, E_OFF]);
        }
      } else if (s0.rule === 'midVertexAxis' && s0.info) {
        const mc = s0.info.cell;
        const dirs = s0.info.axis === 0 ? [0, 2] : [1, 3];
        if (P.ed[mc * 4 + dirs[0]] === f.edge || P.ed[mc * 4 + dirs[1]] === f.edge) {
          for (const d of dirs) {
            const ex = P.ed[mc * 4 + d];
            if (ex >= 0 && ex !== f.edge && st.e[ex] === E_UNKNOWN) sets.push(['e', ex, E_OFF]);
          }
        }
      } else if (s0.rule === 'midSymExtend' && s0.sets && s0.sets.length === 1 && s0.sets[0][0] === 'e' && s0.sets[0][2] === E_ON) {
        const partner = s0.sets[0][1];
        if (partner >= 0 && partner !== f.edge && st.e[partner] === E_UNKNOWN) sets.push(['e', partner, E_OFF]);
      }
    }
  }
  return {
    sets,
    info: {
      edge: f.edge,
      ...(isGray ? { grayCell: f.grayCell } : {}),
      hyp: f.hyp,
      deduce: f.deduce,
      cost: f.cost,
      maxDist: f.maxDist,
      pureThread: f.pureThread,
      area: f.area,
      steps: f.steps,
      broke: f.broke,
      forbid: f.forbid,
      ...(f.allowMedium ? { allowMedium: true } : {}),
    },
  };
}

function imagineStep(f, P = null, st = null) {
  return { rule: f.rule, tier: f.tier, weight: f.cost, firings: [imagineFiring(f, P, st)] };
}

function defRule(r) {
  // Expose both `id`/`name`, `weight`/`cost`, and `find`/`apply` for clean interoperability
  return {
    ...r,
    name: r.id,
    cost: r.weight,
    apply: r.find,
  };
}

const variantRulesFor = (tier) => VARIANTS_CANONICAL.flatMap((v) => (
  v.rules.filter((r) => r.tier === tier).map((r) => defRule({ ...r, [v.ruleFlag]: true, variant: v }))
));

export const RULES = [
  // Bookkeeping (cost 1, applied silently before each step, charged once per step where they fire)
  defRule({ id: 'edgesOffCellOff', tier: 'Beginner', weight: 1, free: true, find: findEdgesOffCellOff, label: 'a segment touching an off-loop cell is off' }),
  defRule({ id: 'edgeEnds', tier: 'Beginner', weight: 1, free: true, find: findEdgeEnds, label: 'a segment puts both of its cells on the loop' }),
  defRule({ id: 'fullCell', tier: 'Beginner', weight: 1, free: true, find: findFullCell, label: 'a cell with two segments takes no more' }),
  defRule({ id: 'isolatedCellOff', tier: 'Beginner', weight: 1, free: true, find: findIsolatedCellOff, label: 'a cell with all its edges off is not on the loop' }),
  defRule({ id: 'closedLoopRestOff', tier: 'Beginner', weight: 1, free: true, find: findClosedLoopRestOff, label: 'once the single loop is closed, all remaining cells are off the loop' }),
  defRule({ id: 'grayFromShape', tier: 'Beginner', weight: 1, free: true, find: findGrayFromShape, label: 'a gray circle with two drawn segments resolves to white (straight) or black (turn)' }),
  defRule({ id: 'faceSameOff', tier: 'Beginner', weight: 1, free: true, active: (P) => P.hasCorral, find: findFaceSameOff, label: 'on Corral boards, an edge separating two adjacent squares already shaded on the same side (or an Outside square and the board border) cannot be on the loop' }),

  // Beginner (single-segment / direct rule violations + iconic three-whites + variant basics)
  ...variantRulesFor('Beginner'),
  defRule({ id: 'faceBorder', tier: 'Beginner', weight: 2, find: findFaceBorder, label: 'an edge separating two adjacent squares already shaded on opposite sides (or an Inside square and the board border) must be drawn' }),
  defRule({ id: 'grayMustBeBlack', tier: 'Beginner', weight: 2, grayOnly: true, find: findGrayMustBeBlack, label: 'a gray circle that cannot go straight along either axis must be black' }),
  defRule({ id: 'whiteStraight', tier: 'Beginner', weight: 2, circleOnly: true, find: findWhiteStraight, label: 'a white circle blocked on one axis goes straight along the other' }),
  defRule({ id: 'blackExtend', tier: 'Beginner', weight: 2, circleOnly: true, find: findBlackExtend, label: 'a black circle continues straight two cells from an existing segment and turns away from the opposite side' }),
  defRule({ id: 'blackWall', tier: 'Beginner', weight: 2, circleOnly: true, find: findBlackWall, label: 'a black circle blocked within two cells of a wall or cross must extend two cells the opposite way' }),
  defRule({ id: 'grayMustBeWhite', tier: 'Beginner', weight: 3, grayOnly: true, find: findGrayMustBeWhite, label: 'a gray circle that cannot extend two straight segments along both axes must be white' }),
  defRule({ id: 'blackAdjacent', tier: 'Beginner', weight: 3, circleOnly: true, find: findBlackAdjacent, label: 'two touching black circles cannot connect, so each extends two cells away from the other' }),
  defRule({ id: 'whiteMustTurn', tier: 'Beginner', weight: 3, circleOnly: true, find: findWhiteMustTurn, label: 'a white circle that goes straight at one end must turn at the other' }),
  defRule({ id: 'deadEnd', tier: 'Beginner', weight: 4, find: findDeadEnd, label: 'an empty cell with fewer than two exits left cannot be on the loop' }),
  defRule({ id: 'forcedExits', tier: 'Beginner', weight: 4, find: findForcedExits, label: 'a loop cell with only two exits left must use both' }),
  defRule({ id: 'blackPerp', tier: 'Beginner', weight: 5, circleOnly: true, find: findBlackPerp, label: 'a black circle cannot enter a neighbor that already has a perpendicular segment' }),
  defRule({ id: 'noEarlyClose', tier: 'Beginner', weight: 6, find: findNoEarlyClose, label: 'a segment joining the two ends of one path would close the loop early' }),
  defRule({ id: 'threeWhites', tier: 'Beginner', weight: 7, circleOnly: true, find: findThreeWhites, label: 'three white circles in a row must all cross perpendicular to the row' }),

  // Medium (local multi-segment inferences and Auto-Shade border parity — zero lookahead)
  ...variantRulesFor('Medium'),
  ...hybridRulesFor('Medium', defRule),
  defRule({ id: 'whiteBothStraight', tier: 'Medium', weight: 10, circleOnly: true, find: findWhiteBothStraight, label: 'a white circle cannot use an axis where both neighbors already continue straight' }),
  defRule({ id: 'closingCell', tier: 'Medium', weight: 11, find: findClosingCell, label: 'an empty cell whose only two exits meet one path cannot be on the loop' }),
  defRule({ id: 'samePathExits', tier: 'Medium', weight: 11, find: findSamePathExits, label: 'a loop cell with three exits where two meet one path must use the third' }),
  defRule({ id: 'twoWhitesStraight', tier: 'Medium', weight: 12, circleOnly: true, find: findTwoWhitesStraight, label: 'two touching white circles with a straight segment entering one cannot connect, so both cross perpendicular' }),
  defRule({ id: 'grayWhiteNoTurn', tier: 'Medium', weight: 12, grayOnly: true, find: findGrayWhiteNoTurn, label: 'a gray circle that cannot make a valid white-circle turn on either axis must be black' }),
  defRule({ id: 'grayCommonEdge', tier: 'Medium', weight: 13, grayOnly: true, find: findGrayCommonEdge, label: 'an edge around a gray circle that is forced whether the circle turns out white or black is forced immediately' }),
  defRule({ id: 'blackSandwich', tier: 'Medium', weight: 13, circleOnly: true, find: findBlackSandwich, label: 'the dot between two black circles two cells apart cannot turn, so blocking one sideways exit crosses out the other' }),
  defRule({ id: 'whiteNoTurnAxis', tier: 'Medium', weight: 14, circleOnly: true, find: findWhiteNoTurnAxis, label: 'a white circle cannot use an axis whose two neighbors are both unable to turn' }),
  defRule({ id: 'blackNoEarlyClose', tier: 'Medium', weight: 14, circleOnly: true, find: findBlackNoEarlyClose, label: 'a black circle cannot extend two cells into the other end of its own path and close the loop early' }),
  defRule({ id: 'midNoEarlyClose', tier: 'Medium', weight: 14, active: (P) => P.hasMidloop, find: findMidNoEarlyClose, label: 'a Mid-loop dot cannot extend symmetrically one step further on both sides if that would close a mini-loop' }),
  defRule({ id: 'blackTwoDiagWhites', tier: 'Medium', weight: 15, circleOnly: true, find: findBlackTwoDiagWhites, label: 'a black circle flanked by two diagonally adjacent white circles cannot extend between them' }),
  defRule({ id: 'blackDiagWhite', tier: 'Medium', weight: 16, circleOnly: true, find: findBlackDiagWhite, label: 'a black circle cannot take both legs flanking a diagonal white circle, forcing its remaining leg, banning an opposite corner turn, or extending past opposite diagonal whites' }),
  defRule({ id: 'blackWhiteNoTurn', tier: 'Medium', weight: 16, circleOnly: true, find: findBlackWhiteNoTurn, label: 'a black circle cannot extend into a white circle two cells away whose far side cannot turn' }),
  defRule({ id: 'blackMustVisitReach', tier: 'Medium', weight: 13, hybridOnly: true, circleOnly: true, find: findBlackMustVisitReach, label: 'a must-visit dot next to a black circle with a blocked side must draw the straight segment away from the black circle, or the dot would be stranded' }),
  defRule({ id: 'shadePocket', tier: 'Medium', weight: 15, find: findShadePocket, label: 'an unshaded pocket completely enclosed by Inside squares (must be Inside) or sealed off from the loop’s interior by Outside squares and the board edge (must be Outside)' }),
  defRule({ id: 'faceShade', tier: 'Medium', weight: 13, find: findFaceShade, label: 'basic inside/outside shading (crossing lines and X marks from the border) puts known colors on both sides of an edge' }),
  defRule({ id: 'checkerPocket', tier: 'Medium', weight: 18, fullBoardOnly: true, find: findChecker(true), label: 'checkerboard light/dark dot counts in a small full-board pocket force its exit segments' }),

  // Hard (1-step local lookahead, advanced clue-parity shading, global topology, and short single-thread lookahead)
  defRule({ id: 'boxStrand', tier: 'Hard', weight: 26, find: findBoxStrand, label: 'closing two active corners of a 2×2 square cannot seal off both escapes of an open end on the opposite side' }),
  defRule({ id: 'whiteCornerPinch', tier: 'Hard', weight: 26, circleOnly: true, find: findWhiteCornerPinch, label: 'a two-exit corner diagonally next to a white circle cannot pinch both of its already-active neighbors' }),
  defRule({ id: 'whiteDeadEndPinch', tier: 'Hard', weight: 27, circleOnly: true, find: findWhiteDeadEndPinch, label: 'a segment completing two sides of a 2×2 square beside a white circle cannot pinch both of its axes' }),
  defRule({ id: 'grayNoEarlyClose', tier: 'Hard', weight: 27, grayOnly: true, find: findGrayNoEarlyClose, label: 'a gray circle at one end of an open path cannot turn 90° toward the other end if its forced two-cell black leg would close the loop early' }),
  defRule({ id: 'clueShade', tier: 'Hard', weight: 24, active: (P) => P.clueCells.length > 0 || P.hasSlither || VARIANTS_CANONICAL.some((v) => v.vertexParity && v.active(P)), find: findClueShade, label: 'direct 1-hop inside/outside shading from a straight-through diagonal (white circle, Mid-loop dot, white Shingoki, straight Detour, restricted gray circle/diamond), a 3-to-1 turning corner with 3 known squares, or a Slitherlink count/2-of-4 square' }),
  defRule({ id: 'corridorNoEarlyClose', tier: 'Hard', weight: 30, find: findCorridorNoEarlyClose, label: 'a forced multi-cell corridor joining the two ends of one path (or forming an isolated closed ring) would close the loop early' }),
  defRule({ id: 'graySameDiag', tier: 'Hard', weight: 31, active: (P, st) => Boolean(st ? (st.hasGray || st.hasGrayShingoki) : ((P.grays && P.grays.length > 0) || P.hasGrayShingoki)), find: findGraySameDiag, label: 'a gray circle or Shingoki diamond flanked by two same-side diagonal squares cannot pass straight through and must turn (black/dark)' }),
  ...variantRulesFor('Hard'),
  defRule({ id: 'faceSlither', tier: 'Hard', weight: 30, slitherOnly: true, find: (P, st, o) => findFaceSlither(P, st, { ...o, maxClueCount: 2 }), extra: extraFaceClue, label: 'inside/outside shading around 1–2 numbered Slitherlink squares (and circles on hybrids) — a 2 always has two Inside and two Outside neighbors, a 1 has three matching its own color and one opposite, and a 3 has three opposite and one matching — shades a square Inside or Outside, or forces an edge' }),
  defRule({ id: 'blockFaceParity', tier: 'Hard', weight: 32, active: (P) => P.hasBlockSlither, blockSlitherOnly: true, find: (P, st, o) => findFaceBlockSlither(P, st, { ...o, maxClueCount: 2 }), extra: extraFaceClue, label: 'even-perimeter Inside/Outside parity across 1–2 Block Slitherlink clues (every block has an even perimeter, so its Inside-border count always matches its number’s parity) — shades a square Inside or Outside, or forces an edge' }),
  defRule({ id: 'shadePocketWall', tier: 'Hard', weight: 33, find: findShadePocketWall, label: 'an unshaded pocket sealed off by drawn loop segments and shaded squares cannot reach the outside border (must be Inside) or the loop’s interior (must be Outside)' }),
  defRule({ id: 'shadeConnect', tier: 'Hard', weight: 34, find: findShadeConnect, label: 'an Inside/Outside shading bottleneck square or doorway cannot trap an Outside pocket away from the border or split Inside regions apart' }),
  defRule({ id: 'blackStraightShade', tier: 'Hard', weight: 36, circleOnly: true, find: findBlackStraightShade, label: 'a loop cannot pass straight through a vertex flanked by two same-side diagonal squares, blocking a black circle from extending through it' }),
  defRule({ id: 'checkerParity', tier: 'Hard', weight: 36, fullBoardOnly: true, find: findChecker(false), label: 'checkerboard light/dark dot counts in a full-board region force its exit segments' }),
  defRule({ id: 'faceClue', tier: 'Hard', weight: 38, find: (P, st, o) => ((P.hasSlither || P.hasBlockSlither) && (!P.clueCells.length || (o && o.stepCache && o.stepCache.faceSlitherEmpty)) ? [] : findFaceClue(P, st, { ...o, maxClueCount: 2 })), extra: extraFaceClue, label: 'advanced inside/outside shading across 1–2 clues (white-circle or Mid-loop diagonals, black 3-to-1 corners, or relative coloring) shades a square Inside or Outside, or forces an edge' }),
  defRule({ id: 'blackBothTurnsFail', tier: 'Hard', weight: 42, circleOnly: true, find: findBlackBothTurnsFail, label: 'imagining a black circle extending one way leaves both perpendicular turns immediately breaking a rule, forcing it the opposite way' }),
  defRule({ id: 'twoEndsJoin', tier: 'Hard', weight: 44, find: findTwoEndsJoin, label: 'a sealed area with just two open ends must connect them, so their far ends cannot join early' }),
  defRule({ id: 'chokepoint', tier: 'Hard', weight: 48, costly: true, find: findChokepoint(true), label: 'blocking this segment would cut off a small area or leave a single chokepoint cell' }),
  defRule({ id: 'shadeConnectLinked', tier: 'Hard', weight: 50, find: findShadeConnectLinked, label: 'a group of unshaded squares joined by ✕ marks shares one shade and acts as a single Inside/Outside bottleneck' }),
  defRule({ id: 'shadeConnectClue', tier: 'Hard', weight: 51, find: findShadeConnectClue, label: 'advanced or relative Inside/Outside shading reveals a bottleneck square, doorway, or enclosed relative group — if one side of an unanchored group is cut off from the border or interior, the whole group anchors to Inside and Outside' }),
  defRule({ id: 'parityPocket', tier: 'Hard', weight: 52, costly: true, find: findParity(true), label: 'the other choice would seal off a small pocket with an odd number of open ends' }),
  defRule({ id: 'straightFaceCut', tier: 'Hard', weight: 54, active: (P) => P.clueCells.length > 0 || P.hasMidloop || P.hasShingoki, find: findStraightFaceCut, label: 'a straight-through clue (white circle, Mid-loop vertex dot, or white Shingoki diamond) cannot run along an axis whose fence would split Inside shading or trap Outside shading away from the board border' }),
  defRule({ id: 'chokepointArea', tier: 'Hard', weight: 64, costly: true, find: findChokepoint(false), label: 'blocking this segment would cut off a large area or leave a single chokepoint cell' }),
  defRule({ id: 'parityForces', tier: 'Hard', weight: 68, costly: true, find: findParity(false), extra: extraParity, label: 'the other choice would seal off an area with an odd number of open ends' }),
  defRule({ id: 'symmetry', tier: 'Hard', weight: 70, usesUniqueness: true, find: findSymmetry, label: 'a puzzle with exact symmetry and a unique solution must have a symmetric loop' }),

  // Expert (named sound Expert deductions before lookahead chains, then full trial-and-error)
  ...variantRulesFor('Expert'),
  defRule({ id: 'faceSlitherChain', tier: 'Expert', weight: 83, active: (P) => P.hasSlither || P.hasBlockSlither, find: findFaceSlitherChain, extra: extraFaceClue, label: 'a multi-clue Inside/Outside parity chain across 3+ Slitherlink or Block Slitherlink clues shades a square Inside or Outside, or forces an edge' }),
  defRule({ id: 'faceClueChain', tier: 'Expert', weight: 83, find: (P, st, o) => ((P.hasSlither || P.hasBlockSlither) && (!P.clueCells.length || (o && o.stepCache && o.stepCache.faceSlitherEmpty)) ? [] : findFaceClueChain(P, st, o)), extra: extraFaceClue, label: 'a multi-clue Inside/Outside parity chain across 3+ clues shades a square Inside or Outside, or forces an edge' }),
  defRule({ id: 'tryEdge', tier: 'Expert', weight: 120, lookahead: true, find: findTryEdge, extra: extraTrial, label: 'trying a segment one way leads to a contradiction' }),

  // Unified imagine rules (priced dynamically by cognitive load and slotted into HUMAN_ORDER by cost)
  defRule({ id: 'imagineLocal', tier: 'Hard', weight: LOCAL_MAX, virtual: true, costly: true, find: imagineFind, label: 'imagine a segment on or off at a clue or open end: one local step immediately breaks a rule' }),
  defRule({ id: 'imagineTrace', tier: 'Hard', weight: 74, virtual: true, costly: true, find: imagineFind, label: 'imagine a segment on or off and trace one single thread 2–3 steps ahead until something breaks' }),
  defRule({ id: 'imagineChain', tier: 'Expert', weight: 90, virtual: true, costly: true, find: imagineFind, label: 'imagine a segment on or off and follow a long, multi-front, or area-parity chain until something breaks' }),
];

export const HUMAN_ORDER = RULES
  .map((r, i) => [r, i])
  .filter(([r]) => !r.free && !r.virtual)
  .sort((a, b) => a[0].weight - b[0].weight || a[1] - b[1])
  .map(([r]) => r);

export const FIRST_LOOKAHEAD = RULES.findIndex((r) => r.lookahead);
const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));
const RULE_IDX_BY_ID = new Map(RULES.map((r, i) => [r.id, i]));
const tierOfRule = (id) => (id === 'unsolved' ? 'Expert' : (RULE_BY_ID.get(id)?.tier ?? 'Expert'));
export const ruleLabel = (id) => (id === 'unsolved' ? 'none of the current rules finishes it' : (RULE_BY_ID.get(id)?.label ?? id));

// ------------------------------------------------------------ closure / stepping / rating

const IMAGINE_AFTER = 58; // All Beginner, Medium, and direct named Hard rules (<= 58) run before searching imagined chains (min cost 60)

const isHybridBoard = (P) => {
  if (P._isHybrid !== undefined) return P._isHybrid;
  let n = (P.clueCells.length > 0 ? 1 : 0) + (P.fullBoard ? 1 : 0);
  for (let i = 0; i < VARIANTS_CANONICAL.length; i++) if (VARIANTS_CANONICAL[i].active(P)) n++;
  return (P._isHybrid = n >= 2);
};

const ruleAppliesStatic = (rule, P) => (
  (!rule.variant || rule.variant.active(P))
  && (!rule.active || rule.active.length > 1 || rule.active(P))
  && (!rule.slitherOnly || P.hasSlither)
  && (!rule.circleOnly || P.clueCells.length > 0)
  && (!rule.fullBoardOnly || P.fullBoard)
  && (!rule.hybridOnly || isHybridBoard(P))
);

const humanOrderFor = (P) => {
  if (P._humanOrder) return P._humanOrder;
  return (P._humanOrder = HUMAN_ORDER.filter((r) => ruleAppliesStatic(r, P)));
};

export const ruleApplies = (rule, P, st) => (
  (!rule.variant || rule.variant.active(P))
  && (!rule.active || rule.active(P, st))
  && (!rule.slitherOnly || P.hasSlither)
  && (!rule.circleOnly || P.clueCells.length > 0)
  && (!rule.grayOnly || st.hasGray)
  && (!rule.fullBoardOnly || P.fullBoard)
  && (!rule.hybridOnly || isHybridBoard(P))
);

/** Lazily initialize first-class `st.face` array for rating/closure/hints (kept null in exact DFS solve()). */
function ensureFaceState(P, st) {
  if (!st.face) {
    const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
    if (F > 0) st.face = new Uint8Array(F);
  }
}

function closureRulesFor(P) {
  if (P._closureRules) return P._closureRules;
  const list = [];
  for (let r = 0; r < FIRST_LOOKAHEAD; r++) {
    const rule = RULES[r];
    if (rule.free || rule.usesUniqueness || rule.costly) continue;
    if (!ruleAppliesStatic(rule, P)) continue;
    list.push([r, rule]);
  }
  return (P._closureRules = list);
}

/** Apply all non-costly rules below `upto` until fixed point, contradiction, or `maxSteps`. Mutates `st`. */
export function closure(P, st, upto = FIRST_LOOKAHEAD, maxSteps = Infinity, checkContra = true, seedCells = null) {
  ensureFaceState(P, st);
  const allowed = Array.isArray(upto) ? new Set(upto) : null;
  const limit = allowed ? RULES.length : upto;
  const hasGrayToggle = Boolean(st.hasGray || st.hasGrayShingoki || st.hasGrayTurncoat);
  let activeRules;
  if (!allowed && limit === FIRST_LOOKAHEAD) {
    activeRules = closureRulesFor(P);
  } else {
    activeRules = [];
    for (let r = 0; r < limit; r++) {
      const rule = RULES[r];
      if (rule.free || rule.usesUniqueness) continue;
      if (allowed && !allowed.has(rule.id)) continue;
      if (!allowed && rule.costly) continue;
      if (!ruleApplies(rule, P, st)) continue;
      activeRules.push([r, rule]);
    }
  }
  let steps = 0;
  const trace = [];
  const dirtyBuf = [];
  let dirtyCells = seedCells;
  for (let guard = 0; guard < 5000; guard++) {
    // Drain free bookkeeping rules first (they don't affect `steps` or `trace`, avoiding redundant contradiction scans)
    const stepCache = {};
    runFreeBookkeeping(P, st, null, limit, dirtyCells, stepCache);
    if (checkContra && contradiction(P, st)) return { contradiction: true, steps, trace };
    if (steps >= maxSteps) return { contradiction: false, steps, trace };
    let fired = false;
    for (let ai = 0; ai < activeRules.length; ai++) {
      const [r, rule] = activeRules[ai];
      if ((rule.grayOnly && !st.hasGray) || (rule.active && rule.active.length > 1 && !ruleApplies(rule, P, st))) continue;
      if (hasGrayToggle && (rule.grayOnly || rule.grayShingokiOnly || rule.grayTurncoatOnly) && !ruleApplies(rule, P, st)) continue;
      const fs = rule.find(P, st, { upto: r, fast: true, stepCache });
      if (!fs.length) continue;
      dirtyBuf.length = 0;
      let anyFace = false;
      for (let fi = 0; fi < fs.length; fi++) {
        const f = fs[fi];
        if (!applySets(st, f.sets)) return { contradiction: true, steps, trace };
        if (trace.length < 16) trace.push({ rule: rule.id, sets: f.sets, info: f.info });
        for (let si = 0; si < f.sets.length; si++) {
          const s = f.sets[si];
          const kind = s[0], idx = s[1];
          if (kind === 'e') dirtyBuf.push(P.edgeA[idx], P.edgeB[idx]);
          else if (kind === 'c' || kind === 'g' || kind === 'sg' || kind === 'tcg') dirtyBuf.push(idx);
          else if (kind === 'f') anyFace = true;
        }
      }
      dirtyCells = anyFace ? null : dirtyBuf;
      steps++;
      fired = true;
      break;
    }
    if (!fired) return { contradiction: false, steps, trace };
  }
  return { contradiction: false, steps, trace };
}

const NUM_FREE = 7;

/** Drain all free bookkeeping rules in-place into `st`, returning false on conflict. */
function runFreeBookkeeping(P, st, bookkeeping = null, limit = NUM_FREE, seedCells = null, stepCache = null) {
  const { N, numEdges, ed, nb, edgeA, edgeB } = P;
  const { cell, e } = st;
  const maxFree = Math.min(limit, NUM_FREE);

  // Fast fused single-pass + dirty-cell worklist for the standard full-bookkeeping case (limit >= NUM_FREE)
  if (maxFree === NUM_FREE) {
    ensureBkScratch(N);
    const q = scratchBkQ;
    const inQ = scratchBkInQ;
    const qMask = scratchBkMask;
    const clue = st.clue || P.clue;
    const hasGray = Boolean(st.hasGray);
    const hasGraySh = Boolean(st.hasGrayShingoki && st.shColor);
    const shColor = st.shColor;
    let qHead = 0, qTail = 0;
    let totalOnTwice = 0;
    let maybeSolved = true;

    const wake = (j) => {
      if (!inQ[j]) { inQ[j] = 1; q[qTail] = j; qTail = (qTail + 1) & qMask; }
    };

    const processCell = (i, trackSolve) => {
      const b = i * 4;
      const x0 = ed[b], x1 = ed[b + 1], x2 = ed[b + 2], x3 = ed[b + 3];
      const v0 = x0 >= 0 ? e[x0] : E_OFF;
      const v1 = x1 >= 0 ? e[x1] : E_OFF;
      const v2 = x2 >= 0 ? e[x2] : E_OFF;
      const v3 = x3 >= 0 ? e[x3] : E_OFF;
      let on = 0, unk = 0;
      if (v0 === E_ON) on++; else if (v0 === E_UNKNOWN) unk++;
      if (v1 === E_ON) on++; else if (v1 === E_UNKNOWN) unk++;
      if (v2 === E_ON) on++; else if (v2 === E_UNKNOWN) unk++;
      if (v3 === E_ON) on++; else if (v3 === E_UNKNOWN) unk++;

      if (trackSolve) {
        totalOnTwice += on;
        if (maybeSolved && ((on === 1 || on > 2) || (clue[i] !== 0 && on !== 2))) maybeSolved = false;
      }

      const s = cell[i];
      if (s === OFF) {
        if (unk > 0) {
          if (v0 === E_UNKNOWN) { e[x0] = E_OFF; wake(nb[b]); }
          if (v1 === E_UNKNOWN) { e[x1] = E_OFF; wake(nb[b + 1]); }
          if (v2 === E_UNKNOWN) { e[x2] = E_OFF; wake(nb[b + 2]); }
          if (v3 === E_UNKNOWN) { e[x3] = E_OFF; wake(nb[b + 3]); }
          if (bookkeeping) bookkeeping.edgesOffCellOff = true;
        }
        return;
      }
      if (s === UNKNOWN) {
        if (on > 0) {
          cell[i] = LOOP;
          if (bookkeeping) bookkeeping.edgeEnds = true;
        } else if (unk === 0) {
          cell[i] = OFF;
          if (bookkeeping) bookkeeping.isolatedCellOff = true;
          return;
        }
      }
      if (on === 2) {
        if (unk > 0) {
          if (v0 === E_UNKNOWN) { e[x0] = E_OFF; wake(nb[b]); }
          if (v1 === E_UNKNOWN) { e[x1] = E_OFF; wake(nb[b + 1]); }
          if (v2 === E_UNKNOWN) { e[x2] = E_OFF; wake(nb[b + 2]); }
          if (v3 === E_UNKNOWN) { e[x3] = E_OFF; wake(nb[b + 3]); }
          if (bookkeeping) bookkeeping.fullCell = true;
        }
        if (hasGray && clue[i] === GRAY) {
          const straight = (v0 === E_ON && v2 === E_ON) || (v1 === E_ON && v3 === E_ON);
          clue[i] = straight ? WHITE : BLACK;
          if (bookkeeping) bookkeeping.grayFromShape = true;
        }
        if (hasGraySh && shColor[i] === GRAY) {
          const straight = (v0 === E_ON && v2 === E_ON) || (v1 === E_ON && v3 === E_ON);
          shColor[i] = straight ? WHITE : BLACK;
          if (bookkeeping) bookkeeping.grayFromShape = true;
        }
      }
    };

    const drainQ = () => {
      while (qHead !== qTail) {
        const i = q[qHead];
        qHead = (qHead + 1) & qMask;
        inQ[i] = 0;
        processCell(i, false);
      }
    };

    if (seedCells !== null) {
      for (let k = 0; k < seedCells.length; k++) {
        const c = seedCells[k];
        if (c >= 0) wake(c);
      }
      maybeSolved = false;
    } else {
      for (let i = 0; i < N; i++) processCell(i, true);
    }
    drainQ();

    // Corral-only free same-side shaded edge bookkeeping (`faceSameOff`) + Auto-Shade sync.
    // On Corral boards, propagate Auto-Shade into `st.face` to fixed point so shading-first
    // Corral rules and `faceBorder` see the exact green/peach board the player sees (and reuse
    // `st.face` via `stepCache.autoFaceSynced` without rebuilding the parity DSU).
    // Non-Corral genres keep same-side shading explicit at `faceShade` (w=13) so hints never
    // rely on phantom un-drawn ✕'s when Auto-X is off.
    if (P.hasCorral && st.face && P.rows >= 2 && P.cols >= 2) {
      const dual = getDualEdges(P);
      const { ex, fa, fb, EXT, n: nDual } = dual;
      const face = st.face;
      const syncOpts = stepCache ? { stepCache } : null;
      for (let pass = 0; pass < 64; pass++) {
        if (stepCache) {
          stepCache.autoFaceSynced = false;
          stepCache._autoFaceView = null;
        }
        syncAutoFace(P, st, syncOpts);
        let faceEdgeOff = false;
        for (let i = 0; i < nDual; i++) {
          const x = ex[i];
          if (e[x] !== E_UNKNOWN) continue;
          const u = fa[i], v = fb[i];
          if (u === EXT && v === EXT) continue;
          const cA = u === EXT ? FACE_OUT : face[u];
          const cB = v === EXT ? FACE_OUT : face[v];
          if (cA !== 0 && cA === cB) {
            e[x] = E_OFF;
            wake(edgeA[x]);
            wake(edgeB[x]);
            faceEdgeOff = true;
          }
        }
        if (faceEdgeOff) {
          if (bookkeeping) bookkeeping.faceSameOff = true;
          if (stepCache) {
            stepCache.autoFaceSynced = false;
            stepCache._autoFaceView = null;
          }
          drainQ();
        } else {
          break;
        }
      }
    }

    if (maybeSolved && totalOnTwice >= 8 && isSolved(P, e)) {
      let ch = false;
      for (let i = 0; i < N; i++) if (cell[i] === UNKNOWN) { cell[i] = OFF; ch = true; }
      for (let x = 0; x < numEdges; x++) if (edgeA[x] >= 0 && e[x] === E_UNKNOWN) { e[x] = E_OFF; ch = true; }
      if (ch && bookkeeping) bookkeeping.closedLoopRestOff = true;
    }
    return;
  }

  for (;;) {
    let any = false;
    for (let r = 0; r < maxFree; r++) {
      const rule = RULES[r];
      if (!ruleApplies(rule, P, st)) continue;
      const fs = rule.find(P, st);
      if (!fs.length) continue;
      for (const f of fs) applySets(st, f.sets);
      if (bookkeeping) bookkeeping[rule.id] = true;
      any = true;
    }
    if (!any) break;
  }
}

/**
 * Find the cheapest applicable rule in `st`, returning { rule, tier, weight, firings } or null.
 * Applies silent bookkeeping to `st` first (recording any active bookkeeping rules in `bookkeeping`).
 */
export function nextSteps(P, st, bookkeeping = null, without = null, maxWeight = Infinity, seedCells = null) {
  const stepCache = {};
  runFreeBookkeeping(P, st, bookkeeping, NUM_FREE, seedCells, stepCache);
  const noImagine = !!without
    && without.includes('imagineLocal') && without.includes('imagineTrace') && without.includes('imagineChain');
  const imagineAllowed = (f) => !!f && !(without && without.includes(f.rule));
  let found;
  let foundCap = 0;
  const imagined = (costCap = Infinity) => {
    if (noImagine) return null;
    if (found === undefined || (found === null && costCap > foundCap)) {
      found = bestImagine(P, st, { costCap, without, stepCache });
      foundCap = costCap;
    }
    return imagineAllowed(found) ? found : null;
  };

  const activeOrder = humanOrderFor(P);
  for (let ri = 0; ri < activeOrder.length; ri++) {
    const rule = activeOrder[ri];
    if (rule.weight > maxWeight) break;
    if (without && without.includes(rule.id)) continue;
    if ((rule.grayOnly && !st.hasGray) || (rule.active && rule.active.length > 1 && !rule.active(P, st))) continue;
    // Before costly or lookahead rules beyond IMAGINE_AFTER, search imagine up to the current tier ceiling so cheaper imagine
    // skips expensive Tarjan/parity scans (while Hard ceiling HARD_MAX+1 skips non-frontier & area scans).
    if ((rule.costly || rule.lookahead) && rule.weight > IMAGINE_AFTER) {
      const cap = Math.min(rule.weight <= HARD_MAX ? HARD_MAX + 1 : Infinity, maxWeight + 1);
      const f = imagined(cap);
      if (f && f.cost < rule.weight) return imagineStep(f, P, st);
    } else if (imagineAllowed(found) && found.cost < rule.weight) {
      return imagineStep(found, P, st);
    }
    const firings = rule.find(P, st, { upto: FIRST_LOOKAHEAD, stepCache });
    if (firings.length) {
      if (rule.weight > IMAGINE_AFTER) {
        const ruleCost = rule.weight + (rule.extra ? rule.extra(P, st, firings[0]) : 0);
        const f = imagined(Math.min(ruleCost, maxWeight + 1));
        if (f && f.cost < ruleCost) return imagineStep(f, P, st);
      }
      return { rule: rule.id, tier: rule.tier, weight: rule.weight, firings };
    }
  }
  if (maxWeight <= IMAGINE_AFTER) return null;
  const f = imagined(maxWeight < Infinity ? maxWeight + 1 : Infinity);
  return f ? imagineStep(f, P, st) : null;
}

export function nextStep(P, st, bookkeeping = null, without = null, seedCells = null) {
  const r = nextSteps(P, st, bookkeeping, without, Infinity, seedCells);
  if (!r) return null;
  const rule = RULE_BY_ID.get(r.rule);
  const f = r.firings[0];
  const extra = rule.extra ? rule.extra(P, st, f) : 0;
  return { rule: r.rule, tier: r.tier, weight: r.weight, extra, sets: f.sets, info: f.info };
}

/**
 * Solve like a human. Never looks at P.solution.
 * Returns { solved, rules, tier, score, steps, counts, state }.
 */
export function rate(P, { without = null } = {}) {
  const st = initialState(P);
  ensureFaceState(P, st);
  const steps = [];
  const counts = {};
  let maybeSolved = true;
  const dirtyBuf = [];
  let dirtyCells = null;

  for (let guard = 0; guard < 3000; guard++) {
    if (maybeSolved && isSolved(P, st.e)) break;
    maybeSolved = false;
    if (guard === 0 && contradiction(P, st)) break;
    const bk = {};
    const step = nextStep(P, st, bk, without, dirtyCells);
    for (const id of Object.keys(bk)) {
      const rule = RULE_BY_ID.get(id);
      steps.push({ rule: id, tier: rule.tier, weight: rule.weight, sets: [], info: { bookkeeping: true } });
      counts[id] = (counts[id] || 0) + 1;
    }
    if (!step) break;
    if (!applySets(st, step.sets)) break;
    dirtyBuf.length = 0;
    for (let i = 0; i < step.sets.length; i++) {
      const s = step.sets[i];
      const kind = s[0], idx = s[1];
      if (kind === 'e') {
        dirtyBuf.push(P.edgeA[idx], P.edgeB[idx]);
        if (s[2] === E_ON) maybeSolved = true;
      } else if (kind === 'c' || kind === 'g' || kind === 'sg' || kind === 'tcg') {
        dirtyBuf.push(idx);
      }
    }
    dirtyCells = dirtyBuf;
    steps.push(step);
    counts[step.rule] = (counts[step.rule] || 0) + 1;
  }

  // Final tidy bookkeeping (e.g. closedLoopRestOff) — never re-run expensive non-free finders
  const finalBk = {};
  runFreeBookkeeping(P, st, finalBk);
  for (const id of Object.keys(finalBk)) {
    const rule = RULE_BY_ID.get(id);
    steps.push({ rule: id, tier: rule.tier, weight: rule.weight, sets: [], info: { bookkeeping: true } });
    counts[id] = (counts[id] || 0) + 1;
  }

  const solved = isSolved(P, st.e);
  let hardest = 'unsolved';
  if (solved) {
    const rank = (s) => {
      const idx = RULE_IDX_BY_ID.get(s.rule);
      const tIdx = TIERS.indexOf(s.tier);
      return tIdx * 100000 + (s.weight + (s.extra || 0)) * 100 + idx;
    };
    const nonFree = steps.filter((s) => !RULE_BY_ID.get(s.rule).free);
    const pool = nonFree.length ? nonFree : steps;
    hardest = pool.length ? pool.reduce((best, s) => (rank(s) > rank(best) ? s : best), pool[0]).rule : 'whiteStraight';
  }

  // Count undecided cells (cells with at least one undecided incident edge, or UNKNOWN cell state)
  let unknown = 0;
  if (!solved) {
    for (let i = 0; i < P.N; i++) {
      let hasUnk = st.cell[i] === UNKNOWN;
      if (!hasUnk) {
        for (let d = 0; d < 4; d++) {
          const x = P.ed[i * 4 + d];
          if (x >= 0 && st.e[x] === E_UNKNOWN) { hasUnk = true; break; }
        }
      }
      if (hasUnk) unknown++;
    }
  }

  const tier = tierOfRule(hardest);
  const score = steps.reduce((a, s) => {
    if (tier !== 'Beginner' && s.tier === 'Beginner') return a;
    return a + s.weight + (s.extra || 0);
  }, 0) + (solved ? 0 : unknown * UNDETERMINED_WEIGHT);
  return { solved, rules: hardest, tier, score, steps, counts, state: st };
}

/**
 * Sound rule solvability check (fast, excludes costly/lookahead rules by default).
 * Because every rule below FIRST_LOOKAHEAD is sound, a puzzle they solve is guaranteed to have a unique solution.
 */
export function solvedByRules(P, upto = FIRST_LOOKAHEAD) {
  const st = initialState(P);
  const r = closure(P, st, upto, Infinity, false);
  return { solved: !r.contradiction && isSolved(P, st.e), state: st, steps: r.steps };
}
