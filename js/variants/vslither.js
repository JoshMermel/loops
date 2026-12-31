// Vertex Slitherlink constraint module (pure logic & display, no DOM).
//
// Rules (`vslither` on puzz.link):
//   - Single non-crossing closed loop along grid lines.
//   - Each numbered square (0..4) at face (r, c) in the (rows-1) x (cols-1) dual grid
//     counts how many of its 4 corner intersections (vertices) are visited by the loop.
//
// CSV tokens: `r:c:VS0` .. `r:c:VS4` (0-based dual face row/col).
import { UNKNOWN, LOOP, OFF, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

/** True if vertex `u` has at least one `E_ON` incident edge in `edges`. */
function vertexHasOn(P, edges, u) {
  const ed = P.ed, u4 = u * 4;
  let x = ed[u4]; if (x >= 0 && edges[x] === E_ON) return true;
  x = ed[u4 + 1]; if (x >= 0 && edges[x] === E_ON) return true;
  x = ed[u4 + 2]; if (x >= 0 && edges[x] === E_ON) return true;
  x = ed[u4 + 3]; if (x >= 0 && edges[x] === E_ON) return true;
  return false;
}

/**
 * Compile Vertex Slitherlink face clues onto puzzle `P`.
 * Attaches: `vslither`, `hasVslither`, `vsNum`, `vsAt`, `vsCorners`, `vsEdges`,
 * `vsForceLoop`, `vsVertexOff`, `vsVertexData`, `_evsOff`, `_evsData`, `vsImpossible`.
 */
export function compileVslither(P, raw) {
  const { rows, cols, N, numEdges, edgeA, edgeB } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const rawList = Array.isArray(raw.vslither) ? raw.vslither : [];

  if (!rawList.length) {
    P.vslither = [];
    P.hasVslither = false;
    P.vsNum = null;
    P.vsAt = null;
    P.vsCorners = null;
    P.vsEdges = null;
    P.vsForceLoop = null;
    P.vsVertexOff = null;
    P.vsVertexData = null;
    P.vsNbOff = null;
    P.vsNbData = null;
    P.vsNbMask1 = null;
    P.vsNbMask2 = null;
    P._evsOff = null;
    P._evsData = null;
    P.vsImpossible = false;
    return;
  }

  const vsNum = new Int8Array(F).fill(-1);
  const vsAt = new Int16Array(F).fill(-1);
  const vsForceLoop = new Uint8Array(N);
  const list = [];

  for (let k = 0; k < rawList.length; k++) {
    const item = rawList[k];
    const { r, c, n } = item;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= fr || c >= fc) {
      throw new Error(`vslither clue out of bounds at ${r},${c}`);
    }
    if (!Number.isInteger(n) || n < 0 || n > 4) {
      throw new Error(`bad vslither clue value "${n}" at ${r},${c}`);
    }
    const f = r * fc + c;
    if (P.faceExterior && P.faceExterior[f]) throw new Error(`vslither clue on exterior void at ${r},${c}`);
    if (P.faceHoleId && P.faceHoleId[f] >= 0) throw new Error(`vslither clue on void hole at ${r},${c}`);
    const nw = r * cols + c;
    const ne = nw + 1;
    const se = (r + 1) * cols + c + 1;
    const sw = (r + 1) * cols + c;
    if (P.isVoid && (P.isVoid[nw] || P.isVoid[ne] || P.isVoid[se] || P.isVoid[sw])) {
      throw new Error(`vslither clue touches void cell at ${r},${c}`);
    }
    if (vsAt[f] >= 0) throw new Error(`duplicate vslither clue at ${r},${c}`);
    vsAt[f] = k;
    vsNum[f] = n;
    const corners = [nw, ne, se, sw];
    if (n === 4) {
      vsForceLoop[nw] = 1;
      vsForceLoop[ne] = 1;
      vsForceLoop[se] = 1;
      vsForceLoop[sw] = 1;
    }
    list.push({ r, c, n, f, corners });
  }

  const K = list.length;
  const vsCorners = new Int32Array(K * 4);
  const vsEdges = new Int32Array(K * 4).fill(-1);
  const vCount = new Uint8Array(N);

  for (let k = 0; k < K; k++) {
    const vs = list[k];
    const k4 = k * 4;
    const [nw, ne, se, sw] = vs.corners;
    vsCorners[k4] = nw;
    vsCorners[k4 + 1] = ne;
    vsCorners[k4 + 2] = se;
    vsCorners[k4 + 3] = sw;
    vCount[nw]++; vCount[ne]++; vCount[se]++; vCount[sw]++;

    // Side edges in clockwise order matching corners[d] -> corners[(d + 1) & 3]
    const e0 = 2 * nw;        // Top: NW-NE
    const e1 = 2 * ne + 1;    // Right: NE-SE
    const e2 = 2 * sw;        // Bottom: SW-SE
    const e3 = 2 * nw + 1;    // Left: NW-SW
    if (edgeA[e0] >= 0) vsEdges[k4] = e0;
    if (edgeA[e1] >= 0) vsEdges[k4 + 1] = e1;
    if (edgeA[e2] >= 0) vsEdges[k4 + 2] = e2;
    if (edgeA[e3] >= 0) vsEdges[k4 + 3] = e3;
  }

  // Vertex -> touching vslither clue indices CSR
  const vsVertexOff = new Int32Array(N + 1);
  for (let i = 0; i < N; i++) vsVertexOff[i + 1] = vsVertexOff[i] + vCount[i];
  const vsVertexData = new Int16Array(vsVertexOff[N]);
  const vCur = vsVertexOff.slice(0, N);
  for (let k = 0; k < K; k++) {
    const k4 = k * 4;
    for (let d = 0; d < 4; d++) {
      const u = vsCorners[k4 + d];
      vsVertexData[vCur[u]++] = k;
    }
  }

  // Edge -> touching vslither clue indices CSR (union of clues touching edgeA[x] and edgeB[x])
  const evsOff = new Int32Array(numEdges + 1);
  const tmp = [];
  const seen = new Int16Array(8);
  for (let x = 0; x < numEdges; x++) {
    evsOff[x] = tmp.length;
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    let nSeen = 0;
    for (let j = vsVertexOff[a], end = vsVertexOff[a + 1]; j < end; j++) {
      const k = vsVertexData[j];
      seen[nSeen++] = k;
      tmp.push(k);
    }
    for (let j = vsVertexOff[b], end = vsVertexOff[b + 1]; j < end; j++) {
      const k = vsVertexData[j];
      let dup = false;
      for (let s = 0; s < nSeen; s++) if (seen[s] === k) { dup = true; break; }
      if (!dup) { seen[nSeen++] = k; tmp.push(k); }
    }
  }
  evsOff[numEdges] = tmp.length;

  // Clue -> neighboring clues CSR + static 4-bit shared-corner masks (exact neighborClues order)
  const vsNbOff = new Int32Array(K + 1);
  const nbDataTmp = [];
  const nbM1Tmp = [];
  const nbM2Tmp = [];
  const nbSeen = new Int16Array(16);
  for (let k1 = 0; k1 < K; k1++) {
    vsNbOff[k1] = nbDataTmp.length;
    const k14 = k1 * 4;
    let nSeen = 0;
    for (let ci = 0; ci < 4; ci++) {
      const u = vsCorners[k14 + ci];
      for (let j = vsVertexOff[u], end = vsVertexOff[u + 1]; j < end; j++) {
        const k2 = vsVertexData[j];
        if (k2 === k1) continue;
        let dup = false;
        for (let s = 0; s < nSeen; s++) if (nbSeen[s] === k2) { dup = true; break; }
        if (dup) continue;
        nbSeen[nSeen++] = k2;
        const k24 = k2 * 4;
        let m1 = 0, m2 = 0;
        for (let a = 0; a < 4; a++) {
          const ca = vsCorners[k14 + a];
          for (let b = 0; b < 4; b++) {
            if (vsCorners[k24 + b] === ca) {
              m1 |= (1 << a);
              m2 |= (1 << b);
            }
          }
        }
        nbDataTmp.push(k2);
        nbM1Tmp.push(m1);
        nbM2Tmp.push(m2);
      }
    }
  }
  vsNbOff[K] = nbDataTmp.length;

  P.vslither = list;
  P.hasVslither = true;
  P.vsNum = vsNum;
  P.vsAt = vsAt;
  P.vsCorners = vsCorners;
  P.vsEdges = vsEdges;
  P.vsForceLoop = vsForceLoop;
  P.vsVertexOff = vsVertexOff;
  P.vsVertexData = vsVertexData;
  P.vsNbOff = vsNbOff;
  P.vsNbData = Int16Array.from(nbDataTmp);
  P.vsNbMask1 = Uint8Array.from(nbM1Tmp);
  P.vsNbMask2 = Uint8Array.from(nbM2Tmp);
  P._evsOff = evsOff;
  P._evsData = Int16Array.from(tmp);
  P.vsImpossible = false;
}

