// Single-loop puzzle core: compilation, state representation, solution verification, CSV, and hashing (pure logic, no DOM).
// Exact solver (propagate / solve) lives in js/logic.js so main-thread UI startup never loads solver code.
//
// Coordinates: vertex (r, c) has index r*cols + c. Directions: 0=U 1=R 2=D 3=L.
// Edges: edge 2*i is vertex i's right edge (i <-> i+1), 2*i+1 is vertex i's bottom edge (i <-> i+cols).
// Edge states: 0 unknown, 1 on (loop segment), 2 off (no segment).
// Cell states: 0 unknown, 1 off (not on the loop), 2 loop (on the loop; all circles start as LOOP).
import { compileSlither } from './variants/slitherlink.js';
import { compileMidloop } from './variants/midloop.js';
import { compileCastle } from './variants/castlewall.js';
import { compileCorral } from './variants/corral.js';
import { compileInout } from './variants/inout.js';
import { compileMyopia } from './variants/myopia.js';
import { compileGeradeweg } from './variants/geradeweg.js';
import { compileShingoki } from './variants/shingoki.js';
import { compileRegions, encodeRegions, decodeRegions, symmetryRegions } from './variants/_regions.js';
import { compileBalance } from './variants/balance.js';
import { compileRegionVisits } from './variants/regionvisits.js';
import { compileDetour } from './variants/detour.js';
import { compileBlockSlither, isBlockSlitherInternalEdge } from './variants/blockslither.js';
import { compileDotchi } from './variants/dotchi.js';
import { compileWaterwalk } from './variants/waterwalk.js';
import { compileVslither } from './variants/vslither.js';
import { compileMukkonn } from './variants/mukkonn.js';
import { compileMaxiloop } from './variants/maxiloop.js';
import { compileSwitchback } from './variants/switchback.js';
import { compileInnieOutie } from './variants/innieoutie.js';
import { compileTurncoat, resolveTurncoatColorsFromLoop } from './variants/turncoat.js';
import { compileCorridorElbow } from './variants/corridorelbow.js';
import { VARIANTS_CANONICAL } from './variants/index.js';

import {
  DR, DC, WHITE, BLACK, GRAY, OFF, LOOP, E_ON, E_OFF,
} from './constants.js';
export {
  DR, DC, NONE, WHITE, BLACK, GRAY, UNKNOWN, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF,
  FACE_UNKNOWN, FACE_IN, FACE_OUT,
} from './constants.js';

