// Tapa-Like Loop constraint module (pure logic, no DOM).
//
// Rules (Nikoli / GMPuzzles Tapa-Like Loop):
//   - Draw one single closed loop along the orthogonal grid lines with no crossings or branches.
//   - Clue tiles sit on blocked intersections that the loop cannot pass through.
//   - Each clue lists 1–4 numbers giving the lengths of the maximal contiguous runs of loop-visited
//     dots around its up to 8 surrounding neighbors (in cyclic clockwise order; off-board and blocked
//     neighbors are unvisited and separate runs). Multiple runs are separated by at least one
//     unvisited dot. No 2×2 rule applies.
//
// CSV tokens:
//   - `r:c:TL<n1>[-<n2>...]` with sorted run lengths (e.g. `2:3:TL5`, `2:3:TL1-3`, `2:3:TL1-1-1-1`, `2:3:TL0`).

import { UNKNOWN, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

// Clockwise cyclic order around (r, c): NW, N, NE, E, SE, S, SW, W
const DR8 = [-1, -1, -1, 0, 1, 1, 1, 0];
const DC8 = [-1, 0, 1, 1, 1, 0, -1, -1];

/** Canonical sorted cyclic run lengths for an 8-bit neighborhood mask (0..255). */
export function cyclicRunKey(mask) {
  if (mask === 0) return '0';
  if (mask === 255) return '8';
  // Find first 0-bit so we start cleanly at a run boundary
  let start = 0;
  while (start < 8 && ((mask >> start) & 1)) start++;
  const runs = [];
  let cur = 0;
  for (let s = 1; s <= 8; s++) {
    const bit = (mask >> ((start + s) & 7)) & 1;
    if (bit) {
      cur++;
    } else if (cur > 0) {
      runs.push(cur);
      cur = 0;
    }
  }
  runs.sort((a, b) => a - b);
  return runs.join('-');
}

export function cyclicRuns(mask) {
  if (mask === 0) return [0];
  if (mask === 255) return [8];
  let start = 0;
  while (start < 8 && ((mask >> start) & 1)) start++;
  const runs = [];
  let cur = 0;
  for (let s = 1; s <= 8; s++) {
    const bit = (mask >> ((start + s) & 7)) & 1;
    if (bit) cur++;
    else if (cur > 0) { runs.push(cur); cur = 0; }
  }
  runs.sort((a, b) => a - b);
  return runs;
}

// Precompute 8-bit mask table keyed by canonical run-length string ("0", "1", ..., "1-1-1-1", "8")
const MASKS_BY_KEY = new Map();
for (let m = 0; m < 256; m++) {
  const k = cyclicRunKey(m);
  let arr = MASKS_BY_KEY.get(k);
  if (!arr) { arr = []; MASKS_BY_KEY.set(k, arr); }
  arr.push(m);
}
for (const [k, arr] of MASKS_BY_KEY.entries()) {
  MASKS_BY_KEY.set(k, Uint8Array.from(arr));
}

export const formatTapaNums = (nums) => nums.join(' ');

/**
 * Compile Tapa-Like Loop clues onto puzzle `P`.
 * Expects `P.isVoid`, `P.nb`, `P.ed`, `P.edgeA`, `P.edgeB` to already be computed
 * (with Tapa-Like Loop clue cells already marked in `P.isVoid`).
 */
export function compileTapaLoop(P, raw) {
  const { rows, cols, N, numEdges, ed, nb, edgeA, edgeB, isVoid } = P;
  const rawList = Array.isArray(raw.tapaloop) ? raw.tapaloop : [];

  const tapaloop = [];
  const tlAtCell = new Int16Array(N).fill(-1);
  let tlImpossible = false;

  for (const item of rawList) {
    const { r, c, nums } = item;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
      throw new Error(`Tapa-Like Loop clue out of bounds at ${r},${c}`);
    }
    if (!Array.isArray(nums) || !nums.length || nums.length > 4) {
      throw new Error(`invalid Tapa-Like Loop numbers at ${r},${c}`);
    }
    const sorted = nums.slice().sort((a, b) => a - b);
    const key = sorted.join('-');
    const allMasks = MASKS_BY_KEY.get(key);
    if (!allMasks) {
      throw new Error(`impossible Tapa-Like Loop clue "${key}" at ${r},${c}`);
    }
    const cell = r * cols + c;
    if (tlAtCell[cell] >= 0) {
      throw new Error(`duplicate Tapa-Like Loop clue at ${r},${c}`);
    }

    const ring = new Int16Array(8).fill(-1);
    const nbrs = [];
    let openMask = 0;
    for (let b = 0; b < 8; b++) {
      const nr = r + DR8[b], nc = c + DC8[b];
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const u = nr * cols + nc;
      if (isVoid[u]) continue;
      ring[b] = u;
      openMask |= (1 << b);
      nbrs.push(u);
    }

    const validList = [];
    const validSet = new Uint8Array(256);
    for (let i = 0; i < allMasks.length; i++) {
      const m = allMasks[i];
      if ((m & ~openMask) === 0) {
        validList.push(m);
        validSet[m] = 1;
      }
    }
    if (!validList.length) tlImpossible = true;

    // Precompute orthogonal edges connecting two ring cells (always adjacent bits in the 8-ring!)
    const internalEdges = []; // tuples [edgeIdx, bitA, bitB]
    for (let b = 0; b < 8; b++) {
      const b2 = (b + 1) & 7;
      const u = ring[b], w = ring[b2];
      if (u < 0 || w < 0) continue;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        if (nb[u4 + d] === w) {
          const x = ed[u4 + d];
          if (x >= 0) internalEdges.push({ x, b1: b, b2, u, w });
          break;
        }
      }
    }

    const sum = sorted[0] === 0 ? 0 : sorted.reduce((a, b) => a + b, 0);
    const maxRun = sorted[sorted.length - 1];
    const runCount = sorted[0] === 0 ? 0 : sorted.length;
    const idx = tapaloop.length;
    tlAtCell[cell] = idx;
    tapaloop.push({
      r,
      c,
      nums: sorted,
      key,
      sum,
      maxRun,
      runCount,
      cell,
      idx,
      ring,
      openMask,
      nbrs: Int16Array.from(nbrs),
      validMasks: Uint8Array.from(validList),
      validSet,
      internalEdges,
    });
  }

  const hasTapaLoop = tapaloop.length > 0;
  const tlEdgeTouched = new Uint8Array(numEdges);
  const tlNbrClues = Array.from({ length: N }, () => []);
  if (hasTapaLoop) {
    for (let k = 0; k < tapaloop.length; k++) {
      const cl = tapaloop[k];
      for (let i = 0; i < cl.nbrs.length; i++) tlNbrClues[cl.nbrs[i]].push(k);
    }
    for (let x = 0; x < numEdges; x++) {
      const a = edgeA[x];
      if (a < 0) continue;
      if (tlNbrClues[a].length || tlNbrClues[edgeB[x]].length) tlEdgeTouched[x] = 1;
    }
  }

  // Precompute pairs of clues sharing >= 1 neighbor (for 2-clue total-sum Minesweeper rules)
  const tlOverlapPairs = [];
  if (hasTapaLoop) {
    for (let a = 0; a < tapaloop.length; a++) {
      const clA = tapaloop[a];
      const seen = new Set();
      for (let i = 0; i < clA.nbrs.length; i++) {
        const list = tlNbrClues[clA.nbrs[i]];
        for (let j = 0; j < list.length; j++) {
          const b = list[j];
          if (b > a && !seen.has(b)) { seen.add(b); tlOverlapPairs.push([a, b]); }
        }
      }
    }
  }

  P.tapaloop = tapaloop;
  P.hasTapaLoop = hasTapaLoop;
  P.tlAtCell = tlAtCell;
  P.tlImpossible = tlImpossible;
  P.tlEdgeTouched = tlEdgeTouched;
  P.tlNbrClues = tlNbrClues;
  P.tlOverlapPairs = tlOverlapPairs;
}

