// Inside/Outside (Uchisoto & Sheep & Wolves) human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON } from '../constants.js';
import { scanInoutRelations, isSheepWolvesMode } from './inout.js';

const ioLabel = (P, side) => (isSheepWolvesMode(P) ? (side === 'I' ? 'sheep' : 'wolf') : (side === 'I' ? 'IN square' : 'OUT square'));
const ioTag = (P, side) => (isSheepWolvesMode(P) ? (side === 'I' ? 'sheep' : 'wolf') : (side === 'I' ? 'IN' : 'OUT'));
const ioPlural = (P, side) => (isSheepWolvesMode(P) ? (side === 'I' ? 'sheep' : 'wolves') : `${side === 'I' ? 'IN' : 'OUT'} squares`);

/** Beginner human rule: force outer border edges of IN/OUT squares and shared edges of adjacent IN/OUT pairs. */
export function findInoutEdge(P, st) {
  if (!P.hasInout) return [];
  const e = st.e;
  const out = [];
  scanInoutRelations(P, (x, val, info) => {
    if (e[x] === E_UNKNOWN) out.push({ sets: [['e', x, val]], info });
  });
  return out;
}

/** Easy step hook for js/imagine.js (mirrors inoutEdge). */
export function findEasyInoutStep(P, st, tryEmit) {
  if (!P.hasInout) return null;
  const e = st.e;
  return scanInoutRelations(P, (x, val, info) => (
    e[x] === E_UNKNOWN ? tryEmit('inoutEdge', [['e', x, val]], info) : null
  ));
}

/** Local contradiction check for js/imagine.js (border or adjacent IN/OUT mismatch). */
export function inoutContradiction(P, st) {
  if (!P.hasInout) return null;
  const e = st.e;
  return scanInoutRelations(P, (x, want, info) => {
    if (e[x] === E_UNKNOWN || e[x] === want) return null;
    return info.mode === 'border'
      ? { kind: 'inoutBorder', face: info.face, side: info.side, edge: x }
      : { kind: 'inoutAdj', face: info.face, face2: info.face2, side: info.side, side2: info.side2, edge: x };
  });
}

const INOUT_RULES = [
  {
    id: 'inoutEdge',
    tier: 'Beginner',
    weight: 4,
    find: findInoutEdge,
    label: 'IN/OUT square on the board edge or adjacent to another IN/OUT square forces their shared edge',
  },
];

function explainInoutStep(P, step, helpers) {
  const { rule, info } = step;
  if (rule !== 'inoutEdge') return null;
  const { edgeName, roles, nudgeRoles } = helpers;
  const a = P.edgeA[info.edge], b = P.edgeB[info.edge];
  roles.focus.push(a, b);
  nudgeRoles.focus.push(a, b);
  const facesIn = [];
  const facesOut = [];
  const clueFaces = [info.face];
  if (info.side === 'I') facesIn.push(info.face); else facesOut.push(info.face);
  if (info.mode === 'adj') {
    clueFaces.push(info.face2);
    if (info.side2 === 'I') facesIn.push(info.face2); else facesOut.push(info.face2);
  }
  const faces = { in: facesIn, out: facesOut, clue: clueFaces, focus: [], anchored: true };
  let nudge, text;
  if (info.mode === 'border') {
    const noun = ioLabel(P, info.side);
    nudge = `Look at the highlighted ${noun} on the outer edge of the board.`;
    text = info.side === 'I'
      ? `The highlighted ${noun} sits on the board border (outside), so the loop must separate them — draw ${edgeName(P, info.edge)}.`
      : `The highlighted ${noun} sits on the board border (outside), so the loop cannot pass between them — cross out ${edgeName(P, info.edge)}.`;
  } else {
    const sw = isSheepWolvesMode(P);
    const t1 = ioTag(P, info.side);
    const t2 = ioTag(P, info.side2);
    nudge = sw
      ? (info.side === info.side2 ? `Look at the two highlighted adjacent ${ioPlural(P, info.side)}.` : 'Look at the highlighted adjacent sheep and wolf.')
      : `Look at the two highlighted adjacent ${t1}/${t2} squares.`;
    text = info.val === E_ON
      ? (sw
        ? `The highlighted ${t1} and ${t2} lie on opposite sides of the loop, so the loop must pass between them — draw ${edgeName(P, info.edge)}.`
        : `The two highlighted squares (${t1} and ${t2}) lie on opposite sides of the loop, so the loop must pass between them — draw ${edgeName(P, info.edge)}.`)
      : (sw
        ? `Both highlighted squares hold ${ioPlural(P, info.side)} (same side), so the loop cannot separate them — cross out ${edgeName(P, info.edge)}.`
        : `Both highlighted squares are marked ${t1}, so the loop cannot separate them — cross out ${edgeName(P, info.edge)}.`);
  }
  return { nudge, text, faces };
}

function describeInoutChainStep(P, step, helpers) {
  if (step.rule !== 'inoutEdge') return null;
  const { edgeName, faceName } = helpers;
  const info = step.info || {};
  const action = info.val === E_ON ? `draw ${edgeName(P, info.edge)}` : `cross out ${edgeName(P, info.edge)}`;
  if (info.mode === 'border') {
    return `${ioLabel(P, info.side)} ${faceName(P, info.face)} on the border forces us to ${action}`;
  }
  return isSheepWolvesMode(P)
    ? `adjacent ${ioTag(P, info.side)}/${ioTag(P, info.side2)} at ${faceName(P, info.face)} and ${faceName(P, info.face2)} force us to ${action}`
    : `adjacent ${ioTag(P, info.side)}/${ioTag(P, info.side2)} squares ${faceName(P, info.face)} and ${faceName(P, info.face2)} force us to ${action}`;
}

export const inoutRules = {
  rules: INOUT_RULES,
  explain: explainInoutStep,
  describeChainStep: describeInoutChainStep,
  describeParityLink(P, reason, dst, col, { faceName }) {
    return reason.kind === 'inoutAnchor'
      ? `the ${ioLabel(P, reason.side)} ${faceName(P, reason.face)} makes ${dst} ${col}`
      : null;
  },
  describeCloseTarget(P, info, { faceName }) {
    const io = info.inoutIdx !== undefined && info.inoutIdx >= 0 && P.inout ? P.inout[info.inoutIdx] : null;
    if (!io) return null;
    const noun = ioLabel(P, io.side);
    return {
      label: `the ${noun} at ${faceName(P, io.f)}`,
      shortLabel: `the ${noun} at ${faceName(P, io.f)}`,
      faces: {
        in: io.side === 'I' ? [io.f] : [],
        out: io.side === 'O' ? [io.f] : [],
        clue: [io.f],
        focus: [],
        anchored: true,
      },
    };
  },
  describeBroke(P, broke, { faceName }) {
    switch (broke.kind) {
      case 'inoutBorder':
        return {
          text: `the ${ioLabel(P, broke.side)} ${faceName(P, broke.face)} contradicts the board border`,
          cells: [],
          area: [],
        };
      case 'inoutAdj':
        return {
          text: isSheepWolvesMode(P)
            ? `the adjacent ${ioTag(P, broke.side)}/${ioTag(P, broke.side2)} at ${faceName(P, broke.face)} and ${faceName(P, broke.face2)} contradict each other`
            : `the adjacent ${ioTag(P, broke.side)}/${ioTag(P, broke.side2)} squares ${faceName(P, broke.face)} and ${faceName(P, broke.face2)} contradict each other`,
          cells: [],
          area: [],
        };
      default:
        return null;
    }
  },
};
