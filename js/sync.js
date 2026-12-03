// Cross-machine solved-progress sync via Firebase Auth (Google) + Firestore (`loops_users/{uid}`).
// Gracefully falls back to local-only mode whenever Firebase SDK is unavailable (e.g. offline / tests).

export const SYNC_COLLECTION = 'loops_users';
export const OWNER_KEY = 'loops_owner';
export const CLEARED_KEY = 'loops_cleared_at';
export const EPOCH_KEY = 'loops_data_epoch';
export const PROGRESS_PREFIXES = ['loops_solved', 'loops_book_solved', 'loops_save_', 'loops_cleared_at'];

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyB0a0ypQx03ZtyYlJ9EvBD0cJqryRqDINA',
  authDomain: 'multiverse-star-battle.firebaseapp.com',
  projectId: 'multiverse-star-battle',
  storageBucket: 'multiverse-star-battle.firebasestorage.app',
  messagingSenderId: '125582722457',
  appId: '1:125582722457:web:76e185dca1bbec297d7f08',
};

const isProgressKey = (key) => PROGRESS_PREFIXES.some((prefix) => key.startsWith(prefix));
export const asidePrefix = (uid) => `loops_aside:${uid}:`;

/** True if the store has any solved puzzles or in-progress board saves. */
export function hasProgress(store) {
  for (const key of store.keys()) {
    if (key === 'loops_solved') {
      try {
        const arr = JSON.parse(store.get(key) || '[]');
        if (Array.isArray(arr) && arr.length > 0) return true;
      } catch { /* ignore */ }
    } else if (key.startsWith('loops_save_')) {
      return true;
    }
  }
  return false;
}

/** Delete all local progress keys (keeps settings, last-opened, and owner/aside keys). */
export function dropProgress(store) {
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
  if (name === 'loops_solved') {
    try {
      const a = JSON.parse(current);
      const b = JSON.parse(other);
      if (Array.isArray(a) && Array.isArray(b)) {
        return JSON.stringify([...new Set([...a, ...b].filter((h) => typeof h === 'string' && h.length > 0))]);
      }
    } catch { /* keep current */ }
  }
  return current;
}

/** Set aside current progress under `loops_aside:<uid>:` so another account can use this browser. */
export function setProgressAside(store, uid) {
  for (const key of store.keys().filter(isProgressKey)) {
    if (!moveKey(store, key, asidePrefix(uid) + key)) {
      restoreProgress(store, uid);
      return false;
    }
  }
  return true;
}

/** Restore progress previously set aside for `uid`, merging `loops_solved` with any current solves. */
export function restoreProgress(store, uid) {
  const prefix = asidePrefix(uid);
  let restored = false;
  for (const key of store.keys()) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    if (name === 'loops_book_solved') {
      store.del(key);
      continue;
    }
    const value = combineSaved(name, store.get(name), store.get(key));
    if (moveKey(store, key, name, value)) restored = true;
  }
  if (restored) store.del('loops_book_solved');
  return restored;
}

function readSolvedList(store) {
  try {
    const parsed = JSON.parse(store.get('loops_solved') || '[]');
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.filter((h) => typeof h === 'string' && h.length > 0))];
    }
  } catch { /* ignore */ }
  return [];
}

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
  onAuthChange,
  onCloudDataLoaded,
  onDataReplaced,
  onAccountMismatch,
  onSwitchFailed,
} = {}) {
  const db = firebaseAdapter?.db || null;
  const auth = firebaseAdapter?.auth || null;
  const createGoogleProvider = firebaseAdapter?.createGoogleProvider || null;
  const arrayUnion = firebaseAdapter?.arrayUnion || null;

  let user = null;
  let awaitingUi = false;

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
    if (!ownsLocalData()) return;
    const solved = readSolvedList(store);
    if (solved.length === 0) return;
    try {
      await db.collection(SYNC_COLLECTION).doc(user.uid).set({
        solved: arrayUnion(...solved),
      }, { merge: true });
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

      const clearedAt = Number(data.clearedAt) || 0;
      const lastSeen = store.get(CLEARED_KEY);
      const cleared = lastSeen !== null && clearedAt > Number(lastSeen);
      if (cleared) {
        dropProgress(store);
      }
      store.set(CLEARED_KEY, String(clearedAt));

      const localSolved = readSolvedList(store);
      const cloudSolved = Array.isArray(data.solved)
        ? [...new Set(data.solved.filter((h) => typeof h === 'string' && h.length > 0))]
        : [];
      const merged = [...new Set([...localSolved, ...cloudSolved])];
      if (merged.length !== localSolved.length) {
        persistProgress('loops_solved', JSON.stringify(merged));
        store.del('loops_book_solved');
      }

      if (cleared) {
        tellOtherTabs();
        onDataReplaced?.();
      } else {
        onCloudDataLoaded?.();
      }

      if (merged.length > cloudSolved.length) {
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
      if (!onAccountMismatch) {
        awaitingUi = true;
        return;
      }
      choice = await onAccountMismatch(activeUser);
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
    if (!hash || !ownsLocalData()) return;
    db.collection(SYNC_COLLECTION).doc(user.uid).set({
      solved: arrayUnion(hash),
    }, { merge: true }).catch((err) => console.error('Error pushing solve to cloud', err));
  }

  async function syncNow() {
    if (!ownsLocalData()) return;
    await syncFromCloud();
  }

  async function clearAllAndSync() {
    const syncing = ownsLocalData();
    const lastCleared = Number(store.get(CLEARED_KEY)) || 0;
    dropProgress(store);
    if (!user) store.del(OWNER_KEY);

    let cloudCleared = null;
    if (syncing) {
      const clearedAt = Math.max(Date.now(), lastCleared + 1);
      store.set(CLEARED_KEY, String(clearedAt));
      cloudCleared = db.collection(SYNC_COLLECTION).doc(user.uid).set(
        { solved: [], clearedAt },
        { merge: true },
      ).catch((err) => console.error('Error clearing cloud data', err));
    }
    tellOtherTabs();
    await cloudCleared;
  }

  if (auth) {
    auth.onAuthStateChanged((nextUser) => {
      user = nextUser || null;
      onAuthChange?.(user);
      if (user) connectAccount();
    });
    auth.getRedirectResult?.().catch((err) => {
      console.error('Redirect sign-in error', err);
    });
  }

  return {
    isAvailable: () => Boolean(auth && db),
    getUser: () => user,
    signIn,
    signOut,
    pushSolved,
    syncNow,
    clearAllAndSync,
    _connectIfReady() {
      if (awaitingUi && user) { awaitingUi = false; connectAccount(); }
    },
    dispose() {
      win?.removeEventListener?.('storage', onStorage);
    },
  };
}
