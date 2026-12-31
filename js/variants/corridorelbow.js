// Corridor & Elbow constraint module (pure logic & display, no DOM).
//
// Rules (original single-loop genre on dual squares, paired with Full-Board / visit every dot):
//   - Single non-crossing closed loop along grid lines (standalone books use `FULL`, visiting every dot).
//   - Each clue sits inside a dual square `(r, c)` in the `(rows - 1) x (cols - 1)` square grid:
//       * Corridor (`t: 'C'`, CSV `r:c:CEC`, teal diagonal parallel bars) — touches exactly 2 OPPOSITE loop edges (N+S or E+W).
//       * Elbow (`t: 'E'`, CSV `r:c:CEE`, amber right-angle chevron) — touches exactly 2 ADJACENT loop edges (N+E, E+S, S+W, or W+N).
//   - Unclued squares may touch any number of loop edges (0, 1, 2, or 3).
//   - Parity laws (sound on both full-board and free-loop boards):
//       * Corridor: opposite neighbors share Inside/Outside parity (`N == S`, `E == W`) and perpendicular neighbors differ (`N != E`).
//       * Elbow: opposite neighbors have opposite Inside/Outside parity (`N != S`, `E != W`).
//   - Corner laws:
//       * Corridor: every corner dot receives exactly 1 edge from the Corridor, so all 4 corner dots are guaranteed visited (`LOOP`)
//         and the outer edges at each corner must contribute exactly 1 loop edge (`1-of-2`; forced ON on a board border).
//       * Elbow: on any visited border dot pair, a border Elbow must draw its border edge and cross out its opposite inward edge.

import { LOOP, OFF, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT } from '../constants.js';
import { canonFaceOf, getDualEdges, createParityDSU, linkKnownDualEdges } from '../dual.js';
import { CORNER_SPEC } from './slitherlink.js';

export const CE_MASKS_C = Object.freeze([0b0101, 0b1010]);
export const CE_MASKS_E = Object.freeze([0b0011, 0b0110, 0b1100, 0b1001]);

export function ceMasksFor(t) {
  return t === 'C' ? CE_MASKS_C : CE_MASKS_E;
}

/** True if edge `x` borders a Corridor & Elbow square (or is an outer edge at a corner of one). */
export function isCorridorElbowEdge(P, x) {
  if (!P.hasCorridorElbow || !P._ceOff) return false;
  return P._ceOff[x + 1] > P._ceOff[x];
}

/** Return the first unsatisfied Corridor & Elbow clue index on a closed loop `e`, or `-1` if all satisfied. */
export function firstUnsatisfiedCorridorElbow(P, e) {
  if (!P.hasCorridorElbow) return -1;
  if (P.ceImpossible) return 0;
  const fe = P.faceEdges;
  const list = P.corridorelbow;
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const f4 = cl.f * 4;
    let m = 0;
    const e0 = fe[f4], e1 = fe[f4 + 1], e2 = fe[f4 + 2], e3 = fe[f4 + 3];
    if (e0 >= 0 && e[e0] === E_ON) m |= 1;
    if (e1 >= 0 && e[e1] === E_ON) m |= 2;
    if (e2 >= 0 && e[e2] === E_ON) m |= 4;
    if (e3 >= 0 && e[e3] === E_ON) m |= 8;
    if (cl.t === 'C') {
      if (m !== 0b0101 && m !== 0b1010) return k;
    } else if (m !== 0b0011 && m !== 0b0110 && m !== 0b1100 && m !== 0b1001) {
      return k;
    }
  }
  return -1;
}

/** Exact closed-loop satisfaction check for Corridor & Elbow clues. */
export function isCorridorElbowSatisfied(P, e) {
  return firstUnsatisfiedCorridorElbow(P, e) < 0;
}

/**
 * Return the first Corridor & Elbow clue index that would remain unsatisfied if `closingEdge`
 * (currently UNKNOWN -> ON) closed the loop immediately (all other unknowns treated as OFF),
 * or `-1` if all would be satisfied.
 */
export function firstUnsatisfiedCorridorElbowOnClose(P, st, closingEdge) {
  if (!P.hasCorridorElbow) return -1;
  if (P.ceImpossible) return 0;
  const fe = P.faceEdges;
  const e = st.e;
  const list = P.corridorelbow;
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const f4 = cl.f * 4;
    let m = 0;
    const e0 = fe[f4], e1 = fe[f4 + 1], e2 = fe[f4 + 2], e3 = fe[f4 + 3];
    if (e0 >= 0 && (e0 === closingEdge || e[e0] === E_ON)) m |= 1;
    if (e1 >= 0 && (e1 === closingEdge || e[e1] === E_ON)) m |= 2;
    if (e2 >= 0 && (e2 === closingEdge || e[e2] === E_ON)) m |= 4;
    if (e3 >= 0 && (e3 === closingEdge || e[e3] === E_ON)) m |= 8;
    if (cl.t === 'C') {
      if (m !== 0b0101 && m !== 0b1010) return k;
    } else if (m !== 0b0011 && m !== 0b0110 && m !== 0b1100 && m !== 0b1001) {
      return k;
    }
  }
  return -1;
}

