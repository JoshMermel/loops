// Detour region turn-count constraint module (pure logic, no DOM).
//
// Rules (always paired with `fullBoard: true` / Simple Loop + `p.regions`):
//   * Each numbered region `{ r, c, n }` (CSV `r:c:DT<n>`) contains a corner number `n` (`0 <= n <= |R|`)
//     telling how many 90° turns the single closed loop makes at dots inside that region.
//   * Unnumbered regions have no turn-count constraint.
//   * Static `n === 0` (all dots straight) and `n === |R|` (all dots turn) regions expose `vertexParity`
//     hooks so Inside/Outside face-parity shading works seamlessly.

import {
  regionOutlinePath, isRegionClueEdge, symmetryRegionClues, preservesRegionClueSymmetry,
} from './_regions.js';

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;

// Six unordered direction pairs for a degree-2 vertex:
//   Straight pairs: 0 = (U,D)={0,2}, 1 = (R,L)={1,3}
//   Turn pairs:     2 = (U,R)={0,1}, 3 = (R,D)={1,2}, 4 = (D,L)={2,3}, 5 = (L,U)={3,0}
const PAIR_MASK = [
  (1 << 0) | (1 << 2),
  (1 << 1) | (1 << 3),
  (1 << 0) | (1 << 1),
  (1 << 1) | (1 << 2),
  (1 << 2) | (1 << 3),
  (1 << 3) | (1 << 0),
];

/**
 * Compute 6-bit feasible degree-2 pair mask for cell `i` under edge state `e`.
 * Bits 0..1 = straight pairs, bits 2..5 = turn pairs.
 * Returns 0 if no valid degree-2 configuration remains (dead cell).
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
    if ((pm & availMask) === pm && (onMask & ~pm) === 0) {
      mask |= (1 << p);
    }
  }
  return mask;
}

/**
 * Given a non-empty subset `subMask` of feasible pairs at cell `i`, return forced edge changes:
 *   - direction `d` present in ALL pairs of `subMask` -> `E_ON`
 *   - direction `d` absent from ALL pairs of `subMask` -> `E_OFF`
 */
