// Runs one hint task at a time off the main thread. A new task, or cancel(), abandons the one in progress by ending its worker.
// Where no worker can be used (or module workers are unsupported), the task runs on the main thread instead.

/** `createWorker` makes a worker running js/hintworker.js; `runHere` computes a task on this thread. */
export function makeHintRunner({ createWorker, runHere }) {
  let worker = null, job = null, unusable = false, ids = 0;
  const stopWorker = () => { worker?.terminate(); worker = null; };

  function cancel() {
    if (!job) return;
    job = null;
    stopWorker();
  }

  function finish(err, result) {
    const { done } = job;
    job = null;
    done(err, result);
  }

  function here(j) {
    setTimeout(() => {
      if (job !== j) return;
      Promise.resolve()
        .then(() => runHere(j.task))
        .then(
          (result) => { if (job === j) finish(null, result); },
          (err) => { if (job === j) finish(err); },
        );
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
        if (job && data.id === job.id) finish(data.error ? new Error(data.error) : null, data.result);
      };
      worker.onerror = (e) => {
        e?.preventDefault?.();
        if (job) giveUpOnWorkers();
        else stopWorker();
      };
    }
    return worker;
  }

  /** Start `task`; `done(error, result)` is called later, unless the task is abandoned first. */
  function run(task, done) {
    cancel();
    const j = job = { id: ++ids, task, done };
    if (unusable) { here(j); return; }
    try {
      ensureWorker().postMessage({ id: j.id, task });
    } catch {
      giveUpOnWorkers();
    }
  }

  /** Pre-boot the worker and pre-compile a puzzle while idle (no-op if busy or workers unusable). */
  function warm(task) {
    if (unusable || job) return;
    try {
      ensureWorker().postMessage({ id: 0, task: { ...task, warm: true } });
    } catch {
      stopWorker();
    }
  }

  return { run, warm, cancel, get busy() { return job !== null; } };
}
