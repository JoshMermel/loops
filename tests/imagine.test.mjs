import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, parseCsv, initialState, decodeSolution, E_ON, E_OFF, E_UNKNOWN,
} from '../js/logic.js';
import { rate } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import {
  classifyImagine, minImagineCost, bestImagine, replayImagine, isFrontierEdge,
} from '../js/imagine.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const armory = parseCsv(fs.readFileSync(path.join(root, 'data', 'armory.csv'), 'utf8'));

test('classifyImagine tiers and minImagineCost lower-bound invariant hold on synthetic and real chains', () => {
  const P = compile({ name: 'cls', rows: 6, cols: 6, clues: [{ r: 1, c: 1, t: 'B' }] });
  const st = initialState(P);
  const frontEdge = P.ed[(1 * 6 + 1) * 4 + 1]; // incident to LOOP clue (1,1)
  const farEdge = P.ed[(4 * 6 + 4) * 4 + 1];   // non-frontier
  const stepAt = (r, c, rule = 'forcedExits', dir = 1) => ({ rule, sets: [['e', P.ed[(r * 6 + c) * 4 + dir], E_ON]], info: { cell: r * 6 + c } });

  // 1-step frontier local -> imagineLocal
  const cLocal = classifyImagine(P, st, frontEdge, [stepAt(1, 2)], { kind: 'stranded', cell: 1 * 6 + 2 }, false);
  assert.equal(cLocal.rule, 'imagineLocal');
  assert.ok(minImagineCost(1, false, true) <= cLocal.cost);

  // 2-step frontier connected thread -> imagineTrace
  const cTrace = classifyImagine(P, st, frontEdge, [stepAt(1, 2), stepAt(1, 3)], { kind: 'stranded', cell: 1 * 6 + 3 }, false);
  assert.equal(cTrace.rule, 'imagineTrace');
  assert.ok(minImagineCost(2, false, true) <= cTrace.cost);

  // 4 consecutive CONNECTED forcedExits along a compact channel collapse into 1 mental step -> imagineTrace (Hard)
  const cChannel = classifyImagine(P, st, frontEdge, [
    stepAt(1, 2, 'forcedExits', 1),
    stepAt(1, 3, 'forcedExits', 1),
    stepAt(1, 4, 'forcedExits', 2),
    stepAt(2, 4, 'forcedExits', 2),
  ], { kind: 'stranded', cell: 3 * 6 + 4 }, false);
  assert.equal(cChannel.rule, 'imagineTrace');
  assert.ok(minImagineCost(4, false, true) <= cChannel.cost);

  // Disconnected forcedExits shift (adjacent cells without shared vertex) -> imagineChain (Expert)
  const cDisconn = classifyImagine(P, st, frontEdge, [
    stepAt(1, 2, 'forcedExits', 2), // draws (1,2)-(2,2)
    stepAt(1, 3, 'forcedExits', 2), // shifts focus to disconnected (1,3)-(2,3)
  ], { kind: 'stranded', cell: 2 * 6 + 3 }, false);
  assert.equal(cDisconn.rule, 'imagineChain');

  // 4 distinct non-channel mental steps -> imagineChain (Expert)
  const cLong = classifyImagine(P, st, frontEdge, [
    stepAt(1, 2, 'slitherCount'), stepAt(1, 3, 'whiteStraight'), stepAt(1, 4, 'blackWall'), stepAt(2, 4, 'slitherCount'),
  ], { kind: 'stranded', cell: 2 * 6 + 4 }, false);
  assert.equal(cLong.rule, 'imagineChain');
  assert.ok(minImagineCost(4, false, true) <= cLong.cost);

  const cNonFront = classifyImagine(P, st, farEdge, [stepAt(4, 4)], { kind: 'stranded', cell: 4 * 6 + 4 }, false);
  assert.equal(cNonFront.rule, 'imagineChain');
  assert.ok(minImagineCost(1, false, false) <= cNonFront.cost);

  // Tiny 1-step + compact simple area contradiction -> imagineTrace (Hard); large/complex area contradiction -> imagineChain (Expert)
  const cAreaSimple = classifyImagine(P, st, frontEdge, [stepAt(1, 2)], { kind: 'area', subkind: 'oddEnds', ends: [1, 2, 3], area: [1, 2, 3, 4, 5] }, true);
  assert.equal(cAreaSimple.rule, 'imagineTrace');
  assert.ok(minImagineCost(1, true, true) <= cAreaSimple.cost);

  const cAreaComplex = classifyImagine(P, st, frontEdge, [stepAt(1, 2)], { kind: 'area', subkind: 'chokepoint', ckKind: 'cutVertex', cut: 7, area: new Array(20).fill(0) }, true);
  assert.equal(cAreaComplex.rule, 'imagineChain');
  assert.ok(minImagineCost(1, true, true) <= cAreaComplex.cost);
});

