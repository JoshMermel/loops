// Inside / Outside dual-face parity inference for single-loop puzzles (pure logic, no DOM).
//
// Models the (rows-1) x (cols-1) dual squares plus one virtual exterior node EXT (= rows-1 * cols-1, always OUT).
// Maintains a 2-coloring parity union-find + proof graph from:
//   1. Known loop segments (E_ON): adjacent faces have OPPOSITE parity (xor = 1)
//   2. Known crosses (E_OFF): adjacent faces have SAME parity (xor = 0)
//   3. White circles: diagonally opposite corners (NW <-> SE, NE <-> SW) have OPPOSITE parity (xor = 1)
//   4. Black circles:
//      - 3-to-1 corner law: relate(NW, SE) ^ relate(NE, SW) === 1 (covers corner black circles,
//        3-of-4 completion, same-diagonal -> opposite-diagonal, and opposite-diagonal -> same-diagonal)
//      - Forced 2-step straight legs: when a black circle's exit is proven ON (opposite flanking faces)
//        or blocked/OFF (same flanking faces or wall), the forced 2-step leg links the step-2 flanking
//        faces and blocks the midpoint perpendiculars.
//
// Any undecided edge whose two flanking faces are in the same parity component is immediately forced:
//   - same parity     -> E_OFF (cross)
//   - opposite parity -> E_ON (loop segment)
import { WHITE, BLACK, GRAY, OFF, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT } from './logic.js';
import { getDualEdges, canonFaceOf, createParityDSU } from './dual.js';
import { buildOffBlankSuperNodes, getAnchoredFaceState, checkFaceSplit } from './dual_solver.js';
import { applySlitherParity } from './variants/slitherlink_rules.js';
import { applyBlockSlitherParity } from './variants/blockslither_rules.js';
import { applyCorridorElbowParity } from './variants/corridorelbow_rules.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from './variants/rules_index.js';
import { createGenGuard } from './variants/_scratch.js';

/** Local 2-step Black-leg feasibility check for an unresolved Gray Masyu circle (acyclic copy of rating.js helper). */
function canGrayBeBlackLegParity(P, st, cl, i, d) {
  const x1 = P.ed[i * 4 + d], x2 = P.ed2[i * 4 + d], n1 = P.nb[i * 4 + d], n2 = P.step2[i * 4 + d];
  if (x1 < 0 || x2 < 0 || n1 < 0 || n2 < 0) return false;
  if (st.e[x1] === E_OFF || st.e[x2] === E_OFF || st.cell[n1] === OFF || st.cell[n2] === OFF) return false;
  const opp = P.ed[i * 4 + (d ^ 2)];
  if (opp >= 0 && st.e[opp] === E_ON) return false;
  if (cl[n1] === BLACK) return false;
  const p1 = P.ed[n1 * 4 + ((d + 1) & 3)], p2 = P.ed[n1 * 4 + ((d + 3) & 3)];
  return !((p1 >= 0 && st.e[p1] === E_ON) || (p2 >= 0 && st.e[p2] === E_ON));
}

/**
 * Determine which diagonal corner pairs around an unresolved Gray Masyu circle `cell` MUST have
 * opposite Inside/Outside parity regardless of whether the circle turns out white or black.
 *   - White (straight) always makes NW != SE and NE != SW.
 *   - Black U+R or D+L makes NW == SE (and NE != SW); Black U+L or D+R makes NE == SW (and NW != SE).
 */
function grayDiagParity(P, st, cl, cell, buildReason) {
  const u = canGrayBeBlackLegParity(P, st, cl, cell, 0);
  const ri = canGrayBeBlackLegParity(P, st, cl, cell, 1);
  const dn = canGrayBeBlackLegParity(P, st, cl, cell, 2);
  const le = canGrayBeBlackLegParity(P, st, cl, cell, 3);
  const canUR = u && ri, canDL = dn && le;
  const canUL = u && le, canDR = dn && ri;
  const nwse = !canUR && !canDL;
  const nesw = !canUL && !canDR;
  if (!nwse && !nesw) return null;
  let reasonNWSE = null;
  let reasonNESW = null;
  if (buildReason) {
    if (nwse) {
      const turns = [];
      if (canUL) turns.push('up-left');
      if (canDR) turns.push('down-right');
      reasonNWSE = { kind: 'grayDiag', cell, turns };
    }
    if (nesw) {
      const turns = [];
      if (canUR) turns.push('up-right');
      if (canDL) turns.push('down-left');
      reasonNESW = { kind: 'grayDiag', cell, turns };
    }
  }
  return { nwse, nesw, reasonNWSE, reasonNESW };
}

/** Expand `{ f, par }` face targets into `['f', faceIdx, FACE_IN|FACE_OUT]` sets, expanding interior holes. */
function expandFaceSetsFor(P, facePairs) {
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;
  const holeList = P.hasVoids ? P.holeList : null;
  const sets = [];
  const seen = new Set();
  for (let i = 0; i < facePairs.length; i++) {
    const { f, par } = facePairs[i];
    const val = par === 1 ? FACE_IN : FACE_OUT;
    const hid = faceHoleId ? faceHoleId[f] : -1;
    if (hid >= 0) {
      const grp = holeList[hid];
      for (let j = 0; j < grp.length; j++) {
        if (!seen.has(grp[j])) { seen.add(grp[j]); sets.push(['f', grp[j], val]); }
      }
    } else if (!seen.has(f)) {
      seen.add(f);
      sets.push(['f', f, val]);
    }
  }
  return sets;
}

let fpParent0 = new Int32Array(0);
let fpDiff0 = new Uint8Array(0);
let fpParent1 = new Int32Array(0);
let fpDiff1 = new Uint8Array(0);
let fpStack = new Int32Array(0);
const fpBasicGuard = createGenGuard();
const fpClueGuard = createGenGuard();
let fpBasicCached = null;
let fpClueCached = null;
let fpClueSlither = false;
const scDualGuard = createGenGuard();
let scDualUnkCount = 0;
let bfsPrev = new Int32Array(0);
let bfsDist = new Int32Array(0);
let bfsQueue = new Int32Array(0);

// Reusable scratch buffers for O(V + E) Tarjan findShadeConnect
let scV = 0, scE = 0;
let scCol, scHead, scCHead, scSeenW, scIsTarget, scDisc, scLow, scTCnt;
let scStackU, scStackE, scStackPE, scParentEdge, scIsArtic, scVis, scVis2, scPureVisIn, scPureVisOut, scPktSeen, scQ;
let scBaseVisExt, scArticExt, scBaseVisIn, scArticIn;
let scTo, scEdgeX, scNext, scCTo, scCEdgeX, scCNext, scBridgeEdge, scUnkX, scUnkU, scUnkV;

function ensureScScratch(V, numEdges) {
  if (V > scV) {
    scV = V;
    scCol = new Int8Array(V);
    scHead = new Int32Array(V);
    scCHead = new Int32Array(V);
    scSeenW = new Uint8Array(V);
    scIsTarget = new Uint8Array(V);
    scDisc = new Int32Array(V);
    scLow = new Int32Array(V);
    scTCnt = new Int32Array(V);
    scStackU = new Int32Array(V);
    scStackE = new Int32Array(V);
    scStackPE = new Int32Array(V);
    scParentEdge = new Int32Array(V);
    scIsArtic = new Uint8Array(V);
    scVis = new Uint8Array(V);
    scVis2 = new Uint8Array(V);
    scPureVisIn = new Uint8Array(V);
    scPureVisOut = new Uint8Array(V);
    scPktSeen = new Uint8Array(V);
    scQ = new Int32Array(V);
    scBaseVisExt = new Uint8Array(V);
    scArticExt = new Uint8Array(V);
    scBaseVisIn = new Uint8Array(V);
    scArticIn = new Uint8Array(V);
  }
  if (numEdges > scE) {
    scE = numEdges;
    scTo = new Int32Array(numEdges * 2);
    scEdgeX = new Int32Array(numEdges * 2);
    scNext = new Int32Array(numEdges * 2);
    scCTo = new Int32Array(numEdges * 2);
    scCEdgeX = new Int32Array(numEdges * 2);
    scCNext = new Int32Array(numEdges * 2);
    scBridgeEdge = new Uint8Array(numEdges);
    scUnkX = new Int32Array(numEdges);
    scUnkU = new Int32Array(numEdges);
    scUnkV = new Int32Array(numEdges);
  }
}

/**
 * Build the Inside/Outside parity union-find (and optionally proof graph) for state `st`.
 * When `useClues` is false, only links adjacent faces across known E_ON / E_OFF edges (matching Auto-Shade).
 * When `useClues` is true, also applies white-circle diagonal flips and black-circle 3-to-1 / forced-leg rules.
 * Returns { EXT, F, find, compress, diff, relate, adj, conflict, edgeFaceA, edgeFaceB }.
 */
/**
 * Build the signed union-find over dual faces (and optional proof graph when `buildGraph: true`).
 * Note: when `buildGraph: false`, the returned closures reference module-level scratch buffers
 * (`fpParent`/`fpDiff`) that are reused by the next fast-mode call — do not retain across calls.
 */
