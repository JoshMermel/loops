// Bridges edge-only player board marks and the human-style solver for Hint and "Correct so far?" (pure, no DOM).
//
// Player marks:
//   marks.edges: Uint8Array(numEdges) — 0 blank, 1 loop segment (ON), 2 crossed out (X / OFF)
//   marks.autoE: optional Uint8Array(numEdges) — 1 where an X was placed automatically by Auto-X
import {
  WHITE, BLACK, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT,
  initialState, cloneState, propagate,
} from './logic.js';
import { RULES, FIRST_LOOKAHEAD, nextSteps, contradiction } from './rating.js';
import { ruleDisplayName } from './rule_names.js';
import { buildFaceParity } from './faceparity.js';
import { explainStep, describeMarks } from './explain.js';
import { VARIANTS_CANONICAL } from './variants/index.js';
import { getDualEdges } from './dual.js';
import {
  validSolutionState, diffMarksAgainstSolution,
  checkMarksAgainstSolution, formatCheckResult, advanceHint,
  serializePuzzleForWorker, cloneMarksForWorker,
} from './hintcheck.js';

export {
  checkMarksAgainstSolution, formatCheckResult, advanceHint,
  serializePuzzleForWorker, cloneMarksForWorker,
};

const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));

function hasManualPlayerMark(P, marks) {
  if (marks.edges) {
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0 || !marks.edges[x]) continue;
      if (marks.autoE && marks.autoE[x]) continue;
      if (P.hasGivens && P.givenE[x]) continue;
      if (P.hasMidloop && P.midloopAtEdge[x] >= 0) continue;
      return true;
    }
  }
  if (marks.faces) {
    for (let f = 0; f < marks.faces.length; f++) {
      if (marks.faces[f] && !(marks.autoF && marks.autoF[f])) return true;
    }
  }
  if (marks.grays) {
    for (let k = 0; k < marks.grays.length; k++) {
      if (marks.grays[k] && !(marks.autoG && marks.autoG[k])) return true;
    }
  }
  if (marks.shGrays) {
    for (let k = 0; k < marks.shGrays.length; k++) {
      if (marks.shGrays[k] && !(marks.autoSG && marks.autoSG[k])) return true;
    }
  }
  if (marks.tcGrays) {
    for (let k = 0; k < marks.tcGrays.length; k++) {
      if (marks.tcGrays[k] && !(marks.autoTCG && marks.autoTCG[k])) return true;
    }
  }
  return false;
}

/**
 * Compute 1-step narrow directly-blocked ✕ edges from ONLY the player's current visible board marks
 * (zero cascading, zero dead-end sweeps, zero untouched empty-board 0-clues, zero unshaded auto-shade).
 * Categories:
 *   - `cornerEdges`: edges meeting a dot that already has 2 drawn loop segments (`fullCell`)
 *   - `clueEdges`: edges blocked in 1 step by completed non-zero clues / Masyu direct rules
 *   - `shadeEdges`: edges separating squares already visibly shaded on the same side (`marks.faces`)
 */
