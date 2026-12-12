// Shingoki ("Go Straight / Turn") puzzle generator (pure Node-side solution-first generator).
import { compile, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const SHINGOKI_STYLES = new Set(['shingoki']);

/**
 * Compute every valid Shingoki clue `{ r, c, t, n }` for loop `edges` on `rows x cols`.
 *   - Straight vertex: `{ r, c, t: 'W', n: l1 + l2 }`.
 *   - Turn vertex: `{ r, c, t: 'B', n: l1 + l2 }`.
 */
export function allowedShingoki(rows, cols, edges) {
  const edgeOf = (r, c, d) => {
    if (d === 0) return r > 0 ? 2 * ((r - 1) * cols + c) + 1 : -1;
    if (d === 1) return c < cols - 1 ? 2 * (r * cols + c) : -1;
    if (d === 2) return r < rows - 1 ? 2 * (r * cols + c) + 1 : -1;
    return c > 0 ? 2 * (r * cols + (c - 1)) : -1;
  };
  const DR = [-1, 0, 1, 0], DC = [0, 1, 0, -1];
  const armLen = (r, c, d) => {
    let len = 0, rr = r, cc = c;
    while (true) {
      const x = edgeOf(rr, cc, d);
      if (x < 0 || edges[x] !== E_ON) break;
      len++;
      rr += DR[d];
      cc += DC[d];
    }
    return len;
  };

  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let d1 = -1, d2 = -1, cnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = edgeOf(r, c, d);
        if (x >= 0 && edges[x] === E_ON) {
          if (cnt === 0) d1 = d;
          else if (cnt === 1) d2 = d;
          cnt++;
        }
      }
      if (cnt !== 2) continue;
      const l1 = armLen(r, c, d1);
      const l2 = armLen(r, c, d2);
      const t = (d1 ^ 2) === d2 ? 'W' : 'B';
      out.push({ r, c, t, n: l1 + l2 });
    }
  }
  return out;
}

/** Generate one verified, human-rated pure Shingoki puzzle. */
export function generateShingokiPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minClues = N >= 64 ? 5 : 4;
  const minEachColor = N >= 64 ? 3 : 2;
  const minDistinctN = N >= 64 ? 3 : 2;

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileS = (shingoki) => compile({ name, rows, cols, clues: [], shingoki });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loop = randomLoop(rows, cols, rand, {
      targetFill: 0.36 + 0.20 * rand(),
      steps: Math.max(180, fr * fc * 26),
    });
    if (!loop || loop.loopCells < Math.max(12, Math.floor(N * 0.36)) || loop.emptyBorders > 0) continue;

    const shInit = allowedShingoki(rows, cols, loop.edges);
    if (shInit.length < minClues) continue;
    if (new Set(shInit.map((s) => s.n)).size < minDistinctN) continue;

    // Pruning bias: protect white circles (naturally smaller n and weaker constraints)
    // alongside larger black numbers so puzzles keep a balanced white/black mix.
    const pruneBiasOf = (s) => {
      if (s.t === 'W') {
        if (s.n >= 4) return -0.80;
        if (s.n === 3) return -0.60;
        return -0.40;
      }
      if (s.n >= 6) return -0.40;
      if (s.n >= 4) return -0.20;
      if (s.n === 3) return 0.0;
      return 0.25;
    };
    const orderForPrune = (list) => list
      .map((item) => ({ item, key: rand() * 0.50 + pruneBiasOf(item) }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);

    const ordered = orderForPrune(shInit);
    const p0 = checkFullPoolSolvable(compileS(sortCell(ordered)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap,
    });
    if (!p0.ok) continue;

    const active = new Uint8Array(ordered.length).fill(1);
    let activeCount = ordered.length;
    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) cur.push(ordered[i]);
      return compileS(sortCell(cur));
    };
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
        .map((idx) => ({ idx, key: rand() * 0.50 + pruneBiasOf(ordered[idx]) }))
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
    const fin = [];
    let wCount = 0, bCount = 0;
    for (let i = 0; i < ordered.length; i++) {
      if (active[i]) {
        if (ordered[i].t === 'W') wCount++;
        else bCount++;
        fin.push(ordered[i]);
      }
    }
    if (fin.length < minClues || wCount < minEachColor || bCount < minEachColor) continue;
    if (new Set(fin.map((s) => s.n)).size < minDistinctN) continue;

    const P = compileS(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
