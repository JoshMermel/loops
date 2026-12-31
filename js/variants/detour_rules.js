// Detour human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import { formatChainEdgeSets } from './_segment_rays_rules.js';
import {
  SUBMASK_ALL_AND, SUBMASK_ANY_OR, cellPairMask, forcedEdgesForMask, analyzeDetourRegion, analyzeDetourBorderParity, borderInnerCell, firstUnsatisfiedDetour,
} from './detour.js';

// ------------------------------------------------------------ Exact solver propagation

/** Apply forced ON/OFF edges for non-empty subset `subMask` at `cell`. */
function propagateMaskAtCell(ed, e, cell, subMask, setEdge) {
  const allAnd = SUBMASK_ALL_AND[subMask];
  const anyOr = SUBMASK_ANY_OR[subMask];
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

/** Exact propagator for Detour region `kIdx` (called from `js/logic.js` `propagate()`). */
export function propagateDetourClue(P, st, kIdx, setEdge) {
  const dt = P.detour[kIdx];
  const e = st.e;
  const { cells, innerEdges, n } = dt;
  const { ed, edgeA, edgeB } = P;

  let forcedTurns = 0, undecided = 0;
  for (let idx = 0; idx < cells.length; idx++) {
    const pm = cellPairMask(P, e, cells[idx]);
    if (pm === 0) return false;
    const canStraight = (pm & 0x03) !== 0;
    const canTurn = (pm & 0x3C) !== 0;
    if (!canStraight) forcedTurns++;
    else if (canTurn) undecided++;
  }
  if (forcedTurns > n || forcedTurns + undecided < n) return false;

  // Case 1: all n turns already accounted for -> every undecided cell must go straight
  if (forcedTurns === n && undecided > 0) {
    for (let idx = 0; idx < cells.length; idx++) {
      const cell = cells[idx];
      const pm = cellPairMask(P, e, cell);
      const sm = pm & 0x03;
      if (sm === 0) {
        if ((pm & 0x3C) === 0) return false;
        continue;
      }
      if ((pm & 0x3C) === 0) continue;
      if (!propagateMaskAtCell(ed, e, cell, sm, setEdge)) return false;
    }
    return true;
  }

  // Case 2: all remaining undecided cells must turn 90°
  if (forcedTurns + undecided === n && undecided > 0) {
    for (let idx = 0; idx < cells.length; idx++) {
      const cell = cells[idx];
      const pm = cellPairMask(P, e, cell);
      const tm = pm & 0x3C;
      if ((pm & 0x03) === 0 || tm === 0) continue;
      if (!propagateMaskAtCell(ed, e, cell, tm, setEdge)) return false;
    }
    return true;
  }

  // Case 2b: exact H/V border-crossing turn parity (|borderH_ON| ≡ |borderV_ON| ≡ n mod 2)
  {
    const bp = analyzeDetourBorderParity(e, dt);
    const nPar = n & 1;
    if (bp.hUnk === 0 && (bp.hOn & 1) !== nPar) return false;
    if (bp.vUnk === 0 && (bp.vOn & 1) !== nPar) return false;
    if (bp.hUnk === 1) {
      if (!setEdge(bp.hU0, (bp.hOn & 1) !== nPar ? E_ON : E_OFF)) return false;
    } else if (bp.hUnk === 2) {
      const u0 = borderInnerCell(P, dt.regId, bp.hU0);
      if (u0 === borderInnerCell(P, dt.regId, bp.hU1)) {
        const wantTurn = (bp.hOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u0);
        const sub = wantTurn ? (pm & 0x3C) : (pm & 0x03);
        if (sub === 0) return false;
        if (!propagateMaskAtCell(ed, e, u0, sub, setEdge)) return false;
      }
    }
    if (bp.vUnk === 1) {
      if (!setEdge(bp.vU0, (bp.vOn & 1) !== nPar ? E_ON : E_OFF)) return false;
    } else if (bp.vUnk === 2) {
      const u0 = borderInnerCell(P, dt.regId, bp.vU0);
      if (u0 === borderInnerCell(P, dt.regId, bp.vU1)) {
        const wantTurn = (bp.vOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u0);
        const sub = wantTurn ? (pm & 0x3C) : (pm & 0x03);
        if (sub === 0) return false;
        if (!propagateMaskAtCell(ed, e, u0, sub, setEdge)) return false;
      }
    }
  }

  // Case 3: O(1) coupled internal-edge check (when a single internal edge forces BOTH endpoints
  // to turn or BOTH to go straight, exceeding/under-shooting n)
  const remTurns = n - forcedTurns;
  const remStraights = forcedTurns + undecided - n;
  if (remTurns === 1 || remStraights === 1) {
    for (let i = 0; i < innerEdges.length; i++) {
      const x = innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const a = edgeA[x], b = edgeB[x];
      const pma = cellPairMask(P, e, a);
      const pmb = cellPairMask(P, e, b);
      // Only coupled if both endpoints are currently undecided
      if ((pma & 0x03) === 0 || (pma & 0x3C) === 0) continue;
      if ((pmb & 0x03) === 0 || (pmb & 0x3C) === 0) continue;

      let canOn = true, canOff = true;
      e[x] = E_ON;
      {
        const mA = cellPairMask(P, e, a), mB = cellPairMask(P, e, b);
        if (mA === 0 || mB === 0) canOn = false;
        else {
          const addTurns = ((mA & 0x03) === 0 ? 1 : 0) + ((mB & 0x03) === 0 ? 1 : 0);
          const addStr = ((mA & 0x3C) === 0 ? 1 : 0) + ((mB & 0x3C) === 0 ? 1 : 0);
          if (addTurns > remTurns || addStr > remStraights) canOn = false;
        }
      }
      e[x] = E_OFF;
      {
        const mA = cellPairMask(P, e, a), mB = cellPairMask(P, e, b);
        if (mA === 0 || mB === 0) canOff = false;
        else {
          const addTurns = ((mA & 0x03) === 0 ? 1 : 0) + ((mB & 0x03) === 0 ? 1 : 0);
          const addStr = ((mA & 0x3C) === 0 ? 1 : 0) + ((mB & 0x3C) === 0 ? 1 : 0);
          if (addTurns > remTurns || addStr > remStraights) canOff = false;
        }
      }
      e[x] = E_UNKNOWN;
      if (!canOn && !canOff) return false;
      if (!canOn) { if (!setEdge(x, E_OFF)) return false; }
      else if (!canOff) { if (!setEdge(x, E_ON)) return false; }
    }
  }
  return true;
}

// ------------------------------------------------------------ Satisfaction & contradiction checks



export function firstUnsatisfiedDetourOnClose(P, st, closingEdge) {
  if (!P.hasDetour) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedDetour(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead (zero allocations on miss). */
export function detourContradiction(P, st) {
  if (!P.hasDetour) return null;
  const e = st.e;
  const list = P.detour;
  for (let k = 0; k < list.length; k++) {
    const dt = list[k];
    const cells = dt.cells;
    let forcedTurns = 0, undecided = 0, dead = false;
    for (let idx = 0; idx < cells.length; idx++) {
      const pm = cellPairMask(P, e, cells[idx]);
      if (pm === 0) { dead = true; break; }
      if ((pm & 0x03) === 0) forcedTurns++;
      else if ((pm & 0x3C) !== 0) undecided++;
    }
    if (dead || forcedTurns > dt.n || forcedTurns + undecided < dt.n) {
      return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(cells) };
    }
    const nPar = dt.n & 1;
    let hOn = 0, hUnk = 0, hU0 = -1, hU1 = -1;
    const bh = dt.borderH;
    for (let i = 0; i < bh.length; i++) {
      const x = bh[i], v = e[x];
      if (v === E_ON) hOn++;
      else if (v === E_UNKNOWN) {
        if (hUnk === 0) hU0 = x;
        else if (hUnk === 1) hU1 = x;
        hUnk++;
      }
    }
    if (hUnk === 0 && (hOn & 1) !== nPar) {
      return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(cells), parity: true };
    }
    if (hUnk === 2) {
      const u0 = borderInnerCell(P, dt.regId, hU0);
      if (u0 === borderInnerCell(P, dt.regId, hU1)) {
        const wantTurn = (hOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u0);
        if ((wantTurn ? (pm & 0x3C) : (pm & 0x03)) === 0) {
          return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(cells), parity: true };
        }
      }
    }
    let vOn = 0, vUnk = 0, vU0 = -1, vU1 = -1;
    const bv = dt.borderV;
    for (let i = 0; i < bv.length; i++) {
      const x = bv[i], v = e[x];
      if (v === E_ON) vOn++;
      else if (v === E_UNKNOWN) {
        if (vUnk === 0) vU0 = x;
        else if (vUnk === 1) vU1 = x;
        vUnk++;
      }
    }
    if (vUnk === 0 && (vOn & 1) !== nPar) {
      return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(cells), parity: true };
    }
    if (vUnk === 2) {
      const u0 = borderInnerCell(P, dt.regId, vU0);
      if (u0 === borderInnerCell(P, dt.regId, vU1)) {
        const wantTurn = (vOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u0);
        if ((wantTurn ? (pm & 0x3C) : (pm & 0x03)) === 0) {
          return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(cells), parity: true };
        }
      }
    }
  }
  return null;
}