export function buildFaceParity(P, st, { buildGraph = true, useClues = true, useSlither = false, _slot = 0 } = {}) {
  const { rows, cols } = P;
  const fr = rows - 1, fc = cols - 1;
  if (fr <= 0 || fc <= 0) {
    return { EXT: 0, F: 0, find: () => [0, 0], relate: () => -1, adj: [], conflict: false };
  }
  const F = fr * fc;
  const EXT = F;
  const V = F + 1;

  let parent, diff;
  if (buildGraph) {
    parent = new Int32Array(V);
    diff = new Uint8Array(V);
  } else if (_slot === 1) {
    parent = fpParent1.length >= V ? fpParent1 : (fpParent1 = new Int32Array(V));
    diff = fpDiff1.length >= V ? fpDiff1 : (fpDiff1 = new Uint8Array(V));
  } else {
    parent = fpParent0.length >= V ? fpParent0 : (fpParent0 = new Int32Array(V));
    diff = fpDiff0.length >= V ? fpDiff0 : (fpDiff0 = new Uint8Array(V));
  }
  if (fpStack.length < V) fpStack = new Int32Array(V);
  for (let i = 0; i < V; i++) { parent[i] = i; diff[i] = 0; }

  // Iterative path-compressing find: compresses u -> root and sets diff[u] = parity(u, root)
  const compress = (u) => {
    let cur = u, sp = 0;
    while (parent[cur] !== cur) {
      fpStack[sp++] = cur;
      cur = parent[cur];
    }
    const root = cur;
    let par = 0;
    for (let i = sp - 1; i >= 0; i--) {
      const node = fpStack[i];
      par ^= diff[node];
      parent[node] = root;
      diff[node] = par;
    }
    return root;
  };

  const find = (u) => {
    const r = compress(u);
    return [r, diff[u]];
  };

  const relate = (u, v) => {
    const ru = compress(u);
    const rv = compress(v);
    if (ru !== rv) return -1;
    return diff[u] ^ diff[v];
  };

  const adj = buildGraph ? Array.from({ length: V }, () => []) : null;
  const edgeSeen = buildGraph ? new Set() : null;
  let edgeSeq = 0;
  let conflict = false;

  const link = (u, v, xor, reason) => {
    if (conflict) return false;
    if (u === v) {
      if (xor === 1) conflict = true;
      return false;
    }
    const ru = compress(u);
    const pu = diff[u];
    const rv = compress(v);
    const pv = diff[v];
    if (ru === rv) {
      if ((pu ^ pv) !== xor) { conflict = true; return false; }
      if (buildGraph && (reason.kind === 'edgeOn' || reason.kind === 'edgeOff' || reason.kind === 'whiteDiag' || reason.kind === 'midDiag' || reason.kind.endsWith('StraightDiag'))) {
        const key = u < v ? u * V + v : v * V + u;
        if (!edgeSeen.has(key)) {
          edgeSeen.add(key);
          const seq = ++edgeSeq;
          adj[u].push({ to: v, xor, reason, seq });
          adj[v].push({ to: u, xor, reason, seq });
        }
      }
      return false;
    }
    // Prefer keeping EXT as root when merging
    if (rv === EXT) {
      parent[ru] = rv;
      diff[ru] = pu ^ pv ^ xor;
    } else {
      parent[rv] = ru;
      diff[rv] = pu ^ pv ^ xor;
    }
    if (buildGraph) {
      const key = u < v ? u * V + v : v * V + u;
      if (!edgeSeen.has(key)) {
        edgeSeen.add(key);
        const seq = ++edgeSeq;
        adj[u].push({ to: v, xor, reason, seq });
        adj[v].push({ to: u, xor, reason, seq });
      }
    }
    return true;
  };

  const canonFace = (f) => canonFaceOf(P, f);

  const edgeFaceA = (x) => {
    const cell = x >> 1;
    const r = (cell / cols) | 0, c = cell % cols;
    if ((x & 1) === 0) return canonFace(r > 0 && c < fc ? (r - 1) * fc + c : EXT);
    return canonFace(r < fr && c > 0 ? r * fc + (c - 1) : EXT);
  };
  const edgeFaceB = (x) => {
    const cell = x >> 1;
    const r = (cell / cols) | 0, c = cell % cols;
    return canonFace(r < fr && c < fc ? r * fc + c : EXT);
  };

  // 0. Castle Wall blocks: White ('W') is strictly Inside (1), Black ('B') is strictly Outside (0)
  if (P.hasCastleWalls) {
    for (let k = 0; k < P.castle.length; k++) {
      const cw = P.castle[k];
      if (cw.wall === 'G') continue;
      if (cw.isExterior || cw.face < 0) {
        if (cw.wall === 'W') conflict = true;
        continue;
      }
      link(EXT, canonFace(cw.face), cw.wall === 'W' ? 1 : 0, buildGraph ? { kind: 'castleWall', cell: cw.cell, wall: cw.wall } : null);
    }
  }

  // 0b. Corral clues: 'I' is strictly Inside (1), 'O' is strictly Outside (0), 'G' may lie on either side
  if (P.hasCorral) {
    for (let k = 0; k < P.corral.length; k++) {
      const kr = P.corral[k];
      if (kr.side === 'G') continue;
      const isOut = kr.side === 'O';
      link(EXT, canonFace(kr.f), isOut ? 0 : 1, buildGraph ? { kind: isOut ? 'corralOutside' : 'corralInside', face: kr.f, n: kr.n } : null);
    }
  }

  // 0c. Inside / Outside face clues: IN = Inside (1), OUT = Outside (0)
  if (P.hasInout) {
    for (let k = 0; k < P.inout.length; k++) {
      const io = P.inout[k];
      link(EXT, canonFace(io.f), io.side === 'I' ? 1 : 0, buildGraph ? { kind: 'inoutAnchor', face: io.f, side: io.side } : null);
    }
  }

  // 0d. Known face colors in st.face (from prior shading deductions or validated player marks)
  if (st.face) {
    for (let f = 0; f < F; f++) {
      if (P.faceExterior?.[f]) continue;
      const fv = st.face[f];
      if (fv !== FACE_IN && fv !== FACE_OUT) continue;
      link(EXT, canonFace(f), fv === FACE_IN ? 1 : 0, buildGraph ? { kind: 'knownFace', face: f, side: fv } : null);
    }
  }

  // 1. Known loop segments (E_ON -> opposite) and crosses (E_OFF -> same)
  const dual = getDualEdges(P);
  const { ex, fa, fb, n: nDual } = dual;
  for (let i = 0; i < nDual; i++) {
    const x = ex[i];
    const ev = st.e[x];
    if (ev !== E_ON && ev !== E_OFF) continue;
    link(fa[i], fb[i], ev === E_ON ? 1 : 0, buildGraph ? { kind: ev === E_ON ? 'edgeOn' : 'edgeOff', edge: x } : null);
  }

  const clue = st.clue || P.clue;
  const whites = useClues ? (st.hasGray ? P.clueCells.filter((i) => clue[i] === WHITE) : P.whites) : [];
  const blacks = useClues ? (st.hasGray ? P.clueCells.filter((i) => clue[i] === BLACK) : P.blacks) : [];
  const grays = useClues && st.hasGray ? P.grays.filter((i) => clue[i] === GRAY) : [];
  const runSlither = Boolean(useSlither && P.hasSlither);
  const runBlockSlither = Boolean(useSlither && P.hasBlockSlither);
  const runCorridorElbow = Boolean(useClues && P.hasCorridorElbow);
  const variantStraight = [];
  const variantTurn = [];
  const variantDiagPairs = [];
  if (useClues) {
    for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
      const v = VARIANTS_CANONICAL[vi];
      if (!v.vertexParity || !v.active(P)) continue;
      const vp = v.vertexParity(P, st);
      if (!vp) continue;
      if (vp.straight) for (let i = 0; i < vp.straight.length; i++) variantStraight.push(vp.straight[i]);
      if (vp.turn) for (let i = 0; i < vp.turn.length; i++) variantTurn.push(vp.turn[i]);
      if (vp.diagPairs) for (let i = 0; i < vp.diagPairs.length; i++) variantDiagPairs.push(vp.diagPairs[i]);
    }
  }

  if (whites.length > 0) {
    // 2. White circles: both diagonal corner pairs have opposite parity
    for (let wi = 0; wi < whites.length; wi++) {
      const cell = whites[wi];
      const wr = (cell / cols) | 0, wc = cell % cols;
      const nw = canonFace(wr > 0 && wc > 0 ? (wr - 1) * fc + (wc - 1) : EXT);
      const ne = canonFace(wr > 0 && wc < fc ? (wr - 1) * fc + wc : EXT);
      const sw = canonFace(wr < fr && wc > 0 ? wr * fc + (wc - 1) : EXT);
      const se = canonFace(wr < fr && wc < fc ? wr * fc + wc : EXT);
      const reason = buildGraph ? { kind: 'whiteDiag', cell } : null;
      link(nw, se, 1, reason);
      link(ne, sw, 1, reason);
    }
  }

  if (variantStraight.length > 0) {
    // 2b. Variant vertices guaranteed to go straight (Mid-loop 'C', Shingoki white, etc.) -> diagonal opposite parity
    for (let k = 0; k < variantStraight.length; k++) {
      const vs = variantStraight[k];
      const mr = vs.r, mc = vs.c;
      const nw = canonFace(mr > 0 && mc > 0 ? (mr - 1) * fc + (mc - 1) : EXT);
      const ne = canonFace(mr > 0 && mc < fc ? (mr - 1) * fc + mc : EXT);
      const sw = canonFace(mr < fr && mc > 0 ? mr * fc + (mc - 1) : EXT);
      const se = canonFace(mr < fr && mc < fc ? mr * fc + mc : EXT);
      const reason = buildGraph ? vs.reason : null;
      link(nw, se, 1, reason);
      link(ne, sw, 1, reason);
    }
  }

  if (grays.length > 0) {
    // 2c. Unresolved gray circles whose remaining legal black turns all lie on one diagonal -> opposite parity on the other diagonal
    for (let gi = 0; gi < grays.length; gi++) {
      const cell = grays[gi];
      const gd = grayDiagParity(P, st, clue, cell, buildGraph);
      if (!gd) continue;
      const gr = (cell / cols) | 0, gc = cell % cols;
      const nw = canonFace(gr > 0 && gc > 0 ? (gr - 1) * fc + (gc - 1) : EXT);
      const ne = canonFace(gr > 0 && gc < fc ? (gr - 1) * fc + gc : EXT);
      const sw = canonFace(gr < fr && gc > 0 ? gr * fc + (gc - 1) : EXT);
      const se = canonFace(gr < fr && gc < fc ? gr * fc + gc : EXT);
      if (gd.nwse) link(nw, se, 1, gd.reasonNWSE);
      if (gd.nesw) link(ne, sw, 1, gd.reasonNESW);
    }
  }

  if (variantDiagPairs.length > 0) {
    // 2d. Variant single-diagonal opposite parity (e.g. Gray Shingoki diamonds with restricted turn quadrants)
    for (let k = 0; k < variantDiagPairs.length; k++) {
      const vd = variantDiagPairs[k];
      const vr = vd.r, vc = vd.c;
      const nw = canonFace(vr > 0 && vc > 0 ? (vr - 1) * fc + (vc - 1) : EXT);
      const ne = canonFace(vr > 0 && vc < fc ? (vr - 1) * fc + vc : EXT);
      const sw = canonFace(vr < fr && vc > 0 ? vr * fc + (vc - 1) : EXT);
      const se = canonFace(vr < fr && vc < fc ? vr * fc + vc : EXT);
      if (vd.nwse) link(nw, se, 1, buildGraph ? vd.reasonNWSE : null);
      if (vd.nesw) link(ne, sw, 1, buildGraph ? vd.reasonNESW : null);
    }
  }

  if (blacks.length > 0 || runSlither || runBlockSlither || runCorridorElbow || variantTurn.length > 0) {
    // 3. Black circles + Slitherlink face parity: iterate to fixed point so clues cross-pollinate on hybrids
    const forceBlackLeg = (bi, d) => {
      let changed = false;
      const e1 = P.ed[bi * 4 + d], e2 = P.ed2[bi * 4 + d], n1 = P.nb[bi * 4 + d];
      if (e1 < 0 || e2 < 0 || n1 < 0) { conflict = true; return false; }
      const reason = buildGraph ? { kind: 'blackLeg', cell: bi, dir: d } : null;
      if (link(edgeFaceA(e1), edgeFaceB(e1), 1, reason)) changed = true;
      if (link(edgeFaceA(e2), edgeFaceB(e2), 1, reason)) changed = true;
      const opp = P.ed[bi * 4 + (d ^ 2)];
      if (opp >= 0 && link(edgeFaceA(opp), edgeFaceB(opp), 0, reason)) changed = true;
      const ep1 = P.ed[n1 * 4 + ((d + 1) & 3)];
      if (ep1 >= 0 && link(edgeFaceA(ep1), edgeFaceB(ep1), 0, reason)) changed = true;
      const ep2 = P.ed[n1 * 4 + ((d + 3) & 3)];
      if (ep2 >= 0 && link(edgeFaceA(ep2), edgeFaceB(ep2), 0, reason)) changed = true;
      return changed;
    };

    const slitherCtx = (runSlither || runBlockSlither || runCorridorElbow) ? {
      EXT,
      canonFace,
      buildGraph,
      find,
      relate,
      link: (u, v, xor, reason) => link(u, v, xor, buildGraph ? reason : null),
      hasConflict: () => conflict,
      markConflict: () => { conflict = true; },
    } : null;

    let progress = true;
    while (progress && !conflict) {
      progress = false;
      if (runSlither && applySlitherParity(P, st, slitherCtx)) progress = true;
      if (!conflict && runBlockSlither && applyBlockSlitherParity(P, st, slitherCtx)) progress = true;
      if (!conflict && runCorridorElbow && applyCorridorElbowParity(P, st, slitherCtx)) progress = true;
      if (conflict) break;
      for (let k = 0; k < variantTurn.length; k++) {
        const vt = variantTurn[k];
        const gr = vt.r, gc = vt.c;
        const nw = canonFace(gr > 0 && gc > 0 ? (gr - 1) * fc + (gc - 1) : EXT);
        const ne = canonFace(gr > 0 && gc < fc ? (gr - 1) * fc + gc : EXT);
        const sw = canonFace(gr < fr && gc > 0 ? gr * fc + (gc - 1) : EXT);
        const se = canonFace(gr < fr && gc < fc ? gr * fc + gc : EXT);
        const d1 = relate(nw, se);
        const d2 = relate(ne, sw);
        if (d1 !== -1 && d2 === -1) {
          if (link(ne, sw, d1 ^ 1, buildGraph ? { kind: vt.kind, cell: vt.cell, sameKnown: d1 === 0, from: [nw, se] } : null)) progress = true;
        } else if (d2 !== -1 && d1 === -1) {
          if (link(nw, se, d2 ^ 1, buildGraph ? { kind: vt.kind, cell: vt.cell, sameKnown: d2 === 0, from: [ne, sw] } : null)) progress = true;
        } else if (d1 !== -1 && d2 !== -1 && (d1 ^ d2) !== 1) {
          conflict = true;
          break;
        }
      }
      if (conflict || !blacks.length) { if (conflict || !progress) break; continue; }
      for (let k = 0; k < blacks.length; k++) {
        const bi = blacks[k];
        const br = (bi / cols) | 0, bc = bi % cols;
        const nw = canonFace(br > 0 && bc > 0 ? (br - 1) * fc + (bc - 1) : EXT);
        const ne = canonFace(br > 0 && bc < fc ? (br - 1) * fc + bc : EXT);
        const sw = canonFace(br < fr && bc > 0 ? br * fc + (bc - 1) : EXT);
        const se = canonFace(br < fr && bc < fc ? br * fc + bc : EXT);

        // 3a. 3-to-1 diagonal law: relate(nw, se) ^ relate(ne, sw) === 1
        const d1 = relate(nw, se);
        const d2 = relate(ne, sw);
        if (d1 !== -1 && d2 === -1) {
          if (link(ne, sw, d1 ^ 1, buildGraph ? { kind: 'blackDiag', cell: bi, sameKnown: d1 === 0, from: [nw, se] } : null)) progress = true;
        } else if (d2 !== -1 && d1 === -1) {
          if (link(nw, se, d2 ^ 1, buildGraph ? { kind: 'blackDiag', cell: bi, sameKnown: d2 === 0, from: [ne, sw] } : null)) progress = true;
        } else if (d1 !== -1 && d2 !== -1 && (d1 ^ d2) !== 1) {
          conflict = true;
          break;
        }

        // 3b. Forced 2-step straight legs from proven ON or OFF exits around bi
        for (let d = 0; d < 4; d++) {
          const e1 = P.ed[bi * 4 + d], e2 = P.ed2[bi * 4 + d];
          if (e1 < 0 || e2 < 0) {
            if (forceBlackLeg(bi, d ^ 2)) progress = true;
            continue;
          }
          const rel1 = relate(edgeFaceA(e1), edgeFaceB(e1));
          if (rel1 === 1) {
            if (forceBlackLeg(bi, d)) progress = true;
          } else if (rel1 === 0) {
            if (forceBlackLeg(bi, d ^ 2)) progress = true;
          } else if (relate(edgeFaceA(e2), edgeFaceB(e2)) === 0) {
            if (forceBlackLeg(bi, d ^ 2)) progress = true;
          }
        }
        if (conflict) break;
      }
    }
  }

  return { EXT, F, find, compress, diff, relate, adj, conflict, edgeFaceA, edgeFaceB };
}

/**
 * Generation-guarded `stepCache` wrapper around fast (`buildGraph: false`) `buildFaceParity`.
 * Shares the basic DSU (slot 0) across `faceShade`/`shadePocket`/`shadeConnect`/`shadeConnectLinked`/etc.
 * and the clue DSU (slot 1) across `faceClue`/`faceSlither`/`shadeConnectClue` within one solver step.
 */
function getFastFaceParity(P, st, opts, useClues, useSlither) {
  const sc = opts && opts.stepCache;
  const effSlither = Boolean(useSlither && (P.hasSlither || P.hasBlockSlither || P.hasCorridorElbow));
  if (!useClues && !effSlither) {
    if (sc && sc.fpBasicGen === fpBasicGuard.current && fpBasicCached) return fpBasicCached;
    const fp = buildFaceParity(P, st, { buildGraph: false, useClues: false, useSlither: false, _slot: 0 });
    fpBasicCached = fp;
    const g = fpBasicGuard.bump();
    if (sc) sc.fpBasicGen = g;
    return fp;
  }
  if (sc && sc.fpClueGen === fpClueGuard.current && fpClueSlither === effSlither && fpClueCached) {
    return fpClueCached;
  }
  const fp = buildFaceParity(P, st, { buildGraph: false, useClues, useSlither: effSlither, _slot: 1 });
  fpClueCached = fp;
  fpClueSlither = effSlither;
  const g = fpClueGuard.bump();
  if (sc) sc.fpClueGen = g;
  return fp;
}

/** Build a single BFS shortest-path tree from `src`. */
function bfsTree(adj, src) {
  const V = adj.length;
  const prev = new Int32Array(V).fill(-1);
  const prevStep = new Array(V);
  prev[src] = src;
  const q = new Int32Array(V);
  let head = 0, tail = 0;
  q[tail++] = src;
  while (head < tail) {
    const u = q[head++];
    const list = adj[u];
    for (let i = 0; i < list.length; i++) {
      const step = list[i];
      const v = step.to;
      if (prev[v] !== -1) continue;
      prev[v] = u;
      prevStep[v] = { from: u, to: v, xor: step.xor, reason: step.reason, seq: step.seq };
      q[tail++] = v;
    }
  }
  return { prev, prevStep };
}

function extractPath(tree, src, dst) {
  if (src === dst) return [];
  if (tree.prev[dst] === -1) return null;
  const path = [];
  for (let cur = dst; cur !== src; cur = tree.prev[cur]) path.push(tree.prevStep[cur]);
  path.reverse();
  return path;
}

/** Shortest path in `adj` from `src` to `dst` with optional `maxDepth` and `maxSeq` cutoffs. */
function shortestPath(adj, src, dst, maxDepth = Infinity, maxSeq = Infinity) {
  if (src === dst) return [];
  if (maxDepth < 1) return null;
  const V = adj.length;
  if (bfsPrev.length < V) {
    bfsPrev = new Int32Array(V);
    bfsDist = new Int32Array(V);
    bfsQueue = new Int32Array(V);
  }
  bfsPrev.fill(-1, 0, V);
  const prevStep = new Array(V);
  bfsPrev[src] = src;
  bfsDist[src] = 0;
  let head = 0, tail = 0;
  bfsQueue[tail++] = src;
  while (head < tail) {
    const u = bfsQueue[head++];
    if (u === dst) break;
    const du = bfsDist[u];
    if (du >= maxDepth) continue;
    const list = adj[u];
    for (let i = 0; i < list.length; i++) {
      const step = list[i];
      if (step.seq >= maxSeq) continue;
      const v = step.to;
      if (bfsPrev[v] !== -1) continue;
      bfsPrev[v] = u;
      bfsDist[v] = du + 1;
      prevStep[v] = { from: u, to: v, xor: step.xor, reason: step.reason, seq: step.seq };
      if (v === dst) { head = tail; break; }
      bfsQueue[tail++] = v;
    }
  }
  if (bfsPrev[dst] === -1) return null;
  const path = [];
  for (let cur = dst; cur !== src; cur = bfsPrev[cur]) path.push(prevStep[cur]);
  path.reverse();
  return path;
}

const afDsu = createParityDSU();

/**
 * Compute Auto-Shade face colors (`0` blank, `FACE_IN`, `FACE_OUT`) into `dst` (either `st.face`
 * in-place or a read-only copy) using zero-allocation `createParityDSU`.
 */
function computeAutoFaceInto(P, st, dst) {
  const fr = P.rows - 1, fc = P.cols - 1;
  if (fr <= 0 || fc <= 0) return false;
  const F = fr * fc, EXT = F, V = F + 1;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  const srcFace = st.face;
  const e = st.e;

  afDsu.reset(V);
  let conflict = false;

  // 0. Static anchors (Castle Wall W/B, Corral I/O, Inside/Outside)
  if (P.hasCastleWalls) {
    const castle = P.castle;
    for (let k = 0; k < castle.length; k++) {
      const cw = castle[k];
      if (cw.wall === 'G') continue;
      if (cw.isExterior || cw.face < 0) {
        if (cw.wall === 'W') { conflict = true; break; }
        continue;
      }
      const cf = faceExt && faceExt[cw.face] ? EXT : (faceRep ? faceRep[cw.face] : cw.face);
      if (!afDsu.link(EXT, cf, cw.wall === 'W' ? 1 : 0)) { conflict = true; break; }
    }
  }
  if (!conflict && P.hasCorral) {
    const corral = P.corral;
    for (let k = 0; k < corral.length; k++) {
      const kr = corral[k];
      if (kr.side === 'G') continue;
      const cf = faceExt && faceExt[kr.f] ? EXT : (faceRep ? faceRep[kr.f] : kr.f);
      if (!afDsu.link(EXT, cf, kr.side === 'O' ? 0 : 1)) { conflict = true; break; }
    }
  }
  if (!conflict && P.hasInout) {
    const inout = P.inout;
    for (let k = 0; k < inout.length; k++) {
      const io = inout[k];
      const cf = faceExt && faceExt[io.f] ? EXT : (faceRep ? faceRep[io.f] : io.f);
      if (!afDsu.link(EXT, cf, io.side === 'I' ? 1 : 0)) { conflict = true; break; }
    }
  }

  // 1. Existing known st.face colors
  if (!conflict && srcFace) {
    for (let f = 0; f < F; f++) {
      const fv = srcFace[f];
      if (fv !== FACE_IN && fv !== FACE_OUT) continue;
      if (faceExt && faceExt[f]) continue;
      const cf = faceRep ? faceRep[f] : f;
      if (!afDsu.link(EXT, cf, fv === FACE_IN ? 1 : 0)) { conflict = true; break; }
    }
  }

  // 2. Known E_ON / E_OFF edges
  if (!conflict) {
    const dual = getDualEdges(P);
    const { ex, fa, fb, n } = dual;
    for (let i = 0; i < n; i++) {
      const ev = e[ex[i]];
      if (ev !== E_ON && ev !== E_OFF) continue;
      if (!afDsu.link(fa[i], fb[i], ev === E_ON ? 1 : 0)) { conflict = true; break; }
    }
  }

  if (conflict) return true;

  if (dst !== srcFace) {
    if (srcFace) dst.set(srcFace.length > F ? srcFace.subarray(0, F) : srcFace);
    else dst.fill(0);
  }
  const find = afDsu.find;
  const diff = afDsu.diff;
  if (faceExt || faceRep) {
    for (let f = 0; f < F; f++) {
      if (dst[f] !== 0 || (faceExt && faceExt[f])) continue;
      const cf = faceRep ? faceRep[f] : f;
      if (find(cf) === EXT) dst[f] = diff[cf] === 1 ? FACE_IN : FACE_OUT;
    }
  } else {
    for (let f = 0; f < F; f++) {
      if (dst[f] !== 0) continue;
      if (find(f) === EXT) dst[f] = diff[f] === 1 ? FACE_IN : FACE_OUT;
    }
  }
  return false;
}

/**
 * Propagate free Auto-Shade face colors in-place into `st.face` (border + variant anchors +
 * existing `st.face` across known `E_ON` / `E_OFF` edges and interior void holes).
 */
