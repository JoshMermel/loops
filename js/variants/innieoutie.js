// Innie & Outie constraint module (pure logic & display, no DOM).
//
// Rules (original single-loop genre on grid intersections):
//   - Single non-crossing closed loop along grid lines.
//   - Each clue sits on a grid intersection `(r, c)`:
//       * Innie (`t: 'I'`, CSV `r:c:IOI`) — majority-Inside badge (solid, Inside-shaded hue)
//       * Outie (`t: 'O'`, CSV `r:c:IOO`) — majority-Outside badge (hollow ring, Outside-shaded hue)
//   - The loop must visit every clue intersection and make a 90° turn there (never straight, never skipped).
//   - Among the 4 dual squares surrounding the intersection (out-of-bounds / exterior cutout quadrants count as Outside):
//       * Innie (`I`): 3 Inside squares and 1 Outside square (concave / reflex corner).
//       * Outie (`O`): 3 Outside squares and 1 Inside square (convex corner).
//   - Consequently, no Innie may sit on a grid border or corner (≥ 2 exterior quadrants).
//   - Unclued intersections may be straight, turned, or unvisited.

import { E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT } from '../constants.js';
import { getDualEdges, canonFaceOf, createParityDSU, linkKnownDualEdges, solveLiveParity } from '../dual.js';

/** True if edge `x` is directly incident to an Innie & Outie clue intersection. */
export function isInnieOutieEdge(P, x) {
  if (!P.hasInnieOutie) return false;
  const a = P.edgeA[x], b = P.edgeB[x];
  return (a >= 0 && P.innieoutieAtCell[a] >= 0) || (b >= 0 && P.innieoutieAtCell[b] >= 0);
}

/** Return canonical face index for dual square `(r, c)` or `-1` if exterior/out-of-bounds. */
function quadFace(P, r, c) {
  const fr = P.rows - 1, fc = P.cols - 1;
  if (r < 0 || r >= fr || c < 0 || c >= fc) return -1;
  const f = r * fc + c;
  if (P.hasVoids && P.faceExterior[f]) return -1;
  return canonFaceOf(P, f);
}

/** Attach compiled Innie & Outie structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileInnieOutie(compiled, raw) {
  const { N, rows, cols, isVoid } = compiled;
  const rawList = raw.innieoutie || [];
  const list = [];
  const atCell = new Int32Array(N).fill(-1);
  let impossible = false;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (item.r < 0 || item.r >= rows || item.c < 0 || item.c >= cols) {
      throw new Error(`Innie & Outie clue out of bounds at (${item.r},${item.c})`);
    }
    if (item.t !== 'I' && item.t !== 'O') {
      throw new Error(`Invalid Innie & Outie type "${item.t}" at (${item.r},${item.c})`);
    }
    const cell = item.r * cols + item.c;
    if (isVoid[cell]) throw new Error(`Innie & Outie clue on void cell (${item.r},${item.c})`);
    if (atCell[cell] >= 0) throw new Error(`Duplicate Innie & Outie clue at (${item.r},${item.c})`);

    // Quadrants around vertex (r, c) in clockwise order: NW, NE, SE, SW (-1 = exterior / Outside)
    const quads = [
      quadFace(compiled, item.r - 1, item.c - 1),
      quadFace(compiled, item.r - 1, item.c),
      quadFace(compiled, item.r, item.c),
      quadFace(compiled, item.r, item.c - 1),
    ];
    let extCnt = 0;
    for (let q = 0; q < 4; q++) if (quads[q] < 0) extCnt++;
    if (item.t === 'I' && extCnt > 1) impossible = true;
    if (item.t === 'O' && extCnt >= 4) impossible = true;

    // Must have at least one non-void vertical edge and one non-void horizontal edge to make a 90° turn
    const c4 = cell * 4;
    const hasV = (compiled.ed[c4] >= 0 && !isVoid[compiled.nb[c4]])
      || (compiled.ed[c4 + 2] >= 0 && !isVoid[compiled.nb[c4 + 2]]);
    const hasH = (compiled.ed[c4 + 1] >= 0 && !isVoid[compiled.nb[c4 + 1]])
      || (compiled.ed[c4 + 3] >= 0 && !isVoid[compiled.nb[c4 + 3]]);
    if (!hasV || !hasH) impossible = true;

    atCell[cell] = list.length;
    list.push({
      r: item.r,
      c: item.c,
      t: item.t,
      cell,
      quads,
      extCnt,
    });
  }

  compiled.innieoutie = list;
  compiled.hasInnieOutie = list.length > 0;
  compiled.innieoutieAtCell = atCell;
  compiled.innieoutieImpossible = impossible;
}

function serializeInnieOutie(p, parts) {
  for (const s of p.innieoutie || []) parts.push(`${s.r}:${s.c}:IO${s.t}`);
}

function parseInnieOutieToken(r, c, tag, acc) {
  if (tag !== 'IOI' && tag !== 'IOO') return false;
  acc.innieoutie.push({ r, c, t: tag[2] });
  return true;
}

function symmetryInnieOutie(p, swap, flipR, flipC) {
  const list = p.innieoutie || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|IIO:' + list.map((s) => {
    let r = s.r, c = s.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${s.t}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

function rotateInnieOutieCW(P) {
  const R = P.rows;
  return (P.innieoutie || []).map((s) => ({ r: s.c, c: R - 1 - s.r, t: s.t }));
}

/**
 * Compute exact Inside (`1`) / Outside (`0`) face parity for a closed loop `e` (E_ON edges).
 */
