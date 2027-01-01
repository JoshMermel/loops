import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../js/storage.js';
import { compile, encodeSolution, isSolved, puzzleHash, solve } from '../js/logic.js';
import { createProgressTracker, marksFromSolution, emptyMarks, isPristine } from '../js/session.js';
import {
  createCloudSync, hasProgress, shouldAutoLoadFirebase, loadFirebaseSdk, FIREBASE_SDK_SCRIPTS,
  OWNER_KEY, CLEARED_KEY, EPOCH_KEY, SYNC_COLLECTION,
} from '../js/sync.js';

function memoryBackend(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _raw: map,
  };
}

function makeFakeFirebase(initialDocs = {}) {
  const docs = new Map(Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]));
  let authCb = null;
  const writes = [];
  const adapter = {
    db: {
      collection: (col) => {
        assert.equal(col, SYNC_COLLECTION);
        return {
          doc: (uid) => ({
            async get() {
              const d = docs.get(uid);
              return { exists: !!d, data: () => (d ? structuredClone(d) : undefined) };
            },
            async set(payload, opts) {
              writes.push({ uid, payload, opts });
              const deepMerge = (base, patch) => {
                const out = { ...base };
                for (const [k, v] of Object.entries(patch)) {
                  if (v && v.__union) {
                    out[k] = [...new Set([...(Array.isArray(base[k]) ? base[k] : []), ...v.__union])];
                  } else if (v && typeof v === 'object' && !Array.isArray(v)
                    && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
                    out[k] = deepMerge(base[k], v);
                  } else {
                    out[k] = structuredClone(v);
                  }
                }
                return out;
              };
              const prev = docs.get(uid) || {};
              const next = opts?.merge ? deepMerge(prev, payload) : deepMerge({}, payload);
              docs.set(uid, next);
            },
          }),
        };
      },
    },
    auth: {
      onAuthStateChanged: (cb) => { authCb = cb; },
      signInWithPopup: async () => {},
      signOut: async () => { authCb?.(null); },
    },
    createGoogleProvider: () => ({}),
    arrayUnion: (...items) => ({ __union: items }),
  };
  const triggerAuth = async (user) => {
    authCb?.(user);
    await new Promise((r) => setTimeout(r, 0));
  };
  return { adapter, docs, writes, triggerAuth };
}

test('cloudSync degrades gracefully when Firebase is unavailable', async () => {
  const store = createStore(memoryBackend());
  const sync = createCloudSync({ store, firebaseAdapter: null, win: null });
  assert.equal(sync.isAvailable(), false);
  assert.equal(sync.getUser(), null);
  assert.equal(await sync.signIn(), false);
  sync.pushSolved('abc'); // no-op, should not throw
  await sync.clearAllAndSync();
  assert.equal(hasProgress(store), false);
});

test('cloudSync merges local and cloud solved hashes bidirectionally', async () => {
  const store = createStore(memoryBackend({ loops_solved: JSON.stringify(['local1', 'shared']) }));
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    u1: { solved: ['shared', 'cloud1'] },
  });
  let loadedCount = 0;
  const sync = createCloudSync({
    store,
    firebaseAdapter: adapter,
    win: null,
    onCloudDataLoaded: () => { loadedCount++; },
  });
  assert.equal(sync.isAvailable(), true);
  await triggerAuth({ uid: 'u1', email: 'a@example.com' });

  const merged = JSON.parse(store.get('loops_solved'));
  assert.deepEqual(merged.sort(), ['cloud1', 'local1', 'shared']);
  assert.deepEqual(docs.get('u1').solved.sort(), ['cloud1', 'local1', 'shared']);
  assert.equal(store.get(OWNER_KEY), 'u1');
  assert.equal(loadedCount, 1);

  sync.pushSolved('new_solve');
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(docs.get('u1').solved.includes('new_solve'));
});

