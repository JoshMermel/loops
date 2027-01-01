// Cross-machine solved-progress sync via Firebase Auth (Google) + Firestore (`loops_users/{uid}`).
// Gracefully falls back to local-only mode whenever Firebase SDK is unavailable (e.g. offline / tests).

import {
  SAVE_PREFIX, KEY_SOLVED, KEY_BOOK_SOLVED, KEY_SOLVE_TIMES, KEY_ELAPSED_TIMES,
  KEY_OWNER, KEY_CLEARED_AT, KEY_LAST_SYNCED, KEY_DATA_EPOCH, KEY_ASIDE_PREFIX,
  readJsonList, parseBookCountEntry, readBookCountsRaw,
} from './storage_keys.js';
import { sanitizeTimeMap, mergeSolveTimeMaps } from './timer.js';

export const SYNC_COLLECTION = 'loops_users';
export const OWNER_KEY = KEY_OWNER;
export const CLEARED_KEY = KEY_CLEARED_AT;
const LAST_SYNCED_KEY = KEY_LAST_SYNCED;
export const EPOCH_KEY = KEY_DATA_EPOCH;
const PROGRESS_PREFIXES = [
  KEY_SOLVED, KEY_BOOK_SOLVED, KEY_SOLVE_TIMES, KEY_ELAPSED_TIMES,
  SAVE_PREFIX, KEY_CLEARED_AT, KEY_LAST_SYNCED,
];

export const FIREBASE_SDK_SCRIPTS = [
  {
    src: 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js',
    integrity: 'sha384-+qAK62g9QN3/svEPVxD7iHwif8nebCQV1sf/iTpd2MAi6+M44jT/dtvLhVKmWuwg',
  },
  {
    src: 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth-compat.js',
    integrity: 'sha384-K+SxO5bp1Ly6lZn4IFTEJfX5qYj0HF1mKtpUWL7YolF8aUpkBaOIiYnzqd8CGtcT',
  },
  {
    src: 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore-compat.js',
    integrity: 'sha384-1D+psA9+eBh0sZb1dZzMtrc8jF+cpBwReO4zJHZjsV8DapiJu8UfYWk9i47mMDeo',
  },
];

/** True only when this browser has previously signed in, so signed-out visitors never contact Google. */
export function shouldAutoLoadFirebase(store) {
  return Boolean(store && store.get(OWNER_KEY));
}

let sdkLoadPromise = null;
const loadedScriptsByDoc = new WeakMap();

const isFirebaseReady = () => Boolean(
  typeof globalThis !== 'undefined'
  && globalThis.firebase
  && typeof globalThis.firebase.auth === 'function'
  && typeof globalThis.firebase.firestore === 'function',
);

/** Load the pinned Firebase compat SDK scripts sequentially with SRI checks. */
export async function loadFirebaseSdk(doc = typeof document !== 'undefined' ? document : null) {
  if (isFirebaseReady()) return true;
  if (!doc || !doc.head) return false;
  if (!sdkLoadPromise) {
    let loaded = loadedScriptsByDoc.get(doc);
    if (!loaded) {
      loaded = new Set();
      loadedScriptsByDoc.set(doc, loaded);
    }
    sdkLoadPromise = (async () => {
      for (const { src, integrity } of FIREBASE_SDK_SCRIPTS) {
        if (loaded.has(src)) continue;
        await new Promise((resolve, reject) => {
          const s = doc.createElement('script');
          s.src = src;
          s.integrity = integrity;
          s.crossOrigin = 'anonymous';
          s.async = false;
          s.onload = () => { loaded.add(src); resolve(); };
          s.onerror = () => reject(new Error(`Failed to load ${src}`));
          doc.head.append(s);
        });
      }
      return isFirebaseReady();
    })().finally(() => {
      sdkLoadPromise = null;
    });
  }
  return sdkLoadPromise;
}

