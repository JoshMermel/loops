// Shared generator core: deterministic PRNG, random/symmetric/shaped loop samplers,
// clue extractors, symmetry orbit helpers, and tightLoop annealer (pure JS; Node + browser worker).
import {
  compile, propagate, initialState, cloneState, solve, isSolved, encodeSolution, WHITE, BLACK, GRAY, E_ON, E_OFF, E_UNKNOWN,
} from '../logic.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from '../variants/rules_index.js';
import { RULES, TIERS, rate, solvedByRules } from '../rating.js';

/** Deterministic PRNG (Mulberry32). */
export function makeRng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function makeDualGrid(rows, cols) {
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const inS = new Uint8Array(F);
  const at = (r, c) => (r >= 0 && c >= 0 && r < fr && c < fc ? inS[r * fc + c] : 0);
  const canToggle = (r, c) => {
    const a0 = at(r - 1, c), a1 = at(r - 1, c + 1), a2 = at(r, c + 1), a3 = at(r + 1, c + 1);
    const a4 = at(r + 1, c), a5 = at(r + 1, c - 1), a6 = at(r, c - 1), a7 = at(r - 1, c - 1);
    const orth = a0 + a2 + a4 + a6;
    if (orth === 0 || orth === 4) return false;
    const trans = (a0 !== a1) + (a1 !== a2) + (a2 !== a3) + (a3 !== a4)
      + (a4 !== a5) + (a5 !== a6) + (a6 !== a7) + (a7 !== a0);
    return trans === 2;
  };
  const toEdges = () => {
    const N = rows * cols;
    const edges = new Int8Array(2 * N);
    edges.fill(E_OFF);
    let loopCells = 0;
    let minR = rows, maxR = -1, minC = cols, maxC = -1;
    const midR = rows >> 1, midC = cols >> 1;
    const qLoop = [0, 0, 0, 0], qTot = [0, 0, 0, 0];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (c + 1 < cols && (at(r - 1, c) ^ at(r, c))) edges[2 * i] = E_ON;
        if (r + 1 < rows && (at(r, c - 1) ^ at(r, c))) edges[2 * i + 1] = E_ON;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const q = (r >= midR ? 2 : 0) + (c >= midC ? 1 : 0);
        qTot[q]++;
        let deg = 0;
        if (c + 1 < cols && edges[2 * i] === E_ON) deg++;
        if (c > 0 && edges[2 * (i - 1)] === E_ON) deg++;
        if (r + 1 < rows && edges[2 * i + 1] === E_ON) deg++;
        if (r > 0 && edges[2 * (i - cols) + 1] === E_ON) deg++;
        if (deg === 2) {
          loopCells++;
          qLoop[q]++;
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
        }
      }
    }
    const emptyBorders = loopCells > 0 ? minR + (rows - 1 - maxR) + minC + (cols - 1 - maxC) : rows + cols;
    const quadFills = qTot.map((tot, q) => (tot > 0 ? qLoop[q] / tot : 1));
    const minQuadFill = Math.min(...quadFills);
    return { edges, loopCells, minR, maxR, minC, maxC, emptyBorders, quadFills, qTot, minQuadFill };
  };
  return { fr, fc, F, inS, at, canToggle, toEdges };
}

/**
 * Compute per-quadrant loop fill and clue counts for a board (top-left, top-right, bottom-left, bottom-right).
 */
export function quadrantStats(rows, cols, edges, clues = []) {
  const midR = rows >> 1, midC = cols >> 1;
  const qLoop = [0, 0, 0, 0], qTot = [0, 0, 0, 0], qClues = [0, 0, 0, 0];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const q = (r >= midR ? 2 : 0) + (c >= midC ? 1 : 0);
      qTot[q]++;
      let deg = 0;
      if (c + 1 < cols && edges[2 * i] === E_ON) deg++;
      if (c > 0 && edges[2 * (i - 1)] === E_ON) deg++;
      if (r + 1 < rows && edges[2 * i + 1] === E_ON) deg++;
      if (r > 0 && edges[2 * (i - cols) + 1] === E_ON) deg++;
      if (deg === 2) qLoop[q]++;
    }
  }
  for (const cl of clues) {
    const q = (cl.r >= midR ? 2 : 0) + (cl.c >= midC ? 1 : 0);
    qClues[q]++;
  }
  const fills = qTot.map((tot, q) => (tot > 0 ? qLoop[q] / tot : 1));
  return { fills, minFill: Math.min(...fills), clues: qClues, minClues: Math.min(...qClues) };
}

/**
 * Generate a random simple closed loop on `rows x cols` using O(1) simple-point toggles
 * on the (rows-1) x (cols-1) dual face grid.
 */
export function randomLoop(rows, cols, rng, { targetFill = null, steps = null } = {}) {
  const { fr, fc, F, inS, at, canToggle, toEdges } = makeDualGrid(rows, cols);
  if (fr <= 0 || fc <= 0) throw new Error(`board too small for a loop: ${rows}x${cols}`);
  let faceCount = 0;
  if (fr >= fc * 2) {
    const sc = (rng() * fc) | 0;
    for (let r = 0; r < fr; r++) { inS[r * fc + sc] = 1; faceCount++; }
  } else if (fc >= fr * 2) {
    const sr = (rng() * fr) | 0;
    for (let c = 0; c < fc; c++) { inS[sr * fc + c] = 1; faceCount++; }
  } else {
    inS[((rng() * fr) | 0) * fc + ((rng() * fc) | 0)] = 1;
    faceCount = 1;
  }
  const wantFrac = targetFill ?? (0.38 + 0.24 * rng());
  const totalSteps = steps ?? Math.max(80, F * 16);

  for (let s = 0; s < totalSteps; s++) {
    const r = (rng() * fr) | 0, c = (rng() * fc) | 0;
    const idx = r * fc + c;
    const cur = inS[idx];
    if (cur && faceCount <= 2) continue;
    if (!canToggle(r, c)) continue;
    const frac = faceCount / F;
    if (!cur && frac > wantFrac + 0.12 && rng() < 0.72) continue;
    if (cur && frac < wantFrac - 0.12 && rng() < 0.72) continue;
    const orth = at(r - 1, c) + at(r, c + 1) + at(r + 1, c) + at(r, c - 1);
    if (!cur && orth === 2 && rng() < 0.3) continue;
    inS[idx] = cur ? 0 : 1;
    faceCount += cur ? -1 : 1;
  }
  const { edges, loopCells, emptyBorders, minQuadFill } = toEdges();
  return { edges, loopCells, faceCount, emptyBorders, minQuadFill };
}

/** True if every pair of faces in `orb` has Chebyshev distance > 1 (non-overlapping 3x3 neighborhoods). */
function orbitIsDisjoint(orb) {
  for (let i = 0; i < orb.length; i++) {
    const r0 = orb[i][0], c0 = orb[i][1];
    for (let j = i + 1; j < orb.length; j++) {
      if (Math.abs(r0 - orb[j][0]) <= 1 && Math.abs(c0 - orb[j][1]) <= 1) return false;
    }
  }
  return true;
}

