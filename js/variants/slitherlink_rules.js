// Slitherlink human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { NONE, WHITE, OFF, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT, DR, DC } from '../constants.js';
import { getDualEdges, canonFaceOf, createParityDSU } from '../dual.js';
import { getAnchoredFaceState, checkFaceSplit, buildOffBlankSuperNodes, linkKnownDualEdges } from '../dual_solver.js';
import { CORNER_SPEC } from './slitherlink.js';

// ------------------------------------------------------------ Exact solver propagation & parity

const PARITY_PAIRS = [[0, 1, 2, 3], [0, 2, 1, 3], [0, 3, 1, 2]];
const scratchNb = new Int32Array(4);
const scratchRel = new Int8Array(4);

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



// ------------------------------------------------------------ Human-style solving rules

const isBlockedDir = (P, st, v, d) => {
  const x = P.ed[v * 4 + d];
  if (x < 0 || st.e[x] === E_OFF) return true;
  const j = P.nb[v * 4 + d];
  return j < 0 || st.cell[j] === OFF;
};

function evalSlitherZeroCountOne(sc, fe, e) {
  const f4 = sc.f * 4;
  const e0 = fe[f4], e1 = fe[f4 + 1], e2 = fe[f4 + 2], e3 = fe[f4 + 3];
  let on = 0, unk = 0;
  if (e0 >= 0) { const v = e[e0]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (e1 >= 0) { const v = e[e1]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (e2 >= 0) { const v = e[e2]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (e3 >= 0) { const v = e[e3]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
  if (unk === 0) return null;
  if (sc.n !== 0 && on !== sc.n && on + unk !== sc.n) return null;
  const val = (sc.n === 0 || on === sc.n) ? E_OFF : E_ON;
  const sets = [];
  if (e0 >= 0 && e[e0] === E_UNKNOWN) sets.push(['e', e0, val]);
  if (e1 >= 0 && e[e1] === E_UNKNOWN) sets.push(['e', e1, val]);
  if (e2 >= 0 && e[e2] === E_UNKNOWN) sets.push(['e', e2, val]);
  if (e3 >= 0 && e[e3] === E_UNKNOWN) sets.push(['e', e3, val]);
  return {
    rule: sc.n === 0 ? 'slitherZero' : 'slitherCount',
    sets,
    info: sc.n === 0 ? { face: sc.f, n: 0 } : { face: sc.f, n: sc.n, mode: val === E_OFF ? 'done' : 'fill' },
  };
}

function scanSlitherCornerOne(sc, P, st, onHit) {
  if (sc.n !== 3 && sc.n !== 1) return null;
  const { cols, faceEdges } = P;
  const e = st.e;
  const f4 = sc.f * 4;
  const val = sc.n === 3 ? E_ON : E_OFF;
  for (let ci = 0; ci < 4; ci++) {
    const [dr, dc, fea, feb, , , odA, odB] = CORNER_SPEC[ci];
    const ea = faceEdges[f4 + fea], eb = faceEdges[f4 + feb];
    if (ea < 0 || eb < 0 || (e[ea] !== E_UNKNOWN && e[eb] !== E_UNKNOWN)) continue;
    const v = (sc.r + dr) * cols + (sc.c + dc);
    if (!isBlockedDir(P, st, v, odA) || !isBlockedDir(P, st, v, odB)) continue;
    const sets = [];
    if (e[ea] === E_UNKNOWN) sets.push(['e', ea, val]);
    if (e[eb] === E_UNKNOWN) sets.push(['e', eb, val]);
    const stop = onHit(sets, { face: sc.f, n: sc.n, cell: v });
    if (stop) return stop;
  }
  return null;
}

function scanSlitherLineInOne(sc, P, st, onHit, mode = 'any') {
  if (sc.n === 0) return null;
  if (mode === 'full3' && sc.n !== 3) return null;
  const { cols, faceEdges, ed } = P;
  const e = st.e;
  const f4 = sc.f * 4;
  let on = 0, unk = 0;
  for (let d = 0; d < 4; d++) {
    const x = faceEdges[f4 + d];
    if (x < 0) continue;
    if (e[x] === E_ON) on++;
    else if (e[x] === E_UNKNOWN) unk++;
  }
  const rem = sc.n - on;
  if (rem < 1 || unk !== rem + 1 || unk < 2) return null;
  if (mode === 'full3' && !(sc.n === 3 && rem === 3 && unk === 4)) return null;
  if (mode === 'reduced' && unk >= 4) return null;
  for (let ci = 0; ci < 4; ci++) {
    const [dr, dc, fea, feb, oppA, oppB, odA, odB] = CORNER_SPEC[ci];
    const ea = faceEdges[f4 + fea], eb = faceEdges[f4 + feb];
    if (ea < 0 || eb < 0 || e[ea] !== E_UNKNOWN || e[eb] !== E_UNKNOWN) continue;
    const v = (sc.r + dr) * cols + (sc.c + dc);
    const xA = ed[v * 4 + odA], xB = ed[v * 4 + odB];
    const onA = xA >= 0 && e[xA] === E_ON;
    const onB = xB >= 0 && e[xB] === E_ON;
    if (onA === onB) continue; // need exactly one outside line entering v
    const otherOut = onA ? xB : xA;
    const eoA = faceEdges[f4 + oppA], eoB = faceEdges[f4 + oppB];
    if ((eoA < 0 || e[eoA] !== E_UNKNOWN) && (eoB < 0 || e[eoB] !== E_UNKNOWN)
      && (otherOut < 0 || e[otherOut] !== E_UNKNOWN)) continue;
    const sets = [];
    if (eoA >= 0 && e[eoA] === E_UNKNOWN) sets.push(['e', eoA, E_ON]);
    if (eoB >= 0 && e[eoB] === E_UNKNOWN) sets.push(['e', eoB, E_ON]);
    if (otherOut >= 0 && e[otherOut] === E_UNKNOWN) sets.push(['e', otherOut, E_OFF]);
    const stop = onHit(sets, { face: sc.f, n: sc.n, cell: v, rem, unk });
    if (stop) return stop;
  }
  return null;
}

/** 0 face -> cross out all 4 surrounding edges. */
function findSlitherZero(P, st) {
  if (!P.hasSlither) return [];
  const { slither, faceEdges } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 0) continue;
    const hit = evalSlitherZeroCountOne(sc, faceEdges, e);
    if (hit) out.push({ sets: hit.sets, info: hit.info });
  }
  return out;
}

/** Numbered face count completion (on === n -> X rest; on + unk === n -> draw rest). */
function findSlitherCount(P, st) {
  if (!P.hasSlither) return [];
  const { slither, faceEdges } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n === 0) continue;
    const hit = evalSlitherZeroCountOne(sc, faceEdges, e);
    if (hit) out.push({ sets: hit.sets, info: hit.info });
  }
  return out;
}

/** Corner patterns on a 3 or 1 at any corner vertex whose two outside exits are blocked (board corner, 0, or X). */
function findSlitherCorner(P, st) {
  if (!P.hasSlither) return [];
  const out = [];
  const push = (sets, info) => { out.push({ sets, info }); return null; };
  for (let k = 0; k < P.slither.length; k++) scanSlitherCornerOne(P.slither[k], P, st, push);
  return out;
}

/**
 * Reduced blocked-corner 2 (`slitherReducedCorner`, Medium 8):
 * At a blocked corner of a `2`, its two corner sides are coupled (both ON or both OFF).
 * - One opposite side OFF + one unknown -> skipping the corner leaves only 1 open side (< 2),
 *   so draw both corner sides and cross out the remaining opposite side.
 * - One opposite side ON + one unknown -> taking the corner would give 3 sides (> 2),
 *   so cross out both corner sides and draw the remaining opposite side.
 */
function findSlitherReducedCorner(P, st) {
  if (!P.hasSlither) return [];
  const { cols, slither, faceEdges } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 2) continue;
    const f4 = sc.f * 4;
    for (let ci = 0; ci < 4; ci++) {
      const [dr, dc, fea, feb, oppA, oppB, odA, odB] = CORNER_SPEC[ci];
      const ea = faceEdges[f4 + fea], eb = faceEdges[f4 + feb];
      if (ea < 0 || eb < 0 || e[ea] !== E_UNKNOWN || e[eb] !== E_UNKNOWN) continue;
      const v = (sc.r + dr) * cols + (sc.c + dc);
      if (!isBlockedDir(P, st, v, odA) || !isBlockedDir(P, st, v, odB)) continue;
      const eoA = faceEdges[f4 + oppA], eoB = faceEdges[f4 + oppB];
      const aS = eoA >= 0 ? e[eoA] : E_OFF;
      const bS = eoB >= 0 ? e[eoB] : E_OFF;
      if ((aS === E_OFF && bS === E_UNKNOWN) || (bS === E_OFF && aS === E_UNKNOWN)) {
        const other = aS === E_UNKNOWN ? eoA : eoB;
        out.push({
          sets: [['e', ea, E_ON], ['e', eb, E_ON], ['e', other, E_OFF]],
          info: { face: sc.f, n: 2, cell: v, mode: 'needCorner' },
        });
      } else if ((aS === E_ON && bS === E_UNKNOWN) || (bS === E_ON && aS === E_UNKNOWN)) {
        const other = aS === E_UNKNOWN ? eoA : eoB;
        out.push({
          sets: [['e', ea, E_OFF], ['e', eb, E_OFF], ['e', other, E_ON]],
          info: { face: sc.f, n: 2, cell: v, mode: 'skipCorner' },
        });
      }
    }
  }
  return out;
}

/** Blocked-corner 2: both corner sides are coupled (both ON or both OFF), forcing adjacent-corner outside exits. */
export function findSlitherCorner2(P, st) {
  if (!P.hasSlither) return [];
  const { cols, slither, faceEdges, ed } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 2) continue;
    const f4 = sc.f * 4;
    for (let ci = 0; ci < 4; ci++) {
      const [dr, dc, fea, feb, , , odA, odB, adjA, adjB] = CORNER_SPEC[ci];
      const v = (sc.r + dr) * cols + (sc.c + dc);
      if (!isBlockedDir(P, st, v, odA) || !isBlockedDir(P, st, v, odB)) continue;
      const ea = faceEdges[f4 + fea], eb = faceEdges[f4 + feb];
      if (ea < 0 || eb < 0) continue;
      // At a blocked-corner 2, ea and eb are coupled (both ON or both OFF), so each adjacent corner
      // has exactly 1 ON edge on the 2 and therefore exactly 1 ON edge among its two outside edges.
      const sets = [];
      for (const [adr, adc, contDir, perpOutDir] of [adjA, adjB]) {
        const av = (sc.r + adr) * cols + (sc.c + adc);
        const xCont = ed[av * 4 + contDir];
        const xPerp = ed[av * 4 + perpOutDir];
        const blkCont = isBlockedDir(P, st, av, contDir);
        const blkPerp = isBlockedDir(P, st, av, perpOutDir);
        if (xCont >= 0 && e[xCont] === E_UNKNOWN && !blkCont) {
          if (blkPerp) sets.push(['e', xCont, E_ON]);
          else if (xPerp >= 0 && e[xPerp] === E_ON) sets.push(['e', xCont, E_OFF]);
        }
        if (xPerp >= 0 && e[xPerp] === E_UNKNOWN && !blkPerp) {
          if (blkCont) sets.push(['e', xPerp, E_ON]);
          else if (xCont >= 0 && e[xCont] === E_ON) sets.push(['e', xPerp, E_OFF]);
        }
      }
      if (sets.length) out.push({ sets, info: { face: sc.f, n: 2, cell: v } });
      // Opposite corner u also receives 0 or 2 sides from the 2, so its two outside exits are coupled (both ON or both OFF).
      const [udr, udc, , , , , uodA, uodB] = CORNER_SPEC[ci ^ 2];
      const u = (sc.r + udr) * cols + (sc.c + udc);
      const uxA = ed[u * 4 + uodA], uxB = ed[u * 4 + uodB];
      const uBlkA = isBlockedDir(P, st, u, uodA), uBlkB = isBlockedDir(P, st, u, uodB);
      const oppSets = [];
      if (uxA >= 0 && e[uxA] === E_UNKNOWN && !uBlkA) {
        if (uBlkB) oppSets.push(['e', uxA, E_OFF]);
        else if (uxB >= 0 && e[uxB] === E_ON) oppSets.push(['e', uxA, E_ON]);
      }
      if (uxB >= 0 && e[uxB] === E_UNKNOWN && !uBlkB) {
        if (uBlkA) oppSets.push(['e', uxB, E_OFF]);
        else if (uxA >= 0 && e[uxA] === E_ON) oppSets.push(['e', uxB, E_ON]);
      }
      if (oppSets.length) out.push({ sets: oppSets, info: { face: sc.f, n: 2, cell: v, oppCell: u } });
    }
  }
  return out;
}

/** Two orthogonally adjacent 3s force 3 parallel segments ON and the 2 collinear extensions off their shared vertices OFF. */
function findSlitherAdjacent3(P, st) {
  if (!P.hasSlither) return [];
  const { rows, cols, slither, slitherNum, faceEdges, ed } = P;
  const fr = rows - 1, fc = cols - 1;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 3) continue;
    const { r, c, f } = sc;
    // Horizontal pair: (r, c) and (r, c+1) share vertical edge right of f
    if (c + 1 < fc && slitherNum[f + 1] === 3 && hasLoopOutsideAdj3(P, st, r, c, r, c + 1, f, f + 1)) {
      const f2 = f + 1;
      const eMid = faceEdges[f * 4 + 1];
      const eLeft = faceEdges[f * 4 + 3];
      const eRight = faceEdges[f2 * 4 + 1];
      const vTop = r * cols + (c + 1);
      const vBot = (r + 1) * cols + (c + 1);
      const extUp = ed[vTop * 4 + 0];
      const extDn = ed[vBot * 4 + 2];
      const sets = [];
      for (const x of [eMid, eLeft, eRight]) if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
      for (const x of [extUp, extDn]) if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      if (sets.length) out.push({ sets, info: { face: f, face2: f2 } });
    }
    // Vertical pair: (r, c) and (r+1, c) share horizontal edge bottom of f
    if (r + 1 < fr && slitherNum[f + fc] === 3 && hasLoopOutsideAdj3(P, st, r, c, r + 1, c, f, f + fc)) {
      const f2 = f + fc;
      const eMid = faceEdges[f * 4 + 2];
      const eTop = faceEdges[f * 4 + 0];
      const eBot = faceEdges[f2 * 4 + 2];
      const vLeft = (r + 1) * cols + c;
      const vRight = (r + 1) * cols + (c + 1);
      const extL = ed[vLeft * 4 + 3];
      const extR = ed[vRight * 4 + 1];
      const sets = [];
      for (const x of [eMid, eTop, eBot]) if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
      for (const x of [extL, extR]) if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      if (sets.length) out.push({ sets, info: { face: f, face2: f2 } });
    }
  }
  return out;
}

