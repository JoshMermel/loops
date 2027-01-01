// Pure, DOM-free book & puzzle navigation controller: race-guarded openBook,
// puzzle compilation/rotation/history restore, custom & file-book management, and deep-link routing.
import { compile, parseCsv, toCsv, isSolved, puzzleHash } from './core.js';
import { rotatePuzzleCW, rotateMarksCW, chooseLayout } from './rotate.js';
import { KEY_LAST, KEY_BOOK_IDX, KEY_CUSTOM_BOOK, MAX_CUSTOM_PUZZLES, readJsonObject } from './storage_keys.js';
import { parseBookPos, resolveBookPosition, saveKey } from './session.js';

export const CUSTOM_BOOK_ID = 'file:custom-builder';
const CUSTOM_BOOK_NAME = 'Custom Builder';
const CUSTOM_BOOK_GROUP = 'Puzzle Builder';

export function usesSquareDims(P) {
  if (!P) return false;
  const has = (flag, field) => Boolean(P[flag] ?? (P[field] && P[field].length));
  return Boolean(
    (has('hasSlither', 'slither') || has('hasCorral', 'corral') || has('hasVslither', 'vslither') || has('hasBlockSlither', 'blocks'))
    && !(P.clueCells ? P.clueCells.length : (P.clues && P.clues.length))
    && !P.fullBoard && !has('hasVoids', 'voids')
    && !has('hasMidloop', 'midloop') && !has('hasCastle', 'castle')
    && !has('hasGeradeweg', 'geradeweg') && !has('hasShingoki', 'shingoki') && !has('hasBalance', 'balance')
    && !has('hasMyopia', 'myopia') && !has('hasRegions', 'regions') && !has('hasWaterwalk', 'waterwalk')
    && !has('hasSwitchback', 'switchback') && !has('hasInnieOutie', 'innieoutie') && !has('hasTurncoat', 'turncoat')
    && !has('hasCorridorElbow', 'corridorelbow') && !has('hasMukkonn', 'mukkonn') && !has('hasDotchi', 'dotchi'),
  );
}