export function syncAutoFace(P, st, opts = null) {
  if (!st.face) return { conflict: false };
  const sc = opts && opts.stepCache;
  if (sc && sc.autoFaceSynced) return { conflict: Boolean(sc.autoFaceConflict) };
  const conflict = computeAutoFaceInto(P, st, st.face);
  if (sc) {
    sc.autoFaceSynced = true;
    sc.autoFaceConflict = conflict;
  }
  return { conflict };
}

/**
 * Read-only Auto-Shade view for rule finders (`findFaceParityCore`, `findClueShade`).
 * Never mutates `st.face`; reuses `st.face` in O(1) when already synced via `runFreeBookkeeping`.
 */
function getAutoFaceView(P, st, opts = null) {
  const sc = opts && opts.stepCache;
  if (sc && sc.autoFaceSynced && st.face) {
    return { conflict: Boolean(sc.autoFaceConflict), face: sc.autoFaceConflict ? null : st.face };
  }
  if (sc && sc._autoFaceView) return sc._autoFaceView;
  const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
  if (F === 0) return { conflict: false, face: null };
  const dst = new Uint8Array(F);
  const conflict = computeAutoFaceInto(P, st, dst);
  const res = { conflict, face: conflict ? null : dst };
  if (sc) sc._autoFaceView = res;
  return res;
}

/**
 * Fast O(dual.n) conflict check between explicit `st.face` shading and drawn/crossed edges `st.e`:
 * returns true if any E_ON edge separates two same-shaded faces or any E_OFF edge separates two
 * opposite-shaded faces (counting exterior EXT as FACE_OUT).
 */
export function hasFaceEdgeConflict(P, st) {
  if (!st.face || P.rows < 2 || P.cols < 2) return false;
  const face = st.face;
  const e = st.e;
  const dual = getDualEdges(P);
  const { ex, fa, fb, EXT, n } = dual;
  for (let i = 0; i < n; i++) {
    const ev = e[ex[i]];
    if (ev === E_UNKNOWN) continue;
    const u = fa[i], v = fb[i];
    if (u === EXT && v === EXT) continue;
    const cA = u === EXT ? FACE_OUT : face[u];
    const cB = v === EXT ? FACE_OUT : face[v];
    if (cA === 0 || cB === 0) continue;
    if (ev === E_ON && cA === cB) return true;
    if (ev === E_OFF && cA !== cB) return true;
  }
  return false;
}

/**
 * Corral-only free bookkeeping finder (`faceSameOff`): cross out any undecided edge separating two
 * directly adjacent squares that already carry the same explicit `st.face` side (or Outside and EXT).
 */
export function findFaceSameOff(P, st) {
  if (!P.hasCorral || !st.face || P.rows < 2 || P.cols < 2) return [];
  const face = st.face;
  const e = st.e;
  const dual = getDualEdges(P);
  const { ex, fa, fb, EXT, n } = dual;
  const sets = [];
  for (let i = 0; i < n; i++) {
    const x = ex[i];
    if (e[x] !== E_UNKNOWN) continue;
    const u = fa[i], v = fb[i];
    if (u === EXT && v === EXT) continue;
    const cA = u === EXT ? FACE_OUT : face[u];
    const cB = v === EXT ? FACE_OUT : face[v];
    if (cA !== 0 && cA === cB) sets.push(['e', x, E_OFF]);
  }
  return sets.length ? [{ sets, info: {} }] : [];
}

/**
 * Beginner rule (`faceBorder`): draw the loop fence on any undecided edge separating two directly
 * adjacent squares that already carry opposite explicit `st.face` sides (or an Inside square and EXT).
 */
export function findFaceBorder(P, st, opts = null) {
  if (!st.face || P.rows < 2 || P.cols < 2) return [];
  const fast = !!(opts && opts.fast);
  const face = st.face;
  const e = st.e;
  const dual = getDualEdges(P);
  const { ex, fa, fb, EXT, n } = dual;
  const out = [];
  for (let i = 0; i < n; i++) {
    const x = ex[i];
    if (e[x] !== E_UNKNOWN) continue;
    const u = fa[i], v = fb[i];
    if (u === EXT && v === EXT) continue;
    const cA = u === EXT ? FACE_OUT : face[u];
    const cB = v === EXT ? FACE_OUT : face[v];
    if (cA !== 0 && cB !== 0 && cA !== cB) {
      out.push({ sets: [['e', x, E_ON]], info: { edge: x, fA: u, fB: v, EXT, cA, cB } });
      if (fast) return out;
    }
  }
  return out;
}

const isClueParityReason = (k) => (
  k === 'slitherMod2' || k === 'slitherPair' || k === 'slitherCount' || k === 'slither33' || k === 'slitherDiag33'
  || k === 'slither0' || k === 'bsMod2' || k === 'bsCompForce' || k === 'bsOppPair' || k === 'bsCount'
  || k === 'blackLeg' || k.endsWith('Diag')
);

/** Annotate a `slitherMod2` / `slitherPair` proof step with its concrete premise (ownSides, chained, or shadedPair). */
function annotateMod2Premise(P, st, ctx, step, depth = 0) {
  const { adj, EXT, compress, diff, anchored, addReasonHighlights, recordFace } = ctx;
  const r = step.reason;
  if (!r || (r.kind !== 'slitherMod2' && r.kind !== 'slitherPair') || !r.from) return;
  const [u, v] = r.from;
  const fromXor = r.fromXor;
  if (u === v) {
    step.premise = { kind: 'sameNode', node: u };
    return;
  }
  if (P.faceEdges && r.face >= 0) {
    const fc = P.cols - 1;
    const sr = (r.face / fc) | 0, sc = r.face % fc;
    const f4 = r.face * 4;
    const nbFaces = [
      canonFaceOf(P, sr > 0 ? (sr - 1) * fc + sc : EXT),
      canonFaceOf(P, sc + 1 < fc ? sr * fc + sc + 1 : EXT),
      canonFaceOf(P, sr + 1 < P.rows - 1 ? (sr + 1) * fc + sc : EXT),
      canonFaceOf(P, sc > 0 ? sr * fc + sc - 1 : EXT),
    ];
    const onEdges = [];
    const offEdges = [];
    let matched = 0;
    for (let d = 0; d < 4; d++) {
      if (nbFaces[d] !== u && nbFaces[d] !== v) continue;
      const fx = P.faceEdges[f4 + d];
      if (fx < 0) continue;
      if (st.e[fx] === E_ON) { onEdges.push(fx); matched++; }
      else if (st.e[fx] === E_OFF) { offEdges.push(fx); matched++; }
    }
    if (matched === 2) {
      step.premise = { kind: 'ownSides', face: r.face, onEdges, offEdges };
      return;
    }
  }
  const pPath = shortestPath(adj, u, v, Infinity, step.seq);
  if (pPath && pPath.length === 2
    && pPath[0].to === canonFaceOf(P, r.face)
    && (pPath[0].reason.kind === 'edgeOn' || pPath[0].reason.kind === 'edgeOff')
    && (pPath[1].reason.kind === 'edgeOn' || pPath[1].reason.kind === 'edgeOff')) {
    const onEdges = [];
    const offEdges = [];
    for (const ps of pPath) {
      if (ps.reason.kind === 'edgeOn') onEdges.push(ps.reason.edge);
      else offEdges.push(ps.reason.edge);
    }
    step.premise = { kind: 'ownSides', face: r.face, onEdges, offEdges };
    return;
  }
  const clueSteps = pPath ? pPath.filter((ps) => isClueParityReason(ps.reason.kind)) : [];
  if (clueSteps.length > 0 && depth < 3) {
    for (const ps of clueSteps) {
      addReasonHighlights(ps.reason);
      if (ps.reason.kind === 'slitherMod2' || ps.reason.kind === 'slitherPair') annotateMod2Premise(P, st, ctx, ps, depth + 1);
    }
    step.premise = { kind: 'chained', u, v, fromXor, steps: clueSteps };
    return;
  }
  const anc = compress(u) === EXT;
  compress(v);
  if (anc && anchored) {
    recordFace(u, diff[u]);
    recordFace(v, diff[v]);
  }
  step.premise = { kind: 'shadedPair', u, v, fromXor, anchored: anc, parU: diff[u], parV: diff[v] };
}

/** Merge sibling 1-step slitherPair(1/3, fromXor=1) edge firings on the same clue square. */
function mergeOppPairSteps(P, out, isDirectOppPairStep) {
  const mergedOut = [];
  const oppPairGroup = new Map();
  for (let i = 0; i < out.length; i++) {
    const item = out[i];
    const info = item.info;
    let gKey = null;
    if (!info.faceOnly && info.chains && info.chains.length === 1) {
      const realSteps = info.chains[0].filter((s) => s.reason.kind !== 'knownFace');
      if (realSteps.length === 1) {
        const s0 = realSteps[0];
        const r = s0.reason;
        if (isDirectOppPairStep(s0)) {
          const cf = canonFaceOf(P, r.face);
          if (info.fA === cf || info.fB === cf) {
            const pr = s0.premise;
            const u = pr && pr.u !== undefined ? pr.u : r.from[0];
            const v = pr && pr.v !== undefined ? pr.v : r.from[1];
            const lo = u < v ? u : v, hi = u < v ? v : u;
            gKey = `${r.face}:${r.n}:${info.val}:${lo}:${hi}`;
          }
        }
      }
    }
    if (gKey && oppPairGroup.has(gKey)) {
      const first = oppPairGroup.get(gKey);
      first.sets.push(...item.sets);
      if (!first.info.edges) first.info.edges = [first.info.edge];
      first.info.edges.push(info.edge);
      first.info.edges.sort((a, b) => a - b);
      first.info.edge = first.info.edges[0];
      continue;
    }
    if (gKey) oppPairGroup.set(gKey, item);
    mergedOut.push(item);
  }
  return mergedOut;
}

/**
 * Shared finder for Inside/Outside dual-face parity.
 * - `useClues: false, anchoredOnly: true` -> `findFaceShade` (exact match to Auto-Shade: border-anchored lines & X's only)
 * - `useClues: true, anchoredOnly: false` -> `findFaceClue` / `findFaceSlither`
 *   When `st.face` is tracked and anchored deductions exist, emits first-class face-shading moves
 *   `['f', face, FACE_IN|FACE_OUT]` for the first newly deduced square(s) along the proof chain;
 *   otherwise emits edge moves `['e', x, E_ON|E_OFF]` directly (unanchored Side A/B or fallback).
 */
function findFaceParityCore(P, st, opts, { useClues, useSlither = false, anchoredOnly, maxClueCount = Infinity, minClueCount = 0 }) {
  const fast = !!(opts && opts.fast);
  if (fast && minClueCount > 0) return [];
  const cache = !fast && opts && opts.stepCache ? opts.stepCache : null;
  const cacheKey = useClues ? (useSlither ? '_fpSlitherRes' : '_fpClueRes') : null;
  const filterRes = (res) => {
    if (!res) return [];
    const { faceOut, edgeOut } = res;
    if (maxClueCount === Infinity && minClueCount === 0) return faceOut.length ? faceOut : edgeOut;
    const match = (c) => {
      const cc = c.info.clueCount ?? 0;
      return cc <= maxClueCount && cc >= minClueCount;
    };
    const fHit = faceOut.filter(match);
    if (fHit.length) return fHit;
    return edgeOut.filter(match);
  };
  if (cache && cacheKey && cache[cacheKey] !== undefined) {
    return filterRes(cache[cacheKey]);
  }
  const autoFace = useClues && st.face ? getAutoFaceView(P, st, opts).face : null;
  let fp = getFastFaceParity(P, st, opts, useClues, useSlither);
  if (fp.conflict || fp.F === 0) {
    if (useSlither && opts && opts.stepCache) opts.stepCache.faceSlitherEmpty = true;
    if (cache && cacheKey) cache[cacheKey] = null;
    return [];
  }
  const { EXT, relate } = fp;
  let { compress, diff } = fp;
  const emitFaces = Boolean(useClues && st.face && autoFace);
  const dual = getDualEdges(P);
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;
  const holeList = P.hasVoids ? P.holeList : null;
  const expandFaceSets = (facePairs) => expandFaceSetsFor(P, facePairs);

  if (fast) {
    const out = [];
    const seenF = emitFaces ? new Set() : null;
    for (let k = 0; k < dual.n; k++) {
      const x = dual.ex[k];
      if (st.e[x] !== E_UNKNOWN) continue;
      const fA = dual.fa[k], fB = dual.fb[k];
      const rel = relate(fA, fB);
      if (rel === -1) continue;
      const anc = compress(fA) === EXT;
      if (anchoredOnly && !anc) continue;
      if (emitFaces && anc) {
        const unsh = [];
        if (fA !== EXT && autoFace[fA] === 0 && !seenF.has(fA)) { seenF.add(fA); unsh.push({ f: fA, par: diff[fA] }); }
        if (fB !== EXT && autoFace[fB] === 0 && !seenF.has(fB)) { seenF.add(fB); unsh.push({ f: fB, par: diff[fB] }); }
        if (unsh.length) {
          out.push({ sets: expandFaceSets(unsh), info: { faceOnly: true, anchored: true } });
          continue;
        }
      }
      out.push({ sets: [['e', x, rel === 1 ? E_ON : E_OFF]], info: { edge: x, val: rel === 1 ? E_ON : E_OFF } });
    }
    if (useSlither && !out.length && opts && opts.stepCache) opts.stepCache.faceSlitherEmpty = true;
    return out;
  }

  // First collect forced edges using zero-allocation DSU so we skip graph construction & BFS when nothing is forced
  const hits = [];
  let anyAnchored = false;
  for (let k = 0; k < dual.n; k++) {
    const x = dual.ex[k];
    if (st.e[x] !== E_UNKNOWN) continue;
    const fA = dual.fa[k], fB = dual.fb[k];
    const rel = relate(fA, fB);
    if (rel === -1) continue;
    const rootA = compress(fA);
    const parA = diff[fA];
    const anchored = rootA === EXT;
    if (anchoredOnly && !anchored) continue;
    if (anchored) anyAnchored = true;
    hits.push({ x, fA, fB, rel, anchored, parA });
  }
  if (!hits.length) {
    if (useSlither && opts && opts.stepCache) opts.stepCache.faceSlitherEmpty = true;
    if (cache && cacheKey) cache[cacheKey] = null;
    return [];
  }

  // Build the proof graph lazily only when at least one forced edge exists
  fp = buildFaceParity(P, st, { buildGraph: true, useClues, useSlither });
  ({ compress, diff } = fp);
  const adj = fp.adj;

  // One single BFS from EXT serves ALL anchored edges
  const extTree = anyAnchored ? bfsTree(adj, EXT) : null;
  const canonOf = (f) => canonFaceOf(P, f);
  const out = [];
  const faceOutByKey = emitFaces && anyAnchored ? new Map() : null;
  const isDirectOppPairStep = (s) => (
    s && s.reason && s.reason.kind === 'slitherPair'
    && s.reason.fromXor === 1 && (s.reason.n === 1 || s.reason.n === 3)
  );

  for (let hi = 0; hi < hits.length; hi++) {
    const { x, fA, fB, rel, anchored: hitAnchored, parA } = hits[hi];
    let anchored = hitAnchored;
    const val = rel === 1 ? E_ON : E_OFF;

    let chains;
    const facesIn = [];
    const facesOut = [];
    const seenFace = new Set();
    const recordFace = (f, par) => {
      if (f === EXT || seenFace.has(f)) return;
      seenFace.add(f);
      const hid = faceHoleId ? faceHoleId[f] : -1;
      if (hid >= 0) {
        for (const hf of holeList[hid]) {
          seenFace.add(hf);
          if (par === 1) facesIn.push(hf);
          else facesOut.push(hf);
        }
        return;
      }
      if (par === 1) facesIn.push(f);
      else facesOut.push(f);
    };

    // A 1 or 3 with two opposite-side neighbors directly forces its other two edges (E_OFF / E_ON)
    // regardless of anchoring — keep it as a direct edge move rather than an indirect face-shading step.
    let directOppEdge = false;
    if (anchored) {
      const direct1 = shortestPath(adj, fA, fB, 1);
      if (direct1 && direct1.length === 1 && isDirectOppPairStep(direct1[0])) {
        const cf = canonOf(direct1[0].reason.face);
        if (fA === cf || fB === cf) {
          chains = [direct1];
          anchored = false;
          directOppEdge = true;
        }
      }
    }
    if (!directOppEdge) {
      if (anchored) {
        const pA = extractPath(extTree, EXT, fA) || [];
        const pB = extractPath(extTree, EXT, fB) || [];
        const [near, far, pNear, pFar] = pA.length <= pB.length
          ? [fA, fB, pA, pB]
          : [fB, fA, pB, pA];
        const direct = pFar.length > 1 ? shortestPath(adj, near, far, pFar.length - 1) : null;
        chains = direct ? [pNear, direct] : [pA, pB];
      } else {
        const direct = shortestPath(adj, fA, fB) || [];
        chains = [direct];
      }
    }

    // For anchored clue deductions with st.face enabled, find the first newly deduced unshaded face(s)
    // along the proof chain and emit a clean "shade square(s) Inside/Outside" step instead of bundling
    // multi-square chains with the final edge move.
    let faceTarget = null;
    if (faceOutByKey && anchored) {
      let firstStep = null;
      let prefixChain = null;
      for (const ch of chains) {
        for (let si = 0; si < ch.length; si++) {
          const s = ch[si];
          if (s.to !== EXT && autoFace[s.to] === 0 && s.reason.kind !== 'knownFace') {
            firstStep = s;
            // Keep only non-knownFace steps up to and including firstStep
            prefixChain = ch.slice(0, si + 1).filter((stStep) => stStep.reason.kind !== 'knownFace');
            break;
          }
        }
        if (firstStep) break;
      }
      if (firstStep && !(isDirectOppPairStep(firstStep)
        && (firstStep.from === canonOf(firstStep.reason.face) || firstStep.to === canonOf(firstStep.reason.face)))) {
        compress(firstStep.to);
        const targetPairs = [{ f: firstStep.to, par: diff[firstStep.to] }];
        // Group simultaneous sibling faces proven by the exact same rule firing (e.g. a 2 forcing both remaining neighbors)
        const srcAdj = adj[firstStep.from];
        for (let ai = 0; ai < srcAdj.length; ai++) {
          const e2 = srcAdj[ai];
          if (e2.reason !== firstStep.reason) continue;
          const f2 = e2.to;
          if (f2 === EXT || f2 === firstStep.to || autoFace[f2] !== 0) continue;
          if (compress(f2) !== EXT) continue;
          targetPairs.push({ f: f2, par: diff[f2] });
        }
        targetPairs.sort((a, b) => a.f - b.f);
        faceTarget = { targetPairs, prefixChain };
        chains = [prefixChain];
      }
    }

    // Record premise shading faces for visual overlays
    if (faceTarget) {
      for (const s of faceTarget.prefixChain) {
        if (s.from !== EXT && compress(s.from) === EXT) recordFace(s.from, diff[s.from]);
      }
    } else if (anchored) {
      for (const ch of chains) {
        let curP = ch.length && ch[0].from === EXT ? 0 : (ch.length && compress(ch[0].from) === EXT ? diff[ch[0].from] : 0);
        for (const s of ch) { curP ^= s.xor; recordFace(s.to, curP); }
      }
      recordFace(fA, parA);
      recordFace(fB, parA ^ rel);
    } else {
      let curP = 1; // assign fA -> group A (shown in teal), flip along chain
      recordFace(fA, curP);
      for (const s of chains[0]) { curP ^= s.xor; recordFace(s.to, curP); }
    }

    const clues = [];
    const seenClue = new Set();
    const slitherFaces = [];
    const seenSlFace = new Set();
    const seenBlockIdx = new Set();
    let clueCount = 0;
    const addReasonHighlights = (reason) => {
      if (!reason || reason.kind === 'knownFace') return;
      if (reason.cell !== undefined && !seenClue.has(reason.cell)) {
        seenClue.add(reason.cell);
        clues.push(reason.cell);
        clueCount++;
      }
      if (reason.blockIdx !== undefined && P.bsBlocks && P.bsBlocks[reason.blockIdx]) {
        if (!seenBlockIdx.has(reason.blockIdx)) {
          seenBlockIdx.add(reason.blockIdx);
          clueCount++;
        }
        const bf = P.bsBlocks[reason.blockIdx].faces;
        for (let i = 0; i < bf.length; i++) {
          if (!seenSlFace.has(bf[i])) {
            seenSlFace.add(bf[i]);
            slitherFaces.push(bf[i]);
          }
        }
      } else if (reason.face !== undefined && !seenSlFace.has(reason.face)) {
        seenSlFace.add(reason.face);
        slitherFaces.push(reason.face);
        clueCount++;
      }
      if (reason.face2 !== undefined && !seenSlFace.has(reason.face2)) {
        seenSlFace.add(reason.face2);
        slitherFaces.push(reason.face2);
        clueCount++;
      }
    };
    const premiseCtx = { adj, EXT, compress, diff, anchored, addReasonHighlights, recordFace };
    for (const ch of chains) {
      for (const s of ch) {
        addReasonHighlights(s.reason);
        if (s.reason.kind === 'slitherMod2' || s.reason.kind === 'slitherPair') annotateMod2Premise(P, st, premiseCtx, s, 0);
      }
    }
    const countStepHops = (s) => {
      if (s.reason.kind === 'knownFace') return 0;
      let n = 1;
      if (s.premise && s.premise.kind === 'chained' && s.premise.steps) {
        for (const ps of s.premise.steps) n += countStepHops(ps);
      }
      return n;
    };
    const hops = chains.reduce((acc, c) => acc + c.reduce((a, s) => a + countStepHops(s), 0), 0);

    if (faceTarget) {
      const sets = expandFaceSets(faceTarget.targetPairs);
      const key = sets.map(([, fi, fv]) => `${fi}:${fv}`).join(',');
      const ch0 = chains[0];
      const startPar = ch0 && ch0.length && ch0[0].from !== EXT
        ? (compress(ch0[0].from), diff[ch0[0].from])
        : 0;
      const cand = {
        sets,
        info: {
          faceOnly: true,
          targetFaces: faceTarget.targetPairs,
          startPar,
          edge: x,
          val,
          fA,
          fB,
          EXT,
          anchored: true,
          parA,
          parB: parA ^ rel,
          chains,
          hops,
          clueCount,
          clues,
          slitherFaces,
          facesIn,
          facesOut,
          shadeOnly: false,
        },
      };
      const prev = faceOutByKey.get(key);
      if (!prev || cand.info.clueCount < prev.info.clueCount
        || (cand.info.clueCount === prev.info.clueCount && cand.info.hops < prev.info.hops)) {
        faceOutByKey.set(key, cand);
      }
      continue;
    }

    out.push({
      sets: [['e', x, val]],
      info: {
        edge: x,
        val,
        fA,
        fB,
        EXT,
        anchored,
        parA: anchored ? parA : 1,
        parB: anchored ? (parA ^ rel) : (1 ^ rel),
        chains,
        hops,
        clueCount,
        clues,
        slitherFaces,
        facesIn,
        facesOut,
        shadeOnly: !useClues,
      },
    });
  }

  const faceOut = faceOutByKey && faceOutByKey.size > 0 ? [...faceOutByKey.values()] : [];
  if (faceOut.length) {
    faceOut.sort((a, b) => (
      a.info.clueCount - b.info.clueCount
      || a.info.hops - b.info.hops
      || b.sets.length - a.sets.length
      || a.sets[0][1] - b.sets[0][1]
    ));
  }

  const mergedOut = mergeOppPairSteps(P, out, isDirectOppPairStep);

  mergedOut.sort((a, b) => (
    a.info.clueCount - b.info.clueCount
    || a.info.hops - b.info.hops
    || (b.info.anchored ? 1 : 0) - (a.info.anchored ? 1 : 0)
    || a.info.edge - b.info.edge
  ));
  const res = { faceOut, edgeOut: mergedOut };
  if (cache && cacheKey) cache[cacheKey] = res;
  return filterRes(res);
}

