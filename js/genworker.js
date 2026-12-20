// Background Web Worker for off-main-thread custom puzzle generation.
import { toCsv } from './logic.js';
import { generateCustomPuzzle } from './gen/custom.js';

export function runGenTask(task, onProgress = null) {
  const res = generateCustomPuzzle(task.recipe, {
    seed: task.seed ?? null,
    onProgress,
  });
  return {
    csv: res.puzzle ? toCsv([res.puzzle]) : null,
    tier: res.puzzle ? res.puzzle.tier : null,
    score: res.puzzle ? res.puzzle.score : null,
    name: res.puzzle ? res.puzzle.name : null,
    exact: res.exact,
    fallbackReason: res.fallbackReason ?? null,
    attempts: res.attempts,
    elapsedMs: res.elapsedMs,
    error: res.error,
  };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = ({ data: { id, task } }) => {
    let lastBeat = 0;
    const onProgress = (progress) => {
      const now = Date.now();
      if (now - lastBeat < 120 && progress.attempt > 1) return;
      lastBeat = now;
      self.postMessage({ id, type: 'progress', progress });
    };
    try {
      const result = runGenTask(task, onProgress);
      self.postMessage({ id, type: 'done', result });
    } catch (err) {
      self.postMessage({ id, type: 'error', error: String(err?.stack || err) });
    }
  };
}
