// Maxi Loop region maximum-visit-length constraint module (pure logic, no DOM).
//
// Rules (always paired with `fullBoard: true` / Simple Loop + `p.regions`):
//   * Each numbered region `{ r, c, n }` (CSV `r:c:MX<n>`, `1 <= n <= |R|`) carries a corner number `n`.
//   * `n` is the exact maximum number of consecutive dots (turns allowed) that the single closed loop
//     passes through in a single unbroken visit inside that region without exiting:
//       - No visit inside the region may exceed `n` dots.
//       - At least one visit inside the region must have length exactly `n` dots.
//   * Unnumbered regions have no visit-length constraint.

import {
  regionOutlinePath, isRegionClueEdge, symmetryRegionClues, preservesRegionClueSymmetry,
} from './_regions.js';
import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

/** True if edge `x` touches any numbered Maxi Loop region (used for lookahead frontier). */
export function isMaxiloopEdge(P, x) {
  return Boolean(P.hasMaxiloop && isRegionClueEdge(P, x, P.maxiloopIdxByReg));
}

/** Attach compiled Maxi Loop structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileMaxiloop(compiled, raw) {
  const { cols, edgeA, edgeB } = compiled;
  const rawList = raw.maxiloop || [];
  if (!rawList.length || !compiled.hasRegions || compiled.regionsInvalid) {
    compiled.maxiloop = [];
    compiled.hasMaxiloop = false;
    compiled.maxiloopIdxByReg = null;
    compiled.maxiloopImpossible = Boolean(rawList.length && (!compiled.hasRegions || compiled.regionsInvalid));
    return;
  }

  const { numRegions, regionOf, regionList } = compiled;
  const idxByReg = new Int16Array(numRegions).fill(-1);
  const list = [];
  let impossible = false;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const cell = item.r * cols + item.c;
    const regId = cell >= 0 && cell < compiled.N ? regionOf[cell] : -1;
    if (regId < 0 || idxByReg[regId] >= 0) { impossible = true; continue; }
    const reg = regionList[regId];
    const sz = reg.cells.length;
    const n = item.n;
    if (!Number.isInteger(n) || n < 1 || n > sz) impossible = true;
    // Build compact local adjacency & border edge tables for fast component/path analysis
    const localOf = new Map();
    for (let u = 0; u < sz; u++) localOf.set(reg.cells[u], u);
    const intAdj = Array.from({ length: sz }, () => []);
    const innerLocalA = new Uint8Array(reg.innerEdges.length);
    const innerLocalB = new Uint8Array(reg.innerEdges.length);
    for (let j = 0; j < reg.innerEdges.length; j++) {
      const x = reg.innerEdges[j];
      const a = localOf.get(edgeA[x]);
      const b = localOf.get(edgeB[x]);
      innerLocalA[j] = a;
      innerLocalB[j] = b;
      intAdj[a].push([b, x]);
      intAdj[b].push([a, x]);
    }
    const adjOff = new Uint8Array(sz + 1);
    for (let u = 0; u < sz; u++) adjOff[u + 1] = adjOff[u] + intAdj[u].length;
    const adjNb = new Uint8Array(adjOff[sz]);
    const adjEdge = new Int32Array(adjOff[sz]);
    for (let u = 0; u < sz; u++) {
      const base = adjOff[u];
      const adj = intAdj[u];
      for (let j = 0; j < adj.length; j++) {
        adjNb[base + j] = adj[j][0];
        adjEdge[base + j] = adj[j][1];
      }
    }
    const bdrOf = Array.from({ length: sz }, () => []);
    for (let j = 0; j < reg.borderEdges.length; j++) {
      const x = reg.borderEdges[j];
      const a = edgeA[x], b = edgeB[x];
      const lu = regionOf[a] === regId ? localOf.get(a) : localOf.get(b);
      bdrOf[lu].push(x);
    }
    const bdrOff = new Uint8Array(sz + 1);
    for (let u = 0; u < sz; u++) bdrOff[u + 1] = bdrOff[u] + bdrOf[u].length;
    const bdrEdge = new Int32Array(bdrOff[sz]);
    for (let u = 0; u < sz; u++) {
      const base = bdrOff[u];
      const bo = bdrOf[u];
      for (let j = 0; j < bo.length; j++) bdrEdge[base + j] = bo[j];
    }
    const minVisits = Math.ceil(sz / Math.max(1, n));
    const maxVisits = 1 + Math.max(0, sz - n);
    if (reg.borderEdges.length === 0) {
      // Single region covering entire board: only valid if n === sz
      if (n !== sz) impossible = true;
    } else if (reg.borderEdges.length < 2 * minVisits) {
      impossible = true;
    }

    idxByReg[regId] = list.length;
    list.push({
      r: reg.topLeftR,
      c: reg.topLeftC,
      n,
      regId,
      sz,
      cells: reg.cells,
      borderEdges: reg.borderEdges,
      innerEdges: reg.innerEdges,
      innerLocalA,
      innerLocalB,
      intAdj,
      bdrOf,
      adjOff,
      adjNb,
      adjEdge,
      bdrOff,
      bdrEdge,
      minVisits,
      maxVisits,
    });
  }

  compiled.maxiloop = list;
  compiled.hasMaxiloop = list.length > 0;
  compiled.maxiloopIdxByReg = idxByReg;
  compiled.maxiloopImpossible = impossible;
}

function serializeMaxiloop(p, parts) {
  for (const mx of p.maxiloop || []) parts.push(`${mx.r}:${mx.c}:MX${mx.n}`);
}

function parseMaxiloopToken(r, c, tag, acc) {
  if (tag.length < 3 || tag[0] !== 'M' || tag[1] !== 'X') return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 1) return false;
  acc.maxiloop.push({ r, c, n });
  return true;
}

function symmetryMaxiloop(p, swap, flipR, flipC) {
  return symmetryRegionClues(p, p.maxiloop, '|MX:', (mx) => mx.n, swap, flipR, flipC);
}

function rotateMaxiloopCW(P) {
  const { rows } = P;
  return (P.maxiloop || []).map((mx) => ({ r: mx.c, c: rows - 1 - mx.r, n: mx.n }));
}

// ------------------------------------------------------------ Component & length-n visit analysis

// Two zero-GC scratch slots so `hasValidMaxiLengthNVisit(e, mx)` (slot 1) never aliases an outer
// `analyzeMaxiRegion(e, mx)` call (slot 0).
function makeMaxiSlot() {
  return {
    cap: 0,
    intDeg: new Uint8Array(0),
    bdrOnCell: new Uint8Array(0),
    bdrAvailCell: new Uint8Array(0),
    compId: new Int16Array(0),
    compSize: new Int16Array(0),
    res: {
      dead: false, hasCycle: false, maxComp: 0, hasClosedN: false,
      compId: null, compSize: null, bdrOn: 0, bdrUnk: 0,
      intDeg: null, bdrOnCell: null, bdrAvailCell: null,
    },
  };
}
const mxSlots = [makeMaxiSlot(), makeMaxiSlot()];
let mxVis = new Uint8Array(0);
let mxBudget = 0;

function ensureMaxiSlot(slot, sz) {
  if (slot.cap < sz) {
    const cap = Math.max(sz, slot.cap * 2, 32);
    slot.cap = cap;
    slot.intDeg = new Uint8Array(cap);
    slot.bdrOnCell = new Uint8Array(cap);
    slot.bdrAvailCell = new Uint8Array(cap);
    slot.compId = new Int16Array(cap);
    slot.compSize = new Int16Array(cap);
    slot.res.intDeg = slot.intDeg;
    slot.res.bdrOnCell = slot.bdrOnCell;
    slot.res.bdrAvailCell = slot.bdrAvailCell;
    slot.res.compId = slot.compId;
    slot.res.compSize = slot.compSize;
  }
}

function analyzeMaxiRegionInto(e, mx, slotIdx) {
  const { sz, adjOff, adjNb, adjEdge, bdrOff, bdrEdge, borderEdges, n } = mx;
  const slot = mxSlots[slotIdx];
  ensureMaxiSlot(slot, sz);
  const intDeg = slot.intDeg;
  const bdrOnCell = slot.bdrOnCell;
  const bdrAvailCell = slot.bdrAvailCell;
  const compId = slot.compId;
  const compSize = slot.compSize;
  let dead = false;

  for (let u = 0; u < sz; u++) {
    let deg = 0, avail = 0;
    for (let j = adjOff[u], end = adjOff[u + 1]; j < end; j++) {
      const v = e[adjEdge[j]];
      if (v === E_ON) { deg++; avail++; }
      else if (v === E_UNKNOWN) avail++;
    }
    intDeg[u] = deg;
    let bon = 0, bav = 0;
    for (let j = bdrOff[u], end = bdrOff[u + 1]; j < end; j++) {
      const v = e[bdrEdge[j]];
      if (v === E_ON) { bon++; bav++; }
      else if (v === E_UNKNOWN) bav++;
    }
    bdrOnCell[u] = bon;
    bdrAvailCell[u] = bav;
    if (deg + bon > 2 || avail + bav < 2) dead = true;
    compId[u] = -1;
  }

  let bdrOn = 0, bdrUnk = 0;
  for (let j = 0; j < borderEdges.length; j++) {
    const v = e[borderEdges[j]];
    if (v === E_ON) bdrOn++;
    else if (v === E_UNKNOWN) bdrUnk++;
  }

  let numComps = 0;
  let maxComp = 0;
  let hasCycle = false;
  let hasClosedN = false;

  for (let u = 0; u < sz; u++) {
    if (compId[u] >= 0) continue;
    if (intDeg[u] === 0) {
      const cid = numComps++;
      compId[u] = cid;
      compSize[cid] = 1;
      if (1 > maxComp) maxComp = 1;
      if (n === 1 && bdrOnCell[u] === 2) hasClosedN = true;
      continue;
    }
    if (intDeg[u] === 2) continue; // interior of path or cycle; handle in second pass
    // Open path starting at endpoint u (intDeg === 1)
    const cid = numComps++;
    let prev = -1, cur = u, len = 0;
    while (cur >= 0 && compId[cur] < 0) {
      compId[cur] = cid;
      len++;
      let nxt = -1;
      for (let j = adjOff[cur], end = adjOff[cur + 1]; j < end; j++) {
        if (e[adjEdge[j]] === E_ON && adjNb[j] !== prev) { nxt = adjNb[j]; break; }
      }
      prev = cur;
      cur = nxt;
    }
    compSize[cid] = len;
    if (len > maxComp) maxComp = len;
    if (len === n && bdrOnCell[u] >= 1 && bdrOnCell[prev] >= 1) hasClosedN = true;
  }

  // Remaining unvisited vertices with intDeg === 2 form internal closed cycle(s)
  for (let u = 0; u < sz; u++) {
    if (compId[u] >= 0) continue;
    hasCycle = true;
    const cid = numComps++;
    let prev = -1, cur = u, len = 0;
    while (cur >= 0 && compId[cur] < 0) {
      compId[cur] = cid;
      len++;
      let nxt = -1;
      for (let j = adjOff[cur], end = adjOff[cur + 1]; j < end; j++) {
        if (e[adjEdge[j]] === E_ON && adjNb[j] !== prev) { nxt = adjNb[j]; break; }
      }
      prev = cur;
      cur = nxt;
    }
    compSize[cid] = len;
    if (len > maxComp) maxComp = len;
  }

  if (borderEdges.length > 0) {
    if (hasCycle || maxComp > n) dead = true;
    if (bdrOn > 2 * mx.maxVisits || bdrOn + bdrUnk < 2 * mx.minVisits) dead = true;
    if (bdrUnk === 0 && (bdrOn & 1) !== 0) dead = true;
  } else if (hasCycle && maxComp !== n) {
    dead = true;
  }

  const res = slot.res;
  res.dead = dead;
  res.hasCycle = hasCycle;
  res.maxComp = maxComp;
  res.hasClosedN = hasClosedN;
  res.bdrOn = bdrOn;
  res.bdrUnk = bdrUnk;
  return res;
}

/**
 * Analyze current internal `E_ON` components and border counts for Maxi Loop region `mx`.
 * Returns a reused scratch descriptor `{ dead, hasCycle, maxComp, hasClosedN, compId, compSize, bdrOn, bdrUnk, intDeg, bdrOnCell, bdrAvailCell }`.
 */