/** Generate a random symmetric simple closed loop ('rot180' | 'mirror' | 'transpose') on the dual face grid. */
export function randomSymmetricLoop(rows, cols, rng, layout, { targetFill = null, steps = null, empty = null } = {}) {
  if (layout !== 'rot180' && layout !== 'mirror' && layout !== 'transpose') return null;
  if (layout === 'transpose' && rows !== cols) return null;
  const { fr, fc, F, inS, canToggle, toEdges } = makeDualGrid(rows, cols);
  if (fr <= 0 || fc <= 0) return null;
  const emptyBoard = empty || compile({ name: 'sym_sl', rows, cols, clues: [] });
  const orbitOf = (r, c) => {
    const r2 = layout === 'rot180' ? fr - 1 - r : layout === 'mirror' ? r : c;
    const c2 = layout === 'rot180' ? fc - 1 - c : layout === 'mirror' ? fc - 1 - c : r;
    return (r2 === r && c2 === c) ? [[r, c]] : [[r, c], [r2, c2]];
  };
  let faceCount = 0;
  const cr = (fr / 2) | 0, cc = (fc / 2) | 0;
  const seeds = layout === 'transpose'
    ? [[cr, cr]]
    : layout === 'mirror'
      ? (fc % 2 === 0 ? [[cr, cc - 1], [cr, cc]] : [[cr, cc]])
      : [[cr, cc], ...(fr % 2 === 0 ? [[cr - 1, cc]] : []), ...(fc % 2 === 0 ? [[cr, cc - 1]] : []), ...(fr % 2 === 0 && fc % 2 === 0 ? [[cr - 1, cc - 1]] : [])];
  for (const [sr, sc] of seeds) {
    if (sr >= 0 && sc >= 0 && sr < fr && sc < fc) {
      for (const [rr, ccc] of orbitOf(sr, sc)) {
        if (!inS[rr * fc + ccc]) { inS[rr * fc + ccc] = 1; faceCount++; }
      }
    }
  }
  const wantFrac = targetFill ?? (0.44 + 0.16 * rng());
  const totalSteps = steps ?? Math.max(120, F * 16);
  for (let s = 0; s < totalSteps; s++) {
    const r = (rng() * fr) | 0, c = (rng() * fc) | 0;
    const orb = orbitOf(r, c);
    const v0 = inS[r * fc + c];
    if (orb.length === 2 && inS[orb[1][0] * fc + orb[1][1]] !== v0) continue;
    if (v0 && faceCount - orb.length < 2) continue;
    const frac = faceCount / F;
    if (!v0 && frac > wantFrac + 0.14 && rng() < 0.72) continue;
    if (v0 && frac < wantFrac - 0.14 && rng() < 0.72) continue;
    // O(1) exact homotopy check whenever the orbit cells have disjoint 3x3 neighborhoods
    if (orb.length === 1 || orbitIsDisjoint(orb)) {
      if (!canToggle(r, c)) continue;
      for (let k = 0; k < orb.length; k++) inS[orb[k][0] * fc + orb[k][1]] ^= 1;
      faceCount += v0 ? -orb.length : orb.length;
      continue;
    }
    for (let k = 0; k < orb.length; k++) inS[orb[k][0] * fc + orb[k][1]] ^= 1;
    const { edges, loopCells } = toEdges();
    if (loopCells < 4 || !isSolved(emptyBoard, edges)) {
      for (let k = 0; k < orb.length; k++) inS[orb[k][0] * fc + orb[k][1]] ^= 1;
      continue;
    }
    faceCount += v0 ? -orb.length : orb.length;
  }
  const { edges, loopCells, emptyBorders, minQuadFill } = toEdges();
  return { edges, loopCells, faceCount, emptyBorders, minQuadFill };
}

/** Find every cell on `edges` where a White ('W') or Black ('B') circle is legally allowed. */
export function allowedClues(rows, cols, edges, grid = null) {
  const empty = grid || compile({ name: 'tmp', rows, cols, clues: [] });
  const whites = [], blacks = [];
  for (let i = 0; i < empty.N; i++) {
    const dirs = [];
    for (let d = 0; d < 4; d++) {
      const x = empty.ed[i * 4 + d];
      if (x >= 0 && edges[x] === E_ON) dirs.push(d);
    }
    if (dirs.length !== 2) continue;
    const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
    const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
    const s0 = ext0 >= 0 && edges[ext0] === E_ON;
    const s1 = ext1 >= 0 && edges[ext1] === E_ON;
    const r = (i / cols) | 0, c = i % cols;
    if (straight && !(s0 && s1)) whites.push({ r, c, t: 'W' });
    else if (!straight && s0 && s1) blacks.push({ r, c, t: 'B' });
  }
  return { whites, blacks };
}

/** Find the exact Slitherlink face count (0..3) for every valid dual face on `edges`. */
export function allowedSlither(rows, cols, edges, grid = null) {
  const empty = grid || compile({ name: 'tmp', rows, cols, clues: [] });
  const fr = rows - 1, fc = cols - 1;
  const out = [];
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      if (empty.hasVoids && (empty.faceExterior[f] || empty.faceHoleId[f] >= 0)) continue;
      const f4 = f * 4;
      let ok = true, cnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = empty.faceEdges[f4 + d];
        if (x < 0) { ok = false; break; }
        if (edges[x] === E_ON) cnt++;
      }
      if (ok && cnt <= 3) out.push({ r, c, n: cnt });
    }
  }
  return out;
}

/** Find every exact geometric Mid-loop dot (vertex 'C' or edge 'H'/'V') on `edges`. */
export function allowedMidloop(rows, cols, edges, grid = null, includeLen = false) {
  const empty = grid || compile({ name: 'tmp', rows, cols, clues: [] });
  const { ed } = empty;
  const out = [];
  for (let r = 0; r < rows; r++) {
    let c = 0;
    while (c < cols - 1) {
      const x = ed[(r * cols + c) * 4 + 1];
      if (x < 0 || edges[x] !== E_ON) { c++; continue; }
      const start = c;
      while (c < cols - 1) {
        const y = ed[(r * cols + c) * 4 + 1];
        if (y < 0 || edges[y] !== E_ON) break;
        c++;
      }
      const len = c - start;
      const dot = (len & 1) === 0
        ? { r, c: start + (len >> 1), dir: 'C' }
        : { r, c: start + (len >> 1), dir: 'H' };
      if (includeLen) dot.len = len;
      out.push(dot);
    }
  }
  for (let c = 0; c < cols; c++) {
    let r = 0;
    while (r < rows - 1) {
      const x = ed[(r * cols + c) * 4 + 2];
      if (x < 0 || edges[x] !== E_ON) { r++; continue; }
      const start = r;
      while (r < rows - 1) {
        const y = ed[(r * cols + c) * 4 + 2];
        if (y < 0 || edges[y] !== E_ON) break;
        r++;
      }
      const len = r - start;
      const dot = (len & 1) === 0
        ? { r: start + (len >> 1), c, dir: 'C' }
        : { r: start + (len >> 1), c, dir: 'V' };
      if (includeLen) dot.len = len;
      out.push(dot);
    }
  }
  const dirOrd = (d) => (d === 'C' ? 0 : d === 'H' ? 1 : 2);
  out.sort((a, b) => ((a.r * cols + a.c) * 3 + dirOrd(a.dir)) - ((b.r * cols + b.c) * 3 + dirOrd(b.dir)));
  return out;
}

/**
 * Symmetry/layout helpers for themed bonus corpuses.
 * Supported `layout` values for clueFilterFor:
 *   'none'         normal unconstrained clues
 *   'checkerboard' clues only on (r + c) % 2 === 0 (no two circles ever touch orthogonally)
 *   'interior'     no clues on the outer perimeter (rows 0/R-1, cols 0/C-1)
 *   'frame'        clues only in the outer 2-cell ring (blank hollow center)
 *   'stripes'      clues only on even rows (r % 2 === 0)
 *   'rot180'       exact 180° rotational symmetry (loop and circle colors)
 *   'mirror'       exact left-right mirror symmetry (loop and circle colors)
 *   'transpose'    exact diagonal-mirror symmetry (r, c) <-> (c, r) (square boards)
 *   'rot90'        exact 90° 4-fold rotational symmetry (loop and circle colors; square boards)
 *   'yinyang' / 'yinyang-mirror' / 'yinyang-transpose'  opposite-color symmetry (W <-> B)
 *   'cookie' / 'cookie-horiz' / 'cookie-diag'           half white, half black split (vertical / horizontal / diagonal)
 *   'cookie-angle' / 'cookie:<deg>'                     arbitrary-angle half white, half black split through board center
 * Fixed-mask layouts (handled by `maskPoints` / `generateMaskPuzzle`):
 *   'lattice', 'blocks2x2', 'quilt2x2', 'circle-ring', 'honeycomb', 'pillars', 'hourglass',
 *   'brackets', 'x-bracket', 'spiral', 'stairs', 'small-x', 'bricks', 'dominoes',
 *   'ltiles', 'mirror-ltiles', 'herringbone', 'slashes', 'zigzags'
 */