function forcedEdgesForMask(P, e, i, subMask, outSets) {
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

/** Analyze a Detour region: count forced turns, undecided cells, and dead cells. */
function analyzeDetourRegion(P, e, dt) {
  const cells = dt.cells;
  let forcedTurns = 0, undecided = 0, dead = false;
  for (let idx = 0; idx < cells.length; idx++) {
    const pm = cellPairMask(P, e, cells[idx]);
    if (pm === 0) { dead = true; break; }
    const canStraight = (pm & 0x03) !== 0;
    const canTurn = (pm & 0x3C) !== 0;
    if (!canStraight) forcedTurns++;
    else if (canTurn) undecided++;
  }
  return { forcedTurns, undecided, dead };
}

/**
 * Analyze horizontal and vertical border-crossing parity for Detour region `dt`.
 * By double-counting H/V degrees over all dots in `dt`, |borderH_ON| ≡ |borderV_ON| ≡ dt.n (mod 2).
 */
function analyzeDetourBorderParity(e, dt) {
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
  return { hOn, hUnk, hU0, hU1, vOn, vUnk, vU0, vU1 };
}

/** Return the interior cell (in `regId`) of border edge `x`. */
function borderInnerCell(P, regId, x) {
  return P.regionOf[P.edgeA[x]] === regId ? P.edgeA[x] : P.edgeB[x];
}

/** True if edge `x` touches any numbered Detour region (used for lookahead frontier). */
export function isDetourEdge(P, x) {
  return Boolean(P.hasDetour && isRegionClueEdge(P, x, P.detourIdxByReg));
}

/** Attach compiled Detour structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileDetour(compiled, raw) {
  const { cols } = compiled;
  const rawList = raw.detour || [];
  if (!rawList.length || !compiled.hasRegions || compiled.regionsInvalid) {
    compiled.detour = [];
    compiled.hasDetour = false;
    compiled.detourIdxByReg = null;
    compiled.detourImpossible = Boolean(rawList.length && (!compiled.hasRegions || compiled.regionsInvalid));
    return;
  }

  const { numRegions, regionOf, regionList } = compiled;
  const idxByReg = new Int16Array(numRegions).fill(-1);
  const list = [];
  let impossible = false;

  for (let i = 0; i < rawList.length; i++) {
    const d = rawList[i];
    const cell = d.r * cols + d.c;
    const regId = cell >= 0 && cell < compiled.N ? regionOf[cell] : -1;
    if (regId < 0 || idxByReg[regId] >= 0) { impossible = true; continue; }
    const reg = regionList[regId];
    const n = d.n;
    if (!Number.isInteger(n) || n < 0 || n > reg.cells.length) impossible = true;
    const bh = [], bv = [];
    for (let j = 0; j < reg.borderEdges.length; j++) {
      const x = reg.borderEdges[j];
      if (Math.abs(compiled.edgeA[x] - compiled.edgeB[x]) === 1) bh.push(x);
      else bv.push(x);
    }
    idxByReg[regId] = list.length;
    list.push({
      r: reg.topLeftR,
      c: reg.topLeftC,
      n,
      regId,
      cells: reg.cells,
      borderEdges: reg.borderEdges,
      borderH: Int32Array.from(bh),
      borderV: Int32Array.from(bv),
      innerEdges: reg.innerEdges,
    });
  }

  compiled.detour = list;
  compiled.hasDetour = list.length > 0;
  compiled.detourIdxByReg = idxByReg;
  compiled.detourImpossible = impossible;
}

export function serializeDetour(p, parts) {
  for (const dt of p.detour || []) parts.push(`${dt.r}:${dt.c}:DT${dt.n}`);
}

export function parseDetourToken(r, c, tag, acc) {
  if (tag.length < 3 || tag[0] !== 'D' || tag[1] !== 'T') return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 0) return false;
  acc.detour.push({ r, c, n });
  return true;
}

export function symmetryDetour(p, swap, flipR, flipC) {
  return symmetryRegionClues(p, p.detour, '|DT:', (dt) => dt.n, swap, flipR, flipC);
}

export function rotateDetourCW(P) {
  const { rows } = P;
  return (P.detour || []).map((dt) => ({ r: dt.c, c: rows - 1 - dt.r, n: dt.n }));
}

// ------------------------------------------------------------ Exact propagation

/** Apply forced ON/OFF edges for non-empty subset `subMask` (pairs `pLo..pHi-1`) at `cell`. */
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
      if (!propagateMaskAtCell(ed, e, cell, sm, 0, 2, setEdge)) return false;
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
      if (!propagateMaskAtCell(ed, e, cell, tm, 2, 6, setEdge)) return false;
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
        if (!propagateMaskAtCell(ed, e, u0, sub, wantTurn ? 2 : 0, wantTurn ? 6 : 2, setEdge)) return false;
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
        if (!propagateMaskAtCell(ed, e, u0, sub, wantTurn ? 2 : 0, wantTurn ? 6 : 2, setEdge)) return false;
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

function isSingleDetourSatisfied(P, e, dt) {
  const { ed } = P;
  const cells = dt.cells;
  let turns = 0;
  for (let idx = 0; idx < cells.length; idx++) {
    const c4 = cells[idx] * 4;
    let d1 = -1, d2 = -1, deg = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (deg === 0) d1 = d;
        else if (deg === 1) d2 = d;
        deg++;
      }
    }
    if (deg !== 2) return false;
    if ((d1 ^ d2) !== 2) turns++;
  }
  return turns === dt.n;
}

export function firstUnsatisfiedDetour(P, e) {
  if (!P.hasDetour) return -1;
  for (let k = 0; k < P.detour.length; k++) {
    if (!isSingleDetourSatisfied(P, e, P.detour[k])) return k;
  }
  return -1;
}

export function isDetourSatisfied(P, e) {
  return firstUnsatisfiedDetour(P, e) < 0;
}

