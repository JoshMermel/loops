// Persistence helpers: localStorage wrapper, JSON progress export/import, and IndexedDB fallback for large CSV books.
// Pure logic + injectable storage/IndexedDB backends so every path is unit-testable without a browser.

import {
  SAVE_PREFIX, KEY_SOLVED, KEY_BOOK_SOLVED, KEY_SOLVE_TIMES, KEY_ELAPSED_TIMES,
  KEY_LAST, KEY_FILE_BOOK,
  readJsonList, readJsonObject, parseBookCountEntry, readBookCountsRaw,
  warnOnce,
} from './storage_keys.js';
import { sanitizeTimeMap, mergeSolveTimeMaps } from './timer.js';

export { SAVE_PREFIX };
export const BACKUP_VERSION = 1;
const IDB_NAME = 'loops-files';
const IDB_STORE = 'books';
const IDB_KEY = 'current';

/** Create a safe key-value store backed by `localStorage` (or a custom backend for tests). */
export function createStore(backend = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  return {
    get(k) {
      if (!backend) return null;
      try { return backend.getItem(k); } catch { return null; }
    },
    set(k, v) {
      if (!backend) return false;
      try { backend.setItem(k, v); return true; } catch { return false; }
    },
    del(k) {
      if (!backend) return;
      try { backend.removeItem(k); } catch { /* ignore */ }
    },
    keys() {
      if (!backend) return [];
      try {
        if (typeof backend.length === 'number' && typeof backend.key === 'function') {
          const out = [];
          for (let i = 0; i < backend.length; i++) {
            const k = backend.key(i);
            if (k !== null) out.push(k);
          }
          return out;
        }
        return Object.keys(backend);
      } catch { return []; }
    },
  };
}

/**
 * Write a progress key without ever silently evicting user files or unsolved boards on quota failure.
 * Under quota pressure, evicts oldest solved full-mark saves (`loops_save_<hash>` whose hash is
 * already recorded in `loops_solved`, since `loadMarks` can rebuild solved boards from `solution`).
 */
export function persistProgress(store, k, v, onFull) {
  if (store.set(k, v)) return true;
  const solved = new Set(readJsonList(store, KEY_SOLVED));
  const candidates = [];
  for (const key of store.keys()) {
    if (!key.startsWith(SAVE_PREFIX) || key === k) continue;
    const hash = key.slice(SAVE_PREFIX.length);
    if (!solved.has(hash)) continue;
    let t = 0;
    try {
      const parsed = JSON.parse(store.get(key) || 'null');
      if (parsed && Number.isInteger(parsed.t) && parsed.t > 0) t = parsed.t;
    } catch { /* corrupt solved save — evict first */ }
    candidates.push({ key, t });
  }
  candidates.sort((a, b) => a.t - b.t || a.key.localeCompare(b.key));
  for (let i = 0; i < candidates.length; i++) {
    store.del(candidates[i].key);
    if (store.set(k, v)) return true;
  }
  onFull?.();
  return false;
}

const isDigitString = (s) => typeof s === 'string' && s.length > 0 && /^[0-9]+$/.test(s);

function sanitizeSavePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isDigitString(raw.e)) return null;
  const out = { e: raw.e };
  if (isDigitString(raw.ae) && raw.ae.length === raw.e.length) out.ae = raw.ae;
  if (isDigitString(raw.f)) out.f = raw.f;
  if (isDigitString(raw.af) && out.f && raw.af.length === out.f.length) out.af = raw.af;
  if (isDigitString(raw.g)) out.g = raw.g;
  if (isDigitString(raw.ag) && out.g && raw.ag.length === out.g.length) out.ag = raw.ag;
  if (isDigitString(raw.sg)) out.sg = raw.sg;
  if (isDigitString(raw.asg) && out.sg && raw.asg.length === out.sg.length) out.asg = raw.asg;
  if (isDigitString(raw.ms)) out.ms = raw.ms;
  if (isDigitString(raw.ams) && out.ms && raw.ams.length === out.ms.length) out.ams = raw.ams;
  if (isDigitString(raw.c)) out.c = raw.c;
  if (Number.isInteger(raw.t) && raw.t > 0) out.t = raw.t;
  return out;
}