export function analyzeMaxiRegion(e, mx) {
  return analyzeMaxiRegionInto(e, mx, 0);
}

function maxiLenDfs(e, n, adjOff, adjNb, adjEdge, intDeg, bdrOnCell, bdrAvailCell, u, depth, inEdgeWasOn) {
  if (--mxBudget <= 0) return true; // conservative bailout on huge regions (never false contradiction)
  if (depth === n) {
    if (bdrAvailCell[u] < 1 || bdrOnCell[u] > 1) return false;
    return intDeg[u] === (inEdgeWasOn ? 1 : 0);
  }
  if (depth > 1 && bdrOnCell[u] > 0) return false;
  const degU = intDeg[u];
  const inOn = inEdgeWasOn ? 1 : 0;
  for (let j = adjOff[u], end = adjOff[u + 1]; j < end; j++) {
    const nxt = adjNb[j];
    if (mxVis[nxt]) continue;
    const ev = e[adjEdge[j]];
    if (ev === E_OFF) continue;
    const outOn = ev === E_ON ? 1 : 0;
    if (depth === 1) {
      if (degU !== outOn) continue;
    } else if (degU !== inOn + outOn) {
      continue;
    }
    mxVis[nxt] = 1;
    if (maxiLenDfs(e, n, adjOff, adjNb, adjEdge, intDeg, bdrOnCell, bdrAvailCell, nxt, depth + 1, outOn === 1)) {
      mxVis[nxt] = 0;
      return true;
    }
    mxVis[nxt] = 0;
  }
  return false;
}