test('bestImagine and replayImagine produce sound deductions consistent with costCap and minImagineCost on armory puzzles', () => {
  const raw = armory.find((p) => p.rules === 'imagineChain');
  assert.ok(raw, 'expected an imagineChain puzzle in data/armory.csv');
  const P = compile({ ...raw });
  const sol = decodeSolution(P, P.solution);
  const r = rate(P);
  assert.equal(r.solved, true);
  const imgIdx = r.steps.findIndex((s) => s.rule.startsWith('imagine'));
  assert.ok(imgIdx >= 0, 'expected an imagine step during rating');

  // Reconstruct the exact state just before the first imagine step with ONLY edges (omitting UNKNOWN->LOOP bookkeeping)
  const stUnprop = initialState(P);
  for (let i = 0; i < imgIdx; i++) {
    for (const [k, idx, v] of r.steps[i].sets) {
      if (k === 'e') stUnprop.e[idx] = v;
    }
  }
  const hit = bestImagine(P, stUnprop, { costCap: Infinity });
  assert.ok(hit, 'bestImagine should find a contradiction even when UNKNOWN->LOOP bookkeeping was omitted');
  assert.equal(sol.e[hit.edge], hit.deduce, 'imagined deduction must match the unique solution');

  const isFront = isFrontierEdge(P, stUnprop, hit.edge);
  assert.ok(
    minImagineCost(hit.steps.length, hit.area, isFront) <= hit.cost,
    `minImagineCost lower bound violated on ${raw.name}`,
  );

  // Replaying the pruned chain reproduces the exact contradiction
  const rep = replayImagine(P, stUnprop, hit);
  assert.ok(rep && rep.broke, 'replayImagine must reproduce contradiction');

  // costCap strictly below hit.cost returns null; costCap above hit.cost finds an equal-or-cheaper valid hit
  assert.equal(bestImagine(P, stUnprop, { costCap: hit.cost }), null);
  const capped = bestImagine(P, stUnprop, { costCap: hit.cost + 1 });
  assert.ok(capped && capped.cost <= hit.cost);
  assert.equal(sol.e[capped.edge], capped.deduce);
  assert.equal(stUnprop.e[hit.edge], E_UNKNOWN, 'bestImagine must not mutate caller state');
  assert.ok(hit.deduce === E_ON || hit.deduce === E_OFF);
});

