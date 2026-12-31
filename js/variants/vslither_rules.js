// Vertex Slitherlink human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { UNKNOWN, LOOP, OFF, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import { createStampSet, createGenGuard } from './_scratch.js';
import { vertexHasOn, cornerTicksPath } from './vslither.js';

// ------------------------------------------------------------ Exact solver propagation

/** Return first Vertex Slitherlink clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedVslitherOnClose(P, st, closingEdge) {
  if (!P.hasVslither) return -1;
  const a = P.edgeA[closingEdge], b = P.edgeB[closingEdge];
  const list = P.vslither, vc = P.vsCorners, e = st.e;
  for (let k = 0; k < list.length; k++) {
    const k4 = k * 4;
    let vis = 0;
    for (let d = 0; d < 4; d++) {
      const u = vc[k4 + d];
      if (u === a || u === b || vertexHasOn(P, e, u)) vis++;
    }
    if (vis !== list[k].n) return k;
  }
  return -1;
}

/**
 * Exact local propagation for Vertex Slitherlink clue `k` inside `propagate()`.
 * Applies:
 *  1. Direct corner count completion (`vis === n` -> remaining OFF; `vis + unk === n` -> remaining LOOP).
 *  2. Remaining-1 side exclusion (`n - vis === 1` -> any side between two UNKNOWN corners is E_OFF).
 *  3. Corner-overflow exclusion (if visiting UNKNOWN corner `u` forces `vis + 1 + needNew > n`, `u = OFF`).
 *  4. Corner-protect cascade (if making UNKNOWN corner `u` OFF cascades to leave `< n` available corners, `u = LOOP`).
 * Returns false on contradiction.
 */
export function propagateVslither(P, st, k, setCell, setEdge) {
  const n = P.vslither[k].n;
  const cell = st.cell, e = st.e, ed = P.ed, nb = P.nb;
  const k4 = k * 4;
  const vc = P.vsCorners, ve = P.vsEdges;
  const c0 = vc[k4], c1 = vc[k4 + 1], c2 = vc[k4 + 2], c3 = vc[k4 + 3];

  let vis = 0, unk = 0;
  const v0 = cell[c0], v1 = cell[c1], v2 = cell[c2], v3 = cell[c3];
  if (v0 === LOOP) vis++; else if (v0 === UNKNOWN) unk++;
  if (v1 === LOOP) vis++; else if (v1 === UNKNOWN) unk++;
  if (v2 === LOOP) vis++; else if (v2 === UNKNOWN) unk++;
  if (v3 === LOOP) vis++; else if (v3 === UNKNOWN) unk++;

  if (vis > n || vis + unk < n) return false;
  if (unk === 0) return true;

  if (vis === n) {
    if (v0 === UNKNOWN && !setCell(c0, OFF)) return false;
    if (v1 === UNKNOWN && !setCell(c1, OFF)) return false;
    if (v2 === UNKNOWN && !setCell(c2, OFF)) return false;
    if (v3 === UNKNOWN && !setCell(c3, OFF)) return false;
    return true;
  }
  if (vis + unk === n) {
    if (v0 === UNKNOWN && !setCell(c0, LOOP)) return false;
    if (v1 === UNKNOWN && !setCell(c1, LOOP)) return false;
    if (v2 === UNKNOWN && !setCell(c2, LOOP)) return false;
    if (v3 === UNKNOWN && !setCell(c3, LOOP)) return false;
    return true;
  }

  const rem = n - vis;
  // Side between two UNKNOWN corners cannot be E_ON when rem === 1
  if (rem === 1) {
    for (let d = 0; d < 4; d++) {
      const sx = ve[k4 + d];
      if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
      const ua = vc[k4 + d], ub = vc[k4 + ((d + 1) & 3)];
      if (cell[ua] === UNKNOWN && cell[ub] === UNKNOWN) {
        if (!setEdge(sx, E_OFF)) return false;
      }
    }
  }

  // Corner-overflow exclusion & degree cache for corner-protect cascade
  let deg0 = 0, deg1 = 0, deg2 = 0, deg3 = 0;
  for (let ci = 0; ci < 4; ci++) {
    const u = vc[k4 + ci];
    if (cell[u] !== UNKNOWN) continue;
    const sA = ve[k4 + ci];
    const sB = ve[k4 + ((ci + 3) & 3)];
    const uA = vc[k4 + ((ci + 1) & 3)];
    const uB = vc[k4 + ((ci + 3) & 3)];
    const u4 = u * 4;
    let outOpen = 0, visSideOpen = 0, totalOpen = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] === E_OFF) continue;
      const w = nb[u4 + d];
      if (cell[w] === OFF) continue;
      totalOpen++;
      if (x === sA) {
        if (cell[uA] === LOOP) visSideOpen++;
      } else if (x === sB) {
        if (cell[uB] === LOOP) visSideOpen++;
      } else {
        outOpen++;
      }
    }
    if (ci === 0) deg0 = totalOpen;
    else if (ci === 1) deg1 = totalOpen;
    else if (ci === 2) deg2 = totalOpen;
    else deg3 = totalOpen;

    if (totalOpen < 2) {
      if (!setCell(u, OFF)) return false;
      continue;
    }
    const needNew = 2 - outOpen - visSideOpen;
    if (needNew > 0 && vis + 1 + needNew > n) {
      if (!setCell(u, OFF)) return false;
    }
  }

  // Recompute counts if any corner changed above
  vis = 0; unk = 0;
  for (let ci = 0; ci < 4; ci++) {
    const cv = cell[vc[k4 + ci]];
    if (cv === LOOP) vis++;
    else if (cv === UNKNOWN) unk++;
  }
  if (vis > n || vis + unk < n) return false;
  if (unk === 0 || vis === n || vis + unk === n) return true;

  // Corner-protect cascade: if making corner ci OFF kills adjacent degree-2 corners
  // leaving fewer than n corners available, ci MUST be LOOP.
  for (let ci = 0; ci < 4; ci++) {
    const u = vc[k4 + ci];
    if (cell[u] !== UNKNOWN) continue;
    let deadMask = 1 << ci;
    let killed = 1;
    let grew = true;
    while (grew) {
      grew = false;
      for (let cj = 0; cj < 4; cj++) {
        if ((deadMask & (1 << cj)) || cell[vc[k4 + cj]] !== UNKNOWN) continue;
        let remDeg = cj === 0 ? deg0 : cj === 1 ? deg1 : cj === 2 ? deg2 : deg3;
        const sNext = ve[k4 + cj];
        if (sNext >= 0 && e[sNext] !== E_OFF && (deadMask & (1 << ((cj + 1) & 3)))) remDeg--;
        const sPrev = ve[k4 + ((cj + 3) & 3)];
        if (sPrev >= 0 && e[sPrev] !== E_OFF && (deadMask & (1 << ((cj + 3) & 3)))) remDeg--;
        if (remDeg < 2) {
          deadMask |= (1 << cj);
          killed++;
          grew = true;
        }
      }
    }
    if (vis + unk - killed < n) {
      if (!setCell(u, LOOP)) return false;
    }
  }
  return true;
}

