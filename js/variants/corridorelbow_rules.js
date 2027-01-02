// Corridor & Elbow human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { LOOP, OFF, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT } from '../constants.js';
import { canonFaceOf, getDualEdges, createParityDSU } from '../dual.js';
import { linkKnownDualEdges } from '../dual_solver.js';
import { CORNER_SPEC } from './slitherlink.js';
import { getAutoFaceView } from '../dual_solver.js';
import { ceMasksFor, firstUnsatisfiedCorridorElbow } from './corridorelbow.js';

// ------------------------------------------------------------ Exact solver propagation & parity

const ceValidMasks = new Uint8Array(4);
const ceDsu = createParityDSU();
let ceUnk = new Int32Array(0);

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


function ceLabel(t) {
  return t === 'C' ? 'Corridor' : 'Elbow';
}

function pushUnique(sets, kind, idx, val) {
  for (let i = 0; i < sets.length; i++) {
    if (sets[i][0] === kind && sets[i][1] === idx) return;
  }
  sets.push([kind, idx, val]);
}

function faceNeighbor(P, r, c) {
  const fr = P.rows - 1, fc = P.cols - 1;
  if (r < 0 || c < 0 || r >= fr || c >= fc) return -1;
  const f = r * fc + c;
  if (P.hasVoids && P.faceExterior[f]) return -1;
  return canonFaceOf(P, f);
}

// ------------------------------------------------------------ Beginner rules

/**
 * Beginner (weight 4): Direct single-square Corridor / Elbow edge completion.
 *   - Corridor: any 1 known side locks all 4 sides (opposite matches, perpendicular differs).
 *   - Elbow: any 1 known side forces its opposite side to the opposite state (ON <-> OFF).
 */
export function findCeLocal(P, st) {
  if (!P.hasCorridorElbow) return [];
  const e = st.e;
  const fe = P.faceEdges;
  const list = P.corridorelbow;
  const out = [];

  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const f4 = cl.f * 4;
    let onM = 0, offM = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] === E_OFF) offM |= (1 << d);
      else if (e[x] === E_ON) onM |= (1 << d);
    }
    const masks = ceMasksFor(cl.t);
    let fOn = 15, fOff = 15, valid = 0;
    for (let mi = 0; mi < masks.length; mi++) {
      const m = masks[mi];
      if ((m & onM) !== onM || (m & offM) !== 0) continue;
      valid++;
      fOn &= m;
      fOff &= (~m & 15);
    }
    if (valid === 0) continue;
    const sets = [];
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      if (fOn & (1 << d)) pushUnique(sets, 'e', x, E_ON);
      else if (fOff & (1 << d)) pushUnique(sets, 'e', x, E_OFF);
    }
    if (sets.length) {
      out.push({ sets, info: { ceIdx: k, face: cl.f, t: cl.t, onM, offM } });
    }
  }
  return out;
}

/**
 * Beginner (weight 5): Border Corridor / Border Elbow.
 *   - Corridor on a border/void edge: at any corner dot with only 1 outer edge (e.g. a board border),
 *     the Corridor contributes 1 edge to that dot, so the lone outer edge must be ON.
 *   - Elbow on a border/void edge: if two adjacent corner dots on side `d` are both visited (`LOOP`)
 *     and each has at most 1 outer edge (e.g. board border), the Elbow cannot leave side `d` OFF
 *     (one of those dots would have at most 1 edge), forcing side `d` ON and its opposite side OFF.
 */
export function findCeBorder(P, st) {
  if (!P.hasCorridorElbow) return [];
  const e = st.e;
  const cell = st.cell;
  const fe = P.faceEdges;
  const ed = P.ed;
  const cols = P.cols;
  const list = P.corridorelbow;
  const out = [];

  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const f4 = cl.f * 4;
    const sets = [];
    const focusVerts = [];
    let isCorner = false;

    if (cl.t === 'C') {
      for (let ci = 0; ci < 4; ci++) {
        const sp = CORNER_SPEC[ci];
        const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
        const ox0 = ed[v * 4 + sp[6]];
        const ox1 = ed[v * 4 + sp[7]];
        // Strictly 1 outer grid edge exists -> it must be ON (since Corridor gives 1 edge at v)
        if ((ox0 >= 0) !== (ox1 >= 0)) {
          const lone = ox0 >= 0 ? ox0 : ox1;
          if (e[lone] === E_UNKNOWN) {
            pushUnique(sets, 'e', lone, E_ON);
            focusVerts.push(v);
          }
        }
      }
    } else {
      // Check each side d (0=N, 1=E, 2=S, 3=W): its 2 corner specs are corners cA, cB
      // Side 0 (N): corners 0 (NW), 1 (NE)
      // Side 1 (E): corners 1 (NE), 2 (SE)
      // Side 2 (S): corners 2 (SE), 3 (SW)
      // Side 3 (W): corners 3 (SW), 0 (NW)
      let borderSides = 0;
      for (let d = 0; d < 4; d++) {
        const spA = CORNER_SPEC[d];
        const spB = CORNER_SPEC[(d + 1) & 3];
        const vA = (cl.r + spA[0]) * cols + (cl.c + spA[1]);
        const vB = (cl.r + spB[0]) * cols + (cl.c + spB[1]);
        if (cell[vA] !== LOOP || cell[vB] !== LOOP) continue;
        const nOutA = (ed[vA * 4 + spA[6]] >= 0 ? 1 : 0) + (ed[vA * 4 + spA[7]] >= 0 ? 1 : 0);
        const nOutB = (ed[vB * 4 + spB[6]] >= 0 ? 1 : 0) + (ed[vB * 4 + spB[7]] >= 0 ? 1 : 0);
        if (nOutA <= 1 && nOutB <= 1) {
          borderSides++;
          const edSide = fe[f4 + d];
          const edOpp = fe[f4 + (d ^ 2)];
          if (edSide >= 0 && e[edSide] === E_UNKNOWN) pushUnique(sets, 'e', edSide, E_ON);
          if (edOpp >= 0 && e[edOpp] === E_UNKNOWN) pushUnique(sets, 'e', edOpp, E_OFF);
          if (focusVerts.indexOf(vA) < 0) focusVerts.push(vA);
          if (focusVerts.indexOf(vB) < 0) focusVerts.push(vB);
        }
      }
      if (borderSides >= 2) isCorner = true;
    }

    if (sets.length) {
      out.push({ sets, info: { ceIdx: k, face: cl.f, t: cl.t, isCorner, focusVerts } });
    }
  }
  return out;
}