function clueFilterFor(layout, rows, cols, rng = null) {
  if (!layout || layout === 'none') return (cs) => cs;
  if (layout === 'checkerboard') return (cs) => cs.filter((c) => ((c.r + c.c) & 1) === 0);
  if (layout === 'interior') return (cs) => cs.filter((c) => c.r > 0 && c.r < rows - 1 && c.c > 0 && c.c < cols - 1);
  if (layout === 'frame') return (cs) => cs.filter((c) => c.r <= 1 || c.r >= rows - 2 || c.c <= 1 || c.c >= cols - 2);
  if (layout === 'stripes') return (cs) => cs.filter((c) => (c.r & 1) === 0);
  if (layout === 'rot180') {
    return (cs) => {
      const m = new Map(cs.map((c) => [c.r * cols + c.c, c.t]));
      return cs.filter((c) => m.get((rows - 1 - c.r) * cols + (cols - 1 - c.c)) === c.t);
    };
  }
  if (layout === 'mirror') {
    return (cs) => {
      const m = new Map(cs.map((c) => [c.r * cols + c.c, c.t]));
      return cs.filter((c) => m.get(c.r * cols + (cols - 1 - c.c)) === c.t);
    };
  }
  if (layout === 'transpose') {
    return (cs) => {
      const m = new Map(cs.map((c) => [c.r * cols + c.c, c.t]));
      return cs.filter((c) => m.get(c.c * cols + c.r) === c.t);
    };
  }
  if (layout === 'rot90') {
    return (cs) => {
      const m = new Map(cs.map((c) => [c.r * cols + c.c, c.t]));
      return cs.filter((c) => (
        m.get(c.c * cols + (rows - 1 - c.r)) === c.t
        && m.get((rows - 1 - c.r) * cols + (cols - 1 - c.c)) === c.t
        && m.get((cols - 1 - c.c) * cols + c.r) === c.t
      ));
    };
  }
  if (layout === 'yinyang' || layout === 'yinyang-mirror' || layout === 'yinyang-transpose') {
    if (layout === 'yinyang-transpose' && rows !== cols) throw new Error('yinyang-transpose layout requires a square board');
    return (cs) => {
      const m = new Map(cs.map((c) => [c.r * cols + c.c, c.t]));
      return cs.filter((c) => {
        const opp = layout === 'yinyang' ? (rows - 1 - c.r) * cols + (cols - 1 - c.c)
          : layout === 'yinyang-mirror' ? c.r * cols + (cols - 1 - c.c)
          : c.c * cols + c.r;
        if (opp === c.r * cols + c.c) return false;
        const ot = m.get(opp);
        return ot && ot !== c.t;
      });
    };
  }
  if (layout === 'cookie') {
    return (cs) => cs.filter((c) => (c.t === 'W' ? c.c < (cols >> 1) : c.c >= (cols >> 1)));
  }
  if (layout === 'cookie-horiz') {
    return (cs) => cs.filter((c) => (c.t === 'W' ? c.r < (rows >> 1) : c.r >= (rows >> 1)));
  }
  if (layout === 'cookie-diag') {
    const diag = (rows - 1) * (cols - 1);
    return (cs) => cs.filter((c) => {
      const lhs = c.r * (cols - 1) + c.c * (rows - 1);
      return c.t === 'W' ? lhs < diag : lhs > diag;
    });
  }
  if (layout === 'cookie-angle' || (typeof layout === 'string' && layout.startsWith('cookie:'))) {
    let theta;
    if (layout === 'cookie-angle') {
      theta = (rng ? rng() : 0) * Math.PI * 2;
    } else {
      const deg = Number(layout.slice('cookie:'.length));
      if (!Number.isFinite(deg)) throw new Error(`Invalid cookie angle "${layout}"`);
      theta = (deg * Math.PI) / 180;
    }
    const cx = (cols - 1) / 2;
    const cy = (rows - 1) / 2;
    const nx = Math.cos(theta);
    const ny = Math.sin(theta);
    const EPS = 1e-6;
    return (cs) => cs.filter((c) => {
      const d = (c.c - cx) * nx + (c.r - cy) * ny;
      return c.t === 'W' ? d < -EPS : d > EPS;
    });
  }
  throw new Error(`Unknown layout "${layout}"`);
}

export function clueOrbitKeys(layout, rows, cols, r, c) {
  let pts;
  if (layout === 'rot180' || layout === 'yinyang') {
    pts = [[r, c], [rows - 1 - r, cols - 1 - c]];
  } else if (layout === 'mirror' || layout === 'yinyang-mirror') {
    pts = [[r, c], [r, cols - 1 - c]];
  } else if (layout === 'transpose' || layout === 'yinyang-transpose') {
    pts = [[r, c], [c, r]];
  } else if (layout === 'rot90') {
    pts = [[r, c], [c, rows - 1 - r], [rows - 1 - r, cols - 1 - c], [cols - 1 - c, r]];
  } else {
    return [r * cols + c];
  }
  return [...new Set(pts.map(([rr, cc]) => rr * cols + cc))];
}

/**
 * Build a random closed loop and locally anneal dual faces near undecided edges until
 * `propagate` leaves 0 (or very few) undecided edges for the requested style/layout's allowed clues.
 */
