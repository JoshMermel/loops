// Shared zero-GC dual-face Inside/Outside parity engine (DSU, canonical edge-face tables,
// closed-loop Jordan parity BFS, and live-state CSR parity 2-coloring).
// Pure logic, zero DOM, imports only js/constants.js.
import { E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT } from './constants.js';

/** Map dual face `f` (or `-1` for exterior) to its canonical parity node in `0..F` (`EXT = F`). */
export function canonFaceOf(P, f) {
  const F = (P.rows - 1) * (P.cols - 1);
  if (f < 0 || f >= F) return F;
  if (P.hasVoids && P.faceExterior && P.faceExterior[f]) return F;
  if (P.faceRep) return P.faceRep[f];
  return f;
}

/**
 * Lazily compute and cache canonical active-edge dual-face tables on compiled puzzle `P`:
 *   - `ex[k]` = edge index `x` (only active on-board edges where `edgeA[x] >= 0`)
 *   - `fa[k]`, `fb[k]` = canonical dual faces (`0..F-1` via `faceRep`, or `EXT = F`) on either side of `x`
 */
export function getDualEdges(P) {
  if (P._dualEdges) return P._dualEdges;
  const { rows, cols, numEdges, edgeA } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc, EXT = F;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  const canon = faceExt
    ? (f) => (f < 0 || f >= F ? EXT : (faceExt[f] ? EXT : faceRep[f]))
    : faceRep
      ? (f) => (f < 0 || f >= F ? EXT : faceRep[f])
      : (f) => (f < 0 || f >= F ? EXT : f);

  let count = 0;
  for (let x = 0; x < numEdges; x++) if (edgeA[x] >= 0) count++;
  const ex = new Int32Array(count);
  const fa = new Int32Array(count);
  const fb = new Int32Array(count);
  const edgeToIdx = new Int32Array(numEdges).fill(-1);
  let p = 0;
  for (let x = 0; x < numEdges; x++) {
    if (edgeA[x] < 0) continue;
    const cell = x >> 1;
    const r = (cell / cols) | 0, c = cell % cols;
    let a, b;
    if ((x & 1) === 0) {
      a = r > 0 && c < fc ? (r - 1) * fc + c : -1;
      b = r < fr && c < fc ? r * fc + c : -1;
    } else {
      a = r < fr && c > 0 ? r * fc + (c - 1) : -1;
      b = r < fr && c < fc ? r * fc + c : -1;
    }
    ex[p] = x;
    fa[p] = canon(a);
    fb[p] = canon(b);
    edgeToIdx[x] = p;
    p++;
  }
  const tables = { ex, fa, fb, edgeToIdx, n: count, F, EXT };
  P._dualEdges = tables;
  return tables;
}

/**
 * Create a reusable zero-GC signed union-find over dual faces `0..V-1` (`EXT = V - 1`).
 * `diff[u]` stores the XOR parity between `u` and its parent; root `EXT` is always preserved as component root.
 */
export function createParityDSU() {
  let par = new Int32Array(0);
  let diff = new Uint8Array(0);
  let rank = new Uint8Array(0);
  let extNode = 0;
  let size = 0;

  const ensure = (V) => {
    if (par.length < V) {
      par = new Int32Array(V);
      diff = new Uint8Array(V);
      rank = new Uint8Array(V);
    }
  };

  const reset = (V) => {
    ensure(V);
    size = V;
    extNode = V - 1;
    for (let i = 0; i < V; i++) {
      par[i] = i;
      diff[i] = 0;
      rank[i] = 0;
    }
  };

  const find = (u) => {
    let r = u, p = 0;
    while (par[r] !== r) { p ^= diff[r]; r = par[r]; }
    let cur = u, acc = p;
    while (par[cur] !== r) {
      const nxt = par[cur];
      const d = diff[cur];
      par[cur] = r;
      diff[cur] = acc;
      acc ^= d;
      cur = nxt;
    }
    return r;
  };

  /** Link `u` and `v` with required parity XOR `xor` (0 = same side, 1 = opposite). Returns false on conflict. */
  const link = (u, v, xor) => {
    if (u === v) return xor === 0;
    const ru = find(u), rv = find(v);
    const pu = diff[u], pv = diff[v];
    if (ru === rv) return (pu ^ pv) === xor;
    const need = pu ^ pv ^ xor;
    if (rv === extNode || (ru !== extNode && rank[ru] < rank[rv])) {
      par[ru] = rv;
      diff[ru] = need;
    } else {
      par[rv] = ru;
      diff[rv] = need;
      if (ru !== extNode && rank[ru] === rank[rv]) rank[ru]++;
    }
    return true;
  };

  /** Return relative parity (0 = same, 1 = opposite) if `u` and `v` are in the same component, else -1. */
  const relate = (u, v) => {
    if (u === v) return 0;
    const ru = find(u), rv = find(v);
    return ru === rv ? (diff[u] ^ diff[v]) : -1;
  };

  const snapshot = () => ({
    V: size,
    par: par.slice(0, size),
    diff: diff.slice(0, size),
    rank: rank.slice(0, size),
  });

  const restore = (snap) => {
    ensure(snap.V);
    size = snap.V;
    extNode = snap.V - 1;
    par.set(snap.par, 0);
    diff.set(snap.diff, 0);
    rank.set(snap.rank, 0);
  };

  return {
    reset,
    find,
    link,
    relate,
    snapshot,
    restore,
    get par() { return par; },
    get diff() { return diff; },
    get rank() { return rank; },
  };
}