const SAVE_MARK_KEYS = ['e', 'ae', 'f', 'af', 'g', 'ag', 'sg', 'asg', 'ms', 'ams', 'c'];
function sameSaveMarks(a, b) {
  for (const k of SAVE_MARK_KEYS) {
    if ((a[k] || '') !== (b[k] || '')) return false;
  }
  return true;
}

/** Read all solved hashes, in-progress puzzle saves, and last-opened location into a portable JSON object. */
export function exportProgress(store, now = new Date()) {
  const solved = readJsonList(store, KEY_SOLVED);

  const bookSolved = {};
  for (const [k, entry] of Object.entries(readBookCountsRaw(store))) {
    bookSolved[k] = entry.v ? { n: entry.n, v: entry.v } : entry.n;
  }

  const saves = {};
  for (const k of store.keys().sort()) {
    if (!k.startsWith(SAVE_PREFIX)) continue;
    const hash = k.slice(SAVE_PREFIX.length);
    if (!hash) continue;
    try {
      const payload = sanitizeSavePayload(JSON.parse(store.get(k) || 'null'));
      if (payload) saves[hash] = payload;
    } catch { /* skip corrupt save */ }
  }

  let last = null;
  const parsedLast = readJsonObject(store, KEY_LAST);
  if (typeof parsedLast.book === 'string' && Number.isInteger(parsedLast.idx) && parsedLast.idx >= 0) {
    last = {
      book: parsedLast.book,
      idx: parsedLast.idx,
      ...(typeof parsedLast.h === 'string' && parsedLast.h ? { h: parsedLast.h } : {}),
    };
  }

  const solveTimes = sanitizeTimeMap(readJsonObject(store, KEY_SOLVE_TIMES), { positiveOnly: true });
  const elapsedTimes = sanitizeTimeMap(readJsonObject(store, KEY_ELAPSED_TIMES), { positiveOnly: false });

  return {
    app: 'loops',
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    solved,
    bookSolved,
    saves,
    ...(Object.keys(solveTimes).length ? { solveTimes } : {}),
    ...(Object.keys(elapsedTimes).length ? { elapsedTimes } : {}),
    last,
  };
}

/**
 * Parse and import a progress backup (JSON string or object) into `store`.
 * In default `merge` mode: unions `solved` hashes, keeps existing local saves (except filling in
 * missing saves or upgrading an unsolved local save with a solved backup save), and clears cached
 * `loops_book_solved` counts so the caller recomputes them accurately.
 */