// ------------------------------------------------------------ Medium rules

/**
 * Medium (weight 8): Direct single-square Inside/Outside shading from Corridor / Elbow parity.
 *   - Corridor: if any orthogonal neighbor (including board exterior = Outside) has known shading,
 *     its opposite neighbor shares that shade and the two perpendicular neighbors take the opposite shade.
 *   - Elbow: if any orthogonal neighbor (including board exterior = Outside) has known shading,
 *     its opposite neighbor takes the opposite shade.
 */
export function findCeShade(P, st, opts = null) {
  if (!P.hasCorridorElbow || !st.face) return [];
  const afv = P.rows >= 2 && P.cols >= 2 ? getAutoFaceView(P, st, opts) : null;
  const face = (afv && !afv.conflict && afv.face) ? afv.face : st.face;
  const list = P.corridorelbow;
  const out = [];

  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const nbs = [
      faceNeighbor(P, cl.r - 1, cl.c),
      faceNeighbor(P, cl.r, cl.c + 1),
      faceNeighbor(P, cl.r + 1, cl.c),
      faceNeighbor(P, cl.r, cl.c - 1),
    ];
    const val = (fi) => (fi < 0 ? FACE_OUT : face[fi]);
    const sets = [];
    const knownIn = [];
    const knownOut = [];
    let fromBorder = false;

    if (cl.t === 'C') {
      let axis0 = 0, axis1 = 0;
      for (let d = 0; d < 4; d++) {
        const v = val(nbs[d]);
        if (!v) continue;
        if (nbs[d] < 0) fromBorder = true;
        else if (v === FACE_IN) knownIn.push(nbs[d]);
        else knownOut.push(nbs[d]);
        if ((d & 1) === 0) axis0 = v;
        else axis1 = v;
      }
      if (!axis0 && axis1) axis0 = axis1 === FACE_IN ? FACE_OUT : FACE_IN;
      else if (!axis1 && axis0) axis1 = axis0 === FACE_IN ? FACE_OUT : FACE_IN;
      if (axis0 && axis1) {
        for (let d = 0; d < 4; d++) {
          const fi = nbs[d];
          if (fi >= 0 && face[fi] === 0) {
            pushUnique(sets, 'f', fi, (d & 1) === 0 ? axis0 : axis1);
          }
        }
      }
    } else {
      for (let d = 0; d < 4; d++) {
        const src = nbs[d], dst = nbs[d ^ 2];
        const vs = val(src);
        if (vs && dst >= 0 && face[dst] === 0) {
          if (src < 0) fromBorder = true;
          else if (vs === FACE_IN && knownIn.indexOf(src) < 0) knownIn.push(src);
          else if (vs === FACE_OUT && knownOut.indexOf(src) < 0) knownOut.push(src);
          pushUnique(sets, 'f', dst, vs === FACE_IN ? FACE_OUT : FACE_IN);
        }
      }
    }

    if (sets.length) {
      out.push({ sets, info: { ceIdx: k, face: cl.f, t: cl.t, fromBorder, knownIn, knownOut } });
    }
  }
  return out;
}

/**
 * Medium (weight 9): Corridor 1-of-2 corner pair.
 * At any interior corner dot of a Corridor (2 outer grid edges), the Corridor contributes exactly 1 edge,
 * so the 2 outer edges must be 1 ON and 1 OFF.
 */
