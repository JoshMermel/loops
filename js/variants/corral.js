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

import { E_UNKNOWN, E_ON, E_OFF, DR, DC } from '../constants.js';
import { canonFaceOf, getDualEdges, isClosedLoopMarks, solveLiveParity, violatedExtAnchors } from '../dual.js';

// Reusable scratch buffers for zero-allocation BFS, parity union-find, ray stats, and live states
let scratchOut = new Uint8Array(0);
let scratchBfsQ = new Int32Array(0);
let scratchOutMask = new Uint8Array(0);
// Two zero-allocation rayStats banks (bank 0 for primary, bank 1 for parity comparison)
export const RS0 = { minV: new Int16Array(4), maxV: new Int16Array(4), jump: new Int16Array(4), totalMin: 0, totalMax: 0 };
export const RS1 = { minV: new Int16Array(4), maxV: new Int16Array(4), jump: new Int16Array(4), totalMin: 0, totalMax: 0 };

function ensureFaceScratch(F) {
  if (scratchOut.length < F) scratchOut = new Uint8Array(F);
  if (scratchBfsQ.length < F) scratchBfsQ = new Int32Array(F);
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
