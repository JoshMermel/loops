// Worker-only hint explanations for lookahead contradiction rules
// (`imagineLocal`, `imagineTrace`, `imagineChain`, and `tryEdge`).
import { DIR_WORD } from '../constants.js';
import { WHITE, GRAY, E_ON, E_OFF, FACE_IN, edgeCells } from '../logic.js';
import { replayImagine } from '../imagine.js';
import { cellName, edgeName, faceName } from '../hintcheck.js';
import {
  BADGE_CHARS, badgeChar, EDGE_WORD, plural, joinList, describeChainStep, describeContradiction,
} from './shared.js';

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
    if (inf.castleIdx >= 0 && P.castle && P.castle[inf.castleIdx]) {
      const cw = P.castle[inf.castleIdx];
      addCell(cw.cell);
      if (cw.face >= 0) addFace(cw.face);
    }
    if (inf.corralIdx >= 0 && P.corral && P.corral[inf.corralIdx]) addFace(P.corral[inf.corralIdx].f);
    const myi = inf.myIdx >= 0 ? inf.myIdx : inf.myopiaIdx;
    if (myi >= 0 && P.myopia && P.myopia[myi]) addFace(P.myopia[myi].f);
    if (inf.rvIdx >= 0 && P.regionVisits && P.regionVisits[inf.rvIdx]) {
      for (const c of P.regionVisits[inf.rvIdx].cells) addCell(c);
    }
    if (inf.dtIdx >= 0 && P.detour && P.detour[inf.dtIdx]) {
      for (const c of P.detour[inf.dtIdx].cells) addCell(c);
    }
    if (inf.drIdx >= 0 && P.dotchiRegions && P.dotchiRegions[inf.drIdx]) {
      for (const c of P.dotchiRegions[inf.drIdx].cells) addCell(c);
    }
    if (inf.wwIdx >= 0 && P.waterwalk && P.waterwalk[inf.wwIdx]) addCell(P.waterwalk[inf.wwIdx].cell);
    if (inf.vsIdx >= 0 && P.vslither && P.vslither[inf.vsIdx]) addFace(P.vslither[inf.vsIdx].f);
    if (inf.mkIdx >= 0 && P.mukkonn && P.mukkonn[inf.mkIdx]) addCell(P.mukkonn[inf.mkIdx].cell);
    if (inf.mxIdx >= 0 && P.maxiloop && P.maxiloop[inf.mxIdx]) {
      for (const c of P.maxiloop[inf.mxIdx].cells) addCell(c);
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
    if (inf.sbIdx >= 0 && P.switchback && P.switchback[inf.sbIdx]) addCell(P.switchback[inf.sbIdx].cell);
    if (inf.iioIdx >= 0 && P.innieoutie && P.innieoutie[inf.iioIdx]) addCell(P.innieoutie[inf.iioIdx].cell);
    if (inf.tcIdx >= 0 && P.turncoat && P.turncoat[inf.tcIdx]) addCell(P.turncoat[inf.tcIdx].cell);
    if (inf.ceIdx >= 0 && P.corridorelbow && P.corridorelbow[inf.ceIdx]) addFace(P.corridorelbow[inf.ceIdx].f);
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
        else if (kind === 'c' || kind === 'g' || kind === 'sg' || kind === 'tcg') addCell(idx);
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

export function explainImagineStep(P, { rule, info, targets, roles, nudgeRoles, chain, st }) {
  let hyp = null;
  let hypText = null;
  let hypAnnotations = null;
  let checker = false;
  let faces = null;
  let proofBounds = null;
  let text = '';
  let nudge = '';

  switch (rule) {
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
        const isTc = !isSh && P.hasGrayTurncoat && P.tcGrayAt[info.grayCell] >= 0;
        const shN = isSh ? P.shingoki[P.shingokiAtCell[info.grayCell]].n : 0;
        const noun = isTc ? 'gray badge' : isSh ? `gray Shingoki ${shN}` : 'gray circle';
        roles.clue.push(info.grayCell);
        nudgeRoles.clue.push(info.grayCell);
        nudge = `Look at the ${noun} at ${cellName(P, info.grayCell)} and follow the forced moves.`;
        if (isTc) {
          hypStr = `the gray badge at ${cellName(P, info.grayCell)} is a ${info.hyp === WHITE ? 'circle' : 'diamond'}`;
          verdict = `label ${cellName(P, info.grayCell)} as a ${info.deduce === WHITE ? 'circle' : 'diamond'}`;
        } else {
          const darkWord = isSh ? 'dark' : 'black';
          const shapeWord = isSh ? 'diamond' : 'circle';
          hypStr = `the ${noun} at ${cellName(P, info.grayCell)} is ${info.hyp === WHITE ? 'white' : darkWord}`;
          verdict = `label ${cellName(P, info.grayCell)} as a ${info.deduce === WHITE ? 'white' : darkWord} ${shapeWord}`;
        }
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
        } else if (s0 && s0.rule === 'shingokiWhiteAxis' && s0.info && (s0.info.cell === a || s0.info.cell === b)) {
          const sc = s0.info.cell;
          const axis = s0.info.axis === 'v' ? 'vertically' : 'horizontally';
          const oppAxis = s0.info.axis === 'v' ? 'horizontally' : 'vertically';
          const isStillGray = Boolean(P.hasGrayShingoki && st && st.shColor && st.shColor[sc] === GRAY);
          const lbl = `the ${isStillGray ? 'gray' : 'white'} Shingoki ${s0.info.n} at ${cellName(P, sc)}`;
          atomicFolded = true;
          roles.clue.push(sc);
          nudgeRoles.clue.push(sc);
          nudge = `Look at ${lbl}.`;
          hypStr = isStillGray ? `${lbl} goes straight ${axis} (making it white)` : `${lbl} goes ${axis}`;
          verdict = isStillGray
            ? `${lbl} cannot go straight ${axis} (${info.deduce === E_ON ? `draw ${edgeName(P, info.edge)}` : offListStr})`
            : `${lbl} must go ${oppAxis} (${info.deduce === E_ON ? `draw ${edgeName(P, info.edge)}` : offListStr})`;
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
            const isFirstPair = m.dir === 'C' && (a === m.cell || b === m.cell);
            if (isFirstPair) {
              const axis = s0.info.axis === 0 ? 'vertically' : 'horizontally';
              const oppAxis = s0.info.axis === 0 ? 'horizontally' : 'vertically';
              hypStr = `the Mid-loop dot at ${dotStr} runs ${axis}`;
              verdict = `the Mid-loop dot at ${dotStr} must run ${oppAxis} (${offListStr})`;
            } else {
              hypStr = `the Mid-loop dot at ${dotStr} extends one step further on both sides`;
              verdict = `the Mid-loop dot at ${dotStr} cannot extend further (${offListStr})`;
            }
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
      if (end.problemFaces && end.problemFaces.length) {
        if (faces) faces = { ...faces, problem: [...(faces.problem || []), ...end.problemFaces] };
        else faces = { in: [], out: [], clue: [], focus: [], problem: [...end.problemFaces], anchored: true };
      }
      const formatChain = (items, totalCount) => {
        if (!items.length) return `: ${end.text}.`;
        const omitted = totalCount - items.length;
        const body = `: then ${items.join('; then ')}`;
        return omitted > 0
          ? `${body} (+${omitted} more forced ${omitted === 1 ? 'step' : 'steps'}); and finally ${end.text}.`
          : `${body}; and finally ${end.text}.`;
      };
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
      return { text, nudge, faces, hyp, hypText, hypAnnotations, checker, proofBounds };
    }
    case 'tryEdge': {
      const isGray = info.grayCell !== undefined && info.grayCell >= 0;
      const isFace = !isGray && info.face !== undefined && info.face >= 0;
      let hypStr, verdict;
      if (isGray) {
        const isSh = P.hasGrayShingoki && P.shGrayAt[info.grayCell] >= 0;
        const isTc = !isSh && P.hasGrayTurncoat && P.tcGrayAt[info.grayCell] >= 0;
        const shN = isSh ? P.shingoki[P.shingokiAtCell[info.grayCell]].n : 0;
        const noun = isTc ? 'gray badge' : isSh ? `gray Shingoki ${shN}` : 'gray circle';
        roles.clue.push(info.grayCell);
        nudgeRoles.clue.push(info.grayCell);
        nudge = `Look at the ${noun} at ${cellName(P, info.grayCell)} and follow the forced moves.`;
        if (isTc) {
          hypStr = `the gray badge at ${cellName(P, info.grayCell)} is a ${info.hyp === WHITE ? 'circle' : 'diamond'}`;
          verdict = `label ${cellName(P, info.grayCell)} as a ${info.hyp === WHITE ? 'diamond' : 'circle'}`;
        } else {
          const darkWord = isSh ? 'dark' : 'black';
          const shapeWord = isSh ? 'diamond' : 'circle';
          hypStr = `the ${noun} at ${cellName(P, info.grayCell)} is ${info.hyp === WHITE ? 'white' : darkWord}`;
          verdict = `label ${cellName(P, info.grayCell)} as a ${info.hyp === WHITE ? darkWord : 'white'} ${shapeWord}`;
        }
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
      return { text, nudge, faces };
    }
    default:
      return null;
  }
}