test('bestImagine handles Castle Wall frontier rays and ray-bound pre-filter superset cleanly', () => {
  // Reviewer-found regression: 4x5 board with 1-> at (1,0), void at (0,2), and (1,3)-(1,4) = OFF.
  // Hypothesizing (1,2)-(2,2) = OFF creates a length-2 coupled run on the 1-> ray, triggering castleRayBound contradiction;
  // propagate() must catch it so bestImagine's pre-filter never silently skips it.
  const P = compile({
    name: 'cw_img_superset',
    rows: 4,
    cols: 5,
    clues: [],
    castle: [
      { r: 1, c: 0, wall: 'B', dir: 'R', n: 1 },
      { r: 0, c: 2, wall: 'G', dir: 'D', n: 1 },
    ],
  });
  const st = initialState(P);
  const rayEdge = P.castle[0].edges[0];
  assert.equal(isFrontierEdge(P, st, rayEdge), true, 'Castle Wall ray edge must count as frontier');

  // Clear trivial dead-end edges at (0,0)-(0,1)-(1,1) and cross out (1,3)-(1,4) so the only remaining
  // deduction is (1,2)-(2,2) = ON via castleRayBound (a 2-run on {(1,1)-(1,2), (1,2)-(1,3)} cannot fit n=1).
  st.e[P.ed[(1 * 5 + 3) * 4 + 1]] = E_OFF;
  st.e[P.ed[(0 * 5 + 0) * 4 + 1]] = E_OFF;
  st.e[P.ed[(0 * 5 + 0) * 4 + 2]] = E_OFF;
  st.e[P.ed[(0 * 5 + 1) * 4 + 2]] = E_OFF;
  st.e[P.ed[(0 * 5 + 3) * 4 + 1]] = E_OFF;
  st.e[P.ed[(0 * 5 + 4) * 4 + 2]] = E_OFF;
  st.e[P.ed[(0 * 5 + 3) * 4 + 2]] = E_OFF;
  const hit = bestImagine(P, st, { costCap: Infinity });
  assert.ok(hit, 'bestImagine must not miss a hypothesis whose contradiction uses castleRayBound');
  assert.equal(hit.edge, P.ed[(1 * 5 + 2) * 4 + 2]);
  assert.equal(hit.deduce, E_ON);
});

test('pruneChain accepts strict length reductions and evalCandidates scans past rejected hits', () => {
  const raw = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'HYBRID-MIDLOOP-SLITHER-406,8,8,2:3:S2;2:4:S1;3:2:S2;3:5:S1;4:1:S1;4:3:S2;5:0:S2;5:1:S1;6:1:S1;6:2:S1;6:6:S0;0:3:MC;0:6:MH;1:5:MC;2:2:MC;4:3:MV;4:5:MC;5:6:MC;6:4:MV;6:5:MV,#6aaac6c#3aac5556aaa93953aaaac#56aac#5695##3a95#3aaac69#####39##,imagineTrace,Hard,182\n',
  )[0];
  const P = compile(raw);
  const r = rate(P);
  assert.equal(r.solved, true);
  const chain = r.steps.find((s) => s.rule === 'imagineTrace' || s.rule === 'imagineChain');
  assert.ok(chain && chain.info.steps.length <= 3, `expected pruned <=3-step imagine on HYBRID-MIDLOOP-SLITHER-406, got ${r.tier}/${r.rules}`);
});

const parseFixture = (row) => compile(parseCsv(`name,rows,cols,clues,solution,rules,tier,score\n${row}\n`)[0]);

