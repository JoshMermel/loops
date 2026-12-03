// Random loop sampler & puzzle generators for hex and tri grids.
import { compile, solve, encodeSolution, E_ON, E_OFF } from '../logic.js';
import { rate } from '../rating.js';
import { makeRng, shuffle } from './core.js';

/**
 * Sample a random single closed loop on any planar topology `P` (`hex`, `tri`, `square`)
 * by toggling faces in/out of an interior set `inS` while keeping `inS` connected,
 * `(!inS ∪ EXT)` connected, and every vertex degree in `{0, 2}`.
 */
export function randomGridLoop(P, rng) {
  const { numFaces: F, numEdges, maxFaceSize: mfs, faceSize, faceEdges, faceVerts, edgeFaceA, edgeFaceB, edgeA, edgeB, N } = P;
  const inS = new Uint8Array(F);
  const edges = new Int8Array(numEdges).fill(E_OFF);
  const vDeg = new Uint8Array(N);

  // Build face adjacency via shared active edges
  const fAdj = Array.from({ length: F }, () => []);
  const fBound = new Uint8Array(F);
  for (let f = 0; f < F; f++) {
    const fBase = f * mfs, fSz = faceSize[f];
    for (let d = 0; d < fSz; d++) {
      const x = faceEdges[fBase + d];
      if (x < 0 || edgeA[x] < 0) continue;
      const other = edgeFaceA[x] === f ? edgeFaceB[x] : edgeFaceA[x];
      if (other >= 0) fAdj[f].push(other);
      else fBound[f] = 1;
    }
  }

  const toggleFace = (f) => {
    inS[f] ^= 1;
    const fBase = f * mfs, fSz = faceSize[f];
    for (let d = 0; d < fSz; d++) {
      const x = faceEdges[fBase + d];
      if (x < 0 || edgeA[x] < 0) continue;
      if (edges[x] === E_ON) {
        edges[x] = E_OFF;
        vDeg[edgeA[x]]--;
        vDeg[edgeB[x]]--;
      } else {
        edges[x] = E_ON;
        vDeg[edgeA[x]]++;
        vDeg[edgeB[x]]++;
      }
    }
  };

  // Start with 1 random face
  const seed = (rng() * F) | 0;
  toggleFace(seed);
  let inCount = 1;

  const vis = new Uint8Array(F);
  const q = new Int32Array(F);
  const isConnected = (want, startHint) => {
    let start = startHint >= 0 && inS[startHint] === want ? startHint : -1;
    let total = 0;
    for (let f = 0; f < F; f++) {
      if (inS[f] === want) {
        total++;
        if (start < 0) start = f;
      }
    }
    if (total === 0) return true;
    vis.fill(0);
    let head = 0, tail = 0;
    if (want === 0) {
      for (let f = 0; f < F; f++) if (inS[f] === 0 && fBound[f]) { vis[f] = 1; q[tail++] = f; }
      if (tail === 0) return false;
    } else {
      vis[start] = 1;
      q[tail++] = start;
    }
    let seen = tail;
    while (head < tail) {
      const u = q[head++];
      for (const v of fAdj[u]) {
        if (inS[v] === want && !vis[v]) {
          vis[v] = 1;
          q[tail++] = v;
          seen++;
        }
      }
    }
    return seen === total;
  };

  const steps = Math.max(80, F * 16);
  const targetFrac = 0.42 + 0.20 * rng();
  for (let s = 0; s < steps; s++) {
    const f = (rng() * F) | 0;
    if (inS[f] && inCount <= 1) continue;
    const frac = inCount / F;
    if (!inS[f] && frac > targetFrac + 0.14 && rng() < 0.7) continue;
    if (inS[f] && frac < targetFrac - 0.14 && rng() < 0.7) continue;

    toggleFace(f);
    let degOk = true;
    const fBase = f * mfs, fSz = faceSize[f];
    for (let d = 0; d < fSz; d++) {
      const v = faceVerts[fBase + d];
      if (vDeg[v] !== 0 && vDeg[v] !== 2) { degOk = false; break; }
    }
    if (degOk && isConnected(1, -1) && isConnected(0, -1)) {
      inCount += inS[f] ? 1 : -1;
    } else {
      toggleFace(f);
    }
  }

  let loopCells = 0;
  for (let i = 0; i < N; i++) if (vDeg[i] === 2) loopCells++;
  return { edges, vDeg, loopCells, inCount, inS };
}