/** Column letters like a spreadsheet: 0 -> A, 25 -> Z, 26 -> AA. */
export function colName(c) {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/**
 * Compiled puzzle object produced by `compile()`.
 * Note: `clues`, `clue`, and `clueCells` hold **Masyu circles only** (`W`/`B`/`G`).
 * `isVoid[i]` is 1 for plain cutouts, Castle Wall blocks, and void-backed IN/OUT rooms (use `isPlainVoidCell(P, i)` for plain cutouts).
 * Raw `givens` use `v: 0 | 1`, whereas compiled `givenE[x]` stores `0` (none), `E_ON = 1`, or `E_OFF = 2`.
 * @typedef {Object} CompiledPuzzle
 * @property {number} rows
 * @property {number} cols
 * @property {number} N - Vertex count (`rows * cols`).
 * @property {number} numEdges - Edge slots (`2 * N`; `2*i` right, `2*i+1` bottom).
 * @property {Uint8Array} clue - Per-vertex Masyu clue (`NONE=0`, `WHITE=1`, `BLACK=2`, `GRAY=3`).
 * @property {Int32Array} grayAt - Maps vertex index `i` to index `k` in `grays` / `marks.grays`, or `-1`.
 * @property {Uint8Array} isVoid - 1 for any non-traversable vertex (cutout, Castle Wall, or IN/OUT room).
 * @property {Uint8Array} givenE - Per-edge permanent given (`0`, `E_ON=1`, `E_OFF=2`).
 * @property {Int32Array} edgeA - First endpoint vertex of edge `x` (`< 0` if inactive/void-incident).
 * @property {Int32Array} edgeB - Second endpoint vertex of edge `x` (`< 0` if inactive/void-incident).
 * @property {boolean} fullBoard - True for Simple Loop boards visiting every active vertex.
 */

export const MAX_BOARD_DIM = 60;
const MAX_BOARD_CELLS = 2500;

/**
 * Puzzle = { name, rows, cols, clues: [{ r, c, t: 'W'|'B'|'G' }], solution?, rules?, tier?, score? }.
 * compile() attaches the lookup tables every other function uses.
 * @param {Object} p
 * @returns {CompiledPuzzle}
 */
export function compile(p) {
  const { rows, cols } = p;
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 2 || cols < 2) {
    throw new Error(`invalid board size ${rows}x${cols}`);
  }
  if (rows > MAX_BOARD_DIM || cols > MAX_BOARD_DIM || rows * cols > MAX_BOARD_CELLS) {
    throw new Error(`board size ${rows}x${cols} exceeds maximum (${MAX_BOARD_DIM}x${MAX_BOARD_DIM}, max ${MAX_BOARD_CELLS} dots)`);
  }
  const N = rows * cols;
  const numEdges = 2 * N;

  // Optional cutout voids (intersections removed from the board) + Castle Wall blocked tiles + Dotchi black circles
  const rawVoids = Array.isArray(p.voids) ? p.voids : [];
  const rawCastle = Array.isArray(p.castle) ? p.castle : [];
  const rawDotchi = Array.isArray(p.dotchi) ? p.dotchi : [];
  const isVoid = new Uint8Array(N);
  let regionKeepVoid = null;
  const voids = [];
  for (const v of rawVoids) {
    if (!Number.isInteger(v.r) || !Number.isInteger(v.c) || v.r < 0 || v.c < 0 || v.r >= rows || v.c >= cols) {
      throw new Error(`void out of bounds at ${v.r},${v.c}`);
    }
    const i = v.r * cols + v.c;
    if (isVoid[i]) throw new Error(`duplicate void at ${v.r},${v.c}`);
    isVoid[i] = 1;
    voids.push({ r: v.r, c: v.c });
  }
  let castleVoidCount = 0;
  for (const cw of rawCastle) {
    if (!Number.isInteger(cw.r) || !Number.isInteger(cw.c) || cw.r < 0 || cw.c < 0 || cw.r >= rows || cw.c >= cols) {
      throw new Error(`Castle Wall tile out of bounds at ${cw.r},${cw.c}`);
    }
    const i = cw.r * cols + cw.c;
    if (isVoid[i]) throw new Error(`Castle Wall tile overlaps void or duplicate tile at ${cw.r},${cw.c}`);
    isVoid[i] = 1;
    castleVoidCount++;
  }
  let dotchiBlackCount = 0;
  for (const dc of rawDotchi) {
    if (dc.t !== 'B') continue;
    if (!Number.isInteger(dc.r) || !Number.isInteger(dc.c) || dc.r < 0 || dc.c < 0 || dc.r >= rows || dc.c >= cols) {
      continue;
    }
    const i = dc.r * cols + dc.c;
    if (isVoid[i]) continue;
    isVoid[i] = 1;
    if (!regionKeepVoid) regionKeepVoid = new Uint8Array(N);
    regionKeepVoid[i] = 1;
    dotchiBlackCount++;
  }
  const hasVoids = voids.length > 0 || castleVoidCount > 0 || dotchiBlackCount > 0;
  const activeCount = N - voids.length - castleVoidCount - dotchiBlackCount;
  let activeLight = 0, activeDark = 0;
  for (let i = 0; i < N; i++) {
    if (isVoid[i]) continue;
    const r = (i / cols) | 0, c = i % cols;
    if (((r + c) & 1) === 0) activeLight++;
    else activeDark++;
  }

  const clue = new Uint8Array(N); // 0 none, 1 white, 2 black, 3 gray
  const clueAt = new Int16Array(N).fill(-1);
  const grayAt = new Int16Array(N).fill(-1);
  const whites = [], blacks = [], grays = [], clueCells = [];
  if (!Array.isArray(p.clues)) throw new Error('puzzle clues must be an array');
  p.clues.forEach((cl, k) => {
    if (!Number.isInteger(cl.r) || !Number.isInteger(cl.c) || cl.r < 0 || cl.c < 0 || cl.r >= rows || cl.c >= cols) {
      throw new Error(`clue out of bounds at ${cl.r},${cl.c}`);
    }
    const i = cl.r * cols + cl.c;
    if (isVoid[i]) throw new Error(`clue on void cell ${cl.r},${cl.c}`);
    if (clueAt[i] >= 0) throw new Error(`two clues on cell ${cl.r},${cl.c}`);
    if (cl.t !== 'W' && cl.t !== 'B' && cl.t !== 'G') throw new Error(`unknown clue type "${cl.t}" at ${cl.r},${cl.c}`);
    clueAt[i] = k;
    clue[i] = cl.t === 'W' ? WHITE : cl.t === 'B' ? BLACK : GRAY;
    clueCells.push(i);
    if (cl.t === 'W') whites.push(i);
    else if (cl.t === 'B') blacks.push(i);
    else { grayAt[i] = grays.length; grays.push(i); }
  });

  const edgeA = new Int16Array(numEdges).fill(-1);
  const edgeB = new Int16Array(numEdges).fill(-1);
  const nb = new Int16Array(N * 4).fill(-1);
  const ed = new Int16Array(N * 4).fill(-1);
  for (let i = 0; i < N; i++) {
    if (isVoid[i]) continue;
    const r = (i / cols) | 0, c = i % cols;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
      const j = nr * cols + nc;
      if (isVoid[j]) continue;
      const x = d === 1 ? 2 * i : d === 2 ? 2 * i + 1 : d === 3 ? 2 * j : 2 * j + 1;
      if (isBlockSlitherInternalEdge(p, rows, cols, x)) continue;
      if (edgeA[x] < 0) { edgeA[x] = Math.min(i, j); edgeB[x] = Math.max(i, j); }
      nb[i * 4 + d] = j;
      ed[i * 4 + d] = x;
    }
  }

  // Two steps away in direction d (for black circles' straight-2 and white circles' turn check)
  const step2 = new Int16Array(N * 4).fill(-1);
  const ed2 = new Int16Array(N * 4).fill(-1);
  for (let i = 0; i < N; i++) {
    if (isVoid[i]) continue;
    for (let d = 0; d < 4; d++) {
      const j = nb[i * 4 + d];
      if (j < 0) continue;
      const j2 = nb[j * 4 + d];
      if (j2 >= 0) {
        step2[i * 4 + d] = j2;
        ed2[i * 4 + d] = ed[j * 4 + d];
      }
    }
  }

  // Optional full-board flag & given edges (v=1 given segment, v=0 given wall/X)
  const fullBoard = Boolean(p.fullBoard);
  const rawGivens = Array.isArray(p.givens) ? p.givens : [];
  const givens = [];
  let givenE = null;
  if (rawGivens.length) {
    givenE = new Int8Array(numEdges);
    for (const gv of rawGivens) {
      const { r, c, dir, v } = gv;
      if (dir !== 'H' && dir !== 'V') throw new Error(`bad given dir "${dir}"`);
      if (v !== 0 && v !== 1) throw new Error(`bad given value "${v}"`);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0
        || (dir === 'H' ? (r >= rows || c >= cols - 1) : (r >= rows - 1 || c >= cols))) {
        throw new Error(`given edge out of bounds at ${r},${c},${dir}`);
      }
      const edge = dir === 'H' ? 2 * (r * cols + c) : 2 * (r * cols + c) + 1;
      if (edgeA[edge] < 0) throw new Error(`given edge touches void at ${r},${c},${dir}`);
      if (givenE[edge] !== 0) throw new Error(`duplicate given on edge ${r},${c},${dir}`);
      givenE[edge] = v ? E_ON : E_OFF;
      givens.push({ r, c, dir, v, edge });
    }
  }

  // Dual-face topology for shaped boards:
  // Missing (void-incident) edges never carry loop segments, so their flanking dual squares always
  // share Inside/Outside parity. Components touching the outer boundary collapse into exterior cutouts
  // (`faceExterior`); enclosed components form interior holes (`holeList`, `faceHoleId`, `faceRep`).
  let faceExterior = null, faceHoleId = null, faceRep = null, holeList = null;
  if (hasVoids && rows > 1 && cols > 1) {
    const fr = rows - 1, fc = cols - 1, F = fr * fc, EXT = F;
    const par = new Int32Array(F + 1);
    for (let f = 0; f <= F; f++) par[f] = f;
    const find = (u) => { while (par[u] !== u) { par[u] = par[par[u]]; u = par[u]; } return u; };
    const unite = (u, v) => {
      const ru = find(u), rv = find(v);
      if (ru === rv) return;
      if (rv === EXT) par[ru] = rv;
      else par[rv] = ru;
    };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < fc; c++) {
        if (edgeA[2 * (r * cols + c)] >= 0) continue;
        const a = r > 0 ? (r - 1) * fc + c : EXT;
        const b = r < fr ? r * fc + c : EXT;
        unite(a, b);
      }
    }
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < cols; c++) {
        if (edgeA[2 * (r * cols + c) + 1] >= 0) continue;
        const a = c > 0 ? r * fc + (c - 1) : EXT;
        const b = c < fc ? r * fc + c : EXT;
        unite(a, b);
      }
    }
    faceExterior = new Uint8Array(F);
    faceHoleId = new Int16Array(F).fill(-1);
    faceRep = new Int16Array(F);
    holeList = [];
    const rootToHole = new Map();
    const extRoot = find(EXT);
    for (let f = 0; f < F; f++) {
      const root = find(f);
      if (root === extRoot) {
        faceExterior[f] = 1;
        faceRep[f] = -1;
        continue;
      }
      const r = (f / fc) | 0, c = f % fc;
      const touchesVoid = isVoid[r * cols + c] || isVoid[r * cols + c + 1]
        || isVoid[(r + 1) * cols + c] || isVoid[(r + 1) * cols + c + 1];
      if (touchesVoid) {
        let hid = rootToHole.get(root);
        if (hid === undefined) {
          hid = holeList.length;
          rootToHole.set(root, hid);
          holeList.push([]);
        }
        holeList[hid].push(f);
        faceHoleId[f] = hid;
      }
    }
    for (let f = 0; f < F; f++) {
      if (faceExterior[f]) continue;
      const hid = faceHoleId[f];
      faceRep[f] = hid >= 0 ? holeList[hid][0] : f;
    }
  }

  const deadEdge = hasVoids ? computeDeadEdges(N, numEdges, isVoid, nb, ed) : null;

  const compiled = Object.assign(p, {
    N, numEdges, clue, clueAt, grayAt, clueCells, whites, blacks, grays,
    voids, isVoid, hasVoids, deadEdge, activeCount, activeLight, activeDark,
    faceExterior, faceHoleId, faceRep, holeList,
    fullBoard, givens, hasGivens: givens.length > 0, givenE,
    nb, ed, step2, ed2, edgeA, edgeB,
    _ecOff: null, _ecData: null, _syms: null, _dualEdges: null,
    _regionKeepVoid: regionKeepVoid,
  });
  compileRegions(compiled, p);
  compileSlither(compiled, p);
  compileMidloop(compiled, p);
  compileCastle(compiled, p);
  compileCorral(compiled, p);
  compileInout(compiled, p);
  compileMyopia(compiled, p);
  compileGeradeweg(compiled, p);
  compileShingoki(compiled, p);
  compileBalance(compiled, p);
  compileRegionVisits(compiled, p);
  compileDetour(compiled, p);
  compileBlockSlither(compiled, p);
  compileDotchi(compiled, p);
  compileWaterwalk(compiled, p);
  compileVslither(compiled, p);
  compileMukkonn(compiled, p);
  compileMaxiloop(compiled, p);
  compileSwitchback(compiled, p);
  compileInnieOutie(compiled, p);
  compileTurncoat(compiled, p);
  compileCorridorElbow(compiled, p);
  let plainVoidMask = null;
  let hasPlainVoids = false;
  if (hasVoids) {
    plainVoidMask = new Uint8Array(N);
    for (let u = 0; u < N; u++) {
      if (!isVoid[u]) continue;
      let occupied = false;
      for (let k = 0; k < VARIANTS_CANONICAL.length; k++) {
        const v = VARIANTS_CANONICAL[k];
        if (v.occupiesVoidCell && v.active(compiled) && v.occupiesVoidCell(compiled, u)) {
          occupied = true;
          break;
        }
      }
      if (!occupied) {
        plainVoidMask[u] = 1;
        hasPlainVoids = true;
      }
    }
  }
  compiled.plainVoidMask = plainVoidMask;
  compiled.hasPlainVoids = hasPlainVoids;
  // Exterior-connected dual squares whose 4 corners are all drawn on-board cells (e.g. Castle Wall
  // tiles or Dotchi-Loop black circles, with no plain cutout voids) stay visible and permanently Outside.
  let faceExtShade = null;
  if (hasVoids && faceExterior && rows > 1 && cols > 1) {
    const fr = rows - 1, fc = cols - 1, F = fr * fc;
    for (let f = 0; f < F; f++) {
      if (!faceExterior[f]) continue;
      const r = (f / fc) | 0, c = f % fc;
      if (plainVoidMask[r * cols + c] || plainVoidMask[r * cols + c + 1]
        || plainVoidMask[(r + 1) * cols + c] || plainVoidMask[(r + 1) * cols + c + 1]) continue;
      if (!faceExtShade) faceExtShade = new Uint8Array(F);
      faceExtShade[f] = 1;
    }
  }
  compiled.faceExtShade = faceExtShade;
  if (compiled.hasMyopia) {
    let e1 = null;
    for (let k = 0; k < compiled.myopia.length; k++) {
      const my = compiled.myopia[k];
      if (my.mask !== 15) continue;
      if (compiled.fullBoard && compiled.activeCount > 4) {
        my.forbidDist1 = true;
        continue;
      }
      if (!e1) e1 = new Int8Array(compiled.numEdges).fill(E_OFF);
      const f4 = my.f * 4;
      let allOk = true;
      for (let d = 0; d < 4; d++) {
        const x = compiled.faceEdges[f4 + d];
        if (x < 0) { allOk = false; break; }
        e1[x] = E_ON;
      }
      my.forbidDist1 = !allOk || !isSolved(compiled, e1);
      for (let d = 0; d < 4; d++) {
        const x = compiled.faceEdges[f4 + d];
        if (x >= 0) e1[x] = E_OFF;
      }
    }
  }
  return compiled;
}

