import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, solve, parseCsv, isSolved, decodeSolution } from '../js/logic.js';
import { rate } from '../js/rating.js';
import {
  BUILDER_DEFAULTS,
  MAX_BUILDER_DIM,
  sizeCapsFor,
  normalizeRecipe,
  validateRecipe,
  activeElementsOf,
  describeRecipe,
  recipeMatchesPuzzle,
  generateCustomPuzzle,
} from '../js/gen/custom.js';
import { runGenTask } from '../js/genworker.js';
import { makeGenRunner } from '../js/genrunner.js';
import { hasSecondSolution, makeRng } from '../js/gen/core.js';

// Give seeded generator smoke tests generous wall-clock headroom (especially on shared CI VMs);
// actual speed benchmarks live in tools/bench.mjs.
const GEN_BUDGET = process.env.CI ? 30000 : 12000;

test('normalizeRecipe enforces mutual exclusions, large-board caps, legacy cleanup, and bounds', () => {
  const r1 = normalizeRecipe({ rows: 10, cols: 2, regions: 'detour', symmetry: 'rot180', swiss: true, castle: 'mixed', fullBoard: false });
  assert.equal(r1.rows, 10);
  assert.equal(r1.cols, 5);
  assert.equal(r1.regions, undefined, 'Legacy regions field is dropped cleanly');
  assert.equal(r1.swiss, false, 'Castle Wall disables swiss');

  const rBig = normalizeRecipe({ rows: 99, cols: 16, fullBoard: true, targetTier: 'Expert' });
  assert.equal(rBig.rows, MAX_BUILDER_DIM);
  assert.equal(rBig.cols, 16);
  assert.equal(rBig.fullBoard, false, 'Large boards disable fullBoard');
  assert.equal(rBig.targetTier, 'Medium', 'Boards > 16x16 cap difficulty to Medium');

  const rLarge = normalizeRecipe({ rows: 14, cols: 14, targetTier: 'Expert', fullBoard: true });
  assert.equal(rLarge.targetTier, 'Hard', 'Boards 13..16 cap difficulty to Hard');
  assert.equal(rLarge.fullBoard, false);
  assert.deepEqual(sizeCapsFor(12, 12), { isLarge: false, isHuge: false, maxTier: 'Expert' });
  assert.deepEqual(sizeCapsFor(16, 16), { isLarge: true, isHuge: false, maxTier: 'Hard' });
  assert.deepEqual(sizeCapsFor(20, 20), { isLarge: true, isHuge: true, maxTier: 'Medium' });

  const r2 = normalizeRecipe({ rows: 6, cols: 8, symmetry: 'transpose' });
  assert.equal(r2.symmetry, 'rot180', 'Diagonal symmetry falls back to rot180 on non-square board');

  const r3 = normalizeRecipe({ castle: 'white', swiss: true });
  assert.equal(r3.swiss, false, 'Castle Wall disables swiss');

  const r4 = normalizeRecipe({ circle: 'masyu', circleSub: 'unnumbered', circleMix: 0.99 });
  assert.equal(r4.masyu, 'wb', 'Legacy circle:masyu migrates to masyu field with valid default');
  assert.equal(r4.geradeweg, false);
  assert.equal(r4.shingoki, 'none');
  assert.equal(r4.balance, 'none');
  assert.equal(r4.circleMix, 0.85, 'circleMix clamped to 0.85');
  assert.equal(normalizeRecipe({ circleMix: 'bad' }).circleMix, 0.5, 'non-numeric circleMix falls back to 0.5');

  const r5 = normalizeRecipe({ masyu: 'wb', balance: 'unnumbered', shingoki: 'black', geradeweg: true });
  assert.equal(r5.masyu, 'wb');
  assert.equal(r5.geradeweg, true);
  assert.equal(r5.shingoki, 'black');
  assert.equal(r5.balance, 'unnumbered', 'All 4 vertex clue shapes combine freely, including unnumbered balance + masyu');
});