// Shared scratch for closed-loop Jordan parity BFS
let clPar = new Int8Array(0);
let clQ = new Int32Array(0);

/**
 * Compute exact Inside(1) / Outside(0) parity for every dual face given a complete loop `edges`
 * (optionally treating `extraOnEdge` as E_ON and every other non-E_ON edge as OFF).
 * Returns scratch `Int8Array` (`parity[f] = 1` Inside, `0` Outside) or `null` if parity is inconsistent.
 */
export function computeClosedLoopParity(P, edges, extraOnEdge = -1) {
  const { rows, cols, edgeA } = P;
  const fr = rows - 1, fc = cols - 1;
  if (fr <= 0 || fc <= 0) return null;
  const F = fr * fc;
  if (clPar.length < F) {
    clPar = new Int8Array(F);
    clQ = new Int32Array(F);
  }
  clPar.fill(-1, 0, F);
  let qh = 0, qt = 0;
  const isWall = (x) => edgeA[x] >= 0 && (x === extraOnEdge || edges[x] === E_ON);
  const seed = (f, p) => {
    if (clPar[f] !== -1) return clPar[f] === p;
    clPar[f] = p;
    clQ[qt++] = f;
    return true;
  };

  for (let c = 0; c < fc; c++) {
    if (!seed(c, isWall(2 * c) ? 1 : 0)) return null;
    if (!seed((fr - 1) * fc + c, isWall(2 * ((rows - 1) * cols + c)) ? 1 : 0)) return null;
  }
  for (let r = 0; r < fr; r++) {
    if (!seed(r * fc, isWall(2 * (r * cols) + 1) ? 1 : 0)) return null;
    if (!seed(r * fc + fc - 1, isWall(2 * (r * cols + cols - 1) + 1) ? 1 : 0)) return null;
  }
  while (qh < qt) {
    const f = clQ[qh++];
    const r = (f / fc) | 0, c = f % fc;
    const fp = clPar[f];
    if (r > 0 && !seed(f - fc, fp ^ (isWall(2 * (r * cols + c)) ? 1 : 0))) return null;
    if (r + 1 < fr && !seed(f + fc, fp ^ (isWall(2 * ((r + 1) * cols + c)) ? 1 : 0))) return null;
    if (c > 0 && !seed(f - 1, fp ^ (isWall(2 * (r * cols + c) + 1) ? 1 : 0))) return null;
    if (c + 1 < fc && !seed(f + 1, fp ^ (isWall(2 * (r * cols + c + 1) + 1) ? 1 : 0))) return null;
  }
  return clPar;
}

/** True iff player `edgeMarks` (`1` = drawn segment) form >= 1 closed cycle (all active vertices deg 0 or 2). */
export function isClosedLoopMarks(P, edgeMarks) {
  const { N, ed, isVoid } = P;
  let onEdges = 0;
  for (let i = 0; i < N; i++) {
    if (isVoid && isVoid[i]) continue;
    const base = i * 4;
    let deg = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[base + d];
      if (x >= 0 && edgeMarks[x] === 1) deg++;
    }
    if (deg !== 0 && deg !== 2) return false;
    onEdges += deg;
  }
  return onEdges > 0;
}

// Shared scratch for live-state CSR parity 2-coloring
let lpHead = new Int32Array(0);
let lpNext = new Int32Array(0);
let lpTo = new Int32Array(0);
let lpXor = new Uint8Array(0);
let lpCompId = new Int32Array(0);
let lpCompCol = new Int8Array(0);
let lpWant = new Uint8Array(0);
let lpCompBad = new Uint8Array(0);
let lpQ = new Int32Array(0);

function ensureLiveParityScratch(V, maxDir) {
  if (lpHead.length < V) {
    lpHead = new Int32Array(V);
    lpCompId = new Int32Array(V);
    lpCompCol = new Int8Array(V);
    lpWant = new Uint8Array(V);
    lpCompBad = new Uint8Array(V);
    lpQ = new Int32Array(V);
  }
  if (lpTo.length < maxDir) {
    lpNext = new Int32Array(maxDir);
    lpTo = new Int32Array(maxDir);
    lpXor = new Uint8Array(maxDir);
  }
}

/**
 * Zero-GC live-state dual-face parity 2-coloring over player edge marks (`1` = line, `2` = cross).
 * `anchors` is an optional array/callback `fillWant(want, EXT, canon)` setting bit 0 (wants Outside)
 * and/or bit 1 (wants Inside) on canonical dual faces. `want[EXT] |= 1` is always set.
 * Returns scratch views `{ compId, compCol, compBad, extCid, extColor, F, EXT }`.
 */