/** Iteratively peel degree-1 dead-end vertices on voided boards so drawing/input can hide hanging stubs. */
function computeDeadEdges(N, numEdges, isVoid, nb, ed) {
  const deg = new Uint8Array(N);
  const q = [];
  for (let i = 0; i < N; i++) {
    if (isVoid[i]) continue;
    let dCount = 0;
    for (let d = 0; d < 4; d++) if (nb[i * 4 + d] >= 0) dCount++;
    deg[i] = dCount;
    if (dCount === 1) q.push(i);
  }
  if (!q.length) return null;
  const dead = new Uint8Array(numEdges);
  for (let head = 0; head < q.length; head++) {
    const i = q[head];
    for (let d = 0; d < 4; d++) {
      const j = nb[i * 4 + d];
      const x = ed[i * 4 + d];
      if (j < 0 || x < 0 || dead[x]) continue;
      dead[x] = 1;
      if (deg[j] > 0) {
        deg[j]--;
        if (deg[j] === 1) q.push(j);
      }
    }
  }
  return dead;
}

export function initialState(P) {
  const cell = new Int8Array(P.N);
  if (P.fullBoard) {
    for (let i = 0; i < P.N; i++) cell[i] = P.isVoid && P.isVoid[i] ? OFF : LOOP;
  } else {
    if (P.hasVoids) for (let i = 0; i < P.N; i++) if (P.isVoid[i]) cell[i] = OFF;
    for (const i of P.clueCells) cell[i] = LOOP;
    if (P.hasMidloop) {
      for (let k = 0; k < P.midloop.length; k++) {
        const m = P.midloop[k];
        cell[m.a] = LOOP;
        cell[m.b] = LOOP;
      }
    }
    if (P.hasGeradeweg) {
      for (let k = 0; k < P.geradeweg.length; k++) cell[P.geradeweg[k].cell] = LOOP;
    }
    if (P.hasShingoki) {
      for (let k = 0; k < P.shingoki.length; k++) cell[P.shingoki[k].cell] = LOOP;
    }
    if (P.hasBalance) {
      for (let k = 0; k < P.balance.length; k++) cell[P.balance[k].cell] = LOOP;
    }
    if (P.hasSwitchback) {
      for (let k = 0; k < P.switchback.length; k++) cell[P.switchback[k].cell] = LOOP;
    }
    if (P.hasInnieOutie) {
      for (let k = 0; k < P.innieoutie.length; k++) cell[P.innieoutie[k].cell] = LOOP;
    }
    if (P.hasTurncoat) {
      for (let k = 0; k < P.turncoat.length; k++) cell[P.turncoat[k].cell] = LOOP;
    }
    if (P.hasCorridorElbow) {
      for (let k = 0; k < P.corridorelbow.length; k++) {
        const cl = P.corridorelbow[k];
        if (cl.t !== 'C') continue;
        const tl = cl.r * P.cols + cl.c;
        cell[tl] = LOOP;
        cell[tl + 1] = LOOP;
        cell[tl + P.cols] = LOOP;
        cell[tl + P.cols + 1] = LOOP;
      }
    }
    if (P.hasDotchi) {
      for (let k = 0; k < P.dotchiWhites.length; k++) cell[P.dotchiWhites[k]] = LOOP;
    }
    if (P.hasWaterwalk) {
      for (let k = 0; k < P.wwNums.length; k++) cell[P.wwNums[k].cell] = LOOP;
    }
  }
  const e = new Int8Array(P.numEdges);
  if (P.hasGivens) {
    for (const gv of P.givens) {
      e[gv.edge] = gv.v ? E_ON : E_OFF;
      if (gv.v) {
        cell[P.edgeA[gv.edge]] = LOOP;
        cell[P.edgeB[gv.edge]] = LOOP;
      }
    }
  }
  if (P.hasMidloop) {
    for (let k = 0; k < P.midloop.length; k++) {
      const ml = P.midloop[k];
      if (ml.dir !== 'C') {
        e[ml.edge] = E_ON;
        cell[ml.a] = LOOP;
        cell[ml.b] = LOOP;
      }
    }
  }
  const hasGray = P.grays && P.grays.length > 0;
  // Share immutable P.clue when there are no gray circles (zero allocation overhead on standard puzzles).
  const clue = hasGray ? P.clue.slice() : P.clue;
  const hasGrayShingoki = Boolean(P.hasGrayShingoki);
  let shColor = null;
  if (hasGrayShingoki) {
    shColor = new Uint8Array(P.N);
    for (let k = 0; k < P.shingoki.length; k++) {
      const sh = P.shingoki[k];
      shColor[sh.cell] = sh.t === 'W' ? WHITE : sh.t === 'B' ? BLACK : GRAY;
    }
  }
  const hasGrayTurncoat = Boolean(P.hasGrayTurncoat);
  let tcColor = null;
  if (hasGrayTurncoat) {
    tcColor = new Uint8Array(P.N);
    for (let k = 0; k < P.turncoat.length; k++) {
      const tc = P.turncoat[k];
      tcColor[tc.cell] = tc.t === 'A' ? WHITE : tc.t === 'B' ? BLACK : GRAY;
    }
  }
  return { cell, e, clue, hasGray, shColor, hasGrayShingoki, tcColor, hasGrayTurncoat, face: null, cycle: false };
}

