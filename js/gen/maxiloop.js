// Maxi Loop puzzle generator (pure Node-side solution-first generator).
// Full-board Simple Loop + organic polyomino regions (swastika-free) with corner max-visit-length numbers.
import { compile, solve } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';
import { randomOrganicRegions, buildMaxiloopClues } from './regions.js';

export const MAXILOOP_STYLES = new Set(['maxiloop']);

/** Generate one verified, human-rated Maxi Loop puzzle (`fullBoard: true` + `regions` + `maxiloop`). */
export function generateMaxiloopPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  if ((N & 1) !== 0) return null; // fullBoard requires even number of cells
  const pruneNodeCap = N <= 48 ? 10000 : N <= 64 ? 15000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const emptyFull = compile({ name: 'ef_mx', rows, cols, clues: [], fullBoard: true });

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const sample = solve(emptyFull, { limit: 1, maxNodes: 4000, rng: rand });
    if (sample.count === 0) continue;
    const edges = sample.solutions[0].e;

    // Region sizes: slightly tighter for Beginner so clean Beginner puzzles yield rapidly; richer 3.8..5.8 for Medium+
    const avgSz = beginnerOnly ? (2.6 + rand() * 1.1) : (3.6 + rand() * 1.9);
    const numRegions = Math.max(4, Math.round(N / avgSz));
    const regions = randomOrganicRegions(rows, cols, rand, { numRegions, minSize: 2 });
    if (!regions) continue;

    // Skip overly huge regions (> 10 cells) to keep path-attainment checks crisp and readable
    const regSizes = new Map();
    for (const rid of regions) regSizes.set(rid, (regSizes.get(rid) || 0) + 1);
    let tooBig = false;
    for (const sz of regSizes.values()) if (sz > 10) { tooBig = true; break; }
    if (tooBig) continue;

    const allMaxi = buildMaxiloopClues(emptyFull, regions, edges);
    const minClues = Math.max(3, Math.floor(allMaxi.length * 0.45));
    const compileM = (maxiloop) => compile({ name, rows, cols, clues: [], fullBoard: true, regions, maxiloop });

    const p0 = checkFullPoolSolvable(compileM(sortCell(allMaxi)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap,
    });
    if (!p0.ok) continue;

    // Slightly prefer keeping interesting split regions (1 < n < |R|) over trivial n=1 or n=|R|
    const ordered = allMaxi
      .map((item) => {
        const sz = regSizes.get(regions[item.r * cols + item.c]) || 1;
        const isSplit = item.n > 1 && item.n < sz;
        return { item, key: rand() + (isSplit ? -0.3 : 0.2) };
      })
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);

    const active = new Uint8Array(ordered.length).fill(1);
    let activeCount = ordered.length;

    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) cur.push(ordered[i]);
      return compileM(sortCell(cur));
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
      return shuffle(rem, rand);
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
    const distinctN = new Set();
    let hasSplit = false;
    for (let i = 0; i < ordered.length; i++) {
      if (!active[i]) continue;
      const it = ordered[i];
      fin.push(it);
      distinctN.add(it.n);
      const sz = regSizes.get(regions[it.r * cols + it.c]) || 1;
      if (it.n > 1 && it.n < sz) hasSplit = true;
    }
    if (fin.length < minClues || distinctN.size < 2 || (!beginnerOnly && !hasSplit)) continue;

    const P = compileM(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