const FIX_BLACK_253 = 'MASYU-BLACK-253,10,10,1:0:B;1:4:B;1:6:B;1:8:B;2:3:B;4:0:B;4:5:B;4:7:B;6:5:B;7:2:B;7:6:B;9:0:B;9:4:B;9:5:B;9:9:B,#####6aaac6aaac56ac556ac555#5553c5395#393a93ac56ac##6c#555#5##53a953c56a9#6c3a955###55###53aaa93aaa9,imagineTrace,Hard,69';
const FIX_EXP12_005 = 'MASYU-12X12-EXPERT-005,12,12,0:0:B;0:3:W;0:6:B;0:9:B;1:11:W;2:2:W;2:4:B;2:6:W;3:8:W;3:11:B;4:3:W;4:4:W;5:1:W;6:3:W;6:5:B;6:8:B;6:10:W;6:11:W;8:3:B;8:7:B;8:9:B;9:2:W;10:1:W;10:2:W;10:5:W;10:7:B;10:11:B;11:3:B;11:8:W,6aaac#6aac6c5###5#5##55556aa9#56c39553c###3956a93c3aac##53ac#56c#5##56c56955#3aa95555695#####53953c3aaac#3ac3c56c##5###5#5553aa9#6a9#393aaaaa9##,imagineChain,Expert,328';
const FIX_MID_SL_253 = 'HYBRID-MIDLOOP-SLITHER-253,8,8,0:3:S3;1:6:S1;2:6:S1;3:4:S3;4:0:S0;4:1:S3;4:3:S0;4:5:S0;6:2:S1;1:1:MC;1:2:MV;2:5:MC;3:2:MH;4:7:MV;5:4:MV;6:7:MV,#6c6c6c##555555#6955555#3c39555##3c#393c#69#6c69#3aa953c#####3a9,imagineTrace,Hard,46';
const FIX_ALLGRAY_446 = 'MASYU-ALLGRAY-446,8,8,0:1:G;0:4:G;1:2:G;2:7:G;3:0:G;3:2:G;3:4:G;3:5:G;4:4:G;4:7:G;6:1:G;6:6:G;7:0:G;7:5:G;7:7:G,6ac6aaac3c556c#5693953a956ac3aac55#3aac555####5553ac6a953aa93aa9,imagineTrace,Hard,244';
const FIX_COR_SL_253 = 'HYBRID-CORRAL-SLITHER-253,8,8,0:3:S0;0:5:S0;2:2:S1;2:4:S3;4:3:S3;4:6:S1;5:6:S2;6:2:S1;0:0:K2;0:1:K3;1:6:K3;3:0:K8;4:1:K5;6:1:K4;6:5:K3,6ac#####3c3c##6c#3c3c6956a9#39#55#6ac6a93c5693c##553ac3c#39##3a9,imagineTrace,Hard,109';
const FIX_MYO_MAS_374 = 'HYBRID-MYOPIA-MASYU-374,8,8,2:3:W;3:1:W;4:3:W;4:5:B;5:1:W;6:3:W;7:1:W;0:0:AR;0:3:AUR;1:1:ARD;1:6:AUL;3:4:ARL;5:3:ARD;5:6:ARDL,##6ac6ac##3c3969###5#69#6ac3c5##3c3a93ac#5##6ac5696a9#393a9#####,imagineTrace,Hard,150';

test('bestImagine breaks equal-cost ties in favor of positive (E_ON) and clue-adjacent hypotheses', () => {
  // On MASYU-BLACK-253 (with blackBothTurnsFail disabled), F5-G5=ON and E5-F5=OFF tie on cost;
  // bestImagine must prefer the positive black-circle move (E_ON) over E_OFF.
  const P = parseFixture(FIX_BLACK_253);
  const r = rate(P, { without: ['blackBothTurnsFail'] });
  const img = r.steps.find((s) => s.rule === 'imagineTrace' || s.rule === 'imagineChain');
  assert.ok(img, 'expected imagine step on MASYU-BLACK-253 without blackBothTurnsFail');
  assert.equal(img.info.hyp, E_ON, 'tie-breaker should prefer positive E_ON hypothesis over E_OFF');
  assert.equal(img.info.deduce, E_OFF);
  assert.equal(img.info.steps[0]?.rule, 'blackExtend', 'winning hypothesis should anchor directly on black circle F5');
});

test('classifyImagine enforces 1-clue cap for Hard imagineTrace (2+ distinct clues -> Expert imagineChain)', () => {
  const P = compile({
    name: 'two_clues',
    rows: 6,
    cols: 6,
    clues: [{ r: 1, c: 1, t: 'W' }, { r: 2, c: 2, t: 'B' }],
  });
  const st = initialState(P);
  const edge = P.ed[(1 * 6 + 1) * 4 + 2]; // (1,1)-(2,1)
  const whiteStep = { rule: 'whiteStraight', sets: [['e', P.ed[(1 * 6 + 1) * 4 + 0], E_ON]], info: { cell: 1 * 6 + 1, axis: 'v' } };
  const blackStep = { rule: 'blackWall', sets: [['e', P.ed[(2 * 6 + 2) * 4 + 3], E_ON]], info: { cell: 2 * 6 + 2, dir: 3, blockedDir: 1 } };

  // Single clue + local contradiction -> Hard (or Medium)
  const oneClue = classifyImagine(P, st, edge, [whiteStep], { kind: 'stranded', cell: 2 * 6 + 1 }, false);
  assert.notEqual(oneClue.rule, 'imagineChain');

  // Two distinct clues (white (1,1) + black (2,2)) -> Expert imagineChain
  const twoClues = classifyImagine(P, st, edge, [whiteStep, blackStep], { kind: 'stranded', cell: 2 * 6 + 1 }, false);
  assert.equal(twoClues.rule, 'imagineChain');
  assert.equal(twoClues.tier, 'Expert');
});