export function cloneState(st) {
  return {
    cell: st.cell.slice(),
    e: st.e.slice(),
    clue: st.hasGray && st.clue ? st.clue.slice() : st.clue,
    hasGray: Boolean(st.hasGray),
    shColor: st.hasGrayShingoki && st.shColor ? st.shColor.slice() : null,
    hasGrayShingoki: Boolean(st.hasGrayShingoki),
    tcColor: st.hasGrayTurncoat && st.tcColor ? st.tcColor.slice() : null,
    hasGrayTurncoat: Boolean(st.hasGrayTurncoat),
    face: st.face ? st.face.slice() : null,
    cycle: st.cycle,
  };
}

/** Endpoints of an edge index, or [-1, -1] if off-board. */
export function edgeCells(P, x) {
  return [P.edgeA[x], P.edgeB[x]];
}

/**
 * Encode a solved state as a string of length N:
 * a hex digit of the loop cell's exits (U=1, R=2, D=4, L=8), or '#' if not on the loop.
 */
export function encodeSolution(P, st) {
  let s = '';
  for (let i = 0; i < P.N; i++) {
    let m = 0;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_ON) m |= 1 << d;
    }
    s += m ? m.toString(16) : '#';
  }
  return s;
}

/** Decode a solution string back into a complete state { cell, e, cycle }. */
export function decodeSolution(P, str) {
  const st = initialState(P);
  st.cell.fill(OFF);
  st.e.fill(E_OFF);
  if (typeof str !== 'string') return st;
  const lim = Math.min(P.N, str.length);
  for (let i = 0; i < lim; i++) {
    const ch = str[i];
    if (!ch || ch === '#') continue;
    const m = parseInt(ch, 16);
    if (!Number.isFinite(m)) continue;
    st.cell[i] = LOOP;
    for (let d = 0; d < 4; d++) {
      if (m & (1 << d)) {
        const x = P.ed[i * 4 + d];
        if (x >= 0) st.e[x] = E_ON;
      }
    }
  }
  if (st.hasGray) {
    for (const i of P.grays) {
      const u = P.ed[i * 4], dn = P.ed[i * 4 + 2], r = P.ed[i * 4 + 1], l = P.ed[i * 4 + 3];
      const straight = (u >= 0 && dn >= 0 && st.e[u] === E_ON && st.e[dn] === E_ON)
        || (r >= 0 && l >= 0 && st.e[r] === E_ON && st.e[l] === E_ON);
      st.clue[i] = straight ? WHITE : BLACK;
    }
  }
  if (st.hasGrayShingoki) {
    for (const i of P.shGrays) {
      const u = P.ed[i * 4], dn = P.ed[i * 4 + 2], r = P.ed[i * 4 + 1], l = P.ed[i * 4 + 3];
      const straight = (u >= 0 && dn >= 0 && st.e[u] === E_ON && st.e[dn] === E_ON)
        || (r >= 0 && l >= 0 && st.e[r] === E_ON && st.e[l] === E_ON);
      st.shColor[i] = straight ? WHITE : BLACK;
    }
  }
  if (st.hasGrayTurncoat) {
    resolveTurncoatColorsFromLoop(P, st.e, st.tcColor);
  }
  st.cycle = true;
  return st;
}

