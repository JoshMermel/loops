import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHintRunner } from '../js/hintrunner.js';
import { runHintTask } from '../js/hintworker.js';
import { compile, parseCsv, puzzleHash, symmetryKey } from '../js/logic.js';
import { computeHint, formatCheckResult, serializePuzzleForWorker, cloneMarksForWorker } from '../js/hintstep.js';
import { detectSymmetries } from '../js/symmetry.js';
import { emptyMarks } from '../js/session.js';
import { reconcileAutoX } from '../js/marks.js';

test('makeHintRunner delivers results asynchronously and cancels stale workers cleanly', async () => {
  const events = [];
  const fakeWorkers = [];
  const runner = makeHintRunner({
    createWorker() {
      const w = {
        terminated: false,
        postMessage(msg) {
          events.push({ type: 'post', id: msg.id });
        },
        terminate() {
          w.terminated = true;
          events.push({ type: 'terminate' });
        },
      };
      fakeWorkers.push(w);
      return w;
    },
    runHere(task) {
      return { fromHere: task };
    },
  });

  let got1 = null;
  runner.run({ n: 1 }, (err, res) => { got1 = { err, res }; });
  assert.equal(runner.busy, true);
  runner.cancel();
  assert.equal(runner.busy, false);
  assert.equal(fakeWorkers[0].terminated, true);
  assert.equal(got1, null);

  let got2 = null;
  runner.run({ n: 2 }, (err, res) => { got2 = { err, res }; });
  assert.equal(runner.busy, true);
  // Stale worker reply carrying an older job id must be ignored while job 2 is active
  fakeWorkers[1].onmessage({ data: { id: 1, result: { stale: true } } });
  assert.equal(runner.busy, true);
  assert.equal(got2, null);
  fakeWorkers[1].onmessage({ data: { id: 2, result: { ok: true } } });
  assert.equal(runner.busy, false);
  assert.deepEqual(got2, { err: null, res: { ok: true } });
});

test('makeHintRunner falls back to runHere when Worker creation throws', async () => {
  const runner = makeHintRunner({
    createWorker() { throw new Error('workers disabled'); },
    runHere(task) { return { doubled: task.v * 2 }; },
  });
  const res = await new Promise((resolve, reject) => {
    runner.run({ v: 21 }, (err, out) => (err ? reject(err) : resolve(out)));
  });
  assert.deepEqual(res, { doubled: 42 });
});

test('runHintTask compiles plain puzzle payload and computes valid hint', () => {
  const res = runHintTask({
    puzzle: {
      rows: 4,
      cols: 4,
      clues: [{ r: 0, c: 0, t: 'B' }, { r: 3, c: 3, t: 'B' }],
    },
    marks: {
      edges: new Uint8Array(24),
      autoE: new Uint8Array(24),
      faces: new Uint8Array(9),
      autoF: new Uint8Array(9),
    },
  });
  assert.equal(res.kind, 'step');
  assert.ok(res.hints.length > 0);
});

test('makeHintRunner.warm pre-boots worker & runHintTask caches compiled puzzle', () => {
  const posted = [];
  const runner = makeHintRunner({
    createWorker() { return { postMessage(msg) { posted.push(msg); }, terminate() {} }; },
    runHere() {},
  });
  runner.warm({ key: 'p1', puzzle: { rows: 4, cols: 4, clues: [] } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].task.warm, true);
  assert.equal(runner.busy, false);

  const warmRes = runHintTask({
    warm: true,
    key: 'warm-test',
    puzzle: { rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'B' }, { r: 3, c: 3, t: 'B' }] },
  });
  assert.equal(warmRes, null);
});