export function firstUnsatisfiedDetourOnClose(P, st, closingEdge) {
  if (!P.hasDetour) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedDetour(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function detourContradiction(P, st) {
  if (!P.hasDetour) return null;
  const e = st.e;
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const a = analyzeDetourRegion(P, e, dt);
    if (a.dead || a.forcedTurns > dt.n || a.forcedTurns + a.undecided < dt.n) {
      return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(dt.cells) };
    }
    const bp = analyzeDetourBorderParity(e, dt);
    const nPar = dt.n & 1;
    if ((bp.hUnk === 0 && (bp.hOn & 1) !== nPar) || (bp.vUnk === 0 && (bp.vOn & 1) !== nPar)) {
      return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(dt.cells), parity: true };
    }
    if (bp.hUnk === 2) {
      const u0 = borderInnerCell(P, dt.regId, bp.hU0);
      if (u0 === borderInnerCell(P, dt.regId, bp.hU1)) {
        const wantTurn = (bp.hOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u0);
        if ((wantTurn ? (pm & 0x3C) : (pm & 0x03)) === 0) {
          return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(dt.cells), parity: true };
        }
      }
    }
    if (bp.vUnk === 2) {
      const u0 = borderInnerCell(P, dt.regId, bp.vU0);
      if (u0 === borderInnerCell(P, dt.regId, bp.vU1)) {
        const wantTurn = (bp.vOn & 1) !== nPar;
        const pm = cellPairMask(P, e, u0);
        if ((wantTurn ? (pm & 0x3C) : (pm & 0x03)) === 0) {
          return { kind: 'detour', dtIdx: k, regId: dt.regId, n: dt.n, cells: Array.from(dt.cells), parity: true };
        }
      }
    }
  }
  return null;
}

/**
 * Live Detour clue states from player marks alone (zero false positives):
 *   - `'bad'` if `forcedTurns > n`, `forcedTurns + undecided < n`, dead cell, or impossible H/V border parity under `marks.edges` alone.
 *   - `'done'` if every dot in the region has 2 drawn loop segments and the actual 90° turn count equals `n`.
 */
export function detourStates(P, marks) {
  if (!P.hasDetour) return [];
  const { ed } = P;
  const e = marks.edges;
  return P.detour.map((dt) => {
    const a = analyzeDetourRegion(P, e, dt);
    if (a.dead || a.forcedTurns > dt.n || a.forcedTurns + a.undecided < dt.n) return 'bad';
    const bp = analyzeDetourBorderParity(e, dt);
    const nPar = dt.n & 1;
    if ((bp.hUnk === 0 && (bp.hOn & 1) !== nPar) || (bp.vUnk === 0 && (bp.vOn & 1) !== nPar)) return 'bad';
    // Check if every cell in the region has 2 drawn edges and exact turn count
    let turns = 0, allDeg2 = true;
    for (let idx = 0; idx < dt.cells.length; idx++) {
      const c4 = dt.cells[idx] * 4;
      let d1 = -1, d2 = -1, deg = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && e[x] === E_ON) {
          if (deg === 0) d1 = d;
          else if (deg === 1) d2 = d;
          deg++;
        }
      }
      if (deg !== 2) { allDeg2 = false; break; }
      if ((d1 ^ d2) !== 2) turns++;
    }
    if (allDeg2 && turns === dt.n) return 'done';
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Detour (zero spoilers):
 *   - On `n === 0` or once `n` actual 90° turns are visibly drawn in the region:
 *     any remaining dot in the region with 1 drawn edge crosses out its perpendicular exits.
 *   - On `n === |R|` (every dot must turn): any dot with 1 drawn edge crosses out its straight-ahead exit.
 */
export function autoXDetour(P, w, add) {
  if (!P.hasDetour) return;
  const { ed } = P;
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const cells = dt.cells;
    if (dt.n === cells.length) {
      // Every dot in this region must turn: mirror Masyu black-circle opposite-edge Auto-X
      for (let idx = 0; idx < cells.length; idx++) {
        const c4 = cells[idx] * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[c4 + d];
          if (x >= 0 && w[x] === 1) {
            const opp = ed[c4 + (d ^ 2)];
            if (opp >= 0 && w[opp] !== 1) add(opp);
          }
        }
      }
      continue;
    }
    let drawnTurns = 0;
    for (let idx = 0; idx < cells.length; idx++) {
      const c4 = cells[idx] * 4;
      let d1 = -1, d2 = -1, deg = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && w[x] === 1) {
          if (deg === 0) d1 = d;
          else if (deg === 1) d2 = d;
          deg++;
        }
      }
      if (deg === 2 && (d1 ^ d2) !== 2) drawnTurns++;
    }
    if (drawnTurns === dt.n) {
      // All turns already drawn -> any dot in this region with 1 drawn edge must go straight (X perpendiculars)
      for (let idx = 0; idx < cells.length; idx++) {
        const c4 = cells[idx] * 4;
        let dOn = -1, deg = 0;
        for (let d = 0; d < 4; d++) {
          const x = ed[c4 + d];
          if (x >= 0 && w[x] === 1) { dOn = d; deg++; }
        }
        if (deg === 1) {
          const p1 = ed[c4 + ((dOn + 1) & 3)];
          const p2 = ed[c4 + ((dOn + 3) & 3)];
          if (p1 >= 0 && w[p1] !== 1) add(p1);
          if (p2 >= 0 && w[p2] !== 1) add(p2);
        }
      }
    }
  }
}

