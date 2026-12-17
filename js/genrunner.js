// Runs one custom puzzle generation task at a time off the main thread.
// A new task, or cancel(), abandons the one in progress by terminating its worker.
// Where no worker can be used (or module workers are unsupported), the task runs on the main thread instead.

/** `createWorker` makes a worker running js/genworker.js; `runHere` computes a task on this thread. */
export function makeGenRunner({ createWorker, runHere }) {
  let worker = null, job = null, unusable = false, ids = 0;
  const stopWorker = () => { worker?.terminate(); worker = null; };

  function cancel() {
    if (!job) return;
    job = null;
    stopWorker();
  }

  function finish(err, result) {
    if (!job) return;
    const { done } = job;
    job = null;
    done(err, result);
  }

  function here(j) {
    setTimeout(async () => {
      if (job !== j) return;
      let result;
      try {
        result = await runHere(j.task, (p) => { if (job === j) j.onProgress?.(p); });
      } catch (err) {
        if (job === j) finish(err);
        return;
      }
      if (job === j) finish(null, result);
    }, 20);
  }

  function giveUpOnWorkers() {
    unusable = true;
    stopWorker();
    if (job) here(job);
  }

  function ensureWorker() {
    if (!worker) {
      worker = createWorker();
      worker.onmessage = ({ data }) => {
        if (!job || data.id !== job.id) return;
        if (data.type === 'progress') {
          job.onProgress?.(data.progress);
        } else if (data.type === 'error') {
          finish(new Error(data.error));
        } else {
          finish(null, data.result);
        }
      };
      worker.onerror = (e) => { e?.preventDefault?.(); giveUpOnWorkers(); };
    }
    return worker;
  }

  /** Start `task`; calls `onProgress(p)` periodically and `done(error, result)` on completion unless cancelled. */
  function run(task, { onProgress = null, done }) {
    cancel();
    const j = job = { id: ++ids, task, onProgress, done };
    if (unusable) { here(j); return; }
    try {
      ensureWorker().postMessage({ id: j.id, task });
    } catch {
      giveUpOnWorkers();
    }
  }

  return { run, cancel, get busy() { return job !== null; } };
}