export function tightLoop(rows, cols, rng, {
  style = 'balanced',
  layout = 'none',
  minFill = null,
  maxSteps = null,
} = {}) {
  const { fr, fc, F, inS, canToggle, toEdges } = makeDualGrid(rows, cols);
  const symFaces = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose' || layout === 'rot90') ? layout : null;
  if ((layout === 'rot90' || layout === 'transpose' || layout === 'yinyang-transpose') && rows !== cols) throw new Error(`${layout} layout requires a square board`);

  const orbitOf = (r, c) => {
    if (!symFaces) return [[r, c]];
    if (symFaces !== 'rot90') {
      const r2 = symFaces === 'rot180' ? fr - 1 - r : symFaces === 'mirror' ? r : c;
      const c2 = symFaces === 'rot180' ? fc - 1 - c : symFaces === 'mirror' ? fc - 1 - c : r;
      return (r2 === r && c2 === c) ? [[r, c]] : [[r, c], [r2, c2]];
    }
    const pts = [[r, c], [c, fr - 1 - r], [fr - 1 - r, fc - 1 - c], [fc - 1 - c, r]];
    const out = [];
    for (let i = 0; i < 4; i++) {
      const rr = pts[i][0], cc = pts[i][1];
      let dup = false;
      for (let j = 0; j < out.length; j++) if (out[j][0] === rr && out[j][1] === cc) { dup = true; break; }
      if (!dup) out.push([rr, cc]);
    }
    return out;
  };
  const emptyBoard = symFaces ? compile({ name: 'sym', rows, cols, clues: [] }) : null;
  let faceCount = 0;

  const tryToggle = (r, c, minFaces = 2) => {
    if (!symFaces) {
      const idx = r * fc + c;
      if (inS[idx] && faceCount <= minFaces) return null;
      if (!canToggle(r, c)) return null;
      inS[idx] ^= 1;
      faceCount += inS[idx] ? 1 : -1;
      return [[r, c]];
    }
    const orb = orbitOf(r, c);
    const v0 = inS[orb[0][0] * fc + orb[0][1]];
    for (let k = 1; k < orb.length; k++) if (inS[orb[k][0] * fc + orb[k][1]] !== v0) return null;
    if (v0 && faceCount - orb.length < minFaces) return null;
    if (orb.length === 1 || orbitIsDisjoint(orb)) {
      if (!canToggle(r, c)) return null;
      for (let k = 0; k < orb.length; k++) inS[orb[k][0] * fc + orb[k][1]] ^= 1;
      faceCount += v0 ? -orb.length : orb.length;
      return orb;
    }
    for (let k = 0; k < orb.length; k++) inS[orb[k][0] * fc + orb[k][1]] ^= 1;
    const { edges, loopCells } = toEdges();
    if (loopCells < 4 || !isSolved(emptyBoard, edges)) {
      for (let k = 0; k < orb.length; k++) inS[orb[k][0] * fc + orb[k][1]] ^= 1;
      return null;
    }
    faceCount += v0 ? -orb.length : orb.length;
    return orb;
  };
  const undoToggle = (orb) => {
    const v0 = inS[orb[0][0] * fc + orb[0][1]];
    for (const [rr, cc] of orb) inS[rr * fc + cc] ^= 1;
    faceCount += v0 ? -orb.length : orb.length;
  };

  const isExactHamSeed = !symFaces && minFill >= 1.0 && (rows & 1) === 0 && (cols & 1) === 0;
  const seedExactHam = () => {
    inS.fill(0);
    faceCount = 0;
    const hr = rows >> 1, hc = cols >> 1;
    for (let r = 0; r < hr; r++) {
      for (let c = 0; c < hc; c++) {
        inS[(2 * r) * fc + (2 * c)] = 1;
        faceCount++;
      }
    }
    const vis = new Uint8Array(hr * hc);
    const start = (rng() * hr * hc) | 0;
    vis[start] = 1;
    const frontier = [];
    const addNbrs = (u) => {
      const rr = (u / hc) | 0, cc = u % hc;
      if (rr > 0 && !vis[(rr - 1) * hc + cc]) frontier.push([rr, cc, rr - 1, cc]);
      if (rr + 1 < hr && !vis[(rr + 1) * hc + cc]) frontier.push([rr, cc, rr + 1, cc]);
      if (cc > 0 && !vis[rr * hc + (cc - 1)]) frontier.push([rr, cc, rr, cc - 1]);
      if (cc + 1 < hc && !vis[rr * hc + (cc + 1)]) frontier.push([rr, cc, rr, cc + 1]);
    };
    addNbrs(start);
    while (frontier.length) {
      const k = (rng() * frontier.length) | 0;
      const [rr, cc, nr, nc] = frontier[k];
      frontier[k] = frontier[frontier.length - 1];
      frontier.pop();
      const v = nr * hc + nc;
      if (vis[v]) continue;
      vis[v] = 1;
      inS[(rr + nr) * fc + (cc + nc)] = 1;
      faceCount++;
      addNbrs(v);
    }
  };

  // Seed initial connected dual face region
  if (isExactHamSeed) {
    seedExactHam();
  } else if (symFaces) {
    const cr = (fr / 2) | 0, cc = (fc / 2) | 0;
    const seeds = symFaces === 'transpose'
      ? [[cr, cr]]
      : symFaces === 'mirror'
        ? (fc % 2 === 0 ? [[cr, cc - 1], [cr, cc]] : [[cr, cc]])
        : [[cr, cc], ...(fr % 2 === 0 ? [[cr - 1, cc]] : []), ...(fc % 2 === 0 ? [[cr, cc - 1]] : []), ...(fr % 2 === 0 && fc % 2 === 0 ? [[cr - 1, cc - 1]] : [])];
    for (const [sr, sc] of seeds) {
      if (sr >= 0 && sc >= 0 && sr < fr && sc < fc) {
        for (const [rr, ccc] of orbitOf(sr, sc)) {
          if (!inS[rr * fc + ccc]) { inS[rr * fc + ccc] = 1; faceCount++; }
        }
      }
    }
  } else if (fr >= fc * 2) {
    const sc = (rng() * fc) | 0;
    for (let r = 0; r < fr; r++) { inS[r * fc + sc] = 1; faceCount++; }
  } else if (fc >= fr * 2) {
    const sr = (rng() * fr) | 0;
    for (let c = 0; c < fc; c++) { inS[sr * fc + c] = 1; faceCount++; }
  } else {
    inS[((rng() * fr) | 0) * fc + ((rng() * fc) | 0)] = 1;
    faceCount = 1;
  }

  const wantFrac = minFill >= 0.95 ? 0.5 : (0.42 + 0.22 * rng());
  for (let s = 0; !isExactHamSeed && s < Math.max(80, F * 16); s++) {
    const r = (rng() * fr) | 0, c = (rng() * fc) | 0, idx = r * fc + c;
    const frac = faceCount / F;
    if (!inS[idx] && frac > wantFrac + 0.14 && rng() < 0.72) continue;
    if (inS[idx] && frac < wantFrac - 0.14 && rng() < 0.72) continue;
    tryToggle(r, c, 2);
  }

  const N = rows * cols;
  const fillRatio = minFill ?? (N >= 25 ? 0.55 : 0.48);
  const minLoop = Math.max(8, Math.floor(N * fillRatio));
  const reqQuadFill = rows >= 12 && cols >= 12 ? Math.min(0.50, fillRatio * 0.85)
    : rows >= 8 && cols >= 8 ? Math.min(0.35, fillRatio * 0.8)
    : 0;
  const filterClues = clueFilterFor(layout, rows, cols, rng);
  const stepsLimit = maxSteps ?? Math.max(500, Math.min(6000, F * 5 + (layout !== 'none' ? 300 : 0) + (minFill >= 0.95 ? 700 : 0)));
  // Compile grid topology once and reuse across all annealing evaluations
  const baseGrid = compile({ name: 'tl', rows, cols, clues: [] });
  const tlClue = new Uint8Array(N);
  const tlClueAt = new Int16Array(N);
  const tlGrayAt = new Int16Array(N);

  const evaluate = () => {
    const { edges, loopCells, minR, maxR, minC, maxC, emptyBorders, quadFills, qTot, minQuadFill } = toEdges();
    const { whites, blacks } = allowedClues(rows, cols, edges, baseGrid);
    const pool = style === 'white' ? whites
      : style === 'black' ? blacks
      : style === 'gray-all' ? whites.concat(blacks).map((c) => ({ r: c.r, c: c.c, t: 'G' }))
      : whites.concat(blacks);
    const clues = filterClues(pool);
    tlClue.fill(0);
    tlClueAt.fill(-1);
    tlGrayAt.fill(-1);
    const clueCells = [], wIdx = [], bIdx = [], gIdx = [];
    for (let k = 0; k < clues.length; k++) {
      const cl = clues[k];
      const i = cl.r * cols + cl.c;
      tlClueAt[i] = k;
      tlClue[i] = cl.t === 'W' ? WHITE : cl.t === 'B' ? BLACK : GRAY;
      clueCells.push(i);
      if (cl.t === 'W') wIdx.push(i);
      else if (cl.t === 'B') bIdx.push(i);
      else { tlGrayAt[i] = gIdx.length; gIdx.push(i); }
    }
    const P = {
      name: 'tl', rows, cols, clues,
      N: baseGrid.N, K: 4, numEdges: baseGrid.numEdges,
      clue: tlClue, clueAt: tlClueAt, clueCells, whites: wIdx, blacks: bIdx, grays: gIdx, grayAt: tlGrayAt,
      nb: baseGrid.nb, ed: baseGrid.ed, step2: baseGrid.step2, ed2: baseGrid.ed2,
      edgeA: baseGrid.edgeA, edgeB: baseGrid.edgeB,
      _ecOff: null, _ecData: null,
    };
    const st = initialState(P);
    propagate(P, st);
    const unkEdges = [];
    for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0 && st.e[x] === E_UNKNOWN) unkEdges.push(x);
    const sizePenalty = loopCells < minLoop ? (minLoop - loopCells) * (minFill >= 0.95 ? 4 : 2) : 0;
    const borderPenalty = emptyBorders * 6;
    let quadPenalty = 0, weakestQuad = -1, weakestFill = reqQuadFill;
    if (reqQuadFill > 0) {
      for (let q = 0; q < 4; q++) {
        if (quadFills[q] < reqQuadFill) {
          quadPenalty += Math.ceil((reqQuadFill - quadFills[q]) * qTot[q]) * 3;
          if (quadFills[q] < weakestFill) { weakestFill = quadFills[q]; weakestQuad = q; }
        }
      }
    }
    const wOut = clues.filter((c) => c.t === 'W');
    const bOut = clues.filter((c) => c.t === 'B');
    return {
      score: unkEdges.length + sizePenalty + borderPenalty + quadPenalty,
      unk: unkEdges.length, unkEdges, P, edges, loopCells, emptyBorders, minR, maxR, minC, maxC,
      quadFills, minQuadFill, weakestQuad,
      clues, whites: wOut, blacks: bOut,
    };
  };

  const finalize = (res) => {
    res.P = compile({ name: 'tl', rows, cols, clues: res.clues });
    return res;
  };

  let cur = evaluate();
  if (isExactHamSeed) {
    // Re-sample O(N) spanning-tree Hamiltonian cycles until one is 100% tight (usually <10 tries, ~10ms)
    for (let t = 0; t < 40 && cur.score > 0; t++) {
      seedExactHam();
      const nxt = evaluate();
      if (nxt.score < cur.score) cur = nxt;
    }
    return finalize(cur);
  }
  const fMidR = fr >> 1, fMidC = fc >> 1;
  for (let step = 0; step < stepsLimit && cur.score > 0; step++) {
    let r, c;
    if (cur.emptyBorders > 0 && rng() < 0.35) {
      const pick = [];
      if (cur.minR > 0) pick.push([Math.max(0, cur.minR - 1), (rng() * fc) | 0]);
      if (cur.maxR < rows - 1) pick.push([Math.min(fr - 1, cur.maxR), (rng() * fc) | 0]);
      if (cur.minC > 0) pick.push([(rng() * fr) | 0, Math.max(0, cur.minC - 1)]);
      if (cur.maxC < cols - 1) pick.push([(rng() * fr) | 0, Math.min(fc - 1, cur.maxC)]);
      [r, c] = pick[(rng() * pick.length) | 0];
    } else if (cur.weakestQuad >= 0 && rng() < 0.35) {
      const qr = cur.weakestQuad >= 2 ? fMidR + ((rng() * (fr - fMidR)) | 0) : ((rng() * Math.max(1, fMidR)) | 0);
      const qc = (cur.weakestQuad & 1) ? fMidC + ((rng() * (fc - fMidC)) | 0) : ((rng() * Math.max(1, fMidC)) | 0);
      r = Math.min(fr - 1, qr);
      c = Math.min(fc - 1, qc);
    } else if (cur.unkEdges.length && rng() < 0.85) {
      const x = cur.unkEdges[(rng() * cur.unkEdges.length) | 0];
      const a = cur.P.edgeA[x], ar = (a / cols) | 0, ac = a % cols;
      const cand = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = ar + dr, cc = ac + dc;
          if (rr >= 0 && cc >= 0 && rr < fr && cc < fc) cand.push([rr, cc]);
        }
      }
      [r, c] = cand[(rng() * cand.length) | 0];
    } else {
      r = (rng() * fr) | 0;
      c = (rng() * fc) | 0;
    }
    const orb = tryToggle(r, c, 3);
    if (!orb) continue;
    const nxt = evaluate();
    const temp = Math.max(0.2, 4 * (1 - step / stepsLimit));
    if (nxt.score <= cur.score || rng() < Math.exp((cur.score - nxt.score) / temp) * 0.25) {
      cur = nxt;
    } else {
      undoToggle(orb);
    }
  }
  return finalize(cur);
}