test('validateRecipe rejects empty recipes, odd full-board grids, vslither+fullBoard, and solo crosses', () => {
  const emptyErr = validateRecipe({ circle: 'none', midloop: false, slither: false });
  assert.ok(emptyErr && emptyErr.length > 0);

  const oddFullErr = validateRecipe({ rows: 7, cols: 7, circle: 'masyu', fullBoard: true });
  assert.ok(oddFullErr && oddFullErr.includes('even'));

  const vslFullErr = validateRecipe({ rows: 8, cols: 8, masyu: 'none', vslither: true, fullBoard: true });
  assert.ok(vslFullErr && vslFullErr.includes('Vertex Slitherlink'));

  const soloCrossErr = validateRecipe({ rows: 8, cols: 8, masyu: 'none', givens: 'crosses', fullBoard: false });
  assert.ok(soloCrossErr && soloCrossErr.includes('×-only'));

  // Crosses are valid with fullBoard or alongside another clue element
  assert.equal(validateRecipe({ rows: 8, cols: 8, masyu: 'none', givens: 'crosses', fullBoard: true }), null);
  assert.equal(validateRecipe({ rows: 8, cols: 8, masyu: 'wb', givens: 'crosses', fullBoard: false }), null);
  assert.equal(validateRecipe(BUILDER_DEFAULTS), null);
});

test('activeElementsOf and describeRecipe summarize recipes cleanly', () => {
  const rec = { rows: 7, cols: 7, circle: 'shingoki', slither: true, symmetry: 'any' };
  assert.deepEqual(activeElementsOf(normalizeRecipe(rec)), ['shingoki', 'slither']);
  const desc = describeRecipe(rec);
  assert.match(desc, /7×7/);
  assert.match(desc, /Shingoki/);
  assert.match(desc, /Slitherlink/);
  assert.match(desc, /Symmetric/);
  assert.match(describeRecipe({ rows: 6, cols: 6, masyu: 'wb', uchisoto: true }), /Sheep & Wolves/);
  assert.match(describeRecipe({ rows: 6, cols: 6, masyu: 'none', uchisoto: true, fullBoard: true }), /Uchisoto/);
});

test('generateCustomPuzzle produces unique rated puzzles for novel multi-element combos', () => {
  const combos = [
    { rows: 7, cols: 7, circle: 'shingoki', slither: true, targetTier: 'Medium', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, circle: 'geradeweg', corral: 'in', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 6, cols: 6, circle: 'masyu', uchisoto: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, circle: 'none', slither: true, myopia: 'ties', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 6, cols: 6, circle: 'none', fullBoard: true, givens: 'both', symmetry: 'any', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 6, cols: 6, circle: 'geradeweg', swiss: true, symmetry: 'rot180', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 8, cols: 8, circle: 'geradeweg', swiss: true, symmetry: 'transpose', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, circle: 'geradeweg', castle: 'mixed', symmetry: 'transpose', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'wb', geradeweg: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'wb', shingoki: 'wb', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'wb', balance: 'unnumbered', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, shingoki: 'wb', balance: 'wb', targetTier: 'Any', budgetMs: GEN_BUDGET },
  ];
  for (let i = 0; i < combos.length; i++) {
    const res = generateCustomPuzzle(combos[i], { seed: 2026 + i * 19 });
    assert.equal(res.error, null);
    assert.ok(res.puzzle, `combo #${i} should generate a puzzle`);
    const ex = solve(res.puzzle, { limit: 2, maxNodes: 200000 });
    assert.equal(ex.exceeded, false);
    assert.equal(ex.count, 1, `combo #${i} must have a unique solution`);
    const rt = rate(res.puzzle);
    assert.equal(rt.tier, res.puzzle.tier, `combo #${i} stored tier matches live rate()`);
    if (combos[i].masyu && combos[i].masyu !== 'none') assert.ok(res.puzzle.clues.length > 0, `combo #${i} keeps Masyu`);
    if (combos[i].geradeweg) assert.ok(res.puzzle.geradeweg.length > 0, `combo #${i} keeps Geradeweg`);
    if (combos[i].shingoki && combos[i].shingoki !== 'none') assert.ok(res.puzzle.shingoki.length > 0, `combo #${i} keeps Shingoki`);
    if (combos[i].balance && combos[i].balance !== 'none') assert.ok(res.puzzle.balance.length > 0, `combo #${i} keeps Balance Loop`);
    if (combos[i].uchisoto) assert.ok(res.puzzle.inout && res.puzzle.inout.length > 0, `combo #${i} keeps Sheep & Wolves`);
    if (combos[i].swiss) {
      assert.ok(res.puzzle.voids && res.puzzle.voids.length >= 2, `combo #${i} swiss has voids`);
      for (const v of res.puzzle.voids) {
        assert.ok(v.r > 0 && v.r < res.puzzle.rows - 1 && v.c > 0 && v.c < res.puzzle.cols - 1,
          `combo #${i} swiss void (${v.r},${v.c}) must be strictly interior`);
      }
    }
  }
});