export function solveLiveParity(P, edgeMarks, fillWant = null) {
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  const V = F + 1;
  ensureLiveParityScratch(V, Math.max(2, n * 2));
  lpHead.fill(-1, 0, V);
  lpCompId.fill(-1, 0, V);
  lpCompCol.fill(-1, 0, V);
  lpWant.fill(0, 0, V);

  let ptr = 0;
  for (let i = 0; i < n; i++) {
    const ev = edgeMarks[ex[i]];
    if (ev !== 1 && ev !== 2) continue;
    const a = fa[i], b = fb[i], x = ev === 1 ? 1 : 0;
    lpTo[ptr] = b; lpXor[ptr] = x; lpNext[ptr] = lpHead[a]; lpHead[a] = ptr++;
    lpTo[ptr] = a; lpXor[ptr] = x; lpNext[ptr] = lpHead[b]; lpHead[b] = ptr++;
  }

  lpWant[EXT] |= 1;
  if (fillWant) fillWant(lpWant, EXT);

  let nComp = 0;
  for (let s = 0; s < V; s++) {
    if (lpCompId[s] >= 0) continue;
    const cid = nComp++;
    lpCompId[s] = cid;
    lpCompCol[s] = 0;
    let bad = 0;
    let s0w0 = false, s0w1 = false, s1w0 = false, s1w1 = false;
    let qh = 0, qt = 0;
    lpQ[qt++] = s;
    while (qh < qt) {
      const u = lpQ[qh++];
      const cu = lpCompCol[u];
      const wu = lpWant[u];
      if (wu & 1) { if (cu === 0) s0w0 = true; else s1w0 = true; }
      if (wu & 2) { if (cu === 0) s0w1 = true; else s1w1 = true; }
      for (let ei = lpHead[u]; ei >= 0; ei = lpNext[ei]) {
        const v = lpTo[ei];
        const cv = cu ^ lpXor[ei];
        if (lpCompId[v] < 0) { lpCompId[v] = cid; lpCompCol[v] = cv; lpQ[qt++] = v; }
        else if (lpCompCol[v] !== cv) bad = 1;
      }
    }
    const okNormal = !s0w1 && !s1w0;
    const okFlipped = !s0w0 && !s1w1;
    if (!okNormal && !okFlipped) bad = 1;
    lpCompBad[cid] = bad;
  }

  const extCid = lpCompId[EXT];
  const extColor = lpCompCol[EXT];
  return {
    compId: lpCompId,
    compCol: lpCompCol,
    compBad: lpCompBad,
    extCid,
    extColor,
    F,
    EXT,
  };
}

/**
 * Given a `solveLiveParity` graph whose `EXT` component has an odd cycle, test which specific
 * anchored faces `(face, want)` have a simple (non-EXT-reentering) path from `EXT` forcing the
 * opposite parity — ignoring unrelated odd cycles elsewhere along the outer border.
 */
export function violatedExtAnchors(P, edgeMarks, candidates) {
  const violated = new Set();
  if (!candidates || !candidates.length) return violated;
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  const V = F + 1;
  const off = new Int32Array(V + 1);
  for (let i = 0; i < n; i++) {
    const ev = edgeMarks[ex[i]];
    if (ev !== 1 && ev !== 2) continue;
    off[fa[i] + 1]++;
    off[fb[i] + 1]++;
  }
  for (let i = 0; i < V; i++) off[i + 1] += off[i];
  const to = new Int32Array(off[V]);
  const xr = new Uint8Array(off[V]);
  const pos = off.slice(0, V);
  for (let i = 0; i < n; i++) {
    const ev = edgeMarks[ex[i]];
    if (ev !== 1 && ev !== 2) continue;
    const a = fa[i], b = fb[i], x = ev === 1 ? 1 : 0;
    to[pos[a]] = b; xr[pos[a]++] = x;
    to[pos[b]] = a; xr[pos[b]++] = x;
  }

  const mask = new Uint8Array(V);
  const qU = new Int32Array(V * 2);
  const qB = new Uint8Array(V * 2);
  for (let ci = 0; ci < candidates.length; ci++) {
    const { f: fk, want, id } = candidates[ci];
    if (fk < 0 || fk === EXT) continue;
    mask.fill(0);
    mask[EXT] = 1; // bit 0 = OUT (0), bit 1 = IN (1)
    let qh = 0, qt = 0;
    qU[qt] = EXT; qB[qt++] = 1;
    while (qh < qt) {
      const u = qU[qh], bit = qB[qh++];
      const s = off[u], end = off[u + 1];
      for (let j = s; j < end; j++) {
        const v = to[j];
        if (v === EXT || v === fk) continue;
        const nb = xr[j] ? (bit === 1 ? 2 : 1) : bit;
        if (mask[v] & nb) continue;
        mask[v] |= nb;
        qU[qt] = v; qB[qt++] = nb;
      }
    }
    const s = off[fk], end = off[fk + 1];
    for (let j = s; j < end; j++) {
      const u = to[j];
      const mu = mask[u];
      if (mu !== 1 && mu !== 2) continue;
      const parU = mu === 2 ? 1 : 0;
      if ((parU ^ xr[j]) !== want) { violated.add(id); break; }
    }
  }
  return violated;
}

