// Lightweight main-thread hint & "Correct so far?" helpers (no rating/explain/imagine/faceparity imports).
// Keeps the initial browser module graph lean while hints run in js/hintworker.js (or lazy-imported js/hintstep.js).
import { WHITE, BLACK, OFF, LOOP, E_ON, colName, edgeCells, decodeSolution, isSolved } from './logic.js';
import { VARIANTS_CANONICAL, supportsCellNotes } from './variants/index.js';
import { facesFromSolvedLoop } from './marks.js';

/** Roles a highlighted cell can have (the board gives each its own color/outline). */
export const ROLES = {
  clue: 'the clue',
  area: 'the area involved',
  focus: 'the cell being decided',
  problem: 'where a contradiction occurs',
  exit: 'the remaining ways out',
  path: 'the ends of a path',
};

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const joinList = (items) => {
  if (items.length <= 1) return items[0] || '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
};

export const cellName = (P, i) => `${colName(i % P.cols)}${((i / P.cols) | 0) + 1}`;
export const edgeName = (P, x) => {
  const [a, b] = edgeCells(P, x);
  return `${cellName(P, a)}–${cellName(P, b)}`;
};
export const faceName = (P, f) => {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
  if (f < 0 || f >= F) return 'outside the board';
  const r = (f / fc) | 0, c = f % fc;
  return `${colName(c)}${r + 1}–${colName(c + 1)}${r + 2}`;
};

/** Short human description of the ghost marks to place. */
export function describeMarks(P, targets) {
  const parts = [];
  const cellNotes = supportsCellNotes(P);
  if (targets.grayWhite && targets.grayWhite.length) {
    parts.push(`label ${joinList(targets.grayWhite.map((i) => cellName(P, i)))} white`);
  }
  if (targets.grayBlack && targets.grayBlack.length) {
    const allSh = P.hasGrayShingoki && P.shGrayAt && targets.grayBlack.every((i) => P.shGrayAt[i] >= 0);
    parts.push(`label ${joinList(targets.grayBlack.map((i) => cellName(P, i)))} ${allSh ? 'dark' : 'black'}`);
  }
  if (cellNotes && targets.cellOn && targets.cellOn.length) {
    parts.push(targets.cellOn.length <= 3
      ? `mark ${joinList(targets.cellOn.map((i) => cellName(P, i)))} on-loop`
      : `mark ${plural(targets.cellOn.length, 'dot')} on-loop`);
  }
  if (cellNotes && targets.cellOff && targets.cellOff.length) {
    parts.push(targets.cellOff.length <= 3
      ? `mark ${joinList(targets.cellOff.map((i) => cellName(P, i)))} off-loop`
      : `mark ${plural(targets.cellOff.length, 'dot')} off-loop`);
  }
  if (targets.faceIn && targets.faceIn.length) {
    parts.push(targets.faceIn.length <= 3
      ? `shade ${joinList(targets.faceIn.map((f) => faceName(P, f)))} Inside`
      : `shade ${plural(targets.faceIn.length, 'square')} Inside`);
  }
  if (targets.faceOut && targets.faceOut.length) {
    parts.push(targets.faceOut.length <= 3
      ? `shade ${joinList(targets.faceOut.map((f) => faceName(P, f)))} Outside`
      : `shade ${plural(targets.faceOut.length, 'square')} Outside`);
  }
  if (targets.segOn.length) {
    parts.push(targets.segOn.length <= 3
      ? `draw ${joinList(targets.segOn.map((x) => edgeName(P, x)))}`
      : `draw ${plural(targets.segOn.length, 'segment')}`);
  }
  if (targets.segOff.length && !(cellNotes && targets.cellOff && targets.cellOff.length && !targets.segOn.length)) {
    parts.push(targets.segOff.length <= 3
      ? `cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}`
      : `cross out ${plural(targets.segOff.length, 'edge')}`);
  }
  return parts.join('; ');
}

