import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStore, persistProgress, exportProgress, importProgress,
  rememberFileBook, restoreFileBook, clearFileBook, BACKUP_VERSION,
} from '../js/storage.js';

function makeMemoryStorage({ maxChars = Infinity } = {}) {
  const map = new Map();
  const totalChars = () => {
    let n = 0;
    for (const [k, v] of map) n += k.length + v.length;
    return n;
  };
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) {
      const s = String(v);
      const prev = map.has(k) ? map.get(k).length : -k.length;
      if (totalChars() - prev + s.length > maxChars) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, s);
    },
    removeItem(k) { map.delete(k); },
  };
}

function makeMockIdb({ fail = false } = {}) {
  const stores = new Map();
  return {
    open(name) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (fail) {
          req.error = new Error('IDB blocked');
          req.onerror?.();
          return;
        }
        const db = {
          objectStoreNames: { contains: (s) => stores.has(`${name}:${s}`) },
          createObjectStore: (s) => { stores.set(`${name}:${s}`, new Map()); },
          close() {},
          transaction(s) {
            const st = stores.get(`${name}:${s}`) || new Map();
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore() {
                return {
                  put(val, key) {
                    st.set(key, val);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  delete(key) {
                    st.delete(key);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  get(key) {
                    const greq = { result: undefined, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      greq.result = st.get(key);
                      greq.onsuccess?.();
                    });
                    return greq;
                  },
                };
              },
            };
            return tx;
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

test('exportProgress and importProgress round-trip solved hashes, saves, and merge semantics cleanly', () => {
  const src = createStore(makeMemoryStorage());
  src.set('loops_solved', JSON.stringify(['h1', 'h2']));
  src.set('loops_book_solved', JSON.stringify({ intro: 2 }));
  src.set('loops_save_h1', JSON.stringify({ e: '1020', ae: '0010', f: '12', af: '01' }));
  src.set('loops_save_h3', JSON.stringify({ e: '0100', g: '12', ag: '01', c: '0120' }));
  src.set('loops_save_corrupt', '{bad json');
  src.set('loops_last', JSON.stringify({ book: 'intro', idx: 4, h: 'hash_p5' }));
  src.set('loops_dark', '1'); // setting — should NOT be exported in progress backup

  const backup = exportProgress(src, new Date('2026-12-01T12:00:00.000Z'));
  assert.equal(backup.app, 'loops');
  assert.equal(backup.version, BACKUP_VERSION);
  assert.deepEqual(backup.solved, ['h1', 'h2']);
  assert.deepEqual(backup.bookSolved, { intro: 2 });
  assert.deepEqual(Object.keys(backup.saves).sort(), ['h1', 'h3']);
  assert.deepEqual(backup.last, { book: 'intro', idx: 4, h: 'hash_p5' });

  // Merge into a destination that already has its own progress (h2 solved, h3 in-progress, h4 solved)
  const dst = createStore(makeMemoryStorage());
  dst.set('loops_solved', JSON.stringify(['h2', 'h4']));
  dst.set('loops_save_h1', JSON.stringify({ e: '0000' })); // unsolved locally -> should upgrade from solved backup
  dst.set('loops_save_h3', JSON.stringify({ e: '1111' })); // unsolved in both -> preserve local edit
  dst.set('loops_save_h4', JSON.stringify({ e: '2222' })); // only in dst -> preserved

  const res = importProgress(dst, JSON.stringify(backup), { mode: 'merge' });
  assert.equal(res.solvedAdded, 1); // h1
  assert.equal(res.solvedTotal, 3); // h1, h2, h4
  assert.equal(res.savesAdded, 0);
  assert.equal(res.savesUpdated, 1); // h1 upgraded because backup has it solved
  assert.equal(res.savesSkipped, 1); // h3 differed locally and had no newer timestamp
  assert.equal(res.failed, 0);

  assert.deepEqual(JSON.parse(dst.get('loops_solved')).sort(), ['h1', 'h2', 'h4']);
  assert.equal(JSON.parse(dst.get('loops_save_h1')).e, '1020');
  assert.equal(JSON.parse(dst.get('loops_save_h3')).e, '1111');
  assert.equal(JSON.parse(dst.get('loops_save_h4')).e, '2222');

  // Replace mode clears unrelated saves
  const rep = importProgress(dst, backup, { mode: 'replace' });
  assert.equal(rep.solvedTotal, 2);
  assert.equal(dst.get('loops_save_h4'), null);
  assert.equal(JSON.parse(dst.get('loops_save_h3')).e, '0100');
  assert.equal(JSON.parse(dst.get('loops_save_h3')).c, '0120');
});

test('importProgress rejects invalid JSON, wrong app tag, unsupported version, and bad field types', () => {
  const st = createStore(makeMemoryStorage());
  assert.throws(() => importProgress(st, '{nope'), /not valid JSON/i);
  assert.throws(() => importProgress(st, { app: 'other', version: 1 }), /Loops progress backup/i);
  assert.throws(() => importProgress(st, { app: 'loops', version: 99 }), /Unsupported backup version/i);
  assert.throws(() => importProgress(st, { app: 'loops', version: 1, solved: 'bad' }), /solved/i);
  assert.throws(() => importProgress(st, { app: 'loops', version: 1, saves: [] }), /saves/i);
});

test('importProgress ignores stale unversioned or mismatched bookSolved counts', () => {
  const st = createStore(makeMemoryStorage());
  st.set('loops_solved', JSON.stringify(['s1', 's2']));
  st.set('loops_book_solved', JSON.stringify({
    'slither-7x7-hard': { n: 2, v: 'v_new' },
    'rebuilt-old': { n: 15, v: 'v_old' },
  }));
  importProgress(st, {
    app: 'loops',
    version: 1,
    solved: ['s1', 's2'],
    bookSolved: {
      'slither-7x7-hard': 40,
      'rebuilt-old': { n: 40, v: 'v_old' },
      'same-ver': { n: 2, v: 'v_same' },
    },
    saves: {},
  }, {
    bookVersions: {
      'slither-7x7-hard': 'v_new',
      'rebuilt-old': 'v_now',
      'same-ver': 'v_same',
    },
  });
  const counts = JSON.parse(st.get('loops_book_solved'));
  assert.deepEqual(counts['slither-7x7-hard'], { n: 2, v: 'v_new' });
  assert.equal(counts['rebuilt-old'], undefined);
  assert.deepEqual(counts['same-ver'], { n: 2, v: 'v_same' });
});

test('persistProgress never silently deletes uploaded file books on quota pressure', () => {
  const st = createStore(makeMemoryStorage({ maxChars: 100 }));
  st.set('loops_file_book', 'x'.repeat(60));
  let warned = 0;
  const ok = persistProgress(st, 'loops_save_abc', 'y'.repeat(50), () => { warned++; });
  assert.equal(ok, false);
  assert.equal(st.get('loops_file_book'), 'x'.repeat(60));
  assert.equal(warned, 1);
});

test('persistProgress evicts oldest solved full-mark saves on quota pressure while preserving solved hashes and unsolved saves (item 17)', () => {
  const st = createStore(makeMemoryStorage({ maxChars: 270 }));
  assert.equal(st.set('loops_solved', JSON.stringify(['sol_old', 'sol_new'])), true);
  assert.equal(st.set('loops_save_sol_old', JSON.stringify({ e: '1'.repeat(40), t: 100 })), true);
  assert.equal(st.set('loops_save_sol_new', JSON.stringify({ e: '1'.repeat(40), t: 200 })), true);
  assert.equal(st.set('loops_save_wip', JSON.stringify({ e: '0'.repeat(40), t: 50 })), true); // oldest, but UNSOLVED

  let warned = 0;
  const ok = persistProgress(st, 'loops_save_curr', JSON.stringify({ e: '2'.repeat(50), t: 300 }), () => { warned++; });
  assert.equal(ok, true, 'should succeed after evicting oldest solved save(s)');
  assert.equal(warned, 0);
  assert.equal(st.get('loops_save_sol_old'), null, 'oldest solved full-mark save should be evicted first');
  assert.notEqual(st.get('loops_save_sol_new'), null, 'newer solved save should remain when evicting oldest is enough');
  assert.notEqual(st.get('loops_save_wip'), null, 'unsolved in-progress save must never be evicted');
  assert.deepEqual(JSON.parse(st.get('loops_solved')), ['sol_old', 'sol_new'], 'solved hashes must remain intact');

  // If only unsolved saves remain and storage is still full, never evict unsolved saves and warn caller
  const ok2 = persistProgress(st, 'loops_save_huge', 'z'.repeat(240), () => { warned++; });
  assert.equal(ok2, false);
  assert.equal(warned, 1);
  assert.notEqual(st.get('loops_save_wip'), null);
});

test('importProgress reports skipped conflicting saves and picks strictly newer timestamped backups', async () => {
  const { formatImportSummary } = await import('../js/modals.js');
  const st = createStore(makeMemoryStorage());
  st.set('loops_save_h1', JSON.stringify({ e: '0101', t: 200 }));
  st.set('loops_save_h2', JSON.stringify({ e: '0101', t: 100 }));
  st.set('loops_save_h3', JSON.stringify({ e: '0101' }));

  const res = importProgress(st, {
    app: 'loops',
    version: 1,
    solved: [],
    saves: {
      h1: { e: '1111', t: 150 }, // older than local -> skipped
      h2: { e: '1111', t: 250 }, // newer than local -> updated
      h3: { e: '0101' },         // identical -> neither updated nor skipped
    },
  });
  assert.equal(res.savesUpdated, 1);
  assert.equal(res.savesSkipped, 1);
  assert.equal(JSON.parse(st.get('loops_save_h1')).e, '0101');
  assert.equal(JSON.parse(st.get('loops_save_h2')).e, '1111');
  assert.match(formatImportSummary(res), /Kept your current progress on 1 puzzle/);

  // Only skipped conflicts must not say "everything was already up to date"
  const skipOnly = importProgress(st, {
    app: 'loops',
    version: 1,
    solved: [],
    saves: { h1: { e: '2222', t: 100 } },
  });
  assert.equal(skipOnly.savesSkipped, 1);
  assert.doesNotMatch(formatImportSummary(skipOnly), /up to date/i);
  assert.match(formatImportSummary(skipOnly), /Kept your current progress on 1 puzzle/);
});

test('importProgress ignores non-string solved entries and strips orphaned auto-marks (af/ag/asg/ams without base)', () => {
  const st = createStore(makeMemoryStorage());
  const res = importProgress(st, {
    app: 'loops',
    version: 1,
    solved: [123, null, '', { bad: true }, 'valid_hash'],
    saves: {
      orphan_af: { e: '0101', af: '1010', ag: '10', asg: '1', ams: '10' },
      bad_len: { e: '0101', g: '12', ag: '1', sg: '12', asg: '1' },
      paired_all: { e: '0101', f: '1200', af: '1000', g: '12', ag: '10', sg: '21', asg: '01' },
    },
  });
  assert.equal(res.solvedAdded, 1);
  assert.deepEqual(JSON.parse(st.get('loops_solved')), ['valid_hash']);
  const orphan = JSON.parse(st.get('loops_save_orphan_af'));
  assert.equal(orphan.f, undefined);
  assert.equal(orphan.af, undefined);
  assert.equal(orphan.g, undefined);
  assert.equal(orphan.ag, undefined);
  assert.equal(orphan.asg, undefined);
  assert.equal(orphan.ams, undefined);
  const badLen = JSON.parse(st.get('loops_save_bad_len'));
  assert.equal(badLen.g, '12');
  assert.equal(badLen.ag, undefined);
  assert.equal(badLen.sg, '12');
  assert.equal(badLen.asg, undefined);
  const paired = JSON.parse(st.get('loops_save_paired_all'));
  assert.equal(paired.f, '1200');
  assert.equal(paired.af, '1000');
  assert.equal(paired.g, '12');
  assert.equal(paired.ag, '10');
  assert.equal(paired.sg, '21');
  assert.equal(paired.asg, '01');
});

test('rememberFileBook stores CSVs in IndexedDB, migrates legacy localStorage books, and falls back to session cleanly', async () => {
  const st = createStore(makeMemoryStorage());
  const idb = makeMockIdb();

  // Small file -> IndexedDB directly (leaves localStorage untouched)
  const rSmall = await rememberFileBook(st, 'small.csv', 'a,b\n1,2\n', { idb });
  assert.deepEqual(rSmall, { saved: true, backend: 'indexedDB' });
  assert.equal(st.get('loops_file_book'), null);
  assert.deepEqual(await restoreFileBook(st, { idb }), { name: 'small.csv', text: 'a,b\n1,2\n' });

  // Clear removes both
  await clearFileBook(st, { idb });
  assert.equal(await restoreFileBook(st, { idb }), null);

  // Legacy localStorage copy is restored and migrated to IndexedDB automatically
  st.set('loops_file_book', JSON.stringify({ name: 'legacy.csv', text: 'a,b\n3,4\n' }));
  assert.deepEqual(await restoreFileBook(st, { idb }), { name: 'legacy.csv', text: 'a,b\n3,4\n' });
  assert.equal(st.get('loops_file_book'), null);

  // Blocked IndexedDB -> graceful session-only fallback
  const rBlocked = await rememberFileBook(st, 'huge.csv', 'a,b\n1,2\n', { idb: makeMockIdb({ fail: true }) });
  assert.deepEqual(rBlocked, { saved: false, backend: 'session' });
});
