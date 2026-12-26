// Shingoki constraint module (pure logic, no DOM).
//
// Rules: each clue is a white (`t: 'W'`, CSV `r:c:SW<n>`), dark (`t: 'B'`, CSV `r:c:SB<n>`),
// or mystery gray (`t: 'G'`, CSV `r:c:SG<n>`) diamond containing a positive integer `n >= 2` on a grid intersection `(r, c)`.
// The single closed loop must visit every diamond:
//   * White diamond `n`: must pass STRAIGHT through the diamond; that straight segment has total length `n`.
//   * Dark diamond `n`: must TURN 90° at the diamond; the SUM of the two orthogonal straight arms
//     leaving that corner equals `n` (each arm has length >= 1).
//   * Gray diamond `n`: secretly either white (straight) or dark (90° turn); in either case the sum of
//     its two straight arms equals `n`.

import { E_ON, WHITE, BLACK, GRAY } from '../constants.js';
import {
  PERP_DIRS, CORNERS, buildVertexRays, drawnArmLen, buildTwoArmPlacement, twoArmPlacementFeasible,
  collectPlacementWatchEdges, buildEdgeWakeCSR, propagateTwoArmClue, isArmCapped,
} from './_segment_rays.js';

/** Effective Shingoki type ('W' | 'B' | 'G'), respecting dynamically resolved gray colors in `st.shColor`. */
export function effShType(st, sh) {
  if (sh.t !== 'G' || !st || !st.shColor) return sh.t;
  const v = st.shColor[sh.cell];
  return v === WHITE ? 'W' : v === BLACK ? 'B' : 'G';
}

export function placementsFor(st, sh) {
  if (sh.t !== 'G' || !st || !st.shColor) return sh.placements;
  const v = st.shColor[sh.cell];
  if (v === WHITE) return sh.placementsW;
  if (v === BLACK) return sh.placementsB;
  return sh.placements;
}

/** True if edge `x` is in any Shingoki clue's local watch neighborhood (used for lookahead frontier). */
export function isShingokiEdge(P, x) {
  return Boolean(P.hasShingoki && P._shEdgeMask && P._shEdgeMask[x]);
}

/**
 * Compile Shingoki clues onto puzzle `P`.
 * Attaches: `shingoki`, `hasShingoki`, `shingokiAtCell`, `shingokiImpossible`,
 * `_eshOff`, `_eshData`, `_shEdgeMask`.
 */
