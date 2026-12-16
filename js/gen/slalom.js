// Slalom (Suraromu) puzzle generator (pure Node-side solution-first + CEGIS generator).
import { compile, solve, E_ON, DR, DC } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  BEGINNER_UPTO, MEDIUM_UPTO,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const SLALOM_STYLES = new Set(['slalom']);

/**
 * Sample a random low-chord cycle on `rows x cols` touching all 4 board borders.
 * Allowing 1..maxChords parallel touches creates open rooms & turns while keeping CEGIS
 * counterexample block placement fast and clean.
 */
function sampleSlalomCycle(rows, cols, rand, minLen, maxChords = 4) {
  const N = rows * cols;
  for (let t = 0; t < 300; t++) {
    const start = (rand() * N) | 0;
    const inC = new Uint8Array(N);
    const path = [start];
    inC[start] = 1;
    let cur = start, closed = false, chords = 0;
    for (let step = 0; step < N; step++) {
      const r = (cur / cols) | 0, c = cur % cols;
      const c1 = [], c2 = [];
      let closeCell = -1;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nb = nr * cols + nc;
        if (inC[nb]) continue;
        let adj = 0, touchesStart = false;
        for (let dd = 0; dd < 4; dd++) {
          const rr = nr + DR[dd], cc = nc + DC[dd];
          if (rr >= 0 && rr < rows && cc >= 0 && cc < cols && inC[rr * cols + cc]) {
            adj++;
            if (rr * cols + cc === start) touchesStart = true;
          }
        }
        if (adj === 1) c1.push(nb);
        else if (adj === 2 && touchesStart && path.length >= minLen - 1) closeCell = nb;
        else if (adj === 2 && !touchesStart && chords < maxChords) c2.push(nb);
      }
      if (closeCell >= 0) { path.push(closeCell); closed = true; break; }
      let nxt = -1;
      if (c2.length && (!c1.length || rand() < 0.25)) { nxt = c2[(rand() * c2.length) | 0]; chords++; }
      else if (c1.length) nxt = c1[(rand() * c1.length) | 0];
      if (nxt < 0) break;
      inC[nxt] = 1; path.push(nxt); cur = nxt;
    }
    if (!closed || path.length < minLen) continue;
    let minR = rows, maxR = -1, minC = cols, maxC = -1;
    for (let i = 0; i < path.length; i++) {
      const r = (path[i] / cols) | 0, c = path[i] % cols;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
    }
    if (minR > 0 || maxR < rows - 1 || minC > 0 || maxC < cols - 1) continue;
    if (rand() < 0.5) path.reverse();
    const onLoop = new Uint8Array(N);
    const straightAxis = new Uint8Array(N);
    const edges = new Uint8Array(2 * N);
    const L = path.length;
    for (let k = 0; k < L; k++) {
      const p = path[(k - 1 + L) % L], u = path[k], n = path[(k + 1) % L];
      onLoop[u] = 1;
      const pr = (p / cols) | 0, ur = (u / cols) | 0, nr = (n / cols) | 0;
      const pc = p % cols, uc = u % cols, nc = n % cols;
      if (pr === ur && ur === nr) straightAxis[u] = 1;
      else if (pc === uc && uc === nc) straightAxis[u] = 2;
      const a = Math.min(u, n), b = Math.max(u, n);
      edges[b - a === 1 ? 2 * a : 2 * a + 1] = E_ON;
    }
    return { cyc: path, onLoop, straightAxis, edges };
  }
  return null;
}

