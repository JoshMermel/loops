// Balance Loop constraint module (pure logic, no DOM).
//
// Rules: each clue is a white (`t: 'W'`, CSV `r:c:BW` or `r:c:BW<n>`) or black (`t: 'B'`,
// CSV `r:c:BB` or `r:c:BB<n>`) circle on a grid intersection `(r, c)`.
// The single closed loop must visit every circle (it may go straight through OR turn 90°).
// Measuring the two straight loop arms leaving the circle up to their first 90° turns (`l1, l2 >= 1`):
//   * White circle: equal arm lengths (`l1 === l2`). If numbered `n` (even, >= 2), `l1 = l2 = n / 2`.
//   * Black circle: unequal arm lengths (`l1 !== l2`). If numbered `n` (>= 3), `l1 + l2 === n`.

import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF, LOOP } from '../constants.js';
import { onComponents, onCount } from '../topology.js';
import {
  DIR_WORD, PERP_DIRS,
  buildVertexRays, drawnArmLen, buildTwoArmPlacement, twoArmPlacementFeasible,
  collectPlacementWatchEdges, buildEdgeWakeCSR, propagateTwoArmClue, intersectTwoArmClue,
  classifyTwoArmMoves, preferRayCaps, isArmCapped, summarizeTwoArmBounds, formatChainEdgeSets,
  findTwoArmPair, describeTwoArmPairForced, findTwoArmEndConflict,
  collectTwoArmLayouts, formatTwoArmLayouts,
} from './_segment_rays.js';

const DIR_PAIRS = [[0, 2], [1, 3], [0, 1], [1, 2], [2, 3], [3, 0]];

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

// ------------------------------------------------------------ Human-style Balance Loop rules

/**
 * Direct straight-line maximum reach along ray `d` from Balance Loop clue `bl`,
 * stopping only at immediately visible obstacles: board edges, X marks, OFF cells,
 * or vertices that already have a perpendicular segment ON.
 */
function directArmReach(P, st, bl, d) {
  const { ed } = P;
  const e = st.e;
  const re = bl.rayE[d], rv = bl.rayV[d];
  const [p0, p1] = PERP_DIRS[d];
  const cap = bl.n > 0
    ? Math.min(re.length, bl.t === 'W' ? (bl.n >> 1) : (bl.n - 1))
    : re.length;
  let reach = 0;
  for (let s = 0; s < cap; s++) {
    const x = re[s];
    const u = rv[s + 1];
    if (e[x] === E_OFF || st.cell[u] === CELL_OFF) break;
    if (s >= 1) {
      const prev = rv[s];
      const p4 = prev * 4;
      if ((ed[p4 + p0] >= 0 && e[ed[p4 + p0]] === E_ON) || (ed[p4 + p1] >= 0 && e[ed[p4 + p1]] === E_ON)) break;
    }
    reach = s + 1;
  }
  return reach;
}

/**
 * Beginner (weight 3): Numbered white Balance Loop `n` (`h = n / 2`):
 *   - Any exit whose direct straight-line reach < `h` is crossed out (`E_OFF`).
 *   - Any already-drawn exit extends to exact length `h` (`E_ON`) and caps at `h` (`E_OFF`).
 */
export function findBalanceWhiteHalf(P, st) {
  if (!P.hasBalance) return [];
  const { ed, balance } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    if (bl.t !== 'W' || bl.n <= 0 || (bl.n & 1) !== 0) continue;
    const h = bl.n >> 1;
    const c4 = bl.cell * 4;
    const sets = [];
    const blockedDirs = [];
    const extDirs = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    for (let d = 0; d < 4; d++) {
      const x0 = ed[c4 + d];
      if (x0 < 0 || e[x0] === E_OFF) continue;
      if (e[x0] === E_ON) {
        const before = sets.length;
        for (let s = 1; s < h; s++) pushUnique(bl.rayE[d][s], E_ON);
        if (h < bl.rayE[d].length) pushUnique(bl.rayE[d][h], E_OFF);
        if (sets.length > before) extDirs.push(d);
      } else {
        const r = directArmReach(P, st, bl, d);
        if (r < h) {
          pushUnique(x0, E_OFF);
          blockedDirs.push(d);
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { blIdx: k, cell: bl.cell, n: bl.n, h, blockedDirs, extDirs } });
    }
  }
  return out;
}

/**
 * Beginner (weight 5, after deadEnd/forcedExits): Black Balance Loop circle (numbered `n` or blank):
 *   - Blocks any exit `d` that cannot form a valid unequal pair with any other open exit (using direct reach).
 *   - Draws any exit `d` that is required by every valid direct-reach pair of open exits
 *     (e.g. a border black 6 whose two border arms can't sum to 6 must go inward).
 */
export function findBalanceNoRoom(P, st) {
  if (!P.hasBalance) return [];
  const { ed, balance } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    if (bl.t !== 'B') continue;
    const c4 = bl.cell * 4;
    const open = [];
    const reach = [0, 0, 0, 0];
    let onMask = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] !== E_OFF) {
        open.push(d);
        reach[d] = directArmReach(P, st, bl, d);
        if (e[x] === E_ON) onMask |= (1 << d);
      }
    }
    if (open.length < 3) continue;

    const pairOk = (a, b) => {
      const rA = reach[a], rB = reach[b];
      if (rA < 1 || rB < 1) return false;
      if (bl.n === 0) return !(rA === 1 && rB === 1);
      if (rA + rB < bl.n) return false;
      const lo = Math.max(1, bl.n - rB);
      const hi = Math.min(rA, bl.n - 1);
      return lo < hi || (lo === hi && 2 * lo !== bl.n);
    };

    let anyValid = false;
    let usedMask = 0;
    let commonMask = 15;
    for (let i = 0; i < open.length; i++) {
      for (let j = i + 1; j < open.length; j++) {
        const a = open[i], b = open[j];
        const pm = (1 << a) | (1 << b);
        if ((onMask & ~pm) !== 0) continue;
        if (!pairOk(a, b)) continue;
        anyValid = true;
        usedMask |= pm;
        commonMask &= pm;
      }
    }
    if (!anyValid) continue;

    const sets = [];
    const blockedDirs = [];
    const forcedDirs = [];
    for (let i = 0; i < open.length; i++) {
      const d = open[i];
      const x = ed[c4 + d];
      if (e[x] !== E_UNKNOWN) continue;
      if ((usedMask & (1 << d)) === 0) {
        sets.push(['e', x, E_OFF]);
        blockedDirs.push(d);
      } else if ((commonMask & (1 << d)) !== 0) {
        sets.push(['e', x, E_ON]);
        forcedDirs.push(d);
      }
    }
    if (sets.length) {
      out.push({ sets, info: { blIdx: k, cell: bl.cell, n: bl.n, blockedDirs, forcedDirs } });
    }
  }
  return out;
}

/**
 * Beginner (weight 5): Unnumbered white Balance Loop circle:
 *   - With 2 drawn arms: the shorter arm must extend to match the longer drawn arm; if one arm
 *     is already capped at `l` and the other reaches `l`, cap the other arm at `l` too.
 *   - With 1 drawn arm of length `l1`: any unknown exit whose direct reach < `l1` cannot match `l1` (cross it out).
 */