// Reusable scratch buffers for Detour rules (zero per-trial allocations on miss)
const dtSaved = [];
let dtBaseState = new Uint8Array(0);
let dtTouchStamp = new Int32Array(0);
let dtTouchGen = 0;
const dtTouched = [];
const dtSetsTmp = [];

/** Zero-allocation check for H/V border-crossing parity failure on Detour region `dt`. */
function detourBorderParityFail(e, dt) {
  const nPar = dt.n & 1;
  const bh = dt.borderH;
  let hOn = 0, hUnk = 0;
  for (let i = 0; i < bh.length; i++) {
    const v = e[bh[i]];
    if (v === E_ON) hOn++;
    else if (v === E_UNKNOWN) { hUnk = 1; break; }
  }
  if (!hUnk && (hOn & 1) !== nPar) return 'horizontal';
  const bv = dt.borderV;
  let vOn = 0, vUnk = 0;
  for (let i = 0; i < bv.length; i++) {
    const v = e[bv[i]];
    if (v === E_ON) vOn++;
    else if (v === E_UNKNOWN) { vUnk = 1; break; }
  }
  if (!vUnk && (vOn & 1) !== nPar) return 'vertical';
  return null;
}

// ------------------------------------------------------------ Human-style Detour rules

/** Beginner (weight 3): Region already has all `n` turns -> remaining undecided dots must go straight. */
export function findDetourStraight(P, st, opts = null) {
  if (!P.hasDetour) return [];
  const e = st.e;
  const emit = opts && opts.emit;
  const out = [];
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const cells = dt.cells;
    let forcedTurns = 0, undecided = 0, dead = false;
    for (let idx = 0; idx < cells.length; idx++) {
      const pm = cellPairMask(P, e, cells[idx]);
      if (pm === 0) { dead = true; break; }
      if ((pm & 0x03) === 0) forcedTurns++;
      else if ((pm & 0x3C) !== 0) undecided++;
    }
    if (dead || forcedTurns !== dt.n || undecided === 0) continue;
    for (let idx = 0; idx < cells.length; idx++) {
      const cell = cells[idx];
      const pm = cellPairMask(P, e, cell);
      const sm = pm & 0x03;
      if (sm === 0 || (pm & 0x3C) === 0) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, sm, sets)) {
        const info = { dtIdx: k, regId: dt.regId, n: dt.n, cell, anchor: cells[0], area: Array.from(cells) };
        if (emit) {
          const step = emit('detourStraight', sets, info);
          if (step) return step;
        } else {
          out.push({ sets, info });
        }
      }
    }
  }
  return emit ? null : out;
}

