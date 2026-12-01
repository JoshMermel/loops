// Mid-loop & Mid-loop-hybrid puzzle generator.
import { compile, propagate, initialState, solve, isSolved, encodeSolution, E_UNKNOWN } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, randomSymmetricLoop, allowedClues, allowedSlither, allowedMidloop, clueOrbitKeys,
  BEGINNER_UPTO, MEDIUM_UPTO, isImpossibleSymFull, sampleSymmetricFullLoop,
  swissCheeseVoids, randomShapedLoop,
} from './core.js';

export const MIDLOOP_STYLES = new Set([
  'midloop', 'midloop-swiss', 'midloop-even', 'midloop-odd', 'midloop-long',
  'midloop-masyu', 'midloop-gray', 'midloop-slither', 'midloop-slither-swiss',
  'midloop-slither2', 'midloop-full',
]);

/**
 * Generate one verified, rated Mid-loop or Mid-loop hybrid puzzle:
 *   - 'midloop'         pure Mid-loop (teal midpoint dots only; supports `layout`: 'rot180'|'mirror'|'transpose'|'interior'|'frame')
 *   - 'midloop-swiss'   pure Mid-loop on a Swiss cheese cutout board
 *   - 'midloop-even'    pure Mid-loop with intersection dots only (every clued run has even length 2, 4, 6...)
 *   - 'midloop-odd'     pure Mid-loop with edge-midpoint dots only (every clued run has odd length 1, 3, 5...)
 *   - 'midloop-long'    pure Mid-loop with no length-1 runs (every clued run has length >= 2; odd dots >= 3)
 *   - 'midloop-masyu'   Mid-loop + Masyu hybrid (verified mutual necessity)
 *   - 'midloop-gray'    Mid-loop + All-gray Masyu circles hybrid (verified mutual necessity)
 *   - 'midloop-slither' Mid-loop + Slitherlink hybrid (verified mutual necessity)
 *   - 'midloop-full'    Mid-loop + Hamilton cycle hybrid (verified full-board necessity)
 */