export function findBalanceWhiteMatch(P, st) {
  if (!P.hasBalance) return [];
  const { ed, nb, balance } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    if (bl.t !== 'W' || bl.n > 0) continue;
    const c4 = bl.cell * 4;
    let d1 = -1, d2 = -1, cntOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (cntOn === 0) d1 = d;
        else if (cntOn === 1) d2 = d;
        cntOn++;
      }
    }
    if (cntOn !== 1 && cntOn !== 2) continue;

    const sets = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    if (cntOn === 1) {
      const l1 = drawnArmLen(ed, nb, e, bl.cell, d1);
      const blockedDirs = [];
      for (let d = 0; d < 4; d++) {
        if (d === d1) continue;
        const x = ed[c4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN) continue;
        if (directArmReach(P, st, bl, d) < l1) {
          pushUnique(x, E_OFF);
          blockedDirs.push(d);
        }
      }
      if (sets.length) {
        out.push({ sets, info: { blIdx: k, cell: bl.cell, mode: 'block', d1, len: l1, blockedDirs } });
      }
    } else {
      const l1 = drawnArmLen(ed, nb, e, bl.cell, d1);
      const l2 = drawnArmLen(ed, nb, e, bl.cell, d2);
      const r1 = directArmReach(P, st, bl, d1);
      const r2 = directArmReach(P, st, bl, d2);
      if (l1 > l2 && r2 >= l1) {
        for (let s = l2; s < l1; s++) pushUnique(bl.rayE[d2][s], E_ON);
        if (r1 === l1 && l1 < bl.rayE[d2].length) pushUnique(bl.rayE[d2][l1], E_OFF);
        if (sets.length) {
          out.push({ sets, info: { blIdx: k, cell: bl.cell, mode: 'extend', fromDir: d1, toDir: d2, len: l1 } });
          continue;
        }
      }
      if (l2 > l1 && r1 >= l2) {
        for (let s = l1; s < l2; s++) pushUnique(bl.rayE[d1][s], E_ON);
        if (r2 === l2 && l2 < bl.rayE[d1].length) pushUnique(bl.rayE[d1][l2], E_OFF);
        if (sets.length) {
          out.push({ sets, info: { blIdx: k, cell: bl.cell, mode: 'extend', fromDir: d2, toDir: d1, len: l2 } });
          continue;
        }
      }
      if (l1 === l2) {
        if (r1 === l1 && l2 < bl.rayE[d2].length) pushUnique(bl.rayE[d2][l2], E_OFF);
        if (r2 === l2 && l1 < bl.rayE[d1].length) pushUnique(bl.rayE[d1][l1], E_OFF);
        if (sets.length) {
          out.push({ sets, info: { blIdx: k, cell: bl.cell, mode: 'cap', d1, d2, len: l1 } });
        }
      }
    }
  }
  return out;
}

/**
 * Beginner (weight 5): Black Balance Loop circle with 1 or 2 drawn arms:
 *   - Unnumbered black with 2 drawn arms: if one arm is capped at `l` (`r === l`) and the other
 *     arm currently has length `l`, the other arm must extend past `l` so the arms stay unequal.
 *   - Numbered black `n`: direct-reach minimum extensions (accounting for `l1 !== l2` when `n` is even)
 *     and exact-length caps (`l1 + l2 === n` or `l1 === n - 1`).
 */
export function findBalanceBlackSpan(P, st) {
  if (!P.hasBalance) return [];
  const { ed, nb, balance } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    if (bl.t !== 'B') continue;
    const c4 = bl.cell * 4;
    let d1 = -1, d2 = -1, cntOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (cntOn === 0) d1 = d;
        else if (cntOn === 1) d2 = d;
        cntOn++;
      }
    }
    if (cntOn !== 1 && cntOn !== 2) continue;

    const sets = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    if (bl.n === 0) {
      if (cntOn !== 2) continue;
      const l1 = drawnArmLen(ed, nb, e, bl.cell, d1);
      const l2 = drawnArmLen(ed, nb, e, bl.cell, d2);
      const r1 = directArmReach(P, st, bl, d1);
      const r2 = directArmReach(P, st, bl, d2);
      if (l1 === l2) {
        if (r1 === l1 && l2 < bl.rayE[d2].length && r2 > l2) {
          pushUnique(bl.rayE[d2][l2], E_ON);
          if (sets.length) {
            out.push({ sets, info: { blIdx: k, cell: bl.cell, n: 0, mode: 'unequal', cappedDir: d1, extDir: d2, len: l1 } });
            continue;
          }
        }
        if (r2 === l2 && l1 < bl.rayE[d1].length && r1 > l1) {
          pushUnique(bl.rayE[d1][l1], E_ON);
          if (sets.length) {
            out.push({ sets, info: { blIdx: k, cell: bl.cell, n: 0, mode: 'unequal', cappedDir: d2, extDir: d1, len: l2 } });
            continue;
          }
        }
      }
      continue;
    }

    // Numbered black `n`
    const r1 = directArmReach(P, st, bl, d1);
    let r2 = 0;
    if (cntOn === 2) {
      r2 = directArmReach(P, st, bl, d2);
    } else {
      for (let d = 0; d < 4; d++) {
        if (d === d1) continue;
        const x = ed[c4 + d];
        if (x >= 0 && e[x] !== E_OFF) r2 = Math.max(r2, directArmReach(P, st, bl, d));
      }
    }
    if (r1 + r2 < bl.n) continue;

    // Effective max for arm B when n is even and rB === n/2: arm B cannot stop at n/2 (would force lA === lB)
    const effMax = (r) => ((bl.n & 1) === 0 && r === (bl.n >> 1) ? r - 1 : r);
    const effR2 = effMax(r2);
    const effR1 = effMax(r1);
    if (effR2 < 1 || (cntOn === 2 && effR1 < 1)) continue;

    const l1 = drawnArmLen(ed, nb, e, bl.cell, d1);
    const l2 = cntOn === 2 ? drawnArmLen(ed, nb, e, bl.cell, d2) : 0;
    const minL1 = Math.max(1, bl.n - effR2);
    const minL2 = cntOn === 2 ? Math.max(1, bl.n - effR1) : 0;

    let mode = 'cap';
    let boundDir = -1, boundMax = 0, extDir = -1, extMin = 0;
    for (let s = 0; s < minL1; s++) {
      const before = sets.length;
      pushUnique(bl.rayE[d1][s], E_ON);
      if (sets.length > before) { mode = 'reach'; boundDir = d2; boundMax = effR2; extDir = d1; extMin = minL1; }
    }
    if (cntOn === 2) {
      for (let s = 0; s < minL2; s++) {
        const before = sets.length;
        pushUnique(bl.rayE[d2][s], E_ON);
        if (sets.length > before && mode !== 'reach') { mode = 'reach'; boundDir = d1; boundMax = effR1; extDir = d2; extMin = minL2; }
      }
      if (l1 >= 1 && l2 >= 1 && l1 + l2 === bl.n && l1 !== l2) {
        if (l1 < bl.rayE[d1].length) pushUnique(bl.rayE[d1][l1], E_OFF);
        if (l2 < bl.rayE[d2].length) pushUnique(bl.rayE[d2][l2], E_OFF);
      } else {
        if ((l1 === bl.n - 1 || l1 === effR1) && l1 < bl.rayE[d1].length) pushUnique(bl.rayE[d1][l1], E_OFF);
        if ((l2 === bl.n - 1 || l2 === effR2) && l2 < bl.rayE[d2].length) pushUnique(bl.rayE[d2][l2], E_OFF);
      }
    } else if ((l1 === bl.n - 1 || l1 === effR1) && l1 < bl.rayE[d1].length) {
      pushUnique(bl.rayE[d1][l1], E_OFF);
    }

    if (sets.length) {
      out.push({ sets, info: { blIdx: k, cell: bl.cell, n: bl.n, d1, d2, mode, boundDir, boundMax, extDir, extMin } });
    }
  }
  return out;
}

