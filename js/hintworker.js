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
  return computeHint(P, task.marks);
}

if (typeof self !== 'undefined') {
  self.onmessage = ({ data: { id, task } }) => {
    try {
      self.postMessage({ id, result: runHintTask(task) });
    } catch (err) {
      self.postMessage({ id, error: String(err?.stack || err) });
    }
  };
}
