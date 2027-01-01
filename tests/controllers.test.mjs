import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compile, parseCsv, toCsv, puzzleHash, WHITE, BLACK } from '../js/logic.js';
import { makeAutoGrace } from '../js/grace.js';
import { createStore } from '../js/storage.js';
import { createProgressTracker, createSessionHistory, marksFromArmoryState, sameMarks } from '../js/session.js';
import { createGestureController } from '../js/gestures.js';
import { createNavigator, CUSTOM_BOOK_ID, usesSquareDims } from '../js/navigation.js';
import { computeHint } from '../js/hintstep.js';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

function makeManualGrace() {
  let pendingKey = null;
  let pendingFn = null;
  let missed = false;
  return {
    schedule(key, fn) { pendingKey = key; pendingFn = fn; missed = false; },
    cancel() { pendingKey = null; pendingFn = null; missed = false; },
    isPending() { return Boolean(pendingFn); },
    flush(exceptKey = null) {
      if (!pendingFn || (exceptKey && pendingKey === exceptKey)) return;
      const fn = pendingFn;
      pendingKey = null; pendingFn = null; missed = false;
      fn({ force: true });
    },
    flushIfMissed() {
      if (!missed || !pendingFn) return;
      const fn = pendingFn;
      pendingKey = null; pendingFn = null; missed = false;
      fn({ force: false });
    },
    fireTimer() {
      if (!pendingFn) return;
      const ok = pendingFn({ force: false });
      if (ok) { pendingKey = null; pendingFn = null; missed = false; }
      else missed = true;
    },
  };
}