/** Beginner (weight 3): Region needs every remaining undecided dot to turn 90°. */
export function findDetourAllTurn(P, st, opts = null) {
  if (!P.hasDetour) return [];
  const e = st.e;
  const emit = opts && opts.emit;
  const out = [];
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const cells = dt.cells;
    let forcedTurns = 0, undecided = 0, dead = false;
    for (let idx = 0; idx < cells.length; idx++) {
      const pm = cellPairMask(P, e, cells[idx]);
      if (pm === 0) { dead = true; break; }
      if ((pm & 0x03) === 0) forcedTurns++;
      else if ((pm & 0x3C) !== 0) undecided++;
    }
    if (dead || forcedTurns + undecided !== dt.n || undecided === 0) continue;
    for (let idx = 0; idx < cells.length; idx++) {
      const cell = cells[idx];
      const pm = cellPairMask(P, e, cell);
      const tm = pm & 0x3C;
      if ((pm & 0x03) === 0 || tm === 0) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, tm, sets)) {
        const info = { dtIdx: k, regId: dt.regId, n: dt.n, cell, anchor: cells[0], area: Array.from(cells) };
        if (emit) {
          const step = emit('detourAllTurn', sets, info);
          if (step) return step;
        } else {
          out.push({ sets, info });
        }
      }
    }
  }
  return emit ? null : out;
}

/** Apply `e[x] = val` plus 1-step degree-2 completion (fullCell / forcedExits) on `x`'s endpoints. */
function applyEndpointDegree2(P, e, x, val, saved) {
  const { ed, edgeA, edgeB } = P;
  saved.push(x);
  e[x] = val;
  const u = edgeA[x], v = edgeB[x];
  for (let t = 0; t < 2; t++) {
    const w = t === 0 ? u : v;
    const w4 = w * 4;
    let on = 0, unk = 0;
    for (let d = 0; d < 4; d++) {
      const ex = ed[w4 + d];
      if (ex < 0) continue;
      if (e[ex] === E_ON) on++;
      else if (e[ex] === E_UNKNOWN) unk++;
    }
    if (on > 2 || on + unk < 2) return false;
    if (on === 2 && unk > 0) {
      for (let d = 0; d < 4; d++) {
        const ex = ed[w4 + d];
        if (ex >= 0 && e[ex] === E_UNKNOWN) {
          saved.push(ex);
          e[ex] = E_OFF;
        }
      }
    } else if (on + unk === 2 && unk > 0) {
      for (let d = 0; d < 4; d++) {
        const ex = ed[w4 + d];
        if (ex >= 0 && e[ex] === E_UNKNOWN) {
          saved.push(ex);
          e[ex] = E_ON;
        }
      }
    }
  }
  return true;
}

/** Check if any cell in `cells` has degree > 2 or fewer than 2 available exits. */
function findStrandedCell(P, e, cells) {
  const ed = P.ed;
  for (let i = 0; i < cells.length; i++) {
    const w = cells[i];
    const w4 = w * 4;
    let on = 0, unk = 0;
    for (let d = 0; d < 4; d++) {
      const ex = ed[w4 + d];
      if (ex < 0) continue;
      if (e[ex] === E_ON) on++;
      else if (e[ex] === E_UNKNOWN) unk++;
    }
    if (on > 2 || on + unk < 2) return w;
  }
  return -1;
}

/**
 * Hard (weight 27): An edge touching a Detour region (internal or border) cannot be drawn (or crossed out)
 * if doing so — including immediate degree-2 completion (fullCell / forcedExits) on its endpoint(s) — forces
 * too many turns (exceeding n), too many straight dots (leaving too few turns), or an invalid H/V border parity.
 */