/** Generate a unique, rated Slitherlink puzzle on a `hex` or `tri` grid. */
export function generateGridSlither({
  grid,
  rows,
  cols,
  seed = 1,
  rng = null,
  targetTier = null,
  maxAttempts = 400,
  name = `slither_${grid}_${rows}x${cols}_${seed}`,
} = {}) {
  const rand = rng || makeRng(seed);
  const base = compile({ name: 'base', grid, rows, cols, clues: [] });
  const F = base.numFaces, mfs = base.maxFaceSize, fc = grid === 'hex' ? cols : 2 * (cols - 1);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { edges, loopCells } = randomGridLoop(base, rand);
    if (loopCells < Math.floor(base.N * 0.55)) continue;

    const all = [];
    for (let f = 0; f < F; f++) {
      const fBase = f * mfs, fSz = base.faceSize[f];
      let n = 0;
      for (let d = 0; d < fSz; d++) if (edges[base.faceEdges[fBase + d]] === E_ON) n++;
      all.push({ r: (f / fc) | 0, c: f % fc, n });
    }
    const order = shuffle(all.map((_, i) => i), rand);
    let current = all.slice();
    const P0 = compile({ name, grid, rows, cols, clues: [], slither: current });
    const check0 = solve(P0, { limit: 2, maxNodes: 20000 });
    if (check0.exceeded || check0.count !== 1) continue;

    // Greedily strip clues while keeping uniqueness (and optionally stopping at targetTier)
    for (const idx of order) {
      const next = current.filter((_, j) => j !== idx);
      // Keep indices aligned by replacing with null? Better: strip from a Set
    }
    const kept = new Uint8Array(F).fill(1);
    let lastUnique = current;
    let keptCount = F;
    const stopAt = targetTier ? 3 : Math.max(3, Math.floor(F * (0.2 + 0.65 * rand())));
    for (const idx of order) {
      if (keptCount <= stopAt) break;
      kept[idx] = 0;
      keptCount--;
      const cand = all.filter((_, j) => kept[j]);
      if (cand.length < 3) { kept[idx] = 1; keptCount++; continue; }
      const P = compile({ name, grid, rows, cols, clues: [], slither: cand });
      const res = solve(P, { limit: 2, maxNodes: 25000 });
      if (!res.exceeded && res.count === 1) {
        lastUnique = cand;
        if (targetTier && cand.length <= Math.ceil(F * 0.7)) {
          const r = rate(P);
          if (r.solved && r.tier === targetTier) {
            return {
              name, grid, rows, cols, clues: [], slither: cand,
              solution: encodeSolution(P, res.solutions[0]),
              rules: r.rules, tier: r.tier, score: r.score,
            };
          }
        }
      } else {
        kept[idx] = 1;
        keptCount++;
      }
    }
    const P = compile({ name, grid, rows, cols, clues: [], slither: lastUnique });
    const res = solve(P, { limit: 2, maxNodes: 30000 });
    if (res.exceeded || res.count !== 1) continue;
    const r = rate(P);
    if (!r.solved) continue;
    if (targetTier && r.tier !== targetTier) continue;
    return {
      name, grid, rows, cols, clues: [], slither: lastUnique,
      solution: encodeSolution(P, res.solutions[0]),
      rules: r.rules, tier: r.tier, score: r.score,
    };
  }
  return null;
}