let scratchSolvedDeg = new Int8Array(0);

/**
 * Independent solution checker: returns true iff `edges` (Int8Array/Uint8Array where 1 = E_ON)
 * forms a valid complete single-loop solution for compiled puzzle `P`.
 * Never looks at P.solution; any valid solution counts.
 */
export function isSolved(P, edges) {
  const { N, numEdges, ed, nb, edgeA, edgeB, whites, blacks, clueCells } = P;
  if (scratchSolvedDeg.length < N) scratchSolvedDeg = new Int8Array(N);
  const deg = scratchSolvedDeg;
  deg.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) {
    if (edges[x] !== E_ON) continue;
    const a = edgeA[x], b = edgeB[x];
    if (a < 0) return false; // off-board edge marked on
    deg[a]++;
    deg[b]++;
  }

  let loopCells = 0, start = -1;
  for (let i = 0; i < N; i++) {
    if (deg[i] !== 0 && deg[i] !== 2) return false;
    if (deg[i] === 2) { loopCells++; if (start < 0) start = i; }
  }
  if (loopCells < 4) return false;
  if (P.fullBoard && loopCells !== P.activeCount) return false;

  // Every given edge/wall must be respected
  if (P.hasGivens) {
    for (const gv of P.givens) {
      if ((edges[gv.edge] === E_ON) !== (gv.v === 1)) return false;
    }
  }

  // Every circle must be on the loop
  for (const i of clueCells) if (deg[i] !== 2) return false;

  // Must be a single closed cycle visiting every loop cell
  let prev = -1, cur = start, steps = 0;
  do {
    let next = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[cur * 4 + d];
      if (x >= 0 && edges[x] === E_ON) {
        const j = nb[cur * 4 + d];
        if (j !== prev) { next = j; break; }
      }
    }
    if (next < 0) return false;
    prev = cur; cur = next; steps++;
  } while (cur !== start && steps <= N);
  if (steps !== loopCells) return false;

  // White circles: go straight through and turn at least one adjacent cell along the loop
  for (const i of whites) {
    const u = ed[i * 4 + 0], r = ed[i * 4 + 1], dn = ed[i * 4 + 2], l = ed[i * 4 + 3];
    const vert = u >= 0 && dn >= 0 && edges[u] === E_ON && edges[dn] === E_ON;
    const horiz = r >= 0 && l >= 0 && edges[r] === E_ON && edges[l] === E_ON;
    if (!vert && !horiz) return false;
    const d1 = vert ? 0 : 1, d2 = d1 ^ 2;
    const ext1 = P.ed2[i * 4 + d1], ext2 = P.ed2[i * 4 + d2];
    const straight1 = ext1 >= 0 && edges[ext1] === E_ON;
    const straight2 = ext2 >= 0 && edges[ext2] === E_ON;
    if (straight1 && straight2) return false;
  }

  // Black circles: turn 90° at the circle and go straight through both adjacent cells
  for (const i of blacks) {
    const dirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[i * 4 + d];
      if (x >= 0 && edges[x] === E_ON) dirs.push(d);
    }
    if (dirs.length !== 2) return false;
    if (((dirs[0] ^ dirs[1]) & 1) === 0) return false; // must be perpendicular (turn 90°)
    for (const d of dirs) {
      const ext = P.ed2[i * 4 + d];
      if (ext < 0 || edges[ext] !== E_ON) return false;
    }
  }

  // Gray circles: must satisfy either the white rule (straight + turn) or black rule (turn + straight-2 each way)
  if (P.grays) {
    for (const i of P.grays) {
      const u = ed[i * 4 + 0], r = ed[i * 4 + 1], dn = ed[i * 4 + 2], l = ed[i * 4 + 3];
      const vert = u >= 0 && dn >= 0 && edges[u] === E_ON && edges[dn] === E_ON;
      const horiz = r >= 0 && l >= 0 && edges[r] === E_ON && edges[l] === E_ON;
      if (vert || horiz) {
        const d1 = vert ? 0 : 1, d2 = d1 ^ 2;
        const ext1 = P.ed2[i * 4 + d1], ext2 = P.ed2[i * 4 + d2];
        if (ext1 >= 0 && edges[ext1] === E_ON && ext2 >= 0 && edges[ext2] === E_ON) return false;
      } else {
        let found = 0;
        for (let d = 0; d < 4; d++) {
          const x = ed[i * 4 + d];
          if (x >= 0 && edges[x] === E_ON) {
            const ext = P.ed2[i * 4 + d];
            if (ext < 0 || edges[ext] !== E_ON) return false;
            found++;
          }
        }
        if (found !== 2) return false;
      }
    }
  }

  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const v = VARIANTS_CANONICAL[vi];
    if (v.active(P) && !v.isSatisfied(P, edges)) return false;
  }

  return true;
}

