// Dotchi-Loop human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, LOOP } from '../constants.js';
import { formatChainEdgeSets } from './_segment_rays_rules.js';
import { PAIR_MASK, STRAIGHT_BITS, TURN_BITS, firstUnsatisfiedDotchi } from './dotchi.js';

// ------------------------------------------------------------ Exact solver simulation & propagation

const simTouchQueue = [];
const simNewOn = [];
const simSavedTmp = [];


/**
 * Compute 6-bit feasible degree-2 pair mask for visited cell `i` under edge state `e`.
 * Bits 0..1 = straight pairs, bits 2..5 = turn pairs. Returns 0 if impossible.
 */
export function cellPairMask(P, e, i) {
  const ed = P.ed;
  const i4 = i * 4;
  let onMask = 0, availMask = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[i4 + d];
    if (x < 0) continue;
    const v = e[x];
    if (v === E_ON) { onMask |= (1 << d); availMask |= (1 << d); }
    else if (v === E_UNKNOWN) availMask |= (1 << d);
  }
  let mask = 0;
  for (let p = 0; p < 6; p++) {
    const pm = PAIR_MASK[p];
    if ((pm & availMask) === pm && (onMask & ~pm) === 0) mask |= (1 << p);
  }
  return mask;
}

/**
 * Given non-empty pair subset `subMask` at cell `i`, push forced `['e', x, E_ON|E_OFF]` changes into `outSets`.
 */
export function forcedEdgesForMask(P, e, i, subMask, outSets) {
  const ed = P.ed;
  const i4 = i * 4;
  let allAnd = 0xF, anyOr = 0;
  for (let p = 0; p < 6; p++) {
    if ((subMask & (1 << p)) === 0) continue;
    allAnd &= PAIR_MASK[p];
    anyOr |= PAIR_MASK[p];
  }
  let changed = false;
  for (let d = 0; d < 4; d++) {
    const x = ed[i4 + d];
    if (x < 0 || e[x] !== E_UNKNOWN) continue;
    const bit = 1 << d;
    if ((allAnd & bit) !== 0) {
      outSets.push(['e', x, E_ON]);
      changed = true;
    } else if ((anyOr & bit) === 0) {
      outSets.push(['e', x, E_OFF]);
      changed = true;
    }
  }
  return changed;
}

/** Apply forced edges for non-empty pair subset `subMask` via `setEdge(x, val)` callback. */
function propagateMaskAtCell(ed, e, cell, subMask, pLo, pHi, setEdge) {
  let allAnd = 0xF, anyOr = 0;
  for (let p = pLo; p < pHi; p++) {
    if ((subMask & (1 << p)) === 0) continue;
    allAnd &= PAIR_MASK[p];
    anyOr |= PAIR_MASK[p];
  }
  const c4 = cell * 4;
  for (let d = 0; d < 4; d++) {
    const x = ed[c4 + d];
    if (x < 0 || e[x] !== E_UNKNOWN) continue;
    const bit = 1 << d;
    if ((allAnd & bit) !== 0) { if (!setEdge(x, E_ON)) return false; }
    else if ((anyOr & bit) === 0) { if (!setEdge(x, E_OFF)) return false; }
  }
  return true;
}



/**
 * Inspect direct single-circle straight/turn feasibility across `dr.whites`.
 * Returns `{ canStraight, canTurn, dead, straightPivot, turnPivot, straightPivotReason, turnPivotReason }`.
 */
export function analyzeDotchiRegionDirect(P, e, dr, { needPivot = true } = {}) {
  const whites = dr.whites;
  const ed = P.ed;
  let canStraight = true, canTurn = true, dead = false;
  let straightPivot = -1, turnPivot = -1;
  let straightPivotReason = '', turnPivotReason = '';

  for (let i = 0; i < whites.length; i++) {
    const u = whites[i];
    const pm = cellPairMask(P, e, u);
    if (pm === 0) { dead = true; break; }
    const cs = (pm & STRAIGHT_BITS) !== 0;
    const ct = (pm & TURN_BITS) !== 0;
    if (!ct) {
      canTurn = false;
      if (needPivot && straightPivot < 0) {
        straightPivot = u;
        let on = 0;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0 && e[ed[u4 + d]] === E_ON) on++;
        straightPivotReason = on === 2 ? 'drawn' : 'blocked';
      }
    }
    if (!cs) {
      canStraight = false;
      if (needPivot && turnPivot < 0) {
        turnPivot = u;
        let on = 0;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0 && e[ed[u4 + d]] === E_ON) on++;
        turnPivotReason = on === 2 ? 'drawn' : 'blocked';
      }
    }
    if (!needPivot && !canStraight && !canTurn) break;
  }
  return { canStraight, canTurn, dead, straightPivot, turnPivot, straightPivotReason, turnPivotReason };
}

