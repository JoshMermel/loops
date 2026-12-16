// Linesweeper constraint module (pure logic, no DOM).
//
// Rules (Linesweeper):
//   - Draw one single closed loop along the orthogonal grid lines with no crossings or branches.
//   - Numbered tiles (0-8) sit on blocked intersections that the loop cannot pass through.
//   - Each number counts how many of its up to 8 surrounding neighbors (orthogonally + diagonally
//     adjacent open intersections) are visited by the loop.
//
// CSV tokens:
//   - `r:c:LS<n>` where `n` is an integer 0..8 (e.g. `2:3:LS5`).

import { UNKNOWN, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

const DR8 = [-1, -1, -1, 0, 1, 1, 1, 0];
const DC8 = [-1, 0, 1, 1, 1, 0, -1, -1];

/**
 * Compile Linesweeper clues onto puzzle `P`.
 * Expects `P.isVoid`, `P.nb`, `P.ed`, `P.edgeA`, `P.edgeB` to already be computed
 * (with Linesweeper clue cells already marked in `P.isVoid`).
 */
export function compileLinesweeper(P, raw) {
  const { rows, cols, N, numEdges, edgeA, edgeB, isVoid } = P;
  const rawList = Array.isArray(raw.linesweeper) ? raw.linesweeper : [];

  const linesweeper = [];
  const lsAtCell = new Int16Array(N).fill(-1);
  let lsImpossible = false;

  for (const item of rawList) {
    const { r, c, n } = item;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
      throw new Error(`Linesweeper clue out of bounds at ${r},${c}`);
    }
    if (!Number.isInteger(n) || n < 0 || n > 8) {
      throw new Error(`invalid Linesweeper count "${n}" at ${r},${c}`);
    }
    const cell = r * cols + c;
    if (lsAtCell[cell] >= 0) {
      throw new Error(`duplicate Linesweeper clue at ${r},${c}`);
    }
    const nbrs = [];
    for (let k = 0; k < 8; k++) {
      const nr = r + DR8[k], nc = c + DC8[k];
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const u = nr * cols + nc;
      if (isVoid[u]) continue;
      nbrs.push(u);
    }
    if (n > nbrs.length) lsImpossible = true;
    // Precompute orthogonal grid edges connecting two neighbors of this clue
    const nbrSet = new Uint8Array(N);
    for (let i = 0; i < nbrs.length; i++) nbrSet[nbrs[i]] = 1;
    const internalEdges = [];
    for (let i = 0; i < nbrs.length; i++) {
      const u = nbrs[i];
      for (let d = 1; d <= 2; d++) { // R and D only to avoid duplicates
        const x = P.ed[u * 4 + d];
        if (x >= 0) {
          const w = P.nb[u * 4 + d];
          if (w >= 0 && nbrSet[w]) internalEdges.push(x);
        }
      }
    }
    const idx = linesweeper.length;
    lsAtCell[cell] = idx;
    linesweeper.push({
      r,
      c,
      n,
      cell,
      idx,
      nbrs: Int16Array.from(nbrs),
      internalEdges: Int32Array.from(internalEdges),
    });
  }

  const hasLinesweeper = linesweeper.length > 0;
  const lsEdgeTouched = new Uint8Array(numEdges);
  const lsNbrClues = Array.from({ length: N }, () => []);
  if (hasLinesweeper) {
    for (let k = 0; k < linesweeper.length; k++) {
      const cl = linesweeper[k];
      for (let i = 0; i < cl.nbrs.length; i++) {
        lsNbrClues[cl.nbrs[i]].push(k);
      }
    }
    for (let x = 0; x < numEdges; x++) {
      const a = edgeA[x];
      if (a < 0) continue;
      if (lsNbrClues[a].length || lsNbrClues[edgeB[x]].length) lsEdgeTouched[x] = 1;
    }
  }

  // Precompute pairs of clues that share at least 2 neighbors (for Minesweeper subset / overlap rules)
  const lsOverlapPairs = [];
  if (hasLinesweeper) {
    const seen = new Uint8Array(linesweeper.length);
    for (let a = 0; a < linesweeper.length; a++) {
      const clA = linesweeper[a];
      const counts = new Map();
      for (let i = 0; i < clA.nbrs.length; i++) {
        const list = lsNbrClues[clA.nbrs[i]];
        for (let j = 0; j < list.length; j++) {
          const b = list[j];
          if (b <= a) continue;
          counts.set(b, (counts.get(b) || 0) + 1);
        }
      }
      for (const [b, cnt] of counts.entries()) {
        if (cnt >= 1) lsOverlapPairs.push([a, b]);
      }
    }
    void seen;
  }

  P.linesweeper = linesweeper;
  P.hasLinesweeper = hasLinesweeper;
  P.lsAtCell = lsAtCell;
  P.lsImpossible = lsImpossible;
  P.lsEdgeTouched = lsEdgeTouched;
  P.lsNbrClues = lsNbrClues;
  P.lsOverlapPairs = lsOverlapPairs;
}

/** True if edge `x` touches a neighbor of any Linesweeper clue (for imagine frontier focus). */
export const isLinesweeperEdge = (P, x) => Boolean(P.hasLinesweeper && P.lsEdgeTouched[x]);

// ------------------------------------------------------------ exact propagation & satisfaction

/**
 * Exact propagation for Linesweeper clues.
 * Enforces count bounds (`on <= n <= on + unk`), forces all remaining neighbors OFF when `on === n`,
 * forces all remaining neighbors LOOP when `on + unk === n`, and forbids internal edges between
 * two unknown neighbors when only 1 more loop neighbor is allowed (`on === n - 1`).
 */