/** Two diagonally adjacent 3s force the 2 outer corner edges of each 3 ON. */
function findSlitherDiag3(P, st) {
  if (!P.hasSlither) return [];
  const { rows, cols, slither, slitherNum, faceEdges } = P;
  const fr = rows - 1, fc = cols - 1;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 3) continue;
    const { r, c, f } = sc;
    // SE diagonal: (r, c) and (r+1, c+1)
    if (r + 1 < fr && c + 1 < fc && slitherNum[(r + 1) * fc + (c + 1)] === 3) {
      const f2 = (r + 1) * fc + (c + 1);
      const sets = [];
      for (const x of [faceEdges[f * 4 + 0], faceEdges[f * 4 + 3], faceEdges[f2 * 4 + 1], faceEdges[f2 * 4 + 2]]) {
        if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
      }
      if (sets.length) out.push({ sets, info: { face: f, face2: f2, cell: (r + 1) * cols + (c + 1) } });
    }
    // SW diagonal: (r, c) and (r+1, c-1)
    if (r + 1 < fr && c - 1 >= 0 && slitherNum[(r + 1) * fc + (c - 1)] === 3) {
      const f2 = (r + 1) * fc + (c - 1);
      const sets = [];
      for (const x of [faceEdges[f * 4 + 0], faceEdges[f * 4 + 1], faceEdges[f2 * 4 + 2], faceEdges[f2 * 4 + 3]]) {
        if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
      }
      if (sets.length) out.push({ sets, info: { face: f, face2: f2, cell: (r + 1) * cols + c } });
    }
  }
  return out;
}

/**
 * L9-3 (`slitherCornerDiag3`, Medium 13): two diagonal 3s flanking a board corner
 * (e.g. (0,1)=3 and (1,0)=3 around corner (0,0)) cannot wrap around the corner without forming
 * an isolated 8-edge mini-loop around those 3 squares (or creating a 3-way branch at B1/A2).
 * Forces the 2 corner edges OFF, the 2 inner corner edges ON, and the 2 opposite edges at the
 * shared inner vertex OFF.
 */
function findSlitherCornerDiag3(P, st) {
  if (!P.hasSlither || P.rows < 3 || P.cols < 3) return [];
  const { rows, cols, slither, slitherNum, ed, faceEdges, faceExterior } = P;
  const fr = rows - 1, fc = cols - 1;
  const e = st.e;
  const out = [];
  const dirStep = (d) => (d === 0 ? -cols : d === 1 ? 1 : d === 2 ? cols : -1);
  const corners = [
    [0, 0, 1, 1, 2, 1],             // TL: dr=+1 (D=2), dc=+1 (R=1)
    [0, fc - 1, 1, -1, 2, 3],       // TR: dr=+1 (D=2), dc=-1 (L=3)
    [fr - 1, 0, -1, 1, 0, 1],       // BL: dr=-1 (U=0), dc=+1 (R=1)
    [fr - 1, fc - 1, -1, -1, 0, 3], // BR: dr=-1 (U=0), dc=-1 (L=3)
  ];
  for (let ci = 0; ci < 4; ci++) {
    const [cr, cc, dr, dc, dV, dH] = corners[ci];
    const fC = cr * fc + cc;
    const f1 = cr * fc + (cc + dc);
    const f2 = (cr + dr) * fc + cc;
    if (slitherNum[f1] !== 3 || slitherNum[f2] !== 3) continue;
    if (faceExterior && (faceExterior[fC] || faceExterior[f1] || faceExterior[f2])) continue;
    const vr0 = cr === 0 ? 0 : rows - 1;
    const vc0 = cc === 0 ? 0 : cols - 1;
    const vCorner = vr0 * cols + vc0;
    const vH = vCorner + dirStep(dH);
    const vV = vCorner + dirStep(dV);
    const vMid = vH + dirStep(dV);
    const vH2 = vH + dirStep(dH);
    const vV2 = vV + dirStep(dV);
    const vH2Mid = vH2 + dirStep(dV);
    const vV2Mid = vV2 + dirStep(dH);
    // Verify true corner topology (works safely on shaped boards too)
    if (ed[vCorner * 4 + (dV ^ 2)] >= 0 || ed[vCorner * 4 + (dH ^ 2)] >= 0) continue;
    if (ed[vH * 4 + (dV ^ 2)] >= 0 || ed[vV * 4 + (dH ^ 2)] >= 0) continue;
    const eC1 = ed[vCorner * 4 + dH];
    const eC2 = ed[vCorner * 4 + dV];
    const eIn1 = ed[vH * 4 + dV];
    const eIn2 = ed[vV * 4 + dH];
    const eOut1 = ed[vMid * 4 + dH];
    const eOut2 = ed[vMid * 4 + dV];
    const eF1Top = ed[vH * 4 + dH];
    const eF1Far = ed[vH2 * 4 + dV];
    const eF2Side = ed[vV * 4 + dV];
    const eF2Far = ed[vV2 * 4 + dH];
    if (eC1 < 0 || eC2 < 0 || eIn1 < 0 || eIn2 < 0 || eOut1 < 0 || eOut2 < 0
      || eF1Top < 0 || eF1Far < 0 || eF2Side < 0 || eF2Far < 0) continue;

    // Verify all 4 sides of f1 and f2 are valid
    if (faceEdges[f1 * 4 + 0] < 0 || faceEdges[f2 * 4 + 0] < 0) continue;

    // Check that the 8-edge isolated corner L-loop around {fC, f1, f2} is impossible
    const lLoopEdges = new Set([eC1, eC2, eF1Top, eF1Far, eOut1, eOut2, eF2Far, eF2Side]);
    const lLoopVerts = new Set([vCorner, vH, vH2, vH2Mid, vMid, vV2Mid, vV2, vV]);
    const fDiag = (cr + dr) * fc + (cc + dc);
    const fAdj1 = (cc + 2 * dc >= 0 && cc + 2 * dc < fc) ? cr * fc + (cc + 2 * dc) : -1;
    const fAdj2 = (cr + 2 * dr >= 0 && cr + 2 * dr < fr) ? (cr + 2 * dr) * fc + cc : -1;
    let impossible = P.fullBoard && P.activeCount > 8;
    if (!impossible) {
      for (let k = 0; k < P.clueCells.length; k++) {
        if (!lLoopVerts.has(P.clueCells[k])) { impossible = true; break; }
      }
    }
    if (!impossible) {
      for (let k = 0; k < slither.length; k++) {
        const sc = slither[k];
        if (sc.f === f1 || sc.f === f2) continue;
        if (sc.f === fC || sc.f === fDiag) { if (sc.n !== 2) { impossible = true; break; } }
        else if (sc.f === fAdj1 || sc.f === fAdj2) { if (sc.n !== 1) { impossible = true; break; } }
        else if (sc.n !== 0) { impossible = true; break; }
      }
    }
    if (!impossible && st) {
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] < 0) continue;
        if (e[x] === E_ON && !lLoopEdges.has(x)) { impossible = true; break; }
        if (e[x] === E_OFF && lLoopEdges.has(x)) { impossible = true; break; }
      }
    }
    if (!impossible) continue;

    const sets = [];
    for (const x of [eC1, eC2, eOut1, eOut2]) if (e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
    for (const x of [eIn1, eIn2]) if (e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
    if (sets.length) {
      out.push({ sets, info: { face: f1, face2: f2, cornerFace: fC, corner: vCorner, cell: vMid } });
    }
  }
  return out;
}

/**
 * Classic line-into-a-3 rule (Beginner): when a single outside segment enters a corner `v`
 * of an open 3 square (all 4 sides undecided), at most one of the two sides at `v` can be ON,
 * forcing both opposite sides ON and blocking the other outside exit at `v`.
 */
function findSlitherLineIn(P, st) {
  if (!P.hasSlither) return [];
  const out = [];
  const push = (sets, info) => { out.push({ sets, info }); return null; };
  for (let k = 0; k < P.slither.length; k++) scanSlitherLineInOne(P.slither[k], P, st, push, 'full3');
  return out;
}

/**
 * Reduced line-into-corner rule (Medium): when a square already has at least one decided side
 * and needs `rem` of its `unk = rem + 1` remaining open sides (e.g. a 2 with one ✕, a 3 with one
 * drawn side, or a 1 with two ✕s), a single segment entering corner `v` uses at most one side at
 * `v` — forcing the remaining open side(s) ON and blocking the other outside exit at `v`.
 */
function findSlitherReducedLineIn(P, st) {
  if (!P.hasSlither) return [];
  const out = [];
  const push = (sets, info) => { out.push({ sets, info }); return null; };
  for (let k = 0; k < P.slither.length; k++) scanSlitherLineInOne(P.slither[k], P, st, push, 'reduced');
  return out;
}

/** A line forced to enter a corner of a 1 (the other outside exit is blocked) crosses out the two opposite edges of the 1. */
function findSlither1LineIn(P, st) {
  if (!P.hasSlither) return [];
  const { cols, slither, faceEdges, ed } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 1) continue;
    const f4 = sc.f * 4;
    for (let ci = 0; ci < 4; ci++) {
      const [dr, dc, , , oppA, oppB, odA, odB] = CORNER_SPEC[ci];
      const v = (sc.r + dr) * cols + (sc.c + dc);
      const xA = ed[v * 4 + odA], xB = ed[v * 4 + odB];
      const forcedIn = (xA >= 0 && e[xA] === E_ON && isBlockedDir(P, st, v, odB))
        || (xB >= 0 && e[xB] === E_ON && isBlockedDir(P, st, v, odA));
      if (!forcedIn) continue;
      const sets = [];
      const eoA = faceEdges[f4 + oppA], eoB = faceEdges[f4 + oppB];
      if (eoA >= 0 && e[eoA] === E_UNKNOWN) sets.push(['e', eoA, E_OFF]);
      if (eoB >= 0 && e[eoB] === E_UNKNOWN) sets.push(['e', eoB, E_OFF]);
      if (sets.length) out.push({ sets, info: { face: sc.f, cell: v } });
    }
  }
  return out;
}

/** Shared corner-exit scan for a square needing 1 of its 2 remaining open sides at corner `v`. */
function scanSlitherCornerExit(P, st, reducedOnly) {
  if (!P.hasSlither) return [];
  const { cols, slither, faceEdges, ed } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (reducedOnly ? (sc.n !== 2 && sc.n !== 3) : sc.n !== 1) continue;
    const f4 = sc.f * 4;
    for (let ci = 0; ci < 4; ci++) {
      const [dr, dc, fea, feb, oppA, oppB, odA, odB] = CORNER_SPEC[ci];
      const ea = faceEdges[f4 + fea], eb = faceEdges[f4 + feb];
      const eoA = faceEdges[f4 + oppA], eoB = faceEdges[f4 + oppB];
      if (ea < 0 || eb < 0 || e[ea] !== E_UNKNOWN || e[eb] !== E_UNKNOWN) continue;
      if ((eoA >= 0 && e[eoA] === E_UNKNOWN) || (eoB >= 0 && e[eoB] === E_UNKNOWN)) continue;
      const oppOn = (eoA >= 0 && e[eoA] === E_ON ? 1 : 0) + (eoB >= 0 && e[eoB] === E_ON ? 1 : 0);
      if (sc.n - oppOn !== 1) continue;
      const v = (sc.r + dr) * cols + (sc.c + dc);
      const xA = ed[v * 4 + odA], xB = ed[v * 4 + odB];
      const blkA = isBlockedDir(P, st, v, odA), blkB = isBlockedDir(P, st, v, odB);
      const sets = [];
      let mode = null;
      if (xA >= 0 && e[xA] === E_UNKNOWN && !blkA) {
        if (blkB) { sets.push(['e', xA, E_ON]); mode = 'on'; }
        else if (xB >= 0 && e[xB] === E_ON) { sets.push(['e', xA, E_OFF]); mode = 'off'; }
      }
      if (xB >= 0 && e[xB] === E_UNKNOWN && !blkB) {
        if (blkA) { sets.push(['e', xB, E_ON]); mode = 'on'; }
        else if (xA >= 0 && e[xA] === E_ON) { sets.push(['e', xB, E_OFF]); mode = 'off'; }
      }
      if (sets.length) out.push({ sets, info: { face: sc.f, cell: v, mode, n: sc.n } });
    }
  }
  return out;
}

/** Converse of `slither1LineIn`: a 1 whose two opposite sides are crossed out must send 1 outside segment from its remaining corner. */
function findSlither1Exit(P, st) {
  return scanSlitherCornerExit(P, st, false);
}

/** Reduced-clue counterpart of `slither1Exit`: a 2 (with 1 ON + 1 OFF) or 3 (with 2 ON) needing 1 of its 2 remaining sides at corner `v` must send 1 outside segment from `v`. */
function findSlitherReducedExit(P, st) {
  return scanSlitherCornerExit(P, st, true);
}