export function findCeCorridorCorner(P, st) {
  if (!P.hasCorridorElbow) return [];
  const e = st.e;
  const ed = P.ed;
  const cols = P.cols;
  const list = P.corridorelbow;
  const out = [];

  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    if (cl.t !== 'C') continue;
    for (let ci = 0; ci < 4; ci++) {
      const sp = CORNER_SPEC[ci];
      const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
      const ox0 = ed[v * 4 + sp[6]];
      const ox1 = ed[v * 4 + sp[7]];
      if (ox0 < 0 || ox1 < 0) continue; // border case handled by ceBorder
      const s0 = e[ox0], s1 = e[ox1];
      if (s0 !== E_UNKNOWN && s1 === E_UNKNOWN) {
        out.push({
          sets: [['e', ox1, s0 === E_ON ? E_OFF : E_ON]],
          info: { ceIdx: k, face: cl.f, t: 'C', vert: v, knownEdge: ox0, knownVal: s0 },
        });
      } else if (s1 !== E_UNKNOWN && s0 === E_UNKNOWN) {
        out.push({
          sets: [['e', ox0, s1 === E_ON ? E_OFF : E_ON]],
          info: { ceIdx: k, face: cl.f, t: 'C', vert: v, knownEdge: ox1, knownVal: s1 },
        });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 11): Elbow corner saturation / avoidance.
 * At any corner dot of an Elbow:
 *   - If the dot is visited (`LOOP`) and both outer edges are OFF (or missing), the Elbow must draw
 *     both edges at that corner (and X the opposite two).
 *   - If both outer edges are ON (or the dot is OFF), the Elbow cannot use either edge at that corner,
 *     forcing the opposite two edges ON.
 *   - Also if outer edges at a visited corner fix outer degree to 1 and combined with known Elbow edges
 *     determine remaining Elbow or outer edges, emits the forced marks.
 */
export function findCeElbowCorner(P, st) {
  if (!P.hasCorridorElbow) return [];
  const e = st.e;
  const cell = st.cell;
  const fe = P.faceEdges;
  const ed = P.ed;
  const cols = P.cols;
  const list = P.corridorelbow;
  const out = [];

  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    if (cl.t !== 'E') continue;
    const f4 = cl.f * 4;
    let onM = 0, offM = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] === E_OFF) offM |= (1 << d);
      else if (e[x] === E_ON) onM |= (1 << d);
    }

    for (let ci = 0; ci < 4; ci++) {
      const sp = CORNER_SPEC[ci];
      const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
      const cv = cell[v];
      const ox0 = ed[v * 4 + sp[6]];
      const ox1 = ed[v * 4 + sp[7]];
      const s0 = ox0 >= 0 ? e[ox0] : E_OFF;
      const s1 = ox1 >= 0 ? e[ox1] : E_OFF;
      const oOn = (s0 === E_ON ? 1 : 0) + (s1 === E_ON ? 1 : 0);
      const oUnk = (s0 === E_UNKNOWN ? 1 : 0) + (s1 === E_UNKNOWN ? 1 : 0);

      // Filter Elbow masks compatible with known edges AND this corner's outer state
      const masks = ceMasksFor('E');
      const valid = [];
      for (let mi = 0; mi < masks.length; mi++) {
        const m = masks[mi];
        if ((m & onM) !== onM || (m & offM) !== 0) continue;
        const inOn = ((m >> sp[2]) & 1) + ((m >> sp[3]) & 1);
        if (cv === OFF) {
          if (inOn !== 0) continue;
        } else if (cv === LOOP) {
          if (inOn + oOn > 2 || inOn + oOn + oUnk < 2) continue;
        } else if (inOn + oOn !== 0 && (inOn + oOn > 2 || inOn + oOn + oUnk < 2)) {
          continue;
        }
        valid.push(m);
      }
      if (!valid.length) continue;

      const sets = [];
      let fOn = 15, fOff = 15;
      for (let i = 0; i < valid.length; i++) { fOn &= valid[i]; fOff &= (~valid[i] & 15); }
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN) continue;
        if (fOn & (1 << d)) pushUnique(sets, 'e', x, E_ON);
        else if (fOff & (1 << d)) pushUnique(sets, 'e', x, E_OFF);
      }
      // Also check outer edges at this corner forced by valid masks
      if (oUnk > 0 && cv !== OFF) {
        const b0Min = s0 === E_ON ? 1 : 0, b0Max = s0 === E_OFF ? 0 : 1;
        const b1Min = s1 === E_ON ? 1 : 0, b1Max = s1 === E_OFF ? 0 : 1;
        let o0On = true, o0Off = true, o1On = true, o1Off = true;
        for (let i = 0; i < valid.length; i++) {
          const m = valid[i];
          const inOn = ((m >> sp[2]) & 1) + ((m >> sp[3]) & 1);
          for (let b0 = b0Min; b0 <= b0Max; b0++) {
            for (let b1 = b1Min; b1 <= b1Max; b1++) {
              const tot = inOn + b0 + b1;
              if (cv === LOOP ? (tot !== 2) : (tot !== 0 && tot !== 2)) continue;
              if (b0) o0Off = false; else o0On = false;
              if (b1) o1Off = false; else o1On = false;
            }
          }
        }
        if (ox0 >= 0 && s0 === E_UNKNOWN) {
          if (o0On) pushUnique(sets, 'e', ox0, E_ON);
          else if (o0Off) pushUnique(sets, 'e', ox0, E_OFF);
        }
        if (ox1 >= 0 && s1 === E_UNKNOWN) {
          if (o1On) pushUnique(sets, 'e', ox1, E_ON);
          else if (o1Off) pushUnique(sets, 'e', ox1, E_OFF);
        }
      }
      if (sets.length) {
        const mode = cv === OFF ? 'offDot'
          : (oOn === 2 ? 'bothOuterOn'
            : (oOn === 0 && oUnk === 0 ? 'bothOuterOff' : 'outerSplit'));
        out.push({ sets, info: { ceIdx: k, face: cl.f, t: 'E', vert: v, mode } });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 12): Elbow capped side — on an Elbow square, if BOTH corner endpoints of an
 * unknown side already have an outer loop segment entering them, drawing that side would cap both
 * corners at degree 2 and block both adjacent sides of the Elbow. Therefore that side must be
 * crossed out (`E_OFF`) and its opposite side drawn (`E_ON`).
 */
export function findCeElbowSideCap(P, st) {
  if (!P.hasCorridorElbow) return [];
  const e = st.e;
  const fe = P.faceEdges;
  const ed = P.ed;
  const cols = P.cols;
  const list = P.corridorelbow;
  const out = [];

  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    if (cl.t !== 'E') continue;
    const f4 = cl.f * 4;
    for (let d = 0; d < 4; d++) {
      const sideEdge = fe[f4 + d];
      if (sideEdge < 0 || e[sideEdge] !== E_UNKNOWN) continue;
      const spA = CORNER_SPEC[d];
      const spB = CORNER_SPEC[(d + 1) & 3];
      const vA = (cl.r + spA[0]) * cols + (cl.c + spA[1]);
      const vB = (cl.r + spB[0]) * cols + (cl.c + spB[1]);
      const a0 = ed[vA * 4 + spA[6]], a1 = ed[vA * 4 + spA[7]];
      const b0 = ed[vB * 4 + spB[6]], b1 = ed[vB * 4 + spB[7]];
      const hasOuterA = (a0 >= 0 && e[a0] === E_ON) || (a1 >= 0 && e[a1] === E_ON);
      const hasOuterB = (b0 >= 0 && e[b0] === E_ON) || (b1 >= 0 && e[b1] === E_ON);
      if (!hasOuterA || !hasOuterB) continue;

      const sets = [['e', sideEdge, E_OFF]];
      const oppEdge = fe[f4 + (d ^ 2)];
      if (oppEdge >= 0 && e[oppEdge] === E_UNKNOWN) pushUnique(sets, 'e', oppEdge, E_ON);
      out.push({
        sets,
        info: { ceIdx: k, face: cl.f, t: 'E', sideEdge, oppEdge, vA, vB },
      });
    }
  }
  return out;
}

// ------------------------------------------------------------ Hard rules

// Corner offsets from face (r, c) to diagonal neighbor face touching corner `ci` (0=NW, 1=NE, 2=SE, 3=SW)
const DIAG_FACE_DR = [-1, -1, 1, 1];
const DIAG_FACE_DC = [-1, 1, 1, -1];
const DIAG_MASKS_0 = Object.freeze([0b0011, 0b1100]);
const DIAG_MASKS_1 = Object.freeze([0b1001, 0b0110]);

// Module-level reusable scratch buffers (zero per-call typed-array/Set allocations)
let ceChainStamp = new Int32Array(0);
let ceChainGen = 0;
const ceDiagValid = new Uint8Array(2);
let ceVisBuf = new Uint8Array(0);
const ceSaved4 = new Int8Array(4);
const ceBaseValid4 = new Uint8Array(4);
const ceSurv4 = new Uint8Array(4);

