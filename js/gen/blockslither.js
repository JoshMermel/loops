// Solution-first Block Slitherlink (Poly-Slitherlink) generator (pure JS; Node + browser worker).
//
// Builds a winding single closed loop on the `(rows-1) x (cols-1)` dual-face grid, carves
// monochromatic merged polyomino blocks (`2x1`, `1x2`, `2x2`, `L`-triominoes, `1x3`, `3x1`,
// `T`/`L`-tetrominoes — always numbered `1..perim-1`, never `0` on merged blocks) plus optional
// `1x1` clues, then prunes clues toward minimal uniqueness (pruning `1x1` clues first so merged
// blocks carry the puzzle!).
import { compile, solve, isSolved, encodeSolution } from '../logic.js';
import { TIERS, RULES, rate, solvedByRules } from '../rating.js';
import { DR, DC } from '../constants.js';
import { hasSwastika2x2Grid, hasSwastika2x2Puzzle } from '../variants/_regions.js';

function hasSwastika2x2Blocks(fr, fc, blockList) {
  const idAt = new Int16Array(fr * fc).fill(-1);
  let tid = 0;
  for (let i = 0; i < blockList.length; i++) {
    const b = blockList[i];
    if (b.faces) {
      for (let k = 0; k < b.faces.length; k++) idAt[b.faces[k]] = tid;
    } else if (b.cells) {
      for (let k = 0; k < b.cells.length; k++) idAt[b.cells[k][0] * fc + b.cells[k][1]] = tid;
    }
    tid++;
  }
  for (let f = 0; f < fr * fc; f++) if (idAt[f] < 0) idAt[f] = tid++;
  return hasSwastika2x2Grid(fr, fc, (r, c) => idAt[r * fc + c]);
}

const BEGINNER_UPTO = RULES.findIndex((r) => !r.free && r.tier !== 'Beginner');
const MEDIUM_UPTO = RULES.findIndex((r) => !r.free && r.tier !== 'Beginner' && r.tier !== 'Medium');
const HARD_UPTO = RULES.findIndex((r) => !r.free && r.tier === 'Expert');

export const BLOCK_SLITHER_STYLES = new Set([
  'blockslither',
  'blockslither-jigsaw',
  'blockslither-center',
  'blockslither-quad',
  'blockslither-pentomino',
]);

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
 * strictly covering 100% of squares with multi-cell blocks (`area >= 2`, ZERO `1x1` cells!). Allows `n === 0` on merged tiles.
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

  // Upfront guard: if any face has 0 same-color neighbors (e.g. isolated 1x1 corner), 100% multi-cell tiling is impossible.
  const empty = new Uint8Array(F);
  for (let f = 0; f < F; f++) {
    if (sameOpenDeg(f, empty) === 0) return null;
  }

  for (let trial = 0; trial < 4; trial++) {
    const used = new Uint8Array(F);
    const merged = [];
    let failed = false;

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
      if (minDeg === 0) { failed = true; break; }
      const seedF = bestSeeds[(rng() * bestSeeds.length) | 0];
      const sr = (seedF / fc) | 0, sc = seedF % fc, col = inS[seedF];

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
          if (stranded > 0) continue; // strictly forbid stranding any 1x1 cell!
          cands.push({ faces, loopCnt, w: tpl.w });
        }
      }

      if (!cands.length) { failed = true; break; }

      let totW = 0;
      for (let i = 0; i < cands.length; i++) totW += cands[i].w;
      let pick = rng() * totW;
      let chosen = cands[0];
      for (let i = 0; i < cands.length; i++) {
        pick -= cands[i].w;
        if (pick <= 0) { chosen = cands[i]; break; }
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
    if (!failed) return { merged, singles: [] };
  }
  return null;
}

// ------------------------------------------------------------ Pentomino tiling (all 12 free pentominoes)

const BASE_PENTOMINOES = [
  [[0, 1], [0, 2], [1, 0], [1, 1], [2, 1]], // F
  [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]], // I
  [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1]], // L
  [[0, 1], [1, 1], [2, 0], [2, 1], [3, 0]], // N
  [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0]], // P
  [[0, 0], [0, 1], [0, 2], [1, 1], [2, 1]], // T
  [[0, 0], [0, 2], [1, 0], [1, 1], [1, 2]], // U
  [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2]], // V
  [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]], // W
  [[0, 1], [1, 0], [1, 1], [1, 2], [2, 1]], // X
  [[0, 1], [1, 0], [1, 1], [2, 1], [3, 1]], // Y
  [[0, 0], [0, 1], [1, 1], [2, 1], [2, 2]], // Z
];

