// Innie & Outie puzzle generator (pure Node/worker solution-first generator).
// Produces verified, human-rated Innie & Outie puzzles with majority-color 90° corner badges.
import { compile, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const INNIEOUTIE_STYLES = new Set(['innieoutie']);

/**
 * Compute every valid Innie & Outie clue `{ r, c, t: 'I' | 'O' }` on all 90° turn vertices
 * of closed loop `edges` on `rows x cols`.
 */
export function allowedInnieOutie(rows, cols, edges, grid = null) {
  const empty = grid || compile({ name: 'tmp', rows, cols, clues: [] });
  const { ed } = empty;
  const fr = rows - 1, fc = cols - 1;
  const faceIn = new Uint8Array(fr * fc);
  for (let r = 0; r < fr; r++) {
    let inside = 0;
    for (let c = 0; c < fc; c++) {
      const x = ed[(r * cols + c) * 4 + 2];
      if (x >= 0 && edges[x] === E_ON) inside ^= 1;
      faceIn[r * fc + c] = inside;
    }
  }
  const fVal = (r, c) => (r >= 0 && r < fr && c >= 0 && c < fc ? faceIn[r * fc + c] : 0);
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cnt = fVal(r - 1, c - 1) + fVal(r - 1, c) + fVal(r, c) + fVal(r, c - 1);
      if (cnt === 3) out.push({ r, c, t: 'I' });
      else if (cnt === 1) out.push({ r, c, t: 'O' });
    }
  }
  return out;
}

const IIO_SIGNATURE_RULES = [
  'iioQuadComplete', 'iioAdjOpposite', 'iioDiagSame',
  'iioEdgeMajority', 'iioAdjTransfer', 'iioMinorityEscape',
];

/**
 * Generate one verified, human-rated pure Innie & Outie puzzle (`style: 'innieoutie'`;
 * supports `layout`: `'rot180'|'mirror'|'transpose'`).
 */
export function generateInnieOutiePuzzle({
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
  const minClues = N >= 64 ? 8 : 5;
  const minEach = N >= 64 ? 4 : 2;
  const maxClues = beginnerOnly ? Math.floor(N * 0.50) : mediumOnly ? Math.floor(N * 0.45) : Math.floor(N * 0.42);

  const emptyGrid = compile({ name: 'tmp', rows, cols, clues: [] });
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileIIO = (innieoutie) => compile({ name, rows, cols, clues: [], innieoutie });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    // Winding randomLoop yields far more 90° turn corners (and much higher uniqueness) than tightLoop
    const loopOpts = {
      targetFill: 0.42 + 0.24 * rand(),
      steps: Math.max(220, fr * fc * 34),
    };
    const loop = symLayout
      ? randomSymmetricLoop(rows, cols, rand, symLayout, loopOpts)
      : randomLoop(rows, cols, rand, loopOpts);
    if (!loop || loop.loopCells < Math.max(14, Math.floor(N * 0.48)) || loop.emptyBorders > 0) continue;

    const iioInit = allowedInnieOutie(rows, cols, loop.edges, emptyGrid);
    if (iioInit.length < minClues) continue;
    let initI = 0, initO = 0;
    for (const s of iioInit) if (s.t === 'I') initI++; else initO++;
    if (initI < minEach || initO < minEach) continue;

    const byCell = new Map();
    for (let i = 0; i < iioInit.length; i++) byCell.set(iioInit[i].r * cols + iioInit[i].c, i);
    const seenOrbit = new Uint8Array(iioInit.length);
    const units = [];
    for (let i = 0; i < iioInit.length; i++) {
      if (seenOrbit[i]) continue;
      const s = iioInit[i];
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
      // Slightly prefer stripping border/corner Outies earlier and keeping interior Innies longer so puzzles stay rich
      const onBorder = s.r === 0 || s.r === rows - 1 || s.c === 0 || s.c === cols - 1;
      const bias = (s.t === 'I' ? -0.18 : 0.0) + (onBorder ? 0.20 : 0.0);
      if (idxs.length) units.push({ idxs, bias, key: rand() * 0.55 + bias });
    }
    units.sort((a, b) => a.key - b.key);

    const p0 = checkFullPoolSolvable(compileIIO(sortCell(iioInit)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const activeU = new Uint8Array(units.length).fill(1);
    let activeCount = iioInit.length;

    const compileCurrent = () => {
      const cur = [];
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui]) continue;
        for (const idx of units[ui].idxs) cur.push(iioInit[idx]);
      }
      return compileIIO(sortCell(cur));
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
    let iCount = 0, oCount = 0;
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) {
        const it = iioInit[idx];
        if (it.t === 'I') iCount++; else oCount++;
        fin.push(it);
      }
    }
    if (fin.length < minClues || fin.length > maxClues || iCount < minEach || oCount < minEach) continue;

    const P = compileIIO(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Anti-degenerate guard: ensure Innie & Outie's corner-shade rules actually fired
    const counts = rated.counts || {};
    let sigFires = 0;
    for (let i = 0; i < IIO_SIGNATURE_RULES.length; i++) sigFires += counts[IIO_SIGNATURE_RULES[i]] || 0;
    if (sigFires === 0 && !wantUnsolved) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
