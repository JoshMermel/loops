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

import { UNKNOWN, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT, DR, DC, DIR_WORD } from '../constants.js';
import { canonFaceOf, getDualEdges, isClosedLoopMarks, solveLiveParity, violatedExtAnchors, createParityDSU } from '../dual.js';

// Reusable scratch buffers for zero-allocation BFS, parity union-find, ray stats, and live states
let scratchOut = new Uint8Array(0);
let scratchBfsQ = new Int32Array(0);
const krDsu = createParityDSU();
let scratchUnk = new Int32Array(0);

// Two zero-allocation rayStats banks (bank 0 for primary, bank 1 for parity comparison)
const RS0 = { minV: new Int16Array(4), maxV: new Int16Array(4), jump: new Int16Array(4), totalMin: 0, totalMax: 0 };
const RS1 = { minV: new Int16Array(4), maxV: new Int16Array(4), jump: new Int16Array(4), totalMin: 0, totalMax: 0 };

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
  const bp = buildBasicParity(P, e, true, true);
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

// Scratch arrays for corralWallCap (on-degree + clue/edge deduplication)
let wcSeen = new Int32Array(0);
let wcStamp = 0;
let wcEdgeSeen = new Int32Array(0);
let wcEdgeStamp = 0;
let wcOnDeg = new Uint8Array(0);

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
 * Tighter frontier predicate for `imagine.js`: true iff `x` is a direct border edge of a Corral square
 * OR lies on an unblocked ray segment (no E_ON wall between the clue and `x`) of at least one Corral clue.
 */
