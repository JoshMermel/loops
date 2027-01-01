// Turncoat puzzle generator (pure Node/worker solution-first generator).
// Produces verified, human-rated Turncoat puzzles with Indigo Circle ('A') and Amber Diamond ('B') badges.
// Every maximal straight segment on the loop is monochrome, and consecutive clued segments strictly alternate A-B-A-B.
import { compile, solve, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys, tightLoop, shuffle,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const TURNCOAT_STYLES = new Set(['turncoat', 'turncoat-skew', 'turncoat-gray']);

const OPP = [2, 3, 0, 1];

/**
 * Trace closed loop `edges` on `rows x cols` and return its maximal straight segments that contain
 * at least one strictly interior vertex (length >= 2 edges), in cyclic order around the loop.
 */
export function extractTurncoatSegments(rows, cols, edges, grid = null) {
  const G = grid || compile({ name: 'tmp', rows, cols, clues: [] });
  const { ed, edgeA, edgeB } = G;
  const N = rows * cols;

  let startV = -1, startDir = -1;
  for (let v = 0; v < N; v++) {
    for (let d = 0; d < 4; d++) {
      const x = ed[v * 4 + d];
      if (x >= 0 && edges[x] === E_ON) { startV = v; startDir = d; break; }
    }
    if (startV >= 0) break;
  }
  if (startV < 0) return [];

  const verts = [];
  const dirs = [];
  let curV = startV, curDir = startDir;
  let guard = 0;
  do {
    verts.push(curV);
    dirs.push(curDir);
    const x = ed[curV * 4 + curDir];
    if (x < 0) return [];
    const nv = edgeA[x] === curV ? edgeB[x] : edgeA[x];
    let nd = -1;
    for (let d = 0; d < 4; d++) {
      if (d === OPP[curDir]) continue;
      const y = ed[nv * 4 + d];
      if (y >= 0 && edges[y] === E_ON) { nd = d; break; }
    }
    if (nd < 0) return [];
    curV = nv;
    curDir = nd;
    if (++guard > N + 4) return [];
  } while (curV !== startV);

  const turns = [];
  const L = verts.length;
  for (let i = 0; i < L; i++) {
    const prevDir = dirs[(i - 1 + L) % L];
    if (prevDir !== dirs[i]) turns.push(i);
  }
  if (turns.length < 4) return [];

  const segs = [];
  for (let ti = 0; ti < turns.length; ti++) {
    const a = turns[ti], b = turns[(ti + 1) % turns.length];
    const interior = [];
    let k = (a + 1) % L;
    while (k !== b) {
      const v = verts[k];
      interior.push({ r: Math.floor(v / cols), c: v % cols });
      k = (k + 1) % L;
    }
    if (interior.length) segs.push(interior);
  }
  return segs;
}

/**
 * Compute a valid Turncoat full clue pool `{ r, c, t: 'A' | 'B' }` on closed loop `edges`.
 * Uses all interior-bearing maximal straight segments (dropping one shortest segment when odd
 * so the cyclic sequence has even length >= 4 and alternates A-B-A-B cleanly).
 */
export function allowedTurncoat(rows, cols, edges, grid = null, rand = null) {
  const segs = extractTurncoatSegments(rows, cols, edges, grid);
  if (segs.length < 4) return [];
  let chosen = segs;
  if (segs.length % 2 === 1) {
    let minLen = Infinity;
    for (let i = 0; i < segs.length; i++) if (segs[i].length < minLen) minLen = segs[i].length;
    const cands = [];
    for (let i = 0; i < segs.length; i++) if (segs[i].length === minLen) cands.push(i);
    const dropIdx = rand ? cands[Math.floor(rand() * cands.length)] : cands[0];
    chosen = segs.filter((_, i) => i !== dropIdx);
  }
  if (chosen.length < 4) return [];
  const flip = rand && rand() < 0.5 ? 1 : 0;
  const out = [];
  for (let s = 0; s < chosen.length; s++) {
    const t = ((s + flip) & 1) === 0 ? 'A' : 'B';
    for (const pt of chosen[s]) out.push({ r: pt.r, c: pt.c, t });
  }
  out.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
  return out;
}

const TC_CORE_RULES = [
  'tcAdjOpposite', 'tcOppositeBlocker', 'tcNoSameTurn',
  'tcSameAdjBridge', 'tcOneSidedAxis',
  'tcColorCorridor', 'tcAxisColorReach', 'tcColorReach',
  'tcShaftBudget',
];

const TC_GRAY_TYPE_RULES = [
  'tcGraySameSeg', 'tcGrayPathTurn', 'tcGrayAdjAxis', 'tcGrayOneColor', 'tcGrayColorReach',
];

const TC_GRAY_MED_PLUS_RULES = [
  'tcGrayAdjAxis', 'tcGrayOneColor', 'tcGrayColorReach',
];

/**
 * Generate one verified, human-rated Gray Turncoat puzzle (`style: 'turncoat-gray'`, ~1/3 gray):
 * starts from a freshly generated regular or skewed Turncoat base (preferring leaner badge counts),
 * turns ~1/3 of badges gray while keeping the loop solution unique (preserving >= 2 colored badges),
 * then rates and verifies it (requiring >= 2 Medium+ gray type deductions on Hard/Expert).
 */
function generateGrayTurncoatPuzzle({
  rows, cols, rand, deadline, maxAttempts,
  maxTierIdx, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, verifyMaxNodes, name,
}) {
  const targetFrac = 0.34;
  const N = rows * cols;
  const pruneNodeCap = N >= 120 ? 22000 : N >= 80 ? 15000 : 14000;
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileTC = (turncoat) => compile({ name, rows, cols, clues: [], turncoat });
  const isEasyTarget = beginnerOnly || targetTier === 'Beginner';
  const isMedTarget = mediumOnly || targetTier === 'Medium';
  // Prefer fewer badges on regular bases (and trim the densest skewed boards on >= 8x8)
  const regBadgeCap = N >= 64
    ? (isEasyTarget ? Math.round(N * 0.34) : isMedTarget ? Math.round(N * 0.30) : Math.round(N * 0.285))
    : Infinity;
  const skewBadgeCap = N >= 64 ? Math.round(N * 0.33) : Infinity;

  const hasGrayTypeFires = (rated) => {
    if (wantUnsolved) return true;
    const counts = rated.counts || {};
    if (rated.tier === 'Hard' && ((counts.imagineLocal || 0) + (counts.imagineTrace || 0) > 0)) {
      return false;
    }
    if (rated.tier === 'Hard' || rated.tier === 'Expert') {
      let medG = 0;
      for (let i = 0; i < TC_GRAY_MED_PLUS_RULES.length; i++) {
        medG += counts[TC_GRAY_MED_PLUS_RULES[i]] || 0;
      }
      return medG >= 2;
    }
    for (let i = 0; i < TC_GRAY_TYPE_RULES.length; i++) {
      if (counts[TC_GRAY_TYPE_RULES[i]] > 0) return true;
    }
    return false;
  };

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    // Mix skewed and regular bases on >= 8x8 (skewed bases boost color-alternation tension)
    const useSkew = N >= 64 && !isEasyTarget && rand() < (isMedTarget ? 0.35 : 0.45);

    // Pick a base colored tier slightly easier than targetTier since hiding colors shifts puzzles up ~1 tier
    let baseTarget = null;
    let baseBeg = false, baseMed = false, baseEffMax = 2;
    if (isEasyTarget) {
      baseTarget = 'Beginner'; baseBeg = true; baseEffMax = 0;
    } else if (isMedTarget) {
      baseTarget = rand() < 0.65 ? 'Beginner' : 'Medium';
      baseBeg = baseTarget === 'Beginner';
      baseMed = baseTarget === 'Medium';
      baseEffMax = baseBeg ? 0 : 1;
    } else if (targetTier === 'Hard') {
      const u = rand();
      baseTarget = u < 0.30 ? 'Beginner' : u < 0.80 ? 'Medium' : 'Hard';
      baseBeg = baseTarget === 'Beginner';
      baseMed = baseTarget === 'Medium';
      baseEffMax = baseBeg ? 0 : baseMed ? 1 : 2;
    } else {
      const u = rand();
      baseTarget = u < 0.5 ? 'Medium' : 'Hard';
      baseMed = baseTarget === 'Medium';
      baseEffMax = baseMed ? 1 : 2;
    }

    const baseDeadline = Number.isFinite(deadline) ? Math.min(deadline, Date.now() + 2500) : Infinity;
    const base = generateTurncoatPuzzle({
      rows, cols, style: useSkew ? 'turncoat-skew' : 'turncoat', layout: 'none', rand,
      deadline: baseDeadline, maxAttempts: 45,
      maxTierIdx: baseEffMax, effectiveMaxTier: baseEffMax, targetTier: baseTarget,
      wantUnsolved: false, allowUnsolved: false,
      beginnerOnly: baseBeg, mediumOnly: baseMed,
      stripMode: (!useSkew && !isEasyTarget) ? 'deep' : 'normal',
      verifyMaxNodes, name,
    });
    if (!base || !base.turncoat || base.turncoat.length < 4) continue;
    const badgeCap = useSkew ? skewBadgeCap : regBadgeCap;
    if (base.turncoat.length > badgeCap) continue;

    // Turn badges gray while keeping the loop unique and retaining >= 2 colored badges
    const tc = base.turncoat.map((c) => ({ r: c.r, c: c.c, t: c.t }));
    const maxGray = Math.max(0, tc.length - 2);
    const wantGray = Math.min(maxGray, Math.max(2, Math.round(tc.length * targetFrac)));
    const minGray = Math.min(maxGray, Math.max(2, Math.floor(tc.length * targetFrac * 0.72)));
    if (wantGray < 2) continue;

    const order = tc.map((_, i) => i);
    shuffle(order, rand);
    let gCount = 0;
    for (let oi = 0; oi < order.length && gCount < wantGray && Date.now() < deadline; oi++) {
      const idx = order[oi];
      const prev = tc[idx].t;
      tc[idx].t = 'G';
      const exact = solve(compileTC(sortCell(tc)), { limit: 2, maxNodes: pruneNodeCap });
      if (!exact.exceeded && exact.count === 1) gCount++;
      else tc[idx].t = prev;
    }
    if (gCount < minGray || Date.now() >= deadline) continue;

    const P = compileTC(sortCell(tc));
    const rated = rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;
    if (!hasGrayTypeFires(rated)) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;
    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

/**
 * Generate one verified, human-rated skewed Turncoat puzzle (`style: 'turncoat-skew'`).
 * Produces clue-capped (`<= 22` on 8x8) boards with `>= 2.0x` (preferring `>= 2.3x`) symbol skew,
 * randomly assigning circles ('A') or diamonds ('B') as the majority symbol.
 */
function generateSkewedTurncoatPuzzle({
  rows, cols, rand, deadline, maxAttempts,
  maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 120 ? 22000 : N >= 80 ? 15000 : 12000;
  const skewMaxClues = N >= 100 ? 32 : N >= 64 ? 22 : 14;
  const minMinority = N >= 64 ? 3 : 2;
  const minRatio = 2.0;
  const preferRatio = 2.3;
  const maxSegs = N >= 100 ? 20 : N >= 64 ? 14 : 10;

  const emptyGrid = compile({ name: 'tmp', rows, cols, clues: [] });
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileTC = (turncoat) => compile({ name, rows, cols, clues: [], turncoat });
  const hasCoreFires = (rated) => {
    if (wantUnsolved) return true;
    const counts = rated.counts || {};
    for (let i = 0; i < TC_CORE_RULES.length; i++) if (counts[TC_CORE_RULES[i]] > 0) return true;
    return false;
  };

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loopOpts = {
      targetFill: 0.48 + 0.28 * rand(),
      steps: Math.max(220, fr * fc * 28),
    };
    const loop = rand() < 0.65
      ? tightLoop(rows, cols, rand)
      : randomLoop(rows, cols, rand, loopOpts);
    if (!loop || loop.loopCells < Math.max(14, Math.floor(N * 0.53)) || loop.emptyBorders > 0) continue;

    const rawSegs = extractTurncoatSegments(rows, cols, loop.edges, emptyGrid);
    if (rawSegs.length < 4) continue;

    // When odd, drop the shortest segment that maximizes parity imbalance between even & odd segments.
    let chosenSegs = rawSegs;
    if (rawSegs.length % 2 === 1) {
      let bestDrop = -1, bestScore = -1;
      for (let i = 0; i < rawSegs.length; i++) {
        if (rawSegs[i].length > 2) continue;
        const cand = rawSegs.filter((_, j) => j !== i);
        let s0 = 0, s1 = 0;
        for (let j = 0; j < cand.length; j++) if ((j & 1) === 0) s0 += cand[j].length; else s1 += cand[j].length;
        const score = Math.abs(s0 - s1) - rawSegs[i].length * 0.5;
        if (score > bestScore) { bestScore = score; bestDrop = i; }
      }
      if (bestDrop < 0) continue;
      chosenSegs = rawSegs.filter((_, i) => i !== bestDrop);
    }
    const segCount = chosenSegs.length;
    if (segCount < 4 || segCount > maxSegs) continue;

    let s0 = 0, s1 = 0;
    for (let s = 0; s < segCount; s++) if ((s & 1) === 0) s0 += chosenSegs[s].length; else s1 += chosenSegs[s].length;
    const halfSegs = segCount / 2;
    const heavyParity = s0 >= s1 ? 0 : 1;
    const heavySum = Math.max(s0, s1);
    if (heavySum / halfSegs < 2.1) continue;

    // Randomly make circles ('A') or diamonds ('B') the majority symbol.
    const majType = rand() < 0.5 ? 'A' : 'B';
    const minType = majType === 'A' ? 'B' : 'A';
    const tcInit = [];
    const segOfClue = [];
    const segActive = new Int16Array(segCount);
    const segColor = new Uint8Array(segCount);
    for (let s = 0; s < segCount; s++) {
      const isMaj = (s & 1) === heavyParity;
      segColor[s] = isMaj ? 0 : 1;
      const t = isMaj ? majType : minType;
      for (const pt of chosenSegs[s]) {
        tcInit.push({ r: pt.r, c: pt.c, t });
        segOfClue.push(s);
        segActive[s]++;
      }
    }

    const exact0 = solve(compileTC(sortCell(tcInit)), { limit: 2, maxNodes: pruneNodeCap });
    if (exact0.exceeded || exact0.count !== 1) continue;

    const active = new Uint8Array(tcInit.length).fill(1);
    const alternationHolds = () => {
      let first = -1, prev = -1, count = 0;
      for (let s = 0; s < segCount; s++) {
        if (segActive[s] <= 0) continue;
        const col = segColor[s];
        if (first < 0) first = col;
        else if (col === prev) return false;
        prev = col;
        count++;
      }
      return count >= 4 && first !== prev;
    };
    const snapshotActive = () => {
      const cur = [];
      let nMaj = 0, nMin = 0;
      for (let i = 0; i < tcInit.length; i++) {
        if (!active[i]) continue;
        const it = tcInit[i];
        if (it.t === majType) nMaj++; else nMin++;
        cur.push(it);
      }
      return { clues: sortCell(cur), nMaj, nMin, total: nMaj + nMin };
    };
    const isUniqueNow = () => {
      const cur = [];
      for (let i = 0; i < tcInit.length; i++) if (active[i]) cur.push(tcInit[i]);
      const r = solve(compileTC(sortCell(cur)), { limit: 2, maxNodes: pruneNodeCap });
      return !r.exceeded && r.count === 1;
    };

    // Phase 1: Prune minority clues down to the leanest unique set.
    const minIdxs = [];
    for (let i = 0; i < tcInit.length; i++) if (tcInit[i].t === minType) minIdxs.push(i);
    shuffle(minIdxs, rand);
    for (const i of minIdxs) {
      if (Date.now() >= deadline) break;
      const s = segOfClue[i];
      if (segActive[s] <= 1) continue;
      active[i] = 0; segActive[s]--;
      if (!alternationHolds() || !isUniqueNow()) { active[i] = 1; segActive[s]++; }
    }
    if (Date.now() >= deadline) break;

    // Phase 2: Drop adjacent single-clue (1-min, 1-maj) segment pairs to trim minority count further.
    for (let round = 0; round < 3 && Date.now() < deadline; round++) {
      const singleIdxOfSeg = new Int32Array(segCount).fill(-1);
      for (let i = 0; i < tcInit.length; i++) {
        if (!active[i]) continue;
        const s = segOfClue[i];
        if (segActive[s] === 1) singleIdxOfSeg[s] = i;
      }
      const activeSegs = [];
      for (let s = 0; s < segCount; s++) if (segActive[s] > 0) activeSegs.push(s);
      if (activeSegs.length <= 4) break;
      const pairs = [];
      for (let j = 0; j < activeSegs.length; j++) {
        const sA = activeSegs[j], sB = activeSegs[(j + 1) % activeSegs.length];
        if (singleIdxOfSeg[sA] >= 0 && singleIdxOfSeg[sB] >= 0) {
          pairs.push([singleIdxOfSeg[sA], singleIdxOfSeg[sB], sA, sB]);
        }
      }
      shuffle(pairs, rand);
      let dropped = false;
      for (const [iA, iB, sA, sB] of pairs) {
        if (Date.now() >= deadline) break;
        if (!active[iA] || !active[iB]) continue;
        active[iA] = 0; active[iB] = 0; segActive[sA]--; segActive[sB]--;
        if (alternationHolds() && isUniqueNow()) dropped = true;
        else { active[iA] = 1; active[iB] = 1; segActive[sA]++; segActive[sB]++; }
      }
      if (!dropped) break;
    }
    if (Date.now() >= deadline) break;

    // Phase 3: Prune majority clues down to clue cap, collecting valid skewed snapshots along the way.
    const snapshots = [];
    const recordIfValid = () => {
      const snap = snapshotActive();
      if (snap.total <= skewMaxClues && snap.nMin >= minMinority && snap.nMaj >= snap.nMin * minRatio) {
        snapshots.push(snap);
      }
      return snap;
    };
    let curSnap = recordIfValid();

    const majIdxs = [];
    for (let i = 0; i < tcInit.length; i++) if (active[i] && tcInit[i].t === majType) majIdxs.push(i);
    shuffle(majIdxs, rand);

    for (const i of majIdxs) {
      if (Date.now() >= deadline) break;
      // Stop once further drops would break the minimum 2.0x ratio.
      if (curSnap.nMaj - 1 < curSnap.nMin * minRatio) break;
      const s = segOfClue[i];
      if (segActive[s] <= 1) continue;
      active[i] = 0; segActive[s]--;
      if (alternationHolds() && isUniqueNow()) {
        curSnap = recordIfValid();
      } else {
        active[i] = 1; segActive[s]++;
      }
    }
    if (!snapshots.length || Date.now() >= deadline) continue;

    // Pick the best snapshot for the requested tier:
    // - Beginner/Medium: scan from fuller -> leaner, stopping once difficulty exceeds effectiveMaxTier.
    // - Hard/Expert/Expert+/any: prefer leanest >= 2.3x snapshot, then leanest >= 2.0x, walking back if over-tiered.
    const wantEasy = beginnerOnly || mediumOnly || targetTier === 'Beginner' || targetTier === 'Medium';
    let chosen = null;
    if (wantEasy) {
      let best = null;
      for (let k = 0; k < snapshots.length && Date.now() < deadline; k++) {
        const snap = snapshots[k];
        const P = compileTC(snap.clues);
        const rated = rate(P);
        if (rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier }) && hasCoreFires(rated)) {
          best = { P, rated, snap };
          // Keep going one or two steps only if we can improve skew ratio or trim near the cap.
          if (snap.nMaj >= snap.nMin * preferRatio && snap.total <= skewMaxClues - 1) break;
        }
        const tIdx = rated.solved ? TIERS.indexOf(rated.tier) : TIERS.length;
        if (tIdx > effectiveMaxTier) break;
      }
      chosen = best;
    } else {
      // Order snapshots: leanest >= preferRatio first, then remaining from leanest to fullest.
      const order = [];
      for (let k = snapshots.length - 1; k >= 0; k--) {
        if (snapshots[k].nMaj >= snapshots[k].nMin * preferRatio) order.push(k);
      }
      for (let k = snapshots.length - 1; k >= 0; k--) {
        if (snapshots[k].nMaj < snapshots[k].nMin * preferRatio) order.push(k);
      }
      for (let oi = 0; oi < order.length && oi < 5 && Date.now() < deadline; oi++) {
        const snap = snapshots[order[oi]];
        const P = compileTC(snap.clues);
        const rated = rate(P);
        if (rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier }) && hasCoreFires(rated)) {
          chosen = { P, rated, snap };
          break;
        }
      }
    }
    if (!chosen) continue;

    const sol = verifyUniqueSolution(chosen.P, verifyMaxNodes);
    if (!sol) continue;
    return attachPuzzleMeta(chosen.P, sol, chosen.rated);
  }
  return null;
}

