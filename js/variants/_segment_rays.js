// Shared intersection-grid straight-segment & two-arm placement helpers (pure logic, no DOM).
// Reused by vertex-length single-loop variants (Geradeweg, Shingoki, Balance Loop, etc.).

import { E_UNKNOWN, E_ON, E_OFF, OFF, DIR_WORD } from '../constants.js';

export { DIR_WORD };
export const PERP_DIRS = [[1, 3], [0, 2], [1, 3], [0, 2]];
export const CORNERS = [[0, 1], [1, 2], [2, 3], [3, 0]];

/** Build orthogonal ray edge & vertex lists up to `maxSteps` edges from `cell` (stopping at border/void). */
export function buildVertexRays(P, cell, maxSteps) {
  const { ed, nb, isVoid } = P;
  const rayE = [[], [], [], []];
  const rayV = [[cell], [cell], [cell], [cell]];
  for (let d = 0; d < 4; d++) {
    const re = rayE[d], rv = rayV[d];
    let cur = cell;
    for (let step = 0; step < maxSteps; step++) {
      const x = ed[cur * 4 + d];
      if (x < 0) break;
      const nxt = nb[cur * 4 + d];
      if (nxt < 0 || isVoid[nxt]) break;
      re.push(x);
      rv.push(nxt);
      cur = nxt;
    }
  }
  return { rayE, rayV };
}

/** Measure contiguous E_ON edges from vertex `start` along direction `dir`. */
export function drawnArmLen(ed, nb, e, start, dir) {
  let len = 0, cur = start;
  while (true) {
    const x = ed[cur * 4 + dir];
    if (x < 0 || e[x] !== E_ON) break;
    len++;
    cur = nb[cur * 4 + dir];
  }
  return len;
}

/**
 * Static check: can a leg of exact length `len` along `d` exist on the board/voids with >=1 perpendicular
 * exit at its endpoint and passing optional `cellOk(u, s)` for each vertex `s = 1..len`?
 */
function legStaticFits(P, rayE, rayV, d, len, cellOk = null) {
  const re = rayE[d], rv = rayV[d];
  if (re.length < len) return false;
  if (cellOk) {
    for (let s = 1; s <= len; s++) if (!cellOk(rv[s], s, len)) return false;
  }
  const end = rv[len];
  const [p0, p1] = PERP_DIRS[d];
  if (P.ed[end * 4 + p0] < 0 && P.ed[end * 4 + p1] < 0) return false;
  return true;
}

/**
 * Build a static two-arm placement (`kind`: `'V'`, `'H'`, or `'C'`) starting from a vertex clue
 * with arms `(d1, len1)` and `(d2, len2)`. Automatically puts inactive clue exits, arm caps,
 * and strictly interior perpendicular edges into `offEdges` (deduplicated).
 */
export function buildTwoArmPlacement(P, rayE, rayV, kind, d1, len1, d2, len2, cellOk = null) {
  if (!legStaticFits(P, rayE, rayV, d1, len1, cellOk) || !legStaticFits(P, rayE, rayV, d2, len2, cellOk)) {
    return null;
  }
  const ed = P.ed;
  const onEdges = [];
  const offSet = new Set();
  const midCells = [];

  const addLeg = (d, len) => {
    const re = rayE[d], rv = rayV[d];
    const [p0, p1] = PERP_DIRS[d];
    for (let s = 0; s < len; s++) onEdges.push(re[s]);
    if (len < re.length) offSet.add(re[len]);
    for (let s = 1; s < len; s++) {
      const u = rv[s];
      midCells.push(u);
      const x0 = ed[u * 4 + p0];
      const x1 = ed[u * 4 + p1];
      if (x0 >= 0) offSet.add(x0);
      if (x1 >= 0) offSet.add(x1);
    }
  };
  addLeg(d1, len1);
  addLeg(d2, len2);

  for (let d = 0; d < 4; d++) {
    if (d === d1 || d === d2) continue;
    if (rayE[d].length > 0) offSet.add(rayE[d][0]);
  }

  const end1 = rayV[d1][len1];
  const end2 = rayV[d2][len2];
  const [e1p0, e1p1] = PERP_DIRS[d1];
  const [e2p0, e2p1] = PERP_DIRS[d2];
  return {
    kind,
    d1, len1, d2, len2,
    onEdges: Int32Array.from(onEdges),
    offEdges: Int32Array.from(offSet),
    midCells: Int32Array.from(midCells),
    end1,
    end1p0: ed[end1 * 4 + e1p0],
    end1p1: ed[end1 * 4 + e1p1],
    end2,
    end2p0: ed[end2 * 4 + e2p0],
    end2p1: ed[end2 * 4 + e2p1],
  };
}

/** True if static two-arm placement `pl` is consistent with current edge/cell state `st`. */
export function twoArmPlacementFeasible(st, pl) {
  const e = st.e;
  const cell = st.cell;

  const on = pl.onEdges;
  for (let i = 0; i < on.length; i++) if (e[on[i]] === E_OFF) return false;

  const off = pl.offEdges;
  for (let i = 0; i < off.length; i++) if (e[off[i]] === E_ON) return false;

  if (cell) {
    const mc = pl.midCells;
    for (let i = 0; i < mc.length; i++) if (cell[mc[i]] === OFF) return false;
    if (cell[pl.end1] === OFF || cell[pl.end2] === OFF) return false;
  }

  const e1v0 = pl.end1p0 >= 0 ? e[pl.end1p0] : E_OFF;
  const e1v1 = pl.end1p1 >= 0 ? e[pl.end1p1] : E_OFF;
  if (e1v0 === E_OFF && e1v1 === E_OFF) return false;
  if (e1v0 === E_ON && e1v1 === E_ON) return false;

  const e2v0 = pl.end2p0 >= 0 ? e[pl.end2p0] : E_OFF;
  const e2v1 = pl.end2p1 >= 0 ? e[pl.end2p1] : E_OFF;
  if (e2v0 === E_OFF && e2v1 === E_OFF) return false;
  if (e2v0 === E_ON && e2v1 === E_ON) return false;

  return true;
}