export function isCorralFrontierEdge(P, st, x) {
  if (!P.hasCorral) return false;
  if (P._krBorderMask[x]) return true;
  const off = P._ekOff;
  const start = off[x], end = off[x + 1];
  if (start >= end) return false;
  const data = P._ekData, dirs = P._ekDir, pos = P._ekPos;
  const corral = P.corral, e = st.e;
  for (let k = start; k < end; k++) {
    const d = dirs[k];
    if (d >= 4) return true; // direct border
    const ray = corral[data[k]].rays[d];
    const p = pos[k];
    let blocked = false;
    for (let i = 0; i < p; i++) {
      const rx = ray[i];
      if (rx >= 0 && e[rx] === E_ON) { blocked = true; break; }
    }
    if (!blocked) return true;
  }
  return false;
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
function rayStatsInto(kr, e, outMask, out, forceOppCode = 0) {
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
function directEdgeNeed(kr, nr, nc, fr, fc, faceExt, corralAt, corral) {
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
function buildBasicParity(P, e, captureUnk = false, buildOutMask = false, stFace = null) {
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
 * Cached shading-first view of dual faces for Corral human rules.
 * Returns `{ conflict, face }` where `face[f]` is `0` (blank), `FACE_IN` (1), or `FACE_OUT` (2).
 * When `runFreeBookkeeping` already ran `syncAutoFace` for this step (`stepCache.autoFaceSynced`),
 * reuses `st.face` directly in O(1) without rebuilding the parity DSU or allocating a typed array.
 */
function buildCorralFaceView(P, st, opts = null) {
  const sc = opts && opts.stepCache;
  if (sc && sc._corralFaceView) return sc._corralFaceView;
  if (sc && sc.autoFaceSynced && st.face) {
    const res = sc.autoFaceConflict ? { conflict: true, face: null } : { conflict: false, face: st.face };
    sc._corralFaceView = res;
    return res;
  }
  const bp = buildBasicParity(P, st.e, false, true, st.face || null);
  const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
  let res;
  if (bp.conflict || !bp.outMask) {
    res = { conflict: true, face: null };
  } else {
    const face = new Uint8Array(F);
    const om = bp.outMask;
    for (let f = 0; f < F; f++) {
      const v = om[f];
      if (v === 2) face[f] = FACE_IN;
      else if (v === 1) face[f] = FACE_OUT;
    }
    res = { conflict: false, face };
  }
  if (sc) sc._corralFaceView = res;
  return res;
}

/**
 * Append `['f', hf, col]` for blank face `rf` (expanding all quadrants of an interior void hole
 * on Castle Wall / Swiss cheese boards so multi-square holes stay consistent with `faceparity.js`).
 */
function pushCorralFaceSet(P, face, rf, col, sets, seenHole = null) {
  if (face[rf] !== 0) return;
  const hid = P.hasVoids && P.faceHoleId ? P.faceHoleId[rf] : -1;
  if (hid >= 0) {
    if (seenHole && seenHole.has(hid)) return;
    if (seenHole) seenHole.add(hid);
    const grp = P.holeList[hid];
    for (let i = 0; i < grp.length; i++) {
      const hf = grp[i];
      if (face[hf] === 0) sets.push(['f', hf, col]);
    }
  } else {
    sets.push(['f', rf, col]);
  }
}

/** Compute per-vertex E_ON degrees across active dual edges into `dst` (zero allocation). */
function computeCorralOnDeg(P, e, dst) {
  dst.fill(0, 0, P.N);
  const ex = P._krEdgeX, edgeA = P.edgeA, edgeB = P.edgeB;
  for (let i = 0; i < ex.length; i++) {
    const x = ex[i];
    if (e[x] === E_ON) { dst[edgeA[x]]++; dst[edgeB[x]]++; }
  }
}

/** Effective side `'I' | 'O' | 'G'` for Corral clue `kr`, consulting `stFace` for resolved Gray clues. */
function corralSideOf(kr, stFace) {
  if (kr.side === 'I' || kr.side === 'O') return kr.side;
  if (stFace) {
    const fv = stFace[kr.f];
    if (fv === FACE_IN) return 'I';
    if (fv === FACE_OUT) return 'O';
  }
  return 'G';
}

/** True if an Inside-resolved Corral clue has an `E_OFF` edge directly on the outer board/void border. */
function hasInsideBorderOff(P, kr, e, stFace) {
  if (corralSideOf(kr, stFace) !== 'I') return false;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges, faceExt = P.faceExterior || null;
  const f4 = kr.f * 4;
  for (let d = 0; d < 4; d++) {
    const bx = fe[f4 + d];
    if (bx < 0 || e[bx] !== E_OFF) continue;
    const nr = kr.r + DR[d], nc = kr.c + DC[d];
    if (nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc])) return true;
  }
  return false;
}

/** Effective side of Corral clue `kr`: FACE_IN (1), FACE_OUT (2), or 0 (unresolved Gray). */
function resolvedCorralSide(kr, face) {
  if (kr.side === 'I') return FACE_IN;
  if (kr.side === 'O') return FACE_OUT;
  return face ? face[kr.f] : 0;
}

/**
 * Shading-aware ray metrics for Corral clue `kr` with resolved side `wantCol` (FACE_IN or FACE_OUT).
 *   - `maxV[d]`: stops at first E_ON fence or opposite-side shaded square
 *   - `minV[d]`: consecutive guaranteed visible squares (E_OFF edge or same-side shaded square)
 *   - `jump[d]`: if `minV[d] < maxV[d]`, number of newly visible squares if the first blank square
 *     at `minV[d]` were shaded `wantCol` (1 + consecutive E_OFF/same-side squares immediately beyond it)
 */
function corralRayStatsInto(kr, e, face, wantCol, out) {
  const minV = out.minV, maxV = out.maxV, jump = out.jump;
  const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
  const oppMaxLen = kr.oppMaxLen;
  let totalMin = 1, totalMax = 1;
  for (let d = 0; d < 4; d++) {
    const ray = kr.rays[d];
    const rFaces = kr.rayFaces[d];
    const len = oppMaxLen ? oppMaxLen[d] : ray.length;
    let mx = 0;
    while (mx < len) {
      const x = ray[mx];
      if ((x >= 0 && e[x] === E_ON) || face[rFaces[mx]] === oppCol) break;
      mx++;
    }
    let mn = 0;
    while (mn < mx && (ray[mn] < 0 || e[ray[mn]] === E_OFF || face[rFaces[mn]] === wantCol)) mn++;
    let jmp = 0;
    if (mn < mx) {
      let after = 0;
      while (mn + 1 + after < mx && (ray[mn + 1 + after] < 0 || e[ray[mn + 1 + after]] === E_OFF || face[rFaces[mn + 1 + after]] === wantCol)) {
        after++;
      }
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

/**
 * Scan all E_OFF-linked aligned Corral clue runs along rows & columns (zero heap allocations on hot path).
 * Tracks top-2 distinct sources for `sMin` and `sMax` so:
 *   - No clue is ever compared with itself (`ci !== ci2` guaranteed)
 *   - Tied bounds between two clues still fire deductions on both clues
 * When `precomp` is passed (from `propagateCorralParity`), reads directly from precomputed per-clue stats!
 * Invokes `onAction(x, val, info)` for every deduced edge; returns false on contradiction.
 */
function scanSameLineCorral(P, e, outMask, dirtyCorrals, onAction, precomp = false) {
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
function scanSeparateCorral(P, e, outMask, dirtyCorrals, onAction, precomp = false) {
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

  const bp = buildBasicParity(P, e, true, true);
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
export function corralStates(P, marks) {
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
    } else if (rs.totalMin === kr.n && rs.totalMax === kr.n) {
      const needOuterWall = kr.side === 'I' || (kr.side === 'G' && outMask && outMask[kr.f] === 2);
      const unknownGray = kr.side === 'G' && !(outMask && outMask[kr.f]);
      let capped = true;
      for (let d = 0; d < 4; d++) {
        const mn = rs.minV[d], ray = kr.rays[d];
        if (mn < ray.length) {
          if (e[ray[mn]] !== E_ON) { capped = false; break; }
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
  if (isClosedLoopMarks(P, e)) {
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

// ------------------------------------------------------------ Sound human rules

function findCorralEdge(P, st) {
  if (!P.hasCorral) return [];
  const out = [];
  const e = st.e;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  const corralAt = P.corralAt;
  const corral = P.corral;

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    if (kr.side === 'G') continue;
    const f4 = kr.f * 4;
    const borderEdges = [];
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const nr = kr.r + DR[d], nc = kr.c + DC[d];
      const need = directEdgeNeed(kr, nr, nc, fr, fc, faceExt, corralAt, corral);
      if (!need) continue;
      if (nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc])) {
        borderEdges.push(x);
      } else if (corralAt[nr * fc + nc] >= 0 && (d === 1 || d === 2)) {
        const ci2 = corralAt[nr * fc + nc];
        out.push({
          sets: [['e', x, need]],
          info: { corralIdx: ci, corralIdx2: ci2, face: kr.f, face2: nr * fc + nc, val: need },
        });
      }
    }
    if (borderEdges.length) {
      const val = kr.side === 'O' ? E_OFF : E_ON;
      out.push({
        sets: borderEdges.map((x) => ['e', x, val]),
        info: { corralIdx: ci, corralIdx2: -1, face: kr.f, val },
      });
    }
  }
  return out;
}

function scanCorralBoundOne(ci, kr, e, includeTotalMax, onHit) {
  const rs = rayStatsInto(kr, e, null, RS0);
  if (rs.totalMin > kr.n || rs.totalMax < kr.n) return null;
  const minV = rs.minV, maxV = rs.maxV, jump = rs.jump;
  const totalMin = rs.totalMin, totalMax = rs.totalMax;
  for (let d = 0; d < 4; d++) {
    const ray = kr.rays[d];
    const need = kr.n - (totalMax - maxV[d]);
    if (need > minV[d]) {
      const sets = [];
      for (let i = 0; i < need; i++) {
        const x = ray[i];
        if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      }
      if (sets.length) {
        const info = includeTotalMax
          ? { corralIdx: ci, face: kr.f, n: kr.n, dir: d, mode: 'extend', need, totalMax }
          : { corralIdx: ci, face: kr.f, n: kr.n, dir: d, mode: 'extend', need };
        const stop = onHit(sets, info);
        if (stop) return stop;
      }
    }
    if (jump[d] > 0 && totalMin + jump[d] > kr.n) {
      const x = ray[minV[d]];
      if (x >= 0 && e[x] === E_UNKNOWN) {
        const stop = onHit([['e', x, E_ON]], {
          corralIdx: ci, face: kr.f, n: kr.n, dir: d,
          mode: totalMin === kr.n ? 'exactCap' : 'overshootCap',
          totalMin, jump: jump[d],
        });
        if (stop) return stop;
      }
    }
  }
  return null;
}

function scanCorralGraySideOne(P, e, outMask, ci, kr, onHit) {
  if (kr.side !== 'G') return null;
  let forcedSide = '';
  let reason = 'parity';
  if (outMask && outMask[kr.f]) {
    forcedSide = outMask[kr.f] === 2 ? 'I' : 'O';
  } else {
    const rsIn = rayStatsInto(kr, e, outMask, RS0, 1);
    const rsOut = rayStatsInto(kr, e, outMask, RS1, 2);
    const inOk = rsIn.totalMin <= kr.n && rsIn.totalMax >= kr.n;
    const outOk = rsOut.totalMin <= kr.n && rsOut.totalMax >= kr.n;
    if (inOk === outOk) return null;
    forcedSide = inOk ? 'I' : 'O';
    reason = 'reach';
  }
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges, f4 = kr.f * 4;
  const faceExt = P.faceExterior || null;
  const corralAt = P.corralAt, corral = P.corral;
  const borderSets = [];
  for (let d = 0; d < 4; d++) {
    const x = fe[f4 + d];
    if (x < 0 || e[x] !== E_UNKNOWN) continue;
    const nr = kr.r + DR[d], nc = kr.c + DC[d];
    const isBorder = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
    if (isBorder) {
      borderSets.push(['e', x, forcedSide === 'I' ? E_ON : E_OFF]);
    } else {
      const ci2 = corralAt[nr * fc + nc];
      if (ci2 >= 0 && corral[ci2].side !== 'G') {
        const val = corral[ci2].side === forcedSide ? E_OFF : E_ON;
        const stop = onHit([['e', x, val]], {
          corralIdx: ci, corralIdx2: ci2, face: kr.f, face2: nr * fc + nc, n: kr.n,
          forcedSide, reason, val, mode: 'neighbor',
        });
        if (stop) return stop;
      }
    }
  }
  if (borderSets.length) {
    const val = forcedSide === 'I' ? E_ON : E_OFF;
    const stop = onHit(borderSets, {
      corralIdx: ci, corralIdx2: -1, face: kr.f, n: kr.n,
      forcedSide, reason, val, mode: 'border',
    });
    if (stop) return stop;
  }
  // Also check sightline bounds under the forced side parity
  if (outMask) {
    const oppCode = forcedSide === 'I' ? 1 : 2;
    const rs = rayStatsInto(kr, e, outMask, RS0, oppCode);
    if (rs.totalMin <= kr.n && rs.totalMax >= kr.n) {
      for (let d = 0; d < 4; d++) {
        const ray = kr.rays[d];
        const need = kr.n - (rs.totalMax - rs.maxV[d]);
        if (need > rs.minV[d]) {
          const sets = [];
          for (let i = 0; i < need; i++) {
            const x = ray[i];
            if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
          }
          if (sets.length) {
            const stop = onHit(sets, {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d, forcedSide, reason, mode: 'extend', val: E_OFF,
            });
            if (stop) return stop;
          }
        }
        if (rs.jump[d] > 0 && rs.totalMin + rs.jump[d] > kr.n) {
          const x = ray[rs.minV[d]];
          if (x >= 0 && e[x] === E_UNKNOWN) {
            const stop = onHit([['e', x, E_ON]], {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d, forcedSide, reason, mode: 'cap', val: E_ON,
            });
            if (stop) return stop;
          }
        }
      }
    }
  }
  return null;
}

function findCorralExact(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fast = !!(opts && opts.fast);
  const out = [];

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const wantCol = resolvedCorralSide(kr, face);
    if (wantCol !== 0) {
      const rs = corralRayStatsInto(kr, e, face, wantCol, RS0);
      if (rs.totalMin > kr.n || rs.totalMax !== kr.n || rs.totalMin === kr.n) continue;
      const sets = [];
      const seenHole = P.hasVoids ? new Set() : null;
      for (let d = 0; d < 4; d++) {
        const rFaces = kr.rayFaces[d];
        const mx = rs.maxV[d];
        for (let i = 0; i < mx; i++) pushCorralFaceSet(P, face, rFaces[i], wantCol, sets, seenHole);
      }
      if (!sets.length) continue;
      out.push({ sets, info: { corralIdx: ci, face: kr.f, n: kr.n, wantCol, count: sets.length } });
      if (fast) return out;
    } else {
      const rs = rayStatsInto(kr, e, null, RS0);
      if (rs.totalMin > kr.n || rs.totalMax !== kr.n || rs.totalMin === kr.n) continue;
      const sets = [];
      for (let d = 0; d < 4; d++) {
        const ray = kr.rays[d];
        const mx = rs.maxV[d];
        for (let i = 0; i < mx; i++) {
          const x = ray[i];
          if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
        }
      }
      if (!sets.length) continue;
      out.push({ sets, info: { corralIdx: ci, face: kr.f, n: kr.n, wantCol: 0, edgeOnly: true } });
      if (fast) return out;
    }
  }
  return out;
}

function findCorralBound(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fast = !!(opts && opts.fast);
  const out = [];

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const wantCol = resolvedCorralSide(kr, face);
    if (wantCol !== 0) {
      const rs = corralRayStatsInto(kr, e, face, wantCol, RS0);
      if (rs.totalMin > kr.n || rs.totalMax < kr.n) continue;
      const minV = rs.minV, maxV = rs.maxV;
      const totalMin = rs.totalMin, totalMax = rs.totalMax;

      // 1. Forced extension along a single ray -> shade ALL blank forced squares in one step
      for (let d = 0; d < 4; d++) {
        const need = kr.n - (totalMax - maxV[d]);
        if (need <= minV[d]) continue;
        const rFaces = kr.rayFaces[d];
        const sets = [];
        const seenHole = P.hasVoids ? new Set() : null;
        for (let i = 0; i < need; i++) pushCorralFaceSet(P, face, rFaces[i], wantCol, sets, seenHole);
        if (!sets.length) continue;
        const growOtherDirs = [];
        for (let od = 0; od < 4; od++) {
          if (od !== d && maxV[od] > minV[od]) growOtherDirs.push(od);
        }
        const maxWithoutGrowingD = totalMax - (maxV[d] - minV[d]);
        out.push({
          sets,
          info: {
            corralIdx: ci, face: kr.f, n: kr.n, dir: d, wantCol,
            mode: 'extend', need, growOtherDirs, maxWithoutGrowingD,
          },
        });
        if (fast) return out;
      }

      // 2. Satisfied clue cap (Option B): when totalMin === n, draw the closing fence(s)
      if (totalMin === kr.n) {
        for (let d = 0; d < 4; d++) {
          const mn = minV[d];
          if (mn >= maxV[d]) continue;
          const x = kr.rays[d][mn];
          if (x >= 0 && e[x] === E_UNKNOWN) {
            out.push({
              sets: [['e', x, E_ON]],
              info: { corralIdx: ci, face: kr.f, n: kr.n, dir: d, wantCol, mode: 'exactCap', totalMin },
            });
            if (fast) return out;
          }
        }
      }
    } else {
      // Unresolved Gray clue: pure edge-based fallback
      const hit = scanCorralBoundOne(ci, kr, e, true, (sets, info) => {
        out.push({ sets, info });
        return fast ? true : null;
      });
      if (hit && fast) return out;
    }
  }
  return out;
}

function findCorralOvershoot(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const bestByFace = new Map();

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const wantCol = resolvedCorralSide(kr, face);
    if (wantCol === 0) continue;
    const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
    const rs = corralRayStatsInto(kr, e, face, wantCol, RS0);
    if (rs.totalMin >= kr.n || rs.totalMax < kr.n) continue;
    for (let d = 0; d < 4; d++) {
      const jmp = rs.jump[d];
      if (jmp <= 0 || rs.totalMin + jmp <= kr.n) continue;
      const mn = rs.minV[d];
      const f0 = kr.rayFaces[d][mn];
      if (face[f0] !== 0) continue;
      const dist = mn + 1;
      const sets = [];
      pushCorralFaceSet(P, face, f0, oppCol, sets);
      const cand = {
        sets,
        info: {
          corralIdx: ci, face: kr.f, n: kr.n, dir: d,
          f0, wantCol, oppCol, dist, got: rs.totalMin + jmp,
        },
      };
      const prev = bestByFace.get(f0);
      if (!prev
        || dist < prev.info.dist
        || (dist === prev.info.dist && kr.n < prev.info.n)
        || (dist === prev.info.dist && kr.n === prev.info.n && ci < prev.info.corralIdx)) {
        bestByFace.set(f0, cand);
      }
    }
  }
  if (!bestByFace.size) return [];
  const out = [...bestByFace.values()];
  out.sort((a, b) => (
    a.info.dist - b.info.dist
    || a.info.n - b.info.n
    || a.info.f0 - b.info.f0
  ));
  return opts && opts.fast ? [out[0]] : out;
}

function findCorralGraySide(P, st, opts = null) {
  if (!P.hasCorral || !P.hasGrayCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fast = !!(opts && opts.fast);
  const out = [];

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    if (kr.side !== 'G' || face[kr.f] !== 0) continue;
    const rsIn = corralRayStatsInto(kr, e, face, FACE_IN, RS0);
    const rsOut = corralRayStatsInto(kr, e, face, FACE_OUT, RS1);
    const inOk = rsIn.totalMin <= kr.n && rsIn.totalMax >= kr.n;
    const outOk = rsOut.totalMin <= kr.n && rsOut.totalMax >= kr.n;
    if (inOk === outOk) continue;
    const wantCol = inOk ? FACE_IN : FACE_OUT;
    const failRs = inOk ? rsOut : rsIn;
    const failKind = failRs.totalMax < kr.n ? 'low' : 'high';
    const failVal = failKind === 'low' ? failRs.totalMax : failRs.totalMin;
    out.push({
      sets: [['f', kr.f, wantCol]],
      info: {
        corralIdx: ci, face: kr.f, n: kr.n,
        forcedSide: inOk ? 'I' : 'O', wantCol, reason: 'reach',
        failKind, failVal,
      },
    });
    if (fast) return out;
  }
  return out;
}

/**
 * Scan for `corralWallCap` deductions: drawing an undecided edge `y` completes degree 2 at
 * one or both endpoints, forcing the remaining unknown edge(s) there to E_OFF (`fullCell`),
 * which opens a Corral clue's sightline past `n` (or crosses a Corral border edge) -> `y = E_OFF`.
 * Fast O(E_ON + deg1-vertices) scan instead of scanning all board edges.
 */
function scanWallCapCorral(P, st, dirtyCorrals, onHit) {
  const e = st.e;
  const ed = P.ed, edgeA = P.edgeA, edgeB = P.edgeB;
  const ekOff = P._ekOff, ekData = P._ekData;
  const corral = P.corral;
  const N = P.N;

  if (wcSeen.length < corral.length) wcSeen = new Int32Array(corral.length);
  if (wcEdgeSeen.length < P.numEdges) wcEdgeSeen = new Int32Array(P.numEdges);
  if (wcOnDeg.length < N) wcOnDeg = new Uint8Array(N);
  computeCorralOnDeg(P, e, wcOnDeg);

  wcEdgeStamp++;
  if (wcEdgeStamp === 0x7fffffff) { wcEdgeSeen.fill(0); wcEdgeStamp = 1; }

  const forcedOff = [0, 0, 0, 0, 0, 0];
  const verts = [0, 0];

  for (let v = 0; v < N; v++) {
    if (wcOnDeg[v] !== 1) continue;
    const v4 = v * 4;
    // Collect all unknown edges incident to degree-1 vertex v
    let vUnk0 = -1, vUnk1 = -1, vUnk2 = -1, vUnkN = 0;
    for (let d = 0; d < 4; d++) {
      const ux = ed[v4 + d];
      if (ux >= 0 && e[ux] === E_UNKNOWN) {
        if (vUnkN === 0) vUnk0 = ux;
        else if (vUnkN === 1) vUnk1 = ux;
        else vUnk2 = ux;
        vUnkN++;
      }
    }
    if (vUnkN === 0) continue;

    for (let ui = 0; ui < vUnkN; ui++) {
      const y = ui === 0 ? vUnk0 : ui === 1 ? vUnk1 : vUnk2;
      if (wcEdgeSeen[y] === wcEdgeStamp) continue;
      wcEdgeSeen[y] = wcEdgeStamp;

      let nOff = 0, nVerts = 0;
      const a = edgeA[y], b = edgeB[y];
      if (wcOnDeg[a] === 1) {
        const a4 = a * 4;
        let added = false;
        for (let d = 0; d < 4; d++) {
          const ux = ed[a4 + d];
          if (ux >= 0 && ux !== y && e[ux] === E_UNKNOWN) { forcedOff[nOff++] = ux; added = true; }
        }
        if (added) verts[nVerts++] = a;
      }
      if (wcOnDeg[b] === 1) {
        const b4 = b * 4;
        let added = false;
        for (let d = 0; d < 4; d++) {
          const ux = ed[b4 + d];
          if (ux >= 0 && ux !== y && e[ux] === E_UNKNOWN) { forcedOff[nOff++] = ux; added = true; }
        }
        if (added) verts[nVerts++] = b;
      }
      if (nOff === 0) continue;

      let anyWake = false;
      for (let k = 0; k < nOff; k++) {
        const fx = forcedOff[k];
        if (ekOff[fx] < ekOff[fx + 1]) { anyWake = true; break; }
      }
      if (!anyWake) continue;

      wcStamp++;
      if (wcStamp === 0x7fffffff) { wcSeen.fill(0); wcStamp = 1; }
      e[y] = E_ON;
      for (let k = 0; k < nOff; k++) e[forcedOff[k]] = E_OFF;

      let hit = null;
      for (let k = 0; k < nOff && !hit; k++) {
        const fx = forcedOff[k];
        const s0 = ekOff[fx], s1 = ekOff[fx + 1];
        for (let wi = s0; wi < s1; wi++) {
          const ci = ekData[wi];
          if (wcSeen[ci] === wcStamp) continue;
          wcSeen[ci] = wcStamp;
          if (dirtyCorrals && !dirtyCorrals[ci]) continue;
          const kr = corral[ci];

          if (hasInsideBorderOff(P, kr, e, st.face)) {
            hit = {
              edge: y, corralIdx: ci, face: kr.f, n: kr.n,
              verts: verts.slice(0, nVerts), forcedOff: forcedOff.slice(0, nOff),
              got: -1, mode: 'border',
            };
            break;
          }

          let totalMin = 1;
          for (let d = 0; d < 4; d++) {
            const ray = kr.rays[d];
            const rlen = ray.length;
            let mn = 0;
            while (mn < rlen && (ray[mn] < 0 || e[ray[mn]] === E_OFF)) mn++;
            totalMin += mn;
          }
          if (totalMin > kr.n) {
            hit = {
              edge: y, corralIdx: ci, face: kr.f, n: kr.n,
              verts: verts.slice(0, nVerts), forcedOff: forcedOff.slice(0, nOff),
              got: totalMin, mode: 'overshoot',
            };
            break;
          }
        }
      }

      e[y] = E_UNKNOWN;
      for (let k = 0; k < nOff; k++) e[forcedOff[k]] = E_UNKNOWN;

      if (hit && onHit(hit)) return;
    }
  }
}

function findCorralWallCap(P, st) {
  if (!P.hasCorral) return [];
  const out = [];
  scanWallCapCorral(P, st, null, (info) => {
    out.push({ sets: [['e', info.edge, E_OFF]], info });
    return false;
  });
  return out;
}

function findCorralSameLine(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fe = P.faceEdges;
  const fc = P.cols - 1;
  const faceExt = P.faceExterior || null;
  const fast = !!(opts && opts.fast);
  const out = [];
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
      let start = 0;
      while (start < len) {
        let end = start;
        const side0 = resolvedCorralSide(corral[line[start]], face);
        while (end + 1 < len) {
          const a = corral[line[end]];
          const b = corral[line[end + 1]];
          if (resolvedCorralSide(b, face) !== side0) break;
          const steps = isRow ? (b.c - a.c) : (b.r - a.r);
          let connected = true;
          let cr = a.r, cc = a.c;
          for (let s = 0; s < steps; s++) {
            const x = fe[(cr * fc + cc) * 4 + posDir];
            cr += DR[posDir]; cc += DC[posDir];
            const nf = cr * fc + cc;
            if (faceExt && faceExt[nf]) { connected = false; break; }
            if (x >= 0 && e[x] === E_ON) { connected = false; break; }
            if (side0 !== 0) {
              if (face[nf] !== side0 && (x >= 0 && e[x] !== E_OFF)) { connected = false; break; }
            } else if (x >= 0 && e[x] !== E_OFF) {
              connected = false; break;
            }
          }
          if (!connected) break;
          end++;
        }

        if (end > start) {
          const wantCol = side0;
          const oppCol = wantCol === FACE_IN ? FACE_OUT : wantCol === FACE_OUT ? FACE_IN : 0;
          const runLen = end - start + 1;
          ensureLineScratch(runLen);
          for (let ri = 0; ri < runLen; ri++) {
            const kr = corral[line[start + ri]];
            const rs = wantCol !== 0
              ? corralRayStatsInto(kr, e, face, wantCol, RS0)
              : rayStatsInto(kr, e, null, RS0);
            const b = ri * 4;
            slMin[b] = rs.minV[0]; slMin[b + 1] = rs.minV[1]; slMin[b + 2] = rs.minV[2]; slMin[b + 3] = rs.minV[3];
            slMax[b] = rs.maxV[0]; slMax[b + 1] = rs.maxV[1]; slMax[b + 2] = rs.maxV[2]; slMax[b + 3] = rs.maxV[3];
            slJump[b] = rs.jump[0]; slJump[b + 1] = rs.jump[1]; slJump[b + 2] = rs.jump[2]; slJump[b + 3] = rs.jump[3];
          }

          const firstCi = line[start], lastCi = line[end];
          const first = corral[firstCi], last = corral[lastCi];
          const spanLen = (isRow ? (last.c - first.c) : (last.r - first.r)) + 1;
          const bFirst = 0, bLast = (runLen - 1) * 4;

          const firstMinNeg = slMin[bFirst + negDir], firstMaxNeg = slMax[bFirst + negDir], firstJumpNeg = slJump[bFirst + negDir];
          const lastMinPos = slMin[bLast + posDir], lastMaxPos = slMax[bLast + posDir], lastJumpPos = slJump[bLast + posDir];
          const axisMin = spanLen + firstMinNeg + lastMinPos;
          const axisMax = spanLen + firstMaxNeg + lastMaxPos;

          let sMin = axisMin, minSrc = -1, minSrc2 = -1;
          let sMax = axisMax, maxSrc = -1, maxSrc2 = -1;
          for (let ri = 0; ri < runLen; ri++) {
            const ci = line[start + ri];
            const kr = corral[ci];
            const b = ri * 4;
            const pMin = slMin[b + perpA] + slMin[b + perpB];
            const pMax = slMax[b + perpA] + slMax[b + perpB];
            const cMin = kr.n - pMax;
            const cMax = kr.n - pMin;
            if (cMin > sMin) { sMin = cMin; minSrc = ci; minSrc2 = -1; }
            else if (cMin === sMin && minSrc >= 0 && minSrc2 < 0) { minSrc2 = ci; }
            if (cMax < sMax) { sMax = cMax; maxSrc = ci; maxSrc2 = -1; }
            else if (cMax === sMax && maxSrc >= 0 && maxSrc2 < 0) { maxSrc2 = ci; }
          }
          if (sMin > sMax) { start = end + 1; continue; }

          const emitRayExtend = (kr, dir, need) => {
            const sets = [];
            if (wantCol !== 0) {
              const rFaces = kr.rayFaces[dir];
              const seenHole = P.hasVoids ? new Set() : null;
              for (let i = 0; i < need; i++) pushCorralFaceSet(P, face, rFaces[i], wantCol, sets, seenHole);
            } else {
              const ray = kr.rays[dir];
              for (let i = 0; i < need; i++) {
                const x = ray[i];
                if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
              }
            }
            return sets;
          };

          const emitRayCap = (kr, dir, mn) => {
            if (wantCol !== 0) {
              const f0 = kr.rayFaces[dir][mn];
              if (f0 !== undefined && face[f0] === 0) {
                const sets = [];
                pushCorralFaceSet(P, face, f0, oppCol, sets);
                return { sets, f0 };
              }
              return null;
            }
            const x = kr.rays[dir][mn];
            if (x !== undefined && x >= 0 && e[x] === E_UNKNOWN) return { sets: [['e', x, E_ON]], f0: undefined };
            return null;
          };

          // 1. Axis extensions & caps on run ends
          const needNeg = sMin - (spanLen + lastMaxPos);
          const srcNegExt = otherSrc(minSrc, minSrc2, firstCi);
          if (needNeg > firstMinNeg && srcNegExt >= 0) {
            const sets = emitRayExtend(first, negDir, needNeg);
            if (sets.length) {
              const kr2 = corral[srcNegExt];
              out.push({
                sets,
                info: {
                  corralIdx: firstCi, corralIdx2: srcNegExt,
                  face: first.f, face2: kr2.f, n: first.n, n2: kr2.n,
                  dir: negDir, axis: axisName, mode: 'axisExtend', wantCol, need: needNeg,
                },
              });
              if (fast) return true;
            }
          }
          const srcNegCap = otherSrc(maxSrc, maxSrc2, firstCi);
          if (firstJumpNeg > 0 && axisMin + firstJumpNeg > sMax && srcNegCap >= 0) {
            const cap = emitRayCap(first, negDir, firstMinNeg);
            if (cap) {
              const kr2 = corral[srcNegCap];
              out.push({
                sets: cap.sets,
                info: {
                  corralIdx: firstCi, corralIdx2: srcNegCap,
                  face: first.f, face2: kr2.f, n: first.n, n2: kr2.n,
                  dir: negDir, axis: axisName, mode: 'axisCap', wantCol, oppCol, f0: cap.f0,
                },
              });
              if (fast) return true;
            }
          }
          const needPos = sMin - (spanLen + firstMaxNeg);
          const srcPosExt = otherSrc(minSrc, minSrc2, lastCi);
          if (needPos > lastMinPos && srcPosExt >= 0) {
            const sets = emitRayExtend(last, posDir, needPos);
            if (sets.length) {
              const kr2 = corral[srcPosExt];
              out.push({
                sets,
                info: {
                  corralIdx: lastCi, corralIdx2: srcPosExt,
                  face: last.f, face2: kr2.f, n: last.n, n2: kr2.n,
                  dir: posDir, axis: axisName, mode: 'axisExtend', wantCol, need: needPos,
                },
              });
              if (fast) return true;
            }
          }
          const srcPosCap = otherSrc(maxSrc, maxSrc2, lastCi);
          if (lastJumpPos > 0 && axisMin + lastJumpPos > sMax && srcPosCap >= 0) {
            const cap = emitRayCap(last, posDir, lastMinPos);
            if (cap) {
              const kr2 = corral[srcPosCap];
              out.push({
                sets: cap.sets,
                info: {
                  corralIdx: lastCi, corralIdx2: srcPosCap,
                  face: last.f, face2: kr2.f, n: last.n, n2: kr2.n,
                  dir: posDir, axis: axisName, mode: 'axisCap', wantCol, oppCol, f0: cap.f0,
                },
              });
              if (fast) return true;
            }
          }

          // 2. Perpendicular extensions & caps on each clue in the run
          for (let ri = 0; ri < runLen; ri++) {
            const ci = line[start + ri];
            const kr = corral[ci];
            const b = ri * 4;
            const pMin = slMin[b + perpA] + slMin[b + perpB];
            const srcPExt = otherSrc(maxSrc, maxSrc2, ci);
            const srcPCap = otherSrc(minSrc, minSrc2, ci);
            for (let pi = 0; pi < 2; pi++) {
              const d = pi === 0 ? perpA : perpB;
              const otherD = pi === 0 ? perpB : perpA;
              if (srcPExt >= 0) {
                const needP = (kr.n - sMax) - slMax[b + otherD];
                if (needP > slMin[b + d]) {
                  const sets = emitRayExtend(kr, d, needP);
                  if (sets.length) {
                    const kr2 = corral[srcPExt];
                    out.push({
                      sets,
                      info: {
                        corralIdx: ci, corralIdx2: srcPExt,
                        face: kr.f, face2: kr2.f, n: kr.n, n2: kr2.n,
                        dir: d, otherDir: otherD, otherMax: slMax[b + otherD],
                        axis: axisName, mode: 'perpExtend', wantCol, need: needP,
                        perpNeed: kr.n - sMax,
                      },
                    });
                    if (fast) return true;
                  }
                }
              }
              const jmp = slJump[b + d];
              if (srcPCap >= 0 && jmp > 0 && sMin + pMin + jmp > kr.n) {
                const cap = emitRayCap(kr, d, slMin[b + d]);
                if (cap) {
                  const kr2 = corral[srcPCap];
                  out.push({
                    sets: cap.sets,
                    info: {
                      corralIdx: ci, corralIdx2: srcPCap,
                      face: kr.f, face2: kr2.f, n: kr.n, n2: kr2.n,
                      dir: d, axis: axisName, mode: 'perpCap', wantCol, oppCol, f0: cap.f0,
                    },
                  });
                  if (fast) return true;
                }
              }
            }
          }
        }
        start = end + 1;
      }
    }
    return false;
  };

  if (processAxis(P._krMultiRow, true)) return out;
  processAxis(P._krMultiCol, false);
  return out;
}

function findCorralSeparate(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fast = !!(opts && opts.fast);
  const out = [];

  const processAxis = (groups, isRow) => {
    const posDir = isRow ? 1 : 2;
    const negDir = isRow ? 3 : 0;
    const perpA = isRow ? 0 : 1;
    const perpB = isRow ? 2 : 3;
    const axisName = isRow ? 'row' : 'col';

    for (let gi = 0; gi < groups.length; gi++) {
      const line = groups[gi];
      const len = line.length;
      ensureLineScratch(len);
      const sides = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        const kr = corral[line[i]];
        const wantCol = resolvedCorralSide(kr, face);
        sides[i] = wantCol;
        const rs = wantCol !== 0
          ? corralRayStatsInto(kr, e, face, wantCol, RS0)
          : rayStatsInto(kr, e, null, RS0);
        const b = i * 4;
        slMin[b] = rs.minV[0]; slMin[b + 1] = rs.minV[1]; slMin[b + 2] = rs.minV[2]; slMin[b + 3] = rs.minV[3];
        slMax[b] = rs.maxV[0]; slMax[b + 1] = rs.maxV[1]; slMax[b + 2] = rs.maxV[2]; slMax[b + 3] = rs.maxV[3];
        slTotMax[i] = rs.totalMax;
      }

      for (let i = 0; i < len; i++) {
        const wantCol = sides[i];
        const oppCol = wantCol === FACE_IN ? FACE_OUT : wantCol === FACE_OUT ? FACE_IN : 0;
        const ciA = line[i];
        const krA = corral[ciA];
        const bA = i * 4;
        const aMinPos = slMin[bA + posDir], aMaxPos = slMax[bA + posDir];
        const aMinNeg = slMin[bA + negDir], aMaxNeg = slMax[bA + negDir];
        const aPerp = slMin[bA + perpA] + slMin[bA + perpB];

        let bestPosCap = aMaxPos, posBlocker = -1, posOverN = 0, posOverSpan = 0, posSame = false;
        for (let j = i + 1; j < len; j++) {
          const sj = sides[j];
          if (wantCol !== 0 && sj !== 0 && sj !== wantCol) continue;
          const ciB = line[j];
          const krB = corral[ciB];
          const dist = isRow ? (krB.c - krA.c) : (krB.r - krA.r);
          if (dist > aMaxPos) break;
          const bB = j * 4;
          const bMinNeg = slMin[bB + negDir], bMinPos = slMin[bB + posDir];
          const bPerp = slMin[bB + perpA] + slMin[bB + perpB];
          const minSpan = (dist + 1) + aMinNeg + bMinPos;
          const spanA = minSpan + aPerp, spanB = minSpan + bPerp;
          if (spanA > krA.n || spanB > krB.n) {
            const sameSide = wantCol !== 0 && sj === wantCol;
            const cap = dist - (sameSide ? 2 : 1) - bMinNeg;
            if (cap < 0) break; // inconsistent state
            if (cap < bestPosCap) {
              bestPosCap = cap;
              posBlocker = ciB;
              posSame = sameSide;
              if (spanB > krB.n && (spanA <= krA.n || krB.n <= krA.n)) {
                posOverN = krB.n; posOverSpan = spanB;
              } else {
                posOverN = krA.n; posOverSpan = spanA;
              }
            }
          }
        }

        let bestNegCap = aMaxNeg, negBlocker = -1, negOverN = 0, negOverSpan = 0, negSame = false;
        for (let j = i - 1; j >= 0; j--) {
          const sj = sides[j];
          if (wantCol !== 0 && sj !== 0 && sj !== wantCol) continue;
          const ciB = line[j];
          const krB = corral[ciB];
          const dist = isRow ? (krA.c - krB.c) : (krA.r - krB.r);
          if (dist > aMaxNeg) break;
          const bB = j * 4;
          const bMinNeg = slMin[bB + negDir], bMinPos = slMin[bB + posDir];
          const bPerp = slMin[bB + perpA] + slMin[bB + perpB];
          const minSpan = (dist + 1) + bMinNeg + aMinPos;
          const spanA = minSpan + aPerp, spanB = minSpan + bPerp;
          if (spanA > krA.n || spanB > krB.n) {
            const sameSide = wantCol !== 0 && sj === wantCol;
            const cap = dist - (sameSide ? 2 : 1) - bMinPos;
            if (cap < 0) break;
            if (cap < bestNegCap) {
              bestNegCap = cap;
              negBlocker = ciB;
              negSame = sameSide;
              if (spanB > krB.n && (spanA <= krA.n || krB.n <= krA.n)) {
                negOverN = krB.n; negOverSpan = spanB;
              } else {
                negOverN = krA.n; negOverSpan = spanA;
              }
            }
          }
        }

        if (bestPosCap === aMaxPos && bestNegCap === aMaxNeg) continue;
        if (bestPosCap < aMinPos || bestNegCap < aMinNeg) continue;
        const tightTotalMax = slTotMax[i] - (aMaxPos - bestPosCap) - (aMaxNeg - bestNegCap);
        if (tightTotalMax < krA.n) continue;

        // 1. Exact gap square (same resolved side) or separating fence (unresolved gray)
        if (posBlocker >= 0 && bestPosCap === aMinPos) {
          const krB = corral[posBlocker];
          if (posSame) {
            const f0 = krA.rayFaces[posDir][bestPosCap];
            if (f0 !== undefined && face[f0] === 0) {
              const sets = [];
              pushCorralFaceSet(P, face, f0, oppCol, sets);
              out.push({
                sets,
                info: {
                  corralIdx: ciA, corralIdx2: posBlocker,
                  face: krA.f, face2: krB.f, n: krA.n, n2: krB.n,
                  dir: posDir, blockDir: posDir, axis: axisName,
                  mode: 'gap', cap: bestPosCap, overN: posOverN, minSpan: posOverSpan,
                  wantCol, oppCol, f0,
                },
              });
              if (fast) return true;
            }
          } else {
            const x = krA.rays[posDir][bestPosCap];
            if (x !== undefined && x >= 0 && e[x] === E_UNKNOWN) {
              out.push({
                sets: [['e', x, E_ON]],
                info: {
                  corralIdx: ciA, corralIdx2: posBlocker,
                  face: krA.f, face2: krB.f, n: krA.n, n2: krB.n,
                  dir: posDir, blockDir: posDir, axis: axisName,
                  mode: 'cap', cap: bestPosCap, overN: posOverN, minSpan: posOverSpan, wantCol,
                },
              });
              if (fast) return true;
            }
          }
        }
        if (negBlocker >= 0 && bestNegCap === aMinNeg) {
          const krB = corral[negBlocker];
          if (negSame) {
            const f0 = krA.rayFaces[negDir][bestNegCap];
            if (f0 !== undefined && face[f0] === 0) {
              const sets = [];
              pushCorralFaceSet(P, face, f0, oppCol, sets);
              out.push({
                sets,
                info: {
                  corralIdx: ciA, corralIdx2: negBlocker,
                  face: krA.f, face2: krB.f, n: krA.n, n2: krB.n,
                  dir: negDir, blockDir: negDir, axis: axisName,
                  mode: 'gap', cap: bestNegCap, overN: negOverN, minSpan: negOverSpan,
                  wantCol, oppCol, f0,
                },
              });
              if (fast) return true;
            }
          } else {
            const x = krA.rays[negDir][bestNegCap];
            if (x !== undefined && x >= 0 && e[x] === E_UNKNOWN) {
              out.push({
                sets: [['e', x, E_ON]],
                info: {
                  corralIdx: ciA, corralIdx2: negBlocker,
                  face: krA.f, face2: krB.f, n: krA.n, n2: krB.n,
                  dir: negDir, blockDir: negDir, axis: axisName,
                  mode: 'cap', cap: bestNegCap, overN: negOverN, minSpan: negOverSpan, wantCol,
                },
              });
              if (fast) return true;
            }
          }
        }

        // 2. Forced extension in another direction -> shade ALL blank squares (or E_OFF for unresolved gray)
        for (let d = 0; d < 4; d++) {
          const mMax = d === posDir ? bestPosCap : d === negDir ? bestNegCap : slMax[bA + d];
          const need = krA.n - (tightTotalMax - mMax);
          if (need <= slMin[bA + d]) continue;
          let blk = -1, blk2 = -1;
          if (d === posDir) {
            blk = negBlocker;
          } else if (d === negDir) {
            blk = posBlocker;
          } else if (posBlocker >= 0 && negBlocker >= 0) {
            const needPosOnly = krA.n - (slTotMax[i] - (aMaxPos - bestPosCap) - mMax);
            const needNegOnly = krA.n - (slTotMax[i] - (aMaxNeg - bestNegCap) - mMax);
            if (needPosOnly >= need) blk = posBlocker;
            else if (needNegOnly >= need) blk = negBlocker;
            else if (aMaxNeg - bestNegCap > aMaxPos - bestPosCap) { blk = negBlocker; blk2 = posBlocker; }
            else { blk = posBlocker; blk2 = negBlocker; }
          } else {
            blk = posBlocker >= 0 ? posBlocker : negBlocker;
          }
          if (blk < 0) continue;
          const blkDir = blk === posBlocker ? posDir : negDir;
          const blkCap = blk === posBlocker ? bestPosCap : bestNegCap;
          const blkOverN = blk === posBlocker ? posOverN : negOverN;
          const blkOverSpan = blk === posBlocker ? posOverSpan : negOverSpan;
          const sets = [];
          if (wantCol !== 0) {
            const rFaces = krA.rayFaces[d];
            const seenHole = P.hasVoids ? new Set() : null;
            for (let s = 0; s < need; s++) pushCorralFaceSet(P, face, rFaces[s], wantCol, sets, seenHole);
          } else {
            const ray = krA.rays[d];
            for (let s = 0; s < need; s++) {
              const x = ray[s];
              if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
            }
          }
          if (!sets.length) continue;
          const krB = corral[blk];
          const oppDir = d ^ 2;
          const oppMax = oppDir === posDir ? bestPosCap : oppDir === negDir ? bestNegCap : slMax[bA + oppDir];
          const extraBlk = blk2 >= 0 ? {
            corralIdx3: blk2,
            face3: corral[blk2].f,
            n3: corral[blk2].n,
            blockDir2: blk2 === posBlocker ? posDir : negDir,
            cap2: blk2 === posBlocker ? bestPosCap : bestNegCap,
          } : {};
          out.push({
            sets,
            info: {
              corralIdx: ciA, corralIdx2: blk,
              face: krA.f, face2: krB.f, n: krA.n, n2: krB.n,
              dir: d, blockDir: blkDir, axis: axisName,
              mode: 'extend', need, cap: blkCap, overN: blkOverN, minSpan: blkOverSpan,
              oppDir, oppMax, wantCol, ...extraBlk,
            },
          });
          if (fast) return true;
        }
      }
    }
    return false;
  };

  if (processAxis(P._krMultiRow, true)) return out;
  processAxis(P._krMultiCol, false);
  return out;
}

/**
 * Hard Rule: Corral Combined Axis Cap (`corralAxisCap`).
 * Two collinear same-side Corral clues A & B that CAN connect still unconditionally bound A's total
 * reach along their shared axis:
 *   - If A connects to B: `vis_toward(A) + vis_opp(A) <= krB.n - 1 - bPerp`
 *   - If A does not connect to B: `vis_toward(A) <= dist - 2 - bMinToward`, so
 *     `vis_toward(A) + vis_opp(A) <= (dist - 2 - bMinToward) + aMaxOpp`
 * Taking `combCap = max(branch1, branch2)` bounds A's axis reach in BOTH branches and forces
 * perpendicular (or opposite-axis) blank squares to shade as `wantCol`.
 */
function findCorralAxisCap(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fast = !!(opts && opts.fast);
  const out = [];

  const processAxis = (groups, isRow) => {
    const posDir = isRow ? 1 : 2;
    const negDir = isRow ? 3 : 0;
    const perpA = isRow ? 0 : 1;
    const perpB = isRow ? 2 : 3;
    const axisName = isRow ? 'row' : 'col';

    for (let gi = 0; gi < groups.length; gi++) {
      const line = groups[gi];
      const len = line.length;
      ensureLineScratch(len);
      const sides = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        const kr = corral[line[i]];
        const wantCol = resolvedCorralSide(kr, face);
        sides[i] = wantCol;
        const rs = wantCol !== 0
          ? corralRayStatsInto(kr, e, face, wantCol, RS0)
          : rayStatsInto(kr, e, null, RS0);
        const b = i * 4;
        slMin[b] = rs.minV[0]; slMin[b + 1] = rs.minV[1]; slMin[b + 2] = rs.minV[2]; slMin[b + 3] = rs.minV[3];
        slMax[b] = rs.maxV[0]; slMax[b + 1] = rs.maxV[1]; slMax[b + 2] = rs.maxV[2]; slMax[b + 3] = rs.maxV[3];
      }

      for (let i = 0; i < len; i++) {
        const wantCol = sides[i];
        const ciA = line[i];
        const krA = corral[ciA];
        const bA = i * 4;
        const aMaxPos = slMax[bA + posDir], aMaxNeg = slMax[bA + negDir];
        const aMaxPerpA = slMax[bA + perpA], aMaxPerpB = slMax[bA + perpB];
        const aMinPerpA = slMin[bA + perpA], aMinPerpB = slMin[bA + perpB];
        const aPerp = aMinPerpA + aMinPerpB;
        const naiveAxis = aMaxPos + aMaxNeg;

        const emitRayExtend = (dir, need) => {
          const sets = [];
          if (wantCol !== 0) {
            const rFaces = krA.rayFaces[dir];
            const seenHole = P.hasVoids ? new Set() : null;
            for (let s = 0; s < need; s++) pushCorralFaceSet(P, face, rFaces[s], wantCol, sets, seenHole);
          } else {
            const ray = krA.rays[dir];
            for (let s = 0; s < need; s++) {
              const x = ray[s];
              if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
            }
          }
          return sets;
        };

        const testPartner = (j, tDir, oDir, dist) => {
          const sj = sides[j];
          if (wantCol !== 0 && sj !== 0 && sj !== wantCol) return false;
          const aMaxT = slMax[bA + tDir];
          if (dist > aMaxT) return false;
          const ciB = line[j];
          const krB = corral[ciB];
          const bB = j * 4;
          const bMinToward = slMin[bB + oDir];
          const bMinFar = slMin[bB + tDir];
          const bPerp = slMin[bB + perpA] + slMin[bB + perpB];
          const aMinO = slMin[bA + oDir], aMaxO = slMax[bA + oDir];

          // Skip pairs that cannot connect at all (handled cleanly by corralSeparate)
          const minSpan = (dist + 1) + aMinO + bMinFar;
          if (minSpan + aPerp > krA.n || minSpan + bPerp > krB.n) return false;

          // 1. Two-branch combined axis cap -> perpendicular extension
          const sameSide = wantCol !== 0 && sj === wantCol;
          const connAxis = krB.n - 1 - bPerp;
          const discCap = dist - (sameSide ? 2 : 1) - bMinToward;
          const combCap = discCap < 0 ? connAxis : Math.max(connAxis, discCap + aMaxO);
          if (combCap < naiveAxis) {
            const perpDirs = [perpA, perpB];
            for (let pi = 0; pi < 2; pi++) {
              const d = perpDirs[pi];
              const od = perpDirs[pi ^ 1];
              const need = krA.n - (1 + combCap + slMax[bA + od]);
              if (need <= slMin[bA + d]) continue;
              const sets = emitRayExtend(d, need);
              if (!sets.length) continue;
              out.push({
                sets,
                info: {
                  corralIdx: ciA, corralIdx2: ciB,
                  face: krA.f, face2: krB.f, n: krA.n, n2: krB.n,
                  dir: d, blockDir: tDir, axis: axisName,
                  combCap, need, wantCol, mode: 'axisPerp',
                },
              });
              if (fast) return true;
            }
          }

          // 2. Single-direction connected cap on toward-ray -> opposite-axis extension
          const capToward = krB.n - 1 - bPerp - aMinO;
          if (capToward < aMaxT) {
            const needO = krA.n - (1 + capToward + aMaxPerpA + aMaxPerpB);
            if (needO > aMinO) {
              const sets = emitRayExtend(oDir, needO);
              if (sets.length) {
                out.push({
                  sets,
                  info: {
                    corralIdx: ciA, corralIdx2: ciB,
                    face: krA.f, face2: krB.f, n: krA.n, n2: krB.n,
                    dir: oDir, blockDir: tDir, axis: axisName,
                    combCap: capToward + aMinO, capToward, need: needO, wantCol, mode: 'towardOpp',
                  },
                });
                if (fast) return true;
              }
            }
          }
          return false;
        };

        for (let j = i + 1; j < len; j++) {
          const dist = isRow ? (corral[line[j]].c - krA.c) : (corral[line[j]].r - krA.r);
          if (dist > aMaxPos) break;
          if (testPartner(j, posDir, negDir, dist) && fast) return true;
        }
        for (let j = i - 1; j >= 0; j--) {
          const dist = isRow ? (krA.c - corral[line[j]].c) : (krA.r - corral[line[j]].r);
          if (dist > aMaxNeg) break;
          if (testPartner(j, negDir, posDir, dist) && fast) return true;
        }
      }
    }
    return false;
  };

  if (processAxis(P._krMultiRow, true)) return out;
  processAxis(P._krMultiCol, false);
  return out;
}