/**
 * Live clue feedback for the board UI (zero false positives):
 * - 'bad': more than `n` corners already have drawn segments, OR too few non-dead corners remain to reach `n`.
 * - 'done': exactly `n` corners have drawn segments and all remaining `4 - n` corners are dead (< 2 non-X edges).

// ------------------------------------------------------------ Shared local helpers

/** True if edge `x` touches at least one Vertex Slitherlink clue's corner. */
export function isVslitherEdge(P, x) {
  if (!P.hasVslither || !P._evsOff) return false;
  return P._evsOff[x] < P._evsOff[x + 1];
}

// Reusable zero-GC scratch buffers & generation-guarded step cache for Vertex Slitherlink rules
let vsCapK = 0;
let vsVis = new Uint8Array(0);
let vsOff = new Uint8Array(0);
let vsUnk = new Uint8Array(0);
let vsStat = new Uint8Array(0);
let vsVertStat = new Uint8Array(0);
const vsVertSet = createStampSet();
const vsStatGuard = createGenGuard();
const vsEdgeSet = createStampSet();
const vsForcedSet = createStampSet();
let vsForcedClue = new Int16Array(0);
const vsDegTmp = new Uint8Array(4);

/**
 * Populate flat `vsVis`, `vsOff`, `vsUnk`, `vsStat` arrays for all clues in `P.vslither`.
 * Shares work across all Vertex Slitherlink rules within one `nextSteps`/`closure` step via `stepCache.vsGen === vsStatGuard.current`,
 * while automatically invalidating if any nested `imagine`/`tryEdge` call overwrites the buffers.
 */
function ensureVsStats(P, st, opts) {
  const sc = opts && opts.stepCache;
  if (sc && sc.vsGen === vsStatGuard.current) return;
  const K = P.vslither.length;
  const N = P.N;
  if (vsCapK < K) {
    vsCapK = Math.max(K, vsCapK * 2, 32);
    vsVis = new Uint8Array(vsCapK);
    vsOff = new Uint8Array(vsCapK);
    vsUnk = new Uint8Array(vsCapK);
    vsStat = new Uint8Array(vsCapK * 4);
  }
  if (vsVertStat.length < N) vsVertStat = new Uint8Array(N);
  vsVertSet.next(N);
  const vc = P.vsCorners;
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell;

  for (let k = 0; k < K; k++) {
    const k4 = k * 4;
    let vis = 0, off = 0, unk = 0;
    for (let ci = 0; ci < 4; ci++) {
      const u = vc[k4 + ci];
      let s;
      if (vsVertSet.has(u)) {
        s = vsVertStat[u];
      } else {
        const cu = cell[u];
        if (cu === LOOP || cu === OFF) {
          s = cu;
        } else {
          const u4 = u * 4;
          let open = 0;
          s = UNKNOWN;
          for (let d = 0; d < 4; d++) {
            const x = ed[u4 + d];
            if (x < 0 || e[x] === E_OFF) continue;
            if (e[x] === E_ON) { s = LOOP; break; }
            const w = nb[u4 + d];
            if (w >= 0 && cell[w] !== OFF) open++;
          }
          if (s !== LOOP && open < 2) s = OFF;
        }
        vsVertSet.add(u);
        vsVertStat[u] = s;
      }
      vsStat[k4 + ci] = s;
      if (s === LOOP) vis++;
      else if (s === OFF) off++;
      else unk++;
    }
    vsVis[k] = vis;
    vsOff[k] = off;
    vsUnk[k] = unk;
  }
  const g = vsStatGuard.bump();
  if (sc) sc.vsGen = g;
}

/** Count total open (non-OFF, non-OFF-neighbor) incident edges of vertex `u`. */
function openDeg(P, st, u) {
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell;
  const u4 = u * 4;
  let open = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    const w = nb[u4 + d];
    if (w >= 0 && cell[w] !== OFF) open++;
  }
  return open;
}

/** Push `E_OFF` for every open incident edge of `u` (and `['c', u, OFF]` if `u` is UNKNOWN). */
function pushCellOffSets(P, st, u, sets, dedup) {
  const ed = P.ed, e = st.e, u4 = u * 4;
  let added = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] !== E_UNKNOWN) continue;
    if (dedup && vsEdgeSet.testAndAdd(x)) continue;
    sets.push(['e', x, E_OFF]);
    added++;
  }
  if (added > 0 && st.cell[u] === UNKNOWN) sets.push(['c', u, OFF]);
  return added;
}

/** Push `E_ON` for all open incident edges of `u` when `u` has exactly 2 total open edges (and >= 1 UNKNOWN). */
function pushDeg2OnSets(P, st, u, sets, dedup) {
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell, u4 = u * 4;
  let open = 0, unk = 0, u0 = -1, u1 = -1;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    const w = nb[u4 + d];
    if (w >= 0 && cell[w] === OFF) continue;
    open++;
    if (e[x] === E_UNKNOWN) {
      if (unk === 0) u0 = x;
      else u1 = x;
      unk++;
    }
  }
  if (open !== 2 || unk === 0) return 0;
  let added = 0;
  if (!dedup || !vsEdgeSet.testAndAdd(u0)) {
    sets.push(['e', u0, E_ON]);
    added++;
  }
  if (unk === 2 && (!dedup || !vsEdgeSet.testAndAdd(u1))) {
    sets.push(['e', u1, E_ON]);
    added++;
  }
  return added;
}

/**
 * Compute corner overflow `needNew` for an UNKNOWN corner `ci` of clue `k` (zero-alloc).
 * Returns `-1` if `totalOpen < 2` (dead), else `Math.max(0, 2 - outOpen - visSideOpen)`.
 */
function cornerOverflowNeedNew(P, st, k4, ci, extraVisMask = 0) {
  const vc = P.vsCorners, ve = P.vsEdges;
  const u = vc[k4 + ci];
  const sA = ve[k4 + ci];
  const sB = ve[k4 + ((ci + 3) & 3)];
  const ciA = (ci + 1) & 3;
  const ciB = (ci + 3) & 3;
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell, u4 = u * 4;
  let outOpen = 0, visSideOpen = 0, totalOpen = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    const w = nb[u4 + d];
    if (w < 0 || cell[w] === OFF) continue;
    totalOpen++;
    if (x === sA) {
      if (vsStat[k4 + ciA] === LOOP || (extraVisMask & (1 << ciA))) visSideOpen++;
    } else if (x === sB) {
      if (vsStat[k4 + ciB] === LOOP || (extraVisMask & (1 << ciB))) visSideOpen++;
    } else {
      outOpen++;
    }
  }
  if (totalOpen < 2) return -1;
  const needNew = 2 - outOpen - visSideOpen;
  return needNew > 0 ? needNew : 0;
}

/**
 * Simulate making corner `ci` OFF on clue `k`: return `(killed << 4) | deadMask` (zero-alloc).
 */
function cornerKillCascadeBits(P, st, k4, ci) {
  const vc = P.vsCorners, ve = P.vsEdges, e = st.e;
  for (let cj = 0; cj < 4; cj++) {
    vsDegTmp[cj] = vsStat[k4 + cj] === UNKNOWN ? openDeg(P, st, vc[k4 + cj]) : 0;
  }
  let deadMask = 1 << ci;
  let killed = 1;
  let grew = true;
  while (grew) {
    grew = false;
    for (let cj = 0; cj < 4; cj++) {
      if ((deadMask & (1 << cj)) || vsStat[k4 + cj] !== UNKNOWN) continue;
      let remDeg = vsDegTmp[cj];
      const sNext = ve[k4 + cj];
      if (sNext >= 0 && e[sNext] !== E_OFF && (deadMask & (1 << ((cj + 1) & 3)))) remDeg--;
      const sPrev = ve[k4 + ((cj + 3) & 3)];
      if (sPrev >= 0 && e[sPrev] !== E_OFF && (deadMask & (1 << ((cj + 3) & 3)))) remDeg--;
      if (remDeg < 2) {
        deadMask |= (1 << cj);
        killed++;
        grew = true;
      }
    }
  }
  return (killed << 4) | deadMask;
}