/** Collect all watch/wakeup edges touched by `placements` plus immediate incident ray edges. */
export function collectPlacementWatchEdges(rayE, placements) {
  const watchSet = new Set();
  for (let pi = 0; pi < placements.length; pi++) {
    const pl = placements[pi];
    for (let j = 0; j < pl.onEdges.length; j++) watchSet.add(pl.onEdges[j]);
    for (let j = 0; j < pl.offEdges.length; j++) watchSet.add(pl.offEdges[j]);
    if (pl.end1p0 >= 0) watchSet.add(pl.end1p0);
    if (pl.end1p1 >= 0) watchSet.add(pl.end1p1);
    if (pl.end2p0 >= 0) watchSet.add(pl.end2p0);
    if (pl.end2p1 >= 0) watchSet.add(pl.end2p1);
  }
  for (let d = 0; d < 4; d++) {
    if (rayE[d].length > 0) watchSet.add(rayE[d][0]);
  }
  return Int32Array.from(watchSet);
}

/** Build compact CSR edge-to-clue wakeup table and edge mask from per-clue `watchEdges`. */
export function buildEdgeWakeCSR(numEdges, edgeA, clues) {
  const edgeLists = Array.from({ length: numEdges }, () => []);
  const edgeMask = new Uint8Array(numEdges);
  for (let k = 0; k < clues.length; k++) {
    const we = clues[k].watchEdges;
    for (let i = 0; i < we.length; i++) {
      const x = we[i];
      if (x >= 0 && edgeA[x] >= 0) {
        edgeMask[x] = 1;
        edgeLists[x].push(k);
      }
    }
  }
  const off = new Int32Array(numEdges + 1);
  let total = 0;
  for (let x = 0; x < numEdges; x++) {
    off[x] = total;
    total += edgeLists[x].length;
  }
  off[numEdges] = total;
  const data = new Int16Array(total);
  let pos = 0;
  for (let x = 0; x < numEdges; x++) {
    const lst = edgeLists[x];
    for (let j = 0; j < lst.length; j++) data[pos++] = lst[j];
  }
  return { off, data, edgeMask };
}

// Reusable zero-allocation scratch buffers for tallyTwoArmPlacements (never called recursively)
let segStamp = new Int32Array(0);
let segOnCnt = new Int32Array(0);
let segOffCnt = new Int32Array(0);
let segStampSeq = 0;

function ensureSegScratch(numEdges) {
  if (segStamp.length >= numEdges) return;
  segStamp = new Int32Array(numEdges);
  segOnCnt = new Int32Array(numEdges);
  segOffCnt = new Int32Array(numEdges);
}

/**
 * Tally per-edge ON/OFF counts across every feasible two-arm placement (including conditional
 * endpoint 90° turn forcings). Returns `{ count, seq, stamp, onCnt, offCnt }`.
 * When `skipFeas` is true, `placements[0..limit-1]` are already known feasible under `st`.
 */