export const BEGINNER_UPTO = RULES.findIndex((r) => r.tier !== 'Beginner');
export const MEDIUM_UPTO = RULES.findIndex((r) => r.tier !== 'Beginner' && r.tier !== 'Medium');

/** Build symmetric edge index mapping for `layout` ('rot180' | 'mirror' | 'transpose'). */
export function symEdgeMapFor(P, layout) {
  const { rows, cols, numEdges, edgeA, edgeB, nb, ed } = P;
  const mapCell = (i) => {
    const r = (i / cols) | 0, c = i % cols;
    if (layout === 'rot180') return (rows - 1 - r) * cols + (cols - 1 - c);
    if (layout === 'mirror') return r * cols + (cols - 1 - c);
    return c * cols + r;
  };
  const em = new Int32Array(numEdges).fill(-1);
  for (let x = 0; x < numEdges; x++) {
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    const a2 = mapCell(a), b2 = mapCell(b);
    for (let d = 0; d < 4; d++) {
      if (nb[a2 * 4 + d] === b2) { em[x] = ed[a2 * 4 + d]; break; }
    }
  }
  return em;
}

/** True if a symmetric Hamiltonian cycle on a void-free `rows x cols` grid is mathematically impossible. */
export function isImpossibleSymFull(rows, cols, layout) {
  if (layout === 'transpose' && rows >= 4) return true;
  if (layout === 'mirror' && (cols & 1) && rows >= 4) return true;
  return false;
}

/** Sample a random symmetric Hamiltonian cycle on `emptyFull` for 'rot180', 'mirror', or 'transpose'. */
export function sampleSymmetricFullLoop(emptyFull, layout, rand, maxNodes = 4000) {
  if (layout === 'transpose' && emptyFull.rows !== emptyFull.cols) return null;
  if (!emptyFull.hasVoids && isImpossibleSymFull(emptyFull.rows, emptyFull.cols, layout)) return null;
  const em = symEdgeMapFor(emptyFull, layout);
  const { N, numEdges, ed, edgeA } = emptyFull;
  let nodes = 0;

  const pickBranchEdge = (st) => {
    const e = st.e;
    // Prefer an unknown edge incident to an open degree-1 endpoint with fewest unknown exits (MRV)
    let bestUnk = 5;
    const mrv = [];
    for (let i = 0; i < N; i++) {
      if (emptyFull.isVoid && emptyFull.isVoid[i]) continue;
      let on = 0, unk = 0;
      const i4 = i * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[i4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) on++;
        else if (e[x] === E_UNKNOWN) unk++;
      }
      if (on === 1 && unk > 0) {
        if (unk < bestUnk) { bestUnk = unk; mrv.length = 0; }
        if (unk === bestUnk) {
          for (let d = 0; d < 4; d++) {
            const x = ed[i4 + d];
            if (x >= 0 && e[x] === E_UNKNOWN) mrv.push(x);
          }
        }
      }
    }
    if (mrv.length) return mrv[(rand() * mrv.length) | 0];
    const cands = [];
    for (let x = 0; x < numEdges; x++) if (edgeA[x] >= 0 && e[x] === E_UNKNOWN) cands.push(x);
    return cands.length ? cands[(rand() * cands.length) | 0] : -1;
  };

  const dfs = (st) => {
    if (++nodes > maxNodes) return null;
    const x = pickBranchEdge(st);
    if (x < 0) return isSolved(emptyFull, st.e) ? st.e : null;
    const tx = em[x];
    const vals = rand() < 0.5 ? [E_ON, E_OFF] : [E_OFF, E_ON];
    for (let vi = 0; vi < 2; vi++) {
      const v = vals[vi];
      const s2 = vi === 0 ? cloneState(st) : st;
      s2.e[x] = v;
      if (!propagate(emptyFull, s2, x)) continue;
      if (tx >= 0 && tx !== x) {
        if (s2.e[tx] === E_UNKNOWN) {
          s2.e[tx] = v;
          if (!propagate(emptyFull, s2, tx)) continue;
        } else if (s2.e[tx] !== v) {
          continue;
        }
      }
      // Fixpoint symmetry closure: any newly propagated edge forces its symmetric partner
      let symOk = true, symChanged = true;
      while (symChanged && symOk) {
        symChanged = false;
        for (let e = 0; e < numEdges; e++) {
          if (edgeA[e] < 0 || s2.e[e] === E_UNKNOWN) continue;
          const te = em[e];
          if (te < 0 || te === e) continue;
          if (s2.e[te] === E_UNKNOWN) {
            s2.e[te] = s2.e[e];
            if (!propagate(emptyFull, s2, te)) { symOk = false; break; }
            symChanged = true;
          } else if (s2.e[te] !== s2.e[e]) {
            symOk = false;
            break;
          }
        }
      }
      if (!symOk) continue;
      const got = dfs(s2);
      if (got) return got;
    }
    return null;
  };
  const st0 = initialState(emptyFull);
  // For rot180 on even x odd without voids, the single self-symmetric center edge cannot lie on a simple symmetric cycle
  if (layout === 'rot180' && !emptyFull.hasVoids && (((emptyFull.rows & 1) ^ (emptyFull.cols & 1)) === 1)) {
    for (let e = 0; e < numEdges; e++) if (edgeA[e] >= 0 && em[e] === e) st0.e[e] = E_OFF;
  }
  if (!propagate(emptyFull, st0)) return null;
  return dfs(st0);
}

// ------------------------------------------------------------ Shaped / Cutout boards (Swiss cheese)

