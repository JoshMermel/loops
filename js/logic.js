// Single-loop puzzle core (Masyu, Slitherlink, Mid-loop, Castle Wall, Corral, Myopia, Inside/Outside, Simple Loop, and hybrids; pure logic, no DOM).
//
// Shared rules: draw one single closed loop along the orthogonal grid lines (no crossings, no branches).
// Modular constraint layers compose freely on the same board:
//   * Masyu circles (W/B/G on intersections)
//   * Variant modules in js/variants/ (Slitherlink, Mid-loop, Castle Wall, Corral, Inside/Outside, Myopia)
//   * Full board (Hamiltonian cycle visiting every active intersection) + givens (H1/H0/V1/V0) + voids (X)
//
// Coordinates: vertex (r, c) has index r*cols + c. Directions: 0=U 1=R 2=D 3=L.
// Edges: edge 2*i is vertex i's right edge (i <-> i+1), 2*i+1 is vertex i's bottom edge (i <-> i+cols).
// Edge states: 0 unknown, 1 on (loop segment), 2 off (no segment).
// Cell states: 0 unknown, 1 off (not on the loop), 2 loop (on the loop; all circles start as LOOP).
import {
  compileSlither, propagateSlitherFace, propagateSlitherParity,
  firstUnsatisfiedSlitherOnClose,
} from './variants/slitherlink.js';
import {
  compileMidloop, propagateMidloopDot, propagateMidloopParity, firstUnsatisfiedMidloopOnClose,
} from './variants/midloop.js';
import {
  compileCastle, propagateCastleClue, propagateCastleParity, propagateCastleMedium,
  firstUnsatisfiedCastleOnClose,
} from './variants/castlewall.js';
import {
  compileCorral, propagateCorralClue, propagateCorralParity,
  firstUnsatisfiedCorralOnClose,
} from './variants/corral.js';
import {
  compileInout, propagateInoutParity, firstUnsatisfiedInoutOnClose,
} from './variants/inout.js';
import {
  compileMyopia, propagateMyopiaClue, firstUnsatisfiedMyopiaOnClose, myopiaRangePacked,
} from './variants/myopia.js';
import {
  compileGeradeweg, propagateGeradeClue, firstUnsatisfiedGeradeOnClose,
} from './variants/geradeweg.js';
import {
  compileShingoki, propagateShingokiClue, firstUnsatisfiedShingokiOnClose,
} from './variants/shingoki.js';
import {
  compileRegions, encodeRegions, decodeRegions, symmetryRegions,
} from './variants/_regions.js';
import {
  compileBalance, propagateBalanceClue, firstUnsatisfiedBalanceOnClose,
} from './variants/balance.js';
import {
  compileRegionVisits, propagateRegionVisitClue, firstUnsatisfiedRegionVisitOnClose,
} from './variants/regionvisits.js';
import {
  compileDetour, propagateDetourClue, firstUnsatisfiedDetourOnClose,
} from './variants/detour.js';
import {
  compileBlockSlither, isBlockSlitherInternalEdge, propagateBlockSlither, firstUnsatisfiedBlockSlitherOnClose,
} from './variants/blockslither.js';
import {
  compileDotchi, propagateDotchiRegion, firstUnsatisfiedDotchiOnClose,
} from './variants/dotchi.js';
import {
  compileWaterwalk, propagateWaterwalk, firstUnsatisfiedWaterwalkOnClose,
} from './variants/waterwalk.js';
import {
  compileVslither, propagateVslither, firstUnsatisfiedVslitherOnClose,
} from './variants/vslither.js';
import {
  compileMukkonn, propagateMukkonnClue, firstUnsatisfiedMukkonnOnClose,
} from './variants/mukkonn.js';
import {
  compileMaxiloop, propagateMaxiloopClue, firstUnsatisfiedMaxiloopOnClose,
} from './variants/maxiloop.js';
import {
  compileSwitchback, propagateSwitchbackClue, firstUnsatisfiedSwitchbackOnClose,
} from './variants/switchback.js';
import {
  compileInnieOutie, propagateInnieOutieClue, propagateInnieOutieParity, firstUnsatisfiedInnieOutieOnClose,
} from './variants/innieoutie.js';
import {
  compileTurncoat, propagateTurncoatClue, propagateTurncoatGlobal, firstUnsatisfiedTurncoatOnClose,
} from './variants/turncoat.js';
import {
  compileCorridorElbow, propagateCorridorElbowFace, propagateCorridorElbowParity, firstUnsatisfiedCorridorElbowOnClose,
} from './variants/corridorelbow.js';
import { VARIANTS_CANONICAL } from './variants/index.js';

import {
  DR, DC, NONE, WHITE, BLACK, GRAY, UNKNOWN, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF,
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
  return { cell, e, clue, hasGray, shColor, hasGrayShingoki, face: null, cycle: false };
}

export function cloneState(st) {
  return {
    cell: st.cell.slice(),
    e: st.e.slice(),
    clue: st.hasGray && st.clue ? st.clue.slice() : st.clue,
    hasGray: Boolean(st.hasGray),
    shColor: st.hasGrayShingoki && st.shColor ? st.shColor.slice() : null,
    hasGrayShingoki: Boolean(st.hasGrayShingoki),
    face: st.face ? st.face.slice() : null,
    cycle: st.cycle,
  };
}

/** Endpoints of an edge index, or [-1, -1] if off-board. */
export function edgeCells(P, x) {
  return [P.edgeA[x], P.edgeB[x]];
}

// Reusable scratch buffers for propagate() (never called recursively)
let scratchVis = new Uint8Array(0);
let scratchLoopCells = new Int16Array(0);
let scratchCellQ = new Int16Array(0);
let scratchInCellQ = new Uint8Array(0);
let scratchClueQ = new Int16Array(0);
let scratchInClueQ = new Uint8Array(0);
let scratchFaceQ = new Int16Array(0);
let scratchInFaceQ = new Uint8Array(0);
let scratchMidQ = new Int16Array(0);
let scratchInMidQ = new Uint8Array(0);
let scratchMidCap = 0;
let scratchCwQ = new Int16Array(0);
let scratchInCwQ = new Uint8Array(0);
let scratchCwDirty = new Uint8Array(0);
let scratchCwDirtyList = new Int16Array(0);
let scratchCwRunDirty = new Uint8Array(0);
let scratchCwRunList = new Int16Array(0);
let scratchCwCap = 0;
let scratchKrQ = new Int16Array(0);
let scratchInKrQ = new Uint8Array(0);
let scratchKrCap = 0;
let scratchMyoQ = new Int16Array(0);
let scratchInMyoQ = new Uint8Array(0);
let scratchMyoCap = 0;
let scratchGwQ = new Int16Array(0);
let scratchInGwQ = new Uint8Array(0);
let scratchGwCap = 0;
let scratchShQ = new Int16Array(0);
let scratchInShQ = new Uint8Array(0);
let scratchShCap = 0;
let scratchBlQ = new Int16Array(0);
let scratchInBlQ = new Uint8Array(0);
let scratchBlCap = 0;
let scratchRvQ = new Int16Array(0);
let scratchInRvQ = new Uint8Array(0);
let scratchRvCap = 0;
let scratchDtQ = new Int16Array(0);
let scratchInDtQ = new Uint8Array(0);
let scratchDtCap = 0;
let scratchBsQ = new Int16Array(0);
let scratchInBsQ = new Uint8Array(0);
let scratchBsCap = 0;
let scratchDlQ = new Int16Array(0);
let scratchInDlQ = new Uint8Array(0);
let scratchDlCap = 0;
let scratchVsQ = new Int16Array(0);
let scratchInVsQ = new Uint8Array(0);
let scratchVsCap = 0;
let scratchMkQ = new Int16Array(0);
let scratchInMkQ = new Uint8Array(0);
let scratchMkCap = 0;
let scratchMxQ = new Int16Array(0);
let scratchInMxQ = new Uint8Array(0);
let scratchMxCap = 0;
let scratchSbQ = new Int16Array(0);
let scratchInSbQ = new Uint8Array(0);
let scratchSbCap = 0;
let scratchIioQ = new Int16Array(0);
let scratchInIioQ = new Uint8Array(0);
let scratchIioCap = 0;
let scratchTcQ = new Int16Array(0);
let scratchInTcQ = new Uint8Array(0);
let scratchTcCap = 0;
let scratchCeQ = new Int16Array(0);
let scratchInCeQ = new Uint8Array(0);
let scratchCeCap = 0;
let scratchQCap = 0;

/** Number of edge assignments or cell=OFF deductions made by the most recent propagate() call. */
export let lastPropChanges = 0;

function ensureMidScratch(M) {
  if (scratchInMidQ.length < M) scratchInMidQ = new Uint8Array(M);
  if (scratchMidCap <= M) {
    let cap = 64;
    while (cap <= M) cap <<= 1;
    scratchMidCap = cap;
    scratchMidQ = new Int16Array(cap);
  }
}

function ensureCwScratch(K) {
  if (scratchInCwQ.length < K) {
    scratchInCwQ = new Uint8Array(K);
    scratchCwDirty = new Uint8Array(K);
    scratchCwDirtyList = new Int16Array(K);
    scratchCwRunDirty = new Uint8Array(K);
    scratchCwRunList = new Int16Array(K);
  }
  if (scratchCwCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchCwCap = cap;
    scratchCwQ = new Int16Array(cap);
  }
}

function ensureKrScratch(K) {
  if (scratchInKrQ.length < K) scratchInKrQ = new Uint8Array(K);
  if (scratchKrCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchKrCap = cap;
    scratchKrQ = new Int16Array(cap);
  }
}

function ensureMyoScratch(K) {
  if (scratchInMyoQ.length < K) scratchInMyoQ = new Uint8Array(K);
  if (scratchMyoCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchMyoCap = cap;
    scratchMyoQ = new Int16Array(cap);
  }
}

function ensureGwScratch(K) {
  if (scratchInGwQ.length < K) scratchInGwQ = new Uint8Array(K);
  if (scratchGwCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchGwCap = cap;
    scratchGwQ = new Int16Array(cap);
  }
}

function ensureShScratch(K) {
  if (scratchInShQ.length < K) scratchInShQ = new Uint8Array(K);
  if (scratchShCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchShCap = cap;
    scratchShQ = new Int16Array(cap);
  }
}

function ensureBlScratch(K) {
  if (scratchInBlQ.length < K) scratchInBlQ = new Uint8Array(K);
  if (scratchBlCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchBlCap = cap;
    scratchBlQ = new Int16Array(cap);
  }
}

function ensureRvScratch(K) {
  if (scratchInRvQ.length < K) scratchInRvQ = new Uint8Array(K);
  if (scratchRvCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchRvCap = cap;
    scratchRvQ = new Int16Array(cap);
  }
}

function ensureDtScratch(K) {
  if (scratchInDtQ.length < K) scratchInDtQ = new Uint8Array(K);
  if (scratchDtCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchDtCap = cap;
    scratchDtQ = new Int16Array(cap);
  }
}

function ensureBsScratch(K) {
  if (scratchInBsQ.length < K) scratchInBsQ = new Uint8Array(K);
  if (scratchBsCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchBsCap = cap;
    scratchBsQ = new Int16Array(cap);
  }
}

