// Balance Loop constraint module (pure logic, no DOM).
//
// Rules: each clue is a white (`t: 'W'`, CSV `r:c:BW` or `r:c:BW<n>`) or black (`t: 'B'`,
// CSV `r:c:BB` or `r:c:BB<n>`) circle on a grid intersection `(r, c)`.
// The single closed loop must visit every circle (it may go straight through OR turn 90°).
// Measuring the two straight loop arms leaving the circle up to their first 90° turns (`l1, l2 >= 1`):
//   * White circle: equal arm lengths (`l1 === l2`). If numbered `n` (even, >= 2), `l1 = l2 = n / 2`.
//   * Black circle: unequal arm lengths (`l1 !== l2`). If numbered `n` (>= 3), `l1 + l2 === n`.

import { E_ON } from '../constants.js';
import {
  PERP_DIRS, buildVertexRays, drawnArmLen, buildTwoArmPlacement, twoArmPlacementFeasible,
  collectPlacementWatchEdges, buildEdgeWakeCSR, propagateTwoArmClue, isArmCapped,
} from './_segment_rays.js';

export const DIR_PAIRS = [[0, 2], [1, 3], [0, 1], [1, 2], [2, 3], [3, 0]];

/** True if edge `x` is in any Balance Loop clue's local watch neighborhood (used for lookahead frontier). */
export function isBalanceEdge(P, x) {
  return Boolean(P.hasBalance && P._eblOff && P._eblOff[x] < P._eblOff[x + 1]);
}

function balanceArmStaticOk(P, bl, d, len, otherLen, isStraight) {
  const { ed, balance, balanceAtCell } = P;
  const re = bl.rayE[d], rv = bl.rayV[d];
  if (len < 1 || len > re.length) return false;
  const segLen = isStraight ? len + otherLen : len;

  for (let s = 1; s < len; s++) {
    const u = rv[s];
    const k2 = balanceAtCell[u];
    if (k2 >= 0) {
      const other = balance[k2];
      const a = isStraight ? (len - s) : s;
      const b = segLen - a;
      if (other.n > 0 && other.n !== segLen) return false;
      if (other.t === 'W' && a !== b) return false;
      if (other.t === 'B' && a === b) return false;
    }
  }

  // Endpoint u = rv[len] must be able to turn 90° (at least one perpendicular exit on board)
  const end = rv[len];
  const [p0, p1] = PERP_DIRS[d];
  if (ed[end * 4 + p0] < 0 && ed[end * 4 + p1] < 0) return false;
  const ke = balanceAtCell[end];
  if (ke >= 0) {
    const other = balance[ke];
    if (other.t === 'W' && other.n > 0 && other.n !== 2 * segLen) return false;
    if (other.t === 'B' && other.n > 0 && (other.n <= segLen || other.n === 2 * segLen)) return false;
  }
  return true;
}

function buildBalancePlacements(P, bl) {
  const placements = [];
  for (let pi = 0; pi < DIR_PAIRS.length; pi++) {
    const [d1, d2] = DIR_PAIRS[pi];
    const isStraight = (d1 ^ 2) === d2;
    const kind = isStraight ? (d1 === 0 ? 'V' : 'H') : 'C';
    const max1 = bl.rayE[d1].length;
    const max2 = bl.rayE[d2].length;
    if (max1 < 1 || max2 < 1) continue;

    const tryPush = (l1, l2) => {
      if (!balanceArmStaticOk(P, bl, d1, l1, l2, isStraight)) return;
      if (!balanceArmStaticOk(P, bl, d2, l2, l1, isStraight)) return;
      const pl = buildTwoArmPlacement(P, bl.rayE, bl.rayV, kind, d1, l1, d2, l2);
      if (pl) placements.push(pl);
    };

    if (bl.t === 'W') {
      if (bl.n > 0) {
        if ((bl.n & 1) !== 0) continue;
        const h = bl.n >> 1;
        if (h < 1 || h > max1 || h > max2) continue;
        tryPush(h, h);
      } else {
        const hi = Math.min(max1, max2);
        for (let len = 1; len <= hi; len++) tryPush(len, len);
      }
    } else if (bl.n > 0) {
      const lim1 = Math.min(max1, bl.n - 1);
      for (let l1 = 1; l1 <= lim1; l1++) {
        const l2 = bl.n - l1;
        if (l2 < 1 || l2 > max2 || l1 === l2) continue;
        tryPush(l1, l2);
      }
    } else {
      for (let l1 = 1; l1 <= max1; l1++) {
        for (let l2 = 1; l2 <= max2; l2++) {
          if (l1 === l2) continue;
          tryPush(l1, l2);
        }
      }
    }
  }
  return placements;
}