/** Generate a unique, rated Simple Loop puzzle (void cutouts + minimal givens) on `hex` or `tri`. */
export function generateGridSimple({
  grid,
  rows,
  cols,
  seed = 1,
  rng = null,
  targetTier = null,
  maxAttempts = 400,
  name = `simple_${grid}_${rows}x${cols}_${seed}`,
} = {}) {
  const rand = rng || makeRng(seed);
  const base = compile({ name: 'base', grid, rows, cols, clues: [] });

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { edges, vDeg, loopCells } = randomGridLoop(base, rand);
    if (loopCells < Math.floor(base.N * 0.55) || loopCells >= base.N) continue;

    const voids = [];
    for (let i = 0; i < base.N; i++) {
      if (vDeg[i] === 0) {
        voids.push(grid === 'hex' ? { i } : { r: (i / cols) | 0, c: i % cols });
      }
    }
    const activeEdges = [];
    const Pbase = compile({ name, grid, rows, cols, clues: [], fullBoard: true, voids });
    for (let x = 0; x < Pbase.numEdges; x++) {
      if (Pbase.edgeA[x] >= 0) activeEdges.push(x);
    }
    const order = shuffle(activeEdges, rand);
    const givens = [];
    let P = Pbase;
    let res = solve(P, { limit: 2, maxNodes: 25000 });
    let gi = 0;
    while (!res.exceeded && res.count > 1 && gi < order.length && givens.length < 10) {
      const x = order[gi++];
      const v = edges[x] === E_ON ? 1 : 0;
      givens.push({ edge: x, v });
      P = compile({ name, grid, rows, cols, clues: [], fullBoard: true, voids, givens });
      res = solve(P, { limit: 2, maxNodes: 25000 });
    }
    if (res.exceeded || res.count !== 1) continue;

    // Strip any redundant givens
    for (let k = givens.length - 1; k >= 0; k--) {
      const sub = givens.filter((_, j) => j !== k);
      const Ps = compile({ name, grid, rows, cols, clues: [], fullBoard: true, voids, givens: sub });
      const rs = solve(Ps, { limit: 2, maxNodes: 25000 });
      if (!rs.exceeded && rs.count === 1) {
        givens.splice(k, 1);
        P = Ps;
        res = rs;
      }
    }
    const r = rate(P);
    if (!r.solved) continue;
    if (targetTier && r.tier !== targetTier) continue;
    return {
      name, grid, rows, cols, clues: [], fullBoard: true, voids, givens,
      solution: encodeSolution(P, res.solutions[0]),
      rules: r.rules, tier: r.tier, score: r.score,
    };
  }
  return null;
}

/** Shared greedy clue-stripping helper for face-clue variants (Corral, Myopia). */
function stripFaceClues({
  name, grid, rows, cols, key, all, base, rand, targetTier, stripMode = null, maxAttemptsSolve = 25000,
}) {
  const P0 = compile({ name, grid, rows, cols, clues: [], [key]: all });
  const check0 = solve(P0, { limit: 2, maxNodes: 20000 });
  if (check0.exceeded || check0.count !== 1) return null;

  const K = all.length;
  const order = shuffle(all.map((_, i) => i), rand);
  const kept = new Uint8Array(K).fill(1);
  let lastUnique = all;
  let keptCount = K;
  const stopAt = (targetTier || stripMode === 'deep' || stripMode === 'medium') ? 3 : Math.max(3, Math.floor(K * (0.2 + 0.65 * rand())));
  for (const idx of order) {
    if (keptCount <= stopAt) break;
    kept[idx] = 0;
    keptCount--;
    const cand = all.filter((_, j) => kept[j]);
    if (cand.length < 3) { kept[idx] = 1; keptCount++; continue; }
    const P = compile({ name, grid, rows, cols, clues: [], [key]: cand });
    const res = solve(P, { limit: 2, maxNodes: maxAttemptsSolve });
    if (!res.exceeded && res.count === 1) {
      lastUnique = cand;
      if ((targetTier || stripMode === 'medium') && cand.length <= Math.ceil(K * 0.7)) {
        const r = rate(P);
        if (r.solved && r.tier === (targetTier || 'Medium')) {
          return {
            name, grid, rows, cols, clues: [], [key]: cand,
            solution: encodeSolution(P, res.solutions[0]),
            rules: r.rules, tier: r.tier, score: r.score,
          };
        }
      }
    } else {
      kept[idx] = 1;
      keptCount++;
    }
  }
  const P = compile({ name, grid, rows, cols, clues: [], [key]: lastUnique });
  const res = solve(P, { limit: 2, maxNodes: 30000 });
  if (res.exceeded || res.count !== 1) return null;
  const r = rate(P);
  if (!r.solved) return null;
  if (targetTier && r.tier !== targetTier) return null;
  return {
    name, grid, rows, cols, clues: [], [key]: lastUnique,
    solution: encodeSolution(P, res.solutions[0]),
    rules: r.rules, tier: r.tier, score: r.score,
  };
}