function scanBalanceAll(P, st, opts) {
  const sc = opts && opts.stepCache;
  if (sc && sc.balanceScan) return sc.balanceScan;
  const rows = [];
  for (let k = 0; k < P.balance.length; k++) {
    const bl = P.balance[k];
    const res = intersectTwoArmClue(P, st, bl);
    if (res.count === 0 || !res.sets.length) continue;
    const emit = preferRayCaps(bl, res.sets);
    const mv = classifyTwoArmMoves(P, st, bl, emit);
    rows.push({ k, bl, ...res, emit, mv });
  }
  if (sc) sc.balanceScan = rows;
  return rows;
}

function findBalanceByKind(P, st, kind, opts) {
  if (!P.hasBalance) return [];
  const fast = Boolean(opts && opts.fast);
  const rows = scanBalanceAll(P, st, opts);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const { k, bl, count, hasH, hasV, hasC, emit, mv } = rows[i];
    if (kind === 'noPartner') {
      if (mv.incOffDirs.length > 0 && mv.incOnDirs.length === 0) {
        const d0 = mv.incOffDirs[0];
        const dirMax = fast ? 0 : summarizeTwoArmBounds(P, st, bl).dirReach[d0];
        out.push({ sets: emit, info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, blockedDirs: mv.incOffDirs, dirMax, count } });
      }
    } else if (kind === 'mustTurn') {
      if (hasC && !hasH && !hasV && mv.incOnDirs.length > 0) {
        out.push({ sets: emit, info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, dirs: mv.incOnDirs, count } });
      }
    } else if (kind === 'armCap') {
      if (mv.incOnDirs.length === 0 && mv.incOffDirs.length === 0 && mv.rayOffDirs.length > 0 && mv.rayOnDirs.length === 0) {
        const d0 = mv.rayOffDirs[0];
        const armMax = fast ? 0 : summarizeTwoArmBounds(P, st, bl).maxLen[d0];
        out.push({ sets: emit, info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, dirs: mv.rayOffDirs, armMax, count } });
      }
    } else if (kind === 'sharedExit') {
      if (mv.incOnDirs.length > 0 && !(hasC && !hasH && !hasV)) {
        out.push({ sets: emit, info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, dirs: mv.incOnDirs, mustStraight: !hasC && (hasH || hasV), axis: hasV ? 'v' : 'h', count } });
      }
    } else if (kind === 'minSpan') {
      if (mv.incOnDirs.length === 0 && mv.incOffDirs.length === 0 && (mv.rayOnDirs.length > 0 || mv.hasMidStraight)) {
        const d0 = mv.rayOnDirs.length ? mv.rayOnDirs[0] : -1;
        let armMin = 0, otherMax = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, bl);
          armMin = d0 >= 0 ? b.minLen[d0] : 0;
          if (d0 >= 0) {
            for (let d = 0; d < 4; d++) if (d !== d0 && b.maxLen[d] > otherMax) otherMax = b.maxLen[d];
          }
        }
        out.push({ sets: emit, info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, dirs: mv.rayOnDirs, armMin, otherMax, count } });
      }
    } else {
      const layouts = !fast && count <= 3 ? collectTwoArmLayouts(st, bl.placements, 3) : null;
      out.push({ sets: emit, info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, count, layouts } });
    }
  }
  return out;
}

/** Medium (weight 9): leaving a Balance Loop circle in a direction has no valid matching partner arm. */
export function findBalanceNoPartner(P, st, opts) { return findBalanceByKind(P, st, 'noPartner', opts); }

/** Medium (weight 10): neither straight axis satisfies equal/unequal arms, forcing a 90° turn. */
export function findBalanceMustTurn(P, st, opts) { return findBalanceByKind(P, st, 'mustTurn', opts); }

/** Medium (weight 11): extending an arm further exceeds every valid partner arm or sum n. */
export function findBalanceArmCap(P, st, opts) { return findBalanceByKind(P, st, 'armCap', opts); }

/** Medium (weight 12): every surviving arm layout (straight or corner) requires the same exit. */
export function findBalanceSharedExit(P, st, opts) { return findBalanceByKind(P, st, 'sharedExit', opts); }

/** Medium (weight 13): partner arm bounds force a minimum extension along the active arm. */
export function findBalanceMinSpan(P, st, opts) { return findBalanceByKind(P, st, 'minSpan', opts); }

/** Medium (weight 14): fallback when all remaining valid layouts of one Balance Loop circle agree on a forced edge. */
export function findBalancePlacements(P, st, opts) { return findBalanceByKind(P, st, 'fallback', opts); }

/**
 * Medium (weight 15): drawing an edge `x` in a Balance Loop hexagon's watch neighborhood completes
 * degree 2 at a degree-1 endpoint (crossing out its remaining open exits), leaving that single
 * Balance Loop hexagon with zero valid equal/unequal arm layouts -> cross out `x`.
 */
export function findBalanceEndConflict(P, st, opts = null) {
  if (!P.hasBalance) return [];
  const raw = findTwoArmEndConflict(P, st, P.balance, opts);
  for (let i = 0; i < raw.length; i++) {
    const inf = raw[i].info;
    raw[i].info = {
      blIdx: inf.clueIdx,
      cell: inf.cell,
      t: inf.clue.t,
      n: inf.clue.n,
      edge: inf.edge,
      closedVerts: inf.closedVerts,
      closedOff: inf.closedOff,
    };
  }
  return raw;
}

export function findBalancePair(P, st, opts) {
  if (!P.hasBalance) return [];
  const pairOpts = opts ? { ...opts, includeWatchEdges: true } : { includeWatchEdges: true };
  return findTwoArmPair(P, st, P.balance, P._eblOff, P._eblData, pairOpts);
}

/**
 * Hard (weight 26): White Balance Loop 1×1 box prevention (`balanceWhiteNoBox`):
 * When an unnumbered white Balance Loop hexagon makes a 90° turn (`W–n1` and `W–n2` drawn, opposite
 * square corner `K`) and `n1` cannot turn outward (border, X, or OFF), then `n2` cannot turn inward
 * into `K` — stopping arm 2 at length 1 forces arm 1 to length 1 too, forcing `n1` into `K` and
 * closing a 1×1 mini-loop (or causing a degree-3 branch at `K`).
 */
