// Slitherlink & Slitherlink-hybrid puzzle generator.
import { compile, propagate, initialState, solve, isSolved, encodeSolution, E_UNKNOWN } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, randomSymmetricLoop, allowedClues, allowedSlither, clueOrbitKeys,
  BEGINNER_UPTO, MEDIUM_UPTO, isImpossibleSymFull, sampleSymmetricFullLoop,
  swissCheeseVoids, randomShapedLoop,
} from './core.js';

export const SLITHER_STYLES = new Set([
  'slither', 'slither-swiss', 'slither-all3', 'slither-all2-full', 'slither-all3-full',
  'slither-masyu', 'slither-all2-masyu', 'slither-all3-masyu', 'slither-gray',
  'slither-masyu-swiss', 'slither-full', 'slither-full-swiss',
]);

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
export function generateSlitherPuzzle({
  rows, cols, style, layout = 'none', voids = null, rand, deadline, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells,
}) {
  const isAll3 = style === 'slither-all3' || style === 'slither-all3-masyu' || style === 'slither-all3-full';
  const isAll2 = style === 'slither-all2-full' || style === 'slither-all2-masyu';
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

  const solvedByPropagate = (P) => {
    const st = initialState(P);
    if (!propagate(P, st)) return false;
    for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0 && st.e[x] === E_UNKNOWN) return false;
    return isSolved(P, st.e);
  };
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const reqQuadFill = (!isSwiss && rows >= 10 && cols >= 10) ? 0.35 : (!isSwiss && rows >= 8 && cols >= 8) ? 0.28 : 0;
  const reqQuadItems = rows >= 10 && cols >= 10 ? Math.max(2, Math.floor((N / 4) * 0.08)) : 0;
  const minClues = isHybrid ? (N >= 100 ? 6 : N >= 64 ? 5 : 3) : 0;
  const minSlither = isHybrid ? (N >= 100 ? 8 : N >= 64 ? 6 : 4) : Math.max(4, Math.floor(N * 0.08));

  const faceOrbitKeys = (r, c) => {
    if (!symLayout) return [r * fc + c];
    const pts = symLayout === 'rot180' ? [[r, c], [fr - 1 - r, fc - 1 - c]]
      : symLayout === 'mirror' ? [[r, c], [r, fc - 1 - c]]
      : [[r, c], [c, r]];
    return [...new Set(pts.map(([rr, cc]) => rr * fc + cc))];
  };

  while (Date.now() < deadline) {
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
    const P0 = compileS(cluesInit, slitherInit);
    let baseTight = solvedByPropagate(P0);
    let p0FastOk = baseTight;
    if (!baseTight) {
      if (beginnerOnly) {
        if (!solvedByRules(P0, BEGINNER_UPTO).solved) continue;
        p0FastOk = true;
      } else {
        p0FastOk = solvedByRules(P0, fastUpto).solved;
        if (!p0FastOk) {
          const ex = solve(P0, { limit: 2, maxNodes: pruneNodeCap });
          if (ex.exceeded || ex.count !== 1) continue;
        }
        if (mediumOnly && !p0FastOk) {
          const r0 = rate(P0);
          if (!r0.solved || TIERS.indexOf(r0.tier) > 1) continue;
        }
      }
    }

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
        const orb = faceOrbitKeys(slitherInit[i].r, slitherInit[i].c)
          .map((k) => sByKey.get(k))
          .filter((x) => x !== undefined);
        for (const x of orb) usedS.add(x);
        allUnits.push({ idxs: orb, isC: false });
      }
    }

    const extractActive = (skipIdxs = null) => {
      const s0 = skipIdxs && skipIdxs.length > 0 ? skipIdxs[0] : -1;
      const s1 = skipIdxs && skipIdxs.length > 1 ? skipIdxs[1] : -1;
      const cs = [], ss = [];
      for (let i = 0; i < cLen; i++) if (active[i] && i !== s0 && i !== s1) cs.push(cluesInit[i]);
      for (let i = 0; i < slitherInit.length; i++) {
        const idx = cLen + i;
        if (active[idx] && idx !== s0 && idx !== s1) ss.push(slitherInit[i]);
      }
      return { clues: cs, slither: ss };
    };
    const buildUnits = () => {
      const us = allUnits.filter((u) => active[u.idxs[0]]);
      if (isHybrid) {
        const keyed = us.map((u) => ({ u, k: (!u.isC ? 0 : 0.22) + rand() }));
        keyed.sort((a, b) => a.k - b.k);
        return keyed.map((x) => x.u);
      }
      return shuffle(us, rand);
    };
    const canDrop = (u) => (u.isC ? nC - u.idxs.length >= minClues : nS - u.idxs.length >= minSlither);
    const dropUnit = (u) => {
      for (const idx of u.idxs) active[idx] = 0;
      if (u.isC) nC -= u.idxs.length; else nS -= u.idxs.length;
    };

    // Pass 0: ultra-fast propagation-only pruning
    if (baseTight) {
      for (const u of buildUnits()) {
        if (Date.now() >= deadline) break;
        if (!canDrop(u)) continue;
        const { clues: tc, slither: ts } = extractActive(u.idxs);
        if (solvedByPropagate(compileS(tc, ts))) dropUnit(u);
      }
    }

    // Pass 1: sound human-rule pruning (capped on large boards; skip if full pool wasn't solved by fastUpto)
    if (p0FastOk) {
      const p1Units = buildUnits();
      const pass1Cap = N >= 200 ? 24 : p1Units.length;
      for (let k = 0; k < p1Units.length && k < pass1Cap; k++) {
        if (Date.now() >= deadline) break;
        const u = p1Units[k];
        if (!canDrop(u)) continue;
        const { clues: tc, slither: ts } = extractActive(u.idxs);
        if (solvedByRules(compileS(tc, ts), fastUpto).solved) dropUnit(u);
      }
    }

    // Pass 2: exact uniqueness pruning + binary-search rollback to stay within effectiveMaxTier
    let cachedRated = null;
    let skipPass2 = beginnerOnly;
    let r1Pre = null;
    if (!skipPass2 && mediumOnly && Date.now() < deadline) {
      const { clues: tc, slither: ts } = extractActive();
      r1Pre = rate(compileS(tc, ts));
      if (!r1Pre.solved || TIERS.indexOf(r1Pre.tier) >= 1) {
        cachedRated = r1Pre;
        skipPass2 = true;
      }
    }
    if (!skipPass2 && Date.now() < deadline) {
      const rem = buildUnits();
      const maxStrips = N >= 225 && !wantUnsolved ? (deepStrip ? 8 : 4)
        : deepStrip ? rem.length
        : (stripMode === 'medium' || targetTier === 'Medium') ? Math.max(2, Math.min(8, Math.ceil(rem.length * 0.30)))
        : Math.max(3, Math.min(12, Math.ceil(rem.length * 0.50)));
      const maxPass2Tries = N >= 200 && !wantUnsolved ? 40 : rem.length;
      let stripped = 0, tried = 0;
      const removed = [];
      for (const u of rem) {
        if (Date.now() >= deadline || stripped >= maxStrips || tried >= maxPass2Tries) break;
        if (!canDrop(u)) continue;
        tried++;
        const { clues: tc, slither: ts } = extractActive(u.idxs);
        const exact = solve(compileS(tc, ts), { limit: 2, maxNodes: pruneNodeCap });
        if (exact.exceeded || exact.count !== 1) continue;
        dropUnit(u);
        removed.push(u.idxs);
        stripped++;
      }

      const { clues: cNow, slither: sNow } = extractActive();
      const rated = (removed.length === 0 && r1Pre) ? r1Pre : rate(compileS(cNow, sNow));
      if (wantUnsolved || isWithin(rated)) {
        cachedRated = rated;
      } else if (removed.length > 0 && Date.now() < deadline) {
        let lo = 0, hi = removed.length;
        let bestMid = 0;
        let bestRated = (r1Pre && isWithin(r1Pre)) ? r1Pre : null;
        while (lo + 1 < hi && Date.now() < deadline) {
          const mid = (lo + hi) >> 1;
          for (let j = mid; j < removed.length; j++) for (const idx of removed[j]) active[idx] = 1;
          const { clues: cc, slither: cs } = extractActive();
          for (let j = mid; j < removed.length; j++) for (const idx of removed[j]) active[idx] = 0;
          const r = rate(compileS(cc, cs));
          if (isWithin(r)) {
            lo = mid;
            bestMid = mid;
            bestRated = r;
          } else {
            hi = mid;
          }
        }
        for (let j = bestMid; j < removed.length; j++) for (const idx of removed[j]) active[idx] = 1;
        cachedRated = bestRated;
      }
    }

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
    if (wantUnsolved) {
      if (rated.solved) continue;
    } else if (!rated.solved) {
      if (!allowUnsolved) continue;
    } else {
      if (TIERS.indexOf(rated.tier) > maxTierIdx) continue;
      if (targetTier && rated.tier !== targetTier) continue;
    }

    // Independent exact verification
    const verify = solve(P, { limit: 2, maxNodes: verifyMaxNodes });
    if (verify.exceeded || verify.count !== 1) continue;
    const sol = verify.solutions[0];
    if (!isSolved(P, sol.e)) continue;

    // Hybrid necessity checks: fast-reject via propagation, then single capped randomized search
    const hasSecondSol = (altP) => {
      if (solvedByPropagate(altP)) return false;
      return solve(altP, { limit: 2, maxNodes: 30000, rng: rand }).count >= 2;
    };
    if (isHybrid) {
      if (!hasSecondSol(compileS([], fin.slither, { name: `${name}_s` }))) continue;
      if (!hasSecondSol(compileS(fin.clues, [], { name: `${name}_m` }))) continue;
    } else if (isFull) {
      if (!hasSecondSol(compileS([], fin.slither, { name: `${name}_nf`, fullBoard: false }))) continue;
    }

    P.solution = encodeSolution(P, sol);
    P.rules = rated.rules;
    P.tier = rated.tier;
    P.score = rated.score;
    return P;
  }
  return null;
}
