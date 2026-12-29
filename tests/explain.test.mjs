import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, parseCsv, solve, initialState, encodeSolution, isSolved, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextSteps, applySets } from '../js/rating.js';
import { findClueShade, findFaceClue, findFaceSlither, findShadeConnectClue } from '../js/faceparity.js';
import { explainStep, describeMarks, targetsOf } from '../js/explain.js';
import { computeHint, directMissingX, advanceHint, checkMarksAgainstSolution } from '../js/hintstep.js';
import { reconcileAutoShade } from '../js/marks.js';
import { marksFromArmoryState } from '../js/session.js';
import { renderActiveHint, showHintToast, bindDismissOnTap, computeHintFocusBox } from '../js/hint_ui.js';
import { Board } from '../js/board.js';
import { CELL_SIZE, PAD } from '../js/board_geom.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function emptyMarks(P) {
  return {
    edges: new Uint8Array(P.numEdges),
    faces: new Uint8Array(Math.max(0, (P.rows - 1) * (P.cols - 1))),
    autoF: new Uint8Array(Math.max(0, (P.rows - 1) * (P.cols - 1))),
  };
}

/** Apply a hint's ghost edge and face targets directly to player marks, exactly as a human following hints would. */
function applyHintToMarks(marks, hint) {
  let changed = false;
  for (const x of hint.targets.segOn) if (marks.edges[x] !== 1) { marks.edges[x] = 1; changed = true; }
  for (const x of hint.targets.segOff) if (marks.edges[x] !== 2) { marks.edges[x] = 2; changed = true; }
  if (marks.faces) {
    for (const f of hint.targets.faceIn || []) if (marks.faces[f] !== 1) { marks.faces[f] = 1; changed = true; }
    for (const f of hint.targets.faceOut || []) if (marks.faces[f] !== 2) { marks.faces[f] = 2; changed = true; }
  }
  return changed;
}

test('computeHint detects wrong marks before giving a logical hint', () => {
  const P = compile({ name: 'b3', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }] });
  const sol = solve(P, { limit: 2 }).solutions[0];
  P.solution = encodeSolution(P, sol);

  const marks = emptyMarks(P);
  // Put a wrong segment into center cell (1,1)
  const wrongEdge = P.ed[(0 * 3 + 1) * 4 + 2]; // (0,1)-(1,1)
  marks.edges[wrongEdge] = 1;
  const h = computeHint(P, marks);
  assert.equal(h.kind, 'wrong');
  assert.deepEqual(h.wrongEdges, [wrongEdge]);
  assert.equal(checkMarksAgainstSolution(P, marks).total, 1);
});

test('computeHint reports stuck when no rule applies', () => {
  const P = compile({ name: 'ambig', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }] });
  const h = computeHint(P, emptyMarks(P));
  assert.equal(h.kind, 'stuck');
  assert.ok(h.undecided.length > 0);
});

test('following hints from an empty board solves every Beginner and Medium puzzle', () => {
  const rng = mulberry32(2026);
  let testedBegMed = 0;

  for (let attempt = 0; attempt < 1200 && testedBegMed < 35; attempt++) {
    const rows = 4 + (attempt % 3); // 4, 5, 6
    const cols = 4 + ((attempt / 3 | 0) % 3);
    const empty = compile({ name: 'e', rows, cols, clues: [] });
    const solRes = solve(empty, { limit: 1, maxNodes: 2000, rng });
    if (solRes.count === 0) continue;
    const loopSt = solRes.solutions[0];
    const candidates = [];
    for (let i = 0; i < empty.N; i++) {
      const dirs = [];
      for (let d = 0; d < 4; d++) {
        const x = empty.ed[i * 4 + d];
        if (x >= 0 && loopSt.e[x] === E_ON) dirs.push(d);
      }
      if (dirs.length !== 2) continue;
      const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
      const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
      const s0 = ext0 >= 0 && loopSt.e[ext0] === E_ON;
      const s1 = ext1 >= 0 && loopSt.e[ext1] === E_ON;
      if (straight && !(s0 && s1)) candidates.push({ r: (i / cols) | 0, c: i % cols, t: 'W' });
      else if (!straight && s0 && s1) candidates.push({ r: (i / cols) | 0, c: i % cols, t: 'B' });
    }
    if (candidates.length < 3) continue;
    for (let k = candidates.length - 1; k > 0; k--) {
      const j = (rng() * (k + 1)) | 0;
      [candidates[k], candidates[j]] = [candidates[j], candidates[k]];
    }
    const take = Math.max(2, Math.floor(candidates.length * (0.6 + 0.4 * rng())));
    const P = compile({ name: `hp_${attempt}`, rows, cols, clues: candidates.slice(0, take) });
    const exact = solve(P, { limit: 2, maxNodes: 20000 });
    if (exact.exceeded || exact.count !== 1) continue;
    P.solution = encodeSolution(P, exact.solutions[0]);
    const r = rate(P);
    if (!r.solved || (r.tier !== 'Beginner' && r.tier !== 'Medium')) continue;
    testedBegMed++;

    // Now play from an empty board purely by following computeHint()!
    const marks = emptyMarks(P);
    let steps = 0;
    while (!isSolved(P, marks.edges) && steps < 500) {
      const h = computeHint(P, marks);
      assert.equal(h.kind, 'step', `Hint got ${h.kind} on ${r.tier} puzzle ${P.name} after ${steps} steps`);
      const first = h.hints[0];
      assert.ok(first.text && first.text.length > 10, `empty hint text for ${h.rule}`);
      if (h.rule === 'imagineLocal' || h.rule === 'imagineTrace' || h.rule === 'imagineChain') {
        assert.ok(first.text.includes('Imagine'), `imagine hint should explain hypothesis: ${first.text}`);
        assert.ok(first.text.includes('So '), `imagine hint should state verdict: ${first.text}`);
      }
      const changed = applyHintToMarks(marks, first);
      assert.equal(changed, true, `Hint made no markable change for ${h.rule} on ${P.name}`);
      steps++;
    }
    assert.equal(isSolved(P, marks.edges), true, `Following hints did not solve ${P.name} in 500 steps`);
    assert.equal(checkMarksAgainstSolution(P, marks).total, 0);
  }

  assert.ok(testedBegMed >= 25, `expected >= 25 Beginner/Medium puzzles tested, got ${testedBegMed}`);
});

test('imagine explanation describes the chain of consequences, not just the verdict', () => {
  // Use real puzzles from data/armory.csv that genuinely fire imagine rules
  const armory = parseCsv(fs.readFileSync(path.join(root, 'data', 'armory.csv'), 'utf8'));
  const seenKinds = new Set();
  let checkedImagine = 0;
  for (const raw of armory) {
    const P = compile({ ...raw });
    const r = rate(P);
    const imgSteps = r.steps.filter((s) => s.rule === 'imagineLocal' || s.rule === 'imagineTrace' || s.rule === 'imagineChain');
    if (raw.rules.startsWith('imagine')) {
      assert.ok(imgSteps.length > 0, `expected an imagine step on ${raw.name} (${raw.rules})`);
    }
    if (!imgSteps.length) continue;
    for (const imgStep of imgSteps) {
      seenKinds.add(imgStep.rule);
      const exp = explainStep(P, imgStep);
      assert.ok(exp.text.startsWith('Imagine '), `unexpected imagine text on ${raw.name}: ${exp.text}`);
      assert.ok(exp.text.includes('So '), `missing verdict on ${raw.name}: ${exp.text}`);
      assert.ok(exp.text.length > 40);
      assert.ok(!/\b(faceShade|faceClue|whiteStraight|blackWall|forcedExits)\b/.test(exp.text), `leaked rule id: ${exp.text}`);
    }
    checkedImagine++;
  }
  assert.ok(checkedImagine >= 3, `expected >= 3 imagine puzzles in armory, checked ${checkedImagine}`);
  assert.ok(seenKinds.has('imagineLocal') && seenKinds.has('imagineChain'),
    `expected imagineLocal and imagineChain in armory, got ${[...seenKinds]}`);

  // Named blackBothTurnsFail, blackStraightShade, and atomic Mid-loop/white imagine reframing (self-contained fixtures)
  const parseFixture = (row) => compile(parseCsv(`name,rows,cols,clues,solution,rules,tier,score\n${row}\n`)[0]);
  const pBlack = parseFixture('MASYU-BLACK-253,10,10,1:0:B;1:4:B;1:6:B;1:8:B;2:3:B;4:0:B;4:5:B;4:7:B;6:5:B;7:2:B;7:6:B;9:0:B;9:4:B;9:5:B;9:9:B,#####6aaac6aaac56ac556ac555#5553c5395#393a93ac56ac##6c#555#5##53a953c56a9#6c3a955###55###53aaa93aaa9,imagineTrace,Hard,69');
  const rBlack = rate(pBlack);
  const sBlack = rBlack.steps.find((s) => s.rule === 'blackBothTurnsFail');
  assert.ok(sBlack, 'expected blackBothTurnsFail step on MASYU-BLACK-253');
  const expBlack = explainStep(pBlack, sBlack);
  assert.match(expBlack.text, /^Imagine the black circle at F5 goes (up|right|down|left): then going .* fails .* and going .* fails .*/);
  assert.match(expBlack.nudge, /black circle at F5/);
  assert.ok(expBlack.roles.clue.includes(4 * pBlack.cols + 5));
  assert.ok(expBlack.nudgeRoles.clue.includes(4 * pBlack.cols + 5));
  assert.equal(expBlack.chain.length, 0, 'blackBothTurnsFail should stay glanceable without dashed orange over the red X');

  const pMid = parseFixture('MIDLOOP-10X10-HARD-016,10,10,0:3:MH;0:4:MV;0:9:MV;1:5:MC;2:0:MH;2:4:MH;2:7:MC;2:8:MC;3:1:MH;3:3:MV;3:4:MH;4:2:MV;4:5:MH;5:6:MC;5:8:MC;6:1:MV;6:3:MC;7:3:MH;7:3:MV;7:5:MH;7:5:MV;8:0:MV;8:6:MC;8:7:MV;8:8:MC;9:1:MC,###6c##6ac##693ac5696c56aa955#53956c#53c3ac553c3c5#6939#5#55#56ac#3a95#55696c##56953a956a93a9###39##,imagineTrace,Hard,70');
  const rMid = rate(pMid);
  const sMid = rMid.steps.find((s) => s.rule === 'imagineTrace' && s.info.area);
  assert.ok(sMid, 'expected Mid-loop atomic imagineTrace step on MIDLOOP-10X10-HARD-016');
  const expMid = explainStep(pMid, sMid);
  assert.match(expMid.text, /^Imagine the Mid-loop dot at [A-Z]\d+–[A-Z]\d+ extends one step further on both sides: /);
  assert.ok(!expMid.text.includes('immediately'), 'should not include filler word immediately');
  assert.match(expMid.text, /3 open ends/);
  assert.equal(expMid.targets.segOff.length, 2, 'Mid-loop atomic refutation should emit symmetric X marks on both sides');
  assert.equal(expMid.roles.focus.length, 0, 'atomic clue hypothesis should not add lopsided focus circles on one edge');

  const pBss = parseFixture('MASYU-12X12-EXPERT-005,12,12,0:0:B;0:3:W;0:6:B;0:9:B;1:11:W;2:2:W;2:4:B;2:6:W;3:8:W;3:11:B;4:3:W;4:4:W;5:1:W;6:3:W;6:5:B;6:8:B;6:10:W;6:11:W;8:3:B;8:7:B;8:9:B;9:2:W;10:1:W;10:2:W;10:5:W;10:7:B;10:11:B;11:3:B;11:8:W,6aaac#6aac6c5###5#5##55556aa9#56c39553c###3956a93c3aac##53ac#56c#5##56c56955#3aa95555695#####53953c3aaac#3ac3c56c##5###5#5553aa9#6a9#393aaaaa9##,imagineChain,Expert,328');
  const rBss = rate(pBss);
  const sBss = rBss.steps.find((s) => s.rule === 'blackStraightShade');
  assert.ok(sBss, 'expected named blackStraightShade step on MASYU-12X12-EXPERT-005');
  const expBss = explainStep(pBss, sBss);
  assert.match(expBss.text, /^Diagonally opposite squares around I9 .* are both Inside/);
  assert.ok(expBss.faces && expBss.faces.in.length === 2 && expBss.faces.focus.length === 0);

  const pWhite = parseFixture('HYBRID-CASTLE-MASYU-306,8,8,3:0:W;3:4:B;4:4:W;4:7:W;7:3:W;0:1:CBR2;1:6:CW;4:2:CWU2;5:0:CBU2;5:2:CGR2;6:4:CWU3;6:6:CW,#####6ac#6c#69#5695#3c695#3ac53c3c##53c5#5##3a95#3c####5##3aaaa9,imagineTrace,Hard,95');
  const rWhite = rate(pWhite);
  const sWhite = rWhite.steps.find((s) => s.rule === 'imagineLocal' && s.info.steps[0]?.rule === 'whiteStraight');
  assert.ok(sWhite, 'expected white-circle imagineLocal step on HYBRID-CASTLE-MASYU-306');
  const expWhite = explainStep(pWhite, sWhite);
  assert.match(expWhite.text, /^Imagine the white circle at [A-Z]\d+ goes (horizontally|vertically):/);
  assert.match(expWhite.text, /So the white circle at [A-Z]\d+ must go (horizontally|vertically) \(/);
  assert.ok(expWhite.roles.clue.includes(sWhite.info.steps[0].info.cell));

  // Also test targetsOf deduplication and describeMarks formatting
  const P0 = compile({ name: 'fmt', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'G' }, { r: 2, c: 2, t: 'G' }] });
  assert.deepEqual(targetsOf([
    ['e', 0, E_ON], ['e', 0, E_ON], ['e', 1, E_OFF], ['e', 1, E_OFF],
    ['g', 5, 1], ['g', 5, 1], ['g', 10, 2],
    ['f', 2, 1], ['f', 3, 2],
  ]), {
    segOn: [0], segOff: [1], grayWhite: [5], grayBlack: [10], faceIn: [2], faceOut: [3],
  });
  const txt = describeMarks(P0, { segOn: [0], segOff: [1], grayWhite: [5], grayBlack: [10], faceIn: [2], faceOut: [3] });
  assert.ok(txt.includes('draw '));
  assert.ok(txt.includes('cross out '));
  assert.ok(txt.includes('label B2 white'));
  assert.ok(txt.includes('label C3 black'));
  assert.ok(txt.includes('shade '));
});