test('runGenTask round-trips generated puzzles cleanly through CSV', () => {
  const res = runGenTask({
    recipe: { rows: 7, cols: 7, circle: 'masyu', midloop: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    seed: 777,
  });
  assert.equal(res.error, null);
  assert.ok(res.csv);
  const parsed = parseCsv(res.csv);
  assert.equal(parsed.length, 1);
  const P = compile(parsed[0]);
  assert.equal(P.tier, res.tier);
  assert.ok(P.clues.length > 0 && P.midloop.length > 0);
  const sol = decodeSolution(P, P.solution);
  assert.equal(isSolved(P, sol.e), true);
  assert.equal(solve(P, { limit: 2, maxNodes: 100000 }).count, 1);
});

test('makeGenRunner streams progress, supports cancellation, and falls back when worker fails', async () => {
  // 1. Worker progress + completion
  const listeners = [];
  let terminated = 0;
  const fakeWorker = {
    postMessage(msg) {
      queueMicrotask(() => {
        this.onmessage?.({ data: { id: msg.id, type: 'progress', progress: { attempt: 2, bestTier: 'Hard', elapsedMs: 120 } } });
        this.onmessage?.({ data: { id: msg.id, type: 'done', result: { csv: 'ok', exact: true, tier: 'Hard' } } });
      });
    },
    terminate() { terminated++; },
  };
  const runner = makeGenRunner({ createWorker: () => fakeWorker, runHere: () => { throw new Error('unused'); } });
  const gotProgress = [];
  const res = await new Promise((resolve, reject) => {
    runner.run({ recipe: BUILDER_DEFAULTS }, {
      onProgress: (p) => gotProgress.push(p),
      done: (err, r) => (err ? reject(err) : resolve(r)),
    });
  });
  assert.equal(gotProgress.length, 1);
  assert.equal(gotProgress[0].bestTier, 'Hard');
  assert.equal(res.tier, 'Hard');

  // 2. Cancel terminates worker and suppresses callback
  let callbackCalled = false;
  const slowWorker = {
    postMessage() {},
    terminate() { terminated++; },
  };
  const cancelRunner = makeGenRunner({ createWorker: () => slowWorker, runHere: () => ({}) });
  cancelRunner.run({ recipe: BUILDER_DEFAULTS }, { done: () => { callbackCalled = true; } });
  assert.equal(cancelRunner.busy, true);
  cancelRunner.cancel();
  assert.equal(cancelRunner.busy, false);
  assert.equal(terminated, 1);
  assert.equal(callbackCalled, false);

  // 3. Fallback to runHere when createWorker throws
  const fbRunner = makeGenRunner({
    createWorker: () => { throw new Error('no worker'); },
    runHere: (_task, onP) => { onP?.({ attempt: 1, bestTier: null, elapsedMs: 5 }); return { exact: true, tier: 'Medium' }; },
  });
  const fbProgress = [];
  const fbRes = await new Promise((resolve, reject) => {
    fbRunner.run({ recipe: BUILDER_DEFAULTS }, {
      onProgress: (p) => fbProgress.push(p),
      done: (err, r) => (err ? reject(err) : resolve(r)),
    });
  });
  assert.equal(fbProgress.length, 1);
  assert.equal(fbRes.tier, 'Medium');
  assert.equal(listeners.length, 0);
});

test('hasSecondSolution local-detour fast path proves non-uniqueness without search timeout', () => {
  // Large 16x16 board with a single Masyu circle and a known simple rectangle loop has trivial 1-face detours
  const P = compile({ name: 'detour16', rows: 16, cols: 16, clues: [{ r: 2, c: 2, t: 'B' }] });
  const sol = solve(P, { limit: 1, maxNodes: 50000 }).solutions[0];
  assert.ok(sol, 'expected at least one solution on 16x16');
  // Even with maxNodes=1 (which would fail backtracking), knownSolE finds a 1-face detour immediately
  assert.equal(hasSecondSolution(P, makeRng(1), 1, sol.e), true);
});

test('generateCustomPuzzle preserves requested sub-options in mixed recipes and generates 10x10 Castle Wall All White', () => {
  const mixedRecipes = [
    { rows: 8, cols: 8, masyu: 'none', corral: 'inout', midloop: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 8, cols: 8, masyu: 'wb', midloop: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 8, cols: 8, masyu: 'gray', slither: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', slither: true, givens: 'both', targetTier: 'Any', budgetMs: GEN_BUDGET },
  ];
  for (let i = 0; i < mixedRecipes.length; i++) {
    const nr = normalizeRecipe(mixedRecipes[i]);
    const res = generateCustomPuzzle(nr, { seed: 910 + i * 17 });
    assert.ok(res.puzzle, `mixed recipe #${i} should generate a puzzle`);
    assert.equal(res.exact, true, `mixed recipe #${i} should satisfy all sub-options as exact`);
    assert.equal(recipeMatchesPuzzle(nr, res.puzzle), true, `mixed recipe #${i} must keep every requested sub-option`);
  }

  const cw = generateCustomPuzzle({ rows: 10, cols: 10, masyu: 'none', castle: 'white', targetTier: 'Any', budgetMs: GEN_BUDGET }, { seed: 301 });
  assert.ok(cw.puzzle, '10x10 Castle Wall All White should generate a puzzle');
  assert.equal(cw.exact, true);
  assert.ok(cw.puzzle.castle.length > 0 && cw.puzzle.castle.every((c) => c.wall === 'W'));
});

test('custom generator supports new sub-styles (Slitherlink Odd/No 3s, Shingoki Gray, Corral Gray Mixed, Mid-loop Even/Odd, Vertex Slitherlink)', () => {
  // Backward-compat booleans normalize cleanly
  assert.equal(normalizeRecipe({ slither: true }).slither, 'standard');
  assert.equal(normalizeRecipe({ slither: false }).slither, 'none');
  assert.equal(normalizeRecipe({ midloop: true }).midloop, 'both');
  assert.equal(normalizeRecipe({ midloop: false }).midloop, 'none');

  const cases = [
    { rows: 7, cols: 7, masyu: 'none', slither: 'odd', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', slither: 'no3', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', shingoki: 'allgray', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', corral: 'inout-gray', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', midloop: 'even', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', vslither: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', switchback: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'none', turncoat: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
    { rows: 7, cols: 7, masyu: 'wb', vslither: true, targetTier: 'Any', budgetMs: GEN_BUDGET },
  ];
  for (let i = 0; i < cases.length; i++) {
    const nr = normalizeRecipe(cases[i]);
    const res = generateCustomPuzzle(nr, { seed: 1200 + i * 29 });
    assert.ok(res.puzzle, `new builder style #${i} (${describeRecipe(nr)}) should generate a puzzle`);
    assert.equal(res.exact, true, `new builder style #${i} (${describeRecipe(nr)}) should be exact`);
    assert.equal(recipeMatchesPuzzle(nr, res.puzzle), true, `new builder style #${i} must satisfy recipeMatchesPuzzle`);
  }
});

test('custom generator produces unique, balanced Turncoat vertex and face hybrids (including symmetry)', () => {
  const cases = [
    { rows: 8, cols: 8, masyu: 'wb', turncoat: true, targetTier: 'Medium', budgetMs: GEN_BUDGET },
    { rows: 8, cols: 8, masyu: 'none', switchback: true, turncoat: true, targetTier: 'Medium', budgetMs: GEN_BUDGET },
    { rows: 8, cols: 8, masyu: 'none', slither: 'standard', turncoat: true, targetTier: 'Medium', budgetMs: GEN_BUDGET },
    { rows: 8, cols: 8, masyu: 'wb', turncoat: true, symmetry: 'rot180', targetTier: 'Any', budgetMs: GEN_BUDGET },
  ];
  for (let i = 0; i < cases.length; i++) {
    const nr = normalizeRecipe(cases[i]);
    const res = generateCustomPuzzle(nr, { seed: 4242 + i * 37 });
    assert.equal(res.error, null);
    assert.ok(res.puzzle, `Turncoat hybrid #${i} (${describeRecipe(nr)}) should generate a puzzle`);
    assert.equal(res.exact, true, `Turncoat hybrid #${i} (${describeRecipe(nr)}) should be exact`);
    assert.equal(recipeMatchesPuzzle(nr, res.puzzle), true, `Turncoat hybrid #${i} must match recipe`);
    const ex = solve(res.puzzle, { limit: 2, maxNodes: 150000 });
    assert.equal(ex.exceeded, false);
    assert.equal(ex.count, 1, `Turncoat hybrid #${i} must be unique`);
    const rt = rate(res.puzzle);
    assert.equal(rt.tier, res.puzzle.tier, `Turncoat hybrid #${i} tier matches live rate()`);
  }
});

test('custom generator finishes slow builtins like balance-unnumbered and keeps mixed-size hybrids balanced', () => {
  // Slow builtin style must not get truncated mid-prune by an overly tight burstMs slice
  const bal = generateCustomPuzzle(
    { rows: 8, cols: 8, masyu: 'none', balance: 'unnumbered', targetTier: 'Any', budgetMs: GEN_BUDGET },
    { seed: 174 },
  );
  assert.equal(bal.error, null);
  assert.ok(bal.puzzle, 'balance:unnumbered should succeed within budget');
  assert.equal(bal.exact, true);
  assert.equal(solve(bal.puzzle, { limit: 2, maxNodes: 150000 }).count, 1);

  // Oversized pools (face clues / givens) paired with smaller vertex pools must prune in balance
  const pairs = [
    {
      label: 'geradeweg + vslither',
      recipe: { rows: 8, cols: 8, masyu: 'none', geradeweg: true, vslither: true, targetTier: 'Medium', budgetMs: GEN_BUDGET },
      counts: (P) => [P.geradeweg.length, P.vslither.length],
    },
    {
      label: 'balance + uchisoto',
      recipe: { rows: 8, cols: 8, masyu: 'none', balance: 'wb', uchisoto: true, targetTier: 'Medium', budgetMs: GEN_BUDGET },
      counts: (P) => [P.balance.length, P.inout.length],
    },
    {
      label: 'shingoki + corral',
      recipe: { rows: 8, cols: 8, masyu: 'none', shingoki: 'wb', corral: 'in', targetTier: 'Medium', budgetMs: GEN_BUDGET },
      counts: (P) => [P.shingoki.length, P.corral.length],
    },
    {
      label: 'slither + givens',
      recipe: { rows: 8, cols: 8, masyu: 'none', slither: 'standard', givens: 'both', targetTier: 'Medium', budgetMs: GEN_BUDGET },
      counts: (P) => [P.slither.length, P.givens.length],
    },
  ];
  for (let i = 0; i < pairs.length; i++) {
    const { label, recipe, counts } = pairs[i];
    const res = generateCustomPuzzle(recipe, { seed: 5150 + i * 29 });
    assert.equal(res.error, null, `${label} error`);
    assert.ok(res.puzzle, `${label} should generate a puzzle`);
    assert.equal(res.exact, true, `${label} should be exact`);
    const [a, b] = counts(res.puzzle);
    assert.ok(Math.min(a, b) >= 3, `${label} should stay balanced (got ${a} vs ${b})`);
  }
});
