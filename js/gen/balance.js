// Balance Loop puzzle generator (pure Node-side solution-first generator).
// Produces authentic Balance Loop puzzles mixing white/black and numbered/unnumbered circles.
import { compile } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys, tightLoop, forEachLoopVertexArms,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const BALANCE_STYLES = new Set(['balance', 'balance-unnumbered', 'balance-white', 'balance-black']);

/**
 * Compute every valid Balance Loop clue `{ r, c, t, n }` for loop `edges` on `rows x cols`.
 *   - Equal arms (`l1 === l2`): `{ r, c, t: 'W', n: l1 + l2 }`.
 *   - Unequal arms (`l1 !== l2`): `{ r, c, t: 'B', n: l1 + l2 }`.
 */
export function allowedBalance(rows, cols, edges) {
  const out = [];
  forEachLoopVertexArms(rows, cols, edges, (r, c, d1, d2, l1, l2) => {
    out.push({ r, c, t: l1 === l2 ? 'W' : 'B', n: l1 + l2 });
  });
  return out;
}

/** Generate one verified, human-rated pure Balance Loop puzzle (`balance`, `balance-unnumbered`, `balance-white`, `balance-black`; supports `layout`: `'rot180'|'mirror'|'transpose'`). */
export function generateBalancePuzzle({
  rows, cols, style = 'balance', layout = 'none', targetMix = null, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const symLayout = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const isUnnumbered = style === 'balance-unnumbered';
  const onlyWhite = style === 'balance-white';
  const onlyBlack = style === 'balance-black';
  const pruneNodeCap = N >= 200 ? 12000 : N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Expert' || (!isUnnumbered && targetTier === 'Hard');
  const minClues = N >= 64 ? 6 : 4;
  const wTarget = targetMix && Number.isFinite(targetMix.W) ? targetMix.W : 0.5;
  const baseMinEach = N >= 64 ? 3 : 2;
  const minW = onlyBlack ? 0 : onlyWhite ? minClues : (wTarget < 0.40 ? 2 : baseMinEach);
  const minB = onlyWhite ? 0 : onlyBlack ? minClues : (wTarget > 0.60 ? 2 : baseMinEach);
  const minDistinctN = isUnnumbered ? 0 : (N >= 64 ? 2 : 1);
  const maxUnnumClues = targetTier === 'Hard' ? Math.floor(N * 0.72) : Math.floor(N * 0.52);

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileB = (balance) => compile({ name, rows, cols, clues: [], balance });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loopOpts = {
      targetFill: (onlyWhite ? 0.52 : 0.36) + 0.24 * rand(),
      steps: Math.max(180, fr * fc * 26),
    };
    const loop = symLayout
      ? randomSymmetricLoop(rows, cols, rand, symLayout, loopOpts)
      : (onlyWhite && rand() < 0.72 ? tightLoop(rows, cols, rand) : randomLoop(rows, cols, rand, loopOpts));
    if (!loop || loop.loopCells < Math.max(12, Math.floor(N * 0.36)) || loop.emptyBorders > 0) continue;

    let blInit = allowedBalance(rows, cols, loop.edges);
    if (onlyWhite) blInit = blInit.filter((b) => b.t === 'W');
    else if (onlyBlack) blInit = blInit.filter((b) => b.t === 'B');
    else if (!symLayout && !isUnnumbered && wTarget < 0.42) {
      const ws = blInit.filter((b) => b.t === 'W');
      const bs = blInit.filter((b) => b.t === 'B');
      const keepW = ws.filter(() => rand() < 0.40);
      blInit = bs.concat(keepW.length >= minW ? keepW : ws.slice(0, minW));
    } else if (!symLayout && !isUnnumbered && wTarget > 0.58) {
      const ws = blInit.filter((b) => b.t === 'W');
      const bs = blInit.filter((b) => b.t === 'B');
      const keepB = bs.filter(() => rand() < 0.40);
      blInit = ws.concat(keepB.length >= minB ? keepB : bs.slice(0, minB));
    }
    if (blInit.length < minClues) continue;
    let initW = 0, initB = 0;
    for (const b of blInit) if (b.t === 'W') initW++; else initB++;
    if (initW < minW || initB < minB) continue;

    // Pre-blank a subset of initial clues (per symmetry orbit when symLayout is set)
    const blankOrbitPick = symLayout ? new Map() : null;
    const seeded = blInit.map((b) => {
      if (isUnnumbered) return { r: b.r, c: b.c, t: b.t, n: 0 };
      const blankProb = onlyWhite
        ? (beginnerOnly ? 0.08 : 0.18)
        : beginnerOnly
          ? (b.n <= 3 ? 0.22 : 0.12)
          : (b.n <= 3 ? 0.42 : 0.22);
      if (blankOrbitPick) {
        const orbKey = Math.min(...clueOrbitKeys(symLayout, rows, cols, b.r, b.c));
        if (!blankOrbitPick.has(orbKey)) blankOrbitPick.set(orbKey, rand() < blankProb);
        return { r: b.r, c: b.c, t: b.t, n: blankOrbitPick.get(orbKey) ? 0 : b.n };
      }
      return { r: b.r, c: b.c, t: b.t, n: rand() < blankProb ? 0 : b.n };
    });

    // Pruning bias: respect `targetMix` W/B skew (negative = keep longer, positive = drop sooner)
    const wBias = (onlyWhite || onlyBlack) ? 0.0
      : wTarget > 0.58 ? -0.65
      : wTarget < 0.42 ? 0.45
      : -0.22;
    const bBias = (onlyWhite || onlyBlack) ? 0.0
      : wTarget > 0.58 ? 0.35
      : wTarget < 0.42 ? -0.45
      : 0.0;
    const pruneBiasOf = (b) => {
      const colBias = b.t === 'W' ? wBias : bBias;
      if (b.n === 0) return colBias - 0.10;
      if (b.n >= 5) return colBias - 0.30;
      if (b.n >= 4) return colBias - 0.20;
      return colBias + 0.15;
    };

    const byCell = new Map();
    for (let i = 0; i < seeded.length; i++) byCell.set(seeded[i].r * cols + seeded[i].c, i);
    const seenOrbit = new Uint8Array(seeded.length);
    const units = [];
    for (let i = 0; i < seeded.length; i++) {
      if (seenOrbit[i]) continue;
      const b = seeded[i];
      const idxs = [];
      if (symLayout) {
        for (const ck of clueOrbitKeys(symLayout, rows, cols, b.r, b.c)) {
          const j = byCell.get(ck);
          if (j !== undefined && !seenOrbit[j]) { seenOrbit[j] = 1; idxs.push(j); }
        }
      } else {
        seenOrbit[i] = 1;
        idxs.push(i);
      }
      if (idxs.length) units.push({ idxs, bias: pruneBiasOf(b), key: rand() * 0.50 + pruneBiasOf(b) });
    }
    units.sort((a, b) => a.key - b.key);

    const p0 = checkFullPoolSolvable(compileB(sortCell(seeded)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const activeU = new Uint8Array(units.length).fill(1);
    const blankedU = new Uint8Array(units.length);
    for (let ui = 0; ui < units.length; ui++) if (seeded[units[ui].idxs[0]].n === 0) blankedU[ui] = 1;
    let activeCount = seeded.length;

    const compileCurrent = () => {
      const cur = [];
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui]) continue;
        const isBlank = blankedU[ui] === 1;
        for (const idx of units[ui].idxs) {
          const it = seeded[idx];
          cur.push({ r: it.r, c: it.c, t: it.t, n: isBlank ? 0 : it.n });
        }
      }
      return compileB(sortCell(cur));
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
        .map((ui) => ({ ui, key: rand() * 0.50 + units[ui].bias }))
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

    // Optional number-blanking pass (per symmetry orbit): strip a few redundant numbers into blank circles
    if (!isUnnumbered) {
      const numUnits = [];
      for (let ui = 0; ui < units.length; ui++) if (activeU[ui] && !blankedU[ui]) numUnits.push(ui);
      if (numUnits.length > 3) {
        const shuffledNums = numUnits.map((ui) => ({ ui, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.ui);
        const blankLimit = Math.max(1, Math.floor(numUnits.length * (onlyWhite ? 0.25 : 0.40)));
        let blanksAdded = 0;
        pruneRulePass(shuffledNums, {
          deadline,
          canAct: () => blanksAdded < blankLimit,
          applyAct: (ui) => {
            blankedU[ui] = 1;
            blanksAdded++;
            return () => { blankedU[ui] = 0; blanksAdded--; };
          },
          compileCurrent,
          mode: 'rules',
          fastUpto,
        });
      }
    }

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
    let wCount = 0, bCount = 0, numCount = 0, blankCount = 0;
    const distinctN = new Set();
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      const isBlank = blankedU[ui] === 1;
      for (const idx of units[ui].idxs) {
        const it = seeded[idx];
        const n = isBlank ? 0 : it.n;
        if (it.t === 'W') wCount++; else bCount++;
        if (n > 0) { numCount++; distinctN.add(n); } else blankCount++;
        fin.push({ r: it.r, c: it.c, t: it.t, n });
      }
    }
    if (fin.length < minClues || wCount < minW || bCount < minB) continue;
    if (!onlyWhite && !onlyBlack && !isUnnumbered && !symLayout) {
      const wFrac = wCount / fin.length;
      if (wTarget < 0.42 && wFrac > 0.44) continue;
      if (wTarget > 0.58 && wFrac < 0.56) continue;
    }
    if (isUnnumbered && fin.length > maxUnnumClues) continue;
    if (!isUnnumbered) {
      if (numCount < 1 || distinctN.size < minDistinctN) continue;
      if (N >= 64 && !onlyWhite && blankCount < 1) continue;
    }

    const P = compileB(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