export function propagateLinesweeper(P, st, setEdgeOk, setCellOk) {
  if (!P.hasLinesweeper) return true;
  if (P.lsImpossible) return false;
  const { linesweeper, edgeA, edgeB } = P;
  const { cell, e } = st;

  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    const nbrs = cl.nbrs;
    let on = 0, unk = 0;
    for (let i = 0; i < nbrs.length; i++) {
      const cv = cell[nbrs[i]];
      if (cv === LOOP) on++;
      else if (cv === UNKNOWN) unk++;
    }
    if (on > cl.n || on + unk < cl.n) return false;
    if (unk === 0) continue;
    if (on === cl.n) {
      for (let i = 0; i < nbrs.length; i++) {
        const u = nbrs[i];
        if (cell[u] === UNKNOWN && !setCellOk(u, OFF)) return false;
      }
    } else if (on + unk === cl.n) {
      for (let i = 0; i < nbrs.length; i++) {
        const u = nbrs[i];
        if (cell[u] === UNKNOWN && !setCellOk(u, LOOP)) return false;
      }
    } else if (on === cl.n - 1) {
      const ies = cl.internalEdges;
      for (let i = 0; i < ies.length; i++) {
        const x = ies[i];
        if (e[x] !== E_UNKNOWN) continue;
        if (cell[edgeA[x]] === UNKNOWN && cell[edgeB[x]] === UNKNOWN) {
          if (!setEdgeOk(x, E_OFF)) return false;
        }
      }
    }
  }
  return true;
}

/** Return index of the first Linesweeper clue violated by closed-loop edges `e`, or -1 if all satisfied. */
export function firstUnsatisfiedLinesweeper(P, e) {
  if (!P.hasLinesweeper) return -1;
  const { linesweeper, ed } = P;
  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    let visited = 0;
    for (let i = 0; i < cl.nbrs.length; i++) {
      const u = cl.nbrs[i];
      const u4 = u * 4;
      let hasSeg = false;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_ON) { hasSeg = true; break; }
      }
      if (hasSeg) visited++;
    }
    if (visited !== cl.n) return k;
  }
  return -1;
}

export const linesweeperSatisfied = (P, e) => firstUnsatisfiedLinesweeper(P, e) < 0;

/**
 * Check if closing the open path via `closingEdge` would leave any Linesweeper clue unsatisfied.
 * Returns the first violated clue index, or -1 if closing satisfies every Linesweeper clue.
 */
export function firstUnsatisfiedLinesweeperOnClose(P, st, closingEdge) {
  if (!P.hasLinesweeper) return -1;
  const { N, ed, edgeA, edgeB, linesweeper } = P;
  const { e } = st;
  const inCycle = new Uint8Array(N);
  const a0 = edgeA[closingEdge], b0 = edgeB[closingEdge];
  if (a0 < 0 || b0 < 0) return -1;
  // Walk the single open path from a0 to b0 using current E_ON edges
  inCycle[a0] = 1;
  let prev = -1, cur = a0;
  for (let guard = 0; guard <= N; guard++) {
    if (cur === b0) break;
    let nxt = -1;
    const c4 = cur * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        const nb = P.nb[c4 + d];
        if (nb !== prev) { nxt = nb; break; }
      }
    }
    if (nxt < 0) break;
    inCycle[nxt] = 1;
    prev = cur;
    cur = nxt;
  }
  if (!inCycle[b0]) return -1;

  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    let visited = 0;
    for (let i = 0; i < cl.nbrs.length; i++) {
      if (inCycle[cl.nbrs[i]]) visited++;
    }
    if (visited !== cl.n) return k;
  }
  return -1;
}

// ------------------------------------------------------------ live error highlights & Auto-X

/**
 * Live board state for each Linesweeper clue: '' (in progress), 'done' (satisfied), or 'bad' (broken).
 * Zero false positives: only marks 'bad' from drawn segments and crossed-out edges (never from pencil notes).
 */
export function linesweeperStates(P, marks) {
  if (!P.hasLinesweeper) return [];
  const { ed, linesweeper } = P;
  const edges = marks.edges;
  const out = new Array(linesweeper.length).fill('');

  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    let visited = 0;
    let maxPossible = 0;
    let allVisitedDeg2 = true;
    for (let i = 0; i < cl.nbrs.length; i++) {
      const u = cl.nbrs[i];
      const u4 = u * 4;
      let on = 0, avail = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (edges[x] === 1) { on++; avail++; }
        else if (edges[x] === 0) avail++;
      }
      if (on > 0) {
        visited++;
        maxPossible++;
        if (on !== 2) allVisitedDeg2 = false;
      } else if (avail >= 2) {
        maxPossible++;
      }
    }
    if (visited > cl.n || maxPossible < cl.n) {
      out[k] = 'bad';
    } else if (visited === cl.n && maxPossible === cl.n && allVisitedDeg2) {
      out[k] = 'done';
    }
  }
  return out;
}

/**
 * Auto-X bookkeeping for Linesweeper:
 * Once a clue `n` (including `0`) has `n` neighbors that are touched by drawn segments or marked
 * on-loop (`m.cells[u] === LOOP`), automatically X out all incident edges of its remaining neighbors.
 */
export function autoXLinesweeper(P, w, add, m) {
  if (!P.hasLinesweeper) return false;
  const { ed, linesweeper, N } = P;
  const cells = m && m.cells && m.cells.length === N ? m.cells : null;
  let changed = false;

  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    const nbrs = cl.nbrs;
    let on = 0;
    for (let i = 0; i < nbrs.length; i++) {
      const u = nbrs[i];
      let hasSeg = false;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && w[x] === 1) { hasSeg = true; break; }
      }
      if (hasSeg || (cells && cells[u] === LOOP)) on++;
    }
    if (on === cl.n) {
      for (let i = 0; i < nbrs.length; i++) {
        const u = nbrs[i];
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

/** Beginner (weight 1): 0 clue marks all unknown neighbors off-loop. */
function findLsZero(P, st) {
  const out = [];
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    if (cl.n !== 0) continue;
    const { unk } = clueCounts(cl, st.cell);
    if (!unk.length) continue;
    const sets = cellOffSets(P, st, unk);
    if (sets.length) out.push({ sets, info: { cell: cl.cell, n: 0, idx: k, targets: unk } });
  }
  return out;
}

/** Beginner (weight 2): clue with `on === n` marks all remaining unknown neighbors off-loop. */
function findLsFull(P, st) {
  const out = [];
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    if (cl.n === 0) continue;
    const { on, unk } = clueCounts(cl, st.cell);
    if (on !== cl.n || !unk.length) continue;
    const sets = cellOffSets(P, st, unk);
    if (sets.length) out.push({ sets, info: { cell: cl.cell, n: cl.n, idx: k, targets: unk } });
  }
  return out;
}