/**
 * Compile Corridor & Elbow face clues onto `P` (called from `compile()` after `compileSlither`).
 * Expects `P.faceEdges`, `P.numFaces`, `P.ed`, `P.edgeA`, `P.faceExterior`, `P.faceHoleId`.
 */
export function compileCorridorElbow(P, raw) {
  const { rows, cols, numEdges, edgeA, faceEdges, ed } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const rawList = Array.isArray(raw.corridorelbow) ? raw.corridorelbow : [];
  const list = [];
  let ceType = null, ceAt = null, ceOff = null, ceData = null;
  let ceVOff = null, ceVData = null;
  let impossible = false;

  if (rawList.length > 0) {
    ceType = new Int8Array(F); // 0 none, 1 C, 2 E
    ceAt = new Int16Array(F).fill(-1);
    const edgeLists = Array.from({ length: numEdges }, () => []);
    const vertLists = Array.from({ length: P.N }, () => []);
    const addWakeEdge = (x, k) => {
      if (x < 0 || edgeA[x] < 0) return;
      const arr = edgeLists[x];
      for (let i = 0; i < arr.length; i++) if (arr[i] === k) return;
      arr.push(k);
    };
    const addWakeVert = (v, k) => {
      if (v < 0 || v >= P.N) return;
      const arr = vertLists[v];
      for (let i = 0; i < arr.length; i++) if (arr[i] === k) return;
      arr.push(k);
    };

    for (let k = 0; k < rawList.length; k++) {
      const item = rawList[k];
      const { r, c, t } = item;
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= fr || c >= fc) {
        throw new Error(`Corridor & Elbow clue out of bounds at ${r},${c}`);
      }
      if (t !== 'C' && t !== 'E') {
        throw new Error(`Invalid Corridor & Elbow type "${t}" at ${r},${c}`);
      }
      const f = r * fc + c;
      if (P.faceExterior && P.faceExterior[f]) throw new Error(`Corridor & Elbow clue on exterior void at ${r},${c}`);
      if (P.faceHoleId && P.faceHoleId[f] >= 0) throw new Error(`Corridor & Elbow clue on void hole at ${r},${c}`);
      if (ceAt[f] >= 0) throw new Error(`Duplicate Corridor & Elbow clue at ${r},${c}`);

      const f4 = f * 4;
      let missingMask = 0;
      for (let d = 0; d < 4; d++) {
        if (faceEdges[f4 + d] < 0) missingMask |= (1 << d);
      }
      const masks = ceMasksFor(t);
      let anyValid = false;
      for (let mi = 0; mi < masks.length; mi++) {
        if ((masks[mi] & missingMask) === 0) { anyValid = true; break; }
      }
      if (!anyValid) impossible = true;

      ceAt[f] = list.length;
      ceType[f] = t === 'C' ? 1 : 2;
      const idx = list.length;
      list.push({ r, c, t, f });

      for (let d = 0; d < 4; d++) addWakeEdge(faceEdges[f4 + d], idx);
      for (let ci = 0; ci < 4; ci++) {
        const sp = CORNER_SPEC[ci];
        const v = (r + sp[0]) * cols + (c + sp[1]);
        addWakeVert(v, idx);
        addWakeEdge(ed[v * 4 + sp[6]], idx);
        addWakeEdge(ed[v * 4 + sp[7]], idx);
      }
    }

    ceOff = new Int32Array(numEdges + 1);
    let total = 0;
    for (let x = 0; x < numEdges; x++) { ceOff[x] = total; total += edgeLists[x].length; }
    ceOff[numEdges] = total;
    ceData = new Int32Array(total);
    for (let x = 0; x < numEdges; x++) {
      const arr = edgeLists[x], off = ceOff[x];
      for (let i = 0; i < arr.length; i++) ceData[off + i] = arr[i];
    }

    ceVOff = new Int32Array(P.N + 1);
    let vTotal = 0;
    for (let v = 0; v < P.N; v++) { ceVOff[v] = vTotal; vTotal += vertLists[v].length; }
    ceVOff[P.N] = vTotal;
    ceVData = new Int32Array(vTotal);
    for (let v = 0; v < P.N; v++) {
      const arr = vertLists[v], off = ceVOff[v];
      for (let i = 0; i < arr.length; i++) ceVData[off + i] = arr[i];
    }
  }

  P.corridorelbow = list;
  P.hasCorridorElbow = list.length > 0;
  P.ceType = ceType;
  P.ceAt = ceAt;
  P.ceImpossible = impossible;
  P._ceOff = ceOff;
  P._ceData = ceData;
  P._ceVOff = ceVOff;
  P._ceVData = ceVData;
}

