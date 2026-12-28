// Water Walk puzzle generator (pure Node-side solution-first generator).
import { compile, E_ON, DR, DC } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const WATERWALK_STYLES = new Set(['waterwalk']);

/** Trace a closed loop in `edges` on `rows x cols` into an ordered vertex array `seq[0..L-1]`. */
function traceLoopVertices(rows, cols, edges) {
  const N = rows * cols;
  const edgeOf = (r, c, d) => {
    if (d === 0) return r > 0 ? 2 * ((r - 1) * cols + c) + 1 : -1;
    if (d === 1) return c < cols - 1 ? 2 * (r * cols + c) : -1;
    if (d === 2) return r < rows - 1 ? 2 * (r * cols + c) + 1 : -1;
    return c > 0 ? 2 * (r * cols + (c - 1)) : -1;
  };
  let start = -1;
  for (let i = 0; i < N && start < 0; i++) {
    const r = (i / cols) | 0, c = i % cols;
    for (let d = 0; d < 4; d++) {
      const x = edgeOf(r, c, d);
      if (x >= 0 && edges[x] === E_ON) { start = i; break; }
    }
  }
  if (start < 0) return null;

  const seq = [start];
  let prev = -1, cur = start;
  while (seq.length <= N) {
    const r = (cur / cols) | 0, c = cur % cols;
    let nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = edgeOf(r, c, d);
      if (x < 0 || edges[x] !== E_ON) continue;
      const v = (r + DR[d]) * cols + (c + DC[d]);
      if (v !== prev) { nxt = v; break; }
    }
    if (nxt < 0) return null;
    if (nxt === start) return seq;
    seq.push(nxt);
    prev = cur;
    cur = nxt;
  }
  return null;
}

/**
 * Sample a natural Water terrain layout consistent with `seq` (max 2 consecutive water on the loop,
 * at least 2 water crossings so puzzles always use water meaningfully, plus clustered off-loop ponds)
 * and return `{ waterCells, landClues }` where `landClues` lists every on-loop land vertex with its exact section length.
 */
function sampleWaterwalkLayout(rows, cols, seq, rand) {
  const N = rows * cols;
  const L = seq.length;
  if (L < 10) return null;

  const isWater = new Uint8Array(N);
  const onLoop = new Uint8Array(N);
  for (let k = 0; k < L; k++) onLoop[seq[k]] = 1;

  // Partition loop `seq` (starting at a random offset) into alternating land (1..6) and water (1..2) stretches
  const offset = (rand() * L) | 0;
  let pos = 0;
  const waterMarks = new Uint8Array(L);
  let waterRuns = 0;
  while (pos < L) {
    const rem = L - pos;
    if (rem <= 3) {
      // Finish remaining cells as land (avoid wrapping a 3rd water cell onto offset 0 which starts with water)
      break;
    }
    // Water run of length 1 or 2
    const wLen = (rem >= 5 && rand() < 0.45) ? 2 : 1;
    for (let j = 0; j < wLen; j++) waterMarks[(offset + pos + j) % L] = 1;
    waterRuns++;
    pos += wLen;

    // Land stretch of length 1..6 (weighted toward 2..5)
    const rPick = rand();
    const lLen = rPick < 0.14 ? 1 : rPick < 0.40 ? 2 : rPick < 0.68 ? 3 : rPick < 0.86 ? 4 : rPick < 0.96 ? 5 : 6;
    if (pos + lLen >= L - 1) {
      // Absorb remainder cleanly onto this final land stretch
      pos = L;
    } else {
      pos += lLen;
    }
  }
  if (waterRuns < 2) return null;

  for (let k = 0; k < L; k++) {
    if (waterMarks[k]) isWater[seq[k]] = 1;
  }

  // Add off-loop water tiles to form natural ponds/streams (target total water 24%..40% of grid)
  const targetWater = Math.max(waterRuns + 2, Math.floor(N * (0.24 + 0.16 * rand())));
  let waterTotal = 0;
  for (let i = 0; i < N; i++) if (isWater[i]) waterTotal++;

  const offLoop = [];
  for (let i = 0; i < N; i++) if (!onLoop[i]) offLoop.push(i);
  // Shuffle off-loop candidates
  for (let i = offLoop.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    const tmp = offLoop[i]; offLoop[i] = offLoop[j]; offLoop[j] = tmp;
  }

  // Prefer growing ponds adjacent to existing water, plus occasional isolated off-loop water
  for (let pass = 0; pass < 3 && waterTotal < targetWater; pass++) {
    for (let idx = 0; idx < offLoop.length && waterTotal < targetWater; idx++) {
      const u = offLoop[idx];
      if (isWater[u]) continue;
      const r = (u / cols) | 0, c = u % cols;
      let adjW = 0;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && isWater[nr * cols + nc]) adjW++;
      }
      const prob = pass === 0 ? (adjW >= 1 && adjW <= 2 ? 0.65 : 0)
        : pass === 1 ? (adjW >= 1 ? 0.50 : 0.18)
        : 0.40;
      if (rand() < prob) {
        isWater[u] = 1;
        waterTotal++;
      }
    }
  }

  // Compute exact land-section length for every on-loop land vertex
  let startIdx = -1;
  for (let k = 0; k < L; k++) {
    if (!isWater[seq[k]] && isWater[seq[(k - 1 + L) % L]]) { startIdx = k; break; }
  }
  if (startIdx < 0) return null;

  const landClues = [];
  let secId = 0;
  let k = 0;
  while (k < L) {
    const v = seq[(startIdx + k) % L];
    if (isWater[v]) { k++; continue; }
    const secCells = [];
    while (k < L && !isWater[seq[(startIdx + k) % L]]) {
      secCells.push(seq[(startIdx + k) % L]);
      k++;
    }
    const len = secCells.length;
    if (len > 9) return null; // keep numbers compact and human-readable
    for (let i = 0; i < secCells.length; i++) {
      const cell = secCells[i];
      landClues.push({ r: (cell / cols) | 0, c: cell % cols, n: len, secId });
    }
    secId++;
  }

  const waterCells = [];
  for (let i = 0; i < N; i++) {
    if (isWater[i]) waterCells.push({ r: (i / cols) | 0, c: i % cols, n: 0 });
  }
  return { waterCells, landClues, numSections: secId };
}