/**
 * Exact bounded DFS checking whether at least one valid unbroken length-`n` visit
 * `(v_0, v_1, ..., v_{n-1})` still fits inside region `mx` under edge state `e`.
 * Returns `true` if a valid length-`n` visit exists (or if conservative budget is hit).
 */
export function hasValidMaxiLengthNVisit(e, mx, pre = null) {
  const { sz, n, adjOff, adjNb, adjEdge, borderEdges } = mx;
  if (borderEdges.length === 0) return sz === n;
  const a = pre || analyzeMaxiRegionInto(e, mx, 1);
  if (n === 1) {
    const { intDeg, bdrAvailCell } = a;
    for (let u = 0; u < sz; u++) {
      if (intDeg[u] === 0 && bdrAvailCell[u] >= 2) return true;
    }
    return false;
  }
  if (a.hasClosedN) return true;
  if (a.dead) return false;

  const { intDeg, bdrOnCell, bdrAvailCell } = a;
  if (mxVis.length < sz) mxVis = new Uint8Array(Math.max(sz, 32));
  mxVis.fill(0, 0, sz);
  mxBudget = 2500;

  for (let start = 0; start < sz; start++) {
    if (bdrAvailCell[start] < 1 || bdrOnCell[start] > 1 || intDeg[start] > 1) continue;
    mxVis[start] = 1;
    if (maxiLenDfs(e, n, adjOff, adjNb, adjEdge, intDeg, bdrOnCell, bdrAvailCell, start, 1, false)) {
      mxVis[start] = 0;
      return true;
    }
    mxVis[start] = 0;
  }
  return false;
}

