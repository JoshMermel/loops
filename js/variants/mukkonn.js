// Mukkonn Enn directional straight-arm length constraint module (pure logic, no DOM).
//
// Rules (always paired with `fullBoard: true` / Simple Loop):
//   * Clue dots carry 1–4 directional positive integers (U/R/D/L), serialized as `r:c:MKU2R1` etc.
//   * If the loop leaves a clue dot in direction `d` and direction `d` has number `n`, the straight
//     segment in direction `d` up to the next 90° turn must have exact length `n` edges.
//   * If the loop does NOT leave in direction `d`, that direction's number is ignored.

import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import {
  PERP_DIRS, buildVertexRays, drawnArmLen, buildEdgeWakeCSR, legFitsFast, isArmCapped,
} from './_segment_rays.js';

const DIR_CH = ['U', 'R', 'D', 'L'];
const CH_TO_DIR = { U: 0, R: 1, D: 2, L: 3 };
const MK_RE = /^MK((?:[URDL][1-9]\d*)+)$/;

/** True if edge `x` is in any Mukkonn Enn clue's local watch neighborhood (used for lookahead frontier). */
export function isMukkonnEdge(P, x) {
  return Boolean(P.hasMukkonn && P._mkEdgeMask && P._mkEdgeMask[x]);
}

/**
 * Compile Mukkonn Enn clues onto puzzle `P`.
 * Attaches: `mukkonn`, `hasMukkonn`, `mukkonnAtCell`, `mukkonnImpossible`,
 * `_emkOff`, `_emkData`, `_mkEdgeMask`.
 */
export function compileMukkonn(P, raw) {
  const { rows, cols, N, numEdges, isVoid, clueAt, midloopAtCell, edgeA, ed } = P;
  const rawMk = Array.isArray(raw.mukkonn) ? raw.mukkonn : [];
  const mukkonn = [];
  let mukkonnAtCell = null;
  let mukkonnImpossible = false;
  let _emkOff = null;
  let _emkData = null;
  let _mkEdgeMask = null;

  if (rawMk.length > 0) {
    mukkonnAtCell = new Int16Array(N).fill(-1);
    const maxLen = Math.max(rows, cols) - 1;
    for (let k = 0; k < rawMk.length; k++) {
      const item = rawMk[k];
      const { r, c, dirs } = item;
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
        throw new Error(`mukkonn clue out of bounds at ${r},${c}`);
      }
      if (!Array.isArray(dirs) || dirs.length !== 4) {
        throw new Error(`bad mukkonn dirs at ${r},${c}`);
      }
      let anyDir = false;
      const cleanDirs = [0, 0, 0, 0];
      for (let d = 0; d < 4; d++) {
        const n = dirs[d] | 0;
        if (!Number.isInteger(dirs[d]) || n < 0 || n > maxLen) {
          throw new Error(`bad mukkonn number "${dirs[d]}" at ${r},${c}`);
        }
        cleanDirs[d] = n;
        if (n > 0) anyDir = true;
      }
      if (!anyDir) throw new Error(`empty mukkonn clue at ${r},${c}`);
      const cell = r * cols + c;
      if (isVoid[cell]) throw new Error(`mukkonn clue on void cell at ${r},${c}`);
      if (clueAt[cell] >= 0) throw new Error(`mukkonn clue collides with circle clue at ${r},${c}`);
      if (midloopAtCell && midloopAtCell[cell] >= 0) throw new Error(`mukkonn clue collides with midloop dot at ${r},${c}`);
      if (mukkonnAtCell[cell] >= 0) throw new Error(`duplicate mukkonn clue at ${r},${c}`);
      mukkonnAtCell[cell] = k;

      const { rayE, rayV } = buildVertexRays(P, cell, Math.max(rows, cols));
      const watchSet = new Set();
      let staticViable = 0;
      for (let d = 0; d < 4; d++) {
        const x0 = ed[cell * 4 + d];
        if (x0 >= 0) watchSet.add(x0);
        const n = cleanDirs[d];
        if (n === 0) {
          if (x0 >= 0) staticViable++;
          continue;
        }
        const re = rayE[d], rv = rayV[d];
        if (re.length < n) continue;
        const end = rv[n];
        const [p0, p1] = PERP_DIRS[d];
        if (ed[end * 4 + p0] < 0 && ed[end * 4 + p1] < 0) continue;
        staticViable++;
        for (let s = 0; s < n; s++) watchSet.add(re[s]);
        if (n < re.length) watchSet.add(re[n]);
        for (let s = 1; s < n; s++) {
          const u = rv[s];
          const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
          if (ep0 >= 0) watchSet.add(ep0);
          if (ep1 >= 0) watchSet.add(ep1);
        }
        const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
        if (ep0 >= 0) watchSet.add(ep0);
        if (ep1 >= 0) watchSet.add(ep1);
      }
      if (P.fullBoard && staticViable < 2) mukkonnImpossible = true;
      mukkonn.push({
        r, c, dirs: cleanDirs, cell, rayE, rayV, watchEdges: Int32Array.from(watchSet),
      });
    }

    const csr = buildEdgeWakeCSR(numEdges, edgeA, mukkonn);
    _emkOff = csr.off;
    _emkData = csr.data;
    _mkEdgeMask = csr.edgeMask;
  }

  P.mukkonn = mukkonn;
  P.hasMukkonn = mukkonn.length > 0;
  P.mukkonnAtCell = mukkonnAtCell;
  P.mukkonnImpossible = mukkonnImpossible;
  P._emkOff = _emkOff;
  P._emkData = _emkData;
  P._mkEdgeMask = _mkEdgeMask;
}

