// Shared region-partition samplers for Entry-Exit, Double Back, Detour, and future region genres (Node-only).
import { E_ON } from '../logic.js';
import { canonicalizeRegions } from '../variants/_regions.js';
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

    if (assigned === N) return canonicalizeRegions(Array.from(reg));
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

/**
 * Build a valid Double Back (`k = 2`) partition from a Hamiltonian cycle:
 *   1. Slice `cycle` into `2 * numRegions` contiguous arcs (each length >= 1).
 *   2. Build the arc-touching graph (edges between non-consecutive arcs sharing an orthogonal grid border).
 *   3. Find a randomized perfect matching on the `2 * numRegions` arcs -> each matched pair is a connected
 *      room entered & exited by `cycle` EXACTLY twice!
 */
export function randomDoubleBackPartition(rows, cols, cycle, rand, { numRegions, minArcLen = 1, maxArcLen = 6 } = {}) {
  const N = rows * cols;
  const M = Math.max(2, Math.min(numRegions || Math.round(N / 6), Math.floor(N / (2 * minArcLen))));
  const A = 2 * M;
  const sliced = sliceCycleIntoArcs(cycle, A, minArcLen, Math.max(maxArcLen, Math.ceil(N / A) + 2), rand);
  if (!sliced) return null;

  const arcOf = new Int16Array(N);
  for (let i = 0; i < A; i++) {
    const arc = sliced.arcs[i];
    for (let j = 0; j < arc.length; j++) arcOf[arc[j]] = i;
  }

  // Adjacency bitmasks/lists between non-consecutive orthogonally touching arcs
  const adjSet = Array.from({ length: A }, () => new Set());
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = r * cols + c;
      const au = arcOf[u];
      if (c + 1 < cols) {
        const av = arcOf[u + 1];
        if (au !== av && (au + 1) % A !== av && (av + 1) % A !== au) {
          adjSet[au].add(av);
          adjSet[av].add(au);
        }
      }
      if (r + 1 < rows) {
        const av = arcOf[u + cols];
        if (au !== av && (au + 1) % A !== av && (av + 1) % A !== au) {
          adjSet[au].add(av);
          adjSet[av].add(au);
        }
      }
    }
  }
  const adj = adjSet.map((s) => shuffle(Array.from(s), rand));
  for (let i = 0; i < A; i++) if (adj[i].length === 0) return null;

  // Randomized min-degree backtracking perfect matching (A <= 28 -> microseconds)
  const partner = new Int16Array(A).fill(-1);
  let steps = 0;
  const match = (matchedCount) => {
    if (matchedCount === M) return true;
    if (++steps > 600) return false;
    // Pick unmatched arc with fewest available unmatched neighbors (MRV)
    let bestU = -1, bestDeg = Infinity;
    for (let i = 0; i < A; i++) {
      if (partner[i] >= 0) continue;
      let deg = 0;
      const nb = adj[i];
      for (let k = 0; k < nb.length; k++) if (partner[nb[k]] < 0) deg++;
      if (deg === 0) return false;
      if (deg < bestDeg) { bestDeg = deg; bestU = i; if (deg === 1) break; }
    }
    const nb = adj[bestU];
    for (let k = 0; k < nb.length; k++) {
      const v = nb[k];
      if (partner[v] >= 0) continue;
      partner[bestU] = v;
      partner[v] = bestU;
      if (match(matchedCount + 1)) return true;
      partner[bestU] = -1;
      partner[v] = -1;
    }
    return false;
  };
  if (!match(0)) return null;

  const reg = new Int16Array(N);
  const pairs = [];
  let nextRid = 0;
  const doneArc = new Uint8Array(A);
  for (let i = 0; i < A; i++) {
    if (doneArc[i]) continue;
    const j = partner[i];
    doneArc[i] = doneArc[j] = 1;
    const rid = nextRid++;
    const ai = sliced.arcs[i], aj = sliced.arcs[j];
    for (let q = 0; q < ai.length; q++) reg[ai[q]] = rid;
    for (let q = 0; q < aj.length; q++) reg[aj[q]] = rid;
    pairs.push([Array.from(ai), Array.from(aj)]);
  }
  return {
    regions: canonicalizeRegions(Array.from(reg)),
    pairs,
  };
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
  const { rows, cols, ed } = P;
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