test('createGestureController handles double-tap grace, drag commit/cancel, undo/redo/reset, and gray/face cycles', () => {
  const P = compile({
    name: 'g_test', rows: 4, cols: 4,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'G' }],
  });
  const state = {
    P, marks: null, undo: [], redo: [], pending: null, dragStack: [],
    drawMode: null, facePaintVal: null, lastCell: -1, solved: false,
  };
  const settings = { autoX: true, autoShade: false };
  const grace = makeManualGrace();
  let gesturing = false;
  let saves = 0, refreshes = 0, firstMoves = 0, solves = 0;

  const gc = createGestureController({
    state,
    settings,
    autoGrace: grace,
    isBoardGesturing: () => gesturing,
    getBoardInfo: () => null,
    save: () => { saves++; },
    refresh: () => { refreshes++; },
    updateButtons: () => {},
    onFirstMove: () => { firstMoves++; },
    onSolved: () => { solves++; },
  });
  state.marks = gc.freshMarks(P);
  assert.equal(gc.isPristine(state.marks), true);

  // 1. Double-tap edge: first tap (0->1) schedules grace, second tap on same edge (1->2) cancels grace and reconciles
  const e0 = P.ed[0 * 4 + 1]; // (0,0)-(0,1)
  gc.startGesture();
  gc.cycleEdge(e0);
  gc.endGesture(false);
  assert.equal(state.marks.edges[e0], 1);
  assert.equal(grace.isPending(), true, 'first tap 0->1 with autoX should defer via grace');
  assert.equal(state.undo.length, 1);
  assert.equal(firstMoves, 1);

  gc.startGesture();
  gc.cycleEdge(e0);
  gc.endGesture(false);
  assert.equal(state.marks.edges[e0], 2);
  assert.equal(grace.isPending(), false, 'second tap 1->2 cancels grace');
  assert.equal(state.undo.length, 2);

  // 2. Undo, redo, and reset
  gc.undo();
  assert.equal(state.marks.edges[e0], 1);
  gc.redo();
  assert.equal(state.marks.edges[e0], 2);
  gc.reset();
  assert.equal(gc.isPristine(state.marks), true);
  assert.equal(state.undo.length, 3);
  gc.reset(); // no-op when already pristine
  assert.equal(state.undo.length, 3);

  // 3. Drag draw + backtrack + cancel restores exact pre-gesture snapshot
  const e1 = P.ed[(1 * 4 + 1) * 4 + 1];
  const e2 = P.ed[(1 * 4 + 2) * 4 + 2];
  gc.startGesture();
  gesturing = true;
  assert.equal(gc.dragStep(1 * 4 + 1, 1 * 4 + 2, true), true);
  assert.equal(state.marks.edges[e1], 1);
  assert.equal(gc.dragStep(1 * 4 + 2, 2 * 4 + 2, false), true);
  assert.equal(state.marks.edges[e2], 1);
  gc.undoDragStep();
  assert.equal(state.marks.edges[e2], 0);
  assert.equal(state.marks.edges[e1], 1);
  gesturing = false;
  gc.endGesture(true); // cancelled -> restores pristine
  assert.equal(state.marks.edges[e1], 0);
  assert.equal(gc.isPristine(state.marks), true);

  // 4. Gray circle cycle (0 -> WHITE -> BLACK -> 0) and reverse
  const gCell = 2 * 4 + 2;
  gc.startGesture();
  gc.cycleGray(gCell, false);
  gc.endGesture(false);
  assert.equal(state.marks.grays[0], WHITE);
  assert.equal(grace.isPending(), true, 'gray 0->WHITE with autoX defers via grace');
  gc.startGesture();
  gc.cycleGray(gCell, false);
  gc.endGesture(false);
  assert.equal(state.marks.grays[0], BLACK);
  assert.equal(grace.isPending(), false);

  // 5. Face cycle + paintFaceStep flushes pending grace cleanly
  settings.autoShade = true;
  gc.startGesture();
  gc.cycleFace(0, false);
  assert.equal(state.marks.faces[0], 1);
  assert.equal(grace.isPending(), true);
  gc.paintFaceStep(1);
  assert.equal(grace.isPending(), false);
  assert.equal(state.marks.faces[1], 1);
  gc.endGesture(false);
  assert.ok(saves > 0 && refreshes > 0);
  assert.equal(solves, 0);

  // 6. discardGesture drops an active gesture without writing stale marks via save()
  const savesBeforeDiscard = saves;
  gc.startGesture();
  gc.dragStep(1 * 4 + 1, 1 * 4 + 2, true);
  gc.discardGesture();
  assert.equal(saves, savesBeforeDiscard, 'discardGesture must not call save()');
  assert.equal(state.pending, null);

  // 7. paintFaceStep refreshes impliedShade after flushing pending autoGrace before checking isAutoFace
  const impliedShade = new Int8Array(9);
  const gc2 = createGestureController({
    state,
    settings,
    autoGrace: grace,
    isBoardGesturing: () => false,
    getBoardInfo: () => ({ impliedShade }),
    save: () => { saves++; },
    refresh: () => {
      refreshes++;
      // Simulate recomputing board.info.impliedShade once grace flushes: face 4's existing shade (2) becomes auto-protected
      impliedShade[4] = 2;
    },
    updateButtons: () => {},
    onFirstMove: () => {},
    onSolved: () => {},
  });
  state.marks = gc2.freshMarks(P);
  state.marks.faces[4] = 2; // manually shaded Outside before impliedShade catches up
  gc2.startGesture();
  gc2.cycleFace(3, false); // sets facePaintVal = 1, schedules grace
  assert.equal(grace.isPending(), true);
  impliedShade[4] = 0; // stale before refresh
  gc2.paintFaceStep(4);
  assert.equal(state.marks.faces[4], 2, 'paintFaceStep must refresh impliedShade after flushing grace and skip newly auto-protected face');
  gc2.discardGesture();

  // Real makeAutoGrace timer integration check (smoke)
  const realGrace = makeAutoGrace({ delayMs: 5 });
  assert.equal(realGrace.isPending(), false);
});

