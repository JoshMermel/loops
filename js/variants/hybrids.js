// Cross-family hybrid deduction rules (e.g. Corral + Slitherlink, Masyu + Slitherlink).
// Each rule carries its own `active(P)`, `find(P, st, o)`, `explain(...)`, and `describeChainStep(...)`
// so adding new cross-family rules stays isolated to this module.
import { E_ON, E_OFF, E_UNKNOWN, WHITE, BLACK, GRAY } from '../logic.js';

const { push } = Array.prototype;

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

const DIR_WORD = ['up', 'right', 'down', 'left'];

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
      focus: [],
      path: [],
      clueFaces: res.clueFaces || [],
      focusFaces: [],
    },
    nudgeRoles: {
      clue: res.clueCells || [],
      focus: [],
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

void push;