// ---------------------------------------------------------------- CSV

export const CSV_HEADER = 'name,rows,cols,clues,solution,rules,tier,score';

/** Serialize circle clues as `row:col:W|B|G` joined by `;`. */
export function cluesToString(clues) {
  return (clues || []).map((c) => `${c.r}:${c.c}:${c.t}`).join(';');
}

/** Serialize fullBoard flag, voids, circle clues, active variant clues, and given edges/walls into the CSV clues field. */
function puzzleCluesToString(p) {
  const parts = [];
  if (p.fullBoard) parts.push('simple');
  if (p.regions && p.regions.length) parts.push(`RG:${encodeRegions(p.regions)}`);
  for (const v of p.voids || []) parts.push(`${v.r}:${v.c}:X`);
  for (const c of p.clues || []) parts.push(`${c.r}:${c.c}:${c.t}`);
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    VARIANTS_CANONICAL[vi].serialize(p, parts);
  }
  for (const gv of p.givens || []) parts.push(`${gv.r}:${gv.c}:${gv.dir}${gv.v}`);
  return parts.join(';');
}

/** Parse the CSV clues field into `{ clues, <variant fields>, fullBoard, givens, voids }`. */
function parseCluesField(s) {
  const acc = { clues: [], givens: [], voids: [], fullBoard: false, regions: null };
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) acc[VARIANTS_CANONICAL[vi].field] = [];
  if (!s) return acc;
  for (const tok of s.split(';')) {
    if (!tok) continue;
    if (tok === 'simple' || tok === 'full') { acc.fullBoard = true; continue; }
    if (tok.startsWith('RG:')) { acc.regions = decodeRegions(tok.slice(3)); continue; }
    const parts = tok.split(':');
    if (parts.length !== 3 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
      throw new Error(`bad clue "${tok}"`);
    }
    const r = +parts[0], c = +parts[1], tag = parts[2];
    if (tag === 'W' || tag === 'B' || tag === 'G') {
      acc.clues.push({ r, c, t: tag });
    } else if (tag === 'X') {
      acc.voids.push({ r, c });
    } else if (tag === 'H0' || tag === 'H1' || tag === 'V0' || tag === 'V1') {
      acc.givens.push({ r, c, dir: tag[0], v: tag[1] === '1' ? 1 : 0 });
    } else {
      let matched = false;
      for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
        if (VARIANTS_CANONICAL[vi].parseToken(r, c, tag, acc)) { matched = true; break; }
      }
      if (!matched) throw new Error(`bad clue "${tok}"`);
    }
  }
  return acc;
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function splitCsvRow(line) {
  if (!line.includes('"')) return line.split(',');
  const out = [];
  let cur = '', inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      if (cur.length > 0) throw new Error('unexpected quote in CSV field');
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (inQuotes) throw new Error('unclosed quote in CSV row');
  out.push(cur);
  return out;
}