function victimsFromDeadMask(vc, k4, ci, deadMask) {
  const victims = [];
  for (let cj = 0; cj < 4; cj++) {
    if (cj !== ci && (deadMask & (1 << cj))) victims.push(vc[k4 + cj]);
  }
  return victims;
}

// ------------------------------------------------------------ Contradiction check

/** Fast contradiction check for `imagine.js` and `rating.js` (zero allocations on miss). */
export function vslitherContradiction(P, st) {
  if (!P.hasVslither) return null;
  ensureVsStats(P, st, null);
  const list = P.vslither;
  const K = list.length;
  for (let k = 0; k < K; k++) {
    const vs = list[k];
    const vis = vsVis[k], unk = vsUnk[k], n = vs.n;
    if (vis > n) return { kind: 'vslitherBroken', face: vs.f, n, over: true, got: vis };
    if (vis + unk < n) return { kind: 'vslitherBroken', face: vs.f, n, over: false, avail: vis + unk };
    if (vis < n && unk > 0) {
      const k4 = k * 4;
      let usable = 0;
      for (let ci = 0; ci < 4; ci++) {
        if (vsStat[k4 + ci] !== UNKNOWN) continue;
        const needNew = cornerOverflowNeedNew(P, st, k4, ci, 0);
        if (needNew >= 0 && vis + 1 + needNew <= n) usable++;
      }
      if (vis + usable < n) {
        return { kind: 'vslitherBroken', face: vs.f, n, over: false, avail: vis + usable };
      }
    }
  }
  // Adjacent pair difference bound: rem1 - rem2 cannot exceed |U_only1|
  const nbOff = P.vsNbOff, nbData = P.vsNbData, nbM1 = P.vsNbMask1, nbM2 = P.vsNbMask2;
  for (let k1 = 0; k1 < K; k1++) {
    const vs1 = list[k1];
    const rem1 = vs1.n - vsVis[k1];
    const k14 = k1 * 4;
    for (let j = nbOff[k1], end = nbOff[k1 + 1]; j < end; j++) {
      const k2 = nbData[j];
      if (k2 <= k1) continue;
      const vs2 = list[k2];
      const rem2 = vs2.n - vsVis[k2];
      const m1 = nbM1[j], m2 = nbM2[j];
      const k24 = k2 * 4;
      let only1 = 0, only2 = 0;
      for (let ci = 0; ci < 4; ci++) {
        const bit = 1 << ci;
        if (!(m1 & bit) && vsStat[k14 + ci] === UNKNOWN) only1++;
        if (!(m2 & bit) && vsStat[k24 + ci] === UNKNOWN) only2++;
      }
      if (rem1 - rem2 > only1) {
        return { kind: 'vslitherBroken', face: vs1.f, face2: vs2.f, n: vs1.n, n2: vs2.n, over: false, mode: 'pairDiff' };
      }
      if (rem2 - rem1 > only2) {
        return { kind: 'vslitherBroken', face: vs2.f, face2: vs1.f, n: vs2.n, n2: vs1.n, over: false, mode: 'pairDiff' };
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ Named human rules

/** 1. `vslitherZero` (Beginner, w=2): 0 square -> cross out all open edges incident to its 4 corners. */
function findVslitherZero(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither, vc = P.vsCorners;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n !== 0) continue;
    const k4 = k * 4;
    const sets = [];
    vsEdgeSet.next(P.numEdges);
    for (let ci = 0; ci < 4; ci++) pushCellOffSets(P, st, vc[k4 + ci], sets, true);
    if (sets.length) out.push({ sets, info: { face: vs.f, n: 0 } });
  }
  return out;
}

/**
 * 2. `vslitherOneSides` (Beginner, w=3):
 * When only 1 more corner can be visited (`n - vis === 1`), any side of the square connecting two
 * still-UNKNOWN corners cannot be drawn (it would visit both endpoints, overshooting `n`).
 */
function findVslitherOneSides(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, ve = P.vsEdges, e = st.e;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n === 0 || vs.n - vsVis[k] !== 1) continue;
    const k4 = k * 4;
    let sets = null;
    for (let d = 0; d < 4; d++) {
      const sx = ve[k4 + d];
      if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
      if (vsStat[k4 + d] === UNKNOWN && vsStat[k4 + ((d + 1) & 3)] === UNKNOWN) {
        if (!sets) sets = [];
        sets.push(['e', sx, E_OFF]);
      }
    }
    if (sets) out.push({ sets, info: { face: vs.f, n: vs.n, vis: vsVis[k] } });
  }
  return out;
}

/**
 * 3. `vslitherSatisfied` (Beginner, w=4):
 * When a clue `n >= 1` already has `n` visited corners, every remaining corner must be unvisited,
 * so cross out all open edges incident to those remaining corners.
 */
function findVslitherSatisfied(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, vc = P.vsCorners;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n === 0 || vsVis[k] !== vs.n || vsUnk[k] === 0) continue;
    const k4 = k * 4;
    const sets = [];
    vsEdgeSet.next(P.numEdges);
    const closedCorners = [];
    for (let ci = 0; ci < 4; ci++) {
      if (vsStat[k4 + ci] === UNKNOWN) {
        const u = vc[k4 + ci];
        if (pushCellOffSets(P, st, u, sets, true) > 0) closedCorners.push(u);
      }
    }
    if (sets.length) out.push({ sets, info: { face: vs.f, n: vs.n, corners: closedCorners } });
  }
  return out;
}

/**
 * 4. `vslitherCornerComplete` (Beginner, w=5):
 * When `vis + unk === n` (every remaining unvisited corner must be visited — e.g. a 4, or a 3 with 1 dead corner),
 * any required corner with only 2 open edges left must draw both edges.
 */
function findVslitherCornerComplete(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, vc = P.vsCorners;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n === 0 || vsUnk[k] === 0 || vsVis[k] + vsUnk[k] !== vs.n) continue;
    const k4 = k * 4;
    const sets = [];
    vsEdgeSet.next(P.numEdges);
    const forcedCorners = [];
    for (let ci = 0; ci < 4; ci++) {
      if (vsStat[k4 + ci] === UNKNOWN) {
        const u = vc[k4 + ci];
        if (pushDeg2OnSets(P, st, u, sets, true) > 0) forcedCorners.push(u);
      }
    }
    if (sets.length) {
      out.push({ sets, info: { face: vs.f, n: vs.n, off: vsOff[k], corners: forcedCorners } });
    }
  }
  return out;
}

/**
 * 5. `vslitherCornerOverflow` (Medium, w=10):
 * An UNKNOWN corner `u` of clue `n` has so few exits outside the square (or to already-visited corners)
 * that visiting `u` would force `vis + 1 + needNew > n` corners of the square onto the loop
 * (e.g. a 2 in a board corner -> visiting the corner forces 3 corners). Cross out all open edges of `u`.
 */