const PENTOMINO_ORIS = BASE_PENTOMINOES.map((cells) => {
  const seen = new Set();
  const out = [];
  for (let flip = 0; flip < 2; flip++) {
    for (let rot = 0; rot < 4; rot++) {
      let pts = cells.map(([r, c]) => (flip ? [r, -c] : [r, c]));
      for (let k = 0; k < rot; k++) pts = pts.map(([r, c]) => [c, -r]);
      const mr = Math.min(...pts.map((p) => p[0]));
      const mc = Math.min(...pts.map((p) => p[1]));
      pts = pts.map(([r, c]) => [r - mr, c - mc]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const key = pts.map((p) => `${p[0]},${p[1]}`).join(';');
      if (!seen.has(key)) { seen.add(key); out.push(pts); }
    }
  }
  return out;
});

const pentPlacementCache = new Map();

function getPentominoPlacements(fr, fc) {
  const key = `${fr}x${fc}`;
  let atCell = pentPlacementCache.get(key);
  if (atCell) return atCell;
  const F = fr * fc;
  atCell = Array.from({ length: F }, () => []);
  for (let p = 0; p < 12; p++) {
    for (const ori of PENTOMINO_ORIS[p]) {
      let maxR = 0, maxC = 0;
      for (let k = 0; k < ori.length; k++) {
        if (ori[k][0] > maxR) maxR = ori[k][0];
        if (ori[k][1] > maxC) maxC = ori[k][1];
      }
      const h = maxR + 1, w = maxC + 1;
      for (let r = 0; r <= fr - h; r++) {
        for (let c = 0; c <= fc - w; c++) {
          const faces = ori.map(([dr, dc]) => (r + dr) * fc + (c + dc));
          let mask = 0n;
          for (let k = 0; k < faces.length; k++) mask |= (1n << BigInt(faces[k]));
          const pl = { p, faces, mask };
          for (let k = 0; k < faces.length; k++) atCell[faces[k]].push(pl);
        }
      }
    }
  }
  pentPlacementCache.set(key, atCell);
  return atCell;
}

/** Sample one exact tiling of an `fr x fc` rectangle (`fr * fc === 60`, e.g. `6x10` or `5x12`) using all 12 pentominoes. */
function samplePentominoTiling(fr, fc, rng) {
  const F = fr * fc;
  if (F !== 60) return null;
  const atCell = getPentominoPlacements(fr, fc);
  const usedP = new Uint8Array(12);
  const sol = [];
  let nodes = 0;
  function dfs(occ, left) {
    if (left === 0) return true;
    if (++nodes > 40000) return false;
    let bestCands = null;
    for (let f = 0; f < F; f++) {
      if ((occ >> BigInt(f)) & 1n) continue;
      const cands = [];
      const list = atCell[f];
      for (let i = 0; i < list.length; i++) {
        const pl = list[i];
        if (!usedP[pl.p] && (occ & pl.mask) === 0n) cands.push(pl);
      }
      if (cands.length === 0) return false;
      if (!bestCands || cands.length < bestCands.length) {
        bestCands = cands;
        if (cands.length === 1) break;
      }
    }
    for (let i = bestCands.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const tmp = bestCands[i]; bestCands[i] = bestCands[j]; bestCands[j] = tmp;
    }
    for (let i = 0; i < bestCands.length; i++) {
      const pl = bestCands[i];
      usedP[pl.p] = 1;
      sol.push(pl);
      if (dfs(occ | pl.mask, left - 1)) return true;
      sol.pop();
      usedP[pl.p] = 0;
    }
    return false;
  }
  return dfs(0n, 12) ? sol : null;
}

/** Generate one Monolith Block Slitherlink puzzle (large centered numbered rectangle + 1x1 ring clues). */
function generateMonolithBlockSlither({
  rows, cols, rand, targetTier, stripMode, wantUnsolved, allowUnsolved, effectiveMaxTier,
  deadline, maxAttempts, verifyMaxNodes, name,
}) {
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  if (fr < 6 || fc < 6) return null;
  const mh = fr >= 8 ? 4 : 3;
  const mw = fc >= 8 ? 4 : 3;
  const r0 = ((fr - mh) / 2) | 0;
  const c0 = ((fc - mw) / 2) | 0;
  const centerCells = [];
  const isCenter = new Uint8Array(F);
  for (let r = r0; r < r0 + mh; r++) {
    for (let c = c0; c < c0 + mw; c++) {
      centerCells.push([r, c]);
      isCenter[r * fc + c] = 1;
    }
  }
  const centerPerim = 2 * (mh + mw);
  const targetIdx = targetTier && !wantUnsolved ? TIERS.indexOf(targetTier) : -1;
  const wantTier = targetTier || (stripMode === 'beginner' ? 'Beginner' : stripMode === 'medium' ? 'Medium' : null);
  const S = makeScratch(fr, fc);

  let best = null;
  let attempts = 0;
  while (Date.now() < deadline && attempts < maxAttempts) {
    attempts++;
    const centerIn = rand() < 0.65 ? 1 : 0;
    const inS = new Uint8Array(F).fill(1);
    if (!centerIn) {
      for (let i = 0; i < centerCells.length; i++) {
        inS[centerCells[i][0] * fc + centerCells[i][1]] = 0;
      }
      // Open a 2-wide channel from a random border side to the center so Outside stays border-connected
      const side = (rand() * 4) | 0;
      if (side === 0) {
        const bc = c0 + ((rand() * (mw - 1)) | 0);
        for (let r = 0; r < r0; r++) { inS[r * fc + bc] = 0; inS[r * fc + bc + 1] = 0; }
      } else if (side === 1) {
        const bc = c0 + ((rand() * (mw - 1)) | 0);
        for (let r = r0 + mh; r < fr; r++) { inS[r * fc + bc] = 0; inS[r * fc + bc + 1] = 0; }
      } else if (side === 2) {
        const br = r0 + ((rand() * (mh - 1)) | 0);
        for (let c = 0; c < c0; c++) { inS[br * fc + c] = 0; inS[(br + 1) * fc + c] = 0; }
      } else {
        const br = r0 + ((rand() * (mh - 1)) | 0);
        for (let c = c0 + mw; c < fc; c++) { inS[br * fc + c] = 0; inS[(br + 1) * fc + c] = 0; }
      }
    }
    const flips = F * 4;
    for (let s = 0; s < flips; s++) {
      const f = (rand() * F) | 0;
      if (isCenter[f]) continue;
      inS[f] ^= 1;
      if (!isSimpleLoopMask(S, inS)) inS[f] ^= 1;
    }
    if (!isSimpleLoopMask(S, inS)) continue;

    let cLoop = 0;
    for (let i = 0; i < centerCells.length; i++) {
      const r = centerCells[i][0], c = centerCells[i][1], f = r * fc + c;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        const g = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
        if (g >= 0 && isCenter[g]) continue;
        const other = g >= 0 ? inS[g] : 0;
        if (other !== inS[f]) cLoop++;
      }
    }
    if (cLoop < 3 || cLoop > centerPerim - 2) continue;

    const adjCenter = new Uint8Array(F);
    for (let r = Math.max(0, r0 - 1); r < Math.min(fr, r0 + mh + 1); r++) {
      for (let c = Math.max(0, c0 - 1); c < Math.min(fc, c0 + mw + 1); c++) {
        if (!isCenter[r * fc + c]) adjCenter[r * fc + c] = 1;
      }
    }
    const ring = [];
    for (let f = 0; f < F; f++) {
      if (isCenter[f]) continue;
      const r = (f / fc) | 0, c = f % fc;
      let cnt = 0;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        const other = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? inS[nr * fc + nc] : 0;
        if (other !== inS[f]) cnt++;
      }
      if (cnt < 4) ring.push({ cells: [[r, c]], n: cnt, adj: adjCenter[f] });
    }
    for (let i = ring.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = ring[i]; ring[i] = ring[j]; ring[j] = tmp;
    }
    if (wantTier === 'Beginner') {
      // Prune clues adjacent to the monolith first so the monolith becomes necessary at Beginner!
      ring.sort((a, b) => b.adj - a.adj);
    } else if (wantTier === 'Expert' || wantUnsolved) {
      // Strip easy toe-holds (0s and 3s) first when hunting Expert puzzles
      const prio = (n) => (n === 0 ? 0 : n === 3 ? 1 : n === 1 ? 2 : 3);
      ring.sort((a, b) => prio(a.n) - prio(b.n));
    } else {
      ring.sort((a, b) => (a.n === 0 ? 0 : 1) - (b.n === 0 ? 0 : 1));
    }

    const centerBlk = { cells: centerCells, n: cLoop };
    const kept = new Uint8Array(ring.length).fill(1);
    const buildBlocks = (withCenterNum = true) => {
      const arr = [withCenterNum ? centerBlk : { cells: centerCells, n: -1 }];
      for (let i = 0; i < ring.length; i++) if (kept[i]) arr.push({ cells: ring[i].cells, n: ring[i].n });
      return arr;
    };

    const fullP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(true) });
    const fullRes = solve(fullP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
    if (fullRes.exceeded || fullRes.count !== 1) continue;

    let curP = fullP;
    let curRes = fullRes;
    if (wantTier === 'Beginner' || wantTier === 'Medium') {
      // Prune clues while keeping solvability strictly within Beginner or Medium rules (50x faster than full rate())
      const upto = wantTier === 'Beginner' ? BEGINNER_UPTO : MEDIUM_UPTO;
      if (!solvedByRules(fullP, upto).solved) continue;
      // For Medium, lightly pre-order so ring clues adjacent to the monolith drop early
      if (wantTier === 'Medium') {
        ring.sort((a, b) => (b.adj - a.adj) || ((a.n === 0 ? 0 : 1) - (b.n === 0 ? 0 : 1)));
      }
      for (let i = 0; i < ring.length; i++) {
        if (Date.now() >= deadline) break;
        kept[i] = 0;
        const trialP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(true) });
        if (!solvedByRules(trialP, upto).solved) {
          kept[i] = 1;
        } else {
          curP = trialP;
        }
      }
      const check = solve(curP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
      if (check.exceeded || check.count !== 1) continue;
      curRes = check;
    } else {
      const targetRingKeep = wantTier === 'Hard'
        ? Math.max(6, Math.floor(ring.length * (0.18 + rand() * 0.20)))
        : 0;
      const pruneNodes = (wantTier === 'Expert' || wantUnsolved) ? 2500 : Math.min(verifyMaxNodes, 8000);
      let curKeep = ring.length;
      const removed = [];
      for (let pos = 0; pos < ring.length && curKeep > targetRingKeep;) {
        if (Date.now() >= deadline) break;
        const step = (curKeep - targetRingKeep >= 4) ? Math.min(4, ring.length - pos) : 1;
        if (step > 1) {
          for (let k = pos; k < pos + step; k++) kept[k] = 0;
          const batchP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(true) });
          const bChk = solve(batchP, { limit: 2, maxNodes: pruneNodes });
          if (!bChk.exceeded && bChk.count === 1) {
            curP = batchP;
            curRes = bChk;
            curKeep -= step;
            for (let k = pos; k < pos + step; k++) removed.push(k);
            pos += step;
            continue;
          }
          for (let k = pos; k < pos + step; k++) kept[k] = 1;
        }
        for (let k = pos; k < pos + step && curKeep > targetRingKeep; k++) {
          if (Date.now() >= deadline) break;
          kept[k] = 0;
          const trialP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(true) });
          const check = solve(trialP, { limit: 2, maxNodes: pruneNodes });
          if (check.exceeded || check.count !== 1) {
            kept[k] = 1;
          } else {
            curP = trialP;
            curRes = check;
            curKeep--;
            removed.push(k);
          }
        }
        pos += step;
      }
      // If Expert over-pruned into Expert+ (!solved), restore the last few removed clues one by one until rate() solves
      if (!wantUnsolved && targetTier === 'Expert') {
        let rTmp = rate(curP);
        let restored = 0;
        while (!rTmp.solved && removed.length > 0 && restored < 5) {
          kept[removed.pop()] = 1;
          restored++;
          curP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(true) });
          rTmp = rate(curP);
        }
        if (restored > 0) {
          const check = solve(curP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
          if (check.exceeded || check.count !== 1) continue;
          curRes = check;
        }
      }
    }

    if (!isSolved(curP, curRes.solutions[0].e)) continue;
    // Ensure the monolith clue number is genuinely necessary (not redundant!)
    const noCenterP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(false) });
    const noCenterRes = solve(noCenterP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 8000) });
    if (!noCenterRes.exceeded && noCenterRes.count === 1) continue;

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
      solution: encodeSolution(curP, curRes.solutions[0]),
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

