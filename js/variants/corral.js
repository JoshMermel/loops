// Corral (also known as Bag / Cave) constraint module (pure logic, no DOM).
//
// Rules (Nikoli Bag / Corral):
//   - Every numbered square (dual face `(r, c)` in the `(rows-1) x (cols-1)` square grid) must lie
//     strictly INSIDE the single closed loop.
//   - Each number `n` counts the total number of Inside squares orthogonally visible from that square
//     in all 4 directions (Up, Right, Down, Left), including the numbered square itself, stopping in
//     each direction at the first loop fence (or the outer board boundary).
//
// CSV tokens: `r:c:K<n>` (0-based face row/col, integer `n >= 1`, e.g. `2:3:K5`).
// Works standalone or composed with Masyu, Slitherlink, Mid-loop, Castle Wall, Hamilton cycle,
// givens, and Swiss cheese voids.

import { E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT, DR, DC } from '../constants.js';
import { canonFaceOf, getDualEdges, isClosedLoopMarks, solveLiveParity, violatedExtAnchors, createParityDSU } from '../dual.js';

// Reusable scratch buffers for zero-allocation BFS, parity union-find, ray stats, and live states
let scratchOut = new Uint8Array(0);
let scratchBfsQ = new Int32Array(0);
const krDsu = createParityDSU();
let scratchUnk = new Int32Array(0);

// Two zero-allocation rayStats banks (bank 0 for primary, bank 1 for parity comparison)
export const RS0 = { minV: new Int16Array(4), maxV: new Int16Array(4), jump: new Int16Array(4), totalMin: 0, totalMax: 0 };
export const RS1 = { minV: new Int16Array(4), maxV: new Int16Array(4), jump: new Int16Array(4), totalMin: 0, totalMax: 0 };

// Flat scratch arrays for line scanners (scanSameLineCorral / scanSeparateCorral) and propagateCorralParity
let lineCap = 0;
let slMin = new Int16Array(0);
let slMax = new Int16Array(0);
let slJump = new Int16Array(0);
let slTotMin = new Int16Array(0);
let slTotMax = new Int16Array(0);

// Scratch arrays for zero-allocation outMask & per-clue rayStats cache in propagateCorralParity
let scratchOutMask = new Uint8Array(0);
let propClueCap = 0;
let propMin = new Int16Array(0);
let propMax = new Int16Array(0);
let propJump = new Int16Array(0);
let propTotMin = new Int16Array(0);
let propTotMax = new Int16Array(0);
let propDirtyCorral = new Uint8Array(0);
let propDirtyList = new Int32Array(0);
let activeCorralBaseSnap = null;

/**
 * Capture a precomputed parity + rayStats snapshot for an exact-propagated base state `stBase`.
 * Used by `bestImagine` so every `stBase + [x=val]` trial links only newly changed edges and
 * recomputes rayStats only for dirty clues (100% mathematically identical to full `propagateCorralParity`).
 */
export function captureCorralParityBase(P, stBase) {
  if (!P.hasCorral) return null;
  const e = stBase.e;
  const bp = buildBasicParity(P, e, true, true, stBase.face);
  if (bp.conflict) return null;
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, V = F + 1;
  const K = P.corral.length;
  ensurePropClueScratch(K);
  for (let ci = 0; ci < K; ci++) {
    fillStatsSlot(P.corral[ci], e, bp.outMask, propMin, propMax, propJump, propTotMin, propTotMax, ci);
  }
  return {
    P,
    V,
    F,
    K,
    dsu: krDsu.snapshot(),
    outMask: bp.outMask.slice(0, F),
    unk: scratchUnk.slice(0, bp.nUnk),
    propMin: propMin.slice(0, K * 4),
    propMax: propMax.slice(0, K * 4),
    propJump: propJump.slice(0, K * 4),
    propTotMin: propTotMin.slice(0, K),
    propTotMax: propTotMax.slice(0, K),
  };
}

export function setCorralParityBase(snap) {
  activeCorralBaseSnap = snap;
}

function ensureFaceScratch(F) {
  if (scratchOut.length < F) scratchOut = new Uint8Array(F);
  if (scratchBfsQ.length < F) scratchBfsQ = new Int32Array(F);
}

function ensureParScratch(V, nEdges = 0) {
  if (scratchOutMask.length < V) scratchOutMask = new Uint8Array(V);
  if (nEdges > 0 && scratchUnk.length < nEdges) scratchUnk = new Int32Array(nEdges);
}

function ensurePropClueScratch(K) {
  if (propClueCap >= K) return;
  propClueCap = Math.max(32, K);
  propMin = new Int16Array(propClueCap * 4);
  propMax = new Int16Array(propClueCap * 4);
  propJump = new Int16Array(propClueCap * 4);
  propTotMin = new Int16Array(propClueCap);
  propTotMax = new Int16Array(propClueCap);
}

function ensureLineScratch(len) {
  if (lineCap >= len) return;
  lineCap = Math.max(16, len);
  slMin = new Int16Array(lineCap * 4);
  slMax = new Int16Array(lineCap * 4);
  slJump = new Int16Array(lineCap * 4);
  slTotMin = new Int16Array(lineCap);
  slTotMax = new Int16Array(lineCap);
}

/**
 * Compile Corral face clues onto puzzle `P`.
 * Expects `P.rows`, `P.cols`, `P.edgeA`, `P.faceEdges`, `P.faceExterior`, `P.faceHoleId`,
 * `P.slitherAt`, and `P.castle` (if any) to already be computed.
 */