export function directMissingX(P, marks) {
  const empty = { edges: [], cornerEdges: [], clueEdges: [], shadeEdges: [] };
  if (!P || !marks || !marks.edges || !hasManualPlayerMark(P, marks)) return empty;
  const { N, numEdges, ed, ed2, whites, blacks } = P;
  const seen = new Uint8Array(numEdges);
  const edges = [];
  const cornerEdges = [];
  const clueEdges = [];
  const shadeEdges = [];
  const addTo = (x, bucket) => {
    if (x < 0 || x >= numEdges || P.edgeA[x] < 0) return false;
    if (marks.edges[x] !== 0 || seen[x]) return false;
    if (P.hasMidloop && P.midloopAtEdge[x] >= 0) return false;
    if (P.deadEdge && P.deadEdge[x]) return false;
    seen[x] = 1;
    edges.push(x);
    bucket.push(x);
    return true;
  };

  // 1) Dots that already have 2 loop segments (fullCell)
  const deg = new Uint8Array(N);
  for (let x = 0; x < numEdges; x++) {
    if (P.edgeA[x] >= 0 && marks.edges[x] === 1) {
      deg[P.edgeA[x]]++;
      deg[P.edgeB[x]]++;
    }
  }
  for (let i = 0; i < N; i++) {
    if (deg[i] !== 2) continue;
    for (let d = 0; d < 4; d++) {
      const x = ed[i * 4 + d];
      if (x >= 0 && marks.edges[x] === 0) addTo(x, cornerEdges);
    }
  }

  // 2) 1-step completed clue X's (excluding edges already forced on an untouched board, e.g. 0-clues)
  const baseW = new Uint8Array(numEdges);
  if (P.hasGivens) {
    for (const gv of P.givens) baseW[gv.edge] = gv.v ? 1 : 2;
  }
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C') baseW[ml.edge] = 1;
  }
  const emptyAutoX = new Uint8Array(numEdges);
  const markEmpty = (x) => {
    if (x >= 0 && x < numEdges && P.edgeA[x] >= 0) emptyAutoX[x] = 1;
    return false;
  };
  const emptyFaces = new Uint8Array(Math.max(0, (P.rows - 1) * (P.cols - 1)));
  const emptyMarks = { edges: baseW, faces: emptyFaces };
  const activeVars = VARIANTS_CANONICAL.filter((v) => v.active(P) && v.autoX);
  for (let vi = 0; vi < activeVars.length; vi++) {
    activeVars[vi].autoX(P, baseW, markEmpty, emptyMarks);
  }

  // Masyu direct X's (black opposite + white straight-past) from current drawn lines & gray labels
  let effWhites = whites, effBlacks = blacks;
  if (P.grays && P.grays.length && marks.grays) {
    let extraW = false, extraB = false;
    for (let k = 0; k < P.grays.length; k++) {
      if (marks.grays[k] === WHITE) extraW = true;
      else if (marks.grays[k] === BLACK) extraB = true;
    }
    if (extraW) {
      effWhites = whites.slice();
      for (let k = 0; k < P.grays.length; k++) if (marks.grays[k] === WHITE) effWhites.push(P.grays[k]);
    }
    if (extraB) {
      effBlacks = blacks.slice();
      for (let k = 0; k < P.grays.length; k++) if (marks.grays[k] === BLACK) effBlacks.push(P.grays[k]);
    }
  }
  for (const i of effWhites) {
    for (let d = 0; d < 4; d++) {
      const e1 = ed[i * 4 + d], e2 = ed[i * 4 + (d ^ 2)], ext1 = ed2[i * 4 + d], oppExt = ed2[i * 4 + (d ^ 2)];
      if (e1 >= 0 && e2 >= 0 && ext1 >= 0 && oppExt >= 0
        && marks.edges[e1] === 1 && marks.edges[e2] === 1 && marks.edges[ext1] === 1) {
        addTo(oppExt, clueEdges);
      }
    }
  }
  for (const i of effBlacks) {
    for (let d = 0; d < 4; d++) {
      const e1 = ed[i * 4 + d], opp = ed[i * 4 + (d ^ 2)];
      if (e1 >= 0 && opp >= 0 && marks.edges[e1] === 1) addTo(opp, clueEdges);
    }
  }

  // One non-cascading pass of each active variant's autoX (not mutating wCopy so nothing cascades!)
  const wCopy = Uint8Array.from(marks.edges);
  const addClue = (x) => {
    if (x < 0 || x >= numEdges || emptyAutoX[x]) return false;
    addTo(x, clueEdges);
    return false;
  };
  for (let vi = 0; vi < activeVars.length; vi++) {
    activeVars[vi].autoX(P, wCopy, addClue, marks);
  }

  // 3) Visible same-shaded borders (ONLY squares actually painted in marks.faces right now)
  if (P.rows > 1 && P.cols > 1 && marks.faces && marks.faces.length) {
    const dual = getDualEdges(P);
    for (let k = 0; k < dual.n; k++) {
      const fA = dual.fa[k], fB = dual.fb[k];
      const cA = fA === dual.EXT ? FACE_OUT : marks.faces[fA];
      const cB = fB === dual.EXT ? FACE_OUT : marks.faces[fB];
      if (cA && cA === cB) addTo(dual.ex[k], shadeEdges);
    }
  }

  return { edges, cornerEdges, clueEdges, shadeEdges };
}