test('cloudSync handles account mismatch (switch sets aside & restores; merge combines)', async () => {
  const backend = memoryBackend({
    [OWNER_KEY]: 'u1',
    loops_solved: JSON.stringify(['u1_solve']),
    loops_save_u1_solve: JSON.stringify({ e: '1010' }),
  });
  const store = createStore(backend);
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    u1: { solved: ['u1_solve'] },
    u2: { solved: ['u2_cloud'] },
  });

  let nextChoice = 'switch';
  let replacedCalls = 0;
  createCloudSync({
    store,
    firebaseAdapter: adapter,
    win: null,
    onAccountMismatch: async () => nextChoice,
    onDataReplaced: () => { replacedCalls++; },
  });

  // Switch to u2 -> u1 progress is set aside, u2 gets u2_cloud only
  await triggerAuth({ uid: 'u2' });
  assert.equal(store.get(OWNER_KEY), 'u2');
  assert.deepEqual(JSON.parse(store.get('loops_solved')), ['u2_cloud']);
  assert.equal(store.get('loops_save_u1_solve'), null);
  assert.equal(replacedCalls, 1);

  // Switch back to u1 -> u1 progress is restored
  await triggerAuth({ uid: 'u1' });
  assert.equal(store.get(OWNER_KEY), 'u1');
  assert.deepEqual(JSON.parse(store.get('loops_solved')).sort(), ['u1_solve']);
  assert.ok(store.get('loops_save_u1_solve'));

  // Merge into u2 -> u1_solve is merged into u2
  nextChoice = 'merge';
  await triggerAuth({ uid: 'u2' });
  assert.deepEqual(JSON.parse(store.get('loops_solved')).sort(), ['u1_solve', 'u2_cloud']);
  assert.deepEqual(docs.get('u2').solved.sort(), ['u1_solve', 'u2_cloud']);
});

test('cloudSync propagates clearedAt from another device and clearAllAndSync clears cloud', async () => {
  const store = createStore(memoryBackend({
    [OWNER_KEY]: 'u1',
    [CLEARED_KEY]: '100',
    loops_solved: JSON.stringify(['s1']),
    loops_save_s1: JSON.stringify({ e: '11' }),
  }));
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    u1: { solved: [], bookCounts: { 'intro-masyu': 3 }, clearedAt: 200 },
  });
  let replaced = 0;
  const sync = createCloudSync({
    store,
    firebaseAdapter: adapter,
    win: null,
    onDataReplaced: () => { replaced++; },
  });

  await triggerAuth({ uid: 'u1' });
  assert.equal(replaced, 1);
  assert.equal(store.get('loops_solved'), null);
  assert.equal(store.get('loops_save_s1'), null);
  assert.equal(store.get(CLEARED_KEY), '200');

  sync.pushSolved('s2');
  store.set('loops_solved', JSON.stringify(['s2']));
  await sync.clearAllAndSync();
  assert.deepEqual(docs.get('u1').solved, []);
  assert.deepEqual(docs.get('u1').bookCounts, {});
  assert.ok(docs.get('u1').clearedAt > 200);
  assert.ok(store.get(EPOCH_KEY));
});

test('loadMarks reconstructs solved board from P.solution when solved on another device', () => {
  const P = compile({
    name: 'reconstruct_test',
    rows: 4,
    cols: 4,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }],
  });
  const res = solve(P, { limit: 1 });
  assert.equal(res.count, 1);
  P.solution = encodeSolution(P, res.solutions[0]);

  const store = createStore(memoryBackend({
    loops_solved: JSON.stringify([puzzleHash(P)]),
  }));
  const tracker = createProgressTracker(store, (k, v) => store.set(k, v));
  assert.equal(tracker.hasSave(P), false);

  const m = tracker.loadMarks(P, { autoX: true, autoShade: true });
  assert.equal(isSolved(P, m.edges), true);
  // Read-only reconstruction must not write back to storage (avoids quota churn and cross-tab overwrites)
  assert.equal(tracker.hasSave(P), false);

  const m2 = marksFromSolution(P, P.solution, { autoX: false, autoShade: false });
  assert.equal(isSolved(P, m2.edges), true);
});

