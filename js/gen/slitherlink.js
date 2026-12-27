// Slitherlink & Slitherlink-hybrid puzzle generator.
import { compile, solve } from '../logic.js';
import { computeClosedLoopParity } from '../dual.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, randomSymmetricLoop, allowedClues, allowedSlither, clueOrbitKeys, faceOrbitKeys,
  BEGINNER_UPTO, MEDIUM_UPTO, isImpossibleSymFull, sampleSymmetricFullLoop,
  swissCheeseVoids, randomShapedLoop,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  checkHybridNecessity, rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta, orderUnitsByMix,
} from './core.js';

export const SLITHER_STYLES = new Set([
  'slither', 'slither-swiss', 'slither-all3', 'slither-no3', 'slither-odd', 'slither-all2-full', 'slither-all3-full',
  'slither-masyu', 'slither-all2-masyu', 'slither-all3-masyu', 'slither-gray',
  'slither-masyu-swiss', 'slither-full', 'slither-full-swiss', 'slither-inout',
]);

/**
 * Generate one verified, rated Sheep & Wolves Slitherlink puzzle (`slither-inout`):
 * Slitherlink numbers (0–3) and Inside/Outside (FI/FO) markers on strictly disjoint dual squares,
 * with live ratio-tracking + Bresenham-interleaved pruning toward `targetMix` (`{ S, IO }`)
 * and strict mutual necessity (`checkHybridNecessity`).
 */
function generateSlitherInoutPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells, targetMix = null,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  if (fr < 3 || fc < 3) return null;
  const pruneNodeCap = wantUnsolved
    ? (N <= 64 ? 40000 : 80000)
    : (N >= 144 ? 12000 : N <= 64 ? 15000 : 22000);
  const baseEmpty = compile({ name: 'eslio', rows, cols, clues: [] });
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const reqQuadFill = (rows >= 10 && cols >= 10) ? 0.35 : (rows >= 8 && cols >= 8) ? 0.28 : 0;
  const reqQuadItems = (rows >= 10 && cols >= 10) ? Math.max(2, Math.floor((F / 4) * 0.10)) : 0;
  const minSlither = F >= 80 ? 5 : 3;
  const minInout = F >= 80 ? 4 : 3;
  const sSharePref = (targetMix && Number.isFinite(targetMix.S))
    ? Math.max(0.25, Math.min(0.80, targetMix.S))
    : 0.50;

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const res = randomLoop(rows, cols, rand, {
      targetFill: 0.42 + 0.16 * rand(),
      steps: Math.max(180, F * 26),
    });
    if (res.loopCells < minLoopCells || res.emptyBorders > 0) continue;
    if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) continue;
    const edges = res.edges;

    const parity = computeClosedLoopParity(baseEmpty, edges);
    if (!parity) continue;
    const allSlither = allowedSlither(rows, cols, edges, baseEmpty);
    const slitherByFace = new Map(allSlither.map((s) => [s.r * fc + s.c, s]));

    const faceOrder = [];
    for (let f = 0; f < F; f++) faceOrder.push(f);
    shuffle(faceOrder, rand);

    const slitherInit = [];
    const inoutInit = [];
    for (let i = 0; i < F; i++) {
      const f = faceOrder[i];
      const sc = slitherByFace.get(f);
      if (sc && rand() < sSharePref) {
        slitherInit.push(sc);
      } else {
        inoutInit.push({ r: (f / fc) | 0, c: f % fc, side: parity[f] ? 'I' : 'O' });
      }
    }
    if (slitherInit.length < minSlither || inoutInit.length < minInout) continue;

    slitherInit.sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));
    inoutInit.sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));

    const compileSI = (slither, inout) => compile({ name, rows, cols, clues: [], slither, inout });
    const P0 = compileSI(slitherInit, inoutInit);
    const p0 = checkFullPoolSolvable(P0, {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const sLen = slitherInit.length;
    const totalItems = sLen + inoutInit.length;
    const active = new Uint8Array(totalItems).fill(1);
    let nS = sLen;
    let nIO = inoutInit.length;

    const extractActive = () => {
      const ss = [], ios = [];
      for (let i = 0; i < sLen; i++) if (active[i]) ss.push(slitherInit[i]);
      for (let i = 0; i < inoutInit.length; i++) if (active[sLen + i]) ios.push(inoutInit[i]);
      return { slither: ss, inout: ios };
    };
    const compileCurrent = () => {
      const cur = extractActive();
      return compileSI(cur.slither, cur.inout);
    };
    const canAct = (idx) => {
      if (!active[idx]) return false;
      return idx < sLen ? nS > minSlither : nIO > minInout;
    };
    const applyAct = (idx) => {
      active[idx] = 0;
      if (idx < sLen) nS--;
      else nIO--;
      return () => {
        active[idx] = 1;
        if (idx < sLen) nS++;
        else nIO++;
      };
    };

    // Live ratio-tracking rule pass walking straight down the `sSharePref` diagonal
    const runDynamicRulePass = (mode, initProvedSol) => {
      const qS = [], qIO = [];
      for (let i = 0; i < sLen; i++) if (active[i]) qS.push(i);
      for (let i = sLen; i < totalItems; i++) if (active[i]) qIO.push(i);
      shuffle(qS, rand);
      shuffle(qIO, rand);
      let iS = 0, iIO = 0;
      let provedSol = initProvedSol;
      while ((iS < qS.length || iIO < qIO.length) && Date.now() < deadline) {
        const tot = nS + nIO;
        const curShare = tot > 0 ? nS / tot : 0.5;
        let pickS;
        if (iS >= qS.length) pickS = false;
        else if (iIO >= qIO.length) pickS = true;
        else pickS = curShare >= sSharePref;
        const idx = pickS ? qS[iS++] : qIO[iIO++];
        if (!canAct(idx)) continue;
        if (pickS && iIO >= qIO.length && curShare < sSharePref - 0.10) continue;
        if (!pickS && iS >= qS.length && curShare > sSharePref + 0.10) continue;
        const res = pruneRulePass([idx], {
          deadline, canAct, applyAct, compileCurrent, mode, fastUpto, initProvedSol: provedSol,
        });
        provedSol = res.provedSol;
      }
      return provedSol;
    };

    // Bresenham-interleaved Pass 2 order walking down the exact `sSharePref` diagonal
    const buildPass2Idxs = () => {
      const qS = [], qIO = [];
      for (let i = 0; i < sLen; i++) if (active[i]) qS.push(i);
      for (let i = sLen; i < totalItems; i++) if (active[i]) qIO.push(i);
      shuffle(qS, rand);
      shuffle(qIO, rand);
      const out = [];
      let iS = 0, iIO = 0, rS = qS.length, rIO = qIO.length;
      while (iS < qS.length || iIO < qIO.length) {
        const cur = (rS + rIO) > 0 ? rS / (rS + rIO) : 0.5;
        if (iS < qS.length && (iIO >= qIO.length || cur >= sSharePref)) {
          out.push(qS[iS++]); rS--;
        } else {
          out.push(qIO[iIO++]); rIO--;
        }
      }
      return out;
    };

    let provedSol = p0.provedSol;
    if (p0.baseTight) {
      provedSol = runDynamicRulePass('propagate', provedSol);
    }
    if (p0.p0FastOk) {
      provedSol = runDynamicRulePass('rules', provedSol);
    }

    const pass2 = pruneExactWithRollback({
      buildPass2Actions: buildPass2Idxs,
      deadline,
      canAct,
      applyAct,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (deepStrip ? rem.length
        : (stripMode === 'medium' || targetTier === 'Medium') ? Math.max(2, Math.min(8, Math.ceil(rem.length * 0.30)))
        : Math.max(3, Math.min(12, Math.ceil(rem.length * 0.45)))),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
      initProvedSol: provedSol,
    });
    if (pass2.failed || Date.now() >= deadline) continue;
    provedSol = pass2.provedSol;

    const fin = extractActive();
    if (fin.slither.length < minSlither || fin.inout.length < minInout) continue;
    const distinctDigits = new Set(fin.slither.map((s) => s.n));
    if (distinctDigits.size < 2) continue;

    if (targetMix && Number.isFinite(targetMix.S)) {
      const sShare = fin.slither.length / (fin.slither.length + fin.inout.length);
      if (targetMix.S >= 0.62 && sShare <= 0.58) continue;
      if (targetMix.S <= 0.40 && sShare >= 0.42) continue;
      if (targetMix.S > 0.40 && targetMix.S < 0.62 && (sShare < 0.42 || sShare > 0.58)) continue;
    }

    if (reqQuadItems > 0) {
      const fMidR = fr >> 1, fMidC = fc >> 1;
      const qCnt = [0, 0, 0, 0];
      for (const s of fin.slither) qCnt[(s.r >= fMidR ? 2 : 0) + (s.c >= fMidC ? 1 : 0)]++;
      for (const io of fin.inout) qCnt[(io.r >= fMidR ? 2 : 0) + (io.c >= fMidC ? 1 : 0)]++;
      if (Math.min(...qCnt) < reqQuadItems) continue;
    }

    const P = compileSI(fin.slither, fin.inout);
    const rated = pass2.cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes, provedSol);
    if (!sol) continue;

    if (!checkHybridNecessity(P, rand)) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

/**
 * Generate one verified, rated Slitherlink or Slitherlink-hybrid puzzle:
 *   - 'slither'            pure Slitherlink (numbered dual faces only; supports `layout`: 'rot180'|'mirror'|'transpose')
 *   - 'slither-swiss'      Slitherlink on a Swiss cheese cutout board
 *   - 'slither-all3'       pure Slitherlink where every numbered square is a 3
 *   - 'slither-all2-full'  Slitherlink + Hamilton cycle where every numbered square is a 2 (verified full-board necessity)
 *   - 'slither-all3-full'  Slitherlink + Hamilton cycle where every numbered square is a 3 (verified full-board necessity)
 *   - 'slither-masyu'      Slitherlink + Masyu hybrid (verified mutual necessity: neither clue set alone is unique)
 *   - 'slither-all2-masyu' All-2s Slitherlink + Masyu hybrid (verified mutual necessity)
 *   - 'slither-all3-masyu' All-3s Slitherlink + Masyu hybrid (verified mutual necessity)
 *   - 'slither-gray'       Slitherlink + All-gray Masyu circles hybrid (verified mutual necessity)
 *   - 'slither-masyu-swiss' Slitherlink + Masyu on a Swiss cheese cutout board (verified mutual necessity)
 *   - 'slither-full'       Slitherlink + Full board / Hamiltonian cycle (verified full-board necessity)
 *   - 'slither-full-swiss' Slitherlink + Hamilton cycle on a balanced Swiss cheese board (verified full-board necessity)
 */
export function generateSlitherPuzzle(opts) {
  if (opts.style === 'slither-inout') return generateSlitherInoutPuzzle(opts);
  const {
    rows, cols, style, layout = 'none', voids = null, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
    wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells, targetMix = null,
  } = opts;
  const isAll3 = style === 'slither-all3' || style === 'slither-all3-masyu' || style === 'slither-all3-full';
  const isAll2 = style === 'slither-all2-full' || style === 'slither-all2-masyu';
  const isNo3 = style === 'slither-no3';
  const isOdd = style === 'slither-odd';
  const isSingleDigit = isAll3 || isAll2;
  const isFull = style === 'slither-full' || style === 'slither-full-swiss' || style === 'slither-all2-full' || style === 'slither-all3-full';
  const isGray = style === 'slither-gray';
  const isHybrid = style === 'slither-masyu' || style === 'slither-all2-masyu' || style === 'slither-all3-masyu' || isGray || style === 'slither-masyu-swiss';
  const hasExplicitVoids = Boolean(voids && voids.length > 0);
  const isSwiss = style === 'slither-swiss' || style === 'slither-masyu-swiss' || style === 'slither-full-swiss' || hasExplicitVoids;
  const symLayout = (!isSwiss && (layout === 'rot180' || layout === 'mirror' || layout === 'transpose')) ? layout : null;
  if ((isFull || style === 'slither-all3') && !isSwiss && ((rows * cols) & 1)) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;
  if ((isFull || style === 'slither-all3') && symLayout && !isSwiss && isImpossibleSymFull(rows, cols, symLayout)) return null;
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 225 ? 8000 : N <= 64 ? 15000 : N <= 100 ? 25000 : 40000;
  const baseEmpty = !isSwiss ? compile({ name: 'esl', rows, cols, clues: [], fullBoard: isFull }) : null;
  const hamEmpty = (style === 'slither-all3' && !isSwiss) ? compile({ name: 'eham', rows, cols, clues: [], fullBoard: true }) : null;

  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const reqQuadFill = (!isSwiss && rows >= 10 && cols >= 10) ? 0.35 : (!isSwiss && rows >= 8 && cols >= 8) ? 0.28 : 0;
  const reqQuadItems = rows >= 10 && cols >= 10 ? Math.max(2, Math.floor((N / 4) * 0.08)) : 0;
  const minClues = isHybrid ? (N >= 100 ? 6 : N >= 64 ? 5 : 3) : 0;
  const minSlither = isHybrid ? (N >= 100 ? 8 : N >= 64 ? 6 : 4) : Math.max(4, Math.floor(N * 0.08));

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const useVoids = isSwiss
      ? ((voids && voids.length) ? voids : swissCheeseVoids(rows, cols, rand, { balanced: isFull }))
      : [];
    if (isSwiss && !useVoids.length) continue;
    const empty = isSwiss
      ? compile({ name: 'esl', rows, cols, clues: [], voids: useVoids, fullBoard: isFull })
      : baseEmpty;
    if (isFull && empty.activeLight !== empty.activeDark) {
      if (hasExplicitVoids) return null;
      continue;
    }
    const compileS = (clues, slither, extra = {}) => compile({
      name, rows, cols, clues, slither,
      ...(useVoids.length ? { voids: useVoids } : {}),
      ...(isFull ? { fullBoard: true } : {}),
      ...extra,
    });

    let edges;
    if (isFull || style === 'slither-all3') {
      const sampleGrid = style === 'slither-all3'
        ? (hamEmpty || compile({ name: 'eham', rows, cols, clues: [], voids: useVoids, fullBoard: true }))
        : empty;
      if (symLayout) {
        edges = sampleSymmetricFullLoop(sampleGrid, symLayout, rand);
        if (!edges) continue;
      } else {
        const sample = solve(sampleGrid, { limit: 1, maxNodes: 4000, rng: rand });
        if (sample.count === 0) continue;
        edges = sample.solutions[0].e;
      }
    } else if (isSwiss) {
      const res = randomShapedLoop(empty, rand, {
        targetFill: 0.44 + 0.14 * rand(),
        steps: Math.max(160, fr * fc * 24),
      });
      const minLoop = Math.max(10, Math.floor(empty.activeCount * 0.48));
      if (!res.valid || res.loopCells < minLoop) continue;
      edges = res.edges;
    } else if (symLayout) {
      const res = randomSymmetricLoop(rows, cols, rand, symLayout, {
        targetFill: 0.44 + 0.14 * rand(),
        steps: Math.max(160, fr * fc * 24),
        empty,
      });
      if (!res || res.loopCells < minLoopCells || res.emptyBorders > 0) continue;
      if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) continue;
      edges = res.edges;
    } else {
      const res = randomLoop(rows, cols, rand, {
        targetFill: (isAll3 ? 0.56 : 0.44) + 0.14 * rand(),
        steps: Math.max(160, fr * fc * 24),
      });
      if (res.loopCells < minLoopCells || res.emptyBorders > 0) continue;
      if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) continue;
      edges = res.edges;
    }

    let slitherInit = allowedSlither(rows, cols, edges, empty);
    if (isAll3) slitherInit = slitherInit.filter((s) => s.n === 3);
    else if (isAll2) slitherInit = slitherInit.filter((s) => s.n === 2);
    else if (isNo3) slitherInit = slitherInit.filter((s) => s.n !== 3);
    else if (isOdd) slitherInit = slitherInit.filter((s) => (s.n & 1) === 1);

    let cluesInit = [];
    if (isHybrid) {
      const { whites, blacks } = allowedClues(rows, cols, edges, empty);
      cluesInit = isGray
        ? whites.concat(blacks).map(({ r, c }) => ({ r, c, t: 'G' }))
        : whites.concat(blacks);
      if (cluesInit.length < Math.max(4, minClues)) continue;
    }
    if (slitherInit.length < Math.max(4, minSlither)) continue;

    // Canonical initial order (clues sorted by cell index, slither sorted by face index)
    cluesInit.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
    slitherInit.sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));

    // Verify full pool is uniquely solvable before stripping
    // (Skip Pass-0 propagate for Beginner because propagateSlitherParity includes Medium/Hard parity rules.)
    const P0 = compileS(cluesInit, slitherInit);
    const p0 = checkFullPoolSolvable(P0, {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    // Track active items via O(1) Uint8Array mask (always extracts canonically sorted clues & slither!)
    const totalItems = cluesInit.length + slitherInit.length;
    const cLen = cluesInit.length;
    const active = new Uint8Array(totalItems).fill(1);
    let nC = cLen, nS = slitherInit.length;

    // Build stripping units (single items normally, or symmetric orbits when symLayout is set)
    const allUnits = [];
    if (!symLayout) {
      for (let i = 0; i < totalItems; i++) allUnits.push({ idxs: [i], isC: i < cLen });
    } else {
      const cByKey = new Map();
      for (let i = 0; i < cLen; i++) cByKey.set(cluesInit[i].r * cols + cluesInit[i].c, i);
      const usedC = new Set();
      for (let i = 0; i < cLen; i++) {
        if (usedC.has(i)) continue;
        const orb = clueOrbitKeys(symLayout, rows, cols, cluesInit[i].r, cluesInit[i].c)
          .map((k) => cByKey.get(k))
          .filter((x) => x !== undefined);
        for (const x of orb) usedC.add(x);
        allUnits.push({ idxs: orb, isC: true });
      }
      const sByKey = new Map();
      for (let i = 0; i < slitherInit.length; i++) sByKey.set(slitherInit[i].r * fc + slitherInit[i].c, cLen + i);
      const usedS = new Set();
      for (let i = 0; i < slitherInit.length; i++) {
        const idx = cLen + i;
        if (usedS.has(idx)) continue;
        const orb = faceOrbitKeys(symLayout, fr, fc, slitherInit[i].r, slitherInit[i].c)
          .map((k) => sByKey.get(k))
          .filter((x) => x !== undefined);
        for (const x of orb) usedS.add(x);
        allUnits.push({ idxs: orb, isC: false });
      }
    }

    const extractActive = () => {
      const cs = [], ss = [];
      for (let i = 0; i < cLen; i++) if (active[i]) cs.push(cluesInit[i]);
      for (let i = 0; i < slitherInit.length; i++) if (active[cLen + i]) ss.push(slitherInit[i]);
      return { clues: cs, slither: ss };
    };
    const compileCurrent = () => {
      const cur = extractActive();
      return compileS(cur.clues, cur.slither);
    };
    const buildUnits = () => {
      const us = allUnits.filter((u) => active[u.idxs[0]]);
      if (targetMix) {
        return orderUnitsByMix(us, (u) => (isHybrid
          ? (u.isC ? 'C' : 'S')
          : ((slitherInit[u.idxs[0] - cLen].n === 0 || slitherInit[u.idxs[0] - cLen].n === 3) ? 'A' : 'B')), targetMix, rand);
      }
      if (isHybrid) {
        const keyed = us.map((u) => ({ u, k: (!u.isC ? 0 : 0.22) + rand() }));
        keyed.sort((a, b) => a.k - b.k);
        return keyed.map((x) => x.u);
      }
      return shuffle(us, rand);
    };
    const canDrop = (u) => (u.isC ? nC - u.idxs.length >= minClues : nS - u.idxs.length >= minSlither);
    const applyDrop = (u) => {
      for (const idx of u.idxs) active[idx] = 0;
      if (u.isC) nC -= u.idxs.length; else nS -= u.idxs.length;
      return () => {
        for (const idx of u.idxs) active[idx] = 1;
        if (u.isC) nC += u.idxs.length; else nS += u.idxs.length;
      };
    };

    // Pass 0: ultra-fast propagation-only pruning
    if (p0.baseTight) {
      pruneRulePass(buildUnits(), { deadline, canAct: canDrop, applyAct: applyDrop, compileCurrent, mode: 'propagate' });
    }

    // Pass 1: sound human-rule pruning (capped on large boards when Pass 0 already ran; skip if full pool wasn't solved by fastUpto)
    if (p0.p0FastOk) {
      const p1Units = buildUnits();
      pruneRulePass(p1Units, {
        deadline, canAct: canDrop, applyAct: applyDrop, compileCurrent,
        mode: 'rules', fastUpto, cap: (N >= 200 && p0.baseTight) ? 24 : p1Units.length,
      });
    }

    // Pass 2: exact uniqueness pruning + binary-search rollback to stay within effectiveMaxTier
    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: buildUnits,
      deadline,
      canAct: canDrop,
      applyAct: applyDrop,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (N >= 225 && !wantUnsolved ? (deepStrip ? 8 : 4)
        : deepStrip ? rem.length
        : (stripMode === 'medium' || targetTier === 'Medium') ? Math.max(2, Math.min(8, Math.ceil(rem.length * 0.30)))
        : Math.max(3, Math.min(12, Math.ceil(rem.length * 0.50)))),
      maxTries: (rem) => (N >= 200 && !wantUnsolved ? 40 : rem.length),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
    });

    if (Date.now() >= deadline) break;
    const fin = extractActive();
    if (fin.slither.length < minSlither) continue;
    if (!isSingleDigit) {
      const distinctDigits = new Set(fin.slither.map((s) => s.n));
      if (distinctDigits.size < 2) continue;
    }

    if (isHybrid) {
      if (isGray) {
        if (fin.clues.length < minClues) continue;
      } else {
        const nW = fin.clues.filter((c) => c.t === 'W').length;
        const nB = fin.clues.filter((c) => c.t === 'B').length;
        if (fin.clues.length < minClues || (rows >= 5 && cols >= 5 && (nW < 1 || nB < 1))) continue;
      }
      if (targetMix) {
        const sShare = fin.slither.length / (fin.slither.length + fin.clues.length);
        if ((targetMix.S ?? 0) >= 0.65 && sShare < 0.60) continue;
        if ((targetMix.C ?? 0) >= 0.65 && sShare > 0.40) continue;
        if (targetMix.S === 0.5 && (sShare < 0.42 || sShare > 0.58)) continue;
      }
    }
    if (reqQuadItems > 0) {
      const midR = rows >> 1, midC = cols >> 1;
      const fMidR = fr >> 1, fMidC = fc >> 1;
      const qCnt = [0, 0, 0, 0];
      for (const c of fin.clues) qCnt[(c.r >= midR ? 2 : 0) + (c.c >= midC ? 1 : 0)]++;
      for (const s of fin.slither) qCnt[(s.r >= fMidR ? 2 : 0) + (s.c >= fMidC ? 1 : 0)]++;
      if (Math.min(...qCnt) < reqQuadItems) continue;
    }

    const P = compileS(fin.clues, fin.slither);

    // Check tier filter BEFORE expensive exact verification & necessity searches
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Independent exact verification
    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    // Hybrid & full-board necessity checks
    if (!checkHybridNecessity(P, rand)) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