export function compileCorral(P, raw) {
  const { rows, cols, numEdges, edgeA, faceEdges } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const rawCorral = Array.isArray(raw.corral) ? raw.corral : [];
  const corral = [];
  let corralAt = null, corralNum = null;
  let _ekOff = null, _ekData = null, _ekDir = null, _ekPos = null;
  let _fkOff = null, _fkData = null;
  let _krBorderMask = null;
  let _corralByRow = null, _corralByCol = null;
  let _krMultiRow = null, _krMultiCol = null;
  let _krEdgeX = null, _krEdgeFA = null, _krEdgeFB = null;
  let _krAnchorF = null, _krAnchorWant = null;
  let corralImpossible = false;

  if (rawCorral.length > 0) {
    corralAt = new Int16Array(F).fill(-1);
    corralNum = new Int16Array(F).fill(-1);
    const byRow = Array.from({ length: fr }, () => []);
    const byCol = Array.from({ length: fc }, () => []);
    const faceExt = P.faceExterior || null;
    const faceHole = P.faceHoleId || null;

    for (let k = 0; k < rawCorral.length; k++) {
      const kr = rawCorral[k];
      const { r, c, n } = kr;
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= fr || c >= fc) {
        throw new Error(`corral clue out of bounds at ${r},${c}`);
      }
      if (!Number.isInteger(n) || n < 1) {
        throw new Error(`bad corral clue value "${n}" at ${r},${c}`);
      }
      const f = r * fc + c;
      if (faceExt && faceExt[f]) throw new Error(`corral clue on exterior void at ${r},${c}`);
      if (faceHole && faceHole[f] >= 0) throw new Error(`corral clue on void hole at ${r},${c}`);
      if (corralAt[f] >= 0) throw new Error(`duplicate corral clue at ${r},${c}`);
      if (P.slitherAt && P.slitherAt[f] >= 0) throw new Error(`corral clue overlaps Slitherlink clue at ${r},${c}`);

      const rays = [];
      const rayFaces = [];
      let maxPossible = 1;
      for (let d = 0; d < 4; d++) {
        const re = [];
        const rf = [];
        let pr = r, pc = c;
        for (;;) {
          const nr = pr + DR[d], nc = pc + DC[d];
          if (nr < 0 || nr >= fr || nc < 0 || nc >= fc) break;
          const nf = nr * fc + nc;
          if (faceExt && faceExt[nf]) break;
          const x = faceEdges[(pr * fc + pc) * 4 + d];
          re.push(x);
          rf.push(nf);
          pr = nr; pc = nc;
        }
        rays.push(Int32Array.from(re));
        rayFaces.push(Int32Array.from(rf));
        maxPossible += re.length;
      }

      if (n > maxPossible) corralImpossible = true;
      const side = kr.side === 'O' || kr.side === 'G' ? kr.side : 'I';
      corralAt[f] = corral.length;
      corralNum[f] = n;
      byRow[r].push(corral.length);
      byCol[c].push(corral.length);
      corral.push({ r, c, n, side, f, rays, rayFaces, maxPossible });
    }

    const multiRow = [], multiCol = [];
    for (let r = 0; r < fr; r++) {
      byRow[r].sort((a, b) => corral[a].c - corral[b].c);
      if (byRow[r].length >= 2) multiRow.push(Int16Array.from(byRow[r]));
    }
    for (let c = 0; c < fc; c++) {
      byCol[c].sort((a, b) => corral[a].r - corral[b].r);
      if (byCol[c].length >= 2) multiCol.push(Int16Array.from(byCol[c]));
    }
    _corralByRow = byRow;
    _corralByCol = byCol;
    _krMultiRow = multiRow;
    _krMultiCol = multiCol;

    // Build deduplicated CSR edge -> Corral clue wakeup table (plus ray direction/pos for active frontier check)
    _krBorderMask = new Uint8Array(numEdges);
    const edgeLists = Array.from({ length: numEdges }, () => []);
    const addWake = (x, ci, d, p) => {
      if (x < 0 || edgeA[x] < 0) return;
      const list = edgeLists[x];
      for (let i = 0; i < list.length; i += 3) {
        if (list[i] === ci) {
          if (p < list[i + 2]) { list[i + 1] = d; list[i + 2] = p; }
          return;
        }
      }
      list.push(ci, d, p);
    };
    for (let ci = 0; ci < corral.length; ci++) {
      const kr = corral[ci];
      const f4 = kr.f * 4;
      for (let d = 0; d < 4; d++) {
        const bx = faceEdges[f4 + d];
        if (bx >= 0 && edgeA[bx] >= 0) {
          _krBorderMask[bx] = 1;
          addWake(bx, ci, 4, 0);
        }
        const ray = kr.rays[d];
        for (let i = 0; i < ray.length; i++) addWake(ray[i], ci, d, i);
      }
    }
    _ekOff = new Int32Array(numEdges + 1);
    let total = 0;
    for (let x = 0; x < numEdges; x++) { _ekOff[x] = total; total += (edgeLists[x].length / 3) | 0; }
    _ekOff[numEdges] = total;
    _ekData = new Int32Array(total);
    _ekDir = new Uint8Array(total);
    _ekPos = new Uint8Array(total);
    for (let x = 0; x < numEdges; x++) {
      const list = edgeLists[x];
      let off = _ekOff[x];
      for (let i = 0; i < list.length; i += 3) {
        _ekData[off] = list[i];
        _ekDir[off] = list[i + 1];
        _ekPos[off] = list[i + 2];
        off++;
      }
    }

    // Build CSR face -> Corral clues whose rays pass through face f (for incremental outMask updates)
    const faceLists = Array.from({ length: F }, () => []);
    for (let ci = 0; ci < corral.length; ci++) {
      const kr = corral[ci];
      for (let d = 0; d < 4; d++) {
        const rf = kr.rayFaces[d];
        for (let i = 0; i < rf.length; i++) faceLists[rf[i]].push(ci);
      }
    }
    _fkOff = new Int32Array(F + 1);
    let fTotal = 0;
    for (let f = 0; f < F; f++) { _fkOff[f] = fTotal; fTotal += faceLists[f].length; }
    _fkOff[F] = fTotal;
    _fkData = new Int32Array(fTotal);
    for (let f = 0; f < F; f++) {
      const list = faceLists[f];
      let off = _fkOff[f];
      for (let i = 0; i < list.length; i++) _fkData[off++] = list[i];
    }

    // Reuse canonical active-edge dual-face pairs & precompute static Inside/Outside anchors
    const EXT = F;
    const faceRep = P.hasVoids ? P.faceRep : null;
    const canon = (f) => {
      if (f < 0 || f >= F) return EXT;
      if (faceExt) return faceExt[f] ? EXT : faceRep[f];
      return f;
    };
    const dual = getDualEdges(P);
    _krEdgeX = dual.ex;
    _krEdgeFA = dual.fa;
    _krEdgeFB = dual.fb;

    const afList = [], awList = [];
    for (let k = 0; k < corral.length; k++) {
      if (corral[k].side === 'G') continue;
      afList.push(canon(corral[k].f));
      awList.push(corral[k].side === 'O' ? 0 : 1);
    }
    if (P.hasCastleWalls) {
      for (let k = 0; k < P.castle.length; k++) {
        const cw = P.castle[k];
        if (cw.wall === 'G') continue;
        if (cw.isExterior || cw.face < 0) {
          if (cw.wall === 'W') corralImpossible = true;
          continue;
        }
        afList.push(canon(cw.face));
        awList.push(cw.wall === 'W' ? 1 : 0);
      }
    }
    if (Array.isArray(raw.inout)) {
      for (let k = 0; k < raw.inout.length; k++) {
        const io = raw.inout[k];
        if (!Number.isInteger(io.r) || !Number.isInteger(io.c) || io.r < 0 || io.c < 0 || io.r >= fr || io.c >= fc) continue;
        const iof = io.r * fc + io.c;
        if (faceExt && faceExt[iof]) continue;
        afList.push(canon(iof));
        awList.push(io.side === 'I' ? 1 : 0);
      }
    }
    _krAnchorF = Int32Array.from(afList);
    _krAnchorWant = Uint8Array.from(awList);
  }

  P.corral = corral;
  P.hasCorral = corral.length > 0;
  P.hasGrayCorral = corral.some((k) => k.side === 'G');
  P.hasOutCorral = corral.some((k) => k.side === 'O');
  for (let k = 0; k < corral.length; k++) {
    const kr = corral[k];
    const opp = new Int16Array(4);
    for (let d = 0; d < 4; d++) {
      const rf = kr.rayFaces[d];
      let lim = rf.length;
      if (kr.side !== 'G') {
        for (let i = 0; i < rf.length; i++) {
          const ci2 = corralAt[rf[i]];
          if (ci2 >= 0 && corral[ci2].side !== 'G' && corral[ci2].side !== kr.side) { lim = i; break; }
        }
      }
      opp[d] = lim;
    }
    kr.oppMaxLen = opp;
  }
  P.corralAt = corralAt;
  P.corralNum = corralNum;
  P.corralImpossible = corralImpossible;
  P._ekOff = _ekOff;
  P._ekData = _ekData;
  P._ekDir = _ekDir;
  P._ekPos = _ekPos;
  P._fkOff = _fkOff;
  P._fkData = _fkData;
  P._krBorderMask = _krBorderMask;
  P._corralByRow = _corralByRow;
  P._corralByCol = _corralByCol;
  P._krMultiRow = _krMultiRow;
  P._krMultiCol = _krMultiCol;
  P._krEdgeX = _krEdgeX;
  P._krEdgeFA = _krEdgeFA;
  P._krEdgeFB = _krEdgeFB;
  P._krAnchorF = _krAnchorF;
  P._krAnchorWant = _krAnchorWant;
}

/** Append CSV tokens `r:c:K[O|G]<n>` to `parts`. */
function serializeCorral(p, parts) {
  for (const kr of p.corral || []) {
    const pfx = kr.side === 'O' || kr.side === 'G' ? kr.side : '';
    parts.push(`${kr.r}:${kr.c}:K${pfx}${kr.n}`);
  }
}

/** Parse a `K[O|G]<n>` CSV clue token. Returns true if consumed. */
function parseCorralToken(r, c, tag, acc) {
  const m = /^K([OG]?)(\d+)$/.exec(tag);
  if (m) {
    const side = m[1] || 'I';
    acc.corral.push({ r, c, n: Number(m[2]), ...(side !== 'I' ? { side } : {}) });
    return true;
  }
  return false;
}