test('resetting a solved puzzle stays blank across refresh, duplicate tab, and mark+undo', () => {
  const P = compile({
    name: 'reset_solved_test',
    rows: 4,
    cols: 4,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }],
  });
  const res = solve(P, { limit: 1 });
  P.solution = encodeSolution(P, res.solutions[0]);

  const writes = [];
  const store = createStore(memoryBackend({}));
  const tracker = createProgressTracker(store, (k, v) => { writes.push(k); return store.set(k, v); });

  // 1. Solve & persist solved board
  const solvedM = marksFromSolution(P, P.solution, { autoX: true, autoShade: true });
  tracker.markSolved(P, { id: 'b', puzzles: [P], v: '1' });
  tracker.saveMarks(P, null, false, solvedM);
  assert.equal(isSolved(P, tracker.loadMarks(P).edges), true);

  // 2. Reset solved puzzle -> persists an explicit blank board (does NOT delete the save key)
  const blank = emptyMarks(P);
  tracker.saveMarks(P, null, false, blank);
  assert.equal(tracker.hasSave(P), true);

  // 3. Duplicate tab / refresh loads blank board (not reconstructed solution) and writes nothing
  const writesBefore = writes.length;
  const tab2 = tracker.loadMarks(P, { autoX: true, autoShade: true });
  assert.equal(isSolved(P, tab2.edges), false);
  assert.equal(isPristine(tab2, P), true);
  assert.equal(writes.length, writesBefore);

  // 4. Make a mark -> refresh/duplicate tab loads that 1 mark
  const oneMark = emptyMarks(P);
  oneMark.edges[0] = 1;
  tracker.saveMarks(P, null, false, oneMark);
  const afterMark = tracker.loadMarks(P, { autoX: false, autoShade: false });
  assert.equal(afterMark.edges[0], 1);
  assert.equal(isSolved(P, afterMark.edges), false);

  // 5. Undo back to blank -> still stays blank across refresh
  tracker.saveMarks(P, null, false, emptyMarks(P));
  assert.equal(isPristine(tracker.loadMarks(P, { autoX: false, autoShade: false }), P), true);

  // Unsolved puzzle reset still deletes the save key (zero storage used)
  const P2 = compile({ name: 'unsolved_reset', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }] });
  const mU = emptyMarks(P2);
  mU.edges[0] = 1;
  tracker.saveMarks(P2, null, false, mU);
  assert.equal(tracker.hasSave(P2), true);
  tracker.saveMarks(P2, null, false, emptyMarks(P2));
  assert.equal(tracker.hasSave(P2), false);
});

test('cloudSync offline clearAllAndSync clears immediately and pushes clear on reconnect', async () => {
  const backend = memoryBackend({
    [OWNER_KEY]: 'u1',
    [CLEARED_KEY]: '100',
    loops_solved: JSON.stringify(['s1', 's2']),
    loops_book_solved: JSON.stringify({ 'intro-masyu': 2 }),
  });
  const store = createStore(backend);
  // Offline startup: no Firebase adapter yet
  const sync = createCloudSync({ store, firebaseAdapter: null, win: null });
  sync.clearAllAndSync();
  assert.equal(hasProgress(store), false);
  assert.ok(Number(store.get(CLEARED_KEY)) > 100);

  // Reconnect later: cloud still has old clearedAt=100 and ['s1', 's2']
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    u1: { solved: ['s1', 's2'], bookCounts: { 'intro-masyu': 2 }, clearedAt: 100 },
  });
  assert.equal(sync.connectSdk(adapter), true);
  await triggerAuth({ uid: 'u1' });
  assert.deepEqual(JSON.parse(store.get('loops_solved') || '[]'), []);
  assert.deepEqual(docs.get('u1').solved, []);
  assert.deepEqual(docs.get('u1').bookCounts, {});
  assert.ok(docs.get('u1').clearedAt > 100);
});