/** Beginner (weight 2): clue with `on + unk === n` marks all remaining unknown neighbors on-loop. */
function findLsNeedAll(P, st) {
  const out = [];
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    if (cl.n === 0) continue;
    const { on, unk } = clueCounts(cl, st.cell);
    if (!unk.length || on + unk.length !== cl.n) continue;
    const sets = unk.map((u) => ['c', u, LOOP]);
    out.push({ sets, info: { cell: cl.cell, n: cl.n, idx: k, need: cl.n - on, targets: unk } });
  }
  return out;
}

/** Beginner (weight 4): clue needing only 1 more neighbor forbids any edge between two of its unknown neighbors. */
function findLsSharedEdge(P, st) {
  const out = [];
  const { edgeA, edgeB } = P;
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    if (cl.n === 0 || !cl.internalEdges.length) continue;
    const { on, unk } = clueCounts(cl, st.cell);
    if (cl.n - on !== 1 || unk.length < 2) continue;
    const sets = [];
    const edges = [];
    for (let i = 0; i < cl.internalEdges.length; i++) {
      const x = cl.internalEdges[i];
      if (st.e[x] !== E_UNKNOWN) continue;
      if (st.cell[edgeA[x]] === UNKNOWN && st.cell[edgeB[x]] === UNKNOWN) {
        sets.push(['e', x, E_OFF]);
        edges.push(x);
      }
    }
    if (sets.length) out.push({ sets, info: { cell: cl.cell, n: cl.n, idx: k, edges } });
  }
  return out;
}

/**
 * Medium (weight 9): Two clues where one clue's unknown neighbors are a strict subset of the other's
 * (`U_sub ⊂ U_sup`). Deduces the extra neighbors `U_sup \ U_sub` are all OFF (when needs match)
 * or all ON (when `needSup - needSub === |diff|`).
 */
function findLsSubsetDiff(P, st) {
  const out = [];
  const { linesweeper, lsOverlapPairs } = P;
  if (!lsOverlapPairs.length) return out;

  const stats = linesweeper.map((cl) => clueCounts(cl, st.cell));
  const checkOrdered = (subIdx, supIdx) => {
    const sub = stats[subIdx], sup = stats[supIdx];
    if (!sub.unk.length || sup.unk.length <= sub.unk.length) return;
    const supSet = new Set(sup.unk);
    for (let i = 0; i < sub.unk.length; i++) if (!supSet.has(sub.unk[i])) return;
    const subSet = new Set(sub.unk);
    const diff = sup.unk.filter((u) => !subSet.has(u));
    if (!diff.length) return;
    const clSub = linesweeper[subIdx], clSup = linesweeper[supIdx];
    const needSub = clSub.n - sub.on;
    const needSup = clSup.n - sup.on;
    if (needSub < 0 || needSup < 0) return;
    if (needSup === needSub) {
      const sets = cellOffSets(P, st, diff);
      if (sets.length) {
        out.push({
          sets,
          info: {
            mode: 'off',
            subCell: clSub.cell, subN: clSub.n, needSub,
            supCell: clSup.cell, supN: clSup.n, needSup,
            shared: sub.unk, diff,
          },
        });
      }
    } else if (needSup - needSub === diff.length) {
      const sets = diff.map((u) => ['c', u, LOOP]);
      out.push({
        sets,
        info: {
          mode: 'on',
          subCell: clSub.cell, subN: clSub.n, needSub,
          supCell: clSup.cell, supN: clSup.n, needSup,
          shared: sub.unk, diff,
        },
      });
    }
  };

  for (let p = 0; p < lsOverlapPairs.length; p++) {
    const [a, b] = lsOverlapPairs[p];
    checkOrdered(a, b);
    checkOrdered(b, a);
  }
  return out;
}

/**
 * Medium (weight 12): Generalized 2-clue Minesweeper pigeonhole (`needB - needA === |U_B \ U_A|`
 * with both `onlyA` and `onlyB` non-empty): forces every dot in `onlyB` ON and every dot in `onlyA` OFF.
 */
function findLsOverlapBound(P, st) {
  const out = [];
  const { linesweeper, lsOverlapPairs } = P;
  if (!lsOverlapPairs.length) return out;

  const stats = linesweeper.map((cl) => clueCounts(cl, st.cell));
  const checkOrdered = (loIdx, hiIdx) => {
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
    if (!shared.length || !onlyHi.length || !onlyLo.length) return;
    const clLo = linesweeper[loIdx], clHi = linesweeper[hiIdx];
    const needLo = clLo.n - lo.on;
    const needHi = clHi.n - hi.on;
    if (needLo < 0 || needHi < 0) return;
    if (needHi - needLo === onlyHi.length) {
      const sets = onlyHi.map((u) => ['c', u, LOOP]).concat(cellOffSets(P, st, onlyLo));
      if (sets.length) {
        out.push({
          sets,
          info: {
            loCell: clLo.cell, loN: clLo.n, needLo,
            hiCell: clHi.cell, hiN: clHi.n, needHi,
            shared, onlyHi, onlyLo,
          },
        });
      }
    }
  };

  for (let p = 0; p < lsOverlapPairs.length; p++) {
    const [a, b] = lsOverlapPairs[p];
    checkOrdered(a, b);
    checkOrdered(b, a);
  }
  return out;
}