test('faceClue and faceShade explanations include shading text and Inside/Outside face overlays', () => {
  const P = compile({
    name: 'fp_exp', rows: 5, cols: 5,
    clues: [{ r: 0, c: 2, t: 'W' }, { r: 1, c: 1, t: 'W' }],
  });
  const st = { cell: new Int8Array(P.N), e: new Int8Array(P.numEdges), cycle: false };
  for (const i of P.clueCells) st.cell[i] = 2;
  // Advance past Beginner whiteStraight on (0,2)
  st.e[P.ed[(0 * 5 + 2) * 4 + 1]] = E_ON;
  st.e[P.ed[(0 * 5 + 2) * 4 + 3]] = E_ON;
  const step = nextSteps(P, st);
  assert.equal(step.rule, 'faceClue');
  const exp = explainStep(P, { rule: step.rule, tier: step.tier, weight: step.weight, sets: step.firings[0].sets, info: step.firings[0].info }, st);
  assert.ok(exp.text.includes('Circle shading'), `unexpected text: ${exp.text}`);
  assert.ok(exp.faces && (exp.faces.in.length > 0 || exp.faces.out.length > 0));

  // Basic Auto-Shade border shading -> faceShade
  const P2 = compile({ name: 'fs_exp', rows: 5, cols: 5, clues: [] });
  const st2 = { cell: new Int8Array(P2.N), e: new Int8Array(P2.numEdges), cycle: false };
  st2.e[P2.ed[(0 * 5 + 1) * 4 + 1]] = E_ON;
  st2.e[P2.ed[(0 * 5 + 2) * 4 + 1]] = E_OFF;
  // Note: mark (0,2) and (0,1) as LOOP via bookkeeping, then faceShade should fire if no cheaper rule fires
  const exp2 = explainStep(P2, {
    rule: 'faceShade', tier: 'Medium', weight: 18,
    sets: [['e', P2.ed[(0 * 5 + 2) * 4 + 2], E_ON]],
    info: { edge: P2.ed[(0 * 5 + 2) * 4 + 2], val: E_ON, parA: 1, parB: 0, facesIn: [1], facesOut: [2] },
  }, st2);
  assert.ok(exp2.text.includes('Inside/outside shading'), `unexpected text: ${exp2.text}`);
  assert.ok(exp2.faces && exp2.faces.in.length === 1 && exp2.faces.out.length === 1);

  // faceSlither chained slitherMod2 explanation emits first-class face shading step, then faceShade draws the edge
  const slRaw = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'SLITHER-7X7-HARD-001,8,8,0:2:S1;0:4:S3;0:6:S1;1:0:S3;1:1:S0;1:3:S3;1:4:S2;3:2:S2;3:3:S1;3:6:S3;4:0:S2;5:1:S3;5:4:S0;5:6:S2;6:2:S1;6:3:S1;6:6:S0,#6aaac##69#6a96c3c#3aa95696aac693a9#693c6c6a9#69539##69#3aaaa9##,faceSlither,Hard,40\n',
  )[0];
  const P3 = compile(slRaw);
  const r3 = rate(P3);
  const fsIdx = r3.steps.findIndex((s) => s.rule === 'faceSlither');
  assert.ok(fsIdx >= 0, 'expected faceSlither step on SLITHER-7X7-HARD-001');
  const fsStep = r3.steps[fsIdx];
  const exp3 = explainStep(P3, fsStep);
  assert.ok(exp3.text.includes('highlighted 3'), `expected prerequisite 3 in text: ${exp3.text}`);
  assert.ok(exp3.text.includes('highlighted 2'), `expected 2 square in text: ${exp3.text}`);
  assert.ok(exp3.text.includes('①') && exp3.text.includes('②') && exp3.text.includes('shade ③ Inside'), `expected left-to-right badges in text: ${exp3.text}`);
  assert.deepEqual(exp3.annotations.map((a) => a.n), [1, 2, 3]);
  assert.ok(!/[A-Z]\d+–[A-Z]\d+/.test(exp3.text), `faceSlither prose should avoid face coordinates: ${exp3.text}`);
  assert.deepEqual(exp3.targets.faceIn, [21]);
  assert.equal(exp3.targets.segOn.length, 0);
  assert.ok(!exp3.text.includes('even/odd parity'), `unexpected jargon in text: ${exp3.text}`);
  assert.ok(exp3.faces.clue.includes(28) && exp3.faces.clue.includes(36), `expected both clue faces highlighted: ${exp3.faces.clue}`);
  // Following step should be faceBorder using the newly shaded face A4–B5 to draw A4–A5
  const nextNonBk = r3.steps.slice(fsIdx + 1).find((s) => !s.info?.bookkeeping);
  assert.equal(nextNonBk.rule, 'faceBorder');

  // clueShade + faceSlither: unshaded anchored premise face (white circle -> E4-F5) is shaded in 1 hop
  // by clueShade first, then faceSlither explains the 2 square with "must have 2 of each shade"
  const P2w = compile({
    name: 'sl2w', rows: 8, cols: 8,
    clues: [{ r: 4, c: 5, t: 'W' }],
    slither: [{ r: 2, c: 4, n: 2 }],
  });
  const st2w = initialState(P2w);
  st2w.face = new Uint8Array(49);
  st2w.face[2 * 7 + 3] = 2; // D3-E4 = Outside
  st2w.face[4 * 7 + 5] = 2; // F5-G6 = Outside
  st2w.e[P2w.ed[(2 * 8 + 5) * 4 + 1]] = E_ON; // F3-G3 drawn
  const f1 = findClueShade(P2w, st2w)[0];
  assert.deepEqual(f1.sets, [['f', 3 * 7 + 4, 1]], 'clueShade should shade E4-F5 Inside first');
  const e1 = explainStep(P2w, { rule: 'clueShade', sets: f1.sets, info: f1.info });
  assert.ok(e1.text.includes('the white circle') && e1.text.includes('shade ② Inside'), `step 1 text: ${e1.text}`);
  assert.deepEqual(e1.annotations.map((a) => a.n), [1, 2]);
  assert.ok(!e1.nudge.includes('numbered squares'), `nudge should not mention numbered squares when only circle is highlighted: ${e1.nudge}`);
  applySets(st2w, f1.sets);
  const f2 = findFaceSlither(P2w, st2w)[0];
  assert.equal(f2.sets[0][0], 'e');
  const e2 = explainStep(P2w, { rule: 'faceSlither', sets: f2.sets, info: f2.info });
  assert.ok(e2.text.includes('must have 2 neighbors of each shade'), `step 2 text: ${e2.text}`);
  assert.ok(e2.text.includes('① is Inside') && e2.text.includes('② is Outside'), `step 2 text: ${e2.text}`);
  assert.ok(!/[A-Z]\d+–[A-Z]\d+/.test(e2.text), `step 2 prose should avoid face coordinates: ${e2.text}`);
  assert.ok(!e2.text.includes('(even)'), `step 2 should not contain cryptic (even): ${e2.text}`);
  // Anchored premise faces (D3-E4, E4-F5) must not leak into unanchored Side A/Side B highlights
  assert.equal(e2.faces.anchored, false);
  assert.ok(!e2.faces.in.includes(3 * 7 + 4) && !e2.faces.out.includes(2 * 7 + 3), `mixed highlight leak: ${JSON.stringify(e2.faces)}`);

  // Chained slitherMod2 -> slitherPair(1, fromXor=1): even when one of the 1's other neighbors is already
  // anchored Inside, emit the direct 2-edge X-out on the 1 rather than a face-shading step on the 1.
  const P21 = compile({
    name: 'sl2_to_1_opp', rows: 6, cols: 6, clues: [],
    slither: [{ r: 1, c: 4, n: 2 }, { r: 2, c: 3, n: 1 }],
  });
  const st21 = initialState(P21);
  st21.face = new Uint8Array(25);
  st21.face[0 * 5 + 4] = 1; // top neighbor of 2 is Inside (border on right is Outside)
  st21.e[P21.faceEdges[(0 * 5 + 4) * 4 + 0]] = E_ON;
  st21.e[P21.faceEdges[(0 * 5 + 4) * 4 + 1]] = E_ON;
  st21.face[2 * 5 + 2] = 1; // left neighbor of 1 is already Inside
  const f21 = findFaceSlither(P21, st21)[0];
  assert.equal(f21.sets.length, 2, `should merge both other edges of the 1: ${JSON.stringify(f21.sets)}`);
  assert.ok(f21.sets.every(([t, , v]) => t === 'e' && v === E_OFF), `should cross out both edges: ${JSON.stringify(f21.sets)}`);
  const e21 = explainStep(P21, { rule: 'faceSlither', sets: f21.sets, info: f21.info });
  assert.ok(e21.text.includes('must have 2 neighbors of each shade'), `chained 2->1 text: ${e21.text}`);
  assert.ok(e21.text.includes('cross out its other two edges'), `chained 2->1 text: ${e21.text}`);

  // clueShade + blackDiag (non-Slitherlink): Mid-loop vertex diagonal shades D4-E5 Inside first,
  // then blackDiag uses the (3-to-1 corner) rule cleanly.
  const Pbm = compile({
    name: 'black_mid_prem', rows: 7, cols: 7,
    clues: [{ r: 3, c: 3, t: 'B' }],
    midloop: [{ r: 4, c: 4, dir: 'C' }],
  });
  const stBm = initialState(Pbm);
  stBm.face = new Uint8Array(36);
  stBm.face[2 * 6 + 2] = 2; // C3-D4 (NW of black D4) = Outside
  stBm.face[4 * 6 + 4] = 2; // E5-F6 (SE of mid-loop E5) = Outside -> D4-E5 (face 3,3 = 21) anchored Inside!
  const offBetween = (r1, c1, r2, c2) => {
    if (r1 === r2) {
      const c = Math.max(c1, c2);
      stBm.e[Pbm.ed[(r1 * 7 + c) * 4 + 2]] = E_OFF;
    } else {
      const r = Math.max(r1, r2);
      stBm.e[Pbm.ed[(r * 7 + c1) * 4 + 1]] = E_OFF;
    }
  };
  // Path from NE (2,3) -> (2,4) -> (1,4) -> (0,4) -> (0,3) -> (0,2) -> (0,1) -> (0,0) -> (1,0) -> (2,0) -> (3,0) -> (3,1)
  offBetween(2, 3, 2, 4);
  offBetween(2, 4, 1, 4);
  offBetween(1, 4, 0, 4);
  offBetween(0, 4, 0, 3);
  offBetween(0, 3, 0, 2);
  offBetween(0, 2, 0, 1);
  offBetween(0, 1, 0, 0);
  offBetween(0, 0, 1, 0);
  offBetween(1, 0, 2, 0);
  offBetween(2, 0, 3, 0);
  offBetween(3, 0, 3, 1);
  const bm1 = findClueShade(Pbm, stBm)[0];
  assert.deepEqual(bm1.sets, [['f', 3 * 6 + 3, 1]], 'clueShade must shade D4-E5 Inside via Mid-loop dot E5 first');
  const eb1 = explainStep(Pbm, { rule: 'clueShade', sets: bm1.sets, info: bm1.info });
  assert.ok(eb1.text.includes('Mid-loop dot E5') && eb1.text.includes('shade ① Inside'), `bm1 text: ${eb1.text}`);
  applySets(stBm, bm1.sets);
  const bm2 = findFaceClue(Pbm, stBm)[0];
  assert.equal(bm2.sets[0][0], 'e');
  const eb2 = explainStep(Pbm, { rule: 'faceClue', sets: bm2.sets, info: bm2.info });
  assert.ok(eb2.text.includes('3-to-1 corner') && eb2.text.includes('the black circle'), `bm2 text: ${eb2.text}`);

  // Direct slitherPair(1, fromXor=1): border 1 touching Inside + outside border merges BOTH other edges into one step
  // with direct framing (no Side A) and clean anchored highlights containing only the Inside neighbor.
  const P1opp = compile({
    name: 'sl1opp', rows: 5, cols: 5, clues: [],
    slither: [{ r: 1, c: 3, n: 1 }],
  });
  const st1opp = initialState(P1opp);
  st1opp.face = new Uint8Array(16);
  st1opp.face[1 * 4 + 2] = 1; // left neighbor of the border 1 is Inside; right neighbor is EXT (Outside)
  const fs1 = findFaceSlither(P1opp, st1opp);
  assert.equal(fs1.length, 1, 'should merge both forced X edges of the 1 square into one firing');
  assert.equal(fs1[0].sets.length, 2);
  assert.ok(fs1[0].sets.every((s) => s[0] === 'e' && s[2] === E_OFF));
  const ex1 = explainStep(P1opp, { rule: 'faceSlither', sets: fs1[0].sets, info: fs1[0].info });
  assert.ok(ex1.text.includes('①') && /outside/i.test(ex1.text) && /cross out/i.test(ex1.text), `sl1opp text: ${ex1.text}`);
  assert.ok(!ex1.text.includes('Side A'), `sl1opp should not mention Side A: ${ex1.text}`);
  assert.deepEqual(ex1.faces, { in: [1 * 4 + 2], out: [], clue: [1 * 4 + 3], focus: [], anchored: true });
  // When one of the two other edges is already crossed out, copy drops to singular
  st1opp.e[fs1[0].sets[0][1]] = E_OFF;
  const fs1Single = findFaceSlither(P1opp, st1opp);
  assert.equal(fs1Single[0].sets.length, 1);
  const ex1Single = explainStep(P1opp, { rule: 'faceSlither', sets: fs1Single[0].sets, info: fs1Single[0].info });
  assert.ok(/cross out/i.test(ex1Single.text) && !ex1Single.text.includes('other two edges'), `sl1opp single text: ${ex1Single.text}`);

  // Direct slitherPair(3, fromXor=1): interior 3 with Inside + Outside neighbors merges BOTH other ON edges
  const P3opp = compile({
    name: 'sl3opp', rows: 6, cols: 6, clues: [],
    slither: [{ r: 2, c: 2, n: 3 }],
  });
  const st3opp = initialState(P3opp);
  st3opp.face = new Uint8Array(25);
  st3opp.face[2 * 5 + 1] = 1; // left neighbor = Inside
  st3opp.face[2 * 5 + 3] = 2; // right neighbor = Outside
  const fs3 = findFaceSlither(P3opp, st3opp);
  assert.equal(fs3.length, 1, 'should merge both forced ON edges of the 3 square into one firing');
  assert.equal(fs3[0].sets.length, 2);
  assert.ok(fs3[0].sets.every((s) => s[0] === 'e' && s[2] === E_ON));
  const ex3 = explainStep(P3opp, { rule: 'faceSlither', sets: fs3[0].sets, info: fs3[0].info });
  assert.ok(ex3.text.includes('①') && ex3.text.includes('②') && /draw/i.test(ex3.text), `sl3opp text: ${ex3.text}`);
  assert.ok(!ex3.text.includes('Side A'), `sl3opp should not mention Side A: ${ex3.text}`);
  assert.deepEqual(ex3.faces, { in: [2 * 5 + 1], out: [2 * 5 + 3], clue: [2 * 5 + 2], focus: [], anchored: true });

  // slitherCount(1) singular grammar ("1 opposite-side neighbor", not "1 opposite-side neighbors")
  const P1cnt = compile({
    name: 'sl1cnt', rows: 5, cols: 5, clues: [],
    slither: [{ r: 1, c: 1, n: 1 }],
  });
  const st1cnt = initialState(P1cnt);
  st1cnt.face = new Uint8Array(16);
  st1cnt.face[1 * 4 + 1] = 1; // 1 square itself is Inside
  st1cnt.face[1 * 4 + 0] = 2; // left neighbor is Outside (already 1 opposite-side neighbor)
  const fc1 = findClueShade(P1cnt, st1cnt)[0];
  const ex1cnt = explainStep(P1cnt, { rule: 'clueShade', sets: fc1.sets, info: fc1.info });
  assert.ok(ex1cnt.text.includes('1 opposite-side neighbor,'), `sl1cnt grammar: ${ex1cnt.text}`);
  assert.ok(!ex1cnt.text.includes('1 opposite-side neighbors'), `sl1cnt plural bug: ${ex1cnt.text}`);

  // SLITHER-7X7-HARD-007 (pinned fixture): chained premise hops must count toward `hops` so direct 1-hop slitherMod2
  // shades B5-C6 (face 29) Inside first before the 2 shades A4-B5/C4-D5.
  const sl7 = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'SLITHER-7X7-HARD-007,8,8,0:1:S1;0:4:S1;0:6:S3;1:0:S0;1:1:S2;1:3:S3;2:5:S3;2:6:S3;3:1:S2;4:0:S3;4:3:S0;4:6:S2;5:0:S3;5:6:S1;6:2:S3;6:5:S2;6:6:S0,##6aaaac##56c6a9#695556c#5695395695#3c693c5#695#693c569#3aa939##,faceSlither,Hard,94\n',
  )[0];
  const Psl7 = compile(sl7);
  const rsl7 = rate(Psl7);
  const fs7 = rsl7.steps.find((s) => s.rule === 'faceSlither');
  assert.ok(fs7, 'expected faceSlither step on SLITHER-7X7-HARD-007');
  assert.deepEqual(fs7.sets, [['f', 29, 1]], 'faceSlither should shade B5-C6 Inside first instead of jumping ahead');
  const ex7 = explainStep(Psl7, fs7);
  assert.ok(/outside/i.test(ex7.text) && /Inside/i.test(ex7.text), `sl7 text: ${ex7.text}`);

  // slitherReducedLineIn (Medium): explains both drawing the far side and why the entering line must turn in
  const P2li = compile({ name: 's2li_exp', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 2 }] });
  const st2li = initialState(P2li);
  st2li.e[P2li.faceEdges[(1 * 4 + 1) * 4 + 1]] = E_OFF;
  st2li.e[P2li.ed[(1 * 5 + 1) * 4 + 0]] = E_ON;
  const stp2li = nextSteps(P2li, st2li);
  assert.equal(stp2li.rule, 'slitherReducedLineIn');
  assert.equal(stp2li.tier, 'Medium');
  const ex2li = explainStep(P2li, { rule: stp2li.rule, sets: stp2li.firings[0].sets, info: stp2li.firings[0].info });
  assert.ok(/far side/i.test(ex2li.text) && ex2li.text.includes('B2'), `s2li text: ${ex2li.text}`);
});