export function findDetourEdgeCount(P, st, opts = null) {
  if (!P.hasDetour) return [];
  const { edgeA, edgeB, regionOf } = P;
  const e = st.e;
  const emit = opts && opts.emit;
  const out = [];
  if (dtBaseState.length < P.N) dtBaseState = new Uint8Array(P.N);
  if (dtTouchStamp.length < P.N) dtTouchStamp = new Int32Array(P.N);

  const testEdgeVal = (dt, baseFT, baseUndec, baseHUnk, baseVUnk, x, val) => {
    dtSaved.length = 0;
    const okDeg = applyEndpointDegree2(P, e, x, val, dtSaved);
    let dead = !okDeg;
    let forcedTurns = baseFT;
    let undecided = baseUndec;
    const regId = dt.regId;
    if (!dead) {
      if (++dtTouchGen === 0x7fffffff) { dtTouchStamp.fill(0); dtTouchGen = 1; }
      const tGen = dtTouchGen;
      for (let j = 0; j < dtSaved.length; j++) {
        const ex = dtSaved[j];
        for (let t = 0; t < 2; t++) {
          const w = t === 0 ? edgeA[ex] : edgeB[ex];
          if (regionOf[w] !== regId || dtTouchStamp[w] === tGen) continue;
          dtTouchStamp[w] = tGen;
          const pm = cellPairMask(P, e, w);
          if (pm === 0) { dead = true; break; }
          const oldSt = dtBaseState[w];
          const newSt = (pm & 0x03) === 0 ? 2 : ((pm & 0x3C) !== 0 ? 1 : 0);
          if (newSt !== oldSt) {
            if (oldSt === 2) forcedTurns--;
            else if (oldSt === 1) undecided--;
            if (newSt === 2) forcedTurns++;
            else if (newSt === 1) undecided++;
          }
        }
        if (dead) break;
      }
    }
    let hit = null;
    if (!dead) {
      const cells = dt.cells;
      if (forcedTurns > dt.n) {
        const turned = [];
        for (let idx = 0; idx < cells.length; idx++) {
          const c = cells[idx];
          if (dtBaseState[c] === 1 && (cellPairMask(P, e, c) & 0x03) === 0) turned.push(c);
        }
        hit = { reason: 'tooManyTurns', affected: turned };
      } else if (forcedTurns + undecided < dt.n) {
        const straight = [];
        for (let idx = 0; idx < cells.length; idx++) {
          const c = cells[idx];
          if (dtBaseState[c] === 1 && (cellPairMask(P, e, c) & 0x3C) === 0) straight.push(c);
        }
        hit = { reason: 'tooFewTurns', affected: straight };
      } else if (baseHUnk <= dtSaved.length || baseVUnk <= dtSaved.length) {
        const parityAxis = detourBorderParityFail(e, dt);
        if (parityAxis) {
          const u = regionOf[edgeA[x]] === regId ? edgeA[x] : edgeB[x];
          hit = { reason: 'parity', axis: parityAxis, affected: [u] };
        }
      }
    }
    for (let j = dtSaved.length - 1; j >= 0; j--) e[dtSaved[j]] = E_UNKNOWN;
    return hit;
  };

  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const cells = dt.cells;
    let forcedTurns = 0, undecided = 0, dead = false;
    for (let idx = 0; idx < cells.length; idx++) {
      const c = cells[idx];
      const pm = cellPairMask(P, e, c);
      if (pm === 0) { dead = true; break; }
      const canStr = (pm & 0x03) !== 0;
      const canTurn = (pm & 0x3C) !== 0;
      if (!canStr) { forcedTurns++; dtBaseState[c] = 2; }
      else if (canTurn) { undecided++; dtBaseState[c] = 1; }
      else dtBaseState[c] = 0;
    }
    if (dead) continue;
    const remTurns = dt.n - forcedTurns;
    const remStraights = forcedTurns + undecided - dt.n;
    if (remTurns < 0 || remStraights < 0) continue;

    let baseHUnk = 0;
    const bh = dt.borderH;
    for (let i = 0; i < bh.length; i++) if (e[bh[i]] === E_UNKNOWN) baseHUnk++;
    let baseVUnk = 0;
    const bv = dt.borderV;
    for (let i = 0; i < bv.length; i++) if (e[bv[i]] === E_UNKNOWN) baseVUnk++;

    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? dt.innerEdges : dt.borderEdges;
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        if (e[x] !== E_UNKNOWN) continue;
        const badOn = testEdgeVal(dt, forcedTurns, undecided, baseHUnk, baseVUnk, x, E_ON);
        const badOff = testEdgeVal(dt, forcedTurns, undecided, baseHUnk, baseVUnk, x, E_OFF);
        if (badOn && !badOff) {
          const aff = badOn.affected;
          const sets = [['e', x, E_OFF]];
          const info = {
            dtIdx: k, regId: dt.regId, n: dt.n, edge: x,
            a: aff[0] ?? edgeA[x], b: aff[1] ?? edgeB[x], affected: aff,
            cell: aff[0] ?? (regionOf[edgeA[x]] === dt.regId ? edgeA[x] : edgeB[x]),
            anchor: dt.cells[0], reason: badOn.reason, axis: badOn.axis, forcedVal: E_OFF,
            area: Array.from(dt.cells),
          };
          if (emit) {
            const step = emit('detourEdgeCount', sets, info);
            if (step) return step;
          } else {
            out.push({ sets, info });
          }
        } else if (badOff && !badOn) {
          const aff = badOff.affected;
          const sets = [['e', x, E_ON]];
          const info = {
            dtIdx: k, regId: dt.regId, n: dt.n, edge: x,
            a: aff[0] ?? edgeA[x], b: aff[1] ?? edgeB[x], affected: aff,
            cell: aff[0] ?? (regionOf[edgeA[x]] === dt.regId ? edgeA[x] : edgeB[x]),
            anchor: dt.cells[0], reason: badOff.reason, axis: badOff.axis, forcedVal: E_ON,
            area: Array.from(dt.cells),
          };
          if (emit) {
            const step = emit('detourEdgeCount', sets, info);
            if (step) return step;
          } else {
            out.push({ sets, info });
          }
        }
      }
    }
  }
  return emit ? null : out;
}

/**
 * Hard (weight 32): Single-region Detour quota saturation (`detourQuotaConflict`):
 * When a Detour region has only 1 remaining turn (or 1 remaining straight dot), testing an edge touching
 * the region that uses up that last turn (forcing all remaining dots straight) or last straight (forcing
 * all remaining dots to turn 90°) immediately breaks the region's count/parity or strands an adjacent dot.
 */