test('createNavigator guards openBook races, resolves deep links, and manages custom builder books', async () => {
  const mem = makeMemoryStorage();
  const store = createStore(mem);
  const progress = createProgressTracker(store, (k, v) => { store.set(k, v); return true; });
  const sessionHistory = createSessionHistory(10);

  const pA1 = compile({ name: 'A-1', rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'B' }, { r: 3, c: 3, t: 'B' }] });
  const pA2 = compile({ name: 'A-2', rows: 4, cols: 5, clues: [{ r: 0, c: 0, t: 'B' }, { r: 3, c: 4, t: 'B' }] });
  const pB1 = compile({ name: 'B-1', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 0, n: 3 }] });
  const pVs = compile({ name: 'VS-1', rows: 4, cols: 4, clues: [], vslither: [{ r: 0, c: 0, n: 2 }] });
  const pSlWw = compile({
    name: 'SL-WW', rows: 4, cols: 4, clues: [],
    slither: [{ r: 0, c: 0, n: 2 }],
    waterwalk: [{ r: 2, c: 2, n: 0 }, { r: 2, c: 3, n: 2 }],
  });
  assert.equal(usesSquareDims(pB1), true);
  assert.equal(usesSquareDims(pA1), false);
  assert.equal(usesSquareDims(pVs), true);
  assert.equal(usesSquareDims(pSlWw), false);

  const csvA = toCsv([pA1, pA2]);
  const csvB = toCsv([pB1]);
  const deferred = {};
  const makeDeferred = (key) => new Promise((resolve, reject) => { deferred[key] = { resolve, reject }; });

  const toasts = [];
  const state = {
    books: [
      { id: 'book-a', name: 'Book A', file: 'a.csv', v: 'v1' },
      { id: 'book-b', name: 'Book B', file: 'b.csv', v: 'v1' },
    ],
    loaded: new Map(),
    book: null,
    idx: 0,
    baseP: null,
    rotP: null,
    rotated: false,
    rotOverride: null,
    P: null,
    marks: null,
    undo: [],
    redo: [],
    hint: null,
    lastCell: -1,
    solved: false,
  };

  let online = true;
  const nav = createNavigator({
    state,
    store,
    progress,
    sessionHistory,
    fetchText: (file) => (file === 'a.csv' ? makeDeferred('a') : makeDeferred('b')),
    isOnline: () => online,
    persistProgress: (k, v) => { store.set(k, v); return true; },
    toast: (msg) => toasts.push(msg),
    loadMarks: (P) => progress.loadMarks(P, { autoX: false, autoShade: false }),
    getViewportSpace: () => ({ availW: 500, availH: 600 }),
  });
  nav.setDefaultBookId('book-a');

  // 1. Race guard: start slow openBook('book-a'), then fast openBook('book-b'); stale 'book-a' resolution must NOT clobber 'book-b'
  const pOpenA = nav.openBook('book-a', 0);
  const pOpenB = nav.openBook('book-b', 0);
  deferred.b.resolve(csvB);
  assert.equal(await pOpenB, true);
  assert.equal(state.book.id, 'book-b');
  assert.equal(state.baseP.name, 'B-1');

  deferred.a.resolve(csvA);
  assert.equal(await pOpenA, false, 'stale openBook must return false and not overwrite active book');
  assert.equal(state.book.id, 'book-b', 'active book stays book-b');

  // 2. Stale error toast suppression + offline error messaging
  state.loaded.clear();
  const pFailA = nav.openBook('book-a', 0);
  const pWinB = nav.openBook('book-b', 0);
  deferred.b.resolve(csvB);
  await pWinB;
  deferred.a.reject(new Error('network error'));
  assert.equal(await pFailA, false);
  assert.equal(toasts.length, 0, 'stale fetch error must not show a toast');

  state.loaded.clear();
  online = false;
  const pOffline = nav.openBook('book-a', 0);
  deferred.a.reject(new Error('offline'));
  assert.equal(await pOffline, false);
  assert.match(toasts.at(-1), /offline/i);
  online = true;

  // 3. Open book-a (cached after load), navigate to puzzle 2, verify savedBookPos & deep-link resolution
  const pLoadA = nav.openBook('book-a', 1);
  deferred.a.resolve(csvA);
  assert.equal(await pLoadA, true);
  assert.equal(state.baseP.name, 'A-2');
  assert.equal(nav.savedBookPos('book-a').idx, 1);

  const deep = nav.resolveInitialTarget({
    reqBook: 'book-a', reqPuzzle: '2', reqHash: puzzleHash(pA2), fallbackDefault: 'book-a',
  });
  assert.equal(deep.bookId, 'book-a');
  assert.equal(deep.pos.idx, 1);
  assert.equal(deep.fromShare, true);

  const missingBook = nav.resolveInitialTarget({
    reqBook: 'nope', reqPuzzle: null, reqHash: '', fallbackDefault: 'book-a',
  });
  assert.equal(missingBook.known, false);
  assert.equal(missingBook.bookId, 'book-a');

  // 4. Custom builder: append, shared-custom dedup, and delete-last fallback to prevRegularBookId
  await nav.appendCustomPuzzle({ csv: toCsv([pA1]) });
  assert.equal(state.book.id, CUSTOM_BOOK_ID);
  assert.equal(state.book.puzzles.length, 1);

  // Sharing the same puzzle deduplicates instead of duplicating
  await nav.openSharedCustomPuzzle(pA1);
  assert.equal(state.book.puzzles.length, 1);
  await nav.openSharedCustomPuzzle(pB1);
  assert.equal(state.book.puzzles.length, 2);
  assert.equal(state.idx, 1);

  // Deleting puzzle 1 of 2 clamps to index 0; deleting the last returns to book-a
  await nav.deleteCurrentCustomPuzzle();
  assert.equal(state.book.id, CUSTOM_BOOK_ID);
  assert.equal(state.idx, 0);
  await nav.deleteCurrentCustomPuzzle();
  assert.equal(state.book.id, 'book-a');
  assert.equal(state.books.some((b) => b.id === CUSTOM_BOOK_ID), false);

  // resolveInitialTarget falls back to state.books[0] when fallbackDefault is missing from state.books
  const missingDefault = nav.resolveInitialTarget({
    reqBook: 'missing', reqPuzzle: null, reqHash: '', fallbackDefault: 'also-missing',
  });
  assert.equal(missingDefault.bookId, 'book-a');

  // deleteCurrentCustomPuzzle preserves offline error toast if fallback book fails to load
  await nav.appendCustomPuzzle({ csv: toCsv([pA1]) });
  state.loaded.clear();
  online = false;
  toasts.length = 0;
  const pDel = nav.deleteCurrentCustomPuzzle();
  await Promise.resolve();
  deferred.a.reject(new Error('offline'));
  await pDel;
  assert.match(toasts.at(-1), /offline/i, 'offline fallback error must not be overwritten by Deleted toast');
  online = true;
});