/**
 * Return canonical dual faces belonging to minimal local parity odd-cycles in `edgeMarks`
 * (zero allocations and returns `null` when all parity components are consistent).
 * Prioritizes direct 2-edge conflicts (e.g. a corner square with both a line and an X on the border)
 * and otherwise extracts a shortest odd cycle (up to 6 faces) per conflicted component.
 */
export function parityConflictFaces(P, edgeMarks) {
  const { compId, compBad, F } = solveLiveParity(P, edgeMarks);
  const V = F + 1;
  let anyBad = false;
  for (let u = 0; u < V; u++) {
    if (compBad[compId[u]]) { anyBad = true; break; }
  }
  if (!anyBad) return null;

  const { ex, fa, fb, n } = getDualEdges(P);
  const out = new Set();
  const resolvedComp = new Set();

  // Pass 1: direct 2-edge opposite-parity conflicts between the same canonical pair (e.g. face vs EXT)
  const pairBits = new Map();
  for (let i = 0; i < n; i++) {
    const ev = edgeMarks[ex[i]];
    if (ev !== 1 && ev !== 2) continue;
    const a = fa[i], b = fb[i];
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = lo * V + hi;
    const bit = ev === 1 ? 2 : 1;
    const next = (pairBits.get(key) || 0) | bit;
    pairBits.set(key, next);
    if (next === 3) {
      if (lo < F) out.add(lo);
      if (hi < F) out.add(hi);
      resolvedComp.add(compId[lo]);
    }
  }

  // Pass 2: for any remaining conflicted component, extract a shortest odd cycle (<= 6 faces)
  const unresolvedComps = new Set();
  for (let u = 0; u < V; u++) {
    const cid = compId[u];
    if (compBad[cid] && !resolvedComp.has(cid)) unresolvedComps.add(cid);
  }
  if (!unresolvedComps.size) return out;

  const off = new Int32Array(V + 1);
  for (let i = 0; i < n; i++) {
    const ev = edgeMarks[ex[i]];
    if (ev !== 1 && ev !== 2) continue;
    if (!unresolvedComps.has(compId[fa[i]])) continue;
    off[fa[i] + 1]++;
    off[fb[i] + 1]++;
  }
  for (let i = 0; i < V; i++) off[i + 1] += off[i];
  const to = new Int32Array(off[V]);
  const xr = new Uint8Array(off[V]);
  const pos = off.slice(0, V);
  for (let i = 0; i < n; i++) {
    const ev = edgeMarks[ex[i]];
    if (ev !== 1 && ev !== 2) continue;
    const a = fa[i], b = fb[i];
    if (!unresolvedComps.has(compId[a])) continue;
    const x = ev === 1 ? 1 : 0;
    to[pos[a]] = b; xr[pos[a]++] = x;
    to[pos[b]] = a; xr[pos[b]++] = x;
  }

  const MAX_CYCLE_LEN = 6;
  const dist = new Int16Array(V * 2);
  const parent = new Int32Array(V * 2);
  const q = new Int32Array(V * 2);
  for (const cid of unresolvedComps) {
    let bestLen = MAX_CYCLE_LEN + 1;
    let bestNodes = null;
    for (let src = 0; src < V; src++) {
      if (compId[src] !== cid || off[src] === off[src + 1]) continue;
      dist.fill(-1);
      const startState = src * 2;
      dist[startState] = 0;
      parent[startState] = -1;
      let qh = 0, qt = 0;
      q[qt++] = startState;
      while (qh < qt) {
        const st = q[qh++];
        const d = dist[st];
        if (d + 1 >= bestLen) break;
        const u = st >> 1, p = st & 1;
        for (let j = off[u]; j < off[u + 1]; j++) {
          const v = to[j];
          const np = p ^ xr[j];
          const ns = v * 2 + np;
          if (v === src && np === 1) {
            bestLen = d + 1;
            const cyc = [];
            let cur = st;
            while (cur >= 0) {
              const node = cur >> 1;
              if (node < F) cyc.push(node);
              cur = parent[cur];
            }
            bestNodes = cyc;
            qh = qt;
            break;
          }
          if (dist[ns] < 0) {
            dist[ns] = d + 1;
            parent[ns] = st;
            q[qt++] = ns;
          }
        }
      }
    }
    if (bestNodes) for (const f of bestNodes) out.add(f);
  }
  return out;
}

/**
 * Helper for exact parity propagation: link all active known ON/OFF edges into `dsu`,
 * collecting unknown edge slots (into `unkBuf` if provided) or directly forcing deduced edges.
 * Returns `nUnk` (>= 0) on success, or `-1` on contradiction.
 */