export function findDetourQuotaConflict(P, st) {
  if (!P.hasDetour) return [];
  const { edgeA, edgeB, regionOf } = P;
  const e = st.e;
  const out = [];
  if (dtTouchStamp.length < P.N) dtTouchStamp = new Int32Array(P.N);

  const testEdgeQuota = (dt, x, val) => {
    dtSaved.length = 0;
    const restore = () => { for (let j = dtSaved.length - 1; j >= 0; j--) e[dtSaved[j]] = E_UNKNOWN; };
    if (!applyEndpointDegree2(P, e, x, val, dtSaved)) { restore(); return null; }

    const cells = dt.cells;
    let forcedTurns = 0, undecided = 0, dead = false;
    for (let idx = 0; idx < cells.length; idx++) {
      const pm = cellPairMask(P, e, cells[idx]);
      if (pm === 0) { dead = true; break; }
      if ((pm & 0x03) === 0) forcedTurns++;
      else if ((pm & 0x3C) !== 0) undecided++;
    }
    if (dead || forcedTurns > dt.n || forcedTurns + undecided < dt.n || undecided === 0) {
      restore();
      return null;
    }
    const forceStraight = forcedTurns === dt.n;
    const forceTurn = forcedTurns + undecided === dt.n;
    if (!forceStraight && !forceTurn) { restore(); return null; }

    const forcedCells = [];
    if (++dtTouchGen === 0x7fffffff) { dtTouchStamp.fill(0); dtTouchGen = 1; }
    const tGen = dtTouchGen;
    dtTouched.length = 0;
    let conflict = false;
    for (let idx = 0; idx < cells.length; idx++) {
      const c = cells[idx];
      const pm = cellPairMask(P, e, c);
      if (pm === 0) { conflict = true; break; }
      const sub = forceStraight ? (pm & 0x03) : (pm & 0x3C);
      const other = forceStraight ? (pm & 0x3C) : (pm & 0x03);
      if (sub === 0 || other === 0) continue;
      dtSetsTmp.length = 0;
      if (forcedEdgesForMask(P, e, c, sub, dtSetsTmp)) {
        forcedCells.push(c);
        for (let si = 0; si < dtSetsTmp.length; si++) {
          const ex = dtSetsTmp[si][1], ev = dtSetsTmp[si][2];
          if (e[ex] === E_UNKNOWN) {
            dtSaved.push(ex);
            e[ex] = ev;
            const ea = edgeA[ex], eb = edgeB[ex];
            if (dtTouchStamp[ea] !== tGen) { dtTouchStamp[ea] = tGen; dtTouched.push(ea); }
            if (dtTouchStamp[eb] !== tGen) { dtTouchStamp[eb] = tGen; dtTouched.push(eb); }
          } else if (e[ex] !== ev) {
            conflict = true;
            break;
          }
        }
        if (conflict) break;
      }
    }
    if (!forcedCells.length && !conflict) { restore(); return null; }

    let fail = null;
    if (conflict) {
      fail = { failKind: 'count', forcedCells };
    } else {
      const strand = findStrandedCell(P, e, dtTouched);
      if (strand >= 0) {
        fail = { failKind: 'strand', strandCell: strand, forcedCells };
      } else {
        let ft2 = 0, u2 = 0, d2 = false;
        for (let idx = 0; idx < cells.length; idx++) {
          const pm = cellPairMask(P, e, cells[idx]);
          if (pm === 0) { d2 = true; break; }
          if ((pm & 0x03) === 0) ft2++;
          else if ((pm & 0x3C) !== 0) u2++;
        }
        if (d2 || ft2 > dt.n || ft2 + u2 < dt.n) {
          fail = { failKind: 'count', forcedCells };
        } else if (detourBorderParityFail(e, dt)) {
          fail = { failKind: 'parity', forcedCells };
        }
      }
    }
    restore();
    return fail ? { ...fail, mode: forceStraight ? 'lastTurn' : 'lastStraight' } : null;
  };

  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const cells = dt.cells;
    let baseFT = 0, baseUndec = 0, baseDead = false;
    for (let idx = 0; idx < cells.length; idx++) {
      const pm = cellPairMask(P, e, cells[idx]);
      if (pm === 0) { baseDead = true; break; }
      if ((pm & 0x03) === 0) baseFT++;
      else if ((pm & 0x3C) !== 0) baseUndec++;
    }
    if (baseDead) continue;
    const remTurns = dt.n - baseFT;
    const remStraights = baseFT + baseUndec - dt.n;
    if (remTurns !== 1 && remStraights !== 1) continue;

    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? dt.innerEdges : dt.borderEdges;
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        if (e[x] !== E_UNKNOWN) continue;
        const badOn = testEdgeQuota(dt, x, E_ON);
        const badOff = testEdgeQuota(dt, x, E_OFF);
        const hit = badOn && !badOff ? { ...badOn, forcedVal: E_OFF } : (badOff && !badOn ? { ...badOff, forcedVal: E_ON } : null);
        if (!hit) continue;
        const focusCell = hit.forcedCells[0] ?? (regionOf[edgeA[x]] === dt.regId ? edgeA[x] : edgeB[x]);
        out.push({
          sets: [['e', x, hit.forcedVal]],
          info: {
            dtIdx: k,
            regId: dt.regId,
            n: dt.n,
            edge: x,
            cell: focusCell,
            forcedCells: hit.forcedCells,
            strandCell: hit.strandCell ?? -1,
            mode: hit.mode,
            failKind: hit.failKind,
            forcedVal: hit.forcedVal,
            anchor: dt.cells[0],
            area: Array.from(dt.cells),
          },
        });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 16): Exact Detour Turn-Parity Theorem.
 * Every 90° turn inside a Detour region flips between horizontal and vertical, so the number of
 * horizontal border crossings (and independently vertical border crossings) always has the same
 * parity (even/odd) as the region's turn count n.
 */