test('named rules blackBothTurnsFail, blackStraightShade, and midNoEarlyClose fire soundly with clean explanations', () => {
  // 1. blackBothTurnsFail on MASYU-BLACK-253 (Hard, no dashed chain underneath X's)
  {
    const P = parseFixture(FIX_BLACK_253);
    const sol = decodeSolution(P, P.solution);
    const r = rate(P);
    assert.equal(r.solved, true);
    const stp = r.steps.find((s) => s.rule === 'blackBothTurnsFail');
    assert.ok(stp, 'expected blackBothTurnsFail on MASYU-BLACK-253');
    for (const [k, idx, v] of stp.sets) if (k === 'e') assert.equal(sol.e[idx], v);
    const exp = explainStep(P, stp);
    assert.equal(exp.chain.length, 0, 'blackBothTurnsFail should not draw colliding dashed orange chain');
    assert.match(exp.text, /going .* fails .*, and going .* fails/i);
  }

  // 2. blackStraightShade on MASYU-12X12-EXPERT-005 (Hard, dashed shading outlines without obscuring focus fill)
  {
    const P = parseFixture(FIX_EXP12_005);
    const sol = decodeSolution(P, P.solution);
    const r = rate(P);
    assert.equal(r.solved, true);
    const stp = r.steps.find((s) => s.rule === 'blackStraightShade');
    assert.ok(stp, 'expected blackStraightShade on MASYU-12X12-EXPERT-005');
    for (const [k, idx, v] of stp.sets) if (k === 'e') assert.equal(sol.e[idx], v);
    const exp = explainStep(P, stp);
    assert.ok(exp.faces && (exp.faces.in.length > 0 || exp.faces.out.length > 0), 'should highlight matching shaded squares');
    assert.equal(exp.faces.focus.length, 0, 'should not obscure shading with yellow focus fill');
  }

  // 3. midNoEarlyClose on HYBRID-MIDLOOP-SLITHER-253 (Medium, symmetric X's, clean mini-loop wording)
  {
    const P = parseFixture(FIX_MID_SL_253);
    const sol = decodeSolution(P, P.solution);
    const r = rate(P);
    assert.equal(r.solved, true);
    const stp = r.steps.find((s) => s.rule === 'midNoEarlyClose');
    assert.ok(stp, 'expected midNoEarlyClose on HYBRID-MIDLOOP-SLITHER-253');
    for (const [k, idx, v] of stp.sets) if (k === 'e') assert.equal(sol.e[idx], v);
    assert.equal(stp.sets.filter(([k, , v]) => k === 'e' && v === E_OFF).length, 2, 'should cross out both symmetric sides');
    const exp = explainStep(P, stp);
    assert.match(exp.text, /Mid-loop dot/i);
    assert.match(exp.text, /separate mini-loop/i);
  }
});

