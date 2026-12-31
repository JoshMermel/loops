// Maxi Loop human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import { formatChainEdgeSets } from './_segment_rays_rules.js';
import { createStampSet } from './_scratch.js';
import { analyzeMaxiRegion, hasValidMaxiLengthNVisit, firstUnsatisfiedMaxiloop } from './maxiloop.js';

// ------------------------------------------------------------ Exact solver propagation

/** Exact solver propagator for Maxi Loop region `kIdx` (called from `js/logic.js` `propagate()`). */
export function propagateMaxiloopClue(P, st, kIdx, setEdge) {
  const mx = P.maxiloop[kIdx];
  const e = st.e;
  const { sz, n, innerEdges, borderEdges, intAdj, minVisits, maxVisits } = mx;

  // Case 1: n === 1 -> every internal edge must be E_OFF
  if (n === 1) {
    for (let i = 0; i < innerEdges.length; i++) {
      if (e[innerEdges[i]] !== E_OFF && !setEdge(innerEdges[i], E_OFF)) return false;
    }
    return true;
  }

  const a = analyzeMaxiRegion(e, mx);
  if (a.dead) return false;
  if (borderEdges.length === 0) return true;

  // Case 2: exact cap (compSize === n) & merge overflow (compSize[u] + compSize[v] > n)
  const { innerLocalA, innerLocalB } = mx;
  for (let i = 0; i < innerEdges.length; i++) {
    const x = innerEdges[i];
    if (e[x] !== E_UNKNOWN) continue;
    const cu = a.compId[innerLocalA[i]], cv = a.compId[innerLocalB[i]];
    if (cu === cv) {
      // Would close an internal cycle inside the region!
      if (!setEdge(x, E_OFF)) return false;
      continue;
    }
    if (a.compSize[cu] >= n || a.compSize[cv] >= n || a.compSize[cu] + a.compSize[cv] > n) {
      if (!setEdge(x, E_OFF)) return false;
    }
  }

  // Case 3: border crossing capacity & parity bounds
  const minBdr = 2 * minVisits;
  const maxBdr = 2 * maxVisits;
  if (a.bdrOn === maxBdr && a.bdrUnk > 0) {
    for (let i = 0; i < borderEdges.length; i++) {
      if (e[borderEdges[i]] === E_UNKNOWN && !setEdge(borderEdges[i], E_OFF)) return false;
    }
  } else if (a.bdrOn + a.bdrUnk === minBdr && a.bdrUnk > 0) {
    for (let i = 0; i < borderEdges.length; i++) {
      if (e[borderEdges[i]] === E_UNKNOWN && !setEdge(borderEdges[i], E_ON)) return false;
    }
  } else if (a.bdrUnk === 1) {
    for (let i = 0; i < borderEdges.length; i++) {
      if (e[borderEdges[i]] === E_UNKNOWN) {
        if (!setEdge(borderEdges[i], (a.bdrOn & 1) !== 0 ? E_ON : E_OFF)) return false;
        break;
      }
    }
  }

  // Case 4: attainment check (must still admit at least one unbroken length-n visit)
  if (!a.hasClosedN) {
    if (!hasValidMaxiLengthNVisit(e, mx, a)) return false;
    // Test each undecided internal and border edge for forced attainment (O(edges * tiny DFS))
    if (sz <= 12) {
      for (let pass = 0; pass < 2; pass++) {
        const list = pass === 0 ? innerEdges : borderEdges;
        for (let i = 0; i < list.length; i++) {
          const x = list[i];
          if (e[x] !== E_UNKNOWN) continue;
          e[x] = E_OFF;
          const okOff = hasValidMaxiLengthNVisit(e, mx);
          e[x] = E_ON;
          const okOn = hasValidMaxiLengthNVisit(e, mx);
          e[x] = E_UNKNOWN;
          if (!okOff && !okOn) return false;
          if (!okOff) { if (!setEdge(x, E_ON)) return false; }
          else if (!okOn) { if (!setEdge(x, E_OFF)) return false; }
        }
      }
    }
  }

  // Ensure endpoints of any size-n component that now has no internal unknowns still have valid exits
  if (a.maxComp === n) {
    for (let u = 0; u < sz; u++) {
      if (a.compSize[a.compId[u]] !== n || a.intDeg[u] !== 1) continue;
      const adj = intAdj[u];
      for (let j = 0; j < adj.length; j++) {
        if (e[adj[j][1]] === E_UNKNOWN && !setEdge(adj[j][1], E_OFF)) return false;
      }
    }
  }

  return true;
}

// ------------------------------------------------------------ Satisfaction & contradiction checks