function formatBookkeepText(direct) {
  const n = direct.edges.length;
  const hasC = direct.cornerEdges.length > 0;
  const hasL = direct.clueEdges.length > 0;
  const hasS = direct.shadeEdges.length > 0;
  const kinds = (hasC ? 1 : 0) + (hasL ? 1 : 0) + (hasS ? 1 : 0);
  if (kinds === 1) {
    if (hasC) {
      return n === 1
        ? '1 edge meets a dot that already has 2 loop lines, so it cannot be part of the loop.'
        : `${n} edges meet dots that already have 2 loop lines, so they cannot be part of the loop.`;
    }
    if (hasL) {
      return n === 1
        ? '1 edge borders a completed clue and cannot be part of the loop.'
        : `${n} edges border completed clues and cannot be part of the loop.`;
    }
    return n === 1
      ? '1 edge separates squares already shaded on the same side, so the loop cannot cross it.'
      : `${n} edges separate squares already shaded on the same side, so the loop cannot cross them.`;
  }
  const parts = [];
  if (hasC) parts.push('dots with 2 loop lines');
  if (hasL) parts.push('completed clues');
  if (hasS) parts.push('same-shaded squares');
  const joined = parts.length === 2 ? `${parts[0]} and ${parts[1]}` : `${parts[0]}, ${parts[1]}, and ${parts[2]}`;
  return `${n} edges cannot be part of the loop (from ${joined}).`;
}

function applyCellOnlyBookkeeping(P, st) {
  // Replicate non-edge cell-state bookkeeping (`edgeEnds`, `edgesOffCellOff`, `isolatedCellOff`)
  // without silently adding any E_OFF edge marks (`fullCell` / `faceSameOff`).
  const { N, ed } = P;
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0 || st.e[x] !== E_ON) continue;
    st.cell[P.edgeA[x]] = LOOP;
    st.cell[P.edgeB[x]] = LOOP;
  }
  for (let i = 0; i < N; i++) {
    if (st.cell[i] === LOOP) continue;
    let allOff = true;
    for (let d = 0; d < 4; d++) {
      const x = ed[i * 4 + d];
      if (x >= 0 && st.e[x] !== E_OFF) { allOff = false; break; }
    }
    if (allOff) st.cell[i] = OFF;
  }
}

function setsKeyOf(sets) {
  return sets.map(([k, id, v]) => `${k}:${id}:${v}`).sort().join('|');
}

function firingHoldsOn(P, stTest, ruleId, firing, targetKey) {
  const rule = RULE_BY_ID.get(ruleId);
  if (!rule || !rule.find) return null; // imagine rule: caller handles fallback
  if ((rule.grayOnly && !stTest.hasGray) || (rule.active && rule.active.length > 1 && !rule.active(P, stTest))) return false;
  const fs = rule.find(P, stTest, { upto: FIRST_LOOKAHEAD });
  for (let i = 0; i < fs.length; i++) {
    if (setsKeyOf(fs[i].sets) === targetKey) return true;
  }
  return false;
}

/**
 * Identify the exact minimal subset of `extraXEdges` (undrawn on `marks`) that `firing` of `ruleId`
 * genuinely depended on, via single-edge ablation. Returns `[]` if `firing` holds even without any of them.
 */
