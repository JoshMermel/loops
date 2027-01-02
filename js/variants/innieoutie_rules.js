// Innie & Outie human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT, LOOP } from '../constants.js';
import { canonFaceOf, getDualEdges, createParityDSU } from '../dual.js';
import { linkKnownDualEdges, getAutoFaceView } from '../dual_solver.js';
import { faceSidesFromLoop } from './innieoutie.js';

// ------------------------------------------------------------ Exact solver propagation & parity

const ioDsu = createParityDSU();
let ioUnk = new Int32Array(0);
const ioUnkNodes = new Int32Array(4);
const ioUnkRoots = new Int32Array(4);
const ioUnkPars = new Uint8Array(4);

/** Return first Innie & Outie clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedInnieOutieOnClose(P, st, closingEdge) {
  if (!P.hasInnieOutie) return -1;
  if (P.innieoutieImpossible) return 0;
  const e = st.e;
  const list = P.innieoutie;
  const ed = P.ed;
  // Fast check: every clue must be visited with a 90° turn (1 V edge and 1 H edge ON)
  for (let k = 0; k < list.length; k++) {
    const c4 = list[k].cell * 4;
    const isOn = (x) => x >= 0 && (x === closingEdge || e[x] === E_ON);
    const vOn = (isOn(ed[c4]) ? 1 : 0) + (isOn(ed[c4 + 2]) ? 1 : 0);
    const hOn = (isOn(ed[c4 + 1]) ? 1 : 0) + (isOn(ed[c4 + 3]) ? 1 : 0);
    if (vOn !== 1 || hOn !== 1) return k;
  }
  // Exact ray-parity Inside/Outside check with closingEdge ON and all other unknowns OFF
  const sides = faceSidesFromLoop(P, e, closingEdge);
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    let inCnt = 0;
    for (let q = 0; q < 4; q++) {
      const fi = cl.quads[q];
      if (fi >= 0 && sides[fi] === 1) inCnt++;
    }
    const want = cl.t === 'I' ? 3 : 1;
    if (inCnt !== want) return k;
  }
  return -1;
}

/**
 * Local O(1) 90°-turn propagation for Innie & Outie clue `k`:
 * exactly 1 of {N, S} is ON and exactly 1 of {E, W} is ON.
 */
export function propagateInnieOutieClue(P, st, k, setEdge) {
  const cl = P.innieoutie[k];
  const c4 = cl.cell * 4;
  const e = st.e;
  const ed = P.ed;

  for (let axis = 0; axis < 2; axis++) {
    const x1 = ed[c4 + axis];
    const x2 = ed[c4 + axis + 2];
    const v1 = x1 >= 0 ? e[x1] : E_OFF;
    const v2 = x2 >= 0 ? e[x2] : E_OFF;
    if (v1 === E_ON && v2 === E_ON) return false;
    if (v1 === E_OFF && v2 === E_OFF) return false;
    if (v1 === E_ON && v2 === E_UNKNOWN) { if (!setEdge(x2, E_OFF)) return false; }
    else if (v2 === E_ON && v1 === E_UNKNOWN) { if (!setEdge(x1, E_OFF)) return false; }
    else if (v1 === E_OFF && v2 === E_UNKNOWN) { if (!setEdge(x2, E_ON)) return false; }
    else if (v2 === E_OFF && v1 === E_UNKNOWN) { if (!setEdge(x1, E_ON)) return false; }
  }
  return true;
}

/**
 * Dual-face parity propagation for Innie & Outie inside exact `solve()` / `propagate()`.
 * Links known edges and explicit `st.face` colors in the dual parity DSU, enforces the 3-In/1-Out
 * (Innie) and 1-In/3-Out (Outie) quadrant counts — including anchoring same-parity quadrant pairs
 * on floating clues — and flushes every forced edge.
 */
