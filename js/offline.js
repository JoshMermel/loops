import { warnOnce } from './storage_keys.js';

// Page-side controller for opt-in offline play (sw.js + Cache Storage).
export const CACHE_PREFIX = 'loops-';
export const BOOK_CACHE = 'loops-books-v1';
const SW_PATH = './sw.js';

const CONCURRENCY = 4;
const SW_TIMEOUT_MS = 45000;

export function isOfflineSupported() {
  return (
    typeof window !== 'undefined'
    && Boolean(window.isSecureContext)
    && 'serviceWorker' in navigator
    && 'caches' in window
  );
}

export function bookUrlsOf(books, baseUrl = typeof location !== 'undefined' ? location.href : 'http://localhost/') {
  const all = [];
  const visible = [];
  const seen = new Set();
  for (const b of books || []) {
    if (!b || !b.file) continue;
    const url = new URL(b.file, baseUrl).href;
    if (seen.has(url)) continue;
    seen.add(url);
    all.push(url);
    if (!b.hidden) visible.push(url);
  }
  return { all, visible };
}

async function getSwRegistration() {
  if (!isOfflineSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('./');
    if (!reg) return null;
    const expected = new URL(SW_PATH, location.href).href;
    const worker = reg.active || reg.waiting || reg.installing;
    if (!worker || worker.scriptURL !== expected) return null;
    return reg;
  } catch {
    return null;
  }
}

function makeAbortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function waitForActive(reg, signal, { activateWaiting = false, timeoutMs = SW_TIMEOUT_MS } = {}) {
  if (signal?.aborted) return Promise.reject(makeAbortError());
  if (reg.active?.state === 'activated' && !reg.installing && !reg.waiting) {
    return Promise.resolve(reg.active);
  }
  const worker = reg.installing || reg.waiting || reg.active;
  if (!worker) return Promise.reject(new Error('No service worker instance'));

  return new Promise((resolve, reject) => {
    let settled = false;
    let skipSent = false;
    const maybeSkip = () => {
      if (!activateWaiting || skipSent || worker.state !== 'installed') return;
      skipSent = true;
      try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch { /* ignore */ }
    };
    const cleanup = () => {
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener('statechange', onState);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      cleanup();
      reject(makeAbortError());
    };
    const onState = () => {
      if (settled) return;
      if (worker.state === 'installed') {
        maybeSkip();
      } else if (worker.state === 'activated') {
        cleanup();
        resolve(worker);
      } else if (worker.state === 'redundant') {
        cleanup();
        reject(new Error('Service worker installation failed'));
      }
    };
    const timer = setTimeout(() => {
      if (settled) return;
      cleanup();
      reject(new Error('Timed out waiting for service worker activation'));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('statechange', onState);
    onState();
  });
}

function refreshAppShell(worker, signal, timeoutMs = SW_TIMEOUT_MS) {
  if (!worker) return Promise.resolve({ ok: false, error: 'No active service worker' });
  if (signal?.aborted) return Promise.resolve({ ok: false, aborted: true });
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try { ch.port1.close(); } catch { /* ignore */ }
      resolve(res);
    };
    const onAbort = () => finish({ ok: false, aborted: true });
    const timer = setTimeout(() => finish({ ok: false, error: 'Timed out refreshing app shell' }), timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });
    ch.port1.onmessage = (e) => finish(e.data || { ok: false });
    try {
      worker.postMessage({ type: 'REFRESH_APP' }, [ch.port2]);
    } catch (err) {
      finish({ ok: false, error: err?.message || 'Could not message service worker' });
    }
  });
}

export async function getOfflineStatus(books) {
  const { visible } = bookUrlsOf(books);
  if (!isOfflineSupported()) {
    return { supported: false, enabled: false, cached: 0, total: visible.length };
  }
  const reg = await getSwRegistration();
  if (!reg) {
    return { supported: true, enabled: false, cached: 0, total: visible.length };
  }
  let cached = 0;
  try {
    if (await caches.has(BOOK_CACHE)) {
      const cache = await caches.open(BOOK_CACHE);
      const keys = new Set((await cache.keys()).map((r) => r.url));
      cached = visible.filter((u) => keys.has(u)).length;
    }
  } catch { /* ignore */ }
  return { supported: true, enabled: true, cached, total: visible.length };
}

function countCsvRows(text) {
  if (!text) return 0;
  const lines = text.split(/\r?\n/);
  let n = 0;
  for (let i = 1; i < lines.length; i++) if (lines[i].trim()) n++;
  return n;
}