/**
 * Hard (weight 17): Diagonal Corridor-Elbow 1-of-2 chain.
 * A Corridor supplies exactly 1 edge to each of its 4 corner dots. Whenever a 1-of-2 pair enters
 * a visited corner `ci` of an Elbow, the Elbow must supply 1 edge at `ci`, leaving only the 2 Elbow
 * orientations with 1 edge at `ci` and 1 edge at opposite corner `ci ^ 2`. This can:
 *   - lock edges of that Elbow (when combined with its corners/known edges),
 *   - force outer edges at `ci ^ 2` (e.g., border edge ON, or 1-of-2 with a known outer edge),
 *   - or chain diagonally into another Elbow touching `ci ^ 2`.
 */
export function findCeDiagChain(P, st) {
  if (!P.hasCorridorElbow) return [];
  const e = st.e;
  const cell = st.cell;
  const fe = P.faceEdges;
  const ed = P.ed;
  const cols = P.cols;
  const fr = P.rows - 1, fc = P.cols - 1;
  const ceAt = P.ceAt;
  const list = P.corridorelbow;
  const out = [];

  // Two surviving Elbow masks when corner `ci` receives exactly 1 edge from the Elbow:
  // ci=0 (NW) or ci=2 (SE): NE (0b0011) or SW (0b1100)
  // ci=1 (NE) or ci=3 (SW): NW (0b1001) or SE (0b0110)
  if (ceChainStamp.length < list.length) ceChainStamp = new Int32Array(list.length);

  // Seed every Corridor's 4 diagonal exits, plus any Elbow corner whose 2 outer edges are already 1 ON + 1 OFF
  const seeds = [];
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    if (cl.t === 'C') {
      for (let ci = 0; ci < 4; ci++) {
        const nr = cl.r + DIAG_FACE_DR[ci];
        const nc = cl.c + DIAG_FACE_DC[ci];
        if (nr < 0 || nc < 0 || nr >= fr || nc >= fc) continue;
        const nk = ceAt[nr * fc + nc];
        if (nk < 0 || list[nk].t !== 'E') continue;
        const sp = CORNER_SPEC[ci];
        const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
        if (cell[v] !== LOOP) continue;
        seeds.push({ srcKind: 'C', srcIdx: k, srcFace: cl.f, startIdx: nk, enterCorner: ci ^ 2, viaVert: v });
      }
    } else {
      for (let ci = 0; ci < 4; ci++) {
        const sp = CORNER_SPEC[ci];
        const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
        if (cell[v] !== LOOP) continue;
        const ox0 = ed[v * 4 + sp[6]], ox1 = ed[v * 4 + sp[7]];
        const s0 = ox0 >= 0 ? e[ox0] : E_OFF;
        const s1 = ox1 >= 0 ? e[ox1] : E_OFF;
        if ((s0 === E_ON && s1 === E_OFF) || (s0 === E_OFF && s1 === E_ON)) {
          seeds.push({ srcKind: 'outer', srcIdx: k, srcFace: cl.f, startIdx: k, enterCorner: ci, viaVert: v });
        }
      }
    }
  }

  for (let si = 0; si < seeds.length; si++) {
    const sd = seeds[si];
    const chainFaces = sd.srcKind === 'C' ? [sd.srcFace] : [];
    const chainVerts = [sd.viaVert];
    let curIdx = sd.startIdx;
    let inCorner = sd.enterCorner;
    if (++ceChainGen === 0x7fffffff) { ceChainStamp.fill(0); ceChainGen = 1; }
    const gen = ceChainGen;

    while (curIdx >= 0 && ceChainStamp[curIdx] !== gen) {
      ceChainStamp[curIdx] = gen;
      const cl = list[curIdx];
      chainFaces.push(cl.f);
      const f4 = cl.f * 4;
      const outCorner = inCorner ^ 2;
      const masks2 = (inCorner & 1) === 0 ? DIAG_MASKS_0 : DIAG_MASKS_1;

      let onM = 0, offM = 0;
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x < 0 || e[x] === E_OFF) offM |= (1 << d);
        else if (e[x] === E_ON) onM |= (1 << d);
      }

      // Intersect masks2 with known edges AND all 4 corner degree feasibility constraints
      let nValid = 0;
      for (let mi = 0; mi < 2; mi++) {
        const m = masks2[mi];
        if ((m & onM) !== onM || (m & offM) !== 0) continue;
        let ok = true;
        for (let ci = 0; ci < 4; ci++) {
          const sp = CORNER_SPEC[ci];
          const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
          const cv = cell[v];
          const inOn = ((m >> sp[2]) & 1) + ((m >> sp[3]) & 1);
          if (cv === OFF) {
            if (inOn !== 0) { ok = false; break; }
            continue;
          }
          const ox0 = ed[v * 4 + sp[6]], ox1 = ed[v * 4 + sp[7]];
          let oOn = 0, oUnk = 0;
          if (ox0 >= 0) { if (e[ox0] === E_ON) oOn++; else if (e[ox0] === E_UNKNOWN) oUnk++; }
          if (ox1 >= 0) { if (e[ox1] === E_ON) oOn++; else if (e[ox1] === E_UNKNOWN) oUnk++; }
          if (cv === LOOP) {
            if (inOn + oOn > 2 || inOn + oOn + oUnk < 2) { ok = false; break; }
          } else if (inOn + oOn !== 0 && (inOn + oOn > 2 || inOn + oOn + oUnk < 2)) {
            ok = false; break;
          }
        }
        if (ok) ceDiagValid[nValid++] = m;
      }
      if (!nValid) break;

      const sets = [];
      let fOn = 15, fOff = 15;
      for (let i = 0; i < nValid; i++) { fOn &= ceDiagValid[i]; fOff &= (~ceDiagValid[i] & 15); }
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN) continue;
        if (fOn & (1 << d)) pushUnique(sets, 'e', x, E_ON);
        else if (fOff & (1 << d)) pushUnique(sets, 'e', x, E_OFF);
      }

      // Check outer edges at all 4 corners (especially outCorner where 1-of-2 exits!)
      for (let ci = 0; ci < 4; ci++) {
        const sp = CORNER_SPEC[ci];
        const v = (cl.r + sp[0]) * cols + (cl.c + sp[1]);
        const cv = cell[v];
        if (cv === OFF) continue;
        const ox0 = ed[v * 4 + sp[6]], ox1 = ed[v * 4 + sp[7]];
        const u0 = ox0 >= 0 && e[ox0] === E_UNKNOWN;
        const u1 = ox1 >= 0 && e[ox1] === E_UNKNOWN;
        if (!u0 && !u1) continue;
        const s0 = ox0 >= 0 ? e[ox0] : E_OFF;
        const s1 = ox1 >= 0 ? e[ox1] : E_OFF;
        const b0Min = s0 === E_ON ? 1 : 0, b0Max = s0 === E_OFF ? 0 : 1;
        const b1Min = s1 === E_ON ? 1 : 0, b1Max = s1 === E_OFF ? 0 : 1;
        let o0On = true, o0Off = true, o1On = true, o1Off = true;
        for (let i = 0; i < nValid; i++) {
          const m = ceDiagValid[i];
          const inOn = ((m >> sp[2]) & 1) + ((m >> sp[3]) & 1);
          for (let b0 = b0Min; b0 <= b0Max; b0++) {
            for (let b1 = b1Min; b1 <= b1Max; b1++) {
              const tot = inOn + b0 + b1;
              if (cv === LOOP ? (tot !== 2) : (tot !== 0 && tot !== 2)) continue;
              if (b0) o0Off = false; else o0On = false;
              if (b1) o1Off = false; else o1On = false;
            }
          }
        }
        if (u0) {
          if (o0On) pushUnique(sets, 'e', ox0, E_ON);
          else if (o0Off) pushUnique(sets, 'e', ox0, E_OFF);
        }
        if (u1) {
          if (o1On) pushUnique(sets, 'e', ox1, E_ON);
          else if (o1Off) pushUnique(sets, 'e', ox1, E_OFF);
        }
      }

      if (sets.length) {
        const spOut = CORNER_SPEC[outCorner];
        const vOut = (cl.r + spOut[0]) * cols + (cl.c + spOut[1]);
        out.push({
          sets,
          info: {
            ceIdx: curIdx,
            face: cl.f,
            t: 'E',
            srcKind: sd.srcKind,
            srcFace: sd.srcFace,
            chainFaces: chainFaces.slice(),
            chainVerts: chainVerts.slice(),
            exitVert: vOut,
          },
        });
        break;
      }

      // Advance diagonally out of outCorner to a diagonal neighbor Elbow if visited
      const spOut = CORNER_SPEC[outCorner];
      const vOut = (cl.r + spOut[0]) * cols + (cl.c + spOut[1]);
      if (cell[vOut] !== LOOP) break;
      const nr = cl.r + DIAG_FACE_DR[outCorner];
      const nc = cl.c + DIAG_FACE_DC[outCorner];
      if (nr < 0 || nc < 0 || nr >= fr || nc >= fc) break;
      const nk = ceAt[nr * fc + nc];
      if (nk < 0 || list[nk].t !== 'E') break;
      chainVerts.push(vOut);
      curIdx = nk;
      inCorner = outCorner ^ 2;
    }
  }
  return out;
}