export function findDetourTurnParity(P, st) {
  if (!P.hasDetour) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const bp = analyzeDetourBorderParity(e, dt);
    const nPar = dt.n & 1;

    // 1. Single unknown horizontal or vertical border edge -> directly pinned by parity
    if (bp.hUnk === 1) {
      const wantOn = (bp.hOn & 1) !== nPar;
      const x = bp.hU0;
      const u = borderInnerCell(P, dt.regId, x);
      out.push({
        sets: [['e', x, wantOn ? E_ON : E_OFF]],
        info: {
          dtIdx: k, regId: dt.regId, n: dt.n, mode: 'singleEdge', axis: 'horizontal',
          onCount: bp.hOn, edge: x, cell: u, anchor: dt.cells[0], area: Array.from(dt.cells),
        },
      });
    }
    if (bp.vUnk === 1) {
      const wantOn = (bp.vOn & 1) !== nPar;
      const x = bp.vU0;
      const u = borderInnerCell(P, dt.regId, x);
      out.push({
        sets: [['e', x, wantOn ? E_ON : E_OFF]],
        info: {
          dtIdx: k, regId: dt.regId, n: dt.n, mode: 'singleEdge', axis: 'vertical',
          onCount: bp.vOn, edge: x, cell: u, anchor: dt.cells[0], area: Array.from(dt.cells),
        },
      });
    }

    // 2. Two unknown H- or V-border edges on the SAME dot -> parity forces that dot straight vs. turn
    if (bp.hUnk === 2) {
      const u = borderInnerCell(P, dt.regId, bp.hU0);
      if (u === borderInnerCell(P, dt.regId, bp.hU1)) {
        const wantTurn = (bp.hOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u);
        const sub = wantTurn ? (pm & 0x3C) : (pm & 0x03);
        const sets = [];
        if (sub !== 0 && forcedEdgesForMask(P, e, u, sub, sets)) {
          out.push({
            sets,
            info: {
              dtIdx: k, regId: dt.regId, n: dt.n, mode: 'sameCell', axis: 'horizontal',
              onCount: bp.hOn, wantTurn, cell: u, anchor: dt.cells[0], area: Array.from(dt.cells),
            },
          });
        }
      }
    }
    if (bp.vUnk === 2) {
      const u = borderInnerCell(P, dt.regId, bp.vU0);
      if (u === borderInnerCell(P, dt.regId, bp.vU1)) {
        const wantTurn = (bp.vOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u);
        const sub = wantTurn ? (pm & 0x3C) : (pm & 0x03);
        const sets = [];
        if (sub !== 0 && forcedEdgesForMask(P, e, u, sub, sets)) {
          out.push({
            sets,
            info: {
              dtIdx: k, regId: dt.regId, n: dt.n, mode: 'sameCell', axis: 'vertical',
              onCount: bp.vOn, wantTurn, cell: u, anchor: dt.cells[0], area: Array.from(dt.cells),
            },
          });
        }
      }
    }
  }
  return out;
}

export function findEasyDetourStep(P, st, tryEmit) {
  const s1 = findDetourStraight(P, st, { emit: tryEmit });
  if (s1) return s1;
  return findDetourAllTurn(P, st, { emit: tryEmit });
}