/**
 * Generate one Quad Monolith Block Slitherlink puzzle (`13x13` dots = `12x12` squares):
 * four symmetric `3x3` numbered monoliths separated by 2-square lanes between and around them
 * (`2 + 3 + 2 + 3 + 2 = 12`), plus `1x1` lane clues.
 */
function generateQuadMonolithBlockSlither({
  rows, cols, rand, targetTier, stripMode, wantUnsolved, allowUnsolved, effectiveMaxTier,
  deadline, maxAttempts, verifyMaxNodes, name,
}) {
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  if (fr !== 12 || fc !== 12) return null;
  const boxSpecs = [
    { r0: 2, c0: 2, exits: ['U', 'L'] },
    { r0: 2, c0: 7, exits: ['U', 'R'] },
    { r0: 7, c0: 2, exits: ['D', 'L'] },
    { r0: 7, c0: 7, exits: ['D', 'R'] },
  ];
  const isMono = new Uint8Array(F);
  const boxCells = boxSpecs.map(({ r0, c0 }) => {
    const cells = [];
    for (let r = r0; r < r0 + 3; r++) {
      for (let c = c0; c < c0 + 3; c++) {
        cells.push([r, c]);
        isMono[r * fc + c] = 1;
      }
    }
    return cells;
  });
  const adjMono = new Uint8Array(F);
  for (const { r0, c0 } of boxSpecs) {
    for (let r = r0 - 1; r <= r0 + 3; r++) {
      for (let c = c0 - 1; c <= c0 + 3; c++) {
        if (r >= 0 && c >= 0 && r < fr && c < fc && !isMono[r * fc + c]) adjMono[r * fc + c] = 1;
      }
    }
  }
  const targetIdx = targetTier && !wantUnsolved ? TIERS.indexOf(targetTier) : -1;
  const wantTier = targetTier || (stripMode === 'beginner' ? 'Beginner' : stripMode === 'medium' ? 'Medium' : null);
  const S = makeScratch(fr, fc);

  let best = null;
  let attempts = 0;
  while (Date.now() < deadline && attempts < maxAttempts) {
    attempts++;
    // Pick 1..4 monoliths Inside for varied Inside/Outside routing
    const roll = rand();
    const nIn = roll < 0.25 ? 4 : roll < 0.60 ? 3 : roll < 0.90 ? 2 : 1;
    const boxIn = [0, 0, 0, 0];
    const bOrd = [0, 1, 2, 3];
    for (let i = 3; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = bOrd[i]; bOrd[i] = bOrd[j]; bOrd[j] = tmp;
    }
    for (let i = 0; i < nIn; i++) boxIn[bOrd[i]] = 1;

    const inS = new Uint8Array(F).fill(1);
    for (let bi = 0; bi < 4; bi++) {
      if (boxIn[bi]) continue;
      const { r0, c0, exits } = boxSpecs[bi];
      for (const [r, c] of boxCells[bi]) inS[r * fc + c] = 0;
      const ex = exits[(rand() * exits.length) | 0];
      if (ex === 'U') {
        const bc = c0 + ((rand() * 2) | 0);
        for (let r = 0; r < r0; r++) { inS[r * fc + bc] = 0; inS[r * fc + bc + 1] = 0; }
      } else if (ex === 'D') {
        const bc = c0 + ((rand() * 2) | 0);
        for (let r = r0 + 3; r < fr; r++) { inS[r * fc + bc] = 0; inS[r * fc + bc + 1] = 0; }
      } else if (ex === 'L') {
        const br = r0 + ((rand() * 2) | 0);
        for (let c = 0; c < c0; c++) { inS[br * fc + c] = 0; inS[(br + 1) * fc + c] = 0; }
      } else {
        const br = r0 + ((rand() * 2) | 0);
        for (let c = c0 + 3; c < fc; c++) { inS[br * fc + c] = 0; inS[(br + 1) * fc + c] = 0; }
      }
    }
    if (!isSimpleLoopMask(S, inS)) continue;

    const flips = F * 4;
    for (let s = 0; s < flips; s++) {
      const f = (rand() * F) | 0;
      if (isMono[f]) continue;
      inS[f] ^= 1;
      if (!isSimpleLoopMask(S, inS)) inS[f] ^= 1;
    }
    if (!isSimpleLoopMask(S, inS)) continue;

    // Require every 3x3 monolith (perim 12) to have an interesting border count in [2, 10]
    const boxCounts = [0, 0, 0, 0];
    let countsOk = true;
    for (let bi = 0; bi < 4; bi++) {
      const bset = new Set(boxCells[bi].map(([r, c]) => r * fc + c));
      let cnt = 0;
      for (const [r, c] of boxCells[bi]) {
        const f = r * fc + c;
        for (let d = 0; d < 4; d++) {
          const nr = r + DR[d], nc = c + DC[d];
          const g = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
          if (g >= 0 && bset.has(g)) continue;
          const other = g >= 0 ? inS[g] : 0;
          if (other !== inS[f]) cnt++;
        }
      }
      if (cnt < 2 || cnt > 10) { countsOk = false; break; }
      boxCounts[bi] = cnt;
    }
    if (!countsOk) continue;

    const ring = [];
    for (let f = 0; f < F; f++) {
      if (isMono[f]) continue;
      const r = (f / fc) | 0, c = f % fc;
      let cnt = 0;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        const other = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? inS[nr * fc + nc] : 0;
        if (other !== inS[f]) cnt++;
      }
      if (cnt < 4) ring.push({ cells: [[r, c]], n: cnt, adj: adjMono[f] });
    }
    for (let i = ring.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = ring[i]; ring[i] = ring[j]; ring[j] = tmp;
    }
    if (wantTier === 'Beginner') {
      ring.sort((a, b) => b.adj - a.adj);
    } else if (wantTier === 'Expert' || wantUnsolved) {
      const prio = (n) => (n === 0 ? 0 : n === 3 ? 1 : n === 1 ? 2 : 3);
      ring.sort((a, b) => prio(a.n) - prio(b.n));
    } else {
      ring.sort((a, b) => (a.n === 0 ? 0 : 1) - (b.n === 0 ? 0 : 1));
    }

    const kept = new Uint8Array(ring.length).fill(1);
    const buildBlocks = (maskMono = 15) => {
      const arr = [];
      for (let bi = 0; bi < 4; bi++) {
        arr.push({ cells: boxCells[bi], n: ((maskMono >> bi) & 1) ? boxCounts[bi] : -1 });
      }
      for (let i = 0; i < ring.length; i++) if (kept[i]) arr.push({ cells: ring[i].cells, n: ring[i].n });
      return arr;
    };

    const fullP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
    const fullRes = solve(fullP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 15000) });
    if (fullRes.exceeded || fullRes.count !== 1) continue;

    let curP = fullP;
    let curRes = fullRes;
    if (wantTier === 'Beginner' || wantTier === 'Medium') {
      const upto = wantTier === 'Beginner' ? BEGINNER_UPTO : MEDIUM_UPTO;
      if (!solvedByRules(fullP, upto).solved) continue;
      if (wantTier === 'Medium') {
        ring.sort((a, b) => (b.adj - a.adj) || ((a.n === 0 ? 0 : 1) - (b.n === 0 ? 0 : 1)));
      }
      for (let pos = 0; pos < ring.length;) {
        if (Date.now() >= deadline) break;
        const step = Math.min(4, ring.length - pos);
        if (step > 1) {
          for (let k = pos; k < pos + step; k++) kept[k] = 0;
          const batchP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
          if (solvedByRules(batchP, upto).solved) {
            curP = batchP;
            pos += step;
            continue;
          }
          for (let k = pos; k < pos + step; k++) kept[k] = 1;
        }
        for (let k = pos; k < pos + step; k++) {
          if (Date.now() >= deadline) break;
          kept[k] = 0;
          const trialP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
          if (!solvedByRules(trialP, upto).solved) kept[k] = 1;
          else curP = trialP;
        }
        pos += step;
      }
      const check = solve(curP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 15000) });
      if (check.exceeded || check.count !== 1) continue;
      curRes = check;
    } else {
      const targetRingKeep = wantTier === 'Hard'
        ? Math.max(12, Math.floor(ring.length * (0.16 + rand() * 0.14)))
        : 0;
      const pruneNodes = (wantTier === 'Expert' || wantUnsolved) ? 2500 : Math.min(verifyMaxNodes, 6000);
      let curKeep = ring.length;
      const removed = [];
      for (let pos = 0; pos < ring.length && curKeep > targetRingKeep;) {
        if (Date.now() >= deadline) break;
        const step = (curKeep - targetRingKeep >= 6) ? Math.min(6, ring.length - pos) : 1;
        if (step > 1) {
          for (let k = pos; k < pos + step; k++) kept[k] = 0;
          const batchP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
          const bChk = solve(batchP, { limit: 2, maxNodes: pruneNodes });
          if (!bChk.exceeded && bChk.count === 1) {
            curP = batchP;
            curRes = bChk;
            curKeep -= step;
            for (let k = pos; k < pos + step; k++) removed.push(k);
            pos += step;
            continue;
          }
          for (let k = pos; k < pos + step; k++) kept[k] = 1;
        }
        for (let k = pos; k < pos + step && curKeep > targetRingKeep; k++) {
          if (Date.now() >= deadline) break;
          kept[k] = 0;
          const trialP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
          const check = solve(trialP, { limit: 2, maxNodes: pruneNodes });
          if (check.exceeded || check.count !== 1) {
            kept[k] = 1;
          } else {
            curP = trialP;
            curRes = check;
            curKeep--;
            removed.push(k);
          }
        }
        pos += step;
      }
      if (wantTier === 'Hard') {
        // Fast O(ms) Hard bracket: ensure Medium no longer solves it, then restore until non-costly Hard solves it
        if (solvedByRules(curP, MEDIUM_UPTO).solved) {
          for (let k = 0; k < ring.length && solvedByRules(curP, MEDIUM_UPTO).solved; k++) {
            if (!kept[k] || Date.now() >= deadline) continue;
            kept[k] = 0;
            const trialP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
            const check = solve(trialP, { limit: 2, maxNodes: pruneNodes });
            if (check.exceeded || check.count !== 1) {
              kept[k] = 1;
            } else {
              curP = trialP;
              curRes = check;
              removed.push(k);
            }
          }
          if (solvedByRules(curP, MEDIUM_UPTO).solved) continue;
        }
        let restored = 0;
        while (!solvedByRules(curP, HARD_UPTO).solved && removed.length > 0 && restored < 12 && Date.now() < deadline) {
          kept[removed.pop()] = 1;
          restored++;
          curP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
        }
        if (solvedByRules(curP, MEDIUM_UPTO).solved) continue;
        if (restored > 0) {
          const check = solve(curP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 15000) });
          if (check.exceeded || check.count !== 1) continue;
          curRes = check;
        }
      } else if (!wantUnsolved && targetTier === 'Expert') {
        let rTmp = rate(curP);
        let restored = 0;
        while (!rTmp.solved && removed.length > 0 && restored < 4 && Date.now() < deadline) {
          kept[removed.pop()] = 1;
          restored++;
          curP = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15) });
          rTmp = rate(curP);
        }
        if (restored > 0) {
          const check = solve(curP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 15000) });
          if (check.exceeded || check.count !== 1) continue;
          curRes = check;
        }
      }
    }

    if (!isSolved(curP, curRes.solutions[0].e)) continue;
    // Verify at least 2 of the 4 monolith numbers are individually necessary (so the pillars truly carry the puzzle!)
    let neededMonos = 0;
    for (let bi = 0; bi < 4; bi++) {
      const withoutOne = compile({ name, rows, cols, clues: [], blocks: buildBlocks(15 ^ (1 << bi)) });
      const wRes = solve(withoutOne, { limit: 2, maxNodes: 6000 });
      if (wRes.exceeded || wRes.count !== 1) neededMonos++;
    }
    if (neededMonos < 2) continue;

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
      solution: encodeSolution(curP, curRes.solutions[0]),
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