/** True if edge `x` touches a neighbor of any Tapa-Like Loop clue. */
export const isTapaLoopEdge = (P, x) => Boolean(P.hasTapaLoop && P.tlEdgeTouched[x]);

// ------------------------------------------------------------ mask filtering & exact propagation

function filterMasks(cl, cell) {
  let mustOn = 0, mustOff = 0;
  const ring = cl.ring;
  for (let b = 0; b < 8; b++) {
    const u = ring[b];
    if (u < 0) { mustOff |= (1 << b); continue; }
    const cv = cell[u];
    if (cv === LOOP) mustOn |= (1 << b);
    else if (cv === OFF) mustOff |= (1 << b);
  }
  const vms = cl.validMasks;
  let andAll = 255, orAll = 0, count = 0;
  for (let i = 0; i < vms.length; i++) {
    const m = vms[i];
    if ((m & mustOn) === mustOn && (m & mustOff) === 0) {
      andAll &= m;
      orAll |= m;
      count++;
    }
  }
  return { mustOn, mustOff, andAll, orAll, count };
}

/**
 * Exact propagation for Tapa-Like Loop clues.
 * Intersects all surviving 8-bit cyclic patterns consistent with `st.cell`, forces any bit
 * common to all patterns `LOOP` or absent from all patterns `OFF`, and forbids any internal
 * ring edge whose two endpoints never co-occur in any surviving pattern.
 */
export function propagateTapaLoop(P, st, setEdgeOk, setCellOk) {
  if (!P.hasTapaLoop) return true;
  if (P.tlImpossible) return false;
  const { tapaloop } = P;
  const { cell, e } = st;

  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    const { mustOn, mustOff, andAll, orAll, count } = filterMasks(cl, cell);
    if (count === 0) return false;
    const forceOn = andAll & ~mustOn;
    const forceOff = (~orAll & cl.openMask) & ~mustOff;
    if (forceOn) {
      for (let b = 0; b < 8; b++) {
        if ((forceOn >> b) & 1) {
          if (!setCellOk(cl.ring[b], LOOP)) return false;
        }
      }
    }
    if (forceOff) {
      for (let b = 0; b < 8; b++) {
        if ((forceOff >> b) & 1) {
          if (!setCellOk(cl.ring[b], OFF)) return false;
        }
      }
    }
    // Check internal ring edges: if no surviving pattern has both endpoints ON, forbid edge
    const ies = cl.internalEdges;
    if (ies.length && count > 0) {
      const vms = cl.validMasks;
      for (let i = 0; i < ies.length; i++) {
        const ie = ies[i];
        if (e[ie.x] !== E_UNKNOWN) continue;
        if (cell[ie.u] !== UNKNOWN || cell[ie.w] !== UNKNOWN) continue;
        const pairMask = (1 << ie.b1) | (1 << ie.b2);
        let okPair = false;
        for (let j = 0; j < vms.length; j++) {
          const m = vms[j];
          if ((m & mustOn) === mustOn && (m & mustOff) === 0 && (m & pairMask) === pairMask) {
            okPair = true;
            break;
          }
        }
        if (!okPair && !setEdgeOk(ie.x, E_OFF)) return false;
      }
    }
  }
  return true;
}

/** Return index of the first Tapa-Like Loop clue violated by closed-loop edges `e`, or -1 if all satisfied. */
export function firstUnsatisfiedTapaLoop(P, e) {
  if (!P.hasTapaLoop) return -1;
  const { tapaloop, ed } = P;
  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    let mask = 0;
    for (let b = 0; b < 8; b++) {
      const u = cl.ring[b];
      if (u < 0) continue;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_ON) { mask |= (1 << b); break; }
      }
    }
    if (!cl.validSet[mask]) return k;
  }
  return -1;
}

export const tapaLoopSatisfied = (P, e) => firstUnsatisfiedTapaLoop(P, e) < 0;

/** Check if closing the open path via `closingEdge` would leave any Tapa-Like Loop clue unsatisfied. */
export function firstUnsatisfiedTapaLoopOnClose(P, st, closingEdge) {
  if (!P.hasTapaLoop) return -1;
  const { N, ed, nb, edgeA, edgeB, tapaloop } = P;
  const { e } = st;
  const a0 = edgeA[closingEdge], b0 = edgeB[closingEdge];
  if (a0 < 0 || b0 < 0) return -1;
  const inCycle = new Uint8Array(N);
  inCycle[a0] = 1;
  let prev = -1, cur = a0;
  for (let guard = 0; guard <= N; guard++) {
    if (cur === b0) break;
    let nxt = -1;
    const c4 = cur * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
    }
    if (nxt < 0) break;
    inCycle[nxt] = 1;
    prev = cur;
    cur = nxt;
  }
  if (!inCycle[b0]) return -1;

  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    let mask = 0;
    for (let b = 0; b < 8; b++) {
      const u = cl.ring[b];
      if (u >= 0 && inCycle[u]) mask |= (1 << b);
    }
    if (!cl.validSet[mask]) return k;
  }
  return -1;
}

// ------------------------------------------------------------ live error highlights & Auto-X

/**
 * Live board state for each Tapa-Like Loop clue: '' (in progress), 'done' (satisfied), or 'bad' (broken).
 * Zero false positives: checks whether ANY valid cyclic pattern survives given current drawn segments
 * (`deg > 0` => bit must be 1) and dead neighbors (`deg === 0 && avail < 2` => bit must be 0).
 */
export function tapaLoopStates(P, marks) {
  if (!P.hasTapaLoop) return [];
  const { ed, tapaloop } = P;
  const edges = marks.edges;
  const out = new Array(tapaloop.length).fill('');

  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    let mustOn = 0, mustOff = 0, allVisitedDeg2 = true;
    for (let b = 0; b < 8; b++) {
      const u = cl.ring[b];
      if (u < 0) { mustOff |= (1 << b); continue; }
      const u4 = u * 4;
      let on = 0, avail = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (edges[x] === 1) { on++; avail++; }
        else if (edges[x] === 0) avail++;
      }
      if (on > 0) {
        mustOn |= (1 << b);
        if (on !== 2) allVisitedDeg2 = false;
      } else if (avail < 2) {
        mustOff |= (1 << b);
      }
    }
    let count = 0;
    const vms = cl.validMasks;
    for (let i = 0; i < vms.length; i++) {
      const m = vms[i];
      if ((m & mustOn) === mustOn && (m & mustOff) === 0) count++;
    }
    if (count === 0) {
      out[k] = 'bad';
    } else if (cl.validSet[mustOn] && ((mustOn | mustOff) === 255) && allVisitedDeg2) {
      out[k] = 'done';
    }
  }
  return out;
}

/**
 * Auto-X bookkeeping for Tapa-Like Loop:
 * Once a clue's visited/on-loop neighbors (`deg > 0` or `m.cells[u] === LOOP`) already equal its
 * total sum (including `0`), X out all incident edges of its remaining neighbors.
 */
