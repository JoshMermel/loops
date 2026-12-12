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
import { WHITE, BLACK, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT } from './logic.js';
import { getDualEdges } from './dual.js';
import { applySlitherParity } from './variants/slitherlink.js';
import { VARIANTS_CANONICAL } from './variants/index.js';

/** Convert dual face index (0..F-1) to { r, c } or null for EXT. */
export function faceCoords(P, f) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
  if (f < 0 || f >= F) return null;
  return { r: (f / fc) | 0, c: f % fc };
}

let fpParent = new Int32Array(0);
let fpDiff = new Uint8Array(0);
let fpStack = new Int32Array(0);
let bfsPrev = new Int32Array(0);
let bfsDist = new Int32Array(0);
let bfsQueue = new Int32Array(0);

// Reusable scratch buffers for O(V + E) Tarjan findShadeConnect
let scV = 0, scE = 0;
let scCol, scHead, scSeenW, scIsTarget, scDisc, scLow, scTCnt;
let scStackU, scStackE, scStackPE, scParentEdge, scIsArtic, scVis, scVis2, scPktSeen, scQ;
let scTo, scEdgeX, scNext, scBridgeEdge, scUnkX, scUnkU, scUnkV;

function ensureScScratch(V, numEdges) {
  if (V > scV) {
    scV = V;
    scCol = new Int8Array(V);
    scHead = new Int32Array(V);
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
    scPktSeen = new Uint8Array(V);
    scQ = new Int32Array(V);
  }
  if (numEdges > scE) {
    scE = numEdges;
    scTo = new Int32Array(numEdges * 2);
    scEdgeX = new Int32Array(numEdges * 2);
    scNext = new Int32Array(numEdges * 2);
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
export function buildFaceParity(P, st, { buildGraph = true, useClues = true, useSlither = false } = {}) {
  const { rows, cols } = P;
  const fr = rows - 1, fc = cols - 1;
  if (fr <= 0 || fc <= 0) {
    return { EXT: 0, F: 0, find: () => [0, 0], relate: () => -1, adj: [], conflict: false };
  }
  const F = fr * fc;
  const EXT = F;
  const V = F + 1;

  const parent = buildGraph ? new Int32Array(V) : (fpParent.length >= V ? fpParent : (fpParent = new Int32Array(V)));
  const diff = buildGraph ? new Uint8Array(V) : (fpDiff.length >= V ? fpDiff : (fpDiff = new Uint8Array(V)));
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

  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.hasVoids ? P.faceRep : null;
  const canonFace = (f) => {
    if (f < 0 || f >= F) return EXT;
    if (faceExt) {
      if (faceExt[f]) return EXT;
      return faceRep[f];
    }
    return f;
  };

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
      if (faceExt && faceExt[f]) continue;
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
  const runSlither = Boolean(useSlither && P.hasSlither);
  const variantStraight = [];
  const variantTurn = [];
  if (useClues) {
    for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
      const v = VARIANTS_CANONICAL[vi];
      if (!v.vertexParity || !v.active(P)) continue;
      const vp = v.vertexParity(P, st);
      if (!vp) continue;
      if (vp.straight) for (let i = 0; i < vp.straight.length; i++) variantStraight.push(vp.straight[i]);
      if (vp.turn) for (let i = 0; i < vp.turn.length; i++) variantTurn.push(vp.turn[i]);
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

  if (blacks.length > 0 || runSlither || variantTurn.length > 0) {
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

    const slitherCtx = runSlither ? {
      EXT,
      canonFace,
      buildGraph,
      relate,
      link: (u, v, xor, reason) => link(u, v, xor, buildGraph ? reason : null),
      hasConflict: () => conflict,
      markConflict: () => { conflict = true; },
    } : null;

    let progress = true;
    while (progress && !conflict) {
      progress = false;
      if (runSlither && applySlitherParity(P, st, slitherCtx)) progress = true;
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

/**
 * Propagate free Auto-Shade face colors in-place into `st.face` (border + variant anchors +
 * existing `st.face` across known `E_ON` / `E_OFF` edges and interior void holes).
 * Matches `autoShadeCompute` in `js/marks.js` and is a no-op when `st.face` is null.
 */
export function syncAutoFace(P, st) {
  if (!st.face) return;
  const fp = buildFaceParity(P, st, { buildGraph: false, useClues: false, useSlither: false });
  if (fp.conflict || fp.F === 0) return;
  const { F, EXT, compress, diff } = fp;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.hasVoids ? P.faceRep : null;
  for (let f = 0; f < F; f++) {
    if (st.face[f] !== 0 || (faceExt && faceExt[f])) continue;
    const cf = faceRep ? faceRep[f] : f;
    if (compress(cf) === EXT) {
      st.face[f] = diff[cf] === 1 ? FACE_IN : FACE_OUT;
    }
  }
}

/**
 * Shared finder for Inside/Outside dual-face parity.
 * - `useClues: false, anchoredOnly: true` -> `findFaceShade` (exact match to Auto-Shade: border-anchored lines & X's only)
 * - `useClues: true, anchoredOnly: false` -> `findFaceClue` / `findFaceSlither`
 *   When `st.face` is tracked and anchored deductions exist, emits first-class face-shading moves
 *   `['f', face, FACE_IN|FACE_OUT]` for the first newly deduced square(s) along the proof chain;
 *   otherwise emits edge moves `['e', x, E_ON|E_OFF]` directly (unanchored Side A/B or fallback).
 */
function findFaceParityCore(P, st, opts, { useClues, useSlither = false, anchoredOnly }) {
  const fast = !!(opts && opts.fast);
  if (st.face) syncAutoFace(P, st);
  const fp = buildFaceParity(P, st, { buildGraph: !fast, useClues, useSlither });
  if (fp.conflict || fp.F === 0) return [];
  const { EXT, compress, diff, relate, adj, edgeFaceA, edgeFaceB } = fp;
  const emitFaces = Boolean(useClues && st.face);
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;
  const holeList = P.hasVoids ? P.holeList : null;
  const expandFaceSets = (facePairs) => {
    const sets = [];
    const seen = new Set();
    for (const { f, par } of facePairs) {
      const val = par === 1 ? FACE_IN : FACE_OUT;
      const hid = faceHoleId ? faceHoleId[f] : -1;
      if (hid >= 0) {
        for (const hf of holeList[hid]) {
          if (!seen.has(hf)) { seen.add(hf); sets.push(['f', hf, val]); }
        }
      } else if (!seen.has(f)) {
        seen.add(f);
        sets.push(['f', f, val]);
      }
    }
    return sets;
  };

  if (fast) {
    const out = [];
    const seenF = emitFaces ? new Set() : null;
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0 || st.e[x] !== E_UNKNOWN) continue;
      const fA = edgeFaceA(x), fB = edgeFaceB(x);
      const rel = relate(fA, fB);
      if (rel === -1) continue;
      const anc = compress(fA) === EXT;
      if (anchoredOnly && !anc) continue;
      if (emitFaces && anc) {
        const unsh = [];
        if (fA !== EXT && st.face[fA] === 0 && !seenF.has(fA)) { seenF.add(fA); unsh.push({ f: fA, par: diff[fA] }); }
        if (fB !== EXT && st.face[fB] === 0 && !seenF.has(fB)) { seenF.add(fB); unsh.push({ f: fB, par: diff[fB] }); }
        if (unsh.length) {
          out.push({ sets: expandFaceSets(unsh), info: { faceOnly: true, anchored: true } });
          continue;
        }
      }
      out.push({ sets: [['e', x, rel === 1 ? E_ON : E_OFF]], info: { edge: x, val: rel === 1 ? E_ON : E_OFF } });
    }
    return out;
  }

  // First collect forced edges so we skip BFS completely when nothing is forced
  const hits = [];
  let anyAnchored = false;
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0 || st.e[x] !== E_UNKNOWN) continue;
    const fA = edgeFaceA(x), fB = edgeFaceB(x);
    const rel = relate(fA, fB);
    if (rel === -1) continue;
    const rootA = compress(fA);
    const parA = diff[fA];
    const anchored = rootA === EXT;
    if (anchoredOnly && !anchored) continue;
    if (anchored) anyAnchored = true;
    hits.push({ x, fA, fB, rel, anchored, parA });
  }
  if (!hits.length) return [];

  // One single BFS from EXT serves ALL anchored edges
  const extTree = anyAnchored ? bfsTree(adj, EXT) : null;
  const out = [];
  const faceOutByKey = emitFaces && anyAnchored ? new Map() : null;

  for (let hi = 0; hi < hits.length; hi++) {
    const { x, fA, fB, rel, anchored, parA } = hits[hi];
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

    if (anchored) {
      const pA = extractPath(extTree, EXT, fA) || [];
      const pB = extractPath(extTree, EXT, fB) || [];
      const [near, far, pNear, pFar, parNear] = pA.length <= pB.length
        ? [fA, fB, pA, pB, parA]
        : [fB, fA, pB, pA, parA ^ rel];
      const direct = pFar.length > 1 ? shortestPath(adj, near, far, pFar.length - 1) : null;
      chains = direct ? [pNear, direct] : [pA, pB];
    } else {
      const direct = shortestPath(adj, fA, fB) || [];
      chains = [direct];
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
          if (s.to !== EXT && st.face[s.to] === 0 && s.reason.kind !== 'knownFace') {
            firstStep = s;
            // Keep only non-knownFace steps up to and including firstStep
            prefixChain = ch.slice(0, si + 1).filter((stStep) => stStep.reason.kind !== 'knownFace');
            break;
          }
        }
        if (firstStep) break;
      }
      if (firstStep) {
        const targetPairs = [{ f: firstStep.to, par: diff[firstStep.to] }];
        // Group simultaneous sibling faces proven by the exact same rule firing (e.g. a 2 forcing both remaining neighbors)
        const srcAdj = adj[firstStep.from];
        for (let ai = 0; ai < srcAdj.length; ai++) {
          const e2 = srcAdj[ai];
          if (e2.reason !== firstStep.reason) continue;
          const f2 = e2.to;
          if (f2 === EXT || f2 === firstStep.to || st.face[f2] !== 0) continue;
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

    const hops = chains.reduce((acc, c) => acc + c.filter((s) => s.reason.kind !== 'knownFace').length, 0);
    const clues = [];
    const seenClue = new Set();
    const slitherFaces = [];
    const seenSlFace = new Set();
    const addReasonHighlights = (reason) => {
      if (!reason || reason.kind === 'knownFace') return;
      if (reason.cell !== undefined && !seenClue.has(reason.cell)) {
        seenClue.add(reason.cell);
        clues.push(reason.cell);
      }
      if (reason.face !== undefined && !seenSlFace.has(reason.face)) {
        seenSlFace.add(reason.face);
        slitherFaces.push(reason.face);
      }
      if (reason.face2 !== undefined && !seenSlFace.has(reason.face2)) {
        seenSlFace.add(reason.face2);
        slitherFaces.push(reason.face2);
      }
    };
    const isClueReason = (k) => (
      k === 'slitherMod2' || k === 'slitherPair' || k === 'slitherCount' || k === 'slither33' || k === 'slitherDiag33'
      || k === 'slither0' || k === 'blackLeg' || k.endsWith('Diag')
    );
    const faceRep = P.hasVoids ? P.faceRep : null;
    const canonOf = (f) => (f < 0 || f >= fp.F ? EXT : (faceRep ? faceRep[f] : f));
    const annotateMod2 = (step, depth = 0) => {
      const r = step.reason;
      if (!r || (r.kind !== 'slitherMod2' && r.kind !== 'slitherPair') || !r.from) return;
      const [u, v] = r.from;
      const fromXor = r.fromXor;
      if (u === v) {
        step.premise = { kind: 'sameNode', node: u };
        return;
      }
      // Prefer concrete own-sides check on st.e (e.g. "3 square already has 2 sides drawn") even when neighbors are already shaded
      if (P.faceEdges && r.face >= 0) {
        const fc = P.cols - 1;
        const sr = (r.face / fc) | 0, sc = r.face % fc;
        const f4 = r.face * 4;
        const nbFaces = [
          canonOf(sr > 0 ? (sr - 1) * fc + sc : EXT),
          canonOf(sc + 1 < fc ? sr * fc + sc + 1 : EXT),
          canonOf(sr + 1 < P.rows - 1 ? (sr + 1) * fc + sc : EXT),
          canonOf(sc > 0 ? sr * fc + sc - 1 : EXT),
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
        && pPath[0].to === canonOf(r.face)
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
      const clueSteps = pPath ? pPath.filter((ps) => isClueReason(ps.reason.kind)) : [];
      if (clueSteps.length > 0 && depth < 3) {
        for (const ps of clueSteps) {
          addReasonHighlights(ps.reason);
          if (ps.reason.kind === 'slitherMod2' || ps.reason.kind === 'slitherPair') annotateMod2(ps, depth + 1);
        }
        step.premise = { kind: 'chained', u, v, fromXor, steps: clueSteps };
        return;
      }
      const anc = compress(u) === EXT;
      if (anc) {
        recordFace(u, diff[u]);
        recordFace(v, diff[v]);
      }
      step.premise = { kind: 'shadedPair', u, v, fromXor, anchored: anc, parU: diff[u], parV: diff[v] };
    };
    for (const ch of chains) {
      for (const s of ch) {
        addReasonHighlights(s.reason);
        if (s.reason.kind === 'slitherMod2' || s.reason.kind === 'slitherPair') annotateMod2(s, 0);
      }
    }

    if (faceTarget) {
      const sets = expandFaceSets(faceTarget.targetPairs);
      const key = sets.map(([, fi, fv]) => `${fi}:${fv}`).join(',');
      const ch0 = chains[0];
      const startPar = ch0 && ch0.length
        ? (ch0[0].from === EXT ? 0 : diff[ch0[0].from])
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
          clues,
          slitherFaces,
          facesIn,
          facesOut,
          shadeOnly: false,
        },
      };
      const prev = faceOutByKey.get(key);
      if (!prev || cand.info.hops < prev.info.hops) faceOutByKey.set(key, cand);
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
        clues,
        slitherFaces,
        facesIn,
        facesOut,
        shadeOnly: !useClues,
      },
    });
  }

  if (faceOutByKey && faceOutByKey.size > 0) {
    const faceOut = [...faceOutByKey.values()];
    faceOut.sort((a, b) => (
      a.info.hops - b.info.hops
      || b.sets.length - a.sets.length
      || a.sets[0][1] - b.sets[0][1]
    ));
    return faceOut;
  }

  out.sort((a, b) => (
    a.info.hops - b.info.hops
    || (b.info.anchored ? 1 : 0) - (a.info.anchored ? 1 : 0)
    || a.info.edge - b.info.edge
  ));
  return out;
}

/** Basic Auto-Shade parity: edges flanked by two border-anchored squares already shaded via lines & X's. */
export function findFaceShade(P, st, opts = null) {
  return findFaceParityCore(P, st, opts, { useClues: false, anchoredOnly: true });
}

/** Advanced circle/relative Inside/Outside parity: includes white diagonals, black 3-to-1 corners, and unanchored chains. */
export function findFaceClue(P, st, opts = null) {
  return findFaceParityCore(P, st, opts, { useClues: true, useSlither: false, anchoredOnly: false });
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
function findShadeConnectCore(P, st, opts, advanced) {
  const fast = !!(opts && opts.fast);
  if (st.face) syncAutoFace(P, st);
  const fp = buildFaceParity(P, st, { buildGraph: false, useClues: advanced, useSlither: advanced });
  if (fp.conflict || fp.F === 0) return [];

  const { F, EXT, compress, diff } = fp;
  const V = F + 1;
  const numEdges = P.numEdges;
  const dual = getDualEdges(P);
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.hasVoids ? P.faceRep : null;
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;
  const holeList = P.hasVoids ? P.holeList : null;

  ensureScScratch(V, numEdges);
  const col = scCol, head = scHead, seenW = scSeenW, isTarget = scIsTarget;
  const disc = scDisc, low = scLow, tCnt = scTCnt;
  const stackU = scStackU, stackE = scStackE, stackPE = scStackPE;
  const parentEdge = scParentEdge, isArtic = scIsArtic, vis = scVis, vis2 = scVis2, pktSeen = scPktSeen, q = scQ;
  const to = scTo, edgeX = scEdgeX, next = scNext, bridgeEdge = scBridgeEdge;
  const unkX = scUnkX, unkU = scUnkU, unkV = scUnkV;

  // Build flat CSR dual-face adjacency over all non-ON edges in reverse x order so adjacency lists
  // iterate in ascending x order (matching original push order).
  head.fill(-1, 0, V);
  let ptr = 0;
  let unkCount = 0;
  const e = st.e;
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
  if (!unkCount) return [];

  // Targeted BFS used only in non-fast (hint) mode to collect trapped faces for an actual hit
  const bfsCollect = (start, forbidColor, banNode, banEdge) => {
    vis.fill(0, 0, V);
    if (start === banNode || col[start] === forbidColor || col[start] === -2) return;
    let qh = 0, qt = 0;
    vis[start] = 1;
    q[qt++] = start;
    while (qh < qt) {
      const u = q[qh++];
      for (let he = head[u]; he !== -1; he = next[he]) {
        const x = edgeX[he];
        if (x === banEdge) continue;
        const v = to[he];
        if (v === banNode || vis[v]) continue;
        const c = col[v];
        if (c === forbidColor || c === -2) continue;
        vis[v] = 1;
        q[qt++] = v;
      }
    }
  };

  const expandNode = (u, dst) => {
    if (u === EXT) return;
    const hid = faceHoleId ? faceHoleId[u] : -1;
    if (hid >= 0) {
      const grp = holeList[hid];
      for (let i = 0; i < grp.length; i++) dst.push(grp[i]);
    } else {
      dst.push(u);
    }
  };

  const out = [];

  // Single O(V + E) iterative Tarjan DFS finds ALL articulation faces and bridge edges for one side of a component.
  // col[u] semantics for the active component:
  //   0 / 1 = the two opposite sides of the component (side = target side, forbidColor = side ^ 1)
  //   -1    = uncolored (passable, NOT in this component)
  //   -2    = non-representative void alias (impassable)
  // When `anchored` is false (relative component), col[EXT] = -1 so EXT stays passable (Outside shortcuts allowed)
  // and EXT is never treated as a colored neighbor of `w`.
  const scanSide = (side, startNode, targets, anchored, oppNodes) => {
    const forbidColor = side ^ 1;
    if (col[startNode] === forbidColor || col[startNode] === -2) return;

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
    stackE[0] = head[startNode];
    stackPE[0] = -1;
    let top = 1;

    while (top > 0) {
      const idx = top - 1;
      const u = stackU[idx];
      const he = stackE[idx];
      if (he !== -1) {
        stackE[idx] = next[he];
        if (he === (stackPE[idx] ^ 1)) continue; // skip reverse of tree half-edge (preserves parallel edges)
        const v = to[he];
        const c = col[v];
        if (c === forbidColor || c === -2) continue;
        if (disc[v] === 0) {
          disc[v] = low[v] = ++timer;
          tCnt[v] = isTarget[v];
          parentEdge[v] = edgeX[he];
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
          if (tCnt[u] > 0) {
            if (p !== startNode && low[u] >= disc[p]) isArtic[p] = 1;
            if (low[u] > disc[p]) bridgeEdge[parentEdge[u]] = 1;
          }
        }
      }
    }

    // Baseline reachability check: skip if already disconnected (invalid state)
    if (tCnt[startNode] < targets.length) return;

    // 1. Face bottlenecks: uncolored articulation node `w` adjacent to >= 1 known-colored node via an E_UNKNOWN edge
    seenW.fill(0, 0, V);
    for (let i = 0; i < unkCount; i++) {
      const u = unkU[i], v = unkV[i];
      if (col[u] === -1 && u !== EXT && (col[v] === 0 || col[v] === 1)) seenW[u] = 1;
      if (col[v] === -1 && v !== EXT && (col[u] === 0 || col[u] === 1)) seenW[v] = 1;
    }
    const faceMode = anchored ? (side === 0 ? 'outFace' : 'inFace') : 'relFace';
    for (let w = 0; w < F; w++) {
      if (!seenW[w] || !isArtic[w]) continue;

      // Node `w` MUST have color `side`; verify at least one undecided edge borders `w` against a known neighbor
      let hasAdjEdge = false;
      const edgeSets = [];
      for (let he = head[w]; he !== -1; he = next[he]) {
        const x = edgeX[he];
        if (e[x] !== E_UNKNOWN) continue;
        const cTo = col[to[he]];
        if (cTo !== 0 && cTo !== 1) continue;
        hasAdjEdge = true;
        if (!anchored || !st.face) edgeSets.push(['e', x, cTo === side ? E_OFF : E_ON]);
      }
      if (!hasAdjEdge) continue;

      const focusFaces = [];
      expandNode(w, focusFaces);
      const sets = (anchored && st.face && st.face[w] === 0)
        ? focusFaces.map((f) => ['f', f, side === 1 ? FACE_IN : FACE_OUT])
        : edgeSets;
      if (!sets.length) continue;

      if (fast) {
        out.push({ sets, info: { mode: faceMode, face: w, side, anchored } });
        return; // in fast mode, one hit suffices for rate()
      }
      bfsCollect(startNode, forbidColor, w, -1);
      let firstTrapped = -1;
      const trapped = [];
      for (let i = 0; i < targets.length; i++) {
        if (!vis[targets[i]]) {
          if (firstTrapped < 0) firstTrapped = targets[i];
          expandNode(targets[i], trapped);
        }
      }
      const info = {
        mode: faceMode,
        face: w,
        side,
        anchored,
        trappedFace: firstTrapped,
        trapped,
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

    // 2. Single-edge doorway / bridge: closing undecided edge `x` directly disconnects a target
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
      bfsCollect(startNode, forbidColor, -1, x);
      let firstTrapped = -1;
      const trapped = [];
      for (let t = 0; t < targets.length; t++) {
        if (!vis[targets[t]]) {
          if (firstTrapped < 0) firstTrapped = targets[t];
          expandNode(targets[t], trapped);
        }
      }
      const info = {
        mode: edgeMode,
        edge: x,
        side,
        anchored,
        trappedFace: firstTrapped,
        trapped,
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
  // Multi-seed BFS over non-ON dual edges into `outVis`, avoiding `forbidColor` (and -2 void aliases).
  const bfsSeeds = (seeds, forbidColor, outVis) => {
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
        const v = to[he];
        if (outVis[v]) continue;
        const c = col[v];
        if (c === forbidColor || c === -2) continue;
        outVis[v] = 1;
        q[qt++] = v;
      }
    }
  };

  if (outNodes.length) scanSide(0, EXT, outNodes, true, inNodes);
  if (inNodes.length >= 2 && !(fast && out.length)) scanSide(1, inNodes[0], inNodes, true, outNodes);

  // Enclosed uncolored pockets (Jordan Curve reachability):
  //   - Uncolored pocket cut off from EXT by known Inside + loop lines -> MUST be Inside (`pocketIn`).
  //   - Uncolored pocket cut off from known Inside by known Outside + loop lines -> MUST be Outside (`pocketOut`).
  if (inNodes.length > 0 && !(fast && out.length)) {
    bfsSeeds([EXT], 1, vis);
    bfsSeeds(inNodes, 0, vis2);
    // Abort on contradictory state (an uncolored face unreachable from BOTH EXT and Inside)
    let pocketConflict = false;
    for (let f = 0; f < F; f++) {
      if (col[f] === -1 && !vis[f] && !vis2[f]) { pocketConflict = true; break; }
    }
    if (!pocketConflict) {
      const emitPockets = (wantSide, reachArr) => {
        const wantFace = wantSide === 1 ? FACE_IN : FACE_OUT;
        const mode = wantSide === 1 ? 'pocketIn' : 'pocketOut';
        pktSeen.fill(0, 0, V);
        for (let f = 0; f < F; f++) {
          if (col[f] !== -1 || reachArr[f] || pktSeen[f]) continue;
          // Group connected unreachable uncolored faces into one pocket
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
          const pocketFaces = [];
          for (let i = 0; i < nodes.length; i++) expandNode(nodes[i], pocketFaces);
          let sets;
          if (st.face) {
            sets = [];
            for (let i = 0; i < pocketFaces.length; i++) {
              const pf = pocketFaces[i];
              if (st.face[pf] === 0) sets.push(['f', pf, wantFace]);
            }
          } else {
            sets = [];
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
          if (!sets.length) continue;
          if (fast) {
            out.push({ sets, info: { mode, face: nodes[0], side: wantSide, anchored: true } });
            return;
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
                expandNode(v, wallFaces);
              }
            }
          }
          const inFaces = wantSide === 0 ? [] : wallFaces;
          if (wantSide === 0) {
            for (let i = 0; i < inNodes.length; i++) expandNode(inNodes[i], inFaces);
          }
          out.push({
            sets,
            info: {
              mode,
              face: nodes[0],
              side: wantSide,
              anchored: true,
              pocketFaces,
              wallFaces,
              inFaces,
            },
          });
        }
      };
      emitPockets(1, vis);
      if (!(fast && out.length)) emitPockets(0, vis2);
    }
  }

  // Advanced mode: unanchored relative parity components (Pass 1: enclosed anchoring using live `col`; Pass 2: bottlenecks)
  if (relGroups && !(fast && out.length)) {
    const extSeed = [EXT];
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
      // `col` currently holds EXT's known faces (0/1), -1 uncolored, -2 void aliases.
      // Temporarily mark `oppNodes` as 1 (blocker for EXT), run BFS, then restore to -1.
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
      if (inNodes.length > 0) {
        for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = 0;
        bfsSeeds(inNodes, 0, vis2);
        for (let i = 0; i < oppNodes.length; i++) col[oppNodes[i]] = -1;
        let trapIn = -1;
        for (let i = 0; i < sideNodes.length; i++) {
          if (!vis2[sideNodes[i]]) { trapIn = sideNodes[i]; break; }
        }
        if (trapIn >= 0) {
          const trappedNodes = [];
          const trapped = [];
          for (let i = 0; i < sideNodes.length; i++) {
            if (!vis2[sideNodes[i]]) { trappedNodes.push(sideNodes[i]); expandNode(sideNodes[i], trapped); }
          }
          const wallOppFaces = fast ? [] : collectTrapWall(trappedNodes, oppNodes, 0);
          return { kind: 'anchorInTrap', sideMustBe: 0, trappedFace: trapIn, trapped, wallOppFaces };
        }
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
      const hitSide = anchorHit.sideMustBe; // 1 = Inside, 0 = Outside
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

    // Pass 2: unanchored same-side bottlenecks (keeping EXT passable)
    if (!(fast && out.length)) {
      col.fill(-2, 0, V);
      col[EXT] = -1;
      for (let f = 0; f < F; f++) {
        if (faceExt && faceExt[f]) continue;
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

export function findShadeConnect(P, st, opts = null) {
  return findShadeConnectCore(P, st, opts, false);
}

/**
 * Advanced Inside/Outside connectivity bottleneck rule:
 * Same Jordan Curve connectivity logic as `findShadeConnect`, powered by full `faceClue` / `faceSlither`
 * parity — including unanchored relative Side A / Side B connectivity (keeping `EXT` passable).
 */
export function findShadeConnectClue(P, st, opts = null) {
  return findShadeConnectCore(P, st, opts, true);
}

/** Slitherlink (and hybrid Slitherlink+Masyu) Inside/Outside parity across numbered faces and circles. */
export function findFaceSlither(P, st, opts = null) {
  if (!P.hasSlither) return [];
  return findFaceParityCore(P, st, opts, { useClues: true, useSlither: true, anchoredOnly: false });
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
  if (st.face) syncAutoFace(P, st);
  const fp = buildFaceParity(P, st, { buildGraph: false, useClues: false, useSlither: false });
  if (fp.conflict || fp.F === 0) return [];
  const { EXT, compress, diff } = fp;
  const { rows, cols, ed, ed2, nb } = P;
  const fr = rows - 1, fc = cols - 1;
  const faceExt = P.hasVoids ? P.faceExterior : null;
  const faceRep = P.hasVoids ? P.faceRep : null;
  const canonFace = (f) => {
    if (f === EXT) return EXT;
    if (faceExt && faceExt[f]) return EXT;
    return faceRep ? faceRep[f] : f;
  };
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
      if (hit.fA !== EXT && !(faceExt && faceExt[hit.fA])) diagFaces.push(hit.fA);
      if (hit.fB !== EXT && !(faceExt && faceExt[hit.fB])) diagFaces.push(hit.fB);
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