function ensureDlScratch(K) {
  if (scratchInDlQ.length < K) scratchInDlQ = new Uint8Array(K);
  if (scratchDlCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchDlCap = cap;
    scratchDlQ = new Int16Array(cap);
  }
}

function ensureVsScratch(K) {
  if (scratchInVsQ.length < K) scratchInVsQ = new Uint8Array(K);
  if (scratchVsCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchVsCap = cap;
    scratchVsQ = new Int16Array(cap);
  }
}

function ensureMkScratch(K) {
  if (scratchInMkQ.length < K) scratchInMkQ = new Uint8Array(K);
  if (scratchMkCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchMkCap = cap;
    scratchMkQ = new Int16Array(cap);
  }
}

function ensureMxScratch(K) {
  if (scratchInMxQ.length < K) scratchInMxQ = new Uint8Array(K);
  if (scratchMxCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchMxCap = cap;
    scratchMxQ = new Int16Array(cap);
  }
}

function ensureSbScratch(K) {
  if (scratchInSbQ.length < K) scratchInSbQ = new Uint8Array(K);
  if (scratchSbCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchSbCap = cap;
    scratchSbQ = new Int16Array(cap);
  }
}

function ensureIioScratch(K) {
  if (scratchInIioQ.length < K) scratchInIioQ = new Uint8Array(K);
  if (scratchIioCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchIioCap = cap;
    scratchIioQ = new Int16Array(cap);
  }
}

function ensureTcScratch(K) {
  if (scratchInTcQ.length < K) scratchInTcQ = new Uint8Array(K);
  if (scratchTcCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchTcCap = cap;
    scratchTcQ = new Int16Array(cap);
  }
}

function ensureCeScratch(K) {
  if (scratchInCeQ.length < K) scratchInCeQ = new Uint8Array(K);
  if (scratchCeCap <= K) {
    let cap = 32;
    while (cap <= K) cap <<= 1;
    scratchCeCap = cap;
    scratchCeQ = new Int16Array(cap);
  }
}

function ensurePropScratch(N) {
  if (scratchVis.length < N) {
    scratchVis = new Uint8Array(N);
    scratchLoopCells = new Int16Array(N);
    scratchInCellQ = new Uint8Array(N);
    scratchInClueQ = new Uint8Array(N);
    scratchInFaceQ = new Uint8Array(N);
  }
  if (scratchQCap <= N) {
    let cap = 64;
    while (cap <= N) cap <<= 1;
    scratchQCap = cap;
    scratchCellQ = new Int16Array(cap);
    scratchClueQ = new Int16Array(cap);
    scratchFaceQ = new Int16Array(cap);
  }
}

/** Lazily build compact CSR table of clues within distance 1 of each edge's endpoints. */
function getEdgeClues(P) {
  if (P._ecData) return P;
  const { numEdges, edgeA, edgeB, nb, clue } = P;
  const off = new Int32Array(numEdges + 1);
  const tmp = [];
  const seen = new Int16Array(10);
  for (let x = 0; x < numEdges; x++) {
    off[x] = tmp.length;
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    let nSeen = 0;
    const add = (j) => {
      if (j < 0 || clue[j] === NONE) return;
      for (let k = 0; k < nSeen; k++) if (seen[k] === j) return;
      seen[nSeen++] = j;
      tmp.push(j);
    };
    add(a); add(b);
    const a4 = a * 4, b4 = b * 4;
    add(nb[a4]); add(nb[a4 + 1]); add(nb[a4 + 2]); add(nb[a4 + 3]);
    add(nb[b4]); add(nb[b4 + 1]); add(nb[b4 + 2]); add(nb[b4 + 3]);
  }
  off[numEdges] = tmp.length;
  P._ecOff = off;
  P._ecData = Int16Array.from(tmp);
  return P;
}

/**
 * Sound constraint propagation for the exact solver. Returns false on a contradiction.
 * Does not model a human; human-style rules live in js/rating.js.
 * Optional `seedEdge` / `seedCell` restricts the initial worklist to the local neighborhood
 * of a single newly assigned edge/cell (used by `solve()` after a prior fixed point).
 */