// ------------------------------------------------------------ Human-style Detour rules

/** Beginner (weight 3): Region already has all `n` turns -> remaining undecided dots must go straight. */
export function findDetourStraight(P, st) {
  if (!P.hasDetour) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const a = analyzeDetourRegion(P, e, dt);
    if (a.dead || a.forcedTurns !== dt.n || a.undecided === 0) continue;
    for (let idx = 0; idx < dt.cells.length; idx++) {
      const cell = dt.cells[idx];
      const pm = cellPairMask(P, e, cell);
      const sm = pm & 0x03;
      if (sm === 0 || (pm & 0x3C) === 0) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, sm, sets)) {
        out.push({
          sets,
          info: { dtIdx: k, regId: dt.regId, n: dt.n, cell, anchor: dt.cells[0], area: Array.from(dt.cells) },
        });
      }
    }
  }
  return out;
}

/** Beginner (weight 3): Region needs every remaining undecided dot to turn 90°. */
export function findDetourAllTurn(P, st) {
  if (!P.hasDetour) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const a = analyzeDetourRegion(P, e, dt);
    if (a.dead || a.forcedTurns + a.undecided !== dt.n || a.undecided === 0) continue;
    for (let idx = 0; idx < dt.cells.length; idx++) {
      const cell = dt.cells[idx];
      const pm = cellPairMask(P, e, cell);
      const tm = pm & 0x3C;
      if ((pm & 0x03) === 0 || tm === 0) continue;
      const sets = [];
      if (forcedEdgesForMask(P, e, cell, tm, sets)) {
        out.push({
          sets,
          info: { dtIdx: k, regId: dt.regId, n: dt.n, cell, anchor: dt.cells[0], area: Array.from(dt.cells) },
        });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 9): An edge touching a Detour region (internal or border) cannot be drawn (or crossed out)
 * if doing so — including immediate degree-2 completion on its endpoint(s) inside the region — forces too many
 * turns (exceeding n) or too many straight dots (leaving too few turns).
 */
export function findDetourEdgeCount(P, st) {
  if (!P.hasDetour) return [];
  const { ed, edgeA, edgeB, regionOf } = P;
  const e = st.e;
  const out = [];
  const testEdgeVal = (dt, baseUndecided, x, val) => {
    const saved = [];
    e[x] = val;
    if (val === E_ON) {
      // Immediate degree-2 completion (fullCell) at endpoints inside this region
      const u = edgeA[x], v = edgeB[x];
      for (let t = 0; t < 2; t++) {
        const w = t === 0 ? u : v;
        if (regionOf[w] !== dt.regId) continue;
        const w4 = w * 4;
        let on = 0;
        for (let d = 0; d < 4; d++) {
          const ex = ed[w4 + d];
          if (ex >= 0 && e[ex] === E_ON) on++;
        }
        if (on === 2) {
          for (let d = 0; d < 4; d++) {
            const ex = ed[w4 + d];
            if (ex >= 0 && e[ex] === E_UNKNOWN) {
              e[ex] = E_OFF;
              saved.push(ex);
            }
          }
        }
      }
    }
    let forcedTurns = 0, undecided = 0, dead = false;
    const turned = [], straight = [];
    for (let idx = 0; idx < dt.cells.length; idx++) {
      const c = dt.cells[idx];
      const pm = cellPairMask(P, e, c);
      if (pm === 0) { dead = true; break; }
      const canStr = (pm & 0x03) !== 0;
      const canTurn = (pm & 0x3C) !== 0;
      if (!canStr) {
        forcedTurns++;
        if (baseUndecided[idx]) turned.push(c);
      } else if (canTurn) {
        undecided++;
      } else if (baseUndecided[idx]) {
        straight.push(c);
      }
    }
    for (let j = 0; j < saved.length; j++) e[saved[j]] = E_UNKNOWN;
    e[x] = E_UNKNOWN;
    if (dead) return null;
    if (forcedTurns > dt.n) return { reason: 'tooManyTurns', affected: turned };
    if (forcedTurns + undecided < dt.n) return { reason: 'tooFewTurns', affected: straight };
    return null;
  };

  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const cells = dt.cells;
    let forcedTurns = 0, undecided = 0, dead = false;
    const baseUndecided = new Uint8Array(cells.length);
    for (let idx = 0; idx < cells.length; idx++) {
      const pm = cellPairMask(P, e, cells[idx]);
      if (pm === 0) { dead = true; break; }
      const canStr = (pm & 0x03) !== 0;
      const canTurn = (pm & 0x3C) !== 0;
      if (!canStr) forcedTurns++;
      else if (canTurn) { undecided++; baseUndecided[idx] = 1; }
    }
    if (dead) continue;
    const remTurns = dt.n - forcedTurns;
    const remStraights = forcedTurns + undecided - dt.n;
    if (remTurns <= 0 || remStraights <= 0) continue;

    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? dt.innerEdges : dt.borderEdges;
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        if (e[x] !== E_UNKNOWN) continue;
        const badOn = testEdgeVal(dt, baseUndecided, x, E_ON);
        const badOff = testEdgeVal(dt, baseUndecided, x, E_OFF);
        if (badOn && !badOff) {
          const aff = badOn.affected;
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              dtIdx: k, regId: dt.regId, n: dt.n, edge: x,
              a: aff[0] ?? edgeA[x], b: aff[1] ?? edgeB[x], affected: aff,
              cell: aff[0] ?? (regionOf[edgeA[x]] === dt.regId ? edgeA[x] : edgeB[x]),
              anchor: dt.cells[0], reason: badOn.reason, forcedVal: E_OFF,
              area: Array.from(dt.cells),
            },
          });
        } else if (badOff && !badOn) {
          const aff = badOff.affected;
          out.push({
            sets: [['e', x, E_ON]],
            info: {
              dtIdx: k, regId: dt.regId, n: dt.n, edge: x,
              a: aff[0] ?? edgeA[x], b: aff[1] ?? edgeB[x], affected: aff,
              cell: aff[0] ?? (regionOf[edgeA[x]] === dt.regId ? edgeA[x] : edgeB[x]),
              anchor: dt.cells[0], reason: badOff.reason, forcedVal: E_ON,
              area: Array.from(dt.cells),
            },
          });
        }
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
  for (const h of findDetourStraight(P, st)) {
    const step = tryEmit('detourStraight', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findDetourAllTurn(P, st)) {
    const step = tryEmit('detourAllTurn', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

export function findMediumDetourStep(P, st, tryEmit) {
  for (const h of findDetourEdgeCount(P, st)) {
    const step = tryEmit('detourEdgeCount', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findDetourTurnParity(P, st)) {
    const step = tryEmit('detourTurnParity', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

export const DETOUR_RULES = [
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
    tier: 'Medium',
    weight: 9,
    find: findDetourEdgeCount,
    label: 'an edge touching a Detour region cannot be drawn (or crossed out) if doing so forces too many dots to turn (exceeding n) or too many to go straight (leaving too few turns)',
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

export function explainDetourStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, joinList }) {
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
    const why = info.reason === 'tooManyTurns'
      ? `${group} would have to turn, exceeding the region's Detour ${info.n}`
      : `${group} would go straight, leaving too few turns for the region's Detour ${info.n}`;
    return {
      text: `${hypo}, ${why}: ${act}.`,
      nudge: `Look inside the highlighted Detour ${info.n} region around ${joinList(names)}.`,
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

export function describeDetourChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('detour')) return null;
  const on = sets.filter((x) => x[2] === E_ON).map((x) => edgeName(P, x[1]));
  const off = sets.filter((x) => x[2] === E_OFF).map((x) => edgeName(P, x[1]));
  const act = [on.length ? `draws ${joinList(on)}` : '', off.length ? `blocks ${joinList(off)}` : ''].filter(Boolean).join(' and ');
  if (rule === 'detourStraight') return `the Detour ${info.n} region forces ${cellName(P, info.cell)} straight (${act})`;
  if (rule === 'detourAllTurn') return `the Detour ${info.n} region forces ${cellName(P, info.cell)} to turn (${act})`;
  if (rule === 'detourEdgeCount') return `the Detour ${info.n} turn count ${act}`;
  if (rule === 'detourTurnParity') return `the Detour ${info.n} ${info.axis} border-crossing parity ${act}`;
  return null;
}

// ------------------------------------------------------------ Variant descriptor

export const detourVariant = {
  id: 'detour',
  name: 'Detour',
  field: 'detour',
  ruleFlag: 'detourOnly',
  closeInfoKey: 'dtIdx',
  active: (P) => Boolean(P && P.hasDetour),
  stateKey: 'detourState',
  helpCardId: 'help-card-detour',
  helpClause: 'making the exact number of 90° turns shown in each numbered region',
  guideAnchor: '#variant-detour',
  hintClueLabel: 'the Detour region',
  hasHintClue: (P, rule) => Boolean(P && P.hasDetour && rule.startsWith('detour')),
  docSection: {
    id: 'variant-detour',
    title: 'Detour',
    icon: '↪️',
    summaryMd: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit **every dot** (Simple Loop). A corner number in a region tells the exact number of **90° turns** the loop makes at dots inside that region (unnumbered regions can have any number of turns).',
    summaryHtml: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit <b>every dot</b> (Simple Loop). A corner number in a region tells the exact number of <b>90° turns</b> the loop makes at dots inside that region (unnumbered regions can have any number of turns).',
  },
  compile: compileDetour,
  serialize: serializeDetour,
  parseToken: parseDetourToken,
  symmetry: symmetryDetour,
  rotateCW: rotateDetourCW,
  isSatisfied: isDetourSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedDetourOnClose,
  propagateClue: propagateDetourClue,
  clueStates: detourStates,
  autoX: autoXDetour,
  autoXIterative: false,
  rules: DETOUR_RULES,
  explain: explainDetourStep,
  describeChainStep: describeDetourChainStep,
  vertexParity(P) {
    if (!P.hasDetour) return null;
    const straight = [], turn = [];
    const { cols } = P;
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
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.detour?.length)) return null;
    return {
      id: 'detour',
      cardId: 'help-card-detour',
      icon: icon('<rect x="2" y="2" width="12" height="12" fill="none" stroke="#111" stroke-width="1.8"/><text x="5.2" y="6.2" font-size="6.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">2</text>'),
      text: 'Detour: corner number = 90° turns inside that region',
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
  preservesSymmetry(P, def, cellMap) {
    if (!P.hasDetour) return true;
    return preservesRegionClueSymmetry(P, cellMap, (r) => (P.detourIdxByReg[r] >= 0 ? P.detour[P.detourIdxByReg[r]].n : -1));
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
  badKeyPrefix: 'dt',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const ox = vx(0) - S / 2, oy = vy(0) - S / 2;
    for (let k = 0; k < P.detour.length; k++) {
      const dt = P.detour[k];
      const isBad = states[k] === 'bad' && show.has(`dt${k}`);
      if (isBad) {
        const path = regionOutlinePath(P, dt.regId, ox, oy, S, S, 4);
        if (path) g += `<path class="region-bad" d="${path}"/>`;
      }
      const st = isBad ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const tx = (vx(dt.c) - S * 0.31).toFixed(1);
      const ty = (vy(dt.r) - S * 0.30).toFixed(1);
      const fs = (S * (dt.n >= 10 ? 0.25 : 0.29)).toFixed(1);
      g += `<text class="detour-num${st}" x="${tx}" y="${ty}" font-size="${fs}">${dt.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const dt of P.detour) {
      const tx = (dt.c - 0.31).toFixed(3);
      const ty = (dt.r - 0.30).toFixed(3);
      const fs = dt.n >= 10 ? 0.27 : 0.32;
      g += `<text class="detour-num" x="${tx}" y="${ty}" font-size="${fs}" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">${dt.n}</text>`;
    }
    return g;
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
};