export function findBalanceWhiteNoBox(P, st, opts = null) {
  if (!P.hasBalance) return [];
  const { ed, nb, balance } = P;
  const e = st.e;
  const { loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    if (bl.t !== 'W' || bl.n > 0) continue;
    const c4 = bl.cell * 4;
    for (let pi = 2; pi < DIR_PAIRS.length; pi++) {
      const [d1, d2] = DIR_PAIRS[pi];
      const e1 = ed[c4 + d1], e2 = ed[c4 + d2];
      if (e1 < 0 || e2 < 0 || e[e1] !== E_ON || e[e2] !== E_ON) continue;
      const n1 = nb[c4 + d1], n2 = nb[c4 + d2];
      if (onCount(P, st, n1) !== 1 || onCount(P, st, n2) !== 1) continue;
      const corner = nb[n1 * 4 + d2];
      if (corner < 0) continue;
      const e1k = ed[n1 * 4 + d2], e2k = ed[n2 * 4 + d1];
      const e1out = ed[n1 * 4 + (d2 ^ 2)], e2out = ed[n2 * 4 + (d1 ^ 2)];
      const n1out = nb[n1 * 4 + (d2 ^ 2)], n2out = nb[n2 * 4 + (d1 ^ 2)];
      const out1Blocked = e1out < 0 || e[e1out] === E_OFF || (n1out >= 0 && st.cell[n1out] === CELL_OFF);
      const out2Blocked = e2out < 0 || e[e2out] === E_OFF || (n2out >= 0 && st.cell[n2out] === CELL_OFF);
      if (!out1Blocked && !out2Blocked) continue;
      const kOn = onCount(P, st, corner);
      const boxCovered = 3 + (st.cell[corner] === LOOP ? 1 : 0);
      const boxIllegal = kOn >= 1 || st.cell[corner] === CELL_OFF
        || boxCovered < loopCount
        || (P.fullBoard && P.activeCount > 4);
      if (!boxIllegal) continue;
      const sets = [];
      const blockedSides = [];
      if (out1Blocked && e2k >= 0 && e[e2k] === E_UNKNOWN) {
        sets.push(['e', e2k, E_OFF]);
        blockedSides.push(n1);
      }
      if (out2Blocked && e1k >= 0 && e[e1k] === E_UNKNOWN) {
        sets.push(['e', e1k, E_OFF]);
        blockedSides.push(n2);
      }
      if (sets.length) {
        out.push({
          sets,
          info: {
            blIdx: k,
            cell: bl.cell,
            n1,
            n2,
            corner,
            bothBlocked: out1Blocked && out2Blocked,
            blockedSide: blockedSides[0],
            kBranch: kOn >= 1,
          },
        });
      }
    }
  }
  return out;
}

/**
 * Hard (weight 27): Balance Loop forced-arm early mini-loop (`balanceNoEarlyClose`):
 *   - 1 drawn arm: taking another exit that forces a straight equal/unequal arm extension into the
 *     other end of its own open path (or forces the already-drawn dark arm past length 1 into the
 *     same component) closes an early mini-loop -> cross out that exit.
 *   - White with 2 equal drawn arms: extending both arms one step further closes an early mini-loop
 *     -> cross out both continuation edges.
 */
export function findBalanceNoEarlyClose(P, st, opts = null) {
  if (!P.hasBalance) return [];
  const { ed, nb, balance } = P;
  const e = st.e;
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];
  for (let k = 0; k < balance.length; k++) {
    const bl = balance[k];
    const c4 = bl.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) onDirs.push(d);
    }

    if (onDirs.length === 2 && bl.t === 'W') {
      const [d1, d2] = onDirs;
      const l1 = drawnArmLen(ed, nb, e, bl.cell, d1);
      const l2 = drawnArmLen(ed, nb, e, bl.cell, d2);
      if (l1 !== l2 || l1 >= bl.rayE[d1].length || l2 >= bl.rayE[d2].length) continue;
      const x1 = bl.rayE[d1][l1], x2 = bl.rayE[d2][l2];
      if (e[x1] !== E_UNKNOWN || e[x2] !== E_UNKNOWN) continue;
      const end1 = bl.rayV[d1][l1], end2 = bl.rayV[d2][l2];
      if (onCount(P, st, end1) !== 1 || onCount(P, st, end2) !== 1) continue;
      const nxt1 = bl.rayV[d1][l1 + 1], nxt2 = bl.rayV[d2][l2 + 1];
      if (st.cell[nxt1] === CELL_OFF || st.cell[nxt2] === CELL_OFF) continue;
      const o1 = onCount(P, st, nxt1), o2 = onCount(P, st, nxt2);
      const rm = find(bl.cell);
      let covered = -1, totalV = -1;
      if (nxt1 === nxt2 && o1 === 0) {
        covered = size[rm] + (st.cell[nxt1] === LOOP ? 1 : 0);
        totalV = size[rm] + 1;
      } else if (o1 === 1 && o2 === 1 && find(nxt1) === find(nxt2) && find(nxt1) !== rm) {
        const rb = find(nxt1);
        covered = size[rm] + size[rb];
        totalV = covered;
      }
      if (covered >= 0 && (covered < loopCount || (P.fullBoard && totalV < P.activeCount))) {
        out.push({
          sets: [['e', x1, E_OFF], ['e', x2, E_OFF]],
          info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, mode: 'whiteBoth', edges: [x1, x2] },
        });
      }
      continue;
    }

    if (onDirs.length !== 1) continue;
    const dOn = onDirs[0];
    const ra = find(bl.cell);
    if (size[ra] < 2) continue;
    const lOn = drawnArmLen(ed, nb, e, bl.cell, dOn);
    const rOn = directArmReach(P, st, bl, dOn);
    const capOn = rOn === lOn;

    for (let d = 0; d < 4; d++) {
      if (d === dOn) continue;
      const x1 = ed[c4 + d];
      if (x1 < 0 || e[x1] !== E_UNKNOWN) continue;
      const rD = directArmReach(P, st, bl, d);

      // Subcase 1: taking exit d forces arm d straight to at least minLen >= 2 into other end of ra
      let minLen = 0;
      if (bl.t === 'W') {
        minLen = bl.n > 0 ? (bl.n >> 1) : lOn;
      } else if (bl.n > 0) {
        const effROn = ((bl.n & 1) === 0 && rOn === (bl.n >> 1)) ? rOn - 1 : rOn;
        minLen = effROn >= 1 ? Math.max(1, bl.n - effROn) : 0;
        if (rOn === 1) minLen = Math.max(minLen, 2);
      } else if (capOn && lOn === 1) {
        minLen = 2;
      }
      if (minLen >= 2 && minLen <= rD && minLen <= bl.rayE[d].length) {
        let ok = true, extraLoop = 0;
        for (let s = 0; s < minLen; s++) {
          if (e[bl.rayE[d][s]] !== E_UNKNOWN) { ok = false; break; }
          if (s < minLen - 1) {
            const v = bl.rayV[d][s + 1];
            if (onCount(P, st, v) !== 0 || st.cell[v] === CELL_OFF) { ok = false; break; }
            if (st.cell[v] === LOOP) extraLoop++;
          }
        }
        const endV = bl.rayV[d][minLen];
        if (ok && onCount(P, st, endV) === 1 && find(endV) === ra) {
          const covered = size[ra] + extraLoop;
          const totalV = size[ra] + (minLen - 1);
          if (covered < loopCount || (P.fullBoard && totalV < P.activeCount)) {
            out.push({
              sets: [['e', x1, E_OFF]],
              info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, mode: 'extendNew', dir: d, minLen, target: endV, edge: x1 },
            });
            continue;
          }
        }
      }

      // Subcase 2: Dark hexagon with lOn === 1 and rD === 1 -> taking d caps d at 1, forcing dOn to extend to length 2
      if (bl.t === 'B' && lOn === 1 && rD === 1 && bl.rayE[dOn].length >= 2 && e[bl.rayE[dOn][1]] === E_UNKNOWN) {
        const cur = bl.rayV[dOn][1];
        const nxtOn = bl.rayV[dOn][2];
        const nxtD = bl.rayV[d][1];
        if (onCount(P, st, cur) === 1 && onCount(P, st, nxtOn) === 1 && onCount(P, st, nxtD) === 1) {
          const rb = find(nxtD);
          if (rb === find(nxtOn) && rb !== ra) {
            const totalV = size[ra] + size[rb];
            if (totalV < loopCount || (P.fullBoard && totalV < P.activeCount)) {
              out.push({
                sets: [['e', x1, E_OFF]],
                info: { blIdx: k, cell: bl.cell, t: bl.t, n: bl.n, mode: 'extendDrawn', dir: d, drawnDir: dOn, target: nxtOn, edge: x1 },
              });
            }
          }
        }
      }
    }
  }
  return out;
}

