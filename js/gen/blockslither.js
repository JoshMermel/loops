// Solution-first Block Slitherlink (Poly-Slitherlink) generator (pure JS; Node + browser worker).
//
// Builds a winding single closed loop on the `(rows-1) x (cols-1)` dual-face grid, carves
// monochromatic merged polyomino blocks (`2x1`, `1x2`, `2x2`, `L`-triominoes, `1x3`, `3x1`,
// `T`/`L`-tetrominoes — always numbered `1..perim-1`, never `0` on merged blocks) plus optional
// `1x1` clues, then prunes clues toward minimal uniqueness (pruning `1x1` clues first so merged
// blocks carry the puzzle!).
import { compile, solve, isSolved, encodeSolution } from '../logic.js';
import { TIERS, rate } from '../rating.js';
import { DR, DC } from '../constants.js';

export const BLOCK_SLITHER_STYLES = new Set(['blockslither', 'blockslither-jigsaw']);

// Weighted merged polyomino templates (offsets `[dr, dc]` from anchor).
// Emphasizes `2x1`, `1x2`, `2x2`, and `L`-triominoes, with occasional `1x3` / `3x1` / `T` / `L4` shapes.
const MERGE_TEMPLATES = [
  { w: 22, cells: [[0, 0], [0, 1]] },                               // 1x2 domino
  { w: 22, cells: [[0, 0], [1, 0]] },                               // 2x1 domino
  { w: 22, cells: [[0, 0], [0, 1], [1, 0], [1, 1]] },               // 2x2 square
  { w: 7, cells: [[0, 0], [0, 1], [1, 0]] },                        // L-triomino (4 rot)
  { w: 7, cells: [[0, 0], [0, 1], [1, 1]] },
  { w: 7, cells: [[0, 0], [1, 0], [1, 1]] },
  { w: 7, cells: [[0, 1], [1, 0], [1, 1]] },
  { w: 5, cells: [[0, 0], [0, 1], [0, 2]] },                        // 1x3 bar
  { w: 5, cells: [[0, 0], [1, 0], [2, 0]] },                        // 3x1 bar
  { w: 2, cells: [[0, 0], [0, 1], [0, 2], [1, 1]] },                // T-tetromino (4 rot)
  { w: 2, cells: [[0, 1], [1, 0], [1, 1], [1, 2]] },
  { w: 2, cells: [[0, 0], [1, 0], [2, 0], [1, 1]] },
  { w: 2, cells: [[0, 1], [1, 1], [2, 1], [1, 0]] },
  { w: 2, cells: [[0, 0], [1, 0], [2, 0], [2, 1]] },                // L-tetromino (4 rot)
  { w: 2, cells: [[0, 1], [1, 1], [2, 1], [2, 0]] },
  { w: 2, cells: [[0, 0], [0, 1], [0, 2], [1, 0]] },
  { w: 2, cells: [[0, 0], [0, 1], [0, 2], [1, 2]] },
];
const TOTAL_TPL_W = MERGE_TEMPLATES.reduce((s, t) => s + t.w, 0);

function pickTemplate(rng) {
  let r = rng() * TOTAL_TPL_W;
  for (let i = 0; i < MERGE_TEMPLATES.length; i++) {
    r -= MERGE_TEMPLATES[i].w;
    if (r <= 0) return MERGE_TEMPLATES[i].cells;
  }
  return MERGE_TEMPLATES[0].cells;
}

/** Precompute reusable scratch buffers & neighbor table for an `fr x fc` dual-face grid. */
function makeScratch(fr, fc) {
  const F = fr * fc;
  const nbr = new Int16Array(F * 4);
  for (let f = 0; f < F; f++) {
    const r = (f / fc) | 0, c = f % fc;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      nbr[f * 4 + d] = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
    }
  }
  return { fr, fc, F, nbr, seen: new Uint8Array(F), q: new Int16Array(F) };
}