export function importProgress(store, input, {
  mode = 'merge', onFull, bookVersions = null, preferBackup = false,
} = {}) {
  let data;
  if (typeof input === 'string') {
    try { data = JSON.parse(input); } catch {
      throw new Error('That file is not valid JSON.');
    }
  } else {
    data = input;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Backup file must be a JSON object.');
  }
  if (data.app !== 'loops') {
    throw new Error('That file does not look like a Loops progress backup.');
  }
  if (data.version !== BACKUP_VERSION) {
    throw new Error(`Unsupported backup version (${data.version}).`);
  }
  if (data.solved !== undefined && !Array.isArray(data.solved)) {
    throw new Error('Invalid backup format: "solved" must be a list.');
  }
  if (data.saves !== undefined && (!data.saves || typeof data.saves !== 'object' || Array.isArray(data.saves))) {
    throw new Error('Invalid backup format: "saves" must be an object.');
  }

  const incomingSolved = new Set(
    (data.solved || []).filter((h) => typeof h === 'string' && h.length > 0),
  );
  const incomingSaves = new Map();
  for (const [hash, raw] of Object.entries(data.saves || {})) {
    if (!hash || typeof hash !== 'string') continue;
    const clean = sanitizeSavePayload(raw);
    if (clean) incomingSaves.set(hash, clean);
  }

  if (mode === 'replace') {
    for (const k of store.keys()) {
      if (k.startsWith(SAVE_PREFIX) || k === KEY_SOLVED || k === KEY_BOOK_SOLVED
        || k === KEY_SOLVE_TIMES || k === KEY_ELAPSED_TIMES) {
        store.del(k);
      }
    }
  }

  const existingSolved = mode === 'replace' ? new Set() : new Set(readJsonList(store, KEY_SOLVED));

  const mergedSolved = new Set(existingSolved);
  let solvedAdded = 0;
  for (const h of incomingSolved) {
    if (!mergedSolved.has(h)) {
      mergedSolved.add(h);
      solvedAdded++;
    }
  }

  let failed = 0;
  if (!persistProgress(store, KEY_SOLVED, JSON.stringify([...mergedSolved]), onFull)) {
    failed++;
  }

  let savesAdded = 0;
  let savesUpdated = 0;
  let savesSkipped = 0;
  for (const [hash, payload] of incomingSaves.entries()) {
    const key = SAVE_PREFIX + hash;
    const rawLocal = store.get(key);
    if (rawLocal === null) {
      if (persistProgress(store, key, JSON.stringify(payload), onFull)) savesAdded++;
      else failed++;
      continue;
    }
    if (mode === 'replace') {
      if (persistProgress(store, key, JSON.stringify(payload), onFull)) savesUpdated++;
      else failed++;
      continue;
    }
    let localClean = null;
    try { localClean = sanitizeSavePayload(JSON.parse(rawLocal)); } catch { localClean = null; }
    if (!localClean) {
      if (persistProgress(store, key, JSON.stringify(payload), onFull)) savesUpdated++;
      else failed++;
    } else if (sameSaveMarks(localClean, payload)) {
      // Identical marks — nothing to update or report as conflict.
    } else if (!existingSolved.has(hash) && incomingSolved.has(hash)) {
      if (persistProgress(store, key, JSON.stringify(payload), onFull)) savesUpdated++;
      else failed++;
    } else if (existingSolved.has(hash) && !incomingSolved.has(hash)) {
      // Local solved board takes precedence over an unsolved backup save.
    } else if (preferBackup || (payload.t && localClean.t && payload.t > localClean.t)) {
      if (persistProgress(store, key, JSON.stringify(payload), onFull)) savesUpdated++;
      else failed++;
    } else {
      savesSkipped++;
    }
  }

  // Merge local solve times (keep faster positive time) and in-progress elapsed times (for unsolved puzzles).
  const incomingSolveTimes = sanitizeTimeMap(data.solveTimes, { positiveOnly: true });
  const incomingElapsedTimes = sanitizeTimeMap(data.elapsedTimes, { positiveOnly: false });
  if (mode === 'replace' || Object.keys(incomingSolveTimes).length > 0) {
    const existingTimes = mode === 'replace'
      ? {}
      : sanitizeTimeMap(readJsonObject(store, KEY_SOLVE_TIMES), { positiveOnly: true });
    const mergedTimes = mergeSolveTimeMaps(existingTimes, incomingSolveTimes);
    if (Object.keys(mergedTimes).length > 0) {
      if (!persistProgress(store, KEY_SOLVE_TIMES, JSON.stringify(mergedTimes), onFull)) failed++;
    } else if (mode === 'replace') {
      store.del(KEY_SOLVE_TIMES);
    }
  }
  if (mode === 'replace' || Object.keys(incomingElapsedTimes).length > 0) {
    const existingElapsed = mode === 'replace'
      ? {}
      : sanitizeTimeMap(readJsonObject(store, KEY_ELAPSED_TIMES), { positiveOnly: false });
    const mergedElapsed = { ...existingElapsed };
    for (const [h, secs] of Object.entries(incomingElapsedTimes)) {
      if (mergedSolved.has(h)) continue;
      if (preferBackup || !(h in mergedElapsed)) mergedElapsed[h] = secs;
    }
    for (const h of Object.keys(mergedElapsed)) {
      if (mergedSolved.has(h)) delete mergedElapsed[h];
    }
    if (Object.keys(mergedElapsed).length > 0) {
      if (!persistProgress(store, KEY_ELAPSED_TIMES, JSON.stringify(mergedElapsed), onFull)) failed++;
    } else if (mode === 'replace') {
      store.del(KEY_ELAPSED_TIMES);
    }
  }

  // Merge only version-matched bookSolved counts (never accept unversioned or mismatched stale counts).
  const mergedBookSolved = {};
  if (mode !== 'replace') {
    for (const [k, entry] of Object.entries(readBookCountsRaw(store))) {
      const expV = bookVersions && typeof bookVersions[k] === 'string' ? bookVersions[k] : '';
      if (expV && entry.v !== expV) continue;
      if (entry.v && entry.n <= mergedSolved.size) mergedBookSolved[k] = entry;
    }
  }
  if (data.bookSolved && typeof data.bookSolved === 'object' && !Array.isArray(data.bookSolved)) {
    for (const [k, raw] of Object.entries(data.bookSolved)) {
      const inc = parseBookCountEntry(raw);
      if (!k || !inc || !inc.v || inc.n > mergedSolved.size) continue;
      const expV = bookVersions && typeof bookVersions[k] === 'string' ? bookVersions[k] : '';
      if (expV && inc.v !== expV) continue;
      const loc = mergedBookSolved[k];
      if (!loc || (loc.v === inc.v && inc.n > loc.n)) mergedBookSolved[k] = inc;
    }
  }
  if (Object.keys(mergedBookSolved).length > 0) {
    store.set(KEY_BOOK_SOLVED, JSON.stringify(mergedBookSolved));
  } else {
    store.del(KEY_BOOK_SOLVED);
  }

  if (data.last && typeof data.last === 'object' && typeof data.last.book === 'string'
    && Number.isInteger(data.last.idx) && data.last.idx >= 0 && !store.get(KEY_LAST)) {
    const cleanLast = {
      book: data.last.book,
      idx: data.last.idx,
      ...(typeof data.last.h === 'string' && data.last.h ? { h: data.last.h } : {}),
    };
    store.set(KEY_LAST, JSON.stringify(cleanLast));
  }

  return {
    solvedAdded,
    solvedTotal: mergedSolved.size,
    savesAdded,
    savesUpdated,
    savesSkipped,
    failed,
  };
}

