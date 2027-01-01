// Pure, DOM-free solve timer controller (local-only persistence; never synced to the cloud).
//
// Lifecycle rules (modeled after Multiverse Star Battle):
// - Opening/browsing to a puzzle never starts the clock — it stays paused until the first real move.
// - Tracks elapsed time accurately even while hidden, without running a 1s tick interval while hidden.
// - Pauses on tab backgrounding (`visibilitychange` / `pagehide`) and persists in-progress elapsed seconds.
// - On a fresh solve, freezes & locks the timer for the session, records the best (lowest positive)
//   solve time locally, and clears the puzzle's in-progress elapsed entry.
// - Resetting a puzzle zeroes and unlocks the timer for a fresh attempt without erasing any prior best time.
import {
  KEY_SOLVE_TIMES, KEY_ELAPSED_TIMES, readJsonObject,
} from './storage_keys.js';

/** Format non-negative integer seconds as `MM:SS`, or `HH:MM:SS` once >= 1 hour. */
export function formatDuration(seconds) {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Sanitize a `{ [hash]: seconds }` map loaded from storage or backup JSON. */
export function sanitizeTimeMap(raw, { positiveOnly = false } = {}) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!k || typeof k !== 'string') continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const n = Math.floor(v);
    if (positiveOnly ? n > 0 : n >= 0) out[k] = n;
  }
  return out;
}

/** Merge two solve-time maps, keeping the lower positive time for each puzzle hash. */
export function mergeSolveTimeMaps(base, incoming) {
  const out = sanitizeTimeMap(base, { positiveOnly: true });
  for (const [h, sec] of Object.entries(sanitizeTimeMap(incoming, { positiveOnly: true }))) {
    if (!(h in out) || sec < out[h]) out[h] = sec;
  }
  return out;
}

/**
 * Create a local-only solve timer controller with injectable clock & timer primitives for unit tests.
 */