export function autoXTapaLoop(P, w, add, m) {
  if (!P.hasTapaLoop) return false;
  const { ed, tapaloop, N } = P;
  const cells = m && m.cells && m.cells.length === N ? m.cells : null;
  let changed = false;

  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    let on = 0;
    for (let i = 0; i < cl.nbrs.length; i++) {
      const u = cl.nbrs[i];
      let hasSeg = false;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && w[x] === 1) { hasSeg = true; break; }
      }
      if (hasSeg || (cells && cells[u] === LOOP)) on++;
    }
    if (on === cl.sum) {
      for (let i = 0; i < cl.nbrs.length; i++) {
        const u = cl.nbrs[i];
        let hasSeg = false;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && w[x] === 1) { hasSeg = true; break; }
        }
        if (hasSeg || (cells && cells[u] === LOOP)) continue;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && w[x] === 0 && add(x)) changed = true;
        }
      }
    }
  }
  return changed;
}

// ------------------------------------------------------------ human rules & contradictions

function cellOffSets(P, st, cells) {
  const sets = [];
  const seenE = new Set();
  for (let i = 0; i < cells.length; i++) {
    const u = cells[i];
    if (st.cell[u] === UNKNOWN) sets.push(['c', u, OFF]);
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[u4 + d];
      if (x >= 0 && st.e[x] === E_UNKNOWN && !seenE.has(x)) {
        seenE.add(x);
        sets.push(['e', x, E_OFF]);
      }
    }
  }
  return sets;
}

function clueCounts(cl, cell) {
  let on = 0;
  const unk = [];
  for (let i = 0; i < cl.nbrs.length; i++) {
    const u = cl.nbrs[i];
    const cv = cell[u];
    if (cv === LOOP) on++;
    else if (cv === UNKNOWN) unk.push(u);
  }
  return { on, unk };
}

/** Beginner (weight 1): 0 clue marks all neighbors off-loop. */
function findTapaZero(P, st) {
  const out = [];
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    if (cl.sum !== 0) continue;
    const { unk } = clueCounts(cl, st.cell);
    if (!unk.length) continue;
    const sets = cellOffSets(P, st, unk);
    if (sets.length) out.push({ sets, info: { cell: cl.cell, nums: cl.nums, targets: unk } });
  }
  return out;
}

/** Beginner (weight 2): clue already has `sum` loop neighbors -> remaining neighbors off-loop. */
function findTapaFull(P, st) {
  const out = [];
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    if (cl.sum === 0) continue;
    const { on, unk } = clueCounts(cl, st.cell);
    if (on !== cl.sum || !unk.length) continue;
    const sets = cellOffSets(P, st, unk);
    if (sets.length) out.push({ sets, info: { cell: cl.cell, nums: cl.nums, sum: cl.sum, targets: unk } });
  }
  return out;
}

/** Beginner (weight 2): clue has `on + unk === sum` -> all remaining neighbors on-loop. */
function findTapaNeedAll(P, st) {
  const out = [];
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    if (cl.sum === 0) continue;
    const { on, unk } = clueCounts(cl, st.cell);
    if (!unk.length || on + unk.length !== cl.sum) continue;
    const sets = unk.map((u) => ['c', u, LOOP]);
    out.push({ sets, info: { cell: cl.cell, nums: cl.nums, sum: cl.sum, need: cl.sum - on, targets: unk } });
  }
  return out;
}

/**
 * Beginner (weight 3): Run separation / max-run cap.
 * If turning an unknown ring neighbor `u` ON would create a contiguous run of `LOOP` cells
 * strictly longer than `cl.maxRun`, then `u` must stay OFF.
 */
function findTapaRunSep(P, st) {
  const out = [];
  const { cell } = st;
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    if (cl.sum === 0 || cl.maxRun === 8) continue;
    const ring = cl.ring;
    const forcedOff = [];
    let sampleRun = [];
    for (let b = 0; b < 8; b++) {
      const u = ring[b];
      if (u < 0 || cell[u] !== UNKNOWN) continue;
      // Count consecutive LOOP cells clockwise and counterclockwise from bit `b`
      let cw = 0, ccw = 0;
      const runCells = [];
      for (let s = 1; s < 8; s++) {
        const w = ring[(b + s) & 7];
        if (w >= 0 && cell[w] === LOOP) { cw++; runCells.push(w); }
        else break;
      }
      for (let s = 1; s < 8; s++) {
        const w = ring[(b - s + 8) & 7];
        if (w >= 0 && cell[w] === LOOP) { ccw++; runCells.push(w); }
        else break;
      }
      if (cw + 1 + ccw > cl.maxRun) {
        forcedOff.push(u);
        if (!sampleRun.length) sampleRun = runCells;
      }
    }
    if (forcedOff.length) {
      const sets = cellOffSets(P, st, forcedOff);
      if (sets.length) {
        out.push({
          sets,
          info: { cell: cl.cell, nums: cl.nums, maxRun: cl.maxRun, targets: forcedOff, runCells: sampleRun },
        });
      }
    }
  }
  return out;
}

/**
 * Beginner (weight 4): Internal ring edge forbidden because no valid cyclic pattern visits both
 * of its endpoints simultaneously (e.g. around `1 1 1 1`, `1 1`, or when only 1 more dot fits).
 */
function findTapaNoPairEdge(P, st) {
  const out = [];
  const { cell, e } = st;
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    if (!cl.internalEdges.length) continue;
    const { mustOn, mustOff, count } = filterMasks(cl, cell);
    if (count === 0) continue;
    const vms = cl.validMasks;
    const edges = [];
    for (let i = 0; i < cl.internalEdges.length; i++) {
      const ie = cl.internalEdges[i];
      if (e[ie.x] !== E_UNKNOWN) continue;
      if (cell[ie.u] !== UNKNOWN || cell[ie.w] !== UNKNOWN) continue;
      const pairMask = (1 << ie.b1) | (1 << ie.b2);
      let ok = false;
      for (let j = 0; j < vms.length; j++) {
        const m = vms[j];
        if ((m & mustOn) === mustOn && (m & mustOff) === 0 && (m & pairMask) === pairMask) {
          ok = true;
          break;
        }
      }
      if (!ok) edges.push(ie.x);
    }
    if (edges.length) {
      const onCnt = clueCounts(cl, cell).on;
      out.push({
        sets: edges.map((x) => ['e', x, E_OFF]),
        info: { cell: cl.cell, nums: cl.nums, maxRun: cl.maxRun, need: cl.sum - onCnt, edges },
      });
    }
  }
  return out;
}

/**
 * Medium (weight 7): Single-clue cyclic ring packing (`tapaRingPack`).
 * Any remaining cell forced ON or OFF by cyclic run-length packing around a single clue
 * (e.g. `5`/`6`/`7` overlap, `3 3`/`2 2 2` gap packing, `1 1 1 1` checkerboard alternation,
 * or single-arc fit after `OFF` splits the ring).
 */
function findTapaRingPack(P, st) {
  const out = [];
  const { cell } = st;
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    const { mustOn, mustOff, andAll, orAll, count } = filterMasks(cl, cell);
    if (count === 0) continue;
    const forceOn = andAll & ~mustOn;
    const forceOff = (~orAll & cl.openMask) & ~mustOff;
    if (!forceOn && !forceOff) continue;
    const onCells = [], offCells = [];
    for (let b = 0; b < 8; b++) {
      if ((forceOn >> b) & 1) onCells.push(cl.ring[b]);
      if ((forceOff >> b) & 1) offCells.push(cl.ring[b]);
    }
    const sets = onCells.map((u) => ['c', u, LOOP]).concat(cellOffSets(P, st, offCells));
    if (sets.length) {
      // Classify reason lazily/cleanly for human explanation
      const reason = cl.key === '1-1-1-1' ? 'alt'
        : cl.runCount === 1 ? 'singleRun'
        : cl.sum + cl.runCount >= 8 ? 'tightPack'
        : 'multiPack';
      out.push({
        sets,
        info: {
          cell: cl.cell,
          nums: cl.nums,
          sum: cl.sum,
          runCount: cl.runCount,
          reason,
          onCells,
          offCells,
        },
      });
    }
  }
  return out;
}

