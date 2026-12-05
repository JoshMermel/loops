// Background Web Worker for off-main-thread hint computation.
import { compile } from './logic.js';
import { computeHint } from './hintstep.js';

export function runHintTask(task) {
  const P = compile(task.puzzle);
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
