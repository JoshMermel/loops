// Dotchi-Loop constraint module (pure logic, no DOM).
//
// Rules (paired with `p.regions`, `fullBoard: false`):
//   * White circles `{ r, c, t: 'W' }` (CSV `r:c:DW`): the single closed loop MUST pass through every white circle.
//   * Black circles `{ r, c, t: 'B' }` (CSV `r:c:DB`): the loop CANNOT visit any black circle (blocked vertex / void).
//   * Region uniformity ("Dotchi" rule): within each region, ALL white circles must behave the same way —
//     either the loop goes straight through EVERY white circle in that region, OR makes a 90° turn at EVERY white circle
//     in that region. Different regions choose independently. Empty dots may be visited or skipped freely.

import {
  regionOutlinePath, isRegionClueEdge,
} from './_regions.js';
import { E_ON } from '../constants.js';

export const PAIR_MASK = [
  (1 << 0) | (1 << 2),
  (1 << 1) | (1 << 3),
  (1 << 0) | (1 << 1),
  (1 << 1) | (1 << 2),
  (1 << 2) | (1 << 3),
  (1 << 3) | (1 << 0),
];
export const STRAIGHT_BITS = 0x03;
export const TURN_BITS = 0x3C;
/** True if edge `x` touches any Dotchi region containing white circles (lookahead frontier). */
export function isDotchiEdge(P, x) {
  return Boolean(P.hasDotchi && isRegionClueEdge(P, x, P.dotchiRegIdxByReg));
}

/** Attach compiled Dotchi-Loop structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileDotchi(compiled, raw) {
  const { N, cols, numRegions, regionOf, regionList, isVoid } = compiled;
  const rawList = raw.dotchi || [];
  if (!rawList.length) {
    compiled.dotchi = [];
    compiled.hasDotchi = false;
    compiled.dotchiType = null;
    compiled.dotchiAt = null;
    compiled.dotchiWhites = [];
    compiled.dotchiRegions = [];
    compiled.dotchiRegIdxByReg = null;
    compiled.dotchiImpossible = false;
    return;
  }

  const dotchiType = new Uint8Array(N); // 0 none, 1 white, 2 black
  const dotchiAt = new Int16Array(N).fill(-1);
  const list = [];
  const whitesAll = [];
  let impossible = !compiled.hasRegions || compiled.regionsInvalid;

  const regWhites = compiled.hasRegions ? Array.from({ length: numRegions }, () => []) : [];
  const regWhiteIndices = compiled.hasRegions ? Array.from({ length: numRegions }, () => []) : [];
  const regBlacks = compiled.hasRegions ? Array.from({ length: numRegions }, () => []) : [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const r = item.r, c = item.c, t = item.t;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= compiled.rows || c >= cols) {
      impossible = true;
      continue;
    }
    if (t !== 'W' && t !== 'B') { impossible = true; continue; }
    const cell = r * cols + c;
    if (dotchiAt[cell] >= 0) { impossible = true; continue; }
    if (t === 'W' && isVoid[cell]) { impossible = true; continue; }
    const regId = compiled.hasRegions && regionOf ? regionOf[cell] : -1;
    if (regId < 0) impossible = true;

    const idx = list.length;
    dotchiType[cell] = t === 'W' ? 1 : 2;
    dotchiAt[cell] = idx;
    list.push({ r, c, t, cell, regId, idx });
    if (t === 'W') {
      whitesAll.push(cell);
      if (regId >= 0) {
        regWhites[regId].push(cell);
        regWhiteIndices[regId].push(idx);
      }
    } else if (regId >= 0) {
      regBlacks[regId].push(cell);
    }
  }

  const idxByReg = compiled.hasRegions ? new Int16Array(numRegions).fill(-1) : null;
  const dotchiRegions = [];
  if (compiled.hasRegions && !compiled.regionsInvalid) {
    for (let rid = 0; rid < numRegions; rid++) {
      if (!regWhites[rid].length) continue;
      const reg = regionList[rid];
      idxByReg[rid] = dotchiRegions.length;
      dotchiRegions.push({
        id: dotchiRegions.length,
        regId: rid,
        r: reg.topLeftR,
        c: reg.topLeftC,
        cells: reg.cells,
        borderEdges: reg.borderEdges,
        innerEdges: reg.innerEdges,
        whites: Int16Array.from(regWhites[rid]),
        whiteIndices: Int16Array.from(regWhiteIndices[rid]),
        blacks: Int16Array.from(regBlacks[rid]),
      });
    }
  }
  if (!whitesAll.length) impossible = true;

  compiled.dotchi = list;
  compiled.hasDotchi = list.length > 0;
  compiled.dotchiType = dotchiType;
  compiled.dotchiAt = dotchiAt;
  compiled.dotchiWhites = whitesAll;
  compiled.dotchiRegions = dotchiRegions;
  compiled.dotchiRegIdxByReg = idxByReg;
  compiled.dotchiImpossible = impossible;
}

function serializeDotchi(p, parts) {
  for (const dc of p.dotchi || []) parts.push(`${dc.r}:${dc.c}:D${dc.t}`);
}

function parseDotchiToken(r, c, tag, acc) {
  if (tag === 'DW') { acc.dotchi.push({ r, c, t: 'W' }); return true; }
  if (tag === 'DB') { acc.dotchi.push({ r, c, t: 'B' }); return true; }
  return false;
}

function symmetryDotchi(p, swap, flipR, flipC) {
  const list = p.dotchi;
  if (!list || !list.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows;
  const C = swap ? rows : cols;
  return '|DL:' + list.map((dc) => {
    let nr = dc.r, nc = dc.c;
    if (swap) [nr, nc] = [nc, nr];
    if (flipR) nr = R - 1 - nr;
    if (flipC) nc = C - 1 - nc;
    return [nr * C + nc, `${nr}:${nc}:${dc.t}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

function rotateDotchiCW(P) {
  const { rows } = P;
  return (P.dotchi || []).map((dc) => ({ r: dc.c, c: rows - 1 - dc.r, t: dc.t }));
}

function isSingleDotchiRegionSatisfied(P, e, dr) {
  const ed = P.ed;
  const whites = dr.whites;
  let seenStraight = false, seenTurn = false;
  for (let i = 0; i < whites.length; i++) {
    const c4 = whites[i] * 4;
    let d1 = -1, d2 = -1, deg = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (deg === 0) d1 = d;
        else if (deg === 1) d2 = d;
        deg++;
      }
    }
    if (deg !== 2) return false;
    if ((d1 ^ d2) === 2) seenStraight = true;
    else seenTurn = true;
    if (seenStraight && seenTurn) return false;
  }
  return true;
}

export function firstUnsatisfiedDotchi(P, e) {
  if (!P.hasDotchi) return -1;
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    if (!isSingleDotchiRegionSatisfied(P, e, P.dotchiRegions[k])) return k;
  }
  return -1;
}

function isDotchiSatisfied(P, e) {
  return firstUnsatisfiedDotchi(P, e) < 0;
}
/**
 * Live state per Dotchi clue (`'bad' | 'done' | ''`) from player marks alone (zero false positives).
 * Marks white circles `'bad'` if unvisitable / over-degree or if their region mixes forced-straight and forced-turn;
 * marks white circles `'done'` when every white circle in their region has 2 drawn lines agreeing on straight vs. turn.
 */