export function compileShingoki(P, raw) {
  const { rows, cols, N, numEdges, isVoid, clueAt, midloopAtCell, geradeAtCell, edgeA } = P;
  const rawSh = Array.isArray(raw.shingoki) ? raw.shingoki : [];
  const shingoki = [];
  const shGrays = [];
  let shingokiAtCell = null;
  let shGrayAt = null;
  let shingokiImpossible = false;
  let _eshOff = null;
  let _eshData = null;
  let _shEdgeMask = null;

  if (rawSh.length > 0) {
    shingokiAtCell = new Int16Array(N).fill(-1);
    const maxStraight = Math.max(rows, cols) - 1;
    const maxTurnSum = (rows - 1) + (cols - 1);

    for (let k = 0; k < rawSh.length; k++) {
      const { r, c, t, n } = rawSh[k];
      if (t !== 'W' && t !== 'B' && t !== 'G') throw new Error(`bad shingoki type "${t}" at ${r},${c}`);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
        throw new Error(`shingoki clue out of bounds at ${r},${c}`);
      }
      const maxN = t === 'W' ? maxStraight : maxTurnSum;
      if (!Number.isInteger(n) || n < 2 || n > maxN) {
        throw new Error(`bad shingoki number "${t}${n}" at ${r},${c}`);
      }
      const cell = r * cols + c;
      if (isVoid[cell]) throw new Error(`shingoki clue on void cell at ${r},${c}`);
      if (clueAt[cell] >= 0) throw new Error(`shingoki clue collides with circle clue at ${r},${c}`);
      if (midloopAtCell && midloopAtCell[cell] >= 0) throw new Error(`shingoki clue collides with midloop dot at ${r},${c}`);
      if (geradeAtCell && geradeAtCell[cell] >= 0) throw new Error(`shingoki clue collides with geradeweg clue at ${r},${c}`);
      if (shingokiAtCell[cell] >= 0) throw new Error(`duplicate shingoki clue at ${r},${c}`);
      shingokiAtCell[cell] = k;
      if (t === 'G') {
        if (!shGrayAt) shGrayAt = new Int16Array(N).fill(-1);
        shGrayAt[cell] = shGrays.length;
        shGrays.push(cell);
      }
      shingoki.push({ r, c, t, n, cell, rayE: null, rayV: null, placements: [], placementsW: null, placementsB: null, watchEdges: null });
    }

    for (let k = 0; k < shingoki.length; k++) {
      const sh = shingoki[k];
      const { cell, t, n } = sh;
      const maxArm = Math.min(n - 1, maxStraight);
      const { rayE, rayV } = buildVertexRays(P, cell, maxArm + 1);
      sh.rayE = rayE;
      sh.rayV = rayV;

      // Static clue-compatibility along a leg of length `len`:
      //   - Interior vertices (`s < len`) are passed straight through by a segment of total length `segLen`
      //     (cannot be Black; if White or Gray, its number must equal `segLen`).
      //   - Endpoint vertex (`s === len`) turns 90° with incoming arm length `segLen`
      //     (cannot be White; if Black or Gray, its sum must satisfy `other.n > segLen`).
      const makeCellOk = (isStraightPl) => (u, s, len) => {
        const k2 = shingokiAtCell[u];
        if (k2 < 0) return true;
        const other = shingoki[k2];
        const segLen = isStraightPl ? n : len;
        if (s < len) return other.t !== 'B' && other.n === segLen;
        return other.t !== 'W' && other.n > segLen;
      };
      const cellOkStraight = makeCellOk(true);
      const cellOkTurn = makeCellOk(false);

      const placements = [];
      if (t === 'W' || t === 'G') {
        for (let a = 1; a < n; a++) {
          const plV = buildTwoArmPlacement(P, rayE, rayV, 'V', 0, a, 2, n - a, cellOkStraight);
          if (plV) placements.push(plV);
        }
        for (let a = 1; a < n; a++) {
          const plH = buildTwoArmPlacement(P, rayE, rayV, 'H', 1, a, 3, n - a, cellOkStraight);
          if (plH) placements.push(plH);
        }
      }
      if (t === 'B' || t === 'G') {
        for (let ci = 0; ci < 4; ci++) {
          const [d1, d2] = CORNERS[ci];
          const max1 = Math.min(n - 1, rayE[d1].length);
          const min1 = Math.max(1, n - rayE[d2].length);
          for (let a = min1; a <= max1; a++) {
            const plC = buildTwoArmPlacement(P, rayE, rayV, 'C', d1, a, d2, n - a, cellOkTurn);
            if (plC) placements.push(plC);
          }
        }
      }

      sh.placements = placements;
      if (t === 'G') {
        sh.placementsW = placements.filter((pl) => pl.kind !== 'C');
        sh.placementsB = placements.filter((pl) => pl.kind === 'C');
      }
      if (placements.length === 0) shingokiImpossible = true;
      sh.watchEdges = collectPlacementWatchEdges(rayE, placements);
    }

    const csr = buildEdgeWakeCSR(numEdges, edgeA, shingoki);
    _eshOff = csr.off;
    _eshData = csr.data;
    _shEdgeMask = csr.edgeMask;
  }

  P.shingoki = shingoki;
  P.hasShingoki = shingoki.length > 0;
  P.shingokiAtCell = shingokiAtCell;
  P.shGrays = shGrays;
  P.shGrayAt = shGrayAt;
  P.hasGrayShingoki = shGrays.length > 0;
  P.shingokiImpossible = shingokiImpossible;
  P._eshOff = _eshOff;
  P._eshData = _eshData;
  P._shEdgeMask = _shEdgeMask;
}

/** Serialize Shingoki clues into CSV tokens `r:c:SW<n>` / `r:c:SB<n>`. */
function serializeShingoki(p, parts) {
  for (const sh of p.shingoki || []) parts.push(`${sh.r}:${sh.c}:S${sh.t}${sh.n}`);
}

