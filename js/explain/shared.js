// Shared worker-only helpers for hint explanations: badge annotation, target extraction,
// chain-step prose, close-target lookup, and contradiction descriptions.
import { DIR_WORD } from '../constants.js';
import { WHITE, BLACK, E_ON, E_OFF, FACE_IN, FACE_OUT } from '../logic.js';
import { oddOpenEnds, checkerImbalance, chokepointCheck } from '../rating.js';
import { hasAnyVertexClue } from '../variants/index.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from '../variants/rules_index.js';
import { describeHybridChainStep } from '../variants/hybrids.js';
import { cellName, edgeName, faceName, describeMarks } from '../hintcheck.js';

export const BADGE_CHARS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫'];
export const badgeChar = (n) => (n >= 1 && n <= BADGE_CHARS.length ? BADGE_CHARS[n - 1] : `(${n})`);
const BADGE_SCAN_RE = /[①-⑫]/g;

export const EDGE_WORD = ['top', 'right', 'bottom', 'left'];
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const joinList = (items) => {
  if (items.length <= 1) return items[0] || '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
};

/**
 * Compact and renumber badge tokens so `text` (and `nudge`) always number left-to-right starting at ①,
 * with zero skipped numbers and zero unreferenced board annotations.
 */
export function normalizeBadges(text, nudge, rawAnns) {
  if (!rawAnns || !rawAnns.length) return { text, nudge, annotations: null };
  const byOld = new Map();
  for (const a of rawAnns) byOld.set(a.n, a);
  const remap = new Map();
  const ordered = [];
  const register = (str) => {
    if (!str) return;
    for (const m of str.matchAll(BADGE_SCAN_RE)) {
      const oldN = m[0].charCodeAt(0) - 0x245F;
      if (!byOld.has(oldN) || remap.has(oldN)) continue;
      const newN = ordered.length + 1;
      remap.set(oldN, newN);
      ordered.push({ ...byOld.get(oldN), n: newN });
    }
  };
  register(text);
  register(nudge);
  if (!ordered.length) return { text, nudge, annotations: null };
  const rewrite = (str) => (str ? str.replace(BADGE_SCAN_RE, (ch) => {
    const newN = remap.get(ch.charCodeAt(0) - 0x245F);
    return newN ? badgeChar(newN) : ch;
  }) : str);
  return { text: rewrite(text), nudge: rewrite(nudge), annotations: ordered };
}

export function makeAnnotator(P) {
  const items = [];
  const byKey = new Map();
  const canonFace = (f) => (P.faceRep && f >= 0 && f < P.faceRep.length ? P.faceRep[f] : f);
  const alloc = (kind, id, tone = 'ref') => {
    const key = `${kind}:${id}:${tone}`;
    let n = byKey.get(key);
    if (n === undefined) {
      if (items.length >= BADGE_CHARS.length) return null;
      n = items.length + 1;
      byKey.set(key, n);
      items.push({ kind, id, n, tone });
    }
    return badgeChar(n);
  };
  return {
    face(f, tone = 'ref') {
      const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
      if (f < 0 || f >= F || (P.hasVoids && P.faceExterior && P.faceExterior[f])) return 'the outside border';
      const cf = canonFace(f);
      return alloc('face', cf, tone) || faceName(P, f);
    },
    cell(i, tone = 'ref') {
      if (i < 0 || i >= P.N) return '';
      return alloc('cell', i, tone) || cellName(P, i);
    },
    edge(x, tone = 'step') {
      if (x < 0 || x >= P.numEdges) return '';
      return alloc('edge', x, tone) || edgeName(P, x);
    },
    room(cells, tone = 'ref') {
      if (!cells || !cells.length) return '';
      let sumR = 0, sumC = 0;
      for (let k = 0; k < cells.length; k++) {
        sumR += (cells[k] / P.cols) | 0;
        sumC += cells[k] % P.cols;
      }
      const mr = sumR / cells.length, mc = sumC / cells.length;
      let best = cells[0], bestScore = Infinity;
      for (let k = 0; k < cells.length; k++) {
        const u = cells[k];
        const r = (u / P.cols) | 0, c = u % P.cols;
        const d = Math.hypot(r - mr, c - mc) + (hasAnyVertexClue(P, u) ? 50 : 0);
        if (d < bestScore) { bestScore = d; best = u; }
      }
      return alloc('room', best, tone) || cellName(P, best);
    },
    list() { return items.length ? items : null; },
  };
}