export function generateMidloopPuzzle({
  rows, cols, style, layout = 'none', voids = null, rand, deadline, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells,
}) {
  const isFull = style === 'midloop-full';
  const isGray = style === 'midloop-gray';
  const isMasyu = style === 'midloop-masyu' || isGray;
  const isSlither = style === 'midloop-slither' || style === 'midloop-slither-swiss' || style === 'midloop-slither2';
  const isSlitherAll2 = style === 'midloop-slither2';
  const isEvenOnly = style === 'midloop-even';
  const isOddOnly = style === 'midloop-odd';
  const isLongOnly = style === 'midloop-long';
  const hasExplicitVoids = Boolean(voids && voids.length > 0);
  const isSwiss = style === 'midloop-swiss' || style === 'midloop-slither-swiss' || hasExplicitVoids;
  const symLayout = (!isSwiss && (layout === 'rot180' || layout === 'mirror' || layout === 'transpose')) ? layout : null;
  const regionLayout = (!isSwiss && (layout === 'interior' || layout === 'frame')) ? layout : null;
  if (layout && layout !== 'none' && !symLayout && !regionLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;
  if (isFull && symLayout && !isSwiss && isImpossibleSymFull(rows, cols, symLayout)) return null;
  if (isFull && !isSwiss && ((rows * cols) & 1)) return null;
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 225 ? 8000 : N >= 200 ? 10000 : N <= 64 ? 15000 : 25000;
  const baseEmpty = !isSwiss ? compile({
    name: 'eml', rows, cols, clues: [],
    ...(isFull ? { fullBoard: true } : {}),
  }) : null;
  if (isFull && !isSwiss && baseEmpty.activeLight !== baseEmpty.activeDark) return null;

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
  const reqQuadItems = (!isSwiss && !regionLayout && rows >= 10 && cols >= 10) ? Math.max(2, Math.floor((N / 4) * 0.08)) : 0;
  const minClues = isMasyu ? (N >= 100 ? 5 : N >= 64 ? 4 : 3) : 0;
  const minSlither = isSlither ? (N >= 100 ? 7 : N >= 64 ? 5 : 4) : 0;
  const minMid = (isMasyu || isSlither) ? (N >= 100 ? 6 : N >= 64 ? 5 : 4)
    : (isEvenOnly || isLongOnly || regionLayout) ? Math.max(4, Math.floor(N * 0.07))
    : Math.max(4, Math.floor(N * 0.10));

  const dirCode = (d) => (d === 'C' ? 0 : d === 'H' ? 1 : 2);
  const midKey = (r, c, dir) => (r * cols + c) * 3 + dirCode(dir);
  const midOrbitKeys = (r, c, dir) => {
    const k0 = midKey(r, c, dir);
    if (!symLayout) return [k0];
    let r2, c2, d2 = dir;
    if (symLayout === 'rot180') {
      r2 = dir === 'V' ? rows - 2 - r : rows - 1 - r;
      c2 = dir === 'H' ? cols - 2 - c : cols - 1 - c;
    } else if (symLayout === 'mirror') {
      r2 = r;
      c2 = dir === 'H' ? cols - 2 - c : cols - 1 - c;
    } else {
      r2 = c;
      c2 = r;
      d2 = dir === 'H' ? 'V' : dir === 'V' ? 'H' : 'C';
    }
    const k1 = midKey(r2, c2, d2);
    return k1 === k0 ? [k0] : [k0, k1];
  };
  const faceOrbitKeys = (r, c) => {
    if (!symLayout) return [r * fc + c];
    const r2 = symLayout === 'rot180' ? fr - 1 - r : symLayout === 'mirror' ? r : c;
    const c2 = symLayout === 'rot180' ? fc - 1 - c : symLayout === 'mirror' ? fc - 1 - c : r;
    const k0 = r * fc + c, k1 = r2 * fc + c2;
    return k1 === k0 ? [k0] : [k0, k1];
  };

  while (Date.now() < deadline) {
    const useVoids = isSwiss
      ? ((voids && voids.length) ? voids : swissCheeseVoids(rows, cols, rand))
      : [];
    if (isSwiss && !useVoids.length) continue;
    const empty = isSwiss
      ? compile({ name: 'eml', rows, cols, clues: [], voids: useVoids, ...(isFull ? { fullBoard: true } : {}) })
      : baseEmpty;
    if (isFull && empty.activeLight !== empty.activeDark) {
      if (hasExplicitVoids) return null;
      continue;
    }
    const compileM = (clues, slither, midloop, extra = {}) => compile({
      name, rows, cols, clues,
      ...(slither.length ? { slither } : {}),
      ...(midloop.length ? { midloop } : {}),
      ...(useVoids.length ? { voids: useVoids } : {}),
      ...(isFull ? { fullBoard: true } : {}),
      ...extra,
    });

    let edges;
    if (isFull) {
      if (symLayout) {
        edges = sampleSymmetricFullLoop(empty, symLayout, rand);
        if (!edges) continue;
      } else {
        const sample = solve(empty, { limit: 1, maxNodes: 4000, rng: rand });
        if (sample.count === 0) continue;
        edges = sample.solutions[0].e;
      }
    } else if (isSwiss) {
      const res = randomShapedLoop(empty, rand, { targetFill: 0.45 + 0.16 * rand(), steps: Math.max(160, fr * fc * 24) });
      if (!res.valid || res.loopCells < Math.max(10, Math.floor(empty.activeCount * 0.48))) continue;
      edges = res.edges;
    } else if (symLayout) {
      const res = randomSymmetricLoop(rows, cols, rand, symLayout, {
        targetFill: 0.44 + 0.16 * rand(),
        steps: Math.max(160, fr * fc * 24),
        empty,
      });
      if (!res || res.loopCells < minLoopCells || res.emptyBorders > 0) continue;
      if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) continue;
      edges = res.edges;
    } else {
      const res = randomLoop(rows, cols, rand, {
        targetFill: 0.44 + 0.16 * rand(),
        steps: Math.max(160, fr * fc * 24),
      });
      if (res.loopCells < minLoopCells || res.emptyBorders > 0) continue;
      if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) continue;
      edges = res.edges;
    }

    let midInit = allowedMidloop(rows, cols, edges, empty, isLongOnly);
    if (isEvenOnly) {
      midInit = midInit.filter((m) => m.dir === 'C');
    } else if (isOddOnly) {
      midInit = midInit.filter((m) => m.dir !== 'C');
    } else if (isLongOnly) {
      midInit = midInit.filter((m) => m.len >= 2).map(({ r, c, dir }) => ({ r, c, dir }));
    }
    if (regionLayout === 'interior') {
      // No dot touching the outer border ring
      midInit = midInit.filter((m) => {
        if (m.dir === 'C') return m.r > 0 && m.r < rows - 1 && m.c > 0 && m.c < cols - 1;
        if (m.dir === 'H') return m.r > 0 && m.r < rows - 1 && m.c > 0 && m.c < cols - 2;
        return m.r > 0 && m.r < rows - 2 && m.c > 0 && m.c < cols - 1;
      });
    } else if (regionLayout === 'frame') {
      // Dots only in the outer frame, leaving a blank hollow center box
      const padR = rows >= 9 ? 3 : 2;
      const padC = cols >= 9 ? 3 : 2;
      midInit = midInit.filter((m) => {
        const rr = m.dir === 'V' ? m.r + 0.5 : m.r;
        const cc = m.dir === 'H' ? m.c + 0.5 : m.c;
        return rr < padR || rr > rows - 1 - padR || cc < padC || cc > cols - 1 - padC;
      });
    }
    let cluesInit = [];
    let slitherInit = [];
    let whiteSet = null;
    if (isMasyu) {
      const { whites, blacks } = allowedClues(rows, cols, edges, empty);
      if (isGray) whiteSet = new Set(whites.map((c) => c.r * cols + c.c));
      const allC = isGray ? whites.concat(blacks).map(({ r, c }) => ({ r, c, t: 'G' })) : whites.concat(blacks);
      const midCSet = new Set(midInit.filter((m) => m.dir === 'C').map((m) => m.r * cols + m.c));
      const dropMidC = new Set();
      if (!symLayout) {
        for (const cl of allC) {
          const ci = cl.r * cols + cl.c;
          if (midCSet.has(ci)) {
            if (rand() < 0.5) { dropMidC.add(ci); cluesInit.push(cl); }
          } else {
            cluesInit.push(cl);
          }
        }
      } else {
        const keepAsClue = new Map();
        for (const cl of allC) {
          const ci = cl.r * cols + cl.c;
          if (!midCSet.has(ci)) { cluesInit.push(cl); continue; }
          const orb = clueOrbitKeys(symLayout, rows, cols, cl.r, cl.c);
          const rep = Math.min(...orb);
          if (!keepAsClue.has(rep)) keepAsClue.set(rep, rand() < 0.5);
          if (keepAsClue.get(rep)) { dropMidC.add(ci); cluesInit.push(cl); }
        }
      }
      if (dropMidC.size) midInit = midInit.filter((m) => m.dir !== 'C' || !dropMidC.has(m.r * cols + m.c));
      if (cluesInit.length < Math.max(4, minClues)) continue;
      cluesInit.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
    } else if (isSlither) {
      slitherInit = allowedSlither(rows, cols, edges, empty);
      if (isSlitherAll2) slitherInit = slitherInit.filter((s) => s.n === 2);
      if (slitherInit.length < Math.max(4, minSlither)) continue;
      slitherInit.sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));
    }
    if (midInit.length < Math.max(4, minMid)) continue;

    // Verify full pool is uniquely solvable (note: propagateMidloopDot uses Medium logic, so beginnerOnly must check BEGINNER_UPTO directly)
    const P0 = compileM(cluesInit, slitherInit, midInit);
    let baseTight = false;
    let p0FastOk = false;
    if (beginnerOnly) {
      if (!solvedByRules(P0, BEGINNER_UPTO).solved) continue;
      p0FastOk = true;
    } else {
      baseTight = solvedByPropagate(P0);
      p0FastOk = baseTight || solvedByRules(P0, fastUpto).solved;
      if (!p0FastOk) {
        const ex = solve(P0, { limit: 2, maxNodes: pruneNodeCap });
        if (ex.exceeded || ex.count !== 1) continue;
        if (mediumOnly) {
          const r0 = rate(P0);
          if (!r0.solved || TIERS.indexOf(r0.tier) > 1) continue;
        }
      }
    }

    // Track active items across clues, slither, and midloop via O(1) Uint8Array mask
    const cLen = cluesInit.length, sLen = slitherInit.length, mLen = midInit.length;
    const totalItems = cLen + sLen + mLen;
    const active = new Uint8Array(totalItems).fill(1);
    let nC = cLen, nS = sLen, nM = mLen;

    // Build stripping units (single items normally, or symmetric orbits when symLayout is set)
    const allUnits = [];
    if (!symLayout) {
      for (let i = 0; i < totalItems; i++) {
        allUnits.push({ idxs: [i], kind: i < cLen ? 0 : i < cLen + sLen ? 1 : 2 });
      }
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
        allUnits.push({ idxs: orb, kind: 0 });
      }
      const sByKey = new Map();
      for (let i = 0; i < sLen; i++) sByKey.set(slitherInit[i].r * fc + slitherInit[i].c, cLen + i);
      const usedS = new Set();
      for (let i = 0; i < sLen; i++) {
        const idx = cLen + i;
        if (usedS.has(idx)) continue;
        const orb = faceOrbitKeys(slitherInit[i].r, slitherInit[i].c)
          .map((k) => sByKey.get(k))
          .filter((x) => x !== undefined);
        for (const x of orb) usedS.add(x);
        allUnits.push({ idxs: orb, kind: 1 });
      }
      const mByKey = new Map();
      for (let i = 0; i < mLen; i++) mByKey.set(midKey(midInit[i].r, midInit[i].c, midInit[i].dir), cLen + sLen + i);
      const usedM = new Set();
      for (let i = 0; i < mLen; i++) {
        const idx = cLen + sLen + i;
        if (usedM.has(idx)) continue;
        const orb = midOrbitKeys(midInit[i].r, midInit[i].c, midInit[i].dir)
          .map((k) => mByKey.get(k))
          .filter((x) => x !== undefined);
        for (const x of orb) usedM.add(x);
        allUnits.push({ idxs: orb, kind: 2 });
      }
    }

    const canDrop = (u) => {
      const k = u.kind, len = u.idxs.length;
      return k === 0 ? nC - len >= minClues : k === 1 ? nS - len >= minSlither : nM - len >= minMid;
    };
    const dropUnit = (u) => {
      for (const idx of u.idxs) active[idx] = 0;
      const len = u.idxs.length;
      if (u.kind === 0) nC -= len; else if (u.kind === 1) nS -= len; else nM -= len;
    };
    const extractActive = (skipIdxs = null) => {
      const s0 = skipIdxs && skipIdxs.length > 0 ? skipIdxs[0] : -1;
      const s1 = skipIdxs && skipIdxs.length > 1 ? skipIdxs[1] : -1;
      const cs = [], ss = [], ms = [];
      for (let i = 0; i < cLen; i++) if (active[i] && i !== s0 && i !== s1) cs.push(cluesInit[i]);
      for (let i = 0; i < sLen; i++) {
        const idx = cLen + i;
        if (active[idx] && idx !== s0 && idx !== s1) ss.push(slitherInit[i]);
      }
      for (let i = 0; i < mLen; i++) {
        const idx = cLen + sLen + i;
        if (active[idx] && idx !== s0 && idx !== s1) ms.push(midInit[i]);
      }
      return { clues: cs, slither: ss, midloop: ms };
    };
    const buildUnits = () => {
      const us = allUnits.filter((u) => active[u.idxs[0]]);
      if (isMasyu || isSlither) {
        const keyed = us.map((u) => ({ u, k: (u.kind === 2 ? 0.15 : 0) + rand() }));
        keyed.sort((a, b) => a.k - b.k);
        return keyed.map((x) => x.u);
      }
      return shuffle(us, rand);
    };

    // Pass 0: ultra-fast propagation-only pruning (skipped for beginnerOnly since propagateMidloopDot uses Medium logic)
    if (baseTight && !beginnerOnly) {
      for (const u of buildUnits()) {
        if (Date.now() >= deadline) break;
        if (!canDrop(u)) continue;
        const t = extractActive(u.idxs);
        if (solvedByPropagate(compileM(t.clues, t.slither, t.midloop))) dropUnit(u);
      }
    }

    // Pass 1: sound human-rule pruning (capped on large boards; skipped if full pool wasn't solved by fastUpto)
    if (p0FastOk) {
      const p1Units = buildUnits();
      const pass1Cap = N >= 200 ? 24 : p1Units.length;
      for (let k = 0; k < p1Units.length && k < pass1Cap; k++) {
        if (Date.now() >= deadline) break;
        const u = p1Units[k];
        if (!canDrop(u)) continue;
        const t = extractActive(u.idxs);
        if (solvedByRules(compileM(t.clues, t.slither, t.midloop), fastUpto).solved) dropUnit(u);
      }
    }

    // Pass 2: exact uniqueness pruning + binary-search rollback to effectiveMaxTier
    let cachedRated = null;
    let skipPass2 = beginnerOnly;
    let r1Pre = null;
    if (!skipPass2 && mediumOnly && Date.now() < deadline) {
      const t = extractActive();
      r1Pre = rate(compileM(t.clues, t.slither, t.midloop));
      if (!r1Pre.solved || TIERS.indexOf(r1Pre.tier) >= 1) { cachedRated = r1Pre; skipPass2 = true; }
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
        const t = extractActive(u.idxs);
        const exact = solve(compileM(t.clues, t.slither, t.midloop), { limit: 2, maxNodes: pruneNodeCap });
        if (exact.exceeded || exact.count !== 1) continue;
        dropUnit(u);
        removed.push(u.idxs);
        stripped++;
      }

      const cur = extractActive();
      const rated = (removed.length === 0 && r1Pre) ? r1Pre : rate(compileM(cur.clues, cur.slither, cur.midloop));
      if (wantUnsolved || isWithin(rated)) {
        cachedRated = rated;
      } else if (removed.length > 0 && Date.now() < deadline) {
        let lo = 0, hi = removed.length, bestMid = 0;
        let bestRated = (r1Pre && isWithin(r1Pre)) ? r1Pre : null;
        while (lo + 1 < hi && Date.now() < deadline) {
          const mid = (lo + hi) >> 1;
          for (let j = mid; j < removed.length; j++) for (const idx of removed[j]) active[idx] = 1;
          const cc = extractActive();
          for (let j = mid; j < removed.length; j++) for (const idx of removed[j]) active[idx] = 0;
          const r = rate(compileM(cc.clues, cc.slither, cc.midloop));
          if (isWithin(r)) { lo = mid; bestMid = mid; bestRated = r; }
          else hi = mid;
        }
        for (let j = bestMid; j < removed.length; j++) for (const idx of removed[j]) active[idx] = 1;
        cachedRated = bestRated;
      }
    }

    if (Date.now() >= deadline) break;
    const fin = extractActive();
    if (fin.midloop.length < minMid) continue;
    // Require a mix of vertex dots and edge dots on pure Mid-loop boards >= 6x6 (except All-Even / All-Odd)
    if ((style === 'midloop' || style === 'midloop-swiss' || isLongOnly) && rows >= 6 && cols >= 6) {
      const hasC = fin.midloop.some((m) => m.dir === 'C');
      const hasE = fin.midloop.some((m) => m.dir !== 'C');
      if (!hasC || !hasE) continue;
    } else if (isOddOnly && rows >= 6 && cols >= 6) {
      const hasH = fin.midloop.some((m) => m.dir === 'H');
      const hasV = fin.midloop.some((m) => m.dir === 'V');
      if (!hasH || !hasV) continue;
    }
    if (isMasyu) {
      const nW = isGray
        ? fin.clues.filter((c) => whiteSet.has(c.r * cols + c.c)).length
        : fin.clues.filter((c) => c.t === 'W').length;
      const nB = isGray
        ? fin.clues.filter((c) => !whiteSet.has(c.r * cols + c.c)).length
        : fin.clues.filter((c) => c.t === 'B').length;
      if (fin.clues.length < minClues || (rows >= 5 && cols >= 5 && (nW < 1 || nB < 1))) continue;
    }
    if (isSlither) {
      if (fin.slither.length < minSlither || (!isSlitherAll2 && new Set(fin.slither.map((s) => s.n)).size < 2)) continue;
    }
    if (reqQuadItems > 0) {
      const midR = rows >> 1, midC = cols >> 1;
      const fMidR = fr >> 1, fMidC = fc >> 1;
      const qCnt = [0, 0, 0, 0];
      for (const c of fin.clues) qCnt[(c.r >= midR ? 2 : 0) + (c.c >= midC ? 1 : 0)]++;
      for (const s of fin.slither) qCnt[(s.r >= fMidR ? 2 : 0) + (s.c >= fMidC ? 1 : 0)]++;
      for (const m of fin.midloop) qCnt[(m.r >= midR ? 2 : 0) + (m.c >= midC ? 1 : 0)]++;
      if (Math.min(...qCnt) < reqQuadItems) continue;
    }

    const P = compileM(fin.clues, fin.slither, fin.midloop);
    const rated = cachedRated || rate(P);
    if (wantUnsolved) {
      if (rated.solved) continue;
    } else if (!rated.solved) {
      if (!allowUnsolved) continue;
    } else {
      if (TIERS.indexOf(rated.tier) > maxTierIdx) continue;
      if (targetTier && rated.tier !== targetTier) continue;
    }

    const verify = solve(P, { limit: 2, maxNodes: verifyMaxNodes });
    if (verify.exceeded || verify.count !== 1) continue;
    const sol = verify.solutions[0];
    if (!isSolved(P, sol.e)) continue;

    // Hybrid necessity checks
    const hasSecondSol = (altP) => {
      if (solvedByPropagate(altP)) return false;
      return solve(altP, { limit: 2, maxNodes: 30000, rng: rand }).count >= 2;
    };
    if (isMasyu) {
      if (!hasSecondSol(compileM([], [], fin.midloop, { name: `${name}_ml` }))) continue;
      if (!hasSecondSol(compileM(fin.clues, [], [], { name: `${name}_ms` }))) continue;
    } else if (isSlither) {
      if (!hasSecondSol(compileM([], [], fin.midloop, { name: `${name}_ml` }))) continue;
      if (!hasSecondSol(compileM([], fin.slither, [], { name: `${name}_sl` }))) continue;
    } else if (isFull) {
      if (!hasSecondSol(compileM([], [], fin.midloop, { name: `${name}_nf`, fullBoard: false }))) continue;
    }

    P.solution = encodeSolution(P, sol);
    P.rules = rated.rules;
    P.tier = rated.tier;
    P.score = rated.score;
    return P;
  }
  return null;
}
