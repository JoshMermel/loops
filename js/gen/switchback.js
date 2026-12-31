// Switchback puzzle generator (pure Node/worker solution-first generator).
// Produces verified, human-rated Switchback puzzles with diagonal Hairpin ('U') and Chicane ('S') badges.
import { compile, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys, tightLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const SWITCHBACK_STYLES = new Set(['switchback']);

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
  'sbAdjOpposite', 'sbOppositeBlocker', 'sbFarEndTurn',
  'sbOneSidedAxis', 'sbForcedEndSide', 'sbReachIntersect',
];

/**
 * Generate one verified, human-rated pure Switchback puzzle (`style: 'switchback'`;
 * supports `layout`: `'rot180'|'mirror'|'transpose'`).
 */
export function generateSwitchbackPuzzle({
  rows, cols, layout = 'none', rand, deadline, maxAttempts = Infinity,
  maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const symLayout = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 100 ? 18000 : 12000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Expert' || targetTier === 'Hard';
  const minClues = N >= 64 ? 6 : 4;
  const minEach = N >= 64 ? 3 : 2;
  const maxClues = beginnerOnly ? Math.floor(N * 0.48) : mediumOnly ? Math.floor(N * 0.42) : Math.floor(N * 0.36);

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
    const fin = [];
    let uCount = 0, sCount = 0;
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) {
        const it = sbInit[idx];
        if (it.t === 'U') uCount++; else sCount++;
        fin.push(it);
      }
    }
    if (fin.length < minClues || fin.length > maxClues || uCount < minEach || sCount < minEach) continue;

    const P = compileSB(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Anti-degenerate guard: ensure Switchback's Hairpin/Chicane turn-parity mechanic actually fired
    const counts = rated.counts || {};
    let parityFires = 0;
    for (let i = 0; i < SB_PARITY_RULES.length; i++) parityFires += counts[SB_PARITY_RULES[i]] || 0;
    if (parityFires === 0 && !wantUnsolved) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
