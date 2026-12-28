// Shingoki ("Go Straight / Turn") puzzle generator (pure Node-side solution-first generator).
import { compile } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys, forEachLoopVertexArms,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const SHINGOKI_STYLES = new Set(['shingoki', 'shingoki-white', 'shingoki-black', 'shingoki-gray', 'shingoki-allgray']);

/**
 * Compute every valid Shingoki clue `{ r, c, t, n }` for loop `edges` on `rows x cols`.
 *   - Straight vertex: `{ r, c, t: 'W', n: l1 + l2 }`.
 *   - Turn vertex: `{ r, c, t: 'B', n: l1 + l2 }`.
 */
export function allowedShingoki(rows, cols, edges) {
  const out = [];
  forEachLoopVertexArms(rows, cols, edges, (r, c, d1, d2, l1, l2) => {
    out.push({ r, c, t: (d1 ^ 2) === d2 ? 'W' : 'B', n: l1 + l2 });
  });
  return out;
}

/** Generate one verified, human-rated pure Shingoki puzzle (`shingoki`, `shingoki-white`, `shingoki-black`, `shingoki-gray`, `shingoki-allgray`; supports `layout`: `'rot180'|'mirror'|'transpose'`). */
export function generateShingokiPuzzle({
  rows, cols, style = 'shingoki', layout = 'none', targetMix = null, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const symLayout = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const onlyWhite = style === 'shingoki-white';
  const onlyBlack = style === 'shingoki-black';
  const isGrayMixed = style === 'shingoki-gray';
  const isAllGray = style === 'shingoki-allgray';
  const isGrayStyle = isGrayMixed || isAllGray;
  const pruneNodeCap = N >= 200 ? 12000 : N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minClues = N >= 64 ? 5 : 4;
  const wTarget = targetMix && Number.isFinite(targetMix.W) ? targetMix.W : 0.5;
  const baseMinEach = N >= 64 ? 3 : 2;
  const minW = (onlyBlack || isAllGray) ? 0 : onlyWhite ? minClues : isGrayMixed ? 2 : (wTarget < 0.40 ? 2 : baseMinEach);
  const minB = (onlyWhite || isAllGray) ? 0 : onlyBlack ? minClues : isGrayMixed ? 2 : (wTarget > 0.60 ? 2 : baseMinEach);
  const minG = isAllGray ? minClues : isGrayMixed ? (N >= 64 ? 4 : 3) : 0;
  const minDistinctN = onlyWhite ? 2 : (N >= 64 ? 3 : 2);

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileS = (shingoki) => compile({ name, rows, cols, clues: [], shingoki });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loopOpts = {
      targetFill: (onlyWhite ? 0.44 : 0.36) + 0.22 * rand(),
      steps: Math.max(180, fr * fc * 26),
    };
    const loop = symLayout
      ? randomSymmetricLoop(rows, cols, rand, symLayout, loopOpts)
      : randomLoop(rows, cols, rand, loopOpts);
    if (!loop || loop.loopCells < Math.max(12, Math.floor(N * 0.36)) || loop.emptyBorders > 0) continue;

    let shInit = allowedShingoki(rows, cols, loop.edges);
    if (onlyWhite) shInit = shInit.filter((s) => s.t === 'W');
    else if (onlyBlack) shInit = shInit.filter((s) => s.t === 'B');
    else if (isAllGray) {
      shInit = shInit.map((s) => ({ r: s.r, c: s.c, t: 'G', n: s.n, _origT: s.t }));
    } else if (isGrayMixed) {
      if (symLayout) {
        const grayPick = new Map();
        shInit = shInit.map((s) => {
          const orbKey = Math.min(...clueOrbitKeys(symLayout, rows, cols, s.r, s.c));
          if (!grayPick.has(orbKey)) grayPick.set(orbKey, rand() < 0.48);
          return { r: s.r, c: s.c, t: grayPick.get(orbKey) ? 'G' : s.t, n: s.n, _origT: s.t };
        });
      } else {
        shInit = shInit.map((s) => ({ r: s.r, c: s.c, t: rand() < 0.48 ? 'G' : s.t, n: s.n, _origT: s.t }));
      }
    } else if (!symLayout && wTarget < 0.42) {
      const ws = shInit.filter((s) => s.t === 'W');
      const bs = shInit.filter((s) => s.t === 'B');
      const keepW = ws.filter(() => rand() < 0.40);
      shInit = bs.concat(keepW.length >= minW ? keepW : ws.slice(0, minW));
    } else if (!symLayout && wTarget > 0.58) {
      const ws = shInit.filter((s) => s.t === 'W');
      const bs = shInit.filter((s) => s.t === 'B');
      const keepB = bs.filter(() => rand() < 0.40);
      shInit = ws.concat(keepB.length >= minB ? keepB : bs.slice(0, minB));
    }
    if (shInit.length < minClues) continue;
    let initW = 0, initB = 0, initG = 0;
    for (const s of shInit) {
      if (s.t === 'W') initW++;
      else if (s.t === 'B') initB++;
      else initG++;
    }
    if (initW < minW || initB < minB || initG < minG) continue;
    if (new Set(shInit.map((s) => s.n)).size < minDistinctN) continue;

    // Pruning bias: respect `targetMix` W/B skew alongside larger informative numbers
    const wColBias = (onlyWhite || onlyBlack || isGrayStyle) ? 0.0
      : wTarget > 0.58 ? -0.65
      : wTarget < 0.42 ? 0.45
      : -0.25;
    const bColBias = (onlyWhite || onlyBlack || isGrayStyle) ? 0.0
      : wTarget > 0.58 ? 0.35
      : wTarget < 0.42 ? -0.45
      : 0.0;
    const pruneBiasOf = (s) => {
      if (s.t === 'G') {
        const gBase = isGrayMixed ? -0.35 : 0.0;
        if (s.n >= 5) return gBase - 0.35;
        if (s.n >= 3) return gBase - 0.15;
        return gBase + 0.15;
      }
      if (s.t === 'W') {
        if (s.n >= 4) return wColBias - 0.35;
        if (s.n === 3) return wColBias - 0.20;
        return wColBias;
      }
      if (s.n >= 6) return bColBias - 0.40;
      if (s.n >= 4) return bColBias - 0.20;
      if (s.n === 3) return bColBias;
      return bColBias + 0.25;
    };

    const byCell = new Map();
    for (let i = 0; i < shInit.length; i++) byCell.set(shInit[i].r * cols + shInit[i].c, i);
    const seenOrbit = new Uint8Array(shInit.length);
    const units = [];
    for (let i = 0; i < shInit.length; i++) {
      if (seenOrbit[i]) continue;
      const s = shInit[i];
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
      if (idxs.length) units.push({ idxs, bias: pruneBiasOf(s), key: rand() * 0.50 + pruneBiasOf(s) });
    }
    units.sort((a, b) => a.key - b.key);

    const p0 = checkFullPoolSolvable(compileS(sortCell(shInit.map(({ r, c, t, n }) => ({ r, c, t, n })))), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const activeU = new Uint8Array(units.length).fill(1);
    let activeCount = shInit.length;
    const compileCurrent = () => {
      const cur = [];
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui]) continue;
        for (const idx of units[ui].idxs) {
          const it = shInit[idx];
          cur.push({ r: it.r, c: it.c, t: it.t, n: it.n });
        }
      }
      return compileS(sortCell(cur));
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
    let wCount = 0, bCount = 0, gCount = 0, gStraight = 0, gTurn = 0;
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) {
        const it = shInit[idx];
        if (it.t === 'W') wCount++;
        else if (it.t === 'B') bCount++;
        else {
          gCount++;
          if (it._origT === 'W') gStraight++;
          else if (it._origT === 'B') gTurn++;
        }
        fin.push({ r: it.r, c: it.c, t: it.t, n: it.n });
      }
    }
    if (fin.length < minClues || wCount < minW || bCount < minB || gCount < minG) continue;
    if (isGrayStyle && (gStraight < 1 || gTurn < 1)) continue;
    if (!onlyWhite && !onlyBlack && !isGrayStyle && !symLayout) {
      const wFrac = wCount / fin.length;
      if (wTarget < 0.42 && wFrac > 0.44) continue;
      if (wTarget > 0.58 && wFrac < 0.56) continue;
    }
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