// Reusable zero-GC scratch buffers for findCorralCorridor & findCorralCapPinch
let ccOnDeg = new Uint8Array(0);
let ccIsCorr = new Uint8Array(0);
let ccVisited = new Uint8Array(0);
let ccEx0 = new Int32Array(0);
let ccNb0 = new Int32Array(0);
let ccEx1 = new Int32Array(0);
let ccNb1 = new Int32Array(0);
let ccDirty = new Uint8Array(0);
let cpSeenKey = new Int32Array(0);
let cpSeenSeq = 0;
let cpEdgeVis = new Int32Array(0);
let cpVisSeq = 0;
let cpChecked = new Int32Array(0);
let cpChkSeq = 0;
let cpTouchedMark = new Int32Array(0);
let cpTouchedList = new Int32Array(0);
let cpTchSeq = 0;
const cpPair2 = [0, 0];

function ensureCorralHotScratch(N, E, K) {
  if (ccOnDeg.length < N) {
    ccOnDeg = new Uint8Array(N);
    ccIsCorr = new Uint8Array(N);
    ccVisited = new Uint8Array(N);
    ccEx0 = new Int32Array(N);
    ccNb0 = new Int32Array(N);
    ccEx1 = new Int32Array(N);
    ccNb1 = new Int32Array(N);
  }
  if (ccDirty.length < K) {
    ccDirty = new Uint8Array(K);
    cpChecked = new Int32Array(K);
    cpTouchedMark = new Int32Array(K);
    cpTouchedList = new Int32Array(K);
    cpChkSeq = 0;
    cpTchSeq = 0;
  }
  if (cpEdgeVis.length < E) {
    cpEdgeVis = new Int32Array(E);
    cpSeenKey = new Int32Array(E * 3);
    cpVisSeq = 0;
    cpSeenSeq = 0;
  }
}