test('cloudSync remote clear preserves solves earned while signed out and merges versioned bookCounts', async () => {
  const backend = memoryBackend({
    [OWNER_KEY]: 'u1',
    [CLEARED_KEY]: '100',
    loops_last_synced_solved: JSON.stringify(['s1']),
    loops_solved: JSON.stringify(['s1', 'signed_out_solve']),
    loops_book_solved: JSON.stringify({ 'intro-masyu': { n: 1, v: 'v1' } }),
  });
  const store = createStore(backend);
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    u1: {
      solved: ['other_device', 'd2', 'd3'],
      bookCounts: { 'slither-7x7-beginner': { n: 3, v: 'vs1' } },
      clearedAt: 200,
    },
  });
  createCloudSync({
    store,
    firebaseAdapter: adapter,
    win: null,
    getBookVersions: () => ({ 'intro-masyu': 'v1', 'slither-7x7-beginner': 'vs1' }),
  });
  await triggerAuth({ uid: 'u1' });

  const localSolved = JSON.parse(store.get('loops_solved'));
  assert.deepEqual(localSolved.sort(), ['d2', 'd3', 'other_device', 'signed_out_solve']);
  assert.deepEqual(docs.get('u1').solved.sort(), ['d2', 'd3', 'other_device', 'signed_out_solve']);
  const counts = JSON.parse(store.get('loops_book_solved'));
  assert.deepEqual(counts['slither-7x7-beginner'], { n: 3, v: 'vs1' });
});

test('cloudSync sanitizes invalid or stale-version cloud bookCounts and pushes back newer local bookCounts', async () => {
  const backend = memoryBackend({
    [OWNER_KEY]: 'u1',
    loops_solved: JSON.stringify(['s1', 's2']),
    loops_book_solved: JSON.stringify({
      'intro-masyu': { n: 2, v: 'v2' },
      'slither-7x7-hard': { n: 2, v: 'v_new' },
      'unopened-rebuilt': { n: 40, v: 'v_old' },
    }),
  });
  const store = createStore(backend);
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    u1: {
      solved: ['s1', 's2'],
      bookCounts: {
        'intro-masyu': { n: 1, v: 'v2' },
        'slither-7x7-hard': 40,
        'unopened-rebuilt': { n: 40, v: 'v_old' },
        badInf: Infinity,
        badNeg: -3,
        badFloat: 2.5,
      },
    },
  });
  createCloudSync({
    store,
    firebaseAdapter: adapter,
    win: null,
    getBookVersions: () => ({
      'intro-masyu': 'v2',
      'slither-7x7-hard': 'v_new',
      'unopened-rebuilt': 'v_new2',
    }),
  });
  await triggerAuth({ uid: 'u1' });

  const localCounts = JSON.parse(store.get('loops_book_solved'));
  assert.deepEqual(localCounts['intro-masyu'], { n: 2, v: 'v2' });
  assert.deepEqual(localCounts['slither-7x7-hard'], { n: 2, v: 'v_new' }, 'legacy unversioned 40 must never overwrite versioned 2');
  assert.equal(localCounts['unopened-rebuilt'], undefined, 'stale-version local and cloud counts for rebuilt books must be pruned');
  assert.equal(localCounts.badInf, undefined);
  assert.equal(localCounts.badNeg, undefined);
  assert.equal(localCounts.badFloat, undefined);
  assert.deepEqual(docs.get('u1').bookCounts['intro-masyu'], { n: 2, v: 'v2' }, 'newer local bookCounts must push back even when solved list matches');
  assert.deepEqual(docs.get('u1').bookCounts['slither-7x7-hard'], { n: 2, v: 'v_new' }, 'rebuilt book version must replace stale cloud count');
});