export function firstUnsatisfiedMaxiloopOnClose(P, st, closingEdge) {
  if (!P.hasMaxiloop) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedMaxiloop(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function maxiloopContradiction(P, st) {
  if (!P.hasMaxiloop) return null;
  const e = st.e;
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead || !hasValidMaxiLengthNVisit(e, mx, a)) {
      return {
        kind: 'maxiloop', mxIdx: k, regId: mx.regId, n: mx.n, cells: Array.from(mx.cells),
        overshoot: a.maxComp > mx.n,
      };
    }
  }
  return null;
}

// ------------------------------------------------------------ Shared local helpers

function applyEndpointDeg2(P, e, x, val, saved) {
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
        if (ex >= 0 && e[ex] === E_UNKNOWN) { saved.push(ex); e[ex] = E_OFF; }
      }
    } else if (on + unk === 2 && unk > 0) {
      for (let d = 0; d < 4; d++) {
        const ex = ed[w4 + d];
        if (ex >= 0 && e[ex] === E_UNKNOWN) { saved.push(ex); e[ex] = E_ON; }
      }
    }
  }
  return true;
}

// Reusable zero-GC scratch buffers for Maxi Loop rules
const mxSaved = [];
const mxSeen = createStampSet();

function undoSaved(e, saved) {
  for (let i = saved.length - 1; i >= 0; i--) e[saved[i]] = E_UNKNOWN;
}

// ------------------------------------------------------------ Human-style Maxi Loop rules

/** Beginner (weight 2): A `1` region cannot contain any internal segments (every visit has length 1 dot). */
export function findMaxiOneNoInternal(P, st) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n !== 1) continue;
    const sets = [];
    for (let i = 0; i < mx.innerEdges.length; i++) {
      const x = mx.innerEdges[i];
      if (e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
    }
    if (sets.length) {
      out.push({
        sets,
        info: { mxIdx: k, regId: mx.regId, n: 1, anchor: mx.cells[0], area: Array.from(mx.cells) },
      });
    }
  }
  return out;
}

/** Beginner (weight 3): An internal path of length `n` inside a region `n` cannot extend further internally. */
export function findMaxiCap(P, st) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n < 2) continue;
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead || a.maxComp < mx.n) continue;
    const sets = [];
    mxSeen.next(P.numEdges);
    const endpoints = [];
    const { adjOff, adjEdge } = mx;
    for (let u = 0; u < mx.sz; u++) {
      if (a.compSize[a.compId[u]] !== mx.n || a.intDeg[u] !== 1) continue;
      for (let j = adjOff[u], end = adjOff[u + 1]; j < end; j++) {
        const x = adjEdge[j];
        if (e[x] === E_UNKNOWN && !mxSeen.testAndAdd(x)) {
          sets.push(['e', x, E_OFF]);
          endpoints.push(mx.cells[u]);
        }
      }
    }
    if (sets.length) {
      out.push({
        sets,
        info: { mxIdx: k, regId: mx.regId, n: mx.n, anchor: mx.cells[0], focus: endpoints, area: Array.from(mx.cells) },
      });
    }
  }
  return out;
}