export function propagate(P, st, seedEdge = -1, seedCell = -1, useSlitherParity = false, solveMode = false) {
  const { N, cols, nb, ed, ed2, edgeA, edgeB, whites, blacks, grays } = P;
  if (P.fullBoard && P.activeLight !== P.activeDark) return false;
  const cell = st.cell, e = st.e;
  const clue = st.clue || P.clue;

  ensurePropScratch(N);
  const vis = scratchVis;
  const loopCells = scratchLoopCells;
  const qCell = scratchCellQ, inCellQ = scratchInCellQ;
  const qClue = scratchClueQ, inClueQ = scratchInClueQ;
  const qFace = scratchFaceQ, inFaceQ = scratchInFaceQ;
  const qMask = scratchQCap - 1;
  let cHead = 0, cTail = 0;
  let kHead = 0, kTail = 0;
  let fHead = 0, fTail = 0;
  let ok = true;
  let needLoopCheck = false;
  let changes = 0;

  // Hot-path optimization: propagate() wires variant CSR wakeups and typed-array worklists directly
  // rather than looping over VARIANTS_CANONICAL so exact solving stays zero-allocation in inner loops.
  if (!P._ecData) getEdgeClues(P);
  const ecOff = P._ecOff, ecData = P._ecData;
  const hasSlither = Boolean(P.hasSlither);
  const slitherNum = P.slitherNum;
  const efOff = P._efOff, efData = P._efData;
  const hasMidloop = Boolean(P.hasMidloop);
  if (hasMidloop) ensureMidScratch(P.midloop.length);
  const qMid = scratchMidQ, inMidQ = scratchInMidQ;
  const midMask = scratchMidCap - 1;
  const midByRow = P.midloopByRow, midByCol = P.midloopByCol;
  let mHead = 0, mTail = 0;

  const hasCastle = Boolean(P.hasCastle);
  if (hasCastle && P.castleImpossible) return false;
  const hasCorral = Boolean(P.hasCorral);
  if (hasCorral && P.corralImpossible) return false;
  const hasInout = Boolean(P.hasInout);
  if (hasInout && P.inoutImpossible) return false;
  const hasMyopia = Boolean(P.hasMyopia);
  if (hasMyopia && P.myopiaImpossible) return false;
  const emyOff = P._emyOff, emyData = P._emyData;
  const myoLen = hasMyopia ? P.myopia.length : 0;
  if (hasMyopia) ensureMyoScratch(myoLen);
  const qMyo = scratchMyoQ, inMyoQ = scratchInMyoQ;
  const myoMask = scratchMyoCap - 1;
  let myoHead = 0, myoTail = 0;
  const pushMyo = (k) => {
    if (!inMyoQ[k]) {
      inMyoQ[k] = 1;
      qMyo[myoTail] = k;
      myoTail = (myoTail + 1) & myoMask;
    }
  };
  const hasGeradeweg = Boolean(P.hasGeradeweg);
  if (hasGeradeweg && P.geradeImpossible) return false;
  const egwOff = P._egwOff, egwData = P._egwData;
  const gwLen = hasGeradeweg ? P.geradeweg.length : 0;
  if (hasGeradeweg) ensureGwScratch(gwLen);
  const qGw = scratchGwQ, inGwQ = scratchInGwQ;
  const gwMask = scratchGwCap - 1;
  let gwHead = 0, gwTail = 0;
  const pushGw = (k) => {
    if (!inGwQ[k]) {
      inGwQ[k] = 1;
      qGw[gwTail] = k;
      gwTail = (gwTail + 1) & gwMask;
    }
  };
  const hasShingoki = Boolean(P.hasShingoki);
  if (hasShingoki && P.shingokiImpossible) return false;
  const eshOff = P._eshOff, eshData = P._eshData;
  const shLen = hasShingoki ? P.shingoki.length : 0;
  if (hasShingoki) ensureShScratch(shLen);
  const qSh = scratchShQ, inShQ = scratchInShQ;
  const shMask = scratchShCap - 1;
  let shHead = 0, shTail = 0;
  const pushSh = (k) => {
    if (!inShQ[k]) {
      inShQ[k] = 1;
      qSh[shTail] = k;
      shTail = (shTail + 1) & shMask;
    }
  };
  const hasBalance = Boolean(P.hasBalance);
  if (hasBalance && P.balanceImpossible) return false;
  const eblOff = P._eblOff, eblData = P._eblData;
  const blLen = hasBalance ? P.balance.length : 0;
  if (hasBalance) ensureBlScratch(blLen);
  const qBl = scratchBlQ, inBlQ = scratchInBlQ;
  const blMask = scratchBlCap - 1;
  let blHead = 0, blTail = 0;
  const pushBl = (k) => {
    if (!inBlQ[k]) {
      inBlQ[k] = 1;
      qBl[blTail] = k;
      blTail = (blTail + 1) & blMask;
    }
  };
  const hasRegionVisits = Boolean(P.hasRegionVisits);
  if (hasRegionVisits && P.regionVisitsImpossible) return false;
  const erOff = P._erOff, erData = P._erData, rvByReg = P.regionVisitIdxByReg;
  const rvLen = hasRegionVisits ? P.regionVisits.length : 0;
  if (hasRegionVisits) ensureRvScratch(rvLen);
  const qRv = scratchRvQ, inRvQ = scratchInRvQ;
  const rvMask = scratchRvCap - 1;
  let rvHead = 0, rvTail = 0;
  const pushRv = (k) => {
    if (!inRvQ[k]) {
      inRvQ[k] = 1;
      qRv[rvTail] = k;
      rvTail = (rvTail + 1) & rvMask;
    }
  };
  const hasDetour = Boolean(P.hasDetour);
  if (hasDetour && P.detourImpossible) return false;
  const dtByReg = P.detourIdxByReg;
  const dtLen = hasDetour ? P.detour.length : 0;
  if (hasDetour) ensureDtScratch(dtLen);
  const qDt = scratchDtQ, inDtQ = scratchInDtQ;
  const dtMask = scratchDtCap - 1;
  let dtHead = 0, dtTail = 0;
  const pushDt = (k) => {
    if (!inDtQ[k]) {
      inDtQ[k] = 1;
      qDt[dtTail] = k;
      dtTail = (dtTail + 1) & dtMask;
    }
  };
  const hasBlockSlither = Boolean(P.hasBlockSlither);
  if (hasBlockSlither && P.bsImpossible) return false;
  const ebsOff = P._ebsOff, ebsData = P._ebsData;
  const bsLen = hasBlockSlither ? P.bsBlocks.length : 0;
  if (hasBlockSlither) ensureBsScratch(bsLen);
  const qBs = scratchBsQ, inBsQ = scratchInBsQ;
  const bsMask = scratchBsCap - 1;
  let bsHead = 0, bsTail = 0;
  const pushBs = (k) => {
    if (!inBsQ[k]) {
      inBsQ[k] = 1;
      qBs[bsTail] = k;
      bsTail = (bsTail + 1) & bsMask;
    }
  };
  const hasDotchi = Boolean(P.hasDotchi);
  if (hasDotchi && P.dotchiImpossible) return false;
  const hasWaterwalk = Boolean(P.hasWaterwalk);
  if (hasWaterwalk && P.wwImpossible) return false;
  const hasVslither = Boolean(P.hasVslither);
  if (hasVslither && P.vsImpossible) return false;
  const evsOff = P._evsOff, evsData = P._evsData;
  const vsVOff = P.vsVertexOff, vsVData = P.vsVertexData;
  const vsLen = hasVslither ? P.vslither.length : 0;
  if (hasVslither) ensureVsScratch(vsLen);
  const qVs = scratchVsQ, inVsQ = scratchInVsQ;
  const vsMask = scratchVsCap - 1;
  let vsHead = 0, vsTail = 0;
  const pushVs = (k) => {
    if (!inVsQ[k]) {
      inVsQ[k] = 1;
      qVs[vsTail] = k;
      vsTail = (vsTail + 1) & vsMask;
    }
  };
  const pushVertexVs = (v) => {
    for (let j = vsVOff[v], end = vsVOff[v + 1]; j < end; j++) pushVs(vsVData[j]);
  };
  const hasMukkonn = Boolean(P.hasMukkonn);
  if (hasMukkonn && P.mukkonnImpossible) return false;
  const emkOff = P._emkOff, emkData = P._emkData;
  const mkLen = hasMukkonn ? P.mukkonn.length : 0;
  if (hasMukkonn) ensureMkScratch(mkLen);
  const qMk = scratchMkQ, inMkQ = scratchInMkQ;
  const mkMask = scratchMkCap - 1;
  let mkHead = 0, mkTail = 0;
  const pushMk = (k) => {
    if (!inMkQ[k]) {
      inMkQ[k] = 1;
      qMk[mkTail] = k;
      mkTail = (mkTail + 1) & mkMask;
    }
  };
  const hasMaxiloop = Boolean(P.hasMaxiloop);
  if (hasMaxiloop && P.maxiloopImpossible) return false;
  const mxByReg = P.maxiloopIdxByReg;
  const mxLen = hasMaxiloop ? P.maxiloop.length : 0;
  if (hasMaxiloop) ensureMxScratch(mxLen);
  const qMx = scratchMxQ, inMxQ = scratchInMxQ;
  const mxMask = scratchMxCap - 1;
  let mxHead = 0, mxTail = 0;
  const pushMx = (k) => {
    if (!inMxQ[k]) {
      inMxQ[k] = 1;
      qMx[mxTail] = k;
      mxTail = (mxTail + 1) & mxMask;
    }
  };
  const hasSwitchback = Boolean(P.hasSwitchback);
  if (hasSwitchback && P.switchbackImpossible) return false;
  const esbOff = P._esbOff, esbData = P._esbData;
  const sbLen = hasSwitchback ? P.switchback.length : 0;
  if (hasSwitchback) ensureSbScratch(sbLen);
  const qSb = scratchSbQ, inSbQ = scratchInSbQ;
  const sbMask = scratchSbCap - 1;
  let sbHead = 0, sbTail = 0;
  const pushSb = (k) => {
    if (!inSbQ[k]) {
      inSbQ[k] = 1;
      qSb[sbTail] = k;
      sbTail = (sbTail + 1) & sbMask;
    }
  };
  const hasInnieOutie = Boolean(P.hasInnieOutie);
  if (hasInnieOutie && P.innieoutieImpossible) return false;
  const iioAtCell = P.innieoutieAtCell;
  const iioLen = hasInnieOutie ? P.innieoutie.length : 0;
  if (hasInnieOutie) ensureIioScratch(iioLen);
  const qIio = scratchIioQ, inIioQ = scratchInIioQ;
  const iioMask = scratchIioCap - 1;
  let iioHead = 0, iioTail = 0;
  const pushIio = (k) => {
    if (!inIioQ[k]) {
      inIioQ[k] = 1;
      qIio[iioTail] = k;
      iioTail = (iioTail + 1) & iioMask;
    }
  };
  const hasTurncoat = Boolean(P.hasTurncoat);
  if (hasTurncoat && P.turncoatImpossible) return false;
  const etcOff = P._etcOff, etcData = P._etcData;
  const tcLen = hasTurncoat ? P.turncoat.length : 0;
  if (hasTurncoat) ensureTcScratch(tcLen);
  const qTc = scratchTcQ, inTcQ = scratchInTcQ;
  const tcMask = scratchTcCap - 1;
  let tcHead = 0, tcTail = 0;
  const pushTc = (k) => {
    if (!inTcQ[k]) {
      inTcQ[k] = 1;
      qTc[tcTail] = k;
      tcTail = (tcTail + 1) & tcMask;
    }
  };
  const hasCorridorElbow = Boolean(P.hasCorridorElbow);
  if (hasCorridorElbow && P.ceImpossible) return false;
  const ceOff = P._ceOff, ceData = P._ceData;
  const ceVOff = P._ceVOff, ceVData = P._ceVData;
  const ceLen = hasCorridorElbow ? P.corridorelbow.length : 0;
  if (hasCorridorElbow) ensureCeScratch(ceLen);
  const qCe = scratchCeQ, inCeQ = scratchInCeQ;
  const ceMask = scratchCeCap - 1;
  let ceHead = 0, ceTail = 0;
  const pushCe = (k) => {
    if (!inCeQ[k]) {
      inCeQ[k] = 1;
      qCe[ceTail] = k;
      ceTail = (ceTail + 1) & ceMask;
    }
  };
  const pushVertexCe = (v) => {
    for (let j = ceVOff[v], end = ceVOff[v + 1]; j < end; j++) pushCe(ceVData[j]);
  };
  const dlByReg = P.dotchiRegIdxByReg;
  const dlLen = hasDotchi ? P.dotchiRegions.length : 0;
  if (hasDotchi) ensureDlScratch(dlLen);
  const qDl = scratchDlQ, inDlQ = scratchInDlQ;
  const dlMask = scratchDlCap - 1;
  let dlHead = 0, dlTail = 0;
  const pushDl = (k) => {
    if (!inDlQ[k]) {
      inDlQ[k] = 1;
      qDl[dlTail] = k;
      dlTail = (dlTail + 1) & dlMask;
    }
  };
  const ekOff = P._ekOff, ekData = P._ekData;
  const krLen = hasCorral ? P.corral.length : 0;
  if (hasCorral) ensureKrScratch(krLen);
  const qKr = scratchKrQ, inKrQ = scratchInKrQ;
  const krMask = scratchKrCap - 1;
  let krHead = 0, krTail = 0;
  const pushKr = (k) => {
    if (!inKrQ[k]) {
      inKrQ[k] = 1;
      qKr[krTail] = k;
      krTail = (krTail + 1) & krMask;
    }
  };
  const ecwOff = P._ecwOff, ecwData = P._ecwData;
  const cwByRow = P.castleByRow, cwByCol = P.castleByCol;
  const cwLen = hasCastle ? P.castle.length : 0;
  if (hasCastle) ensureCwScratch(cwLen);
  const qCw = scratchCwQ, inCwQ = scratchInCwQ;
  const cwDirty = scratchCwDirty, cwDirtyList = scratchCwDirtyList;
  let cwDirtyLen = 0;
  const cwMask = scratchCwCap - 1;
  let cwHead = 0, cwTail = 0;
  const pushCw = (k) => {
    if (!inCwQ[k]) {
      inCwQ[k] = 1;
      qCw[cwTail] = k;
      cwTail = (cwTail + 1) & cwMask;
    }
  };
  const markCwDirty = (k) => {
    if (!cwDirty[k]) {
      cwDirty[k] = 1;
      cwDirtyList[cwDirtyLen++] = k;
    }
  };
  const markCellCw = (u) => {
    const r = (u / cols) | 0, col = u - r * cols;
    const rl = cwByRow[r];
    for (let j = 0; j < rl.length; j++) markCwDirty(rl[j]);
    const cl = cwByCol[col];
    for (let j = 0; j < cl.length; j++) markCwDirty(cl[j]);
  };

  const pushCell = (i) => {
    if (!inCellQ[i]) {
      inCellQ[i] = 1;
      qCell[cTail] = i;
      cTail = (cTail + 1) & qMask;
    }
  };
  const pushClue = (i) => {
    if (!inClueQ[i]) {
      inClueQ[i] = 1;
      qClue[kTail] = i;
      kTail = (kTail + 1) & qMask;
    }
  };
  const pushFace = (f) => {
    if (f >= 0 && slitherNum[f] >= 0 && !inFaceQ[f]) {
      inFaceQ[f] = 1;
      qFace[fTail] = f;
      fTail = (fTail + 1) & qMask;
    }
  };
  const pushMid = (k) => {
    if (!inMidQ[k]) {
      inMidQ[k] = 1;
      qMid[mTail] = k;
      mTail = (mTail + 1) & midMask;
    }
  };
  const pCols = P.cols;
  const pushVertexMid = (v) => {
    const r = (v / pCols) | 0, c = v - r * pCols;
    const rl = midByRow[r];
    for (let j = 0; j < rl.length; j++) pushMid(rl[j]);
    const cl = midByCol[c];
    for (let j = 0; j < cl.length; j++) pushMid(cl[j]);
  };
  const pushEdgeMid = (x, a) => {
    const r = (a / pCols) | 0, c = a - r * pCols;
    const rl = midByRow[r];
    for (let j = 0; j < rl.length; j++) pushMid(rl[j]);
    const cl = midByCol[c];
    for (let j = 0; j < cl.length; j++) pushMid(cl[j]);
    if ((x & 1) === 0) {
      const cl2 = midByCol[c + 1];
      for (let j = 0; j < cl2.length; j++) pushMid(cl2[j]);
    } else {
      const rl2 = midByRow[r + 1];
      for (let j = 0; j < rl2.length; j++) pushMid(rl2[j]);
    }
  };
  const wakeEdge = (x) => {
    const a = edgeA[x];
    if (a < 0) return;
    const b = edgeB[x];
    pushCell(a);
    pushCell(b);
    const end = ecOff[x + 1];
    for (let k = ecOff[x]; k < end; k++) pushClue(ecData[k]);
    if (hasSlither) {
      const fEnd = efOff[x + 1];
      for (let k = efOff[x]; k < fEnd; k++) pushFace(efData[k]);
    }
    if (hasMidloop) pushEdgeMid(x, a);
    if (hasCastle) {
      const cEnd = ecwOff[x + 1];
      for (let k = ecwOff[x]; k < cEnd; k++) pushCw(ecwData[k]);
      markCellCw(a);
      markCellCw(b);
    }
    if (hasCorral) {
      const kEnd = ekOff[x + 1];
      for (let k = ekOff[x]; k < kEnd; k++) pushKr(ekData[k]);
    }
    if (hasMyopia) {
      const myEnd = emyOff[x + 1];
      for (let k = emyOff[x]; k < myEnd; k++) pushMyo(emyData[k]);
    }
    if (hasGeradeweg) {
      const gwEnd = egwOff[x + 1];
      for (let k = egwOff[x]; k < gwEnd; k++) pushGw(egwData[k]);
    }
    if (hasShingoki) {
      const shEnd = eshOff[x + 1];
      for (let k = eshOff[x]; k < shEnd; k++) pushSh(eshData[k]);
    }
    if (hasBalance) {
      const blEnd = eblOff[x + 1];
      for (let k = eblOff[x]; k < blEnd; k++) pushBl(eblData[k]);
    }
    if (hasRegionVisits) {
      const erEnd = erOff[x + 1];
      for (let k = erOff[x]; k < erEnd; k++) {
        const rvi = rvByReg[erData[k]];
        if (rvi >= 0) pushRv(rvi);
      }
    }
    if (hasDetour) {
      const erEnd = erOff[x + 1];
      for (let k = erOff[x]; k < erEnd; k++) {
        const dti = dtByReg[erData[k]];
        if (dti >= 0) pushDt(dti);
      }
    }
    if (hasBlockSlither) {
      const ebsEnd = ebsOff[x + 1];
      for (let k = ebsOff[x]; k < ebsEnd; k++) pushBs(ebsData[k]);
    }
    if (hasDotchi) {
      const erEnd = erOff[x + 1];
      for (let k = erOff[x]; k < erEnd; k++) {
        const dli = dlByReg[erData[k]];
        if (dli >= 0) pushDl(dli);
      }
    }
    if (hasVslither) {
      const evsEnd = evsOff[x + 1];
      for (let k = evsOff[x]; k < evsEnd; k++) pushVs(evsData[k]);
    }
    if (hasMukkonn) {
      const emkEnd = emkOff[x + 1];
      for (let k = emkOff[x]; k < emkEnd; k++) pushMk(emkData[k]);
    }
    if (hasMaxiloop) {
      const erEnd = erOff[x + 1];
      for (let k = erOff[x]; k < erEnd; k++) {
        const mxi = mxByReg[erData[k]];
        if (mxi >= 0) pushMx(mxi);
      }
    }
    if (hasSwitchback) {
      const sbEnd = esbOff[x + 1];
      for (let k = esbOff[x]; k < sbEnd; k++) pushSb(esbData[k]);
    }
    if (hasInnieOutie) {
      const ia = iioAtCell[a]; if (ia >= 0) pushIio(ia);
      const ib = iioAtCell[b]; if (ib >= 0) pushIio(ib);
    }
    if (hasTurncoat) {
      const tcEnd = etcOff[x + 1];
      for (let k = etcOff[x]; k < tcEnd; k++) pushTc(etcData[k]);
    }
    if (hasCorridorElbow) {
      const ceEnd = ceOff[x + 1];
      for (let k = ceOff[x]; k < ceEnd; k++) pushCe(ceData[k]);
    }
  };

  const setCell = (i, v) => {
    const cur = cell[i];
    if (cur === v) return;
    if (cur !== UNKNOWN) { ok = false; return; }
    cell[i] = v;
    if (v === LOOP) needLoopCheck = true;
    else {
      changes++;
      if (hasMidloop) pushVertexMid(i);
    }
    if (hasVslither) pushVertexVs(i);
    if (hasCorridorElbow) pushVertexCe(i);
    pushCell(i);
  };
  const setEdge = (x, v) => {
    if (x < 0) { if (v === E_ON) ok = false; return; }
    const cur = e[x];
    if (cur === v) return;
    if (cur !== E_UNKNOWN) { ok = false; return; }
    e[x] = v;
    changes++;
    if (v === E_ON) needLoopCheck = true;
    wakeEdge(x);
  };
  const setEdgeOk = (x, v) => { setEdge(x, v); return ok; };
  const setCellOk = (i, v) => { setCell(i, v); return ok; };
  const setGray = (i, v) => {
    const cur = clue[i];
    if (cur === v) return;
    if (cur !== GRAY) { ok = false; return; }
    clue[i] = v;
    changes++;
    pushClue(i);
    const i4 = i * 4;
    for (let d = 0; d < 4; d++) {
      const j = nb[i4 + d];
      if (j >= 0 && clue[j] !== NONE) pushClue(j);
    }
  };

  if (seedEdge >= 0) {
    if (e[seedEdge] === E_ON) needLoopCheck = true;
    wakeEdge(seedEdge);
  } else if (seedCell >= 0) {
    if (cell[seedCell] === LOOP) needLoopCheck = true;
    pushCell(seedCell);
    if (hasMidloop) pushVertexMid(seedCell);
    if (hasVslither) pushVertexVs(seedCell);
    if (hasCorridorElbow) pushVertexCe(seedCell);
  } else {
    needLoopCheck = true;
    for (let i = 0; i < N; i++) pushCell(i);
    for (let wi = 0; wi < whites.length; wi++) pushClue(whites[wi]);
    for (let bi = 0; bi < blacks.length; bi++) pushClue(blacks[bi]);
    if (grays) for (let gi = 0; gi < grays.length; gi++) pushClue(grays[gi]);
    if (hasSlither) for (let si = 0; si < P.slither.length; si++) pushFace(P.slither[si].f);
    if (hasMidloop) for (let mi = 0; mi < P.midloop.length; mi++) pushMid(mi);
    if (hasCastle) for (let ci = 0; ci < cwLen; ci++) if (P.castle[ci].dir) { pushCw(ci); markCwDirty(ci); }
    if (hasCorral) for (let ki = 0; ki < krLen; ki++) pushKr(ki);
    if (hasMyopia) for (let mi = 0; mi < myoLen; mi++) pushMyo(mi);
    if (hasGeradeweg) for (let gi = 0; gi < gwLen; gi++) pushGw(gi);
    if (hasShingoki) for (let si = 0; si < shLen; si++) pushSh(si);
    if (hasBalance) for (let bi = 0; bi < blLen; bi++) pushBl(bi);
    if (hasRegionVisits) for (let ri = 0; ri < rvLen; ri++) pushRv(ri);
    if (hasDetour) for (let di = 0; di < dtLen; di++) pushDt(di);
    if (hasBlockSlither) for (let bi = 0; bi < bsLen; bi++) pushBs(bi);
    if (hasDotchi) for (let di = 0; di < dlLen; di++) pushDl(di);
    if (hasVslither) for (let ki = 0; ki < vsLen; ki++) pushVs(ki);
    if (hasMukkonn) for (let ki = 0; ki < mkLen; ki++) pushMk(ki);
    if (hasMaxiloop) for (let ki = 0; ki < mxLen; ki++) pushMx(ki);
    if (hasSwitchback) for (let ki = 0; ki < sbLen; ki++) pushSb(ki);
    if (hasInnieOutie) for (let ki = 0; ki < iioLen; ki++) pushIio(ki);
    if (hasTurncoat) for (let ki = 0; ki < tcLen; ki++) pushTc(ki);
    if (hasCorridorElbow) for (let ki = 0; ki < ceLen; ki++) pushCe(ki);
  }

  let lastSlChanges = -1, lastMlChanges = -1, lastKrChanges = -1, lastIoChanges = -1, lastIioChanges = -1, lastCwParityChanges = -1, lastWwChanges = -1, lastTcChanges = -1, lastCeChanges = -1;
  while (ok) {
    // Inner local fixed-point worklist (Steps 1-4): only revisits cells/clues/faces/midloop/castle/corral/myopia/geradeweg/shingoki clues whose neighborhood changed.
    while (ok && (cHead !== cTail || kHead !== kTail || fHead !== fTail || mHead !== mTail || cwHead !== cwTail || krHead !== krTail || myoHead !== myoTail || gwHead !== gwTail || shHead !== shTail || blHead !== blTail || rvHead !== rvTail || dtHead !== dtTail || bsHead !== bsTail || dlHead !== dlTail || vsHead !== vsTail || mkHead !== mkTail || mxHead !== mxTail || sbHead !== sbTail || iioHead !== iioTail || tcHead !== tcTail || ceHead !== ceTail)) {
      while (ok && cHead !== cTail) {
        const i = qCell[cHead];
        cHead = (cHead + 1) & qMask;
        inCellQ[i] = 0;

        const s = cell[i];
        const i4 = i * 4;
        if (s === OFF) {
          if (clue[i] !== NONE) { ok = false; break; }
          const x0 = ed[i4], x1 = ed[i4 + 1], x2 = ed[i4 + 2], x3 = ed[i4 + 3];
          if (x0 >= 0 && e[x0] !== E_OFF) setEdge(x0, E_OFF);
          if (x1 >= 0 && e[x1] !== E_OFF) setEdge(x1, E_OFF);
          if (x2 >= 0 && e[x2] !== E_OFF) setEdge(x2, E_OFF);
          if (x3 >= 0 && e[x3] !== E_OFF) setEdge(x3, E_OFF);
          continue;
        }
        let on = 0, unk = 0;
        const x0 = ed[i4], x1 = ed[i4 + 1], x2 = ed[i4 + 2], x3 = ed[i4 + 3];
        if (x0 >= 0) { const v = e[x0]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
        if (x1 >= 0) { const v = e[x1]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
        if (x2 >= 0) { const v = e[x2]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
        if (x3 >= 0) { const v = e[x3]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
        if (on > 2) { ok = false; break; }
        if (s === UNKNOWN) {
          if (on >= 1) setCell(i, LOOP);
          else if (unk < 2) setCell(i, OFF);
          continue;
        }
        // s === LOOP
        if (on + unk < 2) { ok = false; break; }
        if (unk > 0) {
          if (on === 2) {
            if (x0 >= 0 && e[x0] === E_UNKNOWN) setEdge(x0, E_OFF);
            if (x1 >= 0 && e[x1] === E_UNKNOWN) setEdge(x1, E_OFF);
            if (x2 >= 0 && e[x2] === E_UNKNOWN) setEdge(x2, E_OFF);
            if (x3 >= 0 && e[x3] === E_UNKNOWN) setEdge(x3, E_OFF);
          } else if (on + unk === 2) {
            if (x0 >= 0 && e[x0] === E_UNKNOWN) setEdge(x0, E_ON);
            if (x1 >= 0 && e[x1] === E_UNKNOWN) setEdge(x1, E_ON);
            if (x2 >= 0 && e[x2] === E_UNKNOWN) setEdge(x2, E_ON);
            if (x3 >= 0 && e[x3] === E_UNKNOWN) setEdge(x3, E_ON);
          }
        }
      }
      if (!ok) break;

      while (ok && kHead !== kTail) {
        const i = qClue[kHead];
        kHead = (kHead + 1) & qMask;
        inClueQ[i] = 0;

        const i4 = i * 4;
        const ct = clue[i];
        if (ct === GRAY) {
          // Gray circle: secretly either white or black. Resolve when only one color remains possible.
          const u = ed[i4], r = ed[i4 + 1], dn = ed[i4 + 2], l = ed[i4 + 3];
          const u2 = ed2[i4], r2 = ed2[i4 + 1], d2 = ed2[i4 + 2], l2 = ed2[i4 + 3];

          let vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF;
          let hOk = r >= 0 && l >= 0 && e[r] !== E_OFF && e[l] !== E_OFF;
          if (vOk && u2 >= 0 && e[u2] === E_ON && d2 >= 0 && e[d2] === E_ON) vOk = false;
          if (hOk && r2 >= 0 && e[r2] === E_ON && l2 >= 0 && e[l2] === E_ON) hOk = false;
          if ((r >= 0 && e[r] === E_ON) || (l >= 0 && e[l] === E_ON)) vOk = false;
          if ((u >= 0 && e[u] === E_ON) || (dn >= 0 && e[dn] === E_ON)) hOk = false;
          const canWhite = vOk || hOk;

          const canLeg = (d) => {
            const x1 = ed[i4 + d], x2 = ed2[i4 + d], opp = ed[i4 + (d ^ 2)];
            if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF) return false;
            if (opp >= 0 && e[opp] === E_ON) return false;
            const n1 = nb[i4 + d];
            if (clue[n1] === BLACK) return false;
            const p1 = ed[n1 * 4 + ((d + 1) & 3)], p2 = ed[n1 * 4 + ((d + 3) & 3)];
            if ((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON)) return false;
            return true;
          };
          const canBlack = (canLeg(0) || canLeg(2)) && (canLeg(1) || canLeg(3));

          if (!canWhite && !canBlack) { ok = false; break; }
          if (!canWhite) setGray(i, BLACK);
          else if (!canBlack) setGray(i, WHITE);
        } else if (ct === WHITE) {
          // 3. White circles: straight through, turn at >= 1 end
          const u = ed[i4], r = ed[i4 + 1], dn = ed[i4 + 2], l = ed[i4 + 3];
          const u2 = ed2[i4], r2 = ed2[i4 + 1], d2 = ed2[i4 + 2], l2 = ed2[i4 + 3];

          let vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF;
          let hOk = r >= 0 && l >= 0 && e[r] !== E_OFF && e[l] !== E_OFF;
          if (vOk && u2 >= 0 && e[u2] === E_ON && d2 >= 0 && e[d2] === E_ON) vOk = false;
          if (hOk && r2 >= 0 && e[r2] === E_ON && l2 >= 0 && e[l2] === E_ON) hOk = false;
          if ((r >= 0 && e[r] === E_ON) || (l >= 0 && e[l] === E_ON)) vOk = false;
          if ((u >= 0 && e[u] === E_ON) || (dn >= 0 && e[dn] === E_ON)) hOk = false;

          if (!vOk && !hOk) { ok = false; break; }
          if (!vOk) {
            setEdge(r, E_ON); setEdge(l, E_ON);
            if (u >= 0) setEdge(u, E_OFF);
            if (dn >= 0) setEdge(dn, E_OFF);
            if (r2 >= 0 && e[r2] === E_ON && l2 >= 0) setEdge(l2, E_OFF);
            if (l2 >= 0 && e[l2] === E_ON && r2 >= 0) setEdge(r2, E_OFF);
          } else if (!hOk) {
            setEdge(u, E_ON); setEdge(dn, E_ON);
            if (r >= 0) setEdge(r, E_OFF);
            if (l >= 0) setEdge(l, E_OFF);
            if (u2 >= 0 && e[u2] === E_ON && d2 >= 0) setEdge(d2, E_OFF);
            if (d2 >= 0 && e[d2] === E_ON && u2 >= 0) setEdge(u2, E_OFF);
          }
        } else {
          // 4. Black circles: turn 90° and go straight 2 steps in each chosen direction
          const eu = ed[i4], er = ed[i4 + 1], edown = ed[i4 + 2], el = ed[i4 + 3];
          const eu2 = ed2[i4], er2 = ed2[i4 + 1], ed2v = ed2[i4 + 2], el2 = ed2[i4 + 3];

          let can0 = eu >= 0 && eu2 >= 0 && e[eu] !== E_OFF && e[eu2] !== E_OFF;
          if (can0) {
            const n1 = nb[i4];
            if (clue[n1] === BLACK) can0 = false;
            else {
              const p1 = ed[n1 * 4 + 1], p2 = ed[n1 * 4 + 3];
              if ((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON)) can0 = false;
            }
          }
          let can2 = edown >= 0 && ed2v >= 0 && e[edown] !== E_OFF && e[ed2v] !== E_OFF;
          if (can2) {
            const n1 = nb[i4 + 2];
            if (clue[n1] === BLACK) can2 = false;
            else {
              const p1 = ed[n1 * 4 + 3], p2 = ed[n1 * 4 + 1];
              if ((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON)) can2 = false;
            }
          }
          if (!can0 && !can2) { ok = false; break; }
          if (!can0) {
            if (eu >= 0) setEdge(eu, E_OFF);
            setEdge(edown, E_ON); setEdge(ed2v, E_ON);
          } else if (!can2) {
            if (edown >= 0) setEdge(edown, E_OFF);
            setEdge(eu, E_ON); setEdge(eu2, E_ON);
          } else if (e[eu] === E_ON) {
            setEdge(edown, E_OFF); setEdge(eu2, E_ON);
          } else if (e[edown] === E_ON) {
            setEdge(eu, E_OFF); setEdge(ed2v, E_ON);
          }
          if (!ok) break;

          let can1 = er >= 0 && er2 >= 0 && e[er] !== E_OFF && e[er2] !== E_OFF;
          if (can1) {
            const n1 = nb[i4 + 1];
            if (clue[n1] === BLACK) can1 = false;
            else {
              const p1 = ed[n1 * 4 + 2], p2 = ed[n1 * 4 + 0];
              if ((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON)) can1 = false;
            }
          }
          let can3 = el >= 0 && el2 >= 0 && e[el] !== E_OFF && e[el2] !== E_OFF;
          if (can3) {
            const n1 = nb[i4 + 3];
            if (clue[n1] === BLACK) can3 = false;
            else {
              const p1 = ed[n1 * 4 + 0], p2 = ed[n1 * 4 + 2];
              if ((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON)) can3 = false;
            }
          }
          if (!can1 && !can3) { ok = false; break; }
          if (!can1) {
            if (er >= 0) setEdge(er, E_OFF);
            setEdge(el, E_ON); setEdge(el2, E_ON);
          } else if (!can3) {
            if (el >= 0) setEdge(el, E_OFF);
            setEdge(er, E_ON); setEdge(er2, E_ON);
          } else if (e[er] === E_ON) {
            setEdge(el, E_OFF); setEdge(er2, E_ON);
          } else if (e[el] === E_ON) {
            setEdge(er, E_OFF); setEdge(el2, E_ON);
          }
        }
      }

      while (ok && fHead !== fTail) {
        const f = qFace[fHead];
        fHead = (fHead + 1) & qMask;
        inFaceQ[f] = 0;
        if (!propagateSlitherFace(P, st, f, setEdge, useSlitherParity)) ok = false;
      }

      while (ok && mHead !== mTail) {
        const mi = qMid[mHead];
        mHead = (mHead + 1) & midMask;
        inMidQ[mi] = 0;
        if (!propagateMidloopDot(P, st, mi, setEdgeOk, setCellOk)) ok = false;
      }

      while (ok && cwHead !== cwTail) {
        const ci = qCw[cwHead];
        cwHead = (cwHead + 1) & cwMask;
        inCwQ[ci] = 0;
        if (!propagateCastleClue(P, st, ci, setEdgeOk)) ok = false;
      }

      while (ok && krHead !== krTail) {
        const ki = qKr[krHead];
        krHead = (krHead + 1) & krMask;
        inKrQ[ki] = 0;
        if (!propagateCorralClue(P, st, ki, setEdgeOk)) ok = false;
      }

      while (ok && myoHead !== myoTail) {
        const mi = qMyo[myoHead];
        myoHead = (myoHead + 1) & myoMask;
        inMyoQ[mi] = 0;
        if (!propagateMyopiaClue(P, st, mi, setEdgeOk)) ok = false;
      }

      while (ok && gwHead !== gwTail) {
        const gi = qGw[gwHead];
        gwHead = (gwHead + 1) & gwMask;
        inGwQ[gi] = 0;
        if (!propagateGeradeClue(P, st, gi, setEdgeOk)) ok = false;
      }

      while (ok && shHead !== shTail) {
        const si = qSh[shHead];
        shHead = (shHead + 1) & shMask;
        inShQ[si] = 0;
        if (!propagateShingokiClue(P, st, si, setEdgeOk)) ok = false;
      }

      while (ok && blHead !== blTail) {
        const bi = qBl[blHead];
        blHead = (blHead + 1) & blMask;
        inBlQ[bi] = 0;
        if (!propagateBalanceClue(P, st, bi, setEdgeOk)) ok = false;
      }

      while (ok && rvHead !== rvTail) {
        const ri = qRv[rvHead];
        rvHead = (rvHead + 1) & rvMask;
        inRvQ[ri] = 0;
        if (!propagateRegionVisitClue(P, st, ri, setEdgeOk)) ok = false;
      }

      while (ok && dtHead !== dtTail) {
        const di = qDt[dtHead];
        dtHead = (dtHead + 1) & dtMask;
        inDtQ[di] = 0;
        if (!propagateDetourClue(P, st, di, setEdgeOk)) ok = false;
      }

      while (ok && bsHead !== bsTail) {
        const bi = qBs[bsHead];
        bsHead = (bsHead + 1) & bsMask;
        inBsQ[bi] = 0;
        if (!propagateBlockSlither(P, st, bi, setEdgeOk)) ok = false;
      }

      while (ok && dlHead !== dlTail) {
        const di = qDl[dlHead];
        dlHead = (dlHead + 1) & dlMask;
        inDlQ[di] = 0;
        if (!propagateDotchiRegion(P, st, di, setEdgeOk)) ok = false;
      }
      while (ok && vsHead !== vsTail) {
        const ki = qVs[vsHead];
        vsHead = (vsHead + 1) & vsMask;
        inVsQ[ki] = 0;
        if (!propagateVslither(P, st, ki, setCellOk, setEdgeOk)) ok = false;
      }
      while (ok && mkHead !== mkTail) {
        const ki = qMk[mkHead];
        mkHead = (mkHead + 1) & mkMask;
        inMkQ[ki] = 0;
        if (!propagateMukkonnClue(P, st, ki, setEdgeOk)) ok = false;
      }
      while (ok && mxHead !== mxTail) {
        const ki = qMx[mxHead];
        mxHead = (mxHead + 1) & mxMask;
        inMxQ[ki] = 0;
        if (!propagateMaxiloopClue(P, st, ki, setEdgeOk)) ok = false;
      }
      while (ok && sbHead !== sbTail) {
        const ki = qSb[sbHead];
        sbHead = (sbHead + 1) & sbMask;
        inSbQ[ki] = 0;
        if (!propagateSwitchbackClue(P, st, ki, setEdgeOk)) ok = false;
      }
      while (ok && iioHead !== iioTail) {
        const ki = qIio[iioHead];
        iioHead = (iioHead + 1) & iioMask;
        inIioQ[ki] = 0;
        if (!propagateInnieOutieClue(P, st, ki, setEdgeOk)) ok = false;
      }
      while (ok && tcHead !== tcTail) {
        const ki = qTc[tcHead];
        tcHead = (tcHead + 1) & tcMask;
        inTcQ[ki] = 0;
        if (!propagateTurncoatClue(P, st, ki, setEdgeOk)) ok = false;
      }
      while (ok && ceHead !== ceTail) {
        const ki = qCe[ceHead];
        ceHead = (ceHead + 1) & ceMask;
        inCeQ[ki] = 0;
        if (!propagateCorridorElbowFace(P, st, ki, setEdgeOk, setCellOk)) ok = false;
      }
    }
    if (!ok) break;
    if (hasTurncoat && !st.cycle && changes !== lastTcChanges) {
      lastTcChanges = changes;
      const beforeTc = changes;
      if (!propagateTurncoatGlobal(P, st, setEdgeOk)) { ok = false; break; }
      if (changes > beforeTc) continue;
    }
    if (hasWaterwalk && !st.cycle && changes !== lastWwChanges) {
      lastWwChanges = changes;
      const beforeWw = changes;
      if (!propagateWaterwalk(P, st, setEdgeOk, setCellOk, solveMode)) { ok = false; break; }
      if (changes > beforeWw) continue;
    }
    const parityAllowed = !st.cycle && (seedEdge >= 0 || seedCell < 0 || changes > 0);
    if (useSlitherParity && hasSlither && parityAllowed && changes !== lastSlChanges) {
      lastSlChanges = changes;
      const beforeSl = changes;
      if (!propagateSlitherParity(P, st, setEdgeOk)) { ok = false; break; }
      if (changes > beforeSl) continue;
    }
    if (useSlitherParity && hasMidloop && !hasSlither && !hasCorral && !hasCastle && !hasInout && parityAllowed && changes !== lastMlChanges) {
      lastMlChanges = changes;
      const beforeMl = changes;
      if (!propagateMidloopParity(P, st, setEdgeOk)) { ok = false; break; }
      if (changes > beforeMl) continue;
    }
    if (hasCorral && parityAllowed && changes !== lastKrChanges) {
      lastKrChanges = changes;
      const beforeKr = changes;
      if (!propagateCorralParity(P, st, setEdgeOk)) { ok = false; break; }
      if (changes > beforeKr) continue;
    }
    if (hasInout && parityAllowed && changes !== lastIoChanges) {
      lastIoChanges = changes;
      const beforeIo = changes;
      if (!propagateInoutParity(P, st, setEdgeOk)) { ok = false; break; }
      if (changes > beforeIo) continue;
    }
    if (hasInnieOutie && parityAllowed && changes !== lastIioChanges) {
      lastIioChanges = changes;
      const beforeIio = changes;
      if (!propagateInnieOutieParity(P, st, setEdgeOk)) { ok = false; break; }
      if (changes > beforeIio) continue;
    }
    if (hasCorridorElbow && parityAllowed && changes !== lastCeChanges) {
      lastCeChanges = changes;
      const beforeCe = changes;
      if (!propagateCorridorElbowParity(P, st, setEdgeOk)) { ok = false; break; }
      if (changes > beforeCe) continue;
    }
    if (hasCastle && parityAllowed) {
      const before = changes;
      if (P.hasCastleWalls && !hasCorral && changes !== lastCwParityChanges) {
        lastCwParityChanges = changes;
        if (!propagateCastleParity(P, st, setEdgeOk)) { ok = false; break; }
      }
      if (cwDirtyLen > 0) {
        // Snapshot dirty rays into a separate run buffer BEFORE calling propagateCastleMedium so any
        // new edges set inside propagateCastleMedium cleanly mark cwDirty for the next pass!
        const runLen = cwDirtyLen;
        const cwRunDirty = scratchCwRunDirty, cwRunList = scratchCwRunList;
        for (let i = 0; i < runLen; i++) {
          const ci = cwDirtyList[i];
          cwDirty[ci] = 0;
          cwRunDirty[ci] = 1;
          cwRunList[i] = ci;
        }
        cwDirtyLen = 0;
        const okMed = propagateCastleMedium(P, st, setEdgeOk, cwRunDirty);
        for (let i = 0; i < runLen; i++) cwRunDirty[cwRunList[i]] = 0;
        if (!okMed) { ok = false; break; }
      }
      if (changes > before) continue;
    }
    if (!needLoopCheck) break;
    needLoopCheck = false;

    // 5. Single closed loop constraint via direct path/cycle tracing over LOOP cells (degOn <= 2 everywhere).
    // Replaces O(N + 2E) union-find + full unknown-edge scan with one trace over LOOP cells.
    let loopCount = 0;
    for (let i = 0; i < N; i++) {
      if (cell[i] === LOOP) {
        loopCells[loopCount++] = i;
        vis[i] = 0;
      }
    }

    let cycLen = 0, cycCount = 0;
    for (let li = 0; li < loopCount; li++) {
      const u = loopCells[li];
      if (vis[u]) continue;
      const u4 = u * 4;
      let next1 = -1, next2 = -1;
      let x = ed[u4]; if (x >= 0 && e[x] === E_ON) next1 = nb[u4];
      x = ed[u4 + 1]; if (x >= 0 && e[x] === E_ON) { if (next1 < 0) next1 = nb[u4 + 1]; else next2 = nb[u4 + 1]; }
      x = ed[u4 + 2]; if (x >= 0 && e[x] === E_ON) { if (next1 < 0) next1 = nb[u4 + 2]; else next2 = nb[u4 + 2]; }
      x = ed[u4 + 3]; if (x >= 0 && e[x] === E_ON) { if (next1 < 0) next1 = nb[u4 + 3]; else next2 = nb[u4 + 3]; }

      if (next1 < 0) { vis[u] = 1; continue; } // isolated LOOP cell (degOn === 0)
      if (next2 >= 0) continue; // interior of a path or cycle (wait until second pass for pure cycles)

      // Open path starting at degOn === 1 endpoint `u`: walk to far endpoint `cur`
      vis[u] = 1;
      let prev = u, cur = next1, len = 2;
      for (;;) {
        vis[cur] = 1;
        const c4 = cur * 4;
        let nxt = -1;
        x = ed[c4]; if (x >= 0 && e[x] === E_ON && nb[c4] !== prev) nxt = nb[c4];
        else { x = ed[c4 + 1]; if (x >= 0 && e[x] === E_ON && nb[c4 + 1] !== prev) nxt = nb[c4 + 1];
        else { x = ed[c4 + 2]; if (x >= 0 && e[x] === E_ON && nb[c4 + 2] !== prev) nxt = nb[c4 + 2];
        else { x = ed[c4 + 3]; if (x >= 0 && e[x] === E_ON && nb[c4 + 3] !== prev) nxt = nb[c4 + 3]; } } }
        if (nxt < 0) break;
        prev = cur; cur = nxt; len++;
      }
      if (len >= 4) {
        const diff = u > cur ? u - cur : cur - u;
        if (diff === 1 || diff === cols) {
          for (let d = 0; d < 4; d++) {
            if (nb[u4 + d] === cur) {
              const ex = ed[u4 + d];
              if (e[ex] === E_UNKNOWN) {
                let forbid = len < loopCount;
                if (!forbid && hasSlither) forbid = firstUnsatisfiedSlitherOnClose(P, st, ex) >= 0;
                if (!forbid && hasMidloop) forbid = firstUnsatisfiedMidloopOnClose(P, st, ex) >= 0;
                if (!forbid && hasCastle) forbid = firstUnsatisfiedCastleOnClose(P, st, ex) >= 0;
                if (!forbid && hasCorral) forbid = firstUnsatisfiedCorralOnClose(P, st, ex) >= 0;
                if (!forbid && hasInout) forbid = firstUnsatisfiedInoutOnClose(P, st, ex) >= 0;
                if (!forbid && hasMyopia) forbid = firstUnsatisfiedMyopiaOnClose(P, st, ex) >= 0;
                if (!forbid && hasGeradeweg) forbid = firstUnsatisfiedGeradeOnClose(P, st, ex) >= 0;
                if (!forbid && hasShingoki) forbid = firstUnsatisfiedShingokiOnClose(P, st, ex) >= 0;
                if (!forbid && hasBalance) forbid = firstUnsatisfiedBalanceOnClose(P, st, ex) >= 0;
                if (!forbid && hasRegionVisits) forbid = firstUnsatisfiedRegionVisitOnClose(P, st, ex) >= 0;
                if (!forbid && hasDetour) forbid = firstUnsatisfiedDetourOnClose(P, st, ex) >= 0;
                if (!forbid && hasBlockSlither) forbid = firstUnsatisfiedBlockSlitherOnClose(P, st, ex) >= 0;
                if (!forbid && hasDotchi) forbid = firstUnsatisfiedDotchiOnClose(P, st, ex) >= 0;
                if (!forbid && hasWaterwalk) forbid = firstUnsatisfiedWaterwalkOnClose(P, st, ex) >= 0;
                if (!forbid && hasVslither) forbid = firstUnsatisfiedVslitherOnClose(P, st, ex) >= 0;
                if (!forbid && hasMukkonn) forbid = firstUnsatisfiedMukkonnOnClose(P, st, ex) >= 0;
                if (!forbid && hasMaxiloop) forbid = firstUnsatisfiedMaxiloopOnClose(P, st, ex) >= 0;
                if (!forbid && hasSwitchback) forbid = firstUnsatisfiedSwitchbackOnClose(P, st, ex) >= 0;
                if (!forbid && hasInnieOutie) forbid = firstUnsatisfiedInnieOutieOnClose(P, st, ex) >= 0;
                if (!forbid && hasTurncoat) forbid = firstUnsatisfiedTurncoatOnClose(P, st, ex) >= 0;
                if (!forbid && hasCorridorElbow) forbid = firstUnsatisfiedCorridorElbowOnClose(P, st, ex) >= 0;
                if (forbid) setEdge(ex, E_OFF);
              }
              break;
            }
          }
        }
      }
    }

    // Any remaining unvisited LOOP cell with degOn === 2 belongs to a closed cycle
    for (let li = 0; li < loopCount && ok; li++) {
      const start = loopCells[li];
      if (vis[start]) continue;
      cycCount++;
      if (cycCount > 1) { ok = false; break; }
      vis[start] = 2;
      const s4 = start * 4;
      let cur = -1;
      let x = ed[s4]; if (x >= 0 && e[x] === E_ON) cur = nb[s4];
      else { x = ed[s4 + 1]; if (x >= 0 && e[x] === E_ON) cur = nb[s4 + 1];
      else { x = ed[s4 + 2]; if (x >= 0 && e[x] === E_ON) cur = nb[s4 + 2];
      else { x = ed[s4 + 3]; if (x >= 0 && e[x] === E_ON) cur = nb[s4 + 3]; } } }
      let prev = start, len = 1;
      while (cur >= 0 && cur !== start) {
        vis[cur] = 2;
        len++;
        const c4 = cur * 4;
        let nxt = -1;
        x = ed[c4]; if (x >= 0 && e[x] === E_ON && nb[c4] !== prev) nxt = nb[c4];
        else { x = ed[c4 + 1]; if (x >= 0 && e[x] === E_ON && nb[c4 + 1] !== prev) nxt = nb[c4 + 1];
        else { x = ed[c4 + 2]; if (x >= 0 && e[x] === E_ON && nb[c4 + 2] !== prev) nxt = nb[c4 + 2];
        else { x = ed[c4 + 3]; if (x >= 0 && e[x] === E_ON && nb[c4 + 3] !== prev) nxt = nb[c4 + 3]; } } }
        prev = cur; cur = nxt;
      }
      cycLen = len;
    }
    if (!ok) break;

    if (cycCount === 1) {
      if (cycLen < loopCount) { ok = false; break; }
      for (let i = 0; i < N; i++) {
        if (cell[i] === UNKNOWN) setCell(i, OFF);
      }
      if (hasSlither || hasMidloop || hasCastle || hasCorral || hasInout || hasMyopia || hasGeradeweg || hasShingoki || hasBalance || hasRegionVisits || hasDetour || hasBlockSlither || hasDotchi || hasWaterwalk || hasVslither || hasMukkonn || hasMaxiloop || hasSwitchback || hasInnieOutie || hasTurncoat || hasCorridorElbow) {
        for (let x = 0; x < P.numEdges; x++) {
          if (edgeA[x] >= 0 && e[x] === E_UNKNOWN) setEdge(x, E_OFF);
        }
      }
      for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
        const v = VARIANTS_CANONICAL[vi];
        if (v.active(P) && !v.isSatisfied(P, e)) { ok = false; break; }
      }
      if (!ok) break;
      st.cycle = true;
    } else {
      st.cycle = false;
    }
    if (cHead === cTail && kHead === kTail && fHead === fTail && mHead === mTail && cwHead === cwTail && krHead === krTail && myoHead === myoTail && gwHead === gwTail && shHead === shTail && blHead === blTail && rvHead === rvTail && dtHead === dtTail && bsHead === bsTail && dlHead === dlTail && vsHead === vsTail && mkHead === mkTail && mxHead === mxTail && sbHead === sbTail && iioHead === iioTail && tcHead === tcTail && ceHead === ceTail) break;
  }

  // O(touched) cleanup of queued flags on early contradiction exit
  while (cHead !== cTail) { inCellQ[qCell[cHead]] = 0; cHead = (cHead + 1) & qMask; }
  while (kHead !== kTail) { inClueQ[qClue[kHead]] = 0; kHead = (kHead + 1) & qMask; }
  while (fHead !== fTail) { inFaceQ[qFace[fHead]] = 0; fHead = (fHead + 1) & qMask; }
  while (mHead !== mTail) { inMidQ[qMid[mHead]] = 0; mHead = (mHead + 1) & midMask; }
  while (cwHead !== cwTail) { inCwQ[qCw[cwHead]] = 0; cwHead = (cwHead + 1) & cwMask; }
  while (krHead !== krTail) { inKrQ[qKr[krHead]] = 0; krHead = (krHead + 1) & krMask; }
  while (myoHead !== myoTail) { inMyoQ[qMyo[myoHead]] = 0; myoHead = (myoHead + 1) & myoMask; }
  while (gwHead !== gwTail) { inGwQ[qGw[gwHead]] = 0; gwHead = (gwHead + 1) & gwMask; }
  while (shHead !== shTail) { inShQ[qSh[shHead]] = 0; shHead = (shHead + 1) & shMask; }
  while (blHead !== blTail) { inBlQ[qBl[blHead]] = 0; blHead = (blHead + 1) & blMask; }
  while (rvHead !== rvTail) { inRvQ[qRv[rvHead]] = 0; rvHead = (rvHead + 1) & rvMask; }
  while (dtHead !== dtTail) { inDtQ[qDt[dtHead]] = 0; dtHead = (dtHead + 1) & dtMask; }
  while (bsHead !== bsTail) { inBsQ[qBs[bsHead]] = 0; bsHead = (bsHead + 1) & bsMask; }
  while (dlHead !== dlTail) { inDlQ[qDl[dlHead]] = 0; dlHead = (dlHead + 1) & dlMask; }
  while (vsHead !== vsTail) { inVsQ[qVs[vsHead]] = 0; vsHead = (vsHead + 1) & vsMask; }
  while (mkHead !== mkTail) { inMkQ[qMk[mkHead]] = 0; mkHead = (mkHead + 1) & mkMask; }
  while (mxHead !== mxTail) { inMxQ[qMx[mxHead]] = 0; mxHead = (mxHead + 1) & mxMask; }
  while (sbHead !== sbTail) { inSbQ[qSb[sbHead]] = 0; sbHead = (sbHead + 1) & sbMask; }
  while (iioHead !== iioTail) { inIioQ[qIio[iioHead]] = 0; iioHead = (iioHead + 1) & iioMask; }
  while (tcHead !== tcTail) { inTcQ[qTc[tcHead]] = 0; tcHead = (tcHead + 1) & tcMask; }
  while (ceHead !== ceTail) { inCeQ[qCe[ceHead]] = 0; ceHead = (ceHead + 1) & ceMask; }
  for (let i = 0; i < cwDirtyLen; i++) cwDirty[cwDirtyList[i]] = 0;
  lastPropChanges = changes;
  return ok;
}

/**
 * Count solutions (up to `limit`) by propagation + backtracking search.
 * Returns { count, solutions: [state], exceeded, nodes }.
 * An `exceeded` result means `maxNodes` was hit and `count` is only a lower bound — never proof of uniqueness.
 */
export function solve(P, { limit = 2, state = null, maxNodes = Infinity, rng = null } = {}) {
  const { N, ed, clue } = P;
  const solutions = [];
  let nodes = 0, exceeded = false;

  const branchEdge = (st, x) => {
    const onFirst = rng ? rng() < 0.5 : true;
    const v0 = onFirst ? E_ON : E_OFF;
    const v1 = onFirst ? E_OFF : E_ON;
    const a = cloneState(st);
    a.e[x] = v0;
    dfs(a, x, -1);
    if (solutions.length >= limit || exceeded) return;
    st.e[x] = v1;
    dfs(st, x, -1);
  };

  const dfs = (st, seedEdge, seedCell) => {
    if (solutions.length >= limit || exceeded) return;
    if (++nodes > maxNodes) { exceeded = true; return; }
    if (!propagate(P, st, seedEdge, seedCell, P.hasSlither || P.hasMidloop, true)) return;

    const cell = st.cell, e = st.e;
    // Pick a LOOP cell that still has undecided edges:
    // Prefer open ends (on === 1) with fewest choices, then circles with on === 0, then any LOOP cell.
    let bi = -1, bestKey = -1;
    const ties = rng ? [] : null;
    const isSlV = P.hasSlither ? P.isSlitherVertex : null;
    const hasMid = P.hasMidloop, midAtCell = P.midloopAtCell;
    const hasGw = P.hasGeradeweg, gwAtCell = P.geradeAtCell;
    const hasSh = P.hasShingoki, shAtCell = P.shingokiAtCell;
    const hasBl = P.hasBalance, blAtCell = P.balanceAtCell;
    const hasVs = P.hasVslither, vsVOff = P.vsVertexOff;
    const hasMk = P.hasMukkonn, mkAtCell = P.mukkonnAtCell;
    const hasSb = P.hasSwitchback, sbAtCell = P.switchbackAtCell;
    const hasIio = P.hasInnieOutie, iioAtC = P.innieoutieAtCell;
    const hasTc = P.hasTurncoat, tcAtCell = P.turncoatAtCell;
    const hasWw = P.hasWaterwalk, wwNum = P.wwNum;
    for (let i = 0; i < N; i++) {
      if (cell[i] !== LOOP) continue;
      const i4 = i * 4;
      let on = 0, unk = 0;
      const x0 = ed[i4], x1 = ed[i4 + 1], x2 = ed[i4 + 2], x3 = ed[i4 + 3];
      if (x0 >= 0) { const v = e[x0]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
      if (x1 >= 0) { const v = e[x1]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
      if (x2 >= 0) { const v = e[x2]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
      if (x3 >= 0) { const v = e[x3]; if (v === E_ON) on++; else if (v === E_UNKNOWN) unk++; }
      if (unk === 0) continue;
      const isClue = (isSlV && isSlV[i] === 2) ? 2
        : (clue[i] !== NONE || (isSlV && isSlV[i]) || (hasMid && midAtCell[i] >= 0) || (hasGw && gwAtCell[i] >= 0) || (hasSh && shAtCell[i] >= 0) || (hasBl && blAtCell[i] >= 0) || (hasVs && vsVOff[i] < vsVOff[i + 1]) || (hasMk && mkAtCell[i] >= 0) || (hasSb && sbAtCell[i] >= 0) || (hasIio && iioAtC[i] >= 0) || (hasTc && tcAtCell[i] >= 0) || (hasWw && wwNum[i] > 0)) ? 1 : 0;
      const key = on * 100 + isClue * 10 + (4 - unk);
      if (ties) {
        if (key > bestKey) { bestKey = key; ties.length = 0; }
        if (key === bestKey) ties.push(i);
      } else if (key > bestKey) {
        bestKey = key; bi = i;
        if (key === (isSlV ? 122 : 112)) break; // maximum possible priority after propagate()
      }
    }
    if (ties && ties.length) bi = ties[(rng() * ties.length) | 0];

    // On Slitherlink boards, if no open end already touches a 3-square (bestKey < 120),
    // branch on an undecided edge of the tightest unsatisfied 3-square first:
    // its E_OFF branch immediately forces all remaining sides ON, collapsing search trees dramatically.
    if (P.hasSlither && bestKey < 120) {
      let slEdge = -1, slPri = -1;
      const slTies3 = rng ? [] : null;
      const fe = P.faceEdges;
      for (let si = 0; si < P.slither.length; si++) {
        const sc = P.slither[si];
        if (sc.n !== 3) continue;
        const f4 = sc.f * 4;
        let on = 0, unk = 0, firstUnk = -1;
        for (let d = 0; d < 4; d++) {
          const y = fe[f4 + d];
          if (y < 0) continue;
          const v = e[y];
          if (v === E_ON) on++;
          else if (v === E_UNKNOWN) { unk++; if (firstUnk < 0) firstUnk = y; }
        }
        if (unk === 0 || on >= 3) continue;
        const pri = on * 10 + (4 - unk);
        if (slTies3) {
          if (pri > slPri) { slPri = pri; slTies3.length = 0; }
          if (pri === slPri) {
            for (let d = 0; d < 4; d++) { const y = fe[f4 + d]; if (y >= 0 && e[y] === E_UNKNOWN) slTies3.push(y); }
          }
        } else if (pri > slPri) { slPri = pri; slEdge = firstUnk; }
      }
      if (slTies3 && slTies3.length) slEdge = slTies3[(rng() * slTies3.length) | 0];
      if (slEdge >= 0) {
        branchEdge(st, slEdge);
        return;
      }
    }

    if (bi >= 0) {
      let x = -1;
      const b4 = bi * 4;
      if (rng) {
        const open = [];
        for (let d = 0; d < 4; d++) {
          const y = ed[b4 + d];
          if (y >= 0 && e[y] === E_UNKNOWN) open.push(y);
        }
        x = open[(rng() * open.length) | 0];
      } else {
        for (let d = 0; d < 4; d++) {
          const y = ed[b4 + d];
          if (y >= 0 && e[y] === E_UNKNOWN) { x = y; break; }
        }
      }
      branchEdge(st, x);
      return;
    }

    // If a cycle is already closed covering all LOOP cells, verify active variant constraints and record.
    if (st.cycle) {
      for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
        const v = VARIANTS_CANONICAL[vi];
        if (v.active(P) && !v.isSatisfied(P, e)) return;
      }
      solutions.push(st);
      return;
    }

    // If there are no undecided LOOP vertices yet (e.g., pure Slitherlink before the first line is forced),
    // branch directly on an undecided edge of the tightest unsatisfied Slitherlink face.
    if (P.hasSlither) {
      let bestEdge = -1, bestPri = -1;
      const slTies = rng ? [] : null;
      const fe = P.faceEdges;
      for (let si = 0; si < P.slither.length; si++) {
        const sc = P.slither[si];
        if (sc.n === 0) continue;
        const f4 = sc.f * 4;
        let on = 0, unk = 0, firstUnk = -1;
        for (let d = 0; d < 4; d++) {
          const y = fe[f4 + d];
          if (y < 0) continue;
          if (e[y] === E_ON) on++;
          else if (e[y] === E_UNKNOWN) { unk++; if (firstUnk < 0) firstUnk = y; }
        }
        if (unk === 0) continue;
        const need = sc.n - on;
        if (need <= 0) continue;
        const pri = sc.n * 20 + (4 - unk) * 4 + (need === 1 ? 2 : 0);
        if (slTies) {
          if (pri > bestPri) { bestPri = pri; slTies.length = 0; }
          if (pri === bestPri) {
            for (let d = 0; d < 4; d++) { const y = fe[f4 + d]; if (y >= 0 && e[y] === E_UNKNOWN) slTies.push(y); }
          }
        } else if (pri > bestPri) { bestPri = pri; bestEdge = firstUnk; }
      }
      if (slTies && slTies.length) bestEdge = slTies[(rng() * slTies.length) | 0];
      if (bestEdge >= 0) { branchEdge(st, bestEdge); return; }
    }

    // If there are no undecided LOOP vertices yet on a Castle Wall board, branch on an edge of the tightest unsatisfied ray.
    if (P.hasCastle) {
      let bestEdge = -1, bestPri = -1;
      const cwTies = rng ? [] : null;
      for (let ci = 0; ci < P.castle.length; ci++) {
        const cw = P.castle[ci];
        if (!cw.dir || cw.n === 0) continue;
        let on = 0, unk = 0, firstUnk = -1;
        const es = cw.edges;
        for (let j = 0; j < es.length; j++) {
          const y = es[j];
          if (e[y] === E_ON) on++;
          else if (e[y] === E_UNKNOWN) { unk++; if (firstUnk < 0) firstUnk = y; }
        }
        const need = cw.n - on;
        if (unk === 0 || need <= 0) continue;
        const pri = need * 20 - unk;
        if (cwTies) {
          if (pri > bestPri) { bestPri = pri; cwTies.length = 0; }
          if (pri === bestPri) {
            for (let j = 0; j < es.length; j++) if (e[es[j]] === E_UNKNOWN) cwTies.push(es[j]);
          }
        } else if (pri > bestPri) { bestPri = pri; bestEdge = firstUnk; }
      }
      if (cwTies && cwTies.length) bestEdge = cwTies[(rng() * cwTies.length) | 0];
      if (bestEdge >= 0) { branchEdge(st, bestEdge); return; }
    }

    // If there are no undecided LOOP vertices yet on a Corral board, branch on the first undecided edge of the tightest Corral ray.
    if (P.hasCorral) {
      let bestEdge = -1, bestPri = -1e9;
      const krTies = rng ? [] : null;
      for (let ki = 0; ki < P.corral.length; ki++) {
        const kr = P.corral[ki];
        let minV = 1, maxV = 1, firstUnk = -1;
        const unks = krTies ? [] : null;
        for (let d = 0; d < 4; d++) {
          const ray = kr.rays[d];
          let mn = 0;
          while (mn < ray.length && (ray[mn] < 0 || e[ray[mn]] === E_OFF)) mn++;
          let mx = 0;
          while (mx < ray.length && (ray[mx] < 0 || e[ray[mx]] !== E_ON)) mx++;
          minV += mn;
          maxV += mx;
          if (mn < ray.length && ray[mn] >= 0 && e[ray[mn]] === E_UNKNOWN) {
            if (firstUnk < 0) firstUnk = ray[mn];
            if (unks) unks.push(ray[mn]);
          }
        }
        if (firstUnk < 0) continue;
        const pri = -(maxV - kr.n) * 10 - (kr.n - minV);
        if (krTies) {
          if (pri > bestPri) { bestPri = pri; krTies.length = 0; }
          if (pri === bestPri) for (let j = 0; j < unks.length; j++) krTies.push(unks[j]);
        } else if (pri > bestPri) { bestPri = pri; bestEdge = firstUnk; }
      }
      if (krTies && krTies.length) bestEdge = krTies[(rng() * krTies.length) | 0];
      if (bestEdge >= 0) { branchEdge(st, bestEdge); return; }
    }

    // If there are no undecided LOOP vertices yet on a Myopia board, branch on the nearest undecided arrow-ray edge of the tightest Myopia clue.
    if (P.hasMyopia) {
      let bestEdge = -1, bestPri = -1e9;
      const myTies = rng ? [] : null;
      for (let mi = 0; mi < P.myopia.length; mi++) {
        const my = P.myopia[mi];
        const packed = myopiaRangePacked(my, e);
        if (!packed) return;
        const kMin = packed >>> 12, kMax = packed & 4095;
        let candEdge = -1;
        for (let d = 0; d < 4; d++) {
          if (!(my.mask & (1 << d))) continue;
          const x = my.rays[d][kMin - 1];
          if (x >= 0 && e[x] === E_UNKNOWN) { candEdge = x; break; }
        }
        if (candEdge < 0) continue;
        const pri = -(kMax - kMin) * 16 - kMin;
        if (myTies) {
          if (pri > bestPri) { bestPri = pri; myTies.length = 0; }
          if (pri === bestPri) myTies.push(candEdge);
        } else if (pri > bestPri) { bestPri = pri; bestEdge = candEdge; }
      }
      if (myTies && myTies.length) bestEdge = myTies[(rng() * myTies.length) | 0];
      if (bestEdge >= 0) { branchEdge(st, bestEdge); return; }
    }

    // On a Block Slitherlink board, branch on the largest undecided chain of the tightest block.
    if (P.hasBlockSlither) {
      let bestEdge = -1, bestPri = -1e9;
      const bsTies = rng ? [] : null;
      for (let bi = 0; bi < P.bsBlocks.length; bi++) {
        const block = P.bsBlocks[bi];
        let openChains = 0, bestChainEdge = -1, bestChainLen = 0;
        for (let ci = 0; ci < block.chains.length; ci++) {
          const ch = block.chains[ci];
          let unkE = -1;
          for (let j = 0; j < ch.edges.length; j++) {
            if (e[ch.edges[j]] === E_UNKNOWN) { unkE = ch.edges[j]; break; }
          }
          if (unkE < 0) continue;
          openChains++;
          if (ch.len > bestChainLen) { bestChainLen = ch.len; bestChainEdge = unkE; }
        }
        if (bestChainEdge < 0) continue;
        const pri = bestChainLen * 10 - openChains * 16 + (block.needOn >= block.perim - 1 ? 30 : 0);
        if (bsTies) {
          if (pri > bestPri) { bestPri = pri; bsTies.length = 0; }
          if (pri === bestPri) bsTies.push(bestChainEdge);
        } else if (pri > bestPri) { bestPri = pri; bestEdge = bestChainEdge; }
      }
      if (bsTies && bsTies.length) bestEdge = bsTies[(rng() * bsTies.length) | 0];
      if (bestEdge >= 0) { branchEdge(st, bestEdge); return; }
    }

    // On a Vertex Slitherlink board with no undecided LOOP vertices yet, branch on an UNKNOWN corner
    // of the tightest unsatisfied clue (e.g. a 3 with 1 slack or a 1 where LOOP immediately kills the other 3).
    if (P.hasVslither) {
      let bestCell = -1, bestPri = -1e9;
      const vsTies = rng ? [] : null;
      const vc = P.vsCorners;
      for (let ki = 0; ki < P.vslither.length; ki++) {
        const vs = P.vslither[ki];
        if (vs.n === 0) continue;
        const k4 = ki * 4;
        let vis = 0, unk = 0, firstUnk = -1;
        for (let d = 0; d < 4; d++) {
          const u = vc[k4 + d];
          if (cell[u] === LOOP) vis++;
          else if (cell[u] === UNKNOWN) { unk++; if (firstUnk < 0) firstUnk = u; }
        }
        const rem = vs.n - vis;
        if (unk === 0 || rem <= 0) continue;
        const slack = Math.min(rem, unk - rem);
        const pri = (4 - slack) * 30 + vs.n * 6 - unk * 4;
        if (vsTies) {
          if (pri > bestPri) { bestPri = pri; vsTies.length = 0; }
          if (pri === bestPri) {
            for (let d = 0; d < 4; d++) { const u = vc[k4 + d]; if (cell[u] === UNKNOWN) vsTies.push(u); }
          }
        } else if (pri > bestPri) { bestPri = pri; bestCell = firstUnk; }
      }
      if (vsTies && vsTies.length) bestCell = vsTies[(rng() * vsTies.length) | 0];
      if (bestCell >= 0) {
        const loopFirst = rng ? rng() < 0.5 : true;
        const a = cloneState(st);
        a.cell[bestCell] = loopFirst ? LOOP : OFF;
        dfs(a, -1, bestCell);
        if (solutions.length >= limit || exceeded) return;
        st.cell[bestCell] = loopFirst ? OFF : LOOP;
        dfs(st, -1, bestCell);
        return;
      }
    }

    // On a Corridor & Elbow board with no undecided LOOP edge yet, branch on an undecided edge of a Corridor (1 edge locks all 4) or Elbow
    if (P.hasCorridorElbow) {
      let bestEdge = -1, bestPri = -1e9;
      const ceTies = rng ? [] : null;
      const fe = P.faceEdges;
      for (let ki = 0; ki < P.corridorelbow.length; ki++) {
        const cl = P.corridorelbow[ki];
        const f4 = cl.f * 4;
        let unk = 0, firstUnk = -1;
        for (let d = 0; d < 4; d++) {
          const x = fe[f4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN) { unk++; if (firstUnk < 0) firstUnk = x; }
        }
        if (unk === 0) continue;
        const pri = (cl.t === 'C' ? 50 : 25) - unk * 4;
        if (ceTies) {
          if (pri > bestPri) { bestPri = pri; ceTies.length = 0; }
          if (pri === bestPri) {
            for (let d = 0; d < 4; d++) { const x = fe[f4 + d]; if (x >= 0 && e[x] === E_UNKNOWN) ceTies.push(x); }
          }
        } else if (pri > bestPri) { bestPri = pri; bestEdge = firstUnk; }
      }
      if (ceTies && ceTies.length) bestEdge = ceTies[(rng() * ceTies.length) | 0];
      if (bestEdge >= 0) { branchEdge(st, bestEdge); return; }
    }

    // Only reachable if there are 0 LOOP cells (e.g., a puzzle with no circles/numbers at all):
    // branch on an UNKNOWN cell being LOOP or OFF.
    let ci = -1;
    if (rng) {
      const unknown = [];
      for (let i = 0; i < N; i++) if (cell[i] === UNKNOWN) unknown.push(i);
      if (unknown.length) ci = unknown[(rng() * unknown.length) | 0];
    } else {
      for (let i = 0; i < N; i++) if (cell[i] === UNKNOWN) { ci = i; break; }
    }
    if (ci >= 0) {
      const loopFirst = rng ? rng() < 0.5 : true;
      const v0 = loopFirst ? LOOP : OFF;
      const v1 = loopFirst ? OFF : LOOP;
      const a = cloneState(st);
      a.cell[ci] = v0;
      dfs(a, -1, ci);
      if (solutions.length >= limit || exceeded) return;
      st.cell[ci] = v1;
      dfs(st, -1, ci);
    }
  };

  dfs(state ? cloneState(state) : initialState(P), -1, -1);
  return { count: solutions.length, solutions, exceeded, nodes };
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