/** Parse a Shingoki CSV token `(r, c, tag, acc)`. Returns true if matched. */
function parseShingokiToken(r, c, tag, acc) {
  if (tag.length < 3 || tag[0] !== 'S' || (tag[1] !== 'W' && tag[1] !== 'B' && tag[1] !== 'G')) return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 2) return false;
  acc.shingoki.push({ r, c, t: tag[1], n });
  return true;
}

/** Symmetry serialization for Shingoki clues under dihedral transform `(swap, flipR, flipC)`. */
function symmetryShingoki(p, swap, flipR, flipC) {
  const list = p.shingoki || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|SH:' + list.map((sh) => {
    let r = sh.r, c = sh.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${sh.t}${sh.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Shingoki clues 90° clockwise: `(r, c) -> (c, rows - 1 - r)`. */
function rotateShingokiCW(P) {
  const R = P.rows;
  return (P.shingoki || []).map((sh) => ({ r: sh.c, c: R - 1 - sh.r, t: sh.t, n: sh.n }));
}

// ------------------------------------------------------------ Placement feasibility & exact propagator

/** True if Shingoki clue `sh` has at least one feasible placement in `st`. */
function hasValidShingokiPlacement(st, sh) {
  const pls = placementsFor(st, sh);
  for (let i = 0; i < pls.length; i++) {
    if (twoArmPlacementFeasible(st, pls[i])) return true;
  }
  return false;
}

/** Exact solver propagator for Shingoki clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateShingokiClue(P, st, k, setEdge) {
  const sh = P.shingoki[k];
  return propagateTwoArmClue(P, st, sh, setEdge, placementsFor(st, sh));
}

// ------------------------------------------------------------ Direct loop satisfaction checks

function isSingleShingokiSatisfied(P, e, sh) {
  const { ed, nb } = P;
  const c4 = sh.cell * 4;
  let d1 = -1, d2 = -1, cnt = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[c4 + d];
    if (x >= 0 && e[x] === E_ON) {
      if (cnt === 0) d1 = d;
      else if (cnt === 1) d2 = d;
      cnt++;
    }
  }
  if (cnt !== 2) return false;
  const isStraight = (d1 ^ 2) === d2;
  if (sh.t === 'W' && !isStraight) return false;
  if (sh.t === 'B' && isStraight) return false;
  const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
  const l2 = drawnArmLen(ed, nb, e, sh.cell, d2);
  return (l1 + l2) === sh.n;
}

/** Return index of first Shingoki clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedShingoki(P, e) {
  if (!P.hasShingoki) return -1;
  for (let k = 0; k < P.shingoki.length; k++) {
    if (!isSingleShingokiSatisfied(P, e, P.shingoki[k])) return k;
  }
  return -1;
}

/** True if every Shingoki clue on `P` is satisfied by the completed loop in `e`. */
function isShingokiSatisfied(P, e) {
  return firstUnsatisfiedShingoki(P, e) < 0;
}

/** Return first Shingoki clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedShingokiOnClose(P, st, closingEdge) {
  if (!P.hasShingoki) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedShingoki(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function shingokiContradiction(P, st) {
  if (!P.hasShingoki) return null;
  for (let k = 0; k < P.shingoki.length; k++) {
    const sh = P.shingoki[k];
    if (!hasValidShingokiPlacement(st, sh)) return { kind: 'shingoki', shIdx: k, cell: sh.cell, t: effShType(st, sh), n: sh.n };
  }
  return null;
}

// ------------------------------------------------------------ Live error states & Auto-X

/** Zero-false-positive live error & satisfied ('done') states for Shingoki circles. */
export function shingokiStates(P, marks) {
  if (!P.hasShingoki) return [];
  const e = marks.edges;
  const autoX = marks.autoE;
  let shColor = null;
  if (P.hasGrayShingoki && marks.shGrays) {
    shColor = new Uint8Array(P.N);
    for (let k = 0; k < P.shGrays.length; k++) {
      const lbl = marks.shGrays[k];
      shColor[P.shGrays[k]] = lbl === WHITE ? WHITE : lbl === BLACK ? BLACK : GRAY;
    }
  }
  const fakeSt = { e, cell: null, shColor };
  const { ed, nb } = P;
  return P.shingoki.map((sh) => {
    const t = effShType(fakeSt, sh);
    if (!hasValidShingokiPlacement(fakeSt, sh)) return 'bad';
    const c4 = sh.cell * 4;
    let d1 = -1, d2 = -1, cnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (cnt === 0) d1 = d;
        else if (cnt === 1) d2 = d;
        cnt++;
      }
    }
    if (cnt !== 2) return '';
    const isStraight = (d1 ^ 2) === d2;
    if (t === 'W' && !isStraight) return '';
    if (t === 'B' && isStraight) return '';
    const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
    const l2 = drawnArmLen(ed, nb, e, sh.cell, d2);
    if (l1 + l2 === sh.n
      && isArmCapped(P, e, autoX, sh.rayE, sh.rayV, d1, l1)
      && isArmCapped(P, e, autoX, sh.rayE, sh.rayV, d2, l2)) {
      return 'done';
    }
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Shingoki (zero spoilers):
 *   1. Adjacent White clues with different `n` -> edge between them X.
 *   2. White circle with 1+ drawn edge -> both perpendicular exits X; if total drawn straight length === n -> both caps X.
 *   3. Black circle with 1 drawn edge -> opposite exit X (and if n === 2, cap after 1 step X);
 *      if 2 perpendicular drawn edges sum to n -> both caps X.
 */
function autoXShingoki(P, w, add, marks = null) {
  if (!P.hasShingoki) return;
  const { ed, nb, shingoki, shingokiAtCell, shGrayAt } = P;
  const shGrays = marks && marks.shGrays ? marks.shGrays : null;
  const effT = (sh) => {
    if (sh.t !== 'G' || !shGrays || !shGrayAt) return sh.t;
    const gk = shGrayAt[sh.cell];
    if (gk < 0) return 'G';
    const lbl = shGrays[gk];
    return lbl === WHITE ? 'W' : lbl === BLACK ? 'B' : 'G';
  };

  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    const t = effT(sh);
    const c4 = sh.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      if (t === 'W') {
        const u = nb[c4 + d];
        const k2 = shingokiAtCell[u];
        if (k2 >= 0 && effT(shingoki[k2]) === 'W' && shingoki[k2].n !== sh.n) add(x);
      }
      if (w[x] === 1) onDirs.push(d);
    }

    if (t === 'W') {
      if (onDirs.length >= 1) {
        const d = onDirs[0];
        const [p0, p1] = PERP_DIRS[d];
        if (ed[c4 + p0] >= 0) add(ed[c4 + p0]);
        if (ed[c4 + p1] >= 0) add(ed[c4 + p1]);
      }
      if (onDirs.length === 2 && (onDirs[0] ^ 2) === onDirs[1]) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, sh.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, sh.cell, d2);
        if (l1 + l2 === sh.n) {
          if (l1 < sh.rayE[d1].length) add(sh.rayE[d1][l1]);
          if (l2 < sh.rayE[d2].length) add(sh.rayE[d2][l2]);
        }
      }
    } else if (t === 'B') {
      for (let i = 0; i < onDirs.length; i++) {
        const d = onDirs[i];
        const opp = ed[c4 + (d ^ 2)];
        if (opp >= 0) add(opp);
        if (sh.n === 2 && sh.rayE[d].length > 1) add(sh.rayE[d][1]);
      }
      if (onDirs.length === 2 && (onDirs[0] ^ 2) !== onDirs[1]) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, sh.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, sh.cell, d2);
        if (l1 + l2 === sh.n) {
          if (l1 < sh.rayE[d1].length) add(sh.rayE[d1][l1]);
          if (l2 < sh.rayE[d2].length) add(sh.rayE[d2][l2]);
        }
      }
    } else {
      if (sh.n === 2) {
        for (let i = 0; i < onDirs.length; i++) {
          const d = onDirs[i];
          if (sh.rayE[d].length > 1) add(sh.rayE[d][1]);
        }
      }
      if (onDirs.length === 2) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, sh.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, sh.cell, d2);
        if (l1 + l2 === sh.n) {
          if (l1 < sh.rayE[d1].length) add(sh.rayE[d1][l1]);
          if (l2 < sh.rayE[d2].length) add(sh.rayE[d2][l2]);
        }
      }
    }
  }
}

