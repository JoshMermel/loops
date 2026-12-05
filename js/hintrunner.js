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
      let result;
      try { result = runHere(j.task); } catch (err) { finish(err); return; }
      finish(null, result);
    }, 20);
  }

  function giveUpOnWorkers() {
    unusable = true;
    stopWorker();
    if (job) here(job);
  }

  /** Start `task`; `done(error, result)` is called later, unless the task is abandoned first. */
  function run(task, done) {
    cancel();
    const j = job = { id: ++ids, task, done };
    if (unusable) { here(j); return; }
    try {
      if (!worker) {
        worker = createWorker();
        worker.onmessage = ({ data }) => {
          if (job && data.id === job.id) finish(data.error ? new Error(data.error) : null, data.result);
        };
        worker.onerror = (e) => { e?.preventDefault?.(); giveUpOnWorkers(); };
      }
      worker.postMessage({ id: j.id, task });
    } catch {
      giveUpOnWorkers();
    }
  }

  return { run, cancel, get busy() { return job !== null; } };
}
