// Slitherlink constraint module (pure logic, no DOM).
//
// Rules: each numbered dual face (0..3) at (r, c) in the (rows-1) x (cols-1) square grid
// must have exactly `n` of its 4 surrounding grid edges on the single closed loop.
//
// CSV tokens: `r:c:S0` | `r:c:S1` | `r:c:S2` | `r:c:S3` (0-based face row/col).
// Works standalone (pure Slitherlink) or composed with Masyu circles, Full board (Hamiltonian cycle),
// givens, and Swiss cheese voids.

import { OFF, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import { canonFaceOf, getDualEdges, createParityDSU, linkKnownDualEdges } from '../dual.js';

export const CORNER_SPEC = [
  // [dr, dc, fEdgeA, fEdgeB, oppA, oppB, outDirA, outDirB, adjA: [dr,dc,contDir,perpOutDir], adjB: [dr,dc,contDir,perpOutDir]]
  [0, 0, 0, 3, 1, 2, 0, 3, [0, 1, 1, 0], [1, 0, 2, 3]], // NW
  [0, 1, 0, 1, 2, 3, 0, 1, [0, 0, 3, 0], [1, 1, 2, 1]], // NE
  [1, 1, 1, 2, 0, 3, 2, 1, [0, 1, 0, 1], [1, 0, 3, 2]], // SE
  [1, 0, 2, 3, 0, 1, 2, 3, [1, 1, 1, 2], [0, 0, 0, 3]], // SW
];

/** True if edge `x` borders at least one numbered Slitherlink face (with optional nonzero filter). */
export function isSlitherEdge(P, x, nonzeroOnly = true) {
  if (!P.hasSlither || !P.edgeFaces) return false;
  const f0 = P.edgeFaces[x * 2], f1 = P.edgeFaces[x * 2 + 1];
  const sn = P.slitherNum;
  if (nonzeroOnly) return (f0 >= 0 && sn[f0] > 0) || (f1 >= 0 && sn[f1] > 0);
  return (f0 >= 0 && sn[f0] >= 0) || (f1 >= 0 && sn[f1] >= 0);
}

/**
 * Check whether closing an edge `closingEdge` (currently UNKNOWN -> ON) would leave any
 * Slitherlink face unsatisfied. Returns the first unsatisfied face index, or -1 if all match.
 */
export function firstUnsatisfiedSlitherOnClose(P, st, closingEdge) {
  if (!P.hasSlither) return -1;
  const ef0 = P.edgeFaces[closingEdge * 2], ef1 = P.edgeFaces[closingEdge * 2 + 1];
  const fe = P.faceEdges, e = st.e, sl = P.slither;
  for (let si = 0; si < sl.length; si++) {
    const sc = sl[si];
    const f4 = sc.f * 4;
    let fon = (sc.f === ef0 || sc.f === ef1) ? 1 : 0;
    const e0 = fe[f4], e1 = fe[f4 + 1], e2 = fe[f4 + 2], e3 = fe[f4 + 3];
    if (e0 >= 0 && e[e0] === E_ON) fon++;
    if (e1 >= 0 && e[e1] === E_ON) fon++;
    if (e2 >= 0 && e[e2] === E_ON) fon++;
    if (e3 >= 0 && e[e3] === E_ON) fon++;
    if (fon !== sc.n) return sc.f;
  }
  return -1;
}

/**
 * Compile Slitherlink face clues onto puzzle `P`.
 * Expects `P.rows`, `P.cols`, `P.edgeA`, `P.faceExterior`, `P.faceHoleId` to already be computed.
 * Attaches: `slither`, `hasSlither`, `slitherNum` (Int8Array(F), -1 if empty), `slitherAt` (Int16Array(F)),
 * `faceEdges` (Int32Array(F * 4)), and `edgeFaces` (Int32Array(numEdges * 2), null when !hasSlither).
 */
export function compileSlither(P, raw) {
  const { rows, cols, numEdges, edgeA } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const rawSlither = Array.isArray(raw.slither) ? raw.slither : [];
  const hasRaw = rawSlither.length > 0;

  // Dual face adjacency tables (skip edgeFaces allocation when puzzle has no Slitherlink clues)
  const faceEdges = new Int32Array(F * 4).fill(-1);
  const edgeFaces = hasRaw ? new Int32Array(numEdges * 2).fill(-1) : null;
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      const e0 = 2 * (r * cols + c);
      const e1 = 2 * (r * cols + c + 1) + 1;
      const e2 = 2 * ((r + 1) * cols + c);
      const e3 = 2 * (r * cols + c) + 1;
      const f4 = f * 4;
      if (edgeA[e0] >= 0) {
        faceEdges[f4] = e0;
        if (edgeFaces) { if (edgeFaces[e0 * 2] < 0) edgeFaces[e0 * 2] = f; else edgeFaces[e0 * 2 + 1] = f; }
      }
      if (edgeA[e1] >= 0) {
        faceEdges[f4 + 1] = e1;
        if (edgeFaces) { if (edgeFaces[e1 * 2] < 0) edgeFaces[e1 * 2] = f; else edgeFaces[e1 * 2 + 1] = f; }
      }
      if (edgeA[e2] >= 0) {
        faceEdges[f4 + 2] = e2;
        if (edgeFaces) { if (edgeFaces[e2 * 2] < 0) edgeFaces[e2 * 2] = f; else edgeFaces[e2 * 2 + 1] = f; }
      }
      if (edgeA[e3] >= 0) {
        faceEdges[f4 + 3] = e3;
        if (edgeFaces) { if (edgeFaces[e3 * 2] < 0) edgeFaces[e3 * 2] = f; else edgeFaces[e3 * 2 + 1] = f; }
      }
    }
  }

  const slither = [];
  let slitherNum = null, slitherAt = null, isSlitherVertex = null, efOff = null, efData = null;
  if (hasRaw) {
    slitherNum = new Int8Array(F).fill(-1);
    slitherAt = new Int16Array(F).fill(-1);
    isSlitherVertex = new Uint8Array(P.N);
    rawSlither.forEach((sc, k) => {
      const { r, c, n } = sc;
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= fr || c >= fc) {
        throw new Error(`slitherlink clue out of bounds at ${r},${c}`);
      }
      if (!Number.isInteger(n) || n < 0 || n > 3) {
        throw new Error(`bad slitherlink clue value "${n}" at ${r},${c}`);
      }
      const f = r * fc + c;
      if (P.faceExterior && P.faceExterior[f]) throw new Error(`slitherlink clue on exterior void at ${r},${c}`);
      if (P.faceHoleId && P.faceHoleId[f] >= 0) throw new Error(`slitherlink clue on void hole at ${r},${c}`);
      if (slitherAt[f] >= 0) throw new Error(`duplicate slitherlink clue at ${r},${c}`);
      slitherAt[f] = k;
      slitherNum[f] = n;
      slither.push({ r, c, n, f });
      if (n > 0) {
        const tl = r * cols + c;
        const pri = n === 3 ? 2 : 1;
        if (pri > isSlitherVertex[tl]) isSlitherVertex[tl] = pri;
        if (pri > isSlitherVertex[tl + 1]) isSlitherVertex[tl + 1] = pri;
        if (pri > isSlitherVertex[tl + cols]) isSlitherVertex[tl + cols] = pri;
        if (pri > isSlitherVertex[tl + cols + 1]) isSlitherVertex[tl + cols + 1] = pri;
      }
    });

    // Precompute deduplicated CSR edge -> numbered-face wakeup list for propagate()
    const edgeLists = Array.from({ length: numEdges }, () => []);
    const addWake = (x, f) => {
      if (x < 0 || edgeA[x] < 0) return;
      const list = edgeLists[x];
      for (let i = 0; i < list.length; i++) if (list[i] === f) return;
      list.push(f);
    };
    const ed = P.ed;
    for (let si = 0; si < slither.length; si++) {
      const { r, c, n, f } = slither[si];
      const f4 = f * 4;
      for (let d = 0; d < 4; d++) addWake(faceEdges[f4 + d], f);
      if (n >= 1) {
        for (let ci = 0; ci < 4; ci++) {
          const sp = CORNER_SPEC[ci];
          const v = (r + sp[0]) * cols + (c + sp[1]);
          addWake(ed[v * 4 + sp[6]], f);
          addWake(ed[v * 4 + sp[7]], f);
        }
      }
    }
    efOff = new Int32Array(numEdges + 1);
    let total = 0;
    for (let x = 0; x < numEdges; x++) { efOff[x] = total; total += edgeLists[x].length; }
    efOff[numEdges] = total;
    efData = new Int32Array(total);
    for (let x = 0; x < numEdges; x++) {
      const list = edgeLists[x];
      const off = efOff[x];
      for (let i = 0; i < list.length; i++) efData[off + i] = list[i];
    }
  }

  P.numFaces = F;
  P.faceEdges = faceEdges;
  P.edgeFaces = edgeFaces;
  P.slither = slither;
  P.hasSlither = slither.length > 0;
  P.slitherNum = slitherNum;
  P.slitherAt = slitherAt;
  P.isSlitherVertex = isSlitherVertex;
  P._efOff = efOff;
  P._efData = efData;
}