/** Generate one verified, human-rated pure Slalom puzzle. */
export function generateSlalomPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 64 ? 10000 : 20000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minGates = N >= 64 ? 4 : 3;
  const minLabels = deepStrip ? 1 : 2;
  const maxGateLen = N >= 64 ? 6 : 4;
  const minLen = N >= 64 ? 24 : Math.max(12, Math.floor(N * 0.42));

  const compileSl = (slalom) => compile({ name, rows, cols, clues: [], slalom });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const maxChords = deepStrip ? (3 + ((rand() * 4) | 0)) : (1 + ((rand() * 4) | 0));
    const info = sampleSlalomCycle(rows, cols, rand, minLen, maxChords);
    if (!info) continue;
    const { cyc, onLoop, straightAxis, edges } = info;

    const offCells = [];
    for (let u = 0; u < N; u++) if (!onLoop[u]) offCells.push(u);
    if (offCells.length < 4) continue;
    for (let i = offCells.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = offCells[i]; offCells[i] = offCells[j]; offCells[j] = tmp;
    }

    // 1. Seed ~35-50% of off-loop cells as initial black blocks, then use CEGIS (counterexample-guided
    //    block placement) to add ONLY the exact surgical blocks needed to kill alternative solutions!
    const isBlock = new Uint8Array(N);
    const initFrac = 0.35 + 0.18 * rand();
    const initB = Math.min(offCells.length, Math.max(4, Math.round(offCells.length * initFrac)));
    for (let i = 0; i < initB; i++) isBlock[offCells[i]] = 1;

    // Stable random tie-break per cell so gate ordering/selection stays deterministic across pruning probes
    const cellOrder = new Float64Array(N);
    for (let u = 0; u < N; u++) cellOrder[u] = rand();

    const buildFromState = (dropBlockSet = null, dropGateSet = null, dropLabelSet = null) => {
      const blk = isBlock.slice();
      if (dropBlockSet) for (const u of dropBlockSet) blk[u] = 0;

      const candGates = [];
      for (let r = 1; r <= rows - 2; r++) {
        let c = 0;
        while (c < cols) {
          if (blk[r * cols + c]) { c++; continue; }
          const c0 = c;
          let hits = 0, cc = -1, bad = false;
          while (c < cols && !blk[r * cols + c]) {
            const u = r * cols + c;
            if (onLoop[u]) { hits++; if (straightAxis[u] !== 2) bad = true; cc = u; }
            c++;
          }
          const len = c - c0;
          if (!bad && hits === 1 && len >= 1 && len <= maxGateLen) {
            const lb = c0 > 0 && blk[r * cols + c0 - 1] ? r * cols + c0 - 1 : -1;
            const rb = c < cols && blk[r * cols + c] ? r * cols + c : -1;
            if (lb >= 0 || rb >= 0) candGates.push({ r, c: c0, t: 'H', len, crossCell: cc, lb, rb });
          }
        }
      }
      for (let c = 1; c <= cols - 2; c++) {
        let r = 0;
        while (r < rows) {
          if (blk[r * cols + c]) { r++; continue; }
          const r0 = r;
          let hits = 0, cc = -1, bad = false;
          while (r < rows && !blk[r * cols + c]) {
            const u = r * cols + c;
            if (onLoop[u]) { hits++; if (straightAxis[u] !== 1) bad = true; cc = u; }
            r++;
          }
          const len = r - r0;
          if (!bad && hits === 1 && len >= 1 && len <= maxGateLen) {
            const lb = r0 > 0 && blk[(r0 - 1) * cols + c] ? (r0 - 1) * cols + c : -1;
            const rb = r < rows && blk[r * cols + c] ? r * cols + c : -1;
            if (lb >= 0 || rb >= 0) candGates.push({ r: r0, c, t: 'V', len, crossCell: cc, lb, rb });
          }
        }
      }
      candGates.sort((a, b) => ((b.len >= 2 ? 0.5 : 0) + cellOrder[b.crossCell]) - ((a.len >= 2 ? 0.5 : 0) + cellOrder[a.crossCell]));
      const gUsed = new Uint8Array(N);
      const chosen = [];
      for (let i = 0; i < candGates.length && chosen.length < 9; i++) {
        const g = candGates[i];
        if (dropGateSet && dropGateSet.has(g.crossCell)) continue;
        let ov = false;
        for (let s = 0; s < g.len; s++) {
          if (gUsed[(g.r + (g.t === 'V' ? s : 0)) * cols + (g.c + (g.t === 'H' ? s : 0))]) { ov = true; break; }
        }
        if (ov) continue;
        for (let s = 0; s < g.len; s++) {
          gUsed[(g.r + (g.t === 'V' ? s : 0)) * cols + (g.c + (g.t === 'H' ? s : 0))] = 1;
        }
        chosen.push(g);
      }
      if (chosen.length < minGates) return null;

      // Stable origin selection: first cycle vertex not inside any chosen gate
      let oCell = -1;
      for (let i = 0; i < cyc.length; i++) {
        if (!gUsed[cyc[i]]) { oCell = cyc[i]; break; }
      }
      if (oCell < 0) return null;

      const oPos = cyc.indexOf(oCell);
      const cmap = new Map();
      for (let gi = 0; gi < chosen.length; gi++) cmap.set(chosen[gi].crossCell, gi);
      let ord = 0;
      for (let s = 1; s < cyc.length; s++) {
        const gi = cmap.get(cyc[(oPos + s) % cyc.length]);
        if (gi !== undefined) chosen[gi].order = ++ord;
      }
      if (ord !== chosen.length) return null;

      const blkMap = new Map();
      for (let u = 0; u < N; u++) {
        if (blk[u]) blkMap.set(u, { r: (u / cols) | 0, c: u % cols, t: 'B', dir: '', n: 0 });
      }
      let labeled = 0;
      for (let gi = 0; gi < chosen.length; gi++) {
        const g = chosen[gi];
        if (dropLabelSet && dropLabelSet.has(g.crossCell)) continue;
        if (g.lb >= 0 && !blkMap.get(g.lb).dir) {
          blkMap.get(g.lb).dir = g.t === 'H' ? 'R' : 'D';
          blkMap.get(g.lb).n = g.order;
          labeled++;
        } else if (g.rb >= 0 && !blkMap.get(g.rb).dir) {
          blkMap.get(g.rb).dir = g.t === 'H' ? 'L' : 'U';
          blkMap.get(g.rb).n = g.order;
          labeled++;
        }
      }
      if (labeled < minLabels) return null;

      const slalom = [
        { r: (oCell / cols) | 0, c: oCell % cols, t: 'O' },
        ...blkMap.values(),
        ...chosen.map(({ r, c, t, len }) => ({ r, c, t, len })),
      ];
      return { slalom, chosen, labeled };
    };

    // 2. CEGIS loop: solve; whenever 2 solutions exist, block an off-loop cell used by the wrong solution!
    let unique = false;
    for (let step = 0; step < 22 && Date.now() < deadline; step++) {
      const built = buildFromState();
      if (!built) {
        const cand = offCells.find((u) => !isBlock[u]);
        if (cand === undefined) break;
        isBlock[cand] = 1;
        continue;
      }
      const P = compileSl(built.slalom);
      const s = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (s.exceeded) {
        const cand = offCells.find((u) => !isBlock[u]);
        if (cand === undefined) break;
        isBlock[cand] = 1;
        continue;
      }
      if (s.solutions.length === 1) { unique = true; break; }
      if (s.solutions.length < 2) break;
      const wrong = s.solutions.find((sol) => {
        for (let x = 0; x < P.numEdges; x++) {
          if (P.edgeA[x] >= 0 && (sol.e[x] === E_ON) !== (edges[x] === E_ON)) return true;
        }
        return false;
      });
      if (!wrong) break;
      const diffOff = [];
      for (let u = 0; u < N; u++) {
        if (onLoop[u] || isBlock[u]) continue;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = P.ed[u4 + d];
          if (x >= 0 && wrong.e[x] === E_ON) { diffOff.push(u); break; }
        }
      }
      if (!diffOff.length) break;
      isBlock[diffOff[(rand() * diffOff.length) | 0]] = 1;
    }
    if (!unique || Date.now() >= deadline) continue;

    // 3. Dynamic minimal pruning: drop redundant blocks (automatically widening adjacent gates!),
    //    then redundant gates (automatically re-indexing 1..G'!), then redundant order labels!
    const dropB = new Set();
    const dropG = new Set();
    const dropL = new Set();
    let bestP = null;
    let bestRated = null;

    const tryDrop = (set, key) => {
      set.add(key);
      const built = buildFromState(dropB, dropG, dropL);
      if (!built) { set.delete(key); return false; }
      const P = compileSl(built.slalom);
      const s = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (s.exceeded || s.solutions.length !== 1) { set.delete(key); return false; }
      if (beginnerOnly || mediumOnly || !deepStrip) {
        const r = rate(P);
        if (!isWithin(r)) { set.delete(key); return false; }
        bestP = P;
        bestRated = r;
      } else {
        bestP = P;
        bestRated = null;
      }
      return true;
    };

    const activeBlocks = [];
    for (let u = 0; u < N; u++) if (isBlock[u]) activeBlocks.push(u);
    for (let i = activeBlocks.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = activeBlocks[i]; activeBlocks[i] = activeBlocks[j]; activeBlocks[j] = tmp;
    }
    for (let i = 0; i < activeBlocks.length && Date.now() < deadline; i++) {
      tryDrop(dropB, activeBlocks[i]);
    }
    const afterB = buildFromState(dropB, dropG, dropL);
    if (!afterB) continue;
    const gateOrderShuffle = afterB.chosen.slice();
    for (let i = gateOrderShuffle.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = gateOrderShuffle[i]; gateOrderShuffle[i] = gateOrderShuffle[j]; gateOrderShuffle[j] = tmp;
    }
    for (let i = 0; i < gateOrderShuffle.length && Date.now() < deadline; i++) {
      tryDrop(dropG, gateOrderShuffle[i].crossCell);
    }
    const afterG = buildFromState(dropB, dropG, dropL);
    if (!afterG) continue;
    const labelShuffle = afterG.chosen.slice();
    for (let i = labelShuffle.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = labelShuffle[i]; labelShuffle[i] = labelShuffle[j]; labelShuffle[j] = tmp;
    }
    for (let i = 0; i < labelShuffle.length && Date.now() < deadline; i++) {
      tryDrop(dropL, labelShuffle[i].crossCell);
    }

    if (Date.now() >= deadline) break;

    const finBuilt = buildFromState(dropB, dropG, dropL);
    if (!finBuilt) continue;
    const finalP = bestP || compileSl(finBuilt.slalom);
    const rated = bestRated || rate(finalP);
    if (!rateMatchesTarget(rated, { targetTier, wantUnsolved, allowUnsolved, maxTierIdx })) continue;

    const sol = verifyUniqueSolution(finalP, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(finalP, sol, rated);
  }
  return null;
}
