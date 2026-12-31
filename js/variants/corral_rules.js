// Corral human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { UNKNOWN, OFF, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT, DR, DC, DIR_WORD } from '../constants.js';
import { getDualEdges, createParityDSU } from '../dual.js';
import { buildOffBlankSuperNodes } from '../dual_solver.js';
import {
  RS0, RS1, firstUnsatisfiedCorral, rayStatsInto, directEdgeNeed,
} from './corral.js';

// ------------------------------------------------------------ Exact solver propagation & parity

const krDsu = createParityDSU();
let scratchUnk = new Int32Array(0);

// Flat scratch arrays for line scanners (scanSameLineCorral / scanSeparateCorral) and propagateCorralParity
let scanLineCap = 0;
let scanSlMin = new Int16Array(0);
let scanSlMax = new Int16Array(0);
let scanSlJump = new Int16Array(0);
let scanSlTotMin = new Int16Array(0);
let scanSlTotMax = new Int16Array(0);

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

function ensureScanLineScratch(len) {
  if (scanLineCap >= len) return;
  scanLineCap = Math.max(16, len);
  scanSlMin = new Int16Array(scanLineCap * 4);
  scanSlMax = new Int16Array(scanLineCap * 4);
  scanSlJump = new Int16Array(scanLineCap * 4);
  scanSlTotMin = new Int16Array(scanLineCap);
  scanSlTotMax = new Int16Array(scanLineCap);
}


/** Check whether closing `closingEdge` (UNKNOWN -> ON) leaves any Corral clue unsatisfied. */
export function firstUnsatisfiedCorralOnClose(P, st, closingEdge) {
  if (!P.hasCorral) return -1;
  return firstUnsatisfiedCorral(P, st.e, closingEdge);
}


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
            ensureScanLineScratch(runLen);
            for (let ri = 0; ri < runLen; ri++) {
              fillStatsSlot(corral[line[start + ri]], e, outMask, scanSlMin, scanSlMax, scanSlJump, scanSlTotMin, scanSlTotMax, ri);
            }
          }
          const useMin = precomp ? propMin : scanSlMin;
          const useMax = precomp ? propMax : scanSlMax;
          const useJump = precomp ? propJump : scanSlJump;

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
        ensureScanLineScratch(len);
        for (let i = 0; i < len; i++) {
          fillStatsSlot(corral[line[i]], e, outMask, scanSlMin, scanSlMax, scanSlJump, scanSlTotMin, scanSlTotMax, i);
        }
      }
      const useMin = precomp ? propMin : scanSlMin;
      const useMax = precomp ? propMax : scanSlMax;
      const useTotMax = precomp ? propTotMax : scanSlTotMax;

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


// Scratch arrays for corralWallCap (on-degree + clue/edge deduplication)
let wcSeen = new Int32Array(0);
let wcStamp = 0;
let wcEdgeSeen = new Int32Array(0);
let wcEdgeStamp = 0;
let wcOnDeg = new Uint8Array(0);