// ------------------------------------------------------------ Exact propagation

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

function isSingleMaxiSatisfied(P, e, mx) {
  const { ed } = P;
  const cells = mx.cells;
  for (let i = 0; i < cells.length; i++) {
    const c4 = cells[i] * 4;
    let deg = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) deg++;
    }
    if (deg !== 2) return false;
  }
  const a = analyzeMaxiRegion(e, mx);
  if (mx.borderEdges.length > 0 && a.hasCycle) return false;
  return a.maxComp === mx.n;
}

export function firstUnsatisfiedMaxiloop(P, e) {
  if (!P.hasMaxiloop) return -1;
  for (let k = 0; k < P.maxiloop.length; k++) {
    if (!isSingleMaxiSatisfied(P, e, P.maxiloop[k])) return k;
  }
  return -1;
}

function isMaxiloopSatisfied(P, e) {
  return firstUnsatisfiedMaxiloop(P, e) < 0;
}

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

// ------------------------------------------------------------ Live error states & Auto-X

/**
 * Zero-false-positive live error & satisfied ('done') states for Maxi Loop regions:
 *   - `'bad'` if any visit exceeds `n`, border bounds/parity are violated, or no length-`n` visit remains possible.
 *   - `'done'` if every dot in the region has 2 drawn loop segments and the longest unbroken visit equals `n`.
 */