/** True if dual-face binary mask `inS` defines a single simple closed loop (no 2x2 pinches, no holes). */
function isSimpleLoopMask(S, inS) {
  const { fr, fc, F, nbr, seen, q } = S;
  seen.fill(0);
  let inComps = 0, inCnt = 0;
  for (let f0 = 0; f0 < F; f0++) {
    if (!inS[f0] || seen[f0]) continue;
    if (++inComps > 1) return false;
    seen[f0] = 1;
    let qh = 0, qt = 0;
    q[qt++] = f0;
    while (qh < qt) {
      const f = q[qh++];
      inCnt++;
      const f4 = f * 4;
      for (let d = 0; d < 4; d++) {
        const g = nbr[f4 + d];
        if (g >= 0 && inS[g] && !seen[g]) { seen[g] = 1; q[qt++] = g; }
      }
    }
  }
  if (inComps !== 1 || inCnt < 4) return false;

  seen.fill(0);
  for (let f0 = 0; f0 < F; f0++) {
    if (inS[f0] || seen[f0]) continue;
    let touchesBorder = false;
    seen[f0] = 1;
    let qh = 0, qt = 0;
    q[qt++] = f0;
    while (qh < qt) {
      const f = q[qh++];
      const r = (f / fc) | 0, c = f % fc;
      if (r === 0 || c === 0 || r === fr - 1 || c === fc - 1) touchesBorder = true;
      const f4 = f * 4;
      for (let d = 0; d < 4; d++) {
        const g = nbr[f4 + d];
        if (g >= 0 && !inS[g] && !seen[g]) { seen[g] = 1; q[qt++] = g; }
      }
    }
    if (!touchesBorder) return false;
  }

  for (let r = 0; r < fr - 1; r++) {
    for (let c = 0; c < fc - 1; c++) {
      const a = inS[r * fc + c], b = inS[r * fc + c + 1];
      const d = inS[(r + 1) * fc + c], e = inS[(r + 1) * fc + c + 1];
      if (a === e && b === d && a !== b) return false;
    }
  }
  return true;
}

/** Sample a winding single-loop mask `inS` with good room for `2x1` / `2x2` / `L` monochromatic blocks. */
function sampleLoopMask(S, rng, targetFill) {
  const { fr, fc, F } = S;
  const inS = new Uint8Array(F).fill(1);
  const targetIn = Math.max(4, Math.round(F * targetFill));
  let curIn = F;

  for (let s = 0; s < F * 8 && curIn > targetIn; s++) {
    const roll = rng();
    const cells = [];
    if (roll < 0.35) {
      cells.push((rng() * F) | 0);
    } else if (roll < 0.72) {
      if (rng() < 0.5 && fc >= 2) {
        const r = (rng() * fr) | 0, c = (rng() * (fc - 1)) | 0;
        cells.push(r * fc + c, r * fc + c + 1);
      } else if (fr >= 2) {
        const r = (rng() * (fr - 1)) | 0, c = (rng() * fc) | 0;
        cells.push(r * fc + c, (r + 1) * fc + c);
      }
    } else if (fr >= 2 && fc >= 2) {
      const r = (rng() * (fr - 1)) | 0, c = (rng() * (fc - 1)) | 0;
      cells.push(r * fc + c, r * fc + c + 1, (r + 1) * fc + c, (r + 1) * fc + c + 1);
    }
    if (!cells.length || !cells.every((f) => inS[f] === 1)) continue;
    for (let i = 0; i < cells.length; i++) inS[cells[i]] = 0;
    if (!isSimpleLoopMask(S, inS)) {
      for (let i = 0; i < cells.length; i++) inS[cells[i]] = 1;
    } else {
      curIn -= cells.length;
    }
  }
  return isSimpleLoopMask(S, inS) ? inS : null;
}