/**
 * Hard (weight 20): Single-clue premature-loop avoidance.
 * Tests each remaining valid orientation of a single Corridor (2 masks) or Elbow (4 masks):
 * if placing an orientation's ON edges immediately closes a cycle that misses required LOOP vertices
 * (or fails to satisfy another Corridor/Elbow clue on close), eliminate that orientation and emit
 * any edges agreed on by all surviving orientations.
 */
export function findCeNoSmallLoop(P, st) {
  if (!P.hasCorridorElbow) return [];
  const { N, ed, nb, faceEdges, corridorelbow } = P;
  const e = st.e;
  const cell = st.cell;
  const out = [];

  // Count required LOOP vertices once
  let reqLoop = 0;
  for (let i = 0; i < N; i++) if (cell[i] === LOOP) reqLoop++;
  if (reqLoop <= 4) return [];

  if (ceVisBuf.length < N) ceVisBuf = new Uint8Array(N);
  const visBuf = ceVisBuf;

  for (let k = 0; k < corridorelbow.length; k++) {
    const cl = corridorelbow[k];
    const f4 = cl.f * 4;
    let onM = 0, offM = 0, unkCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = faceEdges[f4 + d];
      if (x < 0 || e[x] === E_OFF) offM |= (1 << d);
      else if (e[x] === E_ON) onM |= (1 << d);
      else unkCnt++;
    }
    if (unkCnt === 0) continue;

    const masks = ceMasksFor(cl.t);
    let nBase = 0;
    for (let mi = 0; mi < masks.length; mi++) {
      const m = masks[mi];
      if ((m & onM) === onM && (m & offM) === 0) ceBaseValid4[nBase++] = m;
    }
    if (nBase <= 1) continue;

    let nSurv = 0;
    let eliminated = 0;
    let loopEliminated = 0;
    for (let mi = 0; mi < nBase; mi++) {
      const m = ceBaseValid4[mi];
      // Temporarily apply m's ON/OFF edges to e, check if any degree > 2 or premature closed cycle occurs
      for (let d = 0; d < 4; d++) {
        const x = faceEdges[f4 + d];
        if (x >= 0) {
          ceSaved4[d] = e[x];
          e[x] = ((m >> d) & 1) ? E_ON : E_OFF;
        }
      }

      let bad = false;
      let badByLoop = false;
      // Check vertex degrees on the 4 corners of cl first (O(1))
      for (let ci = 0; ci < 4; ci++) {
        const sp = CORNER_SPEC[ci];
        const v = (cl.r + sp[0]) * P.cols + (cl.c + sp[1]);
        let dOn = 0, dUnk = 0;
        const v4 = v * 4;
        for (let dd = 0; dd < 4; dd++) {
          const ex = ed[v4 + dd];
          if (ex < 0) continue;
          if (e[ex] === E_ON) dOn++;
          else if (e[ex] === E_UNKNOWN) dUnk++;
        }
        if (dOn > 2 || (cell[v] === LOOP && dOn + dUnk < 2) || (cell[v] === OFF && dOn > 0)) {
          bad = true;
          break;
        }
      }

      // Check if any corner of cl now lies on a closed cycle shorter than reqLoop
      if (!bad) {
        visBuf.fill(0);
        for (let ci = 0; ci < 4 && !bad; ci++) {
          const sp = CORNER_SPEC[ci];
          const start = (cl.r + sp[0]) * P.cols + (cl.c + sp[1]);
          if (visBuf[start]) continue;
          // Walk along ON edges from start; check if it forms a closed degree-2 cycle
          let sDeg = 0, firstNb = -1;
          const s4 = start * 4;
          for (let dd = 0; dd < 4; dd++) {
            const ex = ed[s4 + dd];
            if (ex >= 0 && e[ex] === E_ON) { sDeg++; if (firstNb < 0) firstNb = nb[s4 + dd]; }
          }
          if (sDeg !== 2) continue;
          visBuf[start] = 1;
          let cur = firstNb, prev = start, len = 1, closed = false;
          while (cur >= 0) {
            if (cur === start) { closed = true; break; }
            if (visBuf[cur]) break;
            visBuf[cur] = 1;
            len++;
            const c4 = cur * 4;
            let cDeg = 0, nxt = -1;
            for (let dd = 0; dd < 4; dd++) {
              const ex = ed[c4 + dd];
              if (ex >= 0 && e[ex] === E_ON) { cDeg++; if (nb[c4 + dd] !== prev) nxt = nb[c4 + dd]; }
            }
            if (cDeg !== 2) break;
            prev = cur;
            cur = nxt;
          }
          if (closed) {
            if (len < reqLoop) {
              bad = true;
              badByLoop = true;
            } else {
              // Full-length closed cycle: also verify all other C/E clues would be satisfied
              if (firstUnsatisfiedCorridorElbow(P, e) >= 0) { bad = true; badByLoop = true; }
              // And no extra ON edges outside the cycle
              if (!bad) {
                let totalOn = 0;
                for (let x = 0; x < P.numEdges; x++) {
                  if (P.edgeA[x] >= 0 && e[x] === E_ON) totalOn++;
                }
                if (totalOn > len) { bad = true; badByLoop = true; }
              }
            }
          }
        }
      }

      for (let d = 0; d < 4; d++) {
        const x = faceEdges[f4 + d];
        if (x >= 0) e[x] = ceSaved4[d];
      }
      if (bad) {
        eliminated++;
        if (badByLoop) loopEliminated++;
      } else {
        ceSurv4[nSurv++] = m;
      }
    }

    if (loopEliminated === 0 || nSurv === 0) continue;
    let fOn = 15, fOff = 15;
    for (let i = 0; i < nSurv; i++) { fOn &= ceSurv4[i]; fOff &= (~ceSurv4[i] & 15); }
    const sets = [];
    for (let d = 0; d < 4; d++) {
      const x = faceEdges[f4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      if (fOn & (1 << d)) pushUnique(sets, 'e', x, E_ON);
      else if (fOff & (1 << d)) pushUnique(sets, 'e', x, E_OFF);
    }
    if (sets.length) {
      out.push({ sets, info: { ceIdx: k, face: cl.f, t: cl.t, eliminated, left: nSurv } });
    }
  }
  return out;
}