function findVslitherCornerOverflow(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, vc = P.vsCorners;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    const vis = vsVis[k];
    if (vs.n === 0 || vs.n === 4 || vis >= vs.n || vsUnk[k] === 0) continue;
    const k4 = k * 4;
    for (let ci = 0; ci < 4; ci++) {
      if (vsStat[k4 + ci] !== UNKNOWN) continue;
      const needNew = cornerOverflowNeedNew(P, st, k4, ci, 0);
      if (needNew <= 0 || vis + 1 + needNew <= vs.n) continue;
      const sets = [];
      const u = vc[k4 + ci];
      if (pushCellOffSets(P, st, u, sets, 0) > 0) {
        out.push({
          sets,
          info: { face: vs.f, n: vs.n, cell: u, vis, forced: vis + 1 + needNew },
        });
      }
    }
  }
  return out;
}

/**
 * 6. `vslitherForcedShare` (Medium, w=13):
 * When clue `f1` has `vis1 + unk1 === n1` (all its remaining unknown corners are forced visited — e.g. a 4,
 * or a 3 with 1 dead corner), any shared forced-visited corner(s) count toward a neighboring clue `f2`:
 *  - `vis2_eff === n2` -> cross out all open edges of `f2`'s other unvisited corners (`4` next to `2`, `4` diag `1`).
 *  - `n2 - vis2_eff === 1` -> cross out any side of `f2` between two remaining unforced unknown corners (`4` next to `3`).
 *  - corner overflow on `f2` given `vis2_eff` -> cross out the overflowing unforced corner.
 */
function findVslitherForcedShare(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, vc = P.vsCorners, ve = P.vsEdges, e = st.e;
  const nbOff = P.vsNbOff, nbData = P.vsNbData, nbM2 = P.vsNbMask2;
  const K = list.length;

  for (let k1 = 0; k1 < K; k1++) {
    const vs1 = list[k1];
    if (vs1.n === 0 || vsUnk[k1] === 0 || vsVis[k1] + vsUnk[k1] !== vs1.n) continue;
    for (let j = nbOff[k1], end = nbOff[k1 + 1]; j < end; j++) {
      const k2 = nbData[j];
      const vs2 = list[k2];
      if (vs2.n === 0 || vsUnk[k2] === 0) continue;
      const k24 = k2 * 4;
      const m2 = nbM2[j];
      let sharedCount = 0;
      let sharedMask = 0;
      for (let ci = 0; ci < 4; ci++) {
        if ((m2 & (1 << ci)) && vsStat[k24 + ci] === UNKNOWN) {
          sharedCount++;
          sharedMask |= (1 << ci);
        }
      }
      if (sharedCount === 0) continue;
      const visEff = vsVis[k2] + sharedCount;

      if (visEff === vs2.n) {
        const sets = [];
        vsEdgeSet.next(P.numEdges);
        for (let ci = 0; ci < 4; ci++) {
          if (vsStat[k24 + ci] === UNKNOWN && !(sharedMask & (1 << ci))) {
            pushCellOffSets(P, st, vc[k24 + ci], sets, true);
          }
        }
        if (sets.length) {
          const sharedCells = [];
          for (let ci = 0; ci < 4; ci++) if (sharedMask & (1 << ci)) sharedCells.push(vc[k24 + ci]);
          out.push({
            sets,
            info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, shared: sharedCells, mode: 'satisfy' },
          });
        }
      } else if (vs2.n - visEff === 1) {
        let sets = null;
        for (let d = 0; d < 4; d++) {
          const sx = ve[k24 + d];
          if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
          const d2 = (d + 1) & 3;
          if (vsStat[k24 + d] === UNKNOWN && vsStat[k24 + d2] === UNKNOWN
            && !(sharedMask & (1 << d)) && !(sharedMask & (1 << d2))) {
            if (!sets) sets = [];
            sets.push(['e', sx, E_OFF]);
          }
        }
        if (sets) {
          const sharedCells = [];
          for (let ci = 0; ci < 4; ci++) if (sharedMask & (1 << ci)) sharedCells.push(vc[k24 + ci]);
          out.push({
            sets,
            info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, shared: sharedCells, mode: 'oneSide' },
          });
        }
      } else if (visEff < vs2.n) {
        for (let ci = 0; ci < 4; ci++) {
          if (vsStat[k24 + ci] !== UNKNOWN || (sharedMask & (1 << ci))) continue;
          const needNew = cornerOverflowNeedNew(P, st, k24, ci, sharedMask);
          if (needNew > 0 && visEff + 1 + needNew > vs2.n) {
            const sets = [];
            const u = vc[k24 + ci];
            if (pushCellOffSets(P, st, u, sets, 0) > 0) {
              const sharedCells = [];
              for (let cj = 0; cj < 4; cj++) if (sharedMask & (1 << cj)) sharedCells.push(vc[k24 + cj]);
              out.push({
                sets,
                info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, shared: sharedCells, cell: u, forced: visEff + 1 + needNew, mode: 'overflow' },
              });
            }
          }
        }
      }
    }
  }
  return out;
}

/**
 * 7. `vslitherCornerExit` (Medium, w=16):
 * Suppose corner `u` of clue `f` (`n` in {2, 3}) MUST be visited (already LOOP with 0 ON edges,
 * or `f` needs all remaining corners, or a neighbor needs all its corners, or skipping `u` starves `f`),
 * AND `u` has exactly 3 open edges: its 2 sides along `f` (`sA` to `uA`, `sB` to `uB`) plus 1 outer edge `e_out`.
 * If taking BOTH sides `sA` and `sB` along `f` would visit more than `n` corners of `f`
 * (including any degree-2 cascade through `uA` or `uB` onto the 4th corner — e.g. a `3` in a board corner!),
 * then `u` cannot skip `e_out`, so `e_out` MUST be `E_ON`.
 */