function tallyTwoArmPlacements(P, st, placements, limit = placements.length, skipFeas = false) {
  const e = st.e;
  const cell = st.cell;
  ensureSegScratch(P.numEdges);
  if (++segStampSeq >= 0x7ffffff0) { segStamp.fill(0); segStampSeq = 1; }
  const curSeq = segStampSeq;
  const stamp = segStamp;
  const onCnt = segOnCnt;
  const offCnt = segOffCnt;

  let count = 0;
  let hasH = false, hasV = false, hasC = false;
  for (let pi = 0; pi < limit; pi++) {
    const pl = placements[pi];
    const on = pl.onEdges;
    const off = pl.offEdges;
    const e1p0 = pl.end1p0, e1p1 = pl.end1p1;
    const e1v0 = e1p0 >= 0 ? e[e1p0] : E_OFF;
    const e1v1 = e1p1 >= 0 ? e[e1p1] : E_OFF;
    const e2p0 = pl.end2p0, e2p1 = pl.end2p1;
    const e2v0 = e2p0 >= 0 ? e[e2p0] : E_OFF;
    const e2v1 = e2p1 >= 0 ? e[e2p1] : E_OFF;

    if (!skipFeas) {
      let ok = true;
      for (let j = 0; j < on.length; j++) {
        if (e[on[j]] === E_OFF) { ok = false; break; }
      }
      if (!ok) continue;

      if ((e1v0 === E_OFF && e1v1 === E_OFF) || (e1v0 === E_ON && e1v1 === E_ON)) continue;
      if ((e2v0 === E_OFF && e2v1 === E_OFF) || (e2v0 === E_ON && e2v1 === E_ON)) continue;

      for (let j = 0; j < off.length; j++) {
        if (e[off[j]] === E_ON) { ok = false; break; }
      }
      if (!ok) continue;

      if (cell) {
        if (cell[pl.end1] === OFF || cell[pl.end2] === OFF) continue;
        const mc = pl.midCells;
        for (let j = 0; j < mc.length; j++) {
          if (cell[mc[j]] === OFF) { ok = false; break; }
        }
        if (!ok) continue;
      }
    }

    count++;
    const pk = pl.kind;
    if (pk === 'H') hasH = true;
    else if (pk === 'V') hasV = true;
    else hasC = true;

    for (let j = 0; j < on.length; j++) {
      const x = on[j];
      if (e[x] !== E_UNKNOWN) continue;
      if (stamp[x] !== curSeq) { stamp[x] = curSeq; onCnt[x] = 1; offCnt[x] = 0; }
      else onCnt[x]++;
    }
    for (let j = 0; j < off.length; j++) {
      const x = off[j];
      if (e[x] !== E_UNKNOWN) continue;
      if (stamp[x] !== curSeq) { stamp[x] = curSeq; onCnt[x] = 0; offCnt[x] = 1; }
      else offCnt[x]++;
    }
    if (e1v0 === E_OFF && e1v1 === E_UNKNOWN) {
      if (stamp[e1p1] !== curSeq) { stamp[e1p1] = curSeq; onCnt[e1p1] = 1; offCnt[e1p1] = 0; }
      else onCnt[e1p1]++;
    } else if (e1v1 === E_OFF && e1v0 === E_UNKNOWN) {
      if (stamp[e1p0] !== curSeq) { stamp[e1p0] = curSeq; onCnt[e1p0] = 1; offCnt[e1p0] = 0; }
      else onCnt[e1p0]++;
    } else if (e1v0 === E_ON && e1v1 === E_UNKNOWN) {
      if (stamp[e1p1] !== curSeq) { stamp[e1p1] = curSeq; onCnt[e1p1] = 0; offCnt[e1p1] = 1; }
      else offCnt[e1p1]++;
    } else if (e1v1 === E_ON && e1v0 === E_UNKNOWN) {
      if (stamp[e1p0] !== curSeq) { stamp[e1p0] = curSeq; onCnt[e1p0] = 0; offCnt[e1p0] = 1; }
      else offCnt[e1p0]++;
    }
    if (e2v0 === E_OFF && e2v1 === E_UNKNOWN) {
      if (stamp[e2p1] !== curSeq) { stamp[e2p1] = curSeq; onCnt[e2p1] = 1; offCnt[e2p1] = 0; }
      else onCnt[e2p1]++;
    } else if (e2v1 === E_OFF && e2v0 === E_UNKNOWN) {
      if (stamp[e2p0] !== curSeq) { stamp[e2p0] = curSeq; onCnt[e2p0] = 1; offCnt[e2p0] = 0; }
      else onCnt[e2p0]++;
    } else if (e2v0 === E_ON && e2v1 === E_UNKNOWN) {
      if (stamp[e2p1] !== curSeq) { stamp[e2p1] = curSeq; onCnt[e2p1] = 0; offCnt[e2p1] = 1; }
      else offCnt[e2p1]++;
    } else if (e2v1 === E_ON && e2v0 === E_UNKNOWN) {
      if (stamp[e2p0] !== curSeq) { stamp[e2p0] = curSeq; onCnt[e2p0] = 0; offCnt[e2p0] = 1; }
      else offCnt[e2p0]++;
    }
  }
  return { count, hasH, hasV, hasC, seq: curSeq, stamp, onCnt, offCnt };
}

/** Propagate exact placement intersection for one vertex clue (`watchEdges` + `placements`). */
export function propagateTwoArmClue(P, st, clue, setEdge, placements = clue.placements) {
  const { count, seq, stamp, onCnt, offCnt } = tallyTwoArmPlacements(P, st, placements);
  if (count === 0) return false;
  const e = st.e;
  const we = clue.watchEdges;
  for (let i = 0; i < we.length; i++) {
    const x = we[i];
    if (e[x] !== E_UNKNOWN || stamp[x] !== seq) continue;
    if (onCnt[x] === count) {
      if (!setEdge(x, E_ON)) return false;
    } else if (offCnt[x] === count) {
      if (!setEdge(x, E_OFF)) return false;
    }
  }
  return true;
}

/** Return forced `['e', x, E_ON|E_OFF]` moves and surviving layout kinds from exact placement intersection. */
export function intersectTwoArmClue(P, st, clue, placements = clue.placements) {
  const e = st.e;
  const we = clue.watchEdges;
  let hasUnk = false;
  for (let i = 0; i < we.length; i++) {
    if (e[we[i]] === E_UNKNOWN) { hasUnk = true; break; }
  }
  if (!hasUnk) return { count: 1, hasH: false, hasV: false, hasC: false, sets: [] };
  const { count, hasH, hasV, hasC, seq, stamp, onCnt, offCnt } = tallyTwoArmPlacements(P, st, placements);
  if (count === 0) return { count: 0, hasH: false, hasV: false, hasC: false, sets: [] };
  const sets = [];
  for (let i = 0; i < we.length; i++) {
    const x = we[i];
    if (e[x] !== E_UNKNOWN || stamp[x] !== seq) continue;
    if (onCnt[x] === count) sets.push(['e', x, E_ON]);
    else if (offCnt[x] === count) sets.push(['e', x, E_OFF]);
  }
  return { count, hasH, hasV, hasC, sets };
}

/**
 * Classify a clue's forced two-arm moves `sets` by location relative to `cl` (`cell`, `rayE`):
 * incident exit ON/OFF directions, non-incident ray ON/OFF directions, and perpendicular straight/turn forcings.
 */