function parseCsvRecord(t) {
  const parts = splitCsvRow(t);
  if (parts.length < 4) throw new Error(`malformed CSV row: "${t.slice(0, 60)}"`);
  const [name, rows, cols, cluesStr, solution, rules, tier, score] = parts;
  const parsed = parseCluesField(cluesStr);
  const { clues, fullBoard, givens, voids, regions } = parsed;
  const rec = {
    name,
    rows: +rows,
    cols: +cols,
    clues,
    solution: solution || '',
    rules: rules || '',
    tier: tier || '',
    score: score === undefined || score === '' ? null : +score,
  };
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const f = VARIANTS_CANONICAL[vi].field;
    if (parsed[f].length) rec[f] = parsed[f];
  }
  if (fullBoard) rec.fullBoard = true;
  if (regions && regions.length) rec.regions = regions;
  if (givens.length) rec.givens = givens;
  if (voids.length) rec.voids = voids;
  return rec;
}

export function toCsvRow(p) {
  return [
    escapeCsvCell(p.name), p.rows, p.cols, puzzleCluesToString(p),
    p.solution || '', escapeCsvCell(p.rules || ''), escapeCsvCell(p.tier || ''), p.score ?? '',
  ].join(',');
}

export function toCsv(puzzles) {
  return [CSV_HEADER, ...puzzles.map(toCsvRow)].join('\n') + '\n';
}

export function parseCsv(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#') || t.startsWith('name,')) continue;
    try {
      out.push(parseCsvRecord(t));
    } catch (err) {
      throw new Error(`row ${i + 1}: ${err.message}`);
    }
  }
  return out;
}

/**
 * Parse and compile a user-supplied CSV row by row, keeping valid puzzles while collecting per-row errors.
 * Returns `{ puzzles, errors: [{ line, message }] }`.
 */
export function parseCsvPartial(text) {
  const puzzles = [];
  const errors = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#') || t.startsWith('name,')) continue;
    try {
      puzzles.push(compile(parseCsvRecord(t)));
    } catch (err) {
      errors.push({ line: i + 1, message: err?.message || 'invalid row' });
    }
  }
  return { puzzles, errors };
}

/**
 * Canonical symmetry key across all 8 dihedral symmetries (rotations & reflections).
 * Used to deduplicate books so a pool never ships the same puzzle in two orientations.
 */