export const shingokiVariant = {
  id: 'shingoki',
  name: 'Shingoki',
  field: 'shingoki',
  ruleFlag: 'shingokiOnly',
  closeInfoKey: 'shIdx',
  active: (P) => Boolean(P && P.hasShingoki),
  stateKey: 'shingokiState',
  helpCardId: 'help-card-shingoki-white',
  helpCardIds: ['help-card-shingoki-white', 'help-card-shingoki-black', 'help-card-shingoki-gray'],
  helpCardsFor(P) {
    if (!P || !P.hasShingoki) {
      return { 'help-card-shingoki-white': false, 'help-card-shingoki-black': false, 'help-card-shingoki-gray': false };
    }
    let hasW = false, hasB = false, hasG = false;
    for (let k = 0; k < P.shingoki.length; k++) {
      const t = P.shingoki[k].t;
      if (t === 'W') hasW = true;
      else if (t === 'B') hasB = true;
      else if (t === 'G') hasG = true;
    }
    return {
      'help-card-shingoki-white': hasW,
      'help-card-shingoki-black': hasB,
      'help-card-shingoki-gray': hasG,
    };
  },
  helpClause: 'visiting every Shingoki diamond',
  guideAnchor: '#variant-shingoki',
  hintClueLabel: 'the Shingoki diamond',
  hasVertexClueAt: (P, i) => Boolean(P.hasShingoki && P.shingokiAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasShingoki
    && (rule.startsWith('shingoki') || (roles && roles.clue && roles.clue.some((i) => P.shingokiAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-shingoki',
    title: 'Shingoki',
    icon: '🚦',
    summaryMd: 'Every numbered diamond sits on an intersection that the single closed loop must visit. **White diamonds** must go **straight through**; **dark diamonds** must **turn 90°**. In both cases, the number gives the **sum of the two straight segment lengths** leaving the diamond. White diamonds also carry diagonal opposite Inside/Outside parity and dark diamonds carry 3-to-1 corner parity (`faceClue`).',
    summaryHtml: 'Every numbered diamond sits on an intersection that the single closed loop must visit. <b>White diamonds</b> must go <b>straight through</b>; <b>dark diamonds</b> must <b>turn 90°</b>. In both cases, the number gives the <b>sum of the two straight segment lengths</b> leaving the diamond. White diamonds also carry diagonal opposite Inside/Outside parity and dark diamonds carry 3-to-1 corner parity (<a href="#faceClue"><code>faceClue</code></a>).',
  },
  compile: compileShingoki,
  serialize: serializeShingoki,
  parseToken: parseShingokiToken,
  symmetry: symmetryShingoki,
  rotateCW: rotateShingokiCW,
  isSatisfied: isShingokiSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedShingokiOnClose,
  propagateClue: propagateShingokiClue,
  clueStates: shingokiStates,
  autoX: autoXShingoki,
  autoXIterative: false,
  requiredCells: (P) => P.shingoki.map((sh) => sh.cell),
  printLegend(puzzles, icon) {
    const hasW = puzzles.some((p) => p && p.shingoki?.some((s) => s.t === 'W'));
    const hasB = puzzles.some((p) => p && p.shingoki?.some((s) => s.t === 'B'));
    const hasG = puzzles.some((p) => p && p.shingoki?.some((s) => s.t === 'G'));
    if (!hasW && !hasB && !hasG) return null;
    const out = [];
    if (hasW) {
      out.push({
        id: 'shingoki-white',
        cardId: 'help-card-shingoki-white',
        icon: icon('<polygon points="8,1.2 14.8,8 8,14.8 1.2,8" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">3</text>'),
        text: 'Go straight; number = straight segment length',
      });
    }
    if (hasB) {
      out.push({
        id: 'shingoki-black',
        cardId: 'help-card-shingoki-black',
        icon: icon('<polygon points="8,1.2 14.8,8 8,14.8 1.2,8" fill="#111" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">5</text>'),
        text: 'Turn 90°; number = sum of both arms',
      });
    }
    if (hasG) {
      out.push({
        id: 'shingoki-gray',
        cardId: 'help-card-shingoki-gray',
        icon: icon('<polygon points="8,1.2 14.8,8 8,14.8 1.2,8" fill="#d4d4d4" stroke="#111" stroke-width="1.5" stroke-dasharray="2.2 1.4" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">4</text>'),
        text: 'Straight or turn 90°; number = sum of both arms',
      });
    }
    return out;
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.shingokiAtCell[i];
      const k2 = P.shingokiAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && (P.shingoki[k1].t !== P.shingoki[k2].t || P.shingoki[k1].n !== P.shingoki[k2].n)) return false;
    }
    return true;
  },
  auditLabel: 'Shingoki circles',
  auditSeed: 78912,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seenS = new Set();
    const maxW = Math.max(raw.rows, raw.cols) - 1;
    const maxB = (raw.rows - 1) + (raw.cols - 1);
    for (const sh of raw.shingoki || []) {
      if (sh.t !== 'W' && sh.t !== 'B' && sh.t !== 'G') return `bad shingoki type "${sh.t}"`;
      if (!Number.isInteger(sh.r) || !Number.isInteger(sh.c) || sh.r < 0 || sh.r >= raw.rows || sh.c < 0 || sh.c >= raw.cols) {
        return 'shingoki clue outside the board';
      }
      const maxN = sh.t === 'W' ? maxW : maxB;
      if (!Number.isInteger(sh.n) || sh.n < 2 || sh.n > maxN) return `bad shingoki number ${sh.t}${sh.n}`;
      const idx = sh.r * raw.cols + sh.c;
      if (seenS.has(idx)) return 'duplicate shingoki clue';
      seenS.add(idx);
      if (allVoids.has(idx)) return 'shingoki clue on void/castle cell';
      if (seenCircles.has(idx)) return 'shingoki clue collides with circle clue';
    }
    return null;
  },
  badKeyPrefix: 'sh',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show, marks }) {
    let g = '';
    const r = S * 0.365;
    const shGrays = marks && marks.shGrays ? marks.shGrays : null;
    const shGrayAt = P.shGrayAt || null;
    for (let k = 0; k < P.shingoki.length; k++) {
      const cl = P.shingoki[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.27 : 0.33)).toFixed(1);
      let kind = cl.t === 'W' ? 'w' : cl.t === 'B' ? 'b' : 'g';
      let labeled = '';
      if (cl.t === 'G' && shGrays && shGrayAt) {
        const gk = shGrayAt[cl.cell];
        const lbl = gk >= 0 ? shGrays[gk] : 0;
        if (lbl === WHITE) { kind = 'w'; labeled = ' shingoki-labeled'; }
        else if (lbl === BLACK) { kind = 'b'; labeled = ' shingoki-labeled'; }
      }
      const st = states[k] === 'bad' && show.has(`sh${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const pts = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
      g += `<polygon class="shingoki-${kind}${labeled}${st}" points="${pts}"/>`;
      g += `<text class="shingoki-text-${kind}${st}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const r = 0.37;
    for (const cl of P.shingoki) {
      const fs = cl.n >= 10 ? 0.30 : 0.36;
      const fill = cl.t === 'W' ? '#fff' : cl.t === 'B' ? INK : '#d4d4d4';
      const textFill = cl.t === 'B' ? '#fff' : INK;
      const dash = cl.t === 'G' ? ' stroke-dasharray="0.16 0.11"' : '';
      const pts = `${cl.c},${(cl.r - r).toFixed(3)} ${(cl.c + r).toFixed(3)},${cl.r} ${cl.c},${(cl.r + r).toFixed(3)} ${(cl.c - r).toFixed(3)},${cl.r}`;
      g += `<polygon class="shingoki-circle" points="${pts}" fill="${fill}" stroke="${INK}" stroke-width="0.065"${dash} stroke-linejoin="round"/>`;
      g += `<text class="shingoki-text" x="${cl.c}" y="${cl.r}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central">${cl.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const r = S * 0.365;
    for (const cl of P.shingoki) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.27 : 0.33)).toFixed(1);
      const fill = cl.t === 'W' ? '#ffffff' : cl.t === 'B' ? '#180a24' : '#b4bcc8';
      const stroke = cl.t === 'B' ? '#180a24' : cl.t === 'G' ? '#475569' : '#7e22ce';
      const dash = cl.t === 'G' ? ' stroke-dasharray="4 2.5"' : '';
      const textFill = cl.t === 'B' ? '#ffffff' : cl.t === 'G' ? '#111827' : '#1a0b2e';
      const pts = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
      g += `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="2"${dash} stroke-linejoin="round"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
    }
    return g;
  },
};
