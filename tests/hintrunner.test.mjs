import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHintRunner } from '../js/hintrunner.js';
import { runHintTask } from '../js/hintworker.js';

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
