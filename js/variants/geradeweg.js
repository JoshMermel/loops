// Geradeweg ("Straight Path") constraint module (pure logic, no DOM).
//
// Rules: each clue is a circled positive integer `n` (`n >= 1`, CSV `r:c:GW<n>`) placed on a grid
// intersection `(r, c)`. The single closed loop must pass through every circled number, and every
// straight segment of the loop touching that number must have total length exactly `n`:
//   * Straight through the circle: the single maximal straight segment containing it has length `n`
//     (so `n = 1` can never go straight through — a straight run always has length >= 2).
//   * Turning 90° at the circle: BOTH orthogonal straight arms meeting at that corner have length `n`.

import { E_ON } from '../constants.js';
import {
  CORNERS, buildVertexRays, drawnArmLen, buildTwoArmPlacement, twoArmPlacementFeasible,
  collectPlacementWatchEdges, buildEdgeWakeCSR, propagateTwoArmClue, isArmCapped,
} from './_segment_rays.js';

/** True if edge `x` is in any Geradeweg clue's local watch neighborhood (used for lookahead frontier). */
export function isGeradeEdge(P, x) {
  return Boolean(P.hasGeradeweg && P._gwEdgeMask && P._gwEdgeMask[x]);
}

/**
 * Compile Geradeweg clues onto puzzle `P`.
 * Attaches: `geradeweg`, `hasGeradeweg`, `geradeAtCell`, `geradeImpossible`,
 * `_egwOff`, `_egwData`, `_gwEdgeMask`.
 */
export function compileGeradeweg(P, raw) {
  const { rows, cols, N, numEdges, isVoid, clueAt, midloopAtCell, edgeA } = P;
  const rawGw = Array.isArray(raw.geradeweg) ? raw.geradeweg : [];
  const geradeweg = [];
  let geradeAtCell = null;
  let geradeImpossible = false;
  let _egwOff = null;
  let _egwData = null;
  let _gwEdgeMask = null;

  if (rawGw.length > 0) {
    geradeAtCell = new Int16Array(N).fill(-1);
    for (let k = 0; k < rawGw.length; k++) {
      const { r, c, n } = rawGw[k];
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
        throw new Error(`geradeweg clue out of bounds at ${r},${c}`);
      }
      if (!Number.isInteger(n) || n < 1 || n >= Math.max(rows, cols)) {
        throw new Error(`bad geradeweg number "${n}" at ${r},${c}`);
      }
      const cell = r * cols + c;
      if (isVoid[cell]) throw new Error(`geradeweg clue on void cell at ${r},${c}`);
      if (clueAt[cell] >= 0) throw new Error(`geradeweg clue collides with circle clue at ${r},${c}`);
      if (midloopAtCell && midloopAtCell[cell] >= 0) throw new Error(`geradeweg clue collides with midloop dot at ${r},${c}`);
      if (geradeAtCell[cell] >= 0) throw new Error(`duplicate geradeweg clue at ${r},${c}`);
      geradeAtCell[cell] = k;
      geradeweg.push({ r, c, n, cell, rayE: null, rayV: null, placements: [], watchEdges: null });
    }

    for (let k = 0; k < geradeweg.length; k++) {
      const g = geradeweg[k];
      const { cell, n } = g;
      const { rayE, rayV } = buildVertexRays(P, cell, n + 1);
      g.rayE = rayE;
      g.rayV = rayV;

      const cellOk = (u) => {
        const k2 = geradeAtCell[u];
        return k2 < 0 || geradeweg[k2].n === n;
      };

      const placements = [];
      if (n >= 2) {
        for (let a = 1; a < n; a++) {
          const plV = buildTwoArmPlacement(P, rayE, rayV, 'V', 0, a, 2, n - a, cellOk);
          if (plV) placements.push(plV);
        }
        for (let a = 1; a < n; a++) {
          const plH = buildTwoArmPlacement(P, rayE, rayV, 'H', 1, a, 3, n - a, cellOk);
          if (plH) placements.push(plH);
        }
      }
      for (let ci = 0; ci < 4; ci++) {
        const [d1, d2] = CORNERS[ci];
        const plC = buildTwoArmPlacement(P, rayE, rayV, 'C', d1, n, d2, n, cellOk);
        if (plC) placements.push(plC);
      }

      g.placements = placements;
      if (placements.length === 0) geradeImpossible = true;
      g.watchEdges = collectPlacementWatchEdges(rayE, placements);
    }

    const csr = buildEdgeWakeCSR(numEdges, edgeA, geradeweg);
    _egwOff = csr.off;
    _egwData = csr.data;
    _gwEdgeMask = csr.edgeMask;
  }

  P.geradeweg = geradeweg;
  P.hasGeradeweg = geradeweg.length > 0;
  P.geradeAtCell = geradeAtCell;
  P.geradeImpossible = geradeImpossible;
  P._egwOff = _egwOff;
  P._egwData = _egwData;
  P._gwEdgeMask = _gwEdgeMask;
}

