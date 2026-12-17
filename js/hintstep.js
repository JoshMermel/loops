// Bridges edge-only player board marks and the human-style solver for Hint and "Correct so far?" (pure, no DOM).
//
// Player marks:
//   marks.edges: Uint8Array(numEdges) — 0 blank, 1 loop segment (ON), 2 crossed out (X / OFF)
//   marks.autoE: optional Uint8Array(numEdges) — 1 where an X was placed automatically by Auto-X
import {
  WHITE, BLACK, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT,
  initialState, cloneState, propagate,
} from './logic.js';
import { nextSteps, contradiction } from './rating.js';
import { buildFaceParity } from './faceparity.js';
import { explainStep } from './explain.js';
import {
  validSolutionState, diffMarksAgainstSolution,
  checkMarksAgainstSolution, formatCheckResult, advanceHint,
  serializePuzzleForWorker, cloneMarksForWorker,
} from './hintcheck.js';

export {
  checkMarksAgainstSolution, formatCheckResult, advanceHint,
  serializePuzzleForWorker, cloneMarksForWorker,
};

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