/** Generate a unique, rated Corral puzzle on a `hex` grid. */
export function generateGridCorral({
  grid = 'hex',
  rows,
  cols,
  seed = 1,
  rng = null,
  targetTier = null,
  stripMode = null,
  maxAttempts = 400,
  name = `corral_${grid}_${rows}x${cols}_${seed}`,
} = {}) {
  const rand = rng || makeRng(seed);
  const base = compile({ name: 'base', grid, rows, cols, clues: [] });
  const F = base.numFaces, fc = grid === 'hex' ? cols : 2 * (cols - 1);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { edges, loopCells, inS } = randomGridLoop(base, rand);
    if (loopCells < Math.floor(base.N * 0.50)) continue;

    const dummy = [];
    for (let f = 0; f < F; f++) {
      if (inS[f]) dummy.push({ r: (f / fc) | 0, c: f % fc, n: 1 });
    }
    if (dummy.length < 3) continue;
    const Ptmp = compile({ name: 'tmp', grid, rows, cols, clues: [], corral: dummy });
    const all = Ptmp.corral.map((kr) => {
      let count = 1;
      for (const ray of kr.rays) {
        for (const step of ray) {
          if (edges[step.x] === E_ON) break;
          count++;
        }
      }
      return { r: kr.r, c: kr.c, n: count };
    });

    const puz = stripFaceClues({ name, grid, rows, cols, key: 'corral', all, base, rand, targetTier, stripMode });
    if (puz) return puz;
  }
  return null;
}

/** Generate a unique, rated Myopia puzzle on a `hex` grid. */
export function generateGridMyopia({
  grid = 'hex',
  rows,
  cols,
  seed = 1,
  rng = null,
  targetTier = null,
  maxAttempts = 400,
  name = `myopia_${grid}_${rows}x${cols}_${seed}`,
} = {}) {
  const rand = rng || makeRng(seed);
  const base = compile({ name: 'base', grid, rows, cols, clues: [] });
  const F = base.numFaces, fc = grid === 'hex' ? cols : 2 * (cols - 1);
  const dummy = [];
  for (let f = 0; f < F; f++) dummy.push({ r: (f / fc) | 0, c: f % fc, mask: 1 });
  const Ptmp = compile({ name: 'tmp', grid, rows, cols, clues: [], myopia: dummy });

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { edges, loopCells } = randomGridLoop(base, rand);
    if (loopCells < Math.floor(base.N * 0.50)) continue;

    const all = [];
    for (const myo of Ptmp.myopia) {
      let bestDist = Infinity, mask = 0;
      for (let d = 0; d < myo.rays.length; d++) {
        const ray = myo.rays[d];
        let dist = 0;
        for (let step = 0; step < ray.length; step++) {
          if (edges[ray[step]] === E_ON) { dist = step + 1; break; }
        }
        if (dist > 0) {
          if (dist < bestDist) { bestDist = dist; mask = 1 << d; }
          else if (dist === bestDist) mask |= 1 << d;
        }
      }
      if (mask > 0) all.push({ r: myo.r, c: myo.c, mask });
    }
    if (all.length < 3) continue;

    const puz = stripFaceClues({ name, grid, rows, cols, key: 'myopia', all, base, rand, targetTier });
    if (puz) return puz;
  }
  return null;
}