test('Firebase SDK stays unloaded for signed-out players and attaches SRI hashes when loaded', async () => {
  const freshStore = createStore(memoryBackend());
  assert.equal(shouldAutoLoadFirebase(freshStore), false);

  const returningStore = createStore(memoryBackend({ [OWNER_KEY]: 'u1' }));
  assert.equal(shouldAutoLoadFirebase(returningStore), true);

  const appended = [];
  const fakeDoc = {
    createElement: (tag) => ({ tag, src: '', integrity: '', crossOrigin: '', async: true, onload: null, onerror: null }),
    head: {
      append(s) {
        appended.push(s);
        queueMicrotask(() => {
          if (appended.length === FIREBASE_SDK_SCRIPTS.length) {
            globalThis.firebase = { apps: [], auth: () => {}, firestore: () => {} };
          }
          s.onload?.();
        });
      },
    },
  };
  const prevFb = globalThis.firebase;
  delete globalThis.firebase;
  try {
    const ok = await loadFirebaseSdk(fakeDoc);
    assert.equal(ok, true);
    assert.equal(appended.length, FIREBASE_SDK_SCRIPTS.length);
    for (let i = 0; i < appended.length; i++) {
      assert.equal(appended[i].src, FIREBASE_SDK_SCRIPTS[i].src);
      assert.match(appended[i].integrity, /^sha384-[A-Za-z0-9+/=]+$/);
      assert.equal(appended[i].crossOrigin, 'anonymous');
    }
  } finally {
    if (prevFb === undefined) delete globalThis.firebase;
    else globalThis.firebase = prevFb;
  }
});

test('loadFirebaseSdk retries remaining scripts after a partial SDK load (app loaded, auth failed)', async () => {
  const appended = [];
  let failOnce = true;
  const fakeDoc = {
    createElement: (tag) => ({ tag, src: '', integrity: '', crossOrigin: '', async: true, onload: null, onerror: null }),
    head: {
      append(s) {
        appended.push(s.src);
        queueMicrotask(() => {
          if (s.src === FIREBASE_SDK_SCRIPTS[0].src) {
            globalThis.firebase = { apps: [] }; // app-compat loaded, auth/firestore not yet loaded
            s.onload?.();
          } else if (s.src === FIREBASE_SDK_SCRIPTS[1].src && failOnce) {
            failOnce = false;
            s.onerror?.();
          } else if (s.src === FIREBASE_SDK_SCRIPTS[1].src) {
            globalThis.firebase.auth = () => {};
            s.onload?.();
          } else {
            globalThis.firebase.firestore = () => {};
            s.onload?.();
          }
        });
      },
    },
  };
  const prevFb = globalThis.firebase;
  delete globalThis.firebase;
  try {
    await assert.rejects(() => loadFirebaseSdk(fakeDoc));
    const ok = await loadFirebaseSdk(fakeDoc);
    assert.equal(ok, true);
    assert.equal(typeof globalThis.firebase.auth, 'function');
    assert.equal(typeof globalThis.firebase.firestore, 'function');
    assert.ok(appended.includes(FIREBASE_SDK_SCRIPTS[2].src), 'retry must finish loading remaining SDK scripts');
  } finally {
    if (prevFb === undefined) delete globalThis.firebase;
    else globalThis.firebase = prevFb;
  }
});

test('re-entrant onAuthStateChanged for the same user during mismatch modal does not cancel or sign out', async () => {
  const store = createStore(memoryBackend({
    [OWNER_KEY]: 'alice',
    loops_solved: JSON.stringify(['h_alice']),
  }));
  const fb = makeFakeFirebase({ bob: { solved: ['h_bob'] } });
  let resolvePrompt = null;
  let promptCalls = 0;
  let authChanges = 0;
  let signOutCalled = false;
  const origSignOut = fb.adapter.auth.signOut;
  fb.adapter.auth.signOut = async () => {
    signOutCalled = true;
    return origSignOut();
  };

  createCloudSync({
    store,
    firebaseAdapter: fb.adapter,
    onAuthChange: () => { authChanges++; },
    onAccountMismatch: () => new Promise((resolve) => {
      promptCalls++;
      resolvePrompt = resolve;
    }),
  });

  await fb.triggerAuth({ uid: 'bob', email: 'bob@example.com' });
  assert.equal(promptCalls, 1);

  // Firebase token refresh re-emits the exact same user while the mismatch modal is still open
  await fb.triggerAuth({ uid: 'bob', email: 'bob@example.com' });
  assert.equal(promptCalls, 1, 'same-user auth refresh must not open a second mismatch prompt');
  assert.equal(authChanges, 1, 'same-user auth refresh must not trigger onAuthChange cancel');
  assert.equal(signOutCalled, false, 'same-user auth refresh must not sign the user out');

  resolvePrompt('switch');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.get(OWNER_KEY), 'bob');
});