/** Generate organic random interior cutouts ("Swiss cheese") on `rows x cols` with no dead ends. */
export function swissCheeseVoids(rows, cols, rng, { minHoles = null, maxHoles = null, balanced = false } = {}) {
  const area = rows * cols;
  const loHoles = minHoles ?? Math.max(3, Math.round(area * 0.032));
  const hiHoles = maxHoles ?? Math.max(loHoles + 2, Math.round(area * 0.052));
  const stamps = balanced ? [
    [[0, 0], [0, 1]],                               // 1x2 domino (1 light + 1 dark)
    [[0, 0], [1, 0]],                               // 2x1 domino (1 light + 1 dark)
    [[0, 0], [0, 1], [1, 0], [1, 1]],               // 2x2 pocket (2 light + 2 dark)
  ] : [
    [[0, 0]],                                       // 1x1 pinhole
    [[0, 0]],                                       // 1x1 pinhole (higher weight)
    [[0, 0], [0, 1]],                               // 1x2 bar
    [[0, 0], [1, 0]],                               // 2x1 bar
    [[0, 0], [0, 1], [1, 0], [1, 1]],               // 2x2 pocket
    [[0, 0], [0, 1], [1, 0]],                       // 3-cell L pocket
  ];
  if (rows >= 12 && cols >= 12) {
    stamps.push(
      [[0, 0], [0, 1], [1, 0], [1, 1]],                             // extra 2x2 weight on big boards
      [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2]],             // 2x3 pocket
      [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]],             // 3x2 pocket
    );
  }
  if (!balanced && (rows >= 16 || cols >= 16)) {
    stamps.push(
      [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [2, 0], [2, 1], [2, 2]], // 3x3 chunk
    );
  }
  const grid = new Uint8Array(rows * cols);
  const targetHoles = loHoles + ((rng() * (hiHoles - loHoles + 1)) | 0);
  const voids = [];
  let holes = 0;
  const maxTries = Math.max(140, targetHoles * 35);
  for (let tries = 0; tries < maxTries && holes < targetHoles; tries++) {
    const stamp = stamps[(rng() * stamps.length) | 0];
    const r0 = 1 + ((rng() * (rows - 2)) | 0);
    const c0 = 1 + ((rng() * (cols - 2)) | 0);
    let ok = true;
    const cells = [];
    for (const [dr, dc] of stamp) {
      const r = r0 + dr, c = c0 + dc;
      if (r < 1 || r >= rows - 1 || c < 1 || c >= cols - 1) { ok = false; break; }
      cells.push([r, c]);
    }
    if (!ok) continue;
    // Keep at least 1 active cell separating distinct holes (orthogonal & diagonal) so every hole is crisp
    for (const [r, c] of cells) {
      for (let nr = r - 1; nr <= r + 1 && ok; nr++) {
        for (let nc = c - 1; nc <= c + 1; nc++) {
          if (grid[nr * cols + nc]) { ok = false; break; }
        }
      }
      if (!ok) break;
    }
    if (!ok) continue;
    for (const [r, c] of cells) {
      grid[r * cols + c] = 1;
      voids.push({ r, c });
    }
    holes++;
  }
  voids.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
  return voids;
}

/**
 * Dual-face loop representation for any shaped board (supporting exterior cutouts and interior holes).
 * - Exterior cutout faces (`P.faceExterior`) are pinned to 0.
 * - Regular 4-active-corner faces toggle in O(1) via `canToggle(r, c)`.
 * - Interior hole super-faces (`P.holeList[h]`) toggle all together via an exact single-cycle check.
 */
function makeShapedDualGrid(P) {
  const { rows, cols, N, faceExterior, faceHoleId, holeList } = P;
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const inS = new Uint8Array(F);
  const regFaces = [];
  for (let f = 0; f < F; f++) {
    if (faceExterior && faceExterior[f]) continue;
    if (faceHoleId && faceHoleId[f] >= 0) continue;
    regFaces.push(f);
  }
  const at = (r, c) => {
    if (r < 0 || c < 0 || r >= fr || c >= fc) return 0;
    return inS[r * fc + c];
  };
  const canToggleReg = (r, c) => {
    const a0 = at(r - 1, c), a1 = at(r - 1, c + 1), a2 = at(r, c + 1), a3 = at(r + 1, c + 1);
    const a4 = at(r + 1, c), a5 = at(r + 1, c - 1), a6 = at(r, c - 1), a7 = at(r - 1, c - 1);
    const orth = a0 + a2 + a4 + a6;
    if (orth === 0 || orth === 4) return false;
    const trans = (a0 !== a1) + (a1 !== a2) + (a2 !== a3) + (a3 !== a4)
      + (a4 !== a5) + (a5 !== a6) + (a6 !== a7) + (a7 !== a0);
    return trans === 2;
  };
  const toEdges = () => {
    const edges = new Int8Array(2 * N);
    edges.fill(E_OFF);
    const deg = new Uint8Array(N);
    let loopCells = 0, start = -1, valid = true;
    for (let x = 0; x < P.numEdges; x++) {
      const a = P.edgeA[x];
      if (a < 0) continue;
      const r = (a / cols) | 0, c = a % cols;
      const on = (x & 1) === 0
        ? (at(r - 1, c) ^ at(r, c))
        : (at(r, c - 1) ^ at(r, c));
      if (on) {
        edges[x] = E_ON;
        const b = P.edgeB[x];
        deg[a]++; deg[b]++;
      }
    }
    for (let i = 0; i < N; i++) {
      if (deg[i] === 2) { loopCells++; if (start < 0) start = i; }
      else if (deg[i] !== 0) valid = false;
    }
    if (valid && loopCells >= 4) {
      let prev = -1, cur = start, steps = 0;
      do {
        let nxt = -1;
        for (let d = 0; d < 4; d++) {
          const x = P.ed[cur * 4 + d];
          if (x >= 0 && edges[x] === E_ON) {
            const j = P.nb[cur * 4 + d];
            if (j !== prev) { nxt = j; break; }
          }
        }
        if (nxt < 0) { valid = false; break; }
        prev = cur; cur = nxt; steps++;
      } while (cur !== start && steps <= loopCells);
      if (steps !== loopCells) valid = false;
    } else {
      valid = false;
    }
    return { edges, loopCells, valid };
  };
  const tryToggleHole = (hid) => {
    const grp = holeList[hid];
    const cur = inS[grp[0]];
    const next = cur ? 0 : 1;
    for (let i = 0; i < grp.length; i++) inS[grp[i]] = next;
    const res = toEdges();
    if (!res.valid) {
      for (let i = 0; i < grp.length; i++) inS[grp[i]] = cur;
      return false;
    }
    return true;
  };
  return { fr, fc, F, inS, regFaces, holeList: holeList || [], at, canToggleReg, tryToggleHole, toEdges };
}

/** Generate a random simple closed loop on compiled empty shaped board `P`. */
export function randomShapedLoop(P, rng, { targetFill = null, steps = null } = {}) {
  const g = makeShapedDualGrid(P);
  const { fc, F, inS, regFaces, holeList, at, canToggleReg, tryToggleHole, toEdges } = g;
  const activeFaces = regFaces.length + holeList.reduce((acc, h) => acc + h.length, 0);
  if (activeFaces === 0) throw new Error('shaped board has no dual faces');

  // Seed either an interior hole (so loops wrap around donuts!) or a random regular face
  let faceCount = 0;
  if (holeList.length > 0 && (regFaces.length === 0 || rng() < 0.55)) {
    const grp = holeList[(rng() * holeList.length) | 0];
    for (const f of grp) inS[f] = 1;
    faceCount = grp.length;
  } else {
    const f0 = regFaces[(rng() * regFaces.length) | 0];
    inS[f0] = 1;
    faceCount = 1;
  }

  const wantFrac = targetFill ?? (0.42 + 0.24 * rng());
  const totalSteps = steps ?? Math.max(120, F * 18);
  for (let s = 0; s < totalSteps; s++) {
    if (holeList.length > 0 && rng() < 0.14) {
      const hid = (rng() * holeList.length) | 0;
      const grp = holeList[hid];
      const was = inS[grp[0]];
      if (was && faceCount <= grp.length) continue;
      if (tryToggleHole(hid)) faceCount += was ? -grp.length : grp.length;
      continue;
    }
    if (!regFaces.length) continue;
    const f = regFaces[(rng() * regFaces.length) | 0];
    const r = (f / fc) | 0, c = f % fc;
    const cur = inS[f];
    if (cur && faceCount <= 2) continue;
    if (!canToggleReg(r, c)) continue;
    const frac = faceCount / activeFaces;
    if (!cur && frac > wantFrac + 0.14 && rng() < 0.72) continue;
    if (cur && frac < wantFrac - 0.14 && rng() < 0.72) continue;
    const orth = at(r - 1, c) + at(r, c + 1) + at(r + 1, c) + at(r, c - 1);
    if (!cur && orth === 2 && rng() < 0.3) continue;
    inS[f] = cur ? 0 : 1;
    faceCount += cur ? -1 : 1;
  }
  const res = toEdges();
  return { ...res, grid: g };
}

/** Fast check: does exact propagation alone solve `P` to a valid loop? */
export function solvedByPropagate(P) {
  const st = initialState(P);
  if (!propagate(P, st)) return false;
  for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0 && st.e[x] === E_UNKNOWN) return false;
  return isSolved(P, st.e);
}

/** Return the distinct dual-face indices in `(r, c)`'s symmetry orbit under `symLayout` (`rot180` | `mirror` | `transpose`). */
export function faceOrbitKeys(symLayout, fr, fc, r, c) {
  const k0 = r * fc + c;
  if (!symLayout) return [k0];
  const r2 = symLayout === 'rot180' ? fr - 1 - r : symLayout === 'mirror' ? r : c;
  const c2 = symLayout === 'rot180' ? fc - 1 - c : symLayout === 'mirror' ? fc - 1 - c : r;
  const k1 = r2 * fc + c2;
  return k1 === k0 ? [k0] : [k0, k1];
}