/** Attach compiled Balance Loop structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileBalance(compiled, raw) {
  const { N, cols, numEdges, isVoid } = compiled;
  const rawList = raw.balance || [];
  const balance = [];
  const balanceAtCell = new Int32Array(N).fill(-1);

  const maxSteps = Math.max(compiled.rows, compiled.cols);
  for (let i = 0; i < rawList.length; i++) {
    const b = rawList[i];
    if (b.r < 0 || b.r >= compiled.rows || b.c < 0 || b.c >= cols) {
      throw new Error(`Balance Loop clue out of bounds at (${b.r},${b.c})`);
    }
    if (b.t !== 'W' && b.t !== 'B') {
      throw new Error(`Invalid Balance Loop type "${b.t}" at (${b.r},${b.c})`);
    }
    const nVal = b.n || 0;
    if (!Number.isInteger(nVal) || nVal < 0 || nVal === 1) {
      throw new Error(`Invalid Balance Loop number ${b.n} at (${b.r},${b.c})`);
    }
    const cell = b.r * cols + b.c;
    if (isVoid[cell]) throw new Error(`Balance Loop clue on void cell (${b.r},${b.c})`);
    if (balanceAtCell[cell] >= 0) throw new Error(`Duplicate Balance Loop clue at (${b.r},${b.c})`);
    const { rayE, rayV } = buildVertexRays(compiled, cell, maxSteps);
    const idx = balance.length;
    balanceAtCell[cell] = idx;
    balance.push({
      r: b.r,
      c: b.c,
      t: b.t,
      n: nVal,
      cell,
      rayE,
      rayV,
      placements: [],
      watchEdges: [],
    });
  }

  compiled.balance = balance;
  compiled.hasBalance = balance.length > 0;
  compiled.balanceAtCell = balanceAtCell;
  let impossible = false;

  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    bl.placements = buildBalancePlacements(compiled, bl);
    if (bl.placements.length === 0) impossible = true;
    bl.watchEdges = collectPlacementWatchEdges(bl.rayE, bl.placements);
  }
  compiled.balanceImpossible = impossible;

  if (balance.length > 0) {
    const { off, data } = buildEdgeWakeCSR(numEdges, compiled.edgeA, balance);
    compiled._eblOff = off;
    compiled._eblData = data;
  } else {
    compiled._eblOff = null;
    compiled._eblData = null;
  }
}

function serializeBalance(p, parts) {
  for (const b of p.balance || []) parts.push(`${b.r}:${b.c}:B${b.t}${b.n > 0 ? b.n : ''}`);
}

function parseBalanceToken(r, c, tag, acc) {
  if (!/^B[WB](\d+)?$/.test(tag)) return false;
  const t = tag[1];
  const n = tag.length > 2 ? parseInt(tag.slice(2), 10) : 0;
  if (tag.length > 2 && (!Number.isInteger(n) || n < 2)) return false;
  acc.balance.push({ r, c, t, n });
  return true;
}

function symmetryBalance(p, swap, flipR, flipC) {
  const list = p.balance || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|BL:' + list.map((b) => {
    let r = b.r, c = b.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${b.t}${b.n || ''}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

function rotateBalanceCW(P) {
  const R = P.rows;
  return (P.balance || []).map((b) => ({ r: b.c, c: R - 1 - b.r, t: b.t, n: b.n || 0 }));
}

function armsSatisfyBalance(bl, l1, l2) {
  if (l1 < 1 || l2 < 1) return false;
  if (bl.t === 'W' && l1 !== l2) return false;
  if (bl.t === 'B' && l1 === l2) return false;
  if (bl.n > 0 && l1 + l2 !== bl.n) return false;
  return true;
}

function isSingleBalanceSatisfied(P, e, bl) {
  const { ed, nb } = P;
  const c4 = bl.cell * 4;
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
  const l1 = drawnArmLen(ed, nb, e, bl.cell, d1);
  const l2 = drawnArmLen(ed, nb, e, bl.cell, d2);
  return armsSatisfyBalance(bl, l1, l2);
}

/** Return index of first Balance Loop clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedBalance(P, e) {
  if (!P.hasBalance) return -1;
  for (let k = 0; k < P.balance.length; k++) {
    if (!isSingleBalanceSatisfied(P, e, P.balance[k])) return k;
  }
  return -1;
}

/** Verify all Balance Loop clues are satisfied on a closed loop `edgeArr` (`1` / `E_ON` = on). */
function isBalanceSatisfied(P, edgeArr) {
  return firstUnsatisfiedBalance(P, edgeArr) < 0;
}