/**
 * Medium (weight 11): Single-clue loop-degree coupling:
 *   1. (`tooManyInRing`) An unknown neighbor `u` of clue `k` whose non-OFF edges mostly stay inside
 *      `k`'s unknown ring would force `1 + max(0, 2 - freeExits) > need` new loop neighbors around `k`,
 *      so `u` must stay off-loop.
 *   2. (`exitRing`) An already-on-loop neighbor `u` (`deg < 2`) of clue `k` has `2 - deg === need + |eOut|`,
 *      so every unknown edge `eOut` leaving `k`'s unknown ring must be drawn to avoid exceeding `k`.
 */
function findLsRingDegree(P, st) {
  const out = [];
  const { ed, nb, linesweeper } = P;
  const { cell, e } = st;

  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    const { on, unk } = clueCounts(cl, cell);
    const need = cl.n - on;
    if (need < 0 || !unk.length) continue;
    const unkSet = new Set(unk);

    // Case 1: unknown neighbor forced OFF because visiting it enters too many unknown neighbors of `cl`
    for (let i = 0; i < unk.length; i++) {
      const u = unk[i];
      const u4 = u * 4;
      let freeExits = 0, ringExits = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] === E_OFF) continue;
        const w = nb[u4 + d];
        if (unkSet.has(w)) ringExits++;
        else freeExits++;
      }
      if (freeExits + ringExits < 2) continue;
      const minNew = 1 + Math.max(0, 2 - freeExits);
      if (minNew > need) {
        const sets = cellOffSets(P, st, [u]);
        if (sets.length) {
          out.push({
            sets,
            info: { mode: 'tooManyInRing', cell: cl.cell, n: cl.n, need, target: u, minNew },
          });
        }
      }
    }

    // Case 2: already-LOOP neighbor forced to take its edges outside `cl`'s unknown ring
    for (let i = 0; i < cl.nbrs.length; i++) {
      const u = cl.nbrs[i];
      if (cell[u] !== LOOP) continue;
      const u4 = u * 4;
      let deg = 0;
      const eOut = [];
      let eInCnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] === E_OFF) continue;
        if (e[x] === E_ON) { deg++; continue; }
        const w = nb[u4 + d];
        if (unkSet.has(w)) eInCnt++;
        else eOut.push(x);
      }
      const rem = 2 - deg;
      if (rem <= 0 || !eOut.length || eInCnt <= need) continue;
      if (rem === need + eOut.length) {
        const sets = eOut.map((x) => ['e', x, E_ON]);
        out.push({
          sets,
          info: { mode: 'exitRing', cell: cl.cell, n: cl.n, need, target: u, edges: eOut },
        });
      }
    }
  }
  return out;
}

/** Fast contradiction check for `imagine.js`. */
export function linesweeperContradiction(P, st) {
  if (!P.hasLinesweeper) return null;
  if (P.lsImpossible) return { kind: 'linesweeperBad', cell: P.linesweeper[0].cell, n: P.linesweeper[0].n, reason: 'short' };
  const { ed, linesweeper } = P;
  const { cell, e } = st;
  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    let on = 0, unk = 0;
    for (let i = 0; i < cl.nbrs.length; i++) {
      const u = cl.nbrs[i];
      const cv = cell[u];
      if (cv === LOOP) on++;
      else if (cv === UNKNOWN) {
        let avail = 0;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] !== E_OFF) avail++;
        }
        if (avail >= 2) unk++;
      }
    }
    if (on > cl.n) return { kind: 'linesweeperBad', cell: cl.cell, n: cl.n, on, reason: 'over' };
    if (on + unk < cl.n) return { kind: 'linesweeperBad', cell: cl.cell, n: cl.n, max: on + unk, reason: 'short' };
  }
  return null;
}

/** Single-step easy deduction for `imagine.js` lookahead chains. */
export function findEasyLinesweeperStep(P, st, tryEmit) {
  if (!P.hasLinesweeper) return null;
  for (const [id, fn] of [
    ['lsZero', findLsZero],
    ['lsFull', findLsFull],
    ['lsNeedAll', findLsNeedAll],
    ['lsSharedEdge', findLsSharedEdge],
  ]) {
    const fs = fn(P, st);
    if (fs.length) {
      const step = tryEmit(id, fs[0].sets, fs[0].info);
      if (step) return step;
    }
  }
  return null;
}

/**
 * Medium (weight 8): Ring skip-cascade (`lsSkipCascade`).
 * If skipping an unknown neighbor `u` (or crossing out an unknown edge `x` touching the ring)
 * cascades local dead ends (`avail < 2`) inside `cl`'s ring so that more than `slack = on + unk - n`
 * unknown neighbors die (or a required `LOOP` neighbor loses an exit), then `u` must be `LOOP`
 * (or `x` must be `E_ON`).
 */