test('marksFromArmoryState styles marks for player Auto-X/Auto-Shade settings and Reset returns to the illustrated state', async () => {
  const armoryCsv = fs.readFileSync(new URL('../data/armory.csv', import.meta.url), 'utf8');
  const armoryPuzzles = parseCsv(armoryCsv);
  const armoryStates = JSON.parse(fs.readFileSync(new URL('../data/armory_states.json', import.meta.url), 'utf8'));

  // 1. Mid-solve example with non-trivial Xs: Auto-X ON styles auto-derivable Xs as autoE=1, Auto-X OFF keeps all erasable manual Xs
  const st = armoryStates.byRule.twoEndsJoin || Object.values(armoryStates.byRule).find((s) => s.e.includes('1') && s.e.includes('2'));
  const P = compile(armoryPuzzles[st.p - 1]);
  const mOn = marksFromArmoryState(P, st, { autoX: true, autoShade: true });
  const mOff = marksFromArmoryState(P, st, { autoX: false, autoShade: false });
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    if (st.e[x] === '1') { assert.equal(mOn.edges[x], 1); assert.equal(mOff.edges[x], 1); }
    if (st.e[x] === '2') { assert.equal(mOn.edges[x], 2); assert.equal(mOff.edges[x], 2); assert.equal(mOff.autoE[x], 0); }
  }
  assert.ok(mOn.autoE.some((v) => v === 1), 'Auto-X ON should style routine Xs as soft autoE=1');
  assert.equal(computeHint(P, mOff).kind, 'step');

  // 2. Shaded example preserves shaded faces both with Auto-Shade ON and OFF
  const shadedRule = Object.keys(armoryStates.byRule).find((k) => armoryStates.byRule[k].f);
  assert.ok(shadedRule, 'expected at least one shaded Armory example');
  const stSh = armoryStates.byRule[shadedRule];
  const Psh = compile(armoryPuzzles[stSh.p - 1]);
  const mShOff = marksFromArmoryState(Psh, stSh, { autoX: false, autoShade: false });
  for (let f = 0; f < mShOff.faces.length; f++) {
    if (+stSh.f[f]) assert.equal(mShOff.faces[f], +stSh.f[f]);
  }

  // 3. Gesture controller with Armory getInitialMarks: Reset returns to illustrated board (not empty!)
  const state = {
    P, baseP: P, rotP: null, rotated: false, book: { id: 'armory', puzzles: armoryPuzzles }, idx: st.p - 1,
    marks: null, undo: [], redo: [], pending: null, dragStack: [],
    drawMode: null, facePaintVal: null, lastCell: -1, solved: false,
  };
  const settings = { autoX: true, autoShade: true };
  const ctrl = createGestureController({
    state,
    settings,
    autoGrace: makeManualGrace(),
    isBoardGesturing: () => false,
    getBoardInfo: () => null,
    getInitialMarks: (puz) => marksFromArmoryState(puz, st, settings),
    save: () => {},
    refresh: () => {},
    updateButtons: () => {},
  });
  state.marks = ctrl.freshMarks(P);
  assert.equal(ctrl.isAtResetState(state.marks), true);
  // Toggle an empty edge so board differs from the Armory starting state
  const emptyEdge = state.marks.edges.findIndex((v, x) => P.edgeA[x] >= 0 && v === 0);
  assert.ok(emptyEdge >= 0);
  ctrl.cycleEdge(emptyEdge);
  assert.equal(ctrl.isAtResetState(state.marks), false);
  // Reset restores the exact illustrated Armory marks (and supports Undo back to the edit)
  ctrl.reset();
  assert.equal(ctrl.isAtResetState(state.marks), true);
  assert.equal(sameMarks(state.marks, mOn), true);
  ctrl.undo();
  assert.equal(ctrl.isAtResetState(state.marks), false);

  // 4. Navigator lazy-loads Armory states only when opening `armory` and preserves `rule` across deep-link + reload
  const store = createStore(makeMemoryStorage());
  const progress = createProgressTracker(store, (k, v) => store.set(k, v));
  let ensured = 0;
  let stuckEnsured = 0;
  const navState = {
    books: [
      { id: 'armory', name: 'Armory', file: 'data/armory.csv', hidden: true, v: '1' },
      { id: 'corral-stuck', name: 'Corral Stuck', file: 'data/corral-stuck.csv', v: '1' },
    ],
    loaded: new Map(),
    book: null,
    idx: 0,
    armoryRule: null,
    baseP: null,
    rotP: null,
    rotated: false,
    rotOverride: null,
    P: null,
    marks: null,
    undo: [],
    redo: [],
    hint: null,
    lastCell: -1,
    solved: false,
  };
  const nav = createNavigator({
    state: navState,
    store,
    progress,
    sessionHistory: createSessionHistory(10),
    fetchText: async () => armoryCsv,
    onEnsureArmoryStates: async () => { ensured++; },
    onEnsureStuckStates: async () => { stuckEnsured++; },
    resolveArmoryRule: (idx, pref) => (
      pref && armoryStates.byRule[pref]?.p === idx + 1 ? pref : armoryStates.byPuzzle[String(idx + 1)] || null
    ),
    persistProgress: (k, v) => store.set(k, v),
    toast: () => {},
    loadMarks: (puz) => progress.loadMarks(puz, { freshMarks: (p) => marksFromArmoryState(p, armoryStates.byRule[navState.armoryRule], settings) }),
    freshMarks: (puz) => marksFromArmoryState(puz, armoryStates.byRule[navState.armoryRule], settings),
    getViewportSpace: () => ({ availW: 600, availH: 600 }),
  });
  const target = nav.resolveInitialTarget({
    reqBook: 'armory', reqPuzzle: String(st.p), reqHash: '', reqRule: 'twoEndsJoin', fallbackDefault: 'armory',
  });
  assert.equal(target.armoryRule, 'twoEndsJoin');
  assert.equal(target.forceFresh, true);
  await nav.openBook(target.bookId, target.pos, { armoryRule: target.armoryRule, forceFresh: target.forceFresh });
  assert.equal(ensured, 1);
  assert.equal(navState.armoryRule, 'twoEndsJoin');
  assert.equal(sameMarks(navState.marks, mOn), true);
  // Reloading without query params restores the same Armory rule from KEY_LAST
  const resumed = nav.resolveInitialTarget({ reqBook: null, reqPuzzle: null, reqHash: '', reqRule: '', fallbackDefault: 'armory' });
  assert.equal(resumed.bookId, 'armory');
  assert.equal(resumed.armoryRule, 'twoEndsJoin');
  assert.equal(resumed.forceFresh, false);
  // Opening a *-stuck book invokes onEnsureStuckStates
  await nav.openBook('corral-stuck', 0);
  assert.equal(stuckEnsured, 1);
  assert.equal(ensured, 1);
});