// ------------------------------------------------------------ File book persistence (localStorage + IndexedDB)

function openFileDb(idb) {
  return new Promise((resolve, reject) => {
    let req;
    try { req = idb.open(IDB_NAME, 1); } catch (err) { reject(err); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbPutFile(idb, record) {
  if (!idb) return false;
  let db;
  try {
    db = await openFileDb(idb);
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record, IDB_KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch (err) {
    warnOnce('idb-put', 'IndexedDB file-book write failed; keeping book in session only.', err);
    return false;
  } finally {
    try { db?.close?.(); } catch { /* ignore */ }
  }
}

async function idbGetFile(idb) {
  if (!idb) return null;
  let db;
  try {
    db = await openFileDb(idb);
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (err) {
    warnOnce('idb-get', 'IndexedDB file-book read failed.', err);
    return null;
  } finally {
    try { db?.close?.(); } catch { /* ignore */ }
  }
}

async function idbDeleteFile(idb) {
  if (!idb) return;
  let db;
  try {
    db = await openFileDb(idb);
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch (err) {
    warnOnce('idb-del', 'IndexedDB file-book cleanup failed.', err);
  } finally {
    try { db?.close?.(); } catch { /* ignore */ }
  }
}

/**
 * Remember an uploaded CSV book across reloads in IndexedDB so it never shares or competes with
 * localStorage progress quota (and is never silently evicted when browser storage fills up).
 */
export async function rememberFileBook(store, name, text, {
  idb = (typeof indexedDB !== 'undefined' ? indexedDB : null),
} = {}) {
  store.del(KEY_FILE_BOOK);
  const okIdb = await idbPutFile(idb, { name, text });
  return okIdb ? { saved: true, backend: 'indexedDB' } : { saved: false, backend: 'session' };
}

/** Restore a previously remembered CSV file book from IndexedDB (migrating any legacy localStorage copy). */
export async function restoreFileBook(store, {
  idb = (typeof indexedDB !== 'undefined' ? indexedDB : null),
} = {}) {
  const rec = await idbGetFile(idb);
  if (rec && typeof rec.name === 'string' && typeof rec.text === 'string') return rec;
  const f = readJsonObject(store, KEY_FILE_BOOK);
  if (typeof f.name === 'string' && typeof f.text === 'string') {
    if (await idbPutFile(idb, f)) store.del(KEY_FILE_BOOK);
    return f;
  }
  return null;
}

/** Remove any remembered CSV file book from both localStorage and IndexedDB. */
export async function clearFileBook(store, {
  idb = (typeof indexedDB !== 'undefined' ? indexedDB : null),
} = {}) {
  store.del(KEY_FILE_BOOK);
  await idbDeleteFile(idb);
}