/** Extract deduplicated ghost targets from a firing's `sets` (segments, crosses, gray-circle labels, and face shading). */
export function targetsOf(sets) {
  const segOn = [], segOff = [], grayWhite = [], grayBlack = [], faceIn = [], faceOut = [];
  const seenOn = new Set(), seenOff = new Set(), seenGW = new Set(), seenGB = new Set();
  const seenFI = new Set(), seenFO = new Set();
  for (const [kind, idx, v] of sets) {
    if (kind === 'e') {
      if (v === E_ON && !seenOn.has(idx)) { seenOn.add(idx); segOn.push(idx); }
      else if (v === E_OFF && !seenOff.has(idx)) { seenOff.add(idx); segOff.push(idx); }
    } else if (kind === 'g' || kind === 'sg' || kind === 'tcg') {
      if (v === WHITE && !seenGW.has(idx)) { seenGW.add(idx); grayWhite.push(idx); }
      else if (v === BLACK && !seenGB.has(idx)) { seenGB.add(idx); grayBlack.push(idx); }
    } else if (kind === 'f') {
      if (v === FACE_IN && !seenFI.has(idx)) { seenFI.add(idx); faceIn.push(idx); }
      else if (v === FACE_OUT && !seenFO.has(idx)) { seenFO.add(idx); faceOut.push(idx); }
    }
  }
  return { segOn, segOff, grayWhite, grayBlack, faceIn, faceOut };
}

export function findCloseTarget(P, info) {
  if (!info) return null;
  const ctx = { cellName, edgeName, faceName };
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const v = VARIANTS_CANONICAL[vi];
    if (!v.active(P) || !v.describeCloseTarget) continue;
    const res = v.describeCloseTarget(P, info, ctx);
    if (res) return res;
  }
  return null;
}