test('createNavigator prefetchBook deduplicates in-flight fetches, respects saveData/offline, caps concurrency, and recovers from errors', async () => {
  const sampleCsv = 'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'P1,4,4,0:0:B;3:3:B,6aa95##55##53aa9,blackWall,Beginner,4\n';
  const store = createStore(makeMemoryStorage());
  const progress = createProgressTracker(store, (k, v) => store.set(k, v));

  const resolvers = new Map();
  const calls = [];
  let online = true;
  let saveData = false;
  let failNext = false;
  let stuckEnsured = 0;

  const navState = {
    books: [
      { id: 'b1', name: 'B1', file: 'data/b1.csv', count: 1 },
      { id: 'b2', name: 'B2', file: 'data/b2.csv', count: 1 },
      { id: 'b3', name: 'B3', file: 'data/b3.csv', count: 1 },
      { id: 'masyu-stuck', name: 'Masyu Stuck', file: 'data/masyu-stuck.csv', count: 1 },
      { id: 'mem-only', name: 'In-memory', puzzles: [] },
    ],
    groups: [],
    loaded: new Map(),
    book: null,
    idx: 0,
    baseP: null,
    rotP: null,
    P: null,
    rotated: false,
    rotOverride: null,
    marks: null,
    undo: [],
    redo: [],
    hint: null,
    lastCell: -1,
    solved: false,
  };

  const nav = createNavigator({
    state: navState,
    store,
    progress,
    sessionHistory: createSessionHistory(10),
    fetchText: (file) => {
      calls.push(file);
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error('network blip'));
      }
      return new Promise((resolve) => { resolvers.set(file, resolve); });
    },
    onEnsureStuckStates: async () => { stuckEnsured++; },
    isOnline: () => online,
    isSaveData: () => saveData,
    persistProgress: (k, v) => store.set(k, v),
    toast: () => {},
    loadMarks: (puz) => progress.loadMarks(puz),
    getViewportSpace: () => ({ availW: 600, availH: 600 }),
  });

  // Respects saveData and offline flags, and ignores non-file books
  saveData = true;
  assert.equal(nav.prefetchBook(navState.books[0]), false);
  saveData = false;
  online = false;
  assert.equal(nav.prefetchBook(navState.books[0]), false);
  online = true;
  assert.equal(nav.prefetchBook(navState.books[4]), false);
  assert.equal(calls.length, 0);

  // Starts prefetch, deduplicates repeat hover & concurrent fetchBook()
  assert.equal(nav.prefetchBook(navState.books[0]), true);
  assert.equal(nav.prefetchBook(navState.books[0]), false, 'duplicate prefetch while in-flight is skipped');
  const openPromise = nav.fetchBook(navState.books[0]);
  assert.deepEqual(calls, ['data/b1.csv'], 'fetchBook reuses the exact in-flight prefetch promise');

  // Caps concurrent background prefetches at 2
  assert.equal(nav.prefetchBook(navState.books[1]), true);
  assert.equal(nav.prefetchBook(navState.books[2]), false, '3rd concurrent prefetch blocked by cap');

  // Resolving b1 & b2 finishes openPromise and frees prefetch slots
  resolvers.get('data/b1.csv')(sampleCsv);
  resolvers.get('data/b2.csv')(sampleCsv);
  const raw1 = await openPromise;
  assert.equal(raw1.length, 1);
  assert.equal(navState.loaded.has('b1'), true);
  await new Promise((r) => setTimeout(r, 0));

  // Already-loaded book skips prefetch
  assert.equal(nav.prefetchBook(navState.books[0]), false);

  // Failed prefetch does not poison inFlight: subsequent fetchBook retries cleanly
  failNext = true;
  assert.equal(nav.prefetchBook(navState.books[2]), true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(navState.loaded.has('b3'), false);
  const retryP = nav.fetchBook(navState.books[2]);
  resolvers.get('data/b3.csv')(sampleCsv);
  assert.equal((await retryP).length, 1);

  // Prefetching a *-stuck book also pre-warms stuck states
  assert.equal(nav.prefetchBook(navState.books[3]), true);
  assert.equal(stuckEnsured, 1);
  resolvers.get('data/masyu-stuck.csv')(sampleCsv);
  await new Promise((r) => setTimeout(r, 0));

  // openRandomFrom on a *-stuck book must await onEnsureStuckStates before opening the puzzle
  navState.loaded.clear();
  const rndP = nav.openRandomFrom(navState.books[3], () => ({ idx: 0, allSolved: false }));
  resolvers.get('data/masyu-stuck.csv')(sampleCsv);
  const rndRes = await rndP;
  assert.equal(rndRes.ok, true);
  assert.equal(stuckEnsured, 2, 'openRandomFrom must ensure stuck states are loaded before opening a *-stuck puzzle');
});