export function findMediumDetourStep(P, st, tryEmit) {
  const s1 = findDetourEdgeCount(P, st, { emit: tryEmit });
  if (s1) return s1;
  for (const h of findDetourTurnParity(P, st)) {
    const step = tryEmit('detourTurnParity', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

const DETOUR_RULES = [
  {
    id: 'detourStraight',
    tier: 'Beginner',
    weight: 3,
    find: findDetourStraight,
    label: 'once a Detour region already has all n of its turns (including any 0-turn region), every remaining dot in that region must go straight',
  },
  {
    id: 'detourAllTurn',
    tier: 'Beginner',
    weight: 3,
    find: findDetourAllTurn,
    label: 'when the number of remaining undecided dots in a Detour region equals the turns still needed, every remaining dot must make a 90° turn',
  },
  {
    id: 'detourEdgeCount',
    tier: 'Hard',
    weight: 27,
    find: findDetourEdgeCount,
    label: 'an edge touching a Detour region cannot be drawn (or crossed out) if doing so forces too many dots to turn (exceeding n), too many to go straight (leaving too few turns), or an invalid border-crossing parity',
  },
  {
    id: 'detourQuotaConflict',
    tier: 'Hard',
    weight: 32,
    find: findDetourQuotaConflict,
    label: 'using a Detour region’s last remaining turn (or last straight dot) forces its other undecided dots straight (or to turn), immediately breaking the region or stranding an adjacent dot',
  },
  {
    id: 'detourTurnParity',
    tier: 'Medium',
    weight: 16,
    find: findDetourTurnParity,
    label: 'every 90° turn inside a Detour region swaps horizontal and vertical directions, so the number of horizontal border crossings (and vertical border crossings) always has the same even/odd parity as n',
  },
];

// ------------------------------------------------------------ Explanations

function explainDetourStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, joinList, roles, nudgeRoles }) {
  if (!rule.startsWith('detour')) return null;
  const act = describeMarks(P, targets);

  if (rule === 'detourStraight') {
    const loc = cellName(P, info.cell);
    const intro = info.n === 0
      ? `The Detour 0 region allows no turns`
      : `The Detour ${info.n} region already has all ${info.n} ${info.n === 1 ? 'turn' : 'turns'}`;
    return {
      text: `${intro}, so the loop must go straight through ${loc}: ${act}.`,
      nudge: `Look at the highlighted Detour ${info.n} region.`,
    };
  }
  if (rule === 'detourAllTurn') {
    const loc = cellName(P, info.cell);
    const dt = P.detour[info.dtIdx];
    const intro = dt && info.n === dt.cells.length
      ? `Every dot in the Detour ${info.n} region must turn 90°`
      : `Every remaining undecided dot in the Detour ${info.n} region must turn 90°`;
    return {
      text: `${intro}, so the loop must turn at ${loc}: ${act}.`,
      nudge: `Look at the highlighted Detour ${info.n} region.`,
    };
  }
  if (rule === 'detourEdgeCount') {
    const en = edgeName(P, info.edge);
    const aff = (info.affected && info.affected.length >= 2) ? info.affected : [info.a, info.b];
    const names = aff.map((c) => cellName(P, c));
    const group = names.length === 2 ? `both ${names[0]} and ${names[1]}` : joinList(names);
    const hypo = info.forcedVal === E_OFF ? `If ${en} were drawn` : `If ${en} were crossed out`;
    if (info.reason === 'parity') {
      const parWord = (info.n & 1) ? 'odd' : 'even';
      return {
        text: `${hypo}, the Detour ${info.n} region would be left with the wrong (${info.axis}) border-crossing parity (must be ${parWord}): ${act}.`,
        nudge: `Check the ${info.axis} border-crossing parity of the highlighted Detour ${info.n} region.`,
      };
    }
    const why = info.reason === 'tooManyTurns'
      ? `${group} would have to turn, exceeding the region's Detour ${info.n}`
      : `${group} would go straight, leaving too few turns for the region's Detour ${info.n}`;
    return {
      text: `${hypo}, ${why}: ${act}.`,
      nudge: `Look inside the highlighted Detour ${info.n} region around ${joinList(names)}.`,
    };
  }
  if (rule === 'detourQuotaConflict') {
    const en = edgeName(P, info.edge);
    const fcs = (info.forcedCells || []).slice(0, 3);
    if (roles) {
      for (const c of fcs) { roles.focus.push(c); nudgeRoles?.focus.push(c); }
      if (info.strandCell >= 0) roles.problem.push(info.strandCell);
    }
    const fNames = fcs.length ? joinList(fcs.map((c) => cellName(P, c))) : 'its remaining dots';
    const hypo = info.forcedVal === E_OFF ? `If ${en} were drawn` : `If ${en} were crossed out`;
    const sat = info.mode === 'lastTurn'
      ? `use the Detour ${info.n} region’s last turn and force ${fNames} straight`
      : `use the Detour ${info.n} region’s last straight dot and force ${fNames} to turn`;
    const outcome = info.failKind === 'strand' && info.strandCell >= 0
      ? `stranding ${cellName(P, info.strandCell)} with fewer than two exits`
      : `leaving the Detour ${info.n} region unable to make ${info.n} ${info.n === 1 ? 'turn' : 'turns'}`;
    return {
      text: `${hypo}, it would ${sat}, ${outcome}: ${act}.`,
      nudge: `Look at the highlighted Detour ${info.n} region — what happens if ${en} uses up its last ${info.mode === 'lastTurn' ? 'turn' : 'straight dot'}?`,
    };
  }
  if (rule === 'detourTurnParity') {
    const parWord = (info.n & 1) ? 'odd' : 'even';
    const curWord = info.onCount === 0 ? '0' : String(info.onCount);
    if (info.mode === 'singleEdge') {
      return {
        text: `Because every 90° turn swaps horizontal and vertical, the Detour ${info.n} region must have an ${parWord} number of ${info.axis} border crossings (currently ${curWord} with one open): ${act}.`,
        nudge: `Count the ${info.axis} border crossings of the highlighted Detour ${info.n} region (even/odd must match ${info.n}).`,
      };
    }
    const loc = cellName(P, info.cell);
    const must = info.wantTurn ? `must turn 90° (using 1 ${info.axis} border crossing)` : `must go straight (using 0 or 2 ${info.axis} border crossings)`;
    return {
      text: `The Detour ${info.n} region needs an ${parWord} number of ${info.axis} border crossings (currently ${curWord}) and its only two open ones meet at ${loc}, so ${loc} ${must}: ${act}.`,
      nudge: `Count the ${info.axis} border crossings of the highlighted Detour ${info.n} region around ${loc}.`,
    };
  }
  return null;
}

function describeDetourChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('detour')) return null;
  const act = formatChainEdgeSets(P, sets, edgeName, joinList);
  if (rule === 'detourStraight') return `the Detour ${info.n} region forces ${cellName(P, info.cell)} straight (${act})`;
  if (rule === 'detourAllTurn') return `the Detour ${info.n} region forces ${cellName(P, info.cell)} to turn (${act})`;
  if (rule === 'detourEdgeCount') return `the Detour ${info.n} turn count ${act}`;
  if (rule === 'detourQuotaConflict') return `the Detour ${info.n} quota ${act}`;
  if (rule === 'detourTurnParity') return `the Detour ${info.n} ${info.axis} border-crossing parity ${act}`;
  return null;
}

