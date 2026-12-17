// Persistence helpers: localStorage wrapper, JSON progress export/import, and IndexedDB fallback for large CSV books.
// Pure logic + injectable storage/IndexedDB backends so every path is unit-testable without a browser.

export const MAX_LOCAL_FILE_CHARS = 512 * 1024;
export const SAVE_PREFIX = 'loops_save_';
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

/** Write a progress key, evicting any cached localStorage CSV book if quota is tight. */
export function persistProgress(store, k, v, onFull) {
  if (store.set(k, v)) return true;
  if (store.get('loops_file_book') !== null) {
    store.del('loops_file_book');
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
  return out;
}

/** Read all solved hashes, in-progress puzzle saves, and last-opened location into a portable JSON object. */
export function exportProgress(store, now = new Date()) {
  let solved = [];
  try {
    const parsed = JSON.parse(store.get('loops_solved') || '[]');
    if (Array.isArray(parsed)) {
      solved = [...new Set(parsed.filter((h) => typeof h === 'string' && h.length > 0))];
    }
  } catch { /* ignore */ }

  let bookSolved = {};
  try {
    const parsed = JSON.parse(store.get('loops_book_solved') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof k === 'string' && Number.isInteger(v) && v >= 0) bookSolved[k] = v;
      }
    }
  } catch { /* ignore */ }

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
  try {
    const parsed = JSON.parse(store.get('loops_last') || 'null');
    if (parsed && typeof parsed === 'object' && typeof parsed.book === 'string' && Number.isInteger(parsed.idx) && parsed.idx >= 0) {
      last = { book: parsed.book, idx: parsed.idx };
    }
  } catch { /* ignore */ }

  return {
    app: 'loops',
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    solved,
    bookSolved,
    saves,
    last,
  };
}

/**
 * Parse and import a progress backup (JSON string or object) into `store`.
 * In default `merge` mode: unions `solved` hashes, keeps existing local saves (except filling in
 * missing saves or upgrading an unsolved local save with a solved backup save), and clears cached
 * `loops_book_solved` counts so the caller recomputes them accurately.
 */
export function importProgress(store, input, { mode = 'merge', onFull } = {}) {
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
      if (k.startsWith(SAVE_PREFIX) || k === 'loops_solved' || k === 'loops_book_solved') {
        store.del(k);
      }
    }
  }

  let existingSolved = new Set();
  if (mode !== 'replace') {
    try {
      const parsed = JSON.parse(store.get('loops_solved') || '[]');
      if (Array.isArray(parsed)) {
        existingSolved = new Set(parsed.filter((h) => typeof h === 'string' && h.length > 0));
      }
    } catch { /* ignore */ }
  }

  const mergedSolved = new Set(existingSolved);
  let solvedAdded = 0;
  for (const h of incomingSolved) {
    if (!mergedSolved.has(h)) {
      mergedSolved.add(h);
      solvedAdded++;
    }
  }

  let failed = 0;
  if (!persistProgress(store, 'loops_solved', JSON.stringify([...mergedSolved]), onFull)) {
    failed++;
  }

  let savesAdded = 0;
  let savesUpdated = 0;
  for (const [hash, payload] of incomingSaves.entries()) {
    const key = SAVE_PREFIX + hash;
    const hasLocal = store.get(key) !== null;
    if (!hasLocal) {
      if (persistProgress(store, key, JSON.stringify(payload), onFull)) savesAdded++;
      else failed++;
    } else if (mode === 'replace' || (!existingSolved.has(hash) && incomingSolved.has(hash))) {
      if (persistProgress(store, key, JSON.stringify(payload), onFull)) savesUpdated++;
      else failed++;
    }
  }

  // Merge bookSolved hints conservatively (recomputed on demand when books open)
  const mergedBookSolved = {};
  if (mode !== 'replace') {
    try {
      const prev = JSON.parse(store.get('loops_book_solved') || '{}');
      if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
        for (const [k, v] of Object.entries(prev)) {
          if (Number.isInteger(v) && v >= 0) mergedBookSolved[k] = v;
        }
      }
    } catch { /* ignore */ }
  }
  if (data.bookSolved && typeof data.bookSolved === 'object' && !Array.isArray(data.bookSolved)) {
    for (const [k, v] of Object.entries(data.bookSolved)) {
      if (typeof k === 'string' && Number.isInteger(v) && v >= 0) {
        mergedBookSolved[k] = Math.max(mergedBookSolved[k] || 0, v);
      }
    }
  }
  store.set('loops_book_solved', JSON.stringify(mergedBookSolved));

  if (data.last && typeof data.last === 'object' && typeof data.last.book === 'string'
    && Number.isInteger(data.last.idx) && data.last.idx >= 0 && !store.get('loops_last')) {
    store.set('loops_last', JSON.stringify({ book: data.last.book, idx: data.last.idx }));
  }

  return {
    solvedAdded,
    solvedTotal: mergedSolved.size,
    savesAdded,
    savesUpdated,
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
  } catch {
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
  } catch {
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
  } catch { /* ignore */ } finally {
    try { db?.close?.(); } catch { /* ignore */ }
  }
}

/**
 * Remember an uploaded CSV book across reloads.
 * Small files (<= 512 KB) use localStorage for instant synchronous load; larger files (or when
 * localStorage is full) spill cleanly into IndexedDB so they never block progress saves.
 */
export async function rememberFileBook(store, name, text, {
  idb = (typeof indexedDB !== 'undefined' ? indexedDB : null),
  maxLocalChars = MAX_LOCAL_FILE_CHARS,
} = {}) {
  if (text.length <= maxLocalChars) {
    const ok = store.set('loops_file_book', JSON.stringify({ name, text }));
    if (ok) {
      await idbDeleteFile(idb);
      return { saved: true, backend: 'localStorage' };
    }
    store.del('loops_file_book');
  } else {
    store.del('loops_file_book');
  }
  const okIdb = await idbPutFile(idb, { name, text });
  return okIdb ? { saved: true, backend: 'indexedDB' } : { saved: false, backend: 'session' };
}

/** Restore a previously remembered CSV file book from localStorage or IndexedDB. */
export async function restoreFileBook(store, {
  idb = (typeof indexedDB !== 'undefined' ? indexedDB : null),
} = {}) {
  try {
    const raw = store.get('loops_file_book');
    if (raw) {
      const f = JSON.parse(raw);
      if (f && typeof f.name === 'string' && typeof f.text === 'string') return f;
    }
  } catch { /* ignore */ }
  const rec = await idbGetFile(idb);
  if (rec && typeof rec.name === 'string' && typeof rec.text === 'string') return rec;
  return null;
}

/** Remove any remembered CSV file book from both localStorage and IndexedDB. */
export async function clearFileBook(store, {
  idb = (typeof indexedDB !== 'undefined' ? indexedDB : null),
} = {}) {
  store.del('loops_file_book');
  await idbDeleteFile(idb);
}