function findVslitherCornerExit(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, vc = P.vsCorners, ve = P.vsEdges, ed = P.ed, nb = P.nb, e = st.e, cell = st.cell;
  const K = list.length;
  if (vsForcedClue.length < P.N) vsForcedClue = new Int16Array(P.N);
  vsForcedSet.next(P.N);
  for (let k = 0; k < K; k++) {
    if (list[k].n > 0 && vsUnk[k] > 0 && vsVis[k] + vsUnk[k] === list[k].n) {
      const k4 = k * 4;
      for (let ci = 0; ci < 4; ci++) {
        if (vsStat[k4 + ci] === UNKNOWN) {
          const u = vc[k4 + ci];
          if (!vsForcedSet.testAndAdd(u)) vsForcedClue[u] = k;
        }
      }
    }
  }

  for (let k = 0; k < K; k++) {
    const vs = list[k];
    if (vs.n !== 2 && vs.n !== 3) continue;
    const vis = vsVis[k];
    if (vis >= vs.n) continue;
    const k4 = k * 4;

    for (let ci = 0; ci < 4; ci++) {
      const u = vc[k4 + ci];
      const stCi = vsStat[k4 + ci];
      if (stCi === OFF) continue;
      const sA = ve[k4 + ci];
      const sB = ve[k4 + ((ci + 3) & 3)];
      if (sA < 0 || sB < 0 || e[sA] !== E_UNKNOWN || e[sB] !== E_UNKNOWN) continue;
      const ciA = (ci + 1) & 3, ciB = (ci + 3) & 3, ciOpp = (ci + 2) & 3;
      if (vsStat[k4 + ciA] === OFF || vsStat[k4 + ciB] === OFF) continue;

      const u4 = u * 4;
      let eOut = -1, outCnt = 0, onCnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] === E_OFF) continue;
        const w = nb[u4 + d];
        if (w < 0 || cell[w] === OFF) continue;
        if (e[x] === E_ON) onCnt++;
        if (x !== sA && x !== sB) { outCnt++; eOut = x; }
      }
      if (onCnt > 0 || outCnt !== 1 || eOut < 0 || e[eOut] !== E_UNKNOWN) continue;

      let visMask = 0;
      for (let cj = 0; cj < 4; cj++) if (vsStat[k4 + cj] === LOOP) visMask |= (1 << cj);
      visMask |= (1 << ci) | (1 << ciA) | (1 << ciB);
      if (!(visMask & (1 << ciOpp)) && vsStat[k4 + ciOpp] !== OFF) {
        const sAOpp = ve[k4 + ciA];
        const sBOpp = ve[k4 + ciOpp];
        if ((vsStat[k4 + ciA] === UNKNOWN && openDeg(P, st, vc[k4 + ciA]) === 2 && sAOpp >= 0 && e[sAOpp] !== E_OFF)
          || (vsStat[k4 + ciB] === UNKNOWN && openDeg(P, st, vc[k4 + ciB]) === 2 && sBOpp >= 0 && e[sBOpp] !== E_OFF)) {
          visMask |= (1 << ciOpp);
        }
      }
      const forcedCnt = ((visMask & 1) + ((visMask >> 1) & 1) + ((visMask >> 2) & 1) + ((visMask >> 3) & 1));
      if (forcedCnt <= vs.n) continue;

      let why = null, srcFace = -1, srcN = 0, victim = -1;
      if (stCi === LOOP) {
        why = 'alreadyLoop';
      } else if (vis + vsUnk[k] === vs.n) {
        why = 'selfNeed';
      } else if (vsForcedSet.has(u)) {
        const srcK = vsForcedClue[u];
        why = 'neighborNeed';
        srcFace = list[srcK].f;
        srcN = list[srcK].n;
      } else {
        const bits = cornerKillCascadeBits(P, st, k4, ci);
        const killed = bits >> 4;
        if (vis + vsUnk[k] - killed < vs.n) {
          why = 'protect';
          const deadMask = bits & 0xF;
          for (let cj = 0; cj < 4; cj++) {
            if (cj !== ci && (deadMask & (1 << cj))) { victim = vc[k4 + cj]; break; }
          }
        }
      }
      if (!why) continue;

      out.push({
        sets: [['e', eOut, E_ON]],
        info: { face: vs.f, n: vs.n, cell: u, forcedCnt, why, srcFace, srcN, victim },
      });
    }
  }
  return out;
}

/**
 * 8. `vslitherAdjDiff` (Medium, w=18):
 * Two neighboring clues `f1, f2` (orthogonal or diagonal) with remaining unknown needs `rem1, rem2`:
 * when `rem1 - rem2 === |U_only1|` (`U_only1` = unknown corners in `f1 \ f2`, `U_only2` = in `f2 \ f1`),
 * every corner in `U_only2` must be OFF (cross out all open edges) and every corner in `U_only1` must be LOOP
 * (draw both open edges if degree 2). Classic example: adjacent `3` and `1` kills both far corners of the `1`.
 */
function findVslitherAdjDiff(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, vc = P.vsCorners;
  const nbOff = P.vsNbOff, nbData = P.vsNbData, nbM1 = P.vsNbMask1, nbM2 = P.vsNbMask2;
  const K = list.length;

  for (let k1 = 0; k1 < K; k1++) {
    const vs1 = list[k1];
    const rem1 = vs1.n - vsVis[k1];
    if (rem1 <= 0 || vsUnk[k1] === 0 || vsVis[k1] + vsUnk[k1] === vs1.n) continue;
    const k14 = k1 * 4;
    for (let j = nbOff[k1], end = nbOff[k1 + 1]; j < end; j++) {
      const k2 = nbData[j];
      const vs2 = list[k2];
      const rem2 = vs2.n - vsVis[k2];
      if (rem2 <= 0 || vsUnk[k2] === 0 || vsVis[k2] + vsUnk[k2] === vs2.n) continue;
      if (rem1 <= rem2) continue;

      const m1 = nbM1[j], m2 = nbM2[j];
      let sharedCnt = 0, only1Cnt = 0;
      for (let ci = 0; ci < 4; ci++) {
        if (vsStat[k14 + ci] !== UNKNOWN) continue;
        if (m1 & (1 << ci)) sharedCnt++;
        else only1Cnt++;
      }
      if (sharedCnt === 0 || rem1 - rem2 !== only1Cnt) continue;

      const k24 = k2 * 4;
      const sets = [];
      vsEdgeSet.next(P.numEdges);
      const only1 = [], only2 = [], shared = [];
      for (let ci = 0; ci < 4; ci++) {
        if (vsStat[k24 + ci] === UNKNOWN && !(m2 & (1 << ci))) {
          const u = vc[k24 + ci];
          only2.push(u);
          pushCellOffSets(P, st, u, sets, true);
        }
      }
      for (let ci = 0; ci < 4; ci++) {
        if (vsStat[k14 + ci] !== UNKNOWN) continue;
        const u = vc[k14 + ci];
        if (m1 & (1 << ci)) shared.push(u);
        else {
          only1.push(u);
          pushDeg2OnSets(P, st, u, sets, true);
        }
      }
      if (sets.length) {
        out.push({
          sets,
          info: {
            face: vs1.f, n: vs1.n, rem1,
            face2: vs2.f, n2: vs2.n, rem2,
            only1, only2, shared,
          },
        });
      }
    }
  }
  return out;
}

/**
 * 9. `vslitherAdjCap` (Hard, w=26):
 * On two orthogonally adjacent clues `f1, f2` sharing 2 unknown corners:
 * if `f1` forces at least `sMin = rem1 - |U_only1| >= 1` shared corners to be visited,
 * then `f2`'s two far unknown corners `U_only2 = {w1, w2}` can have at most `p2Max = rem2 - sMin` visited.
 * When `p2Max === 1`, the far side `w1-w2` of `f2` cannot be `E_ON` (e.g. adjacent `3` and `2` -> far side of `2` is OFF!).
 */