/**
 * Medium (weight 9): Ring skip-cascade (`tapaSkipCascade`).
 * If skipping an unknown neighbor `u` (or crossing out an unknown edge `x` touching the ring)
 * cascades dead ends (`avail < 2`) inside `cl`'s ring so that ZERO valid cyclic patterns survive
 * (or a required `LOOP` neighbor dies), then `u` must be `LOOP` (or `x` must be `E_ON`).
 */
function findTapaSkipCascade(P, st) {
  const out = [];
  const { ed, nb, edgeA, edgeB, tapaloop } = P;
  const { cell, e } = st;

  const checkBlocked = (cl, mustOn, mustOff, blockCell, blockEdge) => {
    const dead = new Set();
    if (blockCell >= 0) dead.add(blockCell);
    let killedLoop = false;
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < cl.nbrs.length; i++) {
        const v = cl.nbrs[i];
        if (cell[v] === OFF || dead.has(v)) continue;
        const v4 = v * 4;
        let avail = 0;
        for (let d = 0; d < 4; d++) {
          const y = ed[v4 + d];
          if (y < 0 || y === blockEdge || e[y] === E_OFF) continue;
          const w = nb[v4 + d];
          if (cell[w] === OFF || dead.has(w)) continue;
          avail++;
        }
        if (avail < 2) {
          if (cell[v] === LOOP) { killedLoop = true; return { dead, survives: false, killedLoop }; }
          dead.add(v);
          changed = true;
        }
      }
    }
    let extraOff = mustOff;
    for (let b = 0; b < 8; b++) {
      const v = cl.ring[b];
      if (v >= 0 && dead.has(v)) extraOff |= (1 << b);
    }
    const vms = cl.validMasks;
    for (let i = 0; i < vms.length; i++) {
      const m = vms[i];
      if ((m & mustOn) === mustOn && (m & extraOff) === 0) return { dead, survives: true, killedLoop };
    }
    return { dead, survives: false, killedLoop };
  };

  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    if (cl.sum === 0) continue;
    const { mustOn, mustOff, count } = filterMasks(cl, cell);
    if (count === 0) continue;
    const { unk } = clueCounts(cl, cell);
    if (unk.length < 2) continue;

    // 1. Check skipping each unknown neighbor `u`
    const forcedCells = [];
    const trappedMap = new Map();
    for (let i = 0; i < unk.length; i++) {
      const u = unk[i];
      const res = checkBlocked(cl, mustOn, mustOff, u, -1);
      if (!res.survives) {
        forcedCells.push(u);
        trappedMap.set(u, [...res.dead].filter((v) => v !== u));
      }
    }
    if (forcedCells.length) {
      const first = forcedCells[0];
      out.push({
        sets: forcedCells.map((u) => ['c', u, LOOP]),
        info: {
          mode: 'cell',
          cell: cl.cell,
          nums: cl.nums,
          targets: forcedCells,
          trapped: trappedMap.get(first) || [],
        },
      });
      continue;
    }

    // 2. Check crossing out each unknown edge touching an unknown neighbor of `cl`
    const seenEdge = new Set();
    for (let i = 0; i < unk.length; i++) {
      const u = unk[i];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
        seenEdge.add(x);
        const res = checkBlocked(cl, mustOn, mustOff, -1, x);
        if (!res.survives) {
          const trapped = [...res.dead];
          if (res.killedLoop && trapped.length === 0) continue;
          out.push({
            sets: [['e', x, E_ON]],
            info: {
              mode: 'edge',
              cell: cl.cell,
              nums: cl.nums,
              edge: x,
              a: edgeA[x],
              b: edgeB[x],
              trapped,
            },
          });
        }
      }
    }
  }
  return out;
}

/**
 * Medium (weight 10): Ring degree & forced-exit break (`tapaRingDegree`).
 *   1. (`cellBreak`) Visiting an unknown neighbor `u` of `cl` (whose non-OFF exits mostly stay
 *      inside `cl`'s ring, or whose 2-exit forced propagation forces additional ring neighbors)
 *      leaves ZERO valid cyclic patterns for `cl` -> `u` must be `OFF`.
 *   2. (`edgeBreak`) Drawing an unknown edge `x` touching `cl`'s ring forces ring neighbors ON
 *      via immediate 2-exit forced exits, leaving ZERO valid cyclic patterns -> `x` must be `E_OFF`.
 */
function findTapaRingDegree(P, st) {
  const out = [];
  const { ed, nb, edgeA, edgeB, tapaloop } = P;
  const { cell, e } = st;

  const hasValidWith = (cl, mustOn, mustOff, extraOnMask) => {
    const reqOn = mustOn | extraOnMask;
    if (reqOn & mustOff) return false;
    const vms = cl.validMasks;
    for (let i = 0; i < vms.length; i++) {
      const m = vms[i];
      if ((m & reqOn) === reqOn && (m & mustOff) === 0) return true;
    }
    return false;
  };

  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    if (cl.sum === 0) continue;
    const { mustOn, mustOff, count } = filterMasks(cl, cell);
    if (count === 0) continue;
    const { unk } = clueCounts(cl, cell);
    if (!unk.length) continue;

    const bitOf = new Map();
    for (let b = 0; b < 8; b++) if (cl.ring[b] >= 0) bitOf.set(cl.ring[b], b);

    // 1. Check unknown neighbor `u`: if visiting `u` forces exits that break every pattern
    const badCells = [];
    const forcedByCell = new Map();
    for (let i = 0; i < unk.length; i++) {
      const u = unk[i];
      const u4 = u * 4;
      const availEdges = [];
      for (let d = 0; d < 4; d++) {
        const y = ed[u4 + d];
        if (y >= 0 && e[y] !== E_OFF) availEdges.push(y);
      }
      if (availEdges.length < 2) continue;
      // Check if EVERY valid pair of 2 exits from `u` breaks `cl`!
      let anyPairSurvives = false;
      const sampleRing = [];
      for (let a = 0; a < availEdges.length && !anyPairSurvives; a++) {
        for (let b = a + 1; b < availEdges.length && !anyPairSurvives; b++) {
          let extraMask = 1 << bitOf.get(u);
          const wa = edgeA[availEdges[a]] === u ? edgeB[availEdges[a]] : edgeA[availEdges[a]];
          const wb = edgeA[availEdges[b]] === u ? edgeB[availEdges[b]] : edgeA[availEdges[b]];
          if (bitOf.has(wa)) extraMask |= (1 << bitOf.get(wa));
          if (bitOf.has(wb)) extraMask |= (1 << bitOf.get(wb));
          if (hasValidWith(cl, mustOn, mustOff, extraMask)) {
            anyPairSurvives = true;
          } else if (!sampleRing.length) {
            sampleRing.push(u);
            if (bitOf.has(wa) && cell[wa] === UNKNOWN) sampleRing.push(wa);
            if (bitOf.has(wb) && cell[wb] === UNKNOWN) sampleRing.push(wb);
          }
        }
      }
      if (!anyPairSurvives) {
        badCells.push(u);
        forcedByCell.set(u, sampleRing);
      }
    }
    if (badCells.length) {
      const sets = cellOffSets(P, st, badCells);
      if (sets.length) {
        out.push({
          sets,
          info: { mode: 'cellBreak', cell: cl.cell, nums: cl.nums, targets: badCells, sample: forcedByCell.get(badCells[0]) || [] },
        });
        continue;
      }
    }

    // 2. Check unknown edge `x` touching `cl`'s ring: turning `x` ON + 2-exit forced cascade breaks `cl`
    const seenEdge = new Set();
    for (let i = 0; i < unk.length; i++) {
      const u = unk[i];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
        seenEdge.add(x);
        const a = edgeA[x], b = edgeB[x];
        const onEdges = new Set([x]);
        const addedCells = new Set();
        const q = [];
        const markLoop = (v) => {
          if (cell[v] === UNKNOWN && !addedCells.has(v)) { addedCells.add(v); q.push(v); }
          else if (cell[v] === LOOP) q.push(v);
        };
        markLoop(a);
        markLoop(b);
        let qi = 0;
        while (qi < q.length && addedCells.size <= 8) {
          const v = q[qi++];
          const v4 = v * 4;
          let onCnt = 0;
          const unkE = [];
          for (let dd = 0; dd < 4; dd++) {
            const y = ed[v4 + dd];
            if (y < 0 || e[y] === E_OFF) continue;
            if (e[y] === E_ON || onEdges.has(y)) onCnt++;
            else unkE.push(y);
          }
          if (onCnt < 2 && onCnt + unkE.length === 2) {
            for (let j = 0; j < unkE.length; j++) {
              const y = unkE[j];
              onEdges.add(y);
              const w = edgeA[y] === v ? edgeB[y] : edgeA[y];
              if (cell[w] === UNKNOWN && !addedCells.has(w)) { addedCells.add(w); q.push(w); }
            }
          }
        }
        let extraMask = 0;
        const addedRing = [];
        for (const v of addedCells) {
          if (bitOf.has(v)) {
            extraMask |= (1 << bitOf.get(v));
            addedRing.push(v);
          }
        }
        if (extraMask && !hasValidWith(cl, mustOn, mustOff, extraMask)) {
          out.push({
            sets: [['e', x, E_OFF]],
            info: { mode: 'edgeBreak', cell: cl.cell, nums: cl.nums, edge: x, added: addedRing },
          });
        }
      }
    }
  }
  return out;
}