test('advanceHint implements two-press progression, multi-firing cycling, dismiss recovery, and immediate wrong/stuck', () => {
  let calls = 0;
  const twoFirings = () => {
    calls++;
    return { kind: 'step', rule: 'blackWall', tier: 'Beginner', weight: 2, hints: [{ text: 'A' }, { text: 'B' }] };
  };

  // Press 1 -> stage 1 on firing 0
  let h = advanceHint(null, twoFirings);
  assert.equal(calls, 1);
  assert.equal(h.stage, 1);
  assert.equal(h.index, 0);
  assert.equal(h.visible, true);

  // Dismiss toast -> re-pressing restores stage 1 without advancing or recomputing
  h = advanceHint({ ...h, visible: false }, twoFirings);
  assert.equal(calls, 1);
  assert.equal(h.stage, 1);
  assert.equal(h.index, 0);
  assert.equal(h.visible, true);

  // Press 2 while visible -> stage 2 (full deduction) on firing 0
  h = advanceHint(h, twoFirings);
  assert.equal(h.stage, 2);
  assert.equal(h.index, 0);

  // Press 3 -> firing 1 resets to stage 1 (nudge first on new spot)
  h = advanceHint(h, twoFirings);
  assert.equal(h.stage, 1);
  assert.equal(h.index, 1);

  // Press 4 -> stage 2 on firing 1; Press 5 -> wraps to firing 0 stage 1
  h = advanceHint(h, twoFirings);
  assert.equal(h.stage, 2);
  assert.equal(h.index, 1);
  h = advanceHint(h, twoFirings);
  assert.equal(h.stage, 1);
  assert.equal(h.index, 0);

  // Single firing stays idempotent at stage 2
  const oneFiring = () => ({ kind: 'step', rule: 'deadEnd', tier: 'Beginner', weight: 4, hints: [{ text: 'Only' }] });
  let s = advanceHint(null, oneFiring);
  assert.equal(s.stage, 1);
  s = advanceHint(s, oneFiring);
  assert.equal(s.stage, 2);
  s = advanceHint(s, oneFiring);
  assert.equal(s.stage, 2);
  assert.equal(s.index, 0);

  // Full option jumps directly to stage 2 and stays at stage 2 while cycling
  const direct = advanceHint(null, twoFirings, { full: true });
  assert.equal(direct.stage, 2);
  const directNext = advanceHint(direct, twoFirings, { full: true });
  assert.equal(directNext.index, 1);
  assert.equal(directNext.stage, 2);

  // Dismissing at stage 2 restores stage 2 on the same firing (does not skip to next firing)
  const restored2 = advanceHint({ ...direct, visible: false }, twoFirings);
  assert.equal(restored2.stage, 2);
  assert.equal(restored2.index, 0);
  assert.equal(restored2.visible, true);

  // { full: true } on a dismissed stage 1 hint jumps to stage 2
  const jumped = advanceHint({ ...h, stage: 1, visible: false }, twoFirings, { full: true });
  assert.equal(jumped.stage, 2);
  assert.equal(jumped.visible, true);

  // Wrong / stuck always show immediately at stage 2 and restore cleanly after dismiss
  const wrong = advanceHint(null, () => ({ kind: 'wrong', wrongEdges: [3], total: 1 }));
  assert.equal(wrong.stage, 2);
  assert.equal(wrong.visible, true);
  assert.equal(advanceHint({ ...wrong, visible: false }, twoFirings).visible, true);
  const stuck = advanceHint(null, () => ({ kind: 'stuck', undecided: [0, 1] }));
  assert.equal(stuck.stage, 2);
  assert.equal(stuck.visible, true);
});

test('describeChainStep handles samePathExits & closingCell, and non-armory / unanchored rules explain cleanly', () => {
  const P = compile({ name: 'tr', rows: 5, cols: 5, clues: [] });
  const e0 = P.ed[(1 * 5 + 1) * 4 + 1];
  const e1 = P.ed[(2 * 5 + 2) * 4 + 2];

  // tryEdge trace containing both samePathExits and closingCell must not throw or emit "1–1"
  const te = explainStep(P, {
    rule: 'tryEdge', tier: 'Expert', weight: 90,
    sets: [['e', e0, E_OFF]],
    info: {
      edge: e0, hyp: E_ON, steps: 2,
      trace: [
        { rule: 'closingCell', info: { cell: 1 * 5 + 2, a: 0 * 5 + 2, b: 1 * 5 + 3 }, sets: [] },
        { rule: 'samePathExits', info: { cell: 2 * 5 + 2, a: 2 * 5 + 1, b: 1 * 5 + 2, edge: e1 }, sets: [['e', e1, E_ON]] },
      ],
    },
  });
  assert.ok(te.text.includes('C2') && te.text.includes('C3–C4'), `unexpected tryEdge trace text: ${te.text}`);
  assert.equal(te.text.includes('1–1'), false, `garbled edge name in trace: ${te.text}`);

  // Rules absent from armory.csv produce valid explanations, nudges, and nudgeRoles
  for (const step of [
    { rule: 'samePathExits', tier: 'Medium', weight: 12, sets: [['e', e1, E_ON]], info: { cell: 2 * 5 + 2, a: 2 * 5 + 1, b: 1 * 5 + 2, edge: e1 } },
  ]) {
    const exp = explainStep(P, step);
    assert.ok(exp.text.length > 20 && exp.nudge.length > 15);
    assert.ok(Object.values(exp.nudgeRoles).some((arr) => arr.length > 0), `empty nudgeRoles for ${step.rule}`);
  }

  // Unanchored faceClue with empty clues must not mention "highlighted circles"
  const fc = explainStep(P, {
    rule: 'faceClue', tier: 'Hard', weight: 32,
    sets: [['e', e0, E_OFF]],
    info: { edge: e0, val: E_OFF, fA: 0, fB: 1, parA: 1, parB: 1, anchored: false, clues: [], chains: [], hops: 1, facesIn: [0, 1], facesOut: [] },
  });
  assert.equal(fc.nudge.includes('highlighted circles'), false, `unexpected circle mention: ${fc.nudge}`);
});

test('computeHint catches wrong Auto-X caused by wrong manual shade and solution-less contradictions', () => {
  const P = compile({ name: 'b3', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }] });
  const sol = solve(P, { limit: 2 }).solutions[0];
  P.solution = encodeSolution(P, sol);

  // Wrong auto-X on a true solution edge (e.g. triggered by wrong manual Outside shade with Auto-X + Auto-Shade)
  const marks = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges), faces: new Uint8Array(4), autoF: new Uint8Array(4) };
  const trueEdge = P.ed[0 * 4 + 1]; // (0,0)-(0,1) is ON in solution
  marks.edges[trueEdge] = 2;
  marks.autoE[trueEdge] = 1;
  const chkAuto = checkMarksAgainstSolution(P, marks);
  assert.equal(chkAuto.total, 0);
  assert.equal(chkAuto.autoTotal, 1);
  const h = computeHint(P, marks);
  assert.equal(h.kind, 'wrong');
  assert.equal(h.fromShade, true);
  assert.deepEqual(h.wrongEdges, [trueEdge]);

  // Wrong manual face shading (even without Auto-X) is caught by both checkMarksAgainstSolution and computeHint
  const faceMarks = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges), faces: new Uint8Array(4), autoF: new Uint8Array(4) };
  faceMarks.faces[0] = 2; // top-left square is Inside (1) in this 3x3 solution, so 2 is wrong
  const chkFace = checkMarksAgainstSolution(P, faceMarks);
  assert.equal(chkFace.total, 1);
  assert.deepEqual(chkFace.wrongFaces, [0]);
  const hf = computeHint(P, faceMarks);
  assert.equal(hf.kind, 'wrong');
  assert.equal(hf.fromFaceOnly, true);
  assert.deepEqual(hf.wrongFaces, [0]);

  // Solution-less puzzle with contradictory marks reports kind: 'wrong', contradiction: true
  const PnoSol = compile({ name: 'nosol', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }] });
  const badMarks = { edges: new Uint8Array(PnoSol.numEdges) };
  badMarks.edges[PnoSol.ed[0 * 4 + 1]] = 2; // cross out right exit of corner black circle -> impossible
  const h2 = computeHint(PnoSol, badMarks);
  assert.equal(h2.kind, 'wrong');
  assert.equal(h2.contradiction, true);

  // Solution-less puzzle with topological odd-open-end pocket contradiction (propagate still returns true!)
  const Ptopo = compile({ name: 'topo_contra', rows: 6, cols: 6, clues: [{ r: 2, c: 4, t: 'W' }, { r: 4, c: 4, t: 'W' }] });
  const mTopo = { edges: new Uint8Array(Ptopo.numEdges) };
  mTopo.edges[Ptopo.ed[(1 * 6 + 1) * 4 + 2]] = 1; // (1,1)-(2,1) ON
  mTopo.edges[Ptopo.ed[(0 * 6 + 1) * 4 + 1]] = 2; // seal top-left 2x2 pocket with 1 open end at (1,1)
  mTopo.edges[Ptopo.ed[(1 * 6 + 1) * 4 + 1]] = 2;
  mTopo.edges[Ptopo.ed[(1 * 6 + 0) * 4 + 2]] = 2;
  const hTopo = computeHint(Ptopo, mTopo);
  assert.equal(hTopo.kind, 'wrong');
  assert.equal(hTopo.contradiction, true);

  // Corrupted P.solution of length N must not wrongly flag valid player marks
  const Pcorrupt = compile({ name: 'corrupt', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }], solution: 'z'.repeat(9) });
  const mValid = { edges: new Uint8Array(Pcorrupt.numEdges) };
  mValid.edges[Pcorrupt.ed[0 * 4 + 1]] = 1;
  assert.equal(checkMarksAgainstSolution(Pcorrupt, mValid).total, 0);
  assert.equal(computeHint(Pcorrupt, mValid).kind, 'step');
});

test('every armory rule produces a non-spoiling nudge and at least one nudgeRoles highlight (with imagine chain replay)', () => {
  const armory = parseCsv(fs.readFileSync(path.join(root, 'data', 'armory.csv'), 'utf8'));
  const seenRules = new Set();
  let sawImagineChain = false;
  for (const raw of armory) {
    const P = compile({ ...raw });
    const r = rate(P);
    const marks = emptyMarks(P);
    // Also verify real computeHint on armory initial/live steps and imagine chain replay
    for (const s of r.steps) {
      if (s.weight <= 1) continue; // skip free bookkeeping rules
      const exp = explainStep(P, s);
      seenRules.add(s.rule);
      assert.ok(exp.nudge && exp.nudge.length > 15, `missing nudge for ${s.rule}`);
      assert.notEqual(exp.nudge, exp.text, `nudge should not duplicate full text for ${s.rule}`);
      const cellCount = Object.values(exp.nudgeRoles).reduce((acc, arr) => acc + arr.length, 0);
      const faceCount = exp.faces ? ((exp.faces.nudgeFocus?.length || exp.faces.focus?.length || 0) + (exp.faces.clue?.length || 0)) : 0;
      assert.ok(cellCount + faceCount > 0, `nudge must highlight at least one cell or face for ${s.rule}`);
      assert.equal(exp.nudgeRoles.problem.length, 0, `nudgeRoles.problem should be empty for ${s.rule}`);
      assert.equal(exp.nudgeRoles.exit.length, 0, `nudgeRoles.exit should be empty for ${s.rule}`);
      assert.ok(
        !/\b(So draw|So cross out|must go two cells|must use|is crossed out|if it is drawn|if none of it is drawn|imagine drawing|last passage|only remaining passage|Test distance|must turn at distance|if the loop uses)\b/.test(exp.nudge),
        `nudge leaked answer for ${s.rule}: ${exp.nudge}`,
      );
      // Wording hygiene & length caps (item 15)
      assert.equal(exp.text.includes('degree 2'), false, `jargon "degree 2" leaked for ${s.rule}: ${exp.text}`);
      assert.equal(/All \d+ remaining valid.*agree/.test(exp.text), false, `tautology hint for ${s.rule}: ${exp.text}`);
      assert.equal(/\(\d+ more forced steps?\); then/.test(exp.text), false, `mid-list omitted-step count for ${s.rule}: ${exp.text}`);
      const maxLen = s.rule.startsWith('imagine') || s.rule === 'tryEdge' ? 320 : 380;
      assert.ok(exp.text.length <= maxLen, `hint too long (${exp.text.length} > ${maxLen}) for ${s.rule}: ${exp.text}`);
    }
    if (raw.rules.startsWith('imagine')) {
      for (let step = 0; step < 200 && !isSolved(P, marks.edges); step++) {
        const h = computeHint(P, marks);
        if (h.kind !== 'step') break;
        if (h.rule.startsWith('imagine') && h.hints[0].chain.length > 0) { sawImagineChain = true; break; }
        applyHintToMarks(marks, h.hints[0]);
      }
    }
  }
  assert.ok(seenRules.size >= 25, `expected >= 25 rules covered across armory, saw ${seenRules.size}`);
  assert.equal(sawImagineChain, true, 'expected at least one armory imagine step to populate dashed chain edges');
});

