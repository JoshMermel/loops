// Bridges edge-only player board marks and the human-style solver for Hint and "Correct so far?" (pure, no DOM).
//
// Player marks:
//   marks.edges: Uint8Array(numEdges) — 0 blank, 1 loop segment (ON), 2 crossed out (X / OFF)
//   marks.autoE: optional Uint8Array(numEdges) — 1 where an X was placed automatically by Auto-X
import {
  WHITE, BLACK, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT,
  initialState, cloneState, propagate, decodeSolution, isSolved,
} from './logic.js';
import { VARIANTS_CANONICAL } from './variants/index.js';
import { nextSteps, contradiction } from './rating.js';
import { buildFaceParity } from './faceparity.js';
import { explainStep } from './explain.js';
import { facesFromSolvedLoop } from './marks.js';

/** Convert player board marks (edges, optional gray circle labels, and validated face shading) into a solver state `st`. */
export function stateFromMarks(P, marks) {
  const st = initialState(P);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    if (marks.edges[x] === 1) st.e[x] = E_ON;
    else if (marks.edges[x] === 2) st.e[x] = E_OFF;
  }
  if (st.hasGray && marks.grays) {
    for (let k = 0; k < P.grays.length; k++) {
      const lbl = marks.grays[k];
      if (lbl === WHITE || lbl === BLACK) st.clue[P.grays[k]] = lbl;
    }
  }
  if (st.hasGrayShingoki && marks.shGrays) {
    for (let k = 0; k < P.shGrays.length; k++) {
      const lbl = marks.shGrays[k];
      if (lbl === WHITE || lbl === BLACK) st.shColor[P.shGrays[k]] = lbl;
    }
  }
  if (P.hasMoonSun && marks.msMode) {
    const rooms = P.moonsunRooms;
    const lim = Math.min(rooms.length, marks.msMode.length);
    for (let rid = 0; rid < lim; rid++) {
      const mode = marks.msMode[rid];
      if (mode !== 1 && mode !== 2) continue;
      const rm = rooms[rid];
      if (rm.fixedMode !== 0) continue;
      const keep = mode === 1 ? rm.moons : rm.suns;
      const skip = mode === 1 ? rm.suns : rm.moons;
      for (let i = 0; i < keep.length; i++) if (st.cell[keep[i]] === 0) st.cell[keep[i]] = LOOP;
      for (let i = 0; i < skip.length; i++) {
        const u = skip[i];
        if (st.cell[u] === 0) st.cell[u] = OFF;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = P.ed[u4 + d];
          if (x >= 0 && st.e[x] === E_UNKNOWN) st.e[x] = E_OFF;
        }
      }
    }
  }
  if (marks.cells && marks.cells.length === P.N) {
    for (let i = 0; i < P.N; i++) {
      const cv = marks.cells[i];
      if (cv === LOOP && st.cell[i] === 0) {
        st.cell[i] = LOOP;
      } else if (cv === OFF && st.cell[i] === 0) {
        st.cell[i] = OFF;
        const i4 = i * 4;
        for (let d = 0; d < 4; d++) {
          const x = P.ed[i4 + d];
          if (x >= 0 && st.e[x] === E_UNKNOWN) st.e[x] = E_OFF;
        }
      }
    }
  }
  const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
  if (F > 0) {
    st.face = new Uint8Array(F);
    if (marks.faces && marks.faces.length) {
      const lim = Math.min(F, marks.faces.length);
      for (let f = 0; f < lim; f++) {
        const fv = marks.faces[f];
        if (fv === FACE_IN || fv === FACE_OUT) st.face[f] = fv;
      }
    }
  }
  return st;
}

function validSolutionState(P, solutionStr = P.solution) {
  if (!solutionStr || solutionStr.length !== P.N) return null;
  const sol = decodeSolution(P, solutionStr);
  return isSolved(P, sol.e) ? sol : null;
}

function diffMarksAgainstSolution(P, marks, sol) {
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
  if (P.hasMoonSun && marks.msMode) {
    const rooms = P.moonsunRooms;
    const lim = Math.min(rooms.length, marks.msMode.length);
    for (let rid = 0; rid < lim; rid++) {
      const mode = marks.msMode[rid];
      if (mode !== 1 && mode !== 2) continue;
      const rm = rooms[rid];
      if (rm.fixedMode !== 0) continue;
      const solIsMoon = rm.moons.length > 0 && sol.cell[rm.moons[0]] === LOOP;
      const trueMode = solIsMoon ? 1 : 2;
      if (mode !== trueMode) {
        const isAuto = Boolean(marks.autoMS && marks.autoMS[rid]);
        const targetArr = isAuto ? wrongAutoClues : wrongClues;
        const picked = mode === 1 ? rm.moons : rm.suns;
        for (let i = 0; i < picked.length; i++) targetArr.push(picked[i]);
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
 * Compute the next Hint from player `marks`.
 * First reports any wrong marks (if a valid solution is known); otherwise checks for local/topological/parity
 * contradictions and replays the scorer's nextSteps() explaining every firing of the cheapest rule.
 */
export function computeHint(P, marks, { maxWeight = Infinity } = {}) {
  const sol = validSolutionState(P);
  if (sol) {
    const { wrongEdges, wrongClues, wrongFaces, wrongAutoEdges, wrongAutoClues } = diffMarksAgainstSolution(P, marks, sol);
    const total = wrongEdges.length + wrongClues.length;
    if (total > 0) return { kind: 'wrong', wrongEdges, wrongClues, total };
    const autoTotal = wrongAutoEdges.length + wrongAutoClues.length;
    if (autoTotal > 0) {
      return {
        kind: 'wrong',
        wrongEdges: wrongAutoEdges,
        wrongClues: wrongAutoClues,
        total: autoTotal,
        fromShade: wrongAutoEdges.length > 0,
      };
    }
    if (wrongFaces.length > 0) {
      return {
        kind: 'wrong',
        wrongEdges: [],
        wrongClues: [],
        wrongFaces,
        total: wrongFaces.length,
        fromFaceOnly: true,
      };
    }
  }

  const st = stateFromMarks(P, marks);
  if (!sol) {
    const chk = cloneState(st);
    if (!propagate(P, chk) || contradiction(P, chk) || buildFaceParity(P, chk, { buildGraph: false, useClues: true, useSlither: Boolean(P.hasSlither) }).conflict) {
      return { kind: 'wrong', wrongEdges: [], wrongClues: [], total: 0, contradiction: true };
    }
  }
  const res = nextSteps(P, st, null, null, maxWeight);
  if (!res) {
    if (maxWeight < Infinity) return null;
    const undecided = [];
    for (let i = 0; i < P.N; i++) {
      let hasUnk = false;
      for (let d = 0; d < 4; d++) {
        const x = P.ed[i * 4 + d];
        if (x >= 0 && st.e[x] === E_UNKNOWN) { hasUnk = true; break; }
      }
      if (hasUnk) undecided.push(i);
    }
    return { kind: 'stuck', undecided };
  }

  const hints = res.firings.map((f) => explainStep(P, {
    rule: res.rule,
    tier: res.tier,
    weight: res.weight,
    sets: f.sets,
    info: f.info,
  }, st));

  return { kind: 'step', rule: res.rule, tier: res.tier, weight: res.weight, hints };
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
    msMode: m.msMode ? new Uint8Array(m.msMode) : null,
    autoMS: m.autoMS ? new Uint8Array(m.autoMS) : null,
    cells: m.cells ? new Uint8Array(m.cells) : null,
  };
}