// Flat scratch arrays for same-line / separate / axis-cap rule scanners
let lineCap = 0;
let slMin = new Int16Array(0);
let slMax = new Int16Array(0);
let slJump = new Int16Array(0);
let slTotMax = new Int16Array(0);
function ensureLineScratch(len) {
  if (lineCap >= len) return;
  lineCap = Math.max(16, len);
  slMin = new Int16Array(lineCap * 4);
  slMax = new Int16Array(lineCap * 4);
  slJump = new Int16Array(lineCap * 4);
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

/** Build (or reuse from stepCache) a combined Corral face view merging st.face and basic parity. */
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

function scanCorralBoundOne(ci, kr, e, face, includeTotalMax, onHit) {
  const wantCol = face ? resolvedCorralSide(kr, face) : 0;
  const rs = wantCol ? corralRayStatsInto(kr, e, face, wantCol, RS0) : rayStatsInto(kr, e, null, RS0);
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
      const hit = scanCorralBoundOne(ci, kr, e, face, true, (sets, info) => {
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

function findCorralGrayCommon(P, st, opts = null) {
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
    if (!inOk || !outOk) continue;

    for (let d = 0; d < 4; d++) {
      const ray = kr.rays[d];
      const rFaces = kr.rayFaces[d];
      const minI = rsIn.minV[d], maxI = rsIn.maxV[d], jumpI = rsIn.jump[d];
      const minO = rsOut.minV[d], maxO = rsOut.maxV[d], jumpO = rsOut.jump[d];
      const needI = kr.n - (rsIn.totalMax - maxI);
      const needO = kr.n - (rsOut.totalMax - maxO);

      // 1. Both Inside and Outside must extend along direction d -> common ray edges are E_OFF
      const commonNeed = needI < needO ? needI : needO;
      if (commonNeed > 0) {
        const sets = [];
        for (let i = 0; i < commonNeed; i++) {
          const x = ray[i];
          if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
        }
        if (sets.length) {
          out.push({
            sets,
            info: {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d,
              mode: 'extend', needIn: needI, needOut: needO, commonNeed,
            },
          });
          if (fast) return out;
        }
      }

      const capInExact = minI < maxI && rsIn.totalMin === kr.n;
      const capInOver = !capInExact && minI < maxI && jumpI > 0 && rsIn.totalMin + jumpI > kr.n;
      const capI = capInExact || capInOver;

      const capOutExact = minO < maxO && rsOut.totalMin === kr.n;
      const capOutOver = !capOutExact && minO < maxO && jumpO > 0 && rsOut.totalMin + jumpO > kr.n;
      const capO = capOutExact || capOutOver;

      // 2. Both Inside and Outside cap the ray at the same edge -> E_ON
      if (capI && capO && minI === minO) {
        const x = ray[minI];
        if (x >= 0 && e[x] === E_UNKNOWN) {
          out.push({
            sets: [['e', x, E_ON]],
            info: {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d, mode: 'cap',
              inKind: capInExact ? 'exact' : 'overshoot',
              inGot: capInExact ? kr.n : rsIn.totalMin + jumpI,
              outKind: capOutExact ? 'exact' : 'overshoot',
              outGot: capOutExact ? kr.n : rsOut.totalMin + jumpO,
            },
          });
          if (fast) return out;
        }
      }

      // 3a. Inside extends through rFaces[minO], Outside caps/overshoots at rFaces[minO] -> FACE_IN
      if (capO && minO < needI) {
        const f0 = rFaces[minO];
        if (face[f0] === 0) {
          const sets = [];
          pushCorralFaceSet(P, face, f0, FACE_IN, sets);
          if (sets.length) {
            out.push({
              sets,
              info: {
                corralIdx: ci, face: kr.f, n: kr.n, dir: d, mode: 'shade',
                f0, wantCol: FACE_IN, extNeed: needI,
                capKind: capOutExact ? 'exact' : 'overshoot',
                capGot: capOutExact ? kr.n : rsOut.totalMin + jumpO,
              },
            });
            if (fast) return out;
          }
        }
      }

      // 3b. Outside extends through rFaces[minI], Inside caps/overshoots at rFaces[minI] -> FACE_OUT
      if (capI && minI < needO) {
        const f0 = rFaces[minI];
        if (face[f0] === 0) {
          const sets = [];
          pushCorralFaceSet(P, face, f0, FACE_OUT, sets);
          if (sets.length) {
            out.push({
              sets,
              info: {
                corralIdx: ci, face: kr.f, n: kr.n, dir: d, mode: 'shade',
                f0, wantCol: FACE_OUT, extNeed: needO,
                capKind: capInExact ? 'exact' : 'overshoot',
                capGot: capInExact ? kr.n : rsIn.totalMin + jumpI,
              },
            });
            if (fast) return out;
          }
        }
      }
    }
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

          const wantCol = st.face ? resolvedCorralSide(kr, st.face) : 0;
          const rs = wantCol ? corralRayStatsInto(kr, e, st.face, wantCol, RS0) : rayStatsInto(kr, e, null, RS0);
          if (rs.totalMin > kr.n) {
            hit = {
              edge: y, corralIdx: ci, face: kr.f, n: kr.n,
              verts: verts.slice(0, nVerts), forcedOff: forcedOff.slice(0, nOff),
              got: rs.totalMin, mode: 'overshoot',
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

// Reusable zero-GC scratch buffers for findCorralCorridor
let ccOnDeg = new Uint8Array(0);
let ccIsCorr = new Uint8Array(0);
let ccVisited = new Uint8Array(0);
let ccEx0 = new Int32Array(0);
let ccNb0 = new Int32Array(0);
let ccEx1 = new Int32Array(0);
let ccNb1 = new Int32Array(0);
let ccDirty = new Uint8Array(0);

function ensureCorralHotScratch(N, K) {
  if (ccOnDeg.length < N) {
    ccOnDeg = new Uint8Array(N);
    ccIsCorr = new Uint8Array(N);
    ccVisited = new Uint8Array(N);
    ccEx0 = new Int32Array(N);
    ccNb0 = new Int32Array(N);
    ccEx1 = new Int32Array(N);
    ccNb1 = new Int32Array(N);
  }
  if (ccDirty.length < K) ccDirty = new Uint8Array(K);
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
  const { N, ed, nb, corral, _ekOff: ekOff, _ekData: ekData, faceEdges: fe, corralAt } = P;
  const fr = P.rows - 1, fc = P.cols - 1;
  const e = st.e, cell = st.cell;
  const K = corral.length;
  ensureCorralHotScratch(N, K);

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
      const wantCol = st.face ? resolvedCorralSide(kr, st.face) : 0;
      const rs = wantCol ? corralRayStatsInto(kr, e, st.face, wantCol, RS0) : rayStatsInto(kr, e, null, RS0);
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
      const wantCol = st.face ? resolvedCorralSide(kr, st.face) : 0;
      const rs = wantCol ? corralRayStatsInto(kr, e, st.face, wantCol, RS0) : rayStatsInto(kr, e, null, RS0);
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

// ------------------------------------------------------------ New Hard & Expert Corral rules

function expandCorralHole(P, f) {
  const hid = P.hasVoids && P.faceHoleId ? P.faceHoleId[f] : -1;
  return hid >= 0 ? P.holeList[hid] : null;
}

function corralRayStatsCopy(kr, e, face, wantCol) {
  const rs = corralRayStatsInto(kr, e, face, wantCol, RS0);
  return {
    minV: [rs.minV[0], rs.minV[1], rs.minV[2], rs.minV[3]],
    maxV: [rs.maxV[0], rs.maxV[1], rs.maxV[2], rs.maxV[3]],
    jump: [rs.jump[0], rs.jump[1], rs.jump[2], rs.jump[3]],
    totalMin: rs.totalMin,
    totalMax: rs.totalMax,
  };
}

/**
 * Hard Rule (w=30): Single-clue discrete ray chunk-sum / parity (`corralChunkSum`).
 * Computes exact valid extra lengths per ray (accounting for E_OFF-glued chunks and known same-side
 * squares) and forces extensions or caps that continuous interval bounds (`corralBound`) miss.
 */
function findCorralChunkSum(P, st, opts = null) {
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
    if (!wantCol) continue;
    const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
    const rs = corralRayStatsInto(kr, e, face, wantCol, RS0);
    const rem = kr.n - rs.totalMin;
    if (rem <= 0 || rs.totalMax < kr.n) continue;

    const S = [[0], [0], [0], [0]];
    let anyGap = false;
    for (let d = 0; d < 4; d++) {
      const m = rs.minV[d], mx = rs.maxV[d];
      const ray = kr.rays[d], rFaces = kr.rayFaces[d];
      const cap = Math.min(rem, mx - m);
      for (let L = 1; L <= cap; L++) {
        const endIdx = m + L;
        const canStop = endIdx === mx
          || (ray[endIdx] >= 0 && e[ray[endIdx]] !== E_OFF && face[rFaces[endIdx]] !== wantCol);
        if (canStop) S[d].push(L);
      }
      const maxS = S[d][S[d].length - 1];
      if (S[d].length < maxS + 1) anyGap = true;
    }
    if (!anyGap) continue;

    const valid = [[], [], [], []];
    const otherMasks = [0n, 0n, 0n, 0n];
    for (let d = 0; d < 4; d++) {
      let mask = 1n;
      for (let od = 0; od < 4; od++) {
        if (od === d) continue;
        let next = 0n;
        const arr = S[od];
        for (let k = 0; k < arr.length; k++) next |= (mask << BigInt(arr[k]));
        mask = next;
      }
      otherMasks[d] = mask;
      const arr = S[d];
      for (let k = 0; k < arr.length; k++) {
        const L = arr[k];
        if ((mask >> BigInt(rem - L)) & 1n) valid[d].push(L);
      }
    }
    if (valid.some((v) => v.length === 0)) continue;

    for (let d = 0; d < 4; d++) {
      if (rs.minV[d] >= rs.maxV[d]) continue;
      const minExtra = valid[d][0];
      const maxExtra = valid[d][valid[d].length - 1];
      const contNeed = Math.max(0, kr.n - (rs.totalMax - rs.maxV[d]) - rs.minV[d]);
      const ovBlocked = rs.jump[d] > 0 && rs.totalMin + rs.jump[d] > kr.n;

      const collectOtherSums = () => {
        const sums = [];
        const om = otherMasks[d];
        for (let v = 0; v <= rem; v++) {
          if ((om >> BigInt(v)) & 1n) sums.push(v);
        }
        return sums;
      };

      if (minExtra > contNeed) {
        const sets = [];
        const seenHole = P.hasVoids ? new Set() : null;
        for (let k = 0; k < minExtra; k++) {
          pushCorralFaceSet(P, face, kr.rayFaces[d][rs.minV[d] + k], wantCol, sets, seenHole);
        }
        if (sets.length) {
          const allOtherEven = [0, 1, 2, 3].every((od) => od === d || S[od].every((v) => (v & 1) === 0));
          out.push({
            sets,
            info: {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d, wantCol, mode: 'extend',
              rem, minExtra, isParity: allOtherEven && (rem & 1) === 1,
              otherSums: collectOtherSums(),
            },
          });
          if (fast) return out;
        }
      } else if (maxExtra === 0 && !ovBlocked) {
        const f0 = kr.rayFaces[d][rs.minV[d]];
        const sets = [];
        pushCorralFaceSet(P, face, f0, oppCol, sets);
        if (sets.length) {
          const allOtherEven = [0, 1, 2, 3].every((od) => od === d || S[od].every((v) => (v & 1) === 0));
          const isParity = allOtherEven && (rem & 1) === 0 && S[d].every((v) => v === 0 || (v & 1) === 1);
          out.push({
            sets,
            info: {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d, wantCol, oppCol, f0, mode: 'cap',
              rem, isParity, otherSums: collectOtherSums(),
            },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

/**
 * Hard Rule (w=38): Diagonal Corral Corner Share (`corralDiagShare`).
 * Two diagonally adjacent same-side Corral clues A and B share two blank corner squares {s1, s2}:
 *  - `atLeast1Cap`: B must take at least one of {s1, s2} -> A is guaranteed >= min(jumpA[d1], jumpA[d2])
 *    from those two rays, capping another open ray of A.
 *  - `atMost1Ext`: B can take at most one of {s1, s2} -> A can use at most one of those two rays,
 *    forcing A to extend another open ray.
 */
function findCorralDiagShare(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const K = corral.length;
  if (K < 2) return [];
  const fast = !!(opts && opts.fast);

  const sides = new Uint8Array(K);
  const stats = new Array(K);
  for (let i = 0; i < K; i++) {
    const s = resolvedCorralSide(corral[i], face);
    sides[i] = s;
    if (s) {
      const rs = corralRayStatsCopy(corral[i], e, face, s);
      if (rs.totalMin < corral[i].n && rs.totalMax >= corral[i].n) stats[i] = rs;
    }
  }

  const out = [];
  for (let i = 0; i < K; i++) {
    const rsA = stats[i];
    if (!rsA) continue;
    const A = corral[i];
    const wantCol = sides[i];
    const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;

    for (let j = 0; j < K; j++) {
      if (i === j || sides[j] !== wantCol || !stats[j]) continue;
      const B = corral[j];
      const dr = B.r - A.r, dc = B.c - A.c;
      if ((dr !== 1 && dr !== -1) || (dc !== 1 && dc !== -1)) continue;
      const rsB = stats[j];

      const dAH = dc > 0 ? 1 : 3, dAV = dr > 0 ? 2 : 0;
      const dBH = dc > 0 ? 3 : 1, dBV = dr > 0 ? 0 : 2;
      if (rsA.minV[dAH] !== 0 || rsA.maxV[dAH] < 1) continue;
      if (rsA.minV[dAV] !== 0 || rsA.maxV[dAV] < 1) continue;
      if (rsB.minV[dBV] !== 0 || rsB.maxV[dBV] < 1) continue;
      if (rsB.minV[dBH] !== 0 || rsB.maxV[dBH] < 1) continue;
      const s1 = A.rayFaces[dAH][0], s2 = A.rayFaces[dAV][0];
      if (face[s1] !== 0 || face[s2] !== 0 || B.rayFaces[dBV][0] !== s1 || B.rayFaces[dBH][0] !== s2) continue;

      // 1. B must take at least one of {s1, s2} -> A gets >= gA -> cap A's other ray(s)
      const otherMaxB = rsB.totalMax - rsB.maxV[dBV] - rsB.maxV[dBH];
      if (otherMaxB < B.n) {
        const gA = rsA.jump[dAH] < rsA.jump[dAV] ? rsA.jump[dAH] : rsA.jump[dAV];
        for (let d3 = 0; d3 < 4; d3++) {
          if (d3 === dAH || d3 === dAV || rsA.minV[d3] >= rsA.maxV[d3]) continue;
          const got = rsA.totalMin + gA + rsA.jump[d3];
          if (got > A.n) {
            const f0 = A.rayFaces[d3][rsA.minV[d3]];
            if (face[f0] !== 0) continue;
            const sets = [];
            pushCorralFaceSet(P, face, f0, oppCol, sets);
            if (sets.length) {
              out.push({
                sets,
                info: {
                  mode: 'atLeast1Cap',
                  corralIdx: i, corralIdx2: j, face: A.f, face2: B.f, n: A.n, n2: B.n,
                  s1, s2, dir: d3, f0, wantCol, oppCol, gA, got,
                },
              });
              if (fast) return out;
            }
          }
        }
      }

      // 2. B can take at most one of {s1, s2} -> A can use at most one of {dAH, dAV} -> extend A's other ray(s)
      if (rsB.totalMin + rsB.jump[dBV] + rsB.jump[dBH] > B.n) {
        const tightMaxA = rsA.totalMax - Math.min(rsA.maxV[dAH], rsA.maxV[dAV]);
        for (let d3 = 0; d3 < 4; d3++) {
          if (d3 === dAH || d3 === dAV) continue;
          const need = A.n - (tightMaxA - rsA.maxV[d3]);
          if (need <= rsA.minV[d3]) continue;
          const sets = [];
          const seenHole = P.hasVoids ? new Set() : null;
          for (let k = rsA.minV[d3]; k < need; k++) {
            pushCorralFaceSet(P, face, A.rayFaces[d3][k], wantCol, sets, seenHole);
          }
          if (sets.length) {
            out.push({
              sets,
              info: {
                mode: 'atMost1Ext',
                corralIdx: i, corralIdx2: j, face: A.f, face2: B.f, n: A.n, n2: B.n,
                s1, s2, dir: d3, wantCol, need,
              },
            });
            if (fast) return out;
          }
        }
      }
    }
  }
  return out;
}

/** Flood a temporary face array across E_OFF (and void-internal) edges; returns false on conflict/border. */
function floodCorralFace(P, e, faceArr, seeds, col) {
  const fr = P.rows - 1, fc = P.cols - 1, fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  const q = [];
  const pushOne = (f) => {
    const grp = expandCorralHole(P, f);
    if (grp) {
      for (let i = 0; i < grp.length; i++) {
        const hf = grp[i];
        if (faceArr[hf] !== 0 && faceArr[hf] !== col) return false;
        if (faceArr[hf] === 0) { faceArr[hf] = col; q.push(hf); }
      }
      return true;
    }
    if (faceArr[f] !== 0 && faceArr[f] !== col) return false;
    if (faceArr[f] === 0) { faceArr[f] = col; q.push(f); }
    return true;
  };
  for (let i = 0; i < seeds.length; i++) if (!pushOne(seeds[i])) return false;

  let h = 0;
  while (h < q.length) {
    const f = q[h++];
    const r = (f / fc) | 0, c = f % fc;
    const f4 = f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x >= 0 && e[x] !== E_OFF) continue;
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc])) {
        if (col === FACE_IN) return false;
        continue;
      }
      if (!pushOne(nr * fc + nc)) return false;
    }
  }
  return true;
}

function findBrokenCorralIn(P, e, faceArr) {
  const corral = P.corral;
  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const wantCol = resolvedCorralSide(kr, faceArr);
    if (!wantCol) continue;
    const rs = corralRayStatsInto(kr, e, faceArr, wantCol, RS0);
    if (rs.totalMin > kr.n) return { ci, face: kr.f, n: kr.n, kind: 'over', got: rs.totalMin };
    if (rs.totalMax < kr.n) return { ci, face: kr.f, n: kr.n, kind: 'under', max: rs.totalMax };
  }
  return null;
}

/**
 * Shared scanner for matched collinear Corral pairs:
 *  - `wantMode === 'adjX'` (`corralSameLineLink`, Hard w=54): adjacent seeing pair forces E_OFF between fA & fB.
 *  - `wantMode === 'thirdClue'` (`corralSameLineBreak`, Expert w=82): any-distance seeing pair where both-In or
 *    both-Out (flooded across E_OFFs) breaks a 3rd Corral clue -> shades both fA and fB to the surviving side.
 */
function scanCorralSameLineMatched(P, st, opts, wantMode) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fc = P.cols - 1, fe = P.faceEdges;
  const faceExt = P.faceExterior || null;
  const fast = !!(opts && opts.fast);
  const out = [];
  const seen = new Set();

  const scanAxis = (groups, isRow) => {
    const posDir = isRow ? 1 : 2;
    const perpDirs = isRow ? [0, 2] : [1, 3];
    const axis = isRow ? 'row' : 'column';
    for (let gi = 0; gi < groups.length; gi++) {
      const line = groups[gi];
      const len = line.length;
      if (len < 2) continue;
      for (let i = 0; i < len; i++) {
        const ciA = line[i];
        const A = corral[ciA];
        const sideA = resolvedCorralSide(A, face);
        if (!sideA) continue;
        const wantCol = sideA;
        const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
        let rsA = null;

        for (let j = i + 1; j < len; j++) {
          const ciB = line[j];
          const B = corral[ciB];
          const dist = isRow ? (B.c - A.c) : (B.r - A.r);
          if (wantMode === 'adjX' && dist > 1) break;
          if (resolvedCorralSide(B, face) !== wantCol) break;

          // Verify A and B are guaranteed visible to each other along the shared axis
          let connected = true;
          let cr = A.r, cc = A.c;
          for (let s = 0; s < dist; s++) {
            const x = fe[(cr * fc + cc) * 4 + posDir];
            cr += DR[posDir]; cc += DC[posDir];
            const nf = cr * fc + cc;
            if ((faceExt && faceExt[nf]) || (x >= 0 && e[x] === E_ON)) { connected = false; break; }
            if (face[nf] !== wantCol && (x >= 0 && e[x] !== E_OFF)) { connected = false; break; }
          }
          if (!connected) break;

          if (!rsA) {
            rsA = corralRayStatsCopy(A, e, face, wantCol);
            if (rsA.totalMin > A.n || rsA.totalMax < A.n) break;
          }
          const rsB = corralRayStatsCopy(B, e, face, wantCol);
          if (rsB.totalMin > B.n || rsB.totalMax < B.n) continue;

          for (let pi = 0; pi < 2; pi++) {
            const d = perpDirs[pi], otherD = perpDirs[1 - pi];
            if (rsA.minV[otherD] !== rsA.maxV[otherD] || rsB.minV[otherD] !== rsB.maxV[otherD]) continue;
            if (rsA.minV[d] >= rsA.maxV[d] || rsB.minV[d] >= rsB.maxV[d]) continue;
            if ((A.n - rsA.minV[otherD] - rsA.minV[d]) !== (B.n - rsB.minV[otherD] - rsB.minV[d])) continue;

            const fA = A.rayFaces[d][rsA.minV[d]];
            const fB = B.rayFaces[d][rsB.minV[d]];
            if (face[fA] !== 0 || face[fB] !== 0 || fA === fB) continue;

            if (wantMode === 'adjX') {
              if (rsA.minV[d] !== rsB.minV[d]) continue;
              const x = fe[fA * 4 + posDir];
              if (x < 0 || e[x] !== E_UNKNOWN || seen.has(x)) continue;
              seen.add(x);
              out.push({
                sets: [['e', x, E_OFF]],
                info: {
                  corralIdx: ciA, corralIdx2: ciB, face: A.f, face2: B.f, n: A.n, n2: B.n,
                  fA, fB, dir: d, axis, wantCol, edge: x,
                },
              });
              if (fast) return true;
            } else {
              const pKey = fA < fB ? `${fA}:${fB}` : `${fB}:${fA}`;
              if (seen.has(pKey)) continue;

              const fBothWant = face.slice();
              const okWant = floodCorralFace(P, e, fBothWant, [fA, fB], wantCol);
              const brkWant = okWant ? findBrokenCorralIn(P, e, fBothWant) : { ci: -1, face: -1, kind: 'border' };

              const fBothOpp = face.slice();
              const okOpp = floodCorralFace(P, e, fBothOpp, [fA, fB], oppCol);
              const brkOpp = okOpp ? findBrokenCorralIn(P, e, fBothOpp) : { ci: -1, face: -1, kind: 'border' };

              if (Boolean(brkWant) !== Boolean(brkOpp)) {
                const forceCol = brkWant ? oppCol : wantCol;
                const broke = brkWant || brkOpp;
                const sets = [];
                const seenHole = P.hasVoids ? new Set() : null;
                pushCorralFaceSet(P, face, fA, forceCol, sets, seenHole);
                pushCorralFaceSet(P, face, fB, forceCol, sets, seenHole);
                if (sets.length) {
                  seen.add(pKey);
                  out.push({
                    sets,
                    info: {
                      corralIdx: ciA, corralIdx2: ciB, face: A.f, face2: B.f, n: A.n, n2: B.n,
                      face3: broke.face, n3: broke.n,
                      fA, fB, dir: d, axis, dist, wantCol, forceCol, broke,
                    },
                  });
                  if (fast) return true;
                }
              }
            }
          }
        }
      }
    }
    return false;
  };

  if (P._corralByRow && scanAxis(P._corralByRow, true)) return out;
  if (P._corralByCol) scanAxis(P._corralByCol, false);
  return out;
}

function findCorralSameLineLink(P, st, opts = null) {
  return scanCorralSameLineMatched(P, st, opts, 'adjX');
}

function findCorralSameLineBreak(P, st, opts = null) {
  return scanCorralSameLineMatched(P, st, opts, 'thirdClue');
}

/** Build flat CSR dual-face adjacency over non-E_ON edges (optionally skipping `banEdges`). */
function buildCorralDualGraph(P, e, banEdges = null) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F, V = F + 1;
  const dual = getDualEdges(P);
  const head = new Int32Array(V).fill(-1);
  const to = new Int32Array(dual.n * 2);
  const next = new Int32Array(dual.n * 2);
  let ptr = 0;
  for (let i = 0; i < dual.n; i++) {
    const x = dual.ex[i];
    if (e[x] === E_ON || (banEdges && banEdges.has(x))) continue;
    const u = dual.fa[i], v = dual.fb[i];
    to[ptr] = v; next[ptr] = head[u]; head[u] = ptr++;
    to[ptr] = u; next[ptr] = head[v]; head[v] = ptr++;
  }
  return { F, EXT, V, head, to, next };
}

function checkCorralFaceConn(P, graph, faceArr) {
  const { F, EXT, V, head, to, next } = graph;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  const col = new Int8Array(V);
  col[EXT] = FACE_OUT;
  const inNodes = [], outNodes = [];
  for (let f = 0; f < F; f++) {
    if ((faceExt && faceExt[f]) || (faceRep && faceRep[f] !== f)) { col[f] = -1; continue; }
    const v = faceArr[f];
    if (v === FACE_IN) { col[f] = FACE_IN; inNodes.push(f); }
    else if (v === FACE_OUT) { col[f] = FACE_OUT; outNodes.push(f); }
  }
  const vis = new Uint8Array(V);
  const q = new Int32Array(V);
  const bfs = (start, forbid) => {
    vis.fill(0);
    let qh = 0, qt = 0;
    vis[start] = 1; q[qt++] = start;
    while (qh < qt) {
      const u = q[qh++];
      for (let he = head[u]; he !== -1; he = next[he]) {
        const w = to[he];
        if (!vis[w] && col[w] !== forbid && col[w] !== -1) { vis[w] = 1; q[qt++] = w; }
      }
    }
  };
  if (inNodes.length >= 2) {
    bfs(inNodes[0], FACE_OUT);
    for (let i = 1; i < inNodes.length; i++) if (!vis[inNodes[i]]) return 'splitIn';
  }
  if (outNodes.length >= 1) {
    bfs(EXT, FACE_IN);
    for (let i = 0; i < outNodes.length; i++) if (!vis[outNodes[i]]) return 'trapOut';
  }
  return null;
}

/**
 * Shared 1-step Corral extension & forced-cap helper used by `corralEscape` and `corralCapStarve`.
 * If extending Corral clue `kr` along ray `d` into its first blank square `f0` is within budget
 * (`totalMin + jump <= kr.n`), returns `{ f0, mn, jmp, newMin, sameFaces, caps }` where `sameFaces`
 * are the `jump` squares forced `wantCol` and `caps` are the perpendicular + far-end frontier squares
 * immediately forced `oppCol`. Returns `null` if invalid or no caps are forced.
 */
function corralExtendCaps(kr, e, face, wantCol, rs, d) {
  const mn = rs.minV[d], mx = rs.maxV[d], jmp = rs.jump[d];
  if (mn >= mx || jmp <= 0) return null;
  const newMin = rs.totalMin + jmp;
  if (newMin > kr.n) return null;
  const f0 = kr.rayFaces[d][mn];
  if (face[f0] !== 0) return null;

  const caps = [];
  for (let d2 = 0; d2 < 4; d2++) {
    if (d2 === d) continue;
    if (rs.minV[d2] < rs.maxV[d2] && (newMin === kr.n || (rs.jump[d2] > 0 && newMin + rs.jump[d2] > kr.n))) {
      caps.push(kr.rayFaces[d2][rs.minV[d2]]);
    }
  }
  const endIdx = mn + jmp;
  if (endIdx < mx) {
    let after = 0;
    const ray = kr.rays[d], rFaces = kr.rayFaces[d];
    while (endIdx + 1 + after < mx && (ray[endIdx + 1 + after] < 0 || e[ray[endIdx + 1 + after]] === E_OFF || face[rFaces[endIdx + 1 + after]] === wantCol)) {
      after++;
    }
    if (newMin === kr.n || newMin + 1 + after > kr.n) caps.push(rFaces[endIdx]);
  }
  if (!caps.length) return null;

  const sameFaces = [];
  for (let k = mn; k < mn + jmp; k++) sameFaces.push(kr.rayFaces[d][k]);
  return { f0, mn, jmp, newMin, sameFaces, caps };
}

/** Apply `sameFaces` (`wantCol`) and `caps` (`oppCol`) onto a face copy (expanding void holes). Returns `null` on conflict. */
function applyCorralExtendCaps(P, face, sameFaces, caps, wantCol, oppCol) {
  const tmpFace = face.slice();
  for (let k = 0; k < sameFaces.length; k++) {
    const rf = sameFaces[k];
    const grp = expandCorralHole(P, rf);
    if (grp) for (let gi = 0; gi < grp.length; gi++) tmpFace[grp[gi]] = wantCol;
    else tmpFace[rf] = wantCol;
  }
  for (let k = 0; k < caps.length; k++) {
    const cf = caps[k];
    const grp = expandCorralHole(P, cf);
    if (grp) {
      for (let gi = 0; gi < grp.length; gi++) {
        if (tmpFace[grp[gi]] === wantCol) return null;
        tmpFace[grp[gi]] = oppCol;
      }
    } else {
      if (tmpFace[cf] === wantCol) return null;
      tmpFace[cf] = oppCol;
    }
  }
  return tmpFace;
}

/**
 * Expert Rule (w=80): Corral Escape Connectivity (`corralEscape`).
 * Extending a Corral clue along ray `d` forces one or more opposite-side caps (on other rays
 * and/or the far end of `d`) that disconnect Inside or trap an Outside square away from the border
 * -> shade the frontier square opposite-side.
 */
function findCorralEscape(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const graph = buildCorralDualGraph(P, e);
  if (checkCorralFaceConn(P, graph, face)) return [];

  const corral = P.corral;
  const fast = !!(opts && opts.fast);
  const out = [];
  const seenTarget = new Set();

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const wantCol = resolvedCorralSide(kr, face);
    if (!wantCol) continue;
    const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
    const rs = corralRayStatsCopy(kr, e, face, wantCol);
    const rem = kr.n - rs.totalMin;
    if (rem <= 0 || rs.totalMax < kr.n) continue;

    for (let d = 0; d < 4; d++) {
      const ext = corralExtendCaps(kr, e, face, wantCol, rs, d);
      if (!ext) continue;
      const { f0, sameFaces, caps } = ext;
      const tKey = `${f0}:${oppCol}`;
      if (seenTarget.has(tKey)) continue;

      const tmpFace = applyCorralExtendCaps(P, face, sameFaces, caps, wantCol, oppCol);
      if (!tmpFace) continue;

      const reason = checkCorralFaceConn(P, graph, tmpFace);
      if (reason) {
        const sets = [];
        pushCorralFaceSet(P, face, f0, oppCol, sets);
        if (sets.length) {
          seenTarget.add(tKey);
          out.push({
            sets,
            info: {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d, f0, wantCol, oppCol,
              rem, caps, reason,
            },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

/**
 * Expert Rule (w=82): Corral Cap Conflict (`corralCapStarve`).
 * Pure face-level 1-step cap check (zero edge-chaining / degree-2 cascades):
 * extending Corral clue A along ray `d` forces `sameFaces` + `caps` (identical to `corralEscape`);
 * if those caps immediately starve another Corral clue B (`totalMax(B) < B.n`) or overshoot it
 * (`totalMin(B) > B.n`), then A's frontier square `f0` must be shaded opposite-side.
 */
function findCorralCapStarve(P, st, opts = null) {
  if (!P.hasCorral || P.corral.length < 2) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const corral = P.corral;
  const fc = P.cols - 1;
  const hasVoids = Boolean(P.hasVoids);

  // Bail immediately if any resolved Corral clue is already broken on `face`,
  // and cache each resolved clue's baseline reachable maxV per direction for exact cap filtering.
  const baseSide = new Uint8Array(corral.length);
  const baseMaxV = new Int16Array(corral.length * 4);
  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const side = resolvedCorralSide(kr, face);
    baseSide[ci] = side;
    if (!side) continue;
    const rs = corralRayStatsInto(kr, e, face, side, RS0);
    if (rs.totalMax < kr.n || rs.totalMin > kr.n) return [];
    const b4 = ci * 4;
    baseMaxV[b4] = rs.maxV[0];
    baseMaxV[b4 + 1] = rs.maxV[1];
    baseMaxV[b4 + 2] = rs.maxV[2];
    baseMaxV[b4 + 3] = rs.maxV[3];
  }

  const faceInClueReach = (kr2, ci2, targetF) => {
    if (targetF === kr2.f) return true;
    const b4 = ci2 * 4;
    const grp = expandCorralHole(P, targetF);
    for (let d2 = 0; d2 < 4; d2++) {
      const rFaces = kr2.rayFaces[d2];
      const lim = baseSide[ci2] ? baseMaxV[b4 + d2] : rFaces.length;
      for (let i = 0; i < lim; i++) {
        const rf = rFaces[i];
        if (rf === targetF) return true;
        if (grp && grp.includes(rf)) return true;
      }
    }
    return false;
  };

  const fast = !!(opts && opts.fast);
  const out = [];
  const seenTarget = new Set();

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const wantCol = baseSide[ci];
    if (!wantCol) continue;
    const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
    const rs = corralRayStatsCopy(kr, e, face, wantCol);
    const rem = kr.n - rs.totalMin;
    if (rem <= 0 || rs.totalMax < kr.n) continue;

    for (let d = 0; d < 4; d++) {
      const ext = corralExtendCaps(kr, e, face, wantCol, rs, d);
      if (!ext) continue;
      const { f0, sameFaces, caps } = ext;
      const tKey = `${f0}:${oppCol}`;
      if (seenTarget.has(tKey)) continue;

      const tmpFace = applyCorralExtendCaps(P, face, sameFaces, caps, wantCol, oppCol);
      if (!tmpFace) continue;

      // Fast row/col filter: a non-void Corral clue B only inspects squares in its own row or column
      let bestHit = null;
      for (let ci2 = 0; ci2 < corral.length; ci2++) {
        if (ci2 === ci) continue;
        const kr2 = corral[ci2];
        const want2 = baseSide[ci2] || resolvedCorralSide(kr2, tmpFace);
        if (!want2) continue;
        if (!hasVoids) {
          let touches = false;
          for (let k = 0; k < caps.length; k++) {
            const cf = caps[k];
            if (((cf / fc) | 0) === kr2.r || (cf % fc) === kr2.c) { touches = true; break; }
          }
          if (!touches) {
            for (let k = 0; k < sameFaces.length; k++) {
              const sf = sameFaces[k];
              if (((sf / fc) | 0) === kr2.r || (sf % fc) === kr2.c) { touches = true; break; }
            }
          }
          if (!touches) continue;
        }
        const rs2 = corralRayStatsInto(kr2, e, tmpFace, want2, RS1);
        const kind = rs2.totalMax < kr2.n ? 'starve' : (rs2.totalMin > kr2.n ? 'over' : null);
        if (!kind) continue;
        const got = kind === 'starve' ? rs2.totalMax : rs2.totalMin;
        // Filter caps to those actually lying within B's reachable sightlines (never behind an existing wall)
        const usedCaps = [];
        for (let k = 0; k < caps.length; k++) {
          if (faceInClueReach(kr2, ci2, caps[k])) usedCaps.push(caps[k]);
        }
        const usedSame = [];
        for (let k = 0; k < sameFaces.length; k++) {
          if (faceInClueReach(kr2, ci2, sameFaces[k])) usedSame.push(sameFaces[k]);
        }
        if (!usedCaps.length && !usedSame.length) continue;
        const hit = {
          ci2, kr2, want2, kind, got,
          usedCaps,
          usedSame,
        };
        const hitScore = usedCaps.length + usedSame.length;
        const bestScore = bestHit ? (bestHit.usedCaps.length + bestHit.usedSame.length) : 999;
        if (!bestHit || hitScore < bestScore) {
          bestHit = hit;
          if (fast || hitScore === 1) break;
        }
      }

      if (bestHit) {
        const sets = [];
        pushCorralFaceSet(P, face, f0, oppCol, sets);
        if (sets.length) {
          seenTarget.add(tKey);
          out.push({
            sets,
            info: {
              corralIdx: ci, face: kr.f, n: kr.n, dir: d, f0, wantCol, oppCol, rem,
              caps: bestHit.usedCaps,
              sameHit: bestHit.usedSame,
              brokeIdx: bestHit.ci2,
              brokeFace: bestHit.kr2.f,
              brokeN: bestHit.kr2.n,
              brokeSide: bestHit.want2,
              brokeKind: bestHit.kind,
              brokeGot: bestHit.got,
            },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

// Reusable scratch buffers for single-pass O(V+E) Tarjan articulation points in `findCorralArticulations`
let krArtCap = 0;
let krArtCol = new Int8Array(0);
let krArtTarget = new Uint8Array(0);
let krArtDisc = new Int32Array(0);
let krArtLow = new Int32Array(0);
let krArtTCnt = new Int32Array(0);
let krArtMark = new Uint8Array(0);
let krArtStackU = new Int32Array(0);
let krArtStackE = new Int32Array(0);
let krArtStackPE = new Int32Array(0);
let krArtHead = new Int32Array(0);
let krArtEdgeCap = 0;
let krArtTo = new Int32Array(0);
let krArtNext = new Int32Array(0);

function ensureKrArtScratch(V, E2) {
  if (krArtCap < V) {
    krArtCap = Math.max(V, krArtCap * 2, 64);
    krArtCol = new Int8Array(krArtCap);
    krArtTarget = new Uint8Array(krArtCap);
    krArtDisc = new Int32Array(krArtCap);
    krArtLow = new Int32Array(krArtCap);
    krArtTCnt = new Int32Array(krArtCap);
    krArtMark = new Uint8Array(krArtCap);
    krArtStackU = new Int32Array(krArtCap);
    krArtStackE = new Int32Array(krArtCap);
    krArtStackPE = new Int32Array(krArtCap);
    krArtHead = new Int32Array(krArtCap);
  }
  if (krArtEdgeCap < E2) {
    krArtEdgeCap = Math.max(E2, krArtEdgeCap * 2, 128);
    krArtTo = new Int32Array(krArtEdgeCap);
    krArtNext = new Int32Array(krArtEdgeCap);
  }
}

/**
 * Find all blank squares (or E_OFF-glued blank components contracted into super-nodes) whose
 * removal (shading opposite-side) disconnects the known `side` squares in the dual graph after
 * optionally removing `banEdges`.
 */
function findCorralArticulations(P, e, faceArr, side, banEdges = null) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F, V = F + 1;
  const dual = getDualEdges(P);
  const forbid = side === FACE_IN ? FACE_OUT : FACE_IN;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  ensureKrArtScratch(V, dual.n * 2);
  const col = krArtCol;
  const isTarget = krArtTarget;
  isTarget.fill(0, 0, V);
  col[EXT] = FACE_OUT;
  let firstTarget = -1;
  let targetCount = 0;
  for (let f = 0; f < F; f++) {
    if ((faceExt && faceExt[f]) || (faceRep && faceRep[f] !== f)) { col[f] = -1; continue; }
    col[f] = faceArr[f];
    if (faceArr[f] === side) {
      isTarget[f] = 1;
      if (firstTarget < 0) firstTarget = f;
      targetCount++;
    }
  }
  if (side === FACE_OUT) {
    isTarget[EXT] = 1;
    if (firstTarget < 0) firstTarget = EXT;
    targetCount++;
  }
  if (targetCount < 2) return new Set();

  // Contract E_OFF-glued blank face components (dominoes/polyominoes joined by ✕) into super-nodes
  const { rep } = buildOffBlankSuperNodes(V, F, dual, e, col, 0);

  // Build contracted CSR dual adjacency over all non-ON, non-banned edges
  const head = krArtHead;
  const to = krArtTo;
  const next = krArtNext;
  head.fill(-1, 0, V);
  let ptr = 0;
  for (let i = 0; i < dual.n; i++) {
    const x = dual.ex[i];
    if (e[x] === E_ON || (banEdges && banEdges.has(x))) continue;
    const u = rep[dual.fa[i]], v = rep[dual.fb[i]];
    if (u === v) continue;
    to[ptr] = v; next[ptr] = head[u]; head[u] = ptr++;
    to[ptr] = u; next[ptr] = head[v]; head[v] = ptr++;
  }

  // Single-pass iterative Tarjan DFS rooted at `firstTarget` (which has col === side !== 0, so never a blank candidate)
  const disc = krArtDisc;
  const low = krArtLow;
  const tCnt = krArtTCnt;
  const isArtic = krArtMark;
  const stackU = krArtStackU;
  const stackE = krArtStackE;
  const stackPE = krArtStackPE;
  disc.fill(0, 0, V);
  isArtic.fill(0, 0, V);

  let timer = 0;
  disc[firstTarget] = low[firstTarget] = ++timer;
  tCnt[firstTarget] = 1;
  stackU[0] = firstTarget;
  stackE[0] = head[firstTarget];
  stackPE[0] = -1;
  let top = 1;

  while (top > 0) {
    const idx = top - 1;
    const u = stackU[idx];
    const he = stackE[idx];
    if (he !== -1) {
      stackE[idx] = next[he];
      if (he === (stackPE[idx] ^ 1)) continue;
      const v = to[he];
      const c = col[v];
      if (c === forbid || c === -1) continue;
      if (disc[v] === 0) {
        disc[v] = low[v] = ++timer;
        tCnt[v] = isTarget[v];
        stackU[top] = v;
        stackE[top] = head[v];
        stackPE[top] = he;
        top++;
      } else if (disc[v] < low[u]) {
        low[u] = disc[v];
      }
    } else {
      top--;
      if (top > 0) {
        const p = stackU[top - 1];
        if (low[u] < low[p]) low[p] = low[u];
        tCnt[p] += tCnt[u];
        if (tCnt[u] > 0 && p !== firstTarget && low[u] >= disc[p]) isArtic[p] = 1;
      }
    }
  }
  if (tCnt[firstTarget] < targetCount) return null;

  const artics = new Set();
  for (let f = 0; f < F; f++) {
    if (col[f] === 0 && isArtic[rep[f]]) artics.add(f);
  }
  return artics;
}

/**
 * Expert Rule (w=81): Corral Barrier Bottleneck (`corralReachCut`).
 * Along a Corral clue's ray, no simple `wantCol` path between known `wantCol` regions can cross
 * a ray edge if crossing it would overshoot `rem` — either via an E_OFF-glued chunk 1 + chunk 2,
 * or via a blank 1-wide straight tunnel walled on both perpendicular sides (`rem >= 2`).
 * Cutting that edge (from 1 or 2 clues) in the contracted dual-face connectivity graph exposes
 * bottleneck square(s) (including E_OFF-glued blank dominoes/polyominoes) forced to match `wantCol`.
 */
function findCorralReachCut(P, st, opts = null) {
  if (!P.hasCorral) return [];
  const fv = buildCorralFaceView(P, st, opts);
  if (fv.conflict) return [];
  const face = fv.face;
  const e = st.e;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;

  const isPerpWalled = (rf, pd, wantCol, oppCol) => {
    const px = fe[rf * 4 + pd];
    if (px < 0 || e[px] === E_ON) return true;
    const rr = ((rf / fc) | 0) + DR[pd];
    const cc = (rf % fc) + DC[pd];
    if (rr < 0 || rr >= fr || cc < 0 || cc >= fc) return wantCol === FACE_IN;
    const nb = rr * fc + cc;
    if (faceExt && faceExt[nb]) return wantCol === FACE_IN;
    return face[nb] === oppCol;
  };

  const barriers = [];
  const corral = P.corral;
  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const wantCol = resolvedCorralSide(kr, face);
    if (!wantCol) continue;
    const oppCol = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
    const rs = corralRayStatsInto(kr, e, face, wantCol, RS0);
    const rem = kr.n - rs.totalMin;
    if (rem <= 0 || rs.totalMax < kr.n) continue;

    const cutEdges = [];
    const cutSeen = new Set();
    const cutPairs = [];
    let hasTunnel = false;
    let minOver = 0;
    const addCut = (x, tunnel = false, over = 0, nearF = -1, farF = -1) => {
      if (!cutSeen.has(x)) {
        cutSeen.add(x);
        cutEdges.push(x);
        if (nearF >= 0 && farF >= 0) cutPairs.push([nearF, farF]);
        if (tunnel) hasTunnel = true;
        if (over > 0 && (minOver === 0 || over < minOver)) minOver = over;
      }
    };

    for (let d = 0; d < 4; d++) {
      const m = rs.minV[d], mx = rs.maxV[d];
      if (m >= mx) continue;
      const ray = kr.rays[d], rFaces = kr.rayFaces[d];
      // 1. E_OFF-glued chunk 1 + adjacent chunk 2 > rem
      let p2 = m + 1;
      while (p2 < mx && (ray[p2] < 0 || e[ray[p2]] === E_OFF)) p2++;
      const j1 = p2 - m;
      if (p2 < mx && j1 <= rem) {
        const cutEdge = ray[p2];
        if (cutEdge >= 0 && e[cutEdge] === E_UNKNOWN) {
          let p3 = p2 + 1;
          while (p3 < mx && (ray[p3] < 0 || e[ray[p3]] === E_OFF || face[rFaces[p3]] === wantCol)) p3++;
          const add = j1 + (p3 - p2);
          if (add > rem) addCut(cutEdge, false, rs.totalMin + add, rFaces[p2 - 1], rFaces[p2]);
        }
      }
      // 2. Generalized blank 1-wide straight tunnel: if rf[m..k] (k-m+1 <= rem) are all blank,
      //    non-hole, and walled on both perpendicular sides, any simple `wantCol` path between
      //    known targets crossing rx[k+1] must traverse the entire tunnel + chunk at k+1 -> cut rx[k+1]
      //    whenever tunnelLen + chunk2 > rem (covers all rem >= 2 blank 1-wide tunnels at k = m + rem - 1).
      const pd1 = (d + 1) & 3, pd2 = (d + 3) & 3;
      for (let k = m; k < mx - 1 && (k - m) < rem; k++) {
        const rf = rFaces[k];
        if (face[rf] !== 0) break;
        if (faceHoleId && faceHoleId[rf] >= 0) break;
        if (!isPerpWalled(rf, pd1, wantCol, oppCol) || !isPerpWalled(rf, pd2, wantCol, oppCol)) break;
        const cutEdge = ray[k + 1];
        if (cutEdge < 0 || e[cutEdge] !== E_UNKNOWN) continue;
        let p3 = k + 2;
        while (p3 < mx && (ray[p3] < 0 || e[ray[p3]] === E_OFF || face[rFaces[p3]] === wantCol)) p3++;
        const add = (k - m + 1) + (p3 - (k + 1));
        if (add > rem) {
          addCut(cutEdge, true, rs.totalMin + add, rFaces[k], rFaces[k + 1]);
          break;
        }
      }
    }
    if (cutEdges.length) barriers.push({ ci, face: kr.f, n: kr.n, wantCol, rem, seen: rs.totalMin, minOver, cutEdges, cutPairs, hasTunnel });
  }
  if (!barriers.length) return [];

  // In non-fast (hint) mode, classify whether the barrier clue itself is cut off from the rest of
  // `wantCol` when `cutEdges` and `forced` are removed, or locate a representative trapped square.
  const classifyTrap = (wantCol, cutEdges, forced, clueFace) => {
    const F = fr * fc, EXT = F, V = F + 1;
    const forbid = wantCol === FACE_IN ? FACE_OUT : FACE_IN;
    const banE = new Set(cutEdges);
    const banF = new Set(forced);
    const dual = getDualEdges(P);
    const vis = new Uint8Array(V);
    const q = new Int32Array(V);
    const seed = wantCol === FACE_OUT ? EXT : clueFace;
    let qh = 0, qt = 0;
    if (!banF.has(seed) && (seed === EXT || face[seed] !== forbid)) {
      vis[seed] = 1; q[qt++] = seed;
    }
    while (qh < qt) {
      const u = q[qh++];
      for (let i = 0; i < dual.n; i++) {
        const x = dual.ex[i];
        if (e[x] === E_ON || banE.has(x)) continue;
        const a = dual.fa[i], b = dual.fb[i];
        const w = a === u ? b : (b === u ? a : -1);
        if (w < 0 || vis[w] || banF.has(w)) continue;
        if (w === EXT) { if (wantCol === FACE_IN) continue; }
        else if (face[w] === forbid || (faceExt && faceExt[w])) continue;
        vis[w] = 1; q[qt++] = w;
      }
    }
    if (wantCol === FACE_OUT) {
      if (!vis[clueFace]) return { clueTrapped: true, trappedFace: clueFace };
      for (let f = 0; f < F; f++) if (face[f] === FACE_OUT && !vis[f]) return { clueTrapped: false, trappedFace: f };
      return { clueTrapped: false, trappedFace: -1 };
    }
    let clueSide = 0, otherSide = 0, firstOther = -1;
    for (let f = 0; f < F; f++) {
      if (face[f] !== FACE_IN) continue;
      if (vis[f]) clueSide++;
      else { otherSide++; if (firstOther < 0) firstOther = f; }
    }
    if (otherSide === 0) return { clueTrapped: false, trappedFace: -1 };
    if (clueSide <= otherSide) return { clueTrapped: true, trappedFace: clueFace };
    return { clueTrapped: false, trappedFace: firstOther };
  };

  const hasLinkedPair = (forced) => {
    if (forced.length < 2) return false;
    const fSet = new Set(forced);
    for (let i = 0; i < forced.length; i++) {
      const f = forced[i], f4 = f * 4;
      const r = (f / fc) | 0, c = f % fc;
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x < 0 || e[x] !== E_OFF) continue;
        const nr = r + DR[d], nc = c + DC[d];
        if (nr >= 0 && nr < fr && nc >= 0 && nc < fc && fSet.has(nr * fc + nc)) return true;
      }
    }
    return false;
  };

  // Lazily compute baseline articulation sets only when barriers exist (and bail if either side is already broken)
  let baseIn = undefined;
  let baseOut = undefined;
  const getBase = (side) => {
    if (side === FACE_IN) {
      if (baseIn === undefined) baseIn = findCorralArticulations(P, e, face, FACE_IN);
      return baseIn;
    }
    if (baseOut === undefined) baseOut = findCorralArticulations(P, e, face, FACE_OUT);
    return baseOut;
  };
  if (!getBase(FACE_IN) || !getBase(FACE_OUT)) return [];

  const fast = !!(opts && opts.fast);
  const out = [];
  const seen = new Set();

  // 1. Single-clue barrier cuts
  for (let i = 0; i < barriers.length; i++) {
    const bc = barriers[i];
    const base = getBase(bc.wantCol);
    const art = findCorralArticulations(P, e, face, bc.wantCol, new Set(bc.cutEdges));
    if (!art) continue;
    const forced = [];
    for (const f of art) if (!base.has(f)) forced.push(f);
    if (!forced.length) continue;
    const sets = [];
    const seenHole = P.hasVoids ? new Set() : null;
    for (let k = 0; k < forced.length; k++) pushCorralFaceSet(P, face, forced[k], bc.wantCol, sets, seenHole);
    if (sets.length) {
      const key = `${bc.wantCol}:${sets.map((s) => s[1]).sort((a, b) => a - b).join(',')}`;
      if (!seen.has(key)) {
        seen.add(key);
        const trap = fast ? { clueTrapped: false, trappedFace: -1 } : classifyTrap(bc.wantCol, bc.cutEdges, forced, bc.face);
        out.push({
          sets,
          info: {
            corralIdx: bc.ci, face: bc.face, n: bc.n,
            corralIdx2: -1, face2: -1, n2: 0,
            wantCol: bc.wantCol, cutEdges: bc.cutEdges, cutPairs: bc.cutPairs, forced,
            seen: bc.seen, minOver: bc.minOver,
            tunnel: bc.hasTunnel, linked: hasLinkedPair(forced),
            clueTrapped: trap.clueTrapped, trappedFace: trap.trappedFace,
          },
        });
        if (fast) return out;
      }
    }
  }

  // 2. Two-clue barrier cuts (same side)
  for (let i = 0; i < barriers.length; i++) {
    for (let j = i + 1; j < barriers.length; j++) {
      const a = barriers[i], b = barriers[j];
      if (a.wantCol !== b.wantCol) continue;
      const base = getBase(a.wantCol);
      const cutEdges = [...a.cutEdges, ...b.cutEdges];
      const art = findCorralArticulations(P, e, face, a.wantCol, new Set(cutEdges));
      if (!art) continue;
      const forced = [];
      for (const f of art) {
        if (!base.has(f) && !out.some((h) => h.info.wantCol === a.wantCol && h.info.forced.includes(f))) {
          forced.push(f);
        }
      }
      if (!forced.length) continue;
      const sets = [];
      const seenHole = P.hasVoids ? new Set() : null;
      for (let k = 0; k < forced.length; k++) pushCorralFaceSet(P, face, forced[k], a.wantCol, sets, seenHole);
      if (sets.length) {
        const key = `${a.wantCol}:${sets.map((s) => s[1]).sort((a, b) => a - b).join(',')}`;
        if (!seen.has(key)) {
          seen.add(key);
          const trap = fast ? { clueTrapped: false, trappedFace: -1 } : classifyTrap(a.wantCol, cutEdges, forced, a.face);
          out.push({
            sets,
            info: {
              corralIdx: a.ci, face: a.face, n: a.n,
              corralIdx2: b.ci, face2: b.face, n2: b.n,
              wantCol: a.wantCol, cutEdges, cutPairs: [...a.cutPairs, ...b.cutPairs], forced,
              tunnel: a.hasTunnel || b.hasTunnel, linked: hasLinkedPair(forced),
              clueTrapped: trap.clueTrapped, trappedFace: trap.trappedFace,
            },
          });
          if (fast) return out;
        }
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
    id: 'corralGrayCommon',
    tier: 'Medium',
    weight: 12,
    find: findCorralGrayCommon,
    label: 'a ray edge or square around an undecided gray Corral clue that is forced whether the clue is Inside or Outside is forced immediately',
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
    id: 'corralChunkSum',
    tier: 'Hard',
    weight: 30,
    find: findCorralChunkSum,
    label: 'exact discrete ray chunk lengths (accounting for crossed-out chunks and shaded squares) force a Corral clue to extend or cap a direction',
  },
  {
    id: 'corralCorridor',
    tier: 'Hard',
    weight: 32,
    find: findCorralCorridor,
    label: 'a forced corridor of two-exit corners must be all fence or all open, and one choice breaks a Corral number’s sightline',
  },
  {
    id: 'corralDiagShare',
    tier: 'Hard',
    weight: 38,
    find: findCorralDiagShare,
    label: 'two diagonally adjacent Corral numbers sharing two corner squares constrain each other’s remaining reach (requiring at least one or allowing at most one of the shared corners)',
  },
  {
    id: 'corralSameLineLink',
    tier: 'Hard',
    weight: 54,
    find: findCorralSameLineLink,
    label: 'two adjacent same-side Corral numbers with the same remaining perpendicular need force their adjacent frontier squares to match, crossing out the edge between them',
  },
  {
    id: 'corralEscape',
    tier: 'Expert',
    weight: 80,
    find: findCorralEscape,
    label: 'extending a Corral number along a ray forces caps that disconnect Inside or trap an Outside region away from the border',
  },
  {
    id: 'corralReachCut',
    tier: 'Expert',
    weight: 81,
    find: findCorralReachCut,
    label: 'a Corral number’s overshoot barrier prevents Inside or Outside shading from crossing a ray edge, creating a connectivity bottleneck elsewhere',
  },
  {
    id: 'corralCapStarve',
    tier: 'Expert',
    weight: 82,
    find: findCorralCapStarve,
    label: 'extending a Corral number along a ray forces caps that immediately starve or overshoot another Corral number',
  },
  {
    id: 'corralSameLineBreak',
    tier: 'Expert',
    weight: 82,
    find: findCorralSameLineBreak,
    label: 'two collinear Corral numbers force two frontier squares to match, and making both one side breaks a third Corral number (or connects Inside to the border)',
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
    const wantCol = st.face ? resolvedCorralSide(kr, st.face) : 0;
    const rs = wantCol ? corralRayStatsInto(kr, e, st.face, wantCol, RS0) : rayStatsInto(kr, e, null, RS0);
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
    const res = scanCorralBoundOne(ci, kr, e, st.face, false, (sets, info) => tryEmit('corralBound', sets, info));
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
    case 'corralGrayCommon':
      return `whether the gray ${info.n} at ${fn} is inside or outside, its ${DIR_WORD[info.dir]} sightline forces a mark`;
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
    case 'corralChunkSum':
      return `discrete ray chunk lengths on the ${info.n} at ${fn} force its ${DIR_WORD[info.dir]} sightline`;
    case 'corralCorridor':
      return `the forced corridor next to the ${info.n} at ${fn} must be ${info.val === E_ON ? 'drawn' : 'crossed out'} to keep its sightline valid`;
    case 'corralDiagShare':
      return `the diagonally adjacent ${info.n} at ${fn} and ${info.n2} at ${faceName(P, info.face2)} share two corner squares, forcing ${DIR_WORD[info.dir]}`;
    case 'corralSameLineLink':
      return `the aligned ${info.n} at ${fn} and ${info.n2} at ${faceName(P, info.face2)} force their adjacent ${DIR_WORD[info.dir]} frontier squares to match`;
    case 'corralEscape':
      return `extending the ${info.n} at ${fn} ${DIR_WORD[info.dir]} would force caps that disconnect ${info.reason === 'splitIn' ? 'Inside' : 'Outside'}`;
    case 'corralReachCut':
      return `overshoot barriers from the ${info.n} at ${fn} create a ${info.wantCol === FACE_IN ? 'Inside' : 'Outside'} connectivity bottleneck`;
    case 'corralCapStarve':
      return `extending the ${info.n} at ${fn} ${DIR_WORD[info.dir]} would force caps that ${info.brokeKind === 'starve' ? 'starve' : 'overshoot'} the ${info.brokeN} at ${faceName(P, info.brokeFace)}`;
    case 'corralSameLineBreak':
      return `the aligned ${info.n} at ${fn} and ${info.n2} at ${faceName(P, info.face2)} force two matching frontier squares whose opposite color breaks a third clue`;
    default:
      return null;
  }
}

/** Explain a Corral human rule step for Hint. Returns { text, nudge, faces } or null if not a Corral rule. */
function explainCorralStep(P, step, helpers) {
  const { rule, info = {}, targets } = step;
  const { faceName, cellName, edgeName, joinList, describeMarks, roles, nudgeRoles, chain, ann, st } = helpers;
  const marks = describeMarks(P, targets);
  const dirWord = info.dir !== undefined ? DIR_WORD[info.dir] : '';
  const capFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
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
    case 'corralGrayCommon': {
      const fTag = fRef(info.face);
      const faces = {
        in: [],
        out: [],
        clue: [],
        focus: [info.face],
        anchored: true,
      };
      if (info.mode === 'shade') {
        const wantWord = info.wantCol === FACE_IN ? 'Inside' : 'Outside';
        const oppWord = info.wantCol === FACE_IN ? 'Outside' : 'Inside';
        const tTag = fRef(info.f0);
        const extPhrase = `it must extend ${dirWord} through ${tTag} to reach ${info.n}`;
        const capPhrase = info.capKind === 'exact'
          ? `it already sees ${info.n} squares, so ${tTag} cannot match it`
          : `including ${tTag} would overshoot ${info.n} (giving at least ${info.capGot})`;
        return {
          nudge: `Check whether the gray ${info.n} at ${fTag} can work as Inside vs. Outside looking ${dirWord}.`,
          text: `Whether the gray ${info.n} at ${fTag} is ${wantWord} (${extPhrase}) or ${oppWord} (${capPhrase}), ${tTag} must be ${wantWord} — ${marks}.`,
          faces,
        };
      }
      if (info.mode === 'extend') {
        const text = info.needIn === info.needOut
          ? `Whether the gray ${info.n} at ${fTag} is Inside or Outside, it must extend at least ${info.commonNeed} ${info.commonNeed === 1 ? 'square' : 'squares'} ${dirWord} to reach ${info.n} — ${marks}.`
          : `The gray ${info.n} at ${fTag} must extend at least ${info.needIn} ${dirWord} if Inside and at least ${info.needOut} if Outside, so it extends at least ${info.commonNeed} ${dirWord} either way — ${marks}.`;
        return {
          nudge: `Check how far ${dirWord} the gray ${info.n} at ${fTag} must extend whether it is Inside or Outside.`,
          text,
          faces,
        };
      }
      const capDesc = (kind, got) => (
        kind === 'exact'
          ? `it already sees ${info.n}`
          : `extending ${dirWord} would give at least ${got} (> ${info.n})`
      );
      const text = info.inKind === 'exact' && info.outKind === 'exact'
        ? `Whether the gray ${info.n} at ${fTag} is Inside or Outside, it already sees ${info.n} squares and must close off ${dirWord} — ${marks}.`
        : `If the gray ${info.n} at ${fTag} is Inside, ${capDesc(info.inKind, info.inGot)}; if Outside, ${capDesc(info.outKind, info.outGot)} — either way it must close off ${dirWord}: ${marks}.`;
      return {
        nudge: `Check whether the gray ${info.n} at ${fTag} can extend ${dirWord} as Inside or as Outside.`,
        text,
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
    case 'corralChunkSum': {
      const faces = corralFaces([info.face]);
      const c1 = clueLabel(info.n, info.face);
      const otherStr = joinList((info.otherSums || [0]).map(String), 'or');
      if (info.mode === 'extend') {
        const text = info.isParity
          ? `The other open directions of ${c1} can only add an even number of squares, so to add ${info.rem} more it must extend ${dirWord} — ${marks}.`
          : `The other open directions of ${c1} can only add ${otherStr} squares, so to add ${info.rem} more it must extend at least ${info.minExtra} ${info.minExtra === 1 ? 'square' : 'squares'} ${dirWord} — ${marks}.`;
        return {
          nudge: `Check the exact chunk sizes ${c1} can add in each open direction (it needs ${info.rem} more).`,
          text,
          faces,
        };
      }
      const text = info.isParity
        ? `The other open directions of ${c1} can only add an even number of squares while ${dirWord} can only add odd chunks, so to add ${info.rem} more it cannot extend ${dirWord} — ${marks}.`
        : `${c1} needs ${info.rem} more and its other open directions can only add ${otherStr}, so extending ${dirWord} cannot reach ${info.n} — ${marks}.`;
      return {
        nudge: `Check the exact chunk sizes ${c1} can add in each open direction (it needs ${info.rem} more).`,
        text,
        faces,
      };
    }
    case 'corralDiagShare': {
      const [cB, cA] = twoClueLabels(info.n2, info.face2, info.n, info.face);
      const s1Tag = fRef(info.s1), s2Tag = fRef(info.s2);
      const faces = corralFaces([info.face, info.face2], [], [info.s1, info.s2]);
      if (info.mode === 'atLeast1Cap') {
        return {
          nudge: `Look at the two shared corner squares between ${cB} and ${cA}.`,
          text: capFirst(`${cB} must take at least one of ${s1Tag} or ${s2Tag}, so ${cA} already gains at least ${info.gA} ${info.gA === 1 ? 'square' : 'squares'} there and extending ${dirWord} would overshoot ${info.n} — ${marks}.`),
          faces,
        };
      }
      return {
        nudge: `Look at the two shared corner squares between ${cB} and ${cA}.`,
        text: capFirst(`${cB} can take at most one of ${s1Tag} or ${s2Tag}, so ${cA} can use at most one of those two directions and must extend ${dirWord} to reach ${info.n} — ${marks}.`),
        faces,
      };
    }
    case 'corralSameLineLink': {
      const [c1, c2] = twoClueLabels(info.n, info.face, info.n2, info.face2);
      const fATag = fRef(info.fA), fBTag = fRef(info.fB);
      const faces = corralFaces([info.face, info.face2], [], [info.fA, info.fB]);
      return {
        nudge: `Compare how far ${dirWord} ${c1} and ${c2} must extend.`,
        text: capFirst(`${c1} and ${c2} see each other along their ${info.axis} and must add the same number of squares ${dirWord}, so ${fATag} and ${fBTag} must be on the same side — ${marks}.`),
        faces,
      };
    }
    case 'corralEscape': {
      const c1 = clueLabel(info.n, info.face);
      const tTag = fRef(info.f0);
      const oppWord = info.oppCol === FACE_IN ? 'Inside' : 'Outside';
      const capTags = info.caps.map((f) => fRef(f));
      const capList = joinList(capTags);
      const connTarget = info.reason === 'splitIn' ? 'Inside connectivity' : 'Outside connectivity to the border';
      const why = info.reason === 'splitIn'
        ? 'splits Inside into disconnected regions'
        : 'traps an Outside region away from the border';
      const faces = { ...corralFaces([info.face]), problem: info.caps.slice() };
      const action = (targets.segOn.length || targets.segOff.length) ? marks : `shade ${tTag} ${oppWord}`;
      return {
        nudge: `Check what happens to ${connTarget} if ${c1} extends ${dirWord}.`,
        text: `Extending ${c1} ${dirWord} into ${tTag} forces ${capList} to be ${oppWord}, which ${why} — ${action}.`,
        faces,
      };
    }
    case 'corralReachCut': {
      const wantWord = info.wantCol === FACE_IN ? 'Inside' : 'Outside';
      const oppWord = info.wantCol === FACE_IN ? 'Outside' : 'Inside';
      const destPhrase = info.wantCol === FACE_IN ? 'the rest of Inside' : 'the board border';
      const connPhrase = info.wantCol === FACE_IN ? 'keep Inside connected' : 'stay connected to the border';
      const hasSecond = info.corralIdx2 !== undefined && info.corralIdx2 >= 0 && info.face2 >= 0;
      const clueList = hasSecond ? [info.face, info.face2] : [info.face];
      const cutPair = !hasSecond && !info.tunnel && info.cutPairs && info.cutPairs.length === 1 ? info.cutPairs[0] : null;
      const problemFaces = cutPair ? cutPair.filter((f) => f >= 0) : [];
      const faces = { ...corralFaces(clueList), ...(problemFaces.length ? { problem: problemFaces } : {}) };
      if (chain && info.cutEdges) chain.push(...info.cutEdges);
      const forcedList = info.forced || [];
      const tList = joinList(forcedList.map((f) => fRef(f)));
      const targetPhrase = info.linked ? `the ✕-linked squares ${tList}` : tList;
      const isEdgeAction = targets.segOn.length || targets.segOff.length;
      const shadeAction = isEdgeAction ? marks : `shade ${targetPhrase} ${wantWord}`;
      const shortShade = isEdgeAction ? marks : `shade ${tList} ${wantWord}`;
      if (hasSecond) {
        const [c1, c2] = twoClueLabels(info.n, info.face, info.n2, info.face2);
        const barrierPhrase = info.tunnel
          ? `Neither ${c1} nor ${c2} allows a ${wantWord} connection across its dashed edge without overshooting`
          : `Neither ${c1} nor ${c2} can have ${wantWord} shading on both sides of its dashed edge`;
        const trapPart = info.trappedFace >= 0 && !info.clueTrapped
          ? `keep ${fRef(info.trappedFace)} connected to ${destPhrase}`
          : connPhrase;
        return {
          nudge: `Check how far ${c1} and ${c2} can reach without overshooting, and how ${wantWord} shading stays connected around them.`,
          text: `${barrierPhrase}, so ${shadeAction} to ${trapPart}.`,
          faces,
        };
      }
      const c1 = clueLabel(info.n, info.face);
      const nudge = `Check how far ${c1} can reach without overshooting, and how ${wantWord} shading stays connected around it.`;
      const overNote = info.minOver > info.n ? `reaching ${info.minOver} > ${info.n}` : `overshooting ${info.n}`;
      if (info.tunnel) {
        if (info.clueTrapped) {
          return {
            nudge,
            text: `${capFirst(c1)} can’t reach ${destPhrase} through the walled corridor across the dashed edge (${overNote}), so ${shadeAction} to keep it connected.`,
            faces,
          };
        }
        if (info.trappedFace >= 0) {
          return {
            nudge,
            text: `${fRef(info.trappedFace)} can’t connect to ${destPhrase} through the walled corridor from ${c1} across the dashed edge (${overNote}), so ${shadeAction}.`,
            faces,
          };
        }
        return {
          nudge,
          text: `No ${wantWord} connection can pass through the walled corridor from ${c1} across the dashed edge (${overNote}), so ${shadeAction} to ${connPhrase}.`,
          faces,
        };
      }
      const ifHyp = info.linked
        ? `If ${targetPhrase} were ${oppWord}`
        : (forcedList.length === 1
          ? `If ${tList} were ${oppWord}`
          : (forcedList.length === 2
            ? `If either ${fRef(forcedList[0])} or ${fRef(forcedList[1])} were ${oppWord}`
            : `If any of ${tList} were ${oppWord}`));
      const crossDetail = cutPair
        ? `across the dashed edge (making ${fRef(cutPair[0])} and ${fRef(cutPair[1])} both ${wantWord}, ${overNote})`
        : `across the dashed edge (${overNote})`;
      if (info.clueTrapped) {
        return {
          nudge,
          text: `${ifHyp}, ${c1} could only connect to ${destPhrase} ${crossDetail} — so ${shortShade}.`,
          faces,
        };
      }
      const subj = info.trappedFace >= 0 ? fRef(info.trappedFace) : wantWord;
      return {
        nudge,
        text: `${ifHyp}, ${subj} could only connect to ${destPhrase} ${crossDetail} (breaking ${c1}) — so ${shortShade}.`,
        faces,
      };
    }
    case 'corralCapStarve': {
      const [c1, c2] = twoClueLabels(info.n, info.face, info.brokeN, info.brokeFace);
      const tTag = fRef(info.f0);
      const wantWord = info.wantCol === FACE_IN ? 'Inside' : 'Outside';
      const oppWord = info.oppCol === FACE_IN ? 'Inside' : 'Outside';
      const capTags = (info.caps || []).map((f) => fRef(f));
      const sameTags = (info.sameHit || []).filter((f) => f !== info.f0).map((f) => fRef(f));
      const brkTxt = info.brokeKind === 'starve'
        ? `leaves ${c2} with at most ${info.brokeGot} reachable squares (< ${info.brokeN})`
        : `makes ${c2} see at least ${info.brokeGot} squares (> ${info.brokeN})`;
      const problem = [...(info.caps || []), ...(info.sameHit || []).filter((f) => f !== info.f0)];
      const faces = { ...corralFaces([info.face, info.brokeFace]), problem };
      const action = (targets.segOn.length || targets.segOff.length) ? marks : `shade ${tTag} ${oppWord}`;
      let cause;
      if (capTags.length && sameTags.length) {
        cause = `forces ${joinList(sameTags)} ${wantWord} and ${joinList(capTags)} ${oppWord}`;
      } else if (capTags.length) {
        cause = `forces ${joinList(capTags)} to be ${oppWord}`;
      } else if (sameTags.length) {
        cause = `forces ${joinList(sameTags)} to be ${wantWord}`;
      } else {
        cause = `makes ${tTag} ${wantWord}`;
      }
      return {
        nudge: `Check what happens to ${c2} if ${c1} extends ${dirWord}.`,
        text: `Extending ${c1} ${dirWord} into ${tTag} ${cause}, which ${brkTxt} — ${action}.`,
        faces,
      };
    }
    case 'corralSameLineBreak': {
      const [c1, c2] = twoClueLabels(info.n, info.face, info.n2, info.face2);
      const fATag = fRef(info.fA), fBTag = fRef(info.fB);
      const forceWord = info.forceCol === FACE_IN ? 'Inside' : 'Outside';
      const badWord = info.forceCol === FACE_IN ? 'Outside' : 'Inside';
      const problem = info.broke && info.broke.face >= 0 ? [info.broke.face] : [];
      const faces = { ...corralFaces([info.face, info.face2], [], [info.fA, info.fB]), problem };
      const brkTxt = info.broke && info.broke.ci >= 0
        ? (info.broke.kind === 'over'
          ? `makes the ${info.broke.n} at ${fRef(info.broke.face)} see at least ${info.broke.got} (> ${info.broke.n})`
          : `leaves the ${info.broke.n} at ${fRef(info.broke.face)} with at most ${info.broke.max} (< ${info.broke.n})`)
        : 'connects Inside to the board border';
      const action = (targets.segOn.length || targets.segOff.length) ? marks : `shade ${fATag} and ${fBTag} ${forceWord}`;
      return {
        nudge: `Compare ${c1} and ${c2} — their ${dirWord} frontier squares must be on the same side.`,
        text: capFirst(`${c1} and ${c2} force ${fATag} and ${fBTag} to be both-or-neither; making both ${badWord} ${brkTxt}, so both must be ${forceWord} — ${action}.`),
        faces,
      };
    }
    default:
      return null;
  }
}

export const corralRules = {
  docSection: {
    id: 'variant-corral',
    title: 'Corral',
    icon: '🐄',
    summaryMd: 'Also known as **Bag** or **Cave**. Every circled number sits strictly **Inside** the single closed loop and counts the total number of **Inside** squares orthogonally visible from that square in all four directions (up, down, left, right), **including itself**, stopping in each direction at the loop fence or board edge. Every Corral square automatically anchors Inside/Outside shading (`faceShade`).',
    summaryHtml: 'Also known as <b>Bag</b> or <b>Cave</b>. Every circled number sits strictly <b>Inside</b> the single closed loop and counts the total number of <b>Inside</b> squares orthogonally visible from that square in all four directions (up, down, left, right), <b>including itself</b>, stopping in each direction at the loop fence or board edge. Every Corral square automatically anchors Inside/Outside shading (<a href="#faceShade"><code>faceShade</code></a>).',
  },
  auditLabel: 'Corral numbers',
  auditSeed: 67891,
  auditCompiled(P) {
    for (const kr of P.corral) {
      if (kr.n < 2 || kr.n > kr.maxPossible) return `invalid corral count ${kr.n}/${kr.maxPossible}`;
    }
    return null;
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
  rules: CORRAL_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedCorralOnClose,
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
};