test('gray circle hints: end-to-end solving, wrong manual gray label detection, and nudges', () => {
  // 1. Wrong manual gray label is detected before logical hints
  const P1 = compile({
    name: 'g_wrong', rows: 4, cols: 4,
    clues: [{ r: 0, c: 0, t: 'G' }, { r: 3, c: 3, t: 'B' }, { r: 0, c: 2, t: 'W' }, { r: 2, c: 0, t: 'W' }],
  });
  const sol1 = solve(P1, { limit: 2 }).solutions[0];
  P1.solution = encodeSolution(P1, sol1);
  // Corner (0,0) must be Black (2) in solution; label it White (1) manually
  const m1 = { edges: new Uint8Array(P1.numEdges), grays: new Uint8Array(P1.grays.length), autoG: new Uint8Array(P1.grays.length) };
  m1.grays[0] = 1;
  const chk = checkMarksAgainstSolution(P1, m1);
  assert.equal(chk.total, 1);
  assert.deepEqual(chk.wrongClues, [0]);
  const hWrong = computeHint(P1, m1);
  assert.equal(hWrong.kind, 'wrong');
  assert.deepEqual(hWrong.wrongClues, [0]);

  // If marked autoG=1 without wrong edges, checkMarksAgainstSolution skips autoG (manual labels only),
  // while computeHint still flags the stale wrong autoG so the player is not misled.
  m1.autoG[0] = 1;
  assert.equal(checkMarksAgainstSolution(P1, m1).wrongClues.length, 0);
  const hAutoWrong = computeHint(P1, m1);
  assert.equal(hAutoWrong.kind, 'wrong');
  assert.deepEqual(hAutoWrong.wrongClues, [0]);

  // 2. Explanations and non-spoiling nudges for gray rules and gray imagine hypothesis
  const Pg = compile({
    name: 'g_exp', rows: 5, cols: 5,
    clues: [{ r: 0, c: 0, t: 'G' }, { r: 2, c: 2, t: 'G' }],
  });
  for (const step of [
    { rule: 'grayMustBeBlack', tier: 'Beginner', weight: 2, sets: [['g', 0, 2]], info: { cell: 0, reason: 'corner' } },
    { rule: 'grayMustBeWhite', tier: 'Beginner', weight: 3, sets: [['g', 12, 1]], info: { cell: 12, axis: 'v' } },
    { rule: 'grayWhiteNoTurn', tier: 'Medium', weight: 12, sets: [['g', 12, 2]], info: { cell: 12 } },
    {
      rule: 'imagineLocal', tier: 'Medium', weight: 20, sets: [['g', 12, 2]],
      info: { grayCell: 12, hyp: 1, deduce: 2, steps: [], contra: { kind: 'grayBroken', cell: 12 } },
    },
  ]) {
    const exp = explainStep(Pg, step);
    assert.ok(exp.text.length > 20, `short text for ${step.rule}: ${exp.text}`);
    assert.ok(exp.nudge && exp.nudge.length > 15, `short nudge for ${step.rule}: ${exp.nudge}`);
    assert.ok(Object.values(exp.nudgeRoles).some((arr) => arr.length > 0), `empty nudgeRoles for ${step.rule}`);
    assert.ok(!exp.nudge.includes('So label'), `nudge leaked answer for ${step.rule}: ${exp.nudge}`);
  }

  // 3. Follow hints end-to-end on random unique mixed-gray boards
  const rng = mulberry32(4242);
  let solvedGray = 0;
  for (let attempt = 0; attempt < 400 && solvedGray < 15; attempt++) {
    const rows = 4 + (attempt % 2);
    const cols = 4 + ((attempt >> 1) % 2);
    const empty = compile({ name: 'e', rows, cols, clues: [] });
    const solRes = solve(empty, { limit: 1, maxNodes: 2000, rng });
    if (solRes.count === 0) continue;
    const loopSt = solRes.solutions[0];
    const clues = [];
    for (let i = 0; i < empty.N; i++) {
      const dirs = [];
      for (let d = 0; d < 4; d++) {
        const x = empty.ed[i * 4 + d];
        if (x >= 0 && loopSt.e[x] === E_ON) dirs.push(d);
      }
      if (dirs.length !== 2) continue;
      const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
      const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
      const s0 = ext0 >= 0 && loopSt.e[ext0] === E_ON;
      const s1 = ext1 >= 0 && loopSt.e[ext1] === E_ON;
      if (straight && !(s0 && s1)) clues.push({ r: (i / cols) | 0, c: i % cols, t: rng() < 0.55 ? 'G' : 'W' });
      else if (!straight && s0 && s1) clues.push({ r: (i / cols) | 0, c: i % cols, t: rng() < 0.55 ? 'G' : 'B' });
    }
    if (!clues.some((c) => c.t === 'G')) continue;
    const P = compile({ name: `gh_${attempt}`, rows, cols, clues });
    const exact = solve(P, { limit: 2, maxNodes: 20000 });
    if (exact.exceeded || exact.count !== 1) continue;
    const r = rate(P);
    if (!r.solved) continue;
    P.solution = encodeSolution(P, exact.solutions[0]);

    const marks = {
      edges: new Uint8Array(P.numEdges),
      grays: new Uint8Array(P.grays.length),
      autoG: new Uint8Array(P.grays.length),
      faces: new Uint8Array(Math.max(0, (P.rows - 1) * (P.cols - 1))),
      autoF: new Uint8Array(Math.max(0, (P.rows - 1) * (P.cols - 1))),
    };
    let steps = 0;
    while (!isSolved(P, marks.edges) && steps < 400) {
      const h = computeHint(P, marks);
      assert.equal(h.kind, 'step', `got ${h.kind} on ${P.name} at step ${steps}`);
      const t = h.hints[0].targets;
      let changed = applyHintToMarks(marks, h.hints[0]);
      for (const cell of t.grayWhite) {
        const k = P.grayAt[cell];
        if (k >= 0 && marks.grays[k] !== 1) { marks.grays[k] = 1; changed = true; }
      }
      for (const cell of t.grayBlack) {
        const k = P.grayAt[cell];
        if (k >= 0 && marks.grays[k] !== 2) { marks.grays[k] = 2; changed = true; }
      }
      assert.equal(changed, true, `hint made no change for ${h.rule} on ${P.name}`);
      steps++;
    }
    assert.equal(isSolved(P, marks.edges), true, `did not solve ${P.name}`);
    assert.equal(checkMarksAgainstSolution(P, marks).total, 0);
    solvedGray++;
  }
  assert.ok(solvedGray >= 12, `expected >= 12 solved gray hint runs, got ${solvedGray}`);
});

test('fullBoard & given edges/walls hints: end-to-end solving, checkerPocket explanations, and given-edge safety', () => {
  // 1. checkerPocket rect and hyp explanations + non-spoiling nudges
  const Pc = compile({
    name: 'fb_exp', rows: 4, cols: 6, fullBoard: true, clues: [],
    givens: [{ r: 0, c: 2, dir: 'H', v: 0 }],
  });
  const e0 = Pc.ed[(0 * 6 + 0) * 4 + 2], e1 = Pc.ed[(0 * 6 + 1) * 4 + 2], e2 = Pc.ed[(0 * 6 + 2) * 4 + 2];
  const expRect = explainStep(Pc, {
    rule: 'checkerPocket', tier: 'Medium', weight: 18,
    sets: [['e', e0, E_ON], ['e', e2, E_ON], ['e', e1, E_OFF]],
    info: { mode: 'rect', area: [0, 1, 2], needLight: 4, needDark: 2, diff: 2 },
  });
  assert.ok(expRect.text.includes('Checkerboard parity'));
  assert.ok(expRect.text.includes('2 more segments must leave from light dots than dark'));
  assert.equal(expRect.checker, true);
  assert.ok(expRect.nudge.includes('checkerboard parity'));
  assert.ok(!expRect.nudge.includes('cross out'));
  assert.ok(expRect.nudgeRoles.area.length === 3);

  const expBal = explainStep(Pc, {
    rule: 'checkerParity', tier: 'Hard', weight: 36,
    sets: [['e', e1, E_OFF]],
    info: { mode: 'rect', area: [0, 1, 2], needLight: 2, needDark: 2, diff: 0 },
  });
  assert.ok(expBal.text.includes('both need 2 more ends'));

  const expHyp = explainStep(Pc, {
    rule: 'checkerParity', tier: 'Hard', weight: 36,
    sets: [['e', e1, E_OFF]],
    info: { mode: 'hyp', edge: e1, hyp: E_ON, area: [0, 1, 2], needLight: 4, needDark: 2 },
  });
  assert.ok(expHyp.text.includes('Checkerboard parity'));
  assert.ok(expHyp.text.includes('mismatched dot counts'));
  assert.ok(expHyp.nudge.includes('checkerboard parity'));
  assert.ok(expHyp.nudgeRoles.focus.length === 2);

  // 2. Follow computeHint() from initial givens to solve unique full-board no-circle puzzles
  const rng = mulberry32(5511);
  let solvedFB = 0;
  for (let attempt = 0; attempt < 250 && solvedFB < 10; attempt++) {
    const empty = compile({ name: 'ef', rows: 4, cols: 6, clues: [], fullBoard: true });
    const solRes = solve(empty, { limit: 1, maxNodes: 3000, rng });
    if (solRes.count === 0) continue;
    const truth = solRes.solutions[0];
    const givens = [];
    for (let x = 0; x < empty.numEdges; x++) {
      if (empty.edgeA[x] < 0) continue;
      if (rng() < 0.32) {
        const i = x >> 1;
        givens.push({ r: (i / 6) | 0, c: i % 6, dir: (x & 1) ? 'V' : 'H', v: truth.e[x] === E_ON ? 1 : 0 });
      }
    }
    const P = compile({ name: `fbh_${attempt}`, rows: 4, cols: 6, clues: [], fullBoard: true, givens });
    const exact = solve(P, { limit: 2, maxNodes: 20000 });
    if (exact.exceeded || exact.count !== 1) continue;
    const r = rate(P);
    if (!r.solved) continue;
    P.solution = encodeSolution(P, exact.solutions[0]);

    const marks = emptyMarks(P);
    for (const gv of P.givens) marks.edges[gv.edge] = gv.v ? 1 : 2;
    let steps = 0;
    while (!isSolved(P, marks.edges) && steps < 300) {
      const h = computeHint(P, marks);
      assert.equal(h.kind, 'step', `got ${h.kind} on ${P.name} at step ${steps}`);
      assert.equal(applyHintToMarks(marks, h.hints[0]), true);
      steps++;
    }
    assert.equal(isSolved(P, marks.edges), true);
    assert.equal(checkMarksAgainstSolution(P, marks).total, 0);
    solvedFB++;
  }
  assert.ok(solvedFB >= 8, `expected >= 8 solved fullBoard hint runs, got ${solvedFB}`);
});

test('Slitherlink & hybrid hints: end-to-end solving, explanations, nudges, and wrong-mark detection', () => {
  const rng = mulberry32(7331);
  let solvedPure = 0, solvedHybrid = 0;
  for (let attempt = 0; attempt < 350 && (solvedPure < 6 || solvedHybrid < 6); attempt++) {
    const hybrid = attempt % 2 === 1;
    if (!hybrid && solvedPure >= 6) continue;
    if (hybrid && solvedHybrid >= 6) continue;
    const rows = 4, cols = 5;
    const empty = compile({ name: 'sle', rows, cols, clues: [] });
    const solRes = solve(empty, { limit: 1, maxNodes: 3000, rng });
    if (!solRes.count) continue;
    const truth = solRes.solutions[0];
    const slither = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const f4 = (r * (cols - 1) + c) * 4;
        let cnt = 0;
        for (let d = 0; d < 4; d++) if (truth.e[empty.faceEdges[f4 + d]] === E_ON) cnt++;
        if (cnt <= 3 && rng() < (hybrid ? 0.45 : 0.72)) slither.push({ r, c, n: cnt });
      }
    }
    if (!slither.length) continue;
    const clues = [];
    if (hybrid) {
      for (let i = 0; i < empty.N; i++) {
        const dirs = [];
        for (let d = 0; d < 4; d++) { const x = empty.ed[i * 4 + d]; if (x >= 0 && truth.e[x] === E_ON) dirs.push(d); }
        if (dirs.length !== 2) continue;
        const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
        const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
        const s0 = ext0 >= 0 && truth.e[ext0] === E_ON, s1 = ext1 >= 0 && truth.e[ext1] === E_ON;
        if (straight && !(s0 && s1) && rng() < 0.35) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'W' });
        else if (!straight && s0 && s1 && rng() < 0.35) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'B' });
      }
      if (!clues.length) continue;
    }
    const P = compile({ name: `slh_${attempt}`, rows, cols, clues, slither });
    const exact = solve(P, { limit: 2, maxNodes: 20000 });
    if (exact.exceeded || exact.count !== 1) continue;
    const r = rate(P);
    if (!r.solved) continue;
    P.solution = encodeSolution(P, exact.solutions[0]);

    const marks = emptyMarks(P);
    let steps = 0;
    while (!isSolved(P, marks.edges) && steps < 300) {
      const h = computeHint(P, marks);
      assert.equal(h.kind, 'step', `got ${h.kind} on ${P.name} at step ${steps}`);
      const h0 = h.hints[0];
      assert.ok(h0.text && h0.text.length > 15, `missing text for ${h.rule}`);
      assert.ok(h0.nudge && h0.nudge.length > 12, `missing nudge for ${h.rule}`);
      const hasHighlight = Object.values(h0.nudgeRoles).some((a) => a.length > 0)
        || (h0.faces && (h0.faces.focus?.length > 0 || h0.faces.clue?.length > 0));
      assert.equal(hasHighlight, true, `missing nudge highlight for ${h.rule}`);
      assert.equal(applyHintToMarks(marks, h0), true);
      steps++;
    }
    assert.equal(isSolved(P, marks.edges), true);
    if (hybrid) solvedHybrid++; else solvedPure++;
  }
  assert.ok(solvedPure >= 5, `expected >= 5 solved pure Slitherlink hint runs, got ${solvedPure}`);
  assert.ok(solvedHybrid >= 5, `expected >= 5 solved Slitherlink+Masyu hint runs, got ${solvedHybrid}`);

  // Direct wrong-mark detection, slitherBroken over-count text, and singular pluralization check
  const Pwrong = compile({
    name: 'sl_wrong', rows: 4, cols: 4, clues: [],
    slither: [{ r: 0, c: 0, n: 0 }, { r: 1, c: 1, n: 3 }, { r: 2, c: 2, n: 1 }],
  });
  const mBad = { edges: new Uint8Array(Pwrong.numEdges) };
  mBad.edges[Pwrong.faceEdges[0 * 4 + 0]] = 1; // violates 0 square!
  const hw = computeHint(Pwrong, mBad);
  assert.equal(hw.kind, 'wrong');
  assert.equal(hw.contradiction, true);

  const expOver = explainStep(Pwrong, {
    rule: 'imagineLocal', tier: 'Medium', weight: 22,
    sets: [['e', Pwrong.faceEdges[0], E_OFF]],
    info: { edge: Pwrong.faceEdges[0], hyp: E_ON, deduce: E_OFF, steps: [], broke: { kind: 'slitherBroken', face: 0, n: 0, over: true } },
  });
  assert.ok(expOver.text.includes('too many segments'), `expected over-count text, got: ${expOver.text}`);
  assert.ok(expOver.faces && expOver.faces.problem && expOver.faces.problem.includes(0));
  assert.equal(expOver.faces.clue.length, 0, 'imagine* Slitherlink contradiction face must stay hidden in Stage-1 nudge (problem role only)');

  const expSing = explainStep(Pwrong, {
    rule: 'imagineLocal', tier: 'Medium', weight: 24,
    sets: [['e', Pwrong.faceEdges[0], E_OFF]],
    info: {
      edge: Pwrong.faceEdges[0], hyp: E_ON, deduce: E_OFF,
      steps: [{ rule: 'slitherCount', info: { face: 8, n: 1, mode: 'done' }, sets: [] }],
      broke: { kind: 'slitherBroken', face: 4, n: 1, over: false },
    },
  });
  assert.equal(expSing.text.includes('1 segments'), false, `pluralization bug: ${expSing.text}`);
});