function findVslitherAdjCap(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, ve = P.vsEdges, e = st.e;
  const nbOff = P.vsNbOff, nbData = P.vsNbData, nbM1 = P.vsNbMask1, nbM2 = P.vsNbMask2;
  const K = list.length;

  for (let k1 = 0; k1 < K; k1++) {
    const vs1 = list[k1];
    const rem1 = vs1.n - vsVis[k1];
    if (rem1 <= 0 || vsUnk[k1] === 0 || vsVis[k1] + vsUnk[k1] === vs1.n) continue;
    const k14 = k1 * 4;
    for (let j = nbOff[k1], end = nbOff[k1 + 1]; j < end; j++) {
      const k2 = nbData[j];
      const vs2 = list[k2];
      const rem2 = vs2.n - vsVis[k2];
      if (rem2 <= 1 || vsUnk[k2] === 0 || vsVis[k2] + vsUnk[k2] === vs2.n) continue;

      const m1 = nbM1[j], m2 = nbM2[j];
      let only1Cnt = 0, sharedCnt = 0;
      for (let ci = 0; ci < 4; ci++) {
        if (vsStat[k14 + ci] !== UNKNOWN) continue;
        if (m1 & (1 << ci)) sharedCnt++;
        else only1Cnt++;
      }
      if (sharedCnt < 2) continue;
      const sMin = rem1 - only1Cnt;
      if (sMin < 1 || rem2 - sMin !== 1) continue;

      // Cross out any side of f2 connecting two non-shared UNKNOWN corners
      const k24 = k2 * 4;
      let sets = null;
      for (let d = 0; d < 4; d++) {
        const sx = ve[k24 + d];
        if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
        const d2 = (d + 1) & 3;
        if (vsStat[k24 + d] === UNKNOWN && vsStat[k24 + d2] === UNKNOWN
          && !(m2 & (1 << d)) && !(m2 & (1 << d2))) {
          if (!sets) sets = [];
          sets.push(['e', sx, E_OFF]);
        }
      }
      if (sets) {
        out.push({
          sets,
          info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, sMin },
        });
      }
    }
  }
  return out;
}

/**
 * 10. `vslitherCornerProtect` (Hard, w=30):
 * If leaving corner `u` of clue `f` unvisited would cascade-kill adjacent degree-2 corners of `f`
 * leaving fewer than `n` corners available, then `u` MUST be visited:
 *  - If `u` itself has only 2 open edges -> draw both (`mode: 'deg2'`).
 *  - If `u` is shared with a neighboring clue `f2` and counting `u` as visited satisfies `f2` (`vis2 + 1 === n2`)
 *    or reduces `f2` to `rem = 1` (`n2 - (vis2 + 1) === 1`), emit the forced `E_OFF` edges on `f2`!
 *    (Classic: `2` in a board corner with `NW` dead -> `SE` is forced visited -> satisfies a diagonal `1`!)
 */
function findVslitherCornerProtect(P, st, opts) {
  if (!P.hasVslither) return [];
  ensureVsStats(P, st, opts);
  const out = [];
  const list = P.vslither, vc = P.vsCorners, ve = P.vsEdges, e = st.e;
  const vOff = P.vsVertexOff, vData = P.vsVertexData;
  const K = list.length;

  for (let k = 0; k < K; k++) {
    const vs = list[k];
    const vis = vsVis[k], unk = vsUnk[k];
    if (vs.n === 0 || unk === 0 || vis >= vs.n || vis + unk === vs.n) continue;
    const k4 = k * 4;
    for (let ci = 0; ci < 4; ci++) {
      if (vsStat[k4 + ci] !== UNKNOWN) continue;
      const bits = cornerKillCascadeBits(P, st, k4, ci);
      const killed = bits >> 4;
      if (killed < 2 || vis + unk - killed >= vs.n) continue;
      const u = vc[k4 + ci];
      const deadMask = bits & 0xF;

      // Mode A: u itself has degree 2 -> draw both open edges
      const deg2Sets = [];
      if (pushDeg2OnSets(P, st, u, deg2Sets, 0) > 0) {
        out.push({
          sets: deg2Sets,
          info: { face: vs.f, n: vs.n, cell: u, victims: victimsFromDeadMask(vc, k4, ci, deadMask), mode: 'deg2' },
        });
        continue;
      }

      // Mode B: u is shared with a neighboring clue f2
      for (let j = vOff[u], end = vOff[u + 1]; j < end; j++) {
        const k2 = vData[j];
        if (k2 === k) continue;
        const vs2 = list[k2];
        if (vs2.n === 0 || vsUnk[k2] === 0) continue;
        const vis2Eff = vsVis[k2] + 1;
        const k24 = k2 * 4;
        if (vis2Eff === vs2.n) {
          const sets = [];
          vsEdgeSet.next(P.numEdges);
          for (let cj = 0; cj < 4; cj++) {
            if (vsStat[k24 + cj] === UNKNOWN && vc[k24 + cj] !== u) {
              pushCellOffSets(P, st, vc[k24 + cj], sets, true);
            }
          }
          if (sets.length) {
            out.push({
              sets,
              info: { face: vs.f, n: vs.n, face2: vs2.f, n2: vs2.n, cell: u, victims: victimsFromDeadMask(vc, k4, ci, deadMask), mode: 'satisfyNeighbor' },
            });
          }
        } else if (vs2.n - vis2Eff === 1) {
          let sets = null;
          for (let d = 0; d < 4; d++) {
            const sx = ve[k24 + d];
            if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
            const d2 = (d + 1) & 3;
            if (vsStat[k24 + d] === UNKNOWN && vsStat[k24 + d2] === UNKNOWN
              && vc[k24 + d] !== u && vc[k24 + d2] !== u) {
              if (!sets) sets = [];
              sets.push(['e', sx, E_OFF]);
            }
          }
          if (sets) {
            out.push({
              sets,
              info: { face: vs.f, n: vs.n, face2: vs2.f, n2: vs2.n, cell: u, victims: victimsFromDeadMask(vc, k4, ci, deadMask), mode: 'oneSideNeighbor' },
            });
          }
        }
      }
    }
  }
  return out;
}

export const VSLITHER_RULES = [
  { id: 'vslitherZero', tier: 'Beginner', weight: 2, label: 'a 0 square cannot touch the loop at any of its 4 corners, so all edges incident to its corners are crossed out', find: findVslitherZero, vslitherOnly: true },
  { id: 'vslitherOneSides', tier: 'Beginner', weight: 3, label: 'when only 1 more corner of a square can be visited, no edge between two unvisited corners can be on the loop', find: findVslitherOneSides, vslitherOnly: true },
  { id: 'vslitherSatisfied', tier: 'Beginner', weight: 4, label: 'once n corners of a square are visited, all edges incident to its remaining corners are crossed out', find: findVslitherSatisfied, vslitherOnly: true },
  { id: 'vslitherCornerComplete', tier: 'Beginner', weight: 5, label: 'when every remaining corner of a square must be visited, any required corner with only 2 open edges must draw both', find: findVslitherCornerComplete, vslitherOnly: true },
  { id: 'vslitherCornerOverflow', tier: 'Medium', weight: 10, label: 'cross out any corner whose limited outer exits would force too many corners of the square onto the loop', find: findVslitherCornerOverflow, vslitherOnly: true },
  { id: 'vslitherForcedShare', tier: 'Medium', weight: 13, label: 'a clue that needs all of its remaining corners forces shared corners visited on neighboring clues', find: findVslitherForcedShare, vslitherOnly: true },
  { id: 'vslitherCornerExit', tier: 'Medium', weight: 16, label: 'a forced-visited corner with only one outer exit must take it when using both square sides would overshoot the clue', find: findVslitherCornerExit, vslitherOnly: true },
  { id: 'vslitherAdjDiff', tier: 'Medium', weight: 18, label: 'when two neighboring clues differ by the exact number of private corners on the larger clue, all private corners are forced', find: findVslitherAdjDiff, vslitherOnly: true },
  { id: 'vslitherAdjCap', tier: 'Hard', weight: 26, label: 'when a neighbor forces at least one shared corner visited, the other clue cannot use its far side if that would starve the shared corners', find: findVslitherAdjCap, vslitherOnly: true },
  { id: 'vslitherCornerProtect', tier: 'Hard', weight: 30, label: 'a corner cannot be skipped if doing so would trap adjacent degree-2 corners and leave too few corners for the clue', find: findVslitherCornerProtect, vslitherOnly: true },
];