function faceSidesFromLoop(P, e) {
  const fr = P.rows - 1, fc = P.cols - 1;
  const sides = new Uint8Array(Math.max(0, fr * fc));
  const ed = P.ed, cols = P.cols;
  for (let r = 0; r < fr; r++) {
    let inside = 0;
    for (let c = 0; c < fc; c++) {
      const x = ed[(r * cols + c) * 4 + 2]; // vertical edge between (r,c) and (r+1,c)
      if (x >= 0 && e[x] === E_ON) inside ^= 1;
      sides[r * fc + c] = inside;
    }
  }
  return sides;
}

/** Return the first unsatisfied Innie & Outie clue index on a closed loop `e`, or `-1` if all satisfied. */
export function firstUnsatisfiedInnieOutie(P, e) {
  if (!P.hasInnieOutie) return -1;
  if (P.innieoutieImpossible) return 0;
  const sides = faceSidesFromLoop(P, e);
  const list = P.innieoutie;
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

/** Exact closed-loop satisfaction check for Innie & Outie clues. */
export function isInnieOutieSatisfied(P, e) {
  return firstUnsatisfiedInnieOutie(P, e) < 0;
}

/**
 * Return the first Innie & Outie clue index that would remain unsatisfied if `closingEdge` closed
 * the loop immediately (every other unknown edge treated as OFF), or `-1` if all would be satisfied.
 */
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
  const fr = P.rows - 1, fc = P.cols - 1, cols = P.cols;
  const sides = new Uint8Array(Math.max(0, fr * fc));
  for (let r = 0; r < fr; r++) {
    let inside = 0;
    for (let c = 0; c < fc; c++) {
      const x = ed[(r * cols + c) * 4 + 2];
      if (x >= 0 && (x === closingEdge || e[x] === E_ON)) inside ^= 1;
      sides[r * fc + c] = inside;
    }
  }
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

// Reusable scratch buffers for dual-face parity propagation inside `solve()` / `propagate()`.
const ioDsu = createParityDSU();
let ioUnk = new Int32Array(0);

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
      const isInnie = cl.t === 'I';
      const majPar = isInnie ? 1 : 0; // Innie: 3 In (maj=1), 1 Out (min=0); Outie: 3 Out (maj=0), 1 In (min=1)
      const minPar = 1 - majPar;

      let majCnt = 0, minCnt = 0;
      const unkNodes = [];
      const unkRoots = [];
      const unkPars = [];

      for (let q = 0; q < 4; q++) {
        const node = qs[q] < 0 ? EXT : qs[q];
        const r = ioDsu.find(node);
        if (r === extRoot) {
          const side = diff[node] ^ extPar;
          if (side === majPar) majCnt++;
          else minCnt++;
        } else {
          unkNodes.push(node);
          unkRoots.push(r);
          unkPars.push(diff[node]);
        }
      }

      if (minCnt > 1 || majCnt > 3) return false;

      // Any two quadrants in the same floating parity component with the SAME parity cannot both be minority
      // (only 1 minority quadrant exists!), so both must be majority!
      if (unkNodes.length >= 2) {
        let anchoredPair = false;
        for (let a = 0; a < unkNodes.length && !anchoredPair; a++) {
          for (let b = a + 1; b < unkNodes.length; b++) {
            if (unkRoots[a] === unkRoots[b] && unkPars[a] === unkPars[b]) {
              if (!ioDsu.link(EXT, unkNodes[a], majPar)) return false;
              linked = true;
              anchoredPair = true;
              break;
            }
          }
        }
        if (anchoredPair) continue;
      }

      if (unkNodes.length > 0) {
        if (minCnt === 1) {
          // Minority already placed -> every remaining unknown quadrant is majority
          for (let u = 0; u < unkNodes.length; u++) {
            if (!ioDsu.link(EXT, unkNodes[u], majPar)) return false;
          }
          linked = true;
        } else if (majCnt === 3) {
          // All 3 majority placed -> remaining unknown quadrant is minority
          if (!ioDsu.link(EXT, unkNodes[0], minPar)) return false;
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

/**
 * Live error & satisfied states for Innie & Outie clues from player marks alone (zero false positives).
 * Never pre-surfaces errors from unmarked `deg >= 2` vertices when Auto-X is OFF.
 */
export function innieOutieStates(P, marks, { checkClosedLoop = true } = {}) {
  if (!P.hasInnieOutie) return [];
  const list = P.innieoutie;
  const K = list.length;
  const states = new Array(K).fill('');
  const me = marks.edges; // 0 empty, 1 line, 2 cross
  const mf = marks.faces || null;
  const ed = P.ed;

  const { compId, compCol, compBad, extCid, extColor } = solveLiveParity(P, me);

  // Detect single closed loop if checkClosedLoop is requested
  let closedSides = null;
  if (checkClosedLoop) {
    let totalOn = 0, allDeg2 = true, startV = -1;
    const deg = new Uint8Array(P.N);
    for (let x = 0; x < P.numEdges; x++) {
      if (me[x] === 1) {
        totalOn++;
        const a = P.edgeA[x], b = P.edgeB[x];
        deg[a]++; deg[b]++;
        if (startV < 0) startV = a;
      }
    }
    if (totalOn >= 4) {
      let verts = 0;
      for (let i = 0; i < P.N; i++) {
        if (deg[i] === 2) verts++;
        else if (deg[i] !== 0) { allDeg2 = false; break; }
      }
      if (allDeg2 && verts === totalOn && startV >= 0) {
        let cur = startV, prev = -1, steps = 0;
        do {
          const c4 = cur * 4;
          let nxt = -1;
          for (let d = 0; d < 4; d++) {
            const x = ed[c4 + d];
            if (x >= 0 && me[x] === 1 && P.nb[c4 + d] !== prev) { nxt = P.nb[c4 + d]; break; }
          }
          prev = cur; cur = nxt; steps++;
        } while (cur >= 0 && cur !== startV && steps <= totalOn + 1);
        if (cur === startV && steps === totalOn) {
          const eTmp = new Int8Array(P.numEdges);
          for (let x = 0; x < P.numEdges; x++) if (me[x] === 1) eTmp[x] = E_ON;
          closedSides = faceSidesFromLoop(P, eTmp);
        }
      }
    }
  }

  for (let k = 0; k < K; k++) {
    const cl = list[k];
    const c4 = cl.cell * 4;
    const xN = ed[c4], xE = ed[c4 + 1], xS = ed[c4 + 2], xW = ed[c4 + 3];
    const vN = xN >= 0 ? me[xN] : 2;
    const vE = xE >= 0 ? me[xE] : 2;
    const vS = xS >= 0 ? me[xS] : 2;
    const vW = xW >= 0 ? me[xW] : 2;
    const onV = (vN === 1 ? 1 : 0) + (vS === 1 ? 1 : 0);
    const onH = (vE === 1 ? 1 : 0) + (vW === 1 ? 1 : 0);
    const deadV = vN === 2 && vS === 2;
    const deadH = vE === 2 && vW === 2;

    if (onV === 2 || onH === 2 || deadV || deadH) {
      states[k] = 'bad';
      continue;
    }

    const majPar = cl.t === 'I' ? 1 : 0;
    const wantIn = cl.t === 'I' ? 3 : 1;

    if (closedSides) {
      let inCnt = 0;
      for (let q = 0; q < 4; q++) {
        const fi = cl.quads[q];
        if (fi >= 0 && closedSides[fi] === 1) inCnt++;
      }
      states[k] = inCnt === wantIn ? 'done' : 'bad';
      continue;
    }

    // Check anchored live parity counts from player edge marks
    let majCnt = 0, minCnt = 0, knownCnt = 0;
    for (let q = 0; q < 4; q++) {
      const fi = cl.quads[q];
      if (fi < 0) {
        knownCnt++;
        if (majPar === 0) majCnt++; else minCnt++;
      } else {
        const cid = compId[fi];
        if (!compBad[cid] && cid === extCid) {
          knownCnt++;
          const side = compCol[fi] ^ extColor;
          if (side === majPar) majCnt++; else minCnt++;
        }
      }
    }
    if (minCnt > 1 || majCnt > 3) {
      states[k] = 'bad';
      continue;
    }

    // Check player-shaded faces (mf) only for local contradiction or satisfied dimming
    let fMaj = 0, fMin = 0;
    if (mf) {
      for (let q = 0; q < 4; q++) {
        const fi = cl.quads[q];
        if (fi < 0) { if (majPar === 0) fMaj++; else fMin++; }
        else if (mf[fi] === 1) { if (majPar === 1) fMaj++; else fMin++; }
        else if (mf[fi] === 2) { if (majPar === 0) fMaj++; else fMin++; }
      }
      if (fMin > 1 || fMaj > 3) {
        states[k] = 'bad';
        continue;
      }
    }

    // Dim satisfied once the 90° turn is drawn AND side is confirmed (anchored parity or shaded elbow)
    if (onV === 1 && onH === 1) {
      if ((knownCnt === 4 && minCnt === 1 && majCnt === 3)
        || (mf && fMin === 1 && fMaj === 3)) {
        states[k] = 'done';
      }
    }
  }
  return states;
}

/**
 * Free Auto-X for Innie & Outie: every clue must turn 90°, so drawing one edge on an axis
 * automatically crosses out the opposite edge on that same axis.
 */
export function autoXInnieOutie(P, w, add) {
  if (!P.hasInnieOutie) return false;
  const ed = P.ed;
  let changed = false;
  for (let k = 0; k < P.innieoutie.length; k++) {
    const c4 = P.innieoutie[k].cell * 4;
    for (let axis = 0; axis < 2; axis++) {
      const x1 = ed[c4 + axis], x2 = ed[c4 + axis + 2];
      if (x1 >= 0 && w[x1] === 1 && x2 >= 0 && add(x2)) changed = true;
      if (x2 >= 0 && w[x2] === 1 && x1 >= 0 && add(x1)) changed = true;
    }
  }
  return changed;
}

export const innieOutieVariant = {
  id: 'innieoutie',
  name: 'Innie & Outie',
  field: 'innieoutie',
  ruleFlag: 'innieoutieOnly',
  closeInfoKey: 'iioIdx',
  active: (P) => Boolean(P && P.hasInnieOutie),
  stateKey: 'innieoutieState',
  helpCardId: 'help-card-innieoutie-innie',
  helpCardIds: ['help-card-innieoutie-innie', 'help-card-innieoutie-outie'],
  helpClause: 'turning 90° at every Innie & Outie badge with 3 Inside (Innie) or 3 Outside (Outie) squares around it',
  guideAnchor: '#variant-innieoutie',
  hintClueLabel: 'the Innie & Outie badge',
  hasVertexClueAt: (P, i) => Boolean(P.hasInnieOutie && P.innieoutieAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasInnieOutie
    && (rule.startsWith('iio') || (roles && roles.clue && roles.clue.some((i) => P.innieoutieAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-innieoutie',
    title: 'Innie & Outie',
    icon: '◐',
    summaryMd: 'Every badge sits on an intersection where the single closed loop must make a **90° turn**. Each badge matches its majority surrounding shade: an **Innie** (solid Inside-colored badge) is surrounded by **3 Inside squares and 1 Outside square**; an **Outie** (hollow Outside-colored ring) is surrounded by **3 Outside squares and 1 Inside square** (squares off the board count as Outside).',
    summaryHtml: 'Every badge sits on an intersection where the single closed loop must make a <b>90° turn</b>. Each badge matches its majority surrounding shade: an <b>Innie</b> (solid Inside-colored badge) is surrounded by <b>3 Inside squares and 1 Outside square</b>; an <b>Outie</b> (hollow Outside-colored ring) is surrounded by <b>3 Outside squares and 1 Inside square</b> (squares off the board count as Outside).',
  },
  compile: compileInnieOutie,
  serialize: serializeInnieOutie,
  parseToken: parseInnieOutieToken,
  symmetry: symmetryInnieOutie,
  rotateCW: rotateInnieOutieCW,
  isSatisfied: isInnieOutieSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedInnieOutieOnClose,
  propagateClue: propagateInnieOutieClue,
  clueStates: innieOutieStates,
  autoX: autoXInnieOutie,
  requiredCells: (P) => P.innieoutie.map((s) => s.cell),
  shadeAnchors(P) {
    if (!P.hasInnieOutie) return [];
    const out = [];
    // Corner Outie (3 exterior quadrants -> its single interior quadrant is statically Inside)
    for (let k = 0; k < P.innieoutie.length; k++) {
      const cl = P.innieoutie[k];
      if (cl.t === 'O' && cl.extCnt === 3) {
        for (let q = 0; q < 4; q++) {
          if (cl.quads[q] >= 0) out.push({ face: cl.quads[q], side: FACE_IN });
        }
      }
    }
    return out;
  },
  printLegend(puzzles, icon) {
    const hasI = puzzles.some((p) => p && p.innieoutie?.some((s) => s.t === 'I'));
    const hasO = puzzles.some((p) => p && p.innieoutie?.some((s) => s.t === 'O'));
    if (!hasI && !hasO) return null;
    const out = [];
    if (hasI) {
      out.push({
        id: 'innieoutie-innie',
        cardId: 'help-card-innieoutie-innie',
        icon: icon('<circle cx="8" cy="8" r="5.6" fill="#111" stroke="#111" stroke-width="1.2"/><circle cx="8" cy="8" r="2.0" fill="#fff"/>'),
        text: 'Innie: turn 90° with 3 Inside squares and 1 Outside square around it',
      });
    }
    if (hasO) {
      out.push({
        id: 'innieoutie-outie',
        cardId: 'help-card-innieoutie-outie',
        icon: icon('<circle cx="8" cy="8" r="5.4" fill="#fff" stroke="#111" stroke-width="2.1"/>'),
        text: 'Outie: turn 90° with 3 Outside squares and 1 Inside square around it',
      });
    }
    return out;
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.innieoutieAtCell[i];
      const k2 = P.innieoutieAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && P.innieoutie[k1].t !== P.innieoutie[k2].t) return false;
    }
    return true;
  },
  auditLabel: 'Innie & Outie badges',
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
  badKeyPrefix: 'iio',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const rOuter = (S * 0.285).toFixed(2);
    const rHalo = (S * 0.325).toFixed(2);
    const rDot = (S * 0.095).toFixed(2);
    for (let k = 0; k < P.innieoutie.length; k++) {
      const cl = P.innieoutie[k];
      const cx = vx(cl.c).toFixed(1), cy = vy(cl.r).toFixed(1);
      const kind = cl.t === 'I' ? 'in' : 'out';
      const st = states[k] === 'bad' && show.has(`iio${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += `<g class="iio-badge iio-${kind}${st}" transform="translate(${cx},${cy})">`;
      g += `<circle class="iio-halo" r="${rHalo}"/>`;
      g += `<circle class="iio-ring" r="${rOuter}"/>`;
      if (cl.t === 'I') g += `<circle class="iio-pip" r="${rDot}"/>`;
      g += '</g>';
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const cl of P.innieoutie) {
      if (cl.t === 'I') {
        g += `<g class="io-print" transform="translate(${cl.c},${cl.r})">`;
        g += '<circle r="0.31" fill="#fff"/>';
        g += `<circle r="0.265" fill="${INK}" stroke="${INK}" stroke-width="0.05"/>`;
        g += '<circle r="0.095" fill="#fff"/>';
        g += '</g>';
      } else {
        g += `<g class="io-print" transform="translate(${cl.c},${cl.r})">`;
        g += '<circle r="0.31" fill="#fff"/>';
        g += `<circle r="0.255" fill="#fff" stroke="${INK}" stroke-width="0.095"/>`;
        g += '</g>';
      }
    }
    return g;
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
};