test('makeHintRunner recovers with a fresh worker after an idle warm() error', async () => {
  const workers = [];
  let ranHere = false;
  const runner = makeHintRunner({
    createWorker() {
      const w = {
        terminated: false,
        posted: [],
        postMessage(msg) { w.posted.push(msg); },
        terminate() { w.terminated = true; },
      };
      workers.push(w);
      return w;
    },
    runHere() {
      ranHere = true;
      return { fromHere: true };
    },
  });

  runner.warm({ key: 'p1', puzzle: { rows: 4, cols: 4, clues: [] } });
  assert.equal(workers.length, 1);
  // Idle worker dies before any Hint is requested
  workers[0].onerror?.({ preventDefault() {} });
  assert.equal(workers[0].terminated, true);

  let got = null;
  runner.run({ key: 'p1' }, (err, res) => { got = { err, res }; });
  assert.equal(workers.length, 2, 'subsequent run() should spawn a fresh worker instead of permanently falling back');
  workers[1].onmessage({ data: { id: workers[1].posted[0].id, result: { ok: true } } });
  assert.equal(ranHere, false);
  assert.deepEqual(got, { err: null, res: { ok: true } });
});

test('computeHint with maxWeight cap never leaks expensive imagineChain past Hard rules', () => {
  const P = compile(parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'SLITHER-7X7-HARD-001,8,8,0:2:S1;0:4:S3;0:6:S1;1:0:S3;1:1:S0;1:3:S3;1:4:S2;3:2:S2;3:3:S1;3:6:S3;4:0:S2;5:1:S3;5:4:S0;5:6:S2;6:2:S1;6:3:S1;6:6:S0,#6aaac##69#6a96c3c#3aa95696aac693a9#693c6c6a9#69539##69#3aaaa9##,faceSlither,Hard,40\n',
  )[0]);
  const onEdges = [
    [0, 1, 0, 2], [0, 2, 0, 3], [0, 3, 0, 4], [0, 4, 0, 5],
    [0, 1, 1, 1], [0, 5, 1, 5],
    [1, 0, 1, 1], [1, 3, 1, 4], [1, 4, 1, 5], [1, 6, 1, 7],
    [1, 0, 2, 0], [1, 3, 2, 3], [1, 6, 2, 6], [1, 7, 2, 7],
    [2, 0, 2, 1], [2, 3, 2, 4], [2, 4, 2, 5], [2, 5, 2, 6],
    [2, 1, 3, 1], [2, 7, 3, 7],
    [3, 6, 3, 7], [3, 6, 4, 6], [4, 6, 4, 7], [4, 7, 5, 7], [5, 6, 5, 7],
    [5, 2, 6, 2], [5, 6, 6, 6], [6, 1, 6, 2], [6, 5, 6, 6], [6, 5, 7, 5],
    [7, 1, 7, 2], [7, 2, 7, 3], [7, 3, 7, 4], [7, 4, 7, 5],
  ];
  const edgeId = (r1, c1, r2, c2) => (
    r1 === r2 ? 2 * (r1 * P.cols + Math.min(c1, c2)) : 2 * (Math.min(r1, r2) * P.cols + c1) + 1
  );
  const marks = {
    edges: new Uint8Array(P.numEdges),
    autoE: new Uint8Array(P.numEdges),
    faces: new Uint8Array((P.rows - 1) * (P.cols - 1)),
    autoF: new Uint8Array((P.rows - 1) * (P.cols - 1)),
  };
  for (const [r1, c1, r2, c2] of onEdges) marks.edges[edgeId(r1, c1, r2, c2)] = 1;
  reconcileAutoX(P, marks, true, { useShade: false });

  // Fast-path cap (<= 20) must return null so the worker runs Hard rules instead of falling through to imagineChain
  assert.equal(computeHint(P, marks, { maxWeight: 20 }), null);

  // Full hint (worker path) finds the Hard faceSlither step (cost 30) rather than Expert imagineChain (cost 102)
  const full = computeHint(P, marks);
  assert.equal(full.kind, 'step');
  assert.equal(full.rule, 'faceSlither');
  assert.equal(full.tier, 'Hard');
  assert.equal(full.weight, 30);
});