/** Generate a unique, rated Mid-loop puzzle on a `tri` grid. */
export function generateGridMidloop({
  grid = 'tri',
  rows,
  cols,
  seed = 1,
  rng = null,
  targetTier = null,
  maxAttempts = 400,
  name = `midloop_${grid}_${rows}x${cols}_${seed}`,
} = {}) {
  const rand = rng || makeRng(seed);
  const base = compile({ name: 'base', grid, rows, cols, clues: [] });

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { edges, vDeg, loopCells } = randomGridLoop(base, rand);
    if (loopCells < Math.floor(base.N * 0.50)) continue;

    // Trace the closed loop to split into maximal straight runs
    let start = -1;
    for (let i = 0; i < base.N; i++) if (vDeg[i] === 2) { start = i; break; }
    if (start < 0) continue;

    const steps = [];
    let cur = start, prev = -1;
    do {
      let next = -1, nextDir = -1, nextEdge = -1;
      for (let d = 0; d < 6; d++) {
        const nb = base.nb[cur * 6 + d];
        if (nb < 0) continue;
        const x = d < 3 ? 3 * cur + d : 3 * nb + (d - 3);
        if (edges[x] !== E_ON) continue;
        if (nb === prev) continue;
        next = nb; nextDir = d; nextEdge = x;
        break;
      }
      if (next < 0) break;
      steps.push({ v: cur, edge: nextEdge, dir: nextDir });
      prev = cur;
      cur = next;
    } while (cur !== start);
    if (steps.length < 3 || cur !== start) continue;

    // Rotate so steps[0] starts a new straight run
    let rot = 0;
    for (let i = 0; i < steps.length; i++) {
      const prevStep = steps[(i - 1 + steps.length) % steps.length];
      if (prevStep.dir !== steps[i].dir) { rot = i; break; }
    }
    const ordered = steps.slice(rot).concat(steps.slice(0, rot));
    const all = [];
    let runStart = 0;
    while (runStart < ordered.length) {
      let runEnd = runStart + 1;
      while (runEnd < ordered.length && ordered[runEnd].dir === ordered[runStart].dir) runEnd++;
      const L = runEnd - runStart;
      if (L % 2 === 1) {
        const midEdge = ordered[runStart + ((L - 1) >> 1)].edge;
        const a = (midEdge / 3) | 0, ax = midEdge % 3;
        all.push({ r: (a / cols) | 0, c: a % cols, dir: String(ax) });
      } else {
        const midVert = ordered[runStart + (L >> 1)].v;
        all.push({ r: (midVert / cols) | 0, c: midVert % cols, dir: 'C' });
      }
      runStart = runEnd;
    }
    if (all.length < 3) continue;

    const P0 = compile({ name, grid, rows, cols, clues: [], midloop: all });
    const check0 = solve(P0, { limit: 2, maxNodes: 20000 });
    if (check0.exceeded || check0.count !== 1) continue;

    const order = shuffle(all.map((_, i) => i), rand);
    const kept = new Uint8Array(all.length).fill(1);
    let lastUnique = all;
    let keptCount = all.length;
    const stopAt = targetTier ? 3 : Math.max(3, Math.floor(all.length * (0.2 + 0.65 * rand())));
    for (const idx of order) {
      if (keptCount <= stopAt) break;
      kept[idx] = 0;
      keptCount--;
      const cand = all.filter((_, j) => kept[j]);
      if (cand.length < 3) { kept[idx] = 1; keptCount++; continue; }
      const P = compile({ name, grid, rows, cols, clues: [], midloop: cand });
      const res = solve(P, { limit: 2, maxNodes: 25000 });
      if (!res.exceeded && res.count === 1) {
        lastUnique = cand;
        if (targetTier && cand.length <= Math.ceil(all.length * 0.75)) {
          const r = rate(P);
          if (r.solved && r.tier === targetTier) {
            return {
              name, grid, rows, cols, clues: [], midloop: cand,
              solution: encodeSolution(P, res.solutions[0]),
              rules: r.rules, tier: r.tier, score: r.score,
            };
          }
        }
      } else {
        kept[idx] = 1;
        keptCount++;
      }
    }
    const P = compile({ name, grid, rows, cols, clues: [], midloop: lastUnique });
    const res = solve(P, { limit: 2, maxNodes: 30000 });
    if (res.exceeded || res.count !== 1) continue;
    const r = rate(P);
    if (!r.solved) continue;
    if (targetTier && r.tier !== targetTier) continue;
    return {
      name, grid, rows, cols, clues: [], midloop: lastUnique,
      solution: encodeSolution(P, res.solutions[0]),
      rules: r.rules, tier: r.tier, score: r.score,
    };
  }
  return null;
}