/** One short clause describing a single derived step inside an imagined chain. */
export function describeChainStep(P, s) {
  const helpers = { faceName, cellName, edgeName, joinList };
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const txt = VARIANTS_CANONICAL[vi].describeChainStep?.(P, s, helpers);
    if (txt) return txt;
  }
  const hTxt = describeHybridChainStep(P, s, helpers);
  if (hTxt) return hTxt;
  const { rule, info, sets } = s;
  const c = info && info.cell !== undefined ? cellName(P, info.cell) : '';
  switch (rule) {
    case 'whiteStraight':
      return `the white circle at ${c} must go ${info.axis === 'v' ? 'vertically' : 'horizontally'}`;
    case 'grayMustBeBlack':
      return `the gray circle at ${c} cannot go straight through and must be black`;
    case 'grayMustBeWhite':
      return `the gray circle at ${c} cannot extend two straight segments both ways and must be white`;
    case 'grayWhiteNoTurn':
      return `the gray circle at ${c} cannot make a valid white-circle turn on either axis and must be black`;
    case 'grayCommonEdge':
      return `the gray circle at ${c} requires us to ${describeMarks(P, targetsOf(sets))} whether it is white or black`;
    case 'blackExtend':
      return `the black circle at ${c} must go two cells ${DIR_WORD[info.dir]}`;
    case 'blackWall':
      return `the black circle at ${c} is blocked ${DIR_WORD[info.blockedDir]} and goes two cells ${DIR_WORD[info.dir]}`;
    case 'blackAdjacent':
      return `the black circle at ${c} goes two cells ${DIR_WORD[info.dir]} away from ${cellName(P, info.other)}`;
    case 'blackPerp':
      return `the black circle at ${c} cannot enter ${cellName(P, info.sideCell)} and goes two cells ${DIR_WORD[info.dir]}`;
    case 'whiteMustTurn':
      return `the white circle at ${c} must turn at its other end`;
    case 'whiteBothStraight':
      return `the white circle at ${c} must go ${info.axis === 'v' ? 'vertically' : 'horizontally'}`;
    case 'deadEnd':
      return `${c} becomes a dead end`;
    case 'forcedExits': {
      const segs = sets.filter(([k, , v]) => k === 'e' && v === E_ON).map(([, x]) => edgeName(P, x));
      return segs.length ? `${c} must use ${joinList(segs)}` : `${c} is forced to extend`;
    }
    case 'noEarlyClose': {
      const tgt = findCloseTarget(P, info);
      if (tgt) return `${edgeName(P, info.edge)} cannot close the loop early before ${tgt.shortLabel || tgt.label} is satisfied`;
      return `${edgeName(P, info.edge)} cannot close the loop early`;
    }
    case 'threeWhites':
      return `the three white circles at ${joinList(info.cells.map((k) => cellName(P, k)))} must cross ${info.axis === 'v' ? 'vertically' : 'horizontally'}`;
    case 'twoWhitesStraight':
      return `the adjacent white circles at ${cellName(P, info.w1)} and ${cellName(P, info.w2)} must cross ${info.axis === 'v' ? 'vertically' : 'horizontally'}`;
    case 'closingCell':
      return `visiting ${c} would join ${cellName(P, info.a)} and ${cellName(P, info.b)} and close the loop early`;
    case 'samePathExits':
      return `${c} cannot connect ${cellName(P, info.a)} and ${cellName(P, info.b)} early, so it must use ${edgeName(P, info.edge)}`;
    case 'whiteNoTurnAxis':
      return `the white circle at ${c} cannot turn along its blocked axis and must go ${info.axis === 'v' ? 'vertically' : 'horizontally'}`;
    case 'blackNoEarlyClose':
      return `the black circle at ${c} cannot extend two cells ${DIR_WORD[info.blockedDir]} into ${cellName(P, info.target)} without closing the loop early, so it goes two cells ${DIR_WORD[info.dir]}`;
    case 'grayNoEarlyClose':
      return `turning ${DIR_WORD[info.blockedDir]} at gray circle ${c} would force a two-cell black leg into ${cellName(P, info.target)} and close the loop early`;
    case 'graySameDiag':
      return `the ${info.isShingoki ? 'gray Shingoki diamond' : 'gray circle'} at ${c} has two same-side diagonal squares and must turn (${info.isShingoki ? 'dark' : 'black'})`;
    case 'blackSandwich':
      return `${c} sits between black circles ${cellName(P, info.b1)} and ${cellName(P, info.b2)} and cannot turn, so cross out ${edgeName(P, info.edge)}`;
    case 'blackTwoDiagWhites':
      return `the black circle at ${c} cannot extend between white circles ${cellName(P, info.whites[0])} and ${cellName(P, info.whites[1])}, so it goes two cells ${DIR_WORD[info.dir]}`;
    case 'blackDiagWhite':
      if (info.mode === 'oppCorner') {
        return `${cellName(P, info.corner)} cannot turn into both sides of black circle ${c} without forcing it into diagonal white circle ${cellName(P, info.white)}`;
      }
      if (info.mode === 'oppDiagWhites') {
        return `black circle ${c} between opposite diagonal white circles ${cellName(P, info.whites[0])} and ${cellName(P, info.whites[1])} forces ${edgeName(P, info.edge)}`;
      }
      return `black circle ${c} is already going ${DIR_WORD[info.forcedDir]}, so diagonal white circle ${cellName(P, info.white)} blocks it from going ${DIR_WORD[info.blockedDir]}`;
    case 'blackWhiteNoTurn':
      return `the black circle at ${c} cannot extend into white circle ${cellName(P, info.target)} and goes two cells ${DIR_WORD[info.dir]}`;
    case 'blackMustVisitReach':
      return `the must-visit dot ${cellName(P, info.j)} beside black circle ${cellName(P, info.b)} must draw ${edgeName(P, info.edge)}`;
    case 'whiteCornerPinch':
      return `visiting ${c} would pinch white circle ${cellName(P, info.white)} on both axes`;
    case 'whiteDeadEndPinch':
      return `drawing ${edgeName(P, info.edge)} would pinch white circle ${cellName(P, info.white)} on both axes`;
    case 'boxStrand':
      return `drawing ${edgeName(P, info.edge)} would strand ${cellName(P, info.active)} inside the 2×2 box`;
    case 'corridorNoEarlyClose':
      return info.closed
        ? `the isolated ring of forced corners (${joinList(info.cells.map((k) => cellName(P, k)))}) would close into a separate mini-loop`
        : `the forced corridor between ${cellName(P, info.a)} and ${cellName(P, info.b)} would close the loop early`;
    case 'faceBorder':
      return `opposite-side shaded squares require drawing ${edgeName(P, info.edge)}`;
    case 'shadePocket':
    case 'shadePocketWall':
      return `an enclosed shading pocket requires us to ${describeMarks(P, targetsOf(sets))}`;
    case 'faceShade':
    case 'clueShade':
    case 'faceClue':
    case 'faceClueChain':
    case 'faceSlither':
    case 'faceSlitherChain':
    case 'blockFaceParity':
      return `inside/outside shading requires us to ${describeMarks(P, targetsOf(sets))}`;
    case 'twoEndsJoin':
      return `connecting the two open ends requires us to ${describeMarks(P, targetsOf(sets))}`;
    case 'checkerPocket':
    case 'checkerParity':
      return `full-board checkerboard counts require us to ${describeMarks(P, targetsOf(sets))}`;
    default:
      return `forced moves require us to ${describeMarks(P, targetsOf(sets))}`;
  }
}