test('formatCheckResult distinguishes lines/X errors from shaded-square-only Inside/Outside mismatches', () => {
  assert.equal(formatCheckResult({ wrongEdges: [], wrongClues: [], wrongFaces: [], total: 0, autoTotal: 0 }), 'So far so good!');
  assert.equal(formatCheckResult({ wrongEdges: [3], wrongClues: [], wrongFaces: [], total: 1, autoTotal: 0 }), '1 mark is incorrect.');
  assert.equal(formatCheckResult({ wrongEdges: [3, 4], wrongClues: [], wrongFaces: [], total: 2, autoTotal: 0 }), '2 marks are incorrect.');
  assert.equal(
    formatCheckResult({ wrongEdges: [], wrongClues: [], wrongFaces: [1], total: 1, autoTotal: 0 }),
    'Lines & ✕ marks look good, but 1 shaded square has the wrong Inside/Outside color.',
  );
  assert.equal(
    formatCheckResult({ wrongEdges: [], wrongClues: [], wrongFaces: [1, 2], total: 2, autoTotal: 0 }),
    'Lines & ✕ marks look good, but 2 shaded squares have the wrong Inside/Outside color.',
  );
  assert.equal(
    formatCheckResult({ wrongEdges: [3], wrongClues: [], wrongFaces: [1, 2], total: 3, autoTotal: 0 }),
    '3 marks are incorrect (including 2 shaded squares).',
  );
  assert.equal(
    formatCheckResult({ wrongEdges: [], wrongClues: [], wrongFaces: [], total: 0, autoTotal: 2 }),
    'Some auto-placed marks are incorrect (check your shaded squares).',
  );
});

test('serializePuzzleForWorker and cloneMarksForWorker preserve regions, symmetries, and open-dot cell notes', () => {
  // Regression for ENTRYEXIT-8X8-453: dropping `regions` made the worker see a symmetric blank Simple Loop
  const eeRows = parseCsv(fs.readFileSync('data/entryexit-8x8.csv', 'utf8'));
  const ee453 = compile(eeRows.find((r) => r.name === 'ENTRYEXIT-8X8-453'));
  const eeWorkerP = compile(serializePuzzleForWorker(ee453));
  assert.equal(eeWorkerP.hasRegions, true);
  assert.equal(puzzleHash(eeWorkerP), puzzleHash(ee453));
  assert.equal(symmetryKey(eeWorkerP), symmetryKey(ee453));
  assert.deepEqual(detectSymmetries(eeWorkerP), []);

  // Round-trip every distinct variant family through serializePuzzleForWorker
  for (const file of [
    'data/doubleback-8x8.csv',
    'data/detour-8x8.csv',
    'data/castle-7x7-beginner.csv',
    'data/corral-7x7-beginner.csv',
    'data/geradeweg-8x8-beginner.csv',
    'data/shingoki-8x8-beginner.csv',
    'data/balance-8x8-beginner.csv',
  ]) {
    const P = compile(parseCsv(fs.readFileSync(file, 'utf8'))[0]);
    const W = compile(serializePuzzleForWorker(P));
    assert.equal(puzzleHash(W), puzzleHash(P), `${file} puzzleHash mismatch after worker serialization`);
    assert.equal(symmetryKey(W), symmetryKey(P), `${file} symmetryKey mismatch after worker serialization`);
    assert.deepEqual(
      detectSymmetries(W).map((s) => s.id),
      detectSymmetries(P).map((s) => s.id),
      `${file} symmetry mismatch after worker serialization`,
    );
  }

  // cloneMarksForWorker preserves edge/face/gray mark arrays
  const detP = compile(parseCsv(fs.readFileSync('data/detour-8x8.csv', 'utf8'))[0]);
  const m = emptyMarks(detP);
  m.edges[0] = 1;
  const cm = cloneMarksForWorker(m);
  assert.ok(cm.edges && cm.edges.length === detP.numEdges);
  assert.equal(cm.edges[0], 1);
});