export function linkKnownDualEdges(P, e, dsu, unkBuf) {
  const { ex, fa, fb, n } = getDualEdges(P);
  let nUnk = 0;
  for (let i = 0; i < n; i++) {
    const ev = e[ex[i]];
    if (ev === E_UNKNOWN) {
      if (unkBuf) unkBuf[nUnk++] = i;
      continue;
    }
    if (!dsu.link(fa[i], fb[i], ev === E_ON ? 1 : 0)) return -1;
  }
  return nUnk;
}

// ------------------------------------------------------------ Shared 1-hop / full face-split helper

const splitDsu = createParityDSU();

function checkRawFaceSplit(P, e, col, tempEdges = null) {
  const F = (P.rows - 1) * (P.cols - 1);
  const EXT = F;
  const V = F + 1;
  const dual = getDualEdges(P);
  ensureFsScratch(V, dual.n * 2);

  let inN = 0, outN = 0;
  for (let f = 0; f < F; f++) {
    if (col[f] === FACE_IN) fsIn[inN++] = f;
    else if (col[f] === FACE_OUT) fsOut[outN++] = f;
  }
  if (inN < 2 && outN < 1) return null;

  fsHead.fill(-1, 0, V);
  let ptr = 0;
  for (let i = 0; i < dual.n; i++) {
    const x = dual.ex[i];
    const ev = tempEdges && tempEdges.has(x) ? tempEdges.get(x) : e[x];
    if (ev === E_ON) continue;
    const u = dual.fa[i], v = dual.fb[i];
    fsTo[ptr] = v; fsNext[ptr] = fsHead[u]; fsHead[u] = ptr++;
    fsTo[ptr] = u; fsNext[ptr] = fsHead[v]; fsHead[v] = ptr++;
  }
  const bfs = (start, forbid) => {
    const stp = nextFsVisStamp();
    let qh = 0, qt = 0;
    fsVis[start] = stp;
    fsQ[qt++] = start;
    while (qh < qt) {
      const u = fsQ[qh++];
      for (let he = fsHead[u]; he !== -1; he = fsNext[he]) {
        const w = fsTo[he];
        if (fsVis[w] !== stp && col[w] !== forbid && col[w] !== -1) {
          fsVis[w] = stp;
          fsQ[qt++] = w;
        }
      }
    }
    return stp;
  };
  if (inN >= 2) {
    const stp = bfs(fsIn[0], FACE_OUT);
    const compA = [];
    const compB = [];
    for (let i = 0; i < inN; i++) {
      const u = fsIn[i];
      (fsVis[u] === stp ? compA : compB).push(u);
    }
    if (compB.length) return { reason: 'splitIn', compA, compB };
  }
  if (outN >= 1) {
    const stp = bfs(EXT, FACE_IN);
    const trapped = [];
    for (let i = 0; i < outN; i++) {
      const u = fsOut[i];
      if (fsVis[u] !== stp) trapped.push(u);
    }
    if (trapped.length) return { reason: 'trapOut', trapped };
  }
  return null;
}

/**
 * Cached EXT-anchored dual-face shading array (`0 = blank`, `1 = FACE_IN`, `2 = FACE_OUT`, `-1 = alias/exterior`)
 * plus baseline connectivity status (`baseBroken`). Shared by `checkFaceSplit` and Expert shading-escape rules.
 */
export function getAnchoredFaceState(P, st, stepCache = null) {
  if (stepCache && stepCache._anchoredFaceState !== undefined) return stepCache._anchoredFaceState;
  const fr = P.rows - 1, fc = P.cols - 1;
  const F = Math.max(0, fr * fc);
  if (F === 0) {
    if (stepCache) stepCache._anchoredFaceState = null;
    return null;
  }
  const EXT = F;
  const V = F + 1;
  splitDsu.reset(V);
  let ok = true;

  if (P.hasCastleWalls) {
    for (let k = 0; k < P.castle.length && ok; k++) {
      const cw = P.castle[k];
      if (cw.wall === 'G') continue;
      if (cw.isExterior || cw.face < 0) {
        if (cw.wall === 'W') ok = false;
        continue;
      }
      if (!splitDsu.link(EXT, canonFaceOf(P, cw.face), cw.wall === 'W' ? 1 : 0)) ok = false;
    }
  }
  if (ok && P.hasCorral) {
    for (let k = 0; k < P.corral.length && ok; k++) {
      const kr = P.corral[k];
      if (kr.side === 'G') continue;
      if (!splitDsu.link(EXT, canonFaceOf(P, kr.f), kr.side === 'O' ? 0 : 1)) ok = false;
    }
  }
  if (ok && P.hasInout) {
    for (let k = 0; k < P.inout.length && ok; k++) {
      const io = P.inout[k];
      if (!splitDsu.link(EXT, canonFaceOf(P, io.f), io.side === 'I' ? 1 : 0)) ok = false;
    }
  }
  if (ok && st.face) {
    for (let f = 0; f < F && ok; f++) {
      const v = st.face[f];
      if (v === FACE_IN || v === FACE_OUT) {
        if (!splitDsu.link(EXT, canonFaceOf(P, f), v === FACE_IN ? 1 : 0)) ok = false;
      }
    }
  }
  if (ok && linkKnownDualEdges(P, st.e, splitDsu, null) < 0) ok = false;
  if (!ok) {
    if (stepCache) stepCache._anchoredFaceState = null;
    return null;
  }

  const col = new Int8Array(V);
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  col[EXT] = FACE_OUT;
  const diff = splitDsu.diff;
  for (let f = 0; f < F; f++) {
    if ((faceExt && faceExt[f]) || (faceRep && faceRep[f] !== f)) {
      col[f] = -1;
      continue;
    }
    if (splitDsu.find(f) === EXT) col[f] = diff[f] === 1 ? FACE_IN : FACE_OUT;
  }
  const baseBroken = Boolean(checkRawFaceSplit(P, st.e, col, null));
  const res = { F, EXT, V, col, baseBroken };
  if (stepCache) stepCache._anchoredFaceState = res;
  return res;
}