export function maxiloopStates(P, marks) {
  if (!P.hasMaxiloop) return [];
  const e = marks.edges;
  return P.maxiloop.map((mx) => {
    const a = analyzeMaxiRegion(e, mx);
    if (a.dead || !hasValidMaxiLengthNVisit(e, mx, a)) return 'bad';
    if (isSingleMaxiSatisfied(P, e, mx)) return 'done';
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Maxi Loop (zero spoilers):
 *   - On `n === 1`: cross out all internal edges of the region.
 *   - Whenever a drawn internal path inside region `n` already has length `n`: cross out its remaining internal exits.
 */
function autoXMaxiloop(P, w, add) {
  if (!P.hasMaxiloop) return;
  for (let k = 0; k < P.maxiloop.length; k++) {
    const mx = P.maxiloop[k];
    if (mx.n === 1) {
      for (let i = 0; i < mx.innerEdges.length; i++) {
        const x = mx.innerEdges[i];
        if (w[x] !== 1) add(x);
      }
      continue;
    }
    const a = analyzeMaxiRegion(w, mx);
    if (a.maxComp < mx.n) continue;
    for (let u = 0; u < mx.sz; u++) {
      if (a.compSize[a.compId[u]] !== mx.n || a.intDeg[u] !== 1) continue;
      const adj = mx.intAdj[u];
      for (let j = 0; j < adj.length; j++) {
        const x = adj[j][1];
        if (w[x] !== 1) add(x);
      }
    }
  }
}

// ------------------------------------------------------------ Variant descriptor

export const maxiloopVariant = {
  id: 'maxiloop',
  name: 'Maxi Loop',
  field: 'maxiloop',
  ruleFlag: 'maxiOnly',
  closeInfoKey: 'mxIdx',
  active: (P) => Boolean(P && P.hasMaxiloop),
  stateKey: 'maxiloopState',
  helpCardId: 'help-card-maxiloop',
  helpClause: 'matching each numbered region’s corner number to the longest unbroken visit (consecutive dots) inside that region',
  guideAnchor: '#variant-maxiloop',
  hintClueLabel: 'the Maxi Loop region',
  hasHintClue: (P, rule) => Boolean(P && P.hasMaxiloop && rule.startsWith('maxi')),
  docSection: {
    id: 'variant-maxiloop',
    title: 'Maxi Loop',
    icon: '📏',
    summaryMd: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit **every dot** (Simple Loop). A corner number `n` in a region tells the **exact maximum number of consecutive dots** (turns allowed) the loop visits in a single unbroken stay inside that region without exiting: no visit may exceed `n` dots, and at least one visit must have length `n` (unnumbered regions have no limit).',
    summaryHtml: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit <b>every dot</b> (Simple Loop). A corner number <code>n</code> in a region tells the <b>exact maximum number of consecutive dots</b> (turns allowed) the loop visits in a single unbroken stay inside that region without exiting: no visit may exceed <code>n</code> dots, and at least one visit must have length <code>n</code> (unnumbered regions have no limit).',
  },
  compile: compileMaxiloop,
  serialize: serializeMaxiloop,
  parseToken: parseMaxiloopToken,
  symmetry: symmetryMaxiloop,
  rotateCW: rotateMaxiloopCW,
  isSatisfied: isMaxiloopSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedMaxiloopOnClose,
  propagateClue: propagateMaxiloopClue,
  clueStates: maxiloopStates,
  autoX: autoXMaxiloop,
  autoXIterative: false,
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.maxiloop?.length)) return null;
    return {
      id: 'maxiloop',
      cardId: 'help-card-maxiloop',
      icon: icon('<rect x="2" y="2" width="12" height="12" fill="none" stroke="#111" stroke-width="1.8"/><text x="5.2" y="6.2" font-size="6.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">3</text>'),
      text: 'Maxi Loop: corner number = longest unbroken visit (consecutive dots) inside that region',
    };
  },
  preservesSymmetry(P, def, cellMap) {
    if (!P.hasMaxiloop) return true;
    return preservesRegionClueSymmetry(P, cellMap, (r) => (P.maxiloopIdxByReg[r] >= 0 ? P.maxiloop[P.maxiloopIdxByReg[r]].n : -1));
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
  badKeyPrefix: 'mx',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const ox = vx(0) - S / 2, oy = vy(0) - S / 2;
    for (let k = 0; k < P.maxiloop.length; k++) {
      const mx = P.maxiloop[k];
      const isBad = states[k] === 'bad' && show.has(`mx${k}`);
      if (isBad) {
        const path = regionOutlinePath(P, mx.regId, ox, oy, S, S, 4);
        if (path) g += `<path class="region-bad" d="${path}"/>`;
      }
      const st = isBad ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const tx = (vx(mx.c) - S * 0.31).toFixed(1);
      const ty = (vy(mx.r) - S * 0.30).toFixed(1);
      const fs = (S * (mx.n >= 10 ? 0.25 : 0.29)).toFixed(1);
      g += `<text class="maxiloop-num${st}" x="${tx}" y="${ty}" font-size="${fs}">${mx.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const mx of P.maxiloop) {
      const tx = (mx.c - 0.31).toFixed(3);
      const ty = (mx.r - 0.30).toFixed(3);
      const fs = mx.n >= 10 ? 0.27 : 0.32;
      g += `<text class="maxiloop-num" x="${tx}" y="${ty}" font-size="${fs}" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">${mx.n}</text>`;
    }
    return g;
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
};