test('hint text audit regressions: corralEdge Outside/opposite, blackWall top edge, myopia singular, and chain step helpers', () => {
  // 1. corralEdge on Outside border and Inside/Outside adjacent pair
  const Pco = compile({
    name: 'co_edge', rows: 4, cols: 4, clues: [],
    corral: [{ r: 0, c: 0, n: 2, side: 'O' }, { r: 0, c: 1, n: 2, side: 'I' }],
  });
  const eTop = Pco.faceEdges[0];
  const eMid = Pco.faceEdges[1];
  const expOutBorder = explainStep(Pco, {
    rule: 'corralEdge', tier: 'Beginner', weight: 3,
    sets: [['e', eTop, E_OFF]],
    info: { corralIdx: 0, corralIdx2: -1, face: 0, val: E_OFF },
  });
  assert.ok(expOutBorder.text.includes('outside'), `expected Outside wording: ${expOutBorder.text}`);
  assert.ok(!expOutBorder.text.includes('outside the board'), `unexpected fallback face: ${expOutBorder.text}`);
  assert.deepEqual(expOutBorder.faces.out, [0]);

  const expOpp = explainStep(Pco, {
    rule: 'corralEdge', tier: 'Beginner', weight: 3,
    sets: [['e', eMid, E_ON]],
    info: { corralIdx: 0, corralIdx2: 1, face: 0, face2: 1, val: E_ON },
  });
  assert.ok(expOpp.text.includes('opposite sides'), `expected opposite-sides wording: ${expOpp.text}`);
  assert.deepEqual(expOpp.faces.out, [0]);
  assert.deepEqual(expOpp.faces.in, [1]);

  // 2. blackWall uses top/bottom edge instead of up/down edge
  const Pbw = compile({ name: 'bw', rows: 4, cols: 4, clues: [{ r: 0, c: 1, t: 'B' }] });
  const expBw = explainStep(Pbw, {
    rule: 'blackWall', tier: 'Beginner', weight: 2,
    sets: [['e', Pbw.ed[1 * 4 + 2], E_ON]],
    info: { cell: 1, blockedDir: 0, dir: 2, nearEdge: true },
  });
  assert.ok(expBw.text.includes('top edge'), `expected top edge: ${expBw.text}`);

  // 3. grayCommonEdge and corralThroughSlither3 inside tryEdge trace never throw
  const Pmix = compile({
    name: 'mix', rows: 5, cols: 5,
    clues: [{ r: 1, c: 1, t: 'G' }],
    corral: [{ r: 0, c: 0, n: 3, side: 'I' }],
    slither: [{ r: 0, c: 2, n: 3 }],
  });
  const expTrace = explainStep(Pmix, {
    rule: 'tryEdge', tier: 'Expert', weight: 120,
    sets: [['e', Pmix.faceEdges[0], E_OFF]],
    info: {
      edge: Pmix.faceEdges[0], hyp: E_ON, steps: 2,
      trace: [
        { rule: 'grayCommonEdge', info: { cell: 6 }, sets: [['e', Pmix.ed[6 * 4 + 1], E_ON]] },
        { rule: 'corralThroughSlither3', info: { face: 0 }, sets: [['e', Pmix.faceEdges[1], E_OFF]] },
      ],
    },
  });
  assert.ok(expTrace.text.includes('gray circle at B2'), `unexpected grayCommonEdge trace: ${expTrace.text}`);
  assert.ok(expTrace.text.includes('Corral 3 at A1–B2'), `unexpected corralThroughSlither3 trace: ${expTrace.text}`);
});

test('shadeConnectClue anchorInTrap/anchorOutTrap avoids inverted face tints and names blocking wall squares', () => {
  const hardRows = parseCsv(fs.readFileSync(path.join(root, 'data', 'masyu-8x8-hard.csv'), 'utf8'));
  let P = null, stp = null;
  for (const row of hardRows) {
    if (row.rules !== 'shadeConnectClue') continue;
    const candP = compile(row);
    const candR = rate(candP);
    const found = candR.steps.find((s) => s.rule === 'shadeConnectClue' && s.info.mode === 'anchorInTrap');
    if (found) { P = candP; stp = found; break; }
  }
  assert.ok(stp, 'expected an anchorInTrap shadeConnectClue step in data/masyu-8x8-hard.csv');
  const exp = explainStep(P, stp);
  assert.ok(!exp.text.includes('Advanced shading'), 'should explain in plain language without "Advanced shading"');
  assert.match(exp.text, /blocking at /);
  assert.equal(exp.faces.in.length, 0, 'should not paint inverted/duplicate tint under targets.faceIn/faceOut');
  assert.equal(exp.faces.out.length, 0, 'should not paint inverted/duplicate tint under targets.faceIn/faceOut');
  assert.equal(exp.faces.focus.length, 0, 'should not obscure target shading with yellow focus fill');
  assert.ok(exp.faces.problem.length > 0 && exp.faces.nudgeFocus.length > 0);

  // SLITHER-7X7-HARD-003 (pinned fixture): linked wall separating top-right Inside group {G1-H2, G3-H4} from main Inside
  // anchors via anchorInSplit (pointing directly at the stranded top-right Inside group, not far-away C5-D6)
  const sl3 = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'SLITHER-7X7-HARD-003,8,8,0:0:S3;0:6:S3;1:2:S3;1:5:S3;2:0:S3;2:1:S3;2:6:S3;3:2:S1;3:4:S0;4:1:S3;5:2:S3;5:5:S1;5:6:S2;6:0:S1;6:4:S3;6:5:S3,6aaaaaac3aac#6a96c69#3ac539###6956aac#5#53ac5#3c3aa956c5####3939,shadeConnectClue,Hard,58\n',
  )[0];
  const Psl3 = compile(sl3);
  const rsl3 = rate(Psl3, { without: ['slitherPair', 'twoEndsJoin', 'chokepoint', 'faceSlitherChain', 'shadeConnectLinked'] });
  const splitStep = rsl3.steps.find((s) => s.rule === 'shadeConnectClue' && s.info.mode === 'anchorInSplit');
  assert.ok(splitStep, 'expected anchorInSplit on SLITHER-7X7-HARD-003');
  assert.deepEqual(splitStep.info.trapped, [6, 20], 'should flag top-right Inside group {G1-H2, G3-H4}');
  assert.deepEqual(splitStep.info.wallOppFaces, [5, 19], 'should flag local blocking wall {F1-G2, F3-G4}');
  const expSplit = explainStep(Psl3, splitStep);
  assert.ok(expSplit.text.includes('Inside squares ① and ②') && expSplit.text.includes('linked wall at ③ and ④'), `split text: ${expSplit.text}`);
  assert.ok(expSplit.nudge.includes('Inside group'), `split nudge: ${expSplit.nudge}`);

  // inEdge smaller-pocket selection: even when the raster-first Inside square (startNode) lies inside the small
  // trapped pocket, collectTrappedSide must report the small local pocket as `trapped` rather than the open rest of the board
  const PinPkt = compile({ name: 'in_pocket', rows: 6, cols: 6, clues: [] });
  const stInPkt = initialState(PinPkt);
  stInPkt.face = new Uint8Array(25);
  stInPkt.face[1] = 1;  // (0,1) Inside — raster-first, boxed in on top/left/right so only bottom edge (1,1)-(1,2) escapes
  stInPkt.face[24] = 1; // (4,4) Inside — open rest of the board
  stInPkt.e[PinPkt.ed[(0 * 6 + 1) * 4 + 1]] = E_ON; // top of face 1
  stInPkt.e[PinPkt.ed[(0 * 6 + 1) * 4 + 2]] = E_ON; // left of face 1
  stInPkt.e[PinPkt.ed[(0 * 6 + 2) * 4 + 2]] = E_ON; // right of face 1
  const inHits = findShadeConnectClue(PinPkt, stInPkt).filter((h) => h.info.mode === 'inEdge');
  assert.ok(inHits.length > 0, 'expected inEdge firing on boxed-in Inside pocket');
  assert.equal(inHits[0].info.trappedFace, 1, 'must pick the 1-square trapped pocket (face 1), not open-side face 24');
});

test('renderActiveHint defaults imagine* hints to clean Move view and toggles to pure Contradiction view', () => {
  const P = compile({ name: 'im_ui', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }] });
  const e0 = P.ed[0], e1 = P.ed[1];
  const item = {
    text: 'Imagine a segment at A1–B1: breaks at B2. So cross out A1–B1.',
    nudge: 'Look at A1–B1.',
    roles: { clue: [5], focus: [0, 1], problem: [5], area: [], path: [], exit: [] },
    nudgeRoles: { clue: [5], focus: [0, 1], problem: [], area: [], path: [], exit: [] },
    targets: { segOn: [], segOff: [e0], faceIn: [], faceOut: [], grayWhite: [], grayBlack: [] },
    chain: [e0, e1],
    faces: null,
    hyp: { edge: e0, val: E_ON, grayCell: -1 },
  };
  const h = { kind: 'step', rule: 'imagineLocal', tier: 'Hard', weight: 62, index: 0, stage: 2, visible: true, hints: [item] };
  let lastBoard = null;
  let lastToggle = null;
  const board = { render: (_m, _a, bh) => { lastBoard = bh; } };
  const showToast = (_meta, _txt, _more, _roles, _fl, _cl, _ll, toggleButton) => { lastToggle = toggleButton; };

  // Default: Move only (targets shown, counterfactual chain/problem hidden)
  renderActiveHint({ P, marks: emptyMarks(P), hint: h, analyse: () => ({}), board, showToast });
  assert.deepEqual(lastBoard.targets.segOff, [e0]);
  assert.deepEqual(lastBoard.chain, []);
  assert.deepEqual(lastBoard.roles.problem, []);
  assert.equal(lastToggle.label, 'Show contradiction');

  // Toggle to Contradiction view (counterfactual chain + hypEdge shown, deduced targets hidden)
  lastToggle.onClick();
  assert.equal(h.showContradiction, true);
  assert.deepEqual(lastBoard.targets, {});
  assert.deepEqual(lastBoard.chain, [e0, e1]);
  assert.equal(lastBoard.hypEdge, e0);
  assert.equal(lastBoard.hypVal, E_ON);
  assert.deepEqual(lastBoard.roles.problem, [5]);
  assert.equal(lastToggle.label, 'Show move');

  // Toggle back to Move view
  lastToggle.onClick();
  assert.equal(h.showContradiction, false);
  assert.deepEqual(lastBoard.targets.segOff, [e0]);
  assert.deepEqual(lastBoard.chain, []);
  assert.equal(lastToggle.label, 'Show contradiction');
});

test('explainStep frames Slitherlink 2-square imagine chains as binary placement or partial fill', () => {
  // 4x4 vertices (3x3 faces), with a `2` in the middle face (r=1, c=1, face=4, B2-C3)
  const P = compile({ name: 'sl2_bin', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 2 }] });
  const f = 4;
  const f4 = f * 4;
  const topE = P.faceEdges[f4 + 0];
  const rightE = P.faceEdges[f4 + 1];
  const botE = P.faceEdges[f4 + 2];
  const leftE = P.faceEdges[f4 + 3];

  // Case 1: Binary 2-square — block external edges at top-left (B2=5) and bottom-right (C3=10)
  // so only `top+left` and `bottom+right` are locally valid placements for the 2 at B2-C3.
  const st1 = { cell: new Int8Array(P.N), e: new Int8Array(P.numEdges), cycle: false };
  st1.e[P.ed[5 * 4 + 0]] = E_OFF; // B1-B2 off
  st1.e[P.ed[5 * 4 + 3]] = E_OFF; // A2-B2 off
  st1.e[P.ed[10 * 4 + 1]] = E_OFF; // C3-D3 off
  st1.e[P.ed[10 * 4 + 2]] = E_OFF; // C3-C4 off
  const exp1 = explainStep(P, {
    rule: 'imagineChain', tier: 'Expert', weight: 82,
    sets: [['e', rightE, E_ON]],
    info: {
      edge: rightE, hyp: E_OFF, deduce: E_ON,
      steps: [
        { rule: 'deadEnd', sets: [['c', 10, 1]], info: { cell: 10 } },
        { rule: 'slitherCount', sets: [['e', topE, E_ON], ['e', leftE, E_ON]], info: { face: f, n: 2, mode: 'fill' } },
      ],
      broke: { kind: 'degree1', cell: 6 },
    },
  }, st1);
  assert.ok(exp1.text.includes('top+left') && exp1.text.includes('bottom+right') && exp1.text.includes('C2–C3'), exp1.text);
  assert.ok(exp1.nudge.includes('highlighted 2') && /placements/i.test(exp1.nudge), exp1.nudge);
  assert.deepEqual(exp1.faces.clue, [f]);

  // Case 2: Partially constrained 2-square (1 side already off, 3 open -> leaving right blank forces top+left)
  const st2 = { cell: new Int8Array(P.N), e: new Int8Array(P.numEdges), cycle: false };
  st2.e[botE] = E_OFF;
  const exp2 = explainStep(P, {
    rule: 'imagineTrace', tier: 'Hard', weight: 72,
    sets: [['e', rightE, E_ON]],
    info: {
      edge: rightE, hyp: E_OFF, deduce: E_ON,
      steps: [
        { rule: 'slitherCount', sets: [['e', topE, E_ON], ['e', leftE, E_ON]], info: { face: f, n: 2, mode: 'fill' } },
      ],
      broke: { kind: 'degree1', cell: 6 },
    },
  }, st2);
  assert.ok(exp2.text.includes('top+left') && /right side/i.test(exp2.text) && exp2.text.includes('C2–C3'), exp2.text);
  assert.deepEqual(exp2.faces.clue, [f]);
});