/**
 * Void-hole-aware dual-face connectivity split check under hypothetical `tempEdges` (Map<edge, E_ON|E_OFF>)
 * and/or `tempFaces` (Map<face, FACE_IN|FACE_OUT>).
 *   - `flood: 'oneHop'` (default): propagates shading strictly 1 hop across `tempEdges`.
 *   - `flood: 'full'`: propagates shading to fixed point across all decided/temp edges.
 * Returns `{ reason: 'splitIn'|'trapOut', compA?, compB?, trapped?, newlyShaded }` or `null`.
 */
export function checkFaceSplit(P, st, { tempEdges = null, tempFaces = null, flood = 'oneHop', stepCache = null } = {}) {
  const base = getAnchoredFaceState(P, st, stepCache);
  if (!base || base.baseBroken) return null;

  const col = base.col.slice();
  const newlyShaded = [];
  const setCol = (u, c) => {
    if (col[u] === -1) return true;
    if (col[u] !== 0) return col[u] === c;
    col[u] = c;
    if (u < base.F) newlyShaded.push([u, c]);
    return true;
  };
  if (tempFaces) {
    for (const [f, c] of tempFaces) {
      const cf = canonFaceOf(P, f);
      if (!setCol(cf, c)) return null;
    }
  }

  const dual = getDualEdges(P);
  if (flood === 'oneHop' && tempEdges && tempEdges.size) {
    // Strictly 1-hop, order-independent: read colors from pre-loop snapshot (base.col + tempFaces only)
    const seedCol = tempFaces && tempFaces.size ? col.slice() : base.col;
    const edgeToIdx = dual.edgeToIdx;
    for (const [x, ev] of tempEdges) {
      if (ev !== E_ON && ev !== E_OFF) continue;
      const i = edgeToIdx[x];
      if (i < 0) continue;
      const u = dual.fa[i], v = dual.fb[i];
      const cu = seedCol[u];
      const cv = seedCol[v];
      if (cu > 0 && cv === 0) {
        const want = ev === E_ON ? (cu === FACE_IN ? FACE_OUT : FACE_IN) : cu;
        if (!setCol(v, want)) return null;
      } else if (cv > 0 && cu === 0) {
        const want = ev === E_ON ? (cv === FACE_IN ? FACE_OUT : FACE_IN) : cv;
        if (!setCol(u, want)) return null;
      } else if (cu > 0 && cv > 0) {
        const same = cu === cv;
        if ((ev === E_ON && same) || (ev === E_OFF && !same)) return null;
      }
    }
  } else if (flood === 'full') {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < dual.n; i++) {
        const x = dual.ex[i];
        const ev = tempEdges && tempEdges.has(x) ? tempEdges.get(x) : st.e[x];
        if (ev !== E_ON && ev !== E_OFF) continue;
        const u = dual.fa[i], v = dual.fb[i];
        const cu = col[u], cv = col[v];
        if (cu > 0 && cv === 0) {
          const want = ev === E_ON ? (cu === FACE_IN ? FACE_OUT : FACE_IN) : cu;
          if (!setCol(v, want)) return null;
          changed = true;
        } else if (cv > 0 && cu === 0) {
          const want = ev === E_ON ? (cv === FACE_IN ? FACE_OUT : FACE_IN) : cv;
          if (!setCol(u, want)) return null;
          changed = true;
        } else if (cu > 0 && cv > 0) {
          const same = cu === cv;
          if ((ev === E_ON && same) || (ev === E_OFF && !same)) return null;
        }
      }
    }
  }

  const split = checkRawFaceSplit(P, st.e, col, tempEdges);
  return split ? { ...split, newlyShaded } : null;
}

