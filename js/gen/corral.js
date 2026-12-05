// Corral (Bag / Cave) & Corral-hybrid puzzle generator.
import { compile, solve, E_ON } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, randomSymmetricLoop, allowedClues, allowedSlither, allowedMidloop, faceOrbitKeys,
  BEGINNER_UPTO, MEDIUM_UPTO, randomShapedLoop, swissCheeseVoids,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  checkHybridNecessity, rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta, orderUnitsByMix,
} from './core.js';
import { sampleCastleHybridTiles, hasInvalidCastleTile } from './castlewall.js';

export const CORRAL_STYLES = new Set([
  'corral', 'corral-out', 'corral-inout', 'corral-inout-gray', 'corral-gray', 'corral-swiss',
  'corral-masyu', 'corral-gray-masyu', 'corral-slither', 'corral-midloop', 'corral-castle', 'corral-gray-castle', 'corral-full', 'corral-gray-full',
]);

/**
 * Compute every valid Corral face clue `{ r, c, n }` (with `n >= 2`) for loop `edges` on `rows x cols`.
 * By default only Inside faces are included; `includeInside` / `includeOutside` control which sides are
 * collected, and `clueSide` (`'auto' | 'G'`) chooses whether the emitted clue keeps its true side or `'G'`.
 */
export function allowedCorral(rows, cols, edges, empty = null, { includeInside = true, includeOutside = false, clueSide = 'auto' } = {}) {
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  if (fr <= 0 || fc <= 0) return [];
  const faceExt = empty && empty.faceExterior ? empty.faceExterior : null;
  const faceHole = empty && empty.faceHoleId ? empty.faceHoleId : null;
  const edgeA = empty ? empty.edgeA : null;
  const isWall = (x) => (edgeA ? edgeA[x] >= 0 : true) && edges[x] === E_ON;

  const out = new Uint8Array(F);
  const q = [];
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      if (faceExt && faceExt[f]) { out[f] = 1; q.push(f); continue; }
      const top = 2 * (r * cols + c);
      const right = 2 * (r * cols + c + 1) + 1;
      const bot = 2 * ((r + 1) * cols + c);
      const left = 2 * (r * cols + c) + 1;
      if ((r === 0 && !isWall(top))
        || (c === fc - 1 && !isWall(right))
        || (r === fr - 1 && !isWall(bot))
        || (c === 0 && !isWall(left))) {
        out[f] = 1;
        q.push(f);
      }
    }
  }
  for (let head = 0; head < q.length; head++) {
    const f = q[head];
    const r = (f / fc) | 0, c = f % fc;
    if (r > 0 && !out[f - fc] && !isWall(2 * (r * cols + c))) { out[f - fc] = 1; q.push(f - fc); }
    if (c < fc - 1 && !out[f + 1] && !isWall(2 * (r * cols + c + 1) + 1)) { out[f + 1] = 1; q.push(f + 1); }
    if (r < fr - 1 && !out[f + fc] && !isWall(2 * ((r + 1) * cols + c))) { out[f + fc] = 1; q.push(f + fc); }
    if (c > 0 && !out[f - 1] && !isWall(2 * (r * cols + c) + 1)) { out[f - 1] = 1; q.push(f - 1); }
  }

  const res = [];
  const kDR = [-1, 0, 1, 0], kDC = [0, 1, 0, -1];
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      const myOut = out[f];
      if (myOut && !includeOutside) continue;
      if (!myOut && !includeInside) continue;
      if (faceExt && faceExt[f]) continue;
      if (faceHole && faceHole[f] >= 0) continue;
      let vis = 1;
      for (let d = 0; d < 4; d++) {
        let rr = r + kDR[d], cc = c + kDC[d];
        while (rr >= 0 && rr < fr && cc >= 0 && cc < fc) {
          const nf = rr * fc + cc;
          if (out[nf] !== myOut || (faceExt && faceExt[nf])) break;
          vis++;
          rr += kDR[d]; cc += kDC[d];
        }
      }
      if (vis >= 2) {
        const solSide = myOut ? 'O' : 'I';
        const side = clueSide === 'G' ? 'G' : solSide;
        res.push((includeOutside || !includeInside) ? { r, c, n: vis, side, _solSide: solSide } : { r, c, n: vis });
      }
    }
  }
  return res;
}