/** Beginner (weight 5): An undecided internal edge that would merge two runs to length `> n` must be crossed out. */
export function findMaxiNoMerge(P, st, opts = null) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n < 2) continue;
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead) continue;
    const { innerEdges, innerLocalA, innerLocalB } = mx;
    for (let i = 0; i < innerEdges.length; i++) {
      const x = innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const cu = a.compId[innerLocalA[i]], cv = a.compId[innerLocalB[i]];
      if (cu === cv) continue;
      const su = a.compSize[cu], sv = a.compSize[cv];
      if (su + sv > mx.n && su < mx.n && sv < mx.n) {
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            mxIdx: k, regId: mx.regId, n: mx.n, edge: x, lenU: su, lenV: sv,
            anchor: mx.cells[0], area: Array.from(mx.cells),
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Beginner (weight 6): A region with `n === |R|` must be visited in a single unbroken stay:
 *   - Exactly 2 border crossings (cap extra borders when 2 are drawn; draw last 2 open borders).
 *   - For `|R| >= 2`, every dot must connect to at least one internal neighbor, so any dot with
 *     only 1 available internal edge must draw it.
 */
export function findMaxiFullVisit(P, st) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n !== mx.sz || mx.borderEdges.length === 0) continue;
    let bOn = 0, bUnk = 0;
    for (let i = 0; i < mx.borderEdges.length; i++) {
      const v = e[mx.borderEdges[i]];
      if (v === E_ON) bOn++;
      else if (v === E_UNKNOWN) bUnk++;
    }
    if (bUnk > 0) {
      if (bOn === 2) {
        const sets = [];
        for (let i = 0; i < mx.borderEdges.length; i++) {
          if (e[mx.borderEdges[i]] === E_UNKNOWN) sets.push(['e', mx.borderEdges[i], E_OFF]);
        }
        out.push({
          sets,
          info: { mxIdx: k, regId: mx.regId, n: mx.n, mode: 'cap', anchor: mx.cells[0], area: Array.from(mx.cells) },
        });
        continue;
      }
      if (bOn + bUnk === 2) {
        const sets = [];
        for (let i = 0; i < mx.borderEdges.length; i++) {
          if (e[mx.borderEdges[i]] === E_UNKNOWN) sets.push(['e', mx.borderEdges[i], E_ON]);
        }
        out.push({
          sets,
          info: { mxIdx: k, regId: mx.regId, n: mx.n, mode: 'force', anchor: mx.cells[0], area: Array.from(mx.cells) },
        });
        continue;
      }
    }
    // Every dot in an n === |R| (>= 2) region must have >= 1 internal segment
    if (mx.sz >= 2) {
      const sets = [];
      mxSeen.next(P.numEdges);
      const focus = [];
      const { adjOff, adjEdge } = mx;
      for (let u = 0; u < mx.sz; u++) {
        let on = 0, unk = 0, lastUnk = -1;
        for (let j = adjOff[u], end = adjOff[u + 1]; j < end; j++) {
          const ex = adjEdge[j];
          const ev = e[ex];
          if (ev === E_ON) on++;
          else if (ev === E_UNKNOWN) { unk++; lastUnk = ex; }
        }
        if (on === 0 && unk === 1 && !mxSeen.testAndAdd(lastUnk)) {
          sets.push(['e', lastUnk, E_ON]);
          focus.push(mx.cells[u]);
        }
      }
      if (sets.length) {
        out.push({
          sets,
          info: { mxIdx: k, regId: mx.regId, n: mx.n, mode: 'leaf', anchor: mx.cells[0], focus, area: Array.from(mx.cells) },
        });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 14): Visit-count border bounds (`2*ceil(|R|/n) <= borderON <= 2*(1 + |R| - n)`).
 * Also catches border crossing parity when only 1 border edge remains undecided.
 */
export function findMaxiBorderBound(P, st) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n === mx.sz || mx.borderEdges.length === 0) continue;
    let bOn = 0, bUnk = 0, lastUnk = -1;
    for (let i = 0; i < mx.borderEdges.length; i++) {
      const v = e[mx.borderEdges[i]];
      if (v === E_ON) bOn++;
      else if (v === E_UNKNOWN) { bUnk++; lastUnk = mx.borderEdges[i]; }
    }
    if (bUnk === 0) continue;
    const minBdr = 2 * mx.minVisits;
    const maxBdr = 2 * mx.maxVisits;
    if (bOn === maxBdr) {
      const sets = [];
      for (let i = 0; i < mx.borderEdges.length; i++) {
        if (e[mx.borderEdges[i]] === E_UNKNOWN) sets.push(['e', mx.borderEdges[i], E_OFF]);
      }
      out.push({
        sets,
        info: {
          mxIdx: k, regId: mx.regId, n: mx.n, sz: mx.sz, mode: 'maxCap',
          maxVisits: mx.maxVisits, anchor: mx.cells[0], area: Array.from(mx.cells),
        },
      });
    } else if (bOn + bUnk === minBdr) {
      const sets = [];
      for (let i = 0; i < mx.borderEdges.length; i++) {
        if (e[mx.borderEdges[i]] === E_UNKNOWN) sets.push(['e', mx.borderEdges[i], E_ON]);
      }
      out.push({
        sets,
        info: {
          mxIdx: k, regId: mx.regId, n: mx.n, sz: mx.sz, mode: 'minFloor',
          minVisits: mx.minVisits, anchor: mx.cells[0], area: Array.from(mx.cells),
        },
      });
    } else if (bUnk === 1) {
      const val = (bOn & 1) !== 0 ? E_ON : E_OFF;
      out.push({
        sets: [['e', lastUnk, val]],
        info: {
          mxIdx: k, regId: mx.regId, n: mx.n, sz: mx.sz, mode: 'parity',
          edge: lastUnk, forceVal: val, anchor: mx.cells[0], area: Array.from(mx.cells),
        },
      });
    }
  }
  return out;
}

/**
 * Medium (weight 17): Crossing out a border edge `x` because exiting the region there
 * leaves no unbroken path of length `n` anywhere inside the region.
 */