/** Describe what broke at the end of an imagined chain. */
export function describeContradiction(P, broke, finalState) {
  if (!broke) return { text: 'a contradiction is reached', cells: [], area: [] };
  const brokeCtx = { cellName, edgeName, faceName };
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const v = VARIANTS_CANONICAL[vi];
    if (!v.active(P) || !v.describeBroke) continue;
    const res = v.describeBroke(P, broke, brokeCtx);
    if (res) return res;
  }
  switch (broke.kind) {
    case 'threeLines':
      return { text: `${cellName(P, broke.cell)} ends up with three segments`, cells: [broke.cell], area: [] };
    case 'stranded':
      return {
        text: `${cellName(P, broke.cell)} is left with ${broke.ways === 0 ? 'no way out' : 'only one way out'}`,
        cells: [broke.cell],
        area: [],
      };
    case 'whiteBroken':
      return {
        text: broke.reason === 'bothStraight'
          ? `the white circle at ${cellName(P, broke.cell)} would continue straight through both ends without turning`
          : `the white circle at ${cellName(P, broke.cell)} cannot be satisfied`,
        cells: [broke.cell],
        area: [],
        extraChain: broke.throughEdge !== undefined && broke.throughEdge >= 0 ? [broke.throughEdge] : [],
      };
    case 'blackBroken':
      return { text: `the black circle at ${cellName(P, broke.cell)} has no room for two straight segments`, cells: [broke.cell], area: [] };
    case 'blackStraight':
      return { text: `the black circle at ${cellName(P, broke.cell)} would go straight instead of turning`, cells: [broke.cell], area: [] };
    case 'grayBroken':
      return { text: `the gray circle at ${cellName(P, broke.cell)} cannot be either white or black`, cells: [broke.cell], area: [] };
    case 'earlyClose': {
      const tgt = findCloseTarget(P, broke);
      if (tgt) {
        const res = { text: `the loop closes early before ${tgt.label} is satisfied`, cells: [], outsideCells: tgt.cells || [], area: [] };
        if (tgt.face !== undefined) res.face = tgt.face;
        return res;
      }
      return { text: 'it closes into a separate mini-loop', cells: [], area: [] };
    }
    case 'twoLoops':
      return { text: 'two separate closed loops form', cells: [], area: [] };
    case 'offLine':
    case 'clueOff':
      return { text: `${cellName(P, broke.cell)} conflicts with an off-loop cell`, cells: [broke.cell], area: [] };
    case 'area': {
      if (broke.subkind === 'oddEnds') {
        const ends = broke.ends || [];
        return {
          text: `the highlighted area is sealed off with ${plural(ends.length, 'open end')} (${joinList(ends.slice(0, 4).map((i) => cellName(P, i)))}), which cannot all pair up`,
          cells: ends,
          area: broke.area || [],
        };
      }
      if (broke.subkind === 'checker') {
        return {
          text: `the highlighted area is sealed off with mismatched full-board checkerboard counts (light needs ${broke.needLight} ends, dark needs ${broke.needDark})`,
          cells: broke.ends || [],
          area: broke.area || [],
        };
      }
      if (broke.subkind === 'chokepoint') {
        if (broke.ckKind === 'disconnected') {
          return { text: 'the highlighted area is sealed off with no exits left to connect to the rest of the loop', cells: [], area: broke.area || [] };
        }
        if (broke.trapKind === 'samePathCut' && broke.trapEnds && broke.trapEnds.length === 1) {
          return {
            text: `open end ${cellName(P, broke.trapEnds[0])} is trapped behind ${cellName(P, broke.cut)} — the other end of its own path — forcing a mini-loop`,
            cells: broke.cut >= 0 ? [broke.cut] : [],
            pathCells: [broke.trapEnds[0]],
            area: broke.area || [],
          };
        }
        if (broke.trapKind === 'samePathTwoEnds' && broke.trapEnds && broke.trapEnds.length === 2) {
          return {
            text: `both ends of the same path (${cellName(P, broke.trapEnds[0])} and ${cellName(P, broke.trapEnds[1])}) are trapped behind ${cellName(P, broke.cut)}, forcing a mini-loop`,
            cells: broke.cut >= 0 ? [broke.cut] : [],
            pathCells: broke.trapEnds,
            area: broke.area || [],
          };
        }
        return {
          text: `the highlighted area only touches the rest of the board at ${cellName(P, broke.cut)} — not enough exits for a single loop to enter and leave`,
          cells: broke.cut >= 0 ? [broke.cut] : [],
          area: broke.area || [],
        };
      }
      if (broke.subkind === 'faceSplit') {
        if (broke.reason === 'splitIn') {
          const smaller = broke.compA && broke.compB
            ? (broke.compA.length <= broke.compB.length ? broke.compA : broke.compB)
            : [];
          return {
            text: 'Inside shading is split into disconnected regions — impossible for a single loop',
            cells: [],
            area: [],
            problemFaces: smaller,
          };
        }
        if (broke.reason === 'trapOut') {
          return {
            text: 'Outside shading is trapped away from the board border — impossible for a single loop',
            cells: [],
            area: [],
            problemFaces: broke.trapped || [],
          };
        }
        return {
          text: 'Inside/Outside shading reaches a parity contradiction',
          cells: [],
          area: [],
        };
      }
      if (finalState) {
        const odd = oddOpenEnds(P, finalState);
        if (odd) {
          return {
            text: `the highlighted area is sealed off with ${plural(odd.ends.length, 'open end')} (${joinList(odd.ends.slice(0, 4).map((i) => cellName(P, i)))}), which cannot all pair up`,
            cells: odd.ends,
            area: odd.cells,
          };
        }
        const chk = checkerImbalance(P, finalState);
        if (chk) {
          return {
            text: `the highlighted area is sealed off with mismatched full-board checkerboard counts (light needs ${chk.needLight} ends, dark needs ${chk.needDark})`,
            cells: chk.ends,
            area: chk.cells,
          };
        }
        const ck = chokepointCheck(P, finalState);
        if (ck) {
          return ck.kind === 'disconnected'
            ? { text: 'the highlighted area is sealed off with no exits left to connect to the rest of the loop', cells: [], area: ck.area }
            : { text: `the highlighted area only touches the rest of the board at ${cellName(P, ck.cut)} — not enough exits for a single loop to enter and leave`, cells: [ck.cut], area: ck.area };
        }
      }
      return { text: 'the loop topology becomes impossible (odd open ends or disconnected clues)', cells: [], area: [] };
    }
    default:
      return { text: 'a contradiction is reached', cells: [], area: [] };
  }
}