export function validSolutionState(P, solutionStr = P.solution) {
  if (!solutionStr || solutionStr.length !== P.N) return null;
  const sol = decodeSolution(P, solutionStr);
  return isSolved(P, sol.e) ? sol : null;
}

export function diffMarksAgainstSolution(P, marks, sol) {
  const wrongEdges = [];
  const wrongClues = [];
  const wrongFaces = [];
  const wrongAutoEdges = [];
  const wrongAutoClues = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    if ((P.hasGivens && P.givenE[x] !== 0) || (P.hasMidloop && P.midloopAtEdge[x] >= 0)) continue;
    if (marks.edges[x] === 1 && sol.e[x] !== E_ON) wrongEdges.push(x);
    else if (marks.edges[x] === 2 && sol.e[x] === E_ON) {
      if (marks.autoE && marks.autoE[x]) wrongAutoEdges.push(x);
      else wrongEdges.push(x);
    }
  }
  if (P.grays && P.grays.length && marks.grays) {
    for (let k = 0; k < P.grays.length; k++) {
      const lbl = marks.grays[k];
      if (lbl === WHITE || lbl === BLACK) {
        const i = P.grays[k];
        if (sol.clue[i] !== lbl) {
          if (marks.autoG && marks.autoG[k]) wrongAutoClues.push(i);
          else wrongClues.push(i);
        }
      }
    }
  }
  if (P.hasGrayShingoki && marks.shGrays && sol.shColor) {
    for (let k = 0; k < P.shGrays.length; k++) {
      const lbl = marks.shGrays[k];
      if (lbl === WHITE || lbl === BLACK) {
        const i = P.shGrays[k];
        if (sol.shColor[i] !== lbl) {
          if (marks.autoSG && marks.autoSG[k]) wrongAutoClues.push(i);
          else wrongClues.push(i);
        }
      }
    }
  }
  if (marks.cells && marks.cells.length === P.N) {
    for (let i = 0; i < P.N; i++) {
      if (P.hasVoids && P.isVoid[i]) continue;
      const cv = marks.cells[i];
      if (cv === LOOP && sol.cell[i] !== LOOP) wrongClues.push(i);
      else if (cv === OFF && sol.cell[i] === LOOP) wrongClues.push(i);
    }
  }
  if (marks.faces && marks.faces.length) {
    let hasManualFace = false;
    for (let f = 0; f < marks.faces.length; f++) {
      if (marks.faces[f] && !(marks.autoF && marks.autoF[f])) { hasManualFace = true; break; }
    }
    if (hasManualFace) {
      const solFaces = facesFromSolvedLoop(P, sol.e);
      for (let f = 0; f < Math.min(marks.faces.length, solFaces.length); f++) {
        if (marks.faces[f] && !(marks.autoF && marks.autoF[f]) && marks.faces[f] !== solFaces[f]) {
          wrongFaces.push(f);
        }
      }
    }
  }
  return { wrongEdges, wrongClues, wrongFaces, wrongAutoEdges, wrongAutoClues };
}

/**
 * Compare player marks (drawn segments, manual X's, manual gray circle labels, and manual face shading)
 * against the stored solution. Auto-placed marks (`autoE`, `autoG`, `autoF`) are excluded from `total`,
 * while `autoTotal` reports any erroneous auto-placed consequences.
 */
export function checkMarksAgainstSolution(P, marks, solutionStr = P.solution) {
  const sol = validSolutionState(P, solutionStr);
  if (!sol) return { wrongEdges: [], wrongClues: [], wrongFaces: [], wrongAutoEdges: [], wrongAutoClues: [], total: 0, autoTotal: 0 };
  const { wrongEdges, wrongClues, wrongFaces, wrongAutoEdges, wrongAutoClues } = diffMarksAgainstSolution(P, marks, sol);
  return {
    wrongEdges,
    wrongClues,
    wrongFaces,
    wrongAutoEdges,
    wrongAutoClues,
    total: wrongEdges.length + wrongClues.length + wrongFaces.length,
    autoTotal: wrongAutoEdges.length + wrongAutoClues.length,
  };
}