/** Basic Auto-Shade parity: edges flanked by two border-anchored squares already shaded via lines & X's. */
export function findFaceShade(P, st, opts = null) {
  return findFaceParityCore(P, st, opts, { useClues: false, anchoredOnly: true });
}

/**
 * Direct 1-hop anchored clue shading (`clueShade`):
 * Deduces and shades individual unshaded squares directly from already-known `st.face` / board border via:
 *   1. Straight-through diagonals (white Masyu circle, Mid-loop vertex dot, white Shingoki diamond, straight Detour dot)
 *   2. 3-to-1 turning corners with 3 known corners (black Masyu circle, dark Shingoki diamond, Geradeweg 1, turning Detour dot)
 *   3. Direct Slitherlink shading (`slither0`, `slitherCount`, anchored `slitherPair` — including 1/3 with opposite-shade neighbors)
 * Prioritizes squares that immediately force an undecided edge, then squares touching an undecided edge and/or another clue.
 */
export function findClueShade(P, st, opts = null) {
  if (!st.face) return [];
  const { rows, cols, ed } = P;
  const fr = rows - 1, fc = cols - 1;
  if (fr <= 0 || fc <= 0) return [];
  const fast = !!(opts && opts.fast);
  const afv = getAutoFaceView(P, st, opts);
  if (afv.conflict || !afv.face) return [];
  const autoFace = afv.face;

  const F = fr * fc;
  const EXT = F;
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;
  const holeList = P.hasVoids ? P.holeList : null;
  const canonFace = (f) => canonFaceOf(P, f);
  const faceAt = (r, c) => (r >= 0 && r < fr && c >= 0 && c < fc ? canonFace(r * fc + c) : EXT);
  const knownPar = (cf) => (cf === EXT ? 0 : (autoFace[cf] === FACE_IN ? 1 : (autoFace[cf] === FACE_OUT ? 0 : -1)));

  const expandFaceSets = (targetPairs) => expandFaceSetsFor(P, targetPairs);

  const vertexVariants = !fast ? VARIANTS_CANONICAL.filter((v) => v.hasVertexClueAt && v.active(P)) : null;
  const hasOtherVertexClue = (v, srcCell) => {
    if (v === srcCell) return false;
    if (P.clue[v] !== 0) return true;
    for (let i = 0; i < vertexVariants.length; i++) {
      if (vertexVariants[i].hasVertexClueAt(P, v)) return true;
    }
    return false;
  };
  const hasFaceClue = (hf, srcFace) => (
    hf !== srcFace && (
      (P.hasSlither && P.slitherAt[hf] >= 0)
      || (P.hasCorral && P.corralAt[hf] >= 0)
    )
  );
  const scorePriority = (targetPairs, srcCell, srcFace) => {
    let best = 3;
    const { e } = st;
    for (let ti = 0; ti < targetPairs.length; ti++) {
      const cf = targetPairs[ti].f;
      const hid = faceHoleId ? faceHoleId[cf] : -1;
      const group = hid >= 0 ? holeList[hid] : [cf];
      let immediate = false;
      let unkEdge = false;
      let otherClue = false;
      for (let gi = 0; gi < group.length; gi++) {
        const hf = group[gi];
        const r = (hf / fc) | 0, c = hf % fc;
        if (hasFaceClue(hf, srcFace)) otherClue = true;
        const corners = [r * cols + c, r * cols + c + 1, (r + 1) * cols + c + 1, (r + 1) * cols + c];
        for (let k = 0; k < 4 && !otherClue; k++) {
          if (hasOtherVertexClue(corners[k], srcCell)) otherClue = true;
        }
        const bEdges = [
          ed[(r * cols + c) * 4 + 1],
          ed[(r * cols + c + 1) * 4 + 2],
          ed[((r + 1) * cols + c) * 4 + 1],
          ed[(r * cols + c) * 4 + 2],
        ];
        const bNbs = [faceAt(r - 1, c), faceAt(r, c + 1), faceAt(r + 1, c), faceAt(r, c - 1)];
        for (let d = 0; d < 4; d++) {
          const bx = bEdges[d];
          const nb = bNbs[d];
          if (nb !== EXT && nb !== srcFace && P.hasSlither && P.slitherAt[nb] >= 0) otherClue = true;
          if (bx >= 0 && e[bx] === E_UNKNOWN) {
            unkEdge = true;
            if (knownPar(nb) !== -1) immediate = true;
          }
        }
      }
      const p = immediate ? 0 : (unkEdge && otherClue ? 1 : ((unkEdge || otherClue) ? 2 : 3));
      if (p < best) best = p;
      if (best === 0) break;
    }
    return best;
  };

  const byKey = fast ? null : new Map();
  const fastOut = fast ? [] : null;

  const emitCand = ({ targetPairs, steps, startPar, clues = [], slitherFaces = [], premiseFaces = [], srcCell = -1, srcFace = -1 }) => {
    targetPairs.sort((a, b) => a.f - b.f);
    const sets = expandFaceSets(targetPairs);
    if (!sets.length) return false;
    if (fast) {
      fastOut.push({ sets, info: { faceOnly: true, anchored: true } });
      return true;
    }
    const prio = scorePriority(targetPairs, srcCell, srcFace);
    const key = sets.map(([, fi, fv]) => `${fi}:${fv}`).join(',');
    const prev = byKey.get(key);
    if (prev && prev._prio <= prio) return false;

    const facesIn = [], facesOut = [], seenF = new Set();
    const recordFace = (f, par) => {
      if (f === EXT || seenF.has(f)) return;
      seenF.add(f);
      const hid = faceHoleId ? faceHoleId[f] : -1;
      if (hid >= 0) {
        const grp = holeList[hid];
        for (let i = 0; i < grp.length; i++) {
          seenF.add(grp[i]);
          if (par === 1) facesIn.push(grp[i]); else facesOut.push(grp[i]);
        }
        return;
      }
      if (par === 1) facesIn.push(f); else facesOut.push(f);
    };
    for (let i = 0; i < premiseFaces.length; i++) {
      const pf = premiseFaces[i];
      const par = knownPar(pf);
      if (par >= 0) recordFace(pf, par);
    }

    byKey.set(key, {
      _prio: prio,
      sets,
      info: {
        faceOnly: true,
        targetFaces: targetPairs,
        startPar,
        edge: -1,
        val: E_OFF,
        fA: targetPairs[0].f,
        fB: EXT,
        EXT,
        anchored: true,
        parA: targetPairs[0].par,
        parB: 0,
        chains: [steps],
        hops: 1,
        clues,
        slitherFaces,
        facesIn,
        facesOut,
        shadeOnly: false,
      },
    });
    return true;
  };

  // 1. Straight-through diagonals (white Masyu circle, Mid-loop vertex dot, white Shingoki, straight Detour, restricted gray circles/diamonds)
  const clue = st.clue || P.clue;
  const whites = st.hasGray ? P.clueCells.filter((i) => clue[i] === WHITE) : P.whites;
  const blacks = st.hasGray ? P.clueCells.filter((i) => clue[i] === BLACK) : P.blacks;
  const grays = st.hasGray ? P.grays.filter((i) => clue[i] === GRAY) : [];
  const variantStraight = [];
  const variantTurn = [];
  const variantDiagPairs = [];
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const v = VARIANTS_CANONICAL[vi];
    if (!v.vertexParity || !v.active(P)) continue;
    const vp = v.vertexParity(P, st);
    if (!vp) continue;
    if (vp.straight) for (let i = 0; i < vp.straight.length; i++) variantStraight.push(vp.straight[i]);
    if (vp.turn) for (let i = 0; i < vp.turn.length; i++) variantTurn.push(vp.turn[i]);
    if (vp.diagPairs) for (let i = 0; i < vp.diagPairs.length; i++) variantDiagPairs.push(vp.diagPairs[i]);
  }

  const checkDiagPair = (a, b, cell, reason) => {
    const pa = knownPar(a), pb = knownPar(b);
    if (pa >= 0 && pb === -1 && b !== EXT) {
      if (emitCand({
        targetPairs: [{ f: b, par: pa ^ 1 }],
        steps: [{ from: a, to: b, xor: 1, reason }],
        startPar: pa,
        clues: [cell],
        premiseFaces: [a],
        srcCell: cell,
      }) && fast) return true;
    } else if (pb >= 0 && pa === -1 && a !== EXT) {
      if (emitCand({
        targetPairs: [{ f: a, par: pb ^ 1 }],
        steps: [{ from: b, to: a, xor: 1, reason }],
        startPar: pb,
        clues: [cell],
        premiseFaces: [b],
        srcCell: cell,
      }) && fast) return true;
    }
    return false;
  };

  const checkStraight = (r, c, cell, reason) => {
    const nw = faceAt(r - 1, c - 1), ne = faceAt(r - 1, c), sw = faceAt(r, c - 1), se = faceAt(r, c);
    if (checkDiagPair(nw, se, cell, reason)) return true;
    if (checkDiagPair(ne, sw, cell, reason)) return true;
    return false;
  };

  for (let i = 0; i < whites.length; i++) {
    const cell = whites[i];
    if (checkStraight((cell / cols) | 0, cell % cols, cell, { kind: 'whiteDiag', cell })) return fastOut;
  }
  for (let i = 0; i < variantStraight.length; i++) {
    const vs = variantStraight[i];
    if (checkStraight(vs.r, vs.c, vs.cell, vs.reason)) return fastOut;
  }
  for (let i = 0; i < grays.length; i++) {
    const cell = grays[i];
    const gd = grayDiagParity(P, st, clue, cell, !fast);
    if (!gd) continue;
    const gr = (cell / cols) | 0, gc = cell % cols;
    const nw = faceAt(gr - 1, gc - 1), ne = faceAt(gr - 1, gc), sw = faceAt(gr, gc - 1), se = faceAt(gr, gc);
    if (gd.nwse && checkDiagPair(nw, se, cell, gd.reasonNWSE)) return fastOut;
    if (gd.nesw && checkDiagPair(ne, sw, cell, gd.reasonNESW)) return fastOut;
  }
  for (let i = 0; i < variantDiagPairs.length; i++) {
    const vd = variantDiagPairs[i];
    const nw = faceAt(vd.r - 1, vd.c - 1), ne = faceAt(vd.r - 1, vd.c), sw = faceAt(vd.r, vd.c - 1), se = faceAt(vd.r, vd.c);
    if (vd.nwse && checkDiagPair(nw, se, vd.cell, vd.reasonNWSE)) return fastOut;
    if (vd.nesw && checkDiagPair(ne, sw, vd.cell, vd.reasonNESW)) return fastOut;
  }

  // 2. 3-to-1 turning corners with 3 known corners (black Masyu, dark Shingoki, Geradeweg 1, turning Detour)
  const checkTurn = (r, c, cell, kind) => {
    const corners = [faceAt(r - 1, c - 1), faceAt(r - 1, c), faceAt(r, c), faceAt(r, c - 1)];
    let unkIdx = -1, unkCnt = 0;
    const pars = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const pk = knownPar(corners[k]);
      pars[k] = pk;
      if (pk === -1) { unkIdx = k; unkCnt++; }
    }
    if (unkCnt !== 1) return false;
    const dst = corners[unkIdx];
    if (dst === EXT) return false;
    const oppIdx = (unkIdx + 2) & 3;
    const uIdx = (unkIdx + 1) & 3;
    const vIdx = (unkIdx + 3) & 3;
    const opp = corners[oppIdx], u = corners[uIdx], v = corners[vIdx];
    const parOpp = pars[oppIdx], parU = pars[uIdx], parV = pars[vIdx];
    const dstPar = parOpp ^ parU ^ parV ^ 1;
    const reason = { kind, cell, sameKnown: parU === parV, from: [u, v] };
    return emitCand({
      targetPairs: [{ f: dst, par: dstPar }],
      steps: [{ from: opp, to: dst, xor: dstPar ^ parOpp, reason }],
      startPar: parOpp,
      clues: [cell],
      premiseFaces: [opp, u, v],
      srcCell: cell,
    }) && fast;
  };

  for (let i = 0; i < blacks.length; i++) {
    const cell = blacks[i];
    if (checkTurn((cell / cols) | 0, cell % cols, cell, 'blackDiag')) return fastOut;
  }
  for (let i = 0; i < variantTurn.length; i++) {
    const vt = variantTurn[i];
    if (checkTurn(vt.r, vt.c, vt.cell, vt.kind)) return fastOut;
  }

  // 3. Direct Slitherlink shading: slither0, slitherCount, and anchored slitherPair
  if (P.hasSlither) {
    for (let k = 0; k < P.slither.length; k++) {
      const sc = P.slither[k];
      const { r, c, n } = sc;
      const f = canonFace(sc.f);
      const nbs = [faceAt(r - 1, c), faceAt(r, c + 1), faceAt(r + 1, c), faceAt(r, c - 1)];
      const parF = knownPar(f);
      const parN = [knownPar(nbs[0]), knownPar(nbs[1]), knownPar(nbs[2]), knownPar(nbs[3])];

      if (n === 0) {
        let src = parF >= 0 ? f : -1;
        let srcPar = parF;
        if (src < 0) {
          for (let d = 0; d < 4; d++) {
            if (parN[d] >= 0) { src = nbs[d]; srcPar = parN[d]; break; }
          }
        }
        if (src < 0) continue;
        const targets = [];
        const seenT = new Set();
        const tryAdd = (cf) => {
          if (cf !== EXT && knownPar(cf) === -1 && !seenT.has(cf)) {
            seenT.add(cf);
            targets.push({ f: cf, par: srcPar });
          }
        };
        tryAdd(f);
        for (let d = 0; d < 4; d++) tryAdd(nbs[d]);
        if (!targets.length) continue;
        const reason = { kind: 'slither0', face: sc.f };
        if (emitCand({
          targetPairs: targets,
          steps: [{ from: src, to: targets[0].f, xor: 0, reason }],
          startPar: srcPar,
          slitherFaces: [sc.f],
          premiseFaces: [src],
          srcFace: sc.f,
        }) && fast) return fastOut;
        continue;
      }

      const inNbs = [], outNbs = [], unkNbs = [];
      const seenUnk = new Set();
      for (let d = 0; d < 4; d++) {
        if (parN[d] === 1) inNbs.push(nbs[d]);
        else if (parN[d] === 0) outNbs.push(nbs[d]);
        else if (nbs[d] !== EXT && !seenUnk.has(nbs[d])) { seenUnk.add(nbs[d]); unkNbs.push(nbs[d]); }
      }

      // 3a. slitherCount when the numbered square itself is already shaded
      if (parF >= 0 && unkNbs.length > 0) {
        const same = parF === 1 ? inNbs.length : outNbs.length;
        const opp = parF === 1 ? outNbs.length : inNbs.length;
        if (opp <= n && same <= 4 - n) {
          if (opp === n) {
            const targets = unkNbs.map((u) => ({ f: u, par: parF }));
            const reason = { kind: 'slitherCount', face: sc.f, n, mode: 'done' };
            if (emitCand({
              targetPairs: targets,
              steps: [{ from: f, to: targets[0].f, xor: 0, reason }],
              startPar: parF,
              slitherFaces: [sc.f],
              premiseFaces: [f, ...(parF === 1 ? outNbs : inNbs)],
              srcFace: sc.f,
            }) && fast) return fastOut;
          } else if (same === 4 - n) {
            const dstPar = parF ^ 1;
            const targets = unkNbs.map((u) => ({ f: u, par: dstPar }));
            const reason = { kind: 'slitherCount', face: sc.f, n, mode: 'fill' };
            if (emitCand({
              targetPairs: targets,
              steps: [{ from: f, to: targets[0].f, xor: 1, reason }],
              startPar: parF,
              slitherFaces: [sc.f],
              premiseFaces: [f, ...(parF === 1 ? inNbs : outNbs)],
              srcFace: sc.f,
            }) && fast) return fastOut;
          }
        }
      }

      // 3b. Anchored slitherPair: 2 same-shade neighbors around a 2 force the remaining neighbor(s) opposite
      if (n === 2 && unkNbs.length > 0 && (inNbs.length === 2 || outNbs.length === 2) && inNbs.length <= 2 && outNbs.length <= 2) {
        const pair = inNbs.length === 2 ? inNbs : outNbs;
        const pPar = inNbs.length === 2 ? 1 : 0;
        const dstPar = pPar ^ 1;
        const u = pair[0], v = pair[1];
        const anchor = v === EXT ? v : u;
        const targets = unkNbs.map((w) => ({ f: w, par: dstPar }));
        const reason = { kind: 'slitherPair', face: sc.f, n: 2, from: [u, v], fromXor: 0 };
        const premise = u === v
          ? { kind: 'sameNode', node: u }
          : { kind: 'shadedPair', u, v, fromXor: 0, anchored: true, parU: pPar, parV: pPar };
        if (emitCand({
          targetPairs: targets,
          steps: [{ from: anchor, to: targets[0].f, xor: 1, reason, premise }],
          startPar: pPar,
          slitherFaces: [sc.f],
          premiseFaces: [u, v],
          srcFace: sc.f,
        }) && fast) return fastOut;
      }

      // 3c. Anchored slitherPair: 2+ same-shade neighbors around a 1 or 3 pin the numbered square itself
      if ((n === 1 || n === 3) && parF === -1 && f !== EXT && (inNbs.length >= 2 || outNbs.length >= 2)) {
        const pair = inNbs.length >= 2 ? inNbs : outNbs;
        const pPar = inNbs.length >= 2 ? 1 : 0;
        const wantXor = n === 3 ? 1 : 0;
        const dstPar = pPar ^ wantXor;
        const u = pair[0], v = pair[1];
        const anchor = v === EXT ? v : u;
        const reason = { kind: 'slitherPair', face: sc.f, n, from: [u, v], fromXor: 0 };
        const premise = u === v
          ? { kind: 'sameNode', node: u }
          : { kind: 'shadedPair', u, v, fromXor: 0, anchored: true, parU: pPar, parV: pPar };
        if (emitCand({
          targetPairs: [{ f, par: dstPar }],
          steps: [{ from: anchor, to: f, xor: wantXor, reason, premise }],
          startPar: pPar,
          slitherFaces: [sc.f],
          premiseFaces: [u, v],
          srcFace: sc.f,
        }) && fast) return fastOut;
      }

      // 3d. Anchored slitherPair (opposite neighbors): a 1 or 3 with one Inside and one Outside
      //     neighbor must spend its 1 fence (for 1) or 1 non-fence (for 3) on one of those two
      //     sides, so its remaining undecided edges are immediately forced OFF (1) or ON (3).
      if ((n === 1 || n === 3) && parF === -1 && f !== EXT && inNbs.length === 1 && outNbs.length === 1 && P.faceEdges) {
        const want = n === 3 ? E_ON : E_OFF;
        const f4 = sc.f * 4;
        const sets = [];
        const edges = [];
        let firstNb = -1;
        for (let d = 0; d < 4; d++) {
          if (parN[d] !== -1) continue;
          const x = P.faceEdges[f4 + d];
          if (x >= 0 && st.e[x] === E_UNKNOWN) {
            sets.push(['e', x, want]);
            edges.push(x);
            if (firstNb < 0) firstNb = nbs[d];
          }
        }
        if (sets.length) {
          if (fast) {
            fastOut.push({ sets, info: { anchored: true } });
            return fastOut;
          }
          const key = `e:${sets.map(([, x, v]) => `${x}:${v}`).join(',')}`;
          if (!byKey.has(key)) {
            const inF = inNbs[0], outF = outNbs[0];
            const wantXor = n === 3 ? 1 : 0;
            const reason = { kind: 'slitherPair', face: sc.f, n, from: [inF, outF], fromXor: 1 };
            const premise = { kind: 'shadedPair', u: inF, v: outF, fromXor: 1, anchored: true, parU: 1, parV: 0 };
            byKey.set(key, {
              _prio: 0,
              sets,
              info: {
                faceOnly: false,
                edge: edges[0],
                edges,
                val: want,
                fA: f,
                fB: firstNb,
                EXT,
                anchored: true,
                parA: -1,
                parB: -1,
                chains: [[{ from: f, to: firstNb, xor: wantXor, reason, premise }]],
                hops: 1,
                clues: [],
                slitherFaces: [sc.f],
                facesIn: inF !== EXT ? [inF] : [],
                facesOut: outF !== EXT ? [outF] : [],
                shadeOnly: false,
              },
            });
          }
        }
      }
    }
  }

  if (fast) return fastOut;
  if (!byKey.size) return [];
  const res = [...byKey.values()];
  res.sort((a, b) => (
    a._prio - b._prio
    || b.sets.length - a.sets.length
    || a.sets[0][1] - b.sets[0][1]
  ));
  return res.map(({ sets, info }) => ({ sets, info }));
}