function findLsSkipCascade(P, st) {
  const out = [];
  const { ed, nb, edgeA, edgeB, linesweeper } = P;
  const { cell, e } = st;

  const evalDead = (cl, unkSet, blockCell, blockEdge) => {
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
          if (cell[v] === LOOP) { killedLoop = true; return { dead, deadUnk: Infinity, killedLoop }; }
          dead.add(v);
          changed = true;
        }
      }
    }
    let deadUnk = 0;
    for (const v of dead) if (unkSet.has(v)) deadUnk++;
    return { dead, deadUnk, killedLoop };
  };

  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    const { on, unk } = clueCounts(cl, cell);
    const need = cl.n - on;
    const slack = unk.length - need;
    if (need <= 0 || slack < 0 || slack > 2 || unk.length < 2) continue;
    const unkSet = new Set(unk);

    // 1. Check skipping each unknown neighbor `u`
    const forcedCells = [];
    const sampleDeadByCell = new Map();
    for (let i = 0; i < unk.length; i++) {
      const u = unk[i];
      const res = evalDead(cl, unkSet, u, -1);
      if (res.deadUnk > slack) {
        forcedCells.push(u);
        sampleDeadByCell.set(u, [...res.dead].filter((v) => v !== u));
      }
    }
    if (forcedCells.length) {
      const first = forcedCells[0];
      out.push({
        sets: forcedCells.map((u) => ['c', u, LOOP]),
        info: {
          mode: 'cell',
          cell: cl.cell,
          n: cl.n,
          slack,
          targets: forcedCells,
          trapped: sampleDeadByCell.get(first) || [],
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
        const res = evalDead(cl, unkSet, -1, x);
        if (res.deadUnk > slack) {
          const trapped = [...res.dead];
          if (res.killedLoop && trapped.length === 0) continue;
          out.push({
            sets: [['e', x, E_ON]],
            info: {
              mode: 'edge',
              cell: cl.cell,
              n: cl.n,
              slack,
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
 * Medium (weight 10): Drawing an unknown edge `x` touching clue `cl`'s ring would force
 * `> need` unknown neighbors of `cl` onto the loop via immediate 2-exit forced exits, so `x` is `E_OFF`.
 */
function findLsEdgeOverfill(P, st) {
  const out = [];
  const { ed, edgeA, edgeB, linesweeper } = P;
  const { cell, e } = st;

  for (let k = 0; k < linesweeper.length; k++) {
    const cl = linesweeper[k];
    const { on, unk } = clueCounts(cl, cell);
    const need = cl.n - on;
    if (need <= 0 || need > 4 || unk.length <= need) continue;
    const unkSet = new Set(unk);
    const seenEdge = new Set();

    for (let i = 0; i < unk.length; i++) {
      const u = unk[i];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
        seenEdge.add(x);
        const a = edgeA[x], b = edgeB[x];
        if (need === 1 && unkSet.has(a) && unkSet.has(b)) continue;

        const onEdges = new Set([x]);
        const addedCells = new Set();
        const q = [];
        const markLoop = (v) => {
          if (cell[v] === UNKNOWN && !addedCells.has(v)) {
            addedCells.add(v);
            q.push(v);
          } else if (cell[v] === LOOP) {
            q.push(v);
          }
        };
        markLoop(a);
        markLoop(b);

        let qi = 0;
        while (qi < q.length && addedCells.size <= need + 1) {
          const v = q[qi++];
          const v4 = v * 4;
          let onCnt = 0;
          const unkEdges = [];
          for (let dd = 0; dd < 4; dd++) {
            const y = ed[v4 + dd];
            if (y < 0 || e[y] === E_OFF) continue;
            if (e[y] === E_ON || onEdges.has(y)) onCnt++;
            else unkEdges.push(y);
          }
          if (onCnt < 2 && onCnt + unkEdges.length === 2) {
            for (let j = 0; j < unkEdges.length; j++) {
              const y = unkEdges[j];
              onEdges.add(y);
              const w = edgeA[y] === v ? edgeB[y] : edgeA[y];
              if (cell[w] === UNKNOWN && !addedCells.has(w)) {
                addedCells.add(w);
                q.push(w);
              }
            }
          }
        }

        const addedInRing = [];
        for (const v of addedCells) if (unkSet.has(v)) addedInRing.push(v);
        if (addedInRing.length > need) {
          out.push({
            sets: [['e', x, E_OFF]],
            info: { cell: cl.cell, n: cl.n, need, edge: x, added: addedInRing },
          });
        }
      }
    }
  }
  return out;
}

/** Single-step medium deduction for `imagine.js` lookahead chains. */
export function findMediumLinesweeperStep(P, st, tryEmit) {
  if (!P.hasLinesweeper) return null;
  for (const [id, fn] of [
    ['lsSkipCascade', findLsSkipCascade],
    ['lsSubsetDiff', findLsSubsetDiff],
    ['lsEdgeOverfill', findLsEdgeOverfill],
    ['lsRingDegree', findLsRingDegree],
    ['lsOverlapBound', findLsOverlapBound],
  ]) {
    const fs = fn(P, st);
    if (fs.length) {
      const step = tryEmit(id, fs[0].sets, fs[0].info);
      if (step) return step;
    }
  }
  return null;
}

export const linesweeperRules = [
  { id: 'lsZero', label: '0-clue clear', tier: 'Beginner', weight: 1, find: findLsZero },
  { id: 'lsFull', label: 'satisfied clue', tier: 'Beginner', weight: 2, find: findLsFull },
  { id: 'lsNeedAll', label: 'forced neighbors', tier: 'Beginner', weight: 2, find: findLsNeedAll },
  { id: 'lsSharedEdge', label: 'no double neighbor', tier: 'Beginner', weight: 4, find: findLsSharedEdge },
  { id: 'lsSkipCascade', label: 'ring trap limit', tier: 'Medium', weight: 8, find: findLsSkipCascade },
  { id: 'lsSubsetDiff', label: 'clue difference', tier: 'Medium', weight: 9, find: findLsSubsetDiff },
  { id: 'lsEdgeOverfill', label: 'forced overfill', tier: 'Medium', weight: 10, find: findLsEdgeOverfill },
  { id: 'lsRingDegree', label: 'ring degree limit', tier: 'Medium', weight: 11, find: findLsRingDegree },
  { id: 'lsOverlapBound', label: 'clue overlap', tier: 'Medium', weight: 12, find: findLsOverlapBound },
];

// ------------------------------------------------------------ explanations

function explainLinesweeper(P, { rule, info, targets }, { cellName, edgeName, joinList, describeMarks, roles, nudgeRoles, ann }) {
  const mk = describeMarks(P, targets);
  const tagClue = (c) => (ann ? ann.cell(c) : cellName(P, c));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

  switch (rule) {
    case 'lsZero': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.targets);
      return {
        nudge: `Look at the 0 at ${cellName(P, info.cell)} — none of its neighbors can be on the loop.`,
        text: `The 0 at ${cellName(P, info.cell)} cannot touch the loop, so ${mk}.`,
      };
    }
    case 'lsFull': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.targets);
      return {
        nudge: `Look at the ${info.n} at ${cellName(P, info.cell)} — count how many neighbors it already has.`,
        text: `The ${info.n} at ${cellName(P, info.cell)} already has ${plural(info.n, 'loop neighbor')}, so ${mk}.`,
      };
    }
    case 'lsNeedAll': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(...info.targets);
      return {
        nudge: `Look at the ${info.n} at ${cellName(P, info.cell)} — count its remaining open neighbors.`,
        text: `The ${info.n} at ${cellName(P, info.cell)} needs ${plural(info.need, 'more loop neighbor')} and only ${info.targets.length} remain, so ${mk}.`,
      };
    }
    case 'lsSharedEdge': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      for (const x of info.edges) roles.focus.push(P.edgeA[x], P.edgeB[x]);
      const eTxt = info.edges.length === 1
        ? `drawing ${edgeName(P, info.edges[0])} would visit both endpoints`
        : 'drawing any of those edges would visit two new neighbors at once';
      return {
        nudge: `Look at the ${info.n} at ${cellName(P, info.cell)} — it can only take 1 more neighbor.`,
        text: `The ${info.n} at ${cellName(P, info.cell)} needs only 1 more loop neighbor; ${eTxt}, so ${mk}.`,
      };
    }
    case 'lsSkipCascade': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      const slackTxt = info.slack === 0
        ? 'cannot skip any remaining neighbor'
        : `can skip at most ${plural(info.slack, 'neighbor')}`;
      if (info.mode === 'cell') {
        roles.focus.push(...info.targets);
        roles.problem.push(...info.trapped);
        const first = cellName(P, info.targets[0]);
        const trapTxt = info.trapped.length
          ? `would also trap ${joinList(info.trapped.map((u) => cellName(P, u)))}`
          : 'would leave too few reachable neighbors';
        return {
          nudge: `Look at the ${info.n} at ${cellName(P, info.cell)} — check what gets trapped if you skip ${first}.`,
          text: `The ${info.n} at ${cellName(P, info.cell)} ${slackTxt}; skipping ${first} ${trapTxt}, so ${mk}.`,
        };
      }
      roles.focus.push(info.a, info.b);
      roles.problem.push(...info.trapped);
      const trapTxt = info.trapped.length
        ? `would trap ${joinList(info.trapped.map((u) => cellName(P, u)))}`
        : 'would leave too few reachable neighbors';
      return {
        nudge: `Look at ${edgeName(P, info.edge)} next to the ${info.n} at ${cellName(P, info.cell)} — check what happens if that edge is crossed out.`,
        text: `The ${info.n} at ${cellName(P, info.cell)} ${slackTxt}; crossing out ${edgeName(P, info.edge)} ${trapTxt}, so ${mk}.`,
      };
    }
    case 'lsEdgeOverfill': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(P.edgeA[info.edge], P.edgeB[info.edge]);
      roles.problem.push(...info.added);
      return {
        nudge: `Look at ${edgeName(P, info.edge)} next to the ${info.n} at ${cellName(P, info.cell)} — follow the forced exits if it were drawn.`,
        text: `Drawing ${edgeName(P, info.edge)} would force ${info.added.length} new loop neighbors (${joinList(info.added.map((u) => cellName(P, u)))}) around the ${info.n} at ${cellName(P, info.cell)}, which only needs ${info.need}, so ${mk}.`,
      };
    }
    case 'lsSubsetDiff': {
      roles.clue.push(info.subCell, info.supCell);
      nudgeRoles.clue.push(info.subCell, info.supCell);
      roles.area.push(...info.shared);
      roles.focus.push(...info.diff);
      const tSub = tagClue(info.subCell);
      const tSup = tagClue(info.supCell);
      const tail = info.mode === 'off'
        ? `which already satisfies ${tSup}'s remaining ${info.needSup}, so ${mk}.`
        : `leaving ${tSup} needing all ${info.diff.length} extra neighbor${info.diff.length === 1 ? '' : 's'}, so ${mk}.`;
      return {
        nudge: `Compare the ${info.subN} at ${tSub} and the ${info.supN} at ${tSup} — one ring's open dots lie inside the other's.`,
        text: `Every open neighbor of ${tSub} (needing ${info.needSub}) also surrounds ${tSup} (needing ${info.needSup}), ${tail}`,
      };
    }
    case 'lsOverlapBound': {
      roles.clue.push(info.loCell, info.hiCell);
      nudgeRoles.clue.push(info.loCell, info.hiCell);
      roles.area.push(...info.shared);
      roles.focus.push(...info.onlyHi, ...info.onlyLo);
      const tLo = tagClue(info.loCell);
      const tHi = tagClue(info.hiCell);
      return {
        nudge: `Compare the ${info.loN} at ${tLo} and the ${info.hiN} at ${tHi} across their shared neighbors.`,
        text: `${tHi} needs ${info.needHi} more loop dots while ${tLo} allows at most ${info.needLo} in their shared ring, forcing all ${info.onlyHi.length} outside dot${info.onlyHi.length === 1 ? '' : 's'} of ${tHi} on-loop and all ${info.onlyLo.length} outside dot${info.onlyLo.length === 1 ? '' : 's'} of ${tLo} off-loop — ${mk}.`,
      };
    }
    case 'lsRingDegree': {
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      roles.focus.push(info.target);
      nudgeRoles.focus.push(info.target);
      if (info.mode === 'tooManyInRing') {
        return {
          nudge: `Look at ${cellName(P, info.target)} next to the ${info.n} at ${cellName(P, info.cell)} — trace both ways out if the loop enters it.`,
          text: `Visiting ${cellName(P, info.target)} would force at least ${info.minNew} new loop neighbors around the ${info.n} at ${cellName(P, info.cell)} (which only needs ${info.need}), so ${mk}.`,
        };
      }
      const eNames = joinList(info.edges.map((x) => edgeName(P, x)));
      return {
        nudge: `Look at ${cellName(P, info.target)} next to the ${info.n} at ${cellName(P, info.cell)} — check how many exits stay inside the clue's ring.`,
        text: `The ${info.n} at ${cellName(P, info.cell)} only needs ${info.need} more neighbor${info.need === 1 ? '' : 's'}, so ${cellName(P, info.target)} must exit the ring via ${eNames}.`,
      };
    }
    default:
      return null;
  }
}

function describeLinesweeperChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info } = s;
  switch (rule) {
    case 'lsZero':
      return `the 0 at ${cellName(P, info.cell)} blocks its neighbors`;
    case 'lsFull':
      return `the ${info.n} at ${cellName(P, info.cell)} is full and blocks its remaining neighbors`;
    case 'lsNeedAll':
      return `the ${info.n} at ${cellName(P, info.cell)} forces ${joinList(info.targets.map((u) => cellName(P, u)))} on-loop`;
    case 'lsSharedEdge':
      return `the ${info.n} at ${cellName(P, info.cell)} forbids ${joinList(info.edges.map((x) => edgeName(P, x)))}`;
    case 'lsSkipCascade':
      return info.mode === 'cell'
        ? `the ${info.n} at ${cellName(P, info.cell)} forces ${joinList(info.targets.map((u) => cellName(P, u)))} on-loop to avoid trapping too many neighbors`
        : `the ${info.n} at ${cellName(P, info.cell)} requires ${edgeName(P, info.edge)} to avoid trapping too many neighbors`;
    case 'lsEdgeOverfill':
      return `drawing ${edgeName(P, info.edge)} would overfill the ${info.n} at ${cellName(P, info.cell)}`;
    case 'lsSubsetDiff':
      return `comparing ${cellName(P, info.subCell)} and ${cellName(P, info.supCell)} forces ${joinList(info.diff.map((u) => cellName(P, u)))} ${info.mode === 'off' ? 'off-loop' : 'on-loop'}`;
    case 'lsOverlapBound':
      return `comparing ${cellName(P, info.loCell)} and ${cellName(P, info.hiCell)} settles their outside neighbors`;
    case 'lsRingDegree':
      return info.mode === 'tooManyInRing'
        ? `${cellName(P, info.target)} cannot be visited without overfilling the ${info.n} at ${cellName(P, info.cell)}`
        : `${cellName(P, info.target)} must exit the ${info.n} at ${cellName(P, info.cell)} via ${joinList(info.edges.map((x) => edgeName(P, x)))}`;
    default:
      return null;
  }
}