export function createNavigator({
  state,
  store,
  progress,
  sessionHistory,
  fetchText,
  onEnsureArmoryStates = null,
  onEnsureStuckStates = null,
  resolveArmoryRule = null,
  isOnline = () => true,
  isSaveData = () => Boolean(typeof navigator !== 'undefined' && navigator.connection && navigator.connection.saveData),
  persistProgress,
  toast,
  loadMarks,
  freshMarks = null,
  getViewportSpace,
  onBeforeOpenPuzzle,
  onAfterOpenPuzzle,
  onBookLoaded,
  onBooksChanged,
  onCustomBookSynced = null,
  onLastSaveRaw,
}) {
  let openBookSeq = 0;
  let defaultBookId = null;
  let prevRegularBookId = null;
  let customPersistFailed = false;
  const inFlight = new Map();
  let prefetchActive = 0;
  const MAX_PREFETCH = 2;

  const setDefaultBookId = (id) => { defaultBookId = id; };

  function fetchBook(entry) {
    if (entry.puzzles) return Promise.resolve(entry.puzzles);
    if (state.loaded.has(entry.id)) return Promise.resolve(state.loaded.get(entry.id));
    if (inFlight.has(entry.id)) return inFlight.get(entry.id);
    const p = (async () => {
      const text = await fetchText(entry.file);
      const raw = parseCsv(text);
      if (!raw.length) throw new Error('empty book');
      state.loaded.set(entry.id, raw);
      return raw;
    })().finally(() => {
      inFlight.delete(entry.id);
    });
    inFlight.set(entry.id, p);
    return p;
  }

  function prefetchBook(entry) {
    if (!entry || !entry.file || entry.puzzles) return false;
    if (state.loaded.has(entry.id) || inFlight.has(entry.id)) return false;
    if (!isOnline() || isSaveData()) return false;
    if (prefetchActive >= MAX_PREFETCH) return false;
    prefetchActive++;
    fetchBook(entry).catch(() => {}).finally(() => { prefetchActive--; });
    if (entry.id === 'armory' && onEnsureArmoryStates) {
      Promise.resolve(onEnsureArmoryStates()).catch(() => {});
    } else if (entry.id.endsWith('-stuck') && onEnsureStuckStates) {
      Promise.resolve(onEnsureStuckStates()).catch(() => {});
    }
    return true;
  }

  const readBookIndices = () => readJsonObject(store, KEY_BOOK_IDX);

  function savedBookPos(bookId) {
    return parseBookPos(readBookIndices()[bookId]);
  }

  function writeBookIdx(bookId, idx, h = '') {
    const map = readBookIndices();
    map[bookId] = h ? { idx, h } : idx;
    store.set(KEY_BOOK_IDX, JSON.stringify(map));
  }

  function openPuzzle(idx, { forceFresh = false } = {}) {
    const book = state.book;
    if (!book || !book.puzzles.length) return;
    if (onBeforeOpenPuzzle) onBeforeOpenPuzzle();
    sessionHistory.stash(state.baseP, state.rotP, state.rotated, state.undo, state.redo);
    idx = Math.max(0, Math.min(Math.trunc(idx) || 0, book.puzzles.length - 1));
    state.idx = idx;
    state.armoryRule = book.id === 'armory' && resolveArmoryRule
      ? resolveArmoryRule(idx, state.armoryRule)
      : null;
    const raw = book.puzzles[idx];
    const baseP = raw.N ? raw : compile(raw);
    book.puzzles[idx] = baseP;
    state.baseP = baseP;
    state.rotP = baseP.rows !== baseP.cols ? rotatePuzzleCW(baseP) : null;

    const { availW, availH, minHeightPx } = getViewportSpace();
    const layout = chooseLayout(baseP.rows, baseP.cols, availW, availH, state.rotOverride, { minHeightPx });
    state.rotated = layout.rotated;
    state.P = state.rotated ? state.rotP : baseP;
    const canonMarks = (forceFresh && freshMarks) ? freshMarks(baseP) : loadMarks(baseP);
    if (onLastSaveRaw) onLastSaveRaw(store.get(saveKey(baseP)));
    state.marks = state.rotated ? rotateMarksCW(baseP, state.rotP, canonMarks) : canonMarks;
    const restored = forceFresh ? { undo: [], redo: [] } : sessionHistory.restore(baseP, state.rotP, state.rotated);
    state.undo = restored.undo;
    state.redo = restored.redo;
    state.hint = null;
    state.lastCell = -1;
    state.solved = isSolved(state.P, state.marks.edges);

    if (onAfterOpenPuzzle) onAfterOpenPuzzle({ book, idx, baseP, layout });
    const h = puzzleHash(baseP);
    const lastEntry = { book: book.id, idx, h };
    if (book.id === 'armory' && state.armoryRule) lastEntry.rule = state.armoryRule;
    store.set(KEY_LAST, JSON.stringify(lastEntry));
    writeBookIdx(book.id, idx, h);
  }

  async function openBook(bookId, pos = 0, { fromShare = false, armoryRule = null, forceFresh = false } = {}) {
    const entry = state.books.find((b) => b.id === bookId);
    if (!entry) return false;
    const seq = ++openBookSeq;
    let raw;
    try {
      const [bookRows] = await Promise.all([
        fetchBook(entry),
        entry.id === 'armory' && onEnsureArmoryStates ? onEnsureArmoryStates()
          : entry.id.endsWith('-stuck') && onEnsureStuckStates ? onEnsureStuckStates()
          : null,
      ]);
      raw = bookRows;
    } catch {
      if (seq === openBookSeq) {
        toast(!isOnline()
          ? `You're offline — "${entry.name}" isn't saved for offline play.`
          : `Could not load "${entry.name}".`);
      }
      return false;
    }
    if (seq !== openBookSeq) return false;
    if (!entry.id.startsWith('file:')) prevRegularBookId = entry.id;
    state.book = { id: entry.id, name: entry.name, v: entry.v || '', puzzles: raw };
    state.rotOverride = null;
    state.armoryRule = entry.id === 'armory' ? (armoryRule || null) : null;
    progress.recordBookSolved(state.book);
    if (onBookLoaded) onBookLoaded(state.book);
    const resolved = resolveBookPosition(raw, pos);
    openPuzzle(resolved.idx, { forceFresh });
    if (fromShare && resolved.hashMissing) {
      toast('That linked puzzle was replaced in a book update — opened the puzzle in its spot instead.');
    }
    return true;
  }

  async function openRandomFrom(chosen, pickIndex) {
    if (!chosen) return { ok: false, allSolved: false };
    const seq = ++openBookSeq;
    let raw;
    try {
      const [bookRows] = await Promise.all([
        fetchBook(chosen),
        chosen.id === 'armory' && onEnsureArmoryStates ? onEnsureArmoryStates()
          : chosen.id.endsWith('-stuck') && onEnsureStuckStates ? onEnsureStuckStates()
          : null,
      ]);
      raw = bookRows;
    } catch {
      if (seq === openBookSeq) {
        toast(!isOnline()
          ? `You're offline — "${chosen.name}" isn't saved for offline play.`
          : `Could not load "${chosen.name}".`);
      }
      return { ok: false, allSolved: false };
    }
    if (seq !== openBookSeq) return { ok: false, allSolved: false };
    const { idx, allSolved } = pickIndex(raw);
    if (idx < 0) return { ok: false, allSolved: false };
    if (!chosen.id.startsWith('file:')) prevRegularBookId = chosen.id;
    state.book = { id: chosen.id, name: chosen.name, v: chosen.v || '', puzzles: raw };
    state.rotOverride = null;
    progress.recordBookSolved(state.book);
    if (onBookLoaded) onBookLoaded(state.book);
    openPuzzle(idx);
    return { ok: true, allSolved: Boolean(allSolved) };
  }

  function fallbackBookId() {
    if (prevRegularBookId && state.books.some((b) => b.id === prevRegularBookId)) return prevRegularBookId;
    if (defaultBookId && state.books.some((b) => b.id === defaultBookId)) return defaultBookId;
    const reg = state.books.find((b) => !b.id.startsWith('file:'));
    return reg ? reg.id : (state.books[0]?.id || null);
  }

  function readStoredCustomPuzzles(reuseList = null) {
    try {
      const raw = store.get(KEY_CUSTOM_BOOK);
      const parsed = raw ? parseCsv(raw) : [];
      if (!parsed || !parsed.length) return [];
      const byHash = new Map();
      if (reuseList) {
        for (const p of reuseList) byHash.set(puzzleHash(p), p);
      }
      const out = [];
      const seen = new Set();
      for (const p of parsed) {
        const h = puzzleHash(p);
        if (seen.has(h)) continue;
        seen.add(h);
        out.push(byHash.get(h) || p);
      }
      return out;
    } catch {
      return [];
    }
  }

  function mergeCustomByHash(baseList, extraList) {
    const out = baseList.slice();
    const seen = new Set(out.map((p) => puzzleHash(p)));
    for (const p of extraList || []) {
      const h = puzzleHash(p);
      if (seen.has(h)) continue;
      seen.add(h);
      out.push(p);
    }
    return out;
  }

  async function restoreFileBook() {
    const puzzles = readStoredCustomPuzzles();
    if (puzzles.length) {
      state.books.push({ id: CUSTOM_BOOK_ID, name: CUSTOM_BOOK_NAME, group: CUSTOM_BOOK_GROUP, puzzles, count: puzzles.length });
    }
  }

  function upsertCustomPuzzle(compiled, { dedupe = false, fullMsg } = {}) {
    let entry = state.books.find((b) => b.id === CUSTOM_BOOK_ID);
    const stored = readStoredCustomPuzzles(entry?.puzzles);
    const list = (customPersistFailed && entry)
      ? mergeCustomByHash(stored, entry.puzzles)
      : stored.slice();
    const targetHash = puzzleHash(compiled);
    const existingIdx = list.findIndex((p) => puzzleHash(p) === targetHash);

    if (!entry) {
      entry = { id: CUSTOM_BOOK_ID, name: CUSTOM_BOOK_NAME, group: CUSTOM_BOOK_GROUP, puzzles: [], count: 0 };
      state.books.push(entry);
    }
    if (dedupe && existingIdx >= 0) {
      entry.puzzles = list;
      entry.count = list.length;
      return openBook(CUSTOM_BOOK_ID, existingIdx);
    }

    if (existingIdx >= 0) {
      list.splice(existingIdx, 1);
    }
    list.push(compiled);
    let dropped = 0;
    while (list.length > MAX_CUSTOM_PUZZLES) {
      list.shift();
      dropped++;
    }
    entry.puzzles = list;
    entry.count = list.length;
    const saved = persistProgress(KEY_CUSTOM_BOOK, toCsv(list));
    customPersistFailed = !saved;
    return openBook(CUSTOM_BOOK_ID, list.length - 1).then((ok) => {
      if (!saved && fullMsg) toast(fullMsg);
      else if (dropped > 0) {
        toast(dropped === 1
          ? `Reached the ${MAX_CUSTOM_PUZZLES}-puzzle custom limit — dropped the oldest custom puzzle.`
          : `Reached the ${MAX_CUSTOM_PUZZLES}-puzzle custom limit — dropped the ${dropped} oldest custom puzzles.`);
      }
      return ok;
    });
  }

  function appendCustomPuzzle(res) {
    const parsed = parseCsv(res.csv);
    if (!parsed.length) return Promise.resolve(false);
    return upsertCustomPuzzle(compile(parsed[0]), {
      fullMsg: 'Saved custom puzzle for this session only (browser storage is full).',
    });
  }

  async function deleteCurrentCustomPuzzle() {
    if (!state.book || state.book.id !== CUSTOM_BOOK_ID) return;
    const entry = state.books.find((b) => b.id === CUSTOM_BOOK_ID);
    if (!entry || !entry.puzzles.length) return;
    const delIdx = state.idx;
    const target = state.baseP || entry.puzzles[delIdx];
    const targetHash = target ? puzzleHash(target) : '';
    const stored = readStoredCustomPuzzles(entry.puzzles);
    const base = stored.length ? stored : entry.puzzles.slice();
    const list = targetHash
      ? base.filter((p) => puzzleHash(p) !== targetHash)
      : base.filter((_, i) => i !== delIdx);
    if (!list.length) {
      store.del(KEY_CUSTOM_BOOK);
      customPersistFailed = false;
      state.books = state.books.filter((b) => b.id !== CUSTOM_BOOK_ID);
      const nextId = fallbackBookId();
      const ok = nextId ? await openBook(nextId, savedBookPos(nextId)) : true;
      if (onBooksChanged) onBooksChanged();
      if (ok) toast('Deleted last custom puzzle.');
      return;
    }
    entry.puzzles = list;
    entry.count = list.length;
    const saved = persistProgress(KEY_CUSTOM_BOOK, toCsv(list));
    customPersistFailed = !saved;
    await openBook(CUSTOM_BOOK_ID, Math.min(delIdx, list.length - 1));
    if (onBooksChanged) onBooksChanged();
    toast('Deleted puzzle.');
  }

  async function syncCustomBookFromStorage({ silent = false } = {}) {
    const entry = state.books.find((b) => b.id === CUSTOM_BOOK_ID);
    const stored = readStoredCustomPuzzles(entry?.puzzles);
    if (!stored.length) {
      if (entry) state.books = state.books.filter((b) => b.id !== CUSTOM_BOOK_ID);
      if (state.book && state.book.id === CUSTOM_BOOK_ID) {
        const nextId = fallbackBookId();
        if (nextId) await openBook(nextId, savedBookPos(nextId));
        if (!silent) toast('Custom puzzles were cleared in another tab.');
      }
      if (onBooksChanged) onBooksChanged();
      return;
    }
    if (!entry) {
      state.books.push({
        id: CUSTOM_BOOK_ID,
        name: CUSTOM_BOOK_NAME,
        group: CUSTOM_BOOK_GROUP,
        puzzles: stored,
        count: stored.length,
      });
    } else {
      entry.puzzles = stored;
      entry.count = stored.length;
    }
    if (state.book && state.book.id === CUSTOM_BOOK_ID) {
      state.book.puzzles = stored;
      const curHash = state.baseP ? puzzleHash(state.baseP) : '';
      const nextIdx = curHash ? stored.findIndex((p) => puzzleHash(p) === curHash) : -1;
      if (nextIdx >= 0) {
        state.idx = nextIdx;
        writeBookIdx(CUSTOM_BOOK_ID, nextIdx, curHash);
        if (onCustomBookSynced) onCustomBookSynced({ deletedCurrent: false });
      } else {
        await openBook(CUSTOM_BOOK_ID, Math.min(state.idx, stored.length - 1));
        if (!silent) toast('That custom puzzle was deleted in another tab.');
      }
    }
    if (onBooksChanged) onBooksChanged();
  }

  async function removeFileBook(b) {
    if (!b || !b.id.startsWith('file:')) return;
    const wasCurrent = Boolean(state.book && state.book.id === b.id);
    if (b.id === CUSTOM_BOOK_ID) store.del(KEY_CUSTOM_BOOK);
    state.books = state.books.filter((x) => x.id !== b.id);
    if (wasCurrent) {
      const nextId = fallbackBookId();
      if (nextId) await openBook(nextId, savedBookPos(nextId));
    }
    if (onBooksChanged) onBooksChanged();
    toast(b.id === CUSTOM_BOOK_ID ? 'Cleared Custom Builder.' : `Removed "${b.name}".`);
  }

  function openSharedCustomPuzzle(compiled) {
    return upsertCustomPuzzle(compiled, {
      dedupe: true,
      fullMsg: 'Loaded shared custom puzzle for this session only (browser storage is full).',
    });
  }

  function resolveInitialTarget({ reqBook, reqPuzzle, reqHash, reqRule = '', fallbackDefault }) {
    const parsedLast = readJsonObject(store, KEY_LAST);
    const last = typeof parsedLast.book === 'string' && Number.isInteger(parsedLast.idx) ? parsedLast : null;
    let bookId = reqBook || (last && last.book) || fallbackDefault || state.books[0].id;
    const known = state.books.some((b) => b.id === bookId);
    const validDefault = fallbackDefault && state.books.some((b) => b.id === fallbackDefault)
      ? fallbackDefault
      : state.books[0].id;
    if (!known) bookId = validDefault;
    const hasUrlPos = known && (reqPuzzle !== null || Boolean(reqHash));
    const pos = !known ? savedBookPos(bookId)
      : hasUrlPos ? { idx: reqPuzzle !== null ? Math.max(0, (+reqPuzzle || 1) - 1) : 0, h: reqHash }
      : (last && last.book === bookId ? parseBookPos(last) : savedBookPos(bookId));
    const armoryRule = bookId === 'armory'
      ? (reqRule || (!reqBook && last && last.book === 'armory' && typeof last.rule === 'string' ? last.rule : ''))
      : '';
    return {
      bookId,
      pos,
      known,
      fromShare: Boolean(known && reqHash),
      armoryRule: armoryRule || null,
      forceFresh: Boolean(known && reqBook === 'armory' && (reqRule || reqPuzzle !== null)),
    };
  }

  return {
    fetchBook,
    prefetchBook,
    openPuzzle,
    openBook,
    openRandomFrom,
    savedBookPos,
    writeBookIdx,
    setDefaultBookId,
    fallbackBookId,
    restoreFileBook,
    appendCustomPuzzle,
    deleteCurrentCustomPuzzle,
    syncCustomBookFromStorage,
    removeFileBook,
    openSharedCustomPuzzle,
    resolveInitialTarget,
  };
}