/**
 * Medium (weight 12): 2-clue total-count difference / overlap (`tapaClueDiff`).
 * Uses each Tapa clue's total visited-neighbor count (`cl.sum`) across overlapping rings.
 */
function findTapaClueDiff(P, st) {
  const out = [];
  const { tapaloop, tlOverlapPairs } = P;
  if (!tlOverlapPairs.length) return out;
  const stats = tapaloop.map((cl) => clueCounts(cl, st.cell));

  const checkPair = (loIdx, hiIdx) => {
    const lo = stats[loIdx], hi = stats[hiIdx];
    if (!lo.unk.length || !hi.unk.length) return;
    const loSet = new Set(lo.unk);
    const hiSet = new Set(hi.unk);
    const shared = [], onlyHi = [], onlyLo = [];
    for (let i = 0; i < hi.unk.length; i++) {
      const u = hi.unk[i];
      if (loSet.has(u)) shared.push(u);
      else onlyHi.push(u);
    }
    for (let i = 0; i < lo.unk.length; i++) {
      const u = lo.unk[i];
      if (!hiSet.has(u)) onlyLo.push(u);
    }
    if (!shared.length) return;
    const clLo = tapaloop[loIdx], clHi = tapaloop[hiIdx];
    const needLo = clLo.sum - lo.on;
    const needHi = clHi.sum - hi.on;
    if (needLo < 0 || needHi < 0) return;

    // Strict subset U_lo ⊂ U_hi with equal remaining counts -> onlyHi all OFF
    if (onlyLo.length === 0 && onlyHi.length > 0 && needHi === needLo) {
      const sets = cellOffSets(P, st, onlyHi);
      if (sets.length) {
        out.push({
          sets,
          info: {
            mode: 'subOff',
            loCell: clLo.cell, loNums: clLo.nums, needLo,
            hiCell: clHi.cell, hiNums: clHi.nums, needHi,
            shared, onlyHi, onlyLo,
          },
        });
      }
      return;
    }
    // Pigeonhole (subset or partial overlap): needHi - needLo === |onlyHi|
    if (onlyHi.length > 0 && needHi - needLo === onlyHi.length) {
      const sets = onlyHi.map((u) => ['c', u, LOOP]).concat(cellOffSets(P, st, onlyLo));
      if (sets.length) {
        out.push({
          sets,
          info: {
            mode: onlyLo.length ? 'overlap' : 'subOn',
            loCell: clLo.cell, loNums: clLo.nums, needLo,
            hiCell: clHi.cell, hiNums: clHi.nums, needHi,
            shared, onlyHi, onlyLo,
          },
        });
      }
    }
  };

  for (let p = 0; p < tlOverlapPairs.length; p++) {
    const [a, b] = tlOverlapPairs[p];
    checkPair(a, b);
    checkPair(b, a);
  }
  return out;
}

/** Fast contradiction check for `imagine.js`. */
export function tapaLoopContradiction(P, st) {
  if (!P.hasTapaLoop) return null;
  if (P.tlImpossible) return { kind: 'tapaloopBad', cell: P.tapaloop[0].cell, nums: P.tapaloop[0].nums };
  const { ed, tapaloop } = P;
  const { cell, e } = st;
  for (let k = 0; k < tapaloop.length; k++) {
    const cl = tapaloop[k];
    let mustOn = 0, mustOff = 0;
    for (let b = 0; b < 8; b++) {
      const u = cl.ring[b];
      if (u < 0) { mustOff |= (1 << b); continue; }
      const cv = cell[u];
      if (cv === LOOP) mustOn |= (1 << b);
      else if (cv === OFF) mustOff |= (1 << b);
      else {
        let avail = 0;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] !== E_OFF) avail++;
        }
        if (avail < 2) mustOff |= (1 << b);
      }
    }
    let ok = false;
    const vms = cl.validMasks;
    for (let i = 0; i < vms.length; i++) {
      const m = vms[i];
      if ((m & mustOn) === mustOn && (m & mustOff) === 0) { ok = true; break; }
    }
    if (!ok) return { kind: 'tapaloopBad', cell: cl.cell, nums: cl.nums };
  }
  return null;
}

/** Single-step easy deduction for `imagine.js` lookahead chains. */
export function findEasyTapaLoopStep(P, st, tryEmit) {
  if (!P.hasTapaLoop) return null;
  for (const [id, fn] of [
    ['tapaZero', findTapaZero],
    ['tapaFull', findTapaFull],
    ['tapaNeedAll', findTapaNeedAll],
    ['tapaRunSep', findTapaRunSep],
    ['tapaNoPairEdge', findTapaNoPairEdge],
  ]) {
    const fs = fn(P, st);
    if (fs.length) {
      const step = tryEmit(id, fs[0].sets, fs[0].info);
      if (step) return step;
    }
  }
  return null;
}

/** Single-step medium deduction for `imagine.js` lookahead chains. */
export function findMediumTapaLoopStep(P, st, tryEmit) {
  if (!P.hasTapaLoop) return null;
  for (const [id, fn] of [
    ['tapaRingPack', findTapaRingPack],
    ['tapaSkipCascade', findTapaSkipCascade],
    ['tapaRingDegree', findTapaRingDegree],
    ['tapaClueDiff', findTapaClueDiff],
  ]) {
    const fs = fn(P, st);
    if (fs.length) {
      const step = tryEmit(id, fs[0].sets, fs[0].info);
      if (step) return step;
    }
  }
  return null;
}