/** Easy Balance Loop step helper for `js/imagine.js` lookahead chains. */
export function findEasyBalanceStep(P, st, tryEmit) {
  for (const h of findBalanceWhiteHalf(P, st)) {
    const step = tryEmit('balanceWhiteHalf', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findBalanceNoRoom(P, st)) {
    const step = tryEmit('balanceNoRoom', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findBalanceWhiteMatch(P, st)) {
    const step = tryEmit('balanceWhiteMatch', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findBalanceBlackSpan(P, st)) {
    const step = tryEmit('balanceBlackSpan', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

/** Medium Balance Loop step helper for `js/imagine.js` lookahead chains. */
export function findMediumBalanceStep(P, st, tryEmit) {
  const opts = { fast: true, stepCache: Object.create(null) };
  for (const [id, fn] of [
    ['balanceNoPartner', findBalanceNoPartner],
    ['balanceMustTurn', findBalanceMustTurn],
    ['balanceArmCap', findBalanceArmCap],
    ['balanceSharedExit', findBalanceSharedExit],
    ['balanceMinSpan', findBalanceMinSpan],
    ['balancePlacements', findBalancePlacements],
  ]) {
    for (const h of fn(P, st, opts)) {
      const step = tryEmit(id, h.sets, h.info);
      if (step) return step;
    }
  }
  return null;
}

const BALANCE_RULES = [
  {
    id: 'balanceWhiteHalf',
    tier: 'Beginner',
    weight: 3,
    find: findBalanceWhiteHalf,
    label: 'a numbered white Balance Loop hexagon n needs two arms of exact length n/2, blocking shorter exits and extending drawn arms',
  },
  {
    id: 'balanceNoRoom',
    tier: 'Beginner',
    weight: 5,
    find: findBalanceNoRoom,
    label: 'a numbered dark Balance Loop hexagon blocks any exit without enough straight-line room to sum to n with unequal arms',
  },
  {
    id: 'balanceWhiteMatch',
    tier: 'Beginner',
    weight: 5,
    find: findBalanceWhiteMatch,
    label: 'an unnumbered white Balance Loop hexagon forces its two arms to match in length',
  },
  {
    id: 'balanceBlackSpan',
    tier: 'Beginner',
    weight: 5,
    find: findBalanceBlackSpan,
    label: 'a dark Balance Loop hexagon extends or caps its drawn arms so they stay unequal (and sum to n when numbered)',
  },
  {
    id: 'balanceNoPartner',
    tier: 'Medium',
    weight: 9,
    find: findBalanceNoPartner,
    label: 'an exit from a Balance Loop hexagon has no valid partner arm satisfying equal/unequal length (and sum n)',
  },
  {
    id: 'balanceMustTurn',
    tier: 'Medium',
    weight: 10,
    find: findBalanceMustTurn,
    label: 'neither straight axis through a Balance Loop hexagon can satisfy its equal/unequal arm rule, forcing a 90° turn',
  },
  {
    id: 'balanceArmCap',
    tier: 'Medium',
    weight: 11,
    find: findBalanceArmCap,
    label: 'extending a Balance Loop arm further exceeds every valid partner arm or sum n',
  },
  {
    id: 'balanceSharedExit',
    tier: 'Medium',
    weight: 12,
    find: findBalanceSharedExit,
    label: 'every surviving equal/unequal layout for a Balance Loop hexagon shares a forced exit',
  },
  {
    id: 'balanceMinSpan',
    tier: 'Medium',
    weight: 13,
    find: findBalanceMinSpan,
    label: 'partner arm bounds on a Balance Loop hexagon force a minimum extension along the active arm',
  },
  {
    id: 'balancePlacements',
    tier: 'Medium',
    weight: 14,
    find: findBalancePlacements,
    label: 'every remaining valid arm layout for a Balance Loop hexagon shares a forced edge',
    noDoc: 'Residual fallback — named Balance Loop rules resolve all shipped corpus positions first.',
  },
  {
    id: 'balanceWhiteNoBox',
    tier: 'Hard',
    weight: 26,
    find: findBalanceWhiteNoBox,
    label: 'an unnumbered white Balance Loop hexagon turning 90° cannot close a 1×1 box mini-loop when an adjacent corner cannot turn outward',
  },
  {
    id: 'balanceNoEarlyClose',
    tier: 'Hard',
    weight: 27,
    find: findBalanceNoEarlyClose,
    label: 'a Balance Loop hexagon cannot take an exit whose forced equal/unequal arm extension would close an early mini-loop',
  },
  {
    id: 'balanceEndConflict',
    tier: 'Hard',
    weight: 27,
    find: findBalanceEndConflict,
    label: 'drawing an edge near a Balance Loop hexagon closes a degree-1 endpoint and leaves that hexagon with no valid equal/unequal arm layout',
  },
  {
    id: 'balancePair',
    tier: 'Hard',
    weight: 42,
    find: findBalancePair,
    label: 'two neighboring Balance Loop hexagons interact: choosing or ruling out an edge around one forces arms that leave its neighbor with no valid equal/unequal arm layout',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

const balanceLabel = (t, n) => `${t === 'W' ? 'white' : 'dark'} Balance Loop ${n > 0 ? n : 'hexagon'}`;
const balanceRulePhrase = (t, n) => {
  const base = t === 'W' ? 'equal-arm' : 'unequal-arm';
  return n > 0 ? `${base} (sum ${n})` : base;
};
const balanceStraightPhrase = (t, n) => {
  const base = t === 'W' ? 'equal arms' : 'unequal arms';
  return n > 0 ? `${base} summing to ${n}` : base;
};

function describeBalanceChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('balance')) return null;
  const loc = cellName(P, info.cell);
  const act = formatChainEdgeSets(P, sets, edgeName, joinList);
  switch (rule) {
    case 'balanceWhiteHalf':
      return `white Balance Loop ${info.n} at ${loc} needs length-${info.h} arms (${act})`;
    case 'balanceNoRoom': {
      const lbl = balanceLabel('B', info.n);
      if (info.forcedDirs && info.forcedDirs.length) {
        return `${lbl} at ${loc} must go ${info.forcedDirs.map((d) => DIR_WORD[d]).join(' and ')} (${act})`;
      }
      return `${lbl} at ${loc} has no room going ${info.blockedDirs.map((d) => DIR_WORD[d]).join(' or ')} (${act})`;
    }
    case 'balanceWhiteMatch':
      return `white Balance Loop hexagon at ${loc} must have equal arms (${act})`;
    case 'balanceBlackSpan':
      return `${balanceLabel('B', info.n)} at ${loc} ${act}`;
    case 'balanceNoPartner':
      return `${balanceLabel(info.t, info.n)} at ${loc} cannot pair an arm going ${(info.blockedDirs || []).map((d) => DIR_WORD[d]).join(' or ')} with any valid second arm (${act})`;
    case 'balanceMustTurn':
      return `${balanceLabel(info.t, info.n)} at ${loc} cannot go straight with ${balanceStraightPhrase(info.t, info.n)}, so it must turn (${act})`;
    case 'balanceArmCap':
      return `${balanceLabel(info.t, info.n)} at ${loc} cannot extend further ${(info.dirs || []).map((d) => DIR_WORD[d]).join(' or ')} (${act})`;
    case 'balanceSharedExit':
      return info.mustStraight
        ? `${balanceLabel(info.t, info.n)} at ${loc} cannot turn, so it goes straight (${act})`
        : `every valid layout for ${balanceLabel(info.t, info.n)} at ${loc} leaves ${(info.dirs || []).map((d) => DIR_WORD[d]).join(' and ')} (${act})`;
    case 'balanceMinSpan':
      return `${balanceLabel(info.t, info.n)} at ${loc} must extend ${(info.dirs || []).map((d) => DIR_WORD[d]).join(' and ') || 'further'} (${act})`;
    case 'balancePlacements':
      return info.count === 1
        ? `the only remaining valid layout for ${balanceLabel(info.t, info.n)} at ${loc} ${act}`
        : `every remaining valid layout for ${balanceLabel(info.t, info.n)} at ${loc} ${act}`;
    case 'balanceEndConflict':
      return `drawing ${edgeName(P, info.edge)} closes ${joinList((info.closedVerts || []).map((v) => cellName(P, v)))} and leaves ${balanceLabel(info.t, info.n)} at ${loc} with no valid layout (${act})`;
    case 'balanceWhiteNoBox':
      return `white Balance Loop hexagon at ${loc} cannot close a 1×1 box at ${cellName(P, info.corner)} (${act})`;
    case 'balanceNoEarlyClose':
      return `${balanceLabel(info.t, info.n)} at ${loc} cannot extend into an early mini-loop (${act})`;
    case 'balancePair':
      return `${balanceLabel(info.clueA.t, info.clueA.n)} at ${loc} and neighboring ${balanceLabel(info.clueB.t, info.clueB.n)} at ${cellName(P, info.otherCell)} force an edge (${act})`;
    default:
      return null;
  }
}

function explainBalanceStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, joinList, roles, nudgeRoles, st }) {
  if (!rule.startsWith('balance')) return null;
  if (roles && info.cell !== undefined) {
    roles.clue.push(info.cell);
    nudgeRoles?.clue.push(info.cell);
  }
  const loc = cellName(P, info.cell);
  switch (rule) {
    case 'balanceWhiteHalf': {
      if (info.extDirs && info.extDirs.length) {
        const ds = info.extDirs.map((d) => DIR_WORD[d]).join(' and ');
        return {
          nudge: `Look at the white ${info.n} at ${loc} — each of its two arms must have exact length ${info.h}.`,
          text: `The white Balance Loop ${info.n} at ${loc} requires two equal arms of length ${info.h}; extending ${ds} forces: ${describeMarks(P, targets)}.`,
        };
      }
      const badStr = info.blockedDirs.map((d) => DIR_WORD[d]).join(' or ');
      return {
        nudge: `Look at the white ${info.n} at ${loc} — check which exits have room for length ${info.h}.`,
        text: `The white Balance Loop ${info.n} at ${loc} requires two arms of length ${info.h}, and there isn’t room going ${badStr}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceNoRoom': {
      const lbl = balanceLabel('B', info.n);
      if (info.forcedDirs && info.forcedDirs.length && (!info.blockedDirs || !info.blockedDirs.length)) {
        const goStr = info.forcedDirs.map((d) => DIR_WORD[d]).join(' and ');
        const why = info.n > 0
          ? `its other two exits do not have enough room to form unequal arms summing to ${info.n}`
          : 'its other two exits can each reach only length 1 (which would be equal)';
        return {
          nudge: `Look at the ${lbl} at ${loc} — check which pairs of exits can still make unequal arms.`,
          text: `The ${lbl} at ${loc} must go ${goStr} because ${why}: ${describeMarks(P, targets)}.`,
        };
      }
      const badStr = info.blockedDirs.map((d) => DIR_WORD[d]).join(' or ');
      return {
        nudge: `Look at the ${lbl} at ${loc} — check which directions still have enough room for unequal arms${info.n > 0 ? ` summing to ${info.n}` : ''}.`,
        text: `The ${lbl} at ${loc} cannot form unequal arms${info.n > 0 ? ` summing to ${info.n}` : ''} going ${badStr}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceWhiteMatch': {
      if (info.mode === 'block') {
        const badStr = info.blockedDirs.map((d) => DIR_WORD[d]).join(' or ');
        return {
          nudge: `Look at the white hexagon at ${loc} — its other arm must match the length-${info.len} arm going ${DIR_WORD[info.d1]}.`,
          text: `The white Balance Loop hexagon at ${loc} already reaches length ${info.len} going ${DIR_WORD[info.d1]}, and cannot reach ${info.len} going ${badStr}: ${describeMarks(P, targets)}.`,
        };
      }
      if (info.mode === 'extend') {
        return {
          nudge: `Look at the white hexagon at ${loc} — both arms leaving it must have equal length.`,
          text: `The white Balance Loop hexagon at ${loc} already reaches length ${info.len} going ${DIR_WORD[info.fromDir]}, so going ${DIR_WORD[info.toDir]} must match it: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the white hexagon at ${loc} — one arm is already capped at length ${info.len}.`,
        text: `The white Balance Loop hexagon at ${loc} is capped at length ${info.len} on one arm, so its other arm must also stop at ${info.len}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceBlackSpan': {
      if (info.mode === 'unequal') {
        return {
          nudge: `Look at the dark hexagon at ${loc} — its two arms cannot have the same length.`,
          text: `The dark Balance Loop hexagon at ${loc} is capped at length ${info.len} going ${DIR_WORD[info.cappedDir]}, so going ${DIR_WORD[info.extDir]} must extend past ${info.len}: ${describeMarks(P, targets)}.`,
        };
      }
      if (info.mode === 'reach' && info.extDir >= 0) {
        const boundPhrase = info.boundDir >= 0 ? `going ${DIR_WORD[info.boundDir]}` : 'on its other arm';
        return {
          nudge: `Look at the black ${info.n} at ${loc} — check how far its other arm can reach for unequal arms summing to ${info.n}.`,
          text: `The black Balance Loop ${info.n} at ${loc} can reach at most ${info.boundMax} ${boundPhrase}, so going ${DIR_WORD[info.extDir]} must reach at least ${info.extMin}: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the black ${info.n} at ${loc} — check whether its arms already hit total length ${info.n}.`,
        text: `The black Balance Loop ${info.n} at ${loc} cannot extend further without exceeding total length ${info.n}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceNoPartner': {
      const lbl = balanceLabel(info.t, info.n);
      const rp = balanceRulePhrase(info.t, info.n);
      const dirs = info.blockedDirs || [];
      const badStr = dirs.map((d) => DIR_WORD[d]).join(' or ');
      let text = null;
      if (dirs.length === 1 && st && info.blIdx !== undefined && P.balance?.[info.blIdx]) {
        const bl = P.balance[info.blIdx];
        const d = dirs[0];
        const hit = bl.rayV[d][1];
        const cont = hit >= 0 ? drawnArmLen(P.ed, P.nb, st.e, hit, d) : 0;
        const minRun = 1 + cont;
        const maxAllowed = bl.t === 'W' && bl.n > 0 ? (bl.n >> 1) : (bl.n > 0 ? bl.n - 1 : 0);
        if (cont > 0 && maxAllowed > 0 && minRun > maxAllowed) {
          if (roles && hit >= 0) roles.focus.push(hit);
          const cap = bl.t === 'W' ? `exceeding half-length ${maxAllowed}` : `already over ${bl.n}`;
          text = `If the ${lbl} at ${loc} went ${badStr}, it would join the drawn line at ${cellName(P, hit)} (length at least ${minRun}, ${cap}), so ${describeMarks(P, targets)}.`;
        }
      }
      if (!text) {
        const why = info.t === 'W' && info.n > 0
          ? `could not form a valid length-${info.n >> 1} arm`
          : `could not pair with any valid ${rp} second arm`;
        text = `If the ${lbl} at ${loc} went ${badStr}, it ${why}, so ${describeMarks(P, targets)}.`;
      }
      return {
        nudge: `Look at the ${lbl} at ${loc} — check what happens if it goes ${badStr}.`,
        text,
      };
    }
    case 'balanceMustTurn': {
      const lbl = balanceLabel(info.t, info.n);
      const rp = balanceRulePhrase(info.t, info.n);
      const capLbl = lbl.charAt(0).toUpperCase() + lbl.slice(1);
      return {
        nudge: `Look at the ${lbl} at ${loc} — check whether either straight axis can still fit ${rp} arms.`,
        text: `${capLbl} at ${loc} cannot form a valid ${rp} straight split on either axis, so it must turn 90°: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceArmCap': {
      const lbl = balanceLabel(info.t, info.n);
      const rp = balanceRulePhrase(info.t, info.n);
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' or ');
      const capLbl = lbl.charAt(0).toUpperCase() + lbl.slice(1);
      const why = info.t === 'W' && info.n > 0
        ? `needs two length-${info.n >> 1} arms, so the ${ds} arm must stop at ${info.armMax || (info.n >> 1)}`
        : info.dirs?.length === 1 && info.armMax > 0
          ? (info.t === 'W'
            ? `cannot match any partner longer than ${info.armMax}, so the ${ds} arm must stop at ${info.armMax}`
            : `can extend at most ${info.armMax} ${ds} while keeping valid ${rp} arms`)
          : `cannot extend further ${ds} under its ${rp} rule`;
      return {
        nudge: `Look at the ${lbl} at ${loc} — check the maximum valid length going ${ds}.`,
        text: `${capLbl} at ${loc} ${why}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceSharedExit': {
      const lbl = balanceLabel(info.t, info.n);
      const rp = balanceRulePhrase(info.t, info.n);
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      if (info.mustStraight) {
        const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
        return {
          nudge: `Look at the ${lbl} at ${loc} — check whether a 90° turn can satisfy its ${rp} rule.`,
          text: `The ${lbl} at ${loc} cannot turn 90° with ${rp} arms, so it must go straight ${ax}: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the ${lbl} at ${loc} — compare the exits used across its remaining ${rp} layouts.`,
        text: `Whether the ${lbl} at ${loc} goes straight or turns 90°, every valid ${rp} layout must leave ${ds}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceMinSpan': {
      const lbl = balanceLabel(info.t, info.n);
      const rp = balanceRulePhrase(info.t, info.n);
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      const dirPhrase = ds ? `going ${ds}` : 'along its active arm';
      const capLbl = lbl.charAt(0).toUpperCase() + lbl.slice(1);
      const why = info.dirs?.length === 1 && info.armMin > 0
        ? (info.t === 'B' && info.n > 0 && info.otherMax > 0
          ? `its partner arm reaches at most ${info.otherMax}, so ${dirPhrase} must reach at least ${info.armMin}`
          : `${dirPhrase} must reach at least length ${info.armMin} to satisfy its ${rp} rule`)
        : `must extend further ${dirPhrase} under its ${rp} rule`;
      return {
        nudge: `Look at the ${lbl} at ${loc} — check the shortest valid arm length ${dirPhrase}.`,
        text: `${capLbl} at ${loc} ${why}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balancePlacements': {
      const lbl = balanceLabel(info.t, info.n);
      const desc = formatTwoArmLayouts(info.layouts);
      const lead = desc && info.count === 1
        ? `Only one arm layout remains for the ${lbl} at ${loc} (${desc})`
        : desc
          ? `Only ${info.count} arm layouts remain for the ${lbl} at ${loc} (${desc}), and ${info.count === 2 ? 'both' : 'all'} force`
          : `Every surviving arm layout for the ${lbl} at ${loc} requires`;
      return {
        nudge: `Look at the ${lbl} at ${loc} — compare the remaining valid arm layouts.`,
        text: `${lead}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceWhiteNoBox': {
      if (roles) {
        roles.focus.push(info.corner);
        roles.path.push(info.n1, info.n2);
        nudgeRoles?.focus.push(info.corner);
      }
      const cNm = cellName(P, info.corner);
      const whyEnd = info.kBranch
        ? `create a branch at ${cNm}`
        : `close a 1×1 mini-loop around ${cNm}`;
      if (info.bothBlocked) {
        return {
          nudge: `Look at the white hexagon at ${loc} — what happens if its arms stop at length 1 around ${cNm}?`,
          text: `Both ${cellName(P, info.n1)} and ${cellName(P, info.n2)} cannot turn outward, so stopping either arm of the white hexagon at ${loc} at length 1 forces both inward into ${cNm} and would ${whyEnd}: ${describeMarks(P, targets)}.`,
        };
      }
      const blkNm = cellName(P, info.blockedSide);
      const otherNm = cellName(P, info.blockedSide === info.n1 ? info.n2 : info.n1);
      return {
        nudge: `Look at the white hexagon at ${loc} and ${blkNm} — what happens if ${otherNm} turns inward toward ${cNm}?`,
        text: `If ${otherNm} turns inward toward ${cNm}, the white hexagon at ${loc} stops at length 1 on both arms; since ${blkNm} cannot turn outward, it must also turn into ${cNm} and ${whyEnd}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceNoEarlyClose': {
      const lbl = balanceLabel(info.t, info.n);
      if (info.mode === 'whiteBoth') {
        return {
          nudge: `Look at the ${lbl} at ${loc} — what happens if both equal arms extend one step further?`,
          text: `Extending both equal arms of the ${lbl} at ${loc} one step further would close an early mini-loop: ${describeMarks(P, targets)}.`,
        };
      }
      if (roles && info.target !== undefined) {
        roles.path.push(info.cell, info.target);
        nudgeRoles?.path.push(info.cell, info.target);
      }
      if (info.mode === 'extendDrawn') {
        return {
          nudge: `Look at the ${lbl} at ${loc} — what happens if it goes ${DIR_WORD[info.dir]} (length 1)?`,
          text: `Going ${DIR_WORD[info.dir]} at the ${lbl} at ${loc} caps that arm at length 1, forcing its ${DIR_WORD[info.drawnDir]} arm to extend into ${cellName(P, info.target)} and close an early mini-loop: ${describeMarks(P, targets)}.`,
        };
      }
      const why = info.t === 'W' ? 'match its equal-arm length' : 'stay unequal in length';
      return {
        nudge: `Look at the ${lbl} at ${loc} and the other end of its path at ${cellName(P, info.target)} — what happens if it extends ${DIR_WORD[info.dir]}?`,
        text: `Going ${DIR_WORD[info.dir]} from the ${lbl} at ${loc} forces a straight length-${info.minLen} arm (to ${why}) into ${cellName(P, info.target)}, closing an early mini-loop: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balanceEndConflict': {
      const lbl = balanceLabel(info.t, info.n);
      const rp = balanceRulePhrase(info.t, info.n);
      const cvs = info.closedVerts || [];
      if (roles) {
        for (const v of cvs) { roles.focus.push(v); nudgeRoles?.focus.push(v); }
      }
      const vList = cvs.length && joinList ? joinList(cvs.map((v) => cellName(P, v))) : 'that corner';
      const offList = info.closedOff && info.closedOff.length && info.closedOff.length <= 3 && joinList
        ? `crossing out ${joinList(info.closedOff.map((x) => edgeName(P, x)))}`
        : 'blocking its other exits';
      const pron = cvs.length > 1 ? 'their' : 'its';
      return {
        nudge: `Check what drawing ${edgeName(P, info.edge)} does to ${vList} and the ${lbl} at ${loc}.`,
        text: `Drawing ${edgeName(P, info.edge)} gives ${vList} both of ${pron} segments (${offList}), leaving the ${lbl} at ${loc} with no valid ${rp} layout: ${describeMarks(P, targets)}.`,
      };
    }
    case 'balancePair': {
      if (roles && info.otherCell !== undefined) {
        roles.problem.push(info.otherCell);
        nudgeRoles?.focus.push(info.otherCell);
      }
      const clA = info.clueA, clB = info.clueB;
      const lblA = balanceLabel(clA.t, clA.n);
      const lblB = balanceLabel(clB.t, clB.n);
      const locB = cellName(P, info.otherCell);
      const hyp = info.forceVal === E_ON
        ? `Leaving ${edgeName(P, info.edge)} blank`
        : `Drawing ${edgeName(P, info.edge)}`;
      const forcedA = describeTwoArmPairForced(info, P, edgeName);
      const breakB = clB.t === 'W'
        ? (clB.n > 0 ? `unable to form two equal length-${clB.n / 2} arms` : 'unable to form two equal arms')
        : (clB.n > 0 ? `unable to form unequal arms summing to ${clB.n}` : 'unable to form unequal arms');
      const nudge = info.dir >= 0
        ? `Check how the ${lblA} at ${loc} and ${lblB} at ${locB} interact if ${loc} ${info.forceVal === E_ON ? 'avoids going' : 'goes'} ${DIR_WORD[info.dir]}.`
        : `Check how the ${lblA} at ${loc} and ${lblB} at ${locB} interact if ${edgeName(P, info.edge)} is ${info.forceVal === E_ON ? 'left blank' : 'drawn'}.`;
      return {
        nudge,
        text: `${hyp} forces the ${lblA} at ${loc} ${forcedA}, leaving the ${lblB} at ${locB} ${breakB}: ${describeMarks(P, targets)}.`,
      };
    }
    default:
      return null;
  }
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
  rules: BALANCE_RULES,
  explain: explainBalanceStep,
  describeChainStep: describeBalanceChainStep,
  vertexParity(P, st = null) {
    if (!P.hasBalance || !st) return null;
    const straight = [], turn = [], diagPairs = [];
    for (let k = 0; k < P.balance.length; k++) {
      const bl = P.balance[k];
      let hasS = false, canUR = false, canDR = false, canDL = false, canUL = false;
      const pls = bl.placements;
      for (let i = 0; i < pls.length; i++) {
        const pl = pls[i];
        if (!twoArmPlacementFeasible(st, pl)) continue;
        if (pl.kind !== 'C') {
          hasS = true;
        } else if (pl.d1 === 0 && pl.d2 === 1) canUR = true;
        else if (pl.d1 === 1 && pl.d2 === 2) canDR = true;
        else if (pl.d1 === 2 && pl.d2 === 3) canDL = true;
        else if (pl.d1 === 3 && pl.d2 === 0) canUL = true;
      }
      const anyC = canUR || canDR || canDL || canUL;
      if (hasS && !anyC) {
        straight.push({ cell: bl.cell, r: bl.r, c: bl.c, reason: { kind: 'balanceStraightDiag', cell: bl.cell, t: bl.t, n: bl.n } });
      } else if (anyC && !hasS) {
        turn.push({ cell: bl.cell, r: bl.r, c: bl.c, kind: 'balanceTurnDiag' });
      } else if (hasS && anyC) {
        const nwse = !canUR && !canDL;
        const nesw = !canUL && !canDR;
        if (nwse || nesw) {
          const turnsNWSE = [];
          if (canUL) turnsNWSE.push('up-left');
          if (canDR) turnsNWSE.push('down-right');
          const turnsNESW = [];
          if (canUR) turnsNESW.push('up-right');
          if (canDL) turnsNESW.push('down-left');
          diagPairs.push({
            cell: bl.cell,
            r: bl.r,
            c: bl.c,
            nwse,
            nesw,
            reasonNWSE: { kind: 'balanceDiag', cell: bl.cell, t: bl.t, n: bl.n, turns: turnsNWSE },
            reasonNESW: { kind: 'balanceDiag', cell: bl.cell, t: bl.t, n: bl.n, turns: turnsNESW },
          });
        }
      }
    }
    return { straight, turn, diagPairs };
  },
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT }) {
    if (reason.kind === 'balanceStraightDiag') {
      return `flipping diagonally across ${balanceLabel(reason.t, reason.n)} ${cellName(P, reason.cell)} (which must go straight) makes ${dst} ${col}`;
    }
    if (reason.kind === 'balanceDiag') {
      const cn = cellName(P, reason.cell);
      const turns = reason.turns || [];
      const why = turns.length
        ? `which goes straight or turns ${turns.join(' or ')}`
        : 'which must go straight';
      return `across ${balanceLabel(reason.t, reason.n)} ${cn} (${why}), flipping diagonally makes ${dst} ${col}`;
    }
    if (reason.kind === 'balanceTurnDiag') {
      const cn = cellName(P, reason.cell);
      const bl = P.balanceAtCell[reason.cell] >= 0 ? P.balance[P.balanceAtCell[reason.cell]] : null;
      const lbl = bl ? balanceLabel(bl.t, bl.n) : 'Balance Loop hexagon';
      if (reason.from && reason.from.length === 2) {
        const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
        const [u, v] = reason.from;
        const rel = reason.sameKnown ? 'the same side' : 'opposite sides';
        return `around turning ${lbl} ${cn} (3-to-1 corner), ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
      }
      return `by the 3-to-1 corner rule at turning ${lbl} ${cn}, ${dst} is ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasBalance || !clueCells.some((c) => P.balanceAtCell[c] >= 0)) return null;
    return {
      heading: 'Balance Loop shading',
      nudge: `Look at ${edgeStr} and the highlighted Balance Loop hexagon — use straight-through diagonal or 3-to-1 turning Inside/Outside shading.`,
    };
  },
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.balance?.length)) return null;
    return [
      {
        id: 'balance-white',
        cardId: 'help-card-balance-white',
        icon: icon('<polygon points="1.8,8 4.9,2.6 11.1,2.6 14.2,8 11.1,13.4 4.9,13.4" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7.2" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">4</text>'),
        text: 'Equal arms (straight or turn; number = sum)',
      },
      {
        id: 'balance-black',
        cardId: 'help-card-balance-black',
        icon: icon('<polygon points="1.8,8 4.9,2.6 11.1,2.6 14.2,8 11.1,13.4 4.9,13.4" fill="#111" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7.2" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">5</text>'),
        text: 'Unequal arms (straight or turn; number = sum)',
      },
    ];
  },
  describeCloseTarget(P, info, { cellName }) {
    const bl = info.blIdx !== undefined && info.blIdx >= 0 && P.balance ? P.balance[info.blIdx] : null;
    if (!bl) return null;
    return { label: `the ${balanceLabel(bl.t, bl.n)} at ${cellName(P, bl.cell)}`, cells: [bl.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'balance') return null;
    const bl = P.balance && P.balance[broke.blIdx];
    const cell = bl ? bl.cell : broke.cell;
    const t = bl ? bl.t : broke.t;
    const n = bl ? bl.n : broke.n;
    return {
      text: `the ${balanceLabel(t, n)} at ${cellName(P, cell)} has no valid arm layout`,
      cells: [cell],
      area: [],
    };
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
