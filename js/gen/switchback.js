// Switchback puzzle generator (pure Node/worker solution-first generator).
// Produces verified, human-rated Switchback puzzles with diagonal Hairpin ('U') and Chicane ('S') badges.
import { compile, solve, E_ON } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys, tightLoop, shuffle,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const SWITCHBACK_STYLES = new Set(['switchback', 'switchback-skew']);

/**
 * Compute every valid Switchback clue `{ r, c, t: 'U' | 'S' }` on all strictly straight vertices
 * of closed loop `edges` on `rows x cols`.
 */
export function allowedSwitchback(rows, cols, edges, grid = null) {
  const empty = grid || compile({ name: 'tmp', rows, cols, clues: [] });
  const { ed } = empty;
  const out = [];

  // Horizontal maximal straight segments
  for (let r = 0; r < rows; r++) {
    let c = 0;
    while (c < cols - 1) {
      const x = ed[(r * cols + c) * 4 + 1];
      if (x < 0 || edges[x] !== E_ON) { c++; continue; }
      const start = c;
      while (c < cols - 1) {
        const y = ed[(r * cols + c) * 4 + 1];
        if (y < 0 || edges[y] !== E_ON) break;
        c++;
      }
      const end = c;
      if (end - start >= 2) {
        const e1U = ed[(r * cols + start) * 4 + 0];
        const e2U = ed[(r * cols + end) * 4 + 0];
        const dir1 = (e1U >= 0 && edges[e1U] === E_ON) ? -1 : 1;
        const dir2 = (e2U >= 0 && edges[e2U] === E_ON) ? -1 : 1;
        const t = dir1 === dir2 ? 'U' : 'S';
        for (let m = start + 1; m < end; m++) out.push({ r, c: m, t });
      }
    }
  }

  // Vertical maximal straight segments
  for (let c = 0; c < cols; c++) {
    let r = 0;
    while (r < rows - 1) {
      const x = ed[(r * cols + c) * 4 + 2];
      if (x < 0 || edges[x] !== E_ON) { r++; continue; }
      const start = r;
      while (r < rows - 1) {
        const y = ed[(r * cols + c) * 4 + 2];
        if (y < 0 || edges[y] !== E_ON) break;
        r++;
      }
      const end = r;
      if (end - start >= 2) {
        const e1L = ed[(start * cols + c) * 4 + 3];
        const e2L = ed[(end * cols + c) * 4 + 3];
        const dir1 = (e1L >= 0 && edges[e1L] === E_ON) ? -1 : 1;
        const dir2 = (e2L >= 0 && edges[e2L] === E_ON) ? -1 : 1;
        const t = dir1 === dir2 ? 'U' : 'S';
        for (let m = start + 1; m < end; m++) out.push({ r: m, c, t });
      }
    }
  }

  out.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
  return out;
}

const SB_PARITY_RULES = [
  'sbAdjOpposite', 'sbOppositeBlocker', 'sbOppositeRuns', 'sbFarEndTurn',
  'sbFarEndNext', 'sbOneSidedAxis', 'sbEndCaps', 'sbFarEndStop', 'sbForcedEndSide',
  'sbForcedAxis', 'sbWallToWall', 'sbUHairpin', 'sbShadedAxis', 'sbCapStop',
];

function hasParityFires(rated) {
  const counts = rated.counts || {};
  for (let i = 0; i < SB_PARITY_RULES.length; i++) {
    if ((counts[SB_PARITY_RULES[i]] || 0) > 0) return true;
  }
  return false;
}

/**
 * Post-rollback greedy polish for Medium and Hard Switchback puzzles:
 * `pruneExactWithRollback` rolls back a suffix when a single removal overshoots the target tier
 * (or stops early on Medium via `mediumPolicy: 'skipGe1'`), restoring clues that are individually
 * safe to drop while staying in `tier`. Tries remaining candidates up to `maxDrops` removals while
 * preserving exact uniqueness and `rated.tier === tier`.
 */