export function propagateInnieOutieParity(P, st, setEdge) {
  if (!P.hasInnieOutie) return true;
  if (P.innieoutieImpossible) return false;
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  ioDsu.reset(F + 1);

  if (st.face) {
    for (let f = 0; f < F; f++) {
      const fv = st.face[f];
      if (fv === FACE_IN || fv === FACE_OUT) {
        if (!ioDsu.link(EXT, canonFaceOf(P, f), fv === FACE_IN ? 1 : 0)) return false;
      }
    }
  }

  if (ioUnk.length < n) ioUnk = new Int32Array(n);
  const e = st.e;
  const nUnk = linkKnownDualEdges(P, e, ioDsu, ioUnk);
  if (nUnk < 0) return false;

  const list = P.innieoutie;
  const diff = ioDsu.diff;

  let linked = true;
  while (linked) {
    linked = false;
    const extRoot = ioDsu.find(EXT);
    const extPar = diff[EXT];

    for (let k = 0; k < list.length; k++) {
      const cl = list[k];
      const qs = cl.quads;
      const majPar = cl.t === 'I' ? 1 : 0; // Innie: 3 In (maj=1), 1 Out (min=0); Outie: 3 Out (maj=0), 1 In (min=1)
      const minPar = 1 - majPar;

      let majCnt = 0, minCnt = 0, unkLen = 0;

      for (let q = 0; q < 4; q++) {
        const node = qs[q] < 0 ? EXT : qs[q];
        const r = ioDsu.find(node);
        if (r === extRoot) {
          const side = diff[node] ^ extPar;
          if (side === majPar) majCnt++;
          else minCnt++;
        } else {
          ioUnkNodes[unkLen] = node;
          ioUnkRoots[unkLen] = r;
          ioUnkPars[unkLen] = diff[node];
          unkLen++;
        }
      }

      if (minCnt > 1 || majCnt > 3) return false;

      // Any two quadrants in the same floating parity component with the SAME parity cannot both be minority
      // (only 1 minority quadrant exists!), so both must be majority!
      if (unkLen >= 2) {
        let anchoredPair = false;
        for (let a = 0; a < unkLen && !anchoredPair; a++) {
          for (let b = a + 1; b < unkLen; b++) {
            if (ioUnkRoots[a] === ioUnkRoots[b] && ioUnkPars[a] === ioUnkPars[b]) {
              if (!ioDsu.link(EXT, ioUnkNodes[a], majPar)) return false;
              linked = true;
              anchoredPair = true;
              break;
            }
          }
        }
        if (anchoredPair) continue;
      }

      if (unkLen > 0) {
        if (minCnt === 1) {
          for (let u = 0; u < unkLen; u++) {
            if (!ioDsu.link(EXT, ioUnkNodes[u], majPar)) return false;
          }
          linked = true;
        } else if (majCnt === 3) {
          if (!ioDsu.link(EXT, ioUnkNodes[0], minPar)) return false;
          linked = true;
        }
      }
    }
  }

  // Flush any unknown edge whose two incident faces now share a parity component
  for (let i = 0; i < nUnk; i++) {
    const idx = ioUnk[i];
    const x = ex[idx];
    if (e[x] !== E_UNKNOWN) continue;
    const fA = fa[idx], fB = fb[idx];
    if (ioDsu.find(fA) === ioDsu.find(fB)) {
      const want = (diff[fA] ^ diff[fB]) ? E_ON : E_OFF;
      if (!setEdge(x, want)) return false;
    }
  }
  return true;
}

/**
 * Direct Innie & Outie contradiction detector for `imagine.js` / `rating.js`.
 * Checks both local 90°-turn violations and dual-face parity count violations.
 * Returns `{ kind: 'innieoutie', ioIdx, cell, t }` or `null`.
 */
export function innieOutieContradiction(P, st) {
  if (!P.hasInnieOutie) return null;
  const list = P.innieoutie;
  const e = st.e;
  const ed = P.ed;

  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const c4 = cl.cell * 4;
    for (let axis = 0; axis < 2; axis++) {
      const x1 = ed[c4 + axis], x2 = ed[c4 + axis + 2];
      const v1 = x1 >= 0 ? e[x1] : E_OFF;
      const v2 = x2 >= 0 ? e[x2] : E_OFF;
      if ((v1 === E_ON && v2 === E_ON) || (v1 === E_OFF && v2 === E_OFF)) {
        return { kind: 'innieoutie', iioIdx: k, cell: cl.cell, t: cl.t };
      }
    }
  }

  // Dual-face quadrant count contradiction against anchored parity (edges + st.face)
  const { F, EXT } = getDualEdges(P);
  ioDsu.reset(F + 1);
  if (st.face) {
    for (let f = 0; f < F; f++) {
      const fv = st.face[f];
      if (fv === FACE_IN || fv === FACE_OUT) {
        if (!ioDsu.link(EXT, canonFaceOf(P, f), fv === FACE_IN ? 1 : 0)) {
          return null; // pure face/edge parity conflict is handled by faceConflict
        }
      }
    }
  }
  if (linkKnownDualEdges(P, e, ioDsu, null) < 0) return null;
  const extRoot = ioDsu.find(EXT);
  const extPar = ioDsu.diff[EXT];
  for (let k = 0; k < list.length; k++) {
    const cl = list[k];
    const majPar = cl.t === 'I' ? 1 : 0;
    let majCnt = 0, minCnt = 0;
    for (let q = 0; q < 4; q++) {
      const node = cl.quads[q] < 0 ? EXT : cl.quads[q];
      if (ioDsu.find(node) === extRoot) {
        if ((ioDsu.diff[node] ^ extPar) === majPar) majCnt++;
        else minCnt++;
      }
    }
    if (minCnt > 1 || majCnt > 3) {
      return { kind: 'innieoutie', iioIdx: k, cell: cl.cell, t: cl.t };
    }
  }
  return null;
}

function iioLabel(t) {
  return t === 'I' ? 'Cove' : 'Cape';
}

function sideWord(fv) {
  return fv === FACE_IN ? 'Inside' : 'Outside';
}

function faceValOf(face, fi) {
  if (fi < 0) return FACE_OUT;
  return face ? face[fi] : 0;
}

function getIioFaceView(P, st, opts) {
  if (!st.face || P.rows < 2 || P.cols < 2) return st.face || null;
  const afv = getAutoFaceView(P, st, opts);
  return (afv && !afv.conflict && afv.face) ? afv.face : st.face;
}

/**
 * True if a 1x1 closed loop strictly around dual face `f` is impossible on `P`/`st`
 * (either another required LOOP vertex exists outside `f`'s 4 corners, or another face is already Inside).
 */
function cannotBeUnitLoopAround(P, st, f, face) {
  const fc = P.cols - 1;
  const r = (f / fc) | 0, c = f % fc;
  const cols = P.cols;
  const c0 = r * cols + c;
  const c1 = c0 + 1;
  const c2 = c0 + cols;
  const c3 = c2 + 1;
  for (let i = 0; i < P.N; i++) {
    if (i === c0 || i === c1 || i === c2 || i === c3) continue;
    if (st.cell[i] === LOOP) return true;
  }
  if (face) {
    const F = (P.rows - 1) * fc;
    for (let g = 0; g < F; g++) {
      if (g !== f && face[g] === FACE_IN) return true;
    }
  }
  return false;
}

