// Turns a step of the human-style solver (js/rating.js) into something the Hint button can show:
// a clear English sentence, the cells to look at (by role), and the ghost marks to draw on the board.
import { DIR_WORD } from './constants.js';
import {
  WHITE, BLACK, GRAY, E_ON, E_OFF, FACE_IN, FACE_OUT, edgeCells,
} from './logic.js';
import { ruleLabel, oddOpenEnds, checkerImbalance, chokepointCheck } from './rating.js';
import { replayImagine } from './imagine.js';
import { VARIANTS_CANONICAL } from './variants/index.js';
import { explainHybridStep, describeHybridChainStep } from './variants/hybrids.js';
import { ROLES, cellName, edgeName, faceName, describeMarks } from './hintcheck.js';
export { ROLES, cellName, edgeName, faceName, describeMarks };

const BADGE_CHARS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫'];
const badgeChar = (n) => (n >= 1 && n <= BADGE_CHARS.length ? BADGE_CHARS[n - 1] : `(${n})`);
const BADGE_SCAN_RE = /[①-⑫]/g;

/**
 * Compact and renumber badge tokens so `text` (and `nudge`) always number left-to-right starting at ①,
 * with zero skipped numbers and zero unreferenced board annotations.
 */
function normalizeBadges(text, nudge, rawAnns) {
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

function makeAnnotator(P) {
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
      const hasClue = (u) => Boolean(
        P.clue[u] !== 0
        || (P.hasMidloop && P.midloopAtCell[u] >= 0)
        || (P.hasGeradeweg && P.geradeAtCell[u] >= 0)
        || (P.hasShingoki && P.shingokiAtCell[u] >= 0)
        || (P.hasBalance && P.balanceAtCell[u] >= 0),
      );
      let best = cells[0], bestScore = Infinity;
      for (let k = 0; k < cells.length; k++) {
        const u = cells[k];
        const r = (u / P.cols) | 0, c = u % P.cols;
        const d = Math.hypot(r - mr, c - mc) + (hasClue(u) ? 50 : 0);
        if (d < bestScore) { bestScore = d; best = u; }
      }
      return alloc('room', best, tone) || cellName(P, best);
    },
    list() { return items.length ? items : null; },
  };
}

const EDGE_WORD = ['top', 'right', 'bottom', 'left'];
/** Human-friendly label for a pair of sides on a Slitherlink square (e.g. `top+left`, `bottom+right`). */
function slitherPairLabel([a, b]) {
  if (a === 1 && b === 2) return 'bottom+right';
  if (a === 2 && b === 3) return 'bottom+left';
  if (a === 1 && b === 3) return 'left+right';
  return `${EDGE_WORD[a]}+${EDGE_WORD[b]}`;
}
/**
 * Return the locally valid 2-edge placements `[d1, d2]` (sorted, 0=top..3=left) of a Slitherlink `2`
 * square `sc`, respecting known face edges and local corner vertex degree bounds.
 */
function validSlither2Pairs(P, st, sc) {
  const f4 = sc.f * 4;
  const fe = [P.faceEdges[f4], P.faceEdges[f4 + 1], P.faceEdges[f4 + 2], P.faceEdges[f4 + 3]];
  if (fe[0] < 0 || fe[1] < 0 || fe[2] < 0 || fe[3] < 0) return [];
  const cornerV = [
    sc.r * P.cols + sc.c,
    sc.r * P.cols + sc.c + 1,
    (sc.r + 1) * P.cols + sc.c + 1,
    (sc.r + 1) * P.cols + sc.c,
  ];
  const cornerSides = [[0, 3], [0, 1], [1, 2], [2, 3]];
  const out = [];
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      let ok = true;
      for (let d = 0; d < 4; d++) {
        const want = d === a || d === b;
        const ev = st.e[fe[d]];
        if ((ev === E_ON && !want) || (ev === E_OFF && want)) { ok = false; break; }
      }
      if (!ok) continue;
      for (let k = 0; k < 4; k++) {
        const v = cornerV[k];
        const [sA, sB] = cornerSides[k];
        const addOn = (a === sA || b === sA ? 1 : 0) + (a === sB || b === sB ? 1 : 0);
        let extOn = 0, extUnk = 0;
        for (let dir = 0; dir < 4; dir++) {
          const ex = P.ed[v * 4 + dir];
          if (ex < 0 || ex === fe[sA] || ex === fe[sB]) continue;
          if (st.e[ex] === E_ON) extOn++;
          else if (st.e[ex] === 0) extUnk++;
        }
        const totOn = extOn + addOn;
        if (totOn > 2 || (totOn === 1 && extUnk === 0)) { ok = false; break; }
      }
      if (ok) out.push([a, b]);
    }
  }
  return out;
}
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const joinList = (items) => {
  if (items.length <= 1) return items[0] || '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
};

/** Extract deduplicated ghost targets from a firing's `sets` (segments, crosses, gray-circle labels, and face shading). */
export function targetsOf(sets) {
  const segOn = [], segOff = [], grayWhite = [], grayBlack = [], faceIn = [], faceOut = [];
  const seenOn = new Set(), seenOff = new Set(), seenGW = new Set(), seenGB = new Set();
  const seenFI = new Set(), seenFO = new Set();
  for (const [kind, idx, v] of sets) {
    if (kind === 'e') {
      if (v === E_ON && !seenOn.has(idx)) { seenOn.add(idx); segOn.push(idx); }
      else if (v === E_OFF && !seenOff.has(idx)) { seenOff.add(idx); segOff.push(idx); }
    } else if (kind === 'g' || kind === 'sg') {
      if (v === WHITE && !seenGW.has(idx)) { seenGW.add(idx); grayWhite.push(idx); }
      else if (v === BLACK && !seenGB.has(idx)) { seenGB.add(idx); grayBlack.push(idx); }
    } else if (kind === 'f') {
      if (v === FACE_IN && !seenFI.has(idx)) { seenFI.add(idx); faceIn.push(idx); }
      else if (v === FACE_OUT && !seenFO.has(idx)) { seenFO.add(idx); faceOut.push(idx); }
    }
  }
  return { segOn, segOff, grayWhite, grayBlack, faceIn, faceOut };
}