export function dotchiStates(P, marks) {
  if (!P.hasDotchi) return [];
  const e = marks.edges;
  const ed = P.ed;
  const out = new Array(P.dotchi.length).fill('');

  // Convert player marks (0 blank, 1 seg, 2 cross) to solver pair mask on the fly
  const playerMask = (cell) => {
    const c4 = cell * 4;
    let onMask = 0, availMask = 0, onCount = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      const v = e[x];
      if (v === 1) { onMask |= (1 << d); availMask |= (1 << d); onCount++; }
      else if (v !== 2) availMask |= (1 << d);
    }
    if (onCount > 2) return { pm: 0, onCount };
    let mask = 0;
    for (let p = 0; p < 6; p++) {
      const pm = PAIR_MASK[p];
      if ((pm & availMask) === pm && (onMask & ~pm) === 0) mask |= (1 << p);
    }
    return { pm: mask, onCount };
  };

  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const dr = P.dotchiRegions[k];
    const whites = dr.whites;
    const wIdx = dr.whiteIndices;
    let canStraight = true, canTurn = true;
    let allDeg2 = true;
    const indivBad = [];

    for (let i = 0; i < whites.length; i++) {
      const { pm, onCount } = playerMask(whites[i]);
      if (onCount !== 2) allDeg2 = false;
      if (pm === 0) {
        indivBad.push(wIdx[i]);
        canStraight = false;
        canTurn = false;
      } else {
        if ((pm & STRAIGHT_BITS) === 0) canStraight = false;
        if ((pm & TURN_BITS) === 0) canTurn = false;
      }
    }

    if (indivBad.length > 0 || (!canStraight && !canTurn)) {
      if (!canStraight && !canTurn && indivBad.length === 0) {
        for (let i = 0; i < wIdx.length; i++) out[wIdx[i]] = 'bad';
      } else {
        for (let i = 0; i < indivBad.length; i++) out[indivBad[i]] = 'bad';
        if (!canStraight && !canTurn) {
          for (let i = 0; i < wIdx.length; i++) out[wIdx[i]] = 'bad';
        }
      }
    } else if (allDeg2 && (canStraight || canTurn)) {
      for (let i = 0; i < wIdx.length; i++) out[wIdx[i]] = 'done';
    }
  }
  return out;
}