/** Append CSV tokens `r:c:S0`..`r:c:S3` to `parts`. */
function serializeSlither(p, parts) {
  for (const sc of p.slither || []) parts.push(`${sc.r}:${sc.c}:S${sc.n}`);
}

/** Parse a `S0`..`S3` CSV clue token. Returns true if consumed. */
function parseSlitherToken(r, c, tag, acc) {
  if (tag === 'S0' || tag === 'S1' || tag === 'S2' || tag === 'S3') {
    acc.slither.push({ r, c, n: Number(tag[1]) });
    return true;
  }
  return false;
}

/** Canonical dihedral-transformed Slitherlink string for `symmetryKey`. */
function symmetrySlither(p, swap, flipR, flipC) {
  const list = p.slither || [];
  if (!list.length) return '';
  const fR = (swap ? p.cols : p.rows) - 1;
  const fC = (swap ? p.rows : p.cols) - 1;
  return '|S:' + list.map((sc) => {
    let r = sc.r, c = sc.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = fR - 1 - r;
    if (flipC) c = fC - 1 - c;
    return [r * fC + c, `${r}:${c}:${sc.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Slitherlink face clues 90° CW for a board of size R x C -> C x R. */
function rotateSlitherCW(P) {
  const fR = P.rows - 1;
  return (P.slither || []).map((sc) => ({ r: sc.c, c: fR - 1 - sc.r, n: sc.n }));
}

/** Exact solution check: every numbered face has exactly `n` ON edges. */
export function isSlitherSatisfied(P, edges) {
  if (!P.hasSlither) return true;
  const { faceEdges, slither } = P;
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    const f4 = sc.f * 4;
    let on = 0;
    const e0 = faceEdges[f4], e1 = faceEdges[f4 + 1], e2 = faceEdges[f4 + 2], e3 = faceEdges[f4 + 3];
    if (e0 >= 0 && edges[e0] === E_ON) on++;
    if (e1 >= 0 && edges[e1] === E_ON) on++;
    if (e2 >= 0 && edges[e2] === E_ON) on++;
    if (e3 >= 0 && edges[e3] === E_ON) on++;
    if (on !== sc.n) return false;
  }
  return true;
}

/**
 * Exact local propagation for Slitherlink face `f` inside `propagate()`.
 * Applies exact count completion plus O(1) blocked-corner (3/1) and 3-line-in deductions.
 * Returns false on contradiction.
 */
export function propagateSlitherFace(P, st, f, setEdge, exact = false) {
  const n = P.slitherNum[f];
  if (n < 0) return true;
  const e = st.e;
  const fe = P.faceEdges;
  const f4 = f * 4;
  const e0 = fe[f4], e1 = fe[f4 + 1], e2 = fe[f4 + 2], e3 = fe[f4 + 3];
  let on = 0, unk = 0;
  if (e0 >= 0) { const v = e[e0]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (e1 >= 0) { const v = e[e1]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (e2 >= 0) { const v = e[e2]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (e3 >= 0) { const v = e[e3]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (on > n || on + unk < n) return false;
  if (unk > 0) {
    if (on === n) {
      if (e0 >= 0 && e[e0] === E_UNKNOWN) setEdge(e0, E_OFF);
      if (e1 >= 0 && e[e1] === E_UNKNOWN) setEdge(e1, E_OFF);
      if (e2 >= 0 && e[e2] === E_UNKNOWN) setEdge(e2, E_OFF);
      if (e3 >= 0 && e[e3] === E_UNKNOWN) setEdge(e3, E_OFF);
      return true;
    }
    if (on + unk === n) {
      if (e0 >= 0 && e[e0] === E_UNKNOWN) setEdge(e0, E_ON);
      if (e1 >= 0 && e[e1] === E_UNKNOWN) setEdge(e1, E_ON);
      if (e2 >= 0 && e[e2] === E_UNKNOWN) setEdge(e2, E_ON);
      if (e3 >= 0 && e[e3] === E_UNKNOWN) setEdge(e3, E_ON);
      return true;
    }
    // O(1) blocked-corner (3/1) and generalized line-in (unk === rem + 1, enabled in exact solve()) deductions
    const rem = n - on;
    const isLineIn = exact && unk === rem + 1 && unk >= 2;
    if (n === 3 || n === 1 || isLineIn) {
      const cols = P.cols, fc = cols - 1, ed = P.ed, nb = P.nb, cell = st.cell;
      const fr = (f / fc) | 0, c = f % fc;
      for (let ci = 0; ci < 4; ci++) {
        const sp = CORNER_SPEC[ci];
        const v = (fr + sp[0]) * cols + (c + sp[1]);
        const odA = sp[6], odB = sp[7];
        const xA = ed[v * 4 + odA], xB = ed[v * 4 + odB];
        const blkA = xA < 0 || e[xA] === E_OFF || cell[nb[v * 4 + odA]] === OFF;
        const blkB = xB < 0 || e[xB] === E_OFF || cell[nb[v * 4 + odB]] === OFF;
        if ((n === 3 || n === 1) && blkA && blkB) {
          const ea = fe[f4 + sp[2]], eb = fe[f4 + sp[3]];
          if (ea >= 0 && eb >= 0) {
            if (n === 3) {
              if (e[ea] === E_OFF || e[eb] === E_OFF) return false;
              if (e[ea] === E_UNKNOWN) setEdge(ea, E_ON);
              if (e[eb] === E_UNKNOWN) setEdge(eb, E_ON);
            } else {
              if (e[ea] === E_ON || e[eb] === E_ON) return false;
              if (e[ea] === E_UNKNOWN) setEdge(ea, E_OFF);
              if (e[eb] === E_UNKNOWN) setEdge(eb, E_OFF);
            }
          }
          continue;
        }
        const onA = xA >= 0 && e[xA] === E_ON;
        const onB = xB >= 0 && e[xB] === E_ON;
        if (n === 3) {
          if (onA !== onB) {
            const eoA = fe[f4 + sp[4]], eoB = fe[f4 + sp[5]];
            const otherOut = onA ? xB : xA;
            if (eoA >= 0) {
              if (e[eoA] === E_OFF) return false;
              if (e[eoA] === E_UNKNOWN) setEdge(eoA, E_ON);
            }
            if (eoB >= 0) {
              if (e[eoB] === E_OFF) return false;
              if (e[eoB] === E_UNKNOWN) setEdge(eoB, E_ON);
            }
            if (otherOut >= 0 && e[otherOut] === E_UNKNOWN) setEdge(otherOut, E_OFF);
          } else if (onA && onB) {
            return false;
          }
          continue;
        }
        if (isLineIn && (onA || onB)) {
          const ea = fe[f4 + sp[2]], eb = fe[f4 + sp[3]];
          if (ea >= 0 && eb >= 0 && e[ea] === E_UNKNOWN && e[eb] === E_UNKNOWN) {
            if (onA && onB) return false;
            const eoA = fe[f4 + sp[4]], eoB = fe[f4 + sp[5]];
            const otherOut = onA ? xB : xA;
            let faceMut = false;
            if (eoA >= 0 && e[eoA] === E_UNKNOWN) { setEdge(eoA, E_ON); faceMut = true; }
            if (eoB >= 0 && e[eoB] === E_UNKNOWN) { setEdge(eoB, E_ON); faceMut = true; }
            if (otherOut >= 0 && e[otherOut] === E_UNKNOWN) setEdge(otherOut, E_OFF);
            if (faceMut) return true;
          }
        }
        if (n === 1) {
          // n === 1: a line entering corner v from outside whose other outside exit is blocked MUST turn
          // into the 1 square (using up its single segment on ea/eb), so both opposite sides (eoA, eoB)
          // must be E_OFF; two outside lines at v complete degree 2 so both ea and eb must be E_OFF.
          if ((onA && blkB) || (onB && blkA)) {
            const eoA = fe[f4 + sp[4]], eoB = fe[f4 + sp[5]];
            if (eoA >= 0) {
              if (e[eoA] === E_ON) return false;
              if (e[eoA] === E_UNKNOWN) setEdge(eoA, E_OFF);
            }
            if (eoB >= 0) {
              if (e[eoB] === E_ON) return false;
              if (e[eoB] === E_UNKNOWN) setEdge(eoB, E_OFF);
            }
          } else if (onA && onB) {
            const ea = fe[f4 + sp[2]], eb = fe[f4 + sp[3]];
            if (ea >= 0) {
              if (e[ea] === E_ON) return false;
              if (e[ea] === E_UNKNOWN) setEdge(ea, E_OFF);
            }
            if (eb >= 0) {
              if (e[eb] === E_ON) return false;
              if (e[eb] === E_UNKNOWN) setEdge(eb, E_OFF);
            }
          }
        }
      }
    }
  }
  return true;
}

/**
 * Live UI error states for Slitherlink clues from player edge marks alone (never inspects P.solution).
 * Returns an array of 'bad' | '' parallel to `P.slither`.
 */
export function slitherStates(P, marks) {
  if (!P.hasSlither) return [];
  const e = marks.edges;
  const fe = P.faceEdges;
  return P.slither.map((sc) => {
    const f4 = sc.f * 4;
    let on = 0, avail = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0) continue;
      if (e[x] === 1) { on++; avail++; }
      else if (e[x] === 0) avail++;
    }
    if (on > sc.n || avail < sc.n) return 'bad';
    return (sc.n > 0 ? on === sc.n : avail === 0) ? 'done' : '';
  });
}

/**
 * Auto-X bookkeeping for Slitherlink numbers:
 * - When a numbered face `n` (including `0`) already has `n` player-drawn segments (`w[x] === 1`),
 *   automatically X out its remaining open sides.
 * - When two orthogonally adjacent `3` faces already have all 3 parallel segments drawn (`| 3 | 3 |`),
 *   automatically X out the 2 collinear extensions off their shared vertices.
 * Pure bookkeeping (never draws lines or makes empty-board deductions) and cleanly unwinds when a segment is erased.
 */
function autoXSlither(P, w, add) {
  if (!P.hasSlither) return false;
  const { rows, cols, faceEdges: fe, slither, slitherNum, ed } = P;
  const fr = rows - 1, fc = cols - 1;
  let changed = false;
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    const f4 = sc.f * 4;
    let on = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x >= 0 && w[x] === 1) on++;
    }
    if (on === sc.n) {
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x >= 0 && w[x] === 0 && add(x)) changed = true;
      }
    }
    if (sc.n !== 3) continue;
    const { r, c, f } = sc;
    // Horizontal 3-3 pair: once all 3 parallel vertical edges are drawn, X out the 2 shared-vertex extensions
    if (c + 1 < fc && slitherNum[f + 1] === 3) {
      const eMid = fe[f4 + 1], eLeft = fe[f4 + 3], eRight = fe[(f + 1) * 4 + 1];
      if (eMid >= 0 && eLeft >= 0 && eRight >= 0 && w[eMid] === 1 && w[eLeft] === 1 && w[eRight] === 1) {
        const extUp = ed[(r * cols + (c + 1)) * 4 + 0];
        const extDn = ed[((r + 1) * cols + (c + 1)) * 4 + 2];
        if (extUp >= 0 && w[extUp] !== 1 && add(extUp)) changed = true;
        if (extDn >= 0 && w[extDn] !== 1 && add(extDn)) changed = true;
      }
    }
    // Vertical 3-3 pair: once all 3 parallel horizontal edges are drawn, X out the 2 shared-vertex extensions
    if (r + 1 < fr && slitherNum[f + fc] === 3) {
      const eMid = fe[f4 + 2], eTop = fe[f4 + 0], eBot = fe[(f + fc) * 4 + 2];
      if (eMid >= 0 && eTop >= 0 && eBot >= 0 && w[eMid] === 1 && w[eTop] === 1 && w[eBot] === 1) {
        const extL = ed[((r + 1) * cols + c) * 4 + 3];
        const extR = ed[((r + 1) * cols + (c + 1)) * 4 + 1];
        if (extL >= 0 && w[extL] !== 1 && add(extL)) changed = true;
        if (extR >= 0 && w[extR] !== 1 && add(extR)) changed = true;
      }
    }
  }
  return changed;
}

/**
 * Slitherlink Inside/Outside parity laws plugged into `js/faceparity.js`:
 *   1. `0` face: all 4 flanking neighbor faces share the SAME parity as `f` (xor = 0).
 *   2. Exact-count parity completion on `1`, `2`, `3`:
 *      - `3`: if 1 neighbor is SAME as `f` -> the other 3 are OPPOSITE; if 3 are OPPOSITE -> 4th is SAME.
 *      - `1`: if 1 neighbor is OPPOSITE to `f` -> the other 3 are SAME; if 3 are SAME -> 4th is OPPOSITE.
 *      - `2`: if 2 neighbors are SAME as `f` -> other 2 are OPPOSITE; if 2 are OPPOSITE -> other 2 are SAME.
 *   3. Universal Slitherlink mod-2 parity law on ANY `n` in {0, 1, 2, 3}:
 *      parity(N) ^ parity(E) ^ parity(S) ^ parity(W) = n mod 2
 *      -> whenever any pair (a, b) of the 4 neighbors is related, the complementary pair (c, d)
 *         has relation `relate(a, b) ^ (n & 1)`.
 *   4. Orthogonally adjacent `3`–`3`: the two `3`s ALWAYS have OPPOSITE parity (xor = 1),
 *      and both far opposite edges are ON (flanking faces opposite to each `3`).
 *   5. Diagonally adjacent `3`–`3` sharing a corner vertex: the two off-diagonal flanking faces
 *      ALWAYS have OPPOSITE parity (xor = 1), and each `3`'s two outer edges are ON.
 */
const PARITY_PAIRS = [[0, 1, 2, 3], [0, 2, 1, 3], [0, 3, 1, 2]];
const scratchNb = new Int32Array(4);
const scratchRel = new Int8Array(4);

/**
 * True when some constraint outside the 1x2 rectangle of two orthogonally adjacent 3s
 * prevents that 1x2 box from being the entire loop on its own (sound even when 1 clues
 * sit orthogonally adjacent to the 1x2 box, which share 1 perimeter edge with it!).
 */
export function hasLoopOutsideAdj3(P, st, r1, c1, r2, c2, f1, f2) {
  if (P.fullBoard && P.activeCount > 6) return true;
  for (let k = 0; k < P.slither.length; k++) {
    const sc = P.slither[k];
    if (sc.f === f1 || sc.f === f2) continue;
    const adjToBox = (Math.abs(sc.r - r1) + Math.abs(sc.c - c1) === 1)
      || (Math.abs(sc.r - r2) + Math.abs(sc.c - c2) === 1);
    if (sc.n >= 2) return true;
    if (sc.n === 1 && !adjToBox) return true;
    if (sc.n === 0 && adjToBox) return true;
  }
  const minR = Math.min(r1, r2), maxR = Math.max(r1, r2) + 1;
  const minC = Math.min(c1, c2), maxC = Math.max(c1, c2) + 1;
  for (let k = 0; k < P.clueCells.length; k++) {
    const ci = P.clueCells[k];
    const cr = (ci / P.cols) | 0, cc = ci % P.cols;
    if (cr < minR || cr > maxR || cc < minC || cc > maxC) return true;
  }
  if (st) {
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0 || st.e[x] !== E_ON) continue;
      const a = P.edgeA[x], b = P.edgeB[x];
      const ar = (a / P.cols) | 0, ac = a % P.cols;
      const br = (b / P.cols) | 0, bc = b % P.cols;
      if (ar < minR || ar > maxR || ac < minC || ac > maxC || br < minR || br > maxR || bc < minC || bc > maxC) {
        return true;
      }
    }
  }
  return false;
}

export function applySlitherParity(P, st, ctx) {
  if (!P.hasSlither) return false;
  const { rows, cols, slither, slitherNum } = P;
  const fr = rows - 1, fc = cols - 1;
  const { EXT, relate, link, canonFace = (f) => f, buildGraph = true } = ctx;
  const faceAt = (r, c) => canonFace(r >= 0 && c >= 0 && r < fr && c < fc ? r * fc + c : EXT);
  let anyLinked = false;
  const addLink = (u, v, xor, reason) => {
    if (link(u, v, xor, reason)) { anyLinked = true; return true; }
    return false;
  };

  // 1. Direct static laws (0-face all-same, adjacent 3-3, diagonal 3-3) — run once per parity build
  if (!ctx.staticDone) {
    ctx.staticDone = true;
    for (let k = 0; k < slither.length && !ctx.hasConflict(); k++) {
      const sc = slither[k];
      const { r, c, n } = sc;
      const f = canonFace(sc.f);
      if (n === 0) {
        const r0 = buildGraph ? { kind: 'slither0', face: sc.f } : null;
        addLink(f, faceAt(r - 1, c), 0, r0);
        addLink(f, faceAt(r, c + 1), 0, r0);
        addLink(f, faceAt(r + 1, c), 0, r0);
        addLink(f, faceAt(r, c - 1), 0, r0);
      } else if (n === 3) {
        // Orthogonal adjacent 3-3 (check right and down to avoid duplicate links)
        if (c + 1 < fc && slitherNum[sc.f + 1] === 3 && hasLoopOutsideAdj3(P, st, r, c, r, c + 1, sc.f, sc.f + 1)) {
          const f2Raw = sc.f + 1, f2 = canonFace(f2Raw);
          const r33 = buildGraph ? { kind: 'slither33', face: sc.f, face2: f2Raw } : null;
          addLink(f, f2, 1, r33);
          addLink(f, faceAt(r, c - 1), 1, r33);
          addLink(f2, faceAt(r, c + 2), 1, r33);
        }
        if (r + 1 < fr && slitherNum[sc.f + fc] === 3 && hasLoopOutsideAdj3(P, st, r, c, r + 1, c, sc.f, sc.f + fc)) {
          const f2Raw = sc.f + fc, f2 = canonFace(f2Raw);
          const r33 = buildGraph ? { kind: 'slither33', face: sc.f, face2: f2Raw } : null;
          addLink(f, f2, 1, r33);
          addLink(f, faceAt(r - 1, c), 1, r33);
          addLink(f2, faceAt(r + 2, c), 1, r33);
        }
        // Diagonal adjacent 3-3 (check SE and SW to avoid duplicates)
        if (r + 1 < fr && c + 1 < fc && slitherNum[(r + 1) * fc + (c + 1)] === 3) {
          const f2Raw = (r + 1) * fc + (c + 1), f2 = canonFace(f2Raw);
          const rd = buildGraph ? { kind: 'slitherDiag33', face: sc.f, face2: f2Raw } : null;
          addLink(faceAt(r, c + 1), faceAt(r + 1, c), 1, rd);
          addLink(f, faceAt(r - 1, c), 1, rd);
          addLink(f, faceAt(r, c - 1), 1, rd);
          addLink(f2, faceAt(r + 2, c + 1), 1, rd);
          addLink(f2, faceAt(r + 1, c + 2), 1, rd);
        }
        if (r + 1 < fr && c - 1 >= 0 && slitherNum[(r + 1) * fc + (c - 1)] === 3) {
          const f2Raw = (r + 1) * fc + (c - 1), f2 = canonFace(f2Raw);
          const rd = buildGraph ? { kind: 'slitherDiag33', face: sc.f, face2: f2Raw } : null;
          addLink(faceAt(r, c - 1), faceAt(r + 1, c), 1, rd);
          addLink(f, faceAt(r - 1, c), 1, rd);
          addLink(f, faceAt(r, c + 1), 1, rd);
          addLink(f2, faceAt(r + 2, c - 1), 1, rd);
          addLink(f2, faceAt(r + 1, c - 2), 1, rd);
        }
      }
    }
  }

  // 2. Iterative parity propagation for exact counts + universal mod-2 law across all clues
  let changed = true;
  while (changed && !ctx.hasConflict()) {
    changed = false;
    for (let k = 0; k < slither.length && !ctx.hasConflict(); k++) {
      const sc = slither[k];
      const { r, c, n } = sc;
      if (n === 0) continue;
      const f = canonFace(sc.f);
      scratchNb[0] = faceAt(r - 1, c);
      scratchNb[1] = faceAt(r, c + 1);
      scratchNb[2] = faceAt(r + 1, c);
      scratchNb[3] = faceAt(r, c - 1);
      let same = 0, opp = 0;
      for (let d = 0; d < 4; d++) {
        const rv = relate(f, scratchNb[d]);
        scratchRel[d] = rv;
        if (rv === 0) same++;
        else if (rv === 1) opp++;
      }
      if (opp > n || same > 4 - n) { ctx.markConflict(); break; }
      if (opp === n && same < 4 - n) {
        const rc = buildGraph ? { kind: 'slitherCount', face: sc.f, n, mode: 'done' } : null;
        for (let d = 0; d < 4; d++) {
          if (scratchRel[d] < 0 && addLink(f, scratchNb[d], 0, rc)) changed = true;
        }
      } else if (same === 4 - n && opp < n) {
        const rc = buildGraph ? { kind: 'slitherCount', face: sc.f, n, mode: 'fill' } : null;
        for (let d = 0; d < 4; d++) {
          if (scratchRel[d] < 0 && addLink(f, scratchNb[d], 1, rc)) changed = true;
        }
      }
      // Neighbor-pair laws for n = 1, 2, 3 + universal mod-2 law:
      //   n = 2 (2 Inside, 2 Outside):
      //     a === b -> c2 and d2 are BOTH opposite to a/b (covers 2-same, 3-known, and 3-same contradictions)
      //     a !== b -> c2 !== d2 (slitherMod2)
      //   n = 1 (3 match f, 1 differs):
      //     a === b -> f matches a & b (and c2 !== d2)
      //     a !== b -> f matches c2 & d2 (and c2 === d2)
      //   n = 3 (3 differ from f, 1 matches):
      //     a === b -> f differs from a & b (and c2 !== d2)
      //     a !== b -> f differs from c2 & d2 (and c2 === d2)
      const par = n & 1;
      const ensureLink = (u, v, wantXor, reason) => {
        const cur = relate(u, v);
        if (cur === wantXor) return false;
        if (cur >= 0) { ctx.markConflict(); return false; }
        return addLink(u, v, wantXor, reason);
      };
      const applyPair = (u, v, rUV, w, z) => {
        if (n === 2) {
          if (rUV === 0) {
            const anchor = v === EXT ? v : u;
            const rp = buildGraph ? { kind: 'slitherPair', face: sc.f, n: 2, from: [u, v], fromXor: 0 } : null;
            if (ensureLink(anchor, w, 1, rp)) changed = true;
            if (!ctx.hasConflict() && ensureLink(anchor, z, 1, rp)) changed = true;
          } else if (ensureLink(w, z, 1, buildGraph ? { kind: 'slitherMod2', face: sc.f, n: 2, from: [u, v], fromXor: 1 } : null)) {
            changed = true;
          }
          return;
        }
        const wantXor = n === 3 ? 1 : 0;
        const rp = buildGraph ? { kind: 'slitherPair', face: sc.f, n, from: [u, v], fromXor: rUV } : null;
        if (rUV === 0) {
          const anchor = v === EXT ? v : u;
          const other = anchor === u ? v : u;
          if (ensureLink(f, anchor, wantXor, rp)) changed = true;
          if (!ctx.hasConflict() && ensureLink(f, other, wantXor, rp)) changed = true;
          if (!ctx.hasConflict() && ensureLink(w, z, 1, buildGraph ? { kind: 'slitherMod2', face: sc.f, n, from: [u, v], fromXor: 0 } : null)) {
            changed = true;
          }
        } else {
          if (ensureLink(f, w, wantXor, rp)) changed = true;
          if (!ctx.hasConflict() && ensureLink(f, z, wantXor, rp)) changed = true;
        }
      };
      for (let pi = 0; pi < 3 && !ctx.hasConflict(); pi++) {
        const p = PARITY_PAIRS[pi];
        const a = scratchNb[p[0]], b = scratchNb[p[1]], c2 = scratchNb[p[2]], d2 = scratchNb[p[3]];
        const rAB = relate(a, b);
        const rCD = relate(c2, d2);
        if (rAB >= 0 && rCD >= 0 && (rAB ^ rCD) !== par) {
          ctx.markConflict();
          break;
        }
        if (rAB >= 0) applyPair(a, b, rAB, c2, d2);
        if (!ctx.hasConflict() && rCD >= 0) applyPair(c2, d2, rCD, a, b);
      }
    }
  }
  return anyLinked;
}

const slDsu = createParityDSU();
let slUnk = new Int32Array(0);

/**
 * Fast dual-face Inside/Outside parity propagation for Slitherlink exact search (`solve()`).
 * Combines known ON/OFF edges with `applySlitherParity` (diagonal/adjacent 3s + count + mod-2 law)
 * to prune exponential Slitherlink search trees without touching human rating (`bestImagine`).
 * Returns false on contradiction.
 */
export function propagateSlitherParity(P, st, setEdge) {
  if (!P.hasSlither) return true;
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  slDsu.reset(F + 1);
  let conflict = false;
  const addLink = (u, v, xor) => {
    if (!slDsu.link(u, v, xor)) { conflict = true; return false; }
    return true;
  };
  const canonFace = (f) => canonFaceOf(P, f);

  const e = st.e;
  if (slUnk.length < n) slUnk = new Int32Array(n);
  const nUnk = linkKnownDualEdges(P, e, slDsu, slUnk);
  if (nUnk < 0) return false;

  applySlitherParity(P, st, {
    EXT,
    buildGraph: false,
    canonFace,
    link: addLink,
    relate: slDsu.relate,
    hasConflict: () => conflict,
    markConflict: () => { conflict = true; },
  });
  if (conflict) return false;

  const diff = slDsu.diff;
  for (let i = 0; i < nUnk; i++) {
    const idx = slUnk[i];
    const x = ex[idx];
    if (e[x] !== E_UNKNOWN) continue;
    const a = fa[idx], b = fb[idx];
    if (slDsu.find(a) === slDsu.find(b)) {
      const want = (diff[a] ^ diff[b]) ? E_ON : E_OFF;
      if (!setEdge(x, want)) return false;
    }
  }
  return true;
}


export const slitherlinkVariant = {
  id: 'slitherlink',
  name: 'Slitherlink',
  field: 'slither',
  ruleFlag: 'slitherOnly',
  closeInfoKey: 'slitherFace',
  active: (P) => Boolean(P && P.hasSlither),
  stateKey: 'slitherState',
  helpCardId: 'help-card-slither',
  helpClause: 'matching every numbered Slitherlink square',
  guideAnchor: '#variant-slitherlink',
  hintClueLabel: null,
  hasHintClue: null,
  docSection: {
    id: 'variant-slitherlink',
    title: 'Slitherlink',
    icon: '🔢',
    summaryMd: 'Each number **0–3** sits inside a grid square and tells how many of that square’s four sides belong to the single closed loop (blank squares can have any number of sides).',
    summaryHtml: 'Each number <b>0–3</b> sits inside a grid square and tells how many of that square’s four sides belong to the single closed loop (blank squares can have any number of sides).',
  },
  compile: compileSlither,
  serialize: serializeSlither,
  parseToken: parseSlitherToken,
  symmetry: symmetrySlither,
  rotateCW: rotateSlitherCW,
  isSatisfied: isSlitherSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedSlitherOnClose,
  propagateFace: propagateSlitherFace,
  clueStates: slitherStates,
  autoX: autoXSlither,
  autoXIterative: false,
  applyFaceParity: applySlitherParity,
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const [r2, c2] = def.map(r, c, fr, fc);
        if (P.slitherNum[r * fc + c] !== P.slitherNum[r2 * fc + c2]) return false;
      }
    }
    return true;
  },
  auditLabel: 'Slitherlink numbers',
  auditSeed: 34567,
  auditRaw(raw, { allVoids }) {
    const seenS = new Set();
    for (const sc of raw.slither || []) {
      if (sc.r < 0 || sc.c < 0 || sc.r >= raw.rows - 1 || sc.c >= raw.cols - 1) return 'slither clue outside the board';
      if (sc.n !== 0 && sc.n !== 1 && sc.n !== 2 && sc.n !== 3) return `bad slither value "${sc.n}"`;
      const fk = sc.r * (raw.cols - 1) + sc.c;
      if (seenS.has(fk)) return 'duplicate slither clue on one square';
      seenS.add(fk);
      if (allVoids.has(sc.r * raw.cols + sc.c) || allVoids.has(sc.r * raw.cols + sc.c + 1)
        || allVoids.has((sc.r + 1) * raw.cols + sc.c) || allVoids.has((sc.r + 1) * raw.cols + sc.c + 1)) {
        return 'slither clue touches a void/castle cell';
      }
    }
    return null;
  },
  badKeyPrefix: 's',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    for (let k = 0; k < P.slither.length; k++) {
      const sc = P.slither[k];
      const st = states[k] === 'bad' && show.has(`s${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += `<text class="slither-num${st}" x="${vx(sc.c) + S / 2}" y="${vy(sc.r) + S / 2}">${sc.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const sc of P.slither) {
      g += `<text class="slither-num" x="${sc.c + 0.5}" y="${sc.r + 0.5}" font-size="0.52" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${INK}">${sc.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const sc of P.slither) {
      g += `<text x="${vx(sc.c) + S / 2}" y="${vy(sc.r) + S / 2}" font-size="${S * 0.48}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#111111">${sc.n}</text>`;
    }
    return g;
  },
};