export function createSolveTimer({
  store,
  persistProgress,
  visible = false,
  now = () => Date.now(),
  setIntervalFn = (fn, ms) => globalThis.setInterval(fn, ms),
  clearIntervalFn = (id) => globalThis.clearInterval(id),
  onDisplay = null,
} = {}) {
  let solveTimes = sanitizeTimeMap(readJsonObject(store, KEY_SOLVE_TIMES), { positiveOnly: true });
  let elapsedTimes = sanitizeTimeMap(readJsonObject(store, KEY_ELAPSED_TIMES), { positiveOnly: false });

  let isVisible = Boolean(visible);
  let currentHash = null;
  let elapsedSec = 0;
  let startMs = null; // non-null only while actively running
  let started = false;
  let locked = false;
  let intervalId = null;

  const writeSolveTimes = () => persistProgress(KEY_SOLVE_TIMES, JSON.stringify(solveTimes));
  const writeElapsedTimes = () => persistProgress(KEY_ELAPSED_TIMES, JSON.stringify(elapsedTimes));

  const getSolveTime = (hash) => {
    if (!hash) return null;
    const v = solveTimes[hash];
    return typeof v === 'number' && v > 0 ? v : null;
  };

  const saveSolveTime = (hash, seconds) => {
    if (!hash || typeof seconds !== 'number' || !Number.isFinite(seconds)) return false;
    const secs = Math.floor(seconds);
    if (secs <= 0) return false;
    const prev = solveTimes[hash];
    if (typeof prev === 'number' && prev > 0 && prev <= secs) return false;
    solveTimes[hash] = secs;
    return writeSolveTimes();
  };

  const getElapsedTime = (hash) => {
    if (!hash) return null;
    const v = elapsedTimes[hash];
    return typeof v === 'number' && v >= 0 ? v : null;
  };

  const saveElapsedTime = (hash, seconds) => {
    if (!hash || typeof seconds !== 'number' || !Number.isFinite(seconds)) return false;
    const secs = Math.max(0, Math.floor(seconds));
    if (elapsedTimes[hash] === secs) return true;
    elapsedTimes[hash] = secs;
    return writeElapsedTimes();
  };

  const clearElapsedTime = (hash) => {
    if (!hash || !(hash in elapsedTimes)) return;
    delete elapsedTimes[hash];
    writeElapsedTimes();
  };

  const stopTick = () => {
    if (intervalId !== null) {
      clearIntervalFn(intervalId);
      intervalId = null;
    }
  };

  const currentElapsed = () => {
    if (startMs === null) return elapsedSec;
    return Math.max(elapsedSec, Math.floor((now() - startMs) / 1000));
  };

  const emitDisplay = () => {
    if (!onDisplay) return;
    const secs = currentElapsed();
    const best = getSolveTime(currentHash);
    onDisplay({
      visible: isVisible,
      seconds: secs,
      text: formatDuration(secs),
      running: startMs !== null,
      locked,
      bestSeconds: best,
      bestText: best !== null ? formatDuration(best) : null,
    });
  };

  const ensureTick = () => {
    if (isVisible && startMs !== null) {
      if (intervalId === null) {
        intervalId = setIntervalFn(() => {
          elapsedSec = currentElapsed();
          emitDisplay();
        }, 1000);
      }
    } else {
      stopTick();
    }
  };

  const startClock = () => {
    startMs = now() - elapsedSec * 1000;
    ensureTick();
    emitDisplay();
  };

  const persistProgressNow = () => {
    if (!currentHash || locked) return;
    const secs = currentElapsed();
    if (secs === 0 && getElapsedTime(currentHash) === null) return;
    saveElapsedTime(currentHash, secs);
  };

  /** Switch the timer to a newly opened puzzle (pauses & saves previous puzzle's progress first). */
  const openPuzzle = (hash, { solved = false } = {}) => {
    if (currentHash && !locked) {
      elapsedSec = currentElapsed();
      persistProgressNow();
    }
    stopTick();
    currentHash = hash || null;
    startMs = null;
    started = false;
    locked = Boolean(solved);
    if (!currentHash) {
      elapsedSec = 0;
    } else if (solved) {
      elapsedSec = getSolveTime(currentHash) ?? 0;
    } else {
      elapsedSec = getElapsedTime(currentHash) ?? 0;
    }
    emitDisplay();
  };

  /** Start running on the player's first real move of this puzzle session. */
  const startIfNeeded = () => {
    if (!currentHash || started || locked) return false;
    started = true;
    startClock();
    return true;
  };

  /** Freeze, lock, and (unless restored via undo/redo) record best solve time when the puzzle transitions to solved. */
  const onSolved = ({ record = true } = {}) => {
    if (!currentHash || locked) return null;
    const raw = currentElapsed();
    // A real solve completed in < 1s still records 1s so it isn't indistinguishable from "unrecorded (0)".
    const finalSec = record
      ? (started ? Math.max(1, raw) : raw)
      : (getSolveTime(currentHash) ?? raw);
    elapsedSec = finalSec;
    startMs = null;
    stopTick();
    locked = true;
    if (record && finalSec > 0) saveSolveTime(currentHash, finalSec);
    clearElapsedTime(currentHash);
    emitDisplay();
    return finalSec;
  };

  /** Reset the current puzzle's active timer to 00:00 (preserves any previously recorded best time). */
  const reset = () => {
    stopTick();
    elapsedSec = 0;
    startMs = null;
    started = false;
    locked = false;
    if (currentHash) clearElapsedTime(currentHash);
    emitDisplay();
  };

  /** Pause and persist elapsed time when the tab is hidden or unloading. */
  const pauseForBackground = () => {
    if (startMs !== null) {
      elapsedSec = currentElapsed();
      startMs = null;
    }
    stopTick();
    persistProgressNow();
    emitDisplay();
  };

  /** Resume counting when the tab becomes visible again (only if already started & unsolved). */
  const resumeFromBackground = () => {
    if (!currentHash || !started || locked || startMs !== null) return false;
    startClock();
    return true;
  };

  /** Show or hide the timer in the GUI without resetting active elapsed tracking. */
  const setVisible = (on) => {
    const next = Boolean(on);
    if (next === isVisible) return;
    isVisible = next;
    ensureTick();
    emitDisplay();
  };

  /** Refresh cached solve/elapsed maps from `store` (e.g. after clear, import, account switch, or storage event). */
  const reloadFromStorage = ({ solved = locked, resetActive = false } = {}) => {
    solveTimes = sanitizeTimeMap(readJsonObject(store, KEY_SOLVE_TIMES), { positiveOnly: true });
    elapsedTimes = sanitizeTimeMap(readJsonObject(store, KEY_ELAPSED_TIMES), { positiveOnly: false });
    if (resetActive) {
      stopTick();
      startMs = null;
      started = false;
      locked = Boolean(solved);
      elapsedSec = currentHash
        ? (solved ? (getSolveTime(currentHash) ?? 0) : (getElapsedTime(currentHash) ?? 0))
        : 0;
      emitDisplay();
      return;
    }
    if (!currentHash) {
      emitDisplay();
      return;
    }
    if (solved) {
      stopTick();
      startMs = null;
      started = false;
      locked = true;
      elapsedSec = getSolveTime(currentHash) ?? 0;
    } else if (!started) {
      locked = false;
      elapsedSec = getElapsedTime(currentHash) ?? 0;
    }
    emitDisplay();
  };

  /** Clean up any active interval (useful in tests). */
  const dispose = () => {
    stopTick();
    startMs = null;
  };

  return {
    openPuzzle,
    startIfNeeded,
    onSolved,
    reset,
    pauseForBackground,
    resumeFromBackground,
    persistProgress: persistProgressNow,
    setVisible,
    reloadFromStorage,
    currentElapsed,
    getSolveTime,
    getElapsedTime,
    isRunning: () => startMs !== null,
    isStarted: () => started,
    isLocked: () => locked,
    isVisible: () => isVisible,
    dispose,
  };
}