/**
 * Hard Rule: Corral Forced Corridor (`corralCorridor`).
 * A chain (or ring) of empty 2-exit vertices couples all of its edges to take the same state
 * (all E_ON or all E_OFF). If setting the whole corridor E_OFF overshoots a Corral clue
 * (or breaks collinear clue separation), the entire corridor must be E_ON; if setting it E_ON
 * starves a Corral clue (or splits adjacent Corral clues), the entire corridor must be E_OFF.
 */
function findCorralCorridor(P, st) {
  if (!P.hasCorral) return [];
  const { N, numEdges, ed, nb, corral, _ekOff: ekOff, _ekData: ekData, faceEdges: fe, corralAt } = P;
  const fr = P.rows - 1, fc = P.cols - 1;
  const e = st.e, cell = st.cell;
  const K = corral.length;
  ensureCorralHotScratch(N, numEdges, K);

  const onDeg = ccOnDeg;
  computeCorralOnDeg(P, e, onDeg);

  const isCorr = ccIsCorr;
  isCorr.fill(0, 0, N);
  for (let i = 0; i < N; i++) {
    if (cell[i] !== UNKNOWN || onDeg[i] !== 0) continue;
    const i4 = i * 4;
    let e0 = -1, n0 = -1, e1 = -1, n1 = -1, cnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const v = nb[i4 + d];
      if (cell[v] === OFF || onDeg[v] >= 2) continue;
      if (cnt === 0) { e0 = x; n0 = v; }
      else if (cnt === 1) { e1 = x; n1 = v; }
      cnt++;
    }
    if (cnt === 2) {
      isCorr[i] = 1;
      ccEx0[i] = e0; ccNb0[i] = n0;
      ccEx1[i] = e1; ccNb1[i] = n1;
    }
  }

  const visited = ccVisited;
  visited.fill(0, 0, N);
  const dirty = ccDirty;
  dirty.fill(0, 0, K);
  const out = [];

  for (let start = 0; start < N; start++) {
    if (!isCorr[start] || visited[start]) continue;
    const walk = (firstEdge, firstNbr) => {
      const cells = [], edges = [firstEdge];
      let prev = start, cur = firstNbr;
      while (isCorr[cur]) {
        if (cur === start) return { closed: true, cells, edges };
        visited[cur] = 1;
        cells.push(cur);
        const takeB = ccNb0[cur] === prev;
        edges.push(takeB ? ccEx1[cur] : ccEx0[cur]);
        prev = cur;
        cur = takeB ? ccNb1[cur] : ccNb0[cur];
      }
      return { closed: false, cells, edges };
    };
    visited[start] = 1;
    const w1 = walk(ccEx0[start], ccNb0[start]);
    let cells, edges;
    if (w1.closed) {
      cells = [start, ...w1.cells];
      edges = w1.edges;
    } else {
      const w2 = walk(ccEx1[start], ccNb1[start]);
      cells = [...w1.cells.reverse(), start, ...w2.cells];
      edges = [...w1.edges.reverse(), ...w2.edges];
    }
    if (edges.length < 2) continue;

    // Gather Corral clues touched by any edge of this corridor
    const touched = [];
    for (let i = 0; i < edges.length; i++) {
      const x = edges[i];
      for (let j = ekOff[x], end = ekOff[x + 1]; j < end; j++) {
        const ci = ekData[j];
        if (!dirty[ci]) { dirty[ci] = 1; touched.push(ci); }
      }
    }
    if (!touched.length) continue;

    // 1. Test corridor = ALL E_OFF
    for (let i = 0; i < edges.length; i++) e[edges[i]] = E_OFF;
    let offHit = null;
    for (let ti = 0; ti < touched.length; ti++) {
      const ci = touched[ti];
      const kr = corral[ci];
      if (hasInsideBorderOff(P, kr, e, st.face)) {
        offHit = { corralIdx: ci, face: kr.f, n: kr.n, mode: 'border' };
        break;
      }
      const rs = rayStatsInto(kr, e, null, RS0);
      if (rs.totalMin > kr.n) {
        offHit = { corralIdx: ci, face: kr.f, n: kr.n, got: rs.totalMin, mode: 'overshoot' };
        break;
      }
    }
    if (!offHit && !scanSeparateCorral(P, e, null, dirty, null)) {
      const ci0 = touched[0];
      offHit = { corralIdx: ci0, face: corral[ci0].f, n: corral[ci0].n, mode: 'separate' };
    }
    for (let i = 0; i < edges.length; i++) e[edges[i]] = E_UNKNOWN;

    if (offHit) {
      for (let ti = 0; ti < touched.length; ti++) dirty[touched[ti]] = 0;
      out.push({
        sets: edges.map((x) => ['e', x, E_ON]),
        info: { ...offHit, cells, edges, val: E_ON },
      });
      continue;
    }

    // 2. Test corridor = ALL E_ON
    for (let i = 0; i < edges.length; i++) e[edges[i]] = E_ON;
    let onHit = null;
    for (let ti = 0; ti < touched.length; ti++) {
      const ci = touched[ti];
      const kr = corral[ci];
      const s1 = corralSideOf(kr, st.face);
      if (s1 !== 'G') {
        const f4 = kr.f * 4;
        for (let d = 0; d < 4; d++) {
          const bx = fe[f4 + d];
          if (bx < 0 || e[bx] !== E_ON) continue;
          const nr = kr.r + DR[d], nc = kr.c + DC[d];
          if (nr >= 0 && nr < fr && nc >= 0 && nc < fc) {
            const ci2 = corralAt[nr * fc + nc];
            if (ci2 >= 0 && corralSideOf(corral[ci2], st.face) === s1) {
              onHit = { corralIdx: ci, face: kr.f, n: kr.n, mode: 'split' };
              break;
            }
          }
        }
      }
      if (onHit) break;
      const rs = rayStatsInto(kr, e, null, RS0);
      if (rs.totalMax < kr.n) {
        onHit = { corralIdx: ci, face: kr.f, n: kr.n, max: rs.totalMax, mode: 'starve' };
        break;
      }
    }
    for (let i = 0; i < edges.length; i++) e[edges[i]] = E_UNKNOWN;
    for (let ti = 0; ti < touched.length; ti++) dirty[touched[ti]] = 0;

    if (onHit) {
      const sets = [];
      for (const c of cells) sets.push(['c', c, OFF]);
      for (const x of edges) sets.push(['e', x, E_OFF]);
      out.push({ sets, info: { ...onHit, cells, edges, val: E_OFF } });
    }
  }
  return out;
}