/** Advanced circle/relative Inside/Outside parity (1–2 clues; pass `maxClueCount` / `minClueCount` via opts). */
export function findFaceClue(P, st, opts = null) {
  return findFaceParityCore(P, st, opts, {
    useClues: true,
    useSlither: false,
    anchoredOnly: false,
    maxClueCount: opts?.maxClueCount ?? Infinity,
    minClueCount: opts?.minClueCount ?? 0,
  });
}

/** Multi-clue (3+) circle/relative Inside/Outside parity chain. */
export function findFaceClueChain(P, st, opts = null) {
  return findFaceParityCore(P, st, opts, {
    useClues: true,
    useSlither: false,
    anchoredOnly: false,
    minClueCount: 3,
  });
}

/** Expand canonical dual-face node `u` into concrete face indices (expanding interior void holes). */
function expandFaceNode(u, EXT, faceHoleId, holeList, dst) {
  if (u === EXT) return;
  const hid = faceHoleId ? faceHoleId[u] : -1;
  if (hid >= 0) {
    const grp = holeList[hid];
    for (let i = 0; i < grp.length; i++) dst.push(grp[i]);
  } else {
    dst.push(u);
  }
}

/** Multi-seed BFS over CSR dual-face graph into `outVis`, avoiding `forbidColor`, void aliases (-2), and optionally E_ON walls. */
function bfsDualSeeds(V, head, next, to, edgeX, e, col, q, seeds, forbidColor, outVis, respectWalls) {
  outVis.fill(0, 0, V);
  let qh = 0, qt = 0;
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    if (col[s] === forbidColor || col[s] === -2 || outVis[s]) continue;
    outVis[s] = 1;
    q[qt++] = s;
  }
  while (qh < qt) {
    const u = q[qh++];
    for (let he = head[u]; he !== -1; he = next[he]) {
      if (respectWalls && e[edgeX[he]] === E_ON) continue;
      const v = to[he];
      if (outVis[v]) continue;
      const c = col[v];
      if (c === forbidColor || c === -2) continue;
      outVis[v] = 1;
      q[qt++] = v;
    }
  }
}

/** Build a pocket candidate `{ sets, info }` (or null if no fresh moves) for an enclosed uncolored pocket `nodes`. */
function buildPocketCandidate(st, ctx, nodes, wantSide, fast, extraInfo = null) {
  const { F, EXT, col, head, next, to, edgeX, faceHoleId, holeList, inNodes } = ctx;
  const e = st.e;
  const wantFace = wantSide === 1 ? FACE_IN : FACE_OUT;
  const mode = wantSide === 1 ? 'pocketIn' : 'pocketOut';
  const pocketFaces = [];
  for (let i = 0; i < nodes.length; i++) expandFaceNode(nodes[i], EXT, faceHoleId, holeList, pocketFaces);

  const sets = [];
  if (st.face) {
    for (let i = 0; i < pocketFaces.length; i++) {
      const pf = pocketFaces[i];
      if (st.face[pf] === 0) sets.push(['f', pf, wantFace]);
    }
  } else {
    const seenEdge = new Set();
    for (let i = 0; i < nodes.length; i++) {
      const u = nodes[i];
      for (let he = head[u]; he !== -1; he = next[he]) {
        const x = edgeX[he];
        if (e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
        const cTo = col[to[he]];
        if (cTo !== 0 && cTo !== 1) continue;
        seenEdge.add(x);
        sets.push(['e', x, cTo === wantSide ? E_OFF : E_ON]);
      }
    }
  }
  if (!sets.length) return null;
  if (fast) {
    return { sets, info: { mode, face: nodes[0], side: wantSide, anchored: true, ...(extraInfo || {}) } };
  }
  const wallFaces = [];
  const wallSeen = new Set();
  const wallCol = wantSide ^ 1;
  for (let i = 0; i < nodes.length; i++) {
    const u = nodes[i];
    for (let he = head[u]; he !== -1; he = next[he]) {
      const v = to[he];
      if (v < F && col[v] === wallCol && !wallSeen.has(v)) {
        wallSeen.add(v);
        expandFaceNode(v, EXT, faceHoleId, holeList, wallFaces);
      }
    }
  }
  const inFaces = wantSide === 0 ? [] : wallFaces;
  if (wantSide === 0) {
    for (let i = 0; i < inNodes.length; i++) expandFaceNode(inNodes[i], EXT, faceHoleId, holeList, inFaces);
  }
  return {
    sets,
    info: {
      mode,
      face: nodes[0],
      side: wantSide,
      anchored: true,
      ...(extraInfo || {}),
      pocketFaces,
      wallFaces,
      inFaces,
    },
  };
}

/** Iterative O(V + E) Tarjan DFS from `root` avoiding `forbidColor` and `-2`, recording reachability and non-root articulation points. */
function markDualArtic(V, head, next, to, col, root, forbidColor, outVis, outArtic) {
  outVis.fill(0, 0, V);
  outArtic.fill(0, 0, V);
  if (col[root] === forbidColor || col[root] === -2) return;
  const disc = scDisc, low = scLow, stackU = scStackU, stackE = scStackE, stackPE = scStackPE;
  disc.fill(0, 0, V);
  let timer = 0;
  disc[root] = low[root] = ++timer;
  outVis[root] = 1;
  stackU[0] = root;
  stackE[0] = head[root];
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
      if (c === forbidColor || c === -2) continue;
      if (disc[v] === 0) {
        disc[v] = low[v] = ++timer;
        outVis[v] = 1;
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
        if (p !== root && low[u] >= disc[p]) outArtic[p] = 1;
      }
    }
  }
}