/** Build a non-overlapping set of monochromatic merged blocks (never `n === 0`) + remaining `1x1` clues. */
function buildCandidateBlocks(fr, fc, inS, rng) {
  const F = fr * fc;
  const isLoopSide = (f, d) => {
    const r = (f / fc) | 0, c = f % fc;
    const nr = r + DR[d], nc = c + DC[d];
    const other = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? inS[nr * fc + nc] : 0;
    return other !== inS[f];
  };

  const used = new Uint8Array(F);
  const merged = [];
  const attempts = F * 4;
  const maxMerged = Math.max(4, Math.floor(F * 0.36));

  for (let a = 0; a < attempts && merged.length < maxMerged; a++) {
    const tpl = pickTemplate(rng);
    const r0 = (rng() * fr) | 0;
    const c0 = (rng() * fc) | 0;
    const faces = [];
    let ok = true, sideVal = -1;
    for (let k = 0; k < tpl.length; k++) {
      const r = r0 + tpl[k][0], c = c0 + tpl[k][1];
      if (r < 0 || c < 0 || r >= fr || c >= fc) { ok = false; break; }
      const f = r * fc + c;
      if (used[f]) { ok = false; break; }
      if (sideVal < 0) sideVal = inS[f];
      else if (inS[f] !== sideVal) { ok = false; break; }
      faces.push(f);
    }
    if (!ok) continue;

    // Count perimeter and loop-edge count `n`
    const fset = new Set(faces);
    let perim = 0, loopCnt = 0;
    for (let k = 0; k < faces.length; k++) {
      const f = faces[k], r = (f / fc) | 0, c = f % fc;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        const g = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
        if (g >= 0 && fset.has(g)) continue;
        perim++;
        if (isLoopSide(f, d)) loopCnt++;
      }
    }
    // Never place 0 on merged blocks (waste of a merge!) and never place perim (self-closing)
    if (loopCnt <= 0 || loopCnt >= perim) continue;

    for (let k = 0; k < faces.length; k++) used[faces[k]] = 1;
    faces.sort((x, y) => x - y);
    merged.push({
      cells: faces.map((f) => [(f / fc) | 0, f % fc]),
      n: loopCnt,
      area: faces.length,
    });
  }

  // Remaining squares become candidate `1x1` clues (prefer non-zero slightly so boards stay lively)
  const singles = [];
  for (let f = 0; f < F; f++) {
    if (used[f]) continue;
    let loopCnt = 0;
    for (let d = 0; d < 4; d++) if (isLoopSide(f, d)) loopCnt++;
    if (loopCnt >= 4) continue;
    singles.push({
      cells: [[(f / fc) | 0, f % fc]],
      n: loopCnt,
      area: 1,
    });
  }
  return { merged, singles };
}

/**
 * Full-tiled ("Jigsaw") monochromatic partition of `fr x fc` into polyominoes (`2x1`, `2x2`, `L`, `1x3`, `T`, `L4`),
 * using a min-degree heuristic so ~92-100% of squares belong to merged tiles. Allows `n === 0` on merged tiles!
 */
