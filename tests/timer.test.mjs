import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, persistProgress, exportProgress, importProgress } from '../js/storage.js';
import { KEY_SOLVED, KEY_SOLVE_TIMES, KEY_ELAPSED_TIMES } from '../js/storage_keys.js';
import { formatDuration, sanitizeTimeMap, mergeSolveTimeMaps, createSolveTimer } from '../js/timer.js';

function memStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return createStore({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
  });
}

function makeFakeClock(startMs = 1_000_000) {
  let t = startMs;
  let nextId = 1;
  const intervals = new Map();
  return {
    now: () => t,
    advance(ms) { t += ms; },
    tickAll() { for (const fn of [...intervals.values()]) fn(); },
    intervalCount: () => intervals.size,
    setIntervalFn: (fn) => {
      const id = nextId++;
      intervals.set(id, fn);
      return id;
    },
    clearIntervalFn: (id) => { intervals.delete(id); },
  };
}

test('formatDuration, sanitizeTimeMap, and mergeSolveTimeMaps handle edge values cleanly', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(-5), '00:00');
  assert.equal(formatDuration(NaN), '00:00');
  assert.equal(formatDuration(9), '00:09');
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(3599), '59:59');
  assert.equal(formatDuration(3600), '01:00:00');
  assert.equal(formatDuration(3661.9), '01:01:01');

  assert.deepEqual(
    sanitizeTimeMap({ a: 12.8, b: 0, c: -3, d: 'bad', '': 5 }, { positiveOnly: true }),
    { a: 12 },
  );
  assert.deepEqual(
    sanitizeTimeMap({ a: 12.8, b: 0, c: -3 }, { positiveOnly: false }),
    { a: 12, b: 0 },
  );
  assert.deepEqual(
    mergeSolveTimeMaps({ a: 50, b: 20 }, { a: 30, b: 40, c: 15, d: 0 }),
    { a: 30, b: 20, c: 15 },
  );
});

test('createSolveTimer stays paused on browse, tracks accurately while hidden without ticking, and pauses in background', () => {
  const store = memStore();
  const clock = makeFakeClock();
  const displays = [];
  const timer = createSolveTimer({
    store,
    persistProgress: (k, v) => persistProgress(store, k, v),
    visible: false,
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    onDisplay: (d) => displays.push(d),
  });

  // Opening an unsolved puzzle never starts the timer
  timer.openPuzzle('hashA', { solved: false });
  assert.equal(timer.isRunning(), false);
  assert.equal(clock.intervalCount(), 0);
  clock.advance(10_000);
  assert.equal(timer.currentElapsed(), 0);

  // First real move starts counting, still with 0 intervals because hidden
  assert.equal(timer.startIfNeeded(), true);
  assert.equal(timer.isRunning(), true);
  assert.equal(clock.intervalCount(), 0);
  clock.advance(45_000);
  assert.equal(timer.currentElapsed(), 45);

  // Turning Show timer ON immediately renders 00:45 and starts ticking
  timer.setVisible(true);
  assert.equal(displays.at(-1).text, '00:45');
  assert.equal(displays.at(-1).visible, true);
  assert.equal(clock.intervalCount(), 1);
  clock.advance(5_000);
  clock.tickAll();
  assert.equal(displays.at(-1).text, '00:50');

  // Backgrounding pauses clock & persists elapsed time; time spent hidden doesn't count
  timer.pauseForBackground();
  assert.equal(timer.isRunning(), false);
  assert.equal(clock.intervalCount(), 0);
  assert.equal(timer.getElapsedTime('hashA'), 50);
  clock.advance(120_000);
  assert.equal(timer.currentElapsed(), 50);

  // Returning to tab resumes from 50s
  assert.equal(timer.resumeFromBackground(), true);
  assert.equal(clock.intervalCount(), 1);
  clock.advance(10_000);
  assert.equal(timer.currentElapsed(), 60);

  // Switching to an untouched puzzle saves hashA (60s) and does NOT auto-start hashB on resumeFromBackground
  timer.openPuzzle('hashB', { solved: false });
  assert.equal(timer.getElapsedTime('hashA'), 60);
  assert.equal(timer.currentElapsed(), 0);
  assert.equal(timer.resumeFromBackground(), false);
  assert.equal(timer.isRunning(), false);

  // Returning to hashA restores 60s paused until first move
  timer.openPuzzle('hashA', { solved: false });
  assert.equal(timer.currentElapsed(), 60);
  assert.equal(timer.isRunning(), false);
  timer.dispose();
});