// ------------------------------------------------------------ imagine.js helpers

/** Contradiction check for `imagine.js` on Corridor & Elbow clues. */
export function corridorElbowContradiction(P, st) {
  if (!P.hasCorridorElbow) return null;
  if (P.ceImpossible) return { kind: 'corridorelbow', ceIdx: 0, face: P.corridorelbow[0].f, t: P.corridorelbow[0].t };
  const e = st.e;
  const fe = P.faceEdges;
  const list = P.corridorelbow;
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const f4 = cl.f * 4;
    let onM = 0, offM = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] === E_OFF) offM |= (1 << d);
      else if (e[x] === E_ON) onM |= (1 << d);
    }
    const masks = ceMasksFor(cl.t);
    let ok = false;
    for (let mi = 0; mi < masks.length; mi++) {
      const m = masks[mi];
      if ((m & onM) === onM && (m & offM) === 0) { ok = true; break; }
    }
    if (!ok) return { kind: 'corridorelbow', ceIdx: k, face: cl.f, t: cl.t };
  }
  return null;
}

/** Fast Beginner step emitter for `imagine.js` chains. */
export function findEasyCorridorElbowStep(P, st, tryEmit) {
  const locals = findCeLocal(P, st);
  for (let i = 0; i < locals.length; i++) {
    const hit = tryEmit('ceLocal', locals[i].sets, locals[i].info);
    if (hit) return hit;
  }
  const borders = findCeBorder(P, st);
  for (let i = 0; i < borders.length; i++) {
    const hit = tryEmit('ceBorder', borders[i].sets, borders[i].info);
    if (hit) return hit;
  }
  return null;
}

/** Medium step emitter for `imagine.js` chains. */
export function findMediumCorridorElbowStep(P, st, tryEmit) {
  const cc = findCeCorridorCorner(P, st);
  for (let i = 0; i < cc.length; i++) {
    const hit = tryEmit('ceCorridorCorner', cc[i].sets, cc[i].info);
    if (hit) return hit;
  }
  const ec = findCeElbowCorner(P, st);
  for (let i = 0; i < ec.length; i++) {
    const hit = tryEmit('ceElbowCorner', ec[i].sets, ec[i].info);
    if (hit) return hit;
  }
  const esc = findCeElbowSideCap(P, st);
  for (let i = 0; i < esc.length; i++) {
    const hit = tryEmit('ceElbowSideCap', esc[i].sets, esc[i].info);
    if (hit) return hit;
  }
  return null;
}

// ------------------------------------------------------------ Rule registry & explainers

export const CORRIDOR_ELBOW_RULES = [
  {
    id: 'ceLocal',
    tier: 'Beginner',
    weight: 4,
    find: findCeLocal,
    label: 'on a Corridor, one known side locks all four sides; on an Elbow, any known side forces its opposite side to the opposite state',
  },
  {
    id: 'ceBorder',
    tier: 'Beginner',
    weight: 5,
    find: findCeBorder,
    label: 'a border Corridor forces its flanking border edges ON; a border Elbow on visited border dots must draw its border edge and cross out its inward opposite edge',
  },
  {
    id: 'ceShade',
    tier: 'Medium',
    weight: 8,
    find: findCeShade,
    label: 'direct Inside/Outside shading across a Corridor (opposite neighbors match, perpendicular differ) or Elbow (opposite neighbors differ)',
  },
  {
    id: 'ceCorridorCorner',
    tier: 'Medium',
    weight: 9,
    find: findCeCorridorCorner,
    label: 'a Corridor contributes 1 edge to each corner dot, so the 2 outer edges at each corner must be 1 line and 1 cross',
  },
  {
    id: 'ceElbowCorner',
    tier: 'Medium',
    weight: 11,
    noDoc: 'subsumed on full-board by forcedExits + ceLocal; kept for custom/free-loop boards and imagineChain',
    find: findCeElbowCorner,
    label: 'outer edges at a visited corner dot of an Elbow lock whether the Elbow turns at that corner or the opposite corner',
  },
  {
    id: 'ceElbowSideCap',
    tier: 'Medium',
    weight: 12,
    find: findCeElbowSideCap,
    label: 'an Elbow side whose two corners both have an outer segment entering them cannot be drawn (it would block both adjacent sides)',
  },
  {
    id: 'ceDiagChain',
    tier: 'Hard',
    weight: 17,
    find: findCeDiagChain,
    label: 'a 1-of-2 corner pair entering an Elbow diagonally eliminates its turning corner there and carries 1-of-2 parity to its opposite corner',
  },
  {
    id: 'ceNoSmallLoop',
    tier: 'Hard',
    weight: 20,
    noDoc: 'rare premature-loop fallback when noEarlyClose cannot see 2-edge orientation closure; kept for custom boards',
    find: findCeNoSmallLoop,
    label: 'eliminates Corridor or Elbow orientations that would immediately close a premature small loop',
  },
];