export function symmetryKey(p) {
  const { rows, cols } = p;
  const givens = p.givens || [];
  const voids = p.voids || [];
  const prefix = p.fullBoard ? 'F|' : '';
  let best = null;
  for (let t = 0; t < 8; t++) {
    const swap = t & 1, flipR = t & 2, flipC = t & 4;
    const R = swap ? cols : rows, C = swap ? rows : cols;
    const xform = (r, c) => {
      if (swap) [r, c] = [c, r];
      if (flipR) r = R - 1 - r;
      if (flipC) c = C - 1 - c;
      return [r, c];
    };
    const items = p.clues.map((cl) => {
      const [r, c] = xform(cl.r, cl.c);
      return [r * C + c, `${r}:${c}:${cl.t}`];
    }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
    let vPart = '';
    if (voids.length) {
      vPart = '|X:' + voids.map((v) => {
        const [r, c] = xform(v.r, v.c);
        return [r * C + c, `${r}:${c}`];
      }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
    }
    let gPart = '';
    if (givens.length) {
      gPart = '|' + givens.map((gv) => {
        const [r1, c1] = xform(gv.r, gv.c);
        const [r2, c2] = xform(gv.dir === 'V' ? gv.r + 1 : gv.r, gv.dir === 'H' ? gv.c + 1 : gv.c);
        const dir = r1 === r2 ? 'H' : 'V';
        const r = Math.min(r1, r2), c = Math.min(c1, c2);
        return [(r * C + c) * 2 + (dir === 'V' ? 1 : 0), `${r}:${c}:${dir}${gv.v}`];
      }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
    }
    let varParts = symmetryRegions(p, swap, flipR, flipC);
    for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
      varParts += VARIANTS_CANONICAL[vi].symmetry(p, swap, flipR, flipC);
    }
    const key = `${prefix}${R}x${C}|${items}${varParts}${vPart}${gPart}`;
    if (best === null || key < best) best = key;
  }
  return best;
}

const SOL_MASK_LUT = (() => {
  const lut = new Uint8Array(8 * 16);
  for (let t = 0; t < 8; t++) {
    const swap = t & 1, flipR = t & 2, flipC = t & 4;
    for (let m = 0; m < 16; m++) {
      let nm = 0;
      for (let d = 0; d < 4; d++) {
        if (!(m & (1 << d))) continue;
        let nd = swap ? 3 - d : d;
        if (flipR && (nd & 1) === 0) nd ^= 2;
        if (flipC && (nd & 1) === 1) nd ^= 2;
        nm |= 1 << nd;
      }
      lut[t * 16 + m] = nm;
    }
  }
  return lut;
})();

const HEX_OR_HASH = '#123456789abcdef';

/**
 * Canonical symmetry key of a puzzle's stored solution loop across all 8 dihedral symmetries.
 * Returns `''` if `p.solution` is missing or wrong length.
 */
export function solutionSymmetryKey(p) {
  const sol = p && p.solution;
  const rows = p ? p.rows : 0;
  const cols = p ? p.cols : 0;
  const N = rows * cols;
  if (typeof sol !== 'string' || sol.length !== N || N === 0) return '';
  const masks = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const ch = sol.charCodeAt(i);
    if (ch === 35) masks[i] = 0; // '#'
    else if (ch >= 48 && ch <= 57) masks[i] = ch - 48;
    else if (ch >= 97 && ch <= 102) masks[i] = ch - 87;
    else if (ch >= 65 && ch <= 70) masks[i] = ch - 55;
    else masks[i] = 0;
  }
  let best = null;
  const buf = new Array(N);
  for (let t = 0; t < 8; t++) {
    const swap = t & 1, flipR = t & 2, flipC = t & 4;
    const R = swap ? cols : rows, C = swap ? rows : cols;
    const lutOff = t * 16;
    for (let r = 0; r < rows; r++) {
      const rOff = r * cols;
      for (let c = 0; c < cols; c++) {
        let nr = swap ? c : r;
        let nc = swap ? r : c;
        if (flipR) nr = R - 1 - nr;
        if (flipC) nc = C - 1 - nc;
        buf[nr * C + nc] = HEX_OR_HASH[SOL_MASK_LUT[lutOff + masks[rOff + c]]];
      }
    }
    const key = `${R}x${C}|${buf.join('')}`;
    if (best === null || key < best) best = key;
  }
  return best;
}

/** Canonical orientation-specific key string of size + clues (+ variants / fullBoard / voids / givens). */
function puzzleHashInput(p) {
  const sorted = [...p.clues].sort((a, b) => (a.r * p.cols + a.c) - (b.r * p.cols + b.c));
  const sortedV = p.voids && p.voids.length
    ? [...p.voids].sort((a, b) => (a.r * p.cols + a.c) - (b.r * p.cols + b.c))
    : null;
  const sortedG = p.givens && p.givens.length
    ? [...p.givens].sort((a, b) => ((a.r * p.cols + a.c) * 2 + (a.dir === 'V' ? 1 : 0)) - ((b.r * p.cols + b.c) * 2 + (b.dir === 'V' ? 1 : 0)))
    : null;
  const hasReg = Boolean(p.regions && p.regions.length);
  let hasVariant = hasReg;
  const payload = {
    rows: p.rows,
    cols: p.cols,
    fullBoard: p.fullBoard,
    ...(hasReg ? { regions: p.regions } : {}),
    voids: sortedV || [],
    clues: sorted,
    givens: sortedG || [],
  };
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const v = VARIANTS_CANONICAL[vi];
    const list = p[v.field];
    if (list && list.length) {
      hasVariant = true;
      if (v.preserveOrder) {
        payload[v.field] = list;
      } else {
        const ord = v.hashOrd
          ? (a) => v.hashOrd(a, p)
          : v.renderLayer === 'face'
            ? (a) => a.r * (p.cols - 1) + a.c
            : (a) => a.r * p.cols + a.c;
        payload[v.field] = [...list].sort((a, b) => ord(a) - ord(b));
      }
    } else {
      payload[v.field] = [];
    }
  }
  const body = (p.fullBoard || hasVariant || sortedV || sortedG)
    ? puzzleCluesToString(payload)
    : cluesToString(sorted);
  return `${p.rows}x${p.cols}|${body}`;
}

const puzzleHashCache = new WeakMap();

/** Orientation-specific 64-bit stable hash of size + clues (+ variants / fullBoard / voids / givens), for localStorage save keys. */
export function puzzleHash(p) {
  if (p.hashKey) return p.hashKey;
  const cached = puzzleHashCache.get(p);
  if (cached !== undefined) return cached;
  const s = puzzleHashInput(p);
  let h1 = 5381;
  let h2 = 2166136261;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = ((h1 * 33) ^ ch) >>> 0;
    h2 = Math.imul(h2 ^ ch, 16777619) >>> 0;
  }
  const h = h1.toString(36).padStart(7, '0') + h2.toString(36).padStart(7, '0');
  puzzleHashCache.set(p, h);
  return h;
}

/** Order-independent 10-hex-char fingerprint of a book's puzzle set (changes only when puzzles are added/removed/replaced). */
export function bookContentVersion(puzzles) {
  if (!Array.isArray(puzzles) || !puzzles.length) return '0000000000';
  const hashes = puzzles.map((p) => puzzleHash(p)).sort();
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < hashes.length; i++) {
    const s = hashes[i];
    for (let j = 0; j < s.length; j++) {
      const ch = s.charCodeAt(j);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ (ch + j), 0x85ebca6b);
    }
    h1 = Math.imul(h1 ^ 0x2c, 0x01000193);
    h2 = Math.imul(h2 ^ i, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).slice(0, 10);
}
