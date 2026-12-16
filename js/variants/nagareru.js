// Nagareru (Nagareru-Loop) constraint module (pure logic, no DOM).
//
// Rules (Nikoli Nagareru-Loop):
//   - Draw one single closed loop along the orthogonal grid lines (no crossings or branches).
//   - Open route arrows ('A', dir in 'U'|'R'|'D'|'L') sit on open intersections: the loop MUST pass
//     straight through every route arrow in its exact direction, fixing the loop's global orientation.
//   - Black wind blocks ('B', dir in 'U'|'R'|'D'|'L') sit on blocked void cells (the loop cannot enter them).
//     Each black block blows wind orthogonally in its direction across all open cells in a straight line
//     until hitting another blocked cell or the board edge.
//   - Wind law on any open cell u hit by wind in direction w:
//     1. The loop may never travel against the wind (neither entering nor exiting in direction w^2).
//     2. If the loop enters u moving perpendicular to w (crosswind), it MUST immediately turn in direction w.
//     3. If the loop enters u moving with w, it may continue straight or turn perpendicular out of w.
//
// CSV tokens:
//   - Open route arrows: `r:c:NAU`, `r:c:NAR`, `r:c:NAD`, `r:c:NAL`
//   - Black wind blocks: `r:c:NBU`, `r:c:NBR`, `r:c:NBD`, `r:c:NBL`

import { OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, DR, DC, DIR_STR, DIR_WORD } from '../constants.js';

const DIR_IDX = { U: 0, R: 1, D: 2, L: 3 };
const DIR_ARROW = ['↑', '→', '↓', '←'];
// Edge orientation bit for traveling in direction d along any lattice edge:
//   d=1 (R) and d=2 (D) increase vertex index (edgeA -> edgeB = bit 0 = 1).
//   d=0 (U) and d=3 (L) decrease vertex index (edgeB -> edgeA = bit 1 = 2).
const DIR_BIT = [2, 1, 1, 2];

/**
 * Compile Nagareru clues onto puzzle `P`.
 * Expects `P.isVoid`, `P.nb`, `P.ed`, `P.edgeA`, `P.edgeB` to already be computed
 * (with Nagareru `'B'` wind blocks already marked in `P.isVoid`).
 */
export function compileNagareru(P, raw) {
  const { rows, cols, N, numEdges, ed, edgeA, edgeB, isVoid } = P;
  const rawList = Array.isArray(raw.nagareru) ? raw.nagareru : [];
  const nagareru = [];
  const nagareruArrows = [];
  const nagareruWinds = [];
  const nagareruAtCell = new Int16Array(N).fill(-1);
  const nagareruWindAt = new Int16Array(N).fill(-1);
  const nagareruArrowDir = new Int8Array(N).fill(-1);
  const nagareruWindMask = new Uint8Array(N);
  const nagareruWindSrc = new Int16Array(N * 4).fill(-1);

  for (const ng of rawList) {
    const { r, c, t, dir } = ng;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
      throw new Error(`Nagareru clue out of bounds at ${r},${c}`);
    }
    if (t !== 'A' && t !== 'B') {
      throw new Error(`invalid Nagareru clue type "${t}" at ${r},${c}`);
    }
    if (!(dir in DIR_IDX)) {
      throw new Error(`invalid Nagareru direction "${dir}" at ${r},${c}`);
    }
    const cell = r * cols + c;
    if (nagareruAtCell[cell] >= 0) {
      throw new Error(`duplicate Nagareru clue at ${r},${c}`);
    }
    if (t === 'A' && isVoid[cell]) {
      throw new Error(`Nagareru route arrow on void cell at ${r},${c}`);
    }
    const d = DIR_IDX[dir];
    const idx = nagareru.length;
    const item = { r, c, cell, t, dir, d, idx, rayCells: new Int16Array(0) };
    nagareru.push(item);
    nagareruAtCell[cell] = idx;
    if (t === 'A') {
      nagareruArrowDir[cell] = d;
      nagareruArrows.push(item);
    } else {
      nagareruWindAt[cell] = idx;
      nagareruWinds.push(item);
    }
  }

  // Cast wind rays from every black wind block 'B' until hitting any void/blocked cell or board edge.
  for (let wi = 0; wi < nagareruWinds.length; wi++) {
    const w = nagareruWinds[wi];
    const ray = [];
    const d = w.d;
    let rr = w.r + DR[d], cc = w.c + DC[d];
    while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
      const u = rr * cols + cc;
      if (isVoid[u]) break;
      ray.push(u);
      nagareruWindMask[u] |= (1 << d);
      if (nagareruWindSrc[u * 4 + d] < 0) nagareruWindSrc[u * 4 + d] = w.idx;
      rr += DR[d];
      cc += DC[d];
    }
    w.rayCells = Int16Array.from(ray);
  }

  // Exact 16-bit per-cell directed transition mask: bit (inDir * 4 + outDir) is set iff
  // entering cell u moving in direction inDir and exiting in direction outDir is legal.
  const nagareruTrans = new Uint16Array(N);
  const activeCells = [];
  let nagareruImpossible = false;

  for (let u = 0; u < N; u++) {
    if (isVoid[u]) continue;
    const u4 = u * 4;
    const arrow = nagareruArrowDir[u];
    const wMask = nagareruWindMask[u];
    let trans = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      if (ed[u4 + (inDir ^ 2)] < 0) continue;
      if (arrow >= 0 && inDir !== arrow) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if (outDir === (inDir ^ 2)) continue; // no U-turn
        if (ed[u4 + outDir] < 0) continue;
        if (arrow >= 0 && outDir !== arrow) continue;
        let ok = true;
        if (wMask) {
          for (let w = 0; w < 4; w++) {
            if ((wMask & (1 << w)) === 0) continue;
            const opp = w ^ 2;
            if (inDir === opp || outDir === opp) { ok = false; break; }
            if (inDir !== w && outDir !== w) { ok = false; break; }
          }
        }
        if (ok) trans |= (1 << (inDir * 4 + outDir));
      }
    }
    nagareruTrans[u] = trans;
    if (arrow >= 0 && trans === 0) nagareruImpossible = true;
    if (arrow >= 0 || wMask !== 0) activeCells.push(u);
  }

  const hasNagareru = nagareru.length > 0;
  const nagareruEdgeTouched = new Uint8Array(numEdges);
  if (hasNagareru) {
    for (let x = 0; x < numEdges; x++) {
      const a = edgeA[x];
      if (a < 0) continue;
      const b = edgeB[x];
      if (nagareruArrowDir[a] >= 0 || nagareruArrowDir[b] >= 0
        || nagareruWindMask[a] !== 0 || nagareruWindMask[b] !== 0) {
        nagareruEdgeTouched[x] = 1;
      }
    }
  }

  P.nagareru = nagareru;
  P.hasNagareru = hasNagareru;
  P.nagareruArrows = nagareruArrows;
  P.nagareruWinds = nagareruWinds;
  P.nagareruAtCell = nagareruAtCell;
  P.nagareruWindAt = nagareruWindAt;
  P.nagareruArrowDir = nagareruArrowDir;
  P.nagareruWindMask = nagareruWindMask;
  P.nagareruWindSrc = nagareruWindSrc;
  P.nagareruTrans = nagareruTrans;
  P.nagareruActiveCells = Int16Array.from(activeCells);
  P.nagareruEdgeTouched = nagareruEdgeTouched;
  P.nagareruImpossible = nagareruImpossible;
}

// ------------------------------------------------------------ Serialization, symmetry, rotation

export function serializeNagareru(p, parts) {
  for (const ng of p.nagareru || []) parts.push(`${ng.r}:${ng.c}:N${ng.t}${ng.dir}`);
}

export function parseNagareruToken(r, c, tag, acc) {
  if (tag.length === 3 && tag[0] === 'N' && (tag[1] === 'A' || tag[1] === 'B') && tag[2] in DIR_IDX) {
    acc.nagareru.push({ r, c, t: tag[1], dir: tag[2] });
    return true;
  }
  return false;
}