function describeLinesweeperCloseTarget(P, info, { cellName }) {
  if (info.linesweeperIdx === undefined || info.linesweeperIdx < 0) return null;
  const cl = P.linesweeper[info.linesweeperIdx];
  return `the ${cl.n} at ${cellName(P, cl.cell)} would not have ${cl.n} loop neighbor${cl.n === 1 ? '' : 's'}`;
}

function describeLinesweeperBroke(P, broke, { cellName }) {
  if (broke.kind !== 'linesweeperBad') return null;
  const name = cellName(P, broke.cell);
  if (broke.reason === 'over') {
    return { text: `the ${broke.n} at ${name} already has ${broke.on} loop neighbors`, cells: [broke.cell] };
  }
  return { text: `the ${broke.n} at ${name} can reach at most ${broke.max} loop neighbor${broke.max === 1 ? '' : 's'}`, cells: [broke.cell] };
}

// ------------------------------------------------------------ rendering (board, print, docs)

function renderLinesweeperBoard(P, { S, vx, vy, states, show }) {
  let out = '';
  const sz = S * 0.78;
  const half = sz / 2;
  const rx = S * 0.14;
  const fs = S * 0.44;
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    const cx = vx(cl.c), cy = vy(cl.r);
    const st = states[k] || '';
    const isBad = st === 'bad' && show.has(`ls${k}`);
    const cls = isBad ? ' bad' : st === 'done' ? ' done' : '';
    if (isBad) {
      out += `<rect class="linesweeper-bad-halo" x="${cx - half}" y="${cy - half}" width="${sz}" height="${sz}" rx="${rx}"/>`;
    }
    out += `<rect class="linesweeper-tile${cls}" x="${cx - half}" y="${cy - half}" width="${sz}" height="${sz}" rx="${rx}"/>`;
    out += `<text class="linesweeper-text${cls}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
  }
  return out;
}

function renderLinesweeperBoardHint(P, { S, ix, iy, roles }) {
  if (!P.hasLinesweeper) return '';
  let out = '';
  const sz = S * 0.84;
  const half = sz / 2;
  const rx = S * 0.16;
  const drawRing = (cell, cls) => {
    if (P.lsAtCell[cell] < 0) return;
    out += `<rect class="${cls}" x="${ix(cell) - half}" y="${iy(cell) - half}" width="${sz}" height="${sz}" rx="${rx}"/>`;
  };
  for (const i of roles.clue || []) drawRing(i, 'hint-castle-clue');
  for (const i of roles.focus || []) drawRing(i, 'hint-castle-focus');
  for (const i of roles.problem || []) drawRing(i, 'hint-castle-problem');
  return out;
}

function renderLinesweeperPrint(P, { INK }) {
  let out = '';
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    out += `<rect x="${(cl.c - 0.39).toFixed(2)}" y="${(cl.r - 0.39).toFixed(2)}" width="0.78" height="0.78" rx="0.14" fill="#fff" stroke="${INK}" stroke-width="0.06"/>`;
    out += `<text x="${cl.c}" y="${cl.r}" font-size="0.46" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="${INK}" font-family="system-ui,-apple-system,sans-serif">${cl.n}</text>`;
  }
  return out;
}

function renderLinesweeperDoc(P, { S, vx, vy, ix, iy, roles }) {
  let out = '';
  const sz = S * 0.78;
  const half = sz / 2;
  const rx = S * 0.14;
  const fs = (S * 0.44).toFixed(1);
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    const cx = vx(cl.c), cy = vy(cl.r);
    out += `<rect x="${(cx - half).toFixed(1)}" y="${(cy - half).toFixed(1)}" width="${sz.toFixed(1)}" height="${sz.toFixed(1)}" rx="${rx.toFixed(1)}" fill="#eef2f7" stroke="#475569" stroke-width="2"/>`;
    out += `<text x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" font-size="${fs}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#1e293b" font-family="system-ui,-apple-system,sans-serif">${cl.n}</text>`;
  }
  if (roles) {
    const fHalf = half + 2, fSz = fHalf * 2;
    const emitFrame = (list, strokeCol, dash = '') => {
      for (const i of list || []) {
        if (P.lsAtCell[i] < 0) continue;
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

function serializeLinesweeper(p, parts) {
  if (!p.linesweeper || !p.linesweeper.length) return;
  for (const cl of p.linesweeper) parts.push(`${cl.r}:${cl.c}:LS${cl.n}`);
}

function parseLinesweeperToken(r, c, tag, acc) {
  if (!tag.startsWith('LS')) return false;
  const rest = tag.slice(2);
  if (!/^[0-8]$/.test(rest)) throw new Error(`bad Linesweeper token "${r}:${c}:${tag}"`);
  acc.linesweeper.push({ r, c, n: +rest });
  return true;
}

function rotateLinesweeperCW(P) {
  if (!P.linesweeper || !P.linesweeper.length) return [];
  const R = P.rows;
  return P.linesweeper.map((cl) => ({ r: cl.c, c: R - 1 - cl.r, n: cl.n }));
}

function symmetryLinesweeper(p, swap, flipR, flipC) {
  if (!p.linesweeper || !p.linesweeper.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows, C = swap ? rows : cols;
  return '|LS:' + p.linesweeper.map((cl) => {
    let r = cl.r, c = cl.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${cl.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(',');
}

function preservesLinesweeperSymmetry(P, def, cellMap) {
  for (let k = 0; k < P.linesweeper.length; k++) {
    const cl = P.linesweeper[k];
    const j = P.lsAtCell[cellMap[cl.cell]];
    if (j < 0 || P.linesweeper[j].n !== cl.n) return false;
  }
  return true;
}

export const linesweeperVariant = {
  id: 'linesweeper',
  name: 'Linesweeper',
  field: 'linesweeper',
  ruleFlag: 'linesweeperOnly',
  closeInfoKey: 'linesweeperIdx',
  supportsCellNotes: true,
  active: (P) => Boolean(P && P.hasLinesweeper),
  compile: compileLinesweeper,
  serialize: serializeLinesweeper,
  parseToken: parseLinesweeperToken,
  symmetry: symmetryLinesweeper,
  rotateCW: rotateLinesweeperCW,
  isSatisfied: linesweeperSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedLinesweeperOnClose,
  clueStates: linesweeperStates,
  autoX: autoXLinesweeper,
  autoXIterative: false,
  rules: linesweeperRules,
  explain: explainLinesweeper,
  describeChainStep: describeLinesweeperChainStep,
  describeCloseTarget: describeLinesweeperCloseTarget,
  describeBroke: describeLinesweeperBroke,
  preservesSymmetry: preservesLinesweeperSymmetry,
  auditPreVoid(raw, seenV) {
    const cells = new Set();
    for (const cl of raw.linesweeper || []) {
      if (!Number.isInteger(cl.r) || !Number.isInteger(cl.c) || cl.r < 0 || cl.c < 0 || cl.r >= raw.rows || cl.c >= raw.cols) {
        return { err: 'linesweeper clue outside the board', cells };
      }
      const idx = cl.r * raw.cols + cl.c;
      if (seenV.has(idx) || cells.has(idx)) return { err: 'linesweeper clue overlaps void or duplicate tile', cells };
      cells.add(idx);
    }
    return { err: null, cells };
  },
  docSection: {
    id: 'variant-linesweeper',
    title: 'Linesweeper',
    icon: '🧭',
    summaryMd: 'Draw one single closed loop avoiding all **numbered tiles**. Each number (`0–8`) tells how many of its up to **8 surrounding neighbors** (orthogonally and diagonally adjacent open dots) are visited by the loop. Tap empty dots to mark them **on-loop** (ring) or **off-loop** (`×`) while solving.',
    summaryHtml: 'Draw one single closed loop avoiding all <b>numbered tiles</b>. Each number (<code>0–8</code>) tells how many of its up to <b>8 surrounding neighbors</b> (orthogonally and diagonally adjacent open dots) are visited by the loop. Tap empty dots to mark them <b>on-loop</b> (ring) or <b>off-loop</b> (<code>×</code>) while solving.',
  },
  badKeyPrefix: 'ls',
  renderLayer: 'overlay',
  renderBoard: renderLinesweeperBoard,
  renderBoardHint: renderLinesweeperBoardHint,
  renderPrint: renderLinesweeperPrint,
  renderDoc: renderLinesweeperDoc,
  auditLabel: 'Linesweeper clues',
  auditSeed: 86421,
  stateKey: 'linesweeperState',
  helpCardId: 'help-card-linesweeper',
  helpClause: 'visiting the indicated number of surrounding dots around each Linesweeper tile',
  guideAnchor: '#variant-linesweeper',
  hasVertexClueAt: (P, i) => Boolean(P.hasLinesweeper && P.lsAtCell[i] >= 0),
  suppressFocusRing: (P, i) => Boolean(P.hasLinesweeper && P.lsAtCell[i] >= 0),
  hintClueLabel: 'the Linesweeper clues',
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasLinesweeper && (rule.startsWith('ls') || (roles && roles.clue && roles.clue.some((i) => P.lsAtCell[i] >= 0))),
  ),
};