export const tapaLoopRules = [
  { id: 'tapaZero', label: '0-clue clear', tier: 'Beginner', weight: 1, find: findTapaZero },
  { id: 'tapaFull', label: 'satisfied Tapa clue', tier: 'Beginner', weight: 2, find: findTapaFull },
  { id: 'tapaNeedAll', label: 'forced Tapa neighbors', tier: 'Beginner', weight: 2, find: findTapaNeedAll },
  { id: 'tapaRunSep', label: 'run cap separation', tier: 'Beginner', weight: 3, find: findTapaRunSep },
  { id: 'tapaNoPairEdge', label: 'incompatible ring pair', tier: 'Beginner', weight: 4, find: findTapaNoPairEdge },
  { id: 'tapaRingPack', label: 'ring run packing', tier: 'Medium', weight: 7, find: findTapaRingPack },
  { id: 'tapaSkipCascade', label: 'ring trap limit', tier: 'Medium', weight: 9, find: findTapaSkipCascade },
  { id: 'tapaRingDegree', label: 'ring degree break', tier: 'Medium', weight: 10, find: findTapaRingDegree },
  { id: 'tapaClueDiff', label: 'Tapa clue difference', tier: 'Medium', weight: 12, find: findTapaClueDiff },
];

// ------------------------------------------------------------ explanations

function explainTapaLoop(P, { rule, info, targets }, { cellName, edgeName, joinList, describeMarks, roles, nudgeRoles, ann }) {
  const mk = describeMarks(P, targets);
  const tagClue = (c) => (ann ? ann.cell(c) : cellName(P, c));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const lbl = info.nums ? formatTapaNums(info.nums) : '';

  switch (rule) {
    case 'tapaZero': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.targets);
      return {
        nudge: `Look at the 0 at ${cellName(P, info.cell)} — none of its neighbors can be on the loop.`,
        text: `The 0 at ${cellName(P, info.cell)} cannot touch the loop, so ${mk}.`,
      };
    }
    case 'tapaFull': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.targets);
      return {
        nudge: `Look at the ${lbl} at ${cellName(P, info.cell)} — count how many neighbors it already has.`,
        text: `The ${lbl} at ${cellName(P, info.cell)} already has all ${info.sum} loop neighbors it needs, so ${mk}.`,
      };
    }
    case 'tapaNeedAll': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.targets);
      return {
        nudge: `Look at the ${lbl} at ${cellName(P, info.cell)} — count its remaining open neighbors.`,
        text: `The ${lbl} at ${cellName(P, info.cell)} needs ${plural(info.need, 'more loop neighbor')} and only ${info.targets.length} remain, so ${mk}.`,
      };
    }
    case 'tapaRunSep': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.targets);
      roles.area.push(...info.runCells);
      const first = cellName(P, info.targets[0]);
      return {
        nudge: `Look at the ${lbl} at ${cellName(P, info.cell)} — visiting ${first} would make a run longer than ${info.maxRun}.`,
        text: `The ${lbl} at ${cellName(P, info.cell)} allows runs of at most ${info.maxRun}; visiting ${first} would exceed that cap, so ${mk}.`,
      };
    }
    case 'tapaNoPairEdge': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      for (const x of info.edges) roles.focus.push(P.edgeA[x], P.edgeB[x]);
      const why = info.maxRun === 1
        ? 'adjacent dots around it cannot both be on-loop (every run has length 1)'
        : info.need === 1
          ? 'it only needs 1 more loop neighbor'
          : 'visiting both endpoints together leaves no room for its runs and gaps';
      return {
        nudge: `Look at the ${lbl} at ${cellName(P, info.cell)} — check whether both endpoints of the highlighted edge can be on-loop.`,
        text: `Around the ${lbl} at ${cellName(P, info.cell)}, ${why}, so ${mk}.`,
      };
    }
    case 'tapaRingPack': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.onCells, ...info.offCells);
      const cName = cellName(P, info.cell);
      let reasonTxt;
      if (info.reason === 'alt') {
        reasonTxt = `The 1 1 1 1 at ${cName} must alternate on-loop and off-loop around its 8-dot ring`;
      } else if (info.reason === 'singleRun') {
        reasonTxt = `Fitting a single unbroken run of ${info.nums[0]} around ${cName} constrains its ring`;
      } else if (info.reason === 'tightPack') {
        reasonTxt = `Packing ${lbl} (${info.sum} loop dots plus ${info.runCount} separating gaps) around ${cName} leaves zero spare space`;
      } else {
        reasonTxt = `Fitting the separated runs ${lbl} around ${cName} constrains its remaining ring`;
      }
      return {
        nudge: `Look at how the runs ${lbl} pack around ${cName}.`,
        text: `${reasonTxt}, so ${mk}.`,
      };
    }
    case 'tapaSkipCascade': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      if (info.mode === 'cell') {
        roles.focus.push(...info.targets);
        roles.problem.push(...info.trapped);
        const first = cellName(P, info.targets[0]);
        const trapTxt = info.trapped.length
          ? `would also trap ${joinList(info.trapped.map((u) => cellName(P, u)))}`
          : 'would leave no room for its runs';
        return {
          nudge: `Look at the ${lbl} at ${cellName(P, info.cell)} — check what gets trapped if ${first} is off-loop.`,
          text: `Skipping ${first} around the ${lbl} at ${cellName(P, info.cell)} ${trapTxt}, leaving no valid ${lbl} placement — ${mk}.`,
        };
      }
      roles.focus.push(info.a, info.b);
      roles.problem.push(...info.trapped);
      const trapTxt = info.trapped.length
        ? `would trap ${joinList(info.trapped.map((u) => cellName(P, u)))}`
        : 'would leave no room for its runs';
      return {
        nudge: `Look at ${edgeName(P, info.edge)} next to the ${lbl} at ${cellName(P, info.cell)} — check what happens if it is crossed out.`,
        text: `Crossing out ${edgeName(P, info.edge)} ${trapTxt} around the ${lbl} at ${cellName(P, info.cell)}, leaving no valid ${lbl} placement — ${mk}.`,
      };
    }
    case 'tapaRingDegree': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      if (info.mode === 'cellBreak') {
        roles.focus.push(...info.targets);
        const first = cellName(P, info.targets[0]);
        return {
          nudge: `Look at ${first} next to the ${lbl} at ${cellName(P, info.cell)} — trace both ways out if the loop enters it.`,
          text: `Any pair of exits through ${first} forces neighboring dots that break the ${lbl} at ${cellName(P, info.cell)}, so ${mk}.`,
        };
      }
      roles.focus.push(P.edgeA[info.edge], P.edgeB[info.edge]);
      roles.problem.push(...info.added);
      return {
        nudge: `Look at ${edgeName(P, info.edge)} next to the ${lbl} at ${cellName(P, info.cell)} — follow the forced exits if drawn.`,
        text: `Drawing ${edgeName(P, info.edge)} forces ${joinList(info.added.map((u) => cellName(P, u)))} on-loop, breaking the ${lbl} at ${cellName(P, info.cell)}, so ${mk}.`,
      };
    }
    case 'tapaClueDiff': {
      roles.clue.push(info.loCell, info.hiCell);
      nudgeRoles.clue.push(info.loCell, info.hiCell);
      roles.area.push(...info.shared);
      roles.focus.push(...info.onlyHi, ...info.onlyLo);
      const tLo = tagClue(info.loCell);
      const tHi = tagClue(info.hiCell);
      if (info.mode === 'subOff') {
        return {
          nudge: `Compare total counts of ${tLo} and ${tHi} — one ring's open dots lie inside the other's.`,
          text: `Every open neighbor of ${tLo} (needing ${info.needLo}) also surrounds ${tHi} (needing ${info.needHi}), so ${tHi}'s extra neighbors must stay off-loop — ${mk}.`,
        };
      }
      if (info.mode === 'subOn') {
        return {
          nudge: `Compare total counts of ${tLo} and ${tHi} — one ring's open dots lie inside the other's.`,
          text: `Every open neighbor of ${tLo} (needing ${info.needLo}) also surrounds ${tHi} (needing ${info.needHi}), forcing all ${info.onlyHi.length} extra dot${info.onlyHi.length === 1 ? '' : 's'} of ${tHi} on-loop — ${mk}.`,
        };
      }
      return {
        nudge: `Compare total counts of ${tLo} and ${tHi} across their shared neighbors.`,
        text: `${tHi} needs ${info.needHi} more loop dots while ${tLo} allows at most ${info.needLo} in their shared ring, settling their outside dots — ${mk}.`,
      };
    }
    default:
      return null;
  }
}

function describeTapaLoopChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info } = s;
  const lbl = info && info.nums ? formatTapaNums(info.nums) : '';
  switch (rule) {
    case 'tapaZero':
      return `the 0 at ${cellName(P, info.cell)} blocks its neighbors`;
    case 'tapaFull':
      return `the ${lbl} at ${cellName(P, info.cell)} is full and blocks its remaining neighbors`;
    case 'tapaNeedAll':
      return `the ${lbl} at ${cellName(P, info.cell)} forces ${joinList(info.targets.map((u) => cellName(P, u)))} on-loop`;
    case 'tapaRunSep':
      return `the ${lbl} at ${cellName(P, info.cell)} blocks ${joinList(info.targets.map((u) => cellName(P, u)))} to cap run length`;
    case 'tapaNoPairEdge':
      return `the ${lbl} at ${cellName(P, info.cell)} forbids ${joinList(info.edges.map((x) => edgeName(P, x)))}`;
    case 'tapaRingPack':
      return `packing ${lbl} around ${cellName(P, info.cell)} forces its ring`;
    case 'tapaSkipCascade':
      return info.mode === 'cell'
        ? `the ${lbl} at ${cellName(P, info.cell)} forces ${joinList(info.targets.map((u) => cellName(P, u)))} on-loop`
        : `the ${lbl} at ${cellName(P, info.cell)} requires ${edgeName(P, info.edge)}`;
    case 'tapaRingDegree':
      return info.mode === 'cellBreak'
        ? `${joinList(info.targets.map((u) => cellName(P, u)))} cannot be visited without breaking the ${lbl} at ${cellName(P, info.cell)}`
        : `drawing ${edgeName(P, info.edge)} would break the ${lbl} at ${cellName(P, info.cell)}`;
    case 'tapaClueDiff':
      return `comparing ${cellName(P, info.loCell)} and ${cellName(P, info.hiCell)} settles their outside neighbors`;
    default:
      return null;
  }
}

function describeTapaLoopCloseTarget(P, info, { cellName }) {
  if (info.tapaloopIdx === undefined || info.tapaloopIdx < 0) return null;
  const cl = P.tapaloop[info.tapaloopIdx];
  return `the ${formatTapaNums(cl.nums)} at ${cellName(P, cl.cell)} would not match its loop runs`;
}

function describeTapaLoopBroke(P, broke, { cellName }) {
  if (broke.kind !== 'tapaloopBad') return null;
  return {
    text: `the ${formatTapaNums(broke.nums)} at ${cellName(P, broke.cell)} has no valid loop-run pattern left`,
    cells: [broke.cell],
  };
}

// ------------------------------------------------------------ rendering (board, print, docs)

function emitTapaNumbers(nums, cx, cy, S, clsName, attrs) {
  const cls = clsName ? ` class="${clsName}"` : '';
  const tail = attrs ? ` ${attrs}` : '';
  const n = nums.length;
  if (n === 1) {
    return `<text${cls} x="${cx.toFixed(2)}" y="${cy.toFixed(2)}" font-size="${(S * 0.44).toFixed(2)}"${tail}>${nums[0]}</text>`;
  }
  if (n === 2) {
    const fs = (S * 0.32).toFixed(2);
    const dx = S * 0.175, dy = S * 0.145;
    return `<text${cls} x="${(cx - dx).toFixed(2)}" y="${(cy - dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[0]}</text>`
      + `<text${cls} x="${(cx + dx).toFixed(2)}" y="${(cy + dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[1]}</text>`;
  }
  if (n === 3) {
    const fs = (S * 0.29).toFixed(2);
    const dx = S * 0.185, dy = S * 0.17;
    return `<text${cls} x="${(cx - dx).toFixed(2)}" y="${(cy - dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[0]}</text>`
      + `<text${cls} x="${(cx + dx).toFixed(2)}" y="${(cy - dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[1]}</text>`
      + `<text${cls} x="${cx.toFixed(2)}" y="${(cy + dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[2]}</text>`;
  }
  const fs = (S * 0.27).toFixed(2);
  const dx = S * 0.18, dy = S * 0.175;
  return `<text${cls} x="${(cx - dx).toFixed(2)}" y="${(cy - dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[0]}</text>`
    + `<text${cls} x="${(cx + dx).toFixed(2)}" y="${(cy - dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[1]}</text>`
    + `<text${cls} x="${(cx - dx).toFixed(2)}" y="${(cy + dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[2]}</text>`
    + `<text${cls} x="${(cx + dx).toFixed(2)}" y="${(cy + dy).toFixed(2)}" font-size="${fs}"${tail}>${nums[3]}</text>`;
}

function renderTapaLoopBoard(P, { S, vx, vy, states, show }) {
  let out = '';
  const sz = S * 0.80;
  const half = sz / 2;
  const rx = S * 0.13;
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    const cx = vx(cl.c), cy = vy(cl.r);
    const st = states[k] || '';
    const isBad = st === 'bad' && show.has(`tl${k}`);
    const cls = isBad ? ' bad' : st === 'done' ? ' done' : '';
    if (isBad) {
      out += `<rect class="tapaloop-bad-halo" x="${cx - half}" y="${cy - half}" width="${sz}" height="${sz}" rx="${rx}"/>`;
    }
    out += `<rect class="tapaloop-tile${cls}" x="${cx - half}" y="${cy - half}" width="${sz}" height="${sz}" rx="${rx}"/>`;
    out += emitTapaNumbers(cl.nums, cx, cy, S, `tapaloop-text${cls}`, '');
  }
  return out;
}

function renderTapaLoopBoardHint(P, { S, ix, iy, roles }) {
  if (!P.hasTapaLoop) return '';
  let out = '';
  const sz = S * 0.86;
  const half = sz / 2;
  const rx = S * 0.15;
  const drawRing = (cell, cls) => {
    if (P.tlAtCell[cell] < 0) return;
    out += `<rect class="${cls}" x="${ix(cell) - half}" y="${iy(cell) - half}" width="${sz}" height="${sz}" rx="${rx}"/>`;
  };
  for (const i of roles.clue || []) drawRing(i, 'hint-castle-clue');
  for (const i of roles.focus || []) drawRing(i, 'hint-castle-focus');
  for (const i of roles.problem || []) drawRing(i, 'hint-castle-problem');
  return out;
}

