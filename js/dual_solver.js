// Worker-only dual-face solver helpers: parity edge linking, face-split detection, and super-node contraction (no DOM).
import { E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT } from './constants.js';
import { canonFaceOf, getDualEdges, createParityDSU } from './dual.js';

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

const afDsu = createParityDSU();

/**
 * Compute Auto-Shade face colors (`0` blank, `FACE_IN`, `FACE_OUT`) into `dst` (either `st.face`
 * in-place or a read-only copy) using zero-allocation `createParityDSU`.
 */
function computeAutoFaceInto(P, st, dst) {
  const fr = P.rows - 1, fc = P.cols - 1;
  if (fr <= 0 || fc <= 0) return false;
  const F = fr * fc, EXT = F, V = F + 1;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  const srcFace = st.face;
  const e = st.e;

  afDsu.reset(V);
  let conflict = false;

  // 0. Static anchors (Castle Wall W/B, Corral I/O, Inside/Outside)
  if (P.hasCastleWalls) {
    const castle = P.castle;
    for (let k = 0; k < castle.length; k++) {
      const cw = castle[k];
      if (cw.wall === 'G') continue;
      if (cw.isExterior || cw.face < 0) {
        if (cw.wall === 'W') { conflict = true; break; }
        continue;
      }
      const cf = faceExt && faceExt[cw.face] ? EXT : (faceRep ? faceRep[cw.face] : cw.face);
      if (!afDsu.link(EXT, cf, cw.wall === 'W' ? 1 : 0)) { conflict = true; break; }
    }
  }
  if (!conflict && P.hasCorral) {
    const corral = P.corral;
    for (let k = 0; k < corral.length; k++) {
      const kr = corral[k];
      if (kr.side === 'G') continue;
      const cf = faceExt && faceExt[kr.f] ? EXT : (faceRep ? faceRep[kr.f] : kr.f);
      if (!afDsu.link(EXT, cf, kr.side === 'O' ? 0 : 1)) { conflict = true; break; }
    }
  }
  if (!conflict && P.hasInout) {
    const inout = P.inout;
    for (let k = 0; k < inout.length; k++) {
      const io = inout[k];
      const cf = faceExt && faceExt[io.f] ? EXT : (faceRep ? faceRep[io.f] : io.f);
      if (!afDsu.link(EXT, cf, io.side === 'I' ? 1 : 0)) { conflict = true; break; }
    }
  }

  // 1. Existing known st.face colors
  if (!conflict && srcFace) {
    for (let f = 0; f < F; f++) {
      const fv = srcFace[f];
      if (fv !== FACE_IN && fv !== FACE_OUT) continue;
      if (faceExt && faceExt[f]) continue;
      const cf = faceRep ? faceRep[f] : f;
      if (!afDsu.link(EXT, cf, fv === FACE_IN ? 1 : 0)) { conflict = true; break; }
    }
  }

  // 2. Known E_ON / E_OFF edges
  if (!conflict) {
    const dual = getDualEdges(P);
    const { ex, fa, fb, n } = dual;
    for (let i = 0; i < n; i++) {
      const ev = e[ex[i]];
      if (ev !== E_ON && ev !== E_OFF) continue;
      if (!afDsu.link(fa[i], fb[i], ev === E_ON ? 1 : 0)) { conflict = true; break; }
    }
  }

  if (conflict) return true;

  if (dst !== srcFace) {
    if (srcFace) dst.set(srcFace.length > F ? srcFace.subarray(0, F) : srcFace);
    else dst.fill(0);
  }
  const find = afDsu.find;
  const diff = afDsu.diff;
  if (faceExt || faceRep) {
    for (let f = 0; f < F; f++) {
      if (dst[f] !== 0 || (faceExt && faceExt[f])) continue;
      const cf = faceRep ? faceRep[f] : f;
      if (find(cf) === EXT) dst[f] = diff[cf] === 1 ? FACE_IN : FACE_OUT;
    }
  } else {
    for (let f = 0; f < F; f++) {
      if (dst[f] !== 0) continue;
      if (find(f) === EXT) dst[f] = diff[f] === 1 ? FACE_IN : FACE_OUT;
    }
  }
  return false;
}

/**
 * Propagate free Auto-Shade face colors in-place into `st.face` (border + variant anchors +
 * existing `st.face` across known `E_ON` / `E_OFF` edges and interior void holes).
 */
export function syncAutoFace(P, st, opts = null) {
  if (!st.face) return { conflict: false };
  const sc = opts && opts.stepCache;
  if (sc && sc.autoFaceSynced) return { conflict: Boolean(sc.autoFaceConflict) };
  const conflict = computeAutoFaceInto(P, st, st.face);
  if (sc) {
    sc.autoFaceSynced = true;
    sc.autoFaceConflict = conflict;
    sc._autoFaceView = null;
  }
  return { conflict };
}

/**
 * Read-only Auto-Shade view for rule finders (`findFaceParityCore`, `findClueShade`, Switchback).
 * Never mutates `st.face`; reuses `st.face` in O(1) when already synced via `runFreeBookkeeping`.
 */
export function getAutoFaceView(P, st, opts = null) {
  const sc = opts && opts.stepCache;
  if (sc && sc.autoFaceSynced && st.face) {
    return { conflict: Boolean(sc.autoFaceConflict), face: sc.autoFaceConflict ? null : st.face };
  }
  if (sc && sc._autoFaceView) return sc._autoFaceView;
  const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
  if (F === 0) return { conflict: false, face: null };
  const dst = new Uint8Array(F);
  const conflict = computeAutoFaceInto(P, st, dst);
  const res = { conflict, face: conflict ? null : dst };
  if (sc) sc._autoFaceView = res;
  return res;
}