export const detourRules = {
  docSection: {
    id: 'variant-detour',
    title: 'Detour',
    icon: '↪️',
    summaryMd: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit **every dot** (Simple Loop). A corner number in a region tells the exact number of **90° turns** the loop makes at dots inside that region (unnumbered regions can have any number of turns).',
    summaryHtml: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit <b>every dot</b> (Simple Loop). A corner number in a region tells the exact number of <b>90° turns</b> the loop makes at dots inside that region (unnumbered regions can have any number of turns).',
  },
  auditLabel: 'Detour regions',
  auditSeed: 92345,
  auditRaw(raw) {
    if (!raw.detour || !raw.detour.length) return null;
    if (!raw.regions || raw.regions.length !== raw.rows * raw.cols) return 'detour requires valid regions partition';
    const counts = new Map();
    for (const rid of raw.regions) if (rid >= 0) counts.set(rid, (counts.get(rid) || 0) + 1);
    const seenReg = new Set();
    for (const dt of raw.detour) {
      if (!Number.isInteger(dt.r) || !Number.isInteger(dt.c) || dt.r < 0 || dt.r >= raw.rows || dt.c < 0 || dt.c >= raw.cols) {
        return 'detour clue outside board';
      }
      const rid = raw.regions[dt.r * raw.cols + dt.c];
      if (rid < 0) return 'detour clue on void cell';
      if (seenReg.has(rid)) return 'duplicate detour clue on same region';
      seenReg.add(rid);
      const sz = counts.get(rid) || 0;
      if (!Number.isInteger(dt.n) || dt.n < 0 || dt.n > sz) return `bad detour number ${dt.n} for region size ${sz}`;
    }
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const dt of P.detour) {
      const tx = (vx(dt.c) - S * 0.31).toFixed(1);
      const ty = (vy(dt.r) - S * 0.30).toFixed(1);
      const fs = (S * (dt.n >= 10 ? 0.25 : 0.29)).toFixed(1);
      g += `<text x="${tx}" y="${ty}" font-size="${fs}" font-weight="700" fill="#0f172a" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${dt.n}</text>`;
    }
    return g;
  },
  rules: DETOUR_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedDetourOnClose,
  explain: explainDetourStep,
  describeChainStep: describeDetourChainStep,
  vertexParity(P, st = null) {
    if (!P.hasDetour) return null;
    const straight = [], turn = [];
    const { cols } = P;
    const e = st ? st.e : null;
    for (let k = 0; k < P.detour.length; k++) {
      const dt = P.detour[k];
      if (dt.n === 0) {
        for (let i = 0; i < dt.cells.length; i++) {
          const cell = dt.cells[i];
          straight.push({ cell, r: (cell / cols) | 0, c: cell % cols, reason: { kind: 'detourStraightDiag', cell } });
        }
      } else if (dt.n === dt.cells.length) {
        for (let i = 0; i < dt.cells.length; i++) {
          const cell = dt.cells[i];
          turn.push({ cell, r: (cell / cols) | 0, c: cell % cols, kind: 'detourTurnDiag' });
        }
      } else if (e) {
        const a = analyzeDetourRegion(P, e, dt);
        if (a.dead || a.forcedTurns > dt.n || a.forcedTurns + a.undecided < dt.n || a.undecided === 0) continue;
        if (a.forcedTurns === dt.n) {
          for (let i = 0; i < dt.cells.length; i++) {
            const cell = dt.cells[i];
            const pm = cellPairMask(P, e, cell);
            if ((pm & 0x03) !== 0 && (pm & 0x3C) !== 0) {
              straight.push({ cell, r: (cell / cols) | 0, c: cell % cols, reason: { kind: 'detourStraightDiag', cell } });
            }
          }
        } else if (a.forcedTurns + a.undecided === dt.n) {
          for (let i = 0; i < dt.cells.length; i++) {
            const cell = dt.cells[i];
            const pm = cellPairMask(P, e, cell);
            if ((pm & 0x03) !== 0 && (pm & 0x3C) !== 0) {
              turn.push({ cell, r: (cell / cols) | 0, c: cell % cols, kind: 'detourTurnDiag' });
            }
          }
        }
      }
    }
    if (!straight.length && !turn.length) return null;
    return { straight, turn };
  },
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT }) {
    if (reason.kind === 'detourStraightDiag') {
      return `flipping diagonally across straight Detour dot ${cellName(P, reason.cell)} makes ${dst} ${col}`;
    }
    if (reason.kind === 'detourTurnDiag') {
      const cn = cellName(P, reason.cell);
      if (reason.from && reason.from.length === 2) {
        const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
        const [u, v] = reason.from;
        const rel = reason.sameKnown ? 'the same side' : 'opposite sides';
        return `around turning Detour dot ${cn} (3-to-1 corner), ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
      }
      return `by the 3-to-1 corner rule at turning Detour dot ${cn}, ${dst} is ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells) {
    if (!P.hasDetour || !P.hasRegions) return null;
    const hit = clueCells.some((c) => {
      const rid = P.regionOf[c];
      if (rid < 0) return false;
      const idx = P.detourIdxByReg[rid];
      if (idx < 0) return false;
      const dt = P.detour[idx];
      return dt.n === 0 || dt.n === dt.cells.length;
    });
    if (!hit) return null;
    return {
      heading: 'Detour shading',
      nudge: 'Use Inside/Outside diagonal shading across the highlighted straight (0-turn) or turning (all-turn) Detour dots.',
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const dt = info.dtIdx !== undefined && info.dtIdx >= 0 && P.detour ? P.detour[info.dtIdx] : null;
    if (!dt) return null;
    return { label: `the Detour ${dt.n} region at ${cellName(P, dt.cells[0])}`, cells: Array.from(dt.cells) };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'detour') return null;
    const dt = P.detour && P.detour[broke.dtIdx];
    const cells = dt ? Array.from(dt.cells) : (broke.cells || []);
    const loc = cells.length ? cellName(P, cells[0]) : '?';
    return {
      text: `the Detour ${broke.n} region at ${loc} cannot make ${broke.n} ${broke.n === 1 ? 'turn' : 'turns'}`,
      cells: [],
      area: cells,
    };
  },
};
