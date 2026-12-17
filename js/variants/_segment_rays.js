// Shared intersection-grid straight-segment & two-arm placement helpers (pure logic, no DOM).
// Reused by vertex-length single-loop variants (Geradeweg, Shingoki, Balance Loop, etc.).

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;
const OFF = 1;

export const DIR_WORD = ['up', 'right', 'down', 'left'];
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
export function legStaticFits(P, rayE, rayV, d, len, cellOk = null) {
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
 */
export function tallyTwoArmPlacements(P, st, placements) {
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
  for (let pi = 0; pi < placements.length; pi++) {
    const pl = placements[pi];
    const on = pl.onEdges;
    let ok = true;
    for (let j = 0; j < on.length; j++) {
      if (e[on[j]] === E_OFF) { ok = false; break; }
    }
    if (!ok) continue;

    const e1p0 = pl.end1p0, e1p1 = pl.end1p1;
    const e1v0 = e1p0 >= 0 ? e[e1p0] : E_OFF;
    const e1v1 = e1p1 >= 0 ? e[e1p1] : E_OFF;
    if ((e1v0 === E_OFF && e1v1 === E_OFF) || (e1v0 === E_ON && e1v1 === E_ON)) continue;

    const e2p0 = pl.end2p0, e2p1 = pl.end2p1;
    const e2v0 = e2p0 >= 0 ? e[e2p0] : E_OFF;
    const e2v1 = e2p1 >= 0 ? e[e2p1] : E_OFF;
    if ((e2v0 === E_OFF && e2v1 === E_OFF) || (e2v0 === E_ON && e2v1 === E_ON)) continue;

    const off = pl.offEdges;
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