test('atomic imagine explanations: forced-black gray framing, Slitherlink 3 lead-in, Myopia problem square, and explicit subjects', () => {
  const replayFixture = (row, pred) => {
    const P = parseFixture(row);
    const r = rate(P);
    assert.equal(r.solved, true);
    const idx = r.steps.findIndex(pred);
    assert.ok(idx >= 0, `expected matching step on ${P.name}`);
    const st = initialState(P);
    for (let i = 0; i < idx; i++) {
      for (const [k, x, v] of r.steps[i].sets) {
        if (k === 'e') st.e[x] = v;
        else if (k === 'c') st.cell[x] = v;
        else if (k === 'g') st.clue[x] = v;
      }
    }
    return { P, step: r.steps[idx], exp: explainStep(P, r.steps[idx], st) };
  };

  // Gray circle with forced black direction frames as "is black (so it must go two cells ...)"
  {
    const { exp } = replayFixture(FIX_ALLGRAY_446, (s) => s.rule === 'imagineTrace');
    assert.match(exp.text, /gray circle at A4 is black \(so it must go two cells right\)/);
    assert.match(exp.text, /So the gray circle at A4 cannot be black/);
  }

  // Slitherlink 3 atomic lead-in names unused side and repeats subject in conclusion
  {
    const { exp } = replayFixture(FIX_COR_SL_253, (s) => s.rule === 'imagineTrace');
    assert.match(exp.text, /Imagine the unused side of the highlighted 3 is its top side/);
    assert.match(exp.text, /So the highlighted 3 must use its top side/);
  }

  // Myopia contradiction in Expert 2-clue chain highlights problem square and repeats subject in conclusion
  {
    const { step, exp } = replayFixture(FIX_MYO_MAS_374, (s) => s.rule === 'imagineChain');
    assert.equal(step.tier, 'Expert');
    assert.ok(exp.faces && exp.faces.problem && exp.faces.problem.length > 0, 'should hatch broken Myopia square');
    assert.match(exp.text, /Myopia arrows at B2–C3/);
    assert.match(exp.text, /So the white circle at D3 must go vertically/);
  }

  // Symmetric E_ON chokepoint with same-path trapped mini-loop wording (no "chokepoint" jargon)
  {
    const raw = parseCsv(
      'name,rows,cols,clues,solution,rules,tier,score\n'
      + 'CHOK_EON,7,7,0:1:MC;1:6:MV;2:2:MH;3:0:MC;3:1:MC;3:5:MH;4:3:MV;4:4:MV;5:4:MH;6:3:MC,6ac6aac5#396c556aa95555###3953c6c6c5#393953aaaaa9,parityPocket,Hard,294\n',
    )[0];
    const P = compile(raw);
    const r = rate(P);
    const idx = r.steps.findIndex((s) => s.rule === 'chokepoint' && s.info.hyp === E_ON);
    assert.ok(idx >= 0, 'expected symmetric E_ON chokepoint step');
    const st = initialState(P);
    for (let i = 0; i < idx; i++) {
      for (const [k, x, v] of r.steps[i].sets) {
        if (k === 'e') st.e[x] = v;
        else if (k === 'c') st.cell[x] = v;
        else if (k === 'g') st.clue[x] = v;
      }
    }
    const exp = explainStep(P, r.steps[idx], st);
    assert.equal(r.steps[idx].tier, 'Hard');
    assert.match(exp.text, /traps .* behind .* forcing a mini-loop/i);
    assert.doesNotMatch(exp.text, /chokepoint/i);
  }
});

test('areaContradiction faceSplit stays strictly Expert imagineChain (>=98) and explains cleanly', async () => {
  const { hasFaceSplit, findFaceSplitDetail } = await import('../js/dual_solver.js');
  const { areaContradiction, areaContradictionDetail } = await import('../js/topology.js');
  const { FACE_IN, FACE_OUT } = await import('../js/constants.js');

  // 1. splitIn & trapOut detection via hasFaceSplit / areaContradictionDetail
  const P = compile({ name: 'fs_unit', rows: 4, cols: 4, clues: [] });
  const st = initialState(P);
  st.face = new Uint8Array(9);
  // Row 1 completely Outside -> splits Inside (0,0) from Inside (2,0)
  st.face[0] = FACE_IN;
  st.face[6] = FACE_IN;
  st.face[3] = FACE_OUT;
  st.face[4] = FACE_OUT;
  st.face[5] = FACE_OUT;
  assert.equal(hasFaceSplit(P, st), true);
  assert.equal(areaContradiction(P, st), true);
  const det = areaContradictionDetail(P, st);
  assert.equal(det.subkind, 'faceSplit');
  assert.equal(det.reason, 'splitIn');
  assert.equal(findFaceSplitDetail(P, st).reason, 'splitIn');

  // 2. classifyImagine strictly prices faceSplit as Expert imagineChain (>= 98), NEVER Hard imagineTrace
  const cl = classifyImagine(P, st, P.ed[0 * 4 + 1], E_ON, [{ rule: 'whiteStraight', sets: [['e', P.ed[1 * 4 + 1], E_ON]], info: { cell: 1 } }], true, -1, det);
  assert.equal(cl.rule, 'imagineChain');
  assert.equal(cl.tier, 'Expert');
  assert.ok(cl.cost >= 98, `expected cost >= 98, got ${cl.cost}`);

  // 3. explainStep produces clean splitIn / trapOut copy with problemFaces hatched
  const exp = explainStep(P, {
    rule: 'imagineChain', tier: 'Expert', weight: 98,
    sets: [['e', P.ed[0 * 4 + 1], E_OFF]],
    info: { edge: P.ed[0 * 4 + 1], hyp: E_ON, deduce: E_OFF, area: true, broke: det, steps: [] },
  }, initialState(P));
  assert.match(exp.text, /Inside shading is split into disconnected regions/);
  assert.ok(exp.faces && exp.faces.problem && exp.faces.problem.length > 0);
});