/** Encode dirs `[nU, nR, nD, nL]` into compact canonical suffix e.g. `U2R1`. */
export function encodeMukkonnDirs(dirs) {
  let s = '';
  for (let d = 0; d < 4; d++) {
    if (dirs[d] > 0) s += DIR_CH[d] + dirs[d];
  }
  return s;
}

/** Serialize Mukkonn Enn clues into CSV tokens `r:c:MKU2R1`. */
function serializeMukkonn(p, parts) {
  for (const cl of p.mukkonn || []) parts.push(`${cl.r}:${cl.c}:MK${encodeMukkonnDirs(cl.dirs)}`);
}

/** Parse a Mukkonn Enn CSV token `(r, c, tag, acc)`. Returns true if matched. */
function parseMukkonnToken(r, c, tag, acc) {
  const m = MK_RE.exec(tag);
  if (!m) return false;
  const dirs = [0, 0, 0, 0];
  const body = m[1];
  const pairRe = /([URDL])([1-9]\d*)/g;
  let pm;
  while ((pm = pairRe.exec(body)) !== null) {
    const d = CH_TO_DIR[pm[1]];
    if (dirs[d] !== 0) return false; // duplicate direction
    dirs[d] = Number(pm[2]);
  }
  acc.mukkonn.push({ r, c, dirs });
  return true;
}