/** Append CSV tokens `r:c:VS0`..`r:c:VS4` to `parts`. */
function serializeVslither(p, parts) {
  for (const vs of p.vslither || []) parts.push(`${vs.r}:${vs.c}:VS${vs.n}`);
}

/** Parse a `VS0`..`VS4` CSV clue token. Returns true if consumed. */
function parseVslitherToken(r, c, tag, acc) {
  if (tag.length === 3 && tag[0] === 'V' && tag[1] === 'S') {
    const n = tag.charCodeAt(2) - 48;
    if (n >= 0 && n <= 4) {
      acc.vslither.push({ r, c, n });
      return true;
    }
  }
  return false;
}

/** Canonical dihedral-transformed Vertex Slitherlink string for `symmetryKey`. */
function symmetryVslither(p, swap, flipR, flipC) {
  const list = p.vslither || [];
  if (!list.length) return '';
  const fR = (swap ? p.cols : p.rows) - 1;
  const fC = (swap ? p.rows : p.cols) - 1;
  return '|VS:' + list.map((vs) => {
    let r = vs.r, c = vs.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = fR - 1 - r;
    if (flipC) c = fC - 1 - c;
    return [r * fC + c, `${r}:${c}:${vs.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Vertex Slitherlink face clues 90° CW for a board of size R x C -> C x R. */
function rotateVslitherCW(P) {
  const fR = P.rows - 1;
  return (P.vslither || []).map((vs) => ({ r: vs.c, c: fR - 1 - vs.r, n: vs.n }));
}

/** Exact solution check: every numbered square has exactly `n` corners visited by the loop. */
export function isVslitherSatisfied(P, edges) {
  if (!P.hasVslither) return true;
  const list = P.vslither, vc = P.vsCorners;
  for (let k = 0; k < list.length; k++) {
    const k4 = k * 4;
    let vis = 0;
    if (vertexHasOn(P, edges, vc[k4])) vis++;
    if (vertexHasOn(P, edges, vc[k4 + 1])) vis++;
    if (vertexHasOn(P, edges, vc[k4 + 2])) vis++;
    if (vertexHasOn(P, edges, vc[k4 + 3])) vis++;
    if (vis !== list[k].n) return false;
  }
  return true;
}

/** First unsatisfied Vertex Slitherlink clue index on a closed loop, or -1 if all match. */
export function firstUnsatisfiedVslither(P, edges) {
  if (!P.hasVslither) return -1;
  const list = P.vslither, vc = P.vsCorners;
  for (let k = 0; k < list.length; k++) {
    const k4 = k * 4;
    let vis = 0;
    if (vertexHasOn(P, edges, vc[k4])) vis++;
    if (vertexHasOn(P, edges, vc[k4 + 1])) vis++;
    if (vertexHasOn(P, edges, vc[k4 + 2])) vis++;
    if (vertexHasOn(P, edges, vc[k4 + 3])) vis++;
    if (vis !== list[k].n) return k;
  }
  return -1;
}

/**
 * Check whether closing `closingEdge` (currently UNKNOWN -> ON) would leave any
 * Vertex Slitherlink square unsatisfied. Returns the first unsatisfied clue index, or -1.
 */
export function firstUnsatisfiedVslitherOnClose(P, st, closingEdge) {
  if (!P.hasVslither) return -1;
  const a = P.edgeA[closingEdge], b = P.edgeB[closingEdge];
  const list = P.vslither, vc = P.vsCorners, e = st.e;
  for (let k = 0; k < list.length; k++) {
    const k4 = k * 4;
    let vis = 0;
    for (let d = 0; d < 4; d++) {
      const u = vc[k4 + d];
      if (u === a || u === b || vertexHasOn(P, e, u)) vis++;
    }
    if (vis !== list[k].n) return k;
  }
  return -1;
}

/**
 * Exact local propagation for Vertex Slitherlink clue `k` inside `propagate()`.
 * Applies:
 *  1. Direct corner count completion (`vis === n` -> remaining OFF; `vis + unk === n` -> remaining LOOP).
 *  2. Remaining-1 side exclusion (`n - vis === 1` -> any side between two UNKNOWN corners is E_OFF).
 *  3. Corner-overflow exclusion (if visiting UNKNOWN corner `u` forces `vis + 1 + needNew > n`, `u = OFF`).
 *  4. Corner-protect cascade (if making UNKNOWN corner `u` OFF cascades to leave `< n` available corners, `u = LOOP`).
 * Returns false on contradiction.
 */
export function propagateVslither(P, st, k, setCell, setEdge) {
  const n = P.vslither[k].n;
  const cell = st.cell, e = st.e, ed = P.ed, nb = P.nb;
  const k4 = k * 4;
  const vc = P.vsCorners, ve = P.vsEdges;
  const c0 = vc[k4], c1 = vc[k4 + 1], c2 = vc[k4 + 2], c3 = vc[k4 + 3];

  let vis = 0, unk = 0;
  const v0 = cell[c0], v1 = cell[c1], v2 = cell[c2], v3 = cell[c3];
  if (v0 === LOOP) vis++; else if (v0 === UNKNOWN) unk++;
  if (v1 === LOOP) vis++; else if (v1 === UNKNOWN) unk++;
  if (v2 === LOOP) vis++; else if (v2 === UNKNOWN) unk++;
  if (v3 === LOOP) vis++; else if (v3 === UNKNOWN) unk++;

  if (vis > n || vis + unk < n) return false;
  if (unk === 0) return true;

  if (vis === n) {
    if (v0 === UNKNOWN && !setCell(c0, OFF)) return false;
    if (v1 === UNKNOWN && !setCell(c1, OFF)) return false;
    if (v2 === UNKNOWN && !setCell(c2, OFF)) return false;
    if (v3 === UNKNOWN && !setCell(c3, OFF)) return false;
    return true;
  }
  if (vis + unk === n) {
    if (v0 === UNKNOWN && !setCell(c0, LOOP)) return false;
    if (v1 === UNKNOWN && !setCell(c1, LOOP)) return false;
    if (v2 === UNKNOWN && !setCell(c2, LOOP)) return false;
    if (v3 === UNKNOWN && !setCell(c3, LOOP)) return false;
    return true;
  }

  const rem = n - vis;
  // Side between two UNKNOWN corners cannot be E_ON when rem === 1
  if (rem === 1) {
    for (let d = 0; d < 4; d++) {
      const sx = ve[k4 + d];
      if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
      const ua = vc[k4 + d], ub = vc[k4 + ((d + 1) & 3)];
      if (cell[ua] === UNKNOWN && cell[ub] === UNKNOWN) {
        if (!setEdge(sx, E_OFF)) return false;
      }
    }
  }

  // Corner-overflow exclusion & degree cache for corner-protect cascade
  let deg0 = 0, deg1 = 0, deg2 = 0, deg3 = 0;
  for (let ci = 0; ci < 4; ci++) {
    const u = vc[k4 + ci];
    if (cell[u] !== UNKNOWN) continue;
    const sA = ve[k4 + ci];
    const sB = ve[k4 + ((ci + 3) & 3)];
    const uA = vc[k4 + ((ci + 1) & 3)];
    const uB = vc[k4 + ((ci + 3) & 3)];
    const u4 = u * 4;
    let outOpen = 0, visSideOpen = 0, totalOpen = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] === E_OFF) continue;
      const w = nb[u4 + d];
      if (cell[w] === OFF) continue;
      totalOpen++;
      if (x === sA) {
        if (cell[uA] === LOOP) visSideOpen++;
      } else if (x === sB) {
        if (cell[uB] === LOOP) visSideOpen++;
      } else {
        outOpen++;
      }
    }
    if (ci === 0) deg0 = totalOpen;
    else if (ci === 1) deg1 = totalOpen;
    else if (ci === 2) deg2 = totalOpen;
    else deg3 = totalOpen;

    if (totalOpen < 2) {
      if (!setCell(u, OFF)) return false;
      continue;
    }
    const needNew = 2 - outOpen - visSideOpen;
    if (needNew > 0 && vis + 1 + needNew > n) {
      if (!setCell(u, OFF)) return false;
    }
  }

  // Recompute counts if any corner changed above
  vis = 0; unk = 0;
  for (let ci = 0; ci < 4; ci++) {
    const cv = cell[vc[k4 + ci]];
    if (cv === LOOP) vis++;
    else if (cv === UNKNOWN) unk++;
  }
  if (vis > n || vis + unk < n) return false;
  if (unk === 0 || vis === n || vis + unk === n) return true;

  // Corner-protect cascade: if making corner ci OFF kills adjacent degree-2 corners
  // leaving fewer than n corners available, ci MUST be LOOP.
  for (let ci = 0; ci < 4; ci++) {
    const u = vc[k4 + ci];
    if (cell[u] !== UNKNOWN) continue;
    let deadMask = 1 << ci;
    let killed = 1;
    let grew = true;
    while (grew) {
      grew = false;
      for (let cj = 0; cj < 4; cj++) {
        if ((deadMask & (1 << cj)) || cell[vc[k4 + cj]] !== UNKNOWN) continue;
        let remDeg = cj === 0 ? deg0 : cj === 1 ? deg1 : cj === 2 ? deg2 : deg3;
        const sNext = ve[k4 + cj];
        if (sNext >= 0 && e[sNext] !== E_OFF && (deadMask & (1 << ((cj + 1) & 3)))) remDeg--;
        const sPrev = ve[k4 + ((cj + 3) & 3)];
        if (sPrev >= 0 && e[sPrev] !== E_OFF && (deadMask & (1 << ((cj + 3) & 3)))) remDeg--;
        if (remDeg < 2) {
          deadMask |= (1 << cj);
          killed++;
          grew = true;
        }
      }
    }
    if (vis + unk - killed < n) {
      if (!setCell(u, LOOP)) return false;
    }
  }
  return true;
}

/**
 * Live clue feedback for the board UI (zero false positives):
 * - 'bad': more than `n` corners already have drawn segments, OR too few non-dead corners remain to reach `n`.
 * - 'done': exactly `n` corners have drawn segments and all remaining `4 - n` corners are dead (< 2 non-X edges).
 */
export function vslitherStates(P, marks) {
  if (!P.hasVslither) return [];
  const e = marks.edges, ed = P.ed, vc = P.vsCorners, list = P.vslither;
  const out = new Array(list.length);
  for (let k = 0; k < list.length; k++) {
    const n = list[k].n;
    const k4 = k * 4;
    let vis = 0, avail = 0;
    for (let ci = 0; ci < 4; ci++) {
      const u = vc[k4 + ci];
      const u4 = u * 4;
      let on = 0, open = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === 1) { on++; open++; }
        else if (e[x] === 0) open++;
      }
      if (on > 0) { vis++; avail++; }
      else if (open >= 2) avail++;
    }
    if (vis > n || avail < n) out[k] = 'bad';
    else if (n > 0 ? vis === n : avail === 0) out[k] = 'done';
    else out[k] = '';
  }
  return out;
}

/**
 * Auto-X bookkeeping for Vertex Slitherlink:
 * Once a numbered square `n` (including `0`) already has `n` corners touched by drawn segments (`w[x] === 1`),
 * automatically X out all open edges incident to its remaining unvisited corners.
 * Pure bookkeeping (never draws lines or makes empty-board non-zero deductions) and cleanly unwinds on erase.
 */
function autoXVslither(P, w, add) {
  if (!P.hasVslither) return false;
  const { ed, vsCorners: vc, vslither: list } = P;
  let changed = false;
  for (let k = 0; k < list.length; k++) {
    const n = list[k].n;
    const k4 = k * 4;
    let vis = 0;
    let visMask = 0;
    for (let ci = 0; ci < 4; ci++) {
      const u = vc[k4 + ci];
      const u4 = u * 4;
      if ((ed[u4] >= 0 && w[ed[u4]] === 1) || (ed[u4 + 1] >= 0 && w[ed[u4 + 1]] === 1)
        || (ed[u4 + 2] >= 0 && w[ed[u4 + 2]] === 1) || (ed[u4 + 3] >= 0 && w[ed[u4 + 3]] === 1)) {
        vis++;
        visMask |= (1 << ci);
      }
    }
    if (vis === n) {
      for (let ci = 0; ci < 4; ci++) {
        if (visMask & (1 << ci)) continue;
        const u = vc[k4 + ci];
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && w[x] === 0 && add(x)) changed = true;
        }
      }
    }
  }
  return changed;
}

/** Build SVG path `d` for 4 subtle inner corner ticks framing a square `[x0..x0+S] x [y0..y0+S]`. */
function cornerTicksPath(x0, y0, S) {
  const ins = S * 0.165;
  const arm = S * 0.105;
  const x1 = x0 + S, y1 = y0 + S;
  const l = +(x0 + ins).toFixed(2), r = +(x1 - ins).toFixed(2);
  const t = +(y0 + ins).toFixed(2), b = +(y1 - ins).toFixed(2);
  const la = +(l + arm).toFixed(2), ra = +(r - arm).toFixed(2);
  const ta = +(t + arm).toFixed(2), ba = +(b - arm).toFixed(2);
  return `M${l} ${ta}V${t}H${la}M${ra} ${t}H${r}V${ta}M${r} ${ba}V${b}H${ra}M${la} ${b}H${l}V${ba}`;
}

export const vslitherVariant = {
  id: 'vslither',
  name: 'Vertex Slitherlink',
  field: 'vslither',
  ruleFlag: 'vslitherOnly',
  closeInfoKey: 'vsIdx',
  active: (P) => Boolean(P && P.hasVslither),
  stateKey: 'vslitherState',
  helpCardId: 'help-card-vslither',
  helpClause: 'matching how many corners of each numbered square the loop visits',
  guideAnchor: '#variant-vslither',
  hintClueLabel: 'the Vertex Slitherlink clue',
  hasHintClue: (P, rule) => Boolean(P && P.hasVslither && rule.startsWith('vslither')),
  docSection: {
    id: 'variant-vslither',
    title: 'Vertex Slitherlink',
    icon: '📐',
    summaryMd: 'Each bracketed number **0–4** sits inside a grid square and tells how many of that square’s **four corners (dots)** the single closed loop visits (blank squares can have any number of visited corners).',
    summaryHtml: 'Each bracketed number <b>0–4</b> sits inside a grid square and tells how many of that square’s <b>four corners (dots)</b> the single closed loop visits (blank squares can have any number of visited corners).',
  },
  compile: compileVslither,
  serialize: serializeVslither,
  parseToken: parseVslitherToken,
  symmetry: symmetryVslither,
  rotateCW: rotateVslitherCW,
  isSatisfied: isVslitherSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedVslitherOnClose,
  propagateClue: propagateVslither,
  clueStates: vslitherStates,
  autoX: autoXVslither,
  autoXIterative: false,
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.vslither?.length)) return null;
    return {
      id: 'vslither',
      cardId: 'help-card-vslither',
      icon: icon('<path d="M2.6 5.2V2.6H5.2M10.8 2.6H13.4V5.2M13.4 10.8V13.4H10.8M5.2 13.4H2.6V10.8" fill="none" stroke="#666" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/><text x="8" y="8.4" font-size="8.2" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">3</text>'),
      text: 'Number of a square’s 4 corners (dots) visited by the loop (0–4)',
    };
  },
  preservesSymmetry(P, def) {
    if (!P.hasVslither) return true;
    const fr = P.rows - 1, fc = P.cols - 1;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const [r2, c2] = def.map(r, c, fr, fc);
        if (P.vsNum[r * fc + c] !== P.vsNum[r2 * fc + c2]) return false;
      }
    }
    return true;
  },
  auditLabel: 'Vertex Slitherlink numbers',
  auditSeed: 96241,
  auditRaw(raw, { allVoids }) {
    const seen = new Set();
    for (const vs of raw.vslither || []) {
      if (vs.r < 0 || vs.c < 0 || vs.r >= raw.rows - 1 || vs.c >= raw.cols - 1) return 'vslither clue outside the board';
      if (!Number.isInteger(vs.n) || vs.n < 0 || vs.n > 4) return `bad vslither value "${vs.n}"`;
      const fk = vs.r * (raw.cols - 1) + vs.c;
      if (seen.has(fk)) return 'duplicate vslither clue on one square';
      seen.add(fk);
      if (allVoids.has(vs.r * raw.cols + vs.c) || allVoids.has(vs.r * raw.cols + vs.c + 1)
        || allVoids.has((vs.r + 1) * raw.cols + vs.c) || allVoids.has((vs.r + 1) * raw.cols + vs.c + 1)) {
        return 'vslither clue touches a void/castle cell';
      }
    }
    return null;
  },
  badKeyPrefix: 'vs',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    for (let k = 0; k < P.vslither.length; k++) {
      const vs = P.vslither[k];
      const st = states[k] === 'bad' && show.has(`vs${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const x0 = vx(vs.c), y0 = vy(vs.r);
      g += `<path class="vslither-corners${st}" d="${cornerTicksPath(x0, y0, S)}"/>`;
      g += `<text class="vslither-num${st}" x="${x0 + S / 2}" y="${y0 + S / 2}">${vs.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const vs of P.vslither) {
      const x0 = vs.c, y0 = vs.r;
      const d = cornerTicksPath(x0, y0, 1);
      g += `<path class="vslither-corners" d="${d}" fill="none" stroke="#777" stroke-width="0.055" stroke-linecap="round" stroke-linejoin="round"/>`;
      g += `<text class="vslither-num" x="${x0 + 0.5}" y="${y0 + 0.5}" font-size="0.48" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${INK}">${vs.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const vs of P.vslither) {
      const x0 = vx(vs.c), y0 = vy(vs.r);
      g += `<path d="${cornerTicksPath(x0, y0, S)}" fill="none" stroke="#64748b" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`;
      g += `<text x="${x0 + S / 2}" y="${y0 + S / 2}" font-size="${S * 0.45}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#111111">${vs.n}</text>`;
    }
    return g;
  },
};