function buildJigsawBlocks(fr, fc, inS, rng) {
  const F = fr * fc;
  const isLoopSide = (f, d) => {
    const r = (f / fc) | 0, c = f % fc;
    const nr = r + DR[d], nc = c + DC[d];
    const other = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? inS[nr * fc + nc] : 0;
    return other !== inS[f];
  };
  const sameOpenDeg = (f, used) => {
    const r = (f / fc) | 0, c = f % fc, col = inS[f];
    let deg = 0;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr >= 0 && nc >= 0 && nr < fr && nc < fc) {
        const g = nr * fc + nc;
        if (!used[g] && inS[g] === col) deg++;
      }
    }
    return deg;
  };
  const blockPerimeterAndLoop = (faces) => {
    const fset = new Set(faces);
    let perim = 0, loopCnt = 0;
    for (let k = 0; k < faces.length; k++) {
      const f = faces[k], r = (f / fc) | 0, c = f % fc;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        const g = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
        if (g >= 0 && fset.has(g)) continue;
        perim++;
        if (isLoopSide(f, d)) loopCnt++;
      }
    }
    return { perim, loopCnt };
  };

  const used = new Uint8Array(F);
  const merged = [];
  const singles = [];

  for (let remaining = F; remaining > 0;) {
    // Pick an uncovered face with minimal same-color open degree (Warnsdorff heuristic avoids stranding 1x1s)
    let minDeg = 99;
    const bestSeeds = [];
    for (let f = 0; f < F; f++) {
      if (used[f]) continue;
      const deg = sameOpenDeg(f, used);
      if (deg < minDeg) { minDeg = deg; bestSeeds.length = 0; bestSeeds.push(f); }
      else if (deg === minDeg) bestSeeds.push(f);
    }
    const seedF = bestSeeds[(rng() * bestSeeds.length) | 0];
    const sr = (seedF / fc) | 0, sc = seedF % fc, col = inS[seedF];

    if (minDeg === 0) {
      used[seedF] = 1;
      remaining--;
      let loopCnt = 0;
      for (let d = 0; d < 4; d++) if (isLoopSide(seedF, d)) loopCnt++;
      if (loopCnt < 4) singles.push({ cells: [[sr, sc]], n: loopCnt, area: 1 });
      continue;
    }

    // Collect valid polyomino placements covering `seedF`
    const cands = [];
    for (let ti = 0; ti < MERGE_TEMPLATES.length; ti++) {
      const tpl = MERGE_TEMPLATES[ti];
      for (let anchor = 0; anchor < tpl.cells.length; anchor++) {
        const r0 = sr - tpl.cells[anchor][0];
        const c0 = sc - tpl.cells[anchor][1];
        const faces = [];
        let ok = true;
        for (let k = 0; k < tpl.cells.length; k++) {
          const r = r0 + tpl.cells[k][0], c = c0 + tpl.cells[k][1];
          if (r < 0 || c < 0 || r >= fr || c >= fc) { ok = false; break; }
          const g = r * fc + c;
          if (used[g] || inS[g] !== col) { ok = false; break; }
          faces.push(g);
        }
        if (!ok) continue;
        const { perim, loopCnt } = blockPerimeterAndLoop(faces);
        if (loopCnt >= perim) continue; // never allow full self-closing loop (allow 0..perim-1 in Jigsaw!)

        // Count how many adjacent uncovered same-color cells would be stranded as degree-0 singles
        for (let k = 0; k < faces.length; k++) used[faces[k]] = 1;
        let stranded = 0;
        const checkedN = new Set();
        for (let k = 0; k < faces.length; k++) {
          const f = faces[k], r = (f / fc) | 0, c = f % fc;
          for (let d = 0; d < 4; d++) {
            const nr = r + DR[d], nc = c + DC[d];
            if (nr < 0 || nc < 0 || nr >= fr || nc >= fc) continue;
            const g = nr * fc + nc;
            if (!used[g] && inS[g] === col && !checkedN.has(g)) {
              checkedN.add(g);
              if (sameOpenDeg(g, used) === 0) stranded++;
            }
          }
        }
        for (let k = 0; k < faces.length; k++) used[faces[k]] = 0;
        cands.push({ faces, loopCnt, w: tpl.w, stranded });
      }
    }

    if (!cands.length) {
      used[seedF] = 1;
      remaining--;
      let loopCnt = 0;
      for (let d = 0; d < 4; d++) if (isLoopSide(seedF, d)) loopCnt++;
      if (loopCnt < 4) singles.push({ cells: [[sr, sc]], n: loopCnt, area: 1 });
      continue;
    }

    let bestStrand = Infinity;
    for (let i = 0; i < cands.length; i++) if (cands[i].stranded < bestStrand) bestStrand = cands[i].stranded;
    const pool = cands.filter((c) => c.stranded === bestStrand);
    let totW = 0;
    for (let i = 0; i < pool.length; i++) totW += pool[i].w;
    let pick = rng() * totW;
    let chosen = pool[0];
    for (let i = 0; i < pool.length; i++) {
      pick -= pool[i].w;
      if (pick <= 0) { chosen = pool[i]; break; }
    }
    const fs = chosen.faces.sort((a, b) => a - b);
    for (let k = 0; k < fs.length; k++) used[fs[k]] = 1;
    remaining -= fs.length;
    merged.push({
      cells: fs.map((f) => [(f / fc) | 0, f % fc]),
      n: chosen.loopCnt,
      area: fs.length,
    });
  }
  return { merged, singles };
}