/** Check if any `E_ON` edge in `onEdges` belongs to a closed loop that misses at least one required `LOOP` cell. */
function hasEarlyCycleThrough(P, e, cellState, onEdges) {
  const { N, ed, nb, edgeA, edgeB } = P;
  const whites = P.dotchiWhites;
  const totalWhites = whites.length;
  let reqLoop = -1;
  for (let k = 0; k < onEdges.length; k++) {
    const x = onEdges[k];
    const a = edgeA[x], b = edgeB[x];
    if (a < 0) continue;
    let prev = b, cur = a, hops = 1;
    let closed = false;
    let seenWhites = P.dotchiType[a] === 1 ? 1 : 0;
    for (let step = 0; step < N; step++) {
      const c4 = cur * 4;
      let nxt = -1;
      for (let d = 0; d < 4; d++) {
        const y = ed[c4 + d];
        if (y >= 0 && e[y] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
      }
      if (nxt < 0) break;
      if (nxt === b) {
        if (P.dotchiType[b] === 1) seenWhites++;
        hops++;
        closed = true;
        break;
      }
      if (P.dotchiType[nxt] === 1) seenWhites++;
      hops++;
      prev = cur;
      cur = nxt;
    }
    if (!closed) continue;
    if (seenWhites < totalWhites) return true;
    if (cellState) {
      if (reqLoop < 0) {
        reqLoop = 0;
        for (let i = 0; i < N; i++) if (cellState[i] === LOOP) reqLoop++;
      }
      if (hops < reqLoop) return true;
    }
  }
  return false;
}

/**
 * Temporarily assume every white circle in `dr` follows `wantTurn` (`false` = straight, `true` = turn),
 * propagate local mask + degree-2 + no-early-close consequences, restore `e`, and report:
 *   `{ ok, forced: Array<[edge, val]>, conflictKind, conflictCell }`.
 * Sound on multi-solution boards (uses only necessary degree-2, mode-mask, and no-early-loop laws).
 */
export function simulateRegionMode(P, e, cellState, dr, wantTurn, { keepMutated = false, savedOut = null, needForced = true } = {}) {
  const { ed, edgeA, edgeB, dotchiType } = P;
  const whites = dr.whites;
  const reqMask = wantTurn ? TURN_BITS : STRAIGHT_BITS;
  const pLo = wantTurn ? 2 : 0;
  const pHi = wantTurn ? 6 : 2;
  const saved = savedOut || simSavedTmp;
  if (!savedOut) saved.length = 0;
  const forced = needForced ? [] : null;
  simNewOn.length = 0;
  simTouchQueue.length = 0;
  let ok = true;
  let conflictKind = '';
  let conflictCell = -1;

  const pushTouch = (w) => {
    if (w >= 0) simTouchQueue.push(w);
  };

  const setLocalEdge = (x, v) => {
    if (x < 0) { if (v === E_ON) { ok = false; conflictKind = 'wall'; } return ok; }
    const cur = e[x];
    if (cur === v) return true;
    if (cur !== E_UNKNOWN) {
      ok = false;
      conflictKind = 'edge';
      conflictCell = edgeA[x];
      return false;
    }
    e[x] = v;
    saved.push(x);
    if (forced) forced.push([x, v]);
    if (v === E_ON) simNewOn.push(x);
    pushTouch(edgeA[x]);
    pushTouch(edgeB[x]);
    return true;
  };

  const checkVertex = (w) => {
    const w4 = w * 4;
    let on = 0, unk = 0, u0 = -1;
    for (let d = 0; d < 4; d++) {
      const ex = ed[w4 + d];
      if (ex < 0) continue;
      const v = e[ex];
      if (v === E_ON) on++;
      else if (v === E_UNKNOWN) { unk++; u0 = ex; }
    }
    if (on > 2) { ok = false; conflictKind = 'branch'; conflictCell = w; return false; }
    const mustVisit = dotchiType[w] === 1 || (cellState && cellState[w] === LOOP) || on > 0;
    if (mustVisit && on + unk < 2) {
      ok = false;
      conflictKind = 'deadEnd';
      conflictCell = w;
      return false;
    }
    if (on === 2 && unk > 0) {
      for (let d = 0; d < 4; d++) {
        const ex = ed[w4 + d];
        if (ex >= 0 && e[ex] === E_UNKNOWN) {
          if (!setLocalEdge(ex, E_OFF)) return false;
        }
      }
    } else if (mustVisit && on + unk === 2 && unk > 0) {
      for (let d = 0; d < 4; d++) {
        const ex = ed[w4 + d];
        if (ex >= 0 && e[ex] === E_UNKNOWN) {
          if (!setLocalEdge(ex, E_ON)) return false;
        }
      }
    } else if (on === 1 && unk === 1 && u0 >= 0) {
      if (!setLocalEdge(u0, E_ON)) return false;
    }
    return true;
  };

  let progress = true;
  while (ok && progress) {
    progress = false;
    const before = saved.length;
    for (let i = 0; i < whites.length && ok; i++) {
      const u = whites[i];
      const pm = cellPairMask(P, e, u) & reqMask;
      if (pm === 0) {
        ok = false;
        conflictKind = 'circle';
        conflictCell = u;
        break;
      }
      if (!propagateMaskAtCell(ed, e, u, pm, pLo, pHi, setLocalEdge)) {
        if (conflictCell < 0) conflictCell = u;
        break;
      }
    }
    while (ok && simTouchQueue.length) {
      const w = simTouchQueue.pop();
      if (!checkVertex(w)) break;
    }
    if (ok && saved.length > before) progress = true;
  }

  if (ok && simNewOn.length > 0 && hasEarlyCycleThrough(P, e, cellState, simNewOn)) {
    ok = false;
    conflictKind = 'earlyClose';
    conflictCell = edgeA[simNewOn[0]];
  }

  if (!keepMutated) {
    for (let i = saved.length - 1; i >= 0; i--) e[saved[i]] = E_UNKNOWN;
  }
  return { ok, forced, conflictKind, conflictCell };
}

// ------------------------------------------------------------ Exact propagation

/** Exact propagator for Dotchi region `kIdx` (called from `js/logic.js` `propagate()`). */
export function propagateDotchiRegion(P, st, kIdx, setEdge) {
  const dr = P.dotchiRegions[kIdx];
  const e = st.e;
  const whites = dr.whites;
  const ed = P.ed;

  let canStraight = true, canTurn = true;
  for (let i = 0; i < whites.length; i++) {
    const pm = cellPairMask(P, e, whites[i]);
    if (pm === 0) return false;
    if ((pm & STRAIGHT_BITS) === 0) canStraight = false;
    if ((pm & TURN_BITS) === 0) canTurn = false;
  }
  if (!canStraight && !canTurn) return false;

  if (!canTurn) {
    for (let i = 0; i < whites.length; i++) {
      const u = whites[i];
      const pm = cellPairMask(P, e, u) & STRAIGHT_BITS;
      if (pm === 0 || !propagateMaskAtCell(ed, e, u, pm, 0, 2, setEdge)) return false;
    }
    return true;
  }
  if (!canStraight) {
    for (let i = 0; i < whites.length; i++) {
      const u = whites[i];
      const pm = cellPairMask(P, e, u) & TURN_BITS;
      if (pm === 0 || !propagateMaskAtCell(ed, e, u, pm, 2, 6, setEdge)) return false;
    }
    return true;
  }

  // Both modes locally possible at every isolated circle: check multi-circle mode consistency
  if (whites.length >= 2) {
    const simS = simulateRegionMode(P, e, st.cell, dr, false);
    const simT = simulateRegionMode(P, e, st.cell, dr, true);
    if (!simS.ok && !simT.ok) return false;
    if (!simS.ok) {
      for (let i = 0; i < simT.forced.length; i++) {
        if (!setEdge(simT.forced[i][0], simT.forced[i][1])) return false;
      }
      return true;
    }
    if (!simT.ok) {
      for (let i = 0; i < simS.forced.length; i++) {
        if (!setEdge(simS.forced[i][0], simS.forced[i][1])) return false;
      }
      return true;
    }
    if (simS.forced.length && simT.forced.length) {
      for (let i = 0; i < simS.forced.length; i++) {
        const [ex, ev] = simS.forced[i];
        for (let j = 0; j < simT.forced.length; j++) {
          if (simT.forced[j][0] === ex && simT.forced[j][1] === ev) {
            if (!setEdge(ex, ev)) return false;
            break;
          }
        }
      }
    }
  }
  return true;
}

// ------------------------------------------------------------ Satisfaction & contradiction checks



export function firstUnsatisfiedDotchiOnClose(P, st, closingEdge) {
  if (!P.hasDotchi) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedDotchi(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function dotchiContradiction(P, st) {
  if (!P.hasDotchi) return null;
  const e = st.e;
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    const a = analyzeDotchiRegionDirect(P, e, dr);
    if (a.dead || (!a.canStraight && !a.canTurn)) {
      return {
        kind: 'dotchi',
        drIdx: k,
        regId: dr.regId,
        cells: Array.from(dr.cells),
        straightPivot: a.straightPivot,
        turnPivot: a.turnPivot,
      };
    }
    if (dr.whites.length >= 2) {
      const simS = simulateRegionMode(P, e, st.cell, dr, false);
      const simT = simulateRegionMode(P, e, st.cell, dr, true);
      if (!simS.ok && !simT.ok) {
        return {
          kind: 'dotchi',
          drIdx: k,
          regId: dr.regId,
          cells: Array.from(dr.cells),
          straightPivot: a.straightPivot,
          turnPivot: a.turnPivot,
        };
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ Live player feedback & Auto-X


const NO_PIVOT = { needPivot: false };
const NO_FORCED = { needForced: false };
let dotchiEdgeStamp = new Int32Array(0);
let dotchiEdgeGen = 0;
let dotchiCandStamp = new Int32Array(0);
let dotchiCandGen = 0;

// ------------------------------------------------------------ Human-style Dotchi-Loop rules

/** Beginner (weight 6): A white circle in the region is forced straight -> other white circles in that region must go straight. */
export function findDotchiRegionStraight(P, st) {
  if (!P.hasDotchi) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    if (dr.whites.length < 2) continue;
    const a = analyzeDotchiRegionDirect(P, e, dr);
    if (a.dead || a.canTurn || !a.canStraight) continue;
    for (let i = 0; i < dr.whites.length; i++) {
      const cell = dr.whites[i];
      const pm = cellPairMask(P, e, cell);
      const sm = pm & STRAIGHT_BITS;
      if (sm === 0 || (pm & TURN_BITS) === 0) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, sm, sets)) {
        out.push({
          sets,
          info: {
            drIdx: k,
            regId: dr.regId,
            cell,
            pivot: a.straightPivot,
            pivotReason: a.straightPivotReason,
            area: Array.from(dr.cells),
          },
        });
      }
    }
  }
  return out;
}

/** Beginner (weight 6): A white circle in the region is forced to turn -> other white circles in that region must turn 90°. */
export function findDotchiRegionTurn(P, st) {
  if (!P.hasDotchi) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    if (dr.whites.length < 2) continue;
    const a = analyzeDotchiRegionDirect(P, e, dr);
    if (a.dead || a.canStraight || !a.canTurn) continue;
    for (let i = 0; i < dr.whites.length; i++) {
      const cell = dr.whites[i];
      const pm = cellPairMask(P, e, cell);
      const tm = pm & TURN_BITS;
      if ((pm & STRAIGHT_BITS) === 0 || tm === 0) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, tm, sets)) {
        out.push({
          sets,
          info: {
            drIdx: k,
            regId: dr.regId,
            cell,
            pivot: a.turnPivot,
            pivotReason: a.turnPivotReason,
            area: Array.from(dr.cells),
          },
        });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 16): Every isolated white circle in the region can still go straight OR turn,
 * yet assuming ALL white circles in the region go straight (or all turn) breaks locally (branch, dead end,
 * circle conflict, or early mini-loop) -> forces the opposite mode and its immediate circle edges.
 */
export function findDotchiModeConflict(P, st) {
  if (!P.hasDotchi) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    if (dr.whites.length < 2) continue;
    const a = analyzeDotchiRegionDirect(P, e, dr, NO_PIVOT);
    if (a.dead || !a.canStraight || !a.canTurn) continue;
    const simS = simulateRegionMode(P, e, st.cell, dr, false);
    const simT = simulateRegionMode(P, e, st.cell, dr, true);
    if (simS.ok === simT.ok) continue;
    const forcedTurn = !simS.ok;
    const failedSim = forcedTurn ? simS : simT;
    const reqMask = forcedTurn ? TURN_BITS : STRAIGHT_BITS;
    let emittedAny = false;
    for (let i = 0; i < dr.whites.length; i++) {
      const cell = dr.whites[i];
      const pm = cellPairMask(P, e, cell) & reqMask;
      if (pm === 0) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, pm, sets)) {
        emittedAny = true;
        out.push({
          sets,
          info: {
            drIdx: k,
            regId: dr.regId,
            cell,
            forcedMode: forcedTurn ? 'turn' : 'straight',
            failedMode: forcedTurn ? 'straight' : 'turn',
            conflictKind: failedSim.conflictKind,
            conflictCell: failedSim.conflictCell,
            area: Array.from(dr.cells),
          },
        });
      }
    }
    if (!emittedAny) {
      const goodSim = forcedTurn ? simT : simS;
      if (goodSim.forced.length) {
        const [fx, fv] = goodSim.forced[0];
        out.push({
          sets: [['e', fx, fv]],
          info: {
            drIdx: k,
            regId: dr.regId,
            cell: P.edgeA[fx],
            edge: fx,
            forcedMode: forcedTurn ? 'turn' : 'straight',
            failedMode: forcedTurn ? 'straight' : 'turn',
            conflictKind: failedSim.conflictKind,
            conflictCell: failedSim.conflictCell,
            area: Array.from(dr.cells),
          },
        });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 22): Both straight and turn modes remain feasible for a Dotchi region,
 * yet BOTH modes independently force the exact same edge ON or OFF.
 */
export function findDotchiBothModes(P, st) {
  if (!P.hasDotchi) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    if (dr.whites.length < 2) continue;
    const a = analyzeDotchiRegionDirect(P, e, dr, NO_PIVOT);
    if (a.dead || !a.canStraight || !a.canTurn) continue;
    const simS = simulateRegionMode(P, e, st.cell, dr, false);
    if (!simS.ok || !simS.forced.length) continue;
    const simT = simulateRegionMode(P, e, st.cell, dr, true);
    if (!simT.ok || !simT.forced.length) continue;
    for (let i = 0; i < simS.forced.length; i++) {
      const [ex, ev] = simS.forced[i];
      for (let j = 0; j < simT.forced.length; j++) {
        if (simT.forced[j][0] === ex && simT.forced[j][1] === ev) {
          out.push({
            sets: [['e', ex, ev]],
            info: {
              drIdx: k,
              regId: dr.regId,
              edge: ex,
              val: ev,
              a: P.edgeA[ex],
              b: P.edgeB[ex],
              whites: Array.from(dr.whites),
              area: Array.from(dr.cells),
            },
          });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Hard (weight 26): Testing an unknown edge touching a multi-circle Dotchi region ON (or OFF)
 * leaves that region unable to keep all its white circles uniform (neither all-straight nor all-turn works).
 */
export function findDotchiEdgeConflict(P, st) {
  if (!P.hasDotchi) return [];
  const { ed, edgeA, edgeB } = P;
  const e = st.e;
  const out = [];
  if (dotchiEdgeStamp.length < P.numEdges) dotchiEdgeStamp = new Int32Array(P.numEdges);
  if (dotchiCandStamp.length < P.numEdges) dotchiCandStamp = new Int32Array(P.numEdges);
  if (++dotchiEdgeGen === 0x7fffffff) { dotchiEdgeStamp.fill(0); dotchiEdgeGen = 1; }
  const sGen = dotchiEdgeGen;

  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    if (dr.whites.length < 2) continue;
    const a0 = analyzeDotchiRegionDirect(P, e, dr, NO_PIVOT);
    if (a0.dead || !a0.canStraight || !a0.canTurn) continue;

    // Collect distinct unknown edges touching any white circle in `dr`
    if (++dotchiCandGen === 0x7fffffff) { dotchiCandStamp.fill(0); dotchiCandGen = 1; }
    const cGen = dotchiCandGen;
    const candEdges = [];
    for (let i = 0; i < dr.whites.length; i++) {
      const u4 = dr.whites[i] * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && dotchiCandStamp[x] !== cGen) {
          dotchiCandStamp[x] = cGen;
          candEdges.push(x);
        }
      }
    }

    for (let ci = 0; ci < candEdges.length; ci++) {
      const x = candEdges[ci];
      if (dotchiEdgeStamp[x] === sGen) continue;
      for (let t = 0; t < 2; t++) {
        const tryVal = t === 0 ? E_ON : E_OFF;
        const oppVal = tryVal === E_ON ? E_OFF : E_ON;
        e[x] = tryVal;
        const simS = simulateRegionMode(P, e, st.cell, dr, false, NO_FORCED);
        let brokeBoth = false;
        let simT = null;
        if (!simS.ok) {
          simT = simulateRegionMode(P, e, st.cell, dr, true, NO_FORCED);
          if (!simT.ok) brokeBoth = true;
        }
        e[x] = E_UNKNOWN;
        if (brokeBoth) {
          dotchiEdgeStamp[x] = sGen;
          out.push({
            sets: [['e', x, oppVal]],
            info: {
              drIdx: k,
              regId: dr.regId,
              edge: x,
              a: edgeA[x],
              b: edgeB[x],
              forcedVal: oppVal,
              straightConflictCell: simS.conflictCell,
              straightConflictKind: simS.conflictKind,
              turnConflictCell: simT.conflictCell,
              turnConflictKind: simT.conflictKind,
              area: Array.from(dr.cells),
            },
          });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Hard (weight 36): Two-region interaction — assuming all white circles in region R1 go straight (or all turn)
 * immediately forces edges that make BOTH modes impossible in another Dotchi region R2 -> forces R1's opposite mode.
 */
export function findDotchiRegionPair(P, st) {
  if (!P.hasDotchi || P.dotchiRegions.length < 2) return [];
  const e = st.e;
  const erOff = P._erOff, erData = P._erData, drByReg = P.dotchiRegIdxByReg;
  const out = [];

  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr1 = P.dotchiRegions[k];
    if (dr1.whites.length < 2) continue;
    const a1 = analyzeDotchiRegionDirect(P, e, dr1, NO_PIVOT);
    if (a1.dead || !a1.canStraight || !a1.canTurn) continue;

    for (let m = 0; m < 2; m++) {
      const tryTurn = m === 1;
      const saved = [];
      const sim1 = simulateRegionMode(P, e, st.cell, dr1, tryTurn, { keepMutated: true, savedOut: saved });
      let brokeOther = -1;
      let otherConflictCell = -1;

      if (sim1.ok && sim1.forced.length > 0) {
        // Check every OTHER Dotchi region touched by any edge forced by `sim1`
        const touchedRegs = [];
        for (let fi = 0; fi < sim1.forced.length; fi++) {
          const ex = sim1.forced[fi][0];
          const end = erOff[ex + 1];
          for (let p = erOff[ex]; p < end; p++) {
            const oIdx = drByReg[erData[p]];
            if (oIdx >= 0 && oIdx !== k && !touchedRegs.includes(oIdx)) touchedRegs.push(oIdx);
          }
        }
        for (let ti = 0; ti < touchedRegs.length; ti++) {
          const oIdx = touchedRegs[ti];
          const dr2 = P.dotchiRegions[oIdx];
          if (dr2.whites.length < 2) continue;
          const s2S = simulateRegionMode(P, e, st.cell, dr2, false, NO_FORCED);
          if (!s2S.ok) {
            const s2T = simulateRegionMode(P, e, st.cell, dr2, true, NO_FORCED);
            if (!s2T.ok) {
              brokeOther = oIdx;
              otherConflictCell = s2S.conflictCell >= 0 ? s2S.conflictCell : s2T.conflictCell;
              break;
            }
          }
        }
      }

      // Restore mutated edges from sim1
      for (let i = saved.length - 1; i >= 0; i--) e[saved[i]] = E_UNKNOWN;

      if (brokeOther >= 0) {
        const dr2 = P.dotchiRegions[brokeOther];
        const forcedTurn = !tryTurn;
        const reqMask = forcedTurn ? TURN_BITS : STRAIGHT_BITS;
        let emitted = false;
        for (let i = 0; i < dr1.whites.length; i++) {
          const cell = dr1.whites[i];
          const pm = cellPairMask(P, e, cell) & reqMask;
          if (pm === 0) continue;
          const sets = [];
          if (forcedEdgesForMask(P, e, cell, pm, sets)) {
            emitted = true;
            out.push({
              sets,
              info: {
                drIdx: k,
                otherDrIdx: brokeOther,
                regId: dr1.regId,
                cell,
                forcedMode: forcedTurn ? 'turn' : 'straight',
                failedMode: tryTurn ? 'turn' : 'straight',
                conflictCell: otherConflictCell >= 0 ? otherConflictCell : dr2.whites[0],
                area: Array.from(dr1.cells),
                otherWhites: Array.from(dr2.whites),
              },
            });
          }
        }
        if (!emitted) {
          const oppSim = simulateRegionMode(P, e, st.cell, dr1, forcedTurn);
          if (oppSim.ok && oppSim.forced.length) {
            const [fx, fv] = oppSim.forced[0];
            out.push({
              sets: [['e', fx, fv]],
              info: {
                drIdx: k,
                otherDrIdx: brokeOther,
                regId: dr1.regId,
                cell: P.edgeA[fx],
                edge: fx,
                forcedMode: forcedTurn ? 'turn' : 'straight',
                failedMode: tryTurn ? 'turn' : 'straight',
                conflictCell: otherConflictCell >= 0 ? otherConflictCell : dr2.whites[0],
                area: Array.from(dr1.cells),
                otherWhites: Array.from(dr2.whites),
              },
            });
          }
        }
        break; // don't also test opposite mode on same region
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Fast lookahead hooks (`js/imagine.js`)

/** Easy single-step Dotchi reaction inside `js/imagine.js` (mirrors Beginner rules). */
export function findEasyDotchiStep(P, st, tryEmit) {
  if (!P.hasDotchi) return null;
  const e = st.e;
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    if (dr.whites.length < 2) continue;
    const a = analyzeDotchiRegionDirect(P, e, dr, NO_PIVOT);
    if (a.dead || a.canStraight === a.canTurn) continue;
    const reqMask = a.canTurn ? TURN_BITS : STRAIGHT_BITS;
    const ruleId = a.canTurn ? 'dotchiRegionTurn' : 'dotchiRegionStraight';
    const pivot = a.canTurn ? a.turnPivot : a.straightPivot;
    const pivotReason = a.canTurn ? a.turnPivotReason : a.straightPivotReason;
    for (let i = 0; i < dr.whites.length; i++) {
      const cell = dr.whites[i];
      const pm = cellPairMask(P, e, cell);
      const sub = pm & reqMask;
      if (sub === 0 || sub === pm) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, sub, sets)) {
        const step = tryEmit(ruleId, sets, { drIdx: k, regId: dr.regId, cell, pivot, pivotReason });
        if (step) return step;
      }
    }
  }
  return null;
}

/** Medium single-step Dotchi reaction inside Expert `imagineChain`. */
export function findMediumDotchiStep(P, st, tryEmit) {
  if (!P.hasDotchi) return null;
  const conflicts = findDotchiModeConflict(P, st);
  for (let i = 0; i < conflicts.length; i++) {
    const step = tryEmit('dotchiModeConflict', conflicts[i].sets, conflicts[i].info);
    if (step) return step;
  }
  const both = findDotchiBothModes(P, st);
  for (let i = 0; i < both.length; i++) {
    const step = tryEmit('dotchiBothModes', both[i].sets, both[i].info);
    if (step) return step;
  }
  return null;
}

// ------------------------------------------------------------ Rule table

const DOTCHI_RULES = [
  {
    id: 'dotchiRegionStraight',
    tier: 'Beginner',
    weight: 6,
    find: findDotchiRegionStraight,
    label: 'once one white circle in a region must go straight, every white circle in that region must go straight',
  },
  {
    id: 'dotchiRegionTurn',
    tier: 'Beginner',
    weight: 6,
    find: findDotchiRegionTurn,
    label: 'once one white circle in a region must turn 90°, every white circle in that region must turn 90°',
  },
  {
    id: 'dotchiModeConflict',
    tier: 'Medium',
    weight: 16,
    find: findDotchiModeConflict,
    label: 'assuming all white circles in a region go straight (or all turn) immediately causes a branch, dead end, circle conflict, or early loop, forcing the opposite mode',
  },
  {
    id: 'dotchiBothModes',
    tier: 'Medium',
    weight: 22,
    find: findDotchiBothModes,
    label: 'both all-straight and all-turn modes for a region force the exact same segment ON or OFF',
  },
  {
    id: 'dotchiEdgeConflict',
    tier: 'Hard',
    weight: 26,
    find: findDotchiEdgeConflict,
    label: 'drawing (or crossing out) an edge leaves a region unable to keep all its white circles either all-straight or all-turning',
  },
  {
    id: 'dotchiRegionPair',
    tier: 'Hard',
    weight: 36,
    find: findDotchiRegionPair,
    label: 'choosing straight (or turn) in one region forces exits that break uniformity in a neighboring region, forcing the opposite mode',
  },
];

// ------------------------------------------------------------ Explanations

function explainConflictPhrase(P, kind, cell, cellName) {
  const loc = cell >= 0 ? cellName(P, cell) : 'the region';
  if (kind === 'branch') return `force a 3-way branch at ${loc}`;
  if (kind === 'deadEnd') return `strand ${loc} with fewer than two exits`;
  if (kind === 'earlyClose') return `close a small loop early around ${loc}`;
  if (kind === 'circle') return `leave white circle ${loc} with no valid way to match`;
  return `hit a conflict at ${loc}`;
}

function explainDotchiStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, roles, nudgeRoles }) {
  if (!rule.startsWith('dotchi')) return null;
  const act = describeMarks(P, targets);

  if (rule === 'dotchiRegionStraight' || rule === 'dotchiRegionTurn') {
    const isTurn = rule === 'dotchiRegionTurn';
    const modePhrase = isTurn ? 'turn 90°' : 'go straight';
    const piv = info.pivot >= 0 ? cellName(P, info.pivot) : 'a white circle';
    const loc = cellName(P, info.cell);
    if (roles && info.pivot >= 0) {
      roles.focus.push(info.pivot);
      nudgeRoles?.focus.push(info.pivot);
    }
    const whyPiv = info.pivotReason === 'drawn'
      ? `the loop already ${isTurn ? 'turns 90° at' : 'goes straight through'} ${piv}`
      : `${piv} is forced to ${modePhrase}`;
    return {
      text: `Because ${whyPiv}, every white circle in this region must ${modePhrase}, forcing ${loc}: ${act}.`,
      nudge: `Check ${piv} — it fixes whether the highlighted region's white circles go straight or turn 90°.`,
    };
  }

  if (rule === 'dotchiModeConflict') {
    const failPhrase = info.failedMode === 'straight' ? 'went straight' : 'turned 90°';
    const forcePhrase = info.forcedMode === 'straight' ? 'go straight' : 'turn 90°';
    const outcome = explainConflictPhrase(P, info.conflictKind, info.conflictCell, cellName);
    if (roles && info.conflictCell >= 0) {
      roles.problem.push(info.conflictCell);
      nudgeRoles?.focus.push(info.conflictCell);
    }
    return {
      text: `If all white circles in this region ${failPhrase}, it would ${outcome} — so every white circle in the region must ${forcePhrase}: ${act}.`,
      nudge: `Test whether the highlighted region's white circles can all ${info.failedMode === 'straight' ? 'go straight' : 'turn 90°'}.`,
    };
  }

  if (rule === 'dotchiBothModes') {
    const en = edgeName(P, info.edge);
    const what = info.val === E_ON ? 'must be drawn' : 'must be crossed out';
    if (roles) {
      roles.focus.push(info.a, info.b);
      nudgeRoles?.focus.push(info.a, info.b);
    }
    return {
      text: `Whether this region's white circles all go straight or all turn 90°, ${en} ${what}: ${act}.`,
      nudge: `Compare both options (all straight vs. all turning) for the highlighted region around ${en}.`,
    };
  }

  if (rule === 'dotchiEdgeConflict') {
    const en = edgeName(P, info.edge);
    const hypo = info.forcedVal === E_OFF ? `If ${en} were drawn` : `If ${en} were crossed out`;
    const sc = info.straightConflictCell;
    const tc = info.turnConflictCell;
    if (roles) {
      if (sc >= 0) roles.focus.push(sc);
      if (tc >= 0 && tc !== sc) roles.focus.push(tc);
      if (sc >= 0) nudgeRoles?.focus.push(sc);
      if (tc >= 0 && tc !== sc) nudgeRoles?.focus.push(tc);
    }
    const detail = (sc >= 0 && tc >= 0 && sc !== tc)
      ? `going straight would break at ${cellName(P, sc)} and turning would break at ${cellName(P, tc)}`
      : `neither all-straight nor all-turning works for this region`;
    return {
      text: `${hypo}, ${detail}: ${act}.`,
      nudge: `Check what ${en} does to the highlighted region under both straight and turning modes.`,
    };
  }

  if (rule === 'dotchiRegionPair') {
    const failPhrase = info.failedMode === 'straight' ? 'went straight' : 'turned 90°';
    const forcePhrase = info.forcedMode === 'straight' ? 'go straight' : 'turn 90°';
    const otherLoc = info.conflictCell >= 0 ? cellName(P, info.conflictCell) : 'its neighbor';
    if (roles) {
      if (info.conflictCell >= 0) roles.problem.push(info.conflictCell);
      for (const c of info.otherWhites || []) {
        roles.focus.push(c);
        nudgeRoles?.focus.push(c);
      }
    }
    return {
      text: `If the highlighted region ${failPhrase}, its forced exits would break uniformity in the neighboring region at ${otherLoc} — so this region must ${forcePhrase}: ${act}.`,
      nudge: `Check how the highlighted region's exits affect the neighboring region around ${otherLoc}.`,
    };
  }

  return null;
}

function describeDotchiChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('dotchi')) return null;
  const act = formatChainEdgeSets(P, sets, edgeName, joinList);
  if (rule === 'dotchiRegionStraight') return `the straight region forces ${cellName(P, info.cell)} straight (${act})`;
  if (rule === 'dotchiRegionTurn') return `the turning region forces ${cellName(P, info.cell)} to turn (${act})`;
  if (rule === 'dotchiModeConflict') return `region uniformity forces ${info.forcedMode === 'turn' ? 'turns' : 'straights'} (${act})`;
  if (rule === 'dotchiBothModes') return `both region modes force ${act}`;
  if (rule === 'dotchiEdgeConflict') return `region uniformity ${act}`;
  if (rule === 'dotchiRegionPair') return `neighboring region uniformity ${act}`;
  return null;
}

export const dotchiRules = {
  docSection: {
    id: 'variant-dotchi',
    title: 'Dotchi-Loop',
    icon: '⚪',
    summaryMd: 'The grid is partitioned into rooms by thick borders. The single closed loop must visit every **white circle** and avoid every **black circle** (empty dots are optional). Within each room, the loop must either go **straight** through every white circle or **turn 90°** at every white circle (different rooms choose independently).',
    summaryHtml: 'The grid is partitioned into rooms by thick borders. The single closed loop must visit every <b>white circle</b> and avoid every <b>black circle</b> (empty dots are optional). Within each room, the loop must either go <b>straight</b> through every white circle or <b>turn 90°</b> at every white circle (different rooms choose independently).',
  },
  auditLabel: 'Dotchi-Loop rooms',
  auditSeed: 93456,
  auditRaw(raw) {
    if (!raw.dotchi || !raw.dotchi.length) return null;
    if (!raw.regions || raw.regions.length !== raw.rows * raw.cols) return 'dotchi requires valid regions partition';
    const seen = new Set();
    let whites = 0;
    for (const dc of raw.dotchi) {
      if (!Number.isInteger(dc.r) || !Number.isInteger(dc.c) || dc.r < 0 || dc.r >= raw.rows || dc.c < 0 || dc.c >= raw.cols) {
        return 'dotchi clue outside board';
      }
      if (dc.t !== 'W' && dc.t !== 'B') return `bad dotchi clue type ${dc.t}`;
      const cell = dc.r * raw.cols + dc.c;
      if (seen.has(cell)) return 'duplicate dotchi clue';
      seen.add(cell);
      if (raw.regions[cell] < 0) return 'dotchi clue outside region';
      if (dc.t === 'W') whites++;
    }
    if (whites < 1) return 'dotchi requires at least one white circle';
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const rW = (S * 0.255).toFixed(1);
    const rB = (S * 0.245).toFixed(1);
    for (const dc of P.dotchi) {
      const cx = vx(dc.c).toFixed(1), cy = vy(dc.r).toFixed(1);
      if (dc.t === 'B') {
        g += `<circle cx="${cx}" cy="${cy}" r="${rB}" fill="#111827"/>`;
      } else {
        g += `<circle cx="${cx}" cy="${cy}" r="${rW}" fill="#ffffff" stroke="#111827" stroke-width="2.2"/>`;
      }
    }
    return g;
  },
  rules: DOTCHI_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedDotchiOnClose,
  explain: explainDotchiStep,
  describeChainStep: describeDotchiChainStep,
  vertexParity(P, st = null) {
    if (!P.hasDotchi || !st) return null;
    const straight = [], turn = [];
    const { cols } = P;
    const e = st.e;
    for (let k = 0; k < P.dotchiRegions.length; k++) {
      const dr = P.dotchiRegions[k];
      if (dr.whites.length < 2) continue;
      const a = analyzeDotchiRegionDirect(P, e, dr, NO_PIVOT);
      if (a.dead || a.canStraight === a.canTurn) continue;
      if (!a.canTurn) {
        for (let i = 0; i < dr.whites.length; i++) {
          const cell = dr.whites[i];
          const pm = cellPairMask(P, e, cell);
          if ((pm & STRAIGHT_BITS) !== 0 && (pm & TURN_BITS) !== 0) {
            straight.push({ cell, r: (cell / cols) | 0, c: cell % cols, reason: { kind: 'dotchiStraightDiag', cell } });
          }
        }
      } else if (!a.canStraight) {
        for (let i = 0; i < dr.whites.length; i++) {
          const cell = dr.whites[i];
          const pm = cellPairMask(P, e, cell);
          if ((pm & STRAIGHT_BITS) !== 0 && (pm & TURN_BITS) !== 0) {
            turn.push({ cell, r: (cell / cols) | 0, c: cell % cols, kind: 'dotchiTurnDiag' });
          }
        }
      }
    }
    if (!straight.length && !turn.length) return null;
    return { straight, turn };
  },
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT }) {
    if (reason.kind === 'dotchiStraightDiag') {
      return `flipping diagonally across straight white circle ${cellName(P, reason.cell)} makes ${dst} ${col}`;
    }
    if (reason.kind === 'dotchiTurnDiag') {
      const cn = cellName(P, reason.cell);
      if (reason.from && reason.from.length === 2) {
        const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
        const [u, v] = reason.from;
        const rel = reason.sameKnown ? 'the same side' : 'opposite sides';
        return `around turning white circle ${cn} (3-to-1 corner), ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
      }
      return `by the 3-to-1 corner rule at turning white circle ${cn}, ${dst} is ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells) {
    if (!P.hasDotchi) return null;
    if (!clueCells.some((c) => P.dotchiType[c] === 1)) return null;
    return {
      heading: 'Dotchi-Loop shading',
      nudge: 'Use Inside/Outside diagonal shading across white circles whose room is locked to straight or turning.',
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const dr = info.drIdx !== undefined && info.drIdx >= 0 && P.dotchiRegions ? P.dotchiRegions[info.drIdx] : null;
    if (!dr) return null;
    return { label: `the Dotchi-Loop room at ${cellName(P, dr.whites[0])}`, cells: Array.from(dr.cells) };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'dotchi') return null;
    const dr = P.dotchiRegions && P.dotchiRegions[broke.drIdx];
    const cells = dr ? Array.from(dr.cells) : (broke.cells || []);
    const loc = dr && dr.whites.length ? cellName(P, dr.whites[0]) : (cells.length ? cellName(P, cells[0]) : '?');
    return {
      text: `the Dotchi-Loop room at ${loc} cannot keep all its white circles uniform (straight or turning)`,
      cells: [],
      area: cells,
    };
  },
};