/** Canonical dihedral-transformed Corral string for `symmetryKey`. */
function symmetryCorral(p, swap, flipR, flipC) {
  const list = p.corral || [];
  if (!list.length) return '';
  const fR = (swap ? p.cols : p.rows) - 1;
  const fC = (swap ? p.rows : p.cols) - 1;
  return '|K:' + list.map((kr) => {
    let r = kr.r, c = kr.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = fR - 1 - r;
    if (flipC) c = fC - 1 - c;
    const pfx = kr.side === 'O' || kr.side === 'G' ? kr.side : '';
    return [r * fC + c, `${r}:${c}:${pfx}${kr.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Corral face clues 90° CW for a board of size R x C -> C x R. */
function rotateCorralCW(P) {
  const fR = P.rows - 1;
  return (P.corral || []).map((kr) => ({
    r: kr.c,
    c: fR - 1 - kr.r,
    n: kr.n,
    ...(kr.side && kr.side !== 'I' ? { side: kr.side } : {}),
  }));
}

/**
 * Mark all faces Outside a closed loop `edges` (plus optional extra ON edge `extraOnEdge`)
 * via BFS from the outer boundary across non-E_ON edges.
 * Returns scratch Uint8Array(F) where 1 = Outside, 0 = Inside.
 */
function computeOutsideScratch(P, edges, extraOnEdge = -1) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
  ensureFaceScratch(F);
  const out = scratchOut;
  const q = scratchBfsQ;
  for (let f = 0; f < F; f++) out[f] = 0;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  let head = 0, tail = 0;
  const isWall = (x) => x >= 0 && (x === extraOnEdge || edges[x] === E_ON);

  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      if (faceExt && faceExt[f]) { out[f] = 1; q[tail++] = f; continue; }
      const f4 = f * 4;
      if ((r === 0 && !isWall(fe[f4]))
        || (c === fc - 1 && !isWall(fe[f4 + 1]))
        || (r === fr - 1 && !isWall(fe[f4 + 2]))
        || (c === 0 && !isWall(fe[f4 + 3]))) {
        out[f] = 1;
        q[tail++] = f;
      }
    }
  }
  while (head < tail) {
    const f = q[head++];
    const r = (f / fc) | 0, c = f % fc;
    const f4 = f * 4;
    if (r > 0 && !out[f - fc] && !isWall(fe[f4])) { out[f - fc] = 1; q[tail++] = f - fc; }
    if (c < fc - 1 && !out[f + 1] && !isWall(fe[f4 + 1])) { out[f + 1] = 1; q[tail++] = f + 1; }
    if (r < fr - 1 && !out[f + fc] && !isWall(fe[f4 + 2])) { out[f + fc] = 1; q[tail++] = f + fc; }
    if (c > 0 && !out[f - 1] && !isWall(fe[f4 + 3])) { out[f - 1] = 1; q[tail++] = f - 1; }
  }
  return out;
}

/**
 * Return the index of the first unsatisfied Corral clue on a closed loop `edges`
 * (optionally treating `extraOnEdge` as E_ON), or -1 if every Corral clue is strictly Inside
 * and sees exact count `n`.
 */
export function firstUnsatisfiedCorral(P, edges, extraOnEdge = -1) {
  if (!P.hasCorral) return -1;
  const outside = computeOutsideScratch(P, edges, extraOnEdge);
  const corral = P.corral;
  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    if (kr.side === 'I' && outside[kr.f]) return ci;
    if (kr.side === 'O' && !outside[kr.f]) return ci;
    let vis = 1;
    for (let d = 0; d < 4; d++) {
      const ray = kr.rays[d];
      for (let i = 0; i < ray.length; i++) {
        const x = ray[i];
        if (x >= 0 && (x === extraOnEdge || edges[x] === E_ON)) break;
        vis++;
      }
    }
    if (vis !== kr.n) return ci;
  }
  return -1;
}

/** Exact solution check: every Corral square is strictly Inside and sees exactly `n` Inside squares. */
function isCorralSatisfied(P, edges) {
  return firstUnsatisfiedCorral(P, edges) < 0;
}

/** Check whether closing `closingEdge` (UNKNOWN -> ON) leaves any Corral clue unsatisfied. */
export function firstUnsatisfiedCorralOnClose(P, st, closingEdge) {
  if (!P.hasCorral) return -1;
  return firstUnsatisfiedCorral(P, st.e, closingEdge);
}

/** Fill per-direction ray metrics into `out` (`RS0` or `RS1`) with zero heap allocations. */
export function rayStatsInto(kr, e, outMask, out, forceOppCode = 0) {
  const minV = out.minV, maxV = out.maxV, jump = out.jump;
  const oppCode = forceOppCode || (!outMask ? 0 : (kr.side === 'O' ? 2 : kr.side === 'G' ? (outMask[kr.f] ? (outMask[kr.f] ^ 3) : 0) : 1));
  const oppMaxLen = kr.oppMaxLen;
  let totalMin = 1, totalMax = 1;
  for (let d = 0; d < 4; d++) {
    const ray = kr.rays[d];
    const len = oppMaxLen ? oppMaxLen[d] : ray.length;
    let mn = 0;
    while (mn < len && (ray[mn] < 0 || e[ray[mn]] === E_OFF)) mn++;
    let mx = mn;
    if (oppCode) {
      const rFaces = kr.rayFaces[d];
      while (mx < len) {
        const x = ray[mx];
        if ((x >= 0 && e[x] === E_ON) || outMask[rFaces[mx]] === oppCode) break;
        mx++;
      }
    } else {
      while (mx < len) {
        const x = ray[mx];
        if (x >= 0 && e[x] === E_ON) break;
        mx++;
      }
    }
    let jmp = 0;
    if (mn < len && ray[mn] >= 0 && e[ray[mn]] === E_UNKNOWN) {
      let after = 0;
      while (mn + 1 + after < len && (ray[mn + 1 + after] < 0 || e[ray[mn + 1 + after]] === E_OFF)) after++;
      jmp = 1 + after;
    }
    minV[d] = mn;
    maxV[d] = mx;
    jump[d] = jmp;
    totalMin += mn;
    totalMax += mx;
  }
  out.totalMin = totalMin;
  out.totalMax = totalMax;
  return out;
}

/** Fill flat scratch slot `slot` in `(dstMin, dstMax, dstJump, dstTotMin, dstTotMax)` with rayStats for `kr`. */
function fillStatsSlot(kr, e, outMask, dstMin, dstMax, dstJump, dstTotMin, dstTotMax, slot) {
  const rs = rayStatsInto(kr, e, outMask, RS0);
  const b = slot * 4;
  dstMin[b] = rs.minV[0]; dstMin[b + 1] = rs.minV[1]; dstMin[b + 2] = rs.minV[2]; dstMin[b + 3] = rs.minV[3];
  dstMax[b] = rs.maxV[0]; dstMax[b + 1] = rs.maxV[1]; dstMax[b + 2] = rs.maxV[2]; dstMax[b + 3] = rs.maxV[3];
  dstJump[b] = rs.jump[0]; dstJump[b + 1] = rs.jump[1]; dstJump[b + 2] = rs.jump[2]; dstJump[b + 3] = rs.jump[3];
  dstTotMin[slot] = rs.totalMin;
  dstTotMax[slot] = rs.totalMax;
  return rs;
}

/** Required state (E_ON, E_OFF, or 0 if unforced) for edge in direction `d` from `kr` to `(nr, nc)`. */
export function directEdgeNeed(kr, nr, nc, fr, fc, faceExt, corralAt, corral) {
  if (nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc])) {
    return kr.side === 'G' ? 0 : (kr.side === 'O' ? E_OFF : E_ON);
  }
  const ci2 = corralAt[nr * fc + nc];
  if (ci2 >= 0) {
    const kr2 = corral[ci2];
    if (kr.side === 'G' || kr2.side === 'G') return 0;
    return kr.side === kr2.side ? E_OFF : E_ON;
  }
  return 0;
}

/**
 * Exact local propagation for Corral clue `ci` inside `propagate()`.
 * Applies immediate border/adjacent-clue edge forcing plus 4-ray sightline reach & overshoot bounds.
 * Returns false on contradiction.
 */
export function propagateCorralClue(P, st, ci, setEdge) {
  const kr = P.corral[ci];
  const e = st.e;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  const corralAt = P.corralAt;
  const corral = P.corral;
  const f4 = kr.f * 4;

  // 1. Border / adjacent-clue edge forcing (depends on Inside/Outside/Gray side)
  for (let d = 0; d < 4; d++) {
    const x = fe[f4 + d];
    if (x < 0) continue;
    const need = directEdgeNeed(kr, kr.r + DR[d], kr.c + DC[d], fr, fc, faceExt, corralAt, corral);
    if (!need) continue;
    if (e[x] !== E_UNKNOWN && e[x] !== need) return false;
    if (e[x] === E_UNKNOWN && !setEdge(x, need)) return false;
  }

  // 2. 4-ray sightline bounds (reach lower bound & overshoot upper bound)
  const rs = rayStatsInto(kr, e, null, RS0);
  const totalMin = rs.totalMin, totalMax = rs.totalMax;
  if (totalMin > kr.n || totalMax < kr.n) return false;

  const minV = rs.minV, maxV = rs.maxV, jump = rs.jump;
  for (let d = 0; d < 4; d++) {
    const ray = kr.rays[d];
    const need = kr.n - (totalMax - maxV[d]);
    if (need > minV[d]) {
      for (let i = 0; i < need; i++) {
        const x = ray[i];
        if (x < 0) continue;
        if (e[x] === E_ON) return false;
        if (e[x] === E_UNKNOWN && !setEdge(x, E_OFF)) return false;
      }
    }
    if (jump[d] > 0 && totalMin + jump[d] > kr.n) {
      const x = ray[minV[d]];
      if (e[x] === E_OFF) return false;
      if (e[x] === E_UNKNOWN && !setEdge(x, E_ON)) return false;
    }
  }
  return true;
}

/**
 * Fast zero-allocation signed union-find over dual faces using precomputed `_krEdgeX/FA/FB` & `_krAnchorF/Want`.
 * When `buildOutMask` is true, fills `scratchOutMask[0..F-1]` with 1 for Outside, 2 for Inside, 0 otherwise.
 * Optional `stFace` (`FACE_IN=1`, `FACE_OUT=2`) also anchors explicitly shaded squares.
 */
export function buildBasicParity(P, e, captureUnk = false, buildOutMask = false, stFace = null) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F, V = F + 1;
  const ex = P._krEdgeX, fa = P._krEdgeFA, fb = P._krEdgeFB;
  const nEdges = ex.length;
  ensureParScratch(V, captureUnk ? nEdges : 0);
  krDsu.reset(V);
  const compress = krDsu.find;
  const diff = krDsu.diff;
  let conflict = false;

  // Static Inside/Outside anchors (Corral clues + Castle Wall W/B tiles)
  const af = P._krAnchorF, aw = P._krAnchorWant;
  for (let k = 0; k < af.length; k++) {
    if (!krDsu.link(EXT, af[k], aw[k])) { conflict = true; break; }
  }

  // Known explicit face shading (`st.face`: FACE_IN=1 -> xor 1, FACE_OUT=2 -> xor 0)
  if (!conflict && stFace) {
    const faceExt = P.hasVoids ? P.faceExterior : null;
    const faceRep = P.hasVoids ? P.faceRep : null;
    for (let f = 0; f < F; f++) {
      const fv = stFace[f];
      if (fv !== FACE_IN && fv !== FACE_OUT) continue;
      if (faceExt && faceExt[f]) continue;
      const cf = faceRep ? faceRep[f] : f;
      if (!krDsu.link(EXT, cf, fv === FACE_IN ? 1 : 0)) { conflict = true; break; }
    }
  }

  // Known ON/OFF active edges
  let nUnk = 0;
  const unk = scratchUnk;
  if (!conflict) {
    for (let i = 0; i < nEdges; i++) {
      const ev = e[ex[i]];
      if (ev === E_UNKNOWN) {
        if (captureUnk) unk[nUnk++] = i;
        continue;
      }
      if (!krDsu.link(fa[i], fb[i], ev === E_ON ? 1 : 0)) { conflict = true; break; }
    }
  }

  let outMask = null;
  if (buildOutMask && !conflict) {
    outMask = scratchOutMask;
    const faceExt = P.hasVoids ? P.faceExterior : null;
    const faceRep = P.hasVoids ? P.faceRep : null;
    if (faceExt) {
      for (let f = 0; f < F; f++) {
        if (faceExt[f]) { outMask[f] = 1; continue; }
        const cf = faceRep[f];
        outMask[f] = compress(cf) === EXT ? (diff[cf] === 0 ? 1 : 2) : 0;
      }
    } else {
      for (let f = 0; f < F; f++) {
        outMask[f] = compress(f) === EXT ? (diff[f] === 0 ? 1 : 2) : 0;
      }
    }
  }

  return { EXT, conflict, nUnk, compress, diff, outMask };
}

/**
 * Scan all E_OFF-linked aligned Corral clue runs along rows & columns (zero heap allocations on hot path).
 * Invokes `onAction(x, val, info)` for every deduced edge; returns false on contradiction.
 */
export function scanSameLineCorral(P, e, outMask, dirtyCorrals, onAction, precomp = false) {
  const corral = P.corral;
  const fe = P.faceEdges;
  const fc = P.cols - 1;
  const faceExt = P.faceExterior || null;
  const otherSrc = (s1, s2, self) => (s1 >= 0 && s1 !== self ? s1 : (s2 >= 0 && s2 !== self ? s2 : -1));

  const processAxis = (groups, isRow) => {
    const posDir = isRow ? 1 : 2;
    const negDir = isRow ? 3 : 0;
    const perpA = isRow ? 0 : 1;
    const perpB = isRow ? 2 : 3;
    const axisName = isRow ? 'row' : 'col';

    for (let gi = 0; gi < groups.length; gi++) {
      const line = groups[gi];
      const len = line.length;
      if (dirtyCorrals) {
        let anyDirty = false;
        for (let i = 0; i < len; i++) if (dirtyCorrals[line[i]]) { anyDirty = true; break; }
        if (!anyDirty) continue;
      }

      // Partition sorted clues into maximal E_OFF-connected runs
      let start = 0;
      while (start < len) {
        let end = start;
        while (end + 1 < len) {
          const a = corral[line[end]];
          const b = corral[line[end + 1]];
          if (a.side === 'G' || a.side !== b.side) break;
          const steps = isRow ? (b.c - a.c) : (b.r - a.r);
          let connected = true;
          let cr = a.r, cc = a.c;
          for (let s = 0; s < steps; s++) {
            const x = fe[(cr * fc + cc) * 4 + posDir];
            if (x >= 0 && e[x] !== E_OFF) { connected = false; break; }
            cr += DR[posDir]; cc += DC[posDir];
            if (faceExt && faceExt[cr * fc + cc]) { connected = false; break; }
          }
          if (!connected) break;
          end++;
        }

        if (end > start) {
          const runLen = end - start + 1;
          if (!precomp) {
            ensureLineScratch(runLen);
            for (let ri = 0; ri < runLen; ri++) {
              fillStatsSlot(corral[line[start + ri]], e, outMask, slMin, slMax, slJump, slTotMin, slTotMax, ri);
            }
          }
          const useMin = precomp ? propMin : slMin;
          const useMax = precomp ? propMax : slMax;
          const useJump = precomp ? propJump : slJump;

          const firstCi = line[start], lastCi = line[end];
          const first = corral[firstCi], last = corral[lastCi];
          const spanLen = (isRow ? (last.c - first.c) : (last.r - first.r)) + 1;
          const bFirst = (precomp ? firstCi : 0) * 4;
          const bLast = (precomp ? lastCi : (runLen - 1)) * 4;

          const firstMinNeg = useMin[bFirst + negDir], firstMaxNeg = useMax[bFirst + negDir], firstJumpNeg = useJump[bFirst + negDir];
          const lastMinPos = useMin[bLast + posDir], lastMaxPos = useMax[bLast + posDir], lastJumpPos = useJump[bLast + posDir];
          const axisMin = spanLen + firstMinNeg + lastMinPos;
          const axisMax = spanLen + firstMaxNeg + lastMaxPos;

          let sMin = axisMin, minSrc = -1, minSrc2 = -1;
          let sMax = axisMax, maxSrc = -1, maxSrc2 = -1;
          for (let ri = 0; ri < runLen; ri++) {
            const ci = line[start + ri];
            const kr = corral[ci];
            const b = (precomp ? ci : ri) * 4;
            const pMin = useMin[b + perpA] + useMin[b + perpB];
            const pMax = useMax[b + perpA] + useMax[b + perpB];
            const cMin = kr.n - pMax;
            const cMax = kr.n - pMin;
            if (cMin > sMin) { sMin = cMin; minSrc = ci; minSrc2 = -1; }
            else if (cMin === sMin && minSrc >= 0 && minSrc2 < 0) { minSrc2 = ci; }
            if (cMax < sMax) { sMax = cMax; maxSrc = ci; maxSrc2 = -1; }
            else if (cMax === sMax && maxSrc >= 0 && maxSrc2 < 0) { maxSrc2 = ci; }
          }
          if (sMin > sMax) return false;

          if (onAction) {
            const needNeg = sMin - (spanLen + lastMaxPos);
            const srcNegExt = otherSrc(minSrc, minSrc2, firstCi);
            if (needNeg > firstMinNeg && srcNegExt >= 0) {
              const ray = first.rays[negDir];
              for (let i = 0; i < needNeg; i++) {
                const x = ray[i];
                if (x >= 0 && e[x] === E_UNKNOWN) {
                  if (!onAction(x, E_OFF, { ci: firstCi, ci2: srcNegExt, dir: negDir, axis: axisName, mode: 'axisExtend' })) return false;
                }
              }
            }
            const srcNegCap = otherSrc(maxSrc, maxSrc2, firstCi);
            if (firstJumpNeg > 0 && axisMin + firstJumpNeg > sMax && srcNegCap >= 0) {
              const x = first.rays[negDir][firstMinNeg];
              if (x >= 0 && e[x] === E_UNKNOWN) {
                if (!onAction(x, E_ON, { ci: firstCi, ci2: srcNegCap, dir: negDir, axis: axisName, mode: 'axisCap' })) return false;
              }
            }
            const needPos = sMin - (spanLen + firstMaxNeg);
            const srcPosExt = otherSrc(minSrc, minSrc2, lastCi);
            if (needPos > lastMinPos && srcPosExt >= 0) {
              const ray = last.rays[posDir];
              for (let i = 0; i < needPos; i++) {
                const x = ray[i];
                if (x >= 0 && e[x] === E_UNKNOWN) {
                  if (!onAction(x, E_OFF, { ci: lastCi, ci2: srcPosExt, dir: posDir, axis: axisName, mode: 'axisExtend' })) return false;
                }
              }
            }
            const srcPosCap = otherSrc(maxSrc, maxSrc2, lastCi);
            if (lastJumpPos > 0 && axisMin + lastJumpPos > sMax && srcPosCap >= 0) {
              const x = last.rays[posDir][lastMinPos];
              if (x >= 0 && e[x] === E_UNKNOWN) {
                if (!onAction(x, E_ON, { ci: lastCi, ci2: srcPosCap, dir: posDir, axis: axisName, mode: 'axisCap' })) return false;
              }
            }

            for (let ri = 0; ri < runLen; ri++) {
              const ci = line[start + ri];
              const kr = corral[ci];
              const b = (precomp ? ci : ri) * 4;
              const pMin = useMin[b + perpA] + useMin[b + perpB];
              const srcPExt = otherSrc(maxSrc, maxSrc2, ci);
              const srcPCap = otherSrc(minSrc, minSrc2, ci);
              for (let pi = 0; pi < 2; pi++) {
                const d = pi === 0 ? perpA : perpB;
                const otherD = pi === 0 ? perpB : perpA;
                const ray = kr.rays[d];
                if (srcPExt >= 0) {
                  const needP = (kr.n - sMax) - useMax[b + otherD];
                  if (needP > useMin[b + d]) {
                    for (let i = 0; i < needP; i++) {
                      const x = ray[i];
                      if (x >= 0 && e[x] === E_UNKNOWN) {
                        if (!onAction(x, E_OFF, { ci, ci2: srcPExt, dir: d, axis: axisName, mode: 'perpExtend' })) return false;
                      }
                    }
                  }
                }
                const jmp = useJump[b + d];
                if (srcPCap >= 0 && jmp > 0 && sMin + pMin + jmp > kr.n) {
                  const x = ray[useMin[b + d]];
                  if (x >= 0 && e[x] === E_UNKNOWN) {
                    if (!onAction(x, E_ON, { ci, ci2: srcPCap, dir: d, axis: axisName, mode: 'perpCap' })) return false;
                  }
                }
              }
            }
          }
        }
        start = end + 1;
      }
    }
    return true;
  };

  if (!processAxis(P._krMultiRow, true)) return false;
  if (!processAxis(P._krMultiCol, false)) return false;
  return true;
}

/**
 * Scan collinear Corral clue pairs that CANNOT see each other (connecting them would exceed one of the two
 * numbers), capping each clue's reach toward the other and forcing extensions in its other directions
 * (or forcing the single separating fence E_ON when gap = 1).
 * When `precomp` is passed (from `propagateCorralParity`), reads directly from precomputed per-clue stats!
 * 100% sound in both `propagateCorralParity` and human `corralSeparate`. Returns false on contradiction.
 */
export function scanSeparateCorral(P, e, outMask, dirtyCorrals, onAction, precomp = false) {
  const corral = P.corral;

  const processAxis = (groups, isRow) => {
    const posDir = isRow ? 1 : 2;
    const negDir = isRow ? 3 : 0;
    const perpA = isRow ? 0 : 1;
    const perpB = isRow ? 2 : 3;
    const axisName = isRow ? 'row' : 'col';

    for (let gi = 0; gi < groups.length; gi++) {
      const line = groups[gi];
      const len = line.length;
      if (dirtyCorrals) {
        let anyDirty = false;
        for (let i = 0; i < len; i++) if (dirtyCorrals[line[i]]) { anyDirty = true; break; }
        if (!anyDirty) continue;
      }
      if (!precomp) {
        ensureLineScratch(len);
        for (let i = 0; i < len; i++) {
          fillStatsSlot(corral[line[i]], e, outMask, slMin, slMax, slJump, slTotMin, slTotMax, i);
        }
      }
      const useMin = precomp ? propMin : slMin;
      const useMax = precomp ? propMax : slMax;
      const useTotMax = precomp ? propTotMax : slTotMax;

      for (let i = 0; i < len; i++) {
        const ciA = line[i];
        const krA = corral[ciA];
        const slotA = precomp ? ciA : i;
        const bA = slotA * 4;
        const aMinPos = useMin[bA + posDir], aMaxPos = useMax[bA + posDir];
        const aMinNeg = useMin[bA + negDir], aMaxNeg = useMax[bA + negDir];
        const aPerp = useMin[bA + perpA] + useMin[bA + perpB];

        let bestPosCap = aMaxPos, posBlocker = -1, posConn = false;
        for (let j = i + 1; j < len; j++) {
          const ciB = line[j];
          const krB = corral[ciB];
          if ((krA.side === 'I' && krB.side === 'O') || (krA.side === 'O' && krB.side === 'I')) continue;
          const dist = isRow ? (krB.c - krA.c) : (krB.r - krA.r);
          if (dist > aMaxPos) break;
          const bB = (precomp ? ciB : j) * 4;
          const bMinNeg = useMin[bB + negDir], bMinPos = useMin[bB + posDir];
          const bPerp = useMin[bB + perpA] + useMin[bB + perpB];
          const minSpan = (dist + 1) + aMinNeg + bMinPos;
          if (minSpan + aPerp > krA.n || minSpan + bPerp > krB.n) {
            const sideA = krA.side !== 'G' ? krA.side : (outMask && outMask[krA.f] ? (outMask[krA.f] === 2 ? 'I' : 'O') : 'G');
            const sideB = krB.side !== 'G' ? krB.side : (outMask && outMask[krB.f] ? (outMask[krB.f] === 2 ? 'I' : 'O') : 'G');
            const sameSide = sideA !== 'G' && sideA === sideB;
            const cap = dist - (sameSide ? 2 : 1) - bMinNeg;
            if (cap < 0) return false;
            if (cap < bestPosCap) { bestPosCap = cap; posBlocker = ciB; posConn = false; }
          } else {
            // Even if A and B connect, B's count bounds their shared axis span:
            // vis_pos(A) + 1 + aMinNeg + bPerp <= krB.n  ==>  vis_pos(A) <= krB.n - bPerp - 1 - aMinNeg
            const capConn = krB.n - bPerp - 1 - aMinNeg;
            if (capConn < bestPosCap) { bestPosCap = capConn; posBlocker = ciB; posConn = true; }
          }
        }

        let bestNegCap = aMaxNeg, negBlocker = -1, negConn = false;
        for (let j = i - 1; j >= 0; j--) {
          const ciB = line[j];
          const krB = corral[ciB];
          if ((krA.side === 'I' && krB.side === 'O') || (krA.side === 'O' && krB.side === 'I')) continue;
          const dist = isRow ? (krA.c - krB.c) : (krA.r - krB.r);
          if (dist > aMaxNeg) break;
          const bB = (precomp ? ciB : j) * 4;
          const bMinNeg = useMin[bB + negDir], bMinPos = useMin[bB + posDir];
          const bPerp = useMin[bB + perpA] + useMin[bB + perpB];
          const minSpan = (dist + 1) + bMinNeg + aMinPos;
          if (minSpan + aPerp > krA.n || minSpan + bPerp > krB.n) {
            const sideA = krA.side !== 'G' ? krA.side : (outMask && outMask[krA.f] ? (outMask[krA.f] === 2 ? 'I' : 'O') : 'G');
            const sideB = krB.side !== 'G' ? krB.side : (outMask && outMask[krB.f] ? (outMask[krB.f] === 2 ? 'I' : 'O') : 'G');
            const sameSide = sideA !== 'G' && sideA === sideB;
            const cap = dist - (sameSide ? 2 : 1) - bMinPos;
            if (cap < 0) return false;
            if (cap < bestNegCap) { bestNegCap = cap; negBlocker = ciB; negConn = false; }
          } else {
            const capConn = krB.n - bPerp - 1 - aMinPos;
            if (capConn < bestNegCap) { bestNegCap = capConn; negBlocker = ciB; negConn = true; }
          }
        }

        if (bestPosCap === aMaxPos && bestNegCap === aMaxNeg) continue;

        const tightTotalMax = useTotMax[slotA] - (aMaxPos - bestPosCap) - (aMaxNeg - bestNegCap);
        if (tightTotalMax < krA.n) return false;

        if (!onAction) continue;

        if (posBlocker >= 0 && bestPosCap === aMinPos) {
          const x = krA.rays[posDir][bestPosCap];
          if (x >= 0 && e[x] === E_UNKNOWN) {
            if (!onAction(x, E_ON, { ci: ciA, ci2: posBlocker, dir: posDir, blockDir: posDir, axis: axisName, mode: 'cap', connCap: posConn })) return false;
          }
        }
        if (negBlocker >= 0 && bestNegCap === aMinNeg) {
          const x = krA.rays[negDir][bestNegCap];
          if (x >= 0 && e[x] === E_UNKNOWN) {
            if (!onAction(x, E_ON, { ci: ciA, ci2: negBlocker, dir: negDir, blockDir: negDir, axis: axisName, mode: 'cap', connCap: negConn })) return false;
          }
        }

        for (let d = 0; d < 4; d++) {
          const mMax = d === posDir ? bestPosCap : d === negDir ? bestNegCap : useMax[bA + d];
          const need = krA.n - (tightTotalMax - mMax);
          if (need <= useMin[bA + d]) continue;
          const blk = (d === posDir ? negBlocker : d === negDir ? posBlocker : (posBlocker >= 0 ? posBlocker : negBlocker));
          const blkDir = blk === posBlocker ? posDir : negDir;
          const blkConn = blk === posBlocker ? posConn : negConn;
          if (blk < 0) continue;
          const ray = krA.rays[d];
          for (let s = 0; s < need; s++) {
            const x = ray[s];
            if (x >= 0 && e[x] === E_UNKNOWN) {
              if (!onAction(x, E_OFF, { ci: ciA, ci2: blk, dir: d, blockDir: blkDir, axis: axisName, mode: 'extend', need, connCap: blkConn })) return false;
            }
          }
        }
      }
    }
    return true;
  };

  if (!processAxis(P._krMultiRow, true)) return false;
  if (!processAxis(P._krMultiCol, false)) return false;
  return true;
}

/**
 * Exact parity + aligned-clue + separation propagation for Corral inside `propagate()`.
 * Computes `outMask` and per-clue `rayStats` ONCE and shares them across bounds, same-line, and separation.
 * Returns false on contradiction.
 */
export function propagateCorralParity(P, st, setEdge) {
  if (!P.hasCorral) return true;
  const e = st.e;
  const snap = activeCorralBaseSnap && activeCorralBaseSnap.P === P ? activeCorralBaseSnap : null;
  const ex = P._krEdgeX, fa = P._krEdgeFA, fb = P._krEdgeFB;

  if (snap) {
    // Fast incremental path from precomputed `stBase` snapshot (O(delta) edges + dirty clues)
    const { V, F, K } = snap;
    const EXT = F;
    ensureParScratch(V, snap.unk.length);
    krDsu.restore(snap.dsu);
    const compress = krDsu.find;
    const diff = krDsu.diff;
    let conflict = false;
    let extChanged = false;
    const link = (u, v, xor) => {
      const ru = compress(u), rv = compress(v);
      if (ru !== rv && (ru === EXT || rv === EXT)) extChanged = true;
      if (!krDsu.link(u, v, xor)) conflict = true;
    };

    if (propDirtyCorral.length < K) {
      propDirtyCorral = new Uint8Array(K);
      propDirtyList = new Int32Array(K);
    }
    const ekOff = P._ekOff, ekData = P._ekData;
    const sUnk = snap.unk;
    const unk = scratchUnk;
    let nUnk = 0, dirtyLen = 0;
    for (let j = 0; j < sUnk.length; j++) {
      const i = sUnk[j];
      const x = ex[i];
      const ev = e[x];
      if (ev === E_UNKNOWN) {
        unk[nUnk++] = i;
        continue;
      }
      link(fa[i], fb[i], ev === E_ON ? 1 : 0);
      if (conflict) {
        for (let k = 0; k < dirtyLen; k++) propDirtyCorral[propDirtyList[k]] = 0;
        return false;
      }
      const s = ekOff[x], end = ekOff[x + 1];
      for (let t = s; t < end; t++) {
        const ci = ekData[t];
        if (!propDirtyCorral[ci]) {
          propDirtyCorral[ci] = 1;
          propDirtyList[dirtyLen++] = ci;
        }
      }
    }

    const clearDirty = () => {
      for (let k = 0; k < dirtyLen; k++) propDirtyCorral[propDirtyList[k]] = 0;
    };

    // 1. Force any undecided active edge whose flanking faces are now in the same parity component
    let parityChanged = false;
    for (let j = 0; j < nUnk; j++) {
      const i = unk[j];
      const a = fa[i], b = fb[i];
      if (compress(a) === compress(b)) {
        const want = (diff[a] ^ diff[b]) ? E_ON : E_OFF;
        if (!setEdge(ex[i], want)) { clearDirty(); return false; }
        parityChanged = true;
      }
    }
    if (parityChanged) { clearDirty(); return true; }

    // 2. Ray stats: update outMask incrementally if EXT changed, marking only newly-Outside ray clues dirty!
    let outMask = snap.outMask;
    if (extChanged) {
      outMask = scratchOutMask;
      outMask.set(snap.outMask);
      const fkOff = P._fkOff, fkData = P._fkData;
      const faceExt = P.hasVoids ? P.faceExterior : null;
      const faceRep = P.hasVoids ? P.faceRep : null;
      for (let f = 0; f < F; f++) {
        if (outMask[f]) continue;
        const cf = faceExt ? faceRep[f] : f;
        if (compress(cf) === EXT) {
          outMask[f] = diff[cf] === 0 ? 1 : 2;
          const s = fkOff[f], end = fkOff[f + 1];
          for (let t = s; t < end; t++) {
            const ci = fkData[t];
            if (!propDirtyCorral[ci]) {
              propDirtyCorral[ci] = 1;
              propDirtyList[dirtyLen++] = ci;
            }
          }
          if (P.hasGrayCorral && P.corralAt[f] >= 0) {
            const ci = P.corralAt[f];
            if (!propDirtyCorral[ci]) {
              propDirtyCorral[ci] = 1;
              propDirtyList[dirtyLen++] = ci;
            }
          }
        }
      }
    }
    if (dirtyLen === 0) return true;

    ensurePropClueScratch(K);
    propMin.set(snap.propMin);
    propMax.set(snap.propMax);
    propJump.set(snap.propJump);
    propTotMin.set(snap.propTotMin);
    propTotMax.set(snap.propTotMax);
    const okTail = propagateCorralRayTail(P, e, outMask, propDirtyList, dirtyLen, propDirtyCorral, setEdge);
    clearDirty();
    return okTail;
  }

  const bp = buildBasicParity(P, e, true, true, st.face);
  if (bp.conflict) return false;

  const { nUnk, compress, diff, outMask } = bp;
  const unk = scratchUnk;

  // 1. Force any undecided active edge whose two flanking faces are in the same parity component
  let parityChanged = false;
  for (let j = 0; j < nUnk; j++) {
    const i = unk[j];
    const a = fa[i], b = fb[i];
    if (compress(a) === compress(b)) {
      const want = (diff[a] ^ diff[b]) ? E_ON : E_OFF;
      if (!setEdge(ex[i], want)) return false;
      parityChanged = true;
    }
  }
  if (parityChanged) return true; // let cheap local worklist drain before scanning rays

  const K = P.corral.length;
  ensurePropClueScratch(K);
  return propagateCorralRayTail(P, e, outMask, null, K, null, setEdge);
}

/** Shared Pass 2-4 tail for `propagateCorralParity` (full scan when `dirtyList === null`, else dirty subset). */
function propagateCorralRayTail(P, e, outMask, dirtyList, count, dirtyMask, setEdge) {
  const corral = P.corral;
  let boundChanged = false;
  for (let k = 0; k < count; k++) {
    const ci = dirtyList ? dirtyList[k] : k;
    const kr = corral[ci];
    const rs = fillStatsSlot(kr, e, outMask, propMin, propMax, propJump, propTotMin, propTotMax, ci);
    if (rs.totalMin > kr.n || rs.totalMax < kr.n) return false;
    const minV = rs.minV, maxV = rs.maxV, totalMax = rs.totalMax;
    for (let d = 0; d < 4; d++) {
      const need = kr.n - (totalMax - maxV[d]);
      if (need > minV[d]) {
        const ray = kr.rays[d];
        for (let i = 0; i < need; i++) {
          const x = ray[i];
          if (x < 0) continue;
          if (e[x] === E_ON) return false;
          if (e[x] === E_UNKNOWN) {
            if (!setEdge(x, E_OFF)) return false;
            boundChanged = true;
          }
        }
      }
    }
  }
  if (boundChanged) return true;
  if (!scanSameLineCorral(P, e, outMask, dirtyMask, (x, val) => setEdge(x, val), true)) return false;
  if (!scanSeparateCorral(P, e, outMask, dirtyMask, (x, val) => setEdge(x, val), true)) return false;
  return true;
}

// ------------------------------------------------------------ Live error highlights & Auto-X

/**
 * Live Corral error feedback from player edge marks alone (never looks at P.solution).
 * Zero-GC implementation using precomputed `_krEdgeX/FA/FB` and flat CSR typed arrays.
 * Returns an array of 'bad' | '' per Corral clue with ZERO false positives on any partial valid solution.
 */
export function corralStates(P, marks, { checkClosedLoop = true } = {}) {
  if (!P.hasCorral) return [];
  const e = marks.edges; // 0 empty, 1 segment, 2 cross (matches E_UNKNOWN=0, E_ON=1, E_OFF=2)
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;

  // Solve pure edge-mark parity without mixing Corral anchors into compBad so an unrelated
  // border odd-cycle (or another bad Corral clue) never turns innocent Corral clues red.
  const { compId, compCol, compBad, extCid, extColor } = solveLiveParity(P, e);

  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.hasVoids ? P.faceRep : null;
  let outMask = null;
  if (!compBad[extCid]) {
    if (scratchOutMask.length < F) scratchOutMask = new Uint8Array(F);
    outMask = scratchOutMask;
    if (faceExt) {
      for (let f = 0; f < F; f++) {
        if (faceExt[f]) { outMask[f] = 1; continue; }
        const cf = faceRep[f];
        outMask[f] = compId[cf] === extCid ? (compCol[cf] === extColor ? 1 : 2) : 0;
      }
    } else {
      for (let f = 0; f < F; f++) {
        outMask[f] = compId[f] === extCid ? (compCol[f] === extColor ? 1 : 2) : 0;
      }
    }
  }

  const fe = P.faceEdges;
  const corralAt = P.corralAt;
  const corral = P.corral;
  const out = new Array(corral.length).fill('');

  // Check each Corral anchor's own parity locally (floating components check mutual agreement;
  // anchors inside a conflicted EXT component use a non-EXT-reentering BFS via violatedExtAnchors).
  const compNeeds = new Map();
  const extCandidates = [];
  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    if (kr.side !== 'I' && kr.side !== 'O') continue;
    const f = canonFaceOf(P, kr.f);
    const cid = compId[f];
    const want = kr.side === 'I' ? 1 : 0;
    if (compBad[cid]) {
      if (cid === extCid) extCandidates.push({ f, want, id: ci });
      continue;
    }
    if (cid === extCid) {
      if ((compCol[f] ^ extColor) !== want) out[ci] = 'bad';
    } else {
      const need = (compCol[f] ^ want) ? 2 : 1;
      compNeeds.set(cid, (compNeeds.get(cid) || 0) | need);
    }
  }
  if (compNeeds.size) {
    for (let ci = 0; ci < corral.length; ci++) {
      if (out[ci] === 'bad') continue;
      const kr = corral[ci];
      if (kr.side !== 'I' && kr.side !== 'O') continue;
      if (compNeeds.get(compId[canonFaceOf(P, kr.f)]) === 3) out[ci] = 'bad';
    }
  }
  if (extCandidates.length) {
    const badExt = violatedExtAnchors(P, e, extCandidates);
    for (const ci of badExt) out[ci] = 'bad';
  }

  for (let ci = 0; ci < corral.length; ci++) {
    if (out[ci] === 'bad') continue;
    const kr = corral[ci];
    const f4 = kr.f * 4;
    let directBad = false;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0) continue;
      const need = directEdgeNeed(kr, kr.r + DR[d], kr.c + DC[d], fr, fc, faceExt, corralAt, corral);
      if (need && e[x] !== 0 && e[x] !== need) { directBad = true; break; }
    }
    if (directBad) { out[ci] = 'bad'; continue; }
    const rs = rayStatsInto(kr, e, outMask, RS0);
    if (rs.totalMin > kr.n || rs.totalMax < kr.n) {
      out[ci] = 'bad';
    } else if (rs.totalMax === kr.n) {
      const needOuterWall = kr.side === 'I' || (kr.side === 'G' && outMask && outMask[kr.f] === 2);
      const unknownGray = kr.side === 'G' && !(outMask && outMask[kr.f]);
      let capped = true;
      for (let d = 0; d < 4; d++) {
        const mx = rs.maxV[d], ray = kr.rays[d];
        if (mx < ray.length) {
          if (e[ray[mx]] !== E_ON) { capped = false; break; }
        } else if (needOuterWall || unknownGray) {
          const endF = ray.length > 0 ? kr.rayFaces[d][ray.length - 1] : kr.f;
          const bEdge = fe[endF * 4 + d];
          if (bEdge >= 0 && e[bEdge] !== E_ON) { capped = false; break; }
        }
      }
      if (capped) out[ci] = 'done';
    }
  }

  // Also check complete closed loops (all active vertices deg 0 or 2, >=1 drawn segment):
  // every Corral clue must lie strictly Inside and see exact visible count `n`.
  if (checkClosedLoop && isClosedLoopMarks(P, e)) {
    const outside = computeOutsideScratch(P, e, -1);
    for (let ci = 0; ci < corral.length; ci++) {
      if (out[ci] === 'bad') continue;
      const kr = corral[ci];
      if ((kr.side === 'I' && outside[kr.f]) || (kr.side === 'O' && !outside[kr.f])) { out[ci] = 'bad'; continue; }
      let vis = 1;
      for (let d = 0; d < 4; d++) {
        const ray = kr.rays[d];
        for (let i = 0; i < ray.length; i++) {
          const x = ray[i];
          if (x >= 0 && e[x] === 1) break;
          vis++;
        }
      }
      if (vis !== kr.n) out[ci] = 'bad';
    }
  }
  return out;
}

/** Auto-X helper for Corral: cross out border edges of Outside clues and shared edges between same-side adjacent clues. */
function autoXCorral(P, w, add) {
  if (!P.hasCorral) return;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  const corralAt = P.corralAt;
  const corral = P.corral;
  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    if (kr.side === 'G') continue;
    const f4 = kr.f * 4;
    if (kr.side === 'O') {
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x < 0 || w[x] !== 0) continue;
        const nr = kr.r + DR[d], nc = kr.c + DC[d];
        if (nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc])) add(x);
      }
    }
    // Only check Right (1) and Down (2) to visit each adjacent pair once
    if (kr.c + 1 < fc && corralAt[kr.f + 1] >= 0 && corral[corralAt[kr.f + 1]].side === kr.side) {
      const x = fe[f4 + 1];
      if (x >= 0 && w[x] === 0) add(x);
    }
    if (kr.r + 1 < fr && corralAt[kr.f + fc] >= 0 && corral[corralAt[kr.f + fc]].side === kr.side) {
      const x = fe[f4 + 2];
      if (x >= 0 && w[x] === 0) add(x);
    }
  }
}


export const corralVariant = {
  id: 'corral',
  name: 'Corral',
  field: 'corral',
  ruleFlag: 'corralOnly',
  closeInfoKey: 'corralIdx',
  active: (P) => Boolean(P && P.hasCorral),
  stateKey: 'corralState',
  helpCardId: 'help-card-corral',
  helpClause: 'satisfying every circled Corral number',
  guideAnchor: '#variant-corral',
  hintClueLabel: null,
  hasHintClue: null,
  docSection: {
    id: 'variant-corral',
    title: 'Corral',
    icon: '🐄',
    summaryMd: 'Also known as **Bag** or **Cave**. Every circled number sits strictly **Inside** the single closed loop and counts the total number of **Inside** squares orthogonally visible from that square in all four directions (up, down, left, right), **including itself**, stopping in each direction at the loop fence or board edge. Every Corral square automatically anchors Inside/Outside shading (`faceShade`).',
    summaryHtml: 'Also known as <b>Bag</b> or <b>Cave</b>. Every circled number sits strictly <b>Inside</b> the single closed loop and counts the total number of <b>Inside</b> squares orthogonally visible from that square in all four directions (up, down, left, right), <b>including itself</b>, stopping in each direction at the loop fence or board edge. Every Corral square automatically anchors Inside/Outside shading (<a href="#faceShade"><code>faceShade</code></a>).',
  },
  compile: compileCorral,
  serialize: serializeCorral,
  parseToken: parseCorralToken,
  symmetry: symmetryCorral,
  rotateCW: rotateCorralCW,
  isSatisfied: isCorralSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedCorralOnClose,
  propagateClue: propagateCorralClue,
  propagateParity: propagateCorralParity,
  clueStates: corralStates,
  autoX: autoXCorral,
  autoXIterative: false,
  shadeAnchors: (P) => {
    if (!P.hasCorral) return [];
    const out = [];
    for (let k = 0; k < P.corral.length; k++) {
      const kr = P.corral[k];
      if (kr.side === 'G') continue;
      out.push({ face: kr.f, side: kr.side === 'O' ? 2 : 1 });
    }
    return out;
  },
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const [r2, c2] = def.map(r, c, fr, fc);
        const f1 = r * fc + c, f2 = r2 * fc + c2;
        if (P.corralNum[f1] !== P.corralNum[f2]) return false;
        const s1 = P.corralAt[f1] >= 0 ? P.corral[P.corralAt[f1]].side : '';
        const s2 = P.corralAt[f2] >= 0 ? P.corral[P.corralAt[f2]].side : '';
        if (s1 !== s2) return false;
      }
    }
    return true;
  },
  auditLabel: 'Corral numbers',
  auditSeed: 67891,
  auditCompiled(P) {
    for (const kr of P.corral) {
      if (kr.n < 2 || kr.n > kr.maxPossible) return `invalid corral count ${kr.n}/${kr.maxPossible}`;
    }
    return null;
  },
  badKeyPrefix: 'k',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const rBadge = S * 0.34;
    for (let k = 0; k < P.corral.length; k++) {
      const kr = P.corral[k];
      const cx = vx(kr.c) + S / 2, cy = vy(kr.r) + S / 2;
      const st = states[k] === 'bad' && show.has(`k${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const sfx = kr.side === 'O' ? '-O' : (kr.side === 'G' ? '-G' : '');
      const fs = kr.n >= 10 ? S * 0.36 : S * 0.44;
      g += `<circle class="corral-badge${sfx}${st}" cx="${cx}" cy="${cy}" r="${rBadge}"/>`;
      g += `<text class="corral-num${sfx}${st}" x="${cx}" y="${cy}" font-size="${fs}">${kr.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const kr of P.corral) {
      const cx = kr.c + 0.5, cy = kr.r + 0.5;
      const fs = kr.n >= 10 ? 0.38 : 0.46;
      const fill = kr.side === 'O' ? INK : (kr.side === 'G' ? '#d4d8df' : '#fff');
      const textFill = kr.side === 'O' ? '#fff' : INK;
      g += `<circle class="corral-print-badge" cx="${cx}" cy="${cy}" r="0.34" fill="${fill}" stroke="${INK}" stroke-width="0.045"/>`;
      g += `<text class="corral-print-num" x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${textFill}">${kr.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const kr of P.corral) {
      const cx = vx(kr.c) + S / 2, cy = vy(kr.r) + S / 2;
      const fs = kr.n >= 10 ? S * 0.36 : S * 0.44;
      const fill = kr.side === 'O' ? '#1b4332' : (kr.side === 'G' ? '#d4d8df' : '#eef7f0');
      const stroke = kr.side === 'G' ? '#52606d' : '#2e7d32';
      const textFill = kr.side === 'O' ? '#ffffff' : (kr.side === 'G' ? '#1f2933' : '#1b5e20');
      g += `<circle cx="${cx}" cy="${cy}" r="${S * 0.34}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${textFill}">${kr.n}</text>`;
    }
    return g;
  },
};