test('checkFaceSplit oneHop is strictly 1-hop and order-independent (no 2-hop leak across tempEdges)', async () => {
  const { checkFaceSplit } = await import('../js/dual_solver.js');
  const { FACE_IN, FACE_OUT } = await import('../js/constants.js');

  // 4x5 vertices -> 3x4 faces (rows 0..2, cols 0..3).
  // Put two FACE_IN anchors at (0,2) and (2,2), and FACE_OUT at (1,0) and (1,3).
  // Suppose row 1 has FACE_OUT at (1,0), blank at (1,1) and (1,2), and FACE_OUT at (1,3).
  // Two vertical tempEdges in row 1: e1 between (1,0)-(1,1) = E_OFF, and e2 between (1,1)-(1,2) = E_OFF.
  // Under strictly 1-hop propagation from (1,0)=OUT, ONLY (1,1) turns OUT; (1,2) stays blank (2 hops away!),
  // so Inside (0,2) and (2,2) stay connected through blank (1,2).
  // Mirror test (1,3)=OUT with tempEdges (1,3)-(1,2)=E_OFF and (1,2)-(1,1)=E_OFF must agree identically!
  const P = compile({ name: 'onehop_sym', rows: 4, cols: 5, clues: [] });
  const vEdge = (r, c) => 2 * (r * P.cols + c) + 1;

  const stLR = initialState(P);
  stLR.face = new Uint8Array(12);
  stLR.face[0 * 4 + 2] = FACE_IN;
  stLR.face[2 * 4 + 2] = FACE_IN;
  stLR.face[1 * 4 + 0] = FACE_OUT;
  stLR.face[1 * 4 + 3] = FACE_OUT;
  // Also block (1,0) and (1,3) so only (1,1) and (1,2) bridge row 1
  const tempLR = new Map([
    [vEdge(1, 1), E_OFF], // between (1,0) and (1,1)
    [vEdge(1, 2), E_OFF], // between (1,1) and (1,2)
  ]);
  const resLR = checkFaceSplit(P, stLR, { tempEdges: tempLR, flood: 'oneHop' });

  // Mirror: anchor IN at col 1, OUT at (1,3) and (1,0), tempEdges from right to left
  const stRL = initialState(P);
  stRL.face = new Uint8Array(12);
  stRL.face[0 * 4 + 1] = FACE_IN;
  stRL.face[2 * 4 + 1] = FACE_IN;
  stRL.face[1 * 4 + 0] = FACE_OUT;
  stRL.face[1 * 4 + 3] = FACE_OUT;
  const tempRL = new Map([
    [vEdge(1, 3), E_OFF], // between (1,2) and (1,3)
    [vEdge(1, 2), E_OFF], // between (1,1) and (1,2)
  ]);
  const resRL = checkFaceSplit(P, stRL, { tempEdges: tempRL, flood: 'oneHop' });

  assert.equal(resLR, null, 'left-to-right oneHop must NOT chain 2 hops across tempEdges');
  assert.equal(resRL, null, 'right-to-left oneHop must NOT chain 2 hops across tempEdges');
  // By contrast, flood: 'full' DOES chain 2 hops and splits Inside in both directions
  assert.equal(checkFaceSplit(P, stLR, { tempEdges: tempLR, flood: 'full' })?.reason, 'splitIn');
  assert.equal(checkFaceSplit(P, stRL, { tempEdges: tempRL, flood: 'full' })?.reason, 'splitIn');
});