/**
 * Immediate local Auto-X bookkeeping for Dotchi-Loop (zero spoilers):
 * Only reacts when at least one white circle in a region ALREADY has 2 drawn segments (`deg === 2`)
 * with no drawn conflict in that region:
 *   - Drawn straight -> any other white circle in the region with 1 drawn segment crosses out its perpendicular exits.
 *   - Drawn turn -> any other white circle in the region with 1 drawn segment crosses out its straight-ahead exit.
 */
function autoXDotchi(P, w, add) {
  if (!P.hasDotchi) return;
  const ed = P.ed;
  for (let k = 0; k < P.dotchiRegions.length; k++) {
    const whites = P.dotchiRegions[k].whites;
    if (whites.length < 2) continue;
    let drawnStraight = false, drawnTurn = false;
    for (let i = 0; i < whites.length; i++) {
      const c4 = whites[i] * 4;
      let d1 = -1, d2 = -1, deg = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && w[x] === 1) {
          if (deg === 0) d1 = d;
          else if (deg === 1) d2 = d;
          deg++;
        }
      }
      if (deg === 2) {
        if ((d1 ^ d2) === 2) drawnStraight = true;
        else drawnTurn = true;
      }
    }
    if (drawnStraight === drawnTurn) continue; // neither drawn, or player has a conflict
    for (let i = 0; i < whites.length; i++) {
      const c4 = whites[i] * 4;
      let dOn = -1, deg = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && w[x] === 1) { dOn = d; deg++; }
      }
      if (deg !== 1) continue;
      if (drawnStraight) {
        const p1 = ed[c4 + ((dOn + 1) & 3)];
        const p2 = ed[c4 + ((dOn + 3) & 3)];
        if (p1 >= 0 && w[p1] !== 1) add(p1);
        if (p2 >= 0 && w[p2] !== 1) add(p2);
      } else {
        const opp = ed[c4 + (dOn ^ 2)];
        if (opp >= 0 && w[opp] !== 1) add(opp);
      }
    }
  }
}

// ------------------------------------------------------------ Variant descriptor