export function symmetryNagareru(p, swap, flipR, flipC) {
  if (!p.nagareru || !p.nagareru.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows, C = swap ? rows : cols;
  const xform = (r, c) => {
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r, c];
  };
  return '|NG:' + p.nagareru.map((ng) => {
    const [r0, c0] = xform(ng.r, ng.c);
    const d = DIR_IDX[ng.dir];
    const [r1, c1] = xform(ng.r + DR[d], ng.c + DC[d]);
    const dr = r1 - r0, dc = c1 - c0;
    const nd = dr === -1 ? 0 : dc === 1 ? 1 : dr === 1 ? 2 : 3;
    return [r0 * C + c0, `${r0}:${c0}:${ng.t}${DIR_STR[nd]}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

export function rotateNagareruCW(p) {
  if (!p.nagareru || !p.nagareru.length) return [];
  const { rows } = p;
  return p.nagareru.map((ng) => ({
    r: ng.c,
    c: rows - 1 - ng.r,
    t: ng.t,
    dir: DIR_STR[(DIR_IDX[ng.dir] + 1) & 3],
  }));
}

// ------------------------------------------------------------ Exact solver propagation & satisfaction

let ngDirMask = new Uint8Array(0);
let ngQueue = new Int16Array(0);
let ngInQ = new Uint8Array(0);
let ngQCap = 0;

function ensureNgScratch(N, numEdges) {
  if (ngDirMask.length < numEdges) ngDirMask = new Uint8Array(numEdges);
  if (ngInQ.length < N) ngInQ = new Uint8Array(N);
  if (ngQCap <= N) {
    let cap = 64;
    while (cap <= N) cap <<= 1;
    ngQCap = cap;
    ngQueue = new Int16Array(cap);
  }
}

/**
 * Compute exact fixed-point directed edge mask `dirMask[x]` in `{0, 1, 2, 3}` for state `st`.
 * Bit 0 (1): edgeA -> edgeB allowed; Bit 1 (2): edgeB -> edgeA allowed.
 * Returns `{ ok: true, dirMask }` or `{ ok: false, cell, edge }` on contradiction.
 */
function runDirMaskFixedPoint(P, st, dirMask) {
  const { N, numEdges, ed, nb, edgeA, isVoid, nagareruTrans } = P;
  const e = st.e, cell = st.cell;
  ensureNgScratch(N, numEdges);
  const q = ngQueue, inQ = ngInQ, qMask = ngQCap - 1;
  let head = 0, tail = 0;

  for (let x = 0; x < numEdges; x++) {
    dirMask[x] = (edgeA[x] < 0 || e[x] === E_OFF) ? 0 : 3;
  }
  for (let u = 0; u < N; u++) {
    inQ[u] = 0;
    if (isVoid[u]) continue;
    if (cell[u] === OFF) {
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0) dirMask[x] = 0;
      }
      continue;
    }
    inQ[u] = 1;
    q[tail] = u;
    tail = (tail + 1) & qMask;
  }

  while (head !== tail) {
    const u = q[head];
    head = (head + 1) & qMask;
    inQ[u] = 0;
    if (isVoid[u] || cell[u] === OFF) continue;

    const u4 = u * 4;
    let onMask = 0, onCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) { onMask |= (1 << d); onCnt++; }
    }
    if (onCnt > 2) return { ok: false, cell: u, edge: -1 };

    const trans = nagareruTrans[u];
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    let surv = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      const dIn = inDir ^ 2;
      const xIn = ed[u4 + dIn];
      if (xIn < 0 || (dirMask[xIn] & DIR_BIT[inDir]) === 0) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const xOut = ed[u4 + outDir];
        if (xOut < 0 || (dirMask[xOut] & DIR_BIT[outDir]) === 0) continue;
        const used = (1 << dIn) | (1 << outDir);
        if ((used & onMask) !== onMask) continue;
        surv++;
        const bIn = DIR_BIT[inDir], bOut = DIR_BIT[outDir];
        if (dIn === 0) s0 |= bIn; else if (dIn === 1) s1 |= bIn; else if (dIn === 2) s2 |= bIn; else s3 |= bIn;
        if (outDir === 0) s0 |= bOut; else if (outDir === 1) s1 |= bOut; else if (outDir === 2) s2 |= bOut; else s3 |= bOut;
      }
    }

    if (surv === 0 && (cell[u] === LOOP || onCnt > 0)) {
      return { ok: false, cell: u, edge: -1 };
    }

    const supp0 = surv ? s0 : 0;
    const supp1 = surv ? s1 : 0;
    const supp2 = surv ? s2 : 0;
    const supp3 = surv ? s3 : 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      const sup = d === 0 ? supp0 : d === 1 ? supp1 : d === 2 ? supp2 : supp3;
      const nm = dirMask[x] & sup;
      if (nm !== dirMask[x]) {
        dirMask[x] = nm;
        if (nm === 0 && e[x] === E_ON) return { ok: false, cell: u, edge: x };
        const v = nb[u4 + d];
        if (v >= 0 && !isVoid[v] && cell[v] !== OFF && !inQ[v]) {
          inQ[v] = 1;
          q[tail] = v;
          tail = (tail + 1) & qMask;
        }
        if (!inQ[u] && surv > 0) {
          inQ[u] = 1;
          q[tail] = u;
          tail = (tail + 1) & qMask;
        }
      }
    }
  }
  return { ok: true, dirMask };
}

/** Exact-solver propagator for Nagareru. Returns false on contradiction. */
export function propagateNagareru(P, st, setEdgeOk, setCellOk) {
  if (!P.hasNagareru) return true;
  if (P.nagareruImpossible) return false;
  const { N, numEdges, ed, isVoid, nagareruTrans } = P;
  ensureNgScratch(N, numEdges);
  const res = runDirMaskFixedPoint(P, st, ngDirMask);
  if (!res.ok) return false;

  const e = st.e, cell = st.cell;
  for (let x = 0; x < numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    if (ngDirMask[x] === 0 && e[x] !== E_OFF) {
      if (!setEdgeOk(x, E_OFF)) return false;
    }
  }

  for (let u = 0; u < N; u++) {
    if (isVoid[u] || cell[u] === OFF) continue;
    const u4 = u * 4;
    let onMask = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) onMask |= (1 << d);
    }
    const trans = nagareruTrans[u];
    let surv = 0, common = 15;
    for (let inDir = 0; inDir < 4; inDir++) {
      const dIn = inDir ^ 2;
      const xIn = ed[u4 + dIn];
      if (xIn < 0 || (ngDirMask[xIn] & DIR_BIT[inDir]) === 0) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const xOut = ed[u4 + outDir];
        if (xOut < 0 || (ngDirMask[xOut] & DIR_BIT[outDir]) === 0) continue;
        const used = (1 << dIn) | (1 << outDir);
        if ((used & onMask) !== onMask) continue;
        surv++;
        common &= used;
      }
    }
    if (surv === 0) {
      if (cell[u] === LOOP) return false;
      if (!setCellOk(u, OFF)) return false;
    } else if (cell[u] === LOOP && common !== 0) {
      for (let d = 0; d < 4; d++) {
        if ((common & (1 << d)) !== 0) {
          const x = ed[u4 + d];
          if (e[x] !== E_ON && !setEdgeOk(x, E_ON)) return false;
        }
      }
    }
  }
  return true;
}

/** Find direction 0..3 from adjacent vertex a to b, or -1. */
function stepDir(P, a, b) {
  const diff = b - a;
  if (diff === -P.cols) return 0;
  if (diff === 1) return 1;
  if (diff === P.cols) return 2;
  if (diff === -1) return 3;
  return -1;
}

/** Check whether vertex cycle `cyc[0..L-1]` obeys `nagareruTrans` in forward or reverse orientation. */
function isCycleOrientedValid(P, cyc) {
  const L = cyc.length;
  const trans = P.nagareruTrans;
  let fwdOk = true;
  for (let k = 0; k < L; k++) {
    const prev = cyc[(k - 1 + L) % L], cur = cyc[k], nxt = cyc[(k + 1) % L];
    const inDir = stepDir(P, prev, cur), outDir = stepDir(P, cur, nxt);
    if (inDir < 0 || outDir < 0 || (trans[cur] & (1 << (inDir * 4 + outDir))) === 0) {
      fwdOk = false;
      break;
    }
  }
  if (fwdOk) return true;
  for (let k = 0; k < L; k++) {
    const prev = cyc[(k + 1) % L], cur = cyc[k], nxt = cyc[(k - 1 + L) % L];
    const inDir = stepDir(P, prev, cur), outDir = stepDir(P, cur, nxt);
    if (inDir < 0 || outDir < 0 || (trans[cur] & (1 << (inDir * 4 + outDir))) === 0) {
      return false;
    }
  }
  return true;
}

/** Find a representative Nagareru clue index involved in an invalid cycle, or 0. */
function badClueIndexForCycle(P, cyc) {
  const L = cyc.length;
  const trans = P.nagareruTrans;
  // Find first vertex failing forward orientation (or reverse), and return a clue affecting it.
  for (const rev of [false, true]) {
    for (let k = 0; k < L; k++) {
      const prev = cyc[rev ? (k + 1) % L : (k - 1 + L) % L];
      const cur = cyc[k];
      const nxt = cyc[rev ? (k - 1 + L) % L : (k + 1) % L];
      const inDir = stepDir(P, prev, cur), outDir = stepDir(P, cur, nxt);
      if ((trans[cur] & (1 << (inDir * 4 + outDir))) === 0) {
        if (P.nagareruAtCell[cur] >= 0) return P.nagareruAtCell[cur];
        for (let w = 0; w < 4; w++) {
          const src = P.nagareruWindSrc[cur * 4 + w];
          if (src >= 0) return src;
        }
      }
    }
  }
  return 0;
}

/**
 * Exact satisfaction check on a single closed cycle `e` (called by `isSolved` / `solve`).
 */
export function isNagareruSatisfied(P, e) {
  if (!P.hasNagareru) return true;
  if (P.nagareruImpossible) return false;
  const { N, ed, nb, nagareruArrows } = P;
  let start = -1;
  for (let u = 0; u < N; u++) {
    const u4 = u * 4;
    if ((ed[u4] >= 0 && e[ed[u4]] === E_ON) || (ed[u4 + 1] >= 0 && e[ed[u4 + 1]] === E_ON)
      || (ed[u4 + 2] >= 0 && e[ed[u4 + 2]] === E_ON) || (ed[u4 + 3] >= 0 && e[ed[u4 + 3]] === E_ON)) {
      start = u;
      break;
    }
  }
  if (start < 0) return false;

  const vis = new Uint8Array(N);
  const cyc = [start];
  vis[start] = 1;
  let prev = -1, cur = start;
  for (;;) {
    const c4 = cur * 4;
    let nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
    }
    if (nxt < 0 || nxt === start) break;
    if (vis[nxt]) return false;
    vis[nxt] = 1;
    cyc.push(nxt);
    prev = cur;
    cur = nxt;
  }
  if (cyc.length < 4) return false;
  for (let i = 0; i < nagareruArrows.length; i++) {
    if (!vis[nagareruArrows[i].cell]) return false;
  }
  return isCycleOrientedValid(P, cyc);
}

/** Return index of first unsatisfied Nagareru clue on a closed loop `e`, or -1 if satisfied. */
export function firstUnsatisfiedNagareru(P, e) {
  if (!P.hasNagareru) return -1;
  if (isNagareruSatisfied(P, e)) return -1;
  const { N, ed, nb, nagareruArrows } = P;
  let start = -1;
  for (let u = 0; u < N; u++) {
    const u4 = u * 4;
    if ((ed[u4] >= 0 && e[ed[u4]] === E_ON) || (ed[u4 + 1] >= 0 && e[ed[u4 + 1]] === E_ON)
      || (ed[u4 + 2] >= 0 && e[ed[u4 + 2]] === E_ON) || (ed[u4 + 3] >= 0 && e[ed[u4 + 3]] === E_ON)) {
      start = u;
      break;
    }
  }
  if (start < 0) return 0;
  const vis = new Uint8Array(N);
  const cyc = [start];
  vis[start] = 1;
  let prev = -1, cur = start;
  for (;;) {
    const c4 = cur * 4;
    let nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
    }
    if (nxt < 0 || nxt === start) break;
    if (vis[nxt]) break;
    vis[nxt] = 1;
    cyc.push(nxt);
    prev = cur;
    cur = nxt;
  }
  for (let i = 0; i < nagareruArrows.length; i++) {
    if (!vis[nagareruArrows[i].cell]) return nagareruArrows[i].idx;
  }
  return badClueIndexForCycle(P, cyc);
}

/**
 * Check if closing open path across `closingEdge` would violate Nagareru (either missing an arrow
 * or forming an unorientable / wind-violating closed loop). Returns clue index or -1 if valid.
 */
export function firstUnsatisfiedNagareruOnClose(P, st, closingEdge) {
  if (!P.hasNagareru) return -1;
  const a = P.edgeA[closingEdge], b = P.edgeB[closingEdge];
  if (a < 0) return -1;
  const { ed, nb, N, nagareruArrows } = P;
  const e = st.e;
  const vis = new Uint8Array(N);
  const cyc = [a];
  vis[a] = 1;
  let prev = -1, cur = a;
  for (;;) {
    const c4 = cur * 4;
    let nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
    }
    if (nxt < 0) break;
    if (vis[nxt]) return -1;
    vis[nxt] = 1;
    cyc.push(nxt);
    prev = cur;
    cur = nxt;
  }
  if (cur !== b || cyc.length < 4) return -1;
  for (let i = 0; i < nagareruArrows.length; i++) {
    if (!vis[nagareruArrows[i].cell]) return nagareruArrows[i].idx;
  }
  if (isCycleOrientedValid(P, cyc)) return -1;
  return badClueIndexForCycle(P, cyc);
}

export function isNagareruEdge(P, x) {
  return Boolean(P.hasNagareru && P.nagareruEdgeTouched[x]);
}

// ------------------------------------------------------------ Contradiction check (for imagine.js)

export function nagareruContradiction(P, st) {
  if (!P.hasNagareru) return null;
  if (P.nagareruImpossible) return { kind: 'nagareruBroken', cell: P.nagareru[0].cell, clueIdx: 0 };
  const { N, numEdges, ed, nb, nagareruTrans, nagareruAtCell, nagareruWindSrc } = P;
  ensureNgScratch(N, numEdges);
  const res = runDirMaskFixedPoint(P, st, ngDirMask);
  if (!res.ok) {
    const u = res.cell;
    let clueIdx = nagareruAtCell[u];
    if (clueIdx < 0) {
      for (let w = 0; w < 4; w++) {
        if (nagareruWindSrc[u * 4 + w] >= 0) { clueIdx = nagareruWindSrc[u * 4 + w]; break; }
      }
    }
    return { kind: 'nagareruBroken', cell: u, clueIdx };
  }
  // Also check if a closed cycle already exists that fails orientation
  const e = st.e;
  const vis = new Uint8Array(N);
  for (let u = 0; u < N; u++) {
    if (vis[u]) continue;
    const u4 = u * 4;
    let deg = 0, first = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) { deg++; if (first < 0) first = nb[u4 + d]; }
    }
    if (deg !== 2) continue;
    const cyc = [u];
    vis[u] = 1;
    let prev = u, cur = first, closed = false;
    while (cur >= 0) {
      if (cur === u) { closed = true; break; }
      if (vis[cur]) break;
      vis[cur] = 1;
      cyc.push(cur);
      const c4 = cur * 4;
      let nxt = -1;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
      }
      prev = cur;
      cur = nxt;
    }
    if (closed && cyc.length >= 4 && !isCycleOrientedValid(P, cyc)) {
      const ci = badClueIndexForCycle(P, cyc);
      return { kind: 'nagareruBroken', cell: P.nagareru[ci].cell, clueIdx: ci };
    }
  }
  return null;
}

// ------------------------------------------------------------ Drawn-strand flow directions (for UI chevrons)

/**
 * Compute uniquely forced travel direction on each player-drawn segment (`edges[x] === 1`)
 * from drawn segments ONLY (ignoring `X` marks and never peeking at the solution):
 *   - 0: direction ambiguous or conflicting
 *   - 1: oriented edgeA[x] -> edgeB[x] (right or down)
 *   - 2: oriented edgeB[x] -> edgeA[x] (left or up)
 */
export function nagareruDrawnDirs(P, edges) {
  const out = new Uint8Array(P.numEdges);
  if (!P.hasNagareru) return out;
  const { N, numEdges, ed, edgeA, isVoid, nagareruTrans } = P;

  let hasDrawn = false;
  for (let x = 0; x < numEdges; x++) {
    if (edgeA[x] >= 0 && edges[x] === 1) { out[x] = 3; hasDrawn = true; }
  }
  if (!hasDrawn) return out;

  let changed = true;
  while (changed) {
    changed = false;
    for (let u = 0; u < N; u++) {
      if (isVoid[u]) continue;
      const u4 = u * 4;
      let onDirs = 0, onCnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && edges[x] === 1) { onDirs |= (1 << d); onCnt++; }
      }
      if (onCnt === 0 || onCnt > 2) continue;

      const trans = nagareruTrans[u];
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
      for (let inDir = 0; inDir < 4; inDir++) {
        const dIn = inDir ^ 2;
        const xIn = ed[u4 + dIn];
        if (xIn < 0) continue;
        if (edges[xIn] === 1 && (out[xIn] & DIR_BIT[inDir]) === 0) continue;
        for (let outDir = 0; outDir < 4; outDir++) {
          if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
          const xOut = ed[u4 + outDir];
          if (xOut < 0) continue;
          if (edges[xOut] === 1 && (out[xOut] & DIR_BIT[outDir]) === 0) continue;
          const used = (1 << dIn) | (1 << outDir);
          if ((used & onDirs) !== onDirs) continue;
          const bIn = DIR_BIT[inDir], bOut = DIR_BIT[outDir];
          if (dIn === 0) s0 |= bIn; else if (dIn === 1) s1 |= bIn; else if (dIn === 2) s2 |= bIn; else s3 |= bIn;
          if (outDir === 0) s0 |= bOut; else if (outDir === 1) s1 |= bOut; else if (outDir === 2) s2 |= bOut; else s3 |= bOut;
        }
      }
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || edges[x] !== 1) continue;
        const sup = d === 0 ? s0 : d === 1 ? s1 : d === 2 ? s2 : s3;
        const nm = out[x] & sup;
        if (nm !== out[x]) {
          out[x] = nm;
          changed = true;
        }
      }
    }
  }

  for (let x = 0; x < numEdges; x++) {
    if (out[x] !== 1 && out[x] !== 2) out[x] = 0;
  }
  return out;
}

// ------------------------------------------------------------ Live error highlights & Auto-X

/**
 * Zero-false-positive live error highlights + `.done` dimming for Nagareru clues.
 * Only inspects drawn `E_ON` segments (plus `X` on a route arrow's required straight edges),
 * never relying on player `X` marks for wind contradictions.
 */
export function nagareruStates(P, marks) {
  if (!P.hasNagareru) return [];
  const { N, numEdges, ed, nb, isVoid, nagareru, nagareruArrowDir, nagareruWindMask, nagareruWindSrc, nagareruTrans } = P;
  const w = marks.edges;
  const states = new Array(nagareru.length).fill('');

  // 1. Direct local check on route arrows 'A' (bad / done)
  for (let k = 0; k < nagareru.length; k++) {
    const ng = nagareru[k];
    if (ng.t !== 'A') continue;
    const u4 = ng.cell * 4, d = ng.d;
    const xFwd = ed[u4 + d], xBack = ed[u4 + (d ^ 2)];
    const xP1 = ed[u4 + ((d + 1) & 3)], xP2 = ed[u4 + ((d + 3) & 3)];
    const bad = (xFwd < 0 || w[xFwd] === 2) || (xBack < 0 || w[xBack] === 2)
      || (xP1 >= 0 && w[xP1] === 1) || (xP2 >= 0 && w[xP2] === 1);
    if (bad) states[k] = 'bad';
    else if (xFwd >= 0 && w[xFwd] === 1 && xBack >= 0 && w[xBack] === 1) states[k] = 'done';
  }

  // 2. Check drawn E_ON strands for local wind / directed-flow conflicts (zero false positives)
  // Build per-drawn-edge orientation mask over ONLY w[x] === 1 edges.
  const onMaskE = new Uint8Array(numEdges);
  let hasDrawn = false;
  for (let x = 0; x < numEdges; x++) {
    if (P.edgeA[x] >= 0 && w[x] === 1) { onMaskE[x] = 3; hasDrawn = true; }
  }

  if (hasDrawn) {
    // Flag ONLY the specific wind block(s) or route arrow actually violated at cell `u`.
    // Falls back to flagging all clues at `u` only when the contradiction is joint (e.g. opposing winds).
    const markCellCluesBad = (u, onDirs) => {
      const u4 = u * 4;
      const geomPairs = [];
      for (let inDir = 0; inDir < 4; inDir++) {
        const dIn = inDir ^ 2;
        const xIn = ed[u4 + dIn];
        if (xIn < 0) continue;
        if (w[xIn] === 1 && (onMaskE[xIn] & DIR_BIT[inDir]) === 0) continue;
        for (let outDir = 0; outDir < 4; outDir++) {
          if (outDir === dIn) continue;
          const xOut = ed[u4 + outDir];
          if (xOut < 0) continue;
          if (w[xOut] === 1 && (onMaskE[xOut] & DIR_BIT[outDir]) === 0) continue;
          const used = (1 << dIn) | (1 << outDir);
          if ((used & onDirs) !== onDirs) continue;
          geomPairs.push([inDir, outDir]);
        }
      }

      let flaggedAny = false;
      const arrDir = nagareruArrowDir[u];
      if (arrDir >= 0) {
        const arrOk = geomPairs.some(([inD, outD]) => inD === arrDir && outD === arrDir);
        if (!arrOk) {
          states[P.nagareruAtCell[u]] = 'bad';
          flaggedAny = true;
        }
      }
      for (let wd = 0; wd < 4; wd++) {
        const src = nagareruWindSrc[u4 + wd];
        if (src < 0) continue;
        const opp = wd ^ 2;
        const windOk = geomPairs.some(([inD, outD]) => inD !== opp && outD !== opp && (inD === wd || outD === wd));
        if (!windOk) {
          states[src] = 'bad';
          flaggedAny = true;
        }
      }
      if (!flaggedAny) {
        if (P.nagareruAtCell[u] >= 0) states[P.nagareruAtCell[u]] = 'bad';
        for (let d = 0; d < 4; d++) {
          const src = nagareruWindSrc[u4 + d];
          if (src >= 0) states[src] = 'bad';
        }
      }
    };

    // Pass 1: Seed and propagate exact orientation from blue route arrows 'A' along connected drawn
    // strands BEFORE wind cells narrow `onMaskE`. That way, when a route-arrow-oriented strand runs
    // into a wind violation (e.g. entering a border wind cell sideways), the violated wind block
    // itself turns red instead of an upstream wind block along the valid part of the strand!
    const arrowQ = [];
    for (let i = 0; i < P.nagareruArrows.length; i++) {
      const a = P.nagareruArrows[i];
      const u = a.cell, u4 = u * 4, d = a.d;
      const xIn = ed[u4 + (d ^ 2)], xOut = ed[u4 + d];
      if (xIn >= 0 && w[xIn] === 1 && (onMaskE[xIn] & DIR_BIT[d]) !== onMaskE[xIn]) {
        onMaskE[xIn] &= DIR_BIT[d];
        if (onMaskE[xIn] === 0) states[a.idx] = 'bad';
        else arrowQ.push(xIn);
      }
      if (xOut >= 0 && w[xOut] === 1 && (onMaskE[xOut] & DIR_BIT[d]) !== onMaskE[xOut]) {
        onMaskE[xOut] &= DIR_BIT[d];
        if (onMaskE[xOut] === 0) states[a.idx] = 'bad';
        else arrowQ.push(xOut);
      }
    }
    for (let head = 0; head < arrowQ.length; head++) {
      const x = arrowQ[head];
      const bit = onMaskE[x];
      if (bit !== 1 && bit !== 2) continue;
      const ends = [P.edgeA[x], P.edgeB[x]];
      for (let ei = 0; ei < 2; ei++) {
        const u = ends[ei], u4 = u * 4;
        let dSelf = -1, dOther = -1, xOther = -1, onCnt = 0;
        for (let d = 0; d < 4; d++) {
          const y = ed[u4 + d];
          if (y >= 0 && w[y] === 1) {
            onCnt++;
            if (y === x) dSelf = d;
            else { dOther = d; xOther = y; }
          }
        }
        if (onCnt !== 2 || dSelf < 0 || xOther < 0) continue;
        const flowsIntoU = bit === DIR_BIT[dSelf ^ 2];
        const wantBit = flowsIntoU ? DIR_BIT[dOther] : DIR_BIT[dOther ^ 2];
        if ((onMaskE[xOther] & wantBit) !== onMaskE[xOther]) {
          onMaskE[xOther] &= wantBit;
          if (onMaskE[xOther] === 0) {
            const onDirsU = (1 << dSelf) | (1 << dOther);
            markCellCluesBad(u, onDirsU);
          } else {
            arrowQ.push(xOther);
          }
        }
      }
    }

    // Pass 2: Check all drawn cells against local wind / arrow transitions until fixed point.
    let changed = true;
    while (changed) {
      changed = false;
      for (let u = 0; u < N; u++) {
        if (isVoid[u]) continue;
        const u4 = u * 4;
        let onDirs = 0, onCnt = 0;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && w[x] === 1) { onDirs |= (1 << d); onCnt++; }
        }
        if (onCnt === 0 || onCnt > 2) continue;

        const trans = nagareruTrans[u];
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0, surv = 0;
        for (let inDir = 0; inDir < 4; inDir++) {
          const dIn = inDir ^ 2;
          const xIn = ed[u4 + dIn];
          if (xIn < 0) continue;
          if (w[xIn] === 1 && (onMaskE[xIn] & DIR_BIT[inDir]) === 0) continue;
          for (let outDir = 0; outDir < 4; outDir++) {
            if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
            const xOut = ed[u4 + outDir];
            if (xOut < 0) continue;
            if (w[xOut] === 1 && (onMaskE[xOut] & DIR_BIT[outDir]) === 0) continue;
            const used = (1 << dIn) | (1 << outDir);
            if ((used & onDirs) !== onDirs) continue;
            surv++;
            const bIn = DIR_BIT[inDir], bOut = DIR_BIT[outDir];
            if (dIn === 0) s0 |= bIn; else if (dIn === 1) s1 |= bIn; else if (dIn === 2) s2 |= bIn; else s3 |= bIn;
            if (outDir === 0) s0 |= bOut; else if (outDir === 1) s1 |= bOut; else if (outDir === 2) s2 |= bOut; else s3 |= bOut;
          }
        }
        if (surv === 0) {
          markCellCluesBad(u, onDirs);
          continue;
        }
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0 || w[x] !== 1) continue;
          const sup = d === 0 ? s0 : d === 1 ? s1 : d === 2 ? s2 : s3;
          const nm = onMaskE[x] & sup;
          if (nm !== onMaskE[x]) {
            onMaskE[x] = nm;
            if (nm === 0) markCellCluesBad(u, onDirs);
            else changed = true;
          }
        }
      }
    }
  }

  // 3. Dim black wind blocks 'B' only once every cell in their wind ray is fully decided (2 drawn or dead)
  for (let k = 0; k < nagareru.length; k++) {
    const ng = nagareru[k];
    if (ng.t !== 'B' || states[k] === 'bad') continue;
    const ray = ng.rayCells;
    if (!ray.length) continue;
    let allDecided = true;
    for (let i = 0; i < ray.length; i++) {
      const u = ray[i], u4 = u * 4;
      let on = 0, unk = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (w[x] === 1) on++;
        else if (w[x] === 0) unk++;
      }
      if (on < 2 && unk > 0) { allDecided = false; break; }
    }
    if (allDecided) states[k] = 'done';
  }

  return states;
}

/**
 * Zero-spoiler Auto-X for Nagareru (reacts only to drawn segments `w[x] === 1`):
 *   - Once a route arrow has either straight edge drawn, auto-X its two perpendicular edges.
 *   - Once a segment enters a wind cell perpendicular to a wind, auto-X the straight-across continuation.
 *   - At a 2-perpendicular-wind intersection, once one edge is drawn, auto-X the two edges of the other corner.
 */
export function autoXNagareru(P, w, add) {
  if (!P.hasNagareru) return;
  const { ed, nagareruArrows, nagareruActiveCells, nagareruWindMask, nagareruTrans } = P;
  for (let i = 0; i < nagareruArrows.length; i++) {
    const a = nagareruArrows[i];
    const u4 = a.cell * 4, d = a.d;
    const xF = ed[u4 + d], xB = ed[u4 + (d ^ 2)];
    if ((xF >= 0 && w[xF] === 1) || (xB >= 0 && w[xB] === 1)) {
      const p1 = ed[u4 + ((d + 1) & 3)], p2 = ed[u4 + ((d + 3) & 3)];
      if (p1 >= 0 && w[p1] !== 1) add(p1);
      if (p2 >= 0 && w[p2] !== 1) add(p2);
    }
  }
  for (let i = 0; i < nagareruActiveCells.length; i++) {
    const u = nagareruActiveCells[i];
    const wMask = nagareruWindMask[u];
    if (!wMask) continue;
    const u4 = u * 4;
    let onMask = 0, onCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && w[x] === 1) { onMask |= (1 << d); onCnt++; }
    }
    if (onCnt !== 1) continue;
    // Collect edges used by ANY legal transition at u compatible with onMask
    const trans = nagareruTrans[u];
    let allowedEdges = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      const dIn = inDir ^ 2;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const used = (1 << dIn) | (1 << outDir);
        if ((used & onMask) === onMask) allowedEdges |= used;
      }
    }
    if (allowedEdges) {
      for (let d = 0; d < 4; d++) {
        if ((allowedEdges & (1 << d)) === 0) {
          const x = ed[u4 + d];
          if (x >= 0 && w[x] !== 1) add(x);
        }
      }
    }
  }
}

// ------------------------------------------------------------ Human-style Nagareru rules

function windSourcesAt(P, u) {
  const out = [];
  const u4 = u * 4;
  for (let w = 0; w < 4; w++) {
    const idx = P.nagareruWindSrc[u4 + w];
    if (idx >= 0) out.push(idx);
  }
  return out;
}

/**
 * Beginner (weight 2): Every open route arrow must be passed straight through in its direction.
 */
export function findNagareruArrowStraight(P, st) {
  if (!P.hasNagareru) return [];
  const { ed, nagareruArrows } = P;
  const e = st.e;
  const hits = [];
  for (let i = 0; i < nagareruArrows.length; i++) {
    const a = nagareruArrows[i];
    const u = a.cell, u4 = u * 4, d = a.d;
    const xF = ed[u4 + d], xB = ed[u4 + (d ^ 2)];
    const xP1 = ed[u4 + ((d + 1) & 3)], xP2 = ed[u4 + ((d + 3) & 3)];
    const sets = [];
    if (xF >= 0 && e[xF] === E_UNKNOWN) sets.push(['e', xF, E_ON]);
    if (xB >= 0 && e[xB] === E_UNKNOWN) sets.push(['e', xB, E_ON]);
    if (xP1 >= 0 && e[xP1] === E_UNKNOWN) sets.push(['e', xP1, E_OFF]);
    if (xP2 >= 0 && e[xP2] === E_UNKNOWN) sets.push(['e', xP2, E_OFF]);
    if (sets.length) {
      hits.push({ sets, info: { cell: u, clueIdx: a.idx, dir: d } });
    }
  }
  return hits;
}

/**
 * Beginner (weight 3): Cell whose wind(s) + current blocked edges leave 0 valid transitions.
 */
export function findNagareruDeadWindCell(P, st) {
  if (!P.hasNagareru) return [];
  const { ed, nagareruActiveCells, nagareruTrans, nagareruWindMask } = P;
  const e = st.e, cell = st.cell;
  const hits = [];
  for (let i = 0; i < nagareruActiveCells.length; i++) {
    const u = nagareruActiveCells[i];
    if (cell[u] === OFF || !nagareruWindMask[u]) continue;
    const u4 = u * 4;
    let unkEdges = null;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN) {
        if (!unkEdges) unkEdges = [];
        unkEdges.push(x);
      }
    }
    if (!unkEdges) continue;

    const trans = nagareruTrans[u];
    let surv = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      const xIn = ed[u4 + (inDir ^ 2)];
      if (xIn < 0 || e[xIn] === E_OFF) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const xOut = ed[u4 + outDir];
        if (xOut < 0 || e[xOut] === E_OFF) continue;
        surv++;
        break;
      }
      if (surv) break;
    }
    if (surv === 0) {
      const sets = unkEdges.map((x) => ['e', x, E_OFF]);
      const srcs = windSourcesAt(P, u);
      const wMask = nagareruWindMask[u];
      const opposing = ((wMask & 5) === 5) || ((wMask & 10) === 10);
      hits.push({
        sets,
        info: {
          cell: u,
          windSrcs: srcs,
          windCells: srcs.map((k) => P.nagareru[k].cell),
          opposing,
          staticDead: trans === 0,
        },
      });
    }
  }
  return hits;
}

/**
 * Beginner (weight 5): Single-cell local wind rule (no multi-hop propagation).
 * Deduces forced ON/OFF edges from the surviving local transitions at one wind-swept cell u
 * (e.g., cannot go straight across wind; blocked upwind/downwind forces turn; 2-wind corner forced).
 */
export function findNagareruWindLocal(P, st) {
  if (!P.hasNagareru) return [];
  const { ed, nagareruActiveCells, nagareruTrans, nagareruWindMask } = P;
  const e = st.e, cell = st.cell;
  const hits = [];

  for (let i = 0; i < nagareruActiveCells.length; i++) {
    const u = nagareruActiveCells[i];
    if (cell[u] === OFF || !nagareruWindMask[u]) continue;
    const u4 = u * 4;
    let onMask = 0, onCnt = 0, unkMask = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) { onMask |= (1 << d); onCnt++; }
      else if (e[x] === E_UNKNOWN) unkMask |= (1 << d);
    }
    if (!unkMask || onCnt >= 2) continue;

    const trans = nagareruTrans[u];
    let unionMask = 0, commonMask = 15, surv = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      const dIn = inDir ^ 2;
      const xIn = ed[u4 + dIn];
      if (xIn < 0 || e[xIn] === E_OFF) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const xOut = ed[u4 + outDir];
        if (xOut < 0 || e[xOut] === E_OFF) continue;
        const used = (1 << dIn) | (1 << outDir);
        if ((used & onMask) !== onMask) continue;
        surv++;
        unionMask |= used;
        commonMask &= used;
      }
    }
    if (surv === 0) continue;

    const sets = [];
    const isLoop = cell[u] === LOOP || onCnt > 0;
    for (let d = 0; d < 4; d++) {
      if ((unkMask & (1 << d)) === 0) continue;
      const x = ed[u4 + d];
      if ((unionMask & (1 << d)) === 0) {
        sets.push(['e', x, E_OFF]);
      } else if (isLoop && (commonMask & (1 << d)) !== 0) {
        sets.push(['e', x, E_ON]);
      }
    }
    if (!sets.length) continue;

    const srcs = windSourcesAt(P, u);
    const wMask = nagareruWindMask[u];
    const windCount = ((wMask & 1) ? 1 : 0) + ((wMask & 2) ? 1 : 0) + ((wMask & 4) ? 1 : 0) + ((wMask & 8) ? 1 : 0);
    let subkind = 'local';
    let windDir = -1;
    for (let w = 0; w < 4; w++) if (wMask & (1 << w)) { windDir = w; break; }
    if (windCount === 2) {
      subkind = onCnt > 0 ? 'twoWindTurn' : 'twoWindElim';
    } else if (windCount === 1) {
      const xUp = ed[u4 + (windDir ^ 2)];
      const xDown = ed[u4 + windDir];
      const upBlocked = xUp < 0 || e[xUp] === E_OFF;
      const downBlocked = xDown < 0 || e[xDown] === E_OFF;
      if (downBlocked && isLoop && sets.some((s) => s[1] === xUp && s[2] === E_ON)) {
        subkind = 'blockedDownwind';
      } else if (upBlocked && isLoop && sets.some((s) => s[1] === xDown && s[2] === E_ON)) {
        subkind = 'blockedUpwind';
      } else if (onCnt === 1 && sets.every((s) => s[2] === E_OFF)) {
        subkind = 'noStraightAcross';
      }
    }

    hits.push({
      sets,
      info: {
        cell: u,
        windSrcs: srcs,
        windCells: srcs.map((k) => P.nagareru[k].cell),
        windDir,
        subkind,
      },
    });
  }
  return hits;
}

/**
 * Helper for `findNagareruFlowStep`: compute exact orientation of every drawn `E_ON` edge
 * using ONLY `E_ON` edges, route arrows, and local wind constraints along drawn strands
 * (no speculative propagation through unknown edges!).
 * Returns `strandDir[x]` in `{0, 1, 2, 3}` for `E_ON` edges (0 on non-ON edges),
 * plus `strandSrc[x]` = clue cell index that fixed `x`'s direction (or -1).
 */
function computeDrawnStrandFlow(P, st) {
  const { N, numEdges, ed, nb, isVoid, nagareruTrans, nagareruAtCell, nagareruWindSrc } = P;
  const e = st.e;
  const dMask = new Uint8Array(numEdges);
  const srcCell = new Int16Array(numEdges).fill(-1);
  const q = [];

  for (let x = 0; x < numEdges; x++) {
    if (P.edgeA[x] >= 0 && e[x] === E_ON) dMask[x] = 3;
  }

  const clueForCell = (u) => {
    if (nagareruAtCell[u] >= 0) return u;
    for (let w = 0; w < 4; w++) {
      const ci = nagareruWindSrc[u * 4 + w];
      if (ci >= 0) return P.nagareru[ci].cell;
    }
    return -1;
  };

  // Seed cells that have at least one E_ON edge and a route arrow or wind
  for (let u = 0; u < N; u++) {
    if (isVoid[u]) continue;
    const u4 = u * 4;
    let onMask = 0, onCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) { onMask |= (1 << d); onCnt++; }
    }
    if (onCnt === 0 || onCnt > 2) continue;
    const trans = nagareruTrans[u];
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      const dIn = inDir ^ 2;
      const xIn = ed[u4 + dIn];
      if (xIn < 0 || e[xIn] === E_OFF) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const xOut = ed[u4 + outDir];
        if (xOut < 0 || e[xOut] === E_OFF) continue;
        const used = (1 << dIn) | (1 << outDir);
        if ((used & onMask) !== onMask) continue;
        const bIn = DIR_BIT[inDir], bOut = DIR_BIT[outDir];
        if (dIn === 0) s0 |= bIn; else if (dIn === 1) s1 |= bIn; else if (dIn === 2) s2 |= bIn; else s3 |= bIn;
        if (outDir === 0) s0 |= bOut; else if (outDir === 1) s1 |= bOut; else if (outDir === 2) s2 |= bOut; else s3 |= bOut;
      }
    }
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_ON) continue;
      const sup = d === 0 ? s0 : d === 1 ? s1 : d === 2 ? s2 : s3;
      const nm = dMask[x] & sup;
      if (nm !== dMask[x] && (nm === 1 || nm === 2)) {
        dMask[x] = nm;
        srcCell[x] = clueForCell(u);
        q.push(x);
      }
    }
  }

  // Propagate forced 1-way flow strictly along connected E_ON strands
  for (let head = 0; head < q.length; head++) {
    const x = q[head];
    const bit = dMask[x];
    if (bit !== 1 && bit !== 2) continue;
    const endpoints = [P.edgeA[x], P.edgeB[x]];
    for (let ei = 0; ei < 2; ei++) {
      const u = endpoints[ei], u4 = u * 4;
      let dSelf = -1, dOther = -1, xOther = -1, onCnt = 0;
      for (let d = 0; d < 4; d++) {
        const y = ed[u4 + d];
        if (y >= 0 && e[y] === E_ON) {
          onCnt++;
          if (y === x) dSelf = d;
          else { dOther = d; xOther = y; }
        }
      }
      if (onCnt !== 2 || dSelf < 0 || xOther < 0) continue;
      // If x flows INTO u (bit === DIR_BIT[dSelf ^ 2]), then xOther flows OUT of u (DIR_BIT[dOther]).
      // If x flows OUT of u (bit === DIR_BIT[dSelf]), then xOther flows INTO u (DIR_BIT[dOther ^ 2]).
      const flowsIntoU = bit === DIR_BIT[dSelf ^ 2];
      const wantBit = flowsIntoU ? DIR_BIT[dOther] : DIR_BIT[dOther ^ 2];
      if (dMask[xOther] === 3) {
        dMask[xOther] = wantBit;
        srcCell[xOther] = srcCell[x];
        q.push(xOther);
      }
    }
  }
  return { dMask, srcCell };
}

/**
 * Medium (weight 10): Oriented strand flow at open tips of already-drawn E_ON strands.
 * When a drawn strand's direction is fixed (by a route arrow or wind), checks each unknown exit
 * from its open tip `u` against:
 *   1. `u`'s wind transition law (cannot leave against wind or cross wind without turning downwind),
 *   2. the neighbor `v`'s transition law (cannot enter `v` against wind/arrow or into a dead transition),
 *   3. head-on collision with another oriented drawn strand touching `v`!
 */
export function findNagareruFlowStep(P, st) {
  if (!P.hasNagareru) return [];
  const { N, ed, nb, isVoid, nagareruTrans, nagareruAtCell, nagareruWindSrc } = P;
  const e = st.e;
  const { dMask, srcCell } = computeDrawnStrandFlow(P, st);
  const hits = [];

  for (let u = 0; u < N; u++) {
    if (isVoid[u]) continue;
    const u4 = u * 4;
    let onCnt = 0, dOn = -1, xOn = -1, unkCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) { onCnt++; dOn = d; xOn = x; }
      else if (e[x] === E_UNKNOWN) unkCnt++;
    }
    if (onCnt !== 1 || unkCnt === 0) continue;
    const bit = dMask[xOn];
    if (bit !== 1 && bit !== 2) continue;

    // Determine whether the drawn edge xOn arrives INTO u (so we need an outgoing edge)
    // or departs OUT of u (so we need an incoming edge).
    const arriving = bit === DIR_BIT[dOn ^ 2];
    const fixedDir = arriving ? (dOn ^ 2) : dOn; // inDir if arriving, outDir if departing
    const transU = nagareruTrans[u];

    const badExits = [];
    const goodExits = [];
    const reasons = [];

    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      // Check transition at u
      const pairBit = arriving ? (fixedDir * 4 + d) : ((d ^ 2) * 4 + fixedDir);
      if ((transU & (1 << pairBit)) === 0) {
        badExits.push(x);
        reasons.push({ x, kind: 'atCell', cell: u, clueCell: firstClueAt(P, u) });
        continue;
      }
      // Check whether neighbor v can accept this directed edge (arriving into v in dir `d`,
      // or departing out of v in dir `d ^ 2`)
      const v = nb[u4 + d], v4 = v * 4;
      const transV = nagareruTrans[v];
      let vOnMask = 0, vOnCnt = 0, vOnEdge = -1, vOnDir = -1;
      for (let dv = 0; dv < 4; dv++) {
        const y = ed[v4 + dv];
        if (y >= 0 && e[y] === E_ON) { vOnMask |= (1 << dv); vOnCnt++; vOnEdge = y; vOnDir = dv; }
      }
      let vOk = false;
      let headOn = false;
      if (vOnCnt === 1 && (dMask[vOnEdge] === 1 || dMask[vOnEdge] === 2)) {
        // Joining two oriented strands at v: check if directions match!
        const xDirIntoV = arriving ? d : (d ^ 2); // if arriving at u, we leave u -> enter v in dir d; if departing u, edge goes v -> u in dir d^2
        const vOnIntoV = dMask[vOnEdge] === DIR_BIT[vOnDir ^ 2];
        if (arriving === vOnIntoV) {
          // Both enter v OR both leave v -> head-on / tail-on collision!
          headOn = true;
          vOk = false;
        } else {
          const inV = arriving ? xDirIntoV : (vOnDir ^ 2);
          const outV = arriving ? vOnDir : xDirIntoV;
          vOk = (transV & (1 << (inV * 4 + outV))) !== 0;
        }
      } else if (vOnCnt <= 1) {
        // Test if ANY transition at v is compatible with directed edge x and v's non-OFF edges
        const dEdgeAtV = d ^ 2;
        for (let inV = 0; inV < 4; inV++) {
          const dInV = inV ^ 2;
          const xInV = ed[v4 + dInV];
          if (xInV < 0 || e[xInV] === E_OFF) continue;
          if (arriving && inV !== d) continue; // x enters v in direction d
          for (let outV = 0; outV < 4; outV++) {
            if ((transV & (1 << (inV * 4 + outV))) === 0) continue;
            const xOutV = ed[v4 + outV];
            if (xOutV < 0 || e[xOutV] === E_OFF) continue;
            if (!arriving && outV !== (d ^ 2)) continue; // x leaves v in direction d^2
            const usedV = (1 << dInV) | (1 << outV);
            if ((usedV & vOnMask) !== vOnMask) continue;
            if ((usedV & (1 << dEdgeAtV)) === 0) continue;
            vOk = true;
            break;
          }
          if (vOk) break;
        }
      }
      if (!vOk) {
        badExits.push(x);
        reasons.push({
          x,
          kind: headOn ? 'headOn' : 'atNeighbor',
          cell: v,
          clueCell: headOn ? (srcCell[vOnEdge] >= 0 ? srcCell[vOnEdge] : v) : firstClueAt(P, v),
        });
      } else {
        goodExits.push(x);
      }
    }

    if (!badExits.length) continue;
    const sets = badExits.map((x) => ['e', x, E_OFF]);
    if (goodExits.length === 1) sets.push(['e', goodExits[0], E_ON]);
    const clueCells = [];
    if (srcCell[xOn] >= 0) clueCells.push(srcCell[xOn]);
    for (let r = 0; r < reasons.length; r++) {
      const cc = reasons[r].clueCell;
      if (cc >= 0 && !clueCells.includes(cc)) clueCells.push(cc);
    }
    const primaryReason = reasons[0];
    hits.push({
      sets,
      info: {
        cell: u,
        arriving,
        flowDir: fixedDir,
        reasonKind: primaryReason.kind,
        targetCell: primaryReason.cell,
        clueCells,
        forcedOn: goodExits.length === 1 ? goodExits[0] : -1,
      },
    });
  }
  return hits;
}

function firstClueAt(P, u) {
  if (P.nagareruAtCell[u] >= 0) return u;
  for (let w = 0; w < 4; w++) {
    const ci = P.nagareruWindSrc[u * 4 + w];
    if (ci >= 0) return P.nagareru[ci].cell;
  }
  return -1;
}

/**
 * Medium (weight 15): Multi-hop directed `dirMask` propagation through undecided edges.
 * Catches flow chokes where wind/arrow constraints propagate across 2+ undecided cells
 * to kill all valid orientations of an unknown edge (or force an edge at a LOOP cell).
 */
export function findNagareruWindFlow(P, st) {
  if (!P.hasNagareru) return [];
  const { N, numEdges, ed, edgeA, edgeB, isVoid, nagareruTrans, nagareruWindSrc, nagareruAtCell } = P;
  const e = st.e, cell = st.cell;
  const dMask = new Uint8Array(numEdges);
  const res = runDirMaskFixedPoint(P, st, dMask);
  if (!res.ok) return [];

  // Collect nearby wind/arrow clue cells around cell(s) for clean highlight context
  const collectNearbyClues = (cells) => {
    const out = [];
    const seen = new Uint8Array(N);
    const q = [];
    for (const c of cells) {
      if (c >= 0 && !seen[c]) { seen[c] = 1; q.push([c, 0]); }
    }
    for (let h = 0; h < q.length; h++) {
      const [u, dist] = q[h];
      if (nagareruAtCell[u] >= 0 && !out.includes(u)) out.push(u);
      for (let w = 0; w < 4; w++) {
        const ci = nagareruWindSrc[u * 4 + w];
        if (ci >= 0) {
          const wc = P.nagareru[ci].cell;
          if (!out.includes(wc)) out.push(wc);
        }
      }
      if (out.length >= 3 || dist >= 2) continue;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] === E_OFF) continue;
        const v = P.nb[u4 + d];
        if (v >= 0 && !isVoid[v] && !seen[v]) { seen[v] = 1; q.push([v, dist + 1]); }
      }
    }
    return out;
  };

  // 1. Prefer LOOP cells with a forced ON edge or eliminated OFF edges (tightest focus)
  for (let u = 0; u < N; u++) {
    if (isVoid[u] || cell[u] !== LOOP) continue;
    const u4 = u * 4;
    let onMask = 0, unkMask = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) onMask |= (1 << d);
      else if (e[x] === E_UNKNOWN) unkMask |= (1 << d);
    }
    if (!unkMask) continue;
    const trans = nagareruTrans[u];
    let unionMask = 0, commonMask = 15, surv = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      const dIn = inDir ^ 2;
      const xIn = ed[u4 + dIn];
      if (xIn < 0 || (dMask[xIn] & DIR_BIT[inDir]) === 0) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const xOut = ed[u4 + outDir];
        if (xOut < 0 || (dMask[xOut] & DIR_BIT[outDir]) === 0) continue;
        const used = (1 << dIn) | (1 << outDir);
        if ((used & onMask) !== onMask) continue;
        surv++;
        unionMask |= used;
        commonMask &= used;
      }
    }
    if (!surv) continue;
    const sets = [];
    for (let d = 0; d < 4; d++) {
      if ((unkMask & (1 << d)) === 0) continue;
      const x = ed[u4 + d];
      if ((unionMask & (1 << d)) === 0) sets.push(['e', x, E_OFF]);
      else if ((commonMask & (1 << d)) !== 0) sets.push(['e', x, E_ON]);
    }
    if (sets.length) {
      return [{
        sets,
        info: {
          mode: 'loopCell',
          cell: u,
          edge: sets[0][1],
          hasOn: sets.some((s) => s[2] === E_ON),
          clueCells: collectNearbyClues([u]),
        },
      }];
    }
  }

  // 2. Otherwise find the first unknown edge with dMask[x] === 0 (neither direction can continue!)
  for (let x = 0; x < numEdges; x++) {
    if (edgeA[x] < 0 || e[x] !== E_UNKNOWN) continue;
    if (dMask[x] === 0) {
      const a = edgeA[x], b = edgeB[x];
      return [{
        sets: [['e', x, E_OFF]],
        info: { mode: 'deadEdge', cell: a, cellB: b, edge: x, clueCells: collectNearbyClues([a, b]) },
      }];
    }
  }
  return [];
}

// ------------------------------------------------------------ Fast inner steps for imagine.js

export function findEasyNagareruStep(P, st, tryEmit) {
  const { ed, nagareruArrows, nagareruActiveCells, nagareruTrans, nagareruWindMask } = P;
  const e = st.e, cell = st.cell;

  // 1. nagareruArrowStraight
  for (let i = 0; i < nagareruArrows.length; i++) {
    const a = nagareruArrows[i];
    const u = a.cell, u4 = u * 4, d = a.d;
    const xF = ed[u4 + d], xB = ed[u4 + (d ^ 2)];
    const xP1 = ed[u4 + ((d + 1) & 3)], xP2 = ed[u4 + ((d + 3) & 3)];
    const sets = [];
    if (xF >= 0 && e[xF] === E_UNKNOWN) sets.push(['e', xF, E_ON]);
    if (xB >= 0 && e[xB] === E_UNKNOWN) sets.push(['e', xB, E_ON]);
    if (xP1 >= 0 && e[xP1] === E_UNKNOWN) sets.push(['e', xP1, E_OFF]);
    if (xP2 >= 0 && e[xP2] === E_UNKNOWN) sets.push(['e', xP2, E_OFF]);
    if (sets.length) {
      const step = tryEmit('nagareruArrowStraight', sets, { cell: u, clueIdx: a.idx, dir: d });
      if (step) return step;
    }
  }

  // 2. nagareruDeadWindCell & nagareruWindLocal
  for (let i = 0; i < nagareruActiveCells.length; i++) {
    const u = nagareruActiveCells[i];
    if (cell[u] === OFF || !nagareruWindMask[u]) continue;
    const u4 = u * 4;
    let onMask = 0, onCnt = 0, unkMask = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) { onMask |= (1 << d); onCnt++; }
      else if (e[x] === E_UNKNOWN) unkMask |= (1 << d);
    }
    if (!unkMask || onCnt >= 2) continue;

    const trans = nagareruTrans[u];
    let unionMask = 0, commonMask = 15, surv = 0;
    for (let inDir = 0; inDir < 4; inDir++) {
      const dIn = inDir ^ 2;
      const xIn = ed[u4 + dIn];
      if (xIn < 0 || e[xIn] === E_OFF) continue;
      for (let outDir = 0; outDir < 4; outDir++) {
        if ((trans & (1 << (inDir * 4 + outDir))) === 0) continue;
        const xOut = ed[u4 + outDir];
        if (xOut < 0 || e[xOut] === E_OFF) continue;
        const used = (1 << dIn) | (1 << outDir);
        if ((used & onMask) !== onMask) continue;
        surv++;
        unionMask |= used;
        commonMask &= used;
      }
    }
    if (surv === 0) {
      const sets = [];
      for (let d = 0; d < 4; d++) if (unkMask & (1 << d)) sets.push(['e', ed[u4 + d], E_OFF]);
      const step = tryEmit('nagareruDeadWindCell', sets, { cell: u, windCells: windSourcesAt(P, u).map((k) => P.nagareru[k].cell) });
      if (step) return step;
      continue;
    }
    const sets = [];
    const isLoop = cell[u] === LOOP || onCnt > 0;
    for (let d = 0; d < 4; d++) {
      if ((unkMask & (1 << d)) === 0) continue;
      const x = ed[u4 + d];
      if ((unionMask & (1 << d)) === 0) sets.push(['e', x, E_OFF]);
      else if (isLoop && (commonMask & (1 << d)) !== 0) sets.push(['e', x, E_ON]);
    }
    if (sets.length) {
      const step = tryEmit('nagareruWindLocal', sets, { cell: u, windCells: windSourcesAt(P, u).map((k) => P.nagareru[k].cell) });
      if (step) return step;
    }
  }
  return null;
}

export function findMediumNagareruStep(P, st, tryEmit) {
  const flowHits = findNagareruFlowStep(P, st);
  for (let i = 0; i < flowHits.length; i++) {
    const step = tryEmit('nagareruFlowStep', flowHits[i].sets, flowHits[i].info);
    if (step) return step;
  }
  const wfHits = findNagareruWindFlow(P, st);
  for (let i = 0; i < wfHits.length; i++) {
    const step = tryEmit('nagareruWindFlow', wfHits[i].sets, wfHits[i].info);
    if (step) return step;
  }
  return null;
}

// ------------------------------------------------------------ Rule table & explanations

export const NAGARERU_RULES = [
  {
    id: 'nagareruArrowStraight',
    tier: 'Beginner',
    weight: 2,
    find: findNagareruArrowStraight,
    label: 'every route arrow must be passed straight through in its direction (drawing both straight edges and crossing out the perpendicular ones)',
  },
  {
    id: 'nagareruDeadWindCell',
    tier: 'Beginner',
    weight: 3,
    find: findNagareruDeadWindCell,
    label: 'an intersection hit by opposing winds (or wind plus blocked walls leaving no valid transition) cannot be entered by the loop',
  },
  {
    id: 'nagareruWindLocal',
    tier: 'Beginner',
    weight: 5,
    find: findNagareruWindLocal,
    label: 'wind on an intersection forbids going straight across the wind, forces a crosswind entry to turn downwind, and restricts turns at 2-wind corners',
  },
  {
    id: 'nagareruFlowStep',
    tier: 'Medium',
    weight: 10,
    find: findNagareruFlowStep,
    label: 'tracing a drawn strand whose direction is fixed by a route arrow or wind rules out exits that go against wind, hit an arrow backwards, or collide head-on with another oriented strand',
  },
  {
    id: 'nagareruWindFlow',
    tier: 'Medium',
    weight: 15,
    find: findNagareruWindFlow,
    label: 'multi-step wind and flow propagation across open intersections rules out an edge when neither travel direction has a valid wind-safe continuation',
  },
];

function formatWindList(P, cells, cellName) {
  if (!cells || !cells.length) return 'the wind';
  if (cells.length === 1) return `wind from ${cellName(P, cells[0])}`;
  return `winds from ${cells.map((c) => cellName(P, c)).join(' and ')}`;
}

export function explainNagareruStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, roles, nudgeRoles }) {
  if (!rule.startsWith('nagareru')) return null;
  const act = describeMarks(P, targets);

  if (rule === 'nagareruArrowStraight') {
    const cn = cellName(P, info.cell);
    const dirW = DIR_WORD[info.dir];
    roles.clue.push(info.cell);
    nudgeRoles.clue.push(info.cell);
    return {
      nudge: `Look at the route arrow at ${cn} — the loop must pass straight through it going ${dirW}.`,
      text: `The route arrow at ${cn} forces the loop straight through going ${dirW}: ${act}.`,
    };
  }

  if (rule === 'nagareruDeadWindCell') {
    const cn = cellName(P, info.cell);
    const wCells = info.windCells || [];
    const wList = formatWindList(P, wCells, cellName);
    roles.clue.push(...wCells);
    nudgeRoles.clue.push(...wCells);
    roles.focus.push(info.cell);
    nudgeRoles.focus.push(info.cell);
    const why = info.opposing
      ? `Opposing ${wList} meet at ${cn}, so no valid path can pass through it`
      : `The ${wList} leaves no valid path through ${cn}`;
    return {
      nudge: `Check whether the loop can legally pass through ${cn} under ${wList}.`,
      text: `${why}: ${act}.`,
    };
  }

  if (rule === 'nagareruWindLocal') {
    const cn = cellName(P, info.cell);
    const wCells = info.windCells || [];
    const wList = formatWindList(P, wCells, cellName);
    const dirW = info.windDir >= 0 ? DIR_WORD[info.windDir] : '';
    roles.clue.push(...wCells);
    nudgeRoles.clue.push(...wCells);
    roles.focus.push(info.cell);
    nudgeRoles.focus.push(info.cell);
    let why;
    if (info.subkind === 'noStraightAcross') {
      why = `The loop cannot go straight across ${wList} at ${cn}`;
    } else if (info.subkind === 'blockedDownwind') {
      why = `With the downwind exit at ${cn} blocked, ${wList} can only be entered from upwind`;
    } else if (info.subkind === 'blockedUpwind') {
      why = `With upwind blocked at ${cn}, entering ${wList} forces a turn ${dirW}`;
    } else if (info.subkind === 'twoWindTurn') {
      why = `Crossing ${wList} at ${cn} forces the loop to turn downwind`;
    } else if (info.subkind === 'twoWindElim') {
      why = `Two perpendicular ${wList} meet at ${cn}, eliminating the blocked corner`;
    } else {
      why = `The ${wList} constrains the turn through ${cn}`;
    }
    return {
      nudge: `Look at ${cn} under ${wList} — check which turns obey the wind.`,
      text: `${why}: ${act}.`,
    };
  }

  if (rule === 'nagareruFlowStep') {
    const cn = cellName(P, info.cell);
    const tn = info.targetCell >= 0 ? cellName(P, info.targetCell) : cn;
    const dirW = DIR_WORD[info.flowDir];
    const clueCells = info.clueCells || [];
    const focusCells = info.targetCell >= 0 && info.targetCell !== info.cell ? [info.cell, info.targetCell] : [info.cell];
    roles.clue.push(...clueCells);
    nudgeRoles.clue.push(...clueCells);
    roles.focus.push(...focusCells);
    nudgeRoles.focus.push(...focusCells);
    let why;
    if (info.reasonKind === 'headOn') {
      why = `Following the loop ${info.arriving ? `flowing ${dirW} into` : `leaving ${dirW} from`} ${cn} would collide head-on with the oriented strand at ${tn}`;
    } else if (info.reasonKind === 'atNeighbor') {
      const hasArr = info.targetCell >= 0 && P.nagareruArrowDir[info.targetCell] >= 0;
      const wTarget = info.targetCell >= 0 ? windSourcesAt(P, info.targetCell).map((k) => P.nagareru[k].cell) : [];
      const obstacle = hasArr
        ? `the route arrow at ${tn}`
        : (wTarget.length ? formatWindList(P, wTarget, cellName) : 'the wind');
      why = `Following the loop ${info.arriving ? `flowing ${dirW} through` : `leaving ${dirW} from`} ${cn} cannot legally ${info.arriving ? 'enter' : 'arrive from'} ${tn} against ${obstacle}`;
    } else {
      const wHere = windSourcesAt(P, info.cell).map((k) => P.nagareru[k].cell);
      const wTxt = wHere.length ? formatWindList(P, wHere, cellName) : 'the wind';
      why = `The loop ${info.arriving ? `entering ${cn} going ${dirW}` : `leaving ${cn} going ${dirW}`} must obey ${wTxt}`;
    }
    return {
      nudge: `Trace the loop's direction to ${cn} — check which exits obey the wind and flow.`,
      text: `${why}: ${act}.`,
    };
  }

  if (rule === 'nagareruWindFlow') {
    const cn = cellName(P, info.cell);
    const clueCells = info.clueCells || [];
    const focus = info.cellB >= 0 ? [info.cell, info.cellB] : [info.cell];
    const edgeStr = info.edge >= 0 ? edgeName(P, info.edge) : cn;
    roles.clue.push(...clueCells);
    nudgeRoles.clue.push(...clueCells);
    roles.focus.push(...focus);
    nudgeRoles.focus.push(...focus);
    if (info.mode === 'loopCell') {
      const why = info.hasOn
        ? `Tracing the wind flow through ${cn} leaves only one valid continuation`
        : `Tracing the wind flow through ${cn} rules out any valid continuation along the blocked exit`;
      return {
        nudge: `Trace the wind flow through ${cn} to see which exits have a valid continuation.`,
        text: `${why}: ${act}.`,
      };
    }
    return {
      nudge: `Trace the wind flow around ${edgeStr} — check whether either travel direction can continue.`,
      text: `Neither travel direction along ${edgeStr} has a valid wind-safe continuation: ${act}.`,
    };
  }

  return null;
}

export function describeNagareruChainStep(P, step, { cellName, joinList, edgeName }) {
  const { rule, info, sets } = step;
  if (!rule.startsWith('nagareru')) return null;
  const cn = info && info.cell >= 0 ? cellName(P, info.cell) : '';
  const ons = sets.filter((s) => s[0] === 'e' && s[2] === E_ON).map((s) => edgeName(P, s[1]));
  const offs = sets.filter((s) => s[0] === 'e' && s[2] === E_OFF).map((s) => edgeName(P, s[1]));
  if (rule === 'nagareruArrowStraight') {
    return `route arrow at ${cn} goes straight ${DIR_WORD[info.dir]}`;
  }
  if (rule === 'nagareruDeadWindCell') {
    return `wind leaves no valid path through ${cn}`;
  }
  if (rule === 'nagareruWindLocal') {
    if (ons.length) return `wind at ${cn} forces ${joinList(ons)}`;
    return `wind at ${cn} blocks ${joinList(offs)}`;
  }
  if (rule === 'nagareruFlowStep') {
    if (ons.length) return `flow at ${cn} forces ${joinList(ons)}`;
    return `flow at ${cn} rules out ${joinList(offs)}`;
  }
  if (rule === 'nagareruWindFlow') {
    if (ons.length) return `wind flow forces ${joinList(ons)}`;
    return `wind flow rules out ${joinList(offs)}`;
  }
  return null;
}

// ------------------------------------------------------------ SVG rendering (board, print, docs)

/** Crisp centered arrow SVG path rotated to direction d (0=U, 1=R, 2=D, 3=L), scaled by `scale`. */
function arrowPath(cx, cy, d, scale) {
  const deg = d * 90;
  // Base arrow pointing UP, centered at (0, 0) in unit box [-0.5, 0.5]
  const path = `M0 ${(-0.36 * scale).toFixed(2)}L${(0.30 * scale).toFixed(2)} ${(0.02 * scale).toFixed(2)}L${(0.11 * scale).toFixed(2)} ${(0.02 * scale).toFixed(2)}L${(0.11 * scale).toFixed(2)} ${(0.36 * scale).toFixed(2)}L${(-0.11 * scale).toFixed(2)} ${(0.36 * scale).toFixed(2)}L${(-0.11 * scale).toFixed(2)} ${(0.02 * scale).toFixed(2)}L${(-0.30 * scale).toFixed(2)} ${(0.02 * scale).toFixed(2)}Z`;
  const xform = deg ? ` transform="translate(${cx} ${cy}) rotate(${deg})"` : ` transform="translate(${cx} ${cy})"`;
  return `<path d="${path}"${xform}`;
}

export const nagareruVariant = {
  id: 'nagareru',
  name: 'Nagareru',
  field: 'nagareru',
  ruleFlag: 'nagareruOnly',
  closeInfoKey: 'nagareruIdx',
  active: (P) => Boolean(P && P.hasNagareru),
  requiredCells: (P) => (P && P.hasNagareru ? P.nagareruArrows.map((a) => a.cell) : []),
  vertexParity: (P) => (P && P.hasNagareru ? { straight: P.nagareruArrows.map((a) => a.cell), turn: [] } : null),
  stateKey: 'nagareruState',
  helpCardId: 'help-card-nagareru',
  helpClause: 'following every route arrow and obeying the wind from every black block',
  guideAnchor: '#variant-nagareru',
  hintClueLabel: 'the Nagareru clue',
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasNagareru
    && (rule.startsWith('nagareru') || (roles && roles.clue && roles.clue.some((i) => P.nagareruAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-nagareru',
    title: 'Nagareru',
    icon: '💨',
    summaryMd: 'The single closed loop flows in **one direction** around the board. **Blue route arrows** sit on open intersections and must be passed **straight through** in their direction (never turn on a blue arrow). **Black wind blocks** are impassable walls that blow wind straight out until hitting another block or the board edge (wind rays may be skipped entirely). On any dot hit by wind: **entering sideways** forces an immediate **turn downwind**; **entering with the wind** lets you go straight or turn 90° out; **never go against the wind**.',
    summaryHtml: 'The single closed loop flows in <b>one direction</b> around the board. <b>Blue route arrows</b> sit on open intersections and must be passed <b>straight through</b> in their direction (never turn on a blue arrow). <b>Black wind blocks</b> are impassable walls that blow wind straight out until hitting another block or the board edge (wind rays may be skipped entirely). On any dot hit by wind: <b>entering sideways</b> forces an immediate <b>turn downwind</b>; <b>entering with the wind</b> lets you go straight or turn 90° out; <b>never go against the wind</b>.',
  },
  compile: compileNagareru,
  serialize: serializeNagareru,
  parseToken: parseNagareruToken,
  symmetry: symmetryNagareru,
  rotateCW: rotateNagareruCW,
  isSatisfied: isNagareruSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedNagareruOnClose,
  clueStates: nagareruStates,
  autoX: autoXNagareru,
  autoXIterative: false,
  rules: NAGARERU_RULES,
  explain: explainNagareruStep,
  describeChainStep: describeNagareruChainStep,
  describeParityLink(P, reason, dst, col, { cellName }) {
    if (reason.kind === 'straightDiag' && P.hasNagareru && P.nagareruArrowDir[reason.cell] >= 0) {
      return `diagonal across the route arrow at ${cellName(P, reason.cell)} puts ${dst} on ${col}`;
    }
    return null;
  },
  describeCloseTarget(P, info, { cellName }) {
    const ng = info.nagareruIdx !== undefined && info.nagareruIdx >= 0 && P.nagareru ? P.nagareru[info.nagareruIdx] : null;
    if (!ng) return null;
    const kind = ng.t === 'A' ? 'route arrow' : 'wind block';
    return {
      label: `the ${kind} at ${cellName(P, ng.cell)}`,
      cells: [ng.cell],
    };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'nagareruBroken') return null;
    const cn = broke.cell >= 0 ? cellName(P, broke.cell) : '';
    const ng = broke.clueIdx >= 0 && P.nagareru ? P.nagareru[broke.clueIdx] : null;
    const clueCells = ng ? [ng.cell] : [];
    const text = ng && ng.t === 'A'
      ? `the route arrow at ${cellName(P, ng.cell)} cannot be traversed in its direction`
      : `the loop violates the wind at ${cn}`;
    return { text, cells: clueCells, area: [] };
  },
  preservesSymmetry(P, def, cellMap) {
    const { rows, cols } = P;
    for (let k = 0; k < P.nagareru.length; k++) {
      const ng = P.nagareru[k];
      const j = P.nagareruAtCell[cellMap[ng.cell]];
      if (j < 0) return false;
      const ng2 = P.nagareru[j];
      if (ng2.t !== ng.t) return false;
      const [r0, c0] = def.map(ng.r, ng.c, rows, cols);
      const [r1, c1] = def.map(ng.r + DR[ng.d], ng.c + DC[ng.d], rows, cols);
      const dr = r1 - r0, dc = c1 - c0;
      const nd = dr === -1 ? 0 : dc === 1 ? 1 : dr === 1 ? 2 : 3;
      if (DIR_STR[nd] !== ng2.dir) return false;
    }
    return true;
  },
  auditLabel: 'Nagareru clues',
  auditSeed: 91731,
  auditPreVoid(raw, seenV) {
    const cells = new Set();
    for (const ng of raw.nagareru || []) {
      if (!Number.isInteger(ng.r) || !Number.isInteger(ng.c) || ng.r < 0 || ng.c < 0 || ng.r >= raw.rows || ng.c >= raw.cols) {
        return { err: 'nagareru clue outside the board', cells };
      }
      if (ng.t !== 'A' && ng.t !== 'B') return { err: `bad nagareru type "${ng.t}"`, cells };
      if (!(ng.dir in DIR_IDX)) return { err: `bad nagareru dir "${ng.dir}"`, cells };
      if (ng.t === 'B') {
        const idx = ng.r * raw.cols + ng.c;
        if (cells.has(idx)) return { err: 'duplicate nagareru wind block on one cell', cells };
        if (seenV.has(idx)) return { err: 'nagareru wind block collides with plain void', cells };
        cells.add(idx);
      }
    }
    return { err: null, cells };
  },
  auditCompiled(P) {
    if (P.nagareruImpossible) return 'impossible nagareru route arrow';
    for (let k = 0; k < P.nagareru.length; k++) {
      const ng = P.nagareru[k];
      if (ng.t === 'B' && ng.rayCells.length === 0) return `zero-length nagareru wind ray at ${ng.r},${ng.c}`;
    }
    return null;
  },
  auditDropClues(raw, opts) {
    const windVoids = (raw.nagareru || []).filter((ng) => ng.t === 'B').map(({ r, c }) => ({ r, c }));
    opts.voids = [...(raw.voids || []), ...windVoids];
  },
  badKeyPrefix: 'ng',
  renderLayer: 'overlay',
  hasVertexClueAt: (P, i) => Boolean(P.hasNagareru && P.nagareruAtCell[i] >= 0),
  suppressFocusRing: (P, i) => Boolean(P.hasNagareru && P.nagareruWindAt[i] >= 0),
  printLegend: (P) => (P.hasNagareru
    ? 'Nagareru: follow route arrows straight in direction; black wind blocks blow wind in arrow direction (never go upwind; crosswind must turn downwind)'
    : null),
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const tileSz = S - 4, half = tileSz / 2;
    const badgeR = S * 0.30;
    for (let k = 0; k < P.nagareru.length; k++) {
      const ng = P.nagareru[k];
      const cx = vx(ng.c), cy = vy(ng.r);
      const isBad = states[k] === 'bad' && show.has(`ng${k}`);
      const isDone = !isBad && states[k] === 'done';
      const stCls = isBad ? ' bad' : isDone ? ' done' : '';
      if (ng.t === 'B') {
        if (isBad) {
          g += `<rect class="nagareru-bad-halo" x="${cx - half - 2}" y="${cy - half - 2}" width="${tileSz + 4}" height="${tileSz + 4}" rx="7"/>`;
        }
        g += `<rect class="nagareru-wind-tile${isBad ? ' bad' : ''}" x="${cx - half}" y="${cy - half}" width="${tileSz}" height="${tileSz}" rx="5"/>`;
        g += `${arrowPath(cx, cy, ng.d, S * 0.66)} class="nagareru-wind-arrow${stCls}"/>`;
      } else {
        g += `<circle class="nagareru-arrow-bg${stCls}" cx="${cx}" cy="${cy}" r="${badgeR}"/>`;
        g += `${arrowPath(cx, cy, ng.d, S * 0.44)} class="nagareru-arrow-glyph${stCls}"/>`;
      }
    }
    return g;
  },
  renderBoardHint(P, { S, ix, iy, roles }) {
    let g = '';
    const half = (S - 4) / 2 + 1.5;
    const sz = half * 2;
    const emitFrame = (list, cls) => {
      for (const i of list || []) {
        if (P.nagareruWindAt[i] < 0) continue;
        g += `<rect class="${cls}" x="${ix(i) - half}" y="${iy(i) - half}" width="${sz}" height="${sz}" rx="6.5"/>`;
      }
    };
    emitFrame(roles.clue, 'hint-castle-clue');
    emitFrame(roles.focus, 'hint-castle-focus');
    emitFrame(roles.problem, 'hint-castle-problem');
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const ng of P.nagareru) {
      if (ng.t === 'B') {
        g += `<rect x="${ng.c - 0.43}" y="${ng.r - 0.43}" width="0.86" height="0.86" rx="0.12" fill="${INK}" stroke="${INK}" stroke-width="0.06"/>`;
        g += `${arrowPath(ng.c, ng.r, ng.d, 0.66)} fill="#fff"/>`;
      } else {
        g += `<circle cx="${ng.c}" cy="${ng.r}" r="0.30" fill="#fff" stroke="${INK}" stroke-width="0.06"/>`;
        g += `${arrowPath(ng.c, ng.r, ng.d, 0.44)} fill="${INK}"/>`;
      }
    }
    return g;
  },
  renderDoc(P, { S, vx, vy, ix, iy, roles }) {
    let g = '';
    const tileSz = S - 4, half = tileSz / 2;
    const badgeR = S * 0.30;
    for (const ng of P.nagareru) {
      const cx = vx(ng.c), cy = vy(ng.r);
      if (ng.t === 'B') {
        g += `<rect x="${cx - half}" y="${cy - half}" width="${tileSz}" height="${tileSz}" rx="5" fill="#1f2429" stroke="#1f2429" stroke-width="2.2"/>`;
        g += `${arrowPath(cx, cy, ng.d, S * 0.66)} fill="#ffffff"/>`;
      } else {
        g += `<circle cx="${cx}" cy="${cy}" r="${badgeR}" fill="#ffffff" stroke="#0284c7" stroke-width="2.2"/>`;
        g += `${arrowPath(cx, cy, ng.d, S * 0.44)} fill="#0284c7"/>`;
      }
    }
    const fHalf = half + 1.5, fSz = fHalf * 2;
    const emitFrame = (list, strokeCol, dash = '') => {
      for (const i of list || []) {
        if (P.nagareruWindAt[i] < 0) continue;
        g += `<rect x="${ix(i) - fHalf}" y="${iy(i) - fHalf}" width="${fSz}" height="${fSz}" rx="6.5" fill="none" stroke="${strokeCol}" stroke-width="3.2"${dash}/>`;
      }
    };
    emitFrame(roles.clue, '#1976d2');
    emitFrame(roles.focus, '#8a6d00');
    emitFrame(roles.problem, '#d55e00', ' stroke-dasharray="5 3"');
    return g;
  },
};