export function findMaxiNoEarlyExit(P, st, opts = null) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n < 2 || mx.sz > 12 || mx.borderEdges.length === 0) continue;
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead || a.hasClosedN) continue;
    for (let i = 0; i < mx.borderEdges.length; i++) {
      const x = mx.borderEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      e[x] = E_ON;
      const a2 = analyzeMaxiRegion(e, mx);
      const okOn = a2.dead || hasValidMaxiLengthNVisit(e, mx, a2);
      e[x] = E_UNKNOWN;
      if (!okOn) {
        const innerCell = P.regionOf[P.edgeA[x]] === mx.regId ? P.edgeA[x] : P.edgeB[x];
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            mxIdx: k, regId: mx.regId, n: mx.n, edge: x, cell: innerCell,
            anchor: mx.cells[0], area: Array.from(mx.cells),
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Medium (weight 21): Drawing an internal edge `x` because cutting `x` leaves the region
 * unable to fit any unbroken length-`n` visit.
 */
export function findMaxiMustSpan(P, st, opts = null) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n < 2 || mx.sz > 12 || mx.borderEdges.length === 0) continue;
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead || a.hasClosedN) continue;
    for (let i = 0; i < mx.innerEdges.length; i++) {
      const x = mx.innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      e[x] = E_OFF;
      const a2 = analyzeMaxiRegion(e, mx);
      const okOff = a2.dead || hasValidMaxiLengthNVisit(e, mx, a2);
      e[x] = E_UNKNOWN;
      if (!okOff) {
        out.push({
          sets: [['e', x, E_ON]],
          info: {
            mxIdx: k, regId: mx.regId, n: mx.n, edge: x,
            anchor: mx.cells[0], area: Array.from(mx.cells),
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Medium (weight 25): Crossing out an internal edge `x` because drawing `x` leaves no valid
 * length-`n` visit inside the region (without branching/overshooting or trapping an endpoint).
 */
export function findMaxiBlockMax(P, st, opts = null) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n < 2 || mx.sz > 12 || mx.borderEdges.length === 0) continue;
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead || a.hasClosedN) continue;
    for (let i = 0; i < mx.innerEdges.length; i++) {
      const x = mx.innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      e[x] = E_ON;
      const a2 = analyzeMaxiRegion(e, mx);
      const okOn = a2.dead || hasValidMaxiLengthNVisit(e, mx, a2);
      e[x] = E_UNKNOWN;
      if (!okOn) {
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            mxIdx: k, regId: mx.regId, n: mx.n, edge: x,
            anchor: mx.cells[0], area: Array.from(mx.cells),
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Hard (weight 32): Drawing a border edge `x` because crossing out `x` leaves no length-`n` visit
 * with valid border exits at both ends.
 */
export function findMaxiBorderExitForce(P, st, opts = null) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n < 2 || mx.sz > 12 || mx.borderEdges.length === 0) continue;
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead || a.hasClosedN) continue;
    for (let i = 0; i < mx.borderEdges.length; i++) {
      const x = mx.borderEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      e[x] = E_OFF;
      const a2 = analyzeMaxiRegion(e, mx);
      const okOff = a2.dead || hasValidMaxiLengthNVisit(e, mx, a2);
      e[x] = E_UNKNOWN;
      if (!okOff) {
        const innerCell = P.regionOf[P.edgeA[x]] === mx.regId ? P.edgeA[x] : P.edgeB[x];
        out.push({
          sets: [['e', x, E_ON]],
          info: {
            mxIdx: k, regId: mx.regId, n: mx.n, edge: x, cell: innerCell,
            anchor: mx.cells[0], area: Array.from(mx.cells),
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Hard (weight 38): Single-region 1-step degree-2 closure conflict (`maxiEdgeConflict`).
 * Setting an edge `x` (internal or border of `mx`) plus immediate degree-2 completion at `x`'s endpoints
 * either overshoots `n`, violates border visit-count bounds, or destroys all length-`n` visits.
 */
export function findMaxiEdgeConflict(P, st, opts = null) {
  if (!P.hasMaxiloop) return [];
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];

  const testVal = (mx, x, val) => {
    mxSaved.length = 0;
    const okDeg = applyEndpointDeg2(P, e, x, val, mxSaved);
    let reason = null;
    if (okDeg && mxSaved.length > 1) {
      const a = analyzeMaxiRegion(e, mx);
      if (a.maxComp > mx.n) reason = 'overshoot';
      else if (a.hasCycle) reason = 'cycle';
      else if (a.bdrOn > 2 * mx.maxVisits || a.bdrOn + a.bdrUnk < 2 * mx.minVisits || (a.bdrUnk === 0 && (a.bdrOn & 1) !== 0)) {
        reason = 'border';
      } else if (a.dead || !hasValidMaxiLengthNVisit(e, mx, a)) {
        reason = 'noMax';
      }
    }
    undoSaved(e, mxSaved);
    return reason;
  };

  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.sz > 12 || mx.borderEdges.length === 0) continue;
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? mx.innerEdges : mx.borderEdges;
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        if (e[x] !== E_UNKNOWN) continue;
        const badOn = testVal(mx, x, E_ON);
        const badOff = testVal(mx, x, E_OFF);
        if (badOn && !badOff) {
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              mxIdx: k, regId: mx.regId, n: mx.n, edge: x, forceVal: E_OFF, reason: badOn,
              anchor: mx.cells[0], area: Array.from(mx.cells),
            },
          });
          if (fast) return out;
        } else if (badOff && !badOn) {
          out.push({
            sets: [['e', x, E_ON]],
            info: {
              mxIdx: k, regId: mx.regId, n: mx.n, edge: x, forceVal: E_ON, reason: badOff,
              anchor: mx.cells[0], area: Array.from(mx.cells),
            },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

/**
 * Hard (weight 44): Two adjacent Maxi Loop regions sharing a border edge `x` (`maxiRegionPair`).
 * Setting `x` (plus immediate border-bound/cap consequences on region A and degree-2 closure) breaks region B.
 */
export function findMaxiRegionPair(P, st, opts = null) {
  if (!P.hasMaxiloop || P.maxiloop.length < 2) return [];
  const { edgeA, edgeB, regionOf, maxiloopIdxByReg } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  mxSeen.next(P.numEdges);

  const propagateLight = (mxA) => {
    const a = analyzeMaxiRegion(e, mxA);
    if (a.dead) return false;
    // Apply immediate border saturation on mxA (cap at 2*maxVisits or floor at 2*minVisits)
    if (a.bdrOn === 2 * mxA.maxVisits && a.bdrUnk > 0) {
      for (let i = 0; i < mxA.borderEdges.length; i++) {
        const y = mxA.borderEdges[i];
        if (e[y] === E_UNKNOWN) {
          if (!applyEndpointDeg2(P, e, y, E_OFF, mxSaved)) return false;
        }
      }
    } else if (a.bdrOn + a.bdrUnk === 2 * mxA.minVisits && a.bdrUnk > 0) {
      for (let i = 0; i < mxA.borderEdges.length; i++) {
        const y = mxA.borderEdges[i];
        if (e[y] === E_UNKNOWN) {
          if (!applyEndpointDeg2(P, e, y, E_ON, mxSaved)) return false;
        }
      }
    }
    return true;
  };

  for (let kA = 0; kA < P.maxiloop.length; kA++) {
    const mxA = P.maxiloop[kA];
    for (let i = 0; i < mxA.borderEdges.length; i++) {
      const x = mxA.borderEdges[i];
      if (e[x] !== E_UNKNOWN || mxSeen.has(x)) continue;
      const rA = regionOf[edgeA[x]], rB = regionOf[edgeB[x]];
      const otherReg = rA === mxA.regId ? rB : rA;
      const kB = otherReg >= 0 ? maxiloopIdxByReg[otherReg] : -1;
      if (kB < 0 || kB === kA) continue;
      const mxB = P.maxiloop[kB];

      for (let m = 0; m < 2; m++) {
        const tryVal = m === 0 ? E_ON : E_OFF;
        const forceVal = m === 0 ? E_OFF : E_ON;
        mxSaved.length = 0;
        let ok = applyEndpointDeg2(P, e, x, tryVal, mxSaved);
        if (ok) ok = propagateLight(mxA);
        let brokeB = false;
        if (ok && mxSaved.length > 1) {
          const bSt = analyzeMaxiRegion(e, mxB);
          if (bSt.dead || !hasValidMaxiLengthNVisit(e, mxB, bSt)) brokeB = true;
        }
        undoSaved(e, mxSaved);
        if (brokeB) {
          mxSeen.add(x);
          out.push({
            sets: [['e', x, forceVal]],
            info: {
              mxIdx: kA, otherIdx: kB, regId: mxA.regId, otherRegId: mxB.regId,
              n: mxA.n, otherN: mxB.n, edge: x, forceVal,
              anchor: mxA.cells[0], otherAnchor: mxB.cells[0],
              area: [...mxA.cells, ...mxB.cells],
            },
          });
          if (fast) return out;
          break;
        }
      }
    }
  }
  return out;
}

export const MAXILOOP_RULES = [
  { id: 'maxiOneNoInternal', tier: 'Beginner', weight: 2, maxiOnly: true, find: findMaxiOneNoInternal, label: 'a Maxi Loop 1 region can only have 1-dot visits, so no internal segments can be drawn inside it' },
  { id: 'maxiCap', tier: 'Beginner', weight: 3, maxiOnly: true, find: findMaxiCap, label: 'an internal path that has already reached a region’s maximum length n must exit the region rather than extend further inside' },
  { id: 'maxiNoMerge', tier: 'Beginner', weight: 5, maxiOnly: true, find: findMaxiNoMerge, label: 'an internal segment that would merge two runs in a region past its maximum length n cannot be drawn' },
  { id: 'maxiFullVisit', tier: 'Beginner', weight: 6, maxiOnly: true, find: findMaxiFullVisit, label: 'a Maxi Loop region whose number equals its total dot count must be traversed in a single visit (exactly 2 border crossings)' },
  { id: 'maxiBorderBound', tier: 'Medium', weight: 14, maxiOnly: true, find: findMaxiBorderBound, label: 'a Maxi Loop region’s visit-count capacity or even-crossing parity forces its remaining border edges' },
  { id: 'maxiNoEarlyExit', tier: 'Medium', weight: 17, maxiOnly: true, find: findMaxiNoEarlyExit, label: 'a border exit that would prevent a Maxi Loop region from fitting any unbroken visit of length n cannot be used' },
  { id: 'maxiMustSpan', tier: 'Medium', weight: 21, maxiOnly: true, find: findMaxiMustSpan, label: 'an internal segment without which no unbroken length-n visit can fit in the region must be drawn' },
  { id: 'maxiBlockMax', tier: 'Medium', weight: 25, maxiOnly: true, find: findMaxiBlockMax, label: 'an internal segment that would leave no valid way to achieve an unbroken length-n visit cannot be drawn' },
  { id: 'maxiBorderExitForce', tier: 'Hard', weight: 32, maxiOnly: true, find: findMaxiBorderExitForce, label: 'a border crossing required so the region’s length-n visit can exit at both ends must be drawn' },
  { id: 'maxiEdgeConflict', tier: 'Hard', weight: 38, maxiOnly: true, find: findMaxiEdgeConflict, label: 'an edge choice whose immediate degree-2 consequences break a Maxi Loop region’s max-visit rule is ruled out' },
  { id: 'maxiRegionPair', tier: 'Hard', weight: 44, maxiOnly: true, noDoc: 'rare adjacent-region border interaction; kept for custom boards', find: findMaxiRegionPair, label: 'a shared border choice between two neighboring Maxi Loop regions breaks the neighboring region' },
];

// ------------------------------------------------------------ Lookahead helpers (for js/imagine.js)

export function findEasyMaxiloopStep(P, st, tryEmit) {
  const r1 = findMaxiOneNoInternal(P, st);
  for (let i = 0; i < r1.length; i++) { const m = tryEmit('maxiOneNoInternal', r1[i].sets, r1[i].info); if (m) return m; }
  const r2 = findMaxiCap(P, st);
  for (let i = 0; i < r2.length; i++) { const m = tryEmit('maxiCap', r2[i].sets, r2[i].info); if (m) return m; }
  const r3 = findMaxiNoMerge(P, st, { fast: true });
  for (let i = 0; i < r3.length; i++) { const m = tryEmit('maxiNoMerge', r3[i].sets, r3[i].info); if (m) return m; }
  const r4 = findMaxiFullVisit(P, st);
  for (let i = 0; i < r4.length; i++) { const m = tryEmit('maxiFullVisit', r4[i].sets, r4[i].info); if (m) return m; }
  return null;
}

export function findMediumMaxiloopStep(P, st, tryEmit) {
  const r1 = findMaxiBorderBound(P, st);
  for (let i = 0; i < r1.length; i++) { const m = tryEmit('maxiBorderBound', r1[i].sets, r1[i].info); if (m) return m; }
  const r2 = findMaxiNoEarlyExit(P, st, { fast: true });
  for (let i = 0; i < r2.length; i++) { const m = tryEmit('maxiNoEarlyExit', r2[i].sets, r2[i].info); if (m) return m; }
  const r3 = findMaxiMustSpan(P, st, { fast: true });
  for (let i = 0; i < r3.length; i++) { const m = tryEmit('maxiMustSpan', r3[i].sets, r3[i].info); if (m) return m; }
  const r4 = findMaxiBlockMax(P, st, { fast: true });
  for (let i = 0; i < r4.length; i++) { const m = tryEmit('maxiBlockMax', r4[i].sets, r4[i].info); if (m) return m; }
  return null;
}

// ------------------------------------------------------------ Explainers & chain prose

const dotsWord = (n) => (n === 1 ? '1 dot' : `${n} dots`);

function explainMaxiloop(P, { rule, info, targets }, { cellName, edgeName, describeMarks, roles, nudgeRoles }) {
  if (!rule.startsWith('maxi')) return null;
  if (roles && info.focus) {
    for (const u of info.focus) {
      roles.focus.push(u);
      nudgeRoles?.focus.push(u);
    }
  }
  const regLbl = `the ${info.n}-region at ${cellName(P, info.anchor)}`;
  switch (rule) {
    case 'maxiOneNoInternal':
      return {
        nudge: `Look at ${regLbl} — every visit can contain at most 1 dot.`,
        text: `In ${regLbl}, every visit has length 1 dot, so no internal segments can be used: ${describeMarks(P, targets)}.`,
      };
    case 'maxiCap':
      return {
        nudge: `A path inside ${regLbl} has already reached ${dotsWord(info.n)}.`,
        text: `This internal path in ${regLbl} already visits ${dotsWord(info.n)} in a row, so it must exit the region instead of extending further: ${describeMarks(P, targets)}.`,
      };
    case 'maxiNoMerge':
      return {
        nudge: `Check what drawing ${edgeName(P, info.edge)} would do to the visit length inside ${regLbl}.`,
        text: `Drawing ${edgeName(P, info.edge)} would join a ${info.lenU}-dot run and a ${info.lenV}-dot run inside ${regLbl} (${info.lenU + info.lenV} > ${info.n}): ${describeMarks(P, targets)}.`,
      };
    case 'maxiFullVisit':
      return {
        nudge: info.mode === 'leaf'
          ? `Every dot in ${regLbl} must connect inside the region to form one ${info.n}-dot visit.`
          : `Look at the border crossings of ${regLbl} — all ${info.n} dots must form one single visit.`,
        text: info.mode === 'cap'
          ? `${regLbl} must be visited in one unbroken stay of ${dotsWord(info.n)} (2 border crossings), and both crossings are already drawn: ${describeMarks(P, targets)}.`
          : info.mode === 'force'
            ? `${regLbl} must be visited in one unbroken stay of ${dotsWord(info.n)} (2 border crossings), and only 2 border exits remain open: ${describeMarks(P, targets)}.`
            : `All ${dotsWord(info.n)} in ${regLbl} must connect in one visit, so any dot with only one internal neighbor left must use it: ${describeMarks(P, targets)}.`,
      };
    case 'maxiBorderBound': {
      let text;
      if (info.mode === 'maxCap') {
        text = `A ${info.sz}-dot region with max visit ${info.n} (${regLbl}) can make at most ${info.maxVisits} visits (${2 * info.maxVisits} border crossings), all already drawn: ${describeMarks(P, targets)}.`;
      } else if (info.mode === 'minFloor') {
        text = `A ${info.sz}-dot region with max visit ${info.n} (${regLbl}) needs at least ${info.minVisits} separate visits (${2 * info.minVisits} border crossings), so every remaining border exit is forced: ${describeMarks(P, targets)}.`;
      } else {
        text = `The loop must cross the border of ${regLbl} an even number of times, fixing its last border edge: ${describeMarks(P, targets)}.`;
      }
      return {
        nudge: `Count the border crossings of ${regLbl}.`,
        text,
      };
    }
    case 'maxiNoEarlyExit':
      return {
        nudge: `See whether ${regLbl} can still fit a ${info.n}-dot visit if the loop exits at ${cellName(P, info.cell)}.`,
        text: `Exiting ${regLbl} via ${edgeName(P, info.edge)} leaves no remaining path inside the region able to reach ${dotsWord(info.n)}: ${describeMarks(P, targets)}.`,
      };
    case 'maxiMustSpan':
      return {
        nudge: `Check where a ${info.n}-dot visit can still fit inside ${regLbl}.`,
        text: `Without ${edgeName(P, info.edge)}, no unbroken visit inside ${regLbl} can reach ${dotsWord(info.n)}: ${describeMarks(P, targets)}.`,
      };
    case 'maxiBlockMax':
      return {
        nudge: `Check whether drawing ${edgeName(P, info.edge)} still leaves room for a valid ${info.n}-dot visit in ${regLbl}.`,
        text: `Drawing ${edgeName(P, info.edge)} leaves no valid way for ${regLbl} to fit an unbroken ${info.n}-dot visit: ${describeMarks(P, targets)}.`,
      };
    case 'maxiBorderExitForce':
      return {
        nudge: `Look at the border exits around ${regLbl} and where a ${info.n}-dot visit can enter and leave.`,
        text: `Without border exit ${edgeName(P, info.edge)}, no ${info.n}-dot visit inside ${regLbl} can exit at both ends: ${describeMarks(P, targets)}.`,
      };
    case 'maxiEdgeConflict': {
      const tried = info.forceVal === E_OFF ? 'Drawing' : 'Crossing out';
      const why = info.reason === 'overshoot'
        ? `forces a visit longer than ${info.n}`
        : info.reason === 'border'
          ? 'breaks its border crossing count'
          : `leaves no valid ${info.n}-dot visit`;
      return {
        nudge: `Check what ${tried.toLowerCase()} ${edgeName(P, info.edge)} forces inside ${regLbl}.`,
        text: `${tried} ${edgeName(P, info.edge)} immediately ${why} in ${regLbl}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'maxiRegionPair': {
      const otherLbl = `the neighboring ${info.otherN}-region at ${cellName(P, info.otherAnchor)}`;
      const tried = info.forceVal === E_OFF ? 'Drawing' : 'Crossing out';
      return {
        nudge: `Compare the border choices between ${regLbl} and ${otherLbl}.`,
        text: `${tried} ${edgeName(P, info.edge)} saturates ${regLbl} and leaves ${otherLbl} with no valid way to achieve max visit ${info.otherN}: ${describeMarks(P, targets)}.`,
      };
    }
    default:
      return null;
  }
}

function describeMaxiChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, sets, info } = s;
  if (!rule.startsWith('maxi')) return null;
  const reg = info && info.anchor >= 0 ? `Maxi Loop ${info.n}-region at ${cellName(P, info.anchor)}` : 'the Maxi Loop region';
  return `${reg} ${formatChainEdgeSets(P, sets, edgeName, joinList)}`;
}

function describeMaxiCloseTarget(P, info, { cellName }) {
  if (!P.hasMaxiloop || info.mxIdx === undefined || info.mxIdx < 0) return null;
  const mx = P.maxiloop[info.mxIdx];
  if (!mx) return null;
  return {
    label: `the Maxi Loop ${mx.n}-region at ${cellName(P, mx.cells[0])}`,
    shortLabel: `Maxi Loop ${mx.n}-region`,
    cells: [mx.cells[0]],
    area: Array.from(mx.cells),
  };
}

function describeMaxiBroke(P, broke, { cellName }) {
  if (broke.kind !== 'maxiloop') return null;
  const mx = P.maxiloop && P.maxiloop[broke.mxIdx];
  const anchor = mx ? mx.cells[0] : (broke.cells && broke.cells[0]);
  const n = mx ? mx.n : broke.n;
  const text = broke.overshoot
    ? `the Maxi Loop ${n}-region at ${cellName(P, anchor)} exceeds max visit ${n}`
    : `the Maxi Loop ${n}-region at ${cellName(P, anchor)} can no longer achieve max visit ${n}`;
  return { text, cells: anchor >= 0 ? [anchor] : [], area: broke.cells || [] };
}

export const maxiloopRules = {
  docSection: {
    id: 'variant-maxiloop',
    title: 'Maxi Loop',
    icon: '📏',
    summaryMd: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit **every dot** (Simple Loop). A corner number `n` in a region tells the **exact maximum number of consecutive dots** (turns allowed) the loop visits in a single unbroken stay inside that region without exiting: no visit may exceed `n` dots, and at least one visit must have length `n` (unnumbered regions have no limit).',
    summaryHtml: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit <b>every dot</b> (Simple Loop). A corner number <code>n</code> in a region tells the <b>exact maximum number of consecutive dots</b> (turns allowed) the loop visits in a single unbroken stay inside that region without exiting: no visit may exceed <code>n</code> dots, and at least one visit must have length <code>n</code> (unnumbered regions have no limit).',
  },
  auditLabel: 'Maxi Loop regions',
  auditSeed: 94513,
  auditRaw(raw) {
    if (!raw.maxiloop || !raw.maxiloop.length) return null;
    if (!raw.regions || raw.regions.length !== raw.rows * raw.cols) return 'maxiloop requires valid regions partition';
    const counts = new Map();
    for (const rid of raw.regions) if (rid >= 0) counts.set(rid, (counts.get(rid) || 0) + 1);
    const seenReg = new Set();
    for (const mx of raw.maxiloop) {
      if (!Number.isInteger(mx.r) || !Number.isInteger(mx.c) || mx.r < 0 || mx.r >= raw.rows || mx.c < 0 || mx.c >= raw.cols) {
        return 'maxiloop clue outside board';
      }
      const rid = raw.regions[mx.r * raw.cols + mx.c];
      if (rid < 0) return 'maxiloop clue on void cell';
      if (seenReg.has(rid)) return 'duplicate maxiloop clue on same region';
      seenReg.add(rid);
      const sz = counts.get(rid) || 0;
      if (!Number.isInteger(mx.n) || mx.n < 1 || mx.n > sz) return `bad maxiloop number ${mx.n} for region size ${sz}`;
    }
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const mx of P.maxiloop) {
      const tx = (vx(mx.c) - S * 0.31).toFixed(1);
      const ty = (vy(mx.r) - S * 0.30).toFixed(1);
      const fs = (S * (mx.n >= 10 ? 0.25 : 0.29)).toFixed(1);
      g += `<text x="${tx}" y="${ty}" font-size="${fs}" font-weight="700" fill="#0f766e" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${mx.n}</text>`;
    }
    return g;
  },
  rules: MAXILOOP_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedMaxiloopOnClose,
  explain: explainMaxiloop,
  describeChainStep: describeMaxiChainStep,
  describeCloseTarget: describeMaxiCloseTarget,
  describeBroke: describeMaxiBroke,
};