/** Fast hybrid/full-board necessity check: return true iff `altP` has at least 2 solutions. */
/**
 * Fast O(F) constructive check for a second valid solution to `altP` near known solution `solE`:
 * tests 1-face and 2-face domino XOR detours on `solE` and validates with `isSolved(altP, cand)`.
 * Avoids 25k-node search timeouts on large underconstrained hybrid boards (e.g. 16x16).
 */
function hasLocalDetourSolution(altP, solE) {
  if (!solE) return false;
  const { rows, cols, edgeA } = altP;
  const fr = rows - 1, fc = cols - 1;
  const cand = new Int8Array(solE);
  const flipFace = (r, c) => {
    const e0 = 2 * (r * cols + c);
    const e1 = 2 * ((r + 1) * cols + c);
    const e2 = 2 * (r * cols + c) + 1;
    const e3 = 2 * (r * cols + c + 1) + 1;
    if (edgeA[e0] < 0 || edgeA[e1] < 0 || edgeA[e2] < 0 || edgeA[e3] < 0) return false;
    cand[e0] = cand[e0] === E_ON ? E_OFF : E_ON;
    cand[e1] = cand[e1] === E_ON ? E_OFF : E_ON;
    cand[e2] = cand[e2] === E_ON ? E_OFF : E_ON;
    cand[e3] = cand[e3] === E_ON ? E_OFF : E_ON;
    return true;
  };
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      if (!flipFace(r, c)) continue;
      const ok = isSolved(altP, cand);
      flipFace(r, c);
      if (ok) return true;
    }
  }
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      if (c + 1 < fc && flipFace(r, c)) {
        if (flipFace(r, c + 1)) {
          const ok = isSolved(altP, cand);
          flipFace(r, c + 1);
          if (ok) { flipFace(r, c); return true; }
        }
        flipFace(r, c);
      }
      if (r + 1 < fr && flipFace(r, c)) {
        if (flipFace(r + 1, c)) {
          const ok = isSolved(altP, cand);
          flipFace(r + 1, c);
          if (ok) { flipFace(r, c); return true; }
        }
        flipFace(r, c);
      }
    }
  }
  return false;
}

export function hasSecondSolution(altP, rand, maxNodes = 30000, knownSolE = null) {
  if (knownSolE && hasLocalDetourSolution(altP, knownSolE)) return true;
  if (solvedByPropagate(altP)) return false;
  return solve(altP, { limit: 2, maxNodes, rng: rand }).count >= 2;
}

/**
 * Unified mutual-necessity check for any hybrid or full-board puzzle `P` (mirrors `tools/audit_books.mjs`).
 * Verifies that dropping `fullBoard` (when active) OR dropping any single clue family (when >= 2 families
 * are active, or when paired with `fullBoard`) leaves at least 2 valid solutions.
 */
/** True if two edge arrays match on all active edges of compiled puzzle `P`. */
export function edgesEqual(P, a, b) {
  if (!a || !b) return false;
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0 && a[x] !== b[x]) return false;
  }
  return true;
}

const ARM_DR = [-1, 0, 1, 0];
const ARM_DC = [0, 1, 0, -1];

/**
 * Visit every degree-2 loop vertex `(r, c)` on a `rows × cols` grid with its two incident
 * directions `(d1, d2)` and straight arm lengths `(l1, l2)` along loop `edges`.
 */
export function forEachLoopVertexArms(rows, cols, edges, fn) {
  const edgeOf = (r, c, d) => {
    if (d === 0) return r > 0 ? 2 * ((r - 1) * cols + c) + 1 : -1;
    if (d === 1) return c < cols - 1 ? 2 * (r * cols + c) : -1;
    if (d === 2) return r < rows - 1 ? 2 * (r * cols + c) + 1 : -1;
    return c > 0 ? 2 * (r * cols + (c - 1)) : -1;
  };
  const armLen = (r, c, d) => {
    let len = 0, rr = r, cc = c;
    while (true) {
      const x = edgeOf(rr, cc, d);
      if (x < 0 || edges[x] !== E_ON) break;
      len++;
      rr += ARM_DR[d];
      cc += ARM_DC[d];
    }
    return len;
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let d1 = -1, d2 = -1, cnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = edgeOf(r, c, d);
        if (x >= 0 && edges[x] === E_ON) {
          if (cnt === 0) d1 = d;
          else if (cnt === 1) d2 = d;
          cnt++;
        }
      }
      if (cnt !== 2) continue;
      fn(r, c, d1, d2, armLen(r, c, d1), armLen(r, c, d2));
    }
  }
}

export function checkHybridNecessity(P, rand, { maxNodes = 30000, knownSolE = null } = {}) {
  const variantFields = {};
  const families = [];
  if (P.clues && P.clues.length) families.push({ key: 'clues', v: null });
  for (const v of VARIANTS_CANONICAL) {
    if (v.active(P)) {
      variantFields[v.field] = P[v.field];
      families.push({ key: v.field, v });
    }
  }
  const regionFamKeys = new Set(['regionVisits', 'detour']);
  const regionFamCount = families.filter((f) => regionFamKeys.has(f.key)).length;
  const baseOpts = {
    name: P.name,
    rows: P.rows,
    cols: P.cols,
    clues: P.clues || [],
    ...variantFields,
    ...(P.regions && P.regions.length ? { regions: P.regions } : {}),
    ...(P.voids && P.voids.length ? { voids: P.voids } : {}),
    ...(P.givens && P.givens.length ? { givens: P.givens } : {}),
    ...(P.fullBoard ? { fullBoard: true } : {}),
  };

  if (P.fullBoard) {
    if (!P.hasRegionVisits && !P.hasDetour) {
      if (!hasSecondSolution(compile({ ...baseOpts, name: `${P.name}_nf`, fullBoard: false }), rand, maxNodes, knownSolE)) {
        return false;
      }
    }
    if (families.length === 1) {
      const f0 = families[0];
      const dropOpts = { ...baseOpts, name: `${P.name}_n0` };
      if (f0.key === 'clues') dropOpts.clues = [];
      else {
        delete dropOpts[f0.key];
        if (regionFamKeys.has(f0.key) && regionFamCount === 1) delete dropOpts.regions;
        if (f0.v && f0.v.auditDropClues) f0.v.auditDropClues(P, dropOpts);
      }
      if (!hasSecondSolution(compile(dropOpts), rand, maxNodes, knownSolE)) return false;
    }
  }

  if (families.length >= 2) {
    for (const fam of families) {
      const dropOpts = { ...baseOpts, name: `${P.name}_no_${fam.key}` };
      if (fam.key === 'clues') dropOpts.clues = [];
      else {
        delete dropOpts[fam.key];
        if (regionFamKeys.has(fam.key) && regionFamCount === 1) delete dropOpts.regions;
        if (fam.v && fam.v.auditDropClues) fam.v.auditDropClues(P, dropOpts);
      }
      if (!hasSecondSolution(compile(dropOpts), rand, maxNodes, knownSolE)) return false;
    }
  }
  return true;
}

/** Binary-search the largest index in `[0, hi)` whose `evalAt(mid)` satisfies `isWithin(r)`. */
function binarySearchMaxWithin(hi, deadline, evalAt, isWithin, { initBest = 0, initRated = null } = {}) {
  let lo = 0, bestMid = initBest, bestRated = initRated;
  while (lo + 1 < hi && Date.now() < deadline) {
    const mid = (lo + hi) >> 1;
    const r = evalAt(mid);
    if (isWithin(r)) {
      lo = mid;
      bestMid = mid;
      bestRated = r;
    } else {
      hi = mid;
    }
  }
  return { bestMid, bestRated };
}

/** Check whether a rating result matches the requested tier/solved filter. */
export function rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier }) {
  if (wantUnsolved) return !rated.solved;
  if (!rated.solved) return Boolean(allowUnsolved);
  if (TIERS.indexOf(rated.tier) > maxTierIdx) return false;
  if (targetTier && rated.tier !== targetTier) return false;
  return true;
}