/** Diagonal-2 transfer: a line forced into corner v of a 2 forces exactly 1 outside segment at its opposite corner u. */
function findSlither2DiagExit(P, st) {
  if (!P.hasSlither) return [];
  const { cols, slither, faceEdges, ed } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 2) continue;
    const f4 = sc.f * 4;
    // Only apply while the 2 has all 4 sides undecided (other cases belong to slitherCount / slitherLineIn)
    let allUnk = true;
    for (let d = 0; d < 4; d++) {
      const fx = faceEdges[f4 + d];
      if (fx < 0 || e[fx] !== E_UNKNOWN) { allUnk = false; break; }
    }
    if (!allUnk) continue;
    for (let ci = 0; ci < 4; ci++) {
      const [dr, dc, , , , , odA, odB] = CORNER_SPEC[ci];
      const v = (sc.r + dr) * cols + (sc.c + dc);
      const xA = ed[v * 4 + odA], xB = ed[v * 4 + odB];
      const forcedIn = (xA >= 0 && e[xA] === E_ON && isBlockedDir(P, st, v, odB))
        || (xB >= 0 && e[xB] === E_ON && isBlockedDir(P, st, v, odA));
      if (!forcedIn) continue;
      const [udr, udc, , , , , uodA, uodB] = CORNER_SPEC[ci ^ 2];
      const u = (sc.r + udr) * cols + (sc.c + udc);
      const uxA = ed[u * 4 + uodA], uxB = ed[u * 4 + uodB];
      const uBlkA = isBlockedDir(P, st, u, uodA), uBlkB = isBlockedDir(P, st, u, uodB);
      const sets = [];
      let mode = null;
      if (uxA >= 0 && e[uxA] === E_UNKNOWN && !uBlkA) {
        if (uBlkB) { sets.push(['e', uxA, E_ON]); mode = 'on'; }
        else if (uxB >= 0 && e[uxB] === E_ON) { sets.push(['e', uxA, E_OFF]); mode = 'off'; }
      }
      if (uxB >= 0 && e[uxB] === E_UNKNOWN && !uBlkB) {
        if (uBlkA) { sets.push(['e', uxB, E_ON]); mode = 'on'; }
        else if (uxA >= 0 && e[uxA] === E_ON) { sets.push(['e', uxB, E_OFF]); mode = 'off'; }
      }
      if (sets.length) out.push({ sets, info: { face: sc.f, cell: v, oppCell: u, mode } });
    }
  }
  return out;
}

/** Diagonal 3-2-...-2-3 chain (one or more 2s between two 3s along a diagonal) forces the outer corner edges of both 3s ON. */
function findSlitherDiag32(P, st) {
  if (!P.hasSlither) return [];
  const { rows, cols, slither, slitherNum, faceEdges } = P;
  const fr = rows - 1, fc = cols - 1;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 3) continue;
    for (const [dr, dc, outer1, outer2] of [
      [1, 1, [0, 3], [1, 2]],
      [1, -1, [0, 1], [2, 3]],
    ]) {
      let nr = sc.r + dr, nc = sc.c + dc;
      const mids = [];
      while (nr >= 0 && nc >= 0 && nr < fr && nc < fc && slitherNum[nr * fc + nc] === 2) {
        mids.push(nr * fc + nc);
        nr += dr; nc += dc;
      }
      if (!mids.length) continue;
      if (nr < 0 || nc < 0 || nr >= fr || nc >= fc || slitherNum[nr * fc + nc] !== 3) continue;
      const f2 = nr * fc + nc;
      const sets = [];
      for (const d of outer1) { const x = faceEdges[sc.f * 4 + d]; if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]); }
      for (const d of outer2) { const x = faceEdges[f2 * 4 + d]; if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]); }
      if (sets.length) out.push({ sets, info: { face: sc.f, face2: f2, mids } });
    }
  }
  return out;
}

/**
 * Hybrid rule: a straight-through clue (white Masyu circle or Mid-loop vertex dot) on a corner of
 * a numbered Slitherlink square always uses exactly 1 of the square's two sides at that corner,
 * forcing the square's two opposite sides (both ON for 3, both OFF for 1, sum=1 for 2).
 */
function findSlitherStraightCorner(P, st) {
  if (!P.hasSlither || (!P.clueCells.length && !P.hasMidloop && !P.hasShingoki && !P.hasDetour)) return [];
  const { cols, slither, faceEdges, midloopAtCell, shingokiAtCell, shingoki, hasDetour, regionOf, detourIdxByReg, detour } = P;
  const clue = st.clue || P.clue;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n === 0) continue;
    const f4 = sc.f * 4;
    for (let ci = 0; ci < 4; ci++) {
      const [dr, dc, fea, feb, oppA, oppB] = CORNER_SPEC[ci];
      const v = (sc.r + dr) * cols + (sc.c + dc);
      let clueKind = null;
      if (clue[v] === WHITE) clueKind = 'white';
      else if (midloopAtCell && midloopAtCell[v] >= 0) clueKind = 'midloop';
      else if (shingokiAtCell && shingokiAtCell[v] >= 0) {
        const sh = shingoki[shingokiAtCell[v]];
        const isW = sh.t === 'W' || (sh.t === 'G' && st.shColor && st.shColor[v] === WHITE);
        if (isW) clueKind = 'shingokiWhite';
      } else if (hasDetour && regionOf && regionOf[v] >= 0) {
        const di = detourIdxByReg[regionOf[v]];
        if (di >= 0 && detour[di].n === 0) clueKind = 'detourStraight';
      }
      if (!clueKind) continue;
      const ea = faceEdges[f4 + fea], eb = faceEdges[f4 + feb];
      const eoA = faceEdges[f4 + oppA], eoB = faceEdges[f4 + oppB];
      if (ea < 0 || eb < 0 || eoA < 0 || eoB < 0) continue;
      if (e[ea] !== E_UNKNOWN || e[eb] !== E_UNKNOWN) continue;
      const sets = [];
      if (sc.n === 3) {
        if (e[eoA] === E_UNKNOWN) sets.push(['e', eoA, E_ON]);
        if (e[eoB] === E_UNKNOWN) sets.push(['e', eoB, E_ON]);
      } else if (sc.n === 1) {
        if (e[eoA] === E_UNKNOWN) sets.push(['e', eoA, E_OFF]);
        if (e[eoB] === E_UNKNOWN) sets.push(['e', eoB, E_OFF]);
      } else if (sc.n === 2) {
        if (e[eoA] === E_ON && e[eoB] === E_UNKNOWN) sets.push(['e', eoB, E_OFF]);
        else if (e[eoB] === E_ON && e[eoA] === E_UNKNOWN) sets.push(['e', eoA, E_OFF]);
        else if (e[eoA] === E_OFF && e[eoB] === E_UNKNOWN) sets.push(['e', eoB, E_ON]);
        else if (e[eoB] === E_OFF && e[eoA] === E_UNKNOWN) sets.push(['e', eoA, E_ON]);
      }
      if (sets.length) out.push({ sets, info: { face: sc.f, n: sc.n, cell: v, clueKind } });
    }
  }
  return out;
}

/**
 * Hybrid rule: a must-visit corner (Simple Loop dot, Masyu circle, Mid-loop vertex dot,
 * Geradeweg, Shingoki, or Balance Loop clue) of a Slitherlink square needing 1 more segment
 * (rem === 1), with both corner sides unknown and only 1 available outside exit, must use
 * that outside exit (ON if unknown) and 1 of its two corner sides — crossing out the
 * square's two opposite sides.
 */
function findSlitherMustVisitCorner(P, st) {
  if (!P.hasSlither || (!P.fullBoard && !P.clueCells.length && !P.hasMidloop && !P.hasGeradeweg && !P.hasShingoki && !P.hasBalance)) return [];
  const { cols, slither, faceEdges, ed, fullBoard, midloopAtCell, geradeAtCell, shingokiAtCell, balanceAtCell } = P;
  const clue = st.clue || P.clue;
  const e = st.e;
  const out = [];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n === 0) continue;
    const f4 = sc.f * 4;
    let onCnt = 0;
    for (let s = 0; s < 4; s++) {
      const fx = faceEdges[f4 + s];
      if (fx >= 0 && e[fx] === E_ON) onCnt++;
    }
    if (sc.n - onCnt !== 1) continue;
    for (let ci = 0; ci < 4; ci++) {
      const [dr, dc, fea, feb, oppA, oppB, odA, odB] = CORNER_SPEC[ci];
      const v = (sc.r + dr) * cols + (sc.c + dc);
      let kind = null;
      if (clue[v] !== NONE) kind = 'circle';
      else if (midloopAtCell && midloopAtCell[v] >= 0) kind = 'midloop';
      else if (geradeAtCell && geradeAtCell[v] >= 0) kind = 'geradeweg';
      else if (shingokiAtCell && shingokiAtCell[v] >= 0) kind = 'shingoki';
      else if (balanceAtCell && balanceAtCell[v] >= 0) kind = 'balance';
      else if (fullBoard) kind = 'full';
      if (!kind) continue;
      const ea = faceEdges[f4 + fea], eb = faceEdges[f4 + feb];
      if (ea < 0 || eb < 0 || e[ea] !== E_UNKNOWN || e[eb] !== E_UNKNOWN) continue;
      const blkA = isBlockedDir(P, st, v, odA);
      const blkB = isBlockedDir(P, st, v, odB);
      if (blkA === blkB) continue; // need exactly 1 open outside exit
      const openOut = blkA ? ed[v * 4 + odB] : ed[v * 4 + odA];
      const sets = [];
      const eoA = faceEdges[f4 + oppA], eoB = faceEdges[f4 + oppB];
      if (eoA >= 0 && e[eoA] === E_UNKNOWN) sets.push(['e', eoA, E_OFF]);
      if (eoB >= 0 && e[eoB] === E_UNKNOWN) sets.push(['e', eoB, E_OFF]);
      if (openOut >= 0 && e[openOut] === E_UNKNOWN) sets.push(['e', openOut, E_ON]);
      if (sets.length) {
        out.push({ sets, info: { face: sc.f, n: sc.n, cell: v, kind } });
      }
    }
  }
  return out;
}

/**
 * L3 (`slither23`, Medium 14): a 2 square orthogonally adjacent to a 3 square.
 * Entering either shared corner from outside along the line of their shared edge is incompatible
 * with crossing out the 2's far side (if the shared edge is ON, the other shared corner gets degree 3;
 * if the shared edge is OFF, the 3 takes its other three sides and leaves the 2 with at most 1 side):
 *   - If the 2's far side is crossed out (or absent), cross out both outward collinear shared-corner extensions.
 *   - Conversely, if either outward collinear extension is ON, draw the 2's far side.
 */
function findSlither23(P, st) {
  if (!P.hasSlither) return [];
  const { slither, slitherNum, faceEdges: fe, ed, cols } = P;
  const fr = P.rows - 1, fc = cols - 1;
  const e = st.e;
  const out = [];
  const DIRS = [
    [-1, 0, 0, 2, 0, 0, 0, 1, 3, 1], // 3 is UP of 2: shared=top(0), far2=bot(2), vL=(r,c) outL=L(3), vR=(r,c+1) outR=R(1)
    [1, 0, 2, 0, 1, 0, 1, 1, 3, 1],  // 3 is DOWN of 2: shared=bot(2), far2=top(0), vL=(r+1,c) outL=L(3), vR=(r+1,c+1) outR=R(1)
    [0, -1, 3, 1, 0, 0, 1, 0, 0, 2], // 3 is LEFT of 2: shared=left(3), far2=right(1), vA=(r,c) outA=U(0), vB=(r+1,c) outB=D(2)
    [0, 1, 1, 3, 0, 1, 1, 1, 0, 2],  // 3 is RIGHT of 2: shared=right(1), far2=left(3), vA=(r,c+1) outA=U(0), vB=(r+1,c+1) outB=D(2)
  ];
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    if (sc.n !== 2) continue;
    const { r, c, f } = sc;
    const f4 = f * 4;
    for (let di = 0; di < 4; di++) {
      const [dr, dc, sIdx, farIdx, v1r, v1c, v2r, v2c, d1, d2] = DIRS[di];
      const r3 = r + dr, c3 = c + dc;
      if (r3 < 0 || r3 >= fr || c3 < 0 || c3 >= fc) continue;
      const f3 = r3 * fc + c3;
      if (slitherNum[f3] !== 3) continue;
      const f34 = f3 * 4;
      if (fe[f34] < 0 || fe[f34 + 1] < 0 || fe[f34 + 2] < 0 || fe[f34 + 3] < 0) continue;
      const shared = fe[f4 + sIdx];
      if (shared < 0) continue;
      const far2 = fe[f4 + farIdx];
      const v1 = (r + v1r) * cols + (c + v1c);
      const v2 = (r + v2r) * cols + (c + v2c);
      const out1 = ed[v1 * 4 + d1];
      const out2 = ed[v2 * 4 + d2];
      if (far2 < 0 || e[far2] === E_OFF) {
        const sets = [];
        if (out1 >= 0 && e[out1] === E_UNKNOWN) sets.push(['e', out1, E_OFF]);
        if (out2 >= 0 && e[out2] === E_UNKNOWN) sets.push(['e', out2, E_OFF]);
        if (sets.length) {
          out.push({ sets, info: { face: f, face2: f3, mode: 'farOff', v1, v2 } });
        }
      } else if (e[far2] === E_UNKNOWN && ((out1 >= 0 && e[out1] === E_ON) || (out2 >= 0 && e[out2] === E_ON))) {
        const enterV = (out1 >= 0 && e[out1] === E_ON) ? v1 : v2;
        out.push({ sets: [['e', far2, E_ON]], info: { face: f, face2: f3, mode: 'outOn', cell: enterV } });
      }
    }
  }
  return out;
}

// Reusable zero-allocation scratch buffers for findSlitherPair (never called recursively)
let slSimE = new Int8Array(0);
let slVertMark = new Int32Array(0);
let slVertStamp = 0;
let slFaceMark = new Int32Array(0);
let slFaceStamp = 0;