test('custom puzzle upsert/delete merges across tabs, syncs via storage, and warns when dropping past 80', async () => {
  const sharedMem = makeMemoryStorage();
  const store = createStore(sharedMem);
  const makeNav = () => {
    const toasts = [];
    const navState = {
      books: [{ id: 'reg', name: 'Regular', file: 'data/reg.csv', count: 1 }],
      loaded: new Map(),
      book: null,
      idx: 0,
      baseP: null,
      rotP: null,
      rotated: false,
      rotOverride: null,
      P: null,
      marks: null,
      undo: [],
      redo: [],
      hint: null,
      lastCell: -1,
      solved: false,
    };
    const progress = createProgressTracker(store, (k, v) => store.set(k, v));
    const history = createSessionHistory(5);
    const regPuz = compile({ name: 'REG-1', rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'B' }] });
    const nav = createNavigator({
      state: navState,
      store,
      progress,
      sessionHistory: history,
      fetchText: async () => toCsv([regPuz]),
      persistProgress: (k, v) => store.set(k, v),
      toast: (m) => toasts.push(m),
      loadMarks: (puz) => progress.loadMarks(puz),
      getViewportSpace: () => ({ availW: 600, availH: 600 }),
    });
    return { nav, state: navState, toasts };
  };

  // Build distinct puzzles by varying 2 clue positions uniquely
  const makeDistinct = (n) => {
    const out = [];
    const seen = new Set();
    for (let a = 0; a < 16 && out.length < n; a++) {
      for (let b = a + 1; b < 16 && out.length < n; b++) {
        const p = compile({
          name: `CUST-${out.length + 1}`,
          rows: 4,
          cols: 4,
          clues: [
            { r: Math.floor(a / 4), c: a % 4, t: 'W' },
            { r: Math.floor(b / 4), c: b % 4, t: 'B' },
          ],
        });
        const h = puzzleHash(p);
        if (!seen.has(h)) { seen.add(h); out.push(p); }
      }
    }
    return out;
  };
  const [p1, p2, p3, ...rest] = makeDistinct(82);

  // Two open tabs: Tab A opens shared puzzle 1, Tab B opens shared puzzle 2, Tab A adds puzzle 3
  const tabA = makeNav();
  const tabB = makeNav();
  await tabA.nav.openSharedCustomPuzzle(p1);
  await tabB.nav.openSharedCustomPuzzle(p2);
  await tabA.nav.appendCustomPuzzle({ csv: toCsv([p3]) });

  const storedAfterAdd = parseCsv(store.get('loops_custom_book'));
  const storedHashes = storedAfterAdd.map((p) => puzzleHash(p));
  assert.equal(storedAfterAdd.length, 3, 'all 3 custom puzzles must survive concurrent two-tab writes');
  assert.ok(storedHashes.includes(puzzleHash(p1)), 'p1 kept');
  assert.ok(storedHashes.includes(puzzleHash(p2)), 'p2 from tab B must not be deleted by tab A');
  assert.ok(storedHashes.includes(puzzleHash(p3)), 'p3 kept');

  // Deleting p1 in Tab A must keep p2 and p3 (re-read + delete by hash only)
  const p1Idx = tabA.state.book.puzzles.findIndex((p) => puzzleHash(p) === puzzleHash(p1));
  tabA.nav.openPuzzle(p1Idx);
  await tabA.nav.deleteCurrentCustomPuzzle();
  const storedAfterDel = parseCsv(store.get('loops_custom_book')).map((p) => puzzleHash(p));
  assert.deepEqual(storedAfterDel, [puzzleHash(p2), puzzleHash(p3)]);

  // Tab B refreshes on storage event via syncCustomBookFromStorage()
  await tabB.nav.syncCustomBookFromStorage();
  const tabBBook = tabB.state.books.find((b) => b.id === CUSTOM_BOOK_ID);
  assert.equal(tabBBook.puzzles.length, 2);
  assert.equal(puzzleHash(tabB.state.baseP), puzzleHash(p2));

  // Exceeding 80 custom puzzles tells the player instead of dropping silently
  store.set('loops_custom_book', toCsv([p1, p2, p3, ...rest.slice(0, 77)]));
  tabA.toasts.length = 0;
  await tabA.nav.appendCustomPuzzle({ csv: toCsv([rest[77]]) });
  const capped = parseCsv(store.get('loops_custom_book'));
  assert.equal(capped.length, 80);
  assert.ok(tabA.toasts.some((m) => /80/i.test(m) && /oldest|drop|limit/i.test(m)), `expected 80-limit notice, got: ${JSON.stringify(tabA.toasts)}`);
});

