// Cross-family hybrid deduction rules (e.g. Corral + Slitherlink, Masyu + Slitherlink).
// Each rule carries its own `active(P)`, `find(P, st, o)`, `explain(...)`, and `describeChainStep(...)`
// so adding new cross-family rules stays isolated to this module.
import { DIR_WORD } from '../constants.js';
import { E_ON, E_OFF, E_UNKNOWN, WHITE, BLACK, GRAY, OFF, LOOP } from '../logic.js';

/**
 * `corralThroughSlither3`: A Corral ray can never pass straight through a Slitherlink `3`
 * (entering and exiting opposite sides requires two opposite E_OFF edges, impossible on a `3`).
 * Capping each ray's max reach at the first Slitherlink `3` forces edges along rays that now
 * must stretch to meet the Corral clue's count.
 */
function findCorralThroughSlither3(P, st, { fast } = {}) {
  if (!P.hasCorral || !P.hasSlither) return [];
  const { e } = st;
  const { corral, slitherAt, slitherNum } = P;
  const out = [];

  for (let ci = 0; ci < corral.length; ci++) {
    const kr = corral[ci];
    const maxUncon = [0, 0, 0, 0];
    const maxCap = [0, 0, 0, 0];
    const capFace = [-1, -1, -1, -1];
    let anyCapped = false;

    for (let d = 0; d < 4; d++) {
      const re = kr.rays[d];
      const rf = kr.rayFaces[d];
      let hit3 = false;
      for (let k = 0; k < re.length; k++) {
        if (e[re[k]] === E_ON) break;
        maxUncon[d] = k + 1;
        if (!hit3) {
          maxCap[d] = k + 1;
          const nf = rf[k];
          if (slitherAt[nf] >= 0 && slitherNum[nf] === 3) {
            hit3 = true;
            capFace[d] = nf;
          }
        }
      }
      if (maxCap[d] < maxUncon[d]) anyCapped = true;
    }
    if (!anyCapped) continue;

    const sumUncon = 1 + maxUncon[0] + maxUncon[1] + maxUncon[2] + maxUncon[3];
    const sumCap = 1 + maxCap[0] + maxCap[1] + maxCap[2] + maxCap[3];

    for (let d = 0; d < 4; d++) {
      const needCap = kr.n - (sumCap - maxCap[d]);
      const needUncon = kr.n - (sumUncon - maxUncon[d]);
      if (needCap <= 0 || needCap <= needUncon) continue;
      const re = kr.rays[d];
      const sets = [];
      for (let k = 0; k < needCap && k < re.length; k++) {
        if (e[re[k]] === E_UNKNOWN) sets.push(['e', re[k], E_OFF]);
      }
      if (!sets.length) continue;
      const blockers = capFace.filter((f, jd) => jd !== d && f >= 0 && maxCap[jd] < maxUncon[jd]);
      out.push({
        sets,
        info: { corralIdx: ci, face: kr.f, dir: d, need: needCap, blockers },
      });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * `slitherBlackCorner`: On a Slitherlink `2` square with a Black Masyu circle on one corner,
 * the touching edge `e1` and the opposite perpendicular edge `opp2` cannot both be E_ON
 * (because `e1 = E_ON` forces the loop straight past the adjacent corner, forcing `opp2 = E_OFF`).
 * Thus if `opp2` is already `E_ON`, `e1` must be `E_OFF`.
 */
function findSlitherBlackCorner(P, st, { fast } = {}) {
  if (!P.hasSlither || !P.clueCells.length) return [];
  const { cols, faceEdges } = P;
  const { e, clue } = st;
  const out = [];

  for (let si = 0; si < P.slither.length; si++) {
    const sl = P.slither[si];
    if (sl.n !== 2) continue;
    const { r, c, f } = sl;
    const f4 = f * 4;
    const top = faceEdges[f4], right = faceEdges[f4 + 1], bot = faceEdges[f4 + 2], left = faceEdges[f4 + 3];
    const corners = [
      { v: r * cols + c, e1: top, e2: left, opp1: bot, opp2: right },
      { v: r * cols + c + 1, e1: top, e2: right, opp1: bot, opp2: left },
      { v: (r + 1) * cols + c + 1, e1: bot, e2: right, opp1: top, opp2: left },
      { v: (r + 1) * cols + c, e1: bot, e2: left, opp1: top, opp2: right },
    ];
    for (let k = 0; k < 4; k++) {
      const cn = corners[k];
      if (clue[cn.v] !== BLACK) continue;
      if (e[cn.opp2] === E_ON && e[cn.e1] === E_UNKNOWN) {
        out.push({
          sets: [['e', cn.e1, E_OFF]],
          info: { face: f, cell: cn.v, edge: cn.e1, farEdge: cn.opp2 },
        });
        if (fast) return out;
      }
      if (e[cn.opp1] === E_ON && e[cn.e2] === E_UNKNOWN) {
        out.push({
          sets: [['e', cn.e2, E_OFF]],
          info: { face: f, cell: cn.v, edge: cn.e2, farEdge: cn.opp1 },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * `slither3GrayWhite`: A black Masyu circle can never sit on any corner of a Slitherlink `3`
 * (using 0 or 2 sides of the `3` leaves at most 2 edges on the square, and using 1 side forces
 * the loop to turn immediately at the adjacent corner of the `3`). Therefore any gray Masyu
 * circle touching a Slitherlink `3` must be white.
 */
function findSlither3GrayWhite(P, st, { fast } = {}) {
  if (!P.hasSlither || !st.hasGray) return [];
  const { cols } = P;
  const { clue } = st;
  const out = [];

  for (let si = 0; si < P.slither.length; si++) {
    const sl = P.slither[si];
    if (sl.n !== 3) continue;
    const { r, c, f } = sl;
    const corners = [
      r * cols + c,
      r * cols + c + 1,
      (r + 1) * cols + c + 1,
      (r + 1) * cols + c,
    ];
    for (let k = 0; k < 4; k++) {
      const v = corners[k];
      if (clue[v] !== GRAY) continue;
      out.push({
        sets: [['g', v, WHITE]],
        info: { face: f, cell: v },
      });
      if (fast) return out;
    }
  }
  return out;
}

const cap1KindOf = (P, v) => {
  if (P.hasGeradeweg && P.geradeAtCell[v] >= 0 && P.geradeweg[P.geradeAtCell[v]].n === 1) return 'gerade1';
  if (P.hasShingoki && P.shingokiAtCell[v] >= 0 && P.shingoki[P.shingokiAtCell[v]].n === 2) return 'shingoki2';
  if (P.hasBalance && P.balanceAtCell[v] >= 0) {
    const bl = P.balance[P.balanceAtCell[v]];
    if (bl.t === 'W' && bl.n === 2) return 'balanceW2';
  }
  return null;
};

const cap1Label = (P, v, kind) => {
  if (kind === 'gerade1') return 'Geradeweg 1';
  if (kind === 'balanceW2') return 'white Balance Loop 2';
  const sh = P.shingoki[P.shingokiAtCell[v]];
  const col = sh.t === 'W' ? 'white' : sh.t === 'B' ? 'dark' : 'gray';
  return `${col} Shingoki 2`;
};

const effShTypeAt = (P, st, v) => {
  const si = P.hasShingoki && P.shingokiAtCell ? P.shingokiAtCell[v] : -1;
  if (si < 0) return null;
  const sh = P.shingoki[si];
  if (sh.t !== 'G' || !st || !st.shColor) return sh.t;
  const cv = st.shColor[v];
  return cv === WHITE ? 'W' : cv === BLACK ? 'B' : 'G';
};

const straightKindOf = (P, st, clue, v) => {
  if (clue[v] === WHITE) return 'white';
  if (effShTypeAt(P, st, v) === 'W') return 'shingokiWhite';
  if (P.hasMidloop && P.midloopAtCell[v] >= 0) return 'midloop';
  if (P.hasDetour && P.regionOf && P.regionOf[v] >= 0) {
    const di = P.detourIdxByReg[P.regionOf[v]];
    if (di >= 0 && P.detour[di].n === 0) return 'detourStraight';
  }
  return null;
};

const straightLabel = (P, v, kind) => {
  if (kind === 'white') return 'white circle';
  if (kind === 'midloop') return 'Mid-loop dot';
  if (kind === 'detourStraight') return 'straight Detour dot';
  return `white Shingoki ${P.shingoki[P.shingokiAtCell[v]].n}`;
};

const forcedTurnKindOf = (P, st, v) => {
  if (effShTypeAt(P, st, v) === 'B') return 'shingokiBlack';
  if (P.hasGeradeweg && P.geradeAtCell[v] >= 0 && P.geradeweg[P.geradeAtCell[v]].n === 1) return 'gerade1';
  if (P.hasDetour && P.regionOf && P.regionOf[v] >= 0) {
    const di = P.detourIdxByReg[P.regionOf[v]];
    if (di >= 0 && P.detour[di].n === P.detour[di].cells.length) return 'detourTurn';
  }
  return null;
};

const forcedTurnLabel = (P, v, kind) => {
  if (kind === 'gerade1') return 'Geradeweg 1';
  if (kind === 'detourTurn') return 'turning Detour dot';
  return `dark Shingoki ${P.shingoki[P.shingokiAtCell[v]].n}`;
};

/**
 * `slither3Gerade2`: A Geradeweg `n >= 2` on any corner of a Slitherlink `3` cannot turn 90°
 * (avoiding the `3` or using both touching sides leaves at most 2 edges on the `3`, and using one
 * side and turning forces a length-1 arm at the next corner). Thus it must go straight through
 * that corner — forcing both opposite sides of the `3` ON (and the open straight axis if the other is blocked).
 */
function findSlither3Gerade2(P, st, { fast } = {}) {
  if (!P.hasSlither || !P.hasGeradeweg) return [];
  const { cols, faceEdges, geradeAtCell, geradeweg, ed } = P;
  const { e } = st;
  const out = [];

  for (let si = 0; si < P.slither.length; si++) {
    const sl = P.slither[si];
    if (sl.n !== 3) continue;
    const { r, c, f } = sl;
    const f4 = f * 4;
    const top = faceEdges[f4], right = faceEdges[f4 + 1], bot = faceEdges[f4 + 2], left = faceEdges[f4 + 3];
    const corners = [
      { v: r * cols + c, eoA: right, eoB: bot },
      { v: r * cols + c + 1, eoA: bot, eoB: left },
      { v: (r + 1) * cols + c + 1, eoA: top, eoB: left },
      { v: (r + 1) * cols + c, eoA: top, eoB: right },
    ];
    for (let k = 0; k < 4; k++) {
      const cn = corners[k];
      const gi = geradeAtCell[cn.v];
      if (gi < 0 || geradeweg[gi].n < 2) continue;
      const sets = [];
      const seen = new Set();
      const add = (x, val) => {
        if (x >= 0 && e[x] === E_UNKNOWN && !seen.has(x)) { seen.add(x); sets.push(['e', x, val]); }
      };
      add(cn.eoA, E_ON);
      add(cn.eoB, E_ON);
      // Since cn.v must go straight, if one axis is blocked, force the other axis straight
      const u = ed[cn.v * 4 + 0], ri = ed[cn.v * 4 + 1], dn = ed[cn.v * 4 + 2], le = ed[cn.v * 4 + 3];
      const vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF && !(ri >= 0 && e[ri] === E_ON) && !(le >= 0 && e[le] === E_ON);
      const hOk = ri >= 0 && le >= 0 && e[ri] !== E_OFF && e[le] !== E_OFF && !(u >= 0 && e[u] === E_ON) && !(dn >= 0 && e[dn] === E_ON);
      if (vOk && !hOk) { add(u, E_ON); add(dn, E_ON); add(ri, E_OFF); add(le, E_OFF); }
      else if (hOk && !vOk) { add(ri, E_ON); add(le, E_ON); add(u, E_OFF); add(dn, E_OFF); }
      if (!sets.length) continue;
      out.push({ sets, info: { face: f, cell: cn.v, n: geradeweg[gi].n } });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * `blackTurnBlock`: A black Masyu circle must go straight through its step-1 neighbor, so it can
 * never extend into an orthogonally adjacent forced-turn clue (dark Shingoki, Geradeweg 1, or turning Detour).
 */
function findBlackTurnBlock(P, st, { fast } = {}) {
  if (!P.clueCells.length || (!P.hasShingoki && !P.hasGeradeweg && !P.hasDetour)) return [];
  const { ed, ed2, nb } = P;
  const clue = st.clue || P.clue;
  const { e } = st;
  const blacks = st.hasGray ? P.clueCells.filter((i) => clue[i] === BLACK) : P.blacks;
  if (!blacks.length) return [];
  const out = [];

  for (let bi = 0; bi < blacks.length; bi++) {
    const b = blacks[bi];
    for (let d = 0; d < 4; d++) {
      const e1 = ed[b * 4 + d];
      const u = nb[b * 4 + d];
      if (e1 < 0 || u < 0) continue;
      const turnKind = forcedTurnKindOf(P, st, u);
      if (!turnKind) continue;
      const opp1 = ed[b * 4 + (d ^ 2)], opp2 = ed2[b * 4 + (d ^ 2)];
      const sets = [];
      if (e[e1] === E_UNKNOWN) sets.push(['e', e1, E_OFF]);
      if (opp1 >= 0 && e[opp1] === E_UNKNOWN) sets.push(['e', opp1, E_ON]);
      if (opp2 >= 0 && e[opp2] === E_UNKNOWN) sets.push(['e', opp2, E_ON]);
      if (!sets.length) continue;
      out.push({ sets, info: { cell: b, target: u, dir: d ^ 2, turnKind } });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * `cap1StraightBlock`: A length-1-arm clue (Geradeweg 1, Shingoki 2, or white Balance Loop 2)
 * can never connect to an orthogonally adjacent forced-straight clue (white Masyu circle,
 * white Shingoki diamond, Mid-loop vertex dot, or straight Detour dot), because continuing
 * straight through the neighbor creates an arm of length >= 2.
 */
function findCap1StraightBlock(P, st, { fast } = {}) {
  if (!P.hasGeradeweg && !P.hasShingoki && !P.hasBalance) return [];
  if (!P.clueCells.length && !P.hasShingoki && !P.hasMidloop && !P.hasDetour) return [];
  const { ed, nb, N } = P;
  const clue = st.clue || P.clue;
  const { e } = st;
  const out = [];

  for (let v = 0; v < N; v++) {
    const capKind = cap1KindOf(P, v);
    if (!capKind) continue;
    for (let d = 0; d < 4; d++) {
      const x = ed[v * 4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const u = nb[v * 4 + d];
      if (u < 0) continue;
      const stKind = straightKindOf(P, st, clue, u);
      if (!stKind) continue;
      out.push({
        sets: [['e', x, E_OFF]],
        info: { cell: v, neighbor: u, edge: x, capKind, stKind },
      });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * `straightLenMismatch`: Two orthogonally adjacent clues that require incompatible lengths or
 * parities on a shared straight segment cannot connect:
 *   - White Shingoki `n` next to Geradeweg `k` (`n !== k`)
 *   - Dark Shingoki `2` (forced length-1 arms) next to Geradeweg `k >= 2`
 *   - Mid-loop vertex dot (even straight length) next to odd Geradeweg or odd white Shingoki
 */
function findStraightLenMismatch(P, st, { fast } = {}) {
  const hasGS = P.hasGeradeweg && P.hasShingoki;
  const hasMG = P.hasMidloop && P.hasGeradeweg;
  const hasMS = P.hasMidloop && P.hasShingoki;
  if (!hasGS && !hasMG && !hasMS) return [];
  const { edgeA, edgeB, numEdges, geradeAtCell, geradeweg, shingokiAtCell, shingoki, midloopAtCell } = P;
  const { e } = st;
  const out = [];

  const checkPair = (a, b, x) => {
    const ga = P.hasGeradeweg ? geradeAtCell[a] : -1;
    const sb = P.hasShingoki ? shingokiAtCell[b] : -1;
    if (ga >= 0 && sb >= 0) {
      const gn = geradeweg[ga].n;
      const sh = shingoki[sb];
      const shT = effShTypeAt(P, st, b);
      if (shT === 'W' && sh.n !== gn) {
        return { mode: 'wsGerade', cellA: a, cellB: b, gn, sn: sh.n, edge: x };
      }
      if (shT === 'B' && sh.n === 2 && gn >= 2) {
        return { mode: 'bs2Gerade', cellA: a, cellB: b, gn, sn: 2, edge: x };
      }
    }
    const ma = P.hasMidloop ? midloopAtCell[a] : -1;
    if (ma >= 0) {
      const gb = P.hasGeradeweg ? geradeAtCell[b] : -1;
      if (gb >= 0 && (geradeweg[gb].n & 1) === 1) {
        return { mode: 'midOddGerade', cellA: a, cellB: b, gn: geradeweg[gb].n, edge: x };
      }
      if (sb >= 0 && effShTypeAt(P, st, b) === 'W' && (shingoki[sb].n & 1) === 1) {
        return { mode: 'midOddWS', cellA: a, cellB: b, sn: shingoki[sb].n, edge: x };
      }
    }
    return null;
  };

  for (let x = 0; x < numEdges; x++) {
    const a = edgeA[x];
    if (a < 0 || e[x] !== E_UNKNOWN) continue;
    const b = edgeB[x];
    const hit = checkPair(a, b, x) || checkPair(b, a, x);
    if (!hit) continue;
    out.push({ sets: [['e', x, E_OFF]], info: hit });
    if (fast) return out;
  }
  return out;
}

/**
 * `cap1MustVisitTurn`: Exact dual of `blackMustVisitReach`. If a must-visit dot `j` (`st.cell[j] === LOOP`)
 * sits orthogonally adjacent to a length-1-arm clue `v` (Geradeweg 1, Shingoki 2, or white Balance Loop 2)
 * and has one perpendicular exit blocked and the other open, that open perpendicular exit must be drawn —
 * otherwise `j` would have to go straight through into `v`, giving `v` an arm of length >= 2.
 */
function findCap1MustVisitTurn(P, st, { fast } = {}) {
  if (!P.hasGeradeweg && !P.hasShingoki && !P.hasBalance) return [];
  const { ed, nb, N } = P;
  const { e, cell } = st;
  const out = [];

  for (let v = 0; v < N; v++) {
    const capKind = cap1KindOf(P, v);
    if (!capKind) continue;
    for (let d = 0; d < 4; d++) {
      const eTo = ed[v * 4 + d];
      if (eTo < 0 || e[eTo] === E_OFF) continue;
      const j = nb[v * 4 + d];
      if (j < 0 || cell[j] !== LOOP) continue;
      const eOpp = ed[j * 4 + d];
      if (eOpp < 0 || e[eOpp] === E_OFF) continue;
      const p0 = ed[j * 4 + ((d + 1) & 3)], p1 = ed[j * 4 + ((d + 3) & 3)];
      const n0 = nb[j * 4 + ((d + 1) & 3)], n1 = nb[j * 4 + ((d + 3) & 3)];
      const p0Off = p0 < 0 || e[p0] === E_OFF || (n0 >= 0 && cell[n0] === OFF);
      const p1Off = p1 < 0 || e[p1] === E_OFF || (n1 >= 0 && cell[n1] === OFF);
      if (p0Off === p1Off) continue;
      const pOpen = p0Off ? p1 : p0;
      if (pOpen < 0 || e[pOpen] !== E_UNKNOWN) continue;
      out.push({
        sets: [['e', pOpen, E_ON]],
        info: { cell: v, j, eTo, edge: pOpen, capKind },
      });
      if (fast) return out;
    }
  }
  return out;
}

export const HYBRID_RULES = [
  {
    id: 'corralThroughSlither3',
    tier: 'Medium',
    weight: 12,
    hybridOnly: true,
    active: (P) => P.hasCorral && P.hasSlither,
    find: findCorralThroughSlither3,
    label: 'a Corral ray cannot pass straight through a Slitherlink 3, capping its reach and forcing edges on the remaining rays',
    explain(P, { info, targets }, { faceName, edgeName, joinList }) {
      const fn = faceName(P, info.face);
      const dirWord = DIR_WORD[info.dir];
      const blocks = info.blockers.map((bf) => `the 3 at ${faceName(P, bf)}`);
      const bText = blocks.length ? joinList(blocks) : 'a Slitherlink 3';
      const offNames = joinList(targets.segOff.map((x) => edgeName(P, x)));
      return {
        clueFaces: [info.face, ...info.blockers],
        nudge: `Look at Corral ${P.corralNum[info.face]} at ${fn} — remember a Corral ray can never pass straight through ${bText}.`,
        text: `Corral ${P.corralNum[info.face]} at ${fn} cannot pass straight through ${bText} (that would leave the 3 with two opposite crossed-out sides), so it must extend ${dirWord} to reach its count — cross out ${offNames}.`,
      };
    },
    describeChainStep(P, s, { faceName, edgeName, joinList }) {
      const fn = faceName(P, s.info.face);
      const segs = s.sets.map(([, x]) => edgeName(P, x));
      return `Corral ${P.corralNum[s.info.face]} at ${fn} is capped by a Slitherlink 3, crossing out ${joinList(segs)}`;
    },
  },
  {
    id: 'slitherBlackCorner',
    tier: 'Medium',
    weight: 12,
    hybridOnly: true,
    active: (P) => P.hasSlither && P.clueCells.length > 0,
    find: findSlitherBlackCorner,
    label: 'a black Masyu circle on a corner of a Slitherlink 2 cannot use a side whose far perpendicular edge of the 2 is already drawn',
    noDoc: 'Cheaper local Masyu/Slitherlink rules resolve all shipped corpus positions before this hybrid pattern fires.',
    explain(P, { info }, { faceName, cellName, edgeName }) {
      const cn = cellName(P, info.cell);
      const fn = faceName(P, info.face);
      const en = edgeName(P, info.edge);
      const fen = edgeName(P, info.farEdge);
      return {
        clueCells: [info.cell],
        clueFaces: [info.face],
        nudge: `Look at the black circle at ${cn} on the corner of Slitherlink 2 (${fn}).`,
        text: `If the black circle at ${cn} used ${en}, it would have to go straight past the next corner of ${fn}, which is impossible because ${fen} is already drawn — so cross out ${en}.`,
      };
    },
    describeChainStep(P, s, { cellName, edgeName }) {
      return `black circle at ${cellName(P, s.info.cell)} cannot use ${edgeName(P, s.info.edge)} because the far side of the 2 is drawn`;
    },
  },
  {
    id: 'slither3GrayWhite',
    tier: 'Medium',
    weight: 11,
    hybridOnly: true,
    grayOnly: true,
    active: (P) => P.hasSlither && P.grays.length > 0,
    find: findSlither3GrayWhite,
    label: 'a gray Masyu circle on a corner of a Slitherlink 3 can never be black, so it must be white',
    explain(P, { info }, { faceName, cellName }) {
      const cn = cellName(P, info.cell);
      const fn = faceName(P, info.face);
      return {
        clueCells: [info.cell],
        clueFaces: [info.face],
        nudge: `Look at the gray circle at ${cn} on the corner of Slitherlink 3 (${fn}) — check whether a black circle can ever fit there.`,
        text: `A black circle can never sit on a corner of Slitherlink 3 (${fn}): avoiding the 3 or using both touching sides leaves at most 2 edges on the 3, and using one side forces an immediate turn at the next corner — so the gray circle at ${cn} must be white.`,
      };
    },
    describeChainStep(P, s, { faceName, cellName }) {
      return `gray circle at ${cellName(P, s.info.cell)} touches Slitherlink 3 (${faceName(P, s.info.face)}), so it must be white`;
    },
  },
  {
    id: 'slither3Gerade2',
    tier: 'Medium',
    weight: 11,
    hybridOnly: true,
    active: (P) => P.hasSlither && P.hasGeradeweg,
    find: findSlither3Gerade2,
    label: 'a Geradeweg clue (n ≥ 2) on a corner of a Slitherlink 3 cannot turn 90°, so it must go straight and force the 3’s two opposite sides drawn',
    explain(P, { info, targets }, { faceName, cellName, describeMarks }) {
      const cn = cellName(P, info.cell);
      const fn = faceName(P, info.face);
      return {
        clueCells: [info.cell],
        clueFaces: [info.face],
        nudge: `Look at Geradeweg ${info.n} at ${cn} on the corner of Slitherlink 3 (${fn}) — check whether it can turn there.`,
        text: `Geradeweg ${info.n} at ${cn} cannot turn at the corner of Slitherlink 3 (${fn}) (avoiding the 3 or using both sides leaves at most 2 edges, and turning along one side forces a length-1 arm at the next corner), so it must go straight: ${describeMarks(P, targets)}.`,
      };
    },
    describeChainStep(P, s, { faceName, cellName }) {
      return `Geradeweg ${s.info.n} at ${cellName(P, s.info.cell)} must go straight at Slitherlink 3 (${faceName(P, s.info.face)})`;
    },
  },
  {
    id: 'blackTurnBlock',
    tier: 'Medium',
    weight: 9,
    hybridOnly: true,
    active: (P) => P.clueCells.length > 0 && (P.hasShingoki || P.hasGeradeweg || P.hasDetour),
    find: findBlackTurnBlock,
    label: 'a black Masyu circle cannot extend into an orthogonally adjacent forced-turn clue (dark Shingoki, Geradeweg 1, or turning Detour), so it extends two cells the opposite way',
    explain(P, { info, targets }, { cellName, describeMarks }) {
      const bn = cellName(P, info.cell);
      const tn = cellName(P, info.target);
      const tLbl = forcedTurnLabel(P, info.target, info.turnKind);
      return {
        clueCells: [info.cell, info.target],
        nudge: `Look at the black circle at ${bn} beside the ${tLbl} at ${tn}.`,
        text: `The black circle at ${bn} must go straight through its next cell, so it cannot enter the ${tLbl} at ${tn} (which must turn 90°) — extend two cells ${DIR_WORD[info.dir]}: ${describeMarks(P, targets)}.`,
      };
    },
    describeChainStep(P, s, { cellName }) {
      return `black circle at ${cellName(P, s.info.cell)} cannot enter the forced-turn clue at ${cellName(P, s.info.target)}, extending ${DIR_WORD[s.info.dir]}`;
    },
  },
  {
    id: 'cap1StraightBlock',
    tier: 'Medium',
    weight: 10,
    hybridOnly: true,
    active: (P) => (P.hasGeradeweg || P.hasShingoki || P.hasBalance) && (P.clueCells.length > 0 || P.hasShingoki || P.hasMidloop || P.hasDetour),
    find: findCap1StraightBlock,
    label: 'a length-1-arm clue (Geradeweg 1, Shingoki 2, or white Balance Loop 2) cannot connect to an adjacent forced-straight clue (white circle, white Shingoki, Mid-loop dot, or straight Detour)',
    explain(P, { info }, { cellName, edgeName }) {
      const vn = cellName(P, info.cell);
      const un = cellName(P, info.neighbor);
      const en = edgeName(P, info.edge);
      const vLbl = cap1Label(P, info.cell, info.capKind);
      const uLbl = straightLabel(P, info.neighbor, info.stKind);
      return {
        clueCells: [info.cell, info.neighbor],
        nudge: `Look at the ${vLbl} at ${vn} beside the ${uLbl} at ${un}.`,
        text: `The ${vLbl} at ${vn} can only extend 1 step in any direction, so it cannot connect into the ${uLbl} at ${un} (which must go straight and would make that arm at least 2) — cross out ${en}.`,
      };
    },
    describeChainStep(P, s, { cellName, edgeName }) {
      return `${cap1Label(P, s.info.cell, s.info.capKind)} at ${cellName(P, s.info.cell)} cannot enter straight clue ${cellName(P, s.info.neighbor)}, crossing out ${edgeName(P, s.info.edge)}`;
    },
  },
  {
    id: 'straightLenMismatch',
    tier: 'Medium',
    weight: 10,
    hybridOnly: true,
    active: (P) => (P.hasGeradeweg && P.hasShingoki) || (P.hasMidloop && (P.hasGeradeweg || P.hasShingoki)),
    find: findStraightLenMismatch,
    label: 'two adjacent clues requiring conflicting straight-segment lengths or parities (e.g. white Shingoki n ≠ Geradeweg k, dark Shingoki 2 next to Geradeweg ≥ 2, or Mid-loop dot next to an odd straight clue) cannot connect',
    explain(P, { info }, { cellName, edgeName }) {
      const an = cellName(P, info.cellA);
      const bn = cellName(P, info.cellB);
      const en = edgeName(P, info.edge);
      if (info.mode === 'wsGerade') {
        return {
          clueCells: [info.cellA, info.cellB],
          nudge: `Compare the straight lengths of Geradeweg ${info.gn} at ${an} and white Shingoki ${info.sn} at ${bn}.`,
          text: `Connecting ${en} puts Geradeweg ${info.gn} (${an}) and white Shingoki ${info.sn} (${bn}) on the same straight segment, which cannot have both length ${info.gn} and length ${info.sn} — cross out ${en}.`,
        };
      }
      if (info.mode === 'bs2Gerade') {
        return {
          clueCells: [info.cellA, info.cellB],
          nudge: `Look at Geradeweg ${info.gn} at ${an} beside dark Shingoki 2 at ${bn}.`,
          text: `Dark Shingoki 2 at ${bn} only extends 1 step on each arm, so it cannot share a straight segment with Geradeweg ${info.gn} at ${an} — cross out ${en}.`,
        };
      }
      const otherLbl = info.mode === 'midOddGerade' ? `Geradeweg ${info.gn}` : `white Shingoki ${info.sn}`;
      const oddLen = info.mode === 'midOddGerade' ? info.gn : info.sn;
      return {
        clueCells: [info.cellA, info.cellB],
        nudge: `Compare the parity of Mid-loop dot ${an} (even length) with ${otherLbl} at ${bn} (odd length).`,
        text: `A vertex Mid-loop dot at ${an} sits on an even-length straight segment, so it cannot share a straight segment with odd-length ${otherLbl} (${oddLen}) at ${bn} — cross out ${en}.`,
      };
    },
    describeChainStep(P, s, { edgeName }) {
      return `adjacent straight clues have conflicting segment lengths, crossing out ${edgeName(P, s.info.edge)}`;
    },
  },
  {
    id: 'cap1MustVisitTurn',
    tier: 'Medium',
    weight: 12,
    hybridOnly: true,
    active: (P) => P.hasGeradeweg || P.hasShingoki || P.hasBalance,
    find: findCap1MustVisitTurn,
    label: 'a must-visit dot next to a length-1-arm clue (Geradeweg 1, Shingoki 2, or white Balance Loop 2) with one blocked perpendicular side must draw the other perpendicular segment, or it would go straight into the length-1 clue',
    explain(P, { info }, { cellName, edgeName }) {
      const vn = cellName(P, info.cell);
      const jn = cellName(P, info.j);
      const en = edgeName(P, info.edge);
      const vLbl = cap1Label(P, info.cell, info.capKind);
      return {
        clueCells: [info.cell],
        focusCells: [info.j],
        nudge: `Look at must-visit dot ${jn} beside the ${vLbl} at ${vn} — check how it can avoid sending a straight run into ${vn}.`,
        text: `If ${en} were crossed out, the loop visiting ${jn} would have to go straight into the ${vLbl} at ${vn}, giving it an arm of length 2 or more — so draw ${en}.`,
      };
    },
    describeChainStep(P, s, { cellName, edgeName }) {
      return `must-visit dot ${cellName(P, s.info.j)} beside ${cap1Label(P, s.info.cell, s.info.capKind)} at ${cellName(P, s.info.cell)} must draw ${edgeName(P, s.info.edge)}`;
    },
  },
];

const HYBRID_BY_ID = new Map(HYBRID_RULES.map((r) => [r.id, r]));

export const hybridRulesFor = (tier, defRule) => (
  HYBRID_RULES.filter((r) => r.tier === tier).map((r) => defRule(r))
);

export function explainHybridStep(P, step, helpers) {
  const hr = HYBRID_BY_ID.get(step.rule);
  if (!hr?.explain) return null;
  const res = hr.explain(P, step, helpers);
  if (!res) return null;
  return {
    roles: {
      clue: res.clueCells || [],
      focus: res.focusCells || [],
      path: [],
      clueFaces: res.clueFaces || [],
      focusFaces: [],
    },
    nudgeRoles: {
      clue: res.clueCells || [],
      focus: res.focusCells || [],
      clueFaces: res.clueFaces || [],
    },
    nudge: res.nudge,
    text: res.text,
  };
}

export function describeHybridChainStep(P, s, helpers) {
  const hr = HYBRID_BY_ID.get(s.rule);
  return hr?.describeChainStep ? hr.describeChainStep(P, s, helpers) : null;
}