// Reusable zero-GC buffers for `hasFaceSplit` / `findFaceSplitDetail` (hot path in `areaContradiction`)
let fsCapV = 0;
let fsCapE2 = 0;
let fsCol = new Int8Array(0);
let fsHead = new Int32Array(0);
let fsVis = new Int32Array(0);
let fsVisCur = 0;
let fsQ = new Int32Array(0);
let fsIn = new Int32Array(0);
let fsOut = new Int32Array(0);
let fsTo = new Int32Array(0);
let fsNext = new Int32Array(0);
const fsState = { conflict: false, F: 0, EXT: 0, V: 0, inN: 0, outN: 0, dual: null };
const fsConflict = Object.freeze({ conflict: true });

function ensureFsScratch(V, E2) {
  if (V > fsCapV) {
    fsCapV = Math.max(V, fsCapV * 2, 64);
    fsCol = new Int8Array(fsCapV);
    fsHead = new Int32Array(fsCapV);
    fsVis = new Int32Array(fsCapV);
    fsVisCur = 0;
    fsQ = new Int32Array(fsCapV);
    fsIn = new Int32Array(fsCapV);
    fsOut = new Int32Array(fsCapV);
  }
  if (E2 > fsCapE2) {
    fsCapE2 = Math.max(E2, fsCapE2 * 2, 128);
    fsTo = new Int32Array(fsCapE2);
    fsNext = new Int32Array(fsCapE2);
  }
}

/**
 * Populate reusable `fsCol`, `fsIn[0..inN-1]`, `fsOut[0..outN-1]` from known edges/anchors/`faceArr`.
 * Returns `{ conflict: true }` on parity contradiction, `null` when F === 0, or `{ conflict: false, F, EXT, V, inN, outN }`.
 */
function populateFsState(P, st, faceArr) {
  const fr = P.rows - 1, fc = P.cols - 1;
  const F = Math.max(0, fr * fc);
  if (F === 0) return null;
  const EXT = F;
  const V = F + 1;
  splitDsu.reset(V);

  if (P.hasCastleWalls) {
    for (let k = 0; k < P.castle.length; k++) {
      const cw = P.castle[k];
      if (cw.wall === 'G') continue;
      if (cw.isExterior || cw.face < 0) {
        if (cw.wall === 'W') return fsConflict;
        continue;
      }
      if (!splitDsu.link(EXT, canonFaceOf(P, cw.face), cw.wall === 'W' ? 1 : 0)) return fsConflict;
    }
  }
  if (P.hasCorral) {
    for (let k = 0; k < P.corral.length; k++) {
      const kr = P.corral[k];
      if (kr.side === 'G') continue;
      if (!splitDsu.link(EXT, canonFaceOf(P, kr.f), kr.side === 'O' ? 0 : 1)) return fsConflict;
    }
  }
  if (P.hasInout) {
    for (let k = 0; k < P.inout.length; k++) {
      const io = P.inout[k];
      if (!splitDsu.link(EXT, canonFaceOf(P, io.f), io.side === 'I' ? 1 : 0)) return fsConflict;
    }
  }
  if (faceArr) {
    for (let f = 0; f < F; f++) {
      const v = faceArr[f];
      if (v === FACE_IN || v === FACE_OUT) {
        if (!splitDsu.link(EXT, canonFaceOf(P, f), v === FACE_IN ? 1 : 0)) return fsConflict;
      }
    }
  }
  if (linkKnownDualEdges(P, st.e, splitDsu, null) < 0) return fsConflict;

  const dual = getDualEdges(P);
  ensureFsScratch(V, dual.n * 2);
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  const diff = splitDsu.diff;
  fsCol[EXT] = FACE_OUT;
  let inN = 0, outN = 0;
  for (let f = 0; f < F; f++) {
    if ((faceExt && faceExt[f]) || (faceRep && faceRep[f] !== f)) {
      fsCol[f] = -1;
      continue;
    }
    if (splitDsu.find(f) === EXT) {
      const c = diff[f] === 1 ? FACE_IN : FACE_OUT;
      fsCol[f] = c;
      if (c === FACE_IN) fsIn[inN++] = f;
      else fsOut[outN++] = f;
    } else {
      fsCol[f] = 0;
    }
  }
  fsState.conflict = false;
  fsState.F = F;
  fsState.EXT = EXT;
  fsState.V = V;
  fsState.inN = inN;
  fsState.outN = outN;
  fsState.dual = dual;
  return fsState;
}

function buildFsAdj(e, V, dual) {
  fsHead.fill(-1, 0, V);
  let ptr = 0;
  for (let i = 0; i < dual.n; i++) {
    if (e[dual.ex[i]] === E_ON) continue;
    const u = dual.fa[i], v = dual.fb[i];
    fsTo[ptr] = v; fsNext[ptr] = fsHead[u]; fsHead[u] = ptr++;
    fsTo[ptr] = u; fsNext[ptr] = fsHead[v]; fsHead[v] = ptr++;
  }
}

function nextFsVisStamp() {
  if (fsVisCur >= 0x7ffffff0) { fsVis.fill(0); fsVisCur = 0; }
  return ++fsVisCur;
}