// Quadrant geometry metadata for `findIioMinorityEscape` (0=NW, 1=NE, 2=SE, 3=SW):
// face coord is (r + dr, c + dc); outer neighbor offsets are o1 (vert) and o2 (horiz).
const Q_META = [
  { dr: -1, dc: -1, o1: [-1, 0], o2: [0, -1] },
  { dr: -1, dc: 0, o1: [-1, 0], o2: [0, 1] },
  { dr: 0, dc: 0, o1: [1, 0], o2: [0, 1] },
  { dr: 0, dc: -1, o1: [1, 0], o2: [0, -1] },
];

function quadsHas(qs, fi) {
  return qs[0] === fi || qs[1] === fi || qs[2] === fi || qs[3] === fi;
}

/** Push a unique face or edge set into `sets`. */
function pushUnique(sets, kind, idx, val) {
  for (let i = 0; i < sets.length; i++) {
    if (sets[i][0] === kind && sets[i][1] === idx) return;
  }
  sets.push([kind, idx, val]);
}

// ------------------------------------------------------------ Beginner rules

/**
 * Beginner (weight 3): Outie on a board/void corner (both edges ON + interior square Inside)
 * or non-corner board border (perpendicular inward edge ON, since its 2 interior squares are 1 In / 1 Out).
 */
export function findIioBorderOutie(P, st) {
  if (!P.hasInnieOutie) return [];
  const e = st.e;
  const ed = P.ed;
  const face = st.face || null;
  const out = [];

  for (let k = 0; k < P.innieoutie.length; k++) {
    const cl = P.innieoutie[k];
    if (cl.t !== 'O' || cl.extCnt < 2) continue;
    const c4 = cl.cell * 4;
    const sets = [];
    let mode = null;
    let inFace = -1;

    if (cl.extCnt === 3) {
      mode = 'corner';
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN) pushUnique(sets, 'e', x, E_ON);
      }
      for (let q = 0; q < 4; q++) {
        if (cl.quads[q] >= 0) {
          inFace = cl.quads[q];
          if (st.face && face && face[inFace] === 0) pushUnique(sets, 'f', inFace, FACE_IN);
        }
      }
    } else if (cl.extCnt === 2) {
      // Find the axis that has one missing/exterior edge and one in-grid edge
      for (let axis = 0; axis < 2; axis++) {
        const x1 = ed[c4 + axis], x2 = ed[c4 + axis + 2];
        if (x1 < 0 && x2 >= 0 && e[x2] === E_UNKNOWN) {
          mode = 'border';
          pushUnique(sets, 'e', x2, E_ON);
        } else if (x2 < 0 && x1 >= 0 && e[x1] === E_UNKNOWN) {
          mode = 'border';
          pushUnique(sets, 'e', x1, E_ON);
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { iioIdx: k, cell: cl.cell, t: cl.t, mode, inFace } });
    }
  }
  return out;
}

/**
 * Beginner (weight 4): Every Innie & Outie badge makes a 90° turn —
 * one drawn or blocked edge on an axis forces the opposite edge on that same axis.
 */
export function findIioTurnAxis(P, st) {
  if (!P.hasInnieOutie) return [];
  const e = st.e;
  const ed = P.ed;
  const out = [];

  for (let k = 0; k < P.innieoutie.length; k++) {
    const cl = P.innieoutie[k];
    const c4 = cl.cell * 4;
    const sets = [];
    let hasOn = false, hasOff = false;
    for (let axis = 0; axis < 2; axis++) {
      const x1 = ed[c4 + axis], x2 = ed[c4 + axis + 2];
      // Skip border-inward edge handled by iioBorderOutie when Outie sits on border
      if (cl.t === 'O' && cl.extCnt >= 2 && (x1 < 0 || x2 < 0)) continue;
      const v1 = x1 >= 0 ? e[x1] : E_OFF;
      const v2 = x2 >= 0 ? e[x2] : E_OFF;
      if (v1 === E_ON && x2 >= 0 && v2 === E_UNKNOWN) { pushUnique(sets, 'e', x2, E_OFF); hasOff = true; }
      else if (v2 === E_ON && x1 >= 0 && v1 === E_UNKNOWN) { pushUnique(sets, 'e', x1, E_OFF); hasOff = true; }
      else if (v1 === E_OFF && x2 >= 0 && v2 === E_UNKNOWN) { pushUnique(sets, 'e', x2, E_ON); hasOn = true; }
      else if (v2 === E_OFF && x1 >= 0 && v1 === E_UNKNOWN) { pushUnique(sets, 'e', x1, E_ON); hasOn = true; }
    }
    if (sets.length) {
      out.push({ sets, info: { iioIdx: k, cell: cl.cell, t: cl.t, hasOn, hasOff } });
    }
  }
  return out;
}

/**
 * Beginner (weight 5): Single-badge quadrant completion from known shading.
 * Once the 1 minority quadrant is known, the remaining quadrants are majority;
 * once 3 majority quadrants are known, the 4th is minority.
 */