/**
 * Generate one verified, human-rated pure Turncoat puzzle (`style: 'turncoat' | 'turncoat-skew'`;
 * supports `layout`: `'rot180'|'mirror'|'transpose'` for `'turncoat'`).
 */
export function generateTurncoatPuzzle({
  rows, cols, style = 'turncoat', layout = 'none', rand, deadline, maxAttempts = Infinity,
  maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const symLayout = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;

  if (style === 'turncoat-skew') {
    if (symLayout) return null;
    return generateSkewedTurncoatPuzzle({
      rows, cols, rand, deadline, maxAttempts,
      maxTierIdx, effectiveMaxTier, targetTier,
      wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, verifyMaxNodes, name,
    });
  }
  if (style === 'turncoat-gray') {
    if (symLayout) return null;
    return generateGrayTurncoatPuzzle({
      rows, cols, rand, deadline, maxAttempts,
      maxTierIdx, targetTier,
      wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, verifyMaxNodes, name,
    });
  }

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 120 ? 22000 : N >= 80 ? 15000 : 12000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Expert' || targetTier === 'Hard';
  const minClues = N >= 120 ? 14 : N >= 64 ? 6 : 4;
  const minEach = N >= 120 ? 6 : N >= 64 ? 3 : 2;
  const maxClues = beginnerOnly ? Math.floor(N * 0.48) : mediumOnly ? Math.floor(N * 0.42) : Math.floor(N * 0.36);

  const emptyGrid = compile({ name: 'tmp', rows, cols, clues: [] });
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileTC = (turncoat) => compile({ name, rows, cols, clues: [], turncoat });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loopOpts = {
      targetFill: 0.42 + 0.26 * rand(),
      steps: Math.max(200, fr * fc * 28),
    };
    const tightProb = N >= 100 ? 1.0 : N >= 64 ? 0.78 : 0.55;
    const loop = symLayout
      ? randomSymmetricLoop(rows, cols, rand, symLayout, loopOpts)
      : (rand() < tightProb ? tightLoop(rows, cols, rand) : randomLoop(rows, cols, rand, loopOpts));
    if (!loop || loop.loopCells < Math.max(14, Math.floor(N * 0.55)) || loop.emptyBorders > 0) continue;

    const rawSegs = extractTurncoatSegments(rows, cols, loop.edges, emptyGrid);
    if (rawSegs.length < 4) continue;
    let chosenSegs = rawSegs;
    if (rawSegs.length % 2 === 1) {
      if (symLayout || N >= 100) continue; // symmetric & big boards keep full even segment coverage
      let minLen = Infinity;
      for (let i = 0; i < rawSegs.length; i++) if (rawSegs[i].length < minLen) minLen = rawSegs[i].length;
      const cands = [];
      for (let i = 0; i < rawSegs.length; i++) if (rawSegs[i].length === minLen) cands.push(i);
      const dropIdx = cands[Math.floor(rand() * cands.length)];
      chosenSegs = rawSegs.filter((_, i) => i !== dropIdx);
    }
    if (chosenSegs.length < 4) continue;

    const segCount = chosenSegs.length;
    const flip = rand() < 0.5 ? 1 : 0;
    const tcInit = [];
    const segOfClue = [];
    const segActive = new Int16Array(segCount);
    const segColor = new Uint8Array(segCount);
    for (let s = 0; s < segCount; s++) {
      const col = (s + flip) & 1;
      segColor[s] = col;
      const t = col === 0 ? 'A' : 'B';
      for (const pt of chosenSegs[s]) {
        tcInit.push({ r: pt.r, c: pt.c, t });
        segOfClue.push(s);
        segActive[s]++;
      }
    }
    if (tcInit.length < minClues) continue;

    const byCell = new Map();
    for (let i = 0; i < tcInit.length; i++) byCell.set(tcInit[i].r * cols + tcInit[i].c, i);
    const seenOrbit = new Uint8Array(tcInit.length);
    const units = [];
    let symBroken = false;
    for (let i = 0; i < tcInit.length; i++) {
      if (seenOrbit[i]) continue;
      const s = tcInit[i];
      const idxs = [];
      if (symLayout) {
        for (const ck of clueOrbitKeys(symLayout, rows, cols, s.r, s.c)) {
          const j = byCell.get(ck);
          if (j === undefined) { symBroken = true; break; }
          if (!seenOrbit[j]) { seenOrbit[j] = 1; idxs.push(j); }
        }
        if (symBroken) break;
      } else {
        seenOrbit[i] = 1;
        idxs.push(i);
      }
      const onBorder = s.r === 0 || s.r === rows - 1 || s.c === 0 || s.c === cols - 1;
      const bias = onBorder ? 0.16 : 0.0;
      if (idxs.length) units.push({ idxs, bias, key: rand() * 0.55 + bias });
    }
    if (symBroken) continue;
    units.sort((a, b) => a.key - b.key);

    const p0 = checkFullPoolSolvable(compileTC(sortCell(tcInit)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const activeU = new Uint8Array(units.length).fill(1);
    let activeCount = tcInit.length;

    const alternationHolds = () => {
      let first = -1, prev = -1, count = 0;
      for (let s = 0; s < segCount; s++) {
        if (segActive[s] <= 0) continue;
        const col = segColor[s];
        if (first < 0) first = col;
        else if (col === prev) return false;
        prev = col;
        count++;
      }
      return count >= 4 && first !== prev;
    };

    const compileCurrent = () => {
      const cur = [];
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui]) continue;
        for (const idx of units[ui].idxs) cur.push(tcInit[idx]);
      }
      return compileTC(sortCell(cur));
    };

    // An action is either a single unit index `ui`, or (for non-symmetric boards) a pair `[ui1, ui2]`
    // of adjacent single-clue segments so dropping both preserves cyclic A-B-A-B alternation on `loop.edges`!
    const canAct = (act) => {
      const list = Array.isArray(act) ? act : [act];
      let dropN = 0;
      for (let k = 0; k < list.length; k++) {
        const ui = list[k];
        if (!activeU[ui]) return false;
        dropN += units[ui].idxs.length;
      }
      if (activeCount - dropN < minClues) return false;
      for (let k = 0; k < list.length; k++) {
        for (const idx of units[list[k]].idxs) segActive[segOfClue[idx]]--;
      }
      const ok = alternationHolds();
      for (let k = 0; k < list.length; k++) {
        for (const idx of units[list[k]].idxs) segActive[segOfClue[idx]]++;
      }
      return ok;
    };

    const applyAct = (act) => {
      const list = Array.isArray(act) ? act : [act];
      let dropN = 0;
      for (let k = 0; k < list.length; k++) {
        const ui = list[k];
        activeU[ui] = 0;
        dropN += units[ui].idxs.length;
        for (const idx of units[ui].idxs) segActive[segOfClue[idx]]--;
      }
      activeCount -= dropN;
      return () => {
        for (let k = 0; k < list.length; k++) {
          const ui = list[k];
          activeU[ui] = 1;
          for (const idx of units[ui].idxs) segActive[segOfClue[idx]]++;
        }
        activeCount += dropN;
      };
    };

    const buildSingleUnits = (reOrder) => {
      const rem = [];
      for (let ui = 0; ui < units.length; ui++) if (activeU[ui]) rem.push(ui);
      if (!reOrder) { rem.reverse(); return rem; }
      return rem
        .map((ui) => ({ ui, key: rand() * 0.55 + units[ui].bias }))
        .sort((a, b) => b.key - a.key)
        .map((x) => x.ui);
    };

    const buildPairActions = () => {
      if (symLayout) return [];
      // Map each currently active single-clue segment to its lone active unit index
      const singleUnitOfSeg = new Int32Array(segCount).fill(-1);
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui] || units[ui].idxs.length !== 1) continue;
        const s = segOfClue[units[ui].idxs[0]];
        if (segActive[s] === 1) singleUnitOfSeg[s] = ui;
      }
      const activeSegs = [];
      for (let s = 0; s < segCount; s++) if (segActive[s] > 0) activeSegs.push(s);
      if (activeSegs.length <= 4) return [];
      const pairs = [];
      for (let i = 0; i < activeSegs.length; i++) {
        const s1 = activeSegs[i];
        const s2 = activeSegs[(i + 1) % activeSegs.length];
        if (singleUnitOfSeg[s1] >= 0 && singleUnitOfSeg[s2] >= 0) {
          pairs.push({ act: [singleUnitOfSeg[s1], singleUnitOfSeg[s2]], key: rand() });
        }
      }
      pairs.sort((a, b) => b.key - a.key);
      return pairs.map((p) => p.act);
    };

    const buildAllActions = (reOrder) => [...buildSingleUnits(reOrder), ...buildPairActions()];

    if (p0.baseTight) {
      pruneRulePass(buildSingleUnits(false), {
        deadline, canAct, applyAct, compileCurrent, mode: 'propagate',
      });
    }
    pruneRulePass(buildAllActions(true), {
      deadline, canAct, applyAct, compileCurrent, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: () => buildAllActions(true),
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
    });

    if (Date.now() >= deadline) break;
    const fin = [];
    let aCount = 0, bCount = 0;
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) {
        const it = tcInit[idx];
        if (it.t === 'A') aCount++; else bCount++;
        fin.push(it);
      }
    }
    if (fin.length < minClues || fin.length > maxClues || aCount < minEach || bCount < minEach) continue;

    const P = compileTC(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Anti-degenerate guard: ensure Turncoat's monochrome/alternation mechanics actually fire
    const counts = rated.counts || {};
    let coreFires = 0;
    for (let i = 0; i < TC_CORE_RULES.length; i++) coreFires += counts[TC_CORE_RULES[i]] || 0;
    if (coreFires === 0 && !wantUnsolved) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