export const dotchiVariant = {
  id: 'dotchi',
  name: 'Dotchi-Loop',
  field: 'dotchi',
  ruleFlag: 'dotchiOnly',
  closeInfoKey: 'drIdx',
  active: (P) => Boolean(P && P.hasDotchi),
  stateKey: 'dotchiState',
  helpCardId: 'help-card-dotchi',
  helpClause: 'visiting every white circle, avoiding black circles, and keeping all white circles in each room either all straight or all turning 90°',
  guideAnchor: '#variant-dotchi',
  hintClueLabel: 'the Dotchi-Loop region',
  hasHintClue: (P, rule) => Boolean(P && P.hasDotchi && rule.startsWith('dotchi')),
  hasVertexClueAt: (P, i) => Boolean(P.hasDotchi && P.dotchiType[i] !== 0),
  occupiesVoidCell: (P, u) => Boolean(P.hasDotchi && P.dotchiType[u] === 2),
  docSection: {
    id: 'variant-dotchi',
    title: 'Dotchi-Loop',
    icon: '⚪',
    summaryMd: 'The grid is partitioned into rooms by thick borders. The single closed loop must visit every **white circle** and avoid every **black circle** (empty dots are optional). Within each room, the loop must either go **straight** through every white circle or **turn 90°** at every white circle (different rooms choose independently).',
    summaryHtml: 'The grid is partitioned into rooms by thick borders. The single closed loop must visit every <b>white circle</b> and avoid every <b>black circle</b> (empty dots are optional). Within each room, the loop must either go <b>straight</b> through every white circle or <b>turn 90°</b> at every white circle (different rooms choose independently).',
  },
  compile: compileDotchi,
  serialize: serializeDotchi,
  parseToken: parseDotchiToken,
  symmetry: symmetryDotchi,
  rotateCW: rotateDotchiCW,
  isSatisfied: isDotchiSatisfied,
  clueStates: dotchiStates,
  autoX: autoXDotchi,
  autoXIterative: false,
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.dotchi?.length)) return null;
    return {
      id: 'dotchi',
      cardId: 'help-card-dotchi',
      icon: icon('<rect x="1.5" y="1.5" width="13" height="13" fill="none" stroke="#111" stroke-width="1.6"/><circle cx="5.7" cy="8" r="2.5" fill="#fff" stroke="#111" stroke-width="1.4"/><circle cx="10.8" cy="8" r="2.5" fill="#111"/>'),
      text: 'Dotchi-Loop: visit ○, skip ●; all ○ in a room either all go straight or all turn 90°',
    };
  },
  preservesSymmetry(P, def, cellMap) {
    if (!P.hasDotchi) return true;
    const { N, dotchiType } = P;
    for (let i = 0; i < N; i++) {
      if (dotchiType[i] !== dotchiType[cellMap[i]]) return false;
    }
    return true;
  },
  auditLabel: 'Dotchi-Loop rooms',
  auditSeed: 93456,
  auditRaw(raw) {
    if (!raw.dotchi || !raw.dotchi.length) return null;
    if (!raw.regions || raw.regions.length !== raw.rows * raw.cols) return 'dotchi requires valid regions partition';
    const seen = new Set();
    let whites = 0;
    for (const dc of raw.dotchi) {
      if (!Number.isInteger(dc.r) || !Number.isInteger(dc.c) || dc.r < 0 || dc.r >= raw.rows || dc.c < 0 || dc.c >= raw.cols) {
        return 'dotchi clue outside board';
      }
      if (dc.t !== 'W' && dc.t !== 'B') return `bad dotchi clue type ${dc.t}`;
      const cell = dc.r * raw.cols + dc.c;
      if (seen.has(cell)) return 'duplicate dotchi clue';
      seen.add(cell);
      if (raw.regions[cell] < 0) return 'dotchi clue outside region';
      if (dc.t === 'W') whites++;
    }
    if (whites < 1) return 'dotchi requires at least one white circle';
    return null;
  },
  badKeyPrefix: 'dl',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const ox = vx(0) - S / 2, oy = vy(0) - S / 2;
    // Highlight any region whose white circles conflict
    const badRegs = new Set();
    for (let k = 0; k < P.dotchi.length; k++) {
      const dc = P.dotchi[k];
      if (dc.t === 'W' && states[k] === 'bad' && show.has(`dl${k}`) && dc.regId >= 0) {
        badRegs.add(dc.regId);
      }
    }
    for (const regId of badRegs) {
      const path = regionOutlinePath(P, regId, ox, oy, S, S, 4);
      if (path) g += `<path class="region-bad" d="${path}"/>`;
    }
    const rW = (S * 0.255).toFixed(1);
    const rB = (S * 0.245).toFixed(1);
    for (let k = 0; k < P.dotchi.length; k++) {
      const dc = P.dotchi[k];
      const cx = vx(dc.c).toFixed(1), cy = vy(dc.r).toFixed(1);
      if (dc.t === 'B') {
        g += `<circle class="dotchi-b" cx="${cx}" cy="${cy}" r="${rB}"/>`;
      } else {
        const isBad = states[k] === 'bad' && show.has(`dl${k}`);
        const st = isBad ? ' bad' : (states[k] === 'done' ? ' done' : '');
        g += `<circle class="dotchi-w${st}" cx="${cx}" cy="${cy}" r="${rW}"/>`;
      }
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const dc of P.dotchi) {
      if (dc.t === 'B') {
        g += `<circle cx="${dc.c}" cy="${dc.r}" r="0.25" fill="${INK}" stroke="${INK}" stroke-width="0.06"/>`;
      } else {
        g += `<circle cx="${dc.c}" cy="${dc.r}" r="0.26" fill="#fff" stroke="${INK}" stroke-width="0.075"/>`;
      }
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const rW = (S * 0.255).toFixed(1);
    const rB = (S * 0.245).toFixed(1);
    for (const dc of P.dotchi) {
      const cx = vx(dc.c).toFixed(1), cy = vy(dc.r).toFixed(1);
      if (dc.t === 'B') {
        g += `<circle cx="${cx}" cy="${cy}" r="${rB}" fill="#111827"/>`;
      } else {
        g += `<circle cx="${cx}" cy="${cy}" r="${rW}" fill="#ffffff" stroke="#111827" stroke-width="2.2"/>`;
      }
    }
    return g;
  },
};