function describeCorridorElbowChainStep(P, { rule, info }, { cellName, faceName }) {
  if (!info || info.face === undefined) return null;
  const sq = faceName(P, info.face);
  const lbl = ceLabel(info.t);
  switch (rule) {
    case 'ceLocal':
      return info.t === 'C'
        ? `the Corridor at ${sq} locks its remaining sides`
        : `the Elbow at ${sq} forces its opposite side`;
    case 'ceBorder':
      return info.t === 'C'
        ? `the border Corridor at ${sq} forces its outer border edge`
        : `the border Elbow at ${sq} must use its border edge`;
    case 'ceShade':
      return `the ${lbl} at ${sq} propagates Inside/Outside shading to its neighbor squares`;
    case 'ceCorridorCorner':
      return `the Corridor at ${sq} forces the outer pair at ${cellName(P, info.vert)}`;
    case 'ceElbowCorner':
      return `the Elbow at ${sq} reacts to its outer edges at ${cellName(P, info.vert)}`;
    case 'ceElbowSideCap':
      return `the Elbow at ${sq} crosses out its capped side between ${cellName(P, info.vA)} and ${cellName(P, info.vB)}`;
    case 'ceDiagChain':
      return `diagonal 1-of-2 parity through Elbow ${sq} forces its edges`;
    case 'ceNoSmallLoop':
      return `the ${lbl} at ${sq} avoids closing a small loop early`;
    default:
      return null;
  }
}

function explainCorridorElbowStep(P, { rule, info }, { cellName, edgeName, faceName, roles, nudgeRoles }) {
  if (!info || info.face === undefined) return null;
  const sq = faceName(P, info.face);
  const lbl = ceLabel(info.t);
  const clueFaces = [info.face];

  switch (rule) {
    case 'ceLocal': {
      const why = info.t === 'C'
        ? 'touches 2 opposite edges — once one side is decided, its opposite side matches and the two perpendicular sides differ'
        : 'touches 2 adjacent edges — so opposite sides always differ (one line, one cross)';
      return {
        nudge: `Look at the ${lbl} in ${sq}.`,
        text: `The ${lbl} in ${sq} ${why}.`,
        faces: { in: [], out: [], clue: clueFaces, focus: [], anchored: true },
      };
    }
    case 'ceBorder': {
      if (roles && info.focusVerts) for (const v of info.focusVerts) roles.focus.push(v);
      if (nudgeRoles && info.focusVerts) for (const v of info.focusVerts) nudgeRoles.focus.push(v);
      if (info.t === 'C') {
        return {
          nudge: `Look at the border dots touching the Corridor in ${sq}.`,
          text: `The Corridor in ${sq} supplies exactly 1 edge to each corner dot, so every border dot touching it needs its lone outer border edge to keep the loop going.`,
          faces: { in: [], out: [], clue: clueFaces, focus: [], anchored: true },
        };
      }
      const why = info.isCorner
        ? 'sits in a board corner where both border edges are required, locking its 2 adjacent sides and crossing out both inward sides'
        : 'touches two visited border dots — leaving the border edge off would strand one of them with at most 1 edge, so the border edge must be drawn and its opposite inward edge crossed out';
      return {
        nudge: `Look at the ${info.isCorner ? 'corner' : 'border'} Elbow in ${sq}.`,
        text: `The Elbow in ${sq} ${why}.`,
        faces: { in: [], out: [], clue: clueFaces, focus: [], anchored: true },
      };
    }
    case 'ceShade': {
      const why = info.t === 'C'
        ? (info.fromBorder
          ? 'sits on the board border (Outside) — across a Corridor, opposite neighbors share shading (Outside) and perpendicular neighbors flip (Inside)'
          : 'makes opposite neighbors share Inside/Outside shading and perpendicular neighbors differ')
        : (info.fromBorder
          ? 'sits on the board border (Outside) — across an Elbow, opposite neighbors flip shading, so its inward neighbor is Inside'
          : 'makes opposite neighbors lie on opposite sides of the loop');
      return {
        nudge: `Use Inside/Outside shading across the ${lbl} in ${sq}.`,
        text: `The ${lbl} in ${sq} ${why}.`,
        faces: { in: info.knownIn || [], out: info.knownOut || [], clue: clueFaces, focus: [], anchored: true },
      };
    }
    case 'ceCorridorCorner': {
      const vLoc = cellName(P, info.vert);
      if (roles) roles.focus.push(info.vert);
      if (nudgeRoles) nudgeRoles.focus.push(info.vert);
      const stateWord = info.knownVal === E_ON ? 'already drawn' : 'crossed out';
      const oppWord = info.knownVal === E_ON ? 'must be crossed out' : 'must be drawn';
      return {
        nudge: `Check the two outer edges meeting dot ${vLoc} beside the Corridor in ${sq}.`,
        text: `The Corridor in ${sq} supplies exactly 1 edge to dot ${vLoc}, so its 2 outer edges must be 1 line and 1 cross — since ${edgeName(P, info.knownEdge)} is ${stateWord}, the other outer edge ${oppWord}.`,
        faces: { in: [], out: [], clue: clueFaces, focus: [], anchored: true },
      };
    }
    case 'ceElbowCorner': {
      const vLoc = cellName(P, info.vert);
      if (roles) roles.focus.push(info.vert);
      if (nudgeRoles) nudgeRoles.focus.push(info.vert);
      const why = info.mode === 'bothOuterOff'
        ? `both outer edges at visited dot ${vLoc} are crossed out, so the Elbow must supply both edges at ${vLoc}`
        : info.mode === 'bothOuterOn'
          ? `both outer edges at dot ${vLoc} are already drawn, so the Elbow cannot touch ${vLoc} and must turn at the opposite corner`
          : info.mode === 'offDot'
            ? `dot ${vLoc} is not on the loop, so the Elbow must turn at the opposite corner`
            : `the outer edges at visited dot ${vLoc} restrict how many edges the Elbow can contribute there`;
      return {
        nudge: `Check the corner dot ${vLoc} of the Elbow in ${sq}.`,
        text: `For the Elbow in ${sq}, ${why}.`,
        faces: { in: [], out: [], clue: clueFaces, focus: [], anchored: true },
      };
    }
    case 'ceElbowSideCap': {
      const aLoc = cellName(P, info.vA);
      const bLoc = cellName(P, info.vB);
      const eStr = edgeName(P, info.sideEdge);
      if (roles) roles.focus.push(info.vA, info.vB);
      return {
        nudge: `Look at the Elbow in ${sq}.`,
        text: `Both ${aLoc} and ${bLoc} already have an outer segment entering them — drawing ${eStr} would cap both corners and block both adjacent sides of Elbow ${sq}, so cross out ${eStr} and draw its opposite side.`,
        faces: { in: [], out: [], clue: clueFaces, focus: [], anchored: true },
      };
    }
    case 'ceDiagChain': {
      const allFaces = info.chainFaces || clueFaces;
      if (roles) {
        for (const v of info.chainVerts || []) roles.focus.push(v);
        if (info.exitVert >= 0) roles.focus.push(info.exitVert);
      }
      if (nudgeRoles) {
        for (const v of info.chainVerts || []) nudgeRoles.focus.push(v);
      }
      const startText = info.srcKind === 'C'
        ? `The Corridor in ${faceName(P, info.srcFace)} supplies 1 edge to dot ${cellName(P, info.chainVerts[0])}`
        : `The outer edges at dot ${cellName(P, info.chainVerts[0])} leave exactly 1 edge for Elbow ${sq}`;
      return {
        nudge: `Follow diagonal 1-of-2 corner parity into the Elbow in ${sq}.`,
        text: `${startText}, so Elbow ${sq} must also contribute exactly 1 edge there — ruling out turns at that corner and carrying 1-of-2 parity diagonally to dot ${cellName(P, info.exitVert)}.`,
        faces: { in: [], out: [], clue: allFaces, focus: [], anchored: true },
      };
    }
    case 'ceNoSmallLoop': {
      return {
        nudge: `Check whether any layout of the ${lbl} in ${sq} closes a small loop early.`,
        text: `Placing the ${lbl} in ${sq} in ${info.eliminated === 1 ? 'one orientation' : `${info.eliminated} orientations`} would immediately close a premature small loop, leaving only ${info.left === 1 ? 'one valid orientation' : `${info.left} valid orientations`}.`,
        faces: { in: [], out: [], clue: clueFaces, focus: [], anchored: true },
      };
    }
    default:
      return null;
  }
}