function fsBfs(start, forbid) {
  const stp = nextFsVisStamp();
  let qh = 0, qt = 0;
  fsVis[start] = stp;
  fsQ[qt++] = start;
  while (qh < qt) {
    const u = fsQ[qh++];
    for (let he = fsHead[u]; he !== -1; he = fsNext[he]) {
      const w = fsTo[he];
      if (fsVis[w] !== stp && fsCol[w] !== forbid && fsCol[w] !== -1) {
        fsVis[w] = stp;
        fsQ[qt++] = w;
      }
    }
  }
  return stp;
}

/**
 * Fast zero-allocation dual-face shading contradiction check for `areaContradiction()`:
 * returns true if Inside/Outside shading has a direct parity conflict, splits Inside into
 * disconnected regions, or traps Outside away from the board border.
 */
export function hasFaceSplit(P, st, faceArr = st.face) {
  const s = populateFsState(P, st, faceArr);
  if (!s) return false;
  if (s.conflict) return true;
  if (s.inN < 2 && s.outN < 1) return false;
  buildFsAdj(st.e, s.V, s.dual);
  if (s.inN >= 2) {
    const stp = fsBfs(fsIn[0], FACE_OUT);
    for (let i = 1; i < s.inN; i++) if (fsVis[fsIn[i]] !== stp) return true;
  }
  if (s.outN >= 1) {
    const stp = fsBfs(s.EXT, FACE_IN);
    for (let i = 0; i < s.outN; i++) if (fsVis[fsOut[i]] !== stp) return true;
  }
  return false;
}

/** Detailed dual-face shading split descriptor for `areaContradictionDetail()` / `imagineChain` hints. */
export function findFaceSplitDetail(P, st, faceArr = st.face) {
  const s = populateFsState(P, st, faceArr);
  if (!s) return null;
  if (s.conflict) return { reason: 'parityConflict' };
  if (s.inN < 2 && s.outN < 1) return null;
  buildFsAdj(st.e, s.V, s.dual);
  if (s.inN >= 2) {
    const stp = fsBfs(fsIn[0], FACE_OUT);
    const compA = [];
    const compB = [];
    for (let i = 0; i < s.inN; i++) {
      const u = fsIn[i];
      (fsVis[u] === stp ? compA : compB).push(u);
    }
    if (compB.length) return { reason: 'splitIn', compA, compB };
  }
  if (s.outN >= 1) {
    const stp = fsBfs(s.EXT, FACE_IN);
    const trapped = [];
    for (let i = 0; i < s.outN; i++) {
      const u = fsOut[i];
      if (fsVis[u] !== stp) trapped.push(u);
    }
    if (trapped.length) return { reason: 'trapOut', trapped };
  }
  return null;
}

// Reusable scratch buffers for `buildOffBlankSuperNodes` (non-reentrant dual bottleneck contraction)
let snCap = 0;
let snRep = new Int32Array(0);
let snSize = new Int32Array(0);

/**
 * Contract blank faces glued together by `E_OFF` (`✕`) edges into single super-nodes.
 * Any two blank faces (`col[u] === blankVal && col[v] === blankVal`) joined by an `E_OFF` edge
 * must share one Inside/Outside shade, so removing the entire component together tests a single
 * shading choice in articulation/bottleneck finders (`shadeConnect`, `corralReachCut`, `slither3Bounded`).
 * Returns reusable views `{ rep, size, anyMerged }` (not reentrant across nested calls).
 */
export function buildOffBlankSuperNodes(V, F, dual, e, col, blankVal, canMerge = null) {
  if (snCap < V) {
    snCap = Math.max(V, snCap * 2, 64);
    snRep = new Int32Array(snCap);
    snSize = new Int32Array(snCap);
  }
  const rep = snRep;
  const size = snSize;
  for (let u = 0; u < V; u++) { rep[u] = u; size[u] = 0; }

  const find = (u) => {
    let r = u;
    while (rep[r] !== r) r = rep[r];
    let cur = u;
    while (rep[cur] !== r) { const nxt = rep[cur]; rep[cur] = r; cur = nxt; }
    return r;
  };

  let anyMerged = false;
  const ex = dual.ex, fa = dual.fa, fb = dual.fb, n = dual.n;
  for (let i = 0; i < n; i++) {
    if (e[ex[i]] !== E_OFF) continue;
    const u = fa[i], v = fb[i];
    if (u >= F || v >= F || col[u] !== blankVal || col[v] !== blankVal) continue;
    if (canMerge && (!canMerge(u) || !canMerge(v))) continue;
    const ru = find(u), rv = find(v);
    if (ru !== rv) {
      if (ru < rv) rep[rv] = ru;
      else rep[ru] = rv;
      anyMerged = true;
    }
  }
  if (anyMerged) {
    for (let f = 0; f < F; f++) {
      if (col[f] === blankVal) size[find(f)]++;
    }
  } else {
    for (let f = 0; f < F; f++) {
      if (col[f] === blankVal) size[f] = 1;
    }
  }
  return { rep, size, anyMerged };
}