test('on-board hint annotations: Tier 2 step badges sync with Contradiction toggle, Board SVG, and inline toast chips', () => {
  // Multi-step imagineTrace emits clean Move-only text and step-badged hypText/hypAnnotations
  const P = compile({ name: 'ann_im', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }, { r: 1, c: 2, t: 'B' }] });
  const e0 = P.ed[0 * 4 + 1]; // A1-B1
  const e1 = P.ed[1 * 4 + 1]; // B1-C1
  const e2 = P.ed[5 * 4 + 1]; // B2-C2
  const exp = explainStep(P, {
    rule: 'imagineTrace', tier: 'Hard', weight: 74,
    sets: [['e', e0, E_OFF]],
    info: {
      edge: e0, hyp: E_ON, deduce: E_OFF,
      steps: [
        { rule: 'forcedExits', sets: [['e', e1, E_ON]], info: { cell: 1 } },
        { rule: 'whiteStraight', sets: [['e', e2, E_ON]], info: { cell: 5, axis: 'h' } },
      ],
      broke: { kind: 'stranded', cell: 6, ways: 1 },
    },
  });
  assert.ok(!/[①-⑫]/.test(exp.text), `Move-only text should not show step badges: ${exp.text}`);
  assert.ok(exp.hypText && exp.hypText.includes('①') && exp.hypText.includes('②'), `expected step badges in hypText: ${exp.hypText}`);
  assert.equal(exp.hypAnnotations.length, 2);
  assert.deepEqual(exp.hypAnnotations.map((a) => a.tone), ['step', 'step']);

  // renderActiveHint switches cleanly between Move view (no step badges) and Contradiction view (matching step badges)
  const h = { kind: 'step', rule: 'imagineTrace', tier: 'Hard', weight: 74, index: 0, stage: 2, visible: true, hints: [exp] };
  let lastBoard = null, lastText = '', lastAnns = null, lastToggle = null;
  const boardStub = { render: (_m, _a, bh) => { lastBoard = bh; } };
  const showToast = (_meta, txt, _more, _roles, _fl, _cl, _ll, toggleButton, _chk, anns) => {
    lastText = txt; lastToggle = toggleButton; lastAnns = anns;
  };
  renderActiveHint({ P, marks: emptyMarks(P), hint: h, analyse: () => ({}), board: boardStub, showToast });
  assert.equal(lastBoard.annotations, undefined);
  assert.equal(lastAnns.length, 0);
  assert.ok(!/[①-⑫]/.test(lastText));

  lastToggle.onClick();
  assert.equal(lastBoard.annotations.length, 2);
  assert.equal(lastAnns.length, 2);
  assert.ok(lastText.includes('①') && lastText.includes('②'));

  // Board.render emits rounded-square SVG badges for face, edge, cell, and room annotations
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const brd = new Board(fakeEl, {});
  brd.setPuzzle(P);
  brd.render(emptyMarks(P), { clueState: [] }, {
    annotations: [
      { kind: 'face', id: 0, n: 1, tone: 'ref' },
      { kind: 'edge', id: e1, n: 2, tone: 'step' },
      { kind: 'cell', id: 5, n: 3, tone: 'ref' },
      { kind: 'room', id: 10, n: 4, tone: 'ref' },
    ],
  });
  assert.ok(fakeEl.innerHTML.includes('class="hint-badge-bg"'), 'expected ref badge rect in SVG');
  assert.ok(fakeEl.innerHTML.includes('class="hint-badge-bg--step"'), 'expected step badge rect in SVG');
  assert.ok(fakeEl.innerHTML.includes('>1</text>') && fakeEl.innerHTML.includes('>2</text>') && fakeEl.innerHTML.includes('>4</text>'));

  // Smart badge placement avoids drawn loop edges on clued faces, offsets off center X marks on edges,
  // centers visually empty vertex badges, and avoids clued faces on vertex quads
  const Psl = compile({
    name: 'badge_place', rows: 4, cols: 4, clues: [],
    slither: [{ r: 1, c: 1, n: 3 }, { r: 0, c: 1, n: 2 }],
  });
  const mSl = emptyMarks(Psl);
  const eTop = Psl.ed[(1 * 4 + 1) * 4 + 1]; // top edge of face (1,1): (1,1)-(1,2)
  const eRight = Psl.ed[(1 * 4 + 2) * 4 + 2]; // right edge of face (1,1): (1,2)-(2,2)
  const eBot = Psl.ed[(2 * 4 + 1) * 4 + 1]; // bottom edge of face (1,1): (2,1)-(2,2)
  mSl.edges[eTop] = 1;
  mSl.edges[eRight] = 1;
  mSl.edges[eBot] = 2; // X mark on eBot
  const el2 = { innerHTML: '', addEventListener() {} };
  const brd2 = new Board(el2, {});
  brd2.setPuzzle(Psl);
  brd2.render(mSl, { clueState: [], slitherState: ['', ''] }, {
    annotations: [
      { kind: 'face', id: 1 * 3 + 1, n: 1, tone: 'ref' }, // clued face (1,1): top & right drawn -> must avoid TR corner
      { kind: 'edge', id: eBot, n: 2, tone: 'step' }, // edge with X mark -> must nudge off midpoint
      { kind: 'cell', id: 0, n: 3, tone: 'step' }, // empty corner vertex (0,0) -> centers directly on (PAD, PAD)
      { kind: 'cell', id: 1 * 4 + 1, n: 4, tone: 'ref' }, // deg=1 vertex (1,1) surrounded by clued faces (0,1) & (1,1) -> avoids TR/BR
    ],
  });
  const badgeCoords = new Map();
  for (const m of el2.innerHTML.matchAll(/<text class="hint-badge-text[^"]*" x="([^"]+)" y="([^"]+)">(\d+)<\/text>/g)) {
    badgeCoords.set(+m[3], [+m[1], +m[2]]);
  }
  const S = CELL_SIZE;
  // Face (1,1) is at x=[PAD+S, PAD+2S]; top & right edges are drawn so badge 1 must pick BL or TL (x < PAD+1.5S)
  const [b1x] = badgeCoords.get(1);
  assert.ok(b1x < PAD + 1.5 * S, `face badge 1 should avoid drawn TR/BR edges, got x=${b1x}`);
  // Edge eBot midpoint is at y = PAD + 2*S; since eBot has an X mark, badge 2 must nudge off y=PAD+2*S into unclued row 2
  const [, b2y] = badgeCoords.get(2);
  assert.ok(b2y > PAD + 2 * S + 8, `edge badge 2 should nudge below X mark midpoint into unclued face, got y=${b2y}`);
  // Empty vertex (0,0) centers right on (PAD, PAD)
  assert.deepEqual(badgeCoords.get(3), [PAD, PAD]);
  // Vertex (1,1) has clued faces in TR (0,1) and BR (1,1), so badge 4 must shift left (x < PAD + S)
  const [b4x] = badgeCoords.get(4);
  assert.ok(b4x < PAD + S, `vertex badge 4 should avoid clued faces in TR/BR, got x=${b4x}`);

  // showHintToast turns circled badge markers into inline .hint-tag / .hint-tag--step spans
  const makeNode = (tag) => {
    const node = {
      tag, className: '', textContent: '', children: [], attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...kids) { this.children.push(...kids); },
    };
    return node;
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => makeNode(tag),
    createTextNode: (t) => ({ text: t }),
  };
  try {
    const toastEl = makeNode('div');
    toastEl.hidden = true;
    showHintToast({
      el: toastEl,
      clearTimer: () => {},
      meta: 'Hard · faceSlither',
      text: 'Compare ① and ②.',
      extraLine: 'Move: shade A1–B2 Inside.',
      usedRoles: [],
      P,
      annotations: [
        { kind: 'face', id: 0, n: 1, tone: 'ref' },
        { kind: 'edge', id: e1, n: 2, tone: 'step' },
      ],
    });
    const body = toastEl.children[1];
    const tags = body.children.filter((c) => c.tag === 'span');
    assert.equal(tags.length, 2);
    assert.equal(tags[0].className, 'hint-tag');
    assert.equal(tags[0].textContent, '1');
    assert.equal(tags[1].className, 'hint-tag hint-tag--step');
    assert.equal(tags[1].textContent, '2');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('bindDismissOnTap dismisses on intentional taps but keeps hints open during mobile scroll, pinch-zoom, and drag', () => {
  const makeTarget = () => {
    const map = new Map();
    return {
      addEventListener(type, fn) { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); },
      removeEventListener(type, fn) { map.get(type)?.delete(fn); },
      emit(type, ev = {}) { for (const fn of [...(map.get(type) || [])]) fn(ev); },
    };
  };
  const doc = makeTarget();
  const win = makeTarget();
  let dismissed = 0;
  const unbind = bindDismissOnTap(doc, win, {
    exemptSelector: '#hint-btn, .hint-toggle',
    onDismiss: () => { dismissed++; },
  });
  const el = (match = false) => ({ closest: (sel) => (match ? { sel } : null) });
  const body = el(false);
  const hintBtn = el(true);

  // 1. Touch drag/scroll (>10px move) must NOT dismiss
  doc.emit('pointerdown', { pointerId: 1, isPrimary: true, button: 0, clientX: 100, clientY: 400, target: body });
  doc.emit('pointermove', { pointerId: 1, isPrimary: true, clientX: 100, clientY: 360, target: body });
  doc.emit('pointerup', { pointerId: 1, isPrimary: true, clientX: 100, clientY: 360, target: body });
  assert.equal(dismissed, 0);

  // 2. Browser-driven scroll event (even with tiny pointermove) must NOT dismiss
  doc.emit('pointerdown', { pointerId: 2, isPrimary: true, button: 0, clientX: 100, clientY: 400, target: body });
  win.emit('scroll', {});
  doc.emit('pointerup', { pointerId: 2, isPrimary: true, clientX: 100, clientY: 398, target: body });
  assert.equal(dismissed, 0);

  // 3. Touch scroll taken over by browser (pointercancel) must NOT dismiss
  doc.emit('pointerdown', { pointerId: 3, isPrimary: true, button: 0, clientX: 100, clientY: 400, target: body });
  doc.emit('pointercancel', { pointerId: 3 });
  assert.equal(dismissed, 0);

  // 4. Multi-touch pinch-zoom must NOT dismiss (even if both fingers lift near start)
  doc.emit('pointerdown', { pointerId: 4, isPrimary: true, button: 0, clientX: 100, clientY: 400, target: body });
  doc.emit('pointerdown', { pointerId: 5, isPrimary: false, button: 0, clientX: 200, clientY: 400, target: body });
  doc.emit('pointerup', { pointerId: 4, isPrimary: true, clientX: 100, clientY: 400, target: body });
  doc.emit('pointerup', { pointerId: 5, isPrimary: false, clientX: 200, clientY: 400, target: body });
  assert.equal(dismissed, 0);

  // 5. Exempt tap on #hint-btn / .hint-toggle must NOT dismiss
  doc.emit('pointerdown', { pointerId: 6, isPrimary: true, button: 0, clientX: 280, clientY: 120, target: hintBtn });
  doc.emit('pointerup', { pointerId: 6, isPrimary: true, clientX: 280, clientY: 120, target: hintBtn });
  assert.equal(dismissed, 0);

  // 6. Intentional tap outside exempt buttons (within 10px, no scroll) DOES dismiss
  doc.emit('pointerdown', { pointerId: 7, isPrimary: true, button: 0, clientX: 150, clientY: 500, target: body });
  doc.emit('pointermove', { pointerId: 7, isPrimary: true, clientX: 153, clientY: 502, target: body });
  doc.emit('pointerup', { pointerId: 7, isPrimary: true, clientX: 153, clientY: 502, target: body });
  assert.equal(dismissed, 1);

  // 7. Recovery after a dropped secondary pointercancel: next primary tap still works
  doc.emit('pointerdown', { pointerId: 8, isPrimary: true, button: 0, clientX: 100, clientY: 400, target: body });
  doc.emit('pointerdown', { pointerId: 9, isPrimary: false, button: 0, clientX: 200, clientY: 400, target: body });
  doc.emit('pointerup', { pointerId: 8, isPrimary: true, clientX: 100, clientY: 400, target: body });
  // (pointerId 9 never fired pointerup/pointercancel)
  doc.emit('pointerdown', { pointerId: 10, isPrimary: true, button: 0, clientX: 150, clientY: 500, target: body });
  doc.emit('pointerup', { pointerId: 10, isPrimary: true, clientX: 150, clientY: 500, target: body });
  assert.equal(dismissed, 2);

  unbind();
});

test('renderActiveHint and showHintToast wire "Do it for me" apply button only on full stage and preserve it across toggles', () => {
  const P = compile({ name: 'im_apply', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }] });
  const e0 = P.ed[0], e1 = P.ed[1];
  const item = {
    text: 'Imagine a segment at A1–B1: breaks at B2. So cross out A1–B1.',
    nudge: 'Look at A1–B1.',
    roles: { clue: [5], focus: [0, 1], problem: [5], area: [], path: [], exit: [] },
    nudgeRoles: { clue: [5], focus: [0, 1], problem: [], area: [], path: [], exit: [] },
    targets: { segOn: [], segOff: [e0], faceIn: [], faceOut: [], grayWhite: [], grayBlack: [] },
    chain: [e0, e1],
    faces: null,
    hyp: { edge: e0, val: E_ON, grayCell: -1 },
  };
  const h = { kind: 'step', rule: 'imagineLocal', tier: 'Hard', weight: 62, index: 0, stage: 1, visible: true, hints: [item] };
  let lastToggle = null;
  let lastApply = null;
  let appliedItem = null;
  const board = { render() {} };
  const showToast = (_meta, _txt, _more, _roles, _fl, _cl, _ll, toggleButton, _chk, _anns, applyButton) => {
    lastToggle = toggleButton;
    lastApply = applyButton;
  };
  const onApply = (it) => { appliedItem = it; };

  // Stage 1 (nudge): no apply button
  renderActiveHint({ P, marks: emptyMarks(P), hint: h, analyse: () => ({}), board, showToast, onApply });
  assert.equal(lastApply, undefined);

  // Stage 2 (full): both toggle and apply buttons present
  h.stage = 2;
  renderActiveHint({ P, marks: emptyMarks(P), hint: h, analyse: () => ({}), board, showToast, onApply });
  assert.equal(lastToggle.label, 'Show contradiction');
  assert.equal(lastApply.label, 'Do it for me');

  // Toggling to Contradiction view preserves the apply button
  lastToggle.onClick();
  assert.equal(lastToggle.label, 'Show move');
  assert.equal(lastApply.label, 'Do it for me');
  lastApply.onClick();
  assert.equal(appliedItem, item);

  // showHintToast renders both buttons inside .hint-actions with .hint-toggle class
  const makeNode = (tag) => {
    const listeners = new Map();
    return {
      tag, className: '', textContent: '', type: '', children: [], attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...kids) { this.children.push(...kids); },
      addEventListener(type, fn) { listeners.set(type, fn); },
      click(ev = { stopPropagation() {} }) { listeners.get('click')?.(ev); },
    };
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => makeNode(tag),
    createTextNode: (t) => ({ text: t }),
  };
  try {
    const toastEl = makeNode('div');
    let toggled = 0, applied = 0, stopped = 0;
    showHintToast({
      el: toastEl,
      clearTimer: () => {},
      meta: 'Hard · imagineLocal (cost 62)',
      text: item.text,
      extraLine: 'Move: cross out A1–B1.',
      usedRoles: [],
      P,
      toggleButton: { label: 'Show contradiction', onClick: () => { toggled++; } },
      applyButton: { label: 'Do it for me', onClick: () => { applied++; } },
    });
    const row = toastEl.children.find((c) => c.className === 'hint-more-row');
    const actions = row.children.find((c) => c.className === 'hint-actions');
    assert.equal(actions.children.length, 2);
    assert.equal(actions.children[0].className, 'hint-toggle');
    assert.equal(actions.children[1].className, 'hint-toggle hint-toggle--apply');
    actions.children[0].click({ stopPropagation: () => { stopped++; } });
    actions.children[1].click({ stopPropagation: () => { stopped++; } });
    assert.equal(toggled, 1);
    assert.equal(applied, 1);
    assert.equal(stopped, 2);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Double Back regionMaxSpan and regionNoEarlyExit explain cleanly without throwing on partial describeMarks targets', () => {
  const P = compile({
    name: 'db_hint_safe',
    rows: 4,
    cols: 4,
    clues: [],
    regions: [
      0, 0, 1, 1,
      0, 0, 1, 1,
      2, 2, 3, 3,
      2, 2, 3, 3,
    ],
    doubleBack: true,
  });
  const e0 = P.ed[0 * 4 + 1];
  const expSpan = explainStep(P, {
    rule: 'regionMaxSpan',
    tier: 'Hard',
    weight: 30,
    sets: [['e', e0, E_OFF]],
    info: { cell: 0, region: 0, k: 2, mode: 'internal' },
  });
  assert.match(expSpan.text, /Connecting along draw A1–B1/);
  assert.match(expSpan.text, /cross out A1–B1/);

  const expExit = explainStep(P, {
    rule: 'regionNoEarlyExit',
    tier: 'Hard',
    weight: 32,
    sets: [['e', e0, E_OFF]],
    info: { cell: 0, region: 0, k: 2, kind: 'internal', reason: 'noSecondVisit' },
  });
  assert.match(expExit.text, /Connecting along draw A1–B1/);
  assert.match(expExit.text, /cross out A1–B1/);
});

test('computeHintFocusBox frames tight local imagine* & multi-clue hints across Stage 1/2 and skips single-clue or wide proofs', () => {
  const P = compile({ name: 'fb_8x8', rows: 8, cols: 8, clues: [{ r: 1, c: 1, t: 'W' }] });
  const e0 = P.ed[0 * 4 + 1]; // A1-B1
  const e1 = P.ed[(1 * 8 + 1) * 4 + 1]; // B2-C2
  const tightItem = {
    text: 'Tight proof',
    nudge: 'Look here',
    roles: { clue: [9], focus: [0, 1, 10], problem: [9], area: [], path: [], exit: [] },
    nudgeRoles: { clue: [9], focus: [0, 1], problem: [], area: [], path: [], exit: [] },
    targets: { segOn: [], segOff: [e0], faceIn: [], faceOut: [], grayWhite: [], grayBlack: [] },
    chain: [e0, e1],
    faces: null,
    hyp: { edge: e0, val: E_ON, grayCell: -1 },
  };
  // Eligible tight imagineLocal (2x1 squares on 7x7 board) -> gets exact bounding box
  const box = computeHintFocusBox(P, 'imagineLocal', tightItem);
  assert.deepEqual(box, { minR: 0, maxR: 1, minC: 0, maxC: 2 });
  // Multi-clue rule (slitherPair) also eligible; single-clue rule (whiteStraight) returns null
  assert.deepEqual(computeHintFocusBox(P, 'slitherPair', tightItem), { minR: 0, maxR: 1, minC: 0, maxC: 2 });
  assert.equal(computeHintFocusBox(P, 'whiteStraight', tightItem), null);
  // Board-spanning proof (> 3x3 squares) returns null
  const wideItem = { ...tightItem, roles: { ...tightItem.roles, problem: [5 * 8 + 5] } };
  assert.equal(computeHintFocusBox(P, 'imagineChain', wideItem), null);
  // On a tiny 4x4 board (3x3 squares), a 3x3 box covers >= 60% of the board -> suppressed
  const Ptiny = compile({ name: 'fb_tiny', rows: 4, cols: 4, clues: [] });
  const tinyItem = { ...tightItem, roles: { clue: [0, 15], focus: [], problem: [], area: [], path: [], exit: [] }, chain: [], targets: { segOn: [], segOff: [] }, hyp: null };
  assert.equal(computeHintFocusBox(Ptiny, 'imagineLocal', tinyItem), null);

  // renderActiveHint passes focusBox on Stage 1 (nudge) AND Stage 2 (Move & Contradiction), and Board emits .hint-focus-box
  const h = { kind: 'step', rule: 'imagineLocal', tier: 'Hard', weight: 63, index: 0, stage: 1, visible: true, hints: [tightItem] };
  let lastBoard = null;
  const boardStub = { render: (_m, _a, bh) => { lastBoard = bh; } };
  renderActiveHint({ P, marks: emptyMarks(P), hint: h, analyse: () => ({}), board: boardStub, showToast: () => {} });
  assert.deepEqual(lastBoard.focusBox, box, 'Stage 1 nudge should show tight focusBox');
  h.stage = 2;
  renderActiveHint({ P, marks: emptyMarks(P), hint: h, analyse: () => ({}), board: boardStub, showToast: () => {} });
  assert.deepEqual(lastBoard.focusBox, box, 'Stage 2 Move should show tight focusBox');

  const fakeEl = { innerHTML: '', addEventListener() {} };
  const brd = new Board(fakeEl, {});
  brd.setPuzzle(P);
  brd.render(emptyMarks(P), { clueState: [] }, { focusBox: box });
  assert.ok(fakeEl.innerHTML.includes('class="hint-focus-box"'), 'Board.render must emit .hint-focus-box rect');
});