export async function cacheBooks(books, { force = false, revalidate = false, onProgress, signal } = {}) {
  const { all, visible } = bookUrlsOf(books);
  // Never prune BOOK_CACHE when the manifest hasn't loaded yet
  if (!all.length) {
    return { aborted: Boolean(signal?.aborted), ok: !signal?.aborted, cached: 0, total: 0, failed: 0, updated: 0 };
  }
  const allSet = new Set(all);
  const visibleSet = new Set(visible);
  const countByUrl = new Map();
  const baseUrl = typeof location !== 'undefined' ? location.href : 'http://localhost/';
  for (const b of books || []) {
    if (b && b.file && Number.isInteger(b.count)) {
      countByUrl.set(new URL(b.file, baseUrl).href, b.count);
    }
  }
  const cache = await caches.open(BOOK_CACHE);
  const existing = new Set((await cache.keys()).map((r) => r.url));

  // Prune any retired book CSVs no longer in manifest.json
  const stale = [...existing].filter((u) => !allSet.has(u));
  if (stale.length) await Promise.all(stale.map((u) => cache.delete(u)));

  const missing = all.filter((u) => !existing.has(u));
  const present = all.filter((u) => existing.has(u));
  // Download missing books first; optionally revalidate already-cached books for updates
  const todo = force
    ? all.map((url) => ({ url, mode: 'reload' }))
    : [
        ...missing.map((url) => ({ url, mode: 'fetch' })),
        ...(revalidate ? present.map((url) => ({ url, mode: 'revalidate' })) : []),
      ];
  let cachedVisible = force ? 0 : visible.filter((u) => existing.has(u)).length;
  let failed = 0;
  let updated = 0;
  onProgress?.(cachedVisible, visible.length);

  let next = 0;
  const expectedSw = new URL(SW_PATH, location.href).href;
  const controlledByOurs = navigator.serviceWorker?.controller?.scriptURL === expectedSw;
  const worker = async () => {
    while (next < todo.length) {
      if (signal?.aborted) return;
      const item = todo[next++];
      const { url, mode } = item;
      try {
        if (mode === 'revalidate') {
          const prev = await cache.match(url);
          const etag = prev?.headers?.get?.('etag') || '';
          const lastMod = prev?.headers?.get?.('last-modified') || '';
          if (etag || lastMod) {
            const headers = {};
            if (etag) headers['If-None-Match'] = etag;
            if (lastMod) headers['If-Modified-Since'] = lastMod;
            const res = await fetch(new Request(url, { cache: 'no-cache', headers }), { signal });
            if (res.status === 304) continue;
            if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
            if (!controlledByOurs) await cache.put(url, res);
            else res.body?.cancel?.().catch(() => {});
            updated++;
          } else {
            // Fallback when server omits ETag & Last-Modified: refresh if stored puzzle count drifted from manifest
            const wantCount = countByUrl.get(url);
            if (wantCount && prev) {
              const haveCount = countCsvRows(await prev.text());
              if (haveCount === wantCount) continue;
              const res = await fetch(new Request(url, { cache: 'reload' }), { signal });
              if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
              if (!controlledByOurs) await cache.put(url, res);
              else res.body?.cancel?.().catch(() => {});
              updated++;
            }
          }
          continue;
        }

        const req = new Request(url, mode === 'reload' ? { cache: 'reload' } : undefined);
        const res = await fetch(req, { signal });
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        // When our sw.js already controls this page, handleBookRequest writes to BOOK_CACHE on miss/reload.
        // Fall back to cache.put if uncontrolled or if the entry is still missing, otherwise cancel the unread body.
        if (!controlledByOurs || !(await cache.match(url))) {
          await cache.put(url, res);
        } else {
          res.body?.cancel?.().catch(() => {});
        }
        if (visibleSet.has(url)) {
          cachedVisible++;
          onProgress?.(cachedVisible, visible.length);
        }
      } catch {
        if (signal?.aborted) return;
        failed++;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
  return {
    aborted: Boolean(signal?.aborted),
    ok: !signal?.aborted && failed === 0,
    cached: cachedVisible,
    total: visible.length,
    failed,
    updated,
  };
}

export async function enableOffline(books, { force = false, onProgress, signal } = {}) {
  if (!isOfflineSupported()) throw new Error('Offline play is not supported in this browser');
  const total = bookUrlsOf(books).visible.length;
  if (signal?.aborted) return { aborted: true, ok: false, appOk: false, cached: 0, total, failed: 0 };
  const reg = await navigator.serviceWorker.register(SW_PATH, { scope: './' });
  const cleanupInitial = async () => {
    if (force) return;
    await reg.unregister().catch(() => {});
    await disableOffline();
  };
  const abortAndCleanup = async () => {
    await cleanupInitial();
    return { aborted: true, ok: false, appOk: false, cached: 0, total, failed: 0 };
  };
  if (signal?.aborted) return abortAndCleanup();

  const prevActive = reg.active;
  if (force) {
    await reg.update().catch(() => {});
  }
  let active;
  try {
    active = await waitForActive(reg, signal, { activateWaiting: force });
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') return abortAndCleanup();
    await cleanupInitial();
    throw err;
  }
  if (signal?.aborted) return abortAndCleanup();

  let appOk = true;
  let needsReload = false;
  if (force) {
    if (prevActive && active && active !== prevActive) {
      // Newly activated SW already precached the updated app shell during install
      appOk = true;
      needsReload = true;
    } else {
      const appRes = await refreshAppShell(active, signal);
      if (signal?.aborted || appRes?.aborted) return abortAndCleanup();
      appOk = Boolean(appRes?.ok);
      needsReload = Boolean(appRes?.needsReload);
    }
  }

  let res;
  try {
    res = await cacheBooks(books, { force, onProgress, signal });
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') return abortAndCleanup();
    await cleanupInitial();
    throw err;
  }
  if (res.aborted) return abortAndCleanup();
  return { ...res, appOk, needsReload, ok: res.ok && appOk };
}

export async function disableOffline() {
  if (!isOfflineSupported()) return;
  try {
    const reg = await getSwRegistration();
    if (reg) await reg.unregister();
  } catch (err) { warnOnce('sw-unreg', 'Could not unregister offline service worker.', err); }
  try {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX)).map((n) => caches.delete(n)));
  } catch (err) { warnOnce('sw-cache-clear', 'Could not clear offline cache storage.', err); }
}

export async function syncMissingBooks(books, { signal, revalidate = true } = {}) {
  if (!books?.length || !isOfflineSupported() || !navigator.onLine || signal?.aborted) return null;
  const reg = await getSwRegistration();
  if (!reg || signal?.aborted) return null;
  try {
    return await cacheBooks(books, { force: false, revalidate, signal });
  } catch (err) {
    warnOnce('sw-sync', 'Background offline book sync failed.', err);
    return null;
  }
}
