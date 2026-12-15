// Pairwise hybrid puzzle generator for Geradeweg, Shingoki, and Balance Loop
// combined with all other top-level loop families (and with each other).
import { compile, solve, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, allowedClues, allowedSlither, allowedMidloop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  checkHybridNecessity, rateMatchesTarget, verifyUniqueSolution,
  attachPuzzleMeta,
} from './core.js';
import { sampleCastleHybridTiles, hasInvalidCastleTile } from './castlewall.js';
import { allowedCorral } from './corral.js';
import { allowedGeradeweg } from './geradeweg.js';
import { allowedShingoki } from './shingoki.js';
import { allowedBalance } from './balance.js';

const VERTEX_FAMS = new Set(['masyu', 'geradeweg', 'shingoki', 'balance']);
const WB_FAMS = new Set(['masyu', 'shingoki', 'balance']);

export const PAIR_HYBRID_SPECS = {
  // Geradeweg + existing top-level families (6)
  'geradeweg-masyu': { a: 'geradeweg', b: 'masyu' },
  'geradeweg-slither': { a: 'geradeweg', b: 'slither' },
  'geradeweg-midloop': { a: 'geradeweg', b: 'midloop' },
  'geradeweg-castle': { a: 'geradeweg', b: 'castle' },
  'geradeweg-corral': { a: 'geradeweg', b: 'corral' },
  'geradeweg-full': { a: 'geradeweg', b: 'full' },
  // Shingoki + existing top-level families (6) + Geradeweg (1)
  'shingoki-masyu': { a: 'shingoki', b: 'masyu' },
  'shingoki-slither': { a: 'shingoki', b: 'slither' },
  'shingoki-midloop': { a: 'shingoki', b: 'midloop' },
  'shingoki-castle': { a: 'shingoki', b: 'castle' },
  'shingoki-corral': { a: 'shingoki', b: 'corral' },
  'shingoki-full': { a: 'shingoki', b: 'full' },
  'geradeweg-shingoki': { a: 'geradeweg', b: 'shingoki' },
  // Balance Loop + existing top-level families (6) + Geradeweg & Shingoki (2)
  'balance-masyu': { a: 'balance', b: 'masyu' },
  'balance-slither': { a: 'balance', b: 'slither' },
  'balance-midloop': { a: 'balance', b: 'midloop' },
  'balance-castle': { a: 'balance', b: 'castle' },
  'balance-corral': { a: 'balance', b: 'corral' },
  'balance-full': { a: 'balance', b: 'full' },
  'geradeweg-balance': { a: 'geradeweg', b: 'balance' },
  'shingoki-balance': { a: 'shingoki', b: 'balance' },
};

export const VERTEX_HYBRID_STYLES = new Set(Object.keys(PAIR_HYBRID_SPECS));

function extractVertexPool(fam, rows, cols, edges, empty, rand, beginnerOnly) {
  if (fam === 'masyu') {
    const { whites, blacks } = allowedClues(rows, cols, edges, empty);
    return whites.concat(blacks);
  }
  if (fam === 'geradeweg') {
    return allowedGeradeweg(rows, cols, edges).map(({ r, c, n }) => ({ r, c, n }));
  }
  if (fam === 'shingoki') {
    return allowedShingoki(rows, cols, edges);
  }
  if (fam === 'balance') {
    return allowedBalance(rows, cols, edges).map((b) => {
      const blankProb = beginnerOnly ? (b.n <= 3 ? 0.16 : 0.08) : (b.n <= 3 ? 0.30 : 0.16);
      return { r: b.r, c: b.c, t: b.t, n: rand() < blankProb ? 0 : b.n };
    });
  }
  return [];
}

/**
 * Generate one verified, human-rated pairwise hybrid puzzle for any style in `VERTEX_HYBRID_STYLES`.
 * Enforces strict mutual necessity (`checkHybridNecessity`), valid Castle Wall tiles, and target mix ratios.
 */