/** Serialize Geradeweg clues into CSV tokens `r:c:GW<n>`. */
function serializeGeradeweg(p, parts) {
  for (const g of p.geradeweg || []) parts.push(`${g.r}:${g.c}:GW${g.n}`);
}

/** Parse a Geradeweg CSV token `(r, c, tag, acc)`. Returns true if matched. */
function parseGeradewegToken(r, c, tag, acc) {
  if (!tag.startsWith('GW') || tag.length < 3) return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 1) return false;
  acc.geradeweg.push({ r, c, n });
  return true;
}

/** Symmetry serialization for Geradeweg clues under dihedral transform `(swap, flipR, flipC)`. */
function symmetryGeradeweg(p, swap, flipR, flipC) {
  const list = p.geradeweg || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|GW:' + list.map((g) => {
    let r = g.r, c = g.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${g.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Geradeweg clues 90° clockwise: `(r, c) -> (c, rows - 1 - r)`. */
function rotateGeradewegCW(P) {
  const R = P.rows;
  return (P.geradeweg || []).map((g) => ({ r: g.c, c: R - 1 - g.r, n: g.n }));
}

// ------------------------------------------------------------ Placement feasibility & exact propagator

/** True if Geradeweg clue `g` has at least one feasible placement in `st`. */
function hasValidGeradePlacement(st, g) {
  const pls = g.placements;
  for (let i = 0; i < pls.length; i++) {
    if (twoArmPlacementFeasible(st, pls[i])) return true;
  }
  return false;
}

/** Exact solver propagator for Geradeweg clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateGeradeClue(P, st, k, setEdge) {
  return propagateTwoArmClue(P, st, P.geradeweg[k], setEdge);
}

// ------------------------------------------------------------ Direct loop satisfaction checks

function isSingleGeradeSatisfied(P, e, g) {
  const { ed, nb } = P;
  const c4 = g.cell * 4;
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
  const l1 = drawnArmLen(ed, nb, e, g.cell, d1);
  const l2 = drawnArmLen(ed, nb, e, g.cell, d2);
  if ((d1 ^ 2) === d2) return (l1 + l2) === g.n;
  return l1 === g.n && l2 === g.n;
}

/** Return index of first Geradeweg clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedGerade(P, e) {
  if (!P.hasGeradeweg) return -1;
  for (let k = 0; k < P.geradeweg.length; k++) {
    if (!isSingleGeradeSatisfied(P, e, P.geradeweg[k])) return k;
  }
  return -1;
}

/** True if every Geradeweg clue on `P` is satisfied by the completed loop in `e`. */
function isGeradeSatisfied(P, e) {
  return firstUnsatisfiedGerade(P, e) < 0;
}

/** Return first Geradeweg clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedGeradeOnClose(P, st, closingEdge) {
  if (!P.hasGeradeweg) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedGerade(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function geradeContradiction(P, st) {
  if (!P.hasGeradeweg) return null;
  for (let k = 0; k < P.geradeweg.length; k++) {
    const g = P.geradeweg[k];
    if (!hasValidGeradePlacement(st, g)) return { kind: 'geradeweg', gwIdx: k, cell: g.cell, n: g.n };
  }
  return null;
}

// ------------------------------------------------------------ Live error states & Auto-X

/** Zero-false-positive live error & satisfied ('done') states for Geradeweg circles. */
export function geradeStates(P, marks) {
  if (!P.hasGeradeweg) return [];
  const e = marks.edges;
  const autoX = marks.autoE;
  const fakeSt = { e, cell: null };
  const { ed, nb } = P;
  return P.geradeweg.map((g) => {
    if (!hasValidGeradePlacement(fakeSt, g)) return 'bad';
    const c4 = g.cell * 4;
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
    const l1 = drawnArmLen(ed, nb, e, g.cell, d1);
    const l2 = drawnArmLen(ed, nb, e, g.cell, d2);
    const okLen = (d1 ^ 2) === d2 ? (l1 + l2 === g.n) : (l1 === g.n && l2 === g.n);
    if (okLen && isArmCapped(P, e, autoX, g.rayE, g.rayV, d1, l1) && isArmCapped(P, e, autoX, g.rayE, g.rayV, d2, l2)) {
      return 'done';
    }
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Geradeweg (zero spoilers):
 *   1. Edge directly between two adjacent Geradeweg clues with different numbers -> X.
 *   2. `n = 1` clue with 1 drawn edge -> opposite edge X + cap after 1 step X.
 *   3. Known turn (2 perpendicular drawn edges) -> cap at step `n` when `n` edges are drawn along an arm.
 *   4. Known straight (2 opposite drawn edges) whose drawn straight length already equals `n` -> both caps X.
 */
function autoXGerade(P, w, add) {
  if (!P.hasGeradeweg) return;
  const { ed, nb, geradeweg, geradeAtCell } = P;

  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    const c4 = g.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      const u = nb[c4 + d];
      const ok2 = geradeAtCell[u];
      if (ok2 >= 0 && geradeweg[ok2].n !== g.n) add(x);
      if (w[x] === 1) onDirs.push(d);
    }

    if (g.n === 1 && onDirs.length === 1) {
      const d = onDirs[0];
      const opp = ed[c4 + (d ^ 2)];
      if (opp >= 0) add(opp);
      if (g.rayE[d].length > 1) add(g.rayE[d][1]);
    } else if (onDirs.length === 2) {
      const [d1, d2] = onDirs;
      const l1 = drawnArmLen(ed, nb, w, g.cell, d1);
      const l2 = drawnArmLen(ed, nb, w, g.cell, d2);
      if ((d1 ^ 2) === d2) {
        if (l1 + l2 === g.n) {
          if (l1 < g.rayE[d1].length) add(g.rayE[d1][l1]);
          if (l2 < g.rayE[d2].length) add(g.rayE[d2][l2]);
        }
      } else {
        if (l1 === g.n && g.n < g.rayE[d1].length) add(g.rayE[d1][g.n]);
        if (l2 === g.n && g.n < g.rayE[d2].length) add(g.rayE[d2][g.n]);
      }
    }
  }
}

export const geradewegVariant = {
  id: 'geradeweg',
  name: 'Geradeweg',
  field: 'geradeweg',
  ruleFlag: 'geradeOnly',
  closeInfoKey: 'gwIdx',
  active: (P) => Boolean(P && P.hasGeradeweg),
  stateKey: 'geradeState',
  helpCardId: 'help-card-geradeweg',
  helpClause: 'visiting every Geradeweg square',
  guideAnchor: '#variant-geradeweg',
  hintClueLabel: 'the Geradeweg square',
  hasVertexClueAt: (P, i) => Boolean(P.hasGeradeweg && P.geradeAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasGeradeweg
    && (rule.startsWith('gerade') || (roles && roles.clue && roles.clue.some((i) => P.geradeAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-geradeweg',
    title: 'Geradeweg',
    icon: '📏',
    summaryMd: 'Every numbered square sits on an intersection that the single closed loop must visit. If the loop goes **straight through** a numbered `n`, that straight segment must have total length `n`. If the loop **turns 90°** at a numbered `n`, **both** orthogonal arms meeting at that corner must each have length `n` (so a `1` must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
    summaryHtml: 'Every numbered square sits on an intersection that the single closed loop must visit. If the loop goes <b>straight through</b> a numbered <code>n</code>, that straight segment must have total length <code>n</code>. If the loop <b>turns 90°</b> at a numbered <code>n</code>, <b>both</b> orthogonal arms meeting at that corner must each have length <code>n</code> (so a <code>1</code> must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
  },
  compile: compileGeradeweg,
  serialize: serializeGeradeweg,
  parseToken: parseGeradewegToken,
  symmetry: symmetryGeradeweg,
  rotateCW: rotateGeradewegCW,
  isSatisfied: isGeradeSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedGeradeOnClose,
  propagateClue: propagateGeradeClue,
  clueStates: geradeStates,
  autoX: autoXGerade,
  autoXIterative: false,
  requiredCells: (P) => P.geradeweg.map((g) => g.cell),
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.geradeweg?.length)) return null;
    return {
      id: 'geradeweg',
      cardId: 'help-card-geradeweg',
      icon: icon('<rect x="2.5" y="2.5" width="11" height="11" rx="2.4" fill="#fff" stroke="#111" stroke-width="1.5"/><text x="8" y="8.4" font-size="8.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">2</text>'),
      text: 'Straight segment length (both arms if turning)',
    };
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.geradeAtCell[i];
      const k2 = P.geradeAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && P.geradeweg[k1].n !== P.geradeweg[k2].n) return false;
    }
    return true;
  },
  auditLabel: 'Geradeweg circles',
  auditSeed: 67897,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seenG = new Set();
    const maxLen = Math.max(raw.rows, raw.cols) - 1;
    for (const g of raw.geradeweg || []) {
      if (!Number.isInteger(g.r) || !Number.isInteger(g.c) || g.r < 0 || g.r >= raw.rows || g.c < 0 || g.c >= raw.cols) {
        return 'geradeweg clue outside the board';
      }
      if (!Number.isInteger(g.n) || g.n < 1 || g.n > maxLen) return `bad geradeweg number ${g.n}`;
      const idx = g.r * raw.cols + g.c;
      if (seenG.has(idx)) return 'duplicate geradeweg clue';
      seenG.add(idx);
      if (allVoids.has(idx)) return 'geradeweg clue on void/castle cell';
      if (seenCircles.has(idx)) return 'geradeweg clue collides with circle clue';
    }
    return null;
  },
  badKeyPrefix: 'gw',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const h = S * 0.275;
    const rx = (S * 0.085).toFixed(2);
    for (let k = 0; k < P.geradeweg.length; k++) {
      const cl = P.geradeweg[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      const st = states[k] === 'bad' && show.has(`gw${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += `<rect class="gerade-circle${st}" x="${cx - h}" y="${cy - h}" width="${2 * h}" height="${2 * h}" rx="${rx}"/>`;
      g += `<text class="gerade-text${st}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const h = 0.28;
    for (const cl of P.geradeweg) {
      const fs = cl.n >= 10 ? 0.34 : 0.40;
      g += `<rect class="gerade-circle" x="${(cl.c - h).toFixed(3)}" y="${(cl.r - h).toFixed(3)}" width="${(2 * h).toFixed(3)}" height="${(2 * h).toFixed(3)}" rx="0.085" fill="#fff" stroke="${INK}" stroke-width="0.065"/>`;
      g += `<text class="gerade-text" x="${cl.c}" y="${cl.r}" font-size="${fs}" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">${cl.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const h = S * 0.275;
    const rx = (S * 0.085).toFixed(2);
    for (const cl of P.geradeweg) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      g += `<rect x="${cx - h}" y="${cy - h}" width="${2 * h}" height="${2 * h}" rx="${rx}" fill="#fffbeb" stroke="#b45309" stroke-width="2"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="#78350f" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
    }
    return g;
  },
};