export function classifyTwoArmMoves(P, st, cl, sets) {
  const c4 = cl.cell * 4;
  const ed = P.ed;
  const e = st.e;
  let cntOn = 0;
  for (let d = 0; d < 4; d++) {
    const ex = ed[c4 + d];
    if (ex >= 0 && e[ex] === E_ON) cntOn++;
  }
  const incOnDirs = [], incOffDirs = [], rayOnDirs = [], rayOffDirs = [];
  let hasMidStraight = false, hasEndTurn = false;
  const pushDir = (arr, d) => { if (!arr.includes(d)) arr.push(d); };
  for (let i = 0; i < sets.length; i++) {
    const x = sets[i][1], v = sets[i][2];
    let matched = false;
    for (let d = 0; d < 4; d++) {
      if (ed[c4 + d] === x) {
        pushDir(v === E_ON ? incOnDirs : incOffDirs, d);
        matched = true;
        break;
      }
    }
    if (matched) continue;
    for (let d = 0; d < 4; d++) {
      if (cl.rayE[d].includes(x)) {
        pushDir(v === E_ON ? rayOnDirs : rayOffDirs, d);
        matched = true;
        break;
      }
    }
    if (!matched) {
      if (v === E_ON) hasEndTurn = true;
      else hasMidStraight = true;
    }
  }
  return { cntOn, incOnDirs, incOffDirs, rayOnDirs, rayOffDirs, hasMidStraight, hasEndTurn };
}

/**
 * When a layout intersection both caps a ray (`E_OFF` on a ray edge) and extends an edge (`E_ON`),
 * emit the ray cap(s) first so the follow-up extension appears as a crisp next Beginner step.
 */
export function preferRayCaps(cl, sets) {
  let hasOn = false;
  const rayCaps = [];
  for (let i = 0; i < sets.length; i++) {
    if (sets[i][2] === E_ON) { hasOn = true; continue; }
    const x = sets[i][1];
    for (let d = 0; d < 4; d++) {
      if (cl.rayE[d].includes(x)) { rayCaps.push(sets[i]); break; }
    }
  }
  return (hasOn && rayCaps.length > 0) ? rayCaps : sets;
}

/** Zero-allocation boolean version of `legFailureReason` (true iff leg fits locally). */
export function legFitsFast(P, st, rayE, rayV, d, len, badCellPred = null) {
  const re = rayE[d], rv = rayV[d];
  if (re.length < len) return false;
  const e = st.e, cell = st.cell, ed = P.ed;
  const [p0, p1] = PERP_DIRS[d];
  for (let s = 0; s < len; s++) if (e[re[s]] === E_OFF) return false;
  for (let s = 1; s < len; s++) {
    const u = rv[s];
    if (cell && cell[u] === OFF) return false;
    if (badCellPred && badCellPred(u, s)) return false;
    const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
    if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) return false;
  }
  const end = rv[len];
  if (cell && cell[end] === OFF) return false;
  if (badCellPred && badCellPred(end, len)) return false;
  if (len < re.length && e[re[len]] === E_ON) return false;
  const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
  const v0 = ep0 >= 0 ? e[ep0] : E_OFF;
  const v1 = ep1 >= 0 ? e[ep1] : E_OFF;
  if (v0 === E_OFF && v1 === E_OFF) return false;
  if (v0 === E_ON && v1 === E_ON) return false;
  return true;
}

/**
 * Return `null` if a standalone leg of exact length `len` along `d` fits locally,
 * or a structured blocker `{ why, ... }` for clear human hints.
 * Optional `badCellCheck(u, s)` can reject variant-specific cell collisions (`1 <= s <= len`).
 */
export function legFailureReason(P, st, rayE, rayV, d, len, badCellCheck = null) {
  const re = rayE[d], rv = rayV[d];
  if (re.length < len) return { why: 'wall' };
  const e = st.e, cell = st.cell, ed = P.ed;
  const [p0, p1] = PERP_DIRS[d];
  for (let s = 0; s < len; s++) if (e[re[s]] === E_OFF) return { why: 'wall' };
  for (let s = 1; s < len; s++) {
    const u = rv[s];
    if (cell && cell[u] === OFF) return { why: 'wall' };
    if (badCellCheck) {
      const custom = badCellCheck(u, s);
      if (custom) return custom;
    }
    const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
    if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) return { why: 'perpLine', hit: u };
  }
  const end = rv[len];
  if (cell && cell[end] === OFF) return { why: 'endDead', end };
  if (badCellCheck) {
    const custom = badCellCheck(end, len);
    if (custom) return custom;
  }
  if (len < re.length && e[re[len]] === E_ON) return { why: 'overshoot', end };
  const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
  const v0 = ep0 >= 0 ? e[ep0] : E_OFF;
  const v1 = ep1 >= 0 ? e[ep1] : E_OFF;
  if (v0 === E_OFF && v1 === E_OFF) return { why: 'endDead', end };
  if (v0 === E_ON && v1 === E_ON) return { why: 'endFull', end };
  return null;
}

/** True if a drawn arm of length `len` along `d` is capped (border/void, X/Auto-X, or drawn 90° turn). */
export function isArmCapped(P, e, autoX, rayE, rayV, d, len) {
  const re = rayE[d];
  if (len >= re.length) return true;
  const cap = re[len];
  if (e[cap] === E_OFF || (autoX && autoX[cap])) return true;
  const end = rayV[d][len];
  const [p0, p1] = PERP_DIRS[d];
  const ep0 = P.ed[end * 4 + p0], ep1 = P.ed[end * 4 + p1];
  return (ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON);
}

/**
 * Summarize per-direction arm length bounds across all currently feasible placements of `cl`,
 * plus simple open straight-line reach per direction (`dirReach`).
 * Only called when a hint rule fires (zero hot-path cost).
 */
