// Detour region turn-count constraint module (pure logic, no DOM).
//
// Rules (always paired with `fullBoard: true` / Simple Loop + `p.regions`):
//   * Each numbered region `{ r, c, n }` (CSV `r:c:DT<n>`) contains a corner number `n` (`0 <= n <= |R|`)
//     telling how many 90° turns the single closed loop makes at dots inside that region.
//   * Unnumbered regions have no turn-count constraint.
//   * Static `n === 0` (all dots straight) and `n === |R|` (all dots turn) regions expose `vertexParity`
//     hooks so Inside/Outside face-parity shading works seamlessly.

import { regionOutlinePath } from './_regions.js';

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;

// Six unordered direction pairs for a degree-2 vertex:
//   Straight pairs: 0 = (U,D)={0,2}, 1 = (R,L)={1,3}
//   Turn pairs:     2 = (U,R)={0,1}, 3 = (R,D)={1,2}, 4 = (D,L)={2,3}, 5 = (L,U)={3,0}
const PAIR_A = [0, 1, 0, 1, 2, 3];
const PAIR_B = [2, 3, 1, 2, 3, 0];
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

/** True if edge `x` touches any numbered Detour region (used for lookahead frontier). */
export function isDetourEdge(P, x) {
  if (!P.hasDetour || !P._erOff) return false;
  const end = P._erOff[x + 1];
  for (let p = P._erOff[x]; p < end; p++) {
    if (P.detourIdxByReg[P._erData[p]] >= 0) return true;
  }
  return false;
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
    idxByReg[regId] = list.length;
    list.push({
      r: reg.topLeftR,
      c: reg.topLeftC,
      n,
      regId,
      cells: reg.cells,
      borderEdges: reg.borderEdges,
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
  const list = p.detour || [];
  if (!list.length || !p.regions || !p.regions.length) return '';
  const { rows, cols, regions } = p;
  const R = swap ? cols : rows;
  const C = swap ? rows : cols;
  const xform = (r, c) => {
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r, c];
  };
  const minCellByReg = new Map();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const rid = regions[r * cols + c];
      if (rid < 0) continue;
      const [nr, nc] = xform(r, c);
      const nidx = nr * C + nc;
      const prev = minCellByReg.get(rid);
      if (prev === undefined || nidx < prev) minCellByReg.set(rid, nidx);
    }
  }
  return '|DT:' + list.map((dt) => {
    const rid = regions[dt.r * cols + dt.c];
    const minIdx = minCellByReg.get(rid);
    const nr = (minIdx / C) | 0, nc = minIdx % C;
    return [minIdx, `${nr}:${nc}:${dt.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

export function rotateDetourCW(P) {
  const { rows } = P;
  return (P.detour || []).map((dt) => ({ r: dt.c, c: rows - 1 - dt.r, n: dt.n }));
}

// ------------------------------------------------------------ Exact propagation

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
        continue; // already counted in forcedTurns
      }
      if ((pm & 0x3C) === 0) continue; // already forced straight
      let allAnd = 0xF, anyOr = 0;
      for (let p = 0; p < 2; p++) {
        if ((sm & (1 << p)) === 0) continue;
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
    }
    return true;
  }

  // Case 2: all remaining undecided cells must turn 90°
  if (forcedTurns + undecided === n && undecided > 0) {
    for (let idx = 0; idx < cells.length; idx++) {
      const cell = cells[idx];
      const pm = cellPairMask(P, e, cell);
      const tm = pm & 0x3C;
      if ((pm & 0x03) === 0 || tm === 0) continue; // already decided
      let allAnd = 0xF, anyOr = 0;
      for (let p = 2; p < 6; p++) {
        if ((tm & (1 << p)) === 0) continue;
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
    }
    return true;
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
  }
  return null;
}

/**
 * Live Detour clue states from player marks alone (zero false positives):
 *   - `'bad'` if `forcedTurns > n` or `forcedTurns + undecided < n` (or dead cell) under `marks.edges` alone.
 *   - `'done'` if every dot in the region has 2 drawn loop segments and the actual 90° turn count equals `n`.
 */
export function detourStates(P, marks) {
  if (!P.hasDetour) return [];
  const { ed } = P;
  const e = marks.edges;
  return P.detour.map((dt) => {
    const a = analyzeDetourRegion(P, e, dt);
    if (a.dead || a.forcedTurns > dt.n || a.forcedTurns + a.undecided < dt.n) return 'bad';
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
 * Medium (weight 9): A single internal edge inside a Detour region cannot be drawn (or crossed out)
 * if doing so simultaneously forces both endpoints straight (too few turns) or both to turn (too many turns).
 */
export function findDetourEdgeCount(P, st) {
  if (!P.hasDetour) return [];
  const { edgeA, edgeB } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.detour.length; k++) {
    const dt = P.detour[k];
    const a = analyzeDetourRegion(P, e, dt);
    if (a.dead) continue;
    const remTurns = dt.n - a.forcedTurns;
    const remStraights = a.forcedTurns + a.undecided - dt.n;
    if (remTurns <= 0 || remStraights <= 0) continue;
    if (remTurns !== 1 && remStraights !== 1) continue;

    for (let i = 0; i < dt.innerEdges.length; i++) {
      const x = dt.innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const u = edgeA[x], v = edgeB[x];
      const pmu = cellPairMask(P, e, u);
      const pmv = cellPairMask(P, e, v);
      if ((pmu & 0x03) === 0 || (pmu & 0x3C) === 0) continue;
      if ((pmv & 0x03) === 0 || (pmv & 0x3C) === 0) continue;

      let badOnReason = null, badOffReason = null;
      e[x] = E_ON;
      {
        const mU = cellPairMask(P, e, u), mV = cellPairMask(P, e, v);
        if (mU !== 0 && mV !== 0) {
          const addTurns = ((mU & 0x03) === 0 ? 1 : 0) + ((mV & 0x03) === 0 ? 1 : 0);
          const addStr = ((mU & 0x3C) === 0 ? 1 : 0) + ((mV & 0x3C) === 0 ? 1 : 0);
          if (addTurns > remTurns) badOnReason = 'tooManyTurns';
          else if (addStr > remStraights) badOnReason = 'tooFewTurns';
        }
      }
      e[x] = E_OFF;
      {
        const mU = cellPairMask(P, e, u), mV = cellPairMask(P, e, v);
        if (mU !== 0 && mV !== 0) {
          const addTurns = ((mU & 0x03) === 0 ? 1 : 0) + ((mV & 0x03) === 0 ? 1 : 0);
          const addStr = ((mU & 0x3C) === 0 ? 1 : 0) + ((mV & 0x3C) === 0 ? 1 : 0);
          if (addTurns > remTurns) badOffReason = 'tooManyTurns';
          else if (addStr > remStraights) badOffReason = 'tooFewTurns';
        }
      }
      e[x] = E_UNKNOWN;

      if (badOnReason && !badOffReason) {
        out.push({
          sets: [['e', x, E_OFF]],
          info: { dtIdx: k, regId: dt.regId, n: dt.n, edge: x, a: u, b: v, cell: u, anchor: dt.cells[0], reason: badOnReason, forcedVal: E_OFF, area: Array.from(dt.cells) },
        });
      } else if (badOffReason && !badOnReason) {
        out.push({
          sets: [['e', x, E_ON]],
          info: { dtIdx: k, regId: dt.regId, n: dt.n, edge: x, a: u, b: v, cell: u, anchor: dt.cells[0], reason: badOffReason, forcedVal: E_ON, area: Array.from(dt.cells) },
        });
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
    label: 'an internal segment inside a Detour region cannot be drawn (or crossed out) if doing so forces both endpoints to turn (exceeding n) or both to go straight (leaving too few turns)',
  },
];

// ------------------------------------------------------------ Explanations

export function explainDetourStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks }) {
  if (!rule.startsWith('detour')) return null;
  const act = describeMarks(P, targets);

  if (rule === 'detourStraight') {
    const loc = cellName(P, info.cell);
    const intro = info.n === 0
      ? `The Detour 0 region allows no turns`
      : `The Detour ${info.n} region already has all ${info.n} ${info.n === 1 ? 'turn' : 'turns'}`;
    return {
      text: `${intro}, so the loop must go straight through ${loc}: ${act}.`,
      nudge: `Count the turns already forced in the highlighted Detour ${info.n} region — look at ${loc}.`,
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
      nudge: `Check how many dots in the highlighted Detour ${info.n} region can still turn — look at ${loc}.`,
    };
  }
  if (rule === 'detourEdgeCount') {
    const en = edgeName(P, info.edge);
    const aName = cellName(P, info.a), bName = cellName(P, info.b);
    const hypo = info.forcedVal === E_OFF ? `If ${en} were drawn` : `If ${en} were crossed out`;
    const why = info.reason === 'tooManyTurns'
      ? `both ${aName} and ${bName} would have to turn, exceeding the region's Detour ${info.n}`
      : `both ${aName} and ${bName} would go straight, leaving too few turns for the region's Detour ${info.n}`;
    return {
      text: `${hypo}, ${why}: ${act}.`,
      nudge: `Check how ${en} affects the turn count at both ${aName} and ${bName} inside the highlighted Detour ${info.n} region.`,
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
        return `around turning Detour dot ${cn}, ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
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
    for (let i = 0; i < P.N; i++) {
      const r1 = P.regionOf[i], r2 = P.regionOf[cellMap[i]];
      if (r1 < 0 || r2 < 0) continue;
      const i1 = P.detourIdxByReg[r1], i2 = P.detourIdxByReg[r2];
      const n1 = i1 >= 0 ? P.detour[i1].n : -1;
      const n2 = i2 >= 0 ? P.detour[i2].n : -1;
      if (n1 !== n2) return false;
    }
    return true;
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