export const corridorElbowRules = {
  docSection: {
    id: 'variant-corridorelbow',
    title: 'Corridor & Elbow',
    icon: '⫽',
    summaryMd: 'Draw a single closed loop visiting every dot. Every clued square touches **exactly 2 loop edges**: a **Corridor** (teal parallel bars) touches **2 opposite edges** (top & bottom, or left & right); an **Elbow** (amber chevron) touches **2 adjacent edges** (forming a corner of the square). Blank squares may touch any number of loop edges.',
    summaryHtml: 'Draw a single closed loop visiting every dot. Every clued square touches <b>exactly 2 loop edges</b>: a <b>Corridor</b> (teal parallel bars) touches <b>2 opposite edges</b> (top &amp; bottom, or left &amp; right); an <b>Elbow</b> (amber chevron) touches <b>2 adjacent edges</b> (forming a corner of the square). Blank squares may touch any number of loop edges.',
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
  rules: CORRIDOR_ELBOW_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedCorridorElbowOnClose,
  explain: explainCorridorElbowStep,
  describeChainStep: describeCorridorElbowChainStep,
  describeParityLink(P, reason, dst, col, { faceName }) {
    if (reason.kind === 'ceCorridorSame') {
      return `opposite sides of Corridor ${faceName(P, reason.face)} share shading, making ${dst} ${col}`;
    }
    if (reason.kind === 'ceCorridorOpp') {
      return `perpendicular neighbors of Corridor ${faceName(P, reason.face)} differ in shading, making ${dst} ${col}`;
    }
    if (reason.kind === 'ceElbowOpp') {
      return `opposite neighbors of Elbow ${faceName(P, reason.face)} differ in shading, making ${dst} ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells, edgeStr, info) {
    const cf = info && info.slitherFaces;
    if (!P.hasCorridorElbow || !cf || !cf.some((f) => P.ceAt[f] >= 0)) return null;
    return {
      heading: 'Corridor & Elbow shading',
      nudge: `Look at ${edgeStr} and the highlighted Corridor & Elbow badges — across a Corridor opposite neighbors match and perpendicular neighbors flip; across an Elbow opposite neighbors flip.`,
    };
  },
  describeCloseTarget(P, info, { faceName }) {
    const cl = info.ceIdx !== undefined && info.ceIdx >= 0 && P.corridorelbow ? P.corridorelbow[info.ceIdx] : null;
    if (!cl) return null;
    return { label: `the ${ceLabel(cl.t)} in ${faceName(P, cl.f)}`, faces: { clue: [cl.f] } };
  },
  describeBroke(P, broke, { faceName }) {
    if (broke.kind !== 'corridorelbow') return null;
    const cl = P.corridorelbow && P.corridorelbow[broke.ceIdx];
    const f = cl ? cl.f : broke.face;
    const t = cl ? cl.t : broke.t;
    const desc = t === 'C' ? '2 opposite loop edges' : '2 adjacent loop edges';
    return {
      text: `the ${ceLabel(t)} in ${faceName(P, f)} can no longer take ${desc}`,
      cells: [],
      area: [f],
    };
  },
};