const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyB0a0ypQx03ZtyYlJ9EvBD0cJqryRqDINA',
  authDomain: 'multiverse-star-battle.firebaseapp.com',
  projectId: 'multiverse-star-battle',
  storageBucket: 'multiverse-star-battle.firebasestorage.app',
  messagingSenderId: '125582722457',
  appId: '1:125582722457:web:76e185dca1bbec297d7f08',
};

const isProgressKey = (key) => PROGRESS_PREFIXES.some((prefix) => key.startsWith(prefix));
const asidePrefix = (uid) => `${KEY_ASIDE_PREFIX}${uid}:`;

/** True if the store has any solved puzzles or in-progress board saves. */
export function hasProgress(store) {
  for (const key of store.keys()) {
    if (key === KEY_SOLVED) {
      if (readJsonList(store, key).length > 0) return true;
    } else if (key.startsWith(SAVE_PREFIX)) {
      return true;
    }
  }
  return false;
}

/** Delete all local progress keys (keeps settings, last-opened, and owner/aside keys). */
function dropProgress(store) {
  for (const key of store.keys().filter(isProgressKey)) store.del(key);
}

function moveKey(store, from, to, value = store.get(from)) {
  if (value === null || value === undefined) {
    store.del(from);
    return true;
  }
  if (!store.set(to, value)) return false;
  store.del(from);
  return true;
}

function combineSaved(name, current, other) {
  if (current === null) return other;
  if (name === KEY_SOLVED) {
    try {
      const a = JSON.parse(current);
      const b = JSON.parse(other);
      if (Array.isArray(a) && Array.isArray(b)) {
        return JSON.stringify([...new Set([...a, ...b].filter((h) => typeof h === 'string' && h.length > 0))]);
      }
    } catch { /* keep current */ }
  }
  if (name === KEY_SOLVE_TIMES) {
    try {
      return JSON.stringify(mergeSolveTimeMaps(JSON.parse(current), JSON.parse(other)));
    } catch { /* keep current */ }
  }
  if (name === KEY_ELAPSED_TIMES) {
    try {
      const merged = {
        ...sanitizeTimeMap(JSON.parse(other), { positiveOnly: false }),
        ...sanitizeTimeMap(JSON.parse(current), { positiveOnly: false }),
      };
      return JSON.stringify(merged);
    } catch { /* keep current */ }
  }
  return current;
}

/** Set aside current progress under `loops_aside:<uid>:` so another account can use this browser. */
function setProgressAside(store, uid) {
  for (const key of store.keys().filter(isProgressKey)) {
    if (!moveKey(store, key, asidePrefix(uid) + key)) {
      restoreProgress(store, uid);
      return false;
    }
  }
  return true;
}

/** Restore progress previously set aside for `uid`, merging `loops_solved` with any current solves. */
function restoreProgress(store, uid) {
  const prefix = asidePrefix(uid);
  let restored = false;
  for (const key of store.keys()) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    if (name === KEY_BOOK_SOLVED) {
      store.del(key);
      continue;
    }
    const value = combineSaved(name, store.get(name), store.get(key));
    if (moveKey(store, key, name, value)) restored = true;
  }
  if (restored) store.del(KEY_BOOK_SOLVED);
  return restored;
}

const readSolvedList = (store, key = KEY_SOLVED) => readJsonList(store, key);
const readBookCounts = (store) => readBookCountsRaw(store);

function defaultFirebaseAdapter() {
  const fb = typeof globalThis !== 'undefined' ? globalThis.firebase : undefined;
  if (!fb) return null;
  try {
    if (!fb.apps || fb.apps.length === 0) fb.initializeApp(FIREBASE_CONFIG);
    return {
      db: fb.firestore(),
      auth: fb.auth(),
      createGoogleProvider: () => new fb.auth.GoogleAuthProvider(),
      arrayUnion: (...items) => fb.firestore.FieldValue.arrayUnion(...items),
    };
  } catch (err) {
    console.warn('Firebase failed to initialize; continuing in local-only mode.', err);
    return null;
  }
}

/**
 * Create a cloud-sync controller for solved puzzle hashes.
 * Injectable for unit testing without network or DOM.
 */
