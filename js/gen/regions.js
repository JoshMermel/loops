// Shared region-partition samplers for Entry-Exit, Double Back, Detour, and future region genres (Node-only).
import { E_ON } from '../logic.js';
import { canonicalizeRegions, hasSwastika2x2Grid } from '../variants/_regions.js';
import { shuffle } from './core.js';

/** Extract the ordered vertex cycle `[v_0, v_1, ..., v_{L-1}]` from a single closed loop `edges`. */
export function extractCycleOrder(P, edges) {
  const { N, ed, nb } = P;
  let start = -1;
  for (let i = 0; i < N; i++) {
    const i4 = i * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x >= 0 && edges[x] === E_ON) { start = i; break; }
    }
    if (start >= 0) break;
  }
  if (start < 0) return [];
  const cycle = [start];
  let prev = -1, cur = start;
  for (let step = 0; step < N; step++) {
    const c4 = cur * 4;
    let nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && edges[x] === E_ON && nb[c4 + d] !== prev) {
        nxt = nb[c4 + d];
        break;
      }
    }
    if (nxt < 0 || nxt === start) break;
    cycle.push(nxt);
    prev = cur;
    cur = nxt;
  }
  return cycle;
}

/**
 * Partition `rows x cols` into `numRegions` organic, balanced, orthogonally connected polyominoes
 * (each of size >= `minSize`). Used by Detour and future region-clue genres.
 */
export function randomOrganicRegions(rows, cols, rand, { numRegions, minSize = 2 } = {}) {
  const N = rows * cols;
  const targetM = Math.max(2, Math.min(numRegions || Math.round(N / 4), Math.floor(N / minSize)));

  for (let tries = 0; tries < 20; tries++) {
    const reg = new Int16Array(N).fill(-1);
    const sizes = new Int16Array(targetM);
    const frontiers = Array.from({ length: targetM }, () => []);

    // Spread initial seeds across the grid using farthest-ish randomized picks
    const pool = shuffle(Array.from({ length: N }, (_, i) => i), rand);
    for (let r = 0; r < targetM; r++) {
      const s = pool[r];
      reg[s] = r;
      sizes[r] = 1;
      frontiers[r].push(s);
    }

    let assigned = targetM;
    const active = Array.from({ length: targetM }, (_, i) => i);
    while (assigned < N && active.length > 0) {
      // Bias toward growing smaller regions so region sizes stay nicely balanced
      let pickIdx = 0;
      let bestScore = Infinity;
      const sampleK = Math.min(active.length, 4);
      for (let s = 0; s < sampleK; s++) {
        const idx = (rand() * active.length) | 0;
        const rid = active[idx];
        const score = sizes[rid] + rand() * 1.5;
        if (score < bestScore) { bestScore = score; pickIdx = idx; }
      }
      const rid = active[pickIdx];
      const f = frontiers[rid];
      let grew = false;
      while (f.length > 0) {
        const fi = (rand() * f.length) | 0;
        const u = f[fi];
        const ur = (u / cols) | 0, uc = u % cols;
        const nbs = [];
        if (ur > 0 && reg[u - cols] < 0) nbs.push(u - cols);
        if (ur + 1 < rows && reg[u + cols] < 0) nbs.push(u + cols);
        if (uc > 0 && reg[u - 1] < 0) nbs.push(u - 1);
        if (uc + 1 < cols && reg[u + 1] < 0) nbs.push(u + 1);
        if (!nbs.length) {
          f[fi] = f[f.length - 1];
          f.pop();
          continue;
        }
        const v = nbs[(rand() * nbs.length) | 0];
        reg[v] = rid;
        sizes[rid]++;
        f.push(v);
        assigned++;
        grew = true;
        break;
      }
      if (!grew) {
        active[pickIdx] = active[active.length - 1];
        active.pop();
      }
    }

    // Absorb any undersized regions (< minSize) into a neighboring region
    let merged;
    do {
      merged = false;
      for (let rid = 0; rid < targetM; rid++) {
        if (sizes[rid] === 0 || sizes[rid] >= minSize) continue;
        // Find smallest adjacent region
        let bestNb = -1, bestSz = Infinity;
        for (let i = 0; i < N; i++) {
          if (reg[i] !== rid) continue;
          const r = (i / cols) | 0, c = i % cols;
          const nbs = [];
          if (r > 0) nbs.push(reg[i - cols]);
          if (r + 1 < rows) nbs.push(reg[i + cols]);
          if (c > 0) nbs.push(reg[i - 1]);
          if (c + 1 < cols) nbs.push(reg[i + 1]);
          for (const nb of nbs) {
            if (nb >= 0 && nb !== rid && sizes[nb] < bestSz) {
              bestSz = sizes[nb];
              bestNb = nb;
            }
          }
        }
        if (bestNb >= 0) {
          for (let i = 0; i < N; i++) if (reg[i] === rid) reg[i] = bestNb;
          sizes[bestNb] += sizes[rid];
          sizes[rid] = 0;
          merged = true;
        }
      }
    } while (merged);

    if (assigned === N) {
      const out = canonicalizeRegions(Array.from(reg));
      if (!hasSwastika2x2Grid(rows, cols, (r, c) => out[r * cols + c])) return out;
    }
  }
  return null;
}