/** Generate one Pentomino Slitherlink puzzle (all 12 free pentominoes tiling a 6x10 or 5x12 face grid). */
function generatePentominoBlockSlither({
  rows, cols, rand, targetTier, wantUnsolved, allowUnsolved, effectiveMaxTier,
  deadline, maxAttempts, verifyMaxNodes, name,
}) {
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  if (F !== 60) return null;
  const targetIdx = targetTier && !wantUnsolved ? TIERS.indexOf(targetTier) : -1;
  const S = makeScratch(fr, fc);
  const inS = new Uint8Array(F);

  let best = null;
  let attempts = 0;
  while (Date.now() < deadline && attempts < maxAttempts) {
    attempts++;
    const tiling = samplePentominoTiling(fr, fc, rand);
    if (!tiling || hasSwastika2x2Blocks(fr, fc, tiling)) continue;

    // Collect valid monochromatic simple loops with 4..8 pentominoes Inside
    const validMasks = [];
    for (let mask = 1; mask < 4095; mask++) {
      let pop = 0;
      for (let m = mask; m; m &= m - 1) pop++;
      if (pop < 4 || pop > 8) continue;
      inS.fill(0);
      for (let i = 0; i < 12; i++) {
        if ((mask >> i) & 1) {
          const fs = tiling[i].faces;
          for (let k = 0; k < fs.length; k++) inS[fs[k]] = 1;
        }
      }
      if (isSimpleLoopMask(S, inS)) validMasks.push(mask);
    }
    if (!validMasks.length) continue;

    // Try up to 3 distinct loops on this tiling (especially helpful for rarer tiers like Expert)
    const loopsToTry = Math.min(3, validMasks.length);
    for (let li = 0; li < loopsToTry && Date.now() < deadline; li++) {
      const pickIdx = (rand() * validMasks.length) | 0;
      const mask = validMasks[pickIdx];
      validMasks[pickIdx] = validMasks[validMasks.length - 1];
      validMasks.pop();

      inS.fill(0);
      for (let i = 0; i < 12; i++) {
        if ((mask >> i) & 1) {
          const fs = tiling[i].faces;
          for (let k = 0; k < fs.length; k++) inS[fs[k]] = 1;
        }
      }

      const blocks = tiling.map((pl) => {
        const fset = new Set(pl.faces);
        let n = 0;
        for (let k = 0; k < pl.faces.length; k++) {
          const f = pl.faces[k], r = (f / fc) | 0, c = f % fc;
          for (let d = 0; d < 4; d++) {
            const nr = r + DR[d], nc = c + DC[d];
            const g = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
            if (g >= 0 && fset.has(g)) continue;
            const other = g >= 0 ? inS[g] : 0;
            if (other !== inS[f]) n++;
          }
        }
        return { cells: pl.faces.map((f) => [(f / fc) | 0, f % fc]), n };
      });

      const fullP = compile({ name, rows, cols, clues: [], blocks });
      const fullRes = solve(fullP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
      if (fullRes.exceeded || fullRes.count !== 1) continue;

      const order = Array.from({ length: 12 }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = (rand() * (i + 1)) | 0;
        const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
      }
      const targetKeep = targetTier === 'Beginner'
        ? 8 + ((rand() * 4) | 0)
        : targetTier === 'Medium'
          ? 5 + ((rand() * 4) | 0)
          : 3;

      const curBlocks = blocks.map((b) => ({ cells: b.cells, n: b.n }));
      let curKeep = 12;
      let curP = fullP;
      let curRes = fullRes;
      for (let oi = 0; oi < order.length && curKeep > targetKeep; oi++) {
        if (Date.now() >= deadline) break;
        const idx = order[oi];
        const saved = curBlocks[idx].n;
        curBlocks[idx].n = -1;
        const trialP = compile({ name, rows, cols, clues: [], blocks: curBlocks });
        const check = solve(trialP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
        if (check.exceeded || check.count !== 1) {
          curBlocks[idx].n = saved;
        } else {
          curP = trialP;
          curRes = check;
          curKeep--;
        }
      }

      if (!isSolved(curP, curRes.solutions[0].e)) continue;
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
        solution: encodeSolution(curP, curRes.solutions[0]),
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
  }
  return targetTier ? null : best;
}

/** Generate one verified, rated Block Slitherlink puzzle (`blockslither`, `blockslither-jigsaw`, `blockslither-center`, or `blockslither-pentomino`). */
export function generateBlockSlitherPuzzle(opts) {
  if (opts.style === 'blockslither-center') return generateMonolithBlockSlither(opts);
  if (opts.style === 'blockslither-quad') return generateQuadMonolithBlockSlither(opts);
  if (opts.style === 'blockslither-pentomino') return generatePentominoBlockSlither(opts);
  const {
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
  } = opts;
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

    const built = isJigsaw
      ? buildJigsawBlocks(fr, fc, inS, rand)
      : buildCandidateBlocks(fr, fc, inS, rand);
    if (!built) continue;
    const { merged, singles } = built;
    if (merged.length < minMerged) continue;
    if (hasSwastika2x2Blocks(fr, fc, merged)) continue;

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
    const rulePruneUpto = isJigsaw && targetTier === 'Beginner'
      ? BEGINNER_UPTO
      : (isJigsaw && targetTier === 'Medium' ? MEDIUM_UPTO : -1);
    if (rulePruneUpto >= 0 && !solvedByRules(fullP, rulePruneUpto).solved) continue;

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
      if (rulePruneUpto >= 0) {
        if (!solvedByRules(trialP, rulePruneUpto).solved) {
          kept[idx] = true;
        } else {
          curP = trialP;
          if (isSingle) curSingles--;
          else curMerged--;
        }
      } else {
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
    }

    if (curMerged < minMerged) continue;
    if (rulePruneUpto >= 0) {
      const check = solve(curP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
      if (check.exceeded || check.count !== 1) continue;
      curRes = check;
    }

    // `curRes` already completed exhaustively (`!exceeded && count === 1`) on `curP`.
    const res = curRes;
    if (!isSolved(curP, res.solutions[0].e) || hasSwastika2x2Puzzle(curP)) continue;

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