export function generateVertexHybridPuzzle({
  rows, cols, style, targetMix = null, rand, deadline, maxAttempts = Infinity,
  maxTierIdx, effectiveMaxTier, targetTier, wantUnsolved, allowUnsolved,
  beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const spec = PAIR_HYBRID_SPECS[style];
  if (!spec) return null;
  const { a: famA, b: famB } = spec;
  const isFull = famB === 'full';
  const isCastle = famB === 'castle';
  const isTwoVertex = VERTEX_FAMS.has(famA) && VERTEX_FAMS.has(famB);
  if (isFull && ((rows * cols) & 1)) return null;

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const pruneNodeCap = N >= 100 ? 18000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';

  const minA = isFull ? (N >= 64 ? 4 : 3) : (N >= 64 ? 3 : 2);
  const minB = isFull ? 0
    : (famB === 'slither' || famB === 'corral') ? (F >= 49 ? 4 : 3)
    : (N >= 64 ? 3 : 2);

  const aSharePref = (!isFull && targetMix && Number.isFinite(targetMix.A)) ? Math.max(0.20, Math.min(0.80, targetMix.A)) : 0.5;
  const wSharePref = (isFull && WB_FAMS.has(famA) && targetMix && Number.isFinite(targetMix.W))
    ? Math.max(0.20, Math.min(0.80, targetMix.W))
    : 0.5;
  const useTwoBucketTrack = !isFull || WB_FAMS.has(famA);
  const trackTarget = isFull ? wSharePref : aSharePref;

  const baseEmpty = !isCastle ? compile({ name: 'evh', rows, cols, clues: [], ...(isFull ? { fullBoard: true } : {}) }) : null;
  const vKey = (r, c) => r * cols + c;
  const sortV = (list) => (list.length > 1 ? list.slice().sort((x, y) => (x.r * cols + x.c) - (y.r * cols + y.c)) : list);
  const sortF = (list) => (list.length > 1 ? list.slice().sort((x, y) => (x.r * fc + x.c) - (y.r * fc + y.c)) : list);

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    let empty = baseEmpty;
    let edges = null;
    let castleInit = null;

    if (isCastle) {
      const sampled = sampleCastleHybridTiles(rows, cols, rand, {
        minCastle: minB, maxFrac: 0.18, baseFrac: 0.11, loopFill: 0.50, minLoopFrac: 0.44, name: 'evhcw',
      });
      if (!sampled) continue;
      empty = sampled.empty;
      edges = sampled.edges;
      castleInit = sampled.castleInit;
    } else if (isFull) {
      const sample = solve(empty, { limit: 1, maxNodes: 6000, rng: rand });
      if (sample.count === 0) continue;
      edges = sample.solutions[0].e;
    } else {
      const loop = randomLoop(rows, cols, rand, {
        targetFill: 0.40 + 0.20 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!loop || loop.loopCells < Math.max(12, Math.floor(N * 0.40)) || loop.emptyBorders > 0) continue;
      edges = loop.edges;
    }

    const usedV = new Set();
    if (empty.hasVoids) {
      for (let i = 0; i < empty.N; i++) if (empty.isVoid[i]) usedV.add(i);
    }

    let itemsA = [];
    let itemsB = [];

    if (isTwoVertex) {
      const rawA = extractVertexPool(famA, rows, cols, edges, empty, rand, beginnerOnly)
        .filter((it) => !usedV.has(vKey(it.r, it.c)));
      const rawB = extractVertexPool(famB, rows, cols, edges, empty, rand, beginnerOnly)
        .filter((it) => !usedV.has(vKey(it.r, it.c)));
      const mapA = new Map(rawA.map((it) => [vKey(it.r, it.c), it]));
      const mapB = new Map(rawB.map((it) => [vKey(it.r, it.c), it]));
      const allKeys = [...new Set([...mapA.keys(), ...mapB.keys()])];
      shuffle(allKeys, rand);
      for (const k of allKeys) {
        const hasA = mapA.has(k), hasB = mapB.has(k);
        if (hasA && hasB) {
          if (rand() < aSharePref) itemsA.push(mapA.get(k));
          else itemsB.push(mapB.get(k));
        } else if (hasA) {
          itemsA.push(mapA.get(k));
        } else if (hasB) {
          itemsB.push(mapB.get(k));
        }
      }
    } else {
      itemsA = extractVertexPool(famA, rows, cols, edges, empty, rand, beginnerOnly)
        .filter((it) => !usedV.has(vKey(it.r, it.c)));
      if (isFull && WB_FAMS.has(famA) && targetMix && Number.isFinite(targetMix.W)) {
        if (wSharePref < 0.42) {
          const ws = itemsA.filter((x) => x.t === 'W');
          const bs = itemsA.filter((x) => x.t === 'B');
          const keepW = ws.filter(() => rand() < 0.35);
          itemsA = bs.concat(keepW.length >= 2 ? keepW : ws.slice(0, 2));
        } else if (wSharePref > 0.58) {
          const ws = itemsA.filter((x) => x.t === 'W');
          const bs = itemsA.filter((x) => x.t === 'B');
          const keepB = bs.filter(() => rand() < 0.35);
          itemsA = ws.concat(keepB.length >= 2 ? keepB : bs.slice(0, 2));
        }
      }
      for (const it of itemsA) usedV.add(vKey(it.r, it.c));

      if (famB === 'slither') {
        itemsB = allowedSlither(rows, cols, edges, empty);
      } else if (famB === 'midloop') {
        itemsB = allowedMidloop(rows, cols, edges, empty).filter((m) => m.dir !== 'C' || !usedV.has(vKey(m.r, m.c)));
      } else if (famB === 'castle') {
        itemsB = castleInit.map(({ r, c, wall, dir, n }) => ({ r, c, wall, dir, n }));
      } else if (famB === 'corral') {
        itemsB = allowedCorral(rows, cols, edges, empty);
      }
    }

    // Pre-thin skewed mixes slightly so Beginner/Medium (which stop early) also land in extreme buckets
    if (!isFull && !isTwoVertex) {
      if (aSharePref > 0.58 && itemsB.length > minB + 1) {
        const capB = Math.max(minB + 1, Math.round(itemsA.length * ((1 - aSharePref) / aSharePref)));
        if (itemsB.length > capB) {
          shuffle(itemsB, rand);
          itemsB = itemsB.slice(0, capB);
        }
      } else if (aSharePref < 0.42 && itemsA.length > minA + 1) {
        const capA = Math.max(minA + 1, Math.round(itemsB.length * (aSharePref / (1 - aSharePref))));
        if (itemsA.length > capA) {
          shuffle(itemsA, rand);
          itemsA = itemsA.slice(0, capA);
        }
      }
    }

    if (itemsA.length < minA || itemsB.length < minB) continue;

    const units = [];
    for (const data of itemsA) {
      units.push({
        side: 'A',
        fam: famA,
        track: isFull ? (data.t === 'W' ? 0 : 1) : 0,
        subKey: WB_FAMS.has(famA) ? `A:${data.t}` : 'A',
        data,
      });
    }
    for (const data of itemsB) {
      units.push({
        side: 'B',
        fam: famB,
        track: 1,
        subKey: WB_FAMS.has(famB) ? `B:${data.t}` : 'B',
        data,
      });
    }

    const compileUnits = (subUnits) => {
      const clues = [];
      const geradeweg = [];
      const shingoki = [];
      const balance = [];
      const slither = [];
      const midloop = [];
      const castle = [];
      const corral = [];
      for (let i = 0; i < subUnits.length; i++) {
        const u = subUnits[i];
        if (u.fam === 'masyu') clues.push(u.data);
        else if (u.fam === 'geradeweg') geradeweg.push(u.data);
        else if (u.fam === 'shingoki') shingoki.push(u.data);
        else if (u.fam === 'balance') balance.push(u.data);
        else if (u.fam === 'slither') slither.push(u.data);
        else if (u.fam === 'midloop') midloop.push(u.data);
        else if (u.fam === 'castle') castle.push(u.data);
        else if (u.fam === 'corral') corral.push(u.data);
      }
      return compile({
        name,
        rows,
        cols,
        clues: sortV(clues),
        ...(geradeweg.length ? { geradeweg: sortV(geradeweg) } : {}),
        ...(shingoki.length ? { shingoki: sortV(shingoki) } : {}),
        ...(balance.length ? { balance: sortV(balance) } : {}),
        ...(slither.length ? { slither: sortF(slither) } : {}),
        ...(midloop.length ? { midloop } : {}),
        ...(castle.length ? { castle: sortV(castle) } : {}),
        ...(corral.length ? { corral: sortF(corral) } : {}),
        ...(isFull ? { fullBoard: true } : {}),
      });
    };

    const ordered = shuffle(units.slice(), rand);
    const P0 = compileUnits(ordered);
    if (isCastle && hasInvalidCastleTile(P0)) continue;
    const p0 = checkFullPoolSolvable(P0, {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const active = new Uint8Array(ordered.length).fill(1);
    let nA = itemsA.length;
    let nB = itemsB.length;
    let nT0 = 0;
    let nT1 = 0;
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i].track === 0) nT0++;
      else nT1++;
    }
    const compileCurrent = () => {
      const sub = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) sub.push(ordered[i]);
      return compileUnits(sub);
    };
    const canAct = (idx) => {
      if (!active[idx]) return false;
      return ordered[idx].side === 'A' ? nA > minA : nB > minB;
    };
    const applyAct = (idx) => {
      active[idx] = 0;
      if (ordered[idx].side === 'A') nA--;
      else nB--;
      if (ordered[idx].track === 0) nT0--;
      else nT1--;
      return () => {
        active[idx] = 1;
        if (ordered[idx].side === 'A') nA++;
        else nB++;
        if (ordered[idx].track === 0) nT0++;
        else nT1++;
      };
    };

    // Live ratio-tracking rule pass: at every drop step, pick from whichever side (track 0 vs 1)
    // is currently above `trackTarget`, walking straight down the target-ratio diagonal!
    const runDynamicRulePass = (mode, initProvedSol) => {
      if (!useTwoBucketTrack) {
        const rem = [];
        for (let i = 0; i < ordered.length; i++) if (active[i]) rem.push(i);
        shuffle(rem, rand);
        return pruneRulePass(rem, {
          deadline, canAct, applyAct, compileCurrent, mode, fastUpto, initProvedSol,
        }).provedSol;
      }
      const q0 = [], q1 = [];
      for (let i = 0; i < ordered.length; i++) {
        if (!active[i]) continue;
        if (ordered[i].track === 0) q0.push(i);
        else q1.push(i);
      }
      shuffle(q0, rand);
      shuffle(q1, rand);
      let i0 = 0, i1 = 0;
      let provedSol = initProvedSol;
      while ((i0 < q0.length || i1 < q1.length) && Date.now() < deadline) {
        const tot = nT0 + nT1;
        const curShare = tot > 0 ? nT0 / tot : 0.5;
        let pick0;
        if (i0 >= q0.length) pick0 = false;
        else if (i1 >= q1.length) pick0 = true;
        else pick0 = curShare >= trackTarget;
        const idx = pick0 ? q0[i0++] : q1[i1++];
        if (!canAct(idx)) continue;
        // Guard: don't strip an already under-represented side during fast pass once the other side is exhausted
        if (pick0 && i1 >= q1.length && curShare < trackTarget - 0.10) continue;
        if (!pick0 && i0 >= q0.length && curShare > trackTarget + 0.10) continue;
        const res = pruneRulePass([idx], {
          deadline, canAct, applyAct, compileCurrent, mode, fastUpto, initProvedSol: provedSol,
        });
        provedSol = res.provedSol;
      }
      return provedSol;
    };

    // Bresenham-interleaved Pass 2 order walking down the exact `trackTarget` diagonal
    const buildPass2Idxs = () => {
      const q0 = [], q1 = [];
      for (let i = 0; i < ordered.length; i++) {
        if (!active[i]) continue;
        if (ordered[i].track === 0) q0.push(i);
        else q1.push(i);
      }
      shuffle(q0, rand);
      shuffle(q1, rand);
      if (!useTwoBucketTrack) return shuffle(q0.concat(q1), rand);
      const out = [];
      let i0 = 0, i1 = 0, s0 = q0.length, s1 = q1.length;
      while (i0 < q0.length || i1 < q1.length) {
        const cur = (s0 + s1) > 0 ? s0 / (s0 + s1) : 0.5;
        if (i0 < q0.length && (i1 >= q1.length || cur >= trackTarget)) {
          out.push(q0[i0++]); s0--;
        } else {
          out.push(q1[i1++]); s1--;
        }
      }
      return out;
    };

    let provedSol = p0.provedSol;
    if (p0.baseTight) {
      provedSol = runDynamicRulePass('propagate', provedSol);
    }
    provedSol = runDynamicRulePass('rules', provedSol);

    const pass2 = pruneExactWithRollback({
      buildPass2Actions: buildPass2Idxs,
      deadline,
      canAct,
      applyAct,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(2, Math.min(8, Math.ceil(rem.length * 0.45)))),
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

    if (nA < minA || nB < minB) continue;
    const P = compileCurrent();
    if (isCastle && hasInvalidCastleTile(P)) continue;
    const sol = verifyUniqueSolution(P, verifyMaxNodes, provedSol);
    if (!sol) continue;

    const rated = pass2.cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { targetTier, wantUnsolved, allowUnsolved, maxTierIdx })) continue;
    if (!checkHybridNecessity(P, rand, { maxNodes: 25000 })) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