/** Return first Balance Loop clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedBalanceOnClose(P, st, closingEdge) {
  if (!P.hasBalance) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedBalance(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Exact placement-intersection propagator for Balance Loop clue `k`. */
export function propagateBalanceClue(P, st, k, setEdge) {
  return propagateTwoArmClue(P, st, P.balance[k], setEdge);
}

/** Fast contradiction check for Balance Loop clues (used by `js/imagine.js`). */
export function balanceContradiction(P, st) {
  if (!P.hasBalance) return null;
  const { balance } = P;
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    let any = false;
    for (let pi = 0; pi < bl.placements.length; pi++) {
      if (twoArmPlacementFeasible(st, bl.placements[pi])) { any = true; break; }
    }
    if (!any) return { kind: 'balance', blIdx: k, cell: bl.cell, t: bl.t, n: bl.n };
  }
  return null;
}

/**
 * Live Balance Loop clue states from player marks alone (zero false positives):
 *   - `'bad'` when no valid Balance Loop placement remains consistent with the player's marks.
 *   - `'done'` when 2 drawn arms are both capped and satisfy the clue's equal/unequal & sum rule.
 */
export function balanceStates(P, marks) {
  if (!P.hasBalance) return [];
  const { ed, nb, balance } = P;
  const e = marks.edges;
  const autoX = marks.autoE;
  const fakeSt = { e };

  return balance.map((bl) => {
    const c4 = bl.cell * 4;
    let onCnt = 0, openCnt = 0, d1 = -1, d2 = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) {
        if (onCnt === 0) d1 = d;
        else if (onCnt === 1) d2 = d;
        onCnt++;
        openCnt++;
      } else if (e[x] === 0) {
        openCnt++;
      }
    }
    if (onCnt > 2 || openCnt < 2) return 'bad';
    let any = false;
    for (let pi = 0; pi < bl.placements.length; pi++) {
      if (twoArmPlacementFeasible(fakeSt, bl.placements[pi])) { any = true; break; }
    }
    if (!any) return 'bad';
    if (onCnt !== 2) return '';
    const l1 = drawnArmLen(ed, nb, e, bl.cell, d1);
    const l2 = drawnArmLen(ed, nb, e, bl.cell, d2);
    if (armsSatisfyBalance(bl, l1, l2)
      && isArmCapped(P, e, autoX, bl.rayE, bl.rayV, d1, l1)
      && isArmCapped(P, e, autoX, bl.rayE, bl.rayV, d2, l2)) {
      return 'done';
    }
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Balance Loop (zero spoilers):
 *   1. White numbered `n` (`h = n / 2`): any drawn arm reaching length `h` caps immediately at `rayE[d][h]`.
 *   2. White unnumbered with 2 drawn arms: if one arm is already capped at `l` and the other reaches `l`, cap it too.
 *   3. Black numbered `n`: if 1 arm reaches `n - 1`, cap it; if 2 drawn arms sum to `n` (`l1 !== l2`), cap both ends.
 */
function autoXBalance(P, w, add) {
  if (!P.hasBalance) return false;
  const { ed, nb, balance } = P;
  let changed = false;
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    const c4 = bl.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && w[x] === 1) onDirs.push(d);
    }
    if (!onDirs.length) continue;

    if (bl.t === 'W') {
      if (bl.n > 0) {
        const h = bl.n >> 1;
        for (let i = 0; i < onDirs.length; i++) {
          const d = onDirs[i];
          if (drawnArmLen(ed, nb, w, bl.cell, d) === h && h < bl.rayE[d].length && add(bl.rayE[d][h])) changed = true;
        }
      } else if (onDirs.length === 2) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, bl.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, bl.cell, d2);
        if (l1 === l2) {
          const c1 = isArmCapped(P, w, null, bl.rayE, bl.rayV, d1, l1);
          const c2 = isArmCapped(P, w, null, bl.rayE, bl.rayV, d2, l2);
          if (c1 && !c2 && l2 < bl.rayE[d2].length && add(bl.rayE[d2][l2])) changed = true;
          if (c2 && !c1 && l1 < bl.rayE[d1].length && add(bl.rayE[d1][l1])) changed = true;
        }
      }
    } else if (bl.n > 0) {
      for (let i = 0; i < onDirs.length; i++) {
        const d = onDirs[i];
        if (drawnArmLen(ed, nb, w, bl.cell, d) === bl.n - 1 && bl.n - 1 < bl.rayE[d].length && add(bl.rayE[d][bl.n - 1])) {
          changed = true;
        }
      }
      if (onDirs.length === 2) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, bl.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, bl.cell, d2);
        if (l1 + l2 === bl.n && l1 !== l2) {
          if (l1 < bl.rayE[d1].length && add(bl.rayE[d1][l1])) changed = true;
          if (l2 < bl.rayE[d2].length && add(bl.rayE[d2][l2])) changed = true;
        }
      }
    }
  }
  return changed;
}