/**
 * Hard Rule: Corral Cap Pinch (`corralCapPinch`).
 * Two 1-step cap-collision patterns around Corral clues:
 *  - `doubleCap`: crossing out a frontier ray edge `x` of clue A forces A to close off
 *    one or more caps whose degree-2 corner(s) cross out exits that break another clue B
 *    (or strand/overfill a corner) -> `x = E_ON`.
 *  - `capCollision` / `deadEndPinch`: drawing an edge `y` at a degree-1 vertex crosses out
 *    its other exit(s) (and any 1-hop dead end), either directly overshooting a clue or
 *    forcing clue A to close a cap that meets `y` / another line at degree 2 and breaks clue B
 *    -> `y = E_OFF`.
 */
function findCorralCapPinch(P, st) {
  if (!P.hasCorral) return [];
  const { N, numEdges, ed, nb, edgeA, edgeB, corral, _ekOff: ekOff, _ekData: ekData } = P;
  const e = st.e, cell = st.cell;
  const K = corral.length;
  ensureCorralHotScratch(N, numEdges, K);

  const baseDeg = ccOnDeg;
  computeCorralOnDeg(P, e, baseDeg);

  const out = [];
  const seenStamp = ++cpSeenSeq;
  if (seenStamp >= 0x7fffffff) { cpSeenKey.fill(0); cpSeenSeq = 1; }
  const seenTag = cpSeenSeq;
  const undo = [];
  const degDeltas = [];
  const setTemp = (x, val) => {
    if (e[x] !== E_UNKNOWN) return false;
    e[x] = val;
    undo.push(x);
    if (val === E_ON) {
      const a = edgeA[x], b = edgeB[x];
      baseDeg[a]++; baseDeg[b]++;
      degDeltas.push(a, b);
    }
    return true;
  };
  const restore = () => {
    while (degDeltas.length) baseDeg[degDeltas.pop()]--;
    while (undo.length) e[undo.pop()] = E_UNKNOWN;
  };

  // Helper: check if any vertex in `verts` exceeded degree 2 or became stranded, and apply
  // `fullCell` at any newly degree-2 vertex, returning `{ broke, extraOff }`.
  const propagateVerts = (verts, extraOff) => {
    for (let i = 0; i < verts.length; i++) {
      const v = verts[i];
      const dOn = baseDeg[v];
      if (dOn > 2) return { kind: 'branch', vert: v };
      const v4 = v * 4;
      if (dOn === 2) {
        for (let d = 0; d < 4; d++) {
          const ux = ed[v4 + d];
          if (ux >= 0 && e[ux] === E_UNKNOWN) {
            setTemp(ux, E_OFF);
            extraOff.push(ux);
          }
        }
      } else if (dOn === 1 || cell[v] === LOOP) {
        let avail = dOn;
        for (let d = 0; d < 4; d++) {
          const ux = ed[v4 + d];
          if (ux >= 0 && e[ux] === E_UNKNOWN && cell[nb[v4 + d]] !== OFF && baseDeg[nb[v4 + d]] < 2) avail++;
        }
        if (avail < 2) return { kind: 'stranded', vert: v };
      }
    }
    return null;
  };

  const checkCorralsTouchedBy = (edgesList) => {
    let chkTag = ++cpChkSeq;
    if (chkTag >= 0x7fffffff) { cpChecked.fill(0); chkTag = cpChkSeq = 1; }
    for (let i = 0; i < edgesList.length; i++) {
      const ox = edgesList[i];
      for (let j = ekOff[ox], end = ekOff[ox + 1]; j < end; j++) {
        const ci = ekData[j];
        if (cpChecked[ci] === chkTag) continue;
        cpChecked[ci] = chkTag;
        const kr = corral[ci];
        if (hasInsideBorderOff(P, kr, e, st.face)) {
          return { kind: 'border', ci, face: kr.f, n: kr.n };
        }
        const rs = rayStatsInto(kr, e, null, RS0);
        if (rs.totalMin > kr.n) return { kind: 'overshoot', ci, face: kr.f, n: kr.n, got: rs.totalMin };
      }
    }
    return null;
  };

  // Mode A: doubleCap / capStrand (x = E_OFF on clue A's frontier -> A caps -> corner breaks clue B or strands)
  const frontEdges = [-1, -1, -1, -1];
  for (let ciA = 0; ciA < K; ciA++) {
    const krA = corral[ciA];
    const rs0 = rayStatsInto(krA, e, null, RS0);
    if (rs0.totalMin > krA.n || rs0.totalMax < krA.n) continue;
    for (let d = 0; d < 4; d++) {
      const fx = krA.rays[d][rs0.minV[d]];
      frontEdges[d] = fx === undefined ? -1 : fx;
    }
    for (let d = 0; d < 4; d++) {
      const x = frontEdges[d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      if (cpSeenKey[x * 3 + E_ON] === seenTag) continue;

      setTemp(x, E_OFF);
      const rs1 = rayStatsInto(krA, e, null, RS1);
      let hit = null;
      if (rs1.totalMin <= krA.n) {
        const caps = [];
        const capVerts = [];
        for (let d2 = 0; d2 < 4; d2++) {
          if (d2 === d) continue;
          if (rs1.jump[d2] > 0 && rs1.totalMin + rs1.jump[d2] > krA.n) {
            const z = krA.rays[d2][rs1.minV[d2]];
            if (z !== undefined && z >= 0 && e[z] === E_UNKNOWN) {
              setTemp(z, E_ON);
              caps.push(z);
              capVerts.push(edgeA[z], edgeB[z]);
            }
          }
        }
        if (caps.length) {
          const extraOff = [];
          const vBroke = propagateVerts(capVerts, extraOff);
          if (vBroke) {
            hit = { edge: x, corralIdx: ciA, face: krA.f, n: krA.n, vert: vBroke.vert, mode: vBroke.kind };
          } else if (extraOff.length) {
            const cBroke = checkCorralsTouchedBy(extraOff);
            if (cBroke) {
              hit = {
                edge: x, corralIdx: ciA, face: krA.f, n: krA.n,
                corralIdx2: cBroke.ci, face2: cBroke.face, n2: cBroke.n,
                got: cBroke.got, mode: 'doubleCap',
              };
            }
          }
        }
      }
      restore();
      if (hit) {
        cpSeenKey[x * 3 + E_ON] = seenTag;
        out.push({ sets: [['e', x, E_ON]], info: hit });
      }
    }
  }

  // Mode B: capCollision & deadEndPinch (y = E_ON at deg-1 vertex -> forcedOff (+ 1-hop deadEnd) -> breaks clue or triggers cap collision)
  let visTag = ++cpVisSeq;
  if (visTag >= 0x7fffffff) { cpEdgeVis.fill(0); visTag = cpVisSeq = 1; }
  for (let v = 0; v < N; v++) {
    if (baseDeg[v] !== 1) continue;
    const v4 = v * 4;
    for (let d = 0; d < 4; d++) {
      const y = ed[v4 + d];
      if (y < 0 || e[y] !== E_UNKNOWN || cpEdgeVis[y] === visTag) continue;
      cpEdgeVis[y] = visTag;
      if (cpSeenKey[y * 3 + E_OFF] === seenTag) continue;

      setTemp(y, E_ON);
      const forcedOff = [];
      cpPair2[0] = edgeA[y]; cpPair2[1] = edgeB[y];
      const vBroke0 = propagateVerts(cpPair2, forcedOff);
      let hit = null;
      if (!vBroke0 && forcedOff.length) {
        // 1-hop dead-end cascade from forcedOff
        const deadOff = [];
        for (let fi = 0; fi < forcedOff.length; fi++) {
          const ox = forcedOff[fi];
          const oa = edgeA[ox], ob = edgeB[ox];
          for (let wi = 0; wi < 2; wi++) {
            const w = wi === 0 ? oa : ob;
            if (cell[w] !== UNKNOWN || baseDeg[w] !== 0) continue;
            const w4 = w * 4;
            let lastX = -1, uCnt = 0;
            for (let wd = 0; wd < 4; wd++) {
              const ux = ed[w4 + wd];
              if (ux >= 0 && e[ux] === E_UNKNOWN && cell[nb[w4 + wd]] !== OFF && baseDeg[nb[w4 + wd]] < 2) {
                lastX = ux; uCnt++;
              }
            }
            if (uCnt === 1 && lastX >= 0) {
              setTemp(lastX, E_OFF);
              deadOff.push(lastX);
            }
          }
        }
        if (deadOff.length) {
          const dBroke = checkCorralsTouchedBy(deadOff);
          if (dBroke) {
            hit = { edge: y, corralIdx: dBroke.ci, face: dBroke.face, n: dBroke.n, got: dBroke.got, mode: 'deadEndPinch' };
          }
        }
        // 2-step pocket pinch: if forcedOff/deadOff leaves a degree-1 vertex `u` with only 1 available exit,
        // drawing that forced exit closes its far vertex to degree 2 and may open a Corral sightline past `n`.
        if (!hit) {
          const candOff = deadOff.length ? [...forcedOff, ...deadOff] : forcedOff;
          const markLen = undo.length;
          const degMark = degDeltas.length;
          const pocketOff = [];
          let pocketVert = -1;
          let pocketBroke = false;
          for (let ci = 0; ci < candOff.length && !pocketBroke; ci++) {
            const ox = candOff[ci];
            const oa = edgeA[ox], ob = edgeB[ox];
            for (let ui = 0; ui < 2 && !pocketBroke; ui++) {
              const u = ui === 0 ? oa : ob;
              if (cell[u] === OFF || baseDeg[u] !== 1) continue;
              const u4 = u * 4;
              let lastX = -1, uCnt = 0;
              for (let ud = 0; ud < 4; ud++) {
                const ux = ed[u4 + ud];
                if (ux >= 0 && e[ux] === E_UNKNOWN && cell[nb[u4 + ud]] !== OFF && baseDeg[nb[u4 + ud]] < 2) {
                  lastX = ux; uCnt++;
                }
              }
              if (uCnt === 1 && lastX >= 0) {
                setTemp(lastX, E_ON);
                if (pocketVert < 0) pocketVert = u;
                cpPair2[0] = edgeA[lastX]; cpPair2[1] = edgeB[lastX];
                const vB = propagateVerts(cpPair2, pocketOff);
                if (vB) pocketBroke = true;
              }
            }
          }
          if (!pocketBroke && pocketOff.length) {
            const pBroke = checkCorralsTouchedBy(pocketOff);
            if (pBroke) {
              hit = {
                edge: y, corralIdx: pBroke.ci, face: pBroke.face, n: pBroke.n,
                got: pBroke.got, vert: pocketVert, border: pBroke.kind === 'border',
                mode: 'pocketPinch',
              };
            }
          }
          while (degDeltas.length > degMark) baseDeg[degDeltas.pop()]--;
          while (undo.length > markLen) e[undo.pop()] = E_UNKNOWN;
        }
        if (!hit) {
          const allOff = deadOff.length ? [...forcedOff, ...deadOff] : forcedOff;
          let tchTag = ++cpTchSeq;
          if (tchTag >= 0x7fffffff) { cpTouchedMark.fill(0); tchTag = cpTchSeq = 1; }
          let nTouched = 0;
          for (let i = 0; i < allOff.length; i++) {
            const ox = allOff[i];
            for (let j = ekOff[ox], end = ekOff[ox + 1]; j < end; j++) {
              const ci = ekData[j];
              if (cpTouchedMark[ci] !== tchTag) {
                cpTouchedMark[ci] = tchTag;
                cpTouchedList[nTouched++] = ci;
              }
            }
          }
          for (let ti = 0; ti < nTouched; ti++) {
            const ciA = cpTouchedList[ti];
            const krA = corral[ciA];
            const rs1 = rayStatsInto(krA, e, null, RS1);
            if (rs1.totalMin > krA.n) continue; // already handled by corralWallCap
            const caps = [];
            const capVerts = [];
            const markLen = undo.length;
            const degMark = degDeltas.length;
            for (let d2 = 0; d2 < 4; d2++) {
              if (rs1.jump[d2] > 0 && rs1.totalMin + rs1.jump[d2] > krA.n) {
                const z = krA.rays[d2][rs1.minV[d2]];
                if (z !== undefined && z >= 0 && e[z] === E_UNKNOWN) {
                  setTemp(z, E_ON);
                  caps.push(z);
                  capVerts.push(edgeA[z], edgeB[z]);
                }
              }
            }
            if (caps.length) {
              const extraOff = [];
              const vBroke = propagateVerts(capVerts, extraOff);
              if (vBroke) {
                hit = { edge: y, corralIdx: ciA, face: krA.f, n: krA.n, vert: vBroke.vert, mode: 'capCollisionStrand' };
              } else if (extraOff.length) {
                const cBroke = checkCorralsTouchedBy(extraOff);
                if (cBroke) {
                  hit = {
                    edge: y, corralIdx: ciA, face: krA.f, n: krA.n,
                    corralIdx2: cBroke.ci, face2: cBroke.face, n2: cBroke.n,
                    got: cBroke.got, mode: 'capCollision',
                  };
                }
              }
            }
            while (degDeltas.length > degMark) baseDeg[degDeltas.pop()]--;
            while (undo.length > markLen) e[undo.pop()] = E_UNKNOWN;
            if (hit) break;
          }
        }
      }
      restore();
      if (hit) {
        cpSeenKey[y * 3 + E_OFF] = seenTag;
        out.push({ sets: [['e', y, E_OFF]], info: hit });
      }
    }
  }

  return out;
}

const CORRAL_RULES = [
  {
    id: 'corralEdge',
    tier: 'Beginner',
    weight: 2,
    find: findCorralEdge,
    label: 'a Corral number sits strictly inside (or outside) the loop, forcing its outer border edges and edges between adjacent clues',
  },
  {
    id: 'corralExact',
    tier: 'Beginner',
    weight: 3,
    find: findCorralExact,
    label: 'a Corral number with only its exact count of reachable squares left must shade all of them to match its side',
  },
  {
    id: 'corralBound',
    tier: 'Beginner',
    weight: 4,
    find: findCorralBound,
    label: 'a Corral number must shade forced squares along any direction needed to reach its count, and draw fences to close off once it already sees its full count',
  },
  {
    id: 'corralOvershoot',
    tier: 'Beginner',
    weight: 5,
    find: findCorralOvershoot,
    label: 'shading a blank square along a Corral clue’s sightline would connect into already-matching squares and overshoot its count, so that square must be shaded the opposite side',
  },
  {
    id: 'corralGraySide',
    tier: 'Medium',
    weight: 11,
    find: findCorralGraySide,
    label: 'a gray Corral clue can only satisfy its count on one side of the loop (Inside or Outside), forcing it to be shaded that side',
  },
  {
    id: 'corralSameLine',
    tier: 'Medium',
    weight: 13,
    find: findCorralSameLine,
    label: 'two Corral numbers seeing each other along a row or column share that sightline span, forcing shading in their remaining directions',
  },
  {
    id: 'corralSeparate',
    tier: 'Hard',
    weight: 25,
    find: findCorralSeparate,
    label: 'two same-side Corral numbers in the same row or column cannot connect without overshooting, requiring an opposite-side gap square between them and forcing extensions elsewhere',
  },
  {
    id: 'corralWallCap',
    tier: 'Hard',
    weight: 27,
    find: findCorralWallCap,
    label: 'a segment giving a corner both of its loop segments would cross out its perpendicular edge(s) and make a Corral number see too many squares',
  },
  {
    id: 'corralAxisCap',
    tier: 'Hard',
    weight: 28,
    find: findCorralAxisCap,
    label: 'whether or not two collinear same-side Corral numbers connect, their combined axis reach is bounded, forcing shading in the perpendicular direction',
  },
  {
    id: 'corralCorridor',
    tier: 'Hard',
    weight: 32,
    find: findCorralCorridor,
    label: 'a forced corridor of two-exit corners must be all fence or all open, and one choice breaks a Corral number’s sightline',
  },
  {
    id: 'corralCapPinch',
    tier: 'Hard',
    weight: 42,
    find: findCorralCapPinch,
    label: 'a Corral number’s forced fence cap collides at a corner (or dead-end cascade) and breaks a neighboring Corral number',
  },
];

// ------------------------------------------------------------ imagine.js hooks

/** Fast contradiction detector for Corral inside imagine.js lookahead. */
export function corralContradiction(P, st, dirtyCorrals = null) {
  if (!P.hasCorral) return null;
  const e = st.e;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  const corralAt = P.corralAt;
  const corral = P.corral;

  for (let ci = 0; ci < corral.length; ci++) {
    if (dirtyCorrals && !dirtyCorrals[ci]) continue;
    const kr = corral[ci];
    const f4 = kr.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0) continue;
      const nr = kr.r + DR[d], nc = kr.c + DC[d];
      const need = directEdgeNeed(kr, nr, nc, fr, fc, faceExt, corralAt, corral);
      if (need && e[x] !== E_UNKNOWN && e[x] !== need) {
        if (nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc])) {
          return { kind: 'corralOutside', corralIdx: ci, face: kr.f, n: kr.n };
        }
        return { kind: 'corralSplit', corralIdx: ci, face: kr.f, face2: nr * fc + nc };
      }
    }
    const rs = rayStatsInto(kr, e, null, RS0);
    if (rs.totalMin > kr.n) return { kind: 'corralHigh', corralIdx: ci, face: kr.f, n: kr.n, got: rs.totalMin };
    if (rs.totalMax < kr.n) return { kind: 'corralLow', corralIdx: ci, face: kr.f, n: kr.n, max: rs.totalMax };
  }
  return null;
}