export function summarizeTwoArmBounds(P, st, cl, placements = cl.placements) {
  const e = st.e, cell = st.cell;
  const minLen = [99, 99, 99, 99];
  const maxLen = [0, 0, 0, 0];
  const dirReach = [0, 0, 0, 0];
  for (let d = 0; d < 4; d++) {
    const re = cl.rayE[d], rv = cl.rayV[d];
    let r = 0;
    for (let s = 0; s < re.length; s++) {
      if (e[re[s]] === E_OFF || (cell && cell[rv[s + 1]] === OFF)) break;
      r++;
    }
    dirReach[d] = r;
  }
  const pls = placements;
  for (let i = 0; i < pls.length; i++) {
    const pl = pls[i];
    if (!twoArmPlacementFeasible(st, pl)) continue;
    if (pl.len1 < minLen[pl.d1]) minLen[pl.d1] = pl.len1;
    if (pl.len1 > maxLen[pl.d1]) maxLen[pl.d1] = pl.len1;
    if (pl.len2 < minLen[pl.d2]) minLen[pl.d2] = pl.len2;
    if (pl.len2 > maxLen[pl.d2]) maxLen[pl.d2] = pl.len2;
  }
  for (let d = 0; d < 4; d++) if (minLen[d] === 99) minLen[d] = 0;
  return { minLen, maxLen, dirReach };
}

/** Format forced edge sets as `"draws A1–A2 and blocks B1–B2"` for `describeChainStep`. */
export function formatChainEdgeSets(P, sets, edgeName, joinList) {
  const on = [], off = [];
  for (let i = 0; i < sets.length; i++) {
    const [k, idx, val] = sets[i];
    if (k !== 'e') continue;
    if (val === E_ON) on.push(edgeName(P, idx));
    else if (val === E_OFF) off.push(edgeName(P, idx));
  }
  const parts = [];
  if (on.length) parts.push(`draws ${joinList(on)}`);
  if (off.length) parts.push(`blocks ${joinList(off)}`);
  return parts.join(' and ');
}

// Reusable zero-allocation scratch buffers for findTwoArmPair & findTwoArmEndConflict (never called recursively)
let pairSimE = new Int8Array(0);
let pairApplied = new Int32Array(0);
let pairSeenB = new Int32Array(0);
let pairSeenBSeq = 0;
let pairSeenKey = new Int32Array(0);
let pairSeenKeySeq = 0;
let pairEndTouch = new Int32Array(0);
let pairEndTouchSeq = 0;
let pairCandX = new Int32Array(64);
let pairCandMask = new Uint8Array(64);
const pairFeasA = [];
const pairSubA = [];
let ecDegBuf = new Uint8Array(0);
let ecSeen = new Int32Array(0);
let ecSeenSeq = 0;
const ecUndo = [];
const ecFeasBuf = [];

/**
 * Shared single-clue degree-2 closure conflict finder for vertex-ray variants (Geradeweg, Balance Loop).
 * If drawing an undecided edge `x` in `cl.watchEdges` completes degree 2 at a degree-1 endpoint
 * (crossing out its remaining open exits) and leaves `cl` with zero feasible layouts, cross out `x`.
 */