function renderTapaLoopPrint(P, { INK }) {
  let out = '';
  const attrs = `font-weight="700" text-anchor="middle" dominant-baseline="central" fill="${INK}" font-family="system-ui,-apple-system,sans-serif"`;
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    out += `<rect x="${(cl.c - 0.40).toFixed(2)}" y="${(cl.r - 0.40).toFixed(2)}" width="0.80" height="0.80" rx="0.13" fill="#fff" stroke="${INK}" stroke-width="0.06"/>`;
    out += emitTapaNumbers(cl.nums, cl.c, cl.r, 1, '', attrs);
  }
  return out;
}

function renderTapaLoopDoc(P, { S, vx, vy, ix, iy, roles }) {
  let out = '';
  const sz = S * 0.80;
  const half = sz / 2;
  const rx = S * 0.13;
  const attrs = 'font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#451a03" font-family="system-ui,-apple-system,sans-serif"';
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    const cx = vx(cl.c), cy = vy(cl.r);
    out += `<rect x="${(cx - half).toFixed(1)}" y="${(cy - half).toFixed(1)}" width="${sz.toFixed(1)}" height="${sz.toFixed(1)}" rx="${rx.toFixed(1)}" fill="#fdf6e7" stroke="#b45309" stroke-width="2"/>`;
    out += emitTapaNumbers(cl.nums, cx, cy, S, '', attrs);
  }
  if (roles) {
    const fHalf = half + 2, fSz = fHalf * 2;
    const emitFrame = (list, strokeCol, dash = '') => {
      for (const i of list || []) {
        if (P.tlAtCell[i] < 0) continue;
        out += `<rect x="${(ix(i) - fHalf).toFixed(1)}" y="${(iy(i) - fHalf).toFixed(1)}" width="${fSz.toFixed(1)}" height="${fSz.toFixed(1)}" rx="${(rx + 1).toFixed(1)}" fill="none" stroke="${strokeCol}" stroke-width="3.2"${dash}/>`;
      }
    };
    emitFrame(roles.clue, '#1976d2');
    emitFrame(roles.focus, '#8a6d00');
    emitFrame(roles.problem, '#d55e00', ' stroke-dasharray="5 3"');
  }
  return out;
}

// ------------------------------------------------------------ serialization & symmetry

function serializeTapaLoop(p, parts) {
  if (!p.tapaloop || !p.tapaloop.length) return;
  for (const cl of p.tapaloop) {
    const sorted = cl.nums.slice().sort((a, b) => a - b);
    parts.push(`${cl.r}:${cl.c}:TL${sorted.join('-')}`);
  }
}

function parseTapaLoopToken(r, c, tag, acc) {
  if (!tag.startsWith('TL')) return false;
  const rest = tag.slice(2);
  if (!/^[0-8](?:-[1-7]){0,3}$/.test(rest)) throw new Error(`bad Tapa-Like Loop token "${r}:${c}:${tag}"`);
  const nums = rest.split('-').map(Number);
  acc.tapaloop.push({ r, c, nums });
  return true;
}

function rotateTapaLoopCW(P) {
  if (!P.tapaloop || !P.tapaloop.length) return [];
  const R = P.rows;
  return P.tapaloop.map((cl) => ({ r: cl.c, c: R - 1 - cl.r, nums: cl.nums.slice() }));
}

function symmetryTapaLoop(p, swap, flipR, flipC) {
  if (!p.tapaloop || !p.tapaloop.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows, C = swap ? rows : cols;
  return '|TL:' + p.tapaloop.map((cl) => {
    let r = cl.r, c = cl.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    const key = cl.nums.slice().sort((a, b) => a - b).join('-');
    return [r * C + c, `${r}:${c}:${key}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(',');
}

function preservesTapaLoopSymmetry(P, def, cellMap) {
  for (let k = 0; k < P.tapaloop.length; k++) {
    const cl = P.tapaloop[k];
    const j = P.tlAtCell[cellMap[cl.cell]];
    if (j < 0 || P.tapaloop[j].key !== cl.key) return false;
  }
  return true;
}

export const tapaLoopVariant = {
  id: 'tapaloop',
  name: 'Tapa-Like Loop',
  field: 'tapaloop',
  ruleFlag: 'tapaloopOnly',
  closeInfoKey: 'tapaloopIdx',
  supportsCellNotes: true,
  active: (P) => Boolean(P && P.hasTapaLoop),
  compile: compileTapaLoop,
  serialize: serializeTapaLoop,
  parseToken: parseTapaLoopToken,
  symmetry: symmetryTapaLoop,
  rotateCW: rotateTapaLoopCW,
  isSatisfied: tapaLoopSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedTapaLoopOnClose,
  clueStates: tapaLoopStates,
  autoX: autoXTapaLoop,
  autoXIterative: false,
  rules: tapaLoopRules,
  explain: explainTapaLoop,
  describeChainStep: describeTapaLoopChainStep,
  describeCloseTarget: describeTapaLoopCloseTarget,
  describeBroke: describeTapaLoopBroke,
  preservesSymmetry: preservesTapaLoopSymmetry,
  auditPreVoid(raw, seenV) {
    const cells = new Set();
    for (const cl of raw.tapaloop || []) {
      if (!Number.isInteger(cl.r) || !Number.isInteger(cl.c) || cl.r < 0 || cl.c < 0 || cl.r >= raw.rows || cl.c >= raw.cols) {
        return { err: 'tapaloop clue outside the board', cells };
      }
      const idx = cl.r * raw.cols + cl.c;
      if (seenV.has(idx) || cells.has(idx)) return { err: 'tapaloop clue overlaps void or duplicate tile', cells };
      cells.add(idx);
    }
    return { err: null, cells };
  },
  docSection: {
    id: 'variant-tapaloop',
    title: 'Tapa-Like Loop',
    icon: '🧱',
    summaryMd: 'Draw one single closed loop avoiding all **clue tiles**. Each tile lists the lengths of the separate contiguous runs of **loop-visited dots** around its up to **8 surrounding neighbors** (in cyclic order; off-board and blocked tiles separate runs). No 2×2 rule applies. Tap empty dots to mark them **on-loop** (ring) or **off-loop** (`×`) while solving.',
    summaryHtml: 'Draw one single closed loop avoiding all <b>clue tiles</b>. Each tile lists the lengths of the separate contiguous runs of <b>loop-visited dots</b> around its up to <b>8 surrounding neighbors</b> (in cyclic order; off-board and blocked tiles separate runs). No 2×2 rule applies. Tap empty dots to mark them <b>on-loop</b> (ring) or <b>off-loop</b> (<code>×</code>) while solving.',
  },
  badKeyPrefix: 'tl',
  renderLayer: 'overlay',
  renderBoard: renderTapaLoopBoard,
  renderBoardHint: renderTapaLoopBoardHint,
  renderPrint: renderTapaLoopPrint,
  renderDoc: renderTapaLoopDoc,
  auditLabel: 'Tapa-Like Loop clues',
  auditSeed: 87653,
  stateKey: 'tapaloopState',
  helpCardId: 'help-card-tapaloop',
  helpClause: 'matching the cyclic runs of visited surrounding dots around each Tapa-Like Loop tile',
  guideAnchor: '#variant-tapaloop',
  hasVertexClueAt: (P, i) => Boolean(P.hasTapaLoop && P.tlAtCell[i] >= 0),
  suppressFocusRing: (P, i) => Boolean(P.hasTapaLoop && P.tlAtCell[i] >= 0),
  hintClueLabel: 'the Tapa-Like Loop clues',
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasTapaLoop && (rule.startsWith('tapa') || (roles && roles.clue && roles.clue.some((i) => P.tlAtCell[i] >= 0))),
  ),
};