export function findIioQuadComplete(P, st, opts = null) {
  if (!P.hasInnieOutie || !st.face) return [];
  const face = getIioFaceView(P, st, opts);
  const e = st.e;
  const ed = P.ed;
  const out = [];

  for (let k = 0; k < P.innieoutie.length; k++) {
    const cl = P.innieoutie[k];
    const maj = cl.t === 'I' ? FACE_IN : FACE_OUT;
    const min = cl.t === 'I' ? FACE_OUT : FACE_IN;
    let majCnt = 0, minCnt = 0;
    const unks = [];
    const knownMaj = [];
    const knownMin = [];
    for (let q = 0; q < 4; q++) {
      const fi = cl.quads[q];
      const v = faceValOf(face, fi);
      if (v === maj) { majCnt++; if (fi >= 0) knownMaj.push(fi); }
      else if (v === min) { minCnt++; if (fi >= 0) knownMin.push(fi); }
      else if (fi >= 0) unks.push(fi);
    }
    if (!unks.length) continue;
    let mode = null, want = 0;
    if (minCnt === 1) { mode = 'fillMaj'; want = maj; }
    else if (majCnt === 3 && unks.length === 1) { mode = 'fillMin'; want = min; }
    if (!mode) continue;

    const sets = [];
    for (let i = 0; i < unks.length; i++) pushUnique(sets, 'f', unks[i], want);
    // All 4 quadrants around this badge are now determined -> also emit any unknown edges directly touching it
    const c4 = cl.cell * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const qA = cl.quads[d];
      const qB = cl.quads[(d + 1) & 3];
      const vA = faceValOf(face, qA) || want;
      const vB = faceValOf(face, qB) || want;
      pushUnique(sets, 'e', x, vA === vB ? E_OFF : E_ON);
    }
    out.push({
      sets,
      info: { iioIdx: k, cell: cl.cell, t: cl.t, mode, want, knownMaj, knownMin },
    });
  }
  return out;
}

/**
 * Beginner (weight 6): Adjacent Innie & Outie.
 * Their 2 shared squares cannot both be Inside (Outie allows <=1) or both Outside (Innie allows <=1),
 * so the shared edge is always drawn, the Outie's 2 outer squares are Outside, and the Innie's 2 outer squares are Inside.
 */