test('offline clearAllAndSync preserves owner so a different account signing in next is never wiped', async () => {
  const backend = memoryBackend({
    [OWNER_KEY]: 'alice',
    [CLEARED_KEY]: '100',
    loops_solved: JSON.stringify(['a1']),
  });
  const store = createStore(backend);
  const sync = createCloudSync({ store, firebaseAdapter: null, win: null });

  // Alice clears progress while offline/signed out
  sync.clearAllAndSync();
  assert.equal(store.get(OWNER_KEY), 'alice', 'OWNER_KEY must stay scoped to alice while CLEARED_KEY is pending');
  assert.equal(shouldAutoLoadFirebase(store), true, 'auto-load must remain enabled so alice reconnects');

  // Bob signs in on the same browser next — Alice's pending clear must NOT wipe Bob's cloud solves!
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    alice: { solved: ['a1'], clearedAt: 100 },
    bob: { solved: ['b1', 'b2'], bookCounts: { 'intro-masyu': { n: 2, v: 'v1' } } },
  });
  sync.connectSdk(adapter);
  await triggerAuth({ uid: 'bob', email: 'bob@example.com' });

  assert.equal(store.get(OWNER_KEY), 'bob');
  assert.deepEqual(docs.get('bob').solved.sort(), ['b1', 'b2'], 'Bob cloud solves must remain intact');
  assert.deepEqual(JSON.parse(store.get('loops_solved') || '[]').sort(), ['b1', 'b2']);
});

test('recordBookSolved tags counts with actual rows version, and verified local counts override inflated cloud counts', async () => {
  const { compile, puzzleHash, bookContentVersion } = await import('../js/core.js');
  const { createProgressTracker } = await import('../js/session.js');

  const oldRows = [compile({ name: 'OLD-1', rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'W' }] })];
  const newRows = [compile({ name: 'NEW-1', rows: 4, cols: 4, clues: [{ r: 0, c: 1, t: 'B' }] })];
  const oldV = bookContentVersion(oldRows);
  const newV = bookContentVersion(newRows);
  assert.notEqual(oldV, newV);

  const oldHash = puzzleHash(oldRows[0]);
  const backend = memoryBackend({
    [OWNER_KEY]: 'alice',
    loops_solved: JSON.stringify([oldHash]),
  });
  const store = createStore(backend);
  const tracker = createProgressTracker(store, (k, v) => store.set(k, v));

  // Manifest says newV, but offline cache served oldRows -> must NOT store count=1 under newV!
  tracker.recordBookSolved({ id: 'book-x', v: newV, puzzles: oldRows });
  const rawCounts = JSON.parse(store.get('loops_book_solved') || '{}');
  assert.notEqual(rawCounts['book-x']?.v, newV, 'stale cached rows must not poison new manifest version');
  assert.equal(tracker.bookSolvedMap({ 'book-x': newV })['book-x'], undefined, 'new version should not show stale old count');

  // Now cloud already holds an inflated count (1) under newV, while local has loaded real newRows (true count = 0)
  const { adapter, docs, triggerAuth } = makeFakeFirebase({
    alice: {
      solved: [oldHash],
      bookCounts: { 'book-x': { n: 1, v: newV } },
    },
  });
  createCloudSync({
    store,
    firebaseAdapter: adapter,
    win: null,
    getBookVersions: () => ({ 'book-x': newV }),
    getVerifiedBookCounts: (solvedArr) => {
      const set = new Set(solvedArr);
      const n = newRows.filter((p) => set.has(puzzleHash(p))).length;
      return { 'book-x': { n, v: bookContentVersion(newRows) } };
    },
  });
  await triggerAuth({ uid: 'alice', email: 'alice@example.com' });

  assert.deepEqual(JSON.parse(store.get('loops_book_solved'))['book-x'], { n: 0, v: newV }, 'local verified count 0 must replace inflated cloud count 1');
  assert.deepEqual(docs.get('alice').bookCounts['book-x'], { n: 0, v: newV }, 'corrected count 0 must be written back to cloud');
});