export function createCloudSync({
  store,
  persistProgress = (k, v) => store.set(k, v),
  firebaseAdapter = defaultFirebaseAdapter(),
  win = typeof window !== 'undefined' ? window : null,
  getBookVersions = null,
  getVerifiedBookCounts = null,
  onAuthChange,
  onSdkReady,
  onCloudDataLoaded,
  onDataReplaced,
  onAccountMismatch,
  onSwitchFailed,
} = {}) {
  let db = firebaseAdapter?.db || null;
  let auth = firebaseAdapter?.auth || null;
  let createGoogleProvider = firebaseAdapter?.createGoogleProvider || null;
  let arrayUnion = firebaseAdapter?.arrayUnion || null;

  let user = null;
  let promptingUid = null;
  let authWired = false;

  const ownsLocalData = () => {
    if (!user || !db) return false;
    const owner = store.get(OWNER_KEY);
    return owner === null || owner === user.uid;
  };

  const tellOtherTabs = () => {
    store.set(EPOCH_KEY, String(Date.now()));
  };

  const onStorage = (e) => {
    if (e && e.key === EPOCH_KEY) onDataReplaced?.();
  };
  win?.addEventListener?.('storage', onStorage);

  async function syncToCloud() {
    const activeUser = user;
    if (!activeUser || !ownsLocalData()) return;
    const solved = readSolvedList(store);
    const bookCounts = readBookCounts(store);
    const hasCounts = Object.keys(bookCounts).length > 0;
    if (solved.length === 0 && !hasCounts) return;
    const payload = {};
    if (solved.length > 0) payload.solved = arrayUnion(...solved);
    if (hasCounts) payload.bookCounts = bookCounts;
    try {
      await db.collection(SYNC_COLLECTION).doc(activeUser.uid).set(payload, { merge: true });
      if (user !== activeUser || !ownsLocalData()) return;
      store.set(LAST_SYNCED_KEY, JSON.stringify(solved));
    } catch (err) {
      console.error('Error syncing solves to cloud', err);
    }
  }

  async function syncFromCloud() {
    const activeUser = user;
    if (!activeUser || !ownsLocalData()) return;
    try {
      const docRef = db.collection(SYNC_COLLECTION).doc(activeUser.uid);
      const docSnap = await docRef.get();
      if (user !== activeUser || !ownsLocalData()) return;
      const data = docSnap && docSnap.exists ? (docSnap.data() || {}) : {};

      const cloudClearedAt = Number(data.clearedAt) || 0;
      const lastSeen = store.get(CLEARED_KEY);
      const localClearedAt = Number(lastSeen) || 0;
      if (lastSeen !== null && localClearedAt > cloudClearedAt) {
        // Local clear is newer than cloud (e.g. cleared while offline): replace the doc so old
        // nested `bookCounts` map keys are genuinely removed (Firestore `{ merge: true }` deep-merges maps).
        const localSolved = readSolvedList(store);
        const localCounts = readBookCounts(store);
        await docRef.set({ solved: localSolved, bookCounts: localCounts, clearedAt: localClearedAt });
        if (user !== activeUser || !ownsLocalData()) return;
        store.set(LAST_SYNCED_KEY, JSON.stringify(localSolved));
        onCloudDataLoaded?.();
        return;
      }

      const cleared = lastSeen !== null && cloudClearedAt > localClearedAt;
      if (cleared) {
        const lastSyncedRaw = store.get(LAST_SYNCED_KEY);
        const lastSynced = lastSyncedRaw !== null ? new Set(readSolvedList(store, LAST_SYNCED_KEY)) : null;
        const survivingSolved = lastSynced
          ? readSolvedList(store).filter((h) => !lastSynced.has(h))
          : [];
        dropProgress(store);
        if (survivingSolved.length > 0) {
          persistProgress(KEY_SOLVED, JSON.stringify(survivingSolved));
        }
      }
      store.set(CLEARED_KEY, String(cloudClearedAt));

      const localSolved = readSolvedList(store);
      const cloudSolved = Array.isArray(data.solved)
        ? [...new Set(data.solved.filter((h) => typeof h === 'string' && h.length > 0))]
        : [];
      const merged = [...new Set([...localSolved, ...cloudSolved])];
      let savedSolved = true;
      if (merged.length !== localSolved.length) {
        savedSolved = persistProgress(KEY_SOLVED, JSON.stringify(merged));
      }
      if (savedSolved) store.set(LAST_SYNCED_KEY, JSON.stringify(merged));

      // Merge version-tagged per-book solved counts so unopened books show counts without ever
      // resurrecting stale counts from before a book rebuild (unversioned or mismatched entries are ignored).
      const bookVersions = getBookVersions ? (getBookVersions() || {}) : null;
      const cloudCountsRaw = data.bookCounts && typeof data.bookCounts === 'object' && !Array.isArray(data.bookCounts)
        ? data.bookCounts
        : {};
      const localCounts = readBookCounts(store);
      let countsChanged = false;
      if (bookVersions) {
        for (const [id, entry] of Object.entries(localCounts)) {
          const expV = bookVersions[id];
          if (expV && entry.v !== expV) {
            delete localCounts[id];
            countsChanged = true;
          }
        }
      }
      for (const [id, raw] of Object.entries(cloudCountsRaw)) {
        const inc = parseBookCountEntry(raw);
        if (!inc || !inc.v || inc.n > merged.length) continue;
        const expV = bookVersions && typeof bookVersions[id] === 'string' ? bookVersions[id] : '';
        if (expV && inc.v !== expV) continue;
        const loc = localCounts[id];
        if (!loc || !loc.v || (loc.v === inc.v && inc.n > loc.n)) {
          localCounts[id] = inc;
          countsChanged = true;
        }
      }
      // Counts recomputed directly from real loaded book rows are ground truth and can replace
      // an inflated cloud count for the same version (e.g. after a stale offline cache poisoned it).
      const verifiedIds = new Set();
      const verifiedRaw = getVerifiedBookCounts ? (getVerifiedBookCounts(merged) || {}) : {};
      for (const [id, raw] of Object.entries(verifiedRaw)) {
        const ver = parseBookCountEntry(raw);
        if (!ver || !ver.v) continue;
        const expV = bookVersions && typeof bookVersions[id] === 'string' ? bookVersions[id] : '';
        if (expV && ver.v !== expV) continue;
        verifiedIds.add(id);
        const loc = localCounts[id];
        if (!loc || loc.v !== ver.v || loc.n !== ver.n) {
          localCounts[id] = ver;
          countsChanged = true;
        }
      }
      if (countsChanged) {
        persistProgress(KEY_BOOK_SOLVED, JSON.stringify(localCounts));
      }

      if (cleared) {
        tellOtherTabs();
        onDataReplaced?.();
      } else {
        onCloudDataLoaded?.();
      }

      const localCountsNewer = Object.entries(localCounts).some(([id, loc]) => {
        if (!loc.v) return false;
        const c = parseBookCountEntry(cloudCountsRaw[id]);
        return !c || c.v !== loc.v || (verifiedIds.has(id) ? loc.n !== c.n : loc.n > c.n);
      });
      if (merged.length > cloudSolved.length || localCountsNewer) {
        await syncToCloud();
      }
    } catch (err) {
      console.warn('Cloud sync unavailable; continuing with local data only.', err);
    }
  }

  async function connectAccount() {
    const activeUser = user;
    if (!activeUser || !db) return;
    const owner = store.get(OWNER_KEY);
    const changingHands = owner !== null && owner !== activeUser.uid;
    let choice = 'switch';
    if (changingHands && hasProgress(store)) {
      if (!onAccountMismatch) return;
      promptingUid = activeUser.uid;
      try {
        choice = await onAccountMismatch(activeUser);
      } finally {
        if (promptingUid === activeUser.uid) promptingUid = null;
      }
      if (user !== activeUser) return;
      if (choice !== 'switch' && choice !== 'merge') {
        await signOut();
        return;
      }
    }

    let replaced = false;
    if (changingHands && choice === 'switch') {
      if (!setProgressAside(store, owner)) {
        onSwitchFailed?.();
        await signOut();
        return;
      }
      replaced = true;
    }
    store.set(OWNER_KEY, activeUser.uid);
    if (restoreProgress(store, activeUser.uid)) replaced = true;
    if (changingHands && choice === 'merge') store.del(CLEARED_KEY);
    if (replaced) {
      tellOtherTabs();
      onDataReplaced?.();
    }
    await syncFromCloud();
  }

  async function signIn() {
    if (!auth || !createGoogleProvider) {
      console.warn('Cloud sign-in is unavailable right now (Firebase did not load).');
      return false;
    }
    try {
      await auth.signInWithPopup(createGoogleProvider());
      return true;
    } catch (err) {
      if (err && err.code === 'auth/popup-blocked') return 'popup-blocked';
      console.error('Sign-in error', err);
      return false;
    }
  }

  async function signOut() {
    if (!auth) return;
    try {
      await auth.signOut();
    } catch (err) {
      console.error('Sign-out error', err);
    }
  }

  function pushSolved(hash) {
    const activeUser = user;
    if (!hash || !activeUser || !ownsLocalData()) return;
    db.collection(SYNC_COLLECTION).doc(activeUser.uid).set({
      solved: arrayUnion(hash),
      bookCounts: readBookCounts(store),
    }, { merge: true }).then(() => {
      if (user !== activeUser || !ownsLocalData()) return;
      const synced = readSolvedList(store, LAST_SYNCED_KEY);
      if (!synced.includes(hash)) {
        synced.push(hash);
        store.set(LAST_SYNCED_KEY, JSON.stringify(synced));
      }
    }).catch((err) => console.error('Error pushing solve to cloud', err));
  }

  async function syncNow() {
    if (!ownsLocalData()) return;
    await syncFromCloud();
  }

  function clearAllAndSync() {
    const syncing = ownsLocalData();
    const hadOwner = Boolean(user || store.get(OWNER_KEY));
    const lastCleared = Number(store.get(CLEARED_KEY)) || 0;
    dropProgress(store);

    if (hadOwner) {
      const clearedAt = Math.max(Date.now(), lastCleared + 1);
      store.set(CLEARED_KEY, String(clearedAt));
      if (syncing) {
        // Replace the doc (no `{ merge: true }`) so nested `bookCounts` keys are actually cleared in Firestore.
        db.collection(SYNC_COLLECTION).doc(user.uid).set(
          { solved: [], bookCounts: {}, clearedAt },
        ).catch((err) => console.error('Error clearing cloud data', err));
      }
    }
    tellOtherTabs();
  }

  function wireAuth() {
    if (!auth || authWired) return;
    authWired = true;
    auth.onAuthStateChanged((nextUser) => {
      const next = nextUser || null;
      if (promptingUid && next && next.uid === promptingUid) return;
      user = next;
      onAuthChange?.(user);
      if (user) connectAccount();
    });
    auth.getRedirectResult?.().catch((err) => {
      console.error('Redirect sign-in error', err);
    });
  }
  wireAuth();

  function connectSdk(nextAdapter = defaultFirebaseAdapter()) {
    if (!nextAdapter) {
      onSdkReady?.(false);
      return false;
    }
    db = nextAdapter.db || null;
    auth = nextAdapter.auth || null;
    createGoogleProvider = nextAdapter.createGoogleProvider || null;
    arrayUnion = nextAdapter.arrayUnion || null;
    wireAuth();
    onSdkReady?.(Boolean(auth && db));
    return Boolean(auth && db);
  }

  return {
    isAvailable: () => Boolean(auth && db),
    getUser: () => user,
    connectSdk,
    signIn,
    signOut,
    pushSolved,
    syncNow,
    clearAllAndSync,
    dispose() {
      win?.removeEventListener?.('storage', onStorage);
    },
  };
}
