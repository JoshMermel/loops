// Turncoat puzzle generator (pure Node/worker solution-first generator).
// Produces verified, human-rated Turncoat puzzles with Indigo Circle ('A') and Crimson Diamond ('B') badges.
// Every maximal straight segment on the loop is monochrome, and consecutive clued segments strictly alternate A-B-A-B.
import { compile, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys, tightLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const TURNCOAT_STYLES = new Set(['turncoat']);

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
];

/**
 * Generate one verified, human-rated pure Turncoat puzzle (`style: 'turncoat'`;
 * supports `layout`: `'rot180'|'mirror'|'transpose'`).
 */
export function generateTurncoatPuzzle({
  rows, cols, layout = 'none', rand, deadline, maxAttempts = Infinity,
  maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const symLayout = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;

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