/** One short clause describing a single derived step inside an imagined chain. */
function describeChainStep(P, s) {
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

function findCloseTarget(P, info) {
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

/** Describe what broke at the end of an imagined chain. */
function describeContradiction(P, broke, finalState) {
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

/**
 * Compute the tight dot-coordinate bounding box `{ minR, maxR, minC, maxC }` covering every
 * participant in an `imagine*` contradiction proof: the hypothesis, every intermediate step's
 * clues and forced marks (both `E_ON` and `E_OFF`), contradiction clues/regions, and — for
 * `earlyClose` / `twoLoops` — every vertex on any closed cycle touched by the imagined chain.
 */
function computeImagineProofBounds(P, info, rawSteps, chain, finalState) {
  let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
  const cols = P.cols, fr = P.rows - 1, fc = cols - 1;
  const addCell = (i) => {
    if (i === undefined || i === null || i < 0 || i >= P.N) return;
    const r = (i / cols) | 0, c = i - r * cols;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  };
  const addEdge = (x) => {
    if (x === undefined || x === null || x < 0 || x >= P.numEdges) return;
    const [a, b] = edgeCells(P, x);
    addCell(a);
    addCell(b);
  };
  const addFace = (f) => {
    if (f === undefined || f === null || f < 0 || f >= fr * fc) return;
    const r = (f / fc) | 0, c = f - r * fc;
    addCell(r * cols + c);
    addCell((r + 1) * cols + c + 1);
  };
  const addInfo = (inf) => {
    if (!inf) return;
    const cellKeys = [
      'cell', 'other', 'otherCell', 'sideCell', 'target', 'a', 'b',
      'w1', 'w2', 'b1', 'b2', 'white', 'corner', 'active', 'j', 'anchor', 'cut',
    ];
    for (let k = 0; k < cellKeys.length; k++) addCell(inf[cellKeys[k]]);
    const cellArrKeys = ['cells', 'whites', 'area', 'closedVerts', 'ends', 'trapEnds'];
    for (let k = 0; k < cellArrKeys.length; k++) {
      const arr = inf[cellArrKeys[k]];
      if (arr) for (let i = 0; i < arr.length; i++) addCell(arr[i]);
    }
    addEdge(inf.edge);
    addEdge(inf.forcedEdge);
    addEdge(inf.throughEdge);
    addFace(inf.face);
    addFace(inf.faceA);
    addFace(inf.faceB);
    addFace(inf.face2);
    if (inf.faces) for (let i = 0; i < inf.faces.length; i++) addFace(inf.faces[i]);
    if (inf.midIdx >= 0 && P.midloop && P.midloop[inf.midIdx]) {
      const m = P.midloop[inf.midIdx];
      if (m.dir === 'C') addCell(m.cell);
      else { addCell(m.a); addCell(m.b); }
    }
    if (inf.castleIdx >= 0 && P.castle && P.castle[inf.castleIdx]) addFace(P.castle[inf.castleIdx].f);
    if (inf.corralIdx >= 0 && P.corral && P.corral[inf.corralIdx]) addFace(P.corral[inf.corralIdx].f);
    const myi = inf.myIdx >= 0 ? inf.myIdx : inf.myopiaIdx;
    if (myi >= 0 && P.myopia && P.myopia[myi]) addFace(P.myopia[myi].f);
    if (inf.rvIdx >= 0 && P.regionVisits && P.regionVisits[inf.rvIdx]) {
      for (const c of P.regionVisits[inf.rvIdx].cells) addCell(c);
    }
    if (inf.dtIdx >= 0 && P.detour && P.detour[inf.dtIdx]) {
      for (const c of P.detour[inf.dtIdx].cells) addCell(c);
    }
    if (inf.blockIdx >= 0 && P.bsBlocks && P.bsBlocks[inf.blockIdx]) {
      for (const f of P.bsBlocks[inf.blockIdx].faces) addFace(f);
    }
    if (inf.tileIdx >= 0 && P.bsAllTiles && P.bsAllTiles[inf.tileIdx]) {
      for (const f of P.bsAllTiles[inf.tileIdx].faces) addFace(f);
    }
    if (inf.gwIdx >= 0 && P.geradeweg && P.geradeweg[inf.gwIdx]) addCell(P.geradeweg[inf.gwIdx].cell);
    if (inf.shIdx >= 0 && P.shingoki && P.shingoki[inf.shIdx]) addCell(P.shingoki[inf.shIdx].cell);
    if (inf.blIdx >= 0 && P.balance && P.balance[inf.blIdx]) addCell(P.balance[inf.blIdx].cell);
    if (inf.inoutIdx >= 0 && P.inout && P.inout[inf.inoutIdx]) addFace(P.inout[inf.inoutIdx].f);
  };

  if (info.grayCell >= 0) addCell(info.grayCell);
  else addEdge(info.edge);

  for (let i = 0; i < rawSteps.length; i++) {
    const s = rawSteps[i];
    if (!s) continue;
    addInfo(s.info);
    if (s.sets) {
      for (let k = 0; k < s.sets.length; k++) {
        const [kind, idx] = s.sets[k];
        if (kind === 'e') addEdge(idx);
        else if (kind === 'c' || kind === 'g' || kind === 'sg') addCell(idx);
        else if (kind === 'f') addFace(idx);
      }
    }
  }
  for (let i = 0; i < chain.length; i++) addEdge(chain[i]);

  const broke = info.broke;
  if (broke) {
    if (broke.kind === 'earlyClose' || broke.kind === 'twoLoops') {
      if (finalState && chain.length) {
        const e = finalState.e;
        const visited = new Uint8Array(P.N);
        for (let ci = 0; ci < chain.length; ci++) {
          const x = chain[ci];
          if (x < 0 || e[x] !== E_ON) continue;
          const [startA, startB] = edgeCells(P, x);
          if (visited[startA]) continue;
          const comp = [startA];
          let prev = startA, cur = startB, closed = false;
          for (let guard = 0; guard <= P.N; guard++) {
            if (cur === startA) { closed = true; break; }
            comp.push(cur);
            let nxt = -1;
            const c4 = cur * 4;
            for (let d = 0; d < 4; d++) {
              const ex = P.ed[c4 + d];
              if (ex >= 0 && e[ex] === E_ON && P.nb[c4 + d] !== prev) { nxt = P.nb[c4 + d]; break; }
            }
            if (nxt < 0) break;
            prev = cur;
            cur = nxt;
          }
          if (closed) {
            for (let k = 0; k < comp.length; k++) {
              visited[comp[k]] = 1;
              addCell(comp[k]);
            }
          }
        }
      }
    } else {
      addInfo(broke);
    }
  }

  return Number.isFinite(minR) ? { minR, maxR, minC, maxC } : null;
}

/**
 * Explain one solver step `{ rule, tier, weight, sets, info }` from position `st`.
 * Returns `{ rule, tier, weight, text, nudge, roles, nudgeRoles, targets, chain, faces }`.
 */
export function explainStep(P, step, st = null) {
  const { rule, tier, weight, sets, info = {} } = step;
  const targets = targetsOf(sets);
  const roles = { clue: [], area: [], focus: [], problem: [], exit: [], path: [] };
  let proofBounds = null;
  const nudgeRoles = { clue: [], area: [], focus: [], problem: [], exit: [], path: [] };
  const chain = [];
  const ann = makeAnnotator(P);
  let hyp = null;
  let hypText = null;
  let hypAnnotations = null;
  let checker = false;
  let faces = null;
  let text = '';
  let nudge = '';

  const uniq = (arr) => [...new Set(arr.filter((v) => v >= 0))];

  switch (rule) {
    case 'grayMustBeBlack': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the gray circle at ${cellName(P, c)} — check whether the loop can go straight through it on either axis.`;
      const why = info.reason === 'corner'
        ? 'is in a corner and cannot go straight through'
        : info.reason === 'inward'
          ? 'cannot continue straight past its existing segment'
          : 'cannot go straight along either axis';
      text = `The gray circle at ${cellName(P, c)} ${why}, so it cannot be white — it must be a black circle.`;
      break;
    }
    case 'grayMustBeWhite': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the gray circle at ${cellName(P, c)} — check whether it has enough room to extend two straight segments along both axes.`;
      const why = info.reason === 'shortLeg'
        ? `its segment going ${DIR_WORD[info.dir]} cannot continue straight two cells`
        : info.axis === 'both'
          ? 'it lacks room for two straight segments on either axis'
          : `it lacks room for two straight segments ${info.axis === 'v' ? 'vertically' : 'horizontally'}`;
      text = `The gray circle at ${cellName(P, c)} cannot be black because ${why} — it must be a white circle.`;
      break;
    }
    case 'grayWhiteNoTurn': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      if (info.neighborCell >= 0) {
        roles.focus.push(info.neighborCell);
        if (info.farCell >= 0) roles.problem.push(info.farCell);
        nudgeRoles.focus.push(info.neighborCell);
        const nbNm = cellName(P, info.neighborCell);
        const farNm = info.farCell >= 0 ? cellName(P, info.farCell) : '';
        const nbKind = info.isGrayNeighbor ? 'gray circle' : 'white circle';
        const why = info.nbReason === 'white'
          ? `${farNm} is another white circle`
          : info.nbReason === 'straight'
            ? `${farNm} already continues straight`
            : `${farNm} has both turns blocked`;
        const forcePhrase = info.isGrayNeighbor
          ? `make the adjacent gray circle at ${nbNm} go straight (white) with no turn on either side`
          : `force the adjacent white circle at ${nbNm} straight on both sides`;
        const otherPhrase = info.otherBlocked
          ? 'the other axis is blocked'
          : 'the other axis cannot make a valid white-circle turn either';
        nudge = `Look at gray circle ${cellName(P, c)} and the adjacent ${nbKind} at ${nbNm} — could ${cellName(P, c)} go straight as white?`;
        text = `If gray circle ${cellName(P, c)} were white, going straight through ${cellName(P, c)} would ${forcePhrase} (${why}), and ${otherPhrase} — so ${cellName(P, c)} must be a black circle.`;
      } else {
        nudge = `Look at the gray circle at ${cellName(P, c)} — check whether it could satisfy the white-circle turn rule on either axis.`;
        text = `If the gray circle at ${cellName(P, c)} were white, it could not make a required 90° turn on either axis; so it must be a black circle.`;
      }
      break;
    }
    case 'grayCommonEdge': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the gray circle at ${cellName(P, c)} — check which segment(s) are forced whether it ends up white or black.`;
      text = `Whether the gray circle at ${cellName(P, c)} is white or black, it must ${describeMarks(P, targets)}.`;
      break;
    }
    case 'whiteStraight': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the white circle at ${cellName(P, c)} — check which way the loop can pass straight through it.`;
      text = `The white circle at ${cellName(P, c)} cannot go ${info.axis === 'v' ? 'horizontally' : 'vertically'}, so the loop must go straight ${info.axis === 'v' ? 'vertically' : 'horizontally'} through it.`;
      break;
    }
    case 'blackExtend': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the black circle at ${cellName(P, c)} — a segment already leaves it, so check how far straight it must go.`;
      text = `The black circle at ${cellName(P, c)} leaves ${DIR_WORD[info.dir]}, so it must go straight two cells ${DIR_WORD[info.dir]} and cannot exit ${DIR_WORD[info.dir ^ 2]}.`;
      break;
    }
    case 'blackWall': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the black circle at ${cellName(P, c)} — check whether it has room for two straight segments in each direction.`;
      const why = info.nearEdge ? `too close to the ${EDGE_WORD[info.blockedDir]} edge` : `blocked ${DIR_WORD[info.blockedDir]}`;
      text = `The black circle at ${cellName(P, c)} is ${why} to go two straight cells ${DIR_WORD[info.blockedDir]}, so it must go two cells ${DIR_WORD[info.dir]}.`;
      break;
    }
    case 'blackAdjacent': {
      const c = info.cell, o = info.other;
      roles.clue.push(c, o);
      nudgeRoles.clue.push(c, o);
      nudge = `Look at the touching black circles at ${cellName(P, c)} and ${cellName(P, o)} — can the loop connect them?`;
      text = `The touching black circles at ${cellName(P, c)} and ${cellName(P, o)} cannot connect (each must go straight through its neighbor), so ${cellName(P, c)} goes two cells ${DIR_WORD[info.dir]}.`;
      break;
    }
    case 'whiteMustTurn': {
      const c = info.cell;
      roles.clue.push(c);
      roles.focus.push(info.turnEnd);
      roles.path.push(info.straightEnd);
      nudgeRoles.clue.push(c);
      nudge = `Look at the white circle at ${cellName(P, c)} — remember the loop must turn 90° immediately before or after it.`;
      text = `The white circle at ${cellName(P, c)} goes straight through ${cellName(P, info.straightEnd)}, so the loop must turn at ${cellName(P, info.turnEnd)} (cross out ${edgeName(P, info.edge)}).`;
      break;
    }
    case 'deadEnd': {
      const c = info.cell;
      roles.focus.push(c);
      nudgeRoles.focus.push(c);
      nudge = `Look at ${cellName(P, c)} — count how many exits it has left.`;
      text = `${cellName(P, c)} has only one available exit left, so the loop cannot pass through it (cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}).`;
      break;
    }
    case 'forcedExits': {
      const c = info.cell;
      roles.focus.push(c);
      nudgeRoles.focus.push(c);
      for (const x of info.edges || []) {
        const [a, b] = edgeCells(P, x);
        roles.exit.push(a === c ? b : a);
      }
      nudge = `Look at ${cellName(P, c)} — it is on the loop, so count how many available exits it has left.`;
      text = `${cellName(P, c)} is on the loop and has only two exits left, so it must use ${joinList(targets.segOn.map((x) => edgeName(P, x)))}.`;
      break;
    }
    case 'blackPerp': {
      const c = info.cell;
      roles.clue.push(c);
      roles.problem.push(info.sideCell);
      nudgeRoles.clue.push(c);
      nudge = `Look at the black circle at ${cellName(P, c)} — check the segments around its neighbors to see which way it can extend.`;
      text = `The black circle at ${cellName(P, c)} cannot enter ${cellName(P, info.sideCell)} (which already has a perpendicular segment), so it must go two cells ${DIR_WORD[info.dir]}.`;
      break;
    }
    case 'whiteBothStraight': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the white circle at ${cellName(P, c)} — check whether one direction would stop it from turning at either end.`;
      text = `If the white circle at ${cellName(P, c)} went ${info.blockedAxis === 'v' ? 'vertically' : 'horizontally'}, both ends would go straight without turning; so it must go straight ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      break;
    }
    case 'noEarlyClose': {
      roles.path.push(info.a, info.b);
      nudgeRoles.path.push(info.a, info.b);
      nudge = `Look at ${cellName(P, info.a)} and ${cellName(P, info.b)} — check if they are both ends of the same open path.`;
      const tgt = findCloseTarget(P, info);
      if (tgt) {
        if (tgt.faces) faces = tgt.faces;
        if (tgt.cells && tgt.cells.length) {
          roles.clue.push(...tgt.cells);
          nudgeRoles.clue.push(...tgt.cells);
        }
        text = `${cellName(P, info.a)} and ${cellName(P, info.b)} are the two ends of the same open path, and closing them with ${edgeName(P, info.edge)} would leave ${tgt.label} unsatisfied — so ${edgeName(P, info.edge)} must be off.`;
      } else {
        text = `${cellName(P, info.a)} and ${cellName(P, info.b)} are the two ends of the same open path while other loop cells lie outside it, so ${edgeName(P, info.edge)} cannot connect them.`;
      }
      break;
    }
    case 'samePathExits': {
      roles.focus.push(info.cell);
      roles.path.push(info.a, info.b);
      nudgeRoles.focus.push(info.cell);
      nudgeRoles.path.push(info.a, info.b);
      nudge = `Look at ${cellName(P, info.cell)} and the two ends of the same path (${cellName(P, info.a)} and ${cellName(P, info.b)}) — avoid closing the loop early.`;
      text = `${cellName(P, info.cell)} is on the loop with three exits, and two of them (${cellName(P, info.a)} and ${cellName(P, info.b)}) lead to the ends of one path; using both would close the loop early, so it must take ${edgeName(P, info.edge)}.`;
      break;
    }
    case 'closingCell': {
      roles.focus.push(info.cell);
      roles.path.push(info.a, info.b);
      nudgeRoles.focus.push(info.cell);
      nudgeRoles.path.push(info.a, info.b);
      const tgt = findCloseTarget(P, info);
      if (tgt) {
        if (tgt.cells) { roles.problem.push(...tgt.cells); nudgeRoles.clue.push(...tgt.cells); }
        if (tgt.faces) {
          faces = { anchored: true, in: [], out: [], clue: [], focus: [], problem: [] };
          for (const f of tgt.faces.in || []) faces.in.push(f);
          for (const f of tgt.faces.out || []) faces.out.push(f);
          for (const f of tgt.faces.problem || []) faces.problem.push(f);
        }
        nudge = `Look at ${cellName(P, info.cell)} — check what happens to ${tgt.shortLabel || tgt.label} if the loop passes through it between ${cellName(P, info.a)} and ${cellName(P, info.b)}.`;
        text = `${cellName(P, info.cell)} has only two exits left, and both lead to the ends of one path (${cellName(P, info.a)} and ${cellName(P, info.b)}): using it would close the loop early and leave ${tgt.label} unsatisfied, so cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}.`;
      } else {
        nudge = `Look at ${cellName(P, info.cell)} — check what happens if the loop passes through it between ${cellName(P, info.a)} and ${cellName(P, info.b)}.`;
        text = `${cellName(P, info.cell)} has only two exits left, and both lead to the ends of one path (${cellName(P, info.a)} and ${cellName(P, info.b)}): using it would close the loop early, so cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}.`;
      }
      break;
    }
    case 'threeWhites': {
      roles.clue.push(...info.cells);
      nudgeRoles.clue.push(...info.cells);
      nudge = `Look at the three white circles in a row (${joinList(info.cells.map((i) => cellName(P, i)))}) — can the loop run along the row?`;
      text = `Three white circles in a row (${joinList(info.cells.map((i) => cellName(P, i)))}) cannot go along the row because the middle circle would fail to turn at either end; all three must cross ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      break;
    }
    case 'twoWhitesStraight': {
      roles.clue.push(info.w1, info.w2);
      nudgeRoles.clue.push(info.w1, info.w2);
      nudge = `Look at the touching white circles at ${cellName(P, info.w1)} and ${cellName(P, info.w2)} — check if the loop can join them.`;
      text = `The touching white circles at ${cellName(P, info.w1)} and ${cellName(P, info.w2)} cannot join because ${edgeName(P, info.farEdge)} already continues straight past ${cellName(P, info.w1)}; both must go ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      break;
    }
    case 'whiteNoTurnAxis': {
      roles.clue.push(info.cell);
      roles.problem.push(...(info.ends || []));
      nudgeRoles.clue.push(info.cell);
      nudge = `Look at the white circle at ${cellName(P, info.cell)} — check whether one axis can make a required 90° turn at either end.`;
      const reasonText = (cell, r) => {
        const nm = cellName(P, cell);
        if (r === 'white') return `${nm} is a white circle`;
        if (r === 'straight') return `${nm} already goes straight`;
        return `${nm} has both turns blocked`;
      };
      const blocked = info.blockedAxis === 'v' ? 'vertically' : info.blockedAxis === 'h' ? 'horizontally' : (info.axis === 'v' ? 'horizontally' : 'vertically');
      const why = info.ends && info.reasons && info.ends.length === 2
        ? ` (${reasonText(info.ends[0], info.reasons[0])} and ${reasonText(info.ends[1], info.reasons[1])})`
        : '';
      text = `The white circle at ${cellName(P, info.cell)} must turn at one of its two ends, so it cannot go ${blocked}${why}; it must go ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      break;
    }
    case 'midNoEarlyClose': {
      const m = P.hasMidloop && info.dotIdx !== undefined ? P.midloop[info.dotIdx] : null;
      const loc = m ? (m.dir === 'C' ? cellName(P, m.cell) : `${cellName(P, m.a)}–${cellName(P, m.b)}`) : '';
      if (m) {
        if (m.dir === 'C') { roles.clue.push(m.cell); nudgeRoles.clue.push(m.cell); }
        else { roles.clue.push(m.a, m.b); nudgeRoles.clue.push(m.a, m.b); }
      }
      nudge = `Look at the Mid-loop dot at ${loc}.`;
      const tgt = findCloseTarget(P, info);
      const offStr = describeMarks(P, targets);
      if (tgt) {
        if (tgt.faces) faces = tgt.faces;
        if (tgt.cells && tgt.cells.length) roles.clue.push(...tgt.cells);
        text = `Extending the Mid-loop dot at ${loc} one step further on both sides would close the loop early before ${tgt.label} is satisfied, so ${offStr}.`;
      } else {
        text = `Extending the Mid-loop dot at ${loc} one step further on both sides would close into a separate mini-loop, so ${offStr}.`;
      }
      break;
    }
    case 'blackNoEarlyClose': {
      roles.clue.push(info.cell);
      roles.path.push(info.cell, info.target);
      roles.focus.push(info.mid);
      nudgeRoles.clue.push(info.cell);
      nudgeRoles.path.push(info.cell, info.target);
      nudge = `Look at the black circle at ${cellName(P, info.cell)} and the other end of its path at ${cellName(P, info.target)} — avoid closing the loop early.`;
      text = `${cellName(P, info.cell)} and ${cellName(P, info.target)} are the two ends of one open path while other loop cells lie outside it, so the black circle at ${cellName(P, info.cell)} cannot extend two cells ${DIR_WORD[info.blockedDir]} into ${cellName(P, info.target)}; it must go two cells ${DIR_WORD[info.dir]}.`;
      break;
    }
    case 'grayNoEarlyClose': {
      roles.clue.push(info.cell);
      roles.path.push(info.cell, info.target);
      roles.focus.push(info.mid);
      nudgeRoles.clue.push(info.cell);
      nudgeRoles.path.push(info.cell, info.target);
      const tgt = findCloseTarget(P, info);
      const closeWhy = tgt
        ? `before ${tgt.label} is satisfied`
        : 'while other loop cells lie outside it';
      nudge = `Look at gray circle ${cellName(P, info.cell)} and the other end of its path at ${cellName(P, info.target)} — what happens if ${cellName(P, info.cell)} turns ${DIR_WORD[info.blockedDir]} as a black circle?`;
      text = `${cellName(P, info.cell)} and ${cellName(P, info.target)} are the two ends of one open path; turning ${DIR_WORD[info.blockedDir]} at gray circle ${cellName(P, info.cell)} would make it black and force a two-cell leg into ${cellName(P, info.target)}, closing the loop early ${closeWhy} — so cross out ${edgeName(P, info.edge)}.`;
      break;
    }
    case 'blackSandwich': {
      roles.clue.push(info.b1, info.b2);
      roles.focus.push(info.cell);
      nudgeRoles.clue.push(info.b1, info.b2);
      nudgeRoles.focus.push(info.cell);
      const b1n = cellName(P, info.b1), b2n = cellName(P, info.b2), cn = cellName(P, info.cell);
      const blkWhy = info.blockedEdge >= 0 ? `${edgeName(P, info.blockedEdge)} is crossed out` : 'the opposite side is the border';
      nudge = `Look at ${cn} between black circles ${b1n} and ${b2n} — can the loop turn at ${cn}?`;
      text = `${cn} sits between black circles ${b1n} and ${b2n}, so the loop cannot turn there (turning would end a black circle's leg after 1 segment). Since ${blkWhy}, cross out ${edgeName(P, info.edge)}.`;
      break;
    }
    case 'blackTwoDiagWhites': {
      roles.clue.push(info.cell, ...info.whites);
      nudgeRoles.clue.push(info.cell, ...info.whites);
      nudge = `Look at the black circle at ${cellName(P, info.cell)} and the two diagonal white circles at ${cellName(P, info.whites[0])} and ${cellName(P, info.whites[1])} — can the black circle send a ray between them?`;
      text = `The black circle at ${cellName(P, info.cell)} cannot send a ray ${DIR_WORD[info.blockedDir]} between the two diagonal white circles at ${cellName(P, info.whites[0])} and ${cellName(P, info.whites[1])} (doing so would block whichever side its second leg takes); so it must go two cells ${DIR_WORD[info.dir]}.`;
      break;
    }
    case 'blackDiagWhite': {
      const bn = cellName(P, info.cell);
      if (info.mode === 'oppCorner') {
        const wn = cellName(P, info.white), cn = cellName(P, info.corner);
        roles.clue.push(info.cell, info.white);
        roles.focus.push(info.corner);
        nudgeRoles.clue.push(info.cell, info.white);
        nudgeRoles.focus.push(info.corner);
        nudge = `Look at corner ${cn} opposite diagonal white circle ${wn} across black circle ${bn}.`;
        text = `Turning at ${cn} along both sides next to black circle ${bn} would block both of ${bn}'s opposite legs and force ${bn} into both sides of diagonal white circle ${wn} — impossible. So ${describeMarks(P, targets)}.`;
      } else if (info.mode === 'oppDiagWhites') {
        const w1n = cellName(P, info.whites[0]), w2n = cellName(P, info.whites[1]), mn = cellName(P, info.mid);
        roles.clue.push(info.cell, info.whites[0], info.whites[1]);
        roles.focus.push(info.mid);
        nudgeRoles.clue.push(info.cell, info.whites[0], info.whites[1]);
        nudgeRoles.focus.push(info.mid);
        nudge = `Look at black circle ${bn} between opposite diagonal white circles ${w1n} and ${w2n}, and check ${mn}.`;
        text = `Black circle ${bn} cannot flank either diagonal white (${w1n} or ${w2n}): whether ${bn} goes ${DIR_WORD[info.dir]} directly or goes the opposite way (pushing ${w2n} straight into ${mn}), ${edgeName(P, info.edge)} is forced — draw ${edgeName(P, info.edge)}.`;
      } else {
        const wn = cellName(P, info.white);
        roles.clue.push(info.cell, info.white);
        nudgeRoles.clue.push(info.cell, info.white);
        nudge = `Look at black circle ${bn} and diagonal white circle ${wn} — ${bn} must go ${DIR_WORD[info.forcedDir]}.`;
        text = `Black circle ${bn} must go ${DIR_WORD[info.forcedDir]}, so it cannot also go ${DIR_WORD[info.blockedDir]} (that would run straight past both touching sides of diagonal white circle ${wn}) — it must go two cells ${DIR_WORD[info.dir]}.`;
      }
      break;
    }
    case 'blackWhiteNoTurn': {
      roles.clue.push(info.cell, info.target);
      roles.problem.push(info.farCell);
      nudgeRoles.clue.push(info.cell, info.target);
      nudge = `Look at the black circle at ${cellName(P, info.cell)} and the white circle at ${cellName(P, info.target)} — check whether the white circle could still turn if the black circle extends into it.`;
      const farNm = cellName(P, info.farCell);
      const why = info.reason === 'white'
        ? `${farNm} is another white circle`
        : info.reason === 'straight'
          ? `${farNm} already continues straight`
          : `${farNm} has both turns blocked`;
      text = `The black circle at ${cellName(P, info.cell)} cannot extend into the white circle at ${cellName(P, info.target)} because ${why}, leaving ${cellName(P, info.target)} unable to turn on either side; so ${cellName(P, info.cell)} must go two cells ${DIR_WORD[info.dir]}.`;
      break;
    }
    case 'blackMustVisitReach': {
      roles.clue.push(info.b);
      roles.focus.push(info.j);
      nudgeRoles.clue.push(info.b);
      nudgeRoles.focus.push(info.j);
      const hv = info.kind ? VARIANTS_CANONICAL.find((v) => v.id === info.kind) : null;
      const kindLbl = hv && hv.hintClueLabel
        ? hv.hintClueLabel
        : info.kind === 'circle' ? 'the circle' : null;
      const subj = kindLbl ? `${kindLbl} at ${cellName(P, info.j)}` : cellName(P, info.j);
      nudge = `Look at the black circle at ${cellName(P, info.b)} and ${kindLbl ? `${kindLbl} at ${cellName(P, info.j)}` : `its must-visit neighbor ${cellName(P, info.j)}`} — check how the loop can reach both.`;
      text = `Because ${subj} must be visited and is already blocked on one perpendicular side, crossing out ${edgeName(P, info.edge)} would also block the black circle at ${cellName(P, info.b)} from entering through ${edgeName(P, info.eTo)} — stranding ${cellName(P, info.j)}. So draw ${edgeName(P, info.edge)}.`;
      break;
    }
    case 'whiteCornerPinch': {
      roles.focus.push(info.cell);
      roles.clue.push(info.white);
      roles.problem.push(...info.neighbors);
      nudgeRoles.focus.push(info.cell);
      nudgeRoles.clue.push(info.white);
      nudge = `Look at ${cellName(P, info.cell)} beside the white circle at ${cellName(P, info.white)} — check what happens to the white circle if the loop passes through ${cellName(P, info.cell)}.`;
      text = `${cellName(P, info.cell)} has only two exits left, pointing to ${cellName(P, info.neighbors[0])} and ${cellName(P, info.neighbors[1])}, which both already have a segment; passing through ${cellName(P, info.cell)} would fill both neighbors and cut off the white circle at ${cellName(P, info.white)} on both axes, so cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}.`;
      break;
    }
    case 'whiteDeadEndPinch': {
      roles.focus.push(...info.active);
      roles.clue.push(info.white);
      roles.problem.push(info.dead);
      nudgeRoles.focus.push(...info.active);
      nudgeRoles.clue.push(info.white);
      nudge = `Look at the 2×2 area around the white circle at ${cellName(P, info.white)} — check what happens if the two nearby open ends connect.`;
      text = `Drawing ${edgeName(P, info.edge)} would fill both ${cellName(P, info.active[0])} and ${cellName(P, info.active[1])}, turning ${cellName(P, info.dead)} into a dead end and cutting off the white circle at ${cellName(P, info.white)} on both axes; so cross out ${edgeName(P, info.edge)}.`;
      break;
    }
    case 'boxStrand': {
      roles.focus.push(info.a, info.b);
      roles.problem.push(info.active, info.stranded);
      nudgeRoles.focus.push(info.a, info.b);
      nudgeRoles.area.push(info.a, info.b, info.active, info.stranded);
      nudge = `Look at the 2×2 box around ${cellName(P, info.a)} and ${cellName(P, info.b)} — check whether closing off one side strands an open end inside.`;
      text = `Drawing ${edgeName(P, info.edge)} would fill both ${cellName(P, info.a)} and ${cellName(P, info.b)}, sealing both escapes of the adjacent pair ${cellName(P, info.active)}–${cellName(P, info.stranded)} and stranding the open end at ${cellName(P, info.active)}; so cross out ${edgeName(P, info.edge)}.`;
      break;
    }
    case 'corridorNoEarlyClose': {
      roles.area.push(...info.cells);
      nudgeRoles.area.push(...info.cells);
      if (info.closed) {
        nudge = `Look at the isolated ring of two-exit corners (${joinList(info.cells.map((k) => cellName(P, k)))}) — check what happens if the loop enters it.`;
        text = `The isolated ring of two-exit corners (${joinList(info.cells.map((k) => cellName(P, k)))}) has no exits out: entering it would close a separate mini-loop, so ${describeMarks(P, targets)}.`;
      } else {
        roles.path.push(info.a, info.b);
        nudgeRoles.path.push(info.a, info.b);
        const tgt = findCloseTarget(P, info);
        const why = tgt ? `before ${tgt.shortLabel || tgt.label} is satisfied` : `while other loop cells lie outside it`;
        nudge = `Look at the narrow corridor between ${cellName(P, info.a)} and ${cellName(P, info.b)} — check what happens to the loop if it enters.`;
        text = `The forced corridor (${joinList(info.cells.map((k) => cellName(P, k)))}) only connects the two ends of one open path (${cellName(P, info.a)} and ${cellName(P, info.b)}) ${why}: entering it would close the loop early, so ${describeMarks(P, targets)}.`;
      }
      break;
    }
    case 'faceShade': {
      const [a, b] = edgeCells(P, info.edge);
      roles.focus.push(a, b);
      nudgeRoles.focus.push(a, b);
      if (info.clues && info.clues.length) {
        roles.clue.push(...info.clues);
        nudgeRoles.clue.push(...info.clues);
      }
      nudge = 'Look at the highlighted edge — use Inside/Outside shading to compare the two squares on either side.';
      faces = { in: info.facesIn || [], out: info.facesOut || [], anchored: true };
      const sideName = (par) => (par === 1 ? 'Inside' : 'Outside');
      text = info.val === E_ON
        ? `Inside/outside shading puts opposite sides (${sideName(info.parA)} and ${sideName(info.parB)}) across the marked edge, so the loop must cross between them.`
        : `Inside/outside shading puts ${sideName(info.parA)} on both sides of the marked edge, so the loop cannot pass between them.`;
      break;
    }
    case 'shadeConnect':
    case 'shadeConnectClue': {
      const isOut = info.side === 0;
      const trapped = info.trapped || [];
      const shortMove = (faceTag = null) => {
        if (targets.faceIn.length && targets.faceOut.length) return 'shade each side accordingly';
        if (targets.faceIn.length) {
          return faceTag && targets.faceIn.length === 1
            ? `shade ${faceTag} Inside`
            : `shade the highlighted ${targets.faceIn.length === 1 ? 'square' : 'squares'} Inside`;
        }
        if (targets.faceOut.length) {
          return faceTag && targets.faceOut.length === 1
            ? `shade ${faceTag} Outside`
            : `shade the highlighted ${targets.faceOut.length === 1 ? 'square' : 'squares'} Outside`;
        }
        if (targets.segOn.length + targets.segOff.length === 1) {
          return targets.segOn.length ? 'draw the marked edge' : 'cross out the marked edge';
        }
        return describeMarks(P, targets);
      };
      if (info.mode === 'pocketIn' || info.mode === 'pocketOut') {
        const pkt = info.pocketFaces || [info.face];
        const isSingle = pkt.length === 1;
        const pktDesc = isSingle ? 'the highlighted square' : `the highlighted ${pkt.length}-square pocket`;
        const pktDescCap = isSingle ? 'The highlighted square' : `The highlighted ${pkt.length}-square pocket`;
        const isFaceMove = targets.faceIn.length > 0 || targets.faceOut.length > 0;
        if (info.mode === 'pocketIn') {
          faces = {
            in: info.wallFaces || [],
            out: [],
            clue: [],
            focus: pkt,
            anchored: true,
          };
          nudge = `Look at ${pktDesc} — check whether it can reach the outside border without crossing the loop or Inside squares.`;
          text = isFaceMove
            ? `${pktDescCap} cannot reach the outside border without crossing the loop or Inside squares, so it cannot be Outside — ${shortMove()}.`
            : `${pktDescCap} cannot reach the outside border without crossing the loop or Inside squares, so it must be Inside — ${shortMove()}.`;
        } else {
          faces = {
            in: info.inFaces || [],
            out: info.wallFaces || [],
            clue: [],
            focus: pkt,
            anchored: true,
          };
          nudge = `Look at ${pktDesc} — check whether it can connect to the loop’s interior without crossing the loop or Outside squares.`;
          text = isFaceMove
            ? `${pktDescCap} is completely cut off from the loop’s interior by loop segments and Outside squares, so it cannot be Inside — ${shortMove()}.`
            : `${pktDescCap} is completely cut off from the loop’s interior by loop segments and Outside squares, so it must be Outside — ${shortMove()}.`;
        }
      } else if (info.mode === 'anchorOutTrap' || info.mode === 'anchorInTrap' || info.mode === 'anchorInSplit') {
        const trapList = trapped.length ? trapped : [info.trappedFace ?? info.face];
        const trapPlural = trapList.length > 1 && trapList.length <= 2;
        const trapDesc = trapList.length === 1
          ? `square ${ann.face(trapList[0])}`
          : (trapList.length === 2 ? `squares ${ann.face(trapList[0])} and ${ann.face(trapList[1])}` : `the hatched ${trapList.length}-square region`);
        const trapNudgeDesc = trapList.length === 1 ? 'the highlighted square' : `the highlighted ${trapList.length}-square region`;
        const trapPronoun = trapPlural ? 'they' : 'it';
        const wallOpp = info.wallOppFaces || [];
        const wallClause = wallOpp.length === 0
          ? ''
          : (wallOpp.length <= 3
            ? ` (blocking at ${joinList(wallOpp.map((f) => ann.face(f)))})`
            : ` (blocking at ${joinList(wallOpp.slice(0, 2).map((f) => ann.face(f)))} and ${wallOpp.length - 2} more)`);
        const isFaceMove = targets.faceIn.length > 0 || targets.faceOut.length > 0;
        const isInTrap = info.mode === 'anchorInTrap' || info.mode === 'anchorInSplit';
        // Avoid painting inverted or duplicate tints underneath targets.faceIn / targets.faceOut;
        // use diagonal orange hatch (`problem`) on the trapped squares and reserve `nudgeFocus` for stage-1.
        faces = {
          in: isFaceMove ? [] : (isInTrap ? (info.oppFaces || []) : (info.sameFaces || trapList)),
          out: isFaceMove ? [] : (isInTrap ? (info.sameFaces || trapList) : (info.oppFaces || [])),
          clue: [],
          focus: [],
          nudgeFocus: trapList,
          problem: trapList,
          anchored: true,
        };
        if (info.mode === 'anchorOutTrap') {
          nudge = `Look at ${trapNudgeDesc} — check whether that side of the linked shading group can reach the outside border.`;
          text = `Loop lines, ✕ marks, and clues link the highlighted squares into two opposite sides (one Inside, one Outside). If ${trapDesc} were Outside, ${trapPronoun} would be sealed off from the board border by the loop, existing Inside squares, and the opposite side${wallClause} — impossible for a single loop. So that side must be Inside.`;
        } else if (info.mode === 'anchorInSplit') {
          const inGroup = trapList.length === 1
            ? `Inside ${trapDesc}`
            : (trapList.length === 2 ? `Inside ${trapDesc}` : `the hatched ${trapList.length}-square Inside group`);
          const wallText = wallOpp.length === 0
            ? 'the linked shading wall'
            : (wallOpp.length === 1
              ? `linked square ${ann.face(wallOpp[0])}`
              : (wallOpp.length <= 3
                ? `the linked wall at ${joinList(wallOpp.map((f) => ann.face(f)))}`
                : `the linked wall at ${joinList(wallOpp.slice(0, 2).map((f) => ann.face(f)))} and ${wallOpp.length - 2} more`));
          nudge = `Look at the highlighted Inside ${trapList.length === 1 ? 'square' : 'group'} — check whether it can stay connected to the rest of the loop’s interior.`;
          text = `${inGroup[0].toUpperCase()}${inGroup.slice(1)} would be cut off from the rest of the loop’s interior if ${wallText} were Outside — impossible for a single loop. So that side must be Inside (and its opposite side Outside).`;
        } else {
          nudge = `Look at ${trapNudgeDesc} — check whether that side of the linked shading group can connect to the existing Inside squares.`;
          text = `Loop lines, ✕ marks, and clues link the highlighted squares into two opposite sides (one Inside, one Outside). If ${trapDesc} were Inside, ${trapPronoun} would be cut off from the existing Inside squares by the loop, the board border, and the opposite side${wallClause} — impossible for a single loop. So that side must be Outside.`;
        }
      } else if (info.mode === 'relFace') {
        faces = {
          in: info.sameFaces || trapped,
          out: info.oppFaces || [],
          clue: [],
          focus: info.focusFaces || [info.face],
          anchored: false,
        };
        const fTag = ann.face(info.face);
        const tTag = ann.face(info.trappedFace);
        nudge = 'Look at the highlighted square and the Side A squares — check how they can stay connected.';
        text = `Loop lines, ✕ marks, and clues put the Side A squares on the same side of the loop. If ${fTag} were on the opposite side, ${tTag} would be cut off from the rest of its side — impossible for a single loop. So ${fTag} must match Side A — ${shortMove(fTag)}.`;
      } else if (info.mode === 'relEdge') {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        nudgeRoles.focus.push(a, b);
        faces = {
          in: info.sameFaces || trapped,
          out: info.oppFaces || [],
          clue: [],
          focus: [],
          anchored: false,
        };
        const trapDesc = trapped.length === 2
          ? `${ann.face(trapped[0])} and ${ann.face(trapped[1])}`
          : ann.face(info.trappedFace);
        nudge = 'Look at the highlighted edge and the Side A squares — check how they can stay connected.';
        text = `Drawing the marked edge would split the Side A squares (trapping ${trapDesc}), so cross it out.`;
      } else if (info.mode === 'outFace' || info.mode === 'inFace') {
        faces = {
          in: isOut ? [] : trapped,
          out: isOut ? trapped : [],
          clue: [],
          focus: info.focusFaces || [info.face],
          anchored: true,
        };
        const opp = isOut ? 'Inside' : 'Outside';
        const keep = isOut ? 'Outside' : 'Inside';
        const fTag = ann.face(info.face);
        const tTag = ann.face(info.trappedFace);
        const reason = isOut
          ? `${tTag} would be trapped with no way out to the border`
          : `${tTag} would be cut off from the rest of the loop’s interior`;
        nudge = `Look at the highlighted square and the ${keep} pocket — check how the pocket can connect.`;
        const isFaceMove = targets.faceIn.length > 0 || targets.faceOut.length > 0;
        text = isFaceMove
          ? `If ${fTag} were ${opp}, ${reason} — so ${shortMove(fTag)}.`
          : `If ${fTag} were ${opp}, ${reason}. So ${fTag} must be ${keep} — ${shortMove(fTag)}.`;
      } else {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        nudgeRoles.focus.push(a, b);
        faces = {
          in: isOut ? [] : trapped,
          out: isOut ? trapped : [],
          clue: [],
          focus: [],
          anchored: true,
        };
        const tTag = ann.face(info.trappedFace);
        const reason = isOut
          ? `${tTag} would be sealed off from the border`
          : `${tTag} would be disconnected from the rest of the interior`;
        nudge = `Look at the highlighted edge and the ${isOut ? 'Outside' : 'Inside'} pocket — check how the pocket can connect.`;
        text = `Drawing the marked edge would close the last passage so ${reason}, so cross it out.`;
      }
      break;
    }
    case 'clueShade':
    case 'faceClue':
    case 'faceClueChain':
    case 'faceSlither':
    case 'faceSlitherChain':
    case 'blockFaceParity': {
      const isFaceMove = Boolean(info.faceOnly || targets.faceIn.length || targets.faceOut.length);
      const targetFaceList = [...targets.faceIn, ...targets.faceOut];
      if (!isFaceMove) {
        const edgeList = info.edges || [info.edge];
        for (const ex of edgeList) {
          const [a, b] = edgeCells(P, ex);
          roles.focus.push(a, b);
          nudgeRoles.focus.push(a, b);
        }
      }
      roles.clue.push(...(info.clues || []));
      nudgeRoles.clue.push(...(info.clues || []));
      const isSl = rule === 'faceSlither' || rule === 'faceSlitherChain' || rule === 'blockFaceParity' || (rule === 'clueShade' && (info.slitherFaces?.length > 0));
      const clueCells = info.clues || [];
      const slFaces = info.slitherFaces || [];
      const slCount = slFaces.length;
      const slitherCounts = new Map();
      if (P.hasSlither) {
        for (const sf of slFaces) {
          const n = P.slitherNum[sf];
          if (n >= 0) slitherCounts.set(n, (slitherCounts.get(n) || 0) + 1);
        }
      }
      const targetStr = isFaceMove
        ? `the highlighted ${targetFaceList.length === 1 ? 'square' : 'squares'}`
        : 'the highlighted edge';
      const hasCircleClues = clueCells.some((c) => P.clue[c] !== 0);
      const activeVariants = VARIANTS_CANONICAL.filter((v) => v.active(P));
      const variantCopies = [];
      for (const v of activeVariants) {
        if (v.faceParityCopy) {
          const cp = v.faceParityCopy(P, clueCells, targetStr);
          if (cp) variantCopies.push(cp);
        }
      }
      nudge = isFaceMove
        ? (isSl && slCount > 0
          ? `Look at ${targetStr} and the highlighted numbered ${slCount === 1 ? 'square' : 'squares'} — use Inside/Outside shading to deduce ${targetFaceList.length === 1 ? 'its color' : 'their colors'}.`
          : clueCells.length
            ? `Look at ${targetStr} and the highlighted ${clueCells.length === 1 ? 'clue' : 'clues'} — use Inside/Outside shading to deduce ${targetFaceList.length === 1 ? 'its color' : 'their colors'}.`
            : `Look at ${targetStr} — use Inside/Outside shading to deduce ${targetFaceList.length === 1 ? 'its color' : 'their colors'}.`)
        : isSl
          ? 'Look at the highlighted edge — use Inside/Outside shading around the numbered squares to compare the two sides.'
          : clueCells.length
            ? (variantCopies.length === 1 && !hasCircleClues
              ? variantCopies[0].nudge
              : variantCopies.length > 0
                ? 'Look at the highlighted edge and clues — use Inside/Outside shading to compare the squares on either side.'
                : 'Look at the highlighted edge and circles — use circle Inside/Outside shading to compare the squares on either side.')
            : 'Look at the highlighted edge — use relative Inside/Outside shading to compare the squares on either side.';
      const flatReal = (info.chains || []).flat().filter((s) => s.reason.kind !== 'knownFace');
      const fClueOf = (f) => (P.faceRep ? P.faceRep[f] : f);
      const directOppStep = !isFaceMove && flatReal.length === 1
        && flatReal[0].reason.kind === 'slitherPair'
        && flatReal[0].reason.fromXor === 1
        && (flatReal[0].reason.n === 1 || flatReal[0].reason.n === 3)
        && (info.fA === fClueOf(flatReal[0].reason.face) || info.fB === fClueOf(flatReal[0].reason.face))
        ? flatReal[0] : null;
      const directCountStep = !isFaceMove && !info.anchored && flatReal.length === 1
        && flatReal[0].reason.kind === 'slitherCount'
        && (flatReal[0].reason.mode === 'done' || flatReal[0].reason.mode === 'fill')
        ? flatReal[0] : null;

      if (directOppStep) {
        const r = directOppStep.reason;
        const pr = directOppStep.premise;
        const edgeList = info.edges || [info.edge];
        const multi = edgeList.length >= 2;
        const sq = slitherCounts.get(r.n) === 1
          ? `the highlighted ${r.n}`
          : `the ${r.n} square ${ann.face(r.face)}`;
        const sqCap = `${sq[0].toUpperCase()}${sq.slice(1)}`;
        const budget = r.n === 1 ? 'loop edge' : 'single non-loop side';
        const nudgeBudget = r.n === 1 ? 'single loop edge' : 'single non-loop side';
        const action = r.n === 1
          ? (multi ? 'cross out its other two edges' : 'cross out the marked edge')
          : (multi ? 'draw its other two edges' : 'draw the marked edge');
        if (pr && pr.kind === 'shadedPair' && pr.anchored) {
          const inF = pr.parU === 1 ? pr.u : pr.v;
          const outF = pr.parU === 0 ? pr.u : pr.v;
          faces = {
            in: inF !== info.EXT ? [inF] : [],
            out: outF !== info.EXT ? [outF] : [],
            clue: [r.face],
            focus: [],
            anchored: true,
          };
          nudge = `Look at ${sq} and its two opposite-colored neighbors — where must its ${nudgeBudget} go?`;
          text = outF === info.EXT
            ? `${sqCap} touches both Inside (${ann.face(inF)}) and the outside border (Outside), so its ${budget} must lie on one of those two sides — ${action}.`
            : `${sqCap} has two opposite-colored neighbors (${ann.face(inF)} Inside and ${ann.face(outF)} Outside), so its ${budget} must lie between it and one of them — ${action}.`;
          break;
        }
        if (pr && pr.kind === 'shadedPair') {
          faces = {
            in: pr.u !== info.EXT ? [pr.u] : [],
            out: pr.v !== info.EXT ? [pr.v] : [],
            clue: [r.face],
            focus: [],
            anchored: false,
          };
          const uLbl = pr.u === info.EXT ? 'the outside border' : ann.face(pr.u);
          const vLbl = pr.v === info.EXT ? 'the outside border' : ann.face(pr.v);
          nudge = `Look at ${sq} and its two opposite-side neighbors — where must its ${nudgeBudget} go?`;
          text = `${sqCap} has two neighbors on opposite sides (${uLbl} and ${vLbl}), so its ${budget} must lie between it and one of them — ${action}.`;
          break;
        }
        if (pr && pr.kind === 'chained' && pr.steps && pr.steps.length) {
          faces = {
            in: [],
            out: [],
            clue: slFaces,
            focus: [],
            anchored: false,
          };
          const fTag = (_, f) => ann.face(f);
          const singleClue = clueCells.length === 1;
          const linkHelpers = { cellName, faceName: fTag, edgeName, EXT: info.EXT, slitherCounts, singleClue, premiseOnly: true };
          let preText = '';
          for (const v of activeVariants) {
            if (v.describeParityLink) {
              const msg = v.describeParityLink(P, r, '', '', { ...linkHelpers, step: directOppStep });
              if (msg) { preText = msg; break; }
            }
          }
          nudge = `Look at ${sq} and the highlighted clues — use Inside/Outside shading to find two opposite-side neighbors of ${sq}.`;
          text = preText
            ? `Inside/outside shading: ${preText}; that gives ${sq} two neighbors on opposite sides, so its ${budget} must lie on one of those two sides — ${action}.`
            : `${sqCap} has two neighbors on opposite sides, so its ${budget} must lie on one of those two sides — ${action}.`;
          break;
        }
      }

      if (directCountStep) {
        const r = directCountStep.reason;
        const sq = slitherCounts.get(r.n) === 1
          ? `the highlighted ${r.n}`
          : `the ${r.n} square ${ann.face(r.face)}`;
        const sqCap = `${sq[0].toUpperCase()}${sq.slice(1)}`;
        faces = {
          in: info.facesIn || [],
          out: info.facesOut || [],
          clue: slFaces,
          focus: [],
          anchored: false,
        };
        nudge = `Look at ${sq} and the highlighted edge — check how many of its sides already cross the loop.`;
        text = r.mode === 'done'
          ? `${sqCap} already has ${r.n === 1 ? '1 opposite-side neighbor' : `${r.n} opposite-side neighbors`}, so its remaining sides cannot cross the loop — cross out the marked edge.`
          : `${sqCap} needs all remaining sides to cross the loop — draw the marked edge.`;
        break;
      }

      const targetSet = isFaceMove ? new Set(targetFaceList) : null;
      faces = {
        in: isFaceMove ? (info.facesIn || []).filter((f) => !targetSet.has(f)) : (info.facesIn || []),
        out: isFaceMove ? (info.facesOut || []).filter((f) => !targetSet.has(f)) : (info.facesOut || []),
        clue: slFaces,
        focus: isFaceMove ? targetFaceList : [],
        anchored: !!info.anchored,
      };
      const label = (par) => (info.anchored ? (par === 1 ? 'Inside' : 'Outside') : (par === 1 ? 'Side A' : 'Side B'));
      const fTag = (_, f) => ann.face(f);
      const singleClue = clueCells.length === 1;
      const linkHelpers = { cellName, faceName: fTag, edgeName, EXT: info.EXT, slitherCounts, singleClue, seenPremise: new Set() };
      const describeLink = (s, destPar) => {
        const sameColorGroup = isFaceMove && info.targetFaces && info.targetFaces.length > 1
          && info.targetFaces.some((tf) => tf.f === s.to)
          && info.targetFaces.every((tf) => tf.par === destPar);
        const dst = sameColorGroup
          ? joinList(info.targetFaces.map((tf) => ann.face(tf.f)))
          : ann.face(s.to);
        const col = label(destPar);
        const src = s.from === info.EXT ? 'the outside border' : ann.face(s.from);
        switch (s.reason.kind) {
          case 'edgeOn':
            return `crossing the line from ${src} makes ${dst} ${col}`;
          case 'edgeOff':
            return `crossing the ✕ from ${src} keeps ${dst} ${col}`;
          case 'whiteDiag': {
            const wc = singleClue ? 'the white circle' : `white circle ${cellName(P, s.reason.cell)}`;
            return `flipping diagonally from ${src} across ${wc} makes ${dst} ${col}`;
          }
          case 'grayDiag': {
            const gc = singleClue ? 'the gray circle' : `gray circle ${cellName(P, s.reason.cell)}`;
            const turns = s.reason.turns || [];
            const why = turns.length
              ? `which goes straight if white, or can only turn ${turns.join(' or ')} if black`
              : 'where no black turn fits so it must go straight';
            return `across ${gc} (${why}), flipping diagonally from ${src} makes ${dst} ${col}`;
          }
          case 'blackDiag': {
            const bc = singleClue ? 'the black circle' : `black circle ${cellName(P, s.reason.cell)}`;
            if (s.reason.from && s.reason.from.length === 2) {
              const place = (f) => (f === info.EXT ? 'the outside border' : ann.face(f));
              const [u, v] = s.reason.from;
              const rel = s.reason.sameKnown ? 'the same side' : 'opposite sides';
              return `around ${bc} (3-to-1 corner), ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
            }
            return `by the 3-to-1 corner rule at ${bc}, ${dst} is ${col}`;
          }
          case 'blackLeg': {
            const bc = singleClue ? 'the black circle' : `black circle ${cellName(P, s.reason.cell)}`;
            return `${bc}’s forced 2-step leg makes ${dst} ${col}`;
          }
          default:
            for (const v of activeVariants) {
              if (v.describeParityLink) {
                const msg = v.describeParityLink(P, s.reason, dst, col, { ...linkHelpers, step: s });
                if (msg) return msg;
              }
            }
            return `${dst} is ${col}`;
        }
      };
      const allSteps = [];
      const seenEdgePairs = new Set();
      for (const ch of info.chains || []) {
        if (!ch.length) continue;
        let curP = ch[0].from === info.EXT
          ? 0
          : (info.startPar !== undefined && isFaceMove
            ? info.startPar
            : (ch[0].from === info.fA ? info.parA : info.parB));
        for (const s of ch) {
          curP ^= s.xor;
          if (s.reason.kind === 'knownFace') continue;
          // Skip traversing the exact same proof-graph link backwards (e.g. pNear then direct revisiting the same slitherPair)
          const pairKey = s.from < s.to ? `${s.from}:${s.to}` : `${s.to}:${s.from}`;
          if (seenEdgePairs.has(pairKey)) continue;
          seenEdgePairs.add(pairKey);
          const isBasic = s.reason.kind === 'edgeOn' || s.reason.kind === 'edgeOff';
          allSteps.push({ s, curP, isBasic });
        }
      }
      // Keep all non-trivial clue steps so leading edgeOn/edgeOff shading hops never truncate the key deduction
      let picked = allSteps;
      let omitted = 0;
      let truncated = false;
      if (allSteps.length > 4) {
        const clueOnly = allSteps.filter((x) => !x.isBasic);
        if (clueOnly.length > 0 && clueOnly.length <= 4) {
          picked = clueOnly;
        } else {
          picked = allSteps.slice(0, 4);
          omitted = allSteps.length - 4;
          truncated = true;
        }
      }
      const seenSlitherPair = new Set();
      const clauses = picked.map((x) => {
        if (x.s.reason.kind === 'slitherPair') {
          const pk = `${x.s.reason.face}:${x.s.reason.fromXor}`;
          if (seenSlitherPair.has(pk)) return `and likewise ${ann.face(x.s.to)} must be ${label(x.curP)}`;
          seenSlitherPair.add(pk);
        }
        return describeLink(x.s, x.curP);
      });
      const rawDesc = clauses.length
        ? (truncated && omitted > 0
          ? `${clauses.join('; ')} (+${plural(omitted, 'more step')})`
          : clauses.join('; '))
        : '';
      // Deduplicate repeated sub-clauses across merged branches and compact very long multi-clue chains
      const segs = [];
      const seenSeg = new Set();
      for (const seg of rawDesc ? rawDesc.split('; ') : []) {
        if (!seg || seenSeg.has(seg)) continue;
        seenSeg.add(seg);
        segs.push(seg);
      }
      let chainDesc = segs.join('; ');
      if (chainDesc.length > 290 && segs.length > 2) {
        const tail = segs[segs.length - 1].replace(/^then\s+/i, '');
        chainDesc = `${segs[0]}; …; ${tail}`;
      }
      const heading = isSl || !clueCells.length
        ? 'Inside/outside shading'
        : (variantCopies.length === 1 && !hasCircleClues
          ? variantCopies[0].heading
          : variantCopies.length > 0 ? 'Clue shading' : 'Circle shading');
      if (isFaceMove) {
        const faceParts = [];
        if (targets.faceIn.length) {
          faceParts.push(targets.faceIn.length <= 3
            ? `shade ${joinList(targets.faceIn.map((f) => ann.face(f)))} Inside`
            : `shade ${plural(targets.faceIn.length, 'square')} Inside`);
        }
        if (targets.faceOut.length) {
          faceParts.push(targets.faceOut.length <= 3
            ? `shade ${joinList(targets.faceOut.map((f) => ann.face(f)))} Outside`
            : `shade ${plural(targets.faceOut.length, 'square')} Outside`);
        }
        const marksText = faceParts.join('; ');
        text = chainDesc
          ? `${heading}: ${chainDesc} — ${marksText}.`
          : `${heading}: ${marksText}.`;
      } else {
        const sideStr = info.val === E_ON
          ? `puts opposite sides (${label(info.parA)} and ${label(info.parB)}) across the marked edge, so draw it`
          : `puts ${label(info.parA)} on both sides of the marked edge, so cross it out`;
        text = chainDesc
          ? `${heading}: ${chainDesc}. That ${sideStr}.`
          : `${heading} ${sideStr}.`;
      }
      break;
    }
    case 'twoEndsJoin': {
      roles.area.push(...(info.area || []));
      roles.path.push(info.u, info.v, info.uFar, info.vFar);
      nudgeRoles.area.push(...(info.area || []));
      nudgeRoles.path.push(info.u, info.v, info.uFar, info.vFar);
      const uTag = ann.cell(info.u);
      const vTag = ann.cell(info.v);
      nudge = 'Look at the highlighted area and count the open ends entering it.';
      text = `The highlighted area has only two open ends (${uTag} and ${vTag}), so they must connect inside it; that joins their far ends into one path, so the marked edge cannot close them early.`;
      break;
    }
    case 'graySameDiag': {
      const c = info.cell;
      const isSh = !!info.isShingoki;
      const noun = isSh ? 'gray Shingoki diamond' : 'gray circle';
      const colorWord = isSh ? 'dark' : 'black';
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      const df = info.diagFaces || [];
      faces = {
        in: info.anchored ? (info.side === 1 ? df : []) : df,
        out: info.anchored && info.side === 0 ? df : [],
        clue: [],
        focus: [],
        anchored: !!info.anchored,
      };
      const place = (f) => (f === info.EXT ? 'the outside border' : ann.face(f));
      const pairStr = `${place(info.fA)} and ${place(info.fB)}`;
      const pairCap = `${pairStr[0].toUpperCase()}${pairStr.slice(1)}`;
      nudge = `Look at the ${noun} at ${cellName(P, c)} and the two highlighted diagonal squares — can the loop pass straight through ${cellName(P, c)}?`;
      if (info.anchored) {
        const sideLabel = info.side === 1 ? 'Inside' : 'Outside';
        text = `${pairCap} diagonally across the ${noun} at ${cellName(P, c)} are both ${sideLabel}, so the loop cannot pass straight through ${cellName(P, c)} — it must turn (${colorWord}).`;
      } else {
        text = `${pairCap} diagonally across the ${noun} at ${cellName(P, c)} are on the same side of the loop, so the loop cannot pass straight through ${cellName(P, c)} — it must turn (${colorWord}).`;
      }
      break;
    }
    case 'blackStraightShade': {
      const c = info.cell;
      const mid = info.mid;
      roles.clue.push(c);
      roles.problem.push(mid);
      nudgeRoles.clue.push(c);
      nudgeRoles.focus.push(mid);
      const sideLabel = info.side === 1 ? 'Inside' : 'Outside';
      const df = info.diagFaces || [];
      // Outline the already-shaded diagonal squares without a yellow focus fill that obscures their color
      faces = {
        in: info.side === 1 ? df : [],
        out: info.side === 0 ? df : [],
        clue: [],
        focus: [],
        anchored: true,
      };
      const place = (f) => (f === info.EXT ? 'the outside border' : ann.face(f));
      const pairStr = `${place(info.fA)} and ${place(info.fB)}`;
      nudge = `Look at the black circle at ${cellName(P, c)} and the shading around ${cellName(P, mid)}.`;
      const tail = targets.segOn.length
        ? `it must go two cells ${DIR_WORD[info.dir]}`
        : 'cross out the marked edge';
      text = `Diagonally opposite squares around ${cellName(P, mid)} (${pairStr}) are both ${sideLabel}, so the loop cannot pass straight through ${cellName(P, mid)}. Therefore the black circle cannot go ${DIR_WORD[info.blockedDir]} — ${tail}.`;
      break;
    }
    case 'blackBothTurnsFail': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      const b1 = describeContradiction(P, info.broke1, null);
      const b2 = describeContradiction(P, info.broke2, null);
      roles.problem.push(...(b1.cells || []), ...(b2.cells || []));
      if (b1.outsideCells) roles.clue.push(...b1.outsideCells);
      if (b2.outsideCells) roles.clue.push(...b2.outsideCells);
      const dWord = DIR_WORD[info.blockedDir];
      nudge = `Look at the black circle at ${cellName(P, c)}.`;
      const tail = targets.segOn.length
        ? `it must go two cells ${DIR_WORD[info.dir]}`
        : `cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}`;
      text = `Imagine the black circle at ${cellName(P, c)} goes ${dWord}: then going ${DIR_WORD[info.pDir1]} fails (${b1.text}), and going ${DIR_WORD[info.pDir2]} fails (${b2.text}). So ${cellName(P, c)} cannot go ${dWord} — ${tail}.`;
      break;
    }
    case 'chokepoint':
    case 'chokepointArea': {
      const [a, b] = edgeCells(P, info.edge);
      roles.focus.push(a, b);
      roles.area.push(...(info.area || []));
      nudgeRoles.focus.push(a, b);
      nudgeRoles.area.push(...(info.area || []));
      if (info.trapEnds && info.trapEnds.length) {
        roles.path.push(...info.trapEnds);
        nudgeRoles.path.push(...info.trapEnds);
      }
      if (info.cut !== undefined && info.cut >= 0) roles.problem.push(info.cut);
      const act = info.hyp === E_ON ? `Drawing ${edgeName(P, info.edge)}` : `Without ${edgeName(P, info.edge)},`;
      const res = info.hyp === E_ON ? `cross out ${edgeName(P, info.edge)}` : `draw ${edgeName(P, info.edge)}`;
      nudge = `Look at ${edgeName(P, info.edge)} and the highlighted area.`;
      if (info.trapKind === 'samePathCut' && info.trapEnds && info.trapEnds.length === 1) {
        const endNm = cellName(P, info.trapEnds[0]);
        const cutNm = cellName(P, info.cut);
        text = info.hyp === E_ON
          ? `Drawing ${edgeName(P, info.edge)} traps open end ${endNm} behind ${cutNm} — the other end of its own path — forcing a mini-loop. So ${res}.`
          : `Without ${edgeName(P, info.edge)}, open end ${endNm} would be trapped behind ${cutNm} — the other end of its own path — forcing a mini-loop. So ${res}.`;
      } else if (info.trapKind === 'samePathTwoEnds' && info.trapEnds && info.trapEnds.length === 2) {
        const e1 = cellName(P, info.trapEnds[0]), e2 = cellName(P, info.trapEnds[1]);
        const cutNm = cellName(P, info.cut);
        text = info.hyp === E_ON
          ? `Drawing ${edgeName(P, info.edge)} traps both ends of the same path (${e1} and ${e2}) behind ${cutNm}, forcing a mini-loop. So ${res}.`
          : `Without ${edgeName(P, info.edge)}, both ends of the same path (${e1} and ${e2}) would be trapped behind ${cutNm}, forcing a mini-loop. So ${res}.`;
      } else if (info.kind === 'disconnected') {
        text = info.hyp === E_ON
          ? `Drawing ${edgeName(P, info.edge)} seals off the highlighted area with no exits left to connect to the rest of the loop, so ${res}.`
          : `Without ${edgeName(P, info.edge)}, the highlighted area would be sealed off with no exits left to connect to the rest of the loop, so ${res}.`;
      } else {
        text = info.hyp === E_ON
          ? `${act} leaves the highlighted area touching the rest of the board only at ${cellName(P, info.cut)} — not enough exits for a single loop to enter and leave, so its segments can't connect to the rest of the loop (${res}).`
          : `${act} the highlighted area would only touch the rest of the board at ${cellName(P, info.cut)} — not enough exits for a single loop to enter and leave, so ${res}.`;
      }
      break;
    }
    case 'checkerPocket':
    case 'checkerParity': {
      checker = true;
      roles.area.push(...(info.area || []));
      nudgeRoles.area.push(...(info.area || []));
      if (info.mode === 'hyp') {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        nudgeRoles.focus.push(a, b);
        nudge = `Look at ${edgeName(P, info.edge)} and check checkerboard parity inside the highlighted area.`;
        const hypTxt = info.hyp === E_ON ? `drawing ${edgeName(P, info.edge)}` : `crossing out ${edgeName(P, info.edge)}`;
        const resTxt = info.hyp === E_ON ? `cross out ${edgeName(P, info.edge)}` : `draw ${edgeName(P, info.edge)}`;
        text = `Checkerboard parity: ${hypTxt} would seal the highlighted area with mismatched dot counts (light needs ${info.needLight} ends, dark needs ${info.needDark}); therefore ${resTxt}.`;
      } else {
        for (const x of [...targets.segOn, ...targets.segOff]) {
          const [a, b] = edgeCells(P, x);
          roles.focus.push(a, b);
        }
        nudge = `Check checkerboard parity in the highlighted area and count how many extra ends one color must send across its border.`;
        if (info.diff === 0) {
          text = `Checkerboard parity in the highlighted area: light and dark dots both need ${info.needLight} more ends, so border exits must stay balanced — ${describeMarks(P, targets)}.`;
        } else {
          const maj = info.diff > 0 ? 'light' : 'dark';
          const min = info.diff > 0 ? 'dark' : 'light';
          const d = Math.abs(info.diff);
          text = `Checkerboard parity in the highlighted area: light dots need ${info.needLight} more ends vs. ${info.needDark} for dark, so ${d} more segment${d === 1 ? '' : 's'} must leave from ${maj} dots than ${min} — ${describeMarks(P, targets)}.`;
        }
      }
      break;
    }
    case 'parityPocket':
    case 'parityForces': {
      const [a, b] = edgeCells(P, info.edge);
      roles.focus.push(a, b);
      roles.area.push(...(info.area || []));
      roles.path.push(...(info.ends || []));
      nudgeRoles.focus.push(a, b);
      nudgeRoles.area.push(...(info.area || []));
      nudge = `Look at ${edgeName(P, info.edge)} and the highlighted area — check the open-end parity inside.`;
      const hypTxt = info.hyp === E_ON ? `drawing ${edgeName(P, info.edge)}` : `crossing out ${edgeName(P, info.edge)}`;
      const resTxt = info.hyp === E_ON ? `cross out ${edgeName(P, info.edge)}` : `draw ${edgeName(P, info.edge)}`;
      text = `If you tried ${hypTxt}, the highlighted area would be sealed off with ${plural(info.ends.length, 'open end')} (odd, so they can't all pair up); therefore ${resTxt}.`;
      break;
    }
    case 'symmetry': {
      const symName = info.sym === 'flipH' ? 'left-right mirror symmetry'
        : info.sym === 'flipV' ? 'top-bottom mirror symmetry'
          : info.sym === 'rot180' ? '180° rotational symmetry'
            : info.sym === 'transpose' ? 'diagonal symmetry'
              : info.sym === 'antiTranspose' ? 'anti-diagonal symmetry'
                : info.sym === 'rot90' ? '90° rotational symmetry'
                  : 'exact symmetry';
      if (info.kind === 'copy') {
        if (info.src !== undefined) {
          const [a, b] = edgeCells(P, info.src);
          const [c, d] = edgeCells(P, info.dst);
          roles.clue.push(a, b);
          roles.focus.push(c, d);
          nudgeRoles.clue.push(a, b);
          nudgeRoles.focus.push(c, d);
          nudge = `This puzzle has ${symName} — compare ${edgeName(P, info.src)} with its symmetric partner ${edgeName(P, info.dst)}.`;
          text = `Because this puzzle has ${symName} and a unique solution, the loop must share that symmetry: matching ${edgeName(P, info.src)}, ${describeMarks(P, targets)}.`;
        } else {
          roles.clue.push(info.srcCell);
          roles.focus.push(info.dstCell);
          nudgeRoles.clue.push(info.srcCell);
          nudgeRoles.focus.push(info.dstCell);
          nudge = `This puzzle has ${symName} — compare ${cellName(P, info.srcCell)} with its symmetric partner ${cellName(P, info.dstCell)}.`;
          text = `Because this puzzle has ${symName} and a unique solution, matching ${cellName(P, info.srcCell)}, ${describeMarks(P, targets)}.`;
        }
      } else if (info.kind === 'center') {
        roles.focus.push(...(info.cells || []));
        nudgeRoles.focus.push(...(info.cells || []));
        nudge = `This puzzle has 180° rotational symmetry — look at the center intersection.`;
        text = `Because this puzzle has 180° rotational symmetry and a unique solution, the loop must wrap around the center without passing through it, so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'axisEdge') {
        roles.focus.push(...(info.cells || []));
        nudgeRoles.focus.push(...(info.cells || []));
        nudge = `This puzzle has ${symName} — look along the center mirror line.`;
        text = `Because this puzzle has ${symName} and a unique solution, the loop cannot run along the mirror line without branching, so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'diagPair') {
        roles.focus.push(info.cell);
        nudgeRoles.focus.push(info.cell);
        nudge = `This puzzle has ${symName} — look at ${cellName(P, info.cell)} on the diagonal axis.`;
        text = `Because this puzzle has ${symName} and a unique solution, any loop turn at diagonal intersection ${cellName(P, info.cell)} must use a mirror-image pair of exits, so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'twoCrossings') {
        roles.clue.push(...(info.onCells || []));
        roles.focus.push(...(info.cells || []));
        nudgeRoles.clue.push(...(info.onCells || []));
        nudgeRoles.focus.push(...(info.cells || []));
        nudge = `This puzzle has ${symName} — count how many times the loop crosses the mirror axis.`;
        text = `Because this puzzle has ${symName} and a unique solution, the single loop must cross the mirror axis exactly twice (${info.onCount} crossings already known), so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'orbitClose') {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        for (const oe of info.orbit || []) {
          const [u, v] = edgeCells(P, oe);
          if (oe !== info.edge) roles.path.push(u, v);
        }
        nudgeRoles.focus.push(a, b);
        if (info.reason === 'branch') {
          roles.problem.push(info.branchCell);
          nudge = `This puzzle has ${symName} — look at ${edgeName(P, info.edge)} and its symmetric twin.`;
          text = `Because this puzzle has ${symName} and a unique solution, drawing ${edgeName(P, info.edge)} would also force its symmetric twin, creating a 3-way branch at ${cellName(P, info.branchCell)}; therefore ${describeMarks(P, targets)}.`;
        } else {
          nudge = `This puzzle has ${symName} — look at ${edgeName(P, info.edge)} and its symmetric twin${(info.orbit || []).length > 2 ? 's' : ''}.`;
          text = `Because this puzzle has ${symName} and a unique solution, drawing ${edgeName(P, info.edge)} together with its symmetric twin${(info.orbit || []).length > 2 ? 's' : ''} would close a loop early without visiting the rest of the board; therefore ${describeMarks(P, targets)}.`;
        }
      }
      break;
    }
    case 'imagineLocal':
    case 'imagineTrace':
    case 'imagineChain': {
      const isGray = info.grayCell !== undefined && info.grayCell >= 0;
      if (info.broke && info.broke.subkind === 'checker') checker = true;
      hyp = isGray
        ? { edge: -1, val: info.hyp, grayCell: info.grayCell }
        : { edge: info.edge, val: info.hyp, grayCell: -1 };
      const rawSteps = info.steps || [];
      let startStep = 0;
      let hypPrefix = '';
      let hypStr, verdict;
      if (isGray) {
        const isSh = P.hasGrayShingoki && P.shGrayAt[info.grayCell] >= 0;
        const shN = isSh ? P.shingoki[P.shingokiAtCell[info.grayCell]].n : 0;
        const noun = isSh ? `gray Shingoki ${shN}` : 'gray circle';
        const darkWord = isSh ? 'dark' : 'black';
        const shapeWord = isSh ? 'diamond' : 'circle';
        roles.clue.push(info.grayCell);
        nudgeRoles.clue.push(info.grayCell);
        nudge = `Look at the ${noun} at ${cellName(P, info.grayCell)} and follow the forced moves.`;
        hypStr = `the ${noun} at ${cellName(P, info.grayCell)} is ${info.hyp === WHITE ? 'white' : darkWord}`;
        verdict = `label ${cellName(P, info.grayCell)} as a ${info.deduce === WHITE ? 'white' : darkWord} ${shapeWord}`;
      } else {
        const [a, b] = edgeCells(P, info.edge);
        const s0 = rawSteps[0];
        let atomicFolded = false;
        const clueOf = st ? (st.clue || P.clue) : P.clue;
        const offListStr = targets.segOff.length
          ? `cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}`
          : `cross out ${edgeName(P, info.edge)}`;
        if (s0 && s0.rule === 'blackExtend' && info.hyp === E_ON && s0.info && P.ed[s0.info.cell * 4 + s0.info.dir] === info.edge) {
          const bc = s0.info.cell;
          const d = s0.info.dir;
          const dw = DIR_WORD[d];
          const isStillGray = clueOf[bc] === GRAY;
          const oppE = P.ed[bc * 4 + (d ^ 2)];
          const p1E = P.ed[bc * 4 + ((d + 1) & 3)];
          const p2E = P.ed[bc * 4 + ((d + 3) & 3)];
          const grayForcedBlackDir = isStillGray && st
            && (oppE < 0 || st.e[oppE] === E_OFF)
            && ((p1E >= 0 && st.e[p1E] === E_ON) || (p2E >= 0 && st.e[p2E] === E_ON));
          atomicFolded = true;
          roles.clue.push(bc);
          nudgeRoles.clue.push(bc);
          nudge = `Look at the ${isStillGray ? 'gray' : 'black'} circle at ${cellName(P, bc)}.`;
          if (grayForcedBlackDir) {
            hypStr = `the gray circle at ${cellName(P, bc)} is black (so it must go two cells ${dw})`;
            verdict = `the gray circle at ${cellName(P, bc)} cannot be black (${offListStr})`;
          } else if (isStillGray) {
            hypStr = `the gray circle at ${cellName(P, bc)} turns ${dw} (making it black)`;
            verdict = `the gray circle at ${cellName(P, bc)} cannot turn ${dw} (${offListStr})`;
          } else {
            hypStr = `the black circle at ${cellName(P, bc)} goes ${dw}`;
            verdict = `the black circle at ${cellName(P, bc)} cannot go ${dw} (${offListStr})`;
          }
          startStep = 1;
        } else if (s0 && s0.rule === 'blackWall' && info.hyp === E_OFF && s0.info && P.ed[s0.info.cell * 4 + s0.info.blockedDir] === info.edge) {
          const bc = s0.info.cell;
          const dw = DIR_WORD[s0.info.dir];
          const bdw = DIR_WORD[s0.info.blockedDir];
          const isStillGray = clueOf[bc] === GRAY;
          atomicFolded = true;
          roles.clue.push(bc);
          nudgeRoles.clue.push(bc);
          nudge = `Look at the ${isStillGray ? 'gray' : 'black'} circle at ${cellName(P, bc)}.`;
          hypStr = isStillGray
            ? `the gray circle at ${cellName(P, bc)} goes ${dw}`
            : `the black circle at ${cellName(P, bc)} goes ${dw}`;
          verdict = `the ${isStillGray ? 'gray' : 'black'} circle at ${cellName(P, bc)} must go ${bdw} instead (draw ${edgeName(P, info.edge)})`;
          startStep = 1;
        } else if (s0 && s0.rule === 'whiteStraight' && s0.info && (s0.info.cell === a || s0.info.cell === b)) {
          const wc = s0.info.cell;
          const axis = s0.info.axis === 'v' ? 'vertically' : 'horizontally';
          const oppAxis = s0.info.axis === 'v' ? 'horizontally' : 'vertically';
          const isStillGray = clueOf[wc] === GRAY;
          atomicFolded = true;
          roles.clue.push(wc);
          nudgeRoles.clue.push(wc);
          nudge = `Look at the ${isStillGray ? 'gray' : 'white'} circle at ${cellName(P, wc)}.`;
          hypStr = isStillGray
            ? `the gray circle at ${cellName(P, wc)} goes straight ${axis} (making it white)`
            : `the white circle at ${cellName(P, wc)} goes ${axis}`;
          verdict = isStillGray
            ? `the gray circle at ${cellName(P, wc)} cannot go straight ${axis} (${info.deduce === E_ON ? `draw ${edgeName(P, info.edge)}` : offListStr})`
            : `the white circle at ${cellName(P, wc)} must go ${oppAxis} (${info.deduce === E_ON ? `draw ${edgeName(P, info.edge)}` : offListStr})`;
          startStep = 1;
        } else if (s0 && s0.rule === 'midVertexAxis' && s0.info && (s0.info.cell === a || s0.info.cell === b)) {
          const mc = s0.info.cell;
          const axis = s0.info.axis === 0 ? 'vertically' : 'horizontally';
          const oppAxis = s0.info.axis === 0 ? 'horizontally' : 'vertically';
          atomicFolded = true;
          roles.clue.push(mc);
          nudgeRoles.clue.push(mc);
          nudge = `Look at the Mid-loop dot at ${cellName(P, mc)}.`;
          hypStr = `the Mid-loop dot at ${cellName(P, mc)} runs ${axis}`;
          verdict = `the Mid-loop dot at ${cellName(P, mc)} must run ${oppAxis} (${info.deduce === E_ON ? `draw ${edgeName(P, info.edge)}` : offListStr})`;
          startStep = 1;
        } else if (s0 && s0.rule === 'midSymExtend' && info.hyp === E_ON && P.hasMidloop && s0.info && s0.info.midIdx !== undefined) {
          const m = P.midloop[s0.info.midIdx];
          const cols = P.cols;
          const horiz = ((a / cols) | 0) === ((b / cols) | 0);
          const sameLine = m && ((s0.info.axis === 1 && horiz && ((a / cols) | 0) === ((m.a / cols) | 0))
            || (s0.info.axis === 0 && !horiz && (a % cols) === (m.a % cols)));
          if (sameLine) {
            atomicFolded = true;
            const dotStr = m.dir === 'C' ? cellName(P, m.cell) : `${cellName(P, m.a)}–${cellName(P, m.b)}`;
            if (m.dir === 'C') { roles.clue.push(m.cell); nudgeRoles.clue.push(m.cell); }
            else { roles.clue.push(m.a, m.b); nudgeRoles.clue.push(m.a, m.b); }
            nudge = `Look at the Mid-loop dot at ${dotStr}.`;
            hypStr = `the Mid-loop dot at ${dotStr} extends one step further on both sides`;
            verdict = `the Mid-loop dot at ${dotStr} cannot extend further (${offListStr})`;
            startStep = 1;
          }
        } else if (s0 && s0.rule === 'slitherCount' && info.hyp === E_OFF && P.hasSlither && s0.info && s0.info.n === 3 && s0.info.mode === 'fill' && s0.info.face >= 0) {
          const sf = s0.info.face;
          const f4 = sf * 4;
          let sideDir = -1;
          for (let d = 0; d < 4; d++) if (P.faceEdges[f4 + d] === info.edge) { sideDir = d; break; }
          if (sideDir >= 0) {
            atomicFolded = true;
            faces = { in: [], out: [], clue: [sf], focus: [], anchored: false };
            nudge = 'Look at the highlighted 3.';
            hypStr = `the unused side of the highlighted 3 is its ${EDGE_WORD[sideDir]} side`;
            verdict = `the highlighted 3 must use its ${EDGE_WORD[sideDir]} side (draw ${edgeName(P, info.edge)})`;
            startStep = 1;
          }
        }
        // Binary Slitherlink 2-square framing: when a `2` square bordering `info.edge` has exactly
        // two locally valid 2-edge placements separated by `info.edge` and `s0` acts on that square.
        if (!atomicFolded && st && P.hasSlither && s0) {
          for (const sc of P.slither) {
            if (sc.n !== 2) continue;
            const f4 = sc.f * 4;
            let sideDir = -1;
            for (let d = 0; d < 4; d++) if (P.faceEdges[f4 + d] === info.edge) { sideDir = d; break; }
            if (sideDir < 0) continue;
            const vp = validSlither2Pairs(P, st, sc);
            if (vp.length !== 2) continue;
            const has0 = vp[0].includes(sideDir), has1 = vp[1].includes(sideDir);
            if (has0 === has1) continue;
            const feSet = new Set([P.faceEdges[f4], P.faceEdges[f4 + 1], P.faceEdges[f4 + 2], P.faceEdges[f4 + 3]]);
            const cornerSet = new Set([
              sc.r * P.cols + sc.c,
              sc.r * P.cols + sc.c + 1,
              (sc.r + 1) * P.cols + sc.c + 1,
              (sc.r + 1) * P.cols + sc.c,
            ]);
            const stepOnlyOnFace = (s) => {
              if (!s || !s.sets || !s.sets.length) return false;
              for (const [k, idx] of s.sets) {
                if (k === 'e') { if (!feSet.has(idx)) return false; }
                else if (k === 'c') { if (!cornerSet.has(idx)) return false; }
                else return false;
              }
              return true;
            };
            const s1 = rawSteps[1];
            const s0ActsOnFace = (s0.info && s0.info.face === sc.f)
              || (stepOnlyOnFace(s0) && (s0.sets.some(([k]) => k === 'e') || (s1 && s1.info && s1.info.face === sc.f)));
            if (!s0ActsOnFace) continue;
            const pairWith = has0 ? vp[0] : vp[1];
            const pairWithout = has0 ? vp[1] : vp[0];
            const hypPair = info.hyp === E_ON ? pairWith : pairWithout;
            const altPair = info.hyp === E_ON ? pairWithout : pairWith;
            atomicFolded = true;
            faces = { in: [], out: [], clue: [sc.f], focus: [], anchored: false };
            nudge = 'Look at the highlighted 2 — it has only two valid placements.';
            hypPrefix = `The highlighted 2 must be either ${slitherPairLabel(hypPair)} or ${slitherPairLabel(altPair)}. `;
            hypStr = `it uses ${slitherPairLabel(hypPair)}`;
            verdict = `the highlighted 2 must use ${slitherPairLabel(altPair)} (${info.deduce === E_ON ? `draw ${edgeName(P, info.edge)}` : offListStr})`;
            startStep = 0;
            while (startStep < rawSteps.length && stepOnlyOnFace(rawSteps[startStep])) startStep++;
            break;
          }
        }
        // Partially constrained Slitherlink 2-square fill (1 side already off, crossing out a second forces the other two).
        if (!atomicFolded && s0 && s0.rule === 'slitherCount' && info.hyp === E_OFF && P.hasSlither && s0.info && s0.info.n === 2 && s0.info.mode === 'fill' && s0.info.face >= 0) {
          const sf = s0.info.face;
          const f4 = sf * 4;
          let sideDir = -1;
          for (let d = 0; d < 4; d++) if (P.faceEdges[f4 + d] === info.edge) { sideDir = d; break; }
          if (sideDir >= 0) {
            const fillDirs = [];
            for (let d = 0; d < 4; d++) {
              const ex = P.faceEdges[f4 + d];
              if (ex !== info.edge && (!st || st.e[ex] !== E_OFF)) fillDirs.push(d);
            }
            if (fillDirs.length === 2) {
              atomicFolded = true;
              faces = { in: [], out: [], clue: [sf], focus: [], anchored: false };
              nudge = 'Look at the highlighted 2.';
              hypStr = `the highlighted 2 uses ${slitherPairLabel(fillDirs)} (leaving its ${EDGE_WORD[sideDir]} side blank)`;
              verdict = `the highlighted 2 must use its ${EDGE_WORD[sideDir]} side (draw ${edgeName(P, info.edge)})`;
              startStep = 1;
            }
          }
        }
        if (!atomicFolded) {
          roles.focus.push(a, b);
          nudgeRoles.focus.push(a, b);
          nudge = `Look at ${edgeName(P, info.edge)} and follow the forced moves.`;
          hypStr = info.hyp === E_ON ? `a segment at ${edgeName(P, info.edge)}` : `no segment at ${edgeName(P, info.edge)}`;
          verdict = info.deduce === E_ON ? `draw ${edgeName(P, info.edge)}` : offListStr;
        }
      }
      let finalState = null;
      if (st) {
        const rep = replayImagine(P, st, info);
        finalState = rep.state;
        // Collect all newly turned-on edges in the imagined chain for dashed orange visualization
        if (!isGray && info.hyp === E_ON) chain.push(info.edge);
        for (let x = 0; x < P.numEdges; x++) {
          if (rep.state.e[x] === E_ON && st.e[x] !== E_ON && x !== info.edge) chain.push(x);
        }
      }
      const stepAnchor = (s) => {
        if (s.sets && s.sets.length) {
          const onSet = s.sets.find(([kind, x, v]) => kind === 'e' && v === E_ON && x >= 0);
          if (onSet) return { kind: 'edge', id: onSet[1] };
        }
        if (s.info && s.info.cell !== undefined && s.info.cell >= 0) return { kind: 'cell', id: s.info.cell };
        if (s.info && s.info.face !== undefined && s.info.face >= 0) return { kind: 'face', id: s.info.face };
        if (s.sets && s.sets.length) {
          const offSet = s.sets.find(([kind, x, v]) => kind === 'e' && v === E_OFF && x >= 0);
          if (offSet) return { kind: 'edge', id: offSet[1] };
        }
        return null;
      };
      const clauseEntries = [];
      const tailSteps = rawSteps.slice(startStep);
      for (let i = 0; i < tailSteps.length; ) {
        const s = tailSteps[i];
        if (s.rule === 'forcedExits' && i + 1 < tailSteps.length && tailSteps[i + 1].rule === 'forcedExits') {
          let j = i + 1;
          while (j < tailSteps.length && tailSteps[j].rule === 'forcedExits') j++;
          const run = tailSteps.slice(i, j);
          // A connected channel requires each next forcedExits vertex to be an actual endpoint of the previous drawn edge
          let connected = true;
          for (let k = 1; k < run.length; k++) {
            const prevSegs = run[k - 1].sets.filter(([kind, , v]) => kind === 'e' && v === E_ON).map(([, x]) => edgeCells(P, x)).flat();
            const curCell = run[k].info.cell;
            if (!prevSegs.includes(curCell)) { connected = false; break; }
          }
          if (connected) {
            const firstCell = cellName(P, run[0].info.cell);
            const lastSegs = run[run.length - 1].sets.filter(([kind, , v]) => kind === 'e' && v === E_ON).map(([, x]) => edgeCells(P, x));
            const lastCell = run[run.length - 1].info.cell;
            const farEnd = lastSegs.length === 1
              ? cellName(P, lastSegs[0][0] === lastCell ? lastSegs[0][1] : lastSegs[0][0])
              : cellName(P, lastCell);
            clauseEntries.push({
              text: `the forced path from ${firstCell} reaches ${farEnd}`,
              anchor: stepAnchor(run[0]),
            });
          } else {
            for (const stItem of run) {
              clauseEntries.push({ text: describeChainStep(P, stItem), anchor: stepAnchor(stItem) });
            }
          }
          i = j;
        } else if (s.rule === 'deadEnd' && i + 1 < tailSteps.length && tailSteps[i + 1].rule === 'deadEnd') {
          let j = i + 1;
          while (j < tailSteps.length && tailSteps[j].rule === 'deadEnd') j++;
          const run = tailSteps.slice(i, j);
          const cells = run.map((stItem) => cellName(P, stItem.info.cell));
          clauseEntries.push({
            text: `${joinList(cells)} become dead ends`,
            anchor: stepAnchor(run[0]),
          });
          i = j;
        } else {
          clauseEntries.push({ text: describeChainStep(P, s), anchor: stepAnchor(s) });
          i++;
        }
      }
      const clauses = clauseEntries.map((ce) => ce.text);
      const end = describeContradiction(P, info.broke, finalState);
      if (end.extraChain && end.extraChain.length) {
        for (const x of end.extraChain) if (!chain.includes(x)) chain.push(x);
      }
      roles.problem.push(...(end.cells || []));
      if (end.outsideCells) roles.clue.push(...end.outsideCells);
      if (end.pathCells) roles.path.push(...end.pathCells);
      roles.area.push(...(end.area || []));
      if (end.face !== undefined && end.face >= 0) {
        if (faces) faces = { ...faces, problem: [...(faces.problem || []), end.face] };
        else faces = { in: [], out: [], clue: [], focus: [], problem: [end.face] };
      }
      const formatChain = (items, totalCount) => {
        if (!items.length) return `: ${end.text}.`;
        const omitted = totalCount - items.length;
        const body = `: then ${items.join('; then ')}`;
        return omitted > 0
          ? `${body} (+${omitted} more forced ${omitted === 1 ? 'step' : 'steps'}); and finally ${end.text}.`
          : `${body}; and finally ${end.text}.`;
      };
      // Keep imagine hints scannable: show up to 3 leading steps (fewer if prose grows long) and leave the rest to the board overlay.
      const baseOverhead = hypPrefix.length + 8 + hypStr.length + end.text.length + verdict.length + 30;
      let showCount = Math.min(clauses.length, 3);
      while (showCount > 1) {
        const len = baseOverhead + clauses.slice(0, showCount).join('; then ').length;
        if (len <= 280) break;
        showCount--;
      }
      const shownPlain = clauses.slice(0, showCount);
      text = `${hypPrefix}Imagine ${hypStr}${formatChain(shownPlain, clauses.length)} So ${verdict}.`;
      if (clauseEntries.length >= 2) {
        const shownEntries = clauseEntries.slice(0, showCount);
        const stepAnns = [];
        const shownTagged = shownEntries.map((ce) => {
          if (ce.anchor && stepAnns.length < BADGE_CHARS.length) {
            const n = stepAnns.length + 1;
            stepAnns.push({ kind: ce.anchor.kind, id: ce.anchor.id, n, tone: 'step' });
            return `${badgeChar(n)} ${ce.text}`;
          }
          return ce.text;
        });
        if (stepAnns.length >= 2) {
          hypAnnotations = stepAnns;
          hypText = `${hypPrefix}Imagine ${hypStr}${formatChain(shownTagged, clauses.length)} So ${verdict}.`;
        }
      }
      proofBounds = computeImagineProofBounds(P, info, rawSteps, chain, finalState);
      break;
    }
    case 'tryEdge': {
      const isGray = info.grayCell !== undefined && info.grayCell >= 0;
      const isFace = !isGray && info.face !== undefined && info.face >= 0;
      let hypStr, verdict;
      if (isGray) {
        const isSh = P.hasGrayShingoki && P.shGrayAt[info.grayCell] >= 0;
        const shN = isSh ? P.shingoki[P.shingokiAtCell[info.grayCell]].n : 0;
        const noun = isSh ? `gray Shingoki ${shN}` : 'gray circle';
        const darkWord = isSh ? 'dark' : 'black';
        const shapeWord = isSh ? 'diamond' : 'circle';
        roles.clue.push(info.grayCell);
        nudgeRoles.clue.push(info.grayCell);
        nudge = `Look at the ${noun} at ${cellName(P, info.grayCell)} and follow the forced moves.`;
        hypStr = `the ${noun} at ${cellName(P, info.grayCell)} is ${info.hyp === WHITE ? 'white' : darkWord}`;
        verdict = `label ${cellName(P, info.grayCell)} as a ${info.hyp === WHITE ? darkWord : 'white'} ${shapeWord}`;
      } else if (isFace) {
        const fn = faceName(P, info.face);
        faces = { in: [], out: [], clue: [], focus: [info.face], nudgeFocus: [info.face], anchored: true };
        nudge = `Look at square ${fn} and check whether it can be Inside or Outside.`;
        hypStr = `shading ${fn} ${info.hyp === FACE_IN ? 'Inside' : 'Outside'}`;
        verdict = `shade ${fn} ${info.hyp === FACE_IN ? 'Outside' : 'Inside'}`;
      } else {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        nudgeRoles.focus.push(a, b);
        nudge = `Look at ${edgeName(P, info.edge)} and follow the forced moves.`;
        hypStr = info.hyp === E_ON ? `a segment at ${edgeName(P, info.edge)}` : `no segment at ${edgeName(P, info.edge)}`;
        verdict = info.hyp === E_ON ? `cross out ${edgeName(P, info.edge)}` : `draw ${edgeName(P, info.edge)}`;
      }
      const allTrace = (info.trace || []).slice(0, 2).map((t) => describeChainStep(P, t));
      const traceClauses = allTrace.length === 2 && allTrace[0].length + allTrace[1].length > 150
        ? allTrace.slice(0, 1)
        : allTrace;
      const detail = traceClauses.length
        ? ` (starting with: ${traceClauses.join('; then ')}; contradiction after ${plural(info.steps, 'step')})`
        : ` (contradiction after ${plural(info.steps, 'step')})`;
      text = `Imagine ${hypStr} and follow the forced moves${detail}. So ${verdict}.`;
      break;
    }
    default: {
      const vFaces = { in: [], out: [], clue: [], focus: [] };
      const vHelpers = { cellName, faceName, edgeName, joinList, describeMarks, roles, nudgeRoles, faces: vFaces, st, ann };
      let matched = false;
      const hExp = explainHybridStep(P, { rule, info, targets }, vHelpers);
      if (hExp) {
        matched = true;
        nudge = hExp.nudge;
        text = hExp.text;
        if (hExp.roles) {
          roles.clue.push(...hExp.roles.clue);
          roles.focus.push(...hExp.roles.focus);
          roles.path.push(...hExp.roles.path);
          if (hExp.roles.clueFaces?.length) vFaces.clue.push(...hExp.roles.clueFaces);
          if (hExp.roles.focusFaces?.length) vFaces.focus.push(...hExp.roles.focusFaces);
        }
        if (hExp.nudgeRoles) {
          nudgeRoles.clue.push(...hExp.nudgeRoles.clue);
          nudgeRoles.focus.push(...hExp.nudgeRoles.focus);
        }
        if (vFaces.focus.length || vFaces.clue.length) faces = vFaces;
      }
      for (let vi = 0; vi < VARIANTS_CANONICAL.length && !matched; vi++) {
        const exp = VARIANTS_CANONICAL[vi].explain?.(P, { rule, info, targets }, vHelpers);
        if (!exp) continue;
        nudge = exp.nudge;
        text = exp.text;
        const areaCells = exp.area || info.area;
        if (areaCells && areaCells.length) {
          roles.area.push(...areaCells);
          nudgeRoles.area.push(...areaCells);
        }
        if (exp.faces) faces = exp.faces;
        else if (vFaces.focus.length || vFaces.clue.length) faces = vFaces;
        const hasExpFaces = Boolean(exp.faces && ((exp.faces.focus && exp.faces.focus.length) || (exp.faces.clue && exp.faces.clue.length)));
        const needFocus = !nudgeRoles.focus.length && !nudgeRoles.clue.length && !nudgeRoles.area.length && !vFaces.focus.length && !vFaces.clue.length && !hasExpFaces;
        if (needFocus) {
          for (const x of [...targets.segOn, ...targets.segOff]) {
            const [a, b] = edgeCells(P, x);
            nudgeRoles.focus.push(a, b);
          }
        }
        matched = true;
        break;
      }
      if (matched) break;
      for (const x of [...targets.segOn, ...targets.segOff]) {
        const [a, b] = edgeCells(P, x);
        nudgeRoles.focus.push(a, b);
      }
      nudge = `Look at the highlighted area (${ruleLabel(rule)}).`;
      text = `${ruleLabel(rule)}: ${describeMarks(P, targets)}.`;
    }
  }

  for (const k of Object.keys(roles)) {
    roles[k] = uniq(roles[k]);
    nudgeRoles[k] = uniq(nudgeRoles[k]);
  }
  const norm = normalizeBadges(text, nudge, ann.list());
  text = norm.text;
  nudge = norm.nudge;
  const annotations = norm.annotations;
  return {
    rule,
    tier,
    weight,
    text,
    nudge,
    roles,
    nudgeRoles,
    targets,
    chain: uniq(chain),
    faces,
    ...(hyp ? { hyp } : {}),
    ...(proofBounds ? { proofBounds } : {}),
    ...(checker ? { checker: true } : {}),
    ...(annotations ? { annotations } : {}),
    ...(hypText ? { hypText } : {}),
    ...(hypAnnotations ? { hypAnnotations } : {}),
  };
}