/** Symmetry serialization for Mukkonn Enn clues under dihedral transform `(swap, flipR, flipC)`. */
function symmetryMukkonn(p, swap, flipR, flipC) {
  const list = p.mukkonn || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  const dirMap = [0, 1, 2, 3].map((d) => {
    let nd = swap ? 3 - d : d;
    if (flipR && (nd & 1) === 0) nd ^= 2;
    if (flipC && (nd & 1) === 1) nd ^= 2;
    return nd;
  });
  return '|MK:' + list.map((cl) => {
    let r = cl.r, c = cl.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    const ndirs = [0, 0, 0, 0];
    for (let d = 0; d < 4; d++) ndirs[dirMap[d]] = cl.dirs[d];
    return [r * C + c, `${r}:${c}:${encodeMukkonnDirs(ndirs)}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Mukkonn Enn clues 90° clockwise: `(r, c) -> (c, rows - 1 - r)`, `d -> (d + 1) & 3`. */
function rotateMukkonnCW(P) {
  const R = P.rows;
  return (P.mukkonn || []).map((cl) => {
    const ndirs = [0, 0, 0, 0];
    for (let d = 0; d < 4; d++) ndirs[(d + 1) & 3] = cl.dirs[d];
    return { r: cl.c, c: R - 1 - cl.r, dirs: ndirs };
  });
}

// ------------------------------------------------------------ Exact propagation & feasibility

/** True if exit direction `d` on Mukkonn Enn clue `cl` is still viable under `st`. */
export function mukkonnDirViable(P, st, cl, d) {
  const x0 = P.ed[cl.cell * 4 + d];
  if (x0 < 0 || st.e[x0] === E_OFF) return false;
  const n = cl.dirs[d];
  if (n === 0) return true;
  return legFitsFast(P, st, cl.rayE, cl.rayV, d, n);
}

/** Exact solver propagator for Mukkonn Enn clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateMukkonnClue(P, st, k, setEdge) {
  const cl = P.mukkonn[k];
  const e = st.e;
  const ed = P.ed;
  const c4 = cl.cell * 4;
  for (let d = 0; d < 4; d++) {
    const n = cl.dirs[d];
    if (n === 0) continue;
    const x0 = ed[c4 + d];
    if (x0 < 0 || e[x0] === E_OFF) continue;
    if (!legFitsFast(P, st, cl.rayE, cl.rayV, d, n)) {
      if (e[x0] === E_ON) return false;
      if (!setEdge(x0, E_OFF)) return false;
      continue;
    }
    if (e[x0] === E_ON) {
      const re = cl.rayE[d], rv = cl.rayV[d];
      const [p0, p1] = PERP_DIRS[d];
      for (let s = 0; s < n; s++) {
        if (!setEdge(re[s], E_ON)) return false;
      }
      for (let s = 1; s < n; s++) {
        const u = rv[s];
        const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
        if (ep0 >= 0 && !setEdge(ep0, E_OFF)) return false;
        if (ep1 >= 0 && !setEdge(ep1, E_OFF)) return false;
      }
      if (n < re.length && !setEdge(re[n], E_OFF)) return false;
      const end = rv[n];
      const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
      const v0 = ep0 >= 0 ? e[ep0] : E_OFF;
      const v1 = ep1 >= 0 ? e[ep1] : E_OFF;
      if (v0 === E_OFF && v1 === E_OFF) return false;
      if (v0 === E_ON && v1 === E_ON) return false;
      if (v0 === E_OFF && v1 === E_UNKNOWN) {
        if (!setEdge(ep1, E_ON)) return false;
      } else if (v1 === E_OFF && v0 === E_UNKNOWN) {
        if (!setEdge(ep0, E_ON)) return false;
      } else if (v0 === E_ON && v1 === E_UNKNOWN) {
        if (!setEdge(ep1, E_OFF)) return false;
      } else if (v1 === E_ON && v0 === E_UNKNOWN) {
        if (!setEdge(ep0, E_OFF)) return false;
      }
    }
  }
  return true;
}

// ------------------------------------------------------------ Direct loop satisfaction checks

function isSingleMukkonnSatisfied(P, e, cl) {
  const { ed, nb } = P;
  const c4 = cl.cell * 4;
  let deg = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[c4 + d];
    if (x < 0 || e[x] !== E_ON) continue;
    deg++;
    const n = cl.dirs[d];
    if (n > 0 && drawnArmLen(ed, nb, e, cl.cell, d) !== n) return false;
  }
  return P.fullBoard ? deg === 2 : (deg === 0 || deg === 2);
}

/** Return index of first Mukkonn Enn clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedMukkonn(P, e) {
  if (!P.hasMukkonn) return -1;
  for (let k = 0; k < P.mukkonn.length; k++) {
    if (!isSingleMukkonnSatisfied(P, e, P.mukkonn[k])) return k;
  }
  return -1;
}

/** True if every Mukkonn Enn clue on `P` is satisfied by the completed loop in `e`. */
function isMukkonnSatisfied(P, e) {
  return firstUnsatisfiedMukkonn(P, e) < 0;
}

/** Return first Mukkonn Enn clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedMukkonnOnClose(P, st, closingEdge) {
  if (!P.hasMukkonn) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedMukkonn(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function mukkonnContradiction(P, st) {
  if (!P.hasMukkonn) return null;
  const e = st.e, ed = P.ed;
  for (let k = 0; k < P.mukkonn.length; k++) {
    const cl = P.mukkonn[k];
    const c4 = cl.cell * 4;
    let on = 0, viable = 0;
    for (let d = 0; d < 4; d++) {
      const x0 = ed[c4 + d];
      const isOn = x0 >= 0 && e[x0] === E_ON;
      if (isOn) on++;
      const ok = mukkonnDirViable(P, st, cl, d);
      if (isOn && !ok) return { kind: 'mukkonn', mkIdx: k, cell: cl.cell, dir: d, n: cl.dirs[d] };
      if (ok) viable++;
    }
    if (on > 2) return { kind: 'mukkonn', mkIdx: k, cell: cl.cell };
    if ((P.fullBoard || on > 0 || (st.cell && st.cell[cl.cell] === 2)) && viable < 2) {
      return { kind: 'mukkonn', mkIdx: k, cell: cl.cell };
    }
  }
  return null;
}

// ------------------------------------------------------------ Live error states & Auto-X

/** Zero-false-positive live error & satisfied ('done') states for Mukkonn Enn clues. */
export function mukkonnStates(P, marks) {
  if (!P.hasMukkonn) return [];
  const e = marks.edges;
  const autoX = marks.autoE;
  const fakeSt = { e, cell: null };
  const { ed, nb } = P;
  return P.mukkonn.map((cl) => {
    const c4 = cl.cell * 4;
    let on = 0, viable = 0;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x0 = ed[c4 + d];
      const isOn = x0 >= 0 && e[x0] === E_ON;
      if (isOn) { on++; onDirs.push(d); }
      const ok = mukkonnDirViable(P, fakeSt, cl, d);
      if (isOn && !ok) return 'bad';
      if (ok) viable++;
    }
    if (on > 2) return 'bad';
    if ((P.fullBoard || on > 0) && viable < 2) return 'bad';
    if (on !== 2) return '';
    for (let i = 0; i < 2; i++) {
      const d = onDirs[i];
      const n = cl.dirs[d];
      if (n === 0) continue;
      const len = drawnArmLen(ed, nb, e, cl.cell, d);
      if (len !== n || !isArmCapped(P, e, autoX, cl.rayE, cl.rayV, d, n)) return '';
    }
    return 'done';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Mukkonn Enn (zero spoilers):
 *   When a numbered direction `d` (`n > 0`) is drawn out to its exact length `n`, cross out its cap edge at step `n`.
 */
function autoXMukkonn(P, w, add) {
  if (!P.hasMukkonn) return;
  const { ed, nb, mukkonn } = P;
  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    for (let d = 0; d < 4; d++) {
      const n = cl.dirs[d];
      if (n === 0) continue;
      const x0 = ed[c4 + d];
      if (x0 < 0 || w[x0] !== 1) continue;
      if (drawnArmLen(ed, nb, w, cl.cell, d) === n && n < cl.rayE[d].length) {
        add(cl.rayE[d][n]);
      }
    }
  }
}

// ------------------------------------------------------------ SVG rendering helpers

const DIR_OFF = [[0, -1], [1, 0], [0, 1], [-1, 0]];

function renderMukkonnTileBoard(cl, cx, cy, S, st) {
  const h = S * 0.385;
  const rx = (S * 0.08).toFixed(2);
  const off = S * 0.21;
  const dIn = h * 0.86;
  const x0 = (cx - h).toFixed(1), y0 = (cy - h).toFixed(1);
  const sz = (2 * h).toFixed(1);
  let g = `<rect class="mukkonn-tile${st}" x="${x0}" y="${y0}" width="${sz}" height="${sz}" rx="${rx}"/>`;
  g += `<path class="mukkonn-cross${st}" d="M${(cx - dIn).toFixed(1)} ${(cy - dIn).toFixed(1)}L${(cx + dIn).toFixed(1)} ${(cy + dIn).toFixed(1)}M${(cx + dIn).toFixed(1)} ${(cy - dIn).toFixed(1)}L${(cx - dIn).toFixed(1)} ${(cy + dIn).toFixed(1)}"/>`;
  for (let d = 0; d < 4; d++) {
    const n = cl.dirs[d];
    if (n === 0) continue;
    const tx = (cx + DIR_OFF[d][0] * off).toFixed(1);
    const ty = (cy + DIR_OFF[d][1] * off).toFixed(1);
    const fs = (S * (n >= 10 ? 0.21 : 0.255)).toFixed(1);
    g += `<text class="mukkonn-text${st}" x="${tx}" y="${ty}" font-size="${fs}">${n}</text>`;
  }
  return g;
}

export const mukkonnVariant = {
  id: 'mukkonn',
  name: 'Mukkonn Enn',
  field: 'mukkonn',
  ruleFlag: 'mukkonnOnly',
  closeInfoKey: 'mkIdx',
  active: (P) => Boolean(P && P.hasMukkonn),
  stateKey: 'mukkonnState',
  helpCardId: 'help-card-mukkonn',
  helpClause: 'matching each numbered direction’s straight arm length whenever the loop leaves a Mukkonn Enn dot that way',
  guideAnchor: '#variant-mukkonn',
  hintClueLabel: 'the Mukkonn Enn clue',
  hasVertexClueAt: (P, i) => Boolean(P.hasMukkonn && P.mukkonnAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasMukkonn
    && (rule.startsWith('mukkonn') || (roles && roles.clue && roles.clue.some((i) => P.mukkonnAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-mukkonn',
    title: 'Mukkonn Enn',
    icon: '🧭',
    summaryMd: 'The single closed loop visits **every dot** (Simple Loop). A Mukkonn Enn clue tile shows 1–4 directional numbers (top/right/bottom/left). Whenever the loop leaves that dot in a numbered direction, it must go straight in that direction for **exactly that many segments** before turning 90°. Numbers in directions the loop does **not** leave are ignored.',
    summaryHtml: 'The single closed loop visits <b>every dot</b> (Simple Loop). A Mukkonn Enn clue tile shows 1–4 directional numbers (top/right/bottom/left). Whenever the loop leaves that dot in a numbered direction, it must go straight in that direction for <b>exactly that many segments</b> before turning 90°. Numbers in directions the loop does <b>not</b> leave are ignored.',
  },
  compile: compileMukkonn,
  serialize: serializeMukkonn,
  parseToken: parseMukkonnToken,
  symmetry: symmetryMukkonn,
  rotateCW: rotateMukkonnCW,
  isSatisfied: isMukkonnSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedMukkonnOnClose,
  propagateClue: propagateMukkonnClue,
  clueStates: mukkonnStates,
  autoX: autoXMukkonn,
  autoXIterative: false,
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.mukkonn?.length)) return null;
    return {
      id: 'mukkonn',
      cardId: 'help-card-mukkonn',
      icon: icon('<rect x="2" y="2" width="12" height="12" rx="1.8" fill="#fff" stroke="#111" stroke-width="1.4"/><path d="M3 3L13 13M13 3L3 13" stroke="#999" stroke-width="0.6"/><text x="8" y="5.1" font-size="4.6" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">2</text><text x="11.2" y="8.2" font-size="4.6" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">1</text>'),
      text: 'Mukkonn Enn: if leaving in a numbered direction, go straight that many segments then turn 90° (unused directions ignored)',
    };
  },
  preservesSymmetry(P, def, cellMap) {
    const dirMap = [0, 1, 2, 3].map((d) => {
      const dr = d === 0 ? -1 : d === 2 ? 1 : 0;
      const dc = d === 1 ? 1 : d === 3 ? -1 : 0;
      const [r0, c0] = def.map(1, 1, 3, 3);
      const [r1, c1] = def.map(1 + dr, 1 + dc, 3, 3);
      const ndr = r1 - r0, ndc = c1 - c0;
      return ndr === -1 ? 0 : ndc === 1 ? 1 : ndr === 1 ? 2 : 3;
    });
    for (let i = 0; i < P.N; i++) {
      const k1 = P.mukkonnAtCell[i];
      const k2 = P.mukkonnAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0) {
        const d1 = P.mukkonn[k1].dirs;
        const d2 = P.mukkonn[k2].dirs;
        for (let d = 0; d < 4; d++) {
          if (d1[d] !== d2[dirMap[d]]) return false;
        }
      }
    }
    return true;
  },
  auditLabel: 'Mukkonn Enn clues',
  auditSeed: 73451,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seen = new Set();
    const maxLen = Math.max(raw.rows, raw.cols) - 1;
    for (const cl of raw.mukkonn || []) {
      if (!Number.isInteger(cl.r) || !Number.isInteger(cl.c) || cl.r < 0 || cl.r >= raw.rows || cl.c < 0 || cl.c >= raw.cols) {
        return 'mukkonn clue outside the board';
      }
      if (!Array.isArray(cl.dirs) || cl.dirs.length !== 4) return 'bad mukkonn dirs';
      let any = false;
      for (let d = 0; d < 4; d++) {
        const n = cl.dirs[d];
        if (!Number.isInteger(n) || n < 0 || n > maxLen) return `bad mukkonn number ${n}`;
        if (n > 0) any = true;
      }
      if (!any) return 'empty mukkonn clue';
      const idx = cl.r * raw.cols + cl.c;
      if (seen.has(idx)) return 'duplicate mukkonn clue';
      seen.add(idx);
      if (allVoids.has(idx)) return 'mukkonn clue on void/castle cell';
      if (seenCircles.has(idx)) return 'mukkonn clue collides with circle clue';
    }
    return null;
  },
  badKeyPrefix: 'mk',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    for (let k = 0; k < P.mukkonn.length; k++) {
      const cl = P.mukkonn[k];
      const st = states[k] === 'bad' && show.has(`mk${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += renderMukkonnTileBoard(cl, vx(cl.c), vy(cl.r), S, st);
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const h = 0.36;
    const off = 0.21;
    const dIn = h * 0.85;
    for (const cl of P.mukkonn) {
      g += `<rect class="mukkonn-tile" x="${(cl.c - h).toFixed(3)}" y="${(cl.r - h).toFixed(3)}" width="${(2 * h).toFixed(3)}" height="${(2 * h).toFixed(3)}" rx="0.08" fill="#fff" stroke="${INK}" stroke-width="0.055"/>`;
      g += `<path d="M${(cl.c - dIn).toFixed(3)} ${(cl.r - dIn).toFixed(3)}L${(cl.c + dIn).toFixed(3)} ${(cl.r + dIn).toFixed(3)}M${(cl.c + dIn).toFixed(3)} ${(cl.r - dIn).toFixed(3)}L${(cl.c - dIn).toFixed(3)} ${(cl.r + dIn).toFixed(3)}" stroke="#bbb" stroke-width="0.025"/>`;
      for (let d = 0; d < 4; d++) {
        const n = cl.dirs[d];
        if (n === 0) continue;
        const fs = n >= 10 ? 0.23 : 0.27;
        g += `<text x="${(cl.c + DIR_OFF[d][0] * off).toFixed(3)}" y="${(cl.r + DIR_OFF[d][1] * off).toFixed(3)}" font-size="${fs}" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">${n}</text>`;
      }
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const h = S * 0.37;
    const rx = (S * 0.08).toFixed(2);
    const off = S * 0.215;
    const dIn = h * 0.86;
    for (const cl of P.mukkonn) {
      const cx = vx(cl.c), cy = vy(cl.r);
      g += `<rect x="${(cx - h).toFixed(1)}" y="${(cy - h).toFixed(1)}" width="${(2 * h).toFixed(1)}" height="${(2 * h).toFixed(1)}" rx="${rx}" fill="#f0fdf4" stroke="#15803d" stroke-width="1.8"/>`;
      g += `<path d="M${(cx - dIn).toFixed(1)} ${(cy - dIn).toFixed(1)}L${(cx + dIn).toFixed(1)} ${(cy + dIn).toFixed(1)}M${(cx + dIn).toFixed(1)} ${(cy - dIn).toFixed(1)}L${(cx - dIn).toFixed(1)} ${(cy + dIn).toFixed(1)}" stroke="#15803d" stroke-opacity="0.28" stroke-width="1"/>`;
      for (let d = 0; d < 4; d++) {
        const n = cl.dirs[d];
        if (n === 0) continue;
        const fs = (S * (n >= 10 ? 0.21 : 0.255)).toFixed(1);
        g += `<text x="${(cx + DIR_OFF[d][0] * off).toFixed(1)}" y="${(cy + DIR_OFF[d][1] * off).toFixed(1)}" font-size="${fs}" font-weight="700" fill="#14532d" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${n}</text>`;
      }
    }
    return g;
  },
};