/** Find one easy Corral step inside imagine.js lookahead. */
export function findEasyCorralStep(P, st, tryEmit, dirtyCorrals = null) {
  if (!P.hasCorral) return null;
  const e = st.e;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  const corralAt = P.corralAt;
  const corral = P.corral;

  for (let ci = 0; ci < corral.length; ci++) {
    if (dirtyCorrals && !dirtyCorrals[ci]) continue;
    const kr = corral[ci];
    const f4 = kr.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const nr = kr.r + DR[d], nc = kr.c + DC[d];
      const need = directEdgeNeed(kr, nr, nc, fr, fc, faceExt, corralAt, corral);
      if (!need) continue;
      const isBorder = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
      const res = tryEmit(
        'corralEdge',
        [['e', x, need]],
        isBorder
          ? { corralIdx: ci, corralIdx2: -1, face: kr.f, val: need }
          : { corralIdx: ci, corralIdx2: corralAt[nr * fc + nc], face: kr.f, face2: nr * fc + nc, val: need },
      );
      if (res) return res;
    }
    const res = scanCorralBoundOne(ci, kr, e, false, (sets, info) => tryEmit('corralBound', sets, info));
    if (res) return res;
  }
  return null;
}

/** Find one Medium Corral step inside imagine.js lookahead (scoped to `dirtyCorrals` when provided). */
export function findMediumCorralStep(P, st, tryEmit, dirtyCorrals = null) {
  if (!P.hasCorral) return null;
  let emitted = null;
  if (P.hasGrayCorral) {
    const bp = buildBasicParity(P, st.e, false, true);
    if (!bp.conflict) {
      for (let ci = 0; ci < P.corral.length; ci++) {
        if (dirtyCorrals && !dirtyCorrals[ci]) continue;
        const hit = scanCorralGraySideOne(P, st.e, bp.outMask, ci, P.corral[ci], (sets, info) => tryEmit('corralGraySide', sets, info));
        if (hit) return hit;
      }
    }
  }
  scanWallCapCorral(P, st, dirtyCorrals, (info) => {
    const res = tryEmit('corralWallCap', [['e', info.edge, E_OFF]], info);
    if (res) { emitted = res; return true; }
    return false;
  });
  if (emitted) return emitted;

  scanSameLineCorral(P, st.e, null, dirtyCorrals, (x, val, info) => {
    if (emitted) return true;
    const kr1 = P.corral[info.ci];
    const kr2 = P.corral[info.ci2];
    const res = tryEmit('corralSameLine', [['e', x, val]], {
      corralIdx: info.ci, corralIdx2: info.ci2,
      face: kr1.f, face2: kr2.f, n: kr1.n, n2: kr2.n,
      dir: info.dir, axis: info.axis, mode: info.mode, val,
    });
    if (res) emitted = res;
    return true;
  });
  if (emitted) return emitted;

  scanSeparateCorral(P, st.e, null, dirtyCorrals, (x, val, info) => {
    if (emitted) return true;
    const kr1 = P.corral[info.ci];
    const kr2 = P.corral[info.ci2];
    const res = tryEmit('corralSeparate', [['e', x, val]], {
      corralIdx: info.ci, corralIdx2: info.ci2,
      face: kr1.f, face2: kr2.f, n: kr1.n, n2: kr2.n,
      dir: info.dir, blockDir: info.blockDir, axis: info.axis,
      mode: info.mode, need: info.need, val,
    });
    if (res) emitted = res;
    return true;
  });
  return emitted;
}

