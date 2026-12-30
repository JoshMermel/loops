// Offline play Settings UI controller (serialized enable/disable/refresh queue with abort & race guards).
import {
  isOfflineSupported, getOfflineStatus, enableOffline, disableOffline, syncMissingBooks,
} from './offline.js';

// Stamped automatically by `node tools/stamp_sw.mjs` (never edit by hand).
export const OFFLINE_SIZE_LABEL = '~9.5 MB download, ~40 MB stored';

export function createOfflineUI({
  toggle,
  desc,
  actions,
  refreshBtn,
  getBooks,
  setManifest,
  toast,
  isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
  api = { isOfflineSupported, getOfflineStatus, enableOffline, disableOffline, syncMissingBooks, fetch: (...a) => fetch(...a) },
  win = typeof window !== 'undefined' ? window : null,
}) {
  let abort = null;
  let queue = Promise.resolve();
  let busy = false;
  let pendingUserOps = 0;
  let updating = false;
  let seq = 0;
  let uiSeq = 0;

  function renderStatus(status) {
    const count = status.total ? `all ${status.total} puzzle books` : 'all puzzle books';
    if (!status.supported) {
      toggle.checked = false;
      toggle.disabled = true;
      actions.hidden = true;
      desc.textContent = 'Unavailable in this browser or private window';
      return;
    }
    toggle.disabled = false;
    toggle.checked = status.enabled;
    actions.hidden = !status.enabled;
    refreshBtn.disabled = busy || !isOnline();
    if (!status.enabled) {
      desc.textContent = `Save the app and ${count} (${OFFLINE_SIZE_LABEL}) to play without internet`;
    } else if (status.total === 0) {
      desc.textContent = 'Ready offline';
    } else if (status.cached >= status.total) {
      desc.textContent = `Ready offline — all ${status.total} books saved`;
    } else {
      desc.textContent = `${status.cached} of ${status.total} books saved — connect to finish downloading`;
    }
  }

  async function syncUI() {
    if (busy) return;
    const opSeq = seq;
    const myUiSeq = ++uiSeq;
    const status = await api.getOfflineStatus(getBooks());
    if (busy || opSeq !== seq || myUiSeq !== uiSeq) return;
    renderStatus(status);
  }

  function enqueue(fn) {
    const mySeq = ++seq;
    if (abort) abort.abort();
    const ctrl = new AbortController();
    abort = ctrl;
    const run = queue.catch(() => {}).then(() => {
      if (mySeq !== seq || ctrl.signal.aborted) return null;
      return fn(ctrl.signal, mySeq);
    });
    queue = run.catch(() => {});
    return run;
  }

  async function refreshManifestBooks(signal) {
    try {
      const res = await api.fetch('data/manifest.json', { cache: 'reload', signal });
      if (!res.ok) return;
      const manifest = await res.json();
      if (!Array.isArray(manifest.books) || !manifest.books.length) return;
      setManifest(manifest);
    } catch { /* keep current manifest */ }
  }

  function runSync(force) {
    if (!api.isOfflineSupported()) return null;
    pendingUserOps++;
    const p = enqueue(async (signal, mySeq) => {
      busy = true;
      updating = Boolean(force);
      toggle.checked = true;
      actions.hidden = false;
      refreshBtn.disabled = true;
      const verb = force ? 'Updating offline copy' : 'Downloading books';
      desc.textContent = force ? 'Updating offline copy…' : 'Setting up offline play…';

      let res = null;
      let failed = false;
      try {
        if (force || !getBooks().some((b) => b.file)) await refreshManifestBooks(signal);
        if (signal.aborted) return;
        res = await api.enableOffline(getBooks(), {
          force,
          signal,
          onProgress: (done, total) => {
            if (signal.aborted) return;
            desc.textContent = total ? `${verb}… ${done} / ${total}` : `${verb}…`;
          },
        });
      } catch {
        failed = true;
      } finally {
        if (mySeq === seq) {
          busy = false;
          updating = false;
        }
      }

      if (signal.aborted || mySeq !== seq) return;
      await syncUI();
      if (failed) {
        toast(force ? 'Could not update offline copy.' : 'Could not enable offline play.');
      } else if (force) {
        if (res?.ok && res.needsReload) {
          if (win?.location && typeof win.location.reload === 'function') {
            toast('Offline copy updated — reloading…');
            setTimeout(() => win.location.reload(), 200);
          } else {
            toast('Offline copy updated — reload to use the latest version.');
          }
        } else {
          toast(res?.ok ? 'Offline copy updated.' : 'Some files could not be updated.');
        }
      }
    });
    return p.finally(() => { pendingUserOps = Math.max(0, pendingUserOps - 1); });
  }

  function runDisable() {
    pendingUserOps++;
    const p = enqueue(async (signal, mySeq) => {
      busy = true;
      refreshBtn.disabled = true;
      actions.hidden = true;
      desc.textContent = 'Removing offline copy…';
      try {
        await api.disableOffline();
      } finally {
        if (mySeq === seq) busy = false;
      }
      if (!signal.aborted && mySeq === seq) await syncUI();
    });
    return p.finally(() => { pendingUserOps = Math.max(0, pendingUserOps - 1); });
  }

  function queueBackgroundSync() {
    const books = getBooks();
    if (busy || pendingUserOps > 0 || !books.length || !api.isOfflineSupported() || !isOnline()) return null;
    return enqueue(async (signal, mySeq) => {
      const res = await api.syncMissingBooks(getBooks(), { signal });
      if (res && !signal.aborted && mySeq === seq) await syncUI();
    });
  }

  toggle.addEventListener('change', () => {
    if (toggle.checked) runSync(false);
    else runDisable();
  });

  refreshBtn.addEventListener('click', () => {
    if (!isOnline()) {
      toast('Connect to the internet to update your offline copy.');
      return;
    }
    runSync(true);
  });

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('online', () => { syncUI(); queueBackgroundSync(); });
    win.addEventListener('offline', () => { syncUI(); });
  }
  const swContainer = win?.navigator?.serviceWorker;
  if (swContainer && typeof swContainer.addEventListener === 'function') {
    let hadController = Boolean(swContainer.controller);
    swContainer.addEventListener('controllerchange', () => {
      if (hadController && !updating) toast('A new version of Loops is ready — reload when convenient.');
      hadController = true;
    });
  }

  return {
    renderStatus,
    syncUI,
    runSync,
    runDisable,
    queueBackgroundSync,
    isBusy: () => busy,
  };
}