test('imagine* focusBox includes E_OFF intermediate clue squares, closed earlyClose loops, and suppresses wide proofs', () => {
  // 8x8 Slitherlink (7x7 squares) matching the C4-D5 "1" + C5-D6 "3" + E5-F6 "3" layout
  const P = compile({
    name: 'sl_focus_cov', rows: 8, cols: 8, clues: [],
    slither: [
      { r: 3, c: 2, n: 1 }, // C4-D5 (face 23)
      { r: 4, c: 2, n: 3 }, // C5-D6 (face 30)
      { r: 4, c: 4, n: 3 }, // E5-F6 (face 32)
      { r: 0, c: 2, n: 1 }, // C1-D2 (face 2) — distant clue for wide-proof check
    ],
  });
  const edgeOf = (r, c, d) => P.ed[(r * 8 + c) * 4 + d];
  const f1 = 3 * 7 + 2; // C4-D5
  const f3a = 4 * 7 + 2; // C5-D6
  const f3b = 4 * 7 + 4; // E5-F6
  const fFar = 0 * 7 + 2; // C1-D2

  // Pre-existing segments on C5-C6, C6-D6, and E6-F6/F5-F6/E5-F5? Leave C5-D5, D5-E5, D6-E6 open so D6-E6 triggers the chain.
  const st = initialState(P);
  st.e[edgeOf(4, 2, 2)] = E_ON; // C5-C6
  st.e[edgeOf(5, 2, 1)] = E_ON; // C6-D6
  st.e[edgeOf(4, 4, 1)] = E_ON; // E5-F5
  st.e[edgeOf(4, 5, 2)] = E_ON; // F5-F6
  st.e[edgeOf(5, 4, 1)] = E_ON; // E6-F6

  const hypEdge = edgeOf(5, 3, 1); // D6-E6
  const c5d5 = edgeOf(4, 2, 1);
  const d5e5 = edgeOf(4, 3, 1);
  const c4d4 = edgeOf(3, 2, 1);
  const c4c5 = edgeOf(3, 2, 2);
  const d4d5 = edgeOf(3, 3, 2);

  // Step 1: 3 square C5-D6 turns ON C5-D5; Step 2: 1 square C4-D5 turns OFF its other 3 sides;
  // Step 3: D5 must use D5-E5 -> closes mini-loop C5-D5-E5-F5-F6-E6-D6-C6-C5.
  // Case A: generic mini-loop ("closes into a separate mini-loop", broke.cell is an unrelated LOOP dot, not named in text)
  const exp = explainStep(P, {
    rule: 'imagineChain', tier: 'Expert', weight: 100,
    sets: [['e', hypEdge, E_OFF]],
    info: {
      edge: hypEdge, hyp: E_ON, deduce: E_OFF,
      steps: [
        { rule: 'slitherCount', info: { face: f3a, n: 3, mode: 'fill' }, sets: [['e', c5d5, E_ON]] },
        { rule: 'slitherCount', info: { face: f1, n: 1, mode: 'done' }, sets: [['e', c4d4, E_OFF], ['e', c4c5, E_OFF], ['e', d4d5, E_OFF]] },
        { rule: 'forcedExits', info: { cell: 4 * 8 + 3 }, sets: [['e', d5e5, E_ON]] },
      ],
      broke: { kind: 'earlyClose', cell: 0 },
    },
  }, st);
  assert.ok(exp.proofBounds, 'imagineChain must emit proofBounds');
  // Without proofBounds, chain (E_ON edges only) stayed in rows 4..5 and omitted the 1 at C4-D5 (row 3..4).
  assert.deepEqual(exp.proofBounds, { minR: 3, maxR: 5, minC: 2, maxC: 5 });
  assert.deepEqual(computeHintFocusBox(P, 'imagineChain', exp), { minR: 3, maxR: 5, minC: 2, maxC: 5 });

  // Case B: earlyClose citing distant unsatisfied clue C1-D2 in text/faces.problem -> focusBox suppresses cleanly
  const expFarTarget = explainStep(P, {
    rule: 'imagineChain', tier: 'Expert', weight: 100,
    sets: [['e', hypEdge, E_OFF]],
    info: {
      edge: hypEdge, hyp: E_ON, deduce: E_OFF,
      steps: [
        { rule: 'slitherCount', info: { face: f3a, n: 3, mode: 'fill' }, sets: [['e', c5d5, E_ON]] },
        { rule: 'slitherCount', info: { face: f1, n: 1, mode: 'done' }, sets: [['e', c4d4, E_OFF], ['e', c4c5, E_OFF], ['e', d4d5, E_OFF]] },
        { rule: 'forcedExits', info: { cell: 4 * 8 + 3 }, sets: [['e', d5e5, E_ON]] },
      ],
      broke: { kind: 'earlyClose', face: fFar, n: 1 },
    },
  }, st);
  assert.equal(computeHintFocusBox(P, 'imagineChain', expFarTarget), null);

  // If an intermediate E_OFF step references distant square C1-D2 (r=0..1), the full proof spans rows 0..5 -> suppress box
  const expWide = explainStep(P, {
    rule: 'imagineChain', tier: 'Expert', weight: 100,
    sets: [['e', hypEdge, E_OFF]],
    info: {
      edge: hypEdge, hyp: E_ON, deduce: E_OFF,
      steps: [
        { rule: 'slitherCount', info: { face: f3a, n: 3, mode: 'fill' }, sets: [['e', c5d5, E_ON]] },
        { rule: 'slitherCount', info: { face: fFar, n: 1, mode: 'done' }, sets: [['e', edgeOf(0, 2, 1), E_OFF]] },
        { rule: 'forcedExits', info: { cell: 4 * 8 + 3 }, sets: [['e', d5e5, E_ON]] },
      ],
      broke: { kind: 'earlyClose', face: f3b, n: 3 },
    },
  }, st);
  assert.equal(expWide.proofBounds.minR, 0);
  assert.equal(computeHintFocusBox(P, 'imagineChain', expWide), null);

  // earlyClose closing a tall pre-existing snake (rows 0..5) must include the full closed loop and suppress focusBox
  const stTall = initialState(P);
  // Pre-existing U-path from D6 up to C1 and across to E6: D6-C6-C5-C4-C3-C2-C1-D1-E1-E2-E3-E4-E5-E6
  stTall.e[edgeOf(5, 2, 1)] = E_ON; // C6-D6
  for (let r = 0; r < 5; r++) stTall.e[edgeOf(r, 2, 2)] = E_ON; // C1..C6
  stTall.e[edgeOf(0, 2, 1)] = E_ON; // C1-D1
  stTall.e[edgeOf(0, 3, 1)] = E_ON; // D1-E1
  for (let r = 0; r < 5; r++) stTall.e[edgeOf(r, 4, 2)] = E_ON; // E1..E6
  const expTallClose = explainStep(P, {
    rule: 'imagineChain', tier: 'Expert', weight: 90,
    sets: [['e', hypEdge, E_OFF]],
    info: {
      edge: hypEdge, hyp: E_ON, deduce: E_OFF,
      steps: [],
      broke: { kind: 'earlyClose', face: f3b, n: 3 },
    },
  }, stTall);
  assert.equal(expTallClose.proofBounds.minR, 0, 'earlyClose must include vertices of the closed mini-loop');
  assert.equal(expTallClose.proofBounds.maxR, 5);
  assert.equal(computeHintFocusBox(P, 'imagineChain', expTallClose), null);

  // Layout guard: #hint-box lives inside transparent #hint-slot so minHeight never stretches the dark toast box
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(root, 'js', 'main.js'), 'utf8');
  assert.match(html, /<div id="hint-slot" class="hint-slot">\s*<div id="hint-box"/);
  assert.ok(!mainJs.includes('box.style.minHeight'), 'main.js must reserve height on #hint-slot, not #hint-box');
  assert.ok(mainJs.includes("$('hint-slot').style.minHeight"), 'main.js should reserve hint height on #hint-slot');
});

test('faceSlither chained slitherPair(2) names the actual neighboring faces of the downstream 3/1 square', () => {
  const [raw, raw28] = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'SLITHER-7X7-HARD-004,8,8,0:0:S3;0:3:S3;1:1:S3;1:5:S3;1:6:S3;2:0:S3;2:2:S1;2:3:S2;3:2:S3;3:5:S3;3:6:S1;4:4:S3;5:0:S1;5:1:S2;5:2:S1;6:3:S2;6:4:S3;6:5:S3;6:6:S3,6aac6aac3ac396c56a9#69393c6a96c##53ac55##5##393c#3aac6c5####3939,faceSlither,Hard,42\n'
    + 'SLITHER-7X7-HARD-028,8,8,0:2:S2;0:6:S3;1:0:S0;1:1:S3;1:3:S3;1:4:S2;1:5:S1;2:6:S1;3:0:S1;3:3:S1;3:5:S1;4:0:S1;4:2:S3;4:5:S0;5:3:S0;5:4:S2;6:0:S3;6:3:S2;6:6:S0,#6ac#6ac#3c56969#6939#5##5##6a9##3ac5###6aa93c##56ac#5##39#3a9##,faceSlither,Hard,68\n',
  );
  const P = compile(raw);
  const r = rate(P);
  const fsStep = r.steps.find((s) => s.rule === 'faceSlither');
  assert.ok(fsStep, 'expected faceSlither step on SLITHER-7X7-HARD-004');
  const exp = explainStep(P, fsStep);
  assert.ok(
    exp.text.includes('①') && exp.text.includes('②') && exp.text.includes('③') && /opposite/i.test(exp.text),
    `expected ①/②/③ opposite-sides attribution, got: ${exp.text}`,
  );
  // ② = C3-D4 (face 16) and ③ = D4-E5 (face 24) are the top and right neighbors of the 3 at C4-D5 (face 23)
  assert.deepEqual(exp.annotations.map((a) => a.id), [10, 16, 24]);

  // SLITHER-7X7-HARD-028: slitherReducedCorner fires directly on E6-F7 (blocked corner F6 + E6-E7 crossed out)
  const P28 = compile(raw28);
  const r28 = rate(P28);
  const rcStep = r28.steps.find((s) => s.rule === 'slitherReducedCorner');
  assert.ok(rcStep, 'expected slitherReducedCorner step on SLITHER-7X7-HARD-028');
  const exp28 = explainStep(P28, rcStep);
  assert.ok(exp28.text.includes('F6') && /both sides or neither/i.test(exp28.text), exp28.text);
  assert.equal(exp28.targets.segOn.length, 2);
  assert.equal(exp28.targets.segOff.length, 1);
});

test('non-Corral findFaceShade does not mutate st.face and faceSameOff does not invent phantom Xs on Slitherlink', () => {
  // 1. rate() and computeHint() (Auto-Shade OFF) agree on every single step of SLITHER-7X7-MEDIUM-006
  const [raw] = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'SLITHER-7X7-MEDIUM-006,8,8,0:6:S3;1:0:S3;1:1:S0;1:2:S0;1:3:S1;2:0:S3;2:2:S2;2:5:S1;2:6:S0;3:0:S2;3:3:S1;3:4:S2;4:1:S1;5:1:S0;5:3:S3;5:5:S3;6:1:S1;6:4:S2;6:6:S3,#6aaaaac69###6a93c#6a9##69696ac#5#5#5#3c5#3c56c55##395553aaaa939,faceShade,Medium,18\n',
  );
  const P = compile(raw);
  const r = rate(P);
  const marks = {
    edges: new Uint8Array(P.numEdges),
    autoE: new Uint8Array(P.numEdges),
    faces: new Uint8Array((P.rows - 1) * (P.cols - 1)),
    autoF: new Uint8Array((P.rows - 1) * (P.cols - 1)),
  };
  for (const s of r.steps) {
    if (s.info?.bookkeeping) continue;
    const h = computeHint(P, marks);
    assert.equal(h.kind, 'step');
    assert.equal(h.rule, s.rule, `computeHint diverged from rate(): expected ${s.rule}, got ${h.rule}`);
    for (const [k, idx, v] of s.sets) {
      if (k === 'e') marks.edges[idx] = v;
      else if (k === 'f') marks.faces[idx] = v;
    }
  }

  // 2. Auto-Shade ON + Auto-X OFF around a Slitherlink 3: same-shaded adjacent face with NO X drawn
  //    must NOT let faceSameOff secretly feed a phantom X into slitherCount; instead faceBorder draws the Inside/Outside fence directly.
  const P3 = compile({
    name: 'sl_no_phantom_x',
    rows: 5,
    cols: 5,
    clues: [],
    slither: [{ r: 2, c: 2, n: 3 }],
  });
  const m3 = {
    edges: new Uint8Array(P3.numEdges),
    autoE: new Uint8Array(P3.numEdges),
    faces: new Uint8Array(16),
    autoF: new Uint8Array(16),
  };
  // Draw right and bottom of the 3 at face (2,2); shade (1,2) & (2,2) Outside and (2,1) Inside, leaving top edge (2,2) BLANK (no X)
  const f3 = 2 * 4 + 2;
  m3.edges[P3.faceEdges[f3 * 4 + 1]] = 1; // R
  m3.edges[P3.faceEdges[f3 * 4 + 2]] = 1; // D
  m3.faces[1 * 4 + 2] = 2; // above = Outside
  m3.faces[f3] = 2;        // 3 itself = Outside
  m3.faces[2 * 4 + 1] = 1; // left = Inside
  const h3 = computeHint(P3, m3);
  assert.equal(h3.kind, 'step');
  assert.equal(h3.rule, 'faceBorder', `expected faceBorder instead of phantom-X slitherCount, got ${h3.rule}`);
});