// ------------------------------------------------------------ Explanations

/** Describe a Corral step inside an imagined chain. Returns null for non-Corral rules. */
function describeCorralChainStep(P, s, { faceName, edgeName }) {
  const { rule, info = {} } = s;
  const fn = info.face !== undefined ? faceName(P, info.face) : '';
  switch (rule) {
    case 'corralEdge': {
      const hasSecond = info.corralIdx2 !== undefined && info.corralIdx2 >= 0 && info.face2 !== undefined && info.face2 >= 0;
      if (!hasSecond) {
        return info.val === E_ON
          ? `the Corral number at ${fn} must sit inside the loop, forcing its outer border fence`
          : `the Outside Corral number at ${fn} cannot have a fence on the outer border`;
      }
      return info.val === E_ON
        ? `adjacent opposite-side Corral numbers at ${fn} and ${faceName(P, info.face2)} must be separated by a fence`
        : `adjacent same-side Corral numbers at ${fn} and ${faceName(P, info.face2)} cannot be separated by a fence`;
    }
    case 'corralGraySide': {
      const sideWord = info.forcedSide === 'O' ? 'outside' : 'inside';
      return `the gray Corral number at ${fn} must lie ${sideWord} the loop`;
    }
    case 'corralExact':
      return `the ${info.n} at ${fn} only has ${info.n} reachable squares left and must take all of them`;
    case 'corralBound':
      return info.mode === 'extend'
        ? `the ${info.n} at ${fn} must extend ${DIR_WORD[info.dir]} to reach ${info.n} visible squares`
        : `the ${info.n} at ${fn} must close off ${DIR_WORD[info.dir]} so it does not exceed ${info.n}`;
    case 'corralOvershoot':
      return `shading ${faceName(P, info.f0)} the same side would make the ${info.n} at ${fn} overshoot ${info.n}`;
    case 'corralWallCap':
      return `drawing ${edgeName ? edgeName(P, info.edge) : 'that segment'} would force a degree-2 cross that breaks the ${info.n} at ${fn}`;
    case 'corralSameLine':
      return `comparing the aligned ${info.n} at ${fn} and ${info.n2} at ${faceName(P, info.face2)} forces its ${DIR_WORD[info.dir]} sightline`;
    case 'corralSeparate':
      return `the ${info.n} at ${fn} cannot connect to the ${info.n2} at ${faceName(P, info.face2)}, forcing its ${DIR_WORD[info.dir]} sightline`;
    case 'corralAxisCap':
      return `the ${info.n} at ${fn} and ${info.n2} at ${faceName(P, info.face2)} cap their shared ${info.axis} span, forcing ${DIR_WORD[info.dir]}`;
    case 'corralCorridor':
      return `the forced corridor next to the ${info.n} at ${fn} must be ${info.val === E_ON ? 'drawn' : 'crossed out'} to keep its sightline valid`;
    case 'corralCapPinch':
      return `avoiding a fence-cap collision around the ${info.n} at ${fn} forces ${edgeName ? edgeName(P, info.edge) : 'that edge'}`;
    default:
      return null;
  }
}