const EASY_VS_RULES = [
  ['vslitherZero', findVslitherZero],
  ['vslitherOneSides', findVslitherOneSides],
  ['vslitherSatisfied', findVslitherSatisfied],
  ['vslitherCornerComplete', findVslitherCornerComplete],
];

const MED_VS_RULES = [
  ['vslitherCornerOverflow', findVslitherCornerOverflow],
  ['vslitherForcedShare', findVslitherForcedShare],
  ['vslitherCornerExit', findVslitherCornerExit],
  ['vslitherAdjDiff', findVslitherAdjDiff],
];

const vsStepCacheOpts = { stepCache: { vsGen: -1 } };

/** Fast easy-rule hook for `imagineTrace` / `imagineChain`. */
export function findEasyVslitherStep(P, st, tryEmit) {
  vsStepCacheOpts.stepCache.vsGen = -1;
  for (let r = 0; r < EASY_VS_RULES.length; r++) {
    const [id, fn] = EASY_VS_RULES[r];
    const hits = fn(P, st, vsStepCacheOpts);
    for (let i = 0; i < hits.length; i++) {
      const em = tryEmit(id, hits[i].sets, hits[i].info);
      if (em) return em;
    }
  }
  return null;
}

/** Medium-rule hook allowed inside Expert `imagineChain`. */
export function findMediumVslitherStep(P, st, tryEmit) {
  vsStepCacheOpts.stepCache.vsGen = -1;
  for (let r = 0; r < MED_VS_RULES.length; r++) {
    const [id, fn] = MED_VS_RULES[r];
    const hits = fn(P, st, vsStepCacheOpts);
    for (let i = 0; i < hits.length; i++) {
      const em = tryEmit(id, hits[i].sets, hits[i].info);
      if (em) return em;
    }
  }
  return null;
}

// ------------------------------------------------------------ Explainers

function explainVslitherStep(P, step, helpers) {
  const { rule, info = {}, targets } = step;
  const { cellName, describeMarks, roles, nudgeRoles, faces } = helpers;
  const marks = describeMarks(P, targets);
  const addFace = (f) => { if (f !== undefined && f >= 0) faces.focus.push(f); };
  const addFocus = (c) => { if (c !== undefined && c >= 0) { roles.focus.push(c); nudgeRoles.focus.push(c); } };

  switch (rule) {
    case 'vslitherZero':
      addFace(info.face);
      return {
        nudge: 'Look at the highlighted 0 — none of its four corners can be touched by the loop.',
        text: `The loop cannot visit any corner of the highlighted 0, so every edge meeting those four corners is blocked — ${marks}.`,
      };
    case 'vslitherOneSides':
      addFace(info.face);
      if (info.n === 1 && info.vis === 0) {
        return {
          nudge: 'Can any side of the highlighted 1 be on the loop?',
          text: `Each side of a square visits two corners, so the highlighted 1 cannot use any of its four sides — ${marks}.`,
        };
      }
      return {
        nudge: `Count how many more corners the highlighted ${info.n} can still visit.`,
        text: `The highlighted ${info.n} can visit only 1 more corner, so an edge between two unvisited corners would visit both and overshoot ${info.n} — ${marks}.`,
      };
    case 'vslitherSatisfied':
      addFace(info.face);
      if (info.corners) for (const c of info.corners) addFocus(c);
      return {
        nudge: `Count the visited corners around the highlighted ${info.n}.`,
        text: `The highlighted ${info.n} already visits ${info.n} corner${info.n === 1 ? '' : 's'}, so its remaining corner${info.corners && info.corners.length === 1 ? '' : 's'} must stay unvisited — ${marks}.`,
      };
    case 'vslitherCornerComplete':
      addFace(info.face);
      if (info.corners) for (const c of info.corners) addFocus(c);
      return {
        nudge: `Count how many usable corners remain around the highlighted ${info.n}.`,
        text: info.n === 4
          ? `All 4 corners of the highlighted 4 must be visited, and the highlighted corner${info.corners && info.corners.length === 1 ? ' has' : 's have'} only 2 open edges left — ${marks}.`
          : `With ${info.off} corner${info.off === 1 ? '' : 's'} already blocked, every remaining corner of the highlighted ${info.n} must be visited — ${marks}.`,
      };
    case 'vslitherCornerOverflow':
      addFace(info.face);
      addFocus(info.cell);
      return {
        nudge: `Check what happens to the highlighted ${info.n} if the loop visits corner ${cellName(P, info.cell)}.`,
        text: `Corner ${cellName(P, info.cell)} lacks enough exits outside the square, so visiting it would force at least ${info.forced} corners of the highlighted ${info.n} onto the loop — ${marks}.`,
      };
    case 'vslitherForcedShare':
      addFace(info.face);
      addFace(info.face2);
      if (info.shared) for (const c of info.shared) addFocus(c);
      if (info.cell >= 0) addFocus(info.cell);
      if (info.mode === 'satisfy') {
        return {
          nudge: `Check the shared corner${info.shared && info.shared.length === 1 ? '' : 's'} between the highlighted ${info.n} and ${info.n2}.`,
          text: `The highlighted ${info.n} must visit all of its remaining corners, which already fills the ${info.n2}’s corner count — leaving the ${info.n2}’s other corners unvisited (${marks}).`,
        };
      }
      if (info.mode === 'oneSide') {
        return {
          nudge: `Count how many corners of the highlighted ${info.n2} are already forced visited by the neighboring ${info.n}.`,
          text: `Because the highlighted ${info.n} forces ${info.shared.length} shared corner${info.shared.length === 1 ? '' : 's'} visited, the neighboring ${info.n2} has only 1 corner left and cannot use a side between two unvisited corners — ${marks}.`,
        };
      }
      return {
        nudge: `Combine the forced shared corners of the highlighted ${info.n} with corner ${cellName(P, info.cell)} of the ${info.n2}.`,
        text: `Counting the shared corner${info.shared.length === 1 ? '' : 's'} forced by the ${info.n}, visiting ${cellName(P, info.cell)} would push the ${info.n2} to at least ${info.forced} visited corners — ${marks}.`,
      };
    case 'vslitherCornerExit': {
      addFace(info.face);
      if (info.srcFace >= 0) addFace(info.srcFace);
      addFocus(info.cell);
      if (info.victim >= 0) roles.path.push(info.victim);
      const cn = cellName(P, info.cell);
      const whyClause = info.why === 'protect'
        ? `Skipping corner ${cn} would strand ${cellName(P, info.victim)} and leave too few corners for the highlighted ${info.n}, so ${cn} must be visited`
        : info.why === 'neighborNeed'
          ? `The neighboring ${info.srcN} forces corner ${cn} to be visited`
          : `Corner ${cn} of the highlighted ${info.n} must be visited`;
      return {
        nudge: `Corner ${cn} of the highlighted ${info.n} must be visited — can it use both square sides?`,
        text: `${whyClause}; using both sides along the ${info.n} would visit ${info.forcedCnt} corners (> ${info.n}), so it must take its outer exit — ${marks}.`,
      };
    }
    case 'vslitherAdjDiff':
      addFace(info.face);
      addFace(info.face2);
      if (info.only1) for (const c of info.only1) addFocus(c);
      if (info.only2) for (const c of info.only2) addFocus(c);
      return {
        nudge: `Compare the remaining corner counts of the highlighted ${info.n} and ${info.n2}.`,
        text: `The highlighted ${info.n} needs ${info.rem1 - info.rem2} more unvisited corner${info.rem1 - info.rem2 === 1 ? '' : 's'} than the neighboring ${info.n2} and has only ${info.only1.length} non-shared corner${info.only1.length === 1 ? '' : 's'} — so its private corners must be visited and the ${info.n2}’s private corners must stay unvisited (${marks}).`,
      };
    case 'vslitherAdjCap':
      addFace(info.face);
      addFace(info.face2);
      return {
        nudge: `Check how many shared corners the highlighted ${info.n} forces onto the neighboring ${info.n2}.`,
        text: `The highlighted ${info.n} forces at least ${info.sMin} of the shared corners to be visited, so the neighboring ${info.n2} can visit at most 1 of its far corners and cannot use its far side — ${marks}.`,
      };
    case 'vslitherCornerProtect': {
      addFace(info.face);
      if (info.face2 >= 0) addFace(info.face2);
      addFocus(info.cell);
      if (info.victims) for (const v of info.victims) roles.path.push(v);
      const cn = cellName(P, info.cell);
      if (info.mode === 'deg2') {
        return {
          nudge: `Check what happens to the highlighted ${info.n} if corner ${cn} is unvisited.`,
          text: `Leaving corner ${cn} unvisited would also trap an adjacent corner with fewer than 2 exits, starving the highlighted ${info.n} — so ${cn} must be visited (${marks}).`,
        };
      }
      if (info.mode === 'satisfyNeighbor') {
        return {
          nudge: `Check whether corner ${cn} can be skipped without starving the highlighted ${info.n}.`,
          text: `Skipping corner ${cn} would strand adjacent corners and starve the highlighted ${info.n}, so ${cn} must be visited — which already satisfies the neighboring ${info.n2} (${marks}).`,
        };
      }
      return {
        nudge: `Check whether corner ${cn} can be skipped without starving the highlighted ${info.n}.`,
        text: `Skipping corner ${cn} would strand adjacent corners and starve the highlighted ${info.n}, so ${cn} must be visited — leaving the neighboring ${info.n2} only 1 corner left (${marks}).`,
      };
    }
    default:
      return null;
  }
}