/**
 * Generate a verified, rated Corral (Bag / Cave) puzzle — pure or hybrid:
 *   - 'corral'          Pure Corral (optional rot180 / mirror / transpose symmetry)
 *   - 'corral-masyu'    Corral + Masyu circles (verified mutual necessity)
 *   - 'corral-slither'  Corral + Slitherlink numbers on disjoint squares (verified mutual necessity)
 *   - 'corral-midloop'  Corral + Mid-loop dots (verified mutual necessity)
 *   - 'corral-castle'   Corral + Castle Wall tiles & arrows (verified mutual necessity)
 *   - 'corral-full'     Corral + Hamilton cycle (verified full-board necessity)
 */
export function generateCorralPuzzle({
  rows, cols, style, layout = 'none', voids = null, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells, targetMix = null,
}) {
  const isFull = style === 'corral-full' || style === 'corral-gray-full';
  const hasExplicitVoids = Boolean(voids && voids.length > 0);
  const isSwiss = style === 'corral-swiss' || hasExplicitVoids;
  const isOutOnly = style === 'corral-out';
  const isInOut = style === 'corral-inout';
  const isInOutGray = style === 'corral-inout-gray';
  const isGrayMasyu = style === 'corral-gray-masyu';
  const isGrayCastle = style === 'corral-gray-castle';
  const isGrayOnly = style === 'corral-gray' || isGrayMasyu || isGrayCastle || style === 'corral-gray-full';
  const isDualSide = isInOut || isInOutGray || isGrayOnly;
  const isMasyu = style === 'corral-masyu' || isGrayMasyu;
  const isSlither = style === 'corral-slither';
  const isMidloop = style === 'corral-midloop';
  const isCastle = style === 'corral-castle' || isGrayCastle;
  const isHybrid = isMasyu || isSlither || isMidloop || isCastle;
  const symLayout = (!isHybrid && !isFull && !isSwiss && (layout === 'rot180' || layout === 'mirror' || layout === 'transpose')) ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (isFull && ((rows * cols) & 1)) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const pruneNodeCap = N >= 144 ? 10000 : N >= 100 ? 18000 : 25000;
  const baseEmpty = (!isCastle && !isSwiss) ? compile({ name: 'ekr', rows, cols, clues: [], fullBoard: isFull }) : null;

  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const reqQuadFill = (!isFull && !isCastle && rows >= 10 && cols >= 10) ? 0.30 : (!isFull && !isCastle && rows >= 8 && cols >= 8) ? 0.24 : 0;
  const reqQuadItems = (!isCastle && fr >= 9 && fc >= 9) ? 2 : (!isCastle && fr >= 7 && fc >= 7 ? 1 : 0);

  const minCorral = isHybrid || isFull
    ? Math.max(4, Math.floor(F * 0.08))
    : Math.max(5, Math.floor(F * 0.12));
  const minClues = isMasyu ? (N >= 64 ? 4 : 3) : 0;
  const minSlither = isSlither ? (F >= 49 ? 5 : 4) : 0;
  const minMid = isMidloop ? (N >= 64 ? 4 : 3) : 0;
  const minCastle = isCastle ? (N >= 64 ? 4 : 3) : 0;

  const kDR = [-1, 0, 1, 0], kDC = [0, 1, 0, -1], dirList = ['U', 'R', 'D', 'L'];
  const isBorderCell = (r, c) => r === 0 || r === rows - 1 || c === 0 || c === cols - 1;

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    let empty = baseEmpty;
    let edges = null;
    let castleInit = [];
    const useVoids = isSwiss
      ? (hasExplicitVoids ? voids : swissCheeseVoids(rows, cols, rand))
      : [];
    if (isSwiss && !useVoids.length) continue;

    if (isCastle) {
      const sampled = sampleCastleHybridTiles(rows, cols, rand, {
        minCastle, maxFrac: 0.18, baseFrac: 0.10, loopFill: 0.50, minLoopFrac: 0.45, name: 'ekrcw',
      });
      if (!sampled) continue;
      empty = sampled.empty;
      edges = sampled.edges;
      castleInit = isGrayCastle
        ? sampled.castleInit.filter((cw) => cw.dir && !cw.isExt).map((cw) => ({ ...cw, wall: 'G' }))
        : sampled.castleInit;
      if (isGrayCastle && castleInit.length < minCastle) continue;
    } else if (isFull) {
      const sample = solve(empty, { limit: 1, maxNodes: 4000, rng: rand });
      if (sample.count === 0) continue;
      edges = sample.solutions[0].e;
    } else if (isSwiss) {
      empty = compile({ name: 'ekr', rows, cols, clues: [], voids: useVoids });
      const res = randomShapedLoop(empty, rand, {
        targetFill: 0.44 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!res || res.loopCells < Math.max(12, Math.floor((empty.activeCells || N) * 0.44))) continue;
      edges = res.edges;
    } else if (symLayout) {
      const res = randomSymmetricLoop(rows, cols, rand, symLayout, {
        targetFill: 0.44 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
        empty,
      });
      if (!res || res.loopCells < minLoopCells || res.emptyBorders > 0) continue;
      if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) continue;
      edges = res.edges;
    } else {
      const res = randomLoop(rows, cols, rand, {
        targetFill: 0.44 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (res.loopCells < Math.max(12, Math.floor(N * 0.44)) || res.emptyBorders > 0) continue;
      if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) continue;
      edges = res.edges;
    }

    let corralInit = allowedCorral(rows, cols, edges, empty, {
      includeInside: !isOutOnly,
      includeOutside: isOutOnly || isDualSide,
      clueSide: isGrayOnly ? 'G' : 'auto',
    });
    if (corralInit.length < minCorral) continue;
    if (isInOutGray) {
      for (const kr of corralInit) {
        if (rand() < 0.42) kr.side = 'G';
      }
    }
    if (isDualSide) {
      let nIn = 0, nOut = 0, nG = 0;
      for (const kr of corralInit) {
        if (kr._solSide === 'O') nOut++;
        else nIn++;
        if (kr.side === 'G') nG++;
      }
      if (nIn < 2 || nOut < 2) continue;
      if (isInOutGray && (nG < 2 || nIn - nG < 0)) continue;
    }

    let cluesInit = [], slitherInit = [], midInit = [];
    if (isMasyu) {
      const { whites, blacks } = allowedClues(rows, cols, edges, empty);
      cluesInit = isGrayMasyu
        ? whites.concat(blacks).map(({ r, c }) => ({ r, c, t: 'G' }))
        : whites.concat(blacks);
      if (cluesInit.length < Math.max(4, minClues)) continue;
      cluesInit.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
    } else if (isSlither) {
      const allSl = allowedSlither(rows, cols, edges, empty);
      const keepCorral = [];
      const corralFaceSet = new Set();
      for (const kr of corralInit) {
        if (rand() < 0.62) { keepCorral.push(kr); corralFaceSet.add(kr.r * fc + kr.c); }
      }
      corralInit = keepCorral;
      slitherInit = allSl.filter((sc) => !corralFaceSet.has(sc.r * fc + sc.c));
      if (corralInit.length < minCorral || slitherInit.length < Math.max(4, minSlither)) continue;
      slitherInit.sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));
    } else if (isMidloop) {
      midInit = allowedMidloop(rows, cols, edges, empty);
      if (midInit.length < Math.max(4, minMid)) continue;
    }

    corralInit.sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));

    const compileK = (corral, clues, slither, midloop, castle, extra = {}) => compile({
      name, rows, cols, clues,
      ...(useVoids.length ? { voids: useVoids } : {}),
      ...(corral.length ? { corral: corral.map(({ r, c, n, side }) => (side && side !== 'I' ? { r, c, n, side } : { r, c, n })) } : {}),
      ...(slither.length ? { slither } : {}),
      ...(midloop.length ? { midloop } : {}),
      ...(castle.length ? { castle } : {}),
      ...(isFull ? { fullBoard: true } : {}),
      ...extra,
    });
    const toRawCw = (list) => list.map(({ r, c, wall, dir, n }) => ({ r, c, wall, dir, n }));

    const P0 = compileK(corralInit, cluesInit, slitherInit, midInit, toRawCw(castleInit));
    const p0 = checkFullPoolSolvable(P0, {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const krAct = new Uint8Array(corralInit.length).fill(1);
    const clAct = new Uint8Array(cluesInit.length).fill(1);
    const slAct = new Uint8Array(slitherInit.length).fill(1);
    const mlAct = new Uint8Array(midInit.length).fill(1);
    const cwState = castleInit.map((cw) => ({ ...cw, active: true }));
    let nKr = corralInit.length, nCl = cluesInit.length, nSl = slitherInit.length, nMl = midInit.length;
    let nKrIn = isDualSide ? corralInit.filter((c) => c._solSide !== 'O').length : 0;
    let nKrOut = isDualSide ? corralInit.length - nKrIn : 0;
    let nKrGray = isInOutGray ? corralInit.filter((c) => c.side === 'G').length : 0;
    let nKrKnown = isInOutGray ? corralInit.length - nKrGray : 0;
    let nCw = cwState.length;
    let nWAct = cwState.filter((c) => c.wall === 'W').length;
    let nBAct = cwState.filter((c) => c.wall === 'B').length;
    let nGAct = cwState.filter((c) => c.wall === 'G').length;
    let nNumAct = cwState.filter((c) => c.dir).length;
    let nClW = isMasyu ? cluesInit.filter((c) => c.t === 'W').length : 0;
    let nClB = isMasyu ? cluesInit.length - nClW : 0;
    const minCwNum = Math.max(2, Math.floor(minCastle * 0.6));

    const krOrbits = [];
    if (!symLayout) {
      for (let i = 0; i < corralInit.length; i++) krOrbits.push([i]);
    } else {
      const byF = new Map();
      for (let i = 0; i < corralInit.length; i++) byF.set(corralInit[i].r * fc + corralInit[i].c, i);
      const seenK = new Uint8Array(corralInit.length);
      for (let i = 0; i < corralInit.length; i++) {
        if (seenK[i]) continue;
        const kr = corralInit[i];
        const orb = faceOrbitKeys(symLayout, fr, fc, kr.r, kr.c)
          .map((k) => byF.get(k))
          .filter((idx) => idx !== undefined);
        for (const idx of orb) seenK[idx] = 1;
        krOrbits.push(orb);
      }
    }

    const extract = () => ({
      corral: corralInit.filter((_, i) => krAct[i]),
      clues: cluesInit.filter((_, i) => clAct[i]),
      slither: slitherInit.filter((_, i) => slAct[i]),
      midloop: midInit.filter((_, i) => mlAct[i]),
      castle: cwState.filter((c) => c.active).map(({ r, c, wall, dir, n }) => ({ r, c, wall, dir, n })),
    });

    const buildActions = () => {
      const acts = [];
      for (const idxs of krOrbits) if (krAct[idxs[0]]) acts.push({ kind: 'dropKr', idxs });
      for (let i = 0; i < cluesInit.length; i++) if (clAct[i]) acts.push({ kind: 'dropCl', i });
      for (let i = 0; i < slitherInit.length; i++) if (slAct[i]) acts.push({ kind: 'dropSl', i });
      for (let i = 0; i < midInit.length; i++) if (mlAct[i]) acts.push({ kind: 'dropMl', i });
      for (let i = 0; i < cwState.length; i++) {
        const cw = cwState[i];
        if (!cw.active) continue;
        acts.push({ kind: 'dropCw', i });
        if (cw.wall !== 'G' && cw.dir && !cw.isExt) {
          if (rand() < 0.30) acts.push({ kind: 'grayCw', i });
          acts.push({ kind: 'bareCw', i });
        }
      }
      if (targetMix) {
        return orderUnitsByMix(acts, (a) => (isHybrid
          ? (a.kind === 'dropKr' ? 'Kr' : 'Sec')
          : (a.kind === 'dropKr' ? corralInit[a.idxs[0]].side : '_')), targetMix, rand);
      }
      if (isHybrid) {
        const keyed = acts.map((a) => ({ a, k: (a.kind === 'dropKr' ? 0.15 : 0) + rand() }));
        keyed.sort((x, y) => x.k - y.k);
        return keyed.map((x) => x.a);
      }
      return shuffle(acts, rand);
    };

    const canAct = (a) => {
      if (a.kind === 'dropKr') {
        if (!krAct[a.idxs[0]] || nKr - a.idxs.length < minCorral) return false;
        if (isDualSide || isInOutGray) {
          let dIn = 0, dOut = 0, dGray = 0, dKnown = 0;
          for (const idx of a.idxs) {
            if (corralInit[idx]._solSide === 'O') dOut++;
            else dIn++;
            if (isInOutGray) {
              if (corralInit[idx].side === 'G') dGray++;
              else dKnown++;
            }
          }
          if (isDualSide && (nKrIn - dIn < 2 || nKrOut - dOut < 2)) return false;
          if (isInOutGray && (nKrGray - dGray < 2 || nKrKnown - dKnown < 2)) return false;
        }
        return true;
      }
      if (a.kind === 'dropCl') {
        if (!clAct[a.i] || nCl <= minClues) return false;
        if (!isGrayMasyu && cluesInit[a.i].t === 'W' && nClW <= 1) return false;
        if (!isGrayMasyu && cluesInit[a.i].t === 'B' && nClB <= 1) return false;
        return true;
      }
      if (a.kind === 'dropSl') return slAct[a.i] && nSl > minSlither;
      if (a.kind === 'dropMl') return mlAct[a.i] && nMl > minMid;
      if (a.kind === 'dropCw') {
        const cw = cwState[a.i];
        if (!cw.active || nCw <= minCastle) return false;
        if (cw.dir && nNumAct - 1 < minCwNum) return false;
        if (cw.wall === 'W' && nWAct <= 1) return false;
        if (cw.wall === 'B' && nBAct <= 1) return false;
        if (cw.wall !== 'G' && nGAct > Math.max(1, Math.floor((nCw - 1) * 0.25))) return false;
        return true;
      }
      if (a.kind === 'grayCw') {
        const cw = cwState[a.i];
        if (!cw.active || cw.wall === 'G' || cw.isExt || !cw.dir) return false;
        if (nGAct + 1 > Math.max(1, Math.floor(nCw * 0.25))) return false;
        if (cw.wall === 'W' && nWAct <= 1) return false;
        if (cw.wall === 'B' && nBAct <= 1) return false;
        return true;
      }
      if (a.kind === 'bareCw') {
        const cw = cwState[a.i];
        return cw.active && cw.wall !== 'G' && !cw.isExt && Boolean(cw.dir) && nNumAct - 1 >= minCwNum;
      }
      return false;
    };

    const applyAct = (a) => {
      if (a.kind === 'dropKr') {
        for (const idx of a.idxs) {
          krAct[idx] = 0; nKr--;
          if (isDualSide) { if (corralInit[idx]._solSide === 'O') nKrOut--; else nKrIn--; }
          if (isInOutGray) { if (corralInit[idx].side === 'G') nKrGray--; else nKrKnown--; }
        }
        return () => {
          for (const idx of a.idxs) {
            krAct[idx] = 1; nKr++;
            if (isDualSide) { if (corralInit[idx]._solSide === 'O') nKrOut++; else nKrIn++; }
            if (isInOutGray) { if (corralInit[idx].side === 'G') nKrGray++; else nKrKnown++; }
          }
        };
      }
      if (a.kind === 'dropCl') {
        clAct[a.i] = 0; nCl--;
        const isW = cluesInit[a.i].t === 'W';
        if (isW) nClW--; else nClB--;
        return () => { clAct[a.i] = 1; nCl++; if (isW) nClW++; else nClB++; };
      }
      if (a.kind === 'dropSl') { slAct[a.i] = 0; nSl--; return () => { slAct[a.i] = 1; nSl++; }; }
      if (a.kind === 'dropMl') { mlAct[a.i] = 0; nMl--; return () => { mlAct[a.i] = 1; nMl++; }; }
      if (a.kind === 'dropCw') {
        const cw = cwState[a.i];
        const w = cw.wall, hadDir = Boolean(cw.dir);
        cw.active = false; nCw--;
        if (w === 'W') nWAct--; else if (w === 'B') nBAct--; else nGAct--;
        if (hadDir) nNumAct--;
        return () => {
          cw.active = true; nCw++;
          if (w === 'W') nWAct++; else if (w === 'B') nBAct++; else nGAct++;
          if (hadDir) nNumAct++;
        };
      }
      if (a.kind === 'grayCw') {
        const cw = cwState[a.i];
        const prev = cw.wall;
        cw.wall = 'G';
        if (prev === 'W') nWAct--; else nBAct--;
        nGAct++;
        return () => { cw.wall = prev; if (prev === 'W') nWAct++; else nBAct++; nGAct--; };
      }
      if (a.kind === 'bareCw') {
        const cw = cwState[a.i];
        const pd = cw.dir, pn = cw.n;
        cw.dir = ''; cw.n = -1; nNumAct--;
        return () => { cw.dir = pd; cw.n = pn; nNumAct++; };
      }
      return () => {};
    };

    const compileCurrent = () => {
      const cur = extract();
      return compileK(cur.corral, cur.clues, cur.slither, cur.midloop, cur.castle);
    };
    let provedSol = p0.provedSol;
    if (p0.baseTight && !beginnerOnly) {
      ({ provedSol } = pruneRulePass(buildActions(), {
        deadline, canAct, applyAct, compileCurrent, mode: 'propagate', initProvedSol: provedSol,
      }));
    }

    if (p0.p0FastOk) {
      ({ provedSol } = pruneRulePass(buildActions(), {
        deadline, canAct, applyAct, compileCurrent, mode: 'rules', fastUpto, initProvedSol: provedSol,
      }));
    }

    const { cachedRated, provedSol: p2Sol, failed: pass2Failed } = pruneExactWithRollback({
      buildPass2Actions: buildActions,
      deadline,
      canAct,
      applyAct,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (N >= 144 ? (deepStrip ? 20 : 10)
        : deepStrip ? rem.length
          : (stripMode === 'medium' || targetTier === 'Medium') ? Math.max(4, Math.min(12, Math.ceil(rem.length * 0.40)))
            : Math.max(4, Math.min(14, Math.ceil(rem.length * 0.55)))),
      maxTries: (rem) => (N >= 144 ? Math.min(rem.length, 50) : rem.length),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'capMed',
      capMedLimit: 6,
      checkK0: true,
      initProvedSol: provedSol,
    });
    provedSol = p2Sol;

    if (pass2Failed || Date.now() >= deadline) continue;
    const fin = extract();
    if (fin.corral.length < minCorral || new Set(fin.corral.map((k) => k.n)).size < 2) continue;
    if (isMasyu) {
      const mcW = fin.clues.filter((c) => c.t === 'W').length;
      const mcB = fin.clues.length - mcW;
      if (fin.clues.length < minClues || (!isGrayMasyu && (mcW < 1 || mcB < 1))) continue;
      const ratio = fin.corral.length / fin.clues.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (isSlither) {
      if (fin.slither.length < minSlither || new Set(fin.slither.map((s) => s.n)).size < 2) continue;
      const ratio = fin.corral.length / fin.slither.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (isMidloop) {
      if (fin.midloop.length < minMid) continue;
      const ratio = fin.corral.length / fin.midloop.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (isCastle) {
      const nW = fin.castle.filter((c) => c.wall === 'W').length;
      const nB = fin.castle.filter((c) => c.wall === 'B').length;
      const nNum = fin.castle.filter((c) => c.dir).length;
      const nZero = fin.castle.filter((c) => c.dir && c.n === 0).length;
      if (fin.castle.length < minCastle || (!isGrayCastle && (nW < 1 || nB < 1)) || nNum < minCwNum) continue;
      if (nZero > Math.max(2, Math.floor(nNum * 0.30))) continue;
      const ratio = fin.corral.length / fin.castle.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (reqQuadItems > 0) {
      const mr = fr >> 1, mc = fc >> 1;
      const qCnt = [0, 0, 0, 0];
      for (const kr of fin.corral) qCnt[(kr.r >= mr ? 2 : 0) + (kr.c >= mc ? 1 : 0)]++;
      if (Math.min(...qCnt) < reqQuadItems) continue;
    }

    const P = compileK(fin.corral, fin.clues, fin.slither, fin.midloop, fin.castle);
    if (isCastle && hasInvalidCastleTile(P)) continue;

    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes, provedSol);
    if (!sol) continue;

    if (!checkHybridNecessity(P, rand)) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