test('imagine atomic folding handles unextended Mid-loop vertex dots (midSymExtend) and white Shingoki diamonds (shingokiWhiteAxis)', () => {
  // 1. Mid-loop vertex dot at (2,2) with NO segments drawn yet (hypothesizing incident edge (1,2)-(2,2) ON -> midSymExtend):
  //    must say "runs vertically" / "must run horizontally", NOT "extends one step further on both sides".
  const Pm = compile({ name: 'fold_mid', rows: 5, cols: 5, clues: [], midloop: [{ r: 2, c: 2, dir: 'C' }] });
  const eUp = Pm.ed[(2 * 5 + 2) * 4 + 0];
  const eDn = Pm.ed[(2 * 5 + 2) * 4 + 2];
  const stepM = {
    rule: 'imagineChain',
    tier: 'Expert',
    weight: 98,
    sets: [['e', eUp, E_OFF], ['e', eDn, E_OFF]],
    info: {
      edge: eUp,
      hyp: E_ON,
      deduce: E_OFF,
      area: true,
      steps: [{ rule: 'midSymExtend', sets: [['e', eDn, E_ON]], info: { midIdx: 0, axis: 0 } }],
      broke: { kind: 'faceSplit', reason: 'trapOut' },
    },
  };
  const expM = explainStep(Pm, stepM, initialState(Pm));
  assert.ok(expM.text.includes('Imagine the Mid-loop dot at C3 runs vertically') && expM.text.includes('must run horizontally'), expM.text);
  assert.ok(!expM.text.includes('extends one step further'), `unextended vertex dot must not say extends further: ${expM.text}`);

  // 2. White Shingoki 2 at (2,2) with shingokiWhiteAxis as step 0:
  //    must fold directly to "Imagine the white Shingoki 2 at C3 goes vertically..."
  const Ps = compile({ name: 'fold_sh', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 2, t: 'W', n: 2 }] });
  const sUp = Ps.ed[(2 * 5 + 2) * 4 + 0];
  const sDn = Ps.ed[(2 * 5 + 2) * 4 + 2];
  const stepS = {
    rule: 'imagineChain',
    tier: 'Expert',
    weight: 98,
    sets: [['e', sUp, E_OFF]],
    info: {
      edge: sUp,
      hyp: E_ON,
      deduce: E_OFF,
      area: true,
      steps: [{ rule: 'shingokiWhiteAxis', sets: [['e', sDn, E_ON]], info: { cell: 2 * 5 + 2, n: 2, axis: 'v' } }],
      broke: { kind: 'faceSplit', reason: 'splitIn' },
    },
  };
  const expS = explainStep(Ps, stepS, initialState(Ps));
  assert.ok(expS.text.includes('Imagine the white Shingoki 2 at C3 goes vertically') && expS.text.includes('must go horizontally'), expS.text);
});

test('computeImagineProofBounds includes Castle Wall clue cell and face via castleIdx', () => {
  const Pc = compile({
    name: 'cw_proof_bounds',
    rows: 6,
    cols: 6,
    clues: [],
    castle: [{ r: 4, c: 4, wall: 'W', dir: 'L', n: 1 }],
  });
  const eTop = Pc.ed[(0 * 6 + 0) * 4 + 1]; // edge A1-B1
  const step = {
    rule: 'imagineChain',
    tier: 'Expert',
    weight: 90,
    sets: [['e', eTop, E_OFF]],
    info: {
      edge: eTop,
      hyp: E_ON,
      deduce: E_OFF,
      area: false,
      steps: [{ rule: 'noEarlyClose', sets: [['e', eTop, E_OFF]], info: { edge: eTop, a: 0, b: 1, castleIdx: 0 } }],
      broke: { kind: 'castle', castleIdx: 0 },
    },
  };
  const exp = explainStep(Pc, step, null);
  assert.ok(exp.proofBounds, 'expected proofBounds to be computed');
  assert.ok(exp.proofBounds.maxR >= 4 && exp.proofBounds.maxC >= 4, `expected proofBounds to include Castle Wall clue at (4,4), got ${JSON.stringify(exp.proofBounds)}`);
});

test('all data/armory_states.json entries match computeHint() rule and produce structurally valid highlights and text', () => {
  const armory = parseCsv(fs.readFileSync(path.join(root, 'data', 'armory.csv'), 'utf8'));
  const states = JSON.parse(fs.readFileSync(path.join(root, 'data', 'armory_states.json'), 'utf8'));
  const entries = Object.entries(states.byRule);
  assert.ok(entries.length >= 200, `expected >= 200 armory_states rules, got ${entries.length}`);

  const compiled = armory.map((raw) => compile({ ...raw }));
  for (const [ruleId, entry] of entries) {
    const P = compiled[entry.p - 1];
    assert.ok(P, `armory_states.${ruleId} points to missing puzzle #${entry.p}`);
    const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
    const m = marksFromArmoryState(P, entry, { autoX: false, autoShade: false });
    const h = computeHint(P, m);
    assert.equal(h.kind, 'step', `armory_states.${ruleId} (p=${entry.p}) returned kind=${h.kind}`);
    assert.equal(h.rule, ruleId, `armory_states.${ruleId} (p=${entry.p}) returned rule=${h.rule}`);
    assert.ok(h.hints && h.hints.length >= 1, `armory_states.${ruleId} missing hint objects`);

    const h0 = h.hints[0];
    assert.ok(typeof h0.text === 'string' && h0.text.length > 10, `${ruleId}: empty/short text`);
    assert.ok(typeof h0.nudge === 'string' && h0.nudge.length > 10, `${ruleId}: empty/short nudge`);
    for (const field of [h0.text, h0.nudge, h0.hypText].filter(Boolean)) {
      assert.equal(/\b(undefined|NaN)\b|\[object /.test(field), false, `${ruleId}: corrupt token in "${field}"`);
    }
    for (const c of [...(h0.roles?.clue || []), ...(h0.roles?.focus || []), ...(h0.roles?.path || []), ...(h0.roles?.problem || []), ...(h0.roles?.exit || [])]) {
      assert.ok(Number.isInteger(c) && c >= 0 && c < P.N, `${ruleId}: out-of-bounds cell ${c}`);
    }
    for (const x of [...(h0.targets?.segOn || []), ...(h0.targets?.segOff || []), ...(h0.chain || [])]) {
      assert.ok(Number.isInteger(x) && x >= 0 && x < P.numEdges, `${ruleId}: out-of-bounds edge ${x}`);
    }
    if (h0.faces) {
      for (const k of ['in', 'out', 'clue', 'focus', 'nudgeFocus', 'problem']) {
        for (const f of h0.faces[k] || []) {
          assert.ok(Number.isInteger(f) && f >= 0 && f < F, `${ruleId}: out-of-bounds face ${f} in faces.${k}`);
        }
      }
    }
    for (const a of h0.annotations || []) {
      const lim = a.kind === 'face' ? F : a.kind === 'edge' ? P.numEdges : P.N;
      assert.ok(Number.isInteger(a.id) && a.id >= 0 && a.id < lim, `${ruleId}: out-of-bounds annotation ${a.kind}:${a.id}`);
    }
  }
});

test('Auto-X OFF bookkeeping pre-hint, Skip to move prerequisite X, and Auto-Shade OFF flow arrows + shadeConnect polish', () => {
  // 1) index.html contains no condescending "obvious" phrasing
  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(indexHtml, /\bobvious\b/i, 'public UI copy should not use the word "obvious"');

  // 2) Untouched empty board with 0-clues must NOT trigger directMissingX or Bookkeeping
  const slIntro = parseCsv(fs.readFileSync(path.join(root, 'data', 'intro-slither.csv'), 'utf8'));
  const P0 = compile(slIntro.find((r) => compile(r).slither.some((s) => s.n === 0)));
  const m0 = emptyMarks(P0);
  assert.deepEqual(directMissingX(P0, m0).edges, [], 'empty board with 0-clues must have zero directMissingX');
  const h0 = computeHint(P0, m0, { autoX: false });
  assert.equal(h0.kind, 'step');
  assert.equal(h0.rule, 'slitherZero');

  // 3) Jigsaw Block Slitherlink (Auto-X OFF): silent fullCell triggers C1 Narrow Bookkeeping (1C),
  //    and Skip to move returns deadEnd with exact minimal prereqOff (1B) without dead-end cascading
  const bsRows = parseCsv(fs.readFileSync(path.join(root, 'data', 'blockslither-jigsaw-8x8.csv'), 'utf8'));
  let P1 = null, m1 = null, deadEdge = -1, cornerEdge = -1;
  for (const raw of bsRows) {
    if (raw.tier !== 'Beginner') continue;
    const cand = compile(raw);
    const R = rate(cand);
    for (let si = 0; si < R.steps.length; si++) {
      const s = R.steps[si];
      if (s.rule !== 'deadEnd') continue;
      const m = emptyMarks(cand);
      for (let i = 0; i < si; i++) {
        for (const [k, id, v] of R.steps[i].sets) if (k === 'e') m.edges[id] = v === E_ON ? 1 : 2;
      }
      const d = directMissingX(cand, m);
      const cell = s.info.cell;
      const hitCorner = d.cornerEdges.find((x) => cand.edgeA[x] === cell || cand.edgeB[x] === cell);
      const dEdge = s.sets.find(([k, , v]) => k === 'e' && v === E_OFF)?.[1] ?? -1;
      if (hitCorner !== undefined && dEdge >= 0 && d.edges.every((x) => x !== dEdge)) {
        P1 = cand; m1 = m; deadEdge = dEdge; cornerEdge = hitCorner;
        break;
      }
    }
    if (P1) break;
  }
  assert.ok(P1, 'expected a Beginner Jigsaw puzzle where silent fullCell unlocks deadEnd');
  const direct1 = directMissingX(P1, m1);
  assert.equal(direct1.edges.includes(cornerEdge), true, 'corner edge must be in directMissingX cornerEdges');
  assert.equal(direct1.edges.includes(deadEdge), false, 'dead-end edge must NOT cascade into Narrow directMissingX');

  const hBook = computeHint(P1, m1, { autoX: false });
  assert.equal(hBook.kind, 'bookkeep', 'missing silent fullCell X affecting deadEnd must return kind=bookkeep');
  assert.equal(hBook.tier, 'Bookkeeping');
  assert.match(hBook.hints[0].applyLabel, /^Apply \d+ ✕s?$/);
  assert.equal(hBook.hints[0].skipLabel, 'Skip to move');
  assert.doesNotMatch(hBook.hints[0].text, /\bobvious\b|blocked by a corner/i);

  const hSkip = computeHint(P1, m1, { autoX: false, skipBookkeep: true });
  assert.equal(hSkip.kind, 'step');
  assert.equal(hSkip.rule, 'deadEnd');
  assert.ok(hSkip.hints[0].targets.segOff.includes(deadEdge), 'deadEnd target must include dead-end edge');
  assert.equal(hSkip.hints[0].targets.segOff.includes(cornerEdge), false, 'deadEnd target must NOT include skipped corner edge');
  assert.ok(hSkip.hints[0].prereqOff && hSkip.hints[0].prereqOff.includes(cornerEdge), 'ablation must identify relied-on corner edge in prereqOff');

  // 4) SLITHER-7X7-MEDIUM-002 (4A vs 4B): shading-derived X is bookkeeping ONLY when visibly shaded
  const slMed = parseCsv(fs.readFileSync(path.join(root, 'data', 'slither-7x7-medium.csv'), 'utf8'));
  const P4 = compile(slMed[1]);
  const R4 = rate(P4);
  const s4Idx = R4.steps.findIndex((s) => s.rule === 'faceShade' && s.sets.some(([k, , v]) => k === 'e' && v === E_OFF));
  const m4Off = emptyMarks(P4);
  for (let i = 0; i < s4Idx; i++) {
    for (const [k, id, v] of R4.steps[i].sets) {
      if (k === 'e') m4Off.edges[id] = v === E_ON ? 1 : 2;
    }
  }
  for (const x of directMissingX(P4, m4Off).edges) m4Off.edges[x] = 2; // fill corner/clue X's to isolate shade X
  const m4On = { ...m4Off, edges: Uint8Array.from(m4Off.edges), faces: new Uint8Array(m4Off.faces.length), autoF: new Uint8Array(m4Off.faces.length) };
  reconcileAutoShade(P4, m4On, true);

  const h4On = computeHint(P4, m4On, { autoX: false });
  assert.equal(h4On.kind, 'bookkeep', 'visibly same-shaded border X triggers bookkeep when Auto-Shade is ON');
  const h4Off = computeHint(P4, m4Off, { autoX: false });
  assert.equal(h4Off.kind, 'step', 'unshaded board must NOT lump shading-derived X into bookkeep');
  assert.equal(h4Off.rule, 'faceShade');
  assert.ok(h4Off.hints[0].flowArrows && h4Off.hints[0].flowArrows.length >= 1, 'faceShade must emit directional flowArrows');

  // 5) SLITHER-7X7-HARD-006 step 95 (3B): shadeConnect highlights BOTH sides of choke point & omits yellow focus on target square
  const slHard7 = parseCsv(fs.readFileSync(path.join(root, 'data', 'slither-7x7-hard.csv'), 'utf8'));
  const P3b = compile(slHard7.find((r) => r.name === 'SLITHER-7X7-HARD-006'));
  const R3b = rate(P3b);
  const s3b = R3b.steps[95];
  assert.equal(s3b.rule, 'shadeConnect');
  assert.ok(s3b.info.otherFaces && s3b.info.otherFaces.length >= 1, 'Inside-split shadeConnect must populate otherFaces');
  const ex3b = explainStep(P3b, s3b);
  assert.deepEqual(ex3b.faces.focus, [], 'Full face-shading shadeConnect must omit yellow focus fill on target square');
  assert.ok(ex3b.faces.nudgeFocus && ex3b.faces.nudgeFocus.length >= 1, 'Nudge step keeps yellow nudgeFocus on target square');
  for (const f of s3b.info.otherFaces) {
    assert.ok(ex3b.faces.in.includes(f), `faces.in must include other-side anchor face ${f}`);
  }

  // 6) Board.render draws prereq-x and sf-arrow, and renderActiveHint wires bookkeep buttons + flowArrows gating
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const brd = new Board(fakeEl, {});
  brd.setPuzzle(P1);
  brd.render(m1, { clueState: [] }, hSkip.hints[0]);
  assert.ok(fakeEl.innerHTML.includes('class="prereq-x"'), 'Board.render must draw .prereq-x for prereqOff');

  const fakeEl4 = { innerHTML: '', addEventListener() {} };
  const brd4 = new Board(fakeEl4, {});
  brd4.setPuzzle(P4);
  let lastLegend = null;
  const mockToast = (_m, _t, _e, _r, _fl, _cl, lineLegend) => { lastLegend = lineLegend; };
  renderActiveHint({
    P: P4, marks: m4Off, hint: advanceHint(null, () => h4Off, { full: true }),
    analyse: () => ({ clueState: [] }), board: brd4, showToast: mockToast,
  });
  assert.ok(fakeEl4.innerHTML.includes('class="sf-arrow '), 'Board.render must draw flow arrows when chain squares are unshaded');
  assert.ok(lastLegend && (lastLegend.flowFlip || lastLegend.flowSame), 'legend must include flow arrow chips when shown');

  // When all chain squares ARE already shaded (Auto-Shade ON), flow arrows are suppressed to keep board clean
  lastLegend = null;
  renderActiveHint({
    P: P4, marks: m4On, hint: advanceHint(null, () => h4Off, { full: true }),
    analyse: () => ({ clueState: [] }), board: brd4, showToast: mockToast,
  });
  assert.equal(fakeEl4.innerHTML.includes('class="sf-arrow '), false, 'flow arrows must be suppressed when all chain squares are already shaded');

  // Bookkeeping renderActiveHint wires both Apply and Skip buttons
  let appliedBook = false;
  let skippedBook = false;
  let capturedToggle = null;
  let capturedApply = null;
  renderActiveHint({
    P: P1, marks: m1, hint: advanceHint(null, () => hBook, { full: false }),
    analyse: () => ({ clueState: [] }), board: brd,
    showToast: (_m, _t, _e, _r, _fl, _cl, _ll, toggleBtn, _ch, _an, applyBtn) => {
      capturedToggle = toggleBtn;
      capturedApply = applyBtn;
    },
    onApply: () => { appliedBook = true; },
    onSkip: () => { skippedBook = true; },
  });
  assert.equal(capturedToggle?.label, 'Skip to move');
  assert.match(capturedApply?.label || '', /^Apply \d+ ✕s?$/);
  capturedToggle.onClick();
  capturedApply.onClick();
  assert.equal(skippedBook, true);
  assert.equal(appliedBook, true);
});