function describeVslitherChainStep(P, s, { faceName, cellName }) {
  const inf = s.info || {};
  switch (s.rule) {
    case 'vslitherZero':
      return `the 0 square ${faceName(P, inf.face)} blocks all edges at its corners`;
    case 'vslitherOneSides':
      return `the ${inf.n} square ${faceName(P, inf.face)} can visit only 1 more corner`;
    case 'vslitherSatisfied':
      return `the ${inf.n} square ${faceName(P, inf.face)} already has ${inf.n} visited corners`;
    case 'vslitherCornerComplete':
      return `the ${inf.n} square ${faceName(P, inf.face)} needs all remaining corners visited`;
    case 'vslitherCornerOverflow':
      return `visiting corner ${cellName(P, inf.cell)} would overshoot the ${inf.n} square ${faceName(P, inf.face)}`;
    case 'vslitherForcedShare':
      return `forced corners of the ${inf.n} square ${faceName(P, inf.face)} constrain the neighboring ${inf.n2}`;
    case 'vslitherCornerExit':
      return `corner ${cellName(P, inf.cell)} of the ${inf.n} square ${faceName(P, inf.face)} must take its outer exit`;
    case 'vslitherAdjDiff':
      return `comparing neighboring ${inf.n} and ${inf.n2} forces their private corners`;
    default:
      return null;
  }
}

export const vslitherRules = {
  docSection: {
    id: 'variant-vslither',
    title: 'Vertex Slitherlink',
    icon: '📐',
    summaryMd: 'Each bracketed number **0–4** sits inside a grid square and tells how many of that square’s **four corners (dots)** the single closed loop visits (blank squares can have any number of visited corners).',
    summaryHtml: 'Each bracketed number <b>0–4</b> sits inside a grid square and tells how many of that square’s <b>four corners (dots)</b> the single closed loop visits (blank squares can have any number of visited corners).',
  },
  auditLabel: 'Vertex Slitherlink numbers',
  auditSeed: 96241,
  auditRaw(raw, { allVoids }) {
    const seen = new Set();
    for (const vs of raw.vslither || []) {
      if (vs.r < 0 || vs.c < 0 || vs.r >= raw.rows - 1 || vs.c >= raw.cols - 1) return 'vslither clue outside the board';
      if (!Number.isInteger(vs.n) || vs.n < 0 || vs.n > 4) return `bad vslither value "${vs.n}"`;
      const fk = vs.r * (raw.cols - 1) + vs.c;
      if (seen.has(fk)) return 'duplicate vslither clue on one square';
      seen.add(fk);
      if (allVoids.has(vs.r * raw.cols + vs.c) || allVoids.has(vs.r * raw.cols + vs.c + 1)
        || allVoids.has((vs.r + 1) * raw.cols + vs.c) || allVoids.has((vs.r + 1) * raw.cols + vs.c + 1)) {
        return 'vslither clue touches a void/castle cell';
      }
    }
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const vs of P.vslither) {
      const x0 = vx(vs.c), y0 = vy(vs.r);
      g += `<path d="${cornerTicksPath(x0, y0, S)}" fill="none" stroke="#64748b" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`;
      g += `<text x="${x0 + S / 2}" y="${y0 + S / 2}" font-size="${S * 0.45}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#111111">${vs.n}</text>`;
    }
    return g;
  },
  rules: VSLITHER_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedVslitherOnClose,
  explain: explainVslitherStep,
  describeChainStep: describeVslitherChainStep,
  describeCloseTarget(P, info, { faceName }) {
    const vs = info.vsIdx !== undefined && info.vsIdx >= 0 && P.vslither ? P.vslither[info.vsIdx] : null;
    if (!vs) return null;
    return {
      label: `the ${vs.n} square ${faceName(P, vs.f)}`,
      shortLabel: `the ${vs.n} square ${faceName(P, vs.f)}`,
      faces: { in: [], out: [], clue: [vs.f], focus: [] },
      face: vs.f,
    };
  },
  describeBroke(P, broke, { faceName }) {
    if (broke.kind !== 'vslitherBroken') return null;
    if (broke.mode === 'pairDiff') {
      return {
        text: `neighboring ${broke.n} (${faceName(P, broke.face)}) and ${broke.n2} (${faceName(P, broke.face2)}) cannot both match their corner counts`,
        cells: [],
        area: [],
        face: broke.face,
      };
    }
    return {
      text: broke.over
        ? `the ${broke.n} square ${faceName(P, broke.face)} visits ${broke.got} corners (> ${broke.n})`
        : `the ${broke.n} square ${faceName(P, broke.face)} can reach at most ${broke.avail} corner${broke.avail === 1 ? '' : 's'} (< ${broke.n})`,
      cells: [],
      area: [],
      face: broke.face,
    };
  },
};