function polishSwitchbackTier({
  candidates, canAct, applyAct, compileCurrent, pruneNodeCap, deadline, initRated,
  tier, maxDrops = Infinity,
}) {
  let bestRated = initRated;
  let drops = 0;
  for (const a of candidates) {
    if (drops >= maxDrops || Date.now() >= deadline) break;
    if (!canAct(a)) continue;
    const undo = applyAct(a);
    const P = compileCurrent();
    if (tier === 'Medium') {
      if (!solvedByRules(P, MEDIUM_UPTO).solved) { undo(); continue; }
    } else {
      const exact = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (exact.exceeded || exact.count !== 1) { undo(); continue; }
    }
    const nextRated = rate(P);
    if (nextRated.solved && nextRated.tier === tier) {
      bestRated = nextRated;
      drops++;
    } else {
      undo();
    }
  }
  return bestRated;
}

/**
 * Generate one verified, human-rated skewed Switchback puzzle (`style: 'switchback-skew'`).
 * Produces boards with `>= 2.5x` symbol skew (50/50 U-heavy vs Z-heavy) while keeping at least
 * `minMinority` clues of the minority type (`2` on 8x8+, `1` on smaller grids).
 */
function generateSkewedSwitchbackPuzzle({
  rows, cols, rand, deadline, maxAttempts,
  maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 100 ? 18000 : 12000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Expert' || targetTier === 'Hard';
  const minClues = N >= 64 ? 6 : 4;
  const minMinority = N >= 64 ? 2 : 1;
  const minRatio = 2.5;
  const minInitMaj = N >= 64 ? 10 : 5;
  const maxClues = beginnerOnly ? Math.floor(N * 0.38) : mediumOnly ? Math.floor(N * 0.36) : Math.floor(N * 0.32);

  // Commit to U-heavy or Z-heavy per call so the output pool stays ~50/50 balanced
  // even though U-heavy attempts succeed slightly faster (border clues are always U).
  const majType = rand() < 0.5 ? 'U' : 'S';
  const minType = majType === 'U' ? 'S' : 'U';

  const emptyGrid = compile({ name: 'tmp', rows, cols, clues: [] });
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileSB = (switchback) => compile({ name, rows, cols, clues: [], switchback });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loopOpts = {
      targetFill: 0.40 + 0.28 * rand(),
      steps: Math.max(200, fr * fc * 28),
    };
    const tightProb = N >= 100 ? 1.0 : N >= 81 ? 0.85 : 0.60;
    const loop = rand() < tightProb ? tightLoop(rows, cols, rand) : randomLoop(rows, cols, rand, loopOpts);
    if (!loop || loop.loopCells < Math.max(14, Math.floor(N * 0.55)) || loop.emptyBorders > 0) continue;

    const sbInit = allowedSwitchback(rows, cols, loop.edges, emptyGrid);
    if (sbInit.length < minClues) continue;

    let curMaj = 0, curMin = 0;
    for (const s of sbInit) if (s.t === majType) curMaj++; else curMin++;
    if (curMin < minMinority || curMaj < minInitMaj) continue;

    const p0 = checkFullPoolSolvable(compileSB(sortCell(sbInit)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const active = new Uint8Array(sbInit.length).fill(1);
    let activeCount = sbInit.length;
    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < sbInit.length; i++) if (active[i]) cur.push(sbInit[i]);
      return compileSB(sortCell(cur));
    };
    const applyDrop = (i) => {
      const isMaj = sbInit[i].t === majType;
      active[i] = 0;
      activeCount--;
      if (isMaj) curMaj--; else curMin--;
      return () => {
        active[i] = 1;
        activeCount++;
        if (isMaj) curMaj++; else curMin++;
      };
    };
    const canDropMin = (i) => active[i] === 1 && sbInit[i].t === minType && activeCount - 1 >= minClues && curMin - 1 >= minMinority;
    const canDropMaj = (i) => active[i] === 1 && sbInit[i].t === majType && activeCount - 1 >= minClues && curMaj - 1 >= curMin * minRatio;
    const canDropAny = (i) => (sbInit[i].t === majType ? canDropMaj(i) : canDropMin(i));

    // Phase 1: Prune minority clues aggressively down toward minMinority.
    const minIdxs = [];
    for (let i = 0; i < sbInit.length; i++) if (sbInit[i].t === minType) minIdxs.push(i);
    shuffle(minIdxs, rand);
    if (beginnerOnly || mediumOnly) {
      pruneRulePass(minIdxs, {
        deadline, canAct: canDropMin, applyAct: applyDrop, compileCurrent, mode: 'rules', fastUpto,
      });
    } else {
      for (const i of minIdxs) {
        if (Date.now() >= deadline || curMin <= minMinority) break;
        if (!canDropMin(i)) continue;
        const undo = applyDrop(i);
        const exact = solve(compileCurrent(), { limit: 2, maxNodes: pruneNodeCap });
        if (exact.exceeded || exact.count !== 1) undo();
      }
    }
    if (Date.now() >= deadline) break;
    if (curMaj < curMin * minRatio) continue;

    // Phase 2: Prune majority clues while maintaining >= minRatio skew.
    const buildActiveMaj = () => {
      const rem = [];
      for (let i = 0; i < sbInit.length; i++) {
        if (!active[i] || sbInit[i].t !== majType) continue;
        const s = sbInit[i];
        const onBorder = s.r === 0 || s.r === rows - 1 || s.c === 0 || s.c === cols - 1;
        rem.push({ i, key: rand() * 0.55 + (onBorder ? 0.16 : 0) });
      }
      rem.sort((a, b) => b.key - a.key);
      return rem.map((x) => x.i);
    };

    if (p0.baseTight) {
      pruneRulePass(buildActiveMaj(), {
        deadline, canAct: canDropMaj, applyAct: applyDrop, compileCurrent, mode: 'propagate',
      });
    }
    pruneRulePass(buildActiveMaj(), {
      deadline, canAct: canDropMaj, applyAct: applyDrop, compileCurrent, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: buildActiveMaj,
      deadline,
      canAct: canDropMaj,
      applyAct: applyDrop,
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
    let curRated = cachedRated || rate(compileCurrent());
    const skewPolishTier = (!wantUnsolved && !beginnerOnly && curRated.solved && Date.now() < deadline)
      ? ((curRated.tier === 'Hard' && !mediumOnly && (!targetTier || targetTier === 'Hard'))
        ? 'Hard'
        : ((curRated.tier === 'Medium' && (!targetTier || targetTier === 'Medium')) ? 'Medium' : null))
      : null;
    if (skewPolishTier && N < 100) {
      const remAll = [];
      for (let i = 0; i < sbInit.length; i++) if (active[i]) remAll.push(i);
      shuffle(remAll, rand);
      // Mix sparse polished boards with naturally denser layouts for variety
      const maxDrops = rand() < 0.5 ? Infinity : Math.floor(rand() * 4);
      if (maxDrops > 0) {
        curRated = polishSwitchbackTier({
          candidates: remAll,
          canAct: canDropAny,
          applyAct: applyDrop,
          compileCurrent,
          pruneNodeCap,
          deadline,
          initRated: curRated,
          tier: skewPolishTier,
          maxDrops,
        });
      }
    }

    if (Date.now() >= deadline) break;
    const effMaxClues = (curRated.solved && (curRated.tier === 'Medium' || curRated.tier === 'Hard') && N >= 64)
      ? Math.min(maxClues, Math.floor(N * (N >= 100 ? 0.38 : 0.35)))
      : maxClues;
    if (activeCount < minClues || activeCount > effMaxClues || curMin < minMinority || curMaj < curMin * minRatio) continue;
    if (!rateMatchesTarget(curRated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;
    if (!wantUnsolved && !hasParityFires(curRated)) continue;

    const P = compileCurrent();
    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, curRated);
  }
  return null;
}

/**
 * Generate one verified, human-rated pure Switchback puzzle (`style: 'switchback' | 'switchback-skew'`;
 * supports `layout`: `'rot180'|'mirror'|'transpose'` for `'switchback'`).
 */
export function generateSwitchbackPuzzle({
  rows, cols, style = 'switchback', layout = 'none', rand, deadline, maxAttempts = Infinity,
  maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const symLayout = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;

  if (style === 'switchback-skew') {
    if (symLayout) return null;
    return generateSkewedSwitchbackPuzzle({
      rows, cols, rand, deadline, maxAttempts,
      maxTierIdx, effectiveMaxTier, targetTier,
      wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
    });
  }

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 100 ? 18000 : 12000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Expert' || targetTier === 'Hard';
  const minClues = N >= 64 ? 6 : 4;
  const minEach = N >= 64 ? 3 : 2;
  const maxClues = beginnerOnly
    ? Math.floor(N * (N >= 100 ? 0.55 : 0.48))
    : mediumOnly
      ? Math.floor(N * (N >= 100 ? 0.46 : 0.42))
      : Math.floor(N * (N >= 100 ? 0.40 : 0.38));

  const emptyGrid = compile({ name: 'tmp', rows, cols, clues: [] });
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileSB = (switchback) => compile({ name, rows, cols, clues: [], switchback });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    // High-coverage winding loops yield far higher Switchback uniqueness rates than sparse boxes
    const loopOpts = {
      targetFill: 0.40 + 0.28 * rand(),
      steps: Math.max(200, fr * fc * 28),
    };
    const tightProb = N >= 100 ? 1.0 : N >= 81 ? 0.85 : 0.55;
    const loop = symLayout
      ? randomSymmetricLoop(rows, cols, rand, symLayout, loopOpts)
      : (rand() < tightProb ? tightLoop(rows, cols, rand) : randomLoop(rows, cols, rand, loopOpts));
    if (!loop || loop.loopCells < Math.max(14, Math.floor(N * 0.55)) || loop.emptyBorders > 0) continue;

    const sbInit = allowedSwitchback(rows, cols, loop.edges, emptyGrid);
    if (sbInit.length < minClues) continue;
    let initU = 0, initS = 0;
    for (const s of sbInit) if (s.t === 'U') initU++; else initS++;
    if (initU < minEach || initS < minEach) continue;

    const byCell = new Map();
    for (let i = 0; i < sbInit.length; i++) byCell.set(sbInit[i].r * cols + sbInit[i].c, i);
    const seenOrbit = new Uint8Array(sbInit.length);
    const units = [];
    for (let i = 0; i < sbInit.length; i++) {
      if (seenOrbit[i]) continue;
      const s = sbInit[i];
      const idxs = [];
      if (symLayout) {
        for (const ck of clueOrbitKeys(symLayout, rows, cols, s.r, s.c)) {
          const j = byCell.get(ck);
          if (j !== undefined && !seenOrbit[j]) { seenOrbit[j] = 1; idxs.push(j); }
        }
      } else {
        seenOrbit[i] = 1;
        idxs.push(i);
      }
      // Slightly prefer keeping Chicanes ('S') and interior clues longer so puzzles stay rich
      const onBorder = s.r === 0 || s.r === rows - 1 || s.c === 0 || s.c === cols - 1;
      const bias = (s.t === 'S' ? -0.18 : 0.0) + (onBorder ? 0.16 : 0.0);
      if (idxs.length) units.push({ idxs, bias, key: rand() * 0.55 + bias });
    }
    units.sort((a, b) => a.key - b.key);

    const p0 = checkFullPoolSolvable(compileSB(sortCell(sbInit)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const activeU = new Uint8Array(units.length).fill(1);
    let activeCount = sbInit.length;

    const compileCurrent = () => {
      const cur = [];
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui]) continue;
        for (const idx of units[ui].idxs) cur.push(sbInit[idx]);
      }
      return compileSB(sortCell(cur));
    };
    const canDropUnit = (ui) => activeCount - units[ui].idxs.length >= minClues;
    const applyDropUnit = (ui) => {
      activeU[ui] = 0;
      activeCount -= units[ui].idxs.length;
      return () => { activeU[ui] = 1; activeCount += units[ui].idxs.length; };
    };
    const buildActiveUnits = (reOrder) => {
      const rem = [];
      for (let ui = 0; ui < units.length; ui++) if (activeU[ui]) rem.push(ui);
      if (!reOrder) { rem.reverse(); return rem; }
      return rem
        .map((ui) => ({ ui, key: rand() * 0.55 + units[ui].bias }))
        .sort((a, b) => b.key - a.key)
        .map((x) => x.ui);
    };

    if (p0.baseTight) {
      pruneRulePass(buildActiveUnits(false), {
        deadline, canAct: canDropUnit, applyAct: applyDropUnit, compileCurrent, mode: 'propagate',
      });
    }
    pruneRulePass(buildActiveUnits(true), {
      deadline, canAct: canDropUnit, applyAct: applyDropUnit, compileCurrent, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: () => buildActiveUnits(true),
      deadline,
      canAct: canDropUnit,
      applyAct: applyDropUnit,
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
    let curRated = cachedRated;
    let uCount = 0, sCount = 0;
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) {
        if (sbInit[idx].t === 'U') uCount++; else sCount++;
      }
    }
    if (uCount < minEach || sCount < minEach) continue;

    if (!curRated) curRated = rate(compileCurrent());
    const polishTier = (!wantUnsolved && !beginnerOnly && curRated.solved && Date.now() < deadline)
      ? ((curRated.tier === 'Hard' && !mediumOnly && (!targetTier || targetTier === 'Hard'))
        ? 'Hard'
        : ((curRated.tier === 'Medium' && (!targetTier || targetTier === 'Medium')) ? 'Medium' : null))
      : null;
    if (polishTier && N < 100) {
      const maxDrops = rand() < 0.5 ? Infinity : Math.floor(rand() * 4);
      if (maxDrops > 0) {
        const canDropUnitBalanced = (ui) => {
          if (!canDropUnit(ui)) return false;
          let dU = 0, dS = 0;
          for (const idx of units[ui].idxs) {
            if (sbInit[idx].t === 'U') dU++; else dS++;
          }
          return uCount - dU >= minEach && sCount - dS >= minEach;
        };
        const applyDropUnitBalanced = (ui) => {
          let dU = 0, dS = 0;
          for (const idx of units[ui].idxs) {
            if (sbInit[idx].t === 'U') dU++; else dS++;
          }
          uCount -= dU;
          sCount -= dS;
          const undo = applyDropUnit(ui);
          return () => { uCount += dU; sCount += dS; undo(); };
        };
        curRated = polishSwitchbackTier({
          candidates: buildActiveUnits(true),
          canAct: canDropUnitBalanced,
          applyAct: applyDropUnitBalanced,
          compileCurrent,
          pruneNodeCap,
          deadline,
          initRated: curRated,
          tier: polishTier,
          maxDrops,
        });
      }
    }

    if (Date.now() >= deadline) break;
    const fin = [];
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) fin.push(sbInit[idx]);
    }
    const effMaxClues = (curRated.solved && N >= 64)
      ? (curRated.tier === 'Hard'
        ? Math.min(maxClues, Math.floor(N * (N >= 100 ? 0.38 : 0.34)))
        : (curRated.tier === 'Medium' ? Math.min(maxClues, Math.floor(N * (N >= 100 ? 0.44 : 0.36))) : maxClues))
      : maxClues;
    if (fin.length < minClues || fin.length > effMaxClues || uCount < minEach || sCount < minEach) continue;

    const P = compileSB(sortCell(fin));
    if (!rateMatchesTarget(curRated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Anti-degenerate guard: ensure Switchback's Hairpin/Chicane turn-parity mechanic actually fired
    if (!wantUnsolved && !hasParityFires(curRated)) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, curRated);
  }
  return null;
}