/**
 * Hard (w=42): two-square interaction (`slitherPair`, after all Inside/Outside shading).
 * On a tight Slitherlink square A (`remOff === 1` or `remOn === 1`), if spending its remaining
 * blank or drawn side on undecided edge `x` forces all of A's other sides to the opposite state,
 * saturates A's corners (single bounded local pass), and immediately pushes a neighboring
 * Slitherlink square B past its drawn or blank budget, `x` must take the opposite state.
 */
function findSlitherPair(P, st, { fast } = {}) {
  if (!P.hasSlither) return [];
  const { slither, slitherAt, faceEdges: fe, edgeFaces, ed, edgeA, edgeB, N } = P;
  const e = st.e;
  const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
  if (slSimE.length < e.length) slSimE = new Int8Array(e.length);
  if (slVertMark.length < N) slVertMark = new Int32Array(N);
  if (slFaceMark.length < F) slFaceMark = new Int32Array(F);

  const out = [];
  const seenKey = new Set();
  const unk = [0, 0, 0, 0];

  for (let ai = 0; ai < slither.length; ai++) {
    const scA = slither[ai];
    const f4 = scA.f * 4;
    let on = 0, off = 0, unkLen = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] === E_OFF) off++;
      else if (e[x] === E_ON) on++;
      else unk[unkLen++] = x;
    }
    if (unkLen < 2) continue;
    const remOn = scA.n - on;
    const remOff = (4 - scA.n) - off;
    if (remOn <= 0 || remOff <= 0 || (remOn !== 1 && remOff !== 1)) continue;

    for (let ui = 0; ui < unkLen; ui++) {
      const x = unk[ui];
      for (let m = 0; m < 2; m++) {
        if (m === 0 && remOff !== 1) continue;
        if (m === 1 && remOn !== 1) continue;
        const key = x * 2 + (m === 0 ? 1 : 0);
        if (seenKey.has(key)) continue;

        const tryVal = m === 0 ? E_OFF : E_ON;
        const otherVal = m === 0 ? E_ON : E_OFF;
        slSimE.set(e);
        const vStamp = ++slVertStamp;
        const touchedV = [];
        const ovEdges = [];
        const markEdge = (y, val) => {
          if (slSimE[y] !== E_UNKNOWN) return;
          slSimE[y] = val;
          ovEdges.push(y);
          const va = edgeA[y], vb = edgeB[y];
          if (slVertMark[va] !== vStamp) { slVertMark[va] = vStamp; touchedV.push(va); }
          if (slVertMark[vb] !== vStamp) { slVertMark[vb] = vStamp; touchedV.push(vb); }
        };
        for (let k = 0; k < unkLen; k++) markEdge(unk[k], k === ui ? tryVal : otherVal);

        // Single bounded local closure pass strictly on A's initially touched corner vertices
        const initLen = touchedV.length;
        let vBad = false;
        for (let ti = 0; ti < initLen; ti++) {
          const v = touchedV[ti];
          const v4 = v * 4;
          let von = 0, vunk = 0, lastU = -1;
          for (let d = 0; d < 4; d++) {
            const y = ed[v4 + d];
            if (y < 0) continue;
            const ev = slSimE[y];
            if (ev === E_ON) von++;
            else if (ev === E_UNKNOWN) { vunk++; lastU = y; }
          }
          if (von > 2 || (von === 1 && vunk === 0)) { vBad = true; break; }
          if (von === 2 && vunk > 0) {
            for (let d = 0; d < 4; d++) {
              const y = ed[v4 + d];
              if (y >= 0 && slSimE[y] === E_UNKNOWN) markEdge(y, E_OFF);
            }
          } else if (von === 1 && vunk === 1) {
            markEdge(lastU, E_ON);
          }
        }
        if (!vBad) {
          for (let ti = 0; ti < initLen; ti++) {
            const v = touchedV[ti];
            const v4 = v * 4;
            let von = 0, vunk = 0;
            for (let d = 0; d < 4; d++) {
              const y = ed[v4 + d];
              if (y < 0) continue;
              const ev = slSimE[y];
              if (ev === E_ON) von++;
              else if (ev === E_UNKNOWN) vunk++;
            }
            if (von > 2 || (von === 1 && vunk === 0)) { vBad = true; break; }
          }
        }
        if (vBad) continue;

        const fStamp = ++slFaceStamp;
        slFaceMark[scA.f] = fStamp;
        let hitB = -1, whyB = null;
        for (let oi = 0; oi < ovEdges.length && hitB < 0; oi++) {
          const y = ovEdges[oi];
          const f1 = edgeFaces[y * 2], f2 = edgeFaces[y * 2 + 1];
          for (let side = 0; side < 2; side++) {
            const fB = side === 0 ? f1 : f2;
            if (fB < 0 || slFaceMark[fB] === fStamp || slitherAt[fB] < 0) continue;
            slFaceMark[fB] = fStamp;
            const scB = slither[slitherAt[fB]];
            const b4 = fB * 4;
            let bOn = 0, bOff = 0;
            for (let d = 0; d < 4; d++) {
              const by = fe[b4 + d];
              if (by < 0 || slSimE[by] === E_OFF) bOff++;
              else if (slSimE[by] === E_ON) bOn++;
            }
            if (bOn > scB.n) { hitB = fB; whyB = 'tooManyOn'; break; }
            if (bOff > 4 - scB.n) { hitB = fB; whyB = 'tooManyOff'; break; }
          }
        }
        if (hitB >= 0) {
          seenKey.add(key);
          const scB = slither[slitherAt[hitB]];
          out.push({
            sets: [['e', x, otherVal]],
            info: { face: scA.f, face2: hitB, nA: scA.n, nB: scB.n, edge: x, forceVal: otherVal, whyB },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

function expandSlitherHoleFaces(P, f) {
  const hid = P.hasVoids && P.faceHoleId ? P.faceHoleId[f] : -1;
  return hid >= 0 ? [...P.holeList[hid]] : [f];
}

// Reusable zero-GC scratch buffers for `findSlither3Bounded`
let s3bCapV = 0, s3bCapE2 = 0;
let s3bIsThree = new Uint8Array(0);
let s3bHead = new Int32Array(0);
let s3bTo = new Int32Array(0);
let s3bNext = new Int32Array(0);
let s3bCHead = new Int32Array(0);
let s3bCTo = new Int32Array(0);
let s3bCNext = new Int32Array(0);
let s3bStamp = new Int32Array(0);
let s3bCurStamp = 0;
let s3bQ = new Int32Array(0);
let s3bBaseVis = new Uint8Array(0);
let s3bLeafVis = new Uint8Array(0);
let s3bTarget = new Uint8Array(0);
let s3bDisc = new Int32Array(0);
let s3bLow = new Int32Array(0);
let s3bTCnt = new Int32Array(0);
let s3bArtic = new Uint8Array(0);
let s3bStackU = new Int32Array(0);
let s3bStackE = new Int32Array(0);
let s3bStackPE = new Int32Array(0);

function ensureS3bScratch(V, E2) {
  if (s3bCapV < V) {
    s3bCapV = Math.max(V, s3bCapV * 2, 64);
    s3bIsThree = new Uint8Array(s3bCapV);
    s3bHead = new Int32Array(s3bCapV);
    s3bCHead = new Int32Array(s3bCapV);
    s3bStamp = new Int32Array(s3bCapV);
    s3bCurStamp = 0;
    s3bQ = new Int32Array(s3bCapV);
    s3bBaseVis = new Uint8Array(s3bCapV);
    s3bLeafVis = new Uint8Array(s3bCapV);
    s3bTarget = new Uint8Array(s3bCapV);
    s3bDisc = new Int32Array(s3bCapV);
    s3bLow = new Int32Array(s3bCapV);
    s3bTCnt = new Int32Array(s3bCapV);
    s3bArtic = new Uint8Array(s3bCapV);
    s3bStackU = new Int32Array(s3bCapV);
    s3bStackE = new Int32Array(s3bCapV);
    s3bStackPE = new Int32Array(s3bCapV);
  }
  if (s3bCapE2 < E2) {
    s3bCapE2 = Math.max(E2, s3bCapE2 * 2, 128);
    s3bTo = new Int32Array(s3bCapE2);
    s3bNext = new Int32Array(s3bCapE2);
    s3bCTo = new Int32Array(s3bCapE2);
    s3bCNext = new Int32Array(s3bCapE2);
  }
}

function nextS3bStamp() {
  if (s3bCurStamp >= 0x7ffffff0) { s3bStamp.fill(0); s3bCurStamp = 0; }
  return ++s3bCurStamp;
}

/**
 * Expert (weight 80): `slither3Bounded` — a 3 square has 3 loop edges, so Inside/Outside shading
 * can enter it from at most one neighbor and can never pass straight through it. In the dual
 * connectivity graph, 3s act as terminal leaves (reachable, never expanded through), revealing
 * sealed pockets or shading bottlenecks that regular `shadePocket` / `shadeConnect` miss.
 */
export function findSlither3Bounded(P, st, opts = null) {
  if (!P.hasSlither || !st.face) return [];
  const base = getAnchoredFaceState(P, st, opts?.stepCache);
  if (!base || base.baseBroken) return [];
  const { F, EXT, V, col } = base;
  const dual = getDualEdges(P);
  const e = st.e;
  const fast = Boolean(opts && opts.fast);

  ensureS3bScratch(V, dual.n * 2);
  const isThree = s3bIsThree;
  isThree.fill(0, 0, V);
  let hasThree = false;
  for (let f = 0; f < F; f++) {
    if (col[f] !== -1 && P.slitherNum[f] === 3) { isThree[f] = 1; hasThree = true; }
  }
  if (!hasThree) return [];

  const head = s3bHead;
  const to = s3bTo;
  const next = s3bNext;
  head.fill(-1, 0, V);
  let ptr = 0;
  for (let i = 0; i < dual.n; i++) {
    if (e[dual.ex[i]] === E_ON) continue;
    const u = dual.fa[i], v = dual.fb[i];
    to[ptr] = v; next[ptr] = head[u]; head[u] = ptr++;
    to[ptr] = u; next[ptr] = head[v]; head[v] = ptr++;
  }

  const inNodes = [];
  const outNodes = [];
  for (let f = 0; f < F; f++) {
    if (col[f] === FACE_IN) inNodes.push(f);
    else if (col[f] === FACE_OUT) outNodes.push(f);
  }
  const nonThreeIn = inNodes.find((u) => !isThree[u]);

  // Contract E_OFF-glued blank non-3 components into super-nodes (3s stay individual terminal leaves)
  const { rep: snRep, size: snSize, anyMerged } = buildOffBlankSuperNodes(V, F, dual, e, col, 0, (f) => !isThree[f]);
  // Copy rep/size out only if needed? No nested buildOffBlankSuperNodes calls occur inside findSlither3Bounded.

  const stampArr = s3bStamp;
  const q = s3bQ;
  const bfsStamp = (seed, forbid, blockThrees, banRep = -1, hitThrees = null) => {
    const stp = nextS3bStamp();
    let qh = 0, qt = 0;
    if ((banRep < 0 || snRep[seed] !== banRep) && col[seed] !== forbid && col[seed] !== -1) {
      stampArr[seed] = stp;
      if (!blockThrees || !isThree[seed]) q[qt++] = seed;
      else if (hitThrees) hitThrees.push(seed);
    }
    while (qh < qt) {
      const u = q[qh++];
      for (let he = head[u]; he !== -1; he = next[he]) {
        const w = to[he];
        if ((banRep >= 0 && snRep[w] === banRep) || stampArr[w] === stp || col[w] === forbid || col[w] === -1) continue;
        stampArr[w] = stp;
        if (blockThrees && isThree[w]) {
          if (hitThrees) hitThrees.push(w);
        } else {
          q[qt++] = w;
        }
      }
    }
    return stp;
  };

  // Single-pass Tarjan articulation points on the contracted base (3-passable) graph rooted at `seed`
  const markBaseArtics = (seed, targets, forbid) => {
    let bHead = head, bTo = to, bNext = next;
    if (anyMerged) {
      bHead = s3bCHead; bTo = s3bCTo; bNext = s3bCNext;
      bHead.fill(-1, 0, V);
      let cPtr = 0;
      for (let i = 0; i < dual.n; i++) {
        if (e[dual.ex[i]] === E_ON) continue;
        const ru = snRep[dual.fa[i]], rv = snRep[dual.fb[i]];
        if (ru === rv) continue;
        bTo[cPtr] = rv; bNext[cPtr] = bHead[ru]; bHead[ru] = cPtr++;
        bTo[cPtr] = ru; bNext[cPtr] = bHead[rv]; bHead[rv] = cPtr++;
      }
    }
    const isTarget = s3bTarget;
    const disc = s3bDisc;
    const low = s3bLow;
    const tCnt = s3bTCnt;
    const isArtic = s3bArtic;
    const stackU = s3bStackU;
    const stackE = s3bStackE;
    const stackPE = s3bStackPE;
    isTarget.fill(0, 0, V);
    for (let i = 0; i < targets.length; i++) isTarget[targets[i]] = 1;
    disc.fill(0, 0, V);
    isArtic.fill(0, 0, V);

    let timer = 0;
    disc[seed] = low[seed] = ++timer;
    tCnt[seed] = isTarget[seed];
    stackU[0] = seed;
    stackE[0] = bHead[seed];
    stackPE[0] = -1;
    let top = 1;
    while (top > 0) {
      const idx = top - 1;
      const u = stackU[idx];
      const he = stackE[idx];
      if (he !== -1) {
        stackE[idx] = bNext[he];
        if (he === (stackPE[idx] ^ 1)) continue;
        const v = bTo[he];
        if (col[v] === forbid || col[v] === -1) continue;
        if (disc[v] === 0) {
          disc[v] = low[v] = ++timer;
          tCnt[v] = isTarget[v];
          stackU[top] = v;
          stackE[top] = bHead[v];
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
          if (tCnt[u] > 0 && p !== seed && low[u] >= disc[p]) isArtic[p] = 1;
        }
      }
    }
    return isArtic;
  };

  const out = [];
  const emitted = new Set();

  // 1a. Sealed Inside pocket (cannot reach EXT without passing through a 3 -> must be Inside)
  if (inNodes.length >= 1) {
    const baseStp = bfsStamp(EXT, FACE_IN, false);
    for (let f = 0; f < F; f++) s3bBaseVis[f] = stampArr[f] === baseStp ? 1 : 0;
    const leafStp = bfsStamp(EXT, FACE_IN, true);
    const pktIn = [];
    for (let f = 0; f < F; f++) {
      if (col[f] === 0 && !isThree[f] && s3bBaseVis[f] && stampArr[f] !== leafStp) pktIn.push(f);
    }
    if (pktIn.length) {
      const blockers = [];
      for (let i = 0; i < pktIn.length; i++) {
        for (let he = head[pktIn[i]]; he !== -1; he = next[he]) {
          const w = to[he];
          if (isThree[w] && stampArr[w] === leafStp && !blockers.includes(w)) blockers.push(w);
        }
      }
      if (blockers.length) {
        const sets = [];
        for (let i = 0; i < pktIn.length; i++) {
          for (const hf of expandSlitherHoleFaces(P, pktIn[i])) {
            sets.push(['f', hf, FACE_IN]);
            emitted.add(hf);
          }
        }
        out.push({ sets, info: { mode: 'pocketIn', wantCol: FACE_IN, faces: pktIn, blockers } });
        if (fast) return out;
      }
    }
  }

  // 1b. Sealed Outside pocket (cannot reach nonThreeIn without passing through a 3 -> must be Outside)
  if (nonThreeIn !== undefined) {
    const baseStp = bfsStamp(nonThreeIn, FACE_OUT, false);
    for (let f = 0; f < F; f++) s3bBaseVis[f] = stampArr[f] === baseStp ? 1 : 0;
    const leafStp = bfsStamp(nonThreeIn, FACE_OUT, true);
    let allLeafIn = true;
    for (let i = 0; i < inNodes.length; i++) if (stampArr[inNodes[i]] !== leafStp) { allLeafIn = false; break; }
    if (allLeafIn) {
      const pktOut = [];
      for (let f = 0; f < F; f++) {
        if (col[f] === 0 && !isThree[f] && s3bBaseVis[f] && stampArr[f] !== leafStp) pktOut.push(f);
      }
      if (pktOut.length) {
        const blockers = [];
        for (let i = 0; i < pktOut.length; i++) {
          for (let he = head[pktOut[i]]; he !== -1; he = next[he]) {
            const w = to[he];
            if (isThree[w] && stampArr[w] === leafStp && !blockers.includes(w)) blockers.push(w);
          }
        }
        if (blockers.length) {
          const sets = [];
          for (let i = 0; i < pktOut.length; i++) {
            for (const hf of expandSlitherHoleFaces(P, pktOut[i])) {
              sets.push(['f', hf, FACE_OUT]);
              emitted.add(hf);
            }
          }
          out.push({ sets, info: { mode: 'pocketOut', wantCol: FACE_OUT, faces: pktOut, blockers } });
          if (fast) return out;
        }
      }
    }
  }

  // 2. Bottlenecks (blank non-3 square or E_OFF-glued blank component whose removal disconnects Inside/Outside ONLY when 3s can't be passed through)
  const findLeafBottlenecks = (seed, targets, forbid, wantCol) => {
    const leafAllStp = bfsStamp(seed, forbid, true);
    for (let i = 0; i < targets.length; i++) if (stampArr[targets[i]] !== leafAllStp) return;
    for (let f = 0; f < F; f++) s3bLeafVis[f] = stampArr[f] === leafAllStp ? 1 : 0;
    const baseArtic = markBaseArtics(seed, targets, forbid);
    const forced = [];
    const blockerSet = new Set();
    const hitThrees = [];
    let anyLinked = false;
    for (let r = 0; r < F; r++) {
      if (col[r] !== 0 || isThree[r] || snRep[r] !== r || baseArtic[r] || !s3bLeafVis[r]) continue;
      if (snSize[r] === 1 && emitted.has(r)) continue;
      // Run zero-GC stamped BFS banning the entire E_OFF-glued super-node `r`; baseArtic already pruned regular bottlenecks!
      hitThrees.length = 0;
      const lStp = bfsStamp(seed, forbid, true, r, hitThrees);
      let ok = true;
      for (let i = 0; i < targets.length; i++) if (stampArr[targets[i]] !== lStp) { ok = false; break; }
      if (!ok) {
        if (snSize[r] >= 2) {
          let added = 0;
          for (let f = 0; f < F; f++) {
            if (col[f] === 0 && !isThree[f] && snRep[f] === r && !emitted.has(f)) {
              forced.push(f);
              added++;
            }
          }
          if (added >= 2) anyLinked = true;
        } else {
          forced.push(r);
        }
        for (let hi = 0; hi < hitThrees.length; hi++) {
          const t = hitThrees[hi];
          for (let he = head[t]; he !== -1; he = next[he]) {
            const w = to[he];
            if (snRep[w] !== r && col[w] !== forbid && col[w] !== -1 && stampArr[w] !== lStp) { blockerSet.add(t); break; }
          }
        }
      }
    }
    if (forced.length) {
      const sets = [];
      for (let i = 0; i < forced.length; i++) {
        for (const hf of expandSlitherHoleFaces(P, forced[i])) sets.push(['f', hf, wantCol]);
      }
      out.push({
        sets,
        info: {
          mode: wantCol === FACE_IN ? 'bottleneckIn' : 'bottleneckOut',
          wantCol,
          faces: forced,
          blockers: [...blockerSet],
          linked: anyLinked,
        },
      });
    }
  };
  if (nonThreeIn !== undefined && inNodes.length >= 2) {
    findLeafBottlenecks(nonThreeIn, inNodes, FACE_OUT, FACE_IN);
    if (fast && out.length) return out;
  }
  if (outNodes.length >= 1) findLeafBottlenecks(EXT, outNodes, FACE_IN, FACE_OUT);

  return out;
}

/**
 * Expert (weight 81): `slither13Escape` (strictly 1-hop, shading-first) — a 1 or 3 has 3 neighbors
 * of one shade and 1 of the other. If placing the lone odd-one-out neighbor forces the other 3
 * neighbors to split Inside shading or trap Outside shading (strictly 1-hop), shade the unshaded
 * clue or failing neighbor(s) directly.
 */
export function findSlither13Escape(P, st, opts = null) {
  if (!P.hasSlither || !st.face) return [];
  const base = getAnchoredFaceState(P, st, opts?.stepCache);
  if (!base || base.baseBroken) return [];
  const { F, EXT, col } = base;
  const fr = P.rows - 1, fc = P.cols - 1, fe = P.faceEdges, e = st.e;
  const fast = Boolean(opts && opts.fast);
  const stepCache = opts?.stepCache || null;
  const out = [];

  for (let f = 0; f < F; f++) {
    const n = P.slitherNum[f];
    if (n !== 1 && n !== 3) continue;
    const r = (f / fc) | 0, c = f % fc;
    const nbs = [];
    let unkCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f * 4 + d];
      if (x < 0) continue;
      const nr = r + DR[d], nc = c + DC[d];
      const nf = (nr < 0 || nr >= fr || nc < 0 || nc >= fc || (P.faceExterior && P.faceExterior[nr * fc + nc]))
        ? EXT : canonFaceOf(P, nr * fc + nc);
      nbs.push({ d, x, nf, col: col[nf] });
      if (e[x] === E_UNKNOWN) unkCnt++;
    }
    if (nbs.length !== 4 || unkCnt < 2) continue;

    const colF = col[f];
    const oddEdgeVal = n === 1 ? E_ON : E_OFF;
    const majEdgeVal = n === 1 ? E_OFF : E_ON;
    if (nbs.some((nb) => e[nb.x] === oddEdgeVal)) continue;

    if (colF > 0) {
      // Shaded clue: test each blank neighbor as the lone odd-one-out
      const oddCol = n === 1 ? (colF === FACE_IN ? FACE_OUT : FACE_IN) : colF;
      const majCol = oddCol === FACE_IN ? FACE_OUT : FACE_IN;
      if (nbs.some((nb) => nb.col === oddCol)) continue;

      const failNbs = [];
      let lastSplit = null;
      for (let ci = 0; ci < nbs.length; ci++) {
        const cand = nbs[ci];
        if (e[cand.x] !== E_UNKNOWN || cand.col !== 0 || cand.nf === EXT) continue;
        const tempEdges = new Map();
        const tempFaces = new Map();
        for (let ni = 0; ni < nbs.length; ni++) {
          const nb = nbs[ni];
          if (nb === cand) {
            tempEdges.set(nb.x, oddEdgeVal);
            tempFaces.set(nb.nf, oddCol);
          } else {
            if (e[nb.x] === E_UNKNOWN) tempEdges.set(nb.x, majEdgeVal);
            if (nb.nf !== EXT && nb.col === 0) tempFaces.set(nb.nf, majCol);
          }
        }
        const sp = checkFaceSplit(P, st, { tempEdges, tempFaces, flood: 'oneHop', stepCache });
        if (sp) {
          failNbs.push(cand.nf);
          lastSplit = sp;
        }
      }
      if (failNbs.length) {
        const sets = [];
        const seen = new Set();
        for (let i = 0; i < failNbs.length; i++) {
          for (const hf of expandSlitherHoleFaces(P, failNbs[i])) {
            if (!seen.has(hf)) { seen.add(hf); sets.push(['f', hf, majCol]); }
          }
        }
        if (sets.length) {
          out.push({
            sets,
            info: {
              mode: 'shadeNeighbors',
              face: f,
              n,
              colF,
              wantCol: majCol,
              oddCol,
              failNbs,
              reason: lastSplit.reason,
            },
          });
          if (fast) return out;
        }
      }
    } else {
      // Unshaded clue touching a shaded neighbor: if that neighbor were the lone odd-one-out,
      // the other 3 neighbors must all share the opposite shade.
      const coloredNbs = nbs.filter((nb) => nb.col > 0 && e[nb.x] === E_UNKNOWN);
      if (!coloredNbs.length) continue;
      for (const wantF of [FACE_IN, FACE_OUT]) {
        const badF = wantF === FACE_IN ? FACE_OUT : FACE_IN;
        const badOddCol = n === 1 ? (badF === FACE_IN ? FACE_OUT : FACE_IN) : badF;
        const badMajCol = badOddCol === FACE_IN ? FACE_OUT : FACE_IN;
        const oddCand = coloredNbs.find((nb) => nb.col === badOddCol);
        if (!oddCand) continue;
        if (nbs.some((nb) => nb !== oddCand && nb.col === badOddCol)) continue;
        const tempEdges = new Map();
        const tempFaces = new Map([[f, badF]]);
        for (let ni = 0; ni < nbs.length; ni++) {
          const nb = nbs[ni];
          if (nb === oddCand) {
            tempEdges.set(nb.x, oddEdgeVal);
          } else {
            if (e[nb.x] === E_UNKNOWN) tempEdges.set(nb.x, majEdgeVal);
            if (nb.nf !== EXT && nb.col === 0) tempFaces.set(nb.nf, badMajCol);
          }
        }
        const sp = checkFaceSplit(P, st, { tempEdges, tempFaces, flood: 'oneHop', stepCache });
        if (sp) {
          const sets = [];
          for (const hf of expandSlitherHoleFaces(P, f)) sets.push(['f', hf, wantF]);
          out.push({
            sets,
            info: {
              mode: 'shadeClue',
              face: f,
              n,
              wantCol: wantF,
              badF,
              badOddCol,
              badMajCol,
              oddNb: oddCand.nf,
              barrierNbs: nbs.filter((nb) => nb !== oddCand && nb.nf !== EXT).map((nb) => nb.nf),
              reason: sp.reason,
            },
          });
          if (fast) return out;
          break;
        }
      }
    }
  }
  return out;
}

const SLITHER_RULES = [
  { id: 'slitherZero', tier: 'Beginner', weight: 2, find: findSlitherZero, label: 'a 0 square has no loop segments around it' },
  { id: 'slitherCount', tier: 'Beginner', weight: 2, find: findSlitherCount, label: 'a numbered square whose remaining edges match its count must fill or cross them out' },
  { id: 'slitherCorner', tier: 'Beginner', weight: 3, find: findSlitherCorner, label: 'a 3 or 1 at a blocked corner forces both of its corner sides on (for 3) or off (for 1)' },
  { id: 'slitherAdjacent3', tier: 'Beginner', weight: 5, find: findSlitherAdjacent3, label: 'two orthogonally adjacent 3s force three parallel segments and cross out the shared-vertex extensions' },
  { id: 'slitherDiag3', tier: 'Beginner', weight: 6, find: findSlitherDiag3, label: 'two diagonally adjacent 3s force both outer corners on' },
  { id: 'slitherLineIn', tier: 'Beginner', weight: 6, find: findSlitherLineIn, label: 'a segment entering a corner of an open 3 square forces both opposite sides on and blocks the other outside exit' },
  { id: 'slitherReducedCorner', tier: 'Medium', weight: 8, find: findSlitherReducedCorner, label: 'a 2 at a blocked corner with one opposite side already crossed out or drawn forces both corner sides on (and the last side off) or off (and the last side on)' },
  { id: 'slitherCorner2', tier: 'Medium', weight: 10, find: findSlitherCorner2, label: 'a 2 at a blocked corner couples its two corner sides (both on or both off), forcing exits at its adjacent and opposite corners' },
  { id: 'slither1Exit', tier: 'Medium', weight: 10, find: findSlither1Exit, label: 'a 1 whose only two open sides meet at one corner must send exactly one outside segment from that corner' },
  { id: 'slitherReducedLineIn', tier: 'Medium', weight: 10, find: findSlitherReducedLineIn, label: 'a segment entering a corner of a reduced square with one spare open side (e.g. a 2 with one X, or a 1 with two Xs) forces its far open side on and blocks the other outside exit' },
  { id: 'slitherReducedExit', tier: 'Medium', weight: 11, find: findSlitherReducedExit, label: 'a 2 (with one line and one X) or 3 (with two lines) needing one of its two remaining sides at a corner must send exactly one outside segment from that corner' },
  { id: 'slither2DiagExit', tier: 'Medium', weight: 11, find: findSlither2DiagExit, label: 'a segment forced into one corner of a 2 forces exactly one outside segment at the diagonally opposite corner' },
  { id: 'slitherStraightCorner', tier: 'Medium', weight: 11, hybridOnly: true, find: findSlitherStraightCorner, label: 'a forced-straight clue (white circle, Mid-loop dot, white Shingoki diamond, or straight Detour dot) on a corner of a Slitherlink square contributes exactly one of its two corner sides, forcing the opposite sides' },
  { id: 'slither1LineIn', tier: 'Medium', weight: 12, find: findSlither1LineIn, label: 'a segment forced into a corner of a 1 crosses out its two opposite sides' },
  { id: 'slitherMustVisitCorner', tier: 'Medium', weight: 12, hybridOnly: true, find: findSlitherMustVisitCorner, label: 'a must-visit corner of a Slitherlink square needing one more segment with only one outside exit forces that exit on and crosses out the square’s opposite sides' },
  { id: 'slitherCornerDiag3', tier: 'Medium', weight: 13, find: findSlitherCornerDiag3, label: 'two diagonal 3s flanking a board corner cannot wrap around the corner without closing an isolated loop, forcing the corner off and the two inner edges on' },
  { id: 'slitherDiag32', tier: 'Medium', weight: 14, find: findSlitherDiag32, label: 'a diagonal chain of 2s between two 3s forces both outer corners on' },
  { id: 'slither23', tier: 'Medium', weight: 14, find: findSlither23, label: 'a 2 beside a 3 with its far side crossed out blocks both outward extensions from their shared corners (and an extension entering a shared corner forces the 2’s far side on)' },
  { id: 'slitherPair', tier: 'Hard', weight: 42, find: findSlitherPair, label: 'two neighboring Slitherlink squares interact: spending one tight square’s remaining blank or drawn side on an edge would immediately break its neighbor’s count' },
  { id: 'slither3Bounded', tier: 'Expert', weight: 80, find: findSlither3Bounded, label: 'Inside/Outside shading cannot pass straight through a 3 (it only opens to one neighbor), sealing off a pocket or forcing a bridge square' },
  { id: 'slither13Escape', tier: 'Expert', weight: 81, find: findSlither13Escape, label: 'a 1 or 3 has 3 neighbors of one shade and 1 of the other: placing the lone neighbor so the other 3 split Inside shading or trap Outside shading is impossible' },
];

/** Describe a Slitherlink step inside an imagined chain. Returns null for non-Slitherlink rules. */
function describeSlitherChainStep(P, s, { faceName }) {
  const { rule, info } = s;
  const fn = info && info.face !== undefined ? faceName(P, info.face) : '';
  switch (rule) {
    case 'slitherZero':
      return `the 0 square ${fn} crosses out its surrounding edges`;
    case 'slitherCount':
      return info.mode === 'fill'
        ? `the ${info.n} square ${fn} needs all of its remaining open sides`
        : `the ${info.n} square ${fn} already has ${info.n} segment${info.n === 1 ? '' : 's'}, so its other sides are off`;
    case 'slitherCorner':
      return `the blocked corner on the ${info.n} square ${fn} forces its corner sides`;
    case 'slitherReducedCorner':
      return `the blocked corner on the reduced 2 square ${fn} forces its remaining sides`;
    case 'slitherCorner2':
      return `the blocked corner on the 2 square ${fn} forces its outer exits`;
    case 'slitherAdjacent3':
      return `the adjacent 3 squares ${fn} and ${faceName(P, info.face2)} force three parallel segments`;
    case 'slitherDiag3':
      return `the diagonal 3 squares ${fn} and ${faceName(P, info.face2)} force their outer corners`;
    case 'slitherLineIn':
    case 'slitherReducedLineIn':
      return `the segment entering the ${info.n ?? 3} square ${fn} forces its remaining sides`;
    case 'slither1LineIn':
      return `the segment entering the 1 square ${fn} crosses out its opposite sides`;
    case 'slither1Exit':
      return `the 1 square ${fn} must send one outside segment from its remaining corner`;
    case 'slitherReducedExit':
      return `the reduced ${info.n} square ${fn} needs one of its two remaining sides and must send one outside segment from its corner`;
    case 'slither2DiagExit':
      return `the segment entering the 2 square ${fn} transfers diagonally to its opposite corner`;
    case 'slitherStraightCorner': {
      const who = info.clueKind === 'white' ? 'white circle'
        : info.clueKind === 'shingokiWhite' ? 'white Shingoki diamond'
        : info.clueKind === 'detourStraight' ? 'straight Detour dot'
        : 'Mid-loop dot';
      return `the ${who} on the ${info.n} square ${fn} forces its opposite sides`;
    }
    case 'slitherMustVisitCorner':
      return `the must-visit corner on the ${info.n} square ${fn} forces its outside exit and opposite sides`;
    case 'slitherCornerDiag3':
      return `the diagonal 3s (${fn} and ${faceName(P, info.face2)}) flanking the corner cannot wrap around it`;
    case 'slitherDiag32':
      return `the diagonal 3–2–3 chain between ${fn} and ${faceName(P, info.face2)} forces both outer corners`;
    case 'slither23':
      return info.mode === 'outOn'
        ? `a line entering the shared corner of the 2 (${fn}) and 3 (${faceName(P, info.face2)}) forces the 2’s far side on`
        : `the 2 (${fn}) beside the 3 (${faceName(P, info.face2)}) with its far side crossed out blocks both shared-corner extensions`;
    case 'slitherPair':
      return `the ${info.nA} square ${fn} and neighboring ${info.nB} square ${faceName(P, info.face2)} force an edge`;
    case 'slither3Bounded':
      return 'shading cannot pass through a 3 square, forcing a shading pocket or bridge';
    case 'slither13Escape':
      return `the 3-and-1 neighbor shading around the ${info.n} square ${fn} forces a square’s shade`;
    case 'faceSlither':
      return 'inside/outside shading around numbered squares forces an edge';
    default:
      return null;
  }
}

/** Explain a Slitherlink human rule step for Hint. Returns { text, nudge, faces } or null if not a Slitherlink rule. */
function explainSlitherStep(P, step, helpers) {
  const { rule, info = {}, targets } = step;
  const { cellName, edgeName, joinList, describeMarks, roles, nudgeRoles, faces, ann } = helpers;
  const marks = describeMarks(P, targets);
  const addFace = (arr, f) => { if (f !== undefined && f >= 0) arr.push(f); };

  switch (rule) {
    case 'slitherZero':
      addFace(faces.focus, info.face);
      return {
        nudge: 'Look at the highlighted 0.',
        text: `The highlighted 0 cannot touch any loop segments — ${marks}.`,
      };
    case 'slitherCount':
      addFace(faces.focus, info.face);
      return {
        nudge: `Count the sides around the highlighted ${info.n}.`,
        text: info.mode === 'fill'
          ? `The highlighted ${info.n} needs every remaining open side to reach ${info.n} — ${marks}.`
          : `The highlighted ${info.n} already has ${info.n} segment${info.n === 1 ? '' : 's'}, so its remaining sides cannot be used — ${marks}.`,
      };
    case 'slitherCorner':
      addFace(faces.focus, info.face);
      if (info.cell !== undefined) { roles.focus.push(info.cell); nudgeRoles.focus.push(info.cell); }
      return {
        nudge: `Look at the highlighted ${info.n} near blocked corner ${cellName(P, info.cell)}.`,
        text: info.n === 3
          ? `Because corner ${cellName(P, info.cell)} of the highlighted 3 has no exits outside the square, skipping that corner would leave at most two sides — so ${marks}.`
          : `Because corner ${cellName(P, info.cell)} of the highlighted 1 has no exits outside the square, using either corner side would force both (two sides on a 1) — so ${marks}.`,
      };
    case 'slitherReducedCorner': {
      addFace(faces.focus, info.face);
      if (info.cell !== undefined) { roles.focus.push(info.cell); nudgeRoles.focus.push(info.cell); }
      const cn = cellName(P, info.cell);
      return {
        nudge: `Look at the highlighted 2 near blocked corner ${cn}.`,
        text: info.mode === 'needCorner'
          ? `Corner ${cn} of the highlighted 2 is blocked (both sides or neither); with another side crossed out, the corner must be used — ${marks}.`
          : `Corner ${cn} of the highlighted 2 is blocked (both sides or neither); with another side already drawn, the corner cannot be used — ${marks}.`,
      };
    }
    case 'slitherCorner2': {
      addFace(faces.focus, info.face);
      if (info.cell !== undefined) { roles.focus.push(info.cell); nudgeRoles.focus.push(info.cell); }
      if (info.oppCell !== undefined) {
        roles.focus.push(info.oppCell);
        nudgeRoles.focus.push(info.oppCell);
        const on = cellName(P, info.oppCell);
        return {
          nudge: `Look at the highlighted 2 near blocked corner ${cellName(P, info.cell)} and check its opposite corner ${on}.`,
          text: `Because corner ${cellName(P, info.cell)} of the highlighted 2 has no outside exits, opposite corner ${on} also takes 0 or 2 sides of the 2 — so its two outside exits must match (both on or both off): ${marks}.`,
        };
      }
      return {
        nudge: `Look at the highlighted 2 near blocked corner ${cellName(P, info.cell)} and check its two adjacent corners.`,
        text: `Because corner ${cellName(P, info.cell)} of the highlighted 2 has no outside exits, the two sides at that corner are either both on or both off — so its adjacent corners must each send one segment outside the 2: ${marks}.`,
      };
    }
    case 'slitherAdjacent3':
      addFace(faces.focus, info.face);
      addFace(faces.focus, info.face2);
      return {
        nudge: 'Look at the two highlighted adjacent 3s.',
        text: `Two orthogonally adjacent 3s must share their middle edge and use both opposite far sides without branching at their shared corners — ${marks}.`,
      };
    case 'slitherDiag3':
      addFace(faces.focus, info.face);
      addFace(faces.focus, info.face2);
      if (info.cell !== undefined) roles.focus.push(info.cell);
      return {
        nudge: 'Look at the two highlighted diagonally touching 3s.',
        text: `The two diagonal 3s cannot both turn sharply around their shared corner ${cellName(P, info.cell)}, so each must use both of its outer sides — ${marks}.`,
      };
    case 'slitherLineIn':
    case 'slitherReducedLineIn': {
      const n = info.n ?? 3;
      const cn = cellName(P, info.cell);
      addFace(faces.focus, info.face);
      roles.focus.push(info.cell);
      nudgeRoles.focus.push(info.cell);
      const hasOn = targets.segOn.length > 0;
      const hasOff = targets.segOff.length > 0;
      let text;
      if (n === 3 && (info.unk ?? 4) === 4) {
        text = hasOn && hasOff
          ? `A line enters corner ${cn} of the highlighted 3, so it can use at most 1 side at ${cn} — both opposite sides must be drawn and the line at ${cn} must turn into the 3: ${marks}.`
          : hasOn
            ? `A line enters corner ${cn} of the highlighted 3, so it can use at most 1 side at ${cn} — both opposite sides must be drawn: ${marks}.`
            : `A line enters corner ${cn} of the highlighted 3, which still needs 1 of its two sides at ${cn} — so the line must turn into the 3: ${marks}.`;
      } else if (info.rem === 1) {
        text = `A line enters corner ${cn} of the highlighted ${n}, which still needs 1 of its two open sides at ${cn} — so the line must turn into the ${n}: ${marks}.`;
      } else {
        text = hasOn && hasOff
          ? `A line enters corner ${cn} of the highlighted ${n}, leaving at most 1 side at ${cn}. To get ${info.rem} of its ${info.unk} open sides, its far side must be drawn and the line at ${cn} must turn into the ${n}: ${marks}.`
          : hasOn
            ? `A line enters corner ${cn} of the highlighted ${n}, leaving at most 1 side at ${cn} — to get ${info.rem} of its ${info.unk} open sides, its far side must be drawn: ${marks}.`
            : `A line enters corner ${cn} of the highlighted ${n}, which still needs 1 of its two open sides at ${cn} — so the line must turn into the ${n}: ${marks}.`;
      }
      return {
        nudge: `Look at the segment entering corner ${cn} of the highlighted ${n}.`,
        text,
      };
    }
    case 'slither1LineIn':
      addFace(faces.focus, info.face);
      roles.focus.push(info.cell);
      nudgeRoles.focus.push(info.cell);
      return {
        nudge: `Look at the segment entering corner ${cellName(P, info.cell)} of the highlighted 1.`,
        text: `The segment at ${cellName(P, info.cell)} must continue along one of the highlighted 1’s two adjacent sides, using up its single segment — so its two opposite sides are off: ${marks}.`,
      };
    case 'slither1Exit': {
      const cn = cellName(P, info.cell);
      addFace(faces.focus, info.face);
      roles.focus.push(info.cell);
      nudgeRoles.focus.push(info.cell);
      return {
        nudge: `Look at the highlighted 1 — its only two open sides meet at corner ${cn}.`,
        text: info.mode === 'on'
          ? `The highlighted 1 must use one of its two open sides at ${cn}, so the loop must leave ${cn} outside the 1 — since the other exit is blocked, ${marks}.`
          : `The highlighted 1 must use one of its two open sides at ${cn}, and a segment already enters ${cn} from outside — so the other outside exit is blocked: ${marks}.`,
      };
    }
    case 'slitherReducedExit': {
      const cn = cellName(P, info.cell);
      addFace(faces.focus, info.face);
      roles.focus.push(info.cell);
      nudgeRoles.focus.push(info.cell);
      const already = info.n === 3 ? 'already has 2 sides drawn' : 'already has 1 side drawn and 1 crossed out';
      return {
        nudge: `Look at the highlighted ${info.n} — it needs 1 more side at corner ${cn}, so check its outside exits.`,
        text: info.mode === 'on'
          ? `The highlighted ${info.n} ${already}, so it needs 1 of its 2 open sides at ${cn} and must send a segment outside ${cn} — since the other exit is blocked, ${marks}.`
          : `The highlighted ${info.n} ${already}, so it needs 1 of its 2 open sides at ${cn} — with one outside exit already drawn, the other outside exit is blocked: ${marks}.`,
      };
    }
    case 'slither2DiagExit': {
      const cn = cellName(P, info.cell);
      const on = cellName(P, info.oppCell);
      addFace(faces.focus, info.face);
      roles.focus.push(info.cell, info.oppCell);
      nudgeRoles.focus.push(info.cell, info.oppCell);
      return {
        nudge: `Follow the line entering corner ${cn} of the highlighted 2 across to its opposite corner ${on}.`,
        text: info.mode === 'on'
          ? `A line enters ${cn} of the highlighted 2, so it uses 1 side at ${cn} and must also use 1 side at opposite corner ${on} — with one outside exit at ${on} blocked, ${marks}.`
          : `A line enters ${cn} of the highlighted 2, so opposite corner ${on} must also take 1 side of the 2; since one outside exit at ${on} is already drawn, ${marks}.`,
      };
    }
    case 'slitherStraightCorner': {
      const cn = cellName(P, info.cell);
      const who = info.clueKind === 'white' ? 'white circle'
        : info.clueKind === 'shingokiWhite' ? 'white Shingoki diamond'
        : info.clueKind === 'detourStraight' ? 'straight Detour dot'
        : 'Mid-loop dot';
      addFace(faces.focus, info.face);
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      const detail = info.n === 3
        ? 'so both opposite sides of the 3 must be drawn'
        : info.n === 1
          ? 'using up the 1’s single segment so both opposite sides are off'
          : 'so the 2’s two opposite sides must also contribute exactly 1 segment';
      return {
        nudge: `Look at the ${who} at corner ${cn} of the highlighted ${info.n}.`,
        text: `Because the loop passes straight through the ${who} at ${cn}, it uses exactly one of the highlighted ${info.n}’s two sides at ${cn} — ${detail}: ${marks}.`,
      };
    }
    case 'slitherMustVisitCorner': {
      const cn = cellName(P, info.cell);
      const who = info.kind === 'circle' ? 'circle'
        : info.kind === 'midloop' ? 'Mid-loop dot'
        : info.kind === 'geradeweg' ? 'Geradeweg clue'
        : info.kind === 'shingoki' ? 'Shingoki diamond'
        : info.kind === 'balance' ? 'Balance Loop hexagon'
        : 'dot';
      addFace(faces.focus, info.face);
      roles.focus.push(info.cell);
      nudgeRoles.focus.push(info.cell);
      const hasOff = targets.segOff.length > 0;
      return {
        nudge: `Look at the must-visit ${who} at corner ${cn} of the highlighted ${info.n} and check its outside exits.`,
        text: hasOff
          ? `Must-visit corner ${cn} has only 1 exit outside the highlighted ${info.n}, which needs at most 1 more side — so ${cn} uses its outside exit and the square’s last segment: ${marks}.`
          : `Must-visit corner ${cn} has only 1 exit outside the highlighted ${info.n}, which can take at most 1 more side — so ${cn} must use its outside exit: ${marks}.`,
      };
    }
    case 'slitherCornerDiag3':
      addFace(faces.focus, info.face);
      addFace(faces.focus, info.face2);
      roles.focus.push(info.corner);
      nudgeRoles.focus.push(info.corner);
      return {
        nudge: `Look at the two diagonal 3s flanking corner ${cellName(P, info.corner)} — can the loop wrap around the corner?`,
        text: `Two diagonal 3s flanking corner ${cellName(P, info.corner)} cannot wrap around ${cellName(P, info.corner)} without closing an isolated corner loop — ${marks}.`,
      };
    case 'slitherDiag32':
      addFace(faces.focus, info.face);
      addFace(faces.focus, info.face2);
      for (const mf of info.mids || []) addFace(faces.clue, mf);
      return {
        nudge: 'Follow the highlighted diagonal chain of 2s connecting the two 3s.',
        text: `A diagonal chain of 2s between the two highlighted 3s prevents either 3 from using both sides facing the chain, forcing both outer corners — ${marks}.`,
      };
    case 'slither23':
      addFace(faces.focus, info.face);
      addFace(faces.focus, info.face2);
      if (info.mode === 'outOn') {
        if (info.cell !== undefined) { roles.focus.push(info.cell); nudgeRoles.focus.push(info.cell); }
        return {
          nudge: `Look at the line entering corner ${cellName(P, info.cell)} between the highlighted 2 and 3.`,
          text: `A line enters shared corner ${cellName(P, info.cell)} of the highlighted 2 and 3: leaving the 2’s far side blank would force either a 3-way branch at the other shared corner or too few sides on the 2 — ${marks}.`,
        };
      }
      if (info.v1 !== undefined) { roles.focus.push(info.v1, info.v2); nudgeRoles.focus.push(info.v1, info.v2); }
      return {
        nudge: 'Look at the highlighted 2 (with its far side crossed out) beside the 3 and check their shared corners.',
        text: `The highlighted 2 beside the 3 has its far side crossed out: entering either shared corner from outside would force either a 3-way branch at the other shared corner or too few sides on the 2 — ${marks}.`,
      };
    case 'slitherPair': {
      const en = edgeName(P, info.edge);
      const hyp = info.forceVal === E_ON ? `Leaving ${en} blank` : `Drawing ${en}`;
      const cons = info.forceVal === E_ON
        ? `puts all of the highlighted ${info.nA}’s other sides on the loop`
        : `crosses out all of the highlighted ${info.nA}’s other sides`;
      const breakTxt = info.whyB === 'tooManyOn'
        ? `giving the neighboring ${info.nB} too many segments`
        : `leaving the neighboring ${info.nB} too few open sides to reach ${info.nB}`;
      return {
        nudge: `Check how the highlighted ${info.nA} and neighboring ${info.nB} interact if the ${info.nA} spends its remaining ${info.forceVal === E_ON ? 'blank' : 'loop'} side.`,
        text: `${hyp} ${cons}, ${breakTxt} — ${marks}.`,
        faces: { clue: [info.face], problem: [info.face2], nudgeFocus: [info.face2] },
      };
    }
    case 'slither3Bounded': {
      const blockers = info.blockers || [];
      const tFaces = info.faces || [];
      const blockerDesc = blockers.length === 1
        ? 'the highlighted 3'
        : `the highlighted 3s (${joinList(blockers.map((f) => ann.face(f)))})`;
      const targetDesc = tFaces.length <= 3
        ? joinList(tFaces.map((f) => ann.face(f)))
        : `the ${tFaces.length} highlighted squares`;
      const wantW = info.wantCol === FACE_IN ? 'Inside' : 'Outside';
      const oppW = info.wantCol === FACE_IN ? 'Outside' : 'Inside';
      const isPkt = info.mode === 'pocketIn' || info.mode === 'pocketOut';
      const nudge = `Shading can’t pass straight through a 3 — check how Inside/Outside shading connects around ${blockers.length === 1 ? 'the highlighted 3' : 'the highlighted 3s'}.`;
      let text;
      if (isPkt) {
        const fromWhere = info.wantCol === FACE_IN ? 'the border' : 'the rest of the Inside';
        const sealVerb = blockers.length === 1 ? 'seals' : 'seal';
        text = `${oppW} shading can’t pass through a 3 (it only opens to one neighbor), so ${blockerDesc} ${sealVerb} ${targetDesc} off from ${fromWhere} — shade ${targetDesc} ${wantW}.`;
      } else {
        const goal = info.wantCol === FACE_IN ? 'the only bridge keeping Inside shading connected' : 'the only escape to the border';
        const bridgeDesc = info.linked ? `the ✕-linked squares ${targetDesc}` : targetDesc;
        text = `${wantW} shading can’t pass through ${blockerDesc} (a 3 only opens to one neighbor), making ${bridgeDesc} ${goal} — shade ${targetDesc} ${wantW}.`;
      }
      return {
        nudge,
        text,
        faces: { in: [], out: [], clue: [], focus: [], problem: blockers, nudgeFocus: blockers, anchored: true },
      };
    }
    case 'slither13Escape': {
      const clueTag = ann.face(info.face);
      const wantW = info.wantCol === FACE_IN ? 'Inside' : 'Outside';
      const whyGerund = info.reason === 'splitIn' ? 'splitting Inside shading' : 'trapping Outside shading';
      const whyVerb = info.reason === 'splitIn' ? 'split Inside shading' : 'trap Outside shading';
      if (info.mode === 'shadeClue') {
        const badMajW = info.badMajCol === FACE_IN ? 'Inside' : 'Outside';
        const badOddW = info.badOddCol === FACE_IN ? 'Inside' : 'Outside';
        const conclusion = info.n === 1
          ? `so 3 neighbors, and the 1 itself, must be ${wantW}`
          : `so 3 neighbors must be ${badOddW}, making the 3 itself ${wantW}`;
        return {
          nudge: `A ${info.n} has 3 neighbors of one shade and 1 of the other — check how Inside/Outside shading stays connected around the highlighted ${info.n}.`,
          text: `The ${info.n} at ${clueTag} needs 3 neighbors of one shade and 1 of the other. Its other 3 neighbors can’t all be ${badMajW} shading without ${whyGerund} — ${conclusion}.`,
          faces: {
            in: [],
            out: [],
            clue: [info.face],
            focus: [],
            problem: info.barrierNbs || [],
            nudgeFocus: [],
            anchored: true,
          },
        };
      }
      // shadeNeighbors: clue is already shaded — avoid solid fill over it so its real shade stays visible
      const colFW = info.colF === FACE_IN ? 'Inside' : 'Outside';
      const oddW = info.oddCol === FACE_IN ? 'Inside' : 'Outside';
      const failDesc = joinList((info.failNbs || []).map((f) => ann.face(f)));
      return {
        nudge: `A ${info.n} has 3 neighbors of one shade and 1 of the other — check how Inside/Outside shading stays connected around ${clueTag}.`,
        text: `The ${colFW} ${info.n} at ${clueTag} needs 3 ${wantW} neighbors and 1 ${oddW} neighbor. Putting the lone ${oddW} neighbor at ${failDesc} forces 3 ${wantW} neighbors that ${whyVerb} — shade ${failDesc} ${wantW}.`,
        faces: {
          in: [],
          out: [],
          clue: [],
          focus: [],
          problem: [info.face],
          nudgeFocus: [info.face],
          anchored: true,
        },
      };
    }
    default:
      return null;
  }
}

/** Local contradiction check for js/imagine.js (Slitherlink count bounds `on <= n <= on + unk`). */
export function slitherContradiction(P, st, scopedFaces = null) {
  if (!P.hasSlither) return null;
  const e = st.e, fe = P.faceEdges;
  const slLen = scopedFaces ? scopedFaces.length : P.slither.length;
  for (let k = 0; k < slLen; k++) {
    const sc = P.slither[scopedFaces ? scopedFaces[k] : k];
    const f4 = sc.f * 4;
    let on = 0, unk = 0;
    const e0 = fe[f4], e1 = fe[f4 + 1], e2 = fe[f4 + 2], e3 = fe[f4 + 3];
    if (e0 >= 0) { const v = e[e0]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
    if (e1 >= 0) { const v = e[e1]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
    if (e2 >= 0) { const v = e[e2]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
    if (e3 >= 0) { const v = e[e3]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
    if (on > sc.n || on + unk < sc.n) return { kind: 'slitherBroken', face: sc.f, n: sc.n, over: on > sc.n };
  }
  return null;
}

/** Easy step hook for js/imagine.js (mirrors slitherZero / slitherCount / slitherCorner 3&1 / slitherLineIn). */
export function findEasySlitherStep(P, st, tryEmit, scopedFaces = null) {
  if (!P.hasSlither) return null;
  const e = st.e, fe = P.faceEdges;
  const slLen = scopedFaces ? scopedFaces.length : P.slither.length;
  for (let k = 0; k < slLen; k++) {
    const hit = evalSlitherZeroCountOne(P.slither[scopedFaces ? scopedFaces[k] : k], fe, e);
    if (hit) {
      const s = tryEmit(hit.rule, hit.sets, hit.info);
      if (s) return s;
    }
  }
  const emitCorner = (sets, info) => tryEmit('slitherCorner', sets, info);
  for (let k = 0; k < slLen; k++) {
    const s = scanSlitherCornerOne(P.slither[scopedFaces ? scopedFaces[k] : k], P, st, emitCorner);
    if (s) return s;
  }
  const emitLineIn = (sets, info) => tryEmit('slitherLineIn', sets, info);
  for (let k = 0; k < slLen; k++) {
    const s = scanSlitherLineInOne(P.slither[scopedFaces ? scopedFaces[k] : k], P, st, emitLineIn, 'full3');
    if (s) return s;
  }
  return null;
}

export const slitherlinkRules = {
  docSection: {
    id: 'variant-slitherlink',
    title: 'Slitherlink',
    icon: '🔢',
    summaryMd: 'Each number **0–3** sits inside a grid square and tells how many of that square’s four sides belong to the single closed loop (blank squares can have any number of sides).',
    summaryHtml: 'Each number <b>0–3</b> sits inside a grid square and tells how many of that square’s four sides belong to the single closed loop (blank squares can have any number of sides).',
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
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const sc of P.slither) {
      g += `<text x="${vx(sc.c) + S / 2}" y="${vy(sc.r) + S / 2}" font-size="${S * 0.48}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#111111">${sc.n}</text>`;
    }
    return g;
  },
  rules: SLITHER_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedSlitherOnClose,
  explain: explainSlitherStep,
  describeChainStep: describeSlitherChainStep,
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT, step, slitherCounts, singleClue, premiseOnly, seenPremise: sharedSeenPremise }) {
    const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
    const slDesc = (f, n) => (slitherCounts && slitherCounts.get(n) === 1
      ? `the highlighted ${n}`
      : `the ${n} square ${faceName(P, f)}`);
    const sl33Desc = (f1, f2, adjKind) => (slitherCounts && slitherCounts.get(3) === 2
      ? `the two ${adjKind} 3s`
      : `the ${adjKind} 3 squares ${faceName(P, f1)} and ${faceName(P, f2)}`);
    const seenPremise = sharedSeenPremise || new Set();
    const collectChained = (steps, wantFaces = null) => {
      const parts = [];
      for (const ps of steps) {
        const txt = describePremiseStep(ps, wantFaces);
        if (txt && !seenPremise.has(txt)) {
          seenPremise.add(txt);
          parts.push(txt);
        }
      }
      return parts;
    };
    const describeMod2 = (s, isPremise, dstLabel, colLabel) => {
      const r = s.reason;
      const sq = slDesc(r.face, r.n);
      const rulePhrase = r.n === 2
        ? 'must have 2 neighbors of each shade'
        : 'must have 3 neighbors of one shade and 1 of the other';
      const relOut = s.xor ? 'opposite sides' : 'the same side';
      let outPhrase;
      if (isPremise) {
        if (s.from === EXT || s.to === EXT) {
          const other = s.from === EXT ? s.to : s.from;
          outPhrase = `${place(other)} must be ${s.xor ? 'opposite' : 'on the same side as'} the outside border (${s.xor ? 'Inside' : 'Outside'})`;
        } else {
          outPhrase = `${place(s.from)} and ${place(s.to)} must be on ${relOut}`;
        }
      } else if (s.from === EXT) {
        outPhrase = `${dstLabel} must be ${s.xor ? 'opposite' : 'on the same side as'} the outside border (${colLabel})`;
      } else if (s.to === EXT) {
        outPhrase = `${place(s.from)} must be ${s.xor ? 'opposite' : 'on the same side as'} the outside border`;
      } else {
        outPhrase = `${dstLabel} (${colLabel}) must be ${s.xor ? 'opposite' : 'on the same side as'} ${place(s.from)}`;
      }
      const pr = s.premise;
      if (!pr) return `${sq} ${rulePhrase}, so ${outPhrase}`;
      if (pr.kind === 'ownSides') {
        const sidesDesc = pr.onEdges.length === 2
          ? 'already has 2 sides drawn'
          : (pr.offEdges.length === 2 ? 'already has 2 sides crossed out' : 'has 1 side drawn and 1 crossed out');
        const hasExt = s.from === EXT || s.to === EXT;
        return `${sq} ${sidesDesc}, so ${isPremise && !hasExt ? `its other two neighbors ${outPhrase}` : outPhrase}`;
      }
      if (pr.kind === 'sameNode') {
        return `${sq} ${rulePhrase}, and two of its sides touch ${place(pr.node)}, so ${outPhrase}`;
      }
      if (pr.kind === 'chained' && pr.steps && pr.steps.length) {
        const want = pr.u !== undefined && pr.v !== undefined ? new Set([pr.u, pr.v]) : null;
        const preParts = collectChained(pr.steps, want);
        if (premiseOnly) return preParts.join('; ');
        return preParts.length
          ? `${preParts.join('; ')}; since ${sq} ${rulePhrase}, ${outPhrase}`
          : `since ${sq} ${rulePhrase}, ${outPhrase}`;
      }
      if (pr.kind === 'shadedPair') {
        let pairDesc;
        if (pr.anchored) {
          if (pr.parU === pr.parV) {
            pairDesc = `${place(pr.u)} and ${place(pr.v)} are both ${pr.parU === 1 ? 'Inside' : 'Outside'}`;
          } else {
            pairDesc = `${place(pr.u)} is ${pr.parU === 1 ? 'Inside' : 'Outside'} and ${place(pr.v)} is ${pr.parV === 1 ? 'Inside' : 'Outside'}`;
          }
        } else {
          pairDesc = `${place(pr.u)} and ${place(pr.v)} are on ${pr.fromXor ? 'opposite sides' : 'the same side'}`;
        }
        return `${sq} ${rulePhrase} — since ${pairDesc}, ${outPhrase}`;
      }
      return `${sq} ${rulePhrase}, so ${outPhrase}`;
    };

    const describePair = (s, isPremise, dstLabel, colLabel, wantFaces = null) => {
      const r = s.reason;
      const sq = slDesc(r.face, r.n);
      const pr = s.premise;
      // When a same-side premise pair `[u, v]` proves a link from one of them (`s.from` or `s.to`)
      // to a third face, prefer naming whichever of `[u, v]` directly participates in the parent step
      // (so a chained deduction around a 2 -> 3 names the 3's actual neighbors, e.g. ② and ③).
      let pA = s.from, pB = s.to;
      if (isPremise && wantFaces && r.fromXor === 0 && r.from && r.from.length === 2 && pA !== EXT && pB !== EXT) {
        const [f0, f1] = r.from;
        if (pA === f0 && f1 !== EXT && !wantFaces.has(pA) && wantFaces.has(f1)) pA = f1;
        else if (pA === f1 && f0 !== EXT && !wantFaces.has(pA) && wantFaces.has(f0)) pA = f0;
        if (pB === f0 && f1 !== EXT && !wantFaces.has(pB) && wantFaces.has(f1)) pB = f1;
        else if (pB === f1 && f0 !== EXT && !wantFaces.has(pB) && wantFaces.has(f0)) pB = f0;
      }
      let conclusion;
      if (r.n === 2) {
        if (isPremise) {
          if (pA === EXT || pB === EXT) {
            const other = pA === EXT ? pB : pA;
            conclusion = `since ${sq} must have 2 Inside and 2 Outside neighbors, ${place(other)} must be Inside`;
          } else {
            conclusion = `since ${sq} must have 2 Inside and 2 Outside neighbors, ${place(pA)} and ${place(pB)} must be on opposite sides`;
          }
        } else {
          conclusion = `since ${sq} must have 2 Inside and 2 Outside neighbors, ${dstLabel} must be ${colLabel}`;
        }
      } else if (r.fromXor === 0) {
        const verb = r.n === 3 ? 'cannot match both of them' : 'cannot differ from both of them';
        conclusion = isPremise
          ? `${sq} ${verb}, putting ${place(pA)} and ${place(pB)} on ${s.xor ? 'opposite sides' : 'the same side'}`
          : `${sq} ${verb}, making ${dstLabel} ${colLabel}`;
      } else {
        const used = r.n === 3 ? 'single non-loop side' : 'single loop edge';
        conclusion = isPremise
          ? `that uses up ${sq}’s ${used}, putting ${place(pA)} and ${place(pB)} on ${s.xor ? 'opposite sides' : 'the same side'}`
          : `that uses up ${sq}’s ${used}, making ${dstLabel} ${colLabel}`;
      }
      if (!pr) return conclusion;
      if (pr.kind === 'sameNode') {
        return `two sides of ${sq} touch ${place(pr.node)}, so ${conclusion}`;
      }
      if (pr.kind === 'ownSides') {
        const sidesDesc = pr.onEdges.length === 2
          ? 'already has 2 sides drawn'
          : (pr.offEdges.length === 2 ? 'already has 2 sides crossed out' : 'has 1 side drawn and 1 crossed out');
        return `${sq} ${sidesDesc}, so ${conclusion}`;
      }
      if (pr.kind === 'chained' && pr.steps && pr.steps.length) {
        const want = pr.u !== undefined && pr.v !== undefined ? new Set([pr.u, pr.v]) : null;
        const preParts = collectChained(pr.steps, want);
        if (premiseOnly) return preParts.join('; ');
        return preParts.length
          ? `${preParts.join('; ')}; then ${conclusion}`
          : conclusion;
      }
      if (pr.kind === 'shadedPair') {
        let pairDesc;
        if (pr.anchored) {
          pairDesc = pr.parU === pr.parV
            ? `${place(pr.u)} and ${place(pr.v)} are both ${pr.parU === 1 ? 'Inside' : 'Outside'}`
            : `${place(pr.u)} is ${pr.parU === 1 ? 'Inside' : 'Outside'} and ${place(pr.v)} is ${pr.parV === 1 ? 'Inside' : 'Outside'}`;
        } else {
          let pu = pr.u, pv = pr.v;
          if (!pr.fromXor && wantFaces && wantFaces.has(pu) && !wantFaces.has(pv)) {
            [pu, pv] = [pv, pu];
          }
          pairDesc = `${place(pu)} and ${place(pv)} are on ${pr.fromXor ? 'opposite sides' : 'the same side'}`;
        }
        const joiner = (r.n !== 2 && r.fromXor === 1) ? ' — ' : ', so ';
        return `${pairDesc}${joiner}${conclusion}`;
      }
      return conclusion;
    };
    const describePremiseStep = (ps, wantFaces = null) => {
      if (ps.reason.kind === 'slitherMod2') return describeMod2(ps, true, '', '');
      if (ps.reason.kind === 'slitherPair') return describePair(ps, true, '', '', wantFaces);
      if (ps.reason.kind === 'slither33' || ps.reason.kind === 'slitherDiag33') {
        const adjKind = ps.reason.kind === 'slither33' ? 'adjacent' : 'diagonal';
        return `${sl33Desc(ps.reason.face, ps.reason.face2, adjKind)} put ${place(ps.from)} and ${place(ps.to)} on ${ps.xor ? 'opposite sides' : 'the same side'}`;
      }
      if (ps.reason.kind === 'slither0') {
        return `${slDesc(ps.reason.face, 0)} keeps ${place(ps.from)} and ${place(ps.to)} on the same side`;
      }
      if (ps.reason.kind === 'slitherCount') {
        return `${slDesc(ps.reason.face, ps.reason.n)} puts ${place(ps.from)} and ${place(ps.to)} on ${ps.xor ? 'opposite sides' : 'the same side'}`;
      }
      if (ps.reason.kind === 'whiteDiag') {
        const wc = singleClue ? 'the white circle' : `white circle ${cellName(P, ps.reason.cell)}`;
        return `${wc} puts ${place(ps.from)} and ${place(ps.to)} on opposite sides`;
      }
      if (ps.reason.kind === 'blackDiag') {
        const bc = singleClue ? 'the black circle' : `black circle ${cellName(P, ps.reason.cell)}`;
        return `${bc} puts ${place(ps.from)} and ${place(ps.to)} on ${ps.xor ? 'opposite sides' : 'the same side'}`;
      }
      if (ps.reason.kind === 'blackLeg') {
        const bc = singleClue ? 'the black circle' : `black circle ${cellName(P, ps.reason.cell)}`;
        return `${bc}’s forced leg puts ${place(ps.from)} and ${place(ps.to)} on ${ps.xor ? 'opposite sides' : 'the same side'}`;
      }
      if (ps.reason.kind === 'midDiag') {
        const md = singleClue ? 'the Mid-loop dot' : `Mid-loop dot ${cellName(P, ps.reason.cell)}`;
        return `${md} puts ${place(ps.from)} and ${place(ps.to)} on opposite sides`;
      }
      if (ps.reason.cell !== undefined) {
        return `the clue at ${cellName(P, ps.reason.cell)} puts ${place(ps.from)} and ${place(ps.to)} on ${ps.xor ? 'opposite sides' : 'the same side'}`;
      }
      return `${place(ps.from)} and ${place(ps.to)} are on ${ps.xor ? 'opposite sides' : 'the same side'}`;
    };

    switch (reason.kind) {
      case 'slither0': return `${slDesc(reason.face, 0)} keeps ${dst} ${col}`;
      case 'slither33': return `${sl33Desc(reason.face, reason.face2, 'adjacent')} make ${dst} ${col}`;
      case 'slitherDiag33': return `${sl33Desc(reason.face, reason.face2, 'diagonal')} make ${dst} ${col}`;
      case 'slitherCount':
        return reason.mode === 'done'
          ? `${slDesc(reason.face, reason.n)} already has ${reason.n === 1 ? '1 opposite-side neighbor' : `${reason.n} opposite-side neighbors`}, so ${dst} must match it (${col})`
          : reason.mode === 'fill'
            ? `${slDesc(reason.face, reason.n)} needs all remaining sides to cross the loop, making ${dst} ${col}`
            : `${slDesc(reason.face, reason.n)} makes ${dst} ${col}`;
      case 'slitherMod2':
        return step
          ? describeMod2(step, false, dst, col)
          : `around ${slDesc(reason.face, reason.n)}, ${dst} is ${col}`;
      case 'slitherPair':
        return step
          ? describePair(step, false, dst, col)
          : `around ${slDesc(reason.face, reason.n)}, ${dst} is ${col}`;
      default: return null;
    }
  },
  describeCloseTarget(P, info, { faceName }) {
    if (!P.hasSlither) return null;
    const f = info.slitherFace !== undefined && info.slitherFace >= 0 ? info.slitherFace
      : (info.face !== undefined && info.face >= 0 ? info.face : -1);
    if (f < 0 || P.slitherNum[f] < 0) return null;
    const n = info.n !== undefined ? info.n : P.slitherNum[f];
    return {
      label: `the ${n} square ${faceName(P, f)}`,
      faces: { in: [], out: [], clue: [f], focus: [] },
      face: f,
    };
  },
  describeBroke(P, broke, { faceName }) {
    if (broke.kind !== 'slitherBroken') return null;
    return {
      text: broke.over
        ? `the ${broke.n} square ${faceName(P, broke.face)} ends up with too many segments`
        : `the ${broke.n} square ${faceName(P, broke.face)} cannot reach ${broke.n} segment${broke.n === 1 ? '' : 's'}`,
      cells: [],
      area: [],
      face: broke.face,
    };
  },
};