/** Generate one verified, human-rated pure Water Walk puzzle. */
export function generateWaterwalkPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N <= 64 ? 14000 : 26000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minClues = N >= 64 ? 6 : 4;
  const minDistinctN = N >= 64 ? 3 : 2;

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileW = (waterwalk) => compile({ name, rows, cols, clues: [], waterwalk });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loop = randomLoop(rows, cols, rand, {
      targetFill: 0.42 + 0.18 * rand(),
      steps: Math.max(180, fr * fc * 26),
    });
    if (!loop || loop.loopCells < Math.max(12, Math.floor(N * 0.40)) || loop.emptyBorders > 0) continue;

    const seq = traceLoopVertices(rows, cols, loop.edges);
    if (!seq) continue;

    const layout = sampleWaterwalkLayout(rows, cols, seq, rand);
    if (!layout || layout.landClues.length < minClues || layout.waterCells.length < 3) continue;
    if (new Set(layout.landClues.map((g) => g.n)).size < minDistinctN) continue;

    const { waterCells, landClues } = layout;

    // Gentle pruning bias: prefer stripping duplicate clues in the same land section first, keep varied numbers
    const secCounts = new Map();
    for (const c of landClues) secCounts.set(c.secId, (secCounts.get(c.secId) || 0) + 1);
    const pruneBiasOf = (c) => (secCounts.get(c.secId) > 1 ? 0.35 : 0) + (c.n === 1 ? 0.15 : c.n >= 4 ? -0.25 : 0);
    const ordered = landClues
      .map((item) => ({ item, key: rand() * 0.55 + pruneBiasOf(item) }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);

    const buildList = (activeArr) => {
      const cur = waterCells.slice();
      for (let i = 0; i < ordered.length; i++) {
        if (activeArr[i]) cur.push({ r: ordered[i].r, c: ordered[i].c, n: ordered[i].n });
      }
      return sortCell(cur);
    };

    const allOn = new Uint8Array(ordered.length).fill(1);
    const p0 = checkFullPoolSolvable(compileW(buildList(allOn)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const active = allOn;
    let activeCount = ordered.length;
    const compileCurrent = () => compileW(buildList(active));
    const canDropIdx = () => activeCount > minClues;
    const applyDropIdx = (idx) => {
      active[idx] = 0;
      activeCount--;
      return () => { active[idx] = 1; activeCount++; };
    };
    const buildActiveIdxs = (reOrder) => {
      const rem = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) rem.push(i);
      if (!reOrder) { rem.reverse(); return rem; }
      return rem
        .map((idx) => ({ idx, key: rand() * 0.55 + pruneBiasOf(ordered[idx]) }))
        .sort((a, b) => b.key - a.key)
        .map((x) => x.idx);
    };

    if (p0.baseTight) {
      pruneRulePass(buildActiveIdxs(false), {
        deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'propagate',
      });
    }
    pruneRulePass(buildActiveIdxs(true), {
      deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: () => buildActiveIdxs(true),
      deadline,
      canAct: canDropIdx,
      applyAct: applyDropIdx,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(2, Math.min(8, Math.ceil(rem.length * 0.45)))),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
    });

    if (Date.now() >= deadline) break;
    const finNums = [];
    for (let i = 0; i < ordered.length; i++) if (active[i]) finNums.push(ordered[i]);
    if (finNums.length < minClues) continue;
    if (new Set(finNums.map((g) => g.n)).size < minDistinctN) continue;

    const P = compileCurrent();
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    // Guarantee the unique solution meaningfully visits water (never ship water-free puzzles)
    let visitedWater = 0;
    for (let i = 0; i < P.wwWaters.length; i++) {
      const u = P.wwWaters[i].cell;
      const u4 = u * 4;
      if ((P.ed[u4] >= 0 && sol.e[P.ed[u4]] === E_ON)
        || (P.ed[u4 + 1] >= 0 && sol.e[P.ed[u4 + 1]] === E_ON)
        || (P.ed[u4 + 2] >= 0 && sol.e[P.ed[u4 + 2]] === E_ON)
        || (P.ed[u4 + 3] >= 0 && sol.e[P.ed[u4 + 3]] === E_ON)) visitedWater++;
    }
    if (visitedWater < 2) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