test('createSolveTimer records best solve time, locks on win, handles reset/replays, and never resurrects cleared times', () => {
  const store = memStore();
  const clock = makeFakeClock();
  const displays = [];
  const timer = createSolveTimer({
    store,
    persistProgress: (k, v) => persistProgress(store, k, v),
    visible: true,
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    onDisplay: (d) => displays.push(d),
  });

  // First solve in 90s records best time and clears in-progress elapsed entry
  timer.openPuzzle('p1', { solved: false });
  timer.startIfNeeded();
  clock.advance(90_000);
  timer.persistProgress();
  assert.equal(timer.getElapsedTime('p1'), 90);
  assert.equal(timer.onSolved(), 90);
  assert.equal(timer.isLocked(), true);
  assert.equal(timer.isRunning(), false);
  assert.equal(timer.getSolveTime('p1'), 90);
  assert.equal(timer.getElapsedTime('p1'), null);
  assert.equal(displays.at(-1).text, '01:30');
  assert.equal(displays.at(-1).bestText, '01:30');

  // Locked timer stays stopped even if moves/resume fire after undo
  assert.equal(timer.startIfNeeded(), false);
  assert.equal(timer.resumeFromBackground(), false);

  // Re-opening already-solved puzzle displays best time in locked state
  timer.openPuzzle('p1', { solved: true });
  assert.equal(timer.isLocked(), true);
  assert.equal(timer.currentElapsed(), 90);

  // Resetting unlocks for a replay without erasing the stored best time
  timer.reset();
  assert.equal(timer.isLocked(), false);
  assert.equal(timer.currentElapsed(), 0);
  assert.equal(timer.getSolveTime('p1'), 90);

  // Slower replay (120s) preserves faster 90s best time
  timer.startIfNeeded();
  clock.advance(120_000);
  assert.equal(timer.onSolved(), 120);
  assert.equal(timer.getSolveTime('p1'), 90);

  // Faster replay (42s) updates best time to 42s
  timer.reset();
  timer.startIfNeeded();
  clock.advance(42_000);
  assert.equal(timer.onSolved(), 42);
  assert.equal(timer.getSolveTime('p1'), 42);

  // Sub-second real solve clamps to 1s so it is recorded as a real solve time
  timer.openPuzzle('pFast', { solved: false });
  timer.startIfNeeded();
  clock.advance(300);
  assert.equal(timer.onSolved(), 1);
  assert.equal(timer.getSolveTime('pFast'), 1);

  // Clear saves + reloadFromStorage({ resetActive: true }) + openPuzzle must not resurrect pre-clear elapsed time
  timer.openPuzzle('pClear', { solved: false });
  timer.startIfNeeded();
  clock.advance(35_000);
  timer.persistProgress();
  store.del(KEY_SOLVE_TIMES);
  store.del(KEY_ELAPSED_TIMES);
  timer.reloadFromStorage({ solved: false, resetActive: true });
  timer.openPuzzle('pClear', { solved: false });
  assert.equal(timer.currentElapsed(), 0);
  assert.equal(store.get(KEY_ELAPSED_TIMES), null);
  timer.dispose();
});

test('exportProgress and importProgress preserve and merge local solveTimes and elapsedTimes cleanly', () => {
  const src = memStore({
    [KEY_SOLVED]: JSON.stringify(['h1']),
    [KEY_SOLVE_TIMES]: JSON.stringify({ h1: 75, h2: 120 }),
    [KEY_ELAPSED_TIMES]: JSON.stringify({ h3: 40 }),
  });
  const backup = exportProgress(src);
  assert.deepEqual(backup.solveTimes, { h1: 75, h2: 120 });
  assert.deepEqual(backup.elapsedTimes, { h3: 40 });

  // Merge into a store that already has a faster h1 (50s), slower h2 (200s), and solved h3
  const dst = memStore({
    [KEY_SOLVED]: JSON.stringify(['h3']),
    [KEY_SOLVE_TIMES]: JSON.stringify({ h1: 50, h2: 200 }),
    [KEY_ELAPSED_TIMES]: JSON.stringify({ h4: 18 }),
  });
  importProgress(dst, backup, { mode: 'merge' });
  assert.deepEqual(JSON.parse(dst.get(KEY_SOLVE_TIMES)), { h1: 50, h2: 120 });
  // h3 is solved in dst so its incoming elapsed time is dropped; h4 is kept
  assert.deepEqual(JSON.parse(dst.get(KEY_ELAPSED_TIMES)), { h4: 18 });

  // Older backups without solveTimes/elapsedTimes still import cleanly without erasing existing times
  importProgress(dst, { app: 'loops', version: 1, solved: ['h5'], saves: {} }, { mode: 'merge' });
  assert.deepEqual(JSON.parse(dst.get(KEY_SOLVE_TIMES)), { h1: 50, h2: 120 });
});

test('onSolved({ record: false }) locks timer without overwriting best time after reset + tap + undo', () => {
  const store = memStore();
  const clock = makeFakeClock();
  const displays = [];
  const timer = createSolveTimer({
    store,
    persistProgress: (k, v) => store.set(k, v),
    visible: true,
    now: clock.now,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    onDisplay: (d) => displays.push(d),
  });

  timer.openPuzzle('pUndo', { solved: false });
  timer.startIfNeeded();
  clock.advance(301_000);
  assert.equal(timer.onSolved(), 301);
  assert.equal(timer.getSolveTime('pUndo'), 301);

  // Player resets, makes one tap (1s elapses), then undoes twice back to solved state
  timer.reset();
  timer.startIfNeeded();
  clock.advance(1000);
  timer.onSolved({ record: false });
  assert.equal(timer.isLocked(), true);
  assert.equal(timer.getSolveTime('pUndo'), 301, 'undoing back to solved must not overwrite 5:01 best time with 0:01');
  assert.equal(displays.at(-1).text, '05:01');
  timer.dispose();
});
