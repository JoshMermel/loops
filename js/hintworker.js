// Background Web Worker for off-main-thread hint computation.
import { compile } from './logic.js';
import { computeHint } from './hintstep.js';

let cachedKey = null;
let cachedP = null;

export function runHintTask(task) {
  let P;
  if (task.key && task.key === cachedKey && cachedP) {
    P = cachedP;
  } else {
    P = compile(task.puzzle);
    if (task.key) { cachedKey = task.key; cachedP = P; }
  }
  if (task.warm) return null;
  return computeHint(P, task.marks, {
    autoX: task.autoX !== undefined ? task.autoX : true,
    skipBookkeep: Boolean(task.skipBookkeep),
  });
}

if (typeof self !== 'undefined') {
  self.onmessage = ({ data: { id, task } }) => {
    try {
      const result = runHintTask(task);
      if (!task.warm) self.postMessage({ id, result });
    } catch (err) {
      if (!task.warm) self.postMessage({ id, error: String(err?.stack || err) });
    }
  };
}