/** Generate one verified, rated Block Slitherlink puzzle (`blockslither` or `blockslither-jigsaw`). */
export function generateBlockSlitherPuzzle({
  rows,
  cols,
  style = 'blockslither',
  rand,
  targetTier,
  wantUnsolved,
  allowUnsolved,
  effectiveMaxTier,
  deadline,
  maxAttempts,
  verifyMaxNodes,
  name,
}) {
  const isJigsaw = style === 'blockslither-jigsaw';
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  if (fr < 3 || fc < 3) return null;
  const wantHarder = targetTier === 'Hard' || targetTier === 'Expert' || wantUnsolved;
  const targetIdx = targetTier && !wantUnsolved ? TIERS.indexOf(targetTier) : -1;
  const minMerged = F <= 25 ? 3 : F <= 36 ? 4 : 5;
  const S = makeScratch(fr, fc);

  let best = null;
  let attempts = 0;
  while (Date.now() < deadline && attempts < maxAttempts) {
    attempts++;
    const fill = wantHarder ? (0.38 + rand() * 0.28) : (0.40 + rand() * 0.30);
    const inS = sampleLoopMask(S, rand, fill);
    if (!inS) continue;

    const { merged, singles } = isJigsaw
      ? buildJigsawBlocks(fr, fc, inS, rand)
      : buildCandidateBlocks(fr, fc, inS, rand);
    if (merged.length < minMerged) continue;

    // Shuffle singles and merged blocks separately
    const shuf = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = (rand() * (i + 1)) | 0;
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    };
    shuf(singles);
    singles.sort((a, b) => (a.n === 0 ? 0 : 1) - (b.n === 0 ? 0 : 1));
    shuf(merged);

    // Start with all blocks numbered, verify full set is unique
    const active = [...merged, ...singles];
    const fullP = compile({ name, rows, cols, clues: [], blocks: active.map(({ cells, n }) => ({ cells, n })) });
    const fullRes = solve(fullP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
    if (fullRes.exceeded || fullRes.count !== 1) continue;

    // Prune order: prune `1x1` singles FIRST so merged polyomino blocks carry the puzzle, then merged blocks.
    // In `blockslither-jigsaw`, pruning a merged block keeps its tile shape as a clean blank (`n: -1`),
    // keeping the board full-tiled!
    const kept = new Array(active.length).fill(true);
    const mCount = merged.length;
    const pruneIndices = [];
    for (let i = mCount; i < active.length; i++) pruneIndices.push(i);
    for (let i = 0; i < mCount; i++) pruneIndices.push(i);

    const targetSingleKeep = isJigsaw
      ? (targetTier === 'Beginner' ? Math.floor(singles.length * 0.5) : 0)
      : targetTier === 'Beginner'
        ? Math.max(4, Math.floor(singles.length * (0.65 + rand() * 0.30)))
        : targetTier === 'Medium'
          ? Math.max(2, Math.floor(singles.length * (0.25 + rand() * 0.25)))
          : 0;
    const targetMergedKeep = isJigsaw
      ? (targetTier === 'Beginner'
        ? Math.max(minMerged, Math.floor(mCount * (0.68 + rand() * 0.22)))
        : targetTier === 'Medium'
          ? Math.max(minMerged, Math.floor(mCount * (0.42 + rand() * 0.22)))
          : targetTier === 'Hard'
            ? Math.max(minMerged, Math.floor(mCount * (0.28 + rand() * 0.22)))
            : minMerged)
      : targetTier === 'Beginner'
        ? mCount
        : targetTier === 'Medium'
          ? Math.max(minMerged, Math.floor(mCount * (0.65 + rand() * 0.25)))
          : targetTier === 'Hard'
            ? Math.max(minMerged, Math.floor(mCount * (0.45 + rand() * 0.25)))
            : minMerged;

    let curSingles = singles.length;
    let curMerged = mCount;
    let curP = fullP;
    let curRes = fullRes;

    for (let pi = 0; pi < pruneIndices.length; pi++) {
      if (Date.now() >= deadline) break;
      const idx = pruneIndices[pi];
      const isSingle = idx >= mCount;
      if (isSingle && curSingles <= targetSingleKeep) continue;
      if (!isSingle && curMerged <= targetMergedKeep) continue;

      kept[idx] = false;
      const trialBlocks = [];
      for (let k = 0; k < active.length; k++) {
        if (kept[k]) {
          trialBlocks.push({ cells: active[k].cells, n: active[k].n });
        } else if (isJigsaw && k < mCount) {
          // Keep full-tiled polyomino shape as a clean unnumbered tile!
          trialBlocks.push({ cells: active[k].cells, n: -1 });
        }
      }
      const trialP = compile({ name, rows, cols, clues: [], blocks: trialBlocks });
      const check = solve(trialP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
      if (check.exceeded || check.count !== 1) {
        kept[idx] = true;
      } else {
        curP = trialP;
        curRes = check;
        if (isSingle) curSingles--;
        else curMerged--;
      }
    }

    if (curMerged < minMerged) continue;

    // `curRes` already completed exhaustively (`!exceeded && count === 1`) on `curP`.
    const res = curRes;
    if (!isSolved(curP, res.solutions[0].e)) continue;

    const rated = rate(curP);
    if (wantUnsolved) {
      if (rated.solved) continue;
    } else if (!allowUnsolved && !rated.solved) {
      continue;
    }

    const rIdx = TIERS.indexOf(rated.tier);
    if (!wantUnsolved && rIdx > effectiveMaxTier) continue;

    const cand = {
      name,
      rows,
      cols,
      clues: [],
      blocks: curP.blocks,
      solution: encodeSolution(curP, res.solutions[0]),
      rules: rated.rules,
      tier: rated.tier,
      score: rated.score,
    };

    if (wantUnsolved || (targetIdx >= 0 && rIdx === targetIdx)) return cand;
    if (targetIdx < 0) return cand;
    if (!best || Math.abs(rIdx - targetIdx) < Math.abs(TIERS.indexOf(best.tier) - targetIdx)
      || (rIdx === TIERS.indexOf(best.tier) && cand.score > best.score)) {
      best = cand;
    }
  }
  return targetTier ? null : best;
}