/** Format a human-readable toast message for "Correct so far?" from `checkMarksAgainstSolution()`. */
export function formatCheckResult({ wrongEdges = [], wrongClues = [], wrongFaces = [], total = 0, autoTotal = 0 }) {
  const edgeOrClue = wrongEdges.length + wrongClues.length;
  const wf = wrongFaces.length;
  if (edgeOrClue > 0 && wf > 0) {
    return `${total} marks are incorrect (including ${wf} shaded square${wf === 1 ? '' : 's'}).`;
  }
  if (edgeOrClue > 0) {
    return `${edgeOrClue} mark${edgeOrClue === 1 ? ' is' : 's are'} incorrect.`;
  }
  if (wf > 0) {
    return `Lines & ✕ marks look good, but ${wf} shaded square${wf === 1 ? ' has' : 's have'} the wrong Inside/Outside color.`;
  }
  if (autoTotal > 0) {
    return 'Some auto-placed marks are incorrect (check your shaded squares).';
  }
  return 'So far so good!';
}

/**
 * Pure two-press progressive hint state transition.
 *   - First press on a board state -> stage 1 (where to look, no ghost marks / chains / face spoiler)
 *   - Second press while stage 1 is visible -> stage 2 (full deduction + ghost marks)
 *   - Further presses when multiple firings exist -> next firing at stage 1
 *   - Re-pressing after dismissing the toast re-shows the same stage without skipping ahead.
 *   - Mistakes (`wrong`) and `stuck` always display immediately at stage 2.
 */
export function advanceHint(current, computeFn, { full = false } = {}) {
  if (!current) {
    const res = computeFn();
    if (res.kind !== 'step') return { ...res, index: 0, stage: 2, visible: true };
    return { ...res, index: 0, stage: full ? 2 : 1, visible: true };
  }
  if (current.kind !== 'step') return { ...current, visible: true };
  if (!current.visible) {
    return { ...current, stage: full ? 2 : current.stage, visible: true };
  }
  if (current.stage < 2) {
    return { ...current, stage: 2, visible: true };
  }
  if (current.hints.length > 1) {
    return {
      ...current,
      index: (current.index + 1) % current.hints.length,
      stage: full ? 2 : 1,
      showContradiction: false,
      visible: true,
    };
  }
  return { ...current, stage: 2, visible: true };
}

/** Extract a structured-cloneable raw puzzle payload for `js/hintworker.js` preserving every `compile()` input. */
export function serializePuzzleForWorker(P) {
  const out = {
    rows: P.rows,
    cols: P.cols,
    clues: P.clues,
    fullBoard: P.fullBoard,
    givens: P.givens,
    voids: P.voids,
    solution: P.solution,
  };
  if (P.regions && P.regions.length) out.regions = P.regions;
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const f = VARIANTS_CANONICAL[vi].field;
    if (P[f]?.length) out[f] = P[f];
  }
  return out;
}

/** Clone all player mark arrays (including open-dot cell notes and variant notes) for `js/hintworker.js`. */
export function cloneMarksForWorker(m) {
  return {
    edges: new Uint8Array(m.edges),
    autoE: m.autoE ? new Uint8Array(m.autoE) : null,
    faces: m.faces ? new Uint8Array(m.faces) : null,
    autoF: m.autoF ? new Uint8Array(m.autoF) : null,
    grays: m.grays ? new Uint8Array(m.grays) : null,
    autoG: m.autoG ? new Uint8Array(m.autoG) : null,
    shGrays: m.shGrays ? new Uint8Array(m.shGrays) : null,
    autoSG: m.autoSG ? new Uint8Array(m.autoSG) : null,
    cells: m.cells ? new Uint8Array(m.cells) : null,
  };
}