export function findIioAdjOpposite(P, st) {
  if (!P.hasInnieOutie) return [];
  const e = st.e;
  const ed = P.ed;
  const nb = P.nb;
  const atCell = P.innieoutieAtCell;
  const face = st.face || null;
  const out = [];

  for (let k = 0; k < P.innieoutie.length; k++) {
    const a = P.innieoutie[k];
    for (let d = 1; d <= 2; d++) { // E and S only so each unordered pair is visited once
      const x = ed[a.cell * 4 + d];
      if (x < 0) continue;
      const j = nb[a.cell * 4 + d];
      const k2 = j >= 0 ? atCell[j] : -1;
      if (k2 < 0) continue;
      const b = P.innieoutie[k2];
      if (a.t === b.t) continue;
      const innie = a.t === 'I' ? a : b;
      const outie = a.t === 'O' ? a : b;
      const sets = [];
      if (e[x] === E_UNKNOWN) pushUnique(sets, 'e', x, E_ON);
      if (st.face && face) {
        const iq = innie.quads, oq = outie.quads;
        for (let q = 0; q < 4; q++) {
          const fi = iq[q];
          if (fi >= 0 && !quadsHas(oq, fi) && face[fi] === 0) pushUnique(sets, 'f', fi, FACE_IN);
          const fo = oq[q];
          if (fo >= 0 && !quadsHas(iq, fo) && face[fo] === 0) pushUnique(sets, 'f', fo, FACE_OUT);
        }
      }
      if (sets.length) {
        out.push({
          sets,
          info: {
            iioIdx: k,
            cell: innie.cell,
            otherCell: outie.cell,
            t: 'I',
            edge: x,
          },
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Medium rules

/**
 * Medium (weight 9): Diagonal same-type pair.
 *   - Two diagonal Innies sharing face `f`: `f` cannot be Outside (would form a trapped 1x1 Outside hole) -> shade Inside.
 *   - Two diagonal Outies sharing face `f`: `f` cannot be Inside when a 1x1 loop around `f` is impossible -> shade Outside.
 */
export function findIioDiagSame(P, st, opts = null) {
  if (!P.hasInnieOutie || !st.face) return [];
  const face = getIioFaceView(P, st, opts);
  const { rows, cols, innieoutieAtCell: atCell } = P;
  const out = [];

  for (let k = 0; k < P.innieoutie.length; k++) {
    const a = P.innieoutie[k];
    for (const dc of [1, -1]) {
      const nr = a.r + 1, nc = a.c + dc;
      if (nr >= rows || nc < 0 || nc >= cols) continue;
      const k2 = atCell[nr * cols + nc];
      if (k2 < 0) continue;
      const b = P.innieoutie[k2];
      if (a.t !== b.t) continue;
      const fr = a.r, fc = dc === 1 ? a.c : a.c - 1;
      const rawF = fr * (cols - 1) + fc;
      if (P.hasVoids && P.faceExterior[rawF]) continue;
      const sh = canonFaceOf(P, rawF);
      if (face[sh] !== 0) continue;
      if (a.t === 'O' && !cannotBeUnitLoopAround(P, st, sh, face)) continue;
      const want = a.t === 'I' ? FACE_IN : FACE_OUT;
      out.push({
        sets: [['f', sh, want]],
        info: { iioIdx: k, cell: a.cell, otherCell: b.cell, t: a.t, face: sh, want },
      });
    }
  }
  return out;
}

/**
 * Medium (weight 10): Crossed-out edge at an Innie or Outie forces both flanking squares
 * to the badge's majority color (they share the same side, and the badge has only 1 minority square).
 */
export function findIioEdgeMajority(P, st, opts = null) {
  if (!P.hasInnieOutie || !st.face) return [];
  const face = getIioFaceView(P, st, opts);
  const e = st.e;
  const ed = P.ed;
  const out = [];

  for (let k = 0; k < P.innieoutie.length; k++) {
    const cl = P.innieoutie[k];
    const c4 = cl.cell * 4;
    const maj = cl.t === 'I' ? FACE_IN : FACE_OUT;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_OFF) continue;
      // Edge d separates quads[d] and quads[(d + 1) & 3]
      const qA = cl.quads[d];
      const qB = cl.quads[(d + 1) & 3];
      const sets = [];
      if (qA >= 0 && face[qA] === 0) pushUnique(sets, 'f', qA, maj);
      if (qB >= 0 && face[qB] === 0) pushUnique(sets, 'f', qB, maj);
      if (sets.length) {
        out.push({
          sets,
          info: { iioIdx: k, cell: cl.cell, t: cl.t, edge: x, qA, qB, want: maj },
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Hard rules

/**
 * Hard (weight 15): Adjacent same-type transfer.
 * If two adjacent Outies (or two adjacent Innies) share 2 squares and badge A's 2 non-shared
 * squares are already both majority, A's single minority square must lie in the 2 shared squares —
 * forcing the shared edge ON and badge B's 2 non-shared squares to also be majority.
 */
export function findIioAdjTransfer(P, st, opts = null) {
  if (!P.hasInnieOutie || !st.face) return [];
  const face = getIioFaceView(P, st, opts);
  const e = st.e;
  const ed = P.ed;
  const nb = P.nb;
  const atCell = P.innieoutieAtCell;
  const out = [];

  for (let k = 0; k < P.innieoutie.length; k++) {
    const a = P.innieoutie[k];
    const maj = a.t === 'I' ? FACE_IN : FACE_OUT;
    for (let d = 0; d < 4; d++) {
      const x = ed[a.cell * 4 + d];
      if (x < 0) continue;
      const j = nb[a.cell * 4 + d];
      const k2 = j >= 0 ? atCell[j] : -1;
      if (k2 < 0) continue;
      const b = P.innieoutie[k2];
      if (b.t !== a.t) continue;
      const aq = a.quads, bq = b.quads;
      let sh0 = -1, sh1 = -1, shCnt = 0;
      for (let q = 0; q < 4; q++) {
        const fq = aq[q];
        if (fq >= 0 && quadsHas(bq, fq) && fq !== sh0 && fq !== sh1) {
          if (shCnt === 0) sh0 = fq;
          else if (shCnt === 1) sh1 = fq;
          shCnt++;
        }
      }
      if (shCnt !== 2) continue;
      let aAllMaj = true;
      for (let q = 0; q < 4; q++) {
        const fq = aq[q];
        if (fq !== sh0 && fq !== sh1 && faceValOf(face, fq) !== maj) { aAllMaj = false; break; }
      }
      if (!aAllMaj) continue;
      const sets = [];
      if (e[x] === E_UNKNOWN) pushUnique(sets, 'e', x, E_ON);
      for (let q = 0; q < 4; q++) {
        const fi = bq[q];
        if (fi >= 0 && fi !== sh0 && fi !== sh1 && face[fi] === 0) pushUnique(sets, 'f', fi, maj);
      }
      if (sets.length) {
        const aOnly = [];
        for (let q = 0; q < 4; q++) {
          const fq = aq[q];
          if (fq >= 0 && fq !== sh0 && fq !== sh1) aOnly.push(fq);
        }
        out.push({
          sets,
          info: {
            iioIdx: k,
            cell: a.cell,
            otherCell: b.cell,
            t: a.t,
            edge: x,
            shared: [sh0, sh1],
            aOnly,
            want: maj,
          },
        });
      }
    }
  }
  return out;
}

/**
 * Hard (weight 17): Corner escape (no pinched 1x1 minority square).
 * If unknown quadrant `q` of an Outie (or Innie) were its single minority square, the badge would
 * seal off the 2 sides of `q` touching the badge with majority shade. If the other 2 outer sides of `q`
 * are already sealed off from the minority region (by majority shade, board edge for Outie, or drawn edges),
 * `q` would be trapped as a 1x1 island/hole — so `q` must take the badge's majority shade instead.
 */
export function findIioMinorityEscape(P, st, opts = null) {
  if (!P.hasInnieOutie || !st.face) return [];
  const face = getIioFaceView(P, st, opts);
  const e = st.e;
  const ed = P.ed;
  const fr = P.rows - 1, fc = P.cols - 1, cols = P.cols;
  const out = [];

  const isOuterBlocked = (rF, cF, dR, dC, isInnie) => {
    const nr = rF + dR, nc = cF + dC;
    // Check shared edge between face (rF, cF) and (nr, nc)
    let x = -1;
    if (dR === -1) x = ed[(rF * cols + cF) * 4 + 1];          // top edge of face (rF,cF)
    else if (dR === 1) x = ed[((rF + 1) * cols + cF) * 4 + 1]; // bottom edge
    else if (dC === -1) x = ed[(rF * cols + cF) * 4 + 2];      // left edge
    else if (dC === 1) x = ed[(rF * cols + cF + 1) * 4 + 2];   // right edge
    if (x >= 0 && e[x] === E_ON) return true;
    const outOfBounds = nr < 0 || nr >= fr || nc < 0 || nc >= fc
      || (P.hasVoids && P.faceExterior[nr * fc + nc]);
    if (outOfBounds) {
      // Off-board is Outside: blocks an Inside island (Outie), but is an ESCAPE for an Outside hole (Innie)!
      return !isInnie;
    }
    const nf = canonFaceOf(P, nr * fc + nc);
    const maj = isInnie ? FACE_IN : FACE_OUT;
    return face[nf] === maj;
  };

  for (let k = 0; k < P.innieoutie.length; k++) {
    const cl = P.innieoutie[k];
    const isInnie = cl.t === 'I';
    const maj = isInnie ? FACE_IN : FACE_OUT;
    for (let q = 0; q < 4; q++) {
      const fi = cl.quads[q];
      if (fi < 0 || face[fi] !== 0) continue;
      const m = Q_META[q];
      const rF = cl.r + m.dr, cF = cl.c + m.dc;
      if (!isOuterBlocked(rF, cF, m.o1[0], m.o1[1], isInnie)) continue;
      if (!isOuterBlocked(rF, cF, m.o2[0], m.o2[1], isInnie)) continue;
      if (!isInnie && !cannotBeUnitLoopAround(P, st, fi, face)) continue;
      out.push({
        sets: [['f', fi, maj]],
        info: { iioIdx: k, cell: cl.cell, t: cl.t, face: fi, want: maj },
      });
    }
  }
  return out;
}

// ------------------------------------------------------------ Lookahead hooks for js/imagine.js

export function findEasyInnieOutieStep(P, st, tryEmit) {
  if (!P.hasInnieOutie) return null;
  for (const [id, fn] of [
    ['iioBorderOutie', findIioBorderOutie],
    ['iioTurnAxis', findIioTurnAxis],
    ['iioQuadComplete', findIioQuadComplete],
    ['iioAdjOpposite', findIioAdjOpposite],
  ]) {
    const hits = fn(P, st);
    for (let i = 0; i < hits.length; i++) {
      const r = tryEmit(id, hits[i].sets, hits[i].info);
      if (r) return r;
    }
  }
  return null;
}

export function findMediumInnieOutieStep(P, st, tryEmit) {
  if (!P.hasInnieOutie) return null;
  for (const [id, fn] of [
    ['iioDiagSame', findIioDiagSame],
    ['iioEdgeMajority', findIioEdgeMajority],
    ['iioAdjTransfer', findIioAdjTransfer],
    ['iioMinorityEscape', findIioMinorityEscape],
  ]) {
    const hits = fn(P, st);
    for (let i = 0; i < hits.length; i++) {
      const r = tryEmit(id, hits[i].sets, hits[i].info);
      if (r) return r;
    }
  }
  return null;
}

// ------------------------------------------------------------ Rule table

export const INNIEOUTIE_RULES = [
  { id: 'iioBorderOutie', tier: 'Beginner', weight: 3, innieoutieOnly: true, label: 'a Cape on a board corner or edge forces its corner legs or inward leg ON', find: findIioBorderOutie },
  { id: 'iioTurnAxis', tier: 'Beginner', weight: 4, innieoutieOnly: true, label: 'every Cape or Cove badge turns 90°, so one drawn or blocked edge on an axis decides the opposite edge', find: findIioTurnAxis },
  { id: 'iioQuadComplete', tier: 'Beginner', weight: 5, innieoutieOnly: true, label: 'once a Cape or Cove has its minority square or all 3 majority squares shaded, its remaining squares are forced', find: findIioQuadComplete },
  { id: 'iioAdjOpposite', tier: 'Beginner', weight: 6, innieoutieOnly: true, label: 'an adjacent Cove and Cape always connect across their shared edge and shade their outer squares to their majority sides', find: findIioAdjOpposite },
  { id: 'iioDiagSame', tier: 'Medium', weight: 9, innieoutieOnly: true, label: 'two diagonally adjacent Coves force their shared square Inside; two diagonal Capes force it Outside', find: findIioDiagSame },
  { id: 'iioEdgeMajority', tier: 'Medium', weight: 10, innieoutieOnly: true, label: 'a crossed-out edge touching a Cape or Cove forces both flanking squares to the badge’s majority side', find: findIioEdgeMajority },
  { id: 'iioAdjTransfer', tier: 'Hard', weight: 15, innieoutieOnly: true, noDoc: 'rare interior same-type pair transfer; kept for Hard/custom boards', label: 'when one of two adjacent same-type badges has both outer squares shaded to its majority side, the other badge’s outer squares follow and their shared edge is drawn', find: findIioAdjTransfer },
  { id: 'iioMinorityEscape', tier: 'Hard', weight: 17, innieoutieOnly: true, label: 'a corner square of a Cape or Cove whose outer sides are already sealed cannot be its lone minority square', find: findIioMinorityEscape },
];

// ------------------------------------------------------------ Chain step descriptions & Hint explainers

function describeInnieOutieChainStep(P, step, { cellName, faceName }) {
  const { rule, info } = step;
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = iioLabel(info.t);
  switch (rule) {
    case 'iioBorderOutie':
      return `the border Cape at ${loc} forces its ${info.mode === 'corner' ? 'corner edges' : 'inward edge'}`;
    case 'iioTurnAxis':
      return `the ${lbl} at ${loc} must turn 90°`;
    case 'iioQuadComplete':
      return `the ${lbl} at ${loc} completes its remaining ${sideWord(info.want)} square(s)`;
    case 'iioAdjOpposite':
      return `adjacent Cove ${loc} and Cape ${cellName(P, info.otherCell)} connect and shade their outer squares`;
    case 'iioDiagSame':
      return `diagonal ${lbl}s ${loc} and ${cellName(P, info.otherCell)} shade ${faceName(P, info.face)} ${sideWord(info.want)}`;
    case 'iioEdgeMajority':
      return `the crossed-out edge at ${lbl} ${loc} shades its flanking square(s) ${sideWord(info.want)}`;
    case 'iioAdjTransfer':
      return `adjacent ${lbl}s ${loc} and ${cellName(P, info.otherCell)} transfer their ${sideWord(info.want)} count`;
    case 'iioMinorityEscape':
      return `${faceName(P, info.face)} beside ${lbl} ${loc} cannot be trapped alone, so it is ${sideWord(info.want)}`;
    default:
      return null;
  }
}

function explainInnieOutieStep(P, { rule, info }, { cellName, edgeName, faceName, roles, nudgeRoles }) {
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = iioLabel(info.t);
  if (roles) roles.clue.push(info.cell);
  if (nudgeRoles) nudgeRoles.clue.push(info.cell);

  switch (rule) {
    case 'iioBorderOutie': {
      const faces = info.inFace >= 0
        ? { in: [], out: [], clue: [], focus: [], anchored: true }
        : undefined;
      if (info.mode === 'corner') {
        return {
          nudge: `Look at the corner Cape at ${loc}.`,
          text: `The Cape at ${loc} sits on a board corner (3 sides off the grid), so the loop must turn tightly around the corner square.`,
          faces,
        };
      }
      return {
        nudge: `Look at the border Cape at ${loc}.`,
        text: `The Cape at ${loc} sits on the board edge (2 Outside squares off the grid), so its two inside-grid squares must be 1 Inside and 1 Outside — forcing the inward leg.`,
      };
    }
    case 'iioTurnAxis': {
      const why = info.hasOn && info.hasOff
        ? 'must turn 90° (one vertical edge and one horizontal edge)'
        : (info.hasOff
          ? 'already has one edge on that axis drawn, so it cannot go straight'
          : 'has one side of an axis blocked, so it must take the opposite edge to make a 90° turn');
      return {
        nudge: `Look at the 90° turn at the ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} ${why}.`,
      };
    }
    case 'iioQuadComplete': {
      const facesIn = info.t === 'I' ? info.knownMaj : info.knownMin;
      const facesOut = info.t === 'I' ? info.knownMin : info.knownMaj;
      const why = info.mode === 'fillMaj'
        ? (info.t === 'I'
          ? 'already touches its 1 Outside square, so its remaining squares must be Inside'
          : 'already touches its 1 Inside square, so its remaining squares must be Outside')
        : (info.t === 'I'
          ? 'already touches 3 Inside squares, so its last square must be Outside'
          : 'already touches 3 Outside squares, so its last square must be Inside');
      return {
        nudge: `Count the Inside and Outside squares around the ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} ${why}.`,
        faces: { in: facesIn, out: facesOut, clue: [], focus: [], anchored: true },
      };
    }
    case 'iioAdjOpposite': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) roles.clue.push(info.otherCell);
      if (nudgeRoles) nudgeRoles.clue.push(info.otherCell);
      return {
        nudge: `Look at the adjacent Cove at ${loc} and Cape at ${otherLoc}.`,
        text: `Adjacent Cove ${loc} (at most 1 Outside) and Cape ${otherLoc} (at most 1 Inside) must split their two shared squares as 1 Inside and 1 Outside — drawing ${edgeName(P, info.edge)}, shading the Cape's outer squares Outside, and shading the Cove's outer squares Inside.`,
        faces: { in: [], out: [], clue: [], focus: [], anchored: true },
      };
    }
    case 'iioDiagSame': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) roles.clue.push(info.otherCell);
      if (nudgeRoles) nudgeRoles.clue.push(info.otherCell);
      const why = info.t === 'I'
        ? `if ${faceName(P, info.face)} were Outside, both Coves would surround it with Inside squares, trapping an isolated Outside hole`
        : `if ${faceName(P, info.face)} were Inside, both Capes would surround it with Outside squares, closing a 1×1 mini-loop`;
      return {
        nudge: `Look at the square between the diagonal ${lbl}s at ${loc} and ${otherLoc}.`,
        text: `Between diagonal ${lbl}s ${loc} and ${otherLoc}, ${why} — so shade ${faceName(P, info.face)} ${sideWord(info.want)}.`,
        faces: { in: [], out: [], clue: [], focus: [info.face], anchored: true },
      };
    }
    case 'iioEdgeMajority': {
      const minWord = info.t === 'I' ? 'Outside' : 'Inside';
      const majWord = sideWord(info.want);
      return {
        nudge: `Look at the crossed-out edge ${edgeName(P, info.edge)} touching the ${lbl} at ${loc}.`,
        text: `Because ${edgeName(P, info.edge)} is crossed out, the two squares beside it share the same shade; the ${lbl} at ${loc} allows only 1 ${minWord} square, so both must be ${majWord}.`,
        faces: { in: [], out: [], clue: [], focus: [], anchored: true },
      };
    }
    case 'iioAdjTransfer': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) roles.clue.push(info.otherCell);
      if (nudgeRoles) nudgeRoles.clue.push(info.otherCell);
      const minWord = info.t === 'I' ? 'Outside' : 'Inside';
      const majWord = sideWord(info.want);
      const facesIn = info.want === FACE_IN ? info.aOnly : [];
      const facesOut = info.want === FACE_OUT ? info.aOnly : [];
      return {
        nudge: `Compare the adjacent ${lbl}s at ${loc} and ${otherLoc}.`,
        text: `Both outer squares of ${lbl} ${loc} are already ${majWord}, so its lone ${minWord} square must sit in the two squares shared with ${lbl} ${otherLoc} — drawing ${edgeName(P, info.edge)} and shading ${otherLoc}'s outer squares ${majWord}.`,
        faces: { in: facesIn, out: facesOut, clue: [], focus: info.shared, anchored: true },
      };
    }
    case 'iioMinorityEscape': {
      const minWord = info.t === 'I' ? 'Outside' : 'Inside';
      const majWord = sideWord(info.want);
      const trapWord = info.t === 'I' ? 'a trapped 1×1 Outside hole' : 'an isolated 1×1 Inside square';
      return {
        nudge: `Check whether ${faceName(P, info.face)} beside ${lbl} ${loc} could be ${minWord}.`,
        text: `If ${faceName(P, info.face)} were the lone ${minWord} square of ${lbl} ${loc}, the badge would seal off two of its sides as ${majWord} and its outer sides are already blocked — leaving ${trapWord}, so shade ${faceName(P, info.face)} ${majWord}.`,
        faces: { in: [], out: [], clue: [], focus: [info.face], anchored: true },
      };
    }
    default:
      return null;
  }
}

export const innieOutieRules = {
  docSection: {
    id: 'variant-innieoutie',
    title: 'Cape & Cove',
    icon: '◐',
    summaryMd: 'Every badge sits on an intersection where the single closed loop must make a **90° turn**. Each badge matches its majority surrounding shade: a **Cove** (solid Inside-colored badge) curves inward with **3 Inside squares and 1 Outside square**; a **Cape** (hollow Outside-colored ring) juts outward with **3 Outside squares and 1 Inside square** (squares off the board count as Outside). *(Closely related to Alan Fetters’s Inturnal from WPC 2023 and Gabi Penn-Karras’s Elbschiffer Loop from WPC 2019.)*',
    summaryHtml: 'Every badge sits on an intersection where the single closed loop must make a <b>90° turn</b>. Each badge matches its majority surrounding shade: a <b>Cove</b> (solid Inside-colored badge) curves inward with <b>3 Inside squares and 1 Outside square</b>; a <b>Cape</b> (hollow Outside-colored ring) juts outward with <b>3 Outside squares and 1 Inside square</b> (squares off the board count as Outside). <i>(Closely related to Alan Fetters’s Inturnal from WPC 2023 and Gabi Penn-Karras’s Elbschiffer Loop from WPC 2019.)</i>',
  },
  auditLabel: 'Cape & Cove badges',
  auditSeed: 95117,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seen = new Set();
    for (const s of raw.innieoutie || []) {
      if (s.t !== 'I' && s.t !== 'O') return `bad innieoutie type "${s.t}"`;
      if (!Number.isInteger(s.r) || !Number.isInteger(s.c) || s.r < 0 || s.r >= raw.rows || s.c < 0 || s.c >= raw.cols) {
        return 'innieoutie clue outside the board';
      }
      const onR = s.r === 0 || s.r === raw.rows - 1;
      const onC = s.c === 0 || s.c === raw.cols - 1;
      if (s.t === 'I' && (onR || onC)) return 'Innie clue on board border';
      const idx = s.r * raw.cols + s.c;
      if (seen.has(idx)) return 'duplicate innieoutie clue';
      seen.add(idx);
      if (allVoids.has(idx)) return 'innieoutie clue on void/castle cell';
      if (seenCircles.has(idx)) return 'innieoutie clue collides with circle clue';
    }
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const rOuter = (S * 0.285).toFixed(2);
    const rHalo = (S * 0.325).toFixed(2);
    const rDot = (S * 0.095).toFixed(2);
    for (const cl of P.innieoutie) {
      const cx = vx(cl.c).toFixed(1), cy = vy(cl.r).toFixed(1);
      g += `<g transform="translate(${cx},${cy})">`;
      g += `<circle r="${rHalo}" fill="#ffffff"/>`;
      if (cl.t === 'I') {
        g += `<circle r="${rOuter}" fill="#149688" stroke="#0f766e" stroke-width="1.8"/>`;
        g += `<circle r="${rDot}" fill="#ffffff"/>`;
      } else {
        g += `<circle r="${rOuter}" fill="#fff5e6" stroke="#d97706" stroke-width="2.6"/>`;
      }
      g += '</g>';
    }
    return g;
  },
  rules: INNIEOUTIE_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedInnieOutieOnClose,
  explain: explainInnieOutieStep,
  describeChainStep: describeInnieOutieChainStep,
  describeCloseTarget(P, info, { cellName }) {
    const cl = info.iioIdx !== undefined && info.iioIdx >= 0 && P.innieoutie ? P.innieoutie[info.iioIdx] : null;
    if (!cl) return null;
    return { label: `the ${iioLabel(cl.t)} at ${cellName(P, cl.cell)}`, cells: [cl.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'innieoutie') return null;
    const cl = P.innieoutie && P.innieoutie[broke.iioIdx];
    const cell = cl ? cl.cell : broke.cell;
    const t = cl ? cl.t : broke.t;
    const counts = t === 'I' ? '3 Inside and 1 Outside' : '3 Outside and 1 Inside';
    return {
      text: `the ${iioLabel(t)} at ${cellName(P, cell)} cannot turn 90° with ${counts} squares around it`,
      cells: [cell],
      area: [],
    };
  },
};