/** Independently verify unique solvability of `P`, returning the unique solution state or null. */
export function verifyUniqueSolution(P, verifyMaxNodes, provedSol = null) {
  if (provedSol && isSolved(P, provedSol.e)) return provedSol;
  const verify = solve(P, { limit: 2, maxNodes: verifyMaxNodes });
  if (verify.exceeded || verify.count !== 1) return null;
  const sol = verify.solutions[0];
  return isSolved(P, sol.e) ? sol : null;
}

/** Attach encoded solution and rating metadata to compiled puzzle `P` and return it. */
export function attachPuzzleMeta(P, sol, rated) {
  P.solution = encodeSolution(P, sol);
  P.rules = rated.rules;
  P.tier = rated.tier;
  P.score = rated.score;
  return P;
}

/**
 * Shared P0 full-pool solvability precheck across puzzle generators.
 * Returns `{ ok, baseTight, p0FastOk, provedSol }`.
 */
export function checkFullPoolSolvable(P0, {
  beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner = false,
}) {
  if (beginnerOnly) {
    if (!skipPropagateForBeginner && solvedByPropagate(P0)) {
      return { ok: true, baseTight: true, p0FastOk: true, provedSol: null };
    }
    const rBeg = solvedByRules(P0, BEGINNER_UPTO);
    return rBeg.solved
      ? { ok: true, baseTight: false, p0FastOk: true, provedSol: rBeg.state }
      : { ok: false, baseTight: false, p0FastOk: false, provedSol: null };
  }
  const baseTight = solvedByPropagate(P0);
  if (baseTight) return { ok: true, baseTight: true, p0FastOk: true, provedSol: null };
  const rFast = solvedByRules(P0, fastUpto);
  if (rFast.solved) return { ok: true, baseTight: false, p0FastOk: true, provedSol: rFast.state };
  const ex = solve(P0, { limit: 2, maxNodes: pruneNodeCap });
  if (ex.exceeded || ex.count !== 1) {
    return { ok: false, baseTight: false, p0FastOk: false, provedSol: null };
  }
  if (mediumOnly) {
    const r0 = rate(P0);
    if (!r0.solved || TIERS.indexOf(r0.tier) > 1) {
      return { ok: false, baseTight: false, p0FastOk: false, provedSol: null };
    }
  }
  return { ok: true, baseTight: false, p0FastOk: false, provedSol: ex.solutions[0] };
}

/**
 * Greedy Pass 0 (`mode: 'propagate'`) or Pass 1 (`mode: 'rules'`) stripping loop.
 * Returns `{ provedSol }` (updated whenever a drop succeeds).
 */
export function pruneRulePass(actions, {
  deadline, canAct, applyAct, compileCurrent, mode, fastUpto, cap = Infinity, initProvedSol = null,
}) {
  let provedSol = initProvedSol;
  let count = 0;
  for (const a of actions) {
    if (Date.now() >= deadline || count >= cap) break;
    count++;
    if (!canAct(a)) continue;
    const undo = applyAct(a);
    const P = compileCurrent();
    if (mode === 'propagate') {
      if (!solvedByPropagate(P)) undo();
      else provedSol = null;
    } else {
      const r = solvedByRules(P, fastUpto);
      if (!r.solved) undo();
      else provedSol = r.state;
    }
  }
  return { provedSol };
}

/**
 * Shared Pass 2 exact uniqueness stripping + `binarySearchMaxWithin` LIFO rollback.
 * Returns `{ cachedRated, provedSol, failed }`.
 */
export function pruneExactWithRollback({
  buildPass2Actions, deadline, canAct, applyAct, compileCurrent, pruneNodeCap,
  maxStrips, maxTries = Infinity, wantUnsolved, isWithin, beginnerOnly, mediumOnly,
  effectiveMaxTier, mediumPolicy = 'skipGe1', capMedLimit = 6, capMedActions = null,
  checkK0 = false, initProvedSol = null,
}) {
  let cachedRated = null;
  let provedSol = initProvedSol;
  let skipPass2 = beginnerOnly;
  let r1Pre = null;

  if (!skipPass2 && mediumOnly && Date.now() < deadline) {
    r1Pre = rate(compileCurrent());
    const tierIdx = TIERS.indexOf(r1Pre.tier);
    if (mediumPolicy === 'capMed') {
      if (!r1Pre.solved || tierIdx > effectiveMaxTier) {
        return { cachedRated: null, provedSol, failed: true };
      }
    } else if (mediumPolicy === 'skipEqMed') {
      if (r1Pre.solved && r1Pre.tier === 'Medium') {
        cachedRated = r1Pre;
        skipPass2 = true;
      }
    } else {
      if (!r1Pre.solved || tierIdx >= 1) {
        cachedRated = r1Pre;
        skipPass2 = true;
      }
    }
  }

  if (skipPass2 || Date.now() >= deadline) {
    return { cachedRated, provedSol, failed: false };
  }

  const alreadyMed = Boolean(mediumPolicy === 'capMed' && mediumOnly && r1Pre && TIERS.indexOf(r1Pre.tier) === 1);
  const rem = alreadyMed && capMedActions ? capMedActions() : buildPass2Actions();
  const limit = alreadyMed ? Math.min(rem.length, capMedLimit) : (typeof maxStrips === 'function' ? maxStrips(rem) : maxStrips);
  const tryCap = typeof maxTries === 'function' ? maxTries(rem) : maxTries;

  const pass2Log = [];
  let tried = 0;
  for (const a of rem) {
    if (Date.now() >= deadline || pass2Log.length >= limit || tried >= tryCap) break;
    if (!canAct(a)) continue;
    tried++;
    const undo = applyAct(a);
    const exact = solve(compileCurrent(), { limit: 2, maxNodes: pruneNodeCap });
    if (exact.exceeded || exact.count !== 1) { undo(); continue; }
    pass2Log.push({ act: a, undo, sol: exact.solutions[0] });
    provedSol = exact.solutions[0];
  }

  const rated = (pass2Log.length === 0 && r1Pre) ? r1Pre : rate(compileCurrent());
  if (wantUnsolved || isWithin(rated)) {
    return { cachedRated: rated, provedSol, failed: false };
  }
  if (pass2Log.length === 0 || Date.now() >= deadline) {
    return { cachedRated: pass2Log.length === 0 ? rated : null, provedSol, failed: checkK0 };
  }

  let cursor = pass2Log.length;
  const setCursor = (target) => {
    while (cursor > target) { cursor--; pass2Log[cursor].undo(); }
    while (cursor < target) { pass2Log[cursor].undo = applyAct(pass2Log[cursor].act); cursor++; }
  };

  let bestRated = (r1Pre && isWithin(r1Pre)) ? r1Pre : null;
  if (checkK0 && !bestRated) {
    setCursor(0);
    const r0 = rate(compileCurrent());
    if (!isWithin(r0)) return { cachedRated: null, provedSol, failed: true };
    bestRated = r0;
  }

  const { bestMid, bestRated: bsRated } = binarySearchMaxWithin(
    pass2Log.length,
    deadline,
    (mid) => { setCursor(mid); return rate(compileCurrent()); },
    isWithin,
    { initBest: 0, initRated: bestRated },
  );
  setCursor(bestMid);
  if (checkK0) provedSol = bestMid > 0 ? pass2Log[bestMid - 1].sol : null;
  return { cachedRated: bsRated, provedSol, failed: false };
}

/**
 * Order pruning units by relative surplus above `targetWeights` (`{ [bucket]: weight }`, summing to ~1).
 * Over-represented buckets are tried first; under-represented buckets are protected until last.
 */
export function orderUnitsByMix(units, bucketOf, targetWeights, rand, biasOf = null) {
  const total = units.length;
  if (!total || !targetWeights) return shuffle(units.slice(), rand);
  const counts = Object.create(null);
  const buckets = new Array(total);
  for (let i = 0; i < total; i++) {
    const b = bucketOf(units[i]);
    buckets[i] = b;
    counts[b] = (counts[b] || 0) + 1;
  }
  const surplus = Object.create(null);
  for (const b in counts) surplus[b] = (counts[b] / total) - (targetWeights[b] ?? 0);
  const keyed = new Array(total);
  for (let i = 0; i < total; i++) {
    const bias = biasOf ? biasOf(units[i]) : 0;
    keyed[i] = { u: units[i], k: surplus[buckets[i]] + bias + (rand() - 0.5) * 0.12 };
  }
  keyed.sort((a, b) => b.k - a.k);
  for (let i = 0; i < total; i++) keyed[i] = keyed[i].u;
  return keyed;
}