/** Explain a Corral human rule step for Hint. Returns { text, nudge, faces } or null if not a Corral rule. */
function explainCorralStep(P, step, helpers) {
  const { rule, info = {}, targets } = step;
  const { faceName, cellName, edgeName, joinList, describeMarks, roles, nudgeRoles, ann, st } = helpers;
  const marks = describeMarks(P, targets);
  const dirWord = info.dir !== undefined ? DIR_WORD[info.dir] : '';
  const fRef = (f) => (ann ? ann.face(f) : faceName(P, f));
  const isFaceOut = (f) => {
    const ci = P.corralAt && f >= 0 ? P.corralAt[f] : -1;
    const side = ci >= 0 ? P.corral[ci].side : 'I';
    if (side === 'O') return true;
    if (side === 'G') {
      if (st && st.face && st.face[f] === FACE_OUT) return true;
      if (info.wantCol === FACE_OUT && (f === info.face || f === info.face2 || f === info.face3)) return true;
    }
    return false;
  };
  const clueLabel = (n, f) => (isFaceOut(f) ? `the highlighted Outside ${n}` : `the highlighted ${n}`);
  const twoClueLabels = (n1, f1, n2, f2) => {
    const out1 = isFaceOut(f1) ? 'Outside ' : '';
    const out2 = !out1 && isFaceOut(f2) ? 'Outside ' : '';
    return n1 !== n2
      ? [`the highlighted ${out1}${n1}`, `the highlighted ${out2}${n2}`]
      : [`the ${out1}${n1} at ${fRef(f1)}`, `the ${out2}${n2} at ${fRef(f2)}`];
  };
  const corralFaces = (fList, extraOut = [], extraFocus = []) => {
    const fin = [], fout = [...extraOut], fclue = [], nudgeFoc = [...extraFocus];
    for (const f of fList) {
      const ci = P.corralAt && f >= 0 ? P.corralAt[f] : -1;
      const side = ci >= 0 ? P.corral[ci].side : 'I';
      const stCol = side === 'G' && st && st.face ? st.face[f] : 0;
      const infoCol = side === 'G' && info.wantCol && (f === info.face || f === info.face2 || f === info.face3) ? info.wantCol : 0;
      const resolved = stCol || infoCol;
      const isOut = side === 'O' || resolved === FACE_OUT;
      if (isOut) {
        if (!fout.includes(f)) fout.push(f);
        if (!nudgeFoc.includes(f)) nudgeFoc.push(f);
      } else {
        if (side === 'I' || resolved === FACE_IN) fin.push(f);
        if (!fclue.includes(f)) fclue.push(f);
      }
    }
    return {
      in: fin,
      out: fout,
      clue: fclue,
      focus: [...extraFocus],
      ...(nudgeFoc.length > extraFocus.length ? { nudgeFocus: nudgeFoc } : {}),
      anchored: true,
    };
  };

  switch (rule) {
    case 'corralEdge': {
      const kr = P.corral[info.corralIdx];
      const kr2 = info.corralIdx2 >= 0 ? P.corral[info.corralIdx2] : null;
      const isBorder = !kr2 || info.face2 === undefined || info.face2 < 0;
      const fList = isBorder ? [info.face] : [info.face, info.face2];
      const faces = corralFaces(fList);
      if (isBorder) {
        const multi = (info.val === E_ON ? targets.segOn.length : targets.segOff.length) > 1;
        return {
          nudge: `Look along the outer border of ${clueLabel(kr.n, info.face)}.`,
          text: kr.side === 'O'
            ? `The highlighted Outside ${kr.n} and the board border both lie outside the loop, so no loop fence can separate them — ${marks}.`
            : `The highlighted ${kr.n} must lie strictly inside the loop, so its outer border edge${multi ? 's' : ''} must be on the loop — ${marks}.`,
          faces,
        };
      }
      return {
        nudge: 'Look between the two highlighted adjacent Corral clues.',
        text: info.val === E_ON
          ? `The two highlighted Corral clues lie on opposite sides of the loop, so a loop fence must separate them — ${marks}.`
          : `Both highlighted Corral clues lie ${kr.side === 'O' ? 'outside' : 'inside'} the loop, so no loop fence can separate them — ${marks}.`,
        faces,
      };
    }
    case 'corralExact': {
      const faces = corralFaces([info.face]);
      const cl = clueLabel(info.n, info.face);
      const clCap = `${cl[0].toUpperCase()}${cl.slice(1)}`;
      return {
        nudge: `Count how many reachable squares ${cl} has left.`,
        text: `${clCap} only has ${info.n} reachable squares left, so it must take all of them — ${marks}.`,
        faces,
      };
    }
    case 'corralBound': {
      const faces = corralFaces([info.face]);
      const cl = clueLabel(info.n, info.face);
      const clCap = `${cl[0].toUpperCase()}${cl.slice(1)}`;
      if (info.mode === 'extend') {
        const otherDirs = info.growOtherDirs;
        if (otherDirs && otherDirs.length === 0) {
          return {
            nudge: `Check which way ${cl} can still extend.`,
            text: `${clCap} can only extend ${dirWord} — ${marks}.`,
            faces,
          };
        }
        if (otherDirs && otherDirs.length > 0 && info.maxWithoutGrowingD !== undefined) {
          const dirList = joinList(otherDirs.map((d) => DIR_WORD[d]));
          return {
            nudge: `Count the maximum squares ${cl} can reach without extending ${dirWord}.`,
            text: `Even extending fully ${dirList}, ${cl} can reach at most ${info.maxWithoutGrowingD} squares, so it must extend ${dirWord} — ${marks}.`,
            faces,
          };
        }
        return {
          nudge: `Count the maximum squares ${cl} can still see in the other directions.`,
          text: `Even taking every open square in the other directions, ${cl} must extend ${dirWord} — ${marks}.`,
          faces,
        };
      }
      if (info.mode === 'exactCap') {
        return {
          nudge: `Count how many squares ${cl} already sees.`,
          text: `${clCap} already sees all ${info.n} squares, so its sightline ${dirWord} must stop here — ${marks}.`,
          faces,
        };
      }
      return {
        nudge: `Look at ${cl} and check how far it can reach in each direction.`,
        text: `Extending ${cl} ${dirWord} would open ${info.jump} more square${info.jump === 1 ? '' : 's'} (total ${info.totalMin + info.jump} > ${info.n}), so a fence must block it here — ${marks}.`,
        faces,
      };
    }
    case 'corralOvershoot': {
      const f0Tag = fRef(info.f0);
      const cl = clueLabel(info.n, info.face);
      const wantWord = info.wantCol === FACE_IN ? 'Inside' : 'Outside';
      const oppWord = info.oppCol === FACE_IN ? 'Inside' : 'Outside';
      const faces = corralFaces([info.face], [], [info.f0]);
      return {
        nudge: `Check what happens to ${cl} if ${f0Tag} were ${wantWord}.`,
        text: `Shading ${f0Tag} ${wantWord} would make ${cl} see too many squares (at least ${info.got}) — shade ${f0Tag} ${oppWord}.`,
        faces,
      };
    }
    case 'corralWallCap': {
      const faces = corralFaces([info.face]);
      const cl = clueLabel(info.n, info.face);
      if (info.verts && roles) {
        for (const v of info.verts) { roles.focus.push(v); nudgeRoles.focus.push(v); }
      }
      const en = edgeName ? edgeName(P, info.edge) : '';
      const vText = info.verts && cellName && joinList
        ? joinList(info.verts.map((v) => cellName(P, v)))
        : 'that corner';
      const offText = info.forcedOff && edgeName && joinList
        ? joinList(info.forcedOff.map((x) => edgeName(P, x)))
        : 'its perpendicular edge';
      const consequence = info.mode === 'border'
        ? `leaving ${cl} open to the outside`
        : `making ${cl} see at least ${info.got} squares (> ${info.n})`;
      const pron = info.verts && info.verts.length > 1 ? 'their' : 'its';
      return {
        nudge: `Look at ${cl} near ${vText}.`,
        text: `Drawing ${en} gives ${vText} both of ${pron} segments (crossing out ${offText}), ${consequence} — ${marks}.`,
        faces,
      };
    }
    case 'corralSameLine': {
      const [c1, c2] = twoClueLabels(info.n, info.face, info.n2, info.face2);
      const c1Cap = `${c1[0].toUpperCase()}${c1.slice(1)}`;
      const faces = corralFaces([info.face, info.face2], [], info.f0 !== undefined ? [info.f0] : []);
      const axisWord = info.axis === 'col' ? 'column' : info.axis;
      const perpAxis = info.axis === 'row' ? 'vertically' : 'horizontally';
      if (info.mode === 'perpExtend') {
        const diff = info.perpNeed ?? (info.n - info.n2);
        const oppClause = info.otherMax > 0
          ? ` With at most ${info.otherMax} ${info.otherMax === 1 ? 'square' : 'squares'} open ${DIR_WORD[info.otherDir]}, it must extend ${dirWord} — ${marks}.`
          : ` — ${marks}.`;
        return {
          nudge: `Compare ${c1} and ${c2} along their shared ${axisWord}.`,
          text: `${c1Cap} and ${c2} share the same ${axisWord}, so ${c1} needs to see at least ${diff} more ${diff === 1 ? 'square' : 'squares'} ${perpAxis}${oppClause}`,
          faces,
        };
      }
      if (info.mode === 'axisExtend') {
        return {
          nudge: `Compare ${c1} and ${c2} along their shared ${axisWord}.`,
          text: `${c1Cap} and ${c2} share the same ${axisWord}, so ${c2} forces their shared ${axisWord} span to extend ${dirWord} — ${marks}.`,
          faces,
        };
      }
      const f0Tag = info.f0 !== undefined ? fRef(info.f0) : null;
      const oppWord = info.oppCol === FACE_IN ? 'Inside' : 'Outside';
      const moveText = f0Tag ? `shade ${f0Tag} ${oppWord}` : marks;
      return {
        nudge: `Compare ${c1} and ${c2} along their shared ${axisWord}.`,
        text: `${c1Cap} and ${c2} share the same ${axisWord}, capping ${c1}’s reach ${dirWord} — ${moveText}.`,
        faces,
      };
    }
    case 'corralSeparate': {
      const [c1, c2] = twoClueLabels(info.n, info.face, info.n2, info.face2);
      const c1Cap = `${c1[0].toUpperCase()}${c1.slice(1)}`;
      const hasThird = info.face3 !== undefined && info.face3 >= 0;
      const clueList = hasThird ? [info.face, info.face2, info.face3] : [info.face, info.face2];
      const faces = corralFaces(clueList, [], info.f0 !== undefined ? [info.f0] : []);
      const overN = info.overN ?? Math.min(info.n, info.n2);
      const bWord = DIR_WORD[info.blockDir];
      const whyClause = info.minSpan
        ? ` (that would give the ${overN} at least ${info.minSpan} squares)`
        : ` (that would push the ${overN} past ${overN} squares)`;
      if (info.mode === 'gap') {
        const f0Tag = fRef(info.f0);
        const oppWord = info.oppCol === FACE_IN ? 'Inside' : 'Outside';
        return {
          nudge: `Check whether ${c1} can connect ${bWord} to ${c2}.`,
          text: `${c1Cap} can’t connect ${bWord} to ${c2}${whyClause}, so ${f0Tag} between them must be ${oppWord} — shade ${f0Tag} ${oppWord}.`,
          faces,
        };
      }
      if (info.mode === 'cap') {
        return {
          nudge: `Check whether ${c1} can see ${c2} along their ${info.axis}.`,
          text: info.connCap
            ? `Even if ${c1} connects to ${c2}, ${c2} caps their shared ${info.axis} span — ${marks}.`
            : `${c1Cap} can’t connect to ${c2}${whyClause}, so a fence must separate them — ${marks}.`,
          faces,
        };
      }
      if (hasThird) {
        const c3 = info.n3 !== info.n && info.n3 !== info.n2
          ? `the highlighted ${info.n3}`
          : `the ${info.n3} at ${fRef(info.face3)}`;
        const bWord2 = DIR_WORD[info.blockDir2];
        const oppClause = info.oppMax > 0 && info.oppDir !== info.blockDir && info.oppDir !== info.blockDir2
          ? `. With at most ${info.oppMax} ${info.oppMax === 1 ? 'square' : 'squares'} open ${DIR_WORD[info.oppDir]}, it must extend ${dirWord}`
          : `, so it must extend ${dirWord}`;
        return {
          nudge: `Check whether ${c1} can connect ${bWord} to ${c2} or ${bWord2} to ${c3}.`,
          text: `${c1Cap} can’t connect ${bWord} to ${c2} (capping ${bWord} at ${info.cap}) or ${bWord2} to ${c3} (capping ${bWord2} at ${info.cap2})${oppClause} — ${marks}.`,
          faces,
        };
      }
      const capWord = info.cap !== undefined
        ? `, capping its ${bWord} reach at ${info.cap} ${info.cap === 1 ? 'square' : 'squares'}`
        : `, capping its ${bWord} reach`;
      const oppClause = info.oppMax > 0 && info.oppDir !== info.blockDir
        ? `. With at most ${info.oppMax} ${info.oppMax === 1 ? 'square' : 'squares'} open ${DIR_WORD[info.oppDir]}, it must extend ${dirWord}`
        : `, so it must extend ${dirWord}`;
      return {
        nudge: `Check whether ${c1} can connect ${bWord} to ${c2}.`,
        text: `${c1Cap} can’t connect ${bWord} to ${c2}${whyClause}${capWord}${oppClause} — ${marks}.`,
        faces,
      };
    }
    case 'corralAxisCap': {
      const [c1, c2] = twoClueLabels(info.n, info.face, info.n2, info.face2);
      const faces = corralFaces([info.face, info.face2]);
      const bWord = DIR_WORD[info.blockDir];
      const axisAdv = info.axis === 'row' ? 'horizontally' : 'vertically';
      if (info.mode === 'towardOpp') {
        return {
          nudge: `Check how far ${bWord} ${c1} can reach, whether or not it connects to ${c2}.`,
          text: `Whether or not ${c1} connects ${bWord} to ${c2}, it can reach at most ${info.capToward} ${info.capToward === 1 ? 'square' : 'squares'} ${bWord} — so it must extend ${dirWord}: ${marks}.`,
          faces,
        };
      }
      return {
        nudge: `Check how many squares ${c1} can see ${axisAdv}, whether or not it connects ${bWord} to ${c2}.`,
        text: `Whether or not ${c1} connects ${bWord} to ${c2}, it can see at most ${info.combCap + 1} squares ${axisAdv} — so it must extend ${dirWord}: ${marks}.`,
        faces,
      };
    }
    case 'corralGraySide': {
      const fTag = fRef(info.face);
      const wantWord = info.wantCol === FACE_IN ? 'Inside' : 'Outside';
      const failWord = info.wantCol === FACE_IN ? 'Outside' : 'Inside';
      const faces = {
        in: [],
        out: [],
        clue: [],
        focus: [info.face],
        anchored: true,
      };
      const why = info.failKind === 'low'
        ? `can reach at most ${info.failVal} ${info.failVal === 1 ? 'square' : 'squares'}`
        : `would see at least ${info.failVal} squares`;
      return {
        nudge: `Check whether the gray ${info.n} at ${fTag} can work as Inside vs. Outside.`,
        text: `If the gray ${info.n} at ${fTag} were ${failWord}, it ${why} — shade ${fTag} ${wantWord}.`,
        faces,
      };
    }
    case 'corralCorridor': {
      const faces = corralFaces([info.face]);
      if (info.cells && roles) {
        roles.area.push(...info.cells);
        nudgeRoles.area.push(...info.cells);
      }
      if (info.val === E_ON) {
        const why = info.mode === 'separate'
          ? `make collinear Corral clues around the highlighted ${info.n} incompatible`
          : info.mode === 'border'
            ? `open the highlighted ${info.n} to the board border`
            : `let the highlighted ${info.n} see at least ${info.got} squares (> ${info.n})`;
        return {
          nudge: `Look at the highlighted ${info.n} and the highlighted two-exit corridor.`,
          text: `The highlighted two-exit corridor must be either all fence or all open; leaving it open would ${why}, so the whole corridor must be drawn — ${marks}.`,
          faces,
        };
      }
      const why = info.mode === 'split'
        ? 'separate adjacent Corral clues'
        : `cut the highlighted ${info.n} down to at most ${info.max} squares (< ${info.n})`;
      return {
        nudge: `Look at the highlighted ${info.n} and the highlighted two-exit corridor.`,
        text: `The highlighted two-exit corridor must be either all fence or all open; drawing it would ${why}, so the whole corridor is off — ${marks}.`,
        faces,
      };
    }
    case 'corralCapPinch': {
      const clueList = info.face2 !== undefined && info.face2 >= 0 ? [info.face, info.face2] : [info.face];
      const faces = corralFaces(clueList);
      const en = edgeName ? edgeName(P, info.edge) : 'that segment';
      if (info.vert !== undefined && info.vert >= 0 && roles) {
        roles.focus.push(info.vert);
        nudgeRoles.focus.push(info.vert);
      }
      if (info.mode === 'deadEndPinch') {
        return {
          nudge: `Look at ${en} and the highlighted ${info.n}.`,
          text: `Drawing ${en} finishes that corner and forces a dead-end cross that opens the highlighted ${info.n} past ${info.n} — ${marks}.`,
          faces,
        };
      }
      if (info.mode === 'pocketPinch') {
        const vn = info.vert !== undefined && info.vert >= 0 && cellName ? cellName(P, info.vert) : 'that corner';
        const outcome = info.border
          ? `leaves the highlighted ${info.n} open to the outside`
          : `opens the highlighted ${info.n} past ${info.n}`;
        return {
          nudge: `Look at ${en}, ${vn}, and the highlighted ${info.n}.`,
          text: `Drawing ${en} finishes that corner and forces the loop through ${vn}, whose corner cross ${outcome} — ${marks}.`,
          faces,
        };
      }
      if (info.mode === 'doubleCap' || info.mode === 'capCollision') {
        const [c1, c2] = twoClueLabels(info.n, info.face, info.n2, info.face2);
        if (info.mode === 'doubleCap') {
          return {
            nudge: `Look at ${en} between ${c1} and ${c2}.`,
            text: `Crossing out ${en} forces ${c1} to cap its sightline, filling a corner whose cross opens ${c2} past ${info.n2} — ${marks}.`,
            faces,
          };
        }
        return {
          nudge: `Look at ${en} beside ${c1} and ${c2}.`,
          text: `Drawing ${en} forces ${c1} to cap its sightline into a degree-2 corner, whose cross opens ${c2} past ${info.n2} — ${marks}.`,
          faces,
        };
      }
      const vn = info.vert !== undefined && info.vert >= 0 && cellName ? cellName(P, info.vert) : 'a corner';
      return {
        nudge: `Look at ${vn} near the highlighted ${info.n}.`,
        text: `The opposite choice on ${en} forces the highlighted ${info.n} to cap its sightline and ${info.mode === 'branch' ? 'branch' : 'strand the loop'} at ${vn} — ${marks}.`,
        faces,
      };
    }
    default:
      return null;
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
  rules: CORRAL_RULES,
  explain: explainCorralStep,
  describeChainStep: describeCorralChainStep,
  describeParityLink(P, reason, dst, col, { faceName }) {
    if (reason.kind === 'corralInside') {
      return `the Corral number ${reason.n} at ${faceName(P, reason.face)} lies inside the loop, making ${dst} ${col}`;
    }
    if (reason.kind === 'corralOutside') {
      return `the Corral number ${reason.n} at ${faceName(P, reason.face)} lies outside the loop, making ${dst} ${col}`;
    }
    return null;
  },
  describeCloseTarget(P, info, { faceName }) {
    const kr = info.corralIdx !== undefined && info.corralIdx >= 0 && P.corral ? P.corral[info.corralIdx] : null;
    if (!kr) return null;
    const isOut = kr.side === 'O';
    return {
      label: `the ${isOut ? 'Outside ' : ''}Corral clue ${kr.n} at ${faceName(P, kr.f)}`,
      shortLabel: `the ${isOut ? 'Outside ' : ''}Corral clue at ${faceName(P, kr.f)}`,
      faces: {
        in: kr.side === 'I' ? [kr.f] : [],
        out: isOut ? [kr.f] : [],
        clue: isOut ? [] : [kr.f],
        focus: [],
        ...(isOut ? { nudgeFocus: [kr.f] } : {}),
        anchored: true,
      },
    };
  },
  describeBroke(P, broke, { faceName }) {
    switch (broke.kind) {
      case 'corralOutside': {
        const kr = broke.corralIdx !== undefined && P.corral ? P.corral[broke.corralIdx] : null;
        const isOut = kr && kr.side === 'O';
        return {
          text: isOut
            ? `the Outside Corral square ${faceName(P, broke.face)} ends up inside the loop`
            : `the Corral square ${faceName(P, broke.face)} ends up outside the loop`,
          cells: [],
          area: [],
        };
      }
      case 'corralSplit': {
        const kr1 = broke.corralIdx !== undefined && P.corral ? P.corral[broke.corralIdx] : null;
        const ci2 = P.corralAt && broke.face2 !== undefined ? P.corralAt[broke.face2] : -1;
        const kr2 = ci2 >= 0 ? P.corral[ci2] : null;
        const opp = kr1 && kr2 && kr1.side !== 'G' && kr2.side !== 'G' && kr1.side !== kr2.side;
        return {
          text: opp
            ? `no loop fence separates opposite-side Corral squares ${faceName(P, broke.face)} and ${faceName(P, broke.face2)}`
            : `the loop separates adjacent Corral squares ${faceName(P, broke.face)} and ${faceName(P, broke.face2)}`,
          cells: [],
          area: [],
        };
      }
      case 'corralHigh':
        return { text: `the ${broke.n} Corral clue at ${faceName(P, broke.face)} sees too many squares (${broke.got} > ${broke.n})`, cells: [], area: [] };
      case 'corralLow':
        return { text: `the ${broke.n} Corral clue at ${faceName(P, broke.face)} can see at most ${broke.max} squares (< ${broke.n})`, cells: [], area: [] };
      default:
        return null;
    }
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