test('undo history on a turned (rotated) board survives leaving the puzzle and returning in rotated or canonical orientation', async () => {
  const store = createStore(makeMemoryStorage());
  const progress = createProgressTracker(store, (k, v) => store.set(k, v));
  const sessionHistory = createSessionHistory(5);
  const tall1 = compile({ name: 'TALL-1', rows: 6, cols: 4, clues: [{ r: 0, c: 0, t: 'B' }] });
  const tall2 = compile({ name: 'TALL-2', rows: 6, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }] });

  const navState = {
    books: [{ id: 'tall', name: 'Tall', puzzles: [tall1, tall2], count: 2 }],
    loaded: new Map(),
    book: null,
    idx: 0,
    baseP: null,
    rotP: null,
    rotated: false,
    rotOverride: true, // force rotated 90° CW
    P: null,
    marks: null,
    undo: [],
    redo: [],
    pending: null,
    dragStack: [],
    drawMode: null,
    facePaintVal: null,
    lastCell: -1,
    solved: false,
    hint: null,
  };
  const settings = { autoX: false, autoShade: false };
  const grace = makeManualGrace();
  const gc = createGestureController({
    state: navState,
    settings,
    autoGrace: grace,
    isBoardGesturing: () => false,
    getBoardInfo: () => null,
    save: () => progress.saveMarks(navState.baseP, navState.rotP, navState.rotated, navState.marks),
    refresh: () => {},
    updateButtons: () => {},
  });
  const nav = createNavigator({
    state: navState,
    store,
    progress,
    sessionHistory,
    fetchText: async () => '',
    persistProgress: (k, v) => store.set(k, v),
    toast: () => {},
    loadMarks: (puz) => progress.loadMarks(puz, { autoX: false, autoShade: false }),
    getViewportSpace: () => ({ availW: 900, availH: 400 }),
  });

  await nav.openBook('tall', 0);
  navState.rotOverride = true;
  nav.openPuzzle(0);
  assert.equal(navState.rotated, true, 'tall puzzle should open rotated when rotOverride=true');
  assert.equal(navState.P.rows, 4);
  assert.equal(navState.P.cols, 6);

  // Make two moves on the rotated board: edge (0,0)-(0,1) and edge (0,1)-(0,2) in rotated coordinates
  const eA = navState.P.ed[(0 * 6 + 0) * 4 + 1];
  const eB = navState.P.ed[(0 * 6 + 1) * 4 + 1];
  gc.startGesture();
  gc.cycleEdge(eA);
  gc.endGesture(false);
  gc.startGesture();
  gc.cycleEdge(eB);
  gc.endGesture(false);
  assert.equal(navState.marks.edges[eA], 1);
  assert.equal(navState.marks.edges[eB], 1);
  assert.equal(navState.undo.length, 2);

  // Leave puzzle 0 for puzzle 1 (stashes rotated undo stack into canonical orientation)
  nav.openPuzzle(1);
  assert.equal(navState.idx, 1);

  // Return to puzzle 0 STILL rotated -> undo must revert eB first, then eA
  nav.openPuzzle(0);
  assert.equal(navState.rotated, true);
  assert.equal(navState.undo.length, 2);
  assert.equal(navState.marks.edges[eA], 1);
  assert.equal(navState.marks.edges[eB], 1);

  gc.undo();
  assert.equal(navState.marks.edges[eB], 0, 'first undo on returned rotated board must clear second move eB');
  assert.equal(navState.marks.edges[eA], 1, 'first undo must keep first move eA');

  // Leave again and return UNROTATED (canonical): remaining eA in rotated coords is vertical edge (0,3)-(1,3) in canonical 6x4!
  // Wait: CW rotation maps canonical (r, c) -> rotated (c, R-1-r); inverse maps rotated (0,0)->(5,0) and (0,1)->(4,0).
  const canonEA = tall1.ed[(4 * 4 + 0) * 4 + 2]; // vertical edge (4,0)-(5,0)
  nav.openPuzzle(1);
  navState.rotOverride = false;
  nav.openPuzzle(0);
  assert.equal(navState.rotated, false);
  assert.equal(navState.marks.edges[canonEA], 1, 'canonical view must show first move on corresponding canonical edge');
  gc.undo();
  assert.equal(navState.marks.edges[canonEA], 0, 'undo in canonical view after stashing rotated history must clear canonEA');
  assert.equal(navState.marks.edges.every((v) => v === 0), true, 'board must be pristine after undoing all moves');
});