export const balanceVariant = {
  id: 'balance',
  name: 'Balance Loop',
  field: 'balance',
  ruleFlag: 'balanceOnly',
  closeInfoKey: 'blIdx',
  active: (P) => Boolean(P && P.hasBalance),
  stateKey: 'balanceState',
  helpCardId: 'help-card-balance-white',
  helpCardIds: ['help-card-balance-white', 'help-card-balance-black'],
  helpClause: 'visiting every Balance Loop hexagon',
  guideAnchor: '#variant-balance',
  hintClueLabel: 'the Balance Loop hexagon',
  hasVertexClueAt: (P, i) => Boolean(P.hasBalance && P.balanceAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasBalance
    && (rule.startsWith('balance') || (roles && roles.clue && roles.clue.some((i) => P.balanceAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-balance',
    title: 'Balance Loop',
    icon: '⚖️',
    summaryMd: 'Every hexagon sits on an intersection that the single closed loop must visit (going straight through **or** turning 90°). At **white hexagons**, the two straight loop arms leaving the hexagon up to their first turns must have **equal length**; at **dark hexagons**, those two arms must have **unequal length**. A number inside a hexagon gives the **sum of both arm lengths** (blank hexagons allow any valid lengths).',
    summaryHtml: 'Every hexagon sits on an intersection that the single closed loop must visit (going straight through <b>or</b> turning 90°). At <b>white hexagons</b>, the two straight loop arms leaving the hexagon up to their first turns must have <b>equal length</b>; at <b>dark hexagons</b>, those two arms must have <b>unequal length</b>. A number inside a hexagon gives the <b>sum of both arm lengths</b> (blank hexagons allow any valid lengths).',
  },
  compile: compileBalance,
  serialize: serializeBalance,
  parseToken: parseBalanceToken,
  symmetry: symmetryBalance,
  rotateCW: rotateBalanceCW,
  isSatisfied: isBalanceSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedBalanceOnClose,
  propagateClue: propagateBalanceClue,
  clueStates: balanceStates,
  autoX: autoXBalance,
  autoXIterative: true,
  requiredCells: (P) => P.balance.map((b) => b.cell),
  printLegend(puzzles, icon) {
    const hasW = puzzles.some((p) => p && p.balance?.some((b) => b.t === 'W'));
    const hasB = puzzles.some((p) => p && p.balance?.some((b) => b.t === 'B'));
    if (!hasW && !hasB) return null;
    const out = [];
    if (hasW) {
      out.push({
        id: 'balance-white',
        cardId: 'help-card-balance-white',
        icon: icon('<polygon points="1.8,8 4.9,2.6 11.1,2.6 14.2,8 11.1,13.4 4.9,13.4" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7.2" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">4</text>'),
        text: 'Equal arms (straight or turn; number = sum)',
      });
    }
    if (hasB) {
      out.push({
        id: 'balance-black',
        cardId: 'help-card-balance-black',
        icon: icon('<polygon points="1.8,8 4.9,2.6 11.1,2.6 14.2,8 11.1,13.4 4.9,13.4" fill="#111" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7.2" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">5</text>'),
        text: 'Unequal arms (straight or turn; number = sum)',
      });
    }
    return out;
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.balanceAtCell[i];
      const k2 = P.balanceAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && (P.balance[k1].t !== P.balance[k2].t || P.balance[k1].n !== P.balance[k2].n)) return false;
    }
    return true;
  },
  auditLabel: 'Balance Loop circles',
  auditSeed: 89123,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seen = new Set();
    const maxSum = (raw.rows - 1) + (raw.cols - 1);
    for (const bl of raw.balance || []) {
      if (bl.t !== 'W' && bl.t !== 'B') return `bad balance type "${bl.t}"`;
      if (!Number.isInteger(bl.r) || !Number.isInteger(bl.c) || bl.r < 0 || bl.r >= raw.rows || bl.c < 0 || bl.c >= raw.cols) {
        return 'balance clue outside the board';
      }
      const n = bl.n || 0;
      if (!Number.isInteger(n) || n < 0 || n > maxSum) return `bad balance number ${bl.t}${n}`;
      if (n > 0) {
        if (bl.t === 'W' && (n < 2 || (n & 1) !== 0)) return `white balance number must be even >= 2, got ${n}`;
        if (bl.t === 'B' && n < 3) return `black balance number must be >= 3, got ${n}`;
      }
      const idx = bl.r * raw.cols + bl.c;
      if (seen.has(idx)) return 'duplicate balance clue';
      seen.add(idx);
      if (allVoids.has(idx)) return 'balance clue on void/castle cell';
      if (seenCircles.has(idx)) return 'balance clue collides with circle clue';
    }
    return null;
  },
  badKeyPrefix: 'bl',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const rx = S * 0.325;
    const hx = rx * 0.5;
    const ry = rx * 0.866;
    for (let k = 0; k < P.balance.length; k++) {
      const cl = P.balance[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const kind = cl.t === 'W' ? 'w' : 'b';
      const st = states[k] === 'bad' && show.has(`bl${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const pts = `${(cx - rx).toFixed(1)},${cy.toFixed(1)} ${(cx - hx).toFixed(1)},${(cy - ry).toFixed(1)} ${(cx + hx).toFixed(1)},${(cy - ry).toFixed(1)} ${(cx + rx).toFixed(1)},${cy.toFixed(1)} ${(cx + hx).toFixed(1)},${(cy + ry).toFixed(1)} ${(cx - hx).toFixed(1)},${(cy + ry).toFixed(1)}`;
      g += `<polygon class="balance-${kind}${st}" points="${pts}"/>`;
      if (cl.n > 0) {
        const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
        g += `<text class="balance-text-${kind}${st}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
      }
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const rx = 0.33, hx = 0.165, ry = 0.286;
    for (const cl of P.balance) {
      const fill = cl.t === 'W' ? '#fff' : INK;
      const textFill = cl.t === 'W' ? INK : '#fff';
      const pts = `${(cl.c - rx).toFixed(3)},${cl.r} ${(cl.c - hx).toFixed(3)},${(cl.r - ry).toFixed(3)} ${(cl.c + hx).toFixed(3)},${(cl.r - ry).toFixed(3)} ${(cl.c + rx).toFixed(3)},${cl.r} ${(cl.c + hx).toFixed(3)},${(cl.r + ry).toFixed(3)} ${(cl.c - hx).toFixed(3)},${(cl.r + ry).toFixed(3)}`;
      g += `<polygon class="balance-circle" points="${pts}" fill="${fill}" stroke="${INK}" stroke-width="0.065" stroke-linejoin="round"/>`;
      if (cl.n > 0) {
        const fs = cl.n >= 10 ? 0.33 : 0.39;
        g += `<text class="balance-text" x="${cl.c}" y="${cl.r}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central">${cl.n}</text>`;
      }
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const rx = S * 0.325;
    const hx = rx * 0.5;
    const ry = rx * 0.866;
    for (const cl of P.balance) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fill = cl.t === 'W' ? '#eef2ff' : '#172554';
      const stroke = cl.t === 'W' ? '#1e3a8a' : '#172554';
      const textFill = cl.t === 'W' ? '#1e3a8a' : '#ffffff';
      const pts = `${(cx - rx).toFixed(1)},${cy.toFixed(1)} ${(cx - hx).toFixed(1)},${(cy - ry).toFixed(1)} ${(cx + hx).toFixed(1)},${(cy - ry).toFixed(1)} ${(cx + rx).toFixed(1)},${cy.toFixed(1)} ${(cx + hx).toFixed(1)},${(cy + ry).toFixed(1)} ${(cx - hx).toFixed(1)},${(cy + ry).toFixed(1)}`;
      g += `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>`;
      if (cl.n > 0) {
        const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
        g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
      }
    }
    return g;
  },
};