function serializeCorridorElbow(p, parts) {
  for (const cl of p.corridorelbow || []) parts.push(`${cl.r}:${cl.c}:CE${cl.t}`);
}

function parseCorridorElbowToken(r, c, tag, acc) {
  if (tag !== 'CEC' && tag !== 'CEE') return false;
  acc.corridorelbow.push({ r, c, t: tag[2] });
  return true;
}

function symmetryCorridorElbow(p, swap, flipR, flipC) {
  const list = p.corridorelbow || [];
  if (!list.length) return '';
  const fR = (swap ? p.cols : p.rows) - 1;
  const fC = (swap ? p.rows : p.cols) - 1;
  return '|CE:' + list.map((cl) => {
    let r = cl.r, c = cl.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = fR - 1 - r;
    if (flipC) c = fC - 1 - c;
    return [r * fC + c, `${r}:${c}:${cl.t}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

function rotateCorridorElbowCW(P) {
  const fR = P.rows - 1;
  return (P.corridorelbow || []).map((cl) => ({ r: cl.c, c: fR - 1 - cl.r, t: cl.t }));
}

// Reusable scratch buffers for zero-allocation propagation & parity
const ceValidMasks = new Uint8Array(4);
const ceDsu = createParityDSU();
let ceUnk = new Int32Array(0);

/**
 * Exact O(1) local + corner-vertex propagation for Corridor & Elbow clue `k` inside `propagate()`.
 * Enforces valid masks (`C`: N+S / E+W; `E`: NE / ES / SW / WN) and corner vertex degrees
 * (including border C flanking edges, border E forced edge, C 1-of-2 corners, and E saturated corners).
 * Returns false on contradiction.
 */
export function propagateCorridorElbowFace(P, st, k, setEdge, setCell = null) {
  const cl = P.corridorelbow[k];
  const e = st.e;
  const cell = st.cell;
  const fe = P.faceEdges;
  const ed = P.ed;
  const cols = P.cols;
  const f4 = cl.f * 4;

  const e0 = fe[f4], e1 = fe[f4 + 1], e2 = fe[f4 + 2], e3 = fe[f4 + 3];
  let onM = 0, offM = 0;
  if (e0 < 0 || e[e0] === E_OFF) offM |= 1; else if (e[e0] === E_ON) onM |= 1;
  if (e1 < 0 || e[e1] === E_OFF) offM |= 2; else if (e[e1] === E_ON) onM |= 2;
  if (e2 < 0 || e[e2] === E_OFF) offM |= 4; else if (e[e2] === E_ON) onM |= 4;
  if (e3 < 0 || e[e3] === E_OFF) offM |= 8; else if (e[e3] === E_ON) onM |= 8;

  // For Corridor, all 4 corners are guaranteed visited (LOOP) even on free-loop boards
  if (cl.t === 'C' && setCell) {
    for (let ci = 0; ci < 4; ci++) {
      const sp = CORNER_SPEC[ci];
      const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
      if (cell[v] !== LOOP && !setCell(v, LOOP)) return false;
    }
  }

  const masks = ceMasksFor(cl.t);
  let nValid = 0;
  for (let mi = 0; mi < masks.length; mi++) {
    const m = masks[mi];
    if ((m & onM) !== onM || (m & offM) !== 0) continue;
    let ok = true;
    for (let ci = 0; ci < 4; ci++) {
      const sp = CORNER_SPEC[ci];
      const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
      const inOn = ((m >> sp[2]) & 1) + ((m >> sp[3]) & 1);
      const cv = cell[v];
      if (cv === OFF) {
        if (inOn !== 0) { ok = false; break; }
        continue;
      }
      const ox0 = ed[v * 4 + sp[6]];
      const ox1 = ed[v * 4 + sp[7]];
      let oOn = 0, oUnk = 0;
      if (ox0 >= 0) { const s = e[ox0]; if (s === E_ON) oOn++; else if (s === E_UNKNOWN) oUnk++; }
      if (ox1 >= 0) { const s = e[ox1]; if (s === E_ON) oOn++; else if (s === E_UNKNOWN) oUnk++; }
      const mn = inOn + oOn, mx = mn + oUnk;
      if (cv === LOOP) {
        if (mn > 2 || mx < 2) { ok = false; break; }
      } else if (mn !== 0 && (mn > 2 || mx < 2)) {
        ok = false; break;
      }
    }
    if (ok) ceValidMasks[nValid++] = m;
  }
  if (nValid === 0) return false;

  // Force agreed inner edges
  let fOn = 15, fOff = 15;
  for (let i = 0; i < nValid; i++) {
    const m = ceValidMasks[i];
    fOn &= m;
    fOff &= (~m & 15);
  }
  if (e0 >= 0 && e[e0] === E_UNKNOWN) {
    if (fOn & 1) { if (!setEdge(e0, E_ON)) return false; }
    else if (fOff & 1) { if (!setEdge(e0, E_OFF)) return false; }
  }
  if (e1 >= 0 && e[e1] === E_UNKNOWN) {
    if (fOn & 2) { if (!setEdge(e1, E_ON)) return false; }
    else if (fOff & 2) { if (!setEdge(e1, E_OFF)) return false; }
  }
  if (e2 >= 0 && e[e2] === E_UNKNOWN) {
    if (fOn & 4) { if (!setEdge(e2, E_ON)) return false; }
    else if (fOff & 4) { if (!setEdge(e2, E_OFF)) return false; }
  }
  if (e3 >= 0 && e[e3] === E_UNKNOWN) {
    if (fOn & 8) { if (!setEdge(e3, E_ON)) return false; }
    else if (fOff & 8) { if (!setEdge(e3, E_OFF)) return false; }
  }

  // Force agreed outer edges at each corner vertex
  for (let ci = 0; ci < 4; ci++) {
    const sp = CORNER_SPEC[ci];
    const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
    const ox0 = ed[v * 4 + sp[6]];
    const ox1 = ed[v * 4 + sp[7]];
    const u0 = ox0 >= 0 && e[ox0] === E_UNKNOWN;
    const u1 = ox1 >= 0 && e[ox1] === E_UNKNOWN;
    if (!u0 && !u1) continue;
    const cv = cell[v];
    if (cv === OFF) continue;
    const s0 = ox0 >= 0 ? e[ox0] : E_OFF;
    const s1 = ox1 >= 0 ? e[ox1] : E_OFF;
    const b0Min = s0 === E_ON ? 1 : 0, b0Max = s0 === E_OFF ? 0 : 1;
    const b1Min = s1 === E_ON ? 1 : 0, b1Max = s1 === E_OFF ? 0 : 1;
    let o0On = true, o0Off = true, o1On = true, o1Off = true;
    let any = false;
    for (let i = 0; i < nValid; i++) {
      const m = ceValidMasks[i];
      const inOn = ((m >> sp[2]) & 1) + ((m >> sp[3]) & 1);
      for (let b0 = b0Min; b0 <= b0Max; b0++) {
        for (let b1 = b1Min; b1 <= b1Max; b1++) {
          const tot = inOn + b0 + b1;
          if (cv === LOOP ? (tot !== 2) : (tot !== 0 && tot !== 2)) continue;
          any = true;
          if (b0) o0Off = false; else o0On = false;
          if (b1) o1Off = false; else o1On = false;
        }
      }
    }
    if (!any) return false;
    if (u0) {
      if (o0On) { if (!setEdge(ox0, E_ON)) return false; }
      else if (o0Off) { if (!setEdge(ox0, E_OFF)) return false; }
    }
    if (u1) {
      if (o1On) { if (!setEdge(ox1, E_ON)) return false; }
      else if (o1Off) { if (!setEdge(ox1, E_OFF)) return false; }
    }
  }
  return true;
}

/**
 * Dual-face parity propagation for Corridor & Elbow inside exact `solve()` / `propagate()`.
 * Links `N == S`, `E == W`, `N != E` for every Corridor and `N != S`, `E != W` for every Elbow,
 * then flushes every undecided edge whose flanking faces share a parity component.
 */
export function propagateCorridorElbowParity(P, st, setEdge) {
  if (!P.hasCorridorElbow) return true;
  if (P.ceImpossible) return false;
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  const fr = P.rows - 1, fc = P.cols - 1;
  ceDsu.reset(F + 1);

  if (st.face) {
    for (let f = 0; f < F; f++) {
      const fv = st.face[f];
      if (fv === FACE_IN || fv === FACE_OUT) {
        if (!ceDsu.link(EXT, canonFaceOf(P, f), fv === FACE_IN ? 1 : 0)) return false;
      }
    }
  }

  if (ceUnk.length < n) ceUnk = new Int32Array(n);
  const e = st.e;
  const nUnk = linkKnownDualEdges(P, e, ceDsu, ceUnk);
  if (nUnk < 0) return false;

  const faceAt = (r, c) => (r >= 0 && c >= 0 && r < fr && c < fc ? canonFaceOf(P, r * fc + c) : EXT);
  const list = P.corridorelbow;
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const fN = faceAt(cl.r - 1, cl.c);
    const fE = faceAt(cl.r, cl.c + 1);
    const fS = faceAt(cl.r + 1, cl.c);
    const fW = faceAt(cl.r, cl.c - 1);
    if (cl.t === 'C') {
      if (!ceDsu.link(fN, fS, 0)) return false;
      if (!ceDsu.link(fE, fW, 0)) return false;
      if (!ceDsu.link(fN, fE, 1)) return false;
    } else {
      if (!ceDsu.link(fN, fS, 1)) return false;
      if (!ceDsu.link(fE, fW, 1)) return false;
    }
  }

  const diff = ceDsu.diff;
  for (let i = 0; i < nUnk; i++) {
    const idx = ceUnk[i];
    const x = ex[idx];
    if (e[x] !== E_UNKNOWN) continue;
    const a = fa[idx], b = fb[idx];
    if (ceDsu.find(a) === ceDsu.find(b)) {
      const want = (diff[a] ^ diff[b]) ? E_ON : E_OFF;
      if (!setEdge(x, want)) return false;
    }
  }
  return true;
}

/**
 * Inside/Outside parity hook called by `js/faceparity.js` for human `faceParity` / `shadingConn`.
 * Adds static Corridor (`N == S != E == W`) and Elbow (`N != S`, `E != W`) cross-square parity links.
 */
export function applyCorridorElbowParity(P, _st, ctx) {
  if (!P.hasCorridorElbow || ctx.ceStaticDone) return false;
  ctx.ceStaticDone = true;
  const fr = P.rows - 1, fc = P.cols - 1;
  const { EXT, link, canonFace = (f) => f, buildGraph = true } = ctx;
  const faceAt = (r, c) => canonFace(r >= 0 && c >= 0 && r < fr && c < fc ? r * fc + c : EXT);
  let anyLinked = false;
  const addLink = (u, v, xor, reason) => {
    if (link(u, v, xor, reason)) { anyLinked = true; return true; }
    return false;
  };

  const list = P.corridorelbow;
  for (let k = 0; k < list.length && !ctx.hasConflict(); k++) {
    const cl = list[k];
    const fN = faceAt(cl.r - 1, cl.c);
    const fE = faceAt(cl.r, cl.c + 1);
    const fS = faceAt(cl.r + 1, cl.c);
    const fW = faceAt(cl.r, cl.c - 1);
    if (cl.t === 'C') {
      const rSame = buildGraph ? { kind: 'ceCorridorSame', face: cl.f } : null;
      const rOpp = buildGraph ? { kind: 'ceCorridorOpp', face: cl.f } : null;
      addLink(fN, fS, 0, rSame);
      addLink(fE, fW, 0, rSame);
      addLink(fN, fE, 1, rOpp);
    } else {
      const rOpp = buildGraph ? { kind: 'ceElbowOpp', face: cl.f } : null;
      addLink(fN, fS, 1, rOpp);
      addLink(fE, fW, 1, rOpp);
    }
  }
  return anyLinked;
}

/**
 * Live per-clue UI state for Corridor & Elbow: `'open'` or `'bad'`.
 * Zero-false-positive: reacts ONLY to drawn lines (1) and manual crosses (2) on the 4 edges of the square.
 * Badges stay bright (`'open'`) even when satisfied so players can read the board clearly.
 */
export function corridorElbowStates(P, marks) {
  if (!P.hasCorridorElbow) return [];
  const list = P.corridorelbow;
  const states = new Array(list.length);
  const fe = P.faceEdges;
  const em = marks.edges;
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const f4 = cl.f * 4;
    let onM = 0, offM = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0) offM |= (1 << d);
      else if (em[x] === 1) onM |= (1 << d);
      else if (em[x] === 2) offM |= (1 << d);
    }
    const masks = ceMasksFor(cl.t);
    let ok = false;
    for (let mi = 0; mi < masks.length; mi++) {
      const m = masks[mi];
      if ((m & onM) === onM && (m & offM) === 0) { ok = true; break; }
    }
    states[k] = ok ? 'open' : 'bad';
  }
  return states;
}

/**
 * Free Auto-X for Corridor & Elbow (reacts strictly to drawn lines `w[x] === 1`):
 *   - Corridor: drawing any 1 side crosses out both perpendicular sides.
 *   - Elbow: drawing any 1 side crosses out its opposite side.
 */
export function autoXCorridorElbow(P, w, add) {
  if (!P.hasCorridorElbow) return false;
  const fe = P.faceEdges;
  const list = P.corridorelbow;
  let changed = false;
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const f4 = cl.f * 4;
    if (cl.t === 'C') {
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x >= 0 && w[x] === 1) {
          const p1 = fe[f4 + ((d + 1) & 3)];
          const p2 = fe[f4 + ((d + 3) & 3)];
          if (p1 >= 0 && add(p1)) changed = true;
          if (p2 >= 0 && add(p2)) changed = true;
        }
      }
    } else {
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x >= 0 && w[x] === 1) {
          const opp = fe[f4 + (d ^ 2)];
          if (opp >= 0 && add(opp)) changed = true;
        }
      }
    }
  }
  return changed;
}

export const corridorElbowVariant = {
  id: 'corridorelbow',
  name: 'Corridor & Elbow',
  field: 'corridorelbow',
  ruleFlag: 'corridorelbowOnly',
  closeInfoKey: 'ceIdx',
  active: (P) => Boolean(P && P.hasCorridorElbow),
  stateKey: 'corridorelbowState',
  helpCardId: 'help-card-corridorelbow-corridor',
  helpCardIds: ['help-card-corridorelbow-corridor', 'help-card-corridorelbow-elbow'],
  helpClause: 'giving every Corridor 2 opposite loop edges and every Elbow 2 adjacent loop edges',
  guideAnchor: '#variant-corridorelbow',
  hintClueLabel: 'the Corridor & Elbow badge',
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasCorridorElbow
    && (rule.startsWith('ce') || (roles && roles.faces && roles.faces.some((f) => P.ceAt[f] >= 0))),
  ),
  docSection: {
    id: 'variant-corridorelbow',
    title: 'Corridor & Elbow',
    icon: '⫽',
    summaryMd: 'Draw a single closed loop visiting every dot. Every clued square touches **exactly 2 loop edges**: a **Corridor** (teal parallel bars) touches **2 opposite edges** (top & bottom, or left & right); an **Elbow** (amber chevron) touches **2 adjacent edges** (forming a corner of the square). Blank squares may touch any number of loop edges.',
    summaryHtml: 'Draw a single closed loop visiting every dot. Every clued square touches <b>exactly 2 loop edges</b>: a <b>Corridor</b> (teal parallel bars) touches <b>2 opposite edges</b> (top &amp; bottom, or left &amp; right); an <b>Elbow</b> (amber chevron) touches <b>2 adjacent edges</b> (forming a corner of the square). Blank squares may touch any number of loop edges.',
  },
  compile: compileCorridorElbow,
  serialize: serializeCorridorElbow,
  parseToken: parseCorridorElbowToken,
  symmetry: symmetryCorridorElbow,
  rotateCW: rotateCorridorElbowCW,
  isSatisfied: isCorridorElbowSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedCorridorElbowOnClose,
  propagateFace: propagateCorridorElbowFace,
  clueStates: corridorElbowStates,
  autoX: autoXCorridorElbow,
  autoXIterative: false,
  applyFaceParity: applyCorridorElbowParity,
  requiredCells(P) {
    if (!P.hasCorridorElbow) return [];
    const out = [];
    const seen = new Uint8Array(P.N);
    const cols = P.cols;
    for (let k = 0; k < P.corridorelbow.length; k++) {
      const cl = P.corridorelbow[k];
      if (cl.t !== 'C') continue;
      for (let ci = 0; ci < 4; ci++) {
        const sp = CORNER_SPEC[ci];
        const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
        if (!seen[v]) { seen[v] = 1; out.push(v); }
      }
    }
    return out;
  },
  shadeAnchors(P) {
    if (!P.hasCorridorElbow) return [];
    const fr = P.rows - 1, fc = P.cols - 1;
    const out = [];
    const pushIfIn = (r, c, side) => {
      if (r < 0 || c < 0 || r >= fr || c >= fc) return;
      const f = r * fc + c;
      if (P.hasVoids && P.faceExterior[f]) return;
      out.push({ face: canonFaceOf(P, f), side });
    };
    const isExt = (r, c) => (r < 0 || c < 0 || r >= fr || c >= fc || (P.hasVoids && P.faceExterior[r * fc + c]));
    for (let k = 0; k < P.corridorelbow.length; k++) {
      const cl = P.corridorelbow[k];
      const { r, c, t } = cl;
      if (t === 'C') {
        if (isExt(r - 1, c) || isExt(r + 1, c)) {
          pushIfIn(r - 1, c, FACE_OUT);
          pushIfIn(r + 1, c, FACE_OUT);
          pushIfIn(r, c - 1, FACE_IN);
          pushIfIn(r, c + 1, FACE_IN);
        }
        if (isExt(r, c - 1) || isExt(r, c + 1)) {
          pushIfIn(r, c - 1, FACE_OUT);
          pushIfIn(r, c + 1, FACE_OUT);
          pushIfIn(r - 1, c, FACE_IN);
          pushIfIn(r + 1, c, FACE_IN);
        }
      } else {
        if (isExt(r - 1, c)) pushIfIn(r + 1, c, FACE_IN);
        if (isExt(r + 1, c)) pushIfIn(r - 1, c, FACE_IN);
        if (isExt(r, c - 1)) pushIfIn(r, c + 1, FACE_IN);
        if (isExt(r, c + 1)) pushIfIn(r, c - 1, FACE_IN);
      }
    }
    return out;
  },
  printLegend(puzzles, icon) {
    const hasC = puzzles.some((p) => p && p.corridorelbow?.some((s) => s.t === 'C'));
    const hasE = puzzles.some((p) => p && p.corridorelbow?.some((s) => s.t === 'E'));
    if (!hasC && !hasE) return null;
    const out = [];
    if (hasC) {
      out.push({
        id: 'corridorelbow-corridor',
        cardId: 'help-card-corridorelbow-corridor',
        icon: icon('<rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.8" fill="#fff" stroke="#111" stroke-width="1.2"/><line x1="4.4" y1="9.2" x2="9.2" y2="4.4" stroke="#111" stroke-width="1.7" stroke-linecap="round"/><line x1="6.8" y1="11.6" x2="11.6" y2="6.8" stroke="#111" stroke-width="1.7" stroke-linecap="round"/>'),
        text: 'Corridor: square touches 2 opposite loop edges (N+S or E+W)',
      });
    }
    if (hasE) {
      out.push({
        id: 'corridorelbow-elbow',
        cardId: 'help-card-corridorelbow-elbow',
        icon: icon('<rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.8" fill="#fff" stroke="#111" stroke-width="1.2"/><polyline points="4.0,10.0 8.0,5.6 12.0,10.0" fill="none" stroke="#111" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'),
        text: 'Elbow: square touches 2 adjacent loop edges (a corner of the square)',
      });
    }
    return out;
  },
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const [r2, c2] = def.map(r, c, fr, fc);
        if (P.ceType[r * fc + c] !== P.ceType[r2 * fc + c2]) return false;
      }
    }
    return true;
  },
  auditLabel: 'Corridor & Elbow badges',
  auditSeed: 97331,
  auditRaw(raw, { allVoids }) {
    const seen = new Set();
    const fr = raw.rows - 1, fc = raw.cols - 1;
    for (const cl of raw.corridorelbow || []) {
      if (cl.t !== 'C' && cl.t !== 'E') return `bad corridorelbow type "${cl.t}"`;
      if (!Number.isInteger(cl.r) || !Number.isInteger(cl.c) || cl.r < 0 || cl.c < 0 || cl.r >= fr || cl.c >= fc) {
        return 'corridorelbow clue outside the board';
      }
      const fk = cl.r * fc + cl.c;
      if (seen.has(fk)) return 'duplicate corridorelbow clue on one square';
      seen.add(fk);
      if (allVoids.has(cl.r * raw.cols + cl.c) || allVoids.has(cl.r * raw.cols + cl.c + 1)
        || allVoids.has((cl.r + 1) * raw.cols + cl.c) || allVoids.has((cl.r + 1) * raw.cols + cl.c + 1)) {
        return 'corridorelbow clue touches a void/castle cell';
      }
    }
    return null;
  },
  badKeyPrefix: 'ce',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const box = S * 0.56;
    const half = box / 2;
    const rx = (S * 0.14).toFixed(2);
    const haloBox = box + S * 0.12;
    const haloHalf = haloBox / 2;
    const haloRx = (S * 0.18).toFixed(2);
    const d = box * 0.23;
    const s = box * 0.14;
    const ew = box * 0.28;
    const eh = box * 0.16;
    for (let k = 0; k < P.corridorelbow.length; k++) {
      const cl = P.corridorelbow[k];
      const cx = (vx(cl.c) + S / 2).toFixed(1);
      const cy = (vy(cl.r) + S / 2).toFixed(1);
      const kind = cl.t === 'C' ? 'c' : 'e';
      const st = states[k] === 'bad' && show.has(`ce${k}`) ? ' bad' : '';
      g += `<g class="ce-badge ce-${kind}${st}" transform="translate(${cx},${cy})">`;
      g += `<rect class="ce-halo" x="${(-haloHalf).toFixed(2)}" y="${(-haloHalf).toFixed(2)}" width="${haloBox.toFixed(2)}" height="${haloBox.toFixed(2)}" rx="${haloRx}"/>`;
      g += `<rect class="ce-box" x="${(-half).toFixed(2)}" y="${(-half).toFixed(2)}" width="${box.toFixed(2)}" height="${box.toFixed(2)}" rx="${rx}"/>`;
      if (cl.t === 'C') {
        g += `<line class="ce-glyph" x1="${(-d - s).toFixed(2)}" y1="${(d - s).toFixed(2)}" x2="${(d - s).toFixed(2)}" y2="${(-d - s).toFixed(2)}"/>`;
        g += `<line class="ce-glyph" x1="${(-d + s).toFixed(2)}" y1="${(d + s).toFixed(2)}" x2="${(d + s).toFixed(2)}" y2="${(-d + s).toFixed(2)}"/>`;
      } else {
        g += `<polyline class="ce-glyph" points="${(-ew).toFixed(2)},${eh.toFixed(2)} 0,${(-eh * 1.15).toFixed(2)} ${ew.toFixed(2)},${eh.toFixed(2)}"/>`;
      }
      g += '</g>';
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const cl of P.corridorelbow) {
      const cx = (cl.c + 0.5).toFixed(2);
      const cy = (cl.r + 0.5).toFixed(2);
      g += `<g class="ce-print" transform="translate(${cx},${cy})">`;
      g += `<rect x="-0.27" y="-0.27" width="0.54" height="0.54" rx="0.11" fill="#fff" stroke="${INK}" stroke-width="0.055"/>`;
      if (cl.t === 'C') {
        g += `<line x1="-0.19" y1="0.05" x2="0.05" y2="-0.19" stroke="${INK}" stroke-width="0.075" stroke-linecap="round"/>`;
        g += `<line x1="-0.05" y1="0.19" x2="0.19" y2="-0.05" stroke="${INK}" stroke-width="0.075" stroke-linecap="round"/>`;
      } else {
        g += `<polyline points="-0.15,0.09 0,-0.10 0.15,0.09" fill="none" stroke="${INK}" stroke-width="0.075" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
      g += '</g>';
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const box = S * 0.56;
    const half = box / 2;
    const rx = (S * 0.14).toFixed(2);
    const d = box * 0.23;
    const s = box * 0.14;
    const ew = box * 0.28;
    const eh = box * 0.16;
    for (const cl of P.corridorelbow) {
      const cx = (vx(cl.c) + S / 2).toFixed(1);
      const cy = (vy(cl.r) + S / 2).toFixed(1);
      g += `<g transform="translate(${cx},${cy})">`;
      if (cl.t === 'C') {
        g += `<rect x="${(-half).toFixed(2)}" y="${(-half).toFixed(2)}" width="${box.toFixed(2)}" height="${box.toFixed(2)}" rx="${rx}" fill="#ccfbf1" stroke="#0f766e" stroke-width="1.5"/>`;
        g += `<line x1="${(-d - s).toFixed(2)}" y1="${(d - s).toFixed(2)}" x2="${(d - s).toFixed(2)}" y2="${(-d - s).toFixed(2)}" stroke="#0f766e" stroke-width="2.6" stroke-linecap="round"/>`;
        g += `<line x1="${(-d + s).toFixed(2)}" y1="${(d + s).toFixed(2)}" x2="${(d + s).toFixed(2)}" y2="${(-d + s).toFixed(2)}" stroke="#0f766e" stroke-width="2.6" stroke-linecap="round"/>`;
      } else {
        g += `<rect x="${(-half).toFixed(2)}" y="${(-half).toFixed(2)}" width="${box.toFixed(2)}" height="${box.toFixed(2)}" rx="${rx}" fill="#fef3c7" stroke="#b45309" stroke-width="1.5"/>`;
        g += `<polyline points="${(-ew).toFixed(2)},${eh.toFixed(2)} 0,${(-eh * 1.15).toFixed(2)} ${ew.toFixed(2)},${eh.toFixed(2)}" fill="none" stroke="#b45309" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
      g += '</g>';
    }
    return g;
  },
};