/**
 * Partition a Hamiltonian cycle `cycle` (length N) into `numArcs` contiguous arcs of length >= `minLen`
 * and <= `maxLen`. Returns array of arc start offsets in the rotated cycle, plus rotated cycle.
 */
function sliceCycleIntoArcs(cycle, numArcs, minLen, maxLen, rand) {
  const N = cycle.length;
  if (numArcs * minLen > N || numArcs * maxLen < N) return null;
  const shift = (rand() * N) | 0;
  const rot = new Int16Array(N);
  for (let i = 0; i < N; i++) rot[i] = cycle[(i + shift) % N];

  const lens = new Int16Array(numArcs).fill(minLen);
  let rem = N - numArcs * minLen;
  while (rem > 0) {
    const idx = (rand() * numArcs) | 0;
    if (lens[idx] < maxLen) {
      lens[idx]++;
      rem--;
    }
  }
  const arcs = [];
  let pos = 0;
  for (let i = 0; i < numArcs; i++) {
    arcs.push(rot.subarray(pos, pos + lens[i]));
    pos += lens[i];
  }
  return { rot, arcs };
}

/**
 * Build a valid Entry-Exit (`k = 1`) partition by slicing a Hamiltonian cycle into contiguous arcs.
 * Returns `{ regions, arcs }` where each arc is a contiguous slice of the rotated cycle.
 */
export function randomEntryExitPartition(rows, cols, cycle, rand, { numRegions, minSize = 2, maxSize = 8 } = {}) {
  const N = rows * cols;
  const targetM = Math.max(2, Math.min(numRegions || Math.round(N / 4), Math.floor(N / minSize)));
  const sliced = sliceCycleIntoArcs(cycle, targetM, minSize, Math.max(maxSize, Math.ceil(N / targetM) + 2), rand);
  if (!sliced) return null;
  const reg = new Int16Array(N);
  for (let a = 0; a < sliced.arcs.length; a++) {
    const arc = sliced.arcs[a];
    for (let j = 0; j < arc.length; j++) reg[arc[j]] = a;
  }
  return {
    regions: canonicalizeRegions(Array.from(reg)),
    arcs: sliced.arcs.map((a) => Array.from(a)),
  };
}