/** Generate a unique, rated Castle Wall puzzle on a `tri` grid. */
export function generateGridCastle({
  grid = 'tri',
  rows,
  cols,
  seed = 1,
  rng = null,
  targetTier = null,
  maxAttempts = 400,
  name = `castle_${grid}_${rows}x${cols}_${seed}`,
} = {}) {
  const rand = rng || makeRng(seed);
  const base = compile({ name: 'base', grid, rows, cols, clues: [] });
  const { N, numFaces: F, maxFaceSize: mfs, faceSize, faceVerts } = base;

  // Map each vertex to one incident face (to classify Inside vs Outside when vDeg === 0)
  const vFace = new Int32Array(N).fill(-1);
  for (let f = 0; f < F; f++) {
    const fBase = f * mfs, fSz = faceSize[f];
    for (let d = 0; d < fSz; d++) {
      const v = faceVerts[fBase + d];
      if (v >= 0 && vFace[v] < 0) vFace[v] = f;
    }
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { edges, vDeg, loopCells, inS } = randomGridLoop(base, rand);
    if (loopCells < Math.floor(N * 0.45) || loopCells > Math.floor(N * 0.80)) continue;

    const verts = [];
    for (let i = 0; i < N; i++) {
      if (vDeg[i] !== 0) continue;
      const r = (i / cols) | 0, c = i % cols;
      const isBorder = r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
      const wall = (!isBorder && vFace[i] >= 0 && inS[vFace[i]]) ? 'W' : 'B';
      const cands = [];
      for (let d = 0; d < 6; d++) {
        let cur = i, len = 0;
        while (base.nb[cur * 6 + d] >= 0) { len++; cur = base.nb[cur * 6 + d]; }
        if (len >= 2) cands.push(d);
      }
      if (cands.length) verts.push({ i, r, c, wall, cands, dir: cands[0] });
    }
    if (verts.length < 4 || verts.length > 18) continue;

    const buildCastleClues = (keptMask) => {
      const blocked = new Uint8Array(N);
      for (let k = 0; k < verts.length; k++) if (keptMask[k]) blocked[verts[k].i] = 1;
      const out = [];
      for (let k = 0; k < verts.length; k++) {
        if (!keptMask[k]) continue;
        const { i, r, c, wall, dir } = verts[k];
        let cur = i, n = 0;
        while (true) {
          const nb = base.nb[cur * 6 + dir];
          if (nb < 0) break;
          const x = dir < 3 ? 3 * cur + dir : 3 * nb + (dir - 3);
          if (!blocked[cur] && !blocked[nb] && edges[x] === E_ON) n++;
          cur = nb;
        }
        out.push({ r, c, wall, dir: String(dir), n });
      }
      return out;
    };

    const kept = new Uint8Array(verts.length).fill(1);
    let all = null;
    for (let dt = 0; dt < 8; dt++) {
      for (const v of verts) v.dir = v.cands[(rand() * v.cands.length) | 0];
      const candAll = buildCastleClues(kept);
      const P0 = compile({ name, grid, rows, cols, clues: [], castle: candAll });
      if (!P0.castle.every((cw) => cw.edges.length > 0)) continue;
      const check0 = solve(P0, { limit: 2, maxNodes: 15000 });
      if (!check0.exceeded && check0.count === 1) { all = candAll; break; }
    }
    if (!all) continue;

    const order = shuffle(verts.map((_, i) => i), rand);
    let lastUnique = all;
    let keptCount = verts.length;
    const stopAt = targetTier ? 3 : Math.max(3, Math.floor(verts.length * (0.3 + 0.55 * rand())));
    for (const idx of order) {
      if (keptCount <= stopAt) break;
      kept[idx] = 0;
      keptCount--;
      if (keptCount < 3) { kept[idx] = 1; keptCount++; continue; }
      const cand = buildCastleClues(kept);
      const P = compile({ name, grid, rows, cols, clues: [], castle: cand });
      if (!P.castle.every((cw) => cw.edges.length > 0)) { kept[idx] = 1; keptCount++; continue; }
      const res = solve(P, { limit: 2, maxNodes: 25000 });
      if (!res.exceeded && res.count === 1) {
        lastUnique = cand;
        if (targetTier && cand.length <= Math.ceil(verts.length * 0.8)) {
          const r = rate(P);
          if (r.solved && r.tier === targetTier) {
            return {
              name, grid, rows, cols, clues: [], castle: cand,
              solution: encodeSolution(P, res.solutions[0]),
              rules: r.rules, tier: r.tier, score: r.score,
            };
          }
        }
      } else {
        kept[idx] = 1;
        keptCount++;
      }
    }
    const P = compile({ name, grid, rows, cols, clues: [], castle: lastUnique });
    const res = solve(P, { limit: 2, maxNodes: 30000 });
    if (res.exceeded || res.count !== 1) continue;
    const r = rate(P);
    if (!r.solved) continue;
    if (targetTier && r.tier !== targetTier) continue;
    return {
      name, grid, rows, cols, clues: [], castle: lastUnique,
      solution: encodeSolution(P, res.solutions[0]),
      rules: r.rules, tier: r.tier, score: r.score,
    };
  }
  return null;
}