function findReliedX(P, marks, extraXEdges, ruleId, firing) {
  if (!extraXEdges || !extraXEdges.length) return [];
  const targetKey = setsKeyOf(firing.sets);
  const stBare = stateFromMarks(P, marks);
  applyCellOnlyBookkeeping(P, stBare);
  const holdsBare = firingHoldsOn(P, stBare, ruleId, firing, targetKey);
  if (holdsBare === true) return [];

  if (holdsBare === null) {
    // Imagine rules: conservatively highlight only extraX edges touching vertices of the move or chain
    const touch = new Set();
    for (const [k, id] of firing.sets) {
      if (k === 'e' && P.edgeA[id] >= 0) { touch.add(P.edgeA[id]); touch.add(P.edgeB[id]); }
    }
    for (const x of firing.info?.chain || []) {
      if (P.edgeA[x] >= 0) { touch.add(P.edgeA[x]); touch.add(P.edgeB[x]); }
    }
    const he = firing.info?.hyp?.edge;
    if (he >= 0 && P.edgeA[he] >= 0) { touch.add(P.edgeA[he]); touch.add(P.edgeB[he]); }
    return extraXEdges.filter((x) => touch.has(P.edgeA[x]) || touch.has(P.edgeB[x]));
  }

  const stAll = stateFromMarks(P, marks);
  for (let i = 0; i < extraXEdges.length; i++) stAll.e[extraXEdges[i]] = E_OFF;
  applyCellOnlyBookkeeping(P, stAll);
  const relied = [];
  for (let i = 0; i < extraXEdges.length; i++) {
    const x = extraXEdges[i];
    const stOne = cloneState(stAll);
    stOne.e[x] = E_UNKNOWN;
    // Reset cell states before recomputing cell-only bookkeeping without `x`
    stOne.cell.fill(0);
    applyCellOnlyBookkeeping(P, stOne);
    if (!firingHoldsOn(P, stOne, ruleId, firing, targetKey)) relied.push(x);
  }
  if (relied.length) return relied;
  // Multi-path fallback: return extraX edges touching any vertex of the target move or focus cell
  const touch = new Set();
  for (const [k, id] of firing.sets) {
    if (k === 'e' && P.edgeA[id] >= 0) { touch.add(P.edgeA[id]); touch.add(P.edgeB[id]); }
  }
  if (firing.info?.cell >= 0) touch.add(firing.info.cell);
  const near = extraXEdges.filter((x) => touch.has(P.edgeA[x]) || touch.has(P.edgeB[x]));
  return near.length ? near : extraXEdges.slice(0, 6);
}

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
  if (st.hasGrayTurncoat && marks.tcGrays) {
    for (let k = 0; k < P.tcGrays.length; k++) {
      const lbl = marks.tcGrays[k];
      if (lbl === WHITE || lbl === BLACK) st.tcColor[P.tcGrays[k]] = lbl;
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
export function computeHint(P, marks, { maxWeight = Infinity, autoX = true, skipBookkeep = false } = {}) {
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
        wrongFaces,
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
    if (!propagate(P, chk) || contradiction(P, chk) || buildFaceParity(P, chk, { buildGraph: false, useClues: true, useSlither: Boolean(P.hasSlither || P.hasBlockSlither) }).conflict) {
      return { kind: 'wrong', wrongEdges: [], wrongClues: [], total: 0, contradiction: true };
    }
  }

  const direct = !autoX ? directMissingX(P, marks) : null;
  const silentFree = !autoX
    ? (P.hasCorral ? [...direct.cornerEdges, ...direct.shadeEdges] : direct.cornerEdges)
    : [];

  if (!autoX && skipBookkeep && direct.edges.length > 0) {
    for (let i = 0; i < direct.edges.length; i++) st.e[direct.edges[i]] = E_OFF;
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

  if (!autoX && !skipBookkeep && direct.edges.length > 0) {
    const directSet = new Set(direct.edges);
    const f0 = res.firings[0];
    let hasDirectEdge = false;
    let allDirectOff = Boolean(f0 && f0.sets.length > 0);
    for (let i = 0; allDirectOff && i < f0.sets.length; i++) {
      const [k, id, v] = f0.sets[i];
      if (k === 'c') continue;
      if (k === 'e' && v === E_OFF && directSet.has(id)) hasDirectEdge = true;
      else allDirectOff = false;
    }
    const condA = allDirectOff && hasDirectEdge;
    const condB = !condA && silentFree.length > 0 && findReliedX(P, marks, silentFree, res.rule, f0).length > 0;
    if (condA || condB) {
      const n = direct.edges.length;
      const text = formatBookkeepText(direct);
      const emptyRoles = { clue: [], area: [], focus: [], problem: [], exit: [], path: [] };
      const targets = { segOn: [], segOff: direct.edges, faceIn: [], faceOut: [], grayWhite: [], grayBlack: [] };
      return {
        kind: 'bookkeep',
        rule: 'bookkeepDirect',
        ruleName: 'Direct ✕ marks',
        tier: 'Bookkeeping',
        weight: 0,
        hints: [{
          rule: 'bookkeepDirect',
          tier: 'Bookkeeping',
          weight: 0,
          text,
          nudge: text,
          roles: emptyRoles,
          nudgeRoles: emptyRoles,
          targets,
          chain: [],
          faces: null,
          applyLabel: `Apply ${n} ✕${n === 1 ? '' : 's'}`,
          skipLabel: 'Skip to move',
          moveText: describeMarks(P, targets),
        }],
      };
    }
  }

  const checkPrereqPool = !autoX
    ? (skipBookkeep && direct.edges.length > 0 ? direct.edges : silentFree)
    : null;

  const hints = res.firings.map((f) => {
    const ex = explainStep(P, {
      rule: res.rule,
      tier: res.tier,
      weight: res.weight,
      sets: f.sets,
      info: f.info,
    }, st);
    if (checkPrereqPool && checkPrereqPool.length > 0) {
      const prereqOff = findReliedX(P, marks, checkPrereqPool, res.rule, f);
      if (prereqOff.length) ex.prereqOff = prereqOff;
    }
    return ex;
  });

  return { kind: 'step', rule: res.rule, ruleName: ruleDisplayName(res.rule), tier: res.tier, weight: res.weight, hints };
}