/** Pass 1 of advanced `shadeConnectClue`: anchor unanchored relative parity groups whose one side is trapped or splits Inside. */
function scanRelativeAnchors(st, ctx, relGroups, fast, out) {
  const { F, V, EXT, col, head, next, to, edgeX, vis, vis2, q, compress, diff, faceHoleId, holeList, inNodes } = ctx;
  const e = st.e;
  const expandNode = (u, dst) => expandFaceNode(u, EXT, faceHoleId, holeList, dst);
  const bfsSeeds = (seeds, forbidColor, outVis) => bfsDualSeeds(V, head, next, to, edgeX, e, col, q, seeds, forbidColor, outVis, false);

  let anyCandidate = false;
  for (const g of relGroups.values()) {
    if (g.c0.length && g.c1.length) { anyCandidate = true; break; }
  }
  if (!anyCandidate) return fast ? null : new Set();

  // Precompute reachability + articulation points once for EXT and once for inNodes[0].
  // Any single-node blocker `w` that is not an articulation point can never disconnect any reachable vertex.
  const baseVisExt = scBaseVisExt, articExt = scArticExt;
  markDualArtic(V, head, next, to, col, EXT, 1, baseVisExt, articExt);

  const extSeed = [EXT];
  let inConnected = false;
  let inSingleComp = false;
  const baseVisIn = scBaseVisIn, articIn = scArticIn;
  if (inNodes.length > 0) {
    markDualArtic(V, head, next, to, col, inNodes[0], 0, baseVisIn, articIn);
    if (inNodes.length === 1) {
      inSingleComp = true;
    } else {
      inConnected = true;
      for (let i = 1; i < inNodes.length; i++) {
        if (!baseVisIn[inNodes[i]]) { inConnected = false; break; }
      }
      inSingleComp = inConnected;
    }
  }

  const collectTrapWall = (trappedNodes, oppNodes, blockCol) => {
    const oppSet = new Set(oppNodes);
    const seen = new Uint8Array(V);
    const wallNodes = new Set();
    let qh = 0, qt = 0;
    for (let i = 0; i < trappedNodes.length; i++) {
      const u = trappedNodes[i];
      if (!seen[u]) { seen[u] = 1; q[qt++] = u; }
    }
    while (qh < qt) {
      const u = q[qh++];
      for (let he = head[u]; he !== -1; he = next[he]) {
        const v = to[he];
        if (v === EXT) continue;
        if (oppSet.has(v)) { wallNodes.add(v); continue; }
        if (seen[v] || col[v] === blockCol || col[v] === -2) continue;
        seen[v] = 1;
        q[qt++] = v;
      }
    }
    const wallOppFaces = [];
    for (const w of wallNodes) expandNode(w, wallOppFaces);
    return wallOppFaces;
  };

  const checkAnchor = (sideNodes, oppNodes) => {
    // Test 1: anchorOutTrap (can blocking oppNodes disconnect any sideNode from EXT?)
    let needExtBfs = false;
    for (let i = 0; i < sideNodes.length; i++) {
      if (!baseVisExt[sideNodes[i]]) { needExtBfs = true; break; }
    }
    if (!needExtBfs) {
      if (oppNodes.length === 1) {
        const w = oppNodes[0];
        needExtBfs = baseVisExt[w] === 1 && articExt[w] === 1;
      } else {
        for (let i = 0; i < oppNodes.length; i++) {
          if (baseVisExt[oppNodes[i]]) { needExtBfs = true; break; }
        }
      }
    }
    if (needExtBfs) {
      for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = 1;
      bfsSeeds(extSeed, 1, vis);
      for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = -1;
      let trapExt = -1;
      for (let i = 0; i < sideNodes.length; i++) {
        if (!vis[sideNodes[i]]) { trapExt = sideNodes[i]; break; }
      }
      if (trapExt >= 0) {
        const trappedNodes = [];
        const trapped = [];
        for (let i = 0; i < sideNodes.length; i++) {
          if (!vis[sideNodes[i]]) { trappedNodes.push(sideNodes[i]); expandNode(sideNodes[i], trapped); }
        }
        const wallOppFaces = fast ? [] : collectTrapWall(trappedNodes, oppNodes, 1);
        return { kind: 'anchorOutTrap', sideMustBe: 1, trappedFace: trapExt, trapped, wallOppFaces };
      }
    }

    // Test 2 & 3: anchorInTrap & anchorInSplit (when Inside nodes exist)
    if (inNodes.length > 0) {
      let needInBfs = !inSingleComp;
      if (!needInBfs) {
        for (let i = 0; i < sideNodes.length; i++) {
          if (!baseVisIn[sideNodes[i]]) { needInBfs = true; break; }
        }
        if (!needInBfs) {
          if (oppNodes.length === 1) {
            const w = oppNodes[0];
            needInBfs = baseVisIn[w] === 1 && articIn[w] === 1;
          } else {
            for (let i = 0; i < oppNodes.length; i++) {
              if (baseVisIn[oppNodes[i]]) { needInBfs = true; break; }
            }
          }
        }
      }
      if (!needInBfs) return null;

      for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = 0;
      if (inConnected) {
        // Run single-seed BFS from inNodes[0] first: when !splitIn (99.9%), it equals bfsSeeds(inNodes)
        // and answers both anchorInTrap and anchorInSplit in one BFS instead of two!
        bfsSeeds([inNodes[0]], 0, vis2);
        let splitIn = false;
        for (let i = 1; i < inNodes.length; i++) {
          if (!vis2[inNodes[i]]) { splitIn = true; break; }
        }
        const reachAll = splitIn ? (bfsSeeds(inNodes, 0, vis), vis) : vis2;
        let trapIn = -1;
        for (let i = 0; i < sideNodes.length; i++) {
          if (!reachAll[sideNodes[i]]) { trapIn = sideNodes[i]; break; }
        }
        if (trapIn >= 0) {
          for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = -1;
          const trappedNodes = [];
          const trapped = [];
          for (let i = 0; i < sideNodes.length; i++) {
            if (!reachAll[sideNodes[i]]) { trappedNodes.push(sideNodes[i]); expandNode(sideNodes[i], trapped); }
          }
          const wallOppFaces = fast ? [] : collectTrapWall(trappedNodes, oppNodes, 0);
          return { kind: 'anchorInTrap', sideMustBe: 0, trappedFace: trapIn, trapped, wallOppFaces };
        }
        if (splitIn) {
          const visIn = [], unvisIn = [];
          for (let i = 0; i < inNodes.length; i++) {
            if (vis2[inNodes[i]]) visIn.push(inNodes[i]);
            else unvisIn.push(inNodes[i]);
          }
          let areaA = 0;
          for (let f = 0; f < F; f++) if (vis2[f]) areaA++;
          bfsSeeds([unvisIn[0]], 0, vis);
          let areaB = 0;
          for (let f = 0; f < F; f++) if (vis[f]) areaB++;
          for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = -1;
          const trappedNodes = (areaB < areaA || (areaB === areaA && unvisIn.length <= visIn.length))
            ? unvisIn
            : visIn;
          const trapped = [];
          for (let i = 0; i < trappedNodes.length; i++) expandNode(trappedNodes[i], trapped);
          const wallOppFaces = fast ? [] : collectTrapWall(trappedNodes, oppNodes, 0);
          return { kind: 'anchorInSplit', sideMustBe: 0, trappedFace: trappedNodes[0], trapped, wallOppFaces };
        }
      } else {
        bfsSeeds(inNodes, 0, vis2);
        let trapIn = -1;
        for (let i = 0; i < sideNodes.length; i++) {
          if (!vis2[sideNodes[i]]) { trapIn = sideNodes[i]; break; }
        }
        if (trapIn >= 0) {
          for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = -1;
          const trappedNodes = [];
          const trapped = [];
          for (let i = 0; i < sideNodes.length; i++) {
            if (!vis2[sideNodes[i]]) { trappedNodes.push(sideNodes[i]); expandNode(sideNodes[i], trapped); }
          }
          const wallOppFaces = fast ? [] : collectTrapWall(trappedNodes, oppNodes, 0);
          return { kind: 'anchorInTrap', sideMustBe: 0, trappedFace: trapIn, trapped, wallOppFaces };
        }
      }
      for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = -1;
    }
    return null;
  };

  const anchoredGroups = fast ? null : new Set();
  for (const g of relGroups.values()) {
    if (!g.c0.length || !g.c1.length) continue;
    const a0 = checkAnchor(g.c0, g.c1);
    const a1 = checkAnchor(g.c1, g.c0);
    if (a0 && a1 && a0.sideMustBe === a1.sideMustBe) continue;
    const anchorHit = a0 || a1;
    if (!anchorHit) continue;
    const hitNodes = a0 ? g.c0 : g.c1;
    const otherNodes = a0 ? g.c1 : g.c0;
    const hitSide = anchorHit.sideMustBe;
    const otherSide = hitSide ^ 1;
    const sets = [];
    if (st.face) {
      const hitFaces = [], otherFaces = [];
      for (let i = 0; i < hitNodes.length; i++) expandNode(hitNodes[i], hitFaces);
      for (let i = 0; i < otherNodes.length; i++) expandNode(otherNodes[i], otherFaces);
      for (let i = 0; i < hitFaces.length; i++) {
        if (st.face[hitFaces[i]] === 0) sets.push(['f', hitFaces[i], hitSide === 1 ? FACE_IN : FACE_OUT]);
      }
      for (let i = 0; i < otherFaces.length; i++) {
        if (st.face[otherFaces[i]] === 0) sets.push(['f', otherFaces[i], otherSide === 1 ? FACE_IN : FACE_OUT]);
      }
    } else {
      const seenEdge = new Set();
      const addBorderEdges = (nodes, sideVal) => {
        for (let i = 0; i < nodes.length; i++) {
          const u = nodes[i];
          for (let he = head[u]; he !== -1; he = next[he]) {
            const x = edgeX[he];
            if (e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
            const v = to[he];
            if (v !== EXT && compress(v) !== EXT) continue;
            const cTo = v === EXT ? 0 : diff[v];
            seenEdge.add(x);
            sets.push(['e', x, cTo === sideVal ? E_OFF : E_ON]);
          }
        }
      };
      addBorderEdges(hitNodes, hitSide);
      addBorderEdges(otherNodes, otherSide);
    }
    if (!sets.length) continue;
    if (fast) {
      out.push({ sets, info: { mode: anchorHit.kind, face: anchorHit.trappedFace, side: hitSide, anchored: true } });
      break;
    }
    anchoredGroups.add(g);
    const sameFaces = [], oppFaces = [];
    for (let i = 0; i < hitNodes.length; i++) expandNode(hitNodes[i], sameFaces);
    for (let i = 0; i < otherNodes.length; i++) expandNode(otherNodes[i], oppFaces);
    out.push({
      sets,
      info: {
        mode: anchorHit.kind,
        face: anchorHit.trappedFace,
        side: hitSide,
        anchored: false,
        trappedFace: anchorHit.trappedFace,
        trapped: anchorHit.trapped,
        wallOppFaces: anchorHit.wallOppFaces || [],
        sameFaces,
        oppFaces,
      },
    });
  }
  return anchoredGroups;
}

/**
 * Dual-face Inside/Outside connectivity rule (Jordan Curve Theorem for a single closed loop):
 *   1. Outside escape: every shaded Outside square must stay 4-connected (via non-ON edges) to the
 *      board exterior `EXT`. Any uncolored bottleneck square whose removal traps an Outside pocket
 *      must be Outside; any single doorway edge whose closure traps an Outside pocket must be `E_OFF`.
 *   2. Inside connection: all shaded Inside squares must stay 4-connected to each other. Any uncolored
 *      bottleneck square whose removal splits Inside regions must be Inside; any single bridge edge
 *      whose closure splits Inside regions must be `E_OFF`.
 *   3. Enclosed pockets & relative anchoring: any uncolored pocket cut off from `EXT` by Inside squares
 *      and loop lines must be Inside (`pocketIn`), and any pocket cut off from known Inside by Outside
 *      squares and loop lines must be Outside (`pocketOut`). In advanced mode, if one side of an
 *      unanchored relative parity group is cut off from `EXT` or from known Inside (`anchorOutTrap` /
 *      `anchorInTrap`), the entire group immediately anchors to Inside/Outside.
 */
function findShadeConnectCore(P, st, opts, advanced, linkedMode = 'all') {
  const fast = !!(opts && opts.fast);
  const sc = opts && opts.stepCache;
  const fp = getFastFaceParity(P, st, opts, advanced, advanced);
  if (fp.conflict || fp.F === 0) return [];

  const { F, EXT, compress, diff } = fp;
  const V = F + 1;
  const numEdges = P.numEdges;
  const dual = getDualEdges(P);
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.faceRep || null;
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;
  const holeList = P.hasVoids ? P.holeList : null;

  ensureScScratch(V, numEdges);
  const col = scCol, head = scHead, seenW = scSeenW, isTarget = scIsTarget;
  const disc = scDisc, low = scLow, tCnt = scTCnt;
  const stackU = scStackU, stackE = scStackE, stackPE = scStackPE;
  const parentEdge = scParentEdge, isArtic = scIsArtic, vis = scVis, vis2 = scVis2, pktSeen = scPktSeen, q = scQ;
  const to = scTo, edgeX = scEdgeX, next = scNext, bridgeEdge = scBridgeEdge;
  const unkX = scUnkX, unkU = scUnkU, unkV = scUnkV;

  // Build (or reuse via stepCache) flat CSR dual-face adjacency over all non-ON edges in reverse x order.
  const e = st.e;
  let unkCount;
  if (sc && sc.scDualGen === scDualGuard.current) {
    unkCount = scDualUnkCount;
  } else {
    head.fill(-1, 0, V);
    let ptr = 0;
    unkCount = 0;
    for (let i = dual.n - 1; i >= 0; i--) {
      const x = dual.ex[i];
      if (e[x] === E_ON) continue;
      const u = dual.fa[i], v = dual.fb[i];
      to[ptr] = v; edgeX[ptr] = x; next[ptr] = head[u]; head[u] = ptr++;
      to[ptr] = u; edgeX[ptr] = x; next[ptr] = head[v]; head[v] = ptr++;
      if (e[x] === E_UNKNOWN) {
        unkX[unkCount] = x;
        unkU[unkCount] = u;
        unkV[unkCount] = v;
        unkCount++;
      }
    }
    scDualUnkCount = unkCount;
    const dg = scDualGuard.bump();
    if (sc) sc.scDualGen = dg;
  }
  if (!unkCount) return [];

  // Targeted BFS used only in non-fast (hint) mode to collect trapped faces for an actual hit
  const bfsCollect = (gHead, gTo, gEdgeX, gNext, start, forbidColor, banNode, banEdge) => {
    vis.fill(0, 0, V);
    if (start === banNode || col[start] === forbidColor || col[start] === -2) return;
    let qh = 0, qt = 0;
    vis[start] = 1;
    q[qt++] = start;
    while (qh < qt) {
      const u = q[qh++];
      for (let he = gHead[u]; he !== -1; he = gNext[he]) {
        const x = gEdgeX[he];
        if (x === banEdge) continue;
        const v = gTo[he];
        if (v === banNode || vis[v]) continue;
        const c = col[v];
        if (c === forbidColor || c === -2) continue;
        vis[v] = 1;
        q[qt++] = v;
      }
    }
  };

  const expandNode = (u, dst) => expandFaceNode(u, EXT, faceHoleId, holeList, dst);

  const out = [];

  // Single O(V + E) iterative Tarjan DFS finds ALL articulation faces (including E_OFF-glued blank super-nodes)
  // and bridge edges for one side of a component.
  // col[u] semantics for the active component:
  //   0 / 1 = the two opposite sides of the component (side = target side, forbidColor = side ^ 1)
  //   -1    = uncolored (passable, NOT in this component)
  //   -2    = non-representative void alias (impassable)
  // When `anchored` is false (relative component), col[EXT] = -1 so EXT stays passable (Outside shortcuts allowed)
  // and EXT is never treated as a colored neighbor of `w`.
  const scanSide = (side, startNode, targets, anchored, oppNodes) => {
    const forbidColor = side ^ 1;
    if (col[startNode] === forbidColor || col[startNode] === -2) return;

    // Contract E_OFF-glued blank face components into super-nodes when enabled ('linked' or 'all')
    const wantSuper = linkedMode !== 'single';
    let rep = null, size = null, anyMerged = false;
    if (wantSuper) {
      ({ rep, size, anyMerged } = buildOffBlankSuperNodes(V, F, dual, e, col, -1));
      if (linkedMode === 'linked' && !anyMerged) return;
    }
    let gHead = head, gTo = to, gEdgeX = edgeX, gNext = next;
    if (anyMerged) {
      gHead = scCHead; gTo = scCTo; gEdgeX = scCEdgeX; gNext = scCNext;
      gHead.fill(-1, 0, V);
      let cPtr = 0;
      for (let i = dual.n - 1; i >= 0; i--) {
        const x = dual.ex[i];
        if (e[x] === E_ON) continue;
        const ru = rep[dual.fa[i]], rv = rep[dual.fb[i]];
        if (ru === rv) continue;
        gTo[cPtr] = rv; gEdgeX[cPtr] = x; gNext[cPtr] = gHead[ru]; gHead[ru] = cPtr++;
        gTo[cPtr] = ru; gEdgeX[cPtr] = x; gNext[cPtr] = gHead[rv]; gHead[rv] = cPtr++;
      }
    }

    isTarget.fill(0, 0, V);
    for (let i = 0; i < targets.length; i++) isTarget[targets[i]] = 1;
    disc.fill(0, 0, V);
    isArtic.fill(0, 0, V);
    bridgeEdge.fill(0, 0, numEdges);

    let timer = 0;
    disc[startNode] = low[startNode] = ++timer;
    tCnt[startNode] = isTarget[startNode];
    parentEdge[startNode] = -1;
    stackU[0] = startNode;
    stackE[0] = gHead[startNode];
    stackPE[0] = -1;
    let top = 1;

    while (top > 0) {
      const idx = top - 1;
      const u = stackU[idx];
      const he = stackE[idx];
      if (he !== -1) {
        stackE[idx] = gNext[he];
        if (he === (stackPE[idx] ^ 1)) continue; // skip reverse of tree half-edge (preserves parallel edges)
        const v = gTo[he];
        const c = col[v];
        if (c === forbidColor || c === -2) continue;
        if (disc[v] === 0) {
          disc[v] = low[v] = ++timer;
          tCnt[v] = isTarget[v];
          parentEdge[v] = gEdgeX[he];
          stackU[top] = v;
          stackE[top] = gHead[v];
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
          if (tCnt[u] > 0) {
            if (p !== startNode && low[u] >= disc[p]) isArtic[p] = 1;
            if (low[u] > disc[p]) bridgeEdge[parentEdge[u]] = 1;
          }
        }
      }
    }

    // Baseline reachability check: skip if already disconnected (invalid state)
    if (tCnt[startNode] < targets.length) return;

    const fc = P.cols - 1;
    const faceDist = (a, b) => (a < 0 || a >= F || b < 0 || b >= F
      ? 9999
      : Math.abs(((a / fc) | 0) - ((b / fc) | 0)) + Math.abs((a % fc) - (b % fc)));

    // Pick the smaller/local trapped pocket after cutting `banNode` or `banEdge`.
    // For `EXT` (Outside), trapped is always the side unreachable from EXT; for symmetric Inside/relative splits,
    // choose the side cut off from EXT (if relative) or with smaller reachable dual-face area, and pick the
    // trapped target closest to `refFace`.
    const collectTrappedSide = (banNode, banEdge, refFace) => {
      bfsCollect(gHead, gTo, gEdgeX, gNext, startNode, forbidColor, banNode, banEdge);
      const unvisTargets = [];
      const visTargets = [];
      for (let t = 0; t < targets.length; t++) {
        if (vis[targets[t]]) visTargets.push(targets[t]);
        else unvisTargets.push(targets[t]);
      }
      let chosen = unvisTargets;
      if (startNode !== EXT && unvisTargets.length && visTargets.length) {
        let visArea = 0;
        for (let f = 0; f < F; f++) if (vis[rep ? rep[f] : f]) visArea++;
        vis2.fill(0, 0, V);
        let qh = 0, qt = 0;
        const seed = unvisTargets[0];
        if (seed !== banNode && col[seed] !== forbidColor && col[seed] !== -2) {
          vis2[seed] = 1;
          q[qt++] = seed;
        }
        while (qh < qt) {
          const u2 = q[qh++];
          for (let he = gHead[u2]; he !== -1; he = gNext[he]) {
            if (gEdgeX[he] === banEdge) continue;
            const v2 = gTo[he];
            if (v2 === banNode || vis2[v2]) continue;
            const c2 = col[v2];
            if (c2 === forbidColor || c2 === -2) continue;
            vis2[v2] = 1;
            q[qt++] = v2;
          }
        }
        let otherArea = 0;
        for (let f = 0; f < F; f++) if (vis2[rep ? rep[f] : f]) otherArea++;
        if (!anchored && vis[EXT] !== vis2[EXT]) {
          chosen = vis[EXT] ? unvisTargets : visTargets;
        } else if (visArea !== otherArea) {
          chosen = visArea < otherArea ? visTargets : unvisTargets;
        } else if (visTargets.length < unvisTargets.length) {
          chosen = visTargets;
        }
      }
      let bestFace = -1;
      let bestD = Infinity;
      const trapped = [];
      for (let t = 0; t < chosen.length; t++) {
        const tf = chosen[t];
        const d = faceDist(tf, refFace);
        if (d < bestD) { bestD = d; bestFace = tf; }
        expandNode(tf, trapped);
      }
      // For anchored Inside splits, also collect up to 4 nearest Inside squares on the OTHER side of the
      // choke point so Auto-Shade OFF players immediately see what the trapped pocket must connect to.
      const otherFaces = [];
      if (startNode !== EXT && anchored && unvisTargets.length && visTargets.length) {
        const otherSide = chosen === unvisTargets ? visTargets : unvisTargets;
        const sortedOther = otherSide.slice().sort((a, b) => (faceDist(a, refFace) - faceDist(b, refFace)) || (a - b));
        const seenO = new Set(trapped);
        for (let t = 0; t < sortedOther.length && otherFaces.length < 4; t++) {
          const tmp = [];
          expandNode(sortedOther[t], tmp);
          for (let j = 0; j < tmp.length; j++) {
            if (!seenO.has(tmp[j])) {
              seenO.add(tmp[j]);
              otherFaces.push(tmp[j]);
            }
          }
        }
      }
      return { firstTrapped: bestFace, trapped, otherFaces };
    };

    // 1. Face bottlenecks: uncolored articulation node/super-node `w` adjacent to >= 1 known-colored node via an E_UNKNOWN edge
    seenW.fill(0, 0, V);
    for (let i = 0; i < unkCount; i++) {
      const u = unkU[i], v = unkV[i];
      if (col[u] === -1 && u !== EXT && (col[v] === 0 || col[v] === 1)) seenW[rep ? rep[u] : u] = 1;
      if (col[v] === -1 && v !== EXT && (col[u] === 0 || col[u] === 1)) seenW[rep ? rep[v] : v] = 1;
    }
    const faceMode = anchored ? (side === 0 ? 'outFace' : 'inFace') : 'relFace';
    // Collect candidate bottleneck roots and order single-square before multi-square (smallest group first)
    const candW = [];
    for (let w = 0; w < F; w++) {
      if (!seenW[w] || !isArtic[w]) continue;
      const sz = size ? size[w] : 1;
      if (linkedMode === 'linked' && sz < 2) continue;
      if (linkedMode === 'single' && sz >= 2) continue;
      candW.push(w);
    }
    if (candW.length > 1 && size) {
      candW.sort((a, b) => (size[a] - size[b]) || (a - b));
    }
    for (let ci = 0; ci < candW.length; ci++) {
      const w = candW[ci];

      // Super-node `w` MUST have color `side`; verify at least one undecided edge borders `w` against a known neighbor
      let hasAdjEdge = false;
      const edgeSets = [];
      for (let he = gHead[w]; he !== -1; he = gNext[he]) {
        const x = gEdgeX[he];
        if (e[x] !== E_UNKNOWN) continue;
        const cTo = col[gTo[he]];
        if (cTo !== 0 && cTo !== 1) continue;
        hasAdjEdge = true;
        if (!anchored || !st.face) edgeSets.push(['e', x, cTo === side ? E_OFF : E_ON]);
      }
      if (!hasAdjEdge) continue;

      const linked = Boolean(size && size[w] >= 2);
      const focusFaces = [];
      if (linked) {
        for (let f = 0; f < F; f++) {
          if (col[f] === -1 && rep[f] === w) expandNode(f, focusFaces);
        }
      } else {
        expandNode(w, focusFaces);
      }
      const sets = (anchored && st.face)
        ? focusFaces.filter((f) => st.face[f] === 0).map((f) => ['f', f, side === 1 ? FACE_IN : FACE_OUT])
        : edgeSets;
      if (!sets.length) continue;

      if (fast) {
        out.push({ sets, info: { mode: faceMode, face: w, side, anchored, linked } });
        return; // in fast mode, one hit suffices for rate()
      }
      const { firstTrapped, trapped, otherFaces } = collectTrappedSide(w, -1, w);
      const info = {
        mode: faceMode,
        face: w,
        side,
        anchored,
        linked,
        trappedFace: firstTrapped,
        trapped,
        ...(otherFaces.length ? { otherFaces } : {}),
        focusFaces,
      };
      if (!anchored && oppNodes) {
        const oppFaces = [];
        for (let i = 0; i < oppNodes.length; i++) expandNode(oppNodes[i], oppFaces);
        info.oppFaces = oppFaces;
        const sameFaces = [];
        for (let i = 0; i < targets.length; i++) expandNode(targets[i], sameFaces);
        info.sameFaces = sameFaces;
      }
      out.push({ sets, info });
    }

    // 2. Single-edge doorway / bridge: closing undecided edge `x` directly disconnects a target (skipped in linked-only mode)
    if (linkedMode === 'linked') return;
    const edgeMode = anchored ? (side === 0 ? 'outEdge' : 'inEdge') : 'relEdge';
    for (let i = unkCount - 1; i >= 0; i--) {
      const x = unkX[i];
      if (!bridgeEdge[x]) continue;
      const u = unkU[i], v = unkV[i];
      if (col[u] === forbidColor || col[v] === forbidColor) continue;
      // Already handled by faceShade/faceClue if both endpoints have known color
      if (col[u] === side && col[v] === side) continue;

      if (fast) {
        out.push({ sets: [['e', x, E_OFF]], info: { mode: edgeMode, edge: x, side, anchored } });
        return;
      }
      const refFace = u !== EXT ? u : v;
      const { firstTrapped, trapped, otherFaces } = collectTrappedSide(-1, x, refFace);
      const info = {
        mode: edgeMode,
        edge: x,
        side,
        anchored,
        trappedFace: firstTrapped,
        trapped,
        ...(otherFaces.length ? { otherFaces } : {}),
      };
      if (!anchored && oppNodes) {
        const oppFaces = [];
        for (let t = 0; t < oppNodes.length; t++) expandNode(oppNodes[t], oppFaces);
        info.oppFaces = oppFaces;
        const sameFaces = [];
        for (let t = 0; t < targets.length; t++) expandNode(targets[t], sameFaces);
        info.sameFaces = sameFaces;
      }
      out.push({ sets: [['e', x, E_OFF]], info });
    }
  };

  // Canonical anchored pass (`EXT` parity component)
  col.fill(-2, 0, V);
  col[EXT] = 0;
  const outNodes = [];
  const inNodes = [];
  const relGroups = advanced ? new Map() : null;
  for (let f = 0; f < F; f++) {
    if (faceExt && faceExt[f]) continue;
    if (faceRep && faceRep[f] !== f) continue;
    const r = compress(f);
    if (r === EXT) {
      const c = diff[f];
      col[f] = c;
      if (c === 0) outNodes.push(f);
      else inNodes.push(f);
    } else {
      col[f] = -1;
      if (relGroups) {
        let g = relGroups.get(r);
        if (!g) { g = { c0: [], c1: [] }; relGroups.set(r, g); }
        if (diff[f] === 0) g.c0.push(f);
        else g.c1.push(f);
      }
    }
  }
  const bfsSeeds = (seeds, forbidColor, outVis) => bfsDualSeeds(V, head, next, to, edgeX, e, col, q, seeds, forbidColor, outVis, false);

  const anchorCount = outNodes.length + inNodes.length;
  const sameAnchorsAsBasic = Boolean(advanced && linkedMode === 'single' && sc && sc._scBasicEmpty && anchorCount === sc._scBasicAnchorCount);
  if (!sameAnchorsAsBasic) {
    if (outNodes.length) scanSide(0, EXT, outNodes, true, inNodes);
    if (inNodes.length >= 2 && !(fast && out.length)) scanSide(1, inNodes[0], inNodes, true, outNodes);
  }
  if (!advanced && linkedMode === 'single' && sc) {
    sc._scBasicAnchorCount = anchorCount;
    sc._scBasicEmpty = (out.length === 0);
  }

  const sharedCtx = { F, V, EXT, col, head, next, to, edgeX, vis, vis2, q, compress, diff, faceHoleId, holeList, inNodes };

  // Enclosed uncolored pockets (Jordan Curve reachability):
  // For basic (`!advanced`), anchored pockets are already handled cleanly by `shadePocket` (Medium, pure
  // shade/border-bounded) and `shadePocketWall` (Hard, wall-enclosed) right before `shadeConnect`.
  // In advanced mode (`shadeConnectClue`), clue-parity can create new pockets, so scan them here
  // unless anchored faces are unchanged from basic and `shadePocket`/`shadePocketWall` already found 0 pockets.
  const skipPockets = Boolean(sameAnchorsAsBasic && sc._shadePockets && sc._shadePockets.pure.length === 0 && sc._shadePockets.wall.length === 0);
  if (advanced && !skipPockets && inNodes.length > 0 && !(fast && out.length)) {
    bfsSeeds([EXT], 1, vis);
    bfsSeeds(inNodes, 0, vis2);
    let pocketConflict = false;
    for (let f = 0; f < F; f++) {
      if (col[f] === -1 && !vis[f] && !vis2[f]) { pocketConflict = true; break; }
    }
    if (!pocketConflict) {
      const emitPockets = (wantSide, reachArr) => {
        pktSeen.fill(0, 0, V);
        for (let f = 0; f < F; f++) {
          if (col[f] !== -1 || reachArr[f] || pktSeen[f]) continue;
          const nodes = [];
          let qh = 0, qt = 0;
          pktSeen[f] = 1;
          q[qt++] = f;
          while (qh < qt) {
            const u = q[qh++];
            nodes.push(u);
            for (let he = head[u]; he !== -1; he = next[he]) {
              const v = to[he];
              if (v < F && col[v] === -1 && !reachArr[v] && !pktSeen[v]) {
                pktSeen[v] = 1;
                q[qt++] = v;
              }
            }
          }
          const cand = buildPocketCandidate(st, sharedCtx, nodes, wantSide, fast);
          if (!cand) continue;
          out.push(cand);
          if (fast) return;
        }
      };
      emitPockets(1, vis);
      if (!(fast && out.length)) emitPockets(0, vis2);
    }
  }

  // Advanced mode: unanchored relative parity components (Pass 1: enclosed anchoring; Pass 2: bottlenecks)
  if (relGroups && !(fast && out.length)) {
    const anchoredGroups = scanRelativeAnchors(st, sharedCtx, relGroups, fast, out);

    // Pass 2: unanchored same-side bottlenecks (keeping EXT passable)
    if (!(fast && out.length)) {
      col.fill(-2, 0, V);
      col[EXT] = -1;
      for (let f = 0; f < F; f++) {
        if (P.faceExterior?.[f]) continue;
        if (faceRep && faceRep[f] !== f) continue;
        col[f] = -1;
      }
      for (const g of relGroups.values()) {
        if (anchoredGroups && anchoredGroups.has(g)) continue;
        if (g.c0.length < 2 && g.c1.length < 2) continue;
        for (let i = 0; i < g.c0.length; i++) col[g.c0[i]] = 0;
        for (let i = 0; i < g.c1.length; i++) col[g.c1[i]] = 1;
        if (g.c0.length >= 2) scanSide(0, g.c0[0], g.c0, false, g.c1);
        if (g.c1.length >= 2 && !(fast && out.length)) scanSide(1, g.c1[0], g.c1, false, g.c0);
        for (let i = 0; i < g.c0.length; i++) col[g.c0[i]] = -1;
        for (let i = 0; i < g.c1.length; i++) col[g.c1[i]] = -1;
        if (fast && out.length) break;
      }
    }
  }
  return out;
}

/**
 * Enclosed uncolored pocket detector (Split A):
 *   - `wantWall = false` (`shadePocket`, Medium): pockets sealed off purely by known shaded squares
 *     and/or the outer board border (removing all E_ON loop walls STILL leaves the pocket cut off).
 *   - `wantWall = true` (`shadePocketWall`, Hard): pockets where drawn E_ON loop walls participate
 *     in sealing the pocket off from the outside border or the loop's interior.
 * Never mutates `st.face`, so calling `shadePocket` at Medium never alters unshaded puzzles.
 */
function findShadePocketsCore(P, st, opts, wantWall) {
  const fast = !!(opts && opts.fast);
  const sc = opts && opts.stepCache;
  let cached = sc && sc._shadePockets;
  if (!cached) {
    const empty = { pure: [], wall: [] };
    const fp = getFastFaceParity(P, st, opts, false, false);
    if (fp.conflict || fp.F === 0) {
      if (sc) sc._shadePockets = empty;
      return [];
    }
    const { F, EXT, compress, diff } = fp;
    const V = F + 1;
    const numEdges = P.numEdges;
    const dual = getDualEdges(P);
    const faceExt = P.hasVoids ? P.faceExterior : null;
    const faceRep = P.faceRep || null;
    const faceHoleId = P.hasVoids ? P.faceHoleId : null;
    const holeList = P.hasVoids ? P.holeList : null;

    ensureScScratch(V, numEdges);
    const col = scCol, head = scHead, vis = scVis, vis2 = scVis2, pktSeen = scPktSeen, q = scQ;
    const to = scTo, edgeX = scEdgeX, next = scNext;

    col.fill(-2, 0, V);
    col[EXT] = 0;
    const inNodes = [];
    let anyUnk = false;
    for (let f = 0; f < F; f++) {
      if (faceExt && faceExt[f]) continue;
      if (faceRep && faceRep[f] !== f) continue;
      const r = compress(f);
      if (r === EXT) {
        const c = diff[f];
        col[f] = c;
        if (c === 1) inNodes.push(f);
      } else {
        col[f] = -1;
        anyUnk = true;
      }
    }
    if (!inNodes.length || !anyUnk) {
      if (sc) sc._shadePockets = empty;
      return [];
    }

    // Build full dual-face adjacency (storing edgeX so BFS can optionally skip E_ON walls)
    head.fill(-1, 0, V);
    let ptr = 0;
    const e = st.e;
    for (let i = dual.n - 1; i >= 0; i--) {
      const x = dual.ex[i];
      const u = dual.fa[i], v = dual.fb[i];
      to[ptr] = v; edgeX[ptr] = x; next[ptr] = head[u]; head[u] = ptr++;
      to[ptr] = u; edgeX[ptr] = x; next[ptr] = head[v]; head[v] = ptr++;
    }

    const bfsSeeds = (seeds, forbidColor, outVis, respectWalls) => (
      bfsDualSeeds(V, head, next, to, edgeX, e, col, q, seeds, forbidColor, outVis, respectWalls)
    );

    // Real reachability (respecting E_ON walls)
    bfsSeeds([EXT], 1, vis, true);
    bfsSeeds(inNodes, 0, vis2, true);
    for (let f = 0; f < F; f++) {
      if (col[f] === -1 && !vis[f] && !vis2[f]) {
        if (sc) sc._shadePockets = empty;
        return [];
      }
    }

    // Quick check if any pocket exists at all before running the pure-shade BFS
    let hasPktIn = false, hasPktOut = false;
    for (let f = 0; f < F; f++) {
      if (col[f] !== -1) continue;
      if (!vis[f]) hasPktIn = true;
      if (!vis2[f]) hasPktOut = true;
    }
    if (!hasPktIn && !hasPktOut) {
      if (sc) sc._shadePockets = empty;
      return [];
    }

    // Pure-shade reachability (ignoring E_ON walls, blocked ONLY by shaded faces & EXT)
    if (hasPktIn) bfsSeeds([EXT], 1, scPureVisIn, false);
    if (hasPktOut) bfsSeeds(inNodes, 0, scPureVisOut, false);

    const pure = [];
    const wall = [];
    const pktCtx = { F, EXT, col, head, next, to, edgeX, faceHoleId, holeList, inNodes };

    const collectPockets = (wantSide, reachArr, pureReachArr) => {
      pktSeen.fill(0, 0, V);
      for (let f = 0; f < F; f++) {
        if (col[f] !== -1 || reachArr[f] || pktSeen[f]) continue;
        const nodes = [];
        let qh = 0, qt = 0;
        pktSeen[f] = 1;
        q[qt++] = f;
        let needsWall = false;
        let touchesBorder = false;
        while (qh < qt) {
          const u = q[qh++];
          nodes.push(u);
          if (pureReachArr[u]) needsWall = true;
          for (let he = head[u]; he !== -1; he = next[he]) {
            const v = to[he];
            if (v === EXT) touchesBorder = true;
            if (e[edgeX[he]] === E_ON) continue;
            if (v < F && col[v] === -1 && !reachArr[v] && !pktSeen[v]) {
              pktSeen[v] = 1;
              q[qt++] = v;
            }
          }
        }
        const cand = buildPocketCandidate(st, pktCtx, nodes, wantSide, fast, { wall: needsWall, touchesBorder });
        if (!cand) continue;
        (needsWall ? wall : pure).push(cand);
      }
    };

    if (hasPktIn) collectPockets(1, vis, scPureVisIn);
    if (hasPktOut) collectPockets(0, vis2, scPureVisOut);
    cached = { pure, wall };
    if (sc) sc._shadePockets = cached;
  }
  const list = wantWall ? cached.wall : cached.pure;
  return fast && list.length > 1 ? [list[0]] : list;
}

export function findShadePocket(P, st, opts = null) {
  return findShadePocketsCore(P, st, opts, false);
}

export function findShadePocketWall(P, st, opts = null) {
  return findShadePocketsCore(P, st, opts, true);
}

export function findShadeConnect(P, st, opts = null) {
  return findShadeConnectCore(P, st, opts, false, 'single');
}

/**
 * Upper-Hard Inside/Outside linked bottleneck rule (`shadeConnectLinked`, w=50):
 * Contracts blank squares glued together by `✕` (`E_OFF`) edges into single super-nodes so a
 * multi-square `✕`-joined bridge is detected when removing the whole group splits Inside or traps Outside.
 */
export function findShadeConnectLinked(P, st, opts = null) {
  return findShadeConnectCore(P, st, opts, false, 'linked');
}

/**
 * Advanced Inside/Outside connectivity bottleneck rule:
 * Same Jordan Curve connectivity logic as `findShadeConnect`, powered by full `faceClue` / `faceSlither`
 * parity — including unanchored relative Side A / Side B connectivity (keeping `EXT` passable).
 */
export function findShadeConnectClue(P, st, opts = null) {
  // Keep `linkedMode = 'single'` here: basic E_OFF-linked bottlenecks run in `shadeConnectLinked` (w=50),
  // while clue-powered linked walls are handled more cleanly by `scanRelativeAnchors` (`anchorInSplit`/`anchorOutTrap`/`anchorInTrap`)
  // which anchors both sides of the relative group and names only the local blocking wall.
  return findShadeConnectCore(P, st, opts, true, 'single');
}

/** Slitherlink (and hybrid Slitherlink+Masyu) Inside/Outside parity across numbered faces and circles. */
export function findFaceSlither(P, st, opts = null) {
  if (!P.hasSlither) return [];
  return findFaceParityCore(P, st, opts, {
    useClues: true,
    useSlither: true,
    anchoredOnly: false,
    maxClueCount: opts?.maxClueCount ?? Infinity,
    minClueCount: opts?.minClueCount ?? 0,
  });
}

/** Block Slitherlink even-perimeter & multi-block Inside/Outside parity. */
export function findFaceBlockSlither(P, st, opts = null) {
  if (!P.hasBlockSlither) return [];
  return findFaceParityCore(P, st, opts, {
    useClues: true,
    useSlither: true,
    anchoredOnly: false,
    maxClueCount: opts?.maxClueCount ?? Infinity,
    minClueCount: opts?.minClueCount ?? 0,
  });
}

/** Multi-clue (3+) Slitherlink / Block Slitherlink Inside/Outside parity chain. */
export function findFaceSlitherChain(P, st, opts = null) {
  if (!P.hasSlither && !P.hasBlockSlither) return [];
  return findFaceParityCore(P, st, opts, {
    useClues: true,
    useSlither: true,
    anchoredOnly: false,
    minClueCount: 3,
  });
}

/**
 * Named shading rule (`blackStraightShade`):
 * A loop passing straight through any vertex must separate diagonally opposite squares onto opposite sides
 * (Inside vs Outside). Therefore, if the step-1 neighbor `n1` of a black circle already has two diagonally
 * opposite squares of the SAME known shading (anchored Auto-Shade / `st.face`), the loop cannot go straight
 * through `n1` — so the black circle cannot extend in that direction and must extend two cells the opposite way.
 */
export function findBlackStraightShade(P, st, opts = null) {
  const clue = st.clue || P.clue;
  const blacks = st.hasGray ? P.clueCells.filter((i) => clue[i] === BLACK) : P.blacks;
  if (!blacks.length) return [];
  const fp = getFastFaceParity(P, st, opts, false, false);
  if (fp.conflict || fp.F === 0) return [];
  const { EXT, compress, diff } = fp;
  const { rows, cols, ed, ed2, nb } = P;
  const fr = rows - 1, fc = cols - 1;
  const canonFace = (f) => canonFaceOf(P, f);
  const faceAt = (r, c) => (r >= 0 && r < fr && c >= 0 && c < fc ? r * fc + c : EXT);

  const out = [];
  const fast = !!(opts && opts.fast);
  for (let bi = 0; bi < blacks.length; bi++) {
    const i = blacks[bi];
    for (let d = 0; d < 4; d++) {
      const x1 = ed[i * 4 + d], x2 = ed2[i * 4 + d], n1 = nb[i * 4 + d];
      if (x1 < 0 || x2 < 0 || n1 < 0) continue;
      if (st.e[x1] === E_OFF || st.e[x2] === E_OFF) continue;
      const opp1 = ed[i * 4 + (d ^ 2)], opp2 = ed2[i * 4 + (d ^ 2)];
      const needX1 = st.e[x1] === E_UNKNOWN;
      const needOpp1 = opp1 >= 0 && st.e[opp1] === E_UNKNOWN;
      const needOpp2 = opp2 >= 0 && st.e[opp2] === E_UNKNOWN;
      if (!needX1 && !needOpp1 && !needOpp2) continue;

      const nr = (n1 / cols) | 0, nc = n1 % cols;
      const nwRaw = faceAt(nr - 1, nc - 1), neRaw = faceAt(nr - 1, nc);
      const swRaw = faceAt(nr, nc - 1), seRaw = faceAt(nr, nc);
      const pairs = [[nwRaw, seRaw], [neRaw, swRaw]];
      let hit = null;
      for (let pi = 0; pi < 2; pi++) {
        const [rawA, rawB] = pairs[pi];
        const ca = canonFace(rawA), cb = canonFace(rawB);
        if (ca === EXT && cb === EXT) continue; // border corner already handled by blackWall
        if (compress(ca) === EXT && compress(cb) === EXT && diff[ca] === diff[cb]) {
          hit = { fA: rawA, fB: rawB, side: diff[ca] };
          break;
        }
      }
      if (!hit) continue;
      const sets = [];
      if (needX1) sets.push(['e', x1, E_OFF]);
      if (needOpp1) sets.push(['e', opp1, E_ON]);
      if (needOpp2) sets.push(['e', opp2, E_ON]);
      if (!sets.length) continue;
      const diagFaces = [];
      if (hit.fA !== EXT && !P.faceExterior?.[hit.fA]) diagFaces.push(hit.fA);
      if (hit.fB !== EXT && !P.faceExterior?.[hit.fB]) diagFaces.push(hit.fB);
      out.push({
        sets,
        info: {
          cell: i,
          mid: n1,
          blockedDir: d,
          dir: d ^ 2,
          fA: hit.fA,
          fB: hit.fB,
          EXT,
          side: hit.side,
          diagFaces,
        },
      });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * Gray same-diagonal -> Black (`graySameDiag`):
 * A loop passing straight through a vertex always puts both diagonal pairs of touching squares on
 * opposite Inside/Outside sides. So if two diagonally opposite squares around an unresolved gray
 * Masyu circle or gray Shingoki diamond already have the same parity (from shading or edge crossings),
 * it cannot be white/straight and must turn (black/dark).
 */
export function findGraySameDiag(P, st, opts = null) {
  const hasGray = Boolean(st.hasGray);
  const hasGraySh = Boolean(st.hasGrayShingoki && st.shColor);
  if (!hasGray && !hasGraySh) return [];
  const clue = st.clue || P.clue;
  const grays = [];
  if (hasGray) {
    for (let k = 0; k < P.grays.length; k++) {
      const i = P.grays[k];
      if (clue[i] === GRAY) grays.push({ cell: i, kind: 'g' });
    }
  }
  if (hasGraySh) {
    for (let k = 0; k < P.shGrays.length; k++) {
      const i = P.shGrays[k];
      if (st.shColor[i] === GRAY) grays.push({ cell: i, kind: 'sg' });
    }
  }
  if (!grays.length) return [];

  const fp = getFastFaceParity(P, st, opts, false, false);
  if (fp.conflict || fp.F === 0) return [];

  const { EXT, relate, compress, diff } = fp;
  const { rows, cols } = P;
  const fr = rows - 1, fc = cols - 1;
  const canonFace = (f) => canonFaceOf(P, f);
  const faceAt = (r, c) => (r >= 0 && r < fr && c >= 0 && c < fc ? r * fc + c : EXT);

  const fast = !!(opts && opts.fast);
  const out = [];
  for (let gi = 0; gi < grays.length; gi++) {
    const { cell, kind } = grays[gi];
    const r = (cell / cols) | 0, c = cell % cols;
    const nwRaw = faceAt(r - 1, c - 1), neRaw = faceAt(r - 1, c);
    const swRaw = faceAt(r, c - 1), seRaw = faceAt(r, c);
    const pairs = [[nwRaw, seRaw], [neRaw, swRaw]];
    for (let pi = 0; pi < 2; pi++) {
      const [rawA, rawB] = pairs[pi];
      const ca = canonFace(rawA), cb = canonFace(rawB);
      if (ca === EXT && cb === EXT) continue; // board corner: already caught by grayMustBeBlack / shingoki
      if (relate(ca, cb) !== 0) continue;
      const anchored = compress(ca) === EXT;
      const side = anchored ? diff[ca] : -1;
      const diagFaces = [];
      if (rawA !== EXT && !P.faceExterior?.[rawA]) diagFaces.push(rawA);
      if (rawB !== EXT && !P.faceExterior?.[rawB]) diagFaces.push(rawB);
      out.push({
        sets: [[kind, cell, BLACK]],
        info: {
          cell,
          isShingoki: kind === 'sg',
          fA: rawA,
          fB: rawB,
          EXT,
          anchored,
          side,
          diagFaces,
        },
      });
      if (fast) return out;
      break;
    }
  }
  if (!fast && out.length > 1) {
    out.sort((a, b) => (b.info.anchored ? 1 : 0) - (a.info.anchored ? 1 : 0));
  }
  return out;
}

const sfcTempEdges = new Map();

/**
 * Upper-Hard zero-flood straight-through shading cut (`straightFaceCut`, w=54):
 * For any undecided straight-through vertex clue (Masyu white circle, Mid-loop vertex dot,
 * or white Shingoki diamond), tests whether forcing its 2-edge vertical or horizontal fence
 * splits Inside shading into disconnected regions or traps Outside shading away from the
 * board border (pure topological cut, zero shading flood). If exactly one axis breaks shading
 * connectivity, forces the perpendicular axis.
 */
export function findStraightFaceCut(P, st, opts = null) {
  if (!st.face || P.rows < 2 || P.cols < 2) return [];
  const clue = st.clue || P.clue;
  const verts = [];
  const seen = new Uint8Array(P.N);
  for (let i = 0; i < P.N; i++) {
    if (clue[i] === WHITE) {
      seen[i] = 1;
      verts.push({ cell: i, kind: 'masyu' });
    }
  }
  if (P.hasMidloop) {
    for (let mi = 0; mi < P.midloop.length; mi++) {
      const ml = P.midloop[mi];
      if (ml.dir === 'C' && !seen[ml.cell]) {
        seen[ml.cell] = 1;
        verts.push({ cell: ml.cell, kind: 'midloop' });
      }
    }
  }
  if (P.hasShingoki) {
    const shColor = st.shColor || P.shColor;
    for (let si = 0; si < P.shingoki.length; si++) {
      const sh = P.shingoki[si];
      const t = sh.t === 'G' ? (shColor && shColor[sh.cell] === WHITE ? 'W' : 'G') : sh.t;
      if (t === 'W' && !seen[sh.cell]) {
        seen[sh.cell] = 1;
        verts.push({ cell: sh.cell, kind: 'shingoki', n: sh.n });
      }
    }
  }
  if (!verts.length) return [];

  const stepCache = opts && opts.stepCache ? opts.stepCache : null;
  const base = getAnchoredFaceState(P, st, stepCache);
  if (!base || base.baseBroken) return [];
  let inN = 0, outN = 0;
  for (let f = 0; f < base.F; f++) {
    if (base.col[f] === FACE_IN) inN++;
    else if (base.col[f] === FACE_OUT) outN++;
  }
  if (inN < 2 && outN < 1) return [];

  const e = st.e;
  const ed = P.ed;
  const out = [];

  for (let vi = 0; vi < verts.length; vi++) {
    const vc = verts[vi];
    const i = vc.cell;
    const b4 = i * 4;
    const u = ed[b4 + 0], r = ed[b4 + 1], dn = ed[b4 + 2], l = ed[b4 + 3];
    const vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF
      && (l < 0 || e[l] !== E_ON) && (r < 0 || e[r] !== E_ON);
    const hOk = l >= 0 && r >= 0 && e[l] !== E_OFF && e[r] !== E_OFF
      && (u < 0 || e[u] !== E_ON) && (dn < 0 || e[dn] !== E_ON);
    if (!vOk || !hOk) continue;
    if (e[u] !== E_UNKNOWN && e[dn] !== E_UNKNOWN && e[l] !== E_UNKNOWN && e[r] !== E_UNKNOWN) continue;

    sfcTempEdges.clear();
    sfcTempEdges.set(u, E_ON);
    sfcTempEdges.set(dn, E_ON);
    sfcTempEdges.set(l, E_OFF);
    sfcTempEdges.set(r, E_OFF);
    const vSplit = checkFaceSplit(P, st, { tempEdges: sfcTempEdges, flood: 'none', stepCache });

    sfcTempEdges.clear();
    sfcTempEdges.set(l, E_ON);
    sfcTempEdges.set(r, E_ON);
    sfcTempEdges.set(u, E_OFF);
    sfcTempEdges.set(dn, E_OFF);
    const hSplit = checkFaceSplit(P, st, { tempEdges: sfcTempEdges, flood: 'none', stepCache });

    if (Boolean(vSplit) === Boolean(hSplit)) continue;

    const forcedAxis = vSplit ? 'h' : 'v';
    const split = vSplit || hSplit;
    const sets = [];
    if (forcedAxis === 'h') {
      if (e[l] === E_UNKNOWN) sets.push(['e', l, E_ON]);
      if (e[r] === E_UNKNOWN) sets.push(['e', r, E_ON]);
      if (e[u] === E_UNKNOWN) sets.push(['e', u, E_OFF]);
      if (e[dn] === E_UNKNOWN) sets.push(['e', dn, E_OFF]);
    } else {
      if (e[u] === E_UNKNOWN) sets.push(['e', u, E_ON]);
      if (e[dn] === E_UNKNOWN) sets.push(['e', dn, E_ON]);
      if (e[l] === E_UNKNOWN) sets.push(['e', l, E_OFF]);
      if (e[r] === E_UNKNOWN) sets.push(['e', r, E_OFF]);
    }
    if (!sets.length) continue;

    out.push({
      sets,
      info: {
        cell: i,
        kind: vc.kind,
        n: vc.n,
        forcedAxis,
        badAxis: forcedAxis === 'h' ? 'v' : 'h',
        reason: split.reason,
        trapped: split.trapped || null,
        compA: split.compA || null,
        compB: split.compB || null,
        badEdges: forcedAxis === 'h' ? [u, dn] : [l, r],
      },
    });
    if (opts && opts.fast) return out;
  }
  return out;
}

export { getAnchoredFaceState, checkFaceSplit } from './dual_solver.js';
