// Inside/Outside (Uchisoto & Sheep & Wolves) human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import { getDualEdges, canonFaceOf, createParityDSU } from '../dual.js';
import { linkKnownDualEdges } from '../dual_solver.js';
import { scanInoutRelations, isSheepWolvesMode, firstUnsatisfiedInout, renderSheepWolfSvg } from './inout.js';

// ------------------------------------------------------------ Exact solver propagation

const ioDsu = createParityDSU();
let ioUnk = new Int32Array(0);


export function firstUnsatisfiedInoutOnClose(P, st, closingEdge) {
  if (!P.hasInout) return -1;
  return firstUnsatisfiedInout(P, st.e, closingEdge);
}

/**
 * Exact signed union-find parity propagation for IN/OUT dual-face clues.
 * Links EXT <-> every IN/OUT clue and every known E_ON/E_OFF edge, forcing any undecided edge
 * whose flanking faces are in the same parity component. Returns false on parity contradiction.
 */
export function propagateInoutParity(P, st, setEdge) {
  if (!P.hasInout) return true;
  if (P.inoutImpossible) return false;
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  ioDsu.reset(F + 1);

  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    if (!ioDsu.link(EXT, canonFaceOf(P, io.f), io.side === 'I' ? 1 : 0)) return false;
  }

  if (ioUnk.length < n) ioUnk = new Int32Array(n);
  const e = st.e;
  const nUnk = linkKnownDualEdges(P, e, ioDsu, ioUnk);
  if (nUnk < 0) return false;

  const diff = ioDsu.diff;
  for (let i = 0; i < nUnk; i++) {
    const idx = ioUnk[i];
    const x = ex[idx];
    if (e[x] !== E_UNKNOWN) continue;
    const fA = fa[idx], fB = fb[idx];
    if (ioDsu.find(fA) === ioDsu.find(fB)) {
      const want = (diff[fA] ^ diff[fB]) ? E_ON : E_OFF;
      if (!setEdge(x, want)) return false;
    }
  }
  return true;
}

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
  docSection: {
    id: 'variant-inout',
    title: 'Uchisoto (Inside / Outside)',
    icon: '◐',
    summaryMd: 'Squares marked **IN** must lie strictly **Inside** the single closed loop, and squares marked **OUT** must lie strictly **Outside**. Every labeled square automatically anchors Inside/Outside shading (`faceShade`).',
    summaryHtml: 'Squares marked <b>IN</b> must lie strictly <b>Inside</b> the single closed loop, and squares marked <b>OUT</b> must lie strictly <b>Outside</b>. Every labeled square automatically anchors Inside/Outside shading (<a href="#faceShade"><code>faceShade</code></a>).',
  },
  auditLabel: 'IN/OUT squares',
  auditSeed: 78901,
  auditCompiled(P) {
    return P.inoutImpossible ? 'impossible IN/OUT clue overlap or void' : null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const x0 = vx(0), y0 = vy(0);
    const swMode = isSheepWolvesMode(P);
    for (const grp of P.inoutGroups) {
      const isIn = grp.side === 'I';
      const scale = grp.faces.length >= 2 ? 1.12 : 1;
      const cx = x0 + grp.cx * S, cy = y0 + grp.cy * S;
      if (swMode) {
        g += renderSheepWolfSvg(grp.side, { cx, cy, scale: (S * 0.78 * scale) / 26, styleMode: 'doc' });
        continue;
      }
      const bw = S * (isIn ? 0.50 : 0.62) * scale, h = S * 0.36 * scale, rx = S * 0.10 * scale, fs = S * 0.24 * scale;
      const fill = isIn ? '#3d6399' : '#f7f3eb';
      const stroke = isIn ? '#24426b' : '#7c6f60';
      const textFill = isIn ? '#fff' : '#4a4035';
      g += `<rect x="${cx - bw / 2}" y="${cy - h / 2}" width="${bw}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${textFill}">${isIn ? 'IN' : 'OUT'}</text>`;
    }
    return g;
  },
  rules: INOUT_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedInoutOnClose,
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