export function findTwoArmEndConflict(P, st, clues, opts = null) {
  if (!clues || !clues.length) return [];
  const fast = Boolean(opts && opts.fast);
  const getPlacements = (opts && opts.getPlacements) || ((_st, cl) => cl.placements);
  const { N, numEdges, ed, edgeA, edgeB } = P;
  const e = st.e;
  if (ecDegBuf.length < N) ecDegBuf = new Uint8Array(N);
  ecDegBuf.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) {
    if (e[x] === E_ON) {
      ecDegBuf[edgeA[x]]++;
      ecDegBuf[edgeB[x]]++;
    }
  }
  if (ecSeen.length < numEdges) { ecSeen = new Int32Array(numEdges); ecSeenSeq = 0; }
  if (++ecSeenSeq >= 0x7ffffff0) { ecSeen.fill(0); ecSeenSeq = 1; }
  const seenSeq = ecSeenSeq;
  const out = [];
  for (let k = 0; k < clues.length; k++) {
    const cl = clues[k];
    const pls = getPlacements(st, cl);
    let feasLen = 0;
    for (let i = 0; i < pls.length; i++) {
      if (twoArmPlacementFeasible(st, pls[i])) ecFeasBuf[feasLen++] = pls[i];
    }
    if (feasLen < 2) continue;
    const we = cl.watchEdges;
    for (let i = 0; i < we.length; i++) {
      const x = we[i];
      if (e[x] !== E_UNKNOWN || ecSeen[x] === seenSeq) continue;
      const a = edgeA[x], b = edgeB[x];
      const aOne = ecDegBuf[a] === 1, bOne = ecDegBuf[b] === 1;
      if (!aOne && !bOne) continue;

      ecUndo.length = 0;
      e[x] = E_ON;
      ecUndo.push(x);
      let anyClosedOff = false;
      if (aOne) {
        const a4 = a * 4;
        for (let d = 0; d < 4; d++) {
          const ux = ed[a4 + d];
          if (ux >= 0 && e[ux] === E_UNKNOWN) { e[ux] = E_OFF; ecUndo.push(ux); anyClosedOff = true; }
        }
      }
      if (bOne) {
        const b4 = b * 4;
        for (let d = 0; d < 4; d++) {
          const ux = ed[b4 + d];
          if (ux >= 0 && e[ux] === E_UNKNOWN) { e[ux] = E_OFF; ecUndo.push(ux); anyClosedOff = true; }
        }
      }
      let anyOk = true;
      if (anyClosedOff) {
        anyOk = false;
        for (let j = 0; j < feasLen; j++) {
          if (twoArmPlacementFeasible(st, ecFeasBuf[j])) { anyOk = true; break; }
        }
      }
      const closedOff = !anyOk ? ecUndo.slice(1) : null;
      for (let u = 0; u < ecUndo.length; u++) e[ecUndo[u]] = E_UNKNOWN;

      if (!anyOk) {
        ecSeen[x] = seenSeq;
        const closedVerts = [];
        if (aOne) closedVerts.push(a);
        if (bOne) closedVerts.push(b);
        out.push({
          sets: [['e', x, E_OFF]],
          info: { clueIdx: k, clue: cl, cell: cl.cell, edge: x, closedVerts, closedOff },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

function ensurePairScratch(numEdges, numClues) {
  if (pairSimE.length < numEdges) {
    pairSimE = new Int8Array(numEdges);
    pairApplied = new Int32Array(numEdges);
    pairEndTouch = new Int32Array(numEdges);
    pairEndTouchSeq = 0;
  }
  if (pairSeenKey.length < numEdges * 2) {
    pairSeenKey = new Int32Array(numEdges * 2);
    pairSeenKeySeq = 0;
  }
  if (pairSeenB.length < numClues) {
    pairSeenB = new Int32Array(numClues);
    pairSeenBSeq = 0;
  }
}

/**
 * Shared 2-clue pair interaction finder for vertex-ray variants (Balance Loop, Geradeweg, Shingoki).
 * Tests each undecided exit edge `x` incident to a clue `A` (`E_ON` / `E_OFF`). If that choice
 * forces additional ray edges on `A` that immediately leave a neighboring clue `B` with zero
 * feasible placements, then the opposite state of `x` is forced.
 */
export function findTwoArmPair(P, st, clues, wakeOff, wakeData, opts = null) {
  if (!clues || clues.length < 2 || !wakeOff || !wakeData) return [];
  const fast = Boolean(opts && opts.fast);
  const includeWatchEdges = Boolean(opts && opts.includeWatchEdges);
  const getPlacements = (opts && opts.getPlacements) || ((_st, cl) => cl.placements);
  const e = st.e;
  const ed = P.ed;
  ensurePairScratch(P.numEdges, clues.length);
  pairSimE.set(e);
  const simE = pairSimE;
  const simSt = { e: simE, cell: st.cell, shColor: st.shColor };
  const applied = pairApplied;
  const seenB = pairSeenB;
  if (++pairSeenKeySeq >= 0x7ffffff0) { pairSeenKey.fill(0); pairSeenKeySeq = 1; }
  const keySeq = pairSeenKeySeq;
  const out = [];

  const tryEdgeOnClue = (a, clA, c4, weA, feasLen, x, d, tryMask = 3) => {
    for (let m = 0; m < 2; m++) {
      if ((tryMask & (1 << m)) === 0) continue;
      const tryVal = m === 0 ? E_ON : E_OFF;
      const forceVal = m === 0 ? E_OFF : E_ON;
      const key = x * 2 + (forceVal === E_ON ? 1 : 0);
      if (pairSeenKey[key] === keySeq) continue;

      simE[x] = tryVal;
      // Every pl in pairFeasA was already feasible under `st`; only edge `x` changed to `tryVal`
      let subLen = 0;
      if (tryVal === E_ON) {
        for (let i = 0; i < feasLen; i++) {
          const pl = pairFeasA[i];
          if ((pl.end1p0 === x && pl.end1p1 >= 0 && simE[pl.end1p1] === E_ON)
            || (pl.end1p1 === x && pl.end1p0 >= 0 && simE[pl.end1p0] === E_ON)
            || (pl.end2p0 === x && pl.end2p1 >= 0 && simE[pl.end2p1] === E_ON)
            || (pl.end2p1 === x && pl.end2p0 >= 0 && simE[pl.end2p0] === E_ON)) continue;
          const off = pl.offEdges;
          let bad = false;
          for (let j = 0; j < off.length; j++) if (off[j] === x) { bad = true; break; }
          if (!bad) pairSubA[subLen++] = pl;
        }
      } else {
        for (let i = 0; i < feasLen; i++) {
          const pl = pairFeasA[i];
          if ((pl.end1p0 === x && (pl.end1p1 < 0 || simE[pl.end1p1] === E_OFF))
            || (pl.end1p1 === x && (pl.end1p0 < 0 || simE[pl.end1p0] === E_OFF))
            || (pl.end2p0 === x && (pl.end2p1 < 0 || simE[pl.end2p1] === E_OFF))
            || (pl.end2p1 === x && (pl.end2p0 < 0 || simE[pl.end2p0] === E_OFF))) continue;
          const on = pl.onEdges;
          let bad = false;
          for (let j = 0; j < on.length; j++) if (on[j] === x) { bad = true; break; }
          if (!bad) pairSubA[subLen++] = pl;
        }
      }
      if (subLen === 0 || subLen === feasLen) {
        simE[x] = E_UNKNOWN;
        continue;
      }

      const { count, hasH, hasV, hasC, seq, stamp, onCnt, offCnt } = tallyTwoArmPlacements(P, simSt, pairSubA, subLen, true);
      let appLen = 0;
      applied[appLen++] = x;
      let forcedEdge = -1, forcedEdgeVal = 0;
      if (count > 0) {
        for (let i = 0; i < weA.length; i++) {
          const y = weA[i];
          if (simE[y] !== E_UNKNOWN || stamp[y] !== seq) continue;
          if (onCnt[y] === count) {
            simE[y] = E_ON;
            applied[appLen++] = y;
            if (forcedEdge < 0 || forcedEdgeVal !== E_ON) { forcedEdge = y; forcedEdgeVal = E_ON; }
          } else if (offCnt[y] === count) {
            simE[y] = E_OFF;
            applied[appLen++] = y;
            if (forcedEdge < 0) { forcedEdge = y; forcedEdgeVal = E_OFF; }
          }
        }
      }

      let brokenB = -1;
      if (appLen > 1) {
        if (++pairSeenBSeq >= 0x7ffffff0) { seenB.fill(0); pairSeenBSeq = 1; }
        const bSeq = pairSeenBSeq;
        seenB[a] = bSeq;
        for (let i = 0; i < appLen && brokenB < 0; i++) {
          const y = applied[i];
          for (let k = wakeOff[y]; k < wakeOff[y + 1]; k++) {
            const b = wakeData[k];
            if (seenB[b] === bSeq) continue;
            seenB[b] = bSeq;
            const plsB = getPlacements(simSt, clues[b]);
            let anyOk = false;
            for (let j = 0; j < plsB.length; j++) {
              if (twoArmPlacementFeasible(simSt, plsB[j])) { anyOk = true; break; }
            }
            if (!anyOk) { brokenB = b; break; }
          }
        }
      }

      if (brokenB < 0) {
        for (let i = 0; i < appLen; i++) simE[applied[i]] = E_UNKNOWN;
        continue;
      }
      pairSeenKey[key] = keySeq;
      const clB = clues[brokenB];
      // Prefer naming a forced edge from A that actually touches B's watchEdges (E_ON before E_OFF)
      let bEdge = -1, bEdgeVal = 0;
      const weB = clB.watchEdges;
      for (let i = 1; i < appLen; i++) {
        const y = applied[i];
        if (weB.includes(y)) {
          const v = simE[y];
          if (bEdge < 0 || (bEdgeVal !== E_ON && v === E_ON)) { bEdge = y; bEdgeVal = v; }
        }
      }
      if (bEdge >= 0) { forcedEdge = bEdge; forcedEdgeVal = bEdgeVal; }
      for (let i = 0; i < appLen; i++) simE[applied[i]] = E_UNKNOWN;
      {
        const p0 = pairSubA[0];
        let sameDirs = true;
        let dirMask = (1 << p0.d1) | (1 << p0.d2);
        for (let i = 1; i < subLen; i++) {
          const pi = pairSubA[i];
          if (pi.d1 !== p0.d1 || pi.d2 !== p0.d2) sameDirs = false;
          dirMask &= (1 << pi.d1) | (1 << pi.d2);
        }
        const alreadyFixedDirs = sameDirs
          && ed[c4 + p0.d1] >= 0 && e[ed[c4 + p0.d1]] === E_ON
          && ed[c4 + p0.d2] >= 0 && e[ed[c4 + p0.d2]] === E_ON;
        let subSharedDir = -1;
        if (!sameDirs) {
          for (let sd = 0; sd < 4; sd++) {
            if (sd === d || !(dirMask & (1 << sd))) continue;
            const sx = ed[c4 + sd];
            if (sx >= 0 && e[sx] === E_UNKNOWN) { subSharedDir = sd; break; }
          }
        }
        const subKind = (hasH && !hasV && !hasC) ? 'H'
          : (hasV && !hasH && !hasC) ? 'V'
            : (hasC && !hasH && !hasV) ? 'C'
              : 'M';
        out.push({
          sets: [['e', x, forceVal]],
          info: {
            cell: clA.cell,
            otherCell: clB.cell,
            dir: d,
            edge: x,
            forceVal,
            sameDirs,
            alreadyFixedDirs,
            subDir1: p0.d1,
            subDir2: p0.d2,
            subSharedDir,
            subKind,
            forcedEdge,
            forcedEdgeVal,
            clueA: clA,
            clueB: clB,
          },
        });
        if (fast) return true;
      }
    }
    return false;
  };

  // Pass 1: direct exit edges incident to clue A
  const multiClues = includeWatchEdges ? [] : null;
  for (let a = 0; a < clues.length; a++) {
    const clA = clues[a];
    const plsA = getPlacements(st, clA);
    let feasLen = 0;
    for (let i = 0; i < plsA.length; i++) {
      const pl = plsA[i];
      if (twoArmPlacementFeasible(st, pl)) pairFeasA[feasLen++] = pl;
    }
    if (feasLen < 2) continue;
    if (multiClues) multiClues.push(a);

    const c4 = clA.cell * 4;
    const weA = clA.watchEdges;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      if (tryEdgeOnClue(a, clA, c4, weA, feasLen, x, d)) return out;
    }
  }

  // Pass 2 (opt-in, only when Pass 1 finds nothing): non-incident watchEdges of clue A
  // Pre-tally each clue's feasible placements once so we skip edges that cannot force any new
  // edge on clue A in O(1) (bit-identical to testing every watchEdge).
  if (includeWatchEdges && out.length === 0) {
    for (let mi = 0; mi < multiClues.length; mi++) {
      const a = multiClues[mi];
      const clA = clues[a];
      const plsA = getPlacements(st, clA);
      let feasLen = 0;
      for (let i = 0; i < plsA.length; i++) {
        const pl = plsA[i];
        if (twoArmPlacementFeasible(st, pl)) pairFeasA[feasLen++] = pl;
      }

      const c4 = clA.cell * 4;
      const inc0 = ed[c4], inc1 = ed[c4 + 1], inc2 = ed[c4 + 2], inc3 = ed[c4 + 3];
      const weA = clA.watchEdges;
      const { seq, stamp, onCnt, offCnt } = tallyTwoArmPlacements(P, st, pairFeasA, feasLen, true);
      let maxCnt = 0;
      for (let i = 0; i < weA.length; i++) {
        const y = weA[i];
        if (e[y] !== E_UNKNOWN || stamp[y] !== seq) continue;
        const oc = onCnt[y], fc = offCnt[y];
        if (oc > maxCnt) maxCnt = oc;
        if (fc > maxCnt) maxCnt = fc;
      }
      // Mark edges that belong to a free (both-UNKNOWN) endpoint perpendicular pair on any feasible placement
      if (++pairEndTouchSeq >= 0x7ffffff0) { pairEndTouch.fill(0); pairEndTouchSeq = 1; }
      const etSeq = pairEndTouchSeq;
      for (let i = 0; i < feasLen; i++) {
        const pl = pairFeasA[i];
        const e1p0 = pl.end1p0, e1p1 = pl.end1p1;
        if (e1p0 >= 0 && e1p1 >= 0 && e[e1p0] === E_UNKNOWN && e[e1p1] === E_UNKNOWN) {
          pairEndTouch[e1p0] = etSeq;
          pairEndTouch[e1p1] = etSeq;
        }
        const e2p0 = pl.end2p0, e2p1 = pl.end2p1;
        if (e2p0 >= 0 && e2p1 >= 0 && e[e2p0] === E_UNKNOWN && e[e2p1] === E_UNKNOWN) {
          pairEndTouch[e2p0] = etSeq;
          pairEndTouch[e2p1] = etSeq;
        }
      }

      if (pairCandX.length < weA.length) {
        const cap = Math.max(weA.length, pairCandX.length * 2);
        pairCandX = new Int32Array(cap);
        pairCandMask = new Uint8Array(cap);
      }
      let nCand = 0;
      for (let i = 0; i < weA.length; i++) {
        const x = weA[i];
        if (e[x] !== E_UNKNOWN || x === inc0 || x === inc1 || x === inc2 || x === inc3) continue;
        const stOk = stamp[x] === seq;
        const killOn = stOk ? offCnt[x] : 0;
        const killOff = stOk ? onCnt[x] : 0;
        const isFreeEnd = pairEndTouch[x] === etSeq;
        let mask = 0;
        if (killOn > 0 && (isFreeEnd || killOn + maxCnt >= feasLen)) mask |= 1;
        if (killOff > 0 && (isFreeEnd || killOff + maxCnt >= feasLen)) mask |= 2;
        if (mask) {
          pairCandX[nCand] = x;
          pairCandMask[nCand++] = mask;
        }
      }
      for (let i = 0; i < nCand; i++) {
        if (tryEdgeOnClue(a, clA, c4, weA, feasLen, pairCandX[i], -1, pairCandMask[i])) return out;
      }
    }
  }
  return out;
}

/** Concise clause describing what clue A is forced to do under the ruled-out hypothesis in `findTwoArmPair`. */
export function describeTwoArmPairForced(info, P = null, edgeName = null) {
  if (info.alreadyFixedDirs && P && edgeName && info.forcedEdge !== undefined && info.forcedEdge >= 0) {
    return `${info.forcedEdgeVal === E_ON ? 'to draw' : 'to block'} ${edgeName(P, info.forcedEdge)}`;
  }
  if (info.sameDirs) {
    if ((info.subDir1 ^ 2) === info.subDir2) {
      return `to go straight ${info.subDir1 === 0 || info.subDir1 === 2 ? 'vertically' : 'horizontally'}`;
    }
    return `to turn ${DIR_WORD[info.subDir1]} and ${DIR_WORD[info.subDir2]}`;
  }
  if (info.subSharedDir >= 0) return `to go ${DIR_WORD[info.subSharedDir]}`;
  if (info.subKind === 'H') return 'to go straight horizontally';
  if (info.subKind === 'V') return 'to go straight vertically';
  if (P && edgeName && info.forcedEdge !== undefined && info.forcedEdge >= 0) {
    return `${info.forcedEdgeVal === E_ON ? 'to draw' : 'to block'} ${edgeName(P, info.forcedEdge)}`;
  }
  return 'to force nearby segments';
}

/** Collect up to `maxCount` feasible two-arm placements for explain-time summaries (skip in fast/hot paths). */
export function collectTwoArmLayouts(st, placements, maxCount = 3) {
  const out = [];
  for (let i = 0; i < placements.length; i++) {
    const pl = placements[i];
    if (!twoArmPlacementFeasible(st, pl)) continue;
    out.push({ kind: pl.kind, d1: pl.d1, len1: pl.len1, d2: pl.d2, len2: pl.len2 });
    if (out.length >= maxCount) break;
  }
  return out;
}

/** Format 1–3 surviving two-arm placements into concise human prose (never a tautology). */
export function formatTwoArmLayouts(layouts, { sameArmLen = false } = {}) {
  if (!layouts || !layouts.length) return '';
  const fmtOne = (pl) => {
    const a = DIR_WORD[pl.d1], b = DIR_WORD[pl.d2];
    if (pl.kind === 'C') {
      return sameArmLen ? `turning ${a} + ${b}` : `turning ${a} ${pl.len1} + ${b} ${pl.len2}`;
    }
    return `straight ${a} ${pl.len1} + ${b} ${pl.len2}`;
  };
  const parts = layouts.map(fmtOne);
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} or ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, or ${parts[parts.length - 1]}`;
}