/** Check whether region `rid` in `reg` has >= `minSize` cells and stays orthogonally connected. */
export function isRegionConnected(rows, cols, reg, rid, minSize = 2) {
  let start = -1, count = 0;
  for (let i = 0; i < reg.length; i++) {
    if (reg[i] === rid) { if (start < 0) start = i; count++; }
  }
  if (count < minSize) return false;
  const vis = new Uint8Array(reg.length);
  const q = [start];
  vis[start] = 1;
  let seen = 1;
  for (let qi = 0; qi < q.length; qi++) {
    const u = q[qi], r = (u / cols) | 0, c = u % cols;
    if (r > 0 && !vis[u - cols] && reg[u - cols] === rid) { vis[u - cols] = 1; seen++; q.push(u - cols); }
    if (r + 1 < rows && !vis[u + cols] && reg[u + cols] === rid) { vis[u + cols] = 1; seen++; q.push(u + cols); }
    if (c > 0 && !vis[u - 1] && reg[u - 1] === rid) { vis[u - 1] = 1; seen++; q.push(u - 1); }
    if (c + 1 < cols && !vis[u + 1] && reg[u + 1] === rid) { vis[u + 1] = 1; seen++; q.push(u + 1); }
  }
  return seen === count;
}

/** Count loop border crossings of region `rid` under full-board solution `e`. */
export function countBorderCrossings(P, e, reg, rid) {
  let cross = 0;
  for (let x = 0; x < P.numEdges; x++) {
    if (e[x] !== E_ON) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a >= 0 && (reg[a] === rid) !== (reg[b] === rid)) cross++;
  }
  return cross;
}

/** Build `regionVisits` array `{ r, c, k }` for every region in a canonical `regions` array. */
export function buildRegionVisitsClues(rows, cols, regions, k) {
  const seen = new Set();
  const out = [];
  for (let i = 0; i < regions.length; i++) {
    const rid = regions[i];
    if (rid < 0 || seen.has(rid)) continue;
    seen.add(rid);
    out.push({ r: (i / cols) | 0, c: i % cols, k });
  }
  return out;
}

/** Build `detour` array `{ r, c, n }` with exact 90° turn counts from a full-board loop `edges`. */
export function buildDetourClues(P, regions, edges) {
  const { cols, ed } = P;
  const topLeft = new Map();
  const turns = new Map();
  for (let i = 0; i < regions.length; i++) {
    const rid = regions[i];
    if (rid < 0) continue;
    if (!topLeft.has(rid)) {
      topLeft.set(rid, i);
      turns.set(rid, 0);
    }
    const i4 = i * 4;
    let d1 = -1, d2 = -1, deg = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x >= 0 && edges[x] === E_ON) {
        if (deg === 0) d1 = d;
        else if (deg === 1) d2 = d;
        deg++;
      }
    }
    if (deg === 2 && (d1 ^ d2) !== 2) {
      turns.set(rid, turns.get(rid) + 1);
    }
  }
  const out = [];
  for (const [rid, tl] of topLeft.entries()) {
    out.push({ r: (tl / cols) | 0, c: tl % cols, n: turns.get(rid) });
  }
  return out;
}

/** Build `maxiloop` array `{ r, c, n }` with exact maximum unbroken visit length per region from `edges`. */
export function buildMaxiloopClues(P, regions, edges) {
  const { N, cols, ed, nb } = P;
  const topLeft = new Map();
  const maxRun = new Map();
  for (let i = 0; i < N; i++) {
    const rid = regions[i];
    if (rid < 0) continue;
    if (!topLeft.has(rid)) {
      topLeft.set(rid, i);
      maxRun.set(rid, 1);
    }
  }
  // Connected components of internal E_ON edges inside each region give exact visit lengths
  const vis = new Uint8Array(N);
  const q = new Int16Array(N);
  for (let i = 0; i < N; i++) {
    if (vis[i] || regions[i] < 0) continue;
    const rid = regions[i];
    let qh = 0, qt = 0;
    vis[i] = 1;
    q[qt++] = i;
    while (qh < qt) {
      const u = q[qh++];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || edges[x] !== E_ON) continue;
        const v = nb[u4 + d];
        if (v >= 0 && !vis[v] && regions[v] === rid) {
          vis[v] = 1;
          q[qt++] = v;
        }
      }
    }
    if (qt > maxRun.get(rid)) maxRun.set(rid, qt);
  }
  const out = [];
  for (const [rid, tl] of topLeft.entries()) {
    out.push({ r: (tl / cols) | 0, c: tl % cols, n: maxRun.get(rid) });
  }
  return out;
}
