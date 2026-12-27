import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  CACHE_PREFIX, BOOK_CACHE, isOfflineSupported, bookUrlsOf,
  getOfflineStatus, cacheBooks, enableOffline, disableOffline, syncMissingBooks,
} from '../js/offline.js';
import { computeShellVersion, isOfflineSizeLabelAcceptable } from '../tools/stamp_sw.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

function walkJsImports(entryRel) {
  const seen = new Set();
  const stack = [entryRel];
  while (stack.length) {
    const rel = stack.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const full = path.join(ROOT, rel);
    const src = fs.readFileSync(full, 'utf8');
    const re = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
    let m;
    while ((m = re.exec(src))) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      stack.push(target);
    }
  }
  return seen;
}

function makeMockEnv({
  scope = 'https://example.com/loops/',
  fetchImpl,
  networkTimeoutMs = null,
  hasActiveSw = false,
  openClients = [],
  onPut = null,
  sharedStore = null,
  shellVersionOverride = null,
}) {
  const store = sharedStore || new Map(); // cacheName -> Map<url, Response>
  const getMap = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  };
  const keyOf = (req) => (typeof req === 'string' ? req : req.url);
  const makeCache = (name) => ({
    async put(req, res) {
      if (onPut) await onPut(name, keyOf(req));
      getMap(name).set(keyOf(req), res.clone());
    },
    async match(req) {
      const hit = getMap(name).get(keyOf(req));
      return hit ? hit.clone() : undefined;
    },
    async delete(req) { return getMap(name).delete(keyOf(req)); },
    async keys() { return [...getMap(name).keys()].map((u) => new Request(u)); },
  });
  const caches = {
    async open(name) { return makeCache(name); },
    async has(name) { return store.has(name); },
    async keys() { return [...store.keys()]; },
    async delete(name) { return store.delete(name); },
    async match(req) {
      for (const name of store.keys()) {
        const hit = await makeCache(name).match(req);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const listeners = new Map();
  let skipWaitingCalled = false;
  let claimed = false;

  const selfObj = {
    location: new URL(`${scope}sw.js`),
    registration: { scope, active: hasActiveSw ? { state: 'activated' } : null },
    clients: {
      async claim() { claimed = true; },
      async matchAll() { return openClients.map((id) => ({ id })); },
    },
    skipWaiting: async () => { skipWaitingCalled = true; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };

  const context = vm.createContext({
    self: selfObj,
    caches,
    fetch: (req, opts) => fetchImpl(req, opts),
    Request,
    Response,
    Headers,
    URL,
    Promise,
    Error,
    AbortController,
    setTimeout,
    clearTimeout,
  });

  let src = networkTimeoutMs !== null
    ? SW_SRC.replace(/const NETWORK_TIMEOUT_MS = \d+;/, `const NETWORK_TIMEOUT_MS = ${networkTimeoutMs};`)
    : SW_SRC;
  if (shellVersionOverride !== null) {
    src = src.replace(/const SHELL_VERSION = '[^']+';/, `const SHELL_VERSION = '${shellVersionOverride}';`);
  }
  vm.runInContext(
    `${src}\nself.__exports = { CACHE_PREFIX, SHELL_VERSION, APP_CACHE, BOOK_CACHE, APP_SHELL, NETWORK_TIMEOUT_MS };`,
    context,
  );

  async function dispatchLifecycle(type) {
    const waits = [];
    for (const fn of listeners.get(type) || []) {
      fn({ waitUntil(p) { waits.push(p); } });
    }
    await Promise.all(waits);
  }

  async function dispatchFetch(req, { clientId = '', resultingClientId = '' } = {}) {
    let handled = false;
    let respPromise = null;
    const waits = [];
    for (const fn of listeners.get('fetch') || []) {
      fn({
        request: req,
        clientId,
        resultingClientId,
        respondWith(p) { handled = true; respPromise = p; },
        waitUntil(p) { waits.push(p); },
      });
    }
    if (!handled) return { handled: false, response: null, waits };
    const response = await respPromise;
    return { handled: true, response, waits };
  }

  async function dispatchMessage(data) {
    let reply = null;
    const waits = [];
    const port = { postMessage(msg) { reply = msg; } };
    for (const fn of listeners.get('message') || []) {
      fn({ data, ports: [port], waitUntil(p) { waits.push(p); } });
    }
    await Promise.all(waits);
    return reply;
  }

  return {
    exports: selfObj.__exports,
    store,
    caches,
    dispatchLifecycle,
    dispatchFetch,
    dispatchMessage,
    get skipWaitingCalled() { return skipWaitingCalled; },
    get claimed() { return claimed; },
  };
}

test('sw.js APP_SHELL covers all browser modules and static assets', () => {
  const env = makeMockEnv({ fetchImpl: async () => new Response('ok') });
  const shell = new Set(env.exports.APP_SHELL);

  assert.equal(env.exports.CACHE_PREFIX, CACHE_PREFIX);
  assert.equal(env.exports.BOOK_CACHE, BOOK_CACHE);

  // Every JS module transitively imported by js/main.js must be in APP_SHELL
  const jsModules = walkJsImports('js/main.js');
  for (const mod of jsModules) {
    assert.ok(shell.has(mod), `Missing JS module in sw.js APP_SHELL: ${mod}`);
    assert.ok(fs.existsSync(path.join(ROOT, mod)), `Missing file on disk: ${mod}`);
  }

  // Startup-weight guardrail: worker-only / lazy-loaded modules must never sneak onto js/main.js startup graph
  const forbiddenStartup = [
    'js/rating.js', 'js/explain.js', 'js/imagine.js', 'js/faceparity.js',
    'js/generator.js', 'js/genworker.js', 'js/hintworker.js', 'js/hintstep.js', 'js/builder_ui.js', 'js/print.js',
  ];
  for (const mod of forbiddenStartup) {
    assert.equal(jsModules.has(mod), false, `Worker/lazy module leaked into startup imports: ${mod}`);
  }
  for (const mod of jsModules) {
    assert.equal(mod.startsWith('js/gen/'), false, `Generator module leaked into startup imports: ${mod}`);
    assert.equal(mod.startsWith('js/explain/'), false, `Worker explainer module leaked into startup imports: ${mod}`);
  }
  assert.ok(jsModules.size <= 55, `Startup JS module count (${jsModules.size}) exceeded budget of 55`);
  const startupBytes = [...jsModules].reduce((sum, rel) => sum + fs.statSync(path.join(ROOT, rel)).size, 0);
  assert.ok(startupBytes <= 1600 * 1024, `Startup JS size (${(startupBytes / 1024).toFixed(1)} KB) exceeded 1600 KB budget`);

  // Every listed APP_SHELL asset must exist on disk
  for (const asset of shell) {
    if (asset === './') continue;
    assert.ok(fs.existsSync(path.join(ROOT, asset)), `APP_SHELL entry missing on disk: ${asset}`);
  }

  // SHELL_VERSION must match the SHA-256 content hash of APP_SHELL code/UI assets so offline caches auto-refresh
  const expectedShellVer = computeShellVersion(ROOT, SW_SRC);
  assert.equal(
    env.exports.SHELL_VERSION,
    expectedShellVer,
    `sw.js SHELL_VERSION is stale (got ${env.exports.SHELL_VERSION}, expected ${expectedShellVer}); run: node tools/stamp_sw.mjs`,
  );
  assert.equal(env.exports.APP_CACHE, `loops-app-${expectedShellVer}`);

  // Offline size label checker tolerates minor cross-platform zlib variance (±5% on gzip download)
  // while keeping exact raw stored MB strict and catching stale labels.
  assert.equal(isOfflineSizeLabelAcceptable('~12 MB download, ~48 MB stored', { rawBytes: 47_764_220, gzBytes: 11_420_000 }), true);
  assert.equal(isOfflineSizeLabelAcceptable('~11 MB download, ~48 MB stored', { rawBytes: 47_764_220, gzBytes: 11_657_767 }), true);
  assert.equal(isOfflineSizeLabelAcceptable('~10 MB download, ~48 MB stored', { rawBytes: 47_764_220, gzBytes: 11_657_767 }), false);
  assert.equal(isOfflineSizeLabelAcceptable('~12 MB download, ~47 MB stored', { rawBytes: 47_764_220, gzBytes: 11_657_767 }), false);

  // Required core assets (including solving guide)
  for (const req of ['./', 'index.html', 'style.css', 'favicon.svg', 'apple-touch-icon.png', 'manifest.webmanifest', 'data/manifest.json', 'docs/how_to_solve.html']) {
    assert.ok(shell.has(req), `Required core asset missing in APP_SHELL: ${req}`);
  }

  // Web app manifest is valid JSON and all icons exist
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'Loops');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(ROOT, icon.src)), `Manifest icon missing on disk: ${icon.src}`);
  }
});

test('sw.js install precaches app shell and activate prunes old loops caches only', async () => {
  const fetched = [];
  const env = makeMockEnv({
    fetchImpl: async (req) => {
      fetched.push({ url: req.url, cache: req.cache });
      return new Response(`body:${req.url}`, { status: 200 });
    },
  });

  // Pre-seed an obsolete loops cache, the current book cache, and an unrelated cache
  await (await env.caches.open('loops-app-v0')).put('https://example.com/loops/old.js', new Response('old'));
  await (await env.caches.open(BOOK_CACHE)).put('https://example.com/loops/data/intro-masyu.csv', new Response('csv'));
  await (await env.caches.open('other-site-v1')).put('https://example.com/other', new Response('other'));

  await env.dispatchLifecycle('install');
  assert.equal(env.skipWaitingCalled, true);
  assert.equal(fetched.length, env.exports.APP_SHELL.length);
  assert.ok(fetched.every((f) => f.cache === 'reload'));

  await env.dispatchLifecycle('activate');
  assert.equal(env.claimed, true);
  assert.equal(await env.caches.has('loops-app-v0'), false);
  assert.equal(await env.caches.has(env.exports.APP_CACHE), true);
  assert.equal(await env.caches.has(BOOK_CACHE), true);
  assert.equal(await env.caches.has('other-site-v1'), true);
});

test('sw.js handles navigation with query params, asset fallback, and book CSV SWR/reload', async () => {
  let online = true;
  let version = 1;
  const env = makeMockEnv({
    fetchImpl: async (req) => {
      if (!online) throw new TypeError('Failed to fetch');
      const url = typeof req === 'string' ? req : req.url;
      return new Response(`v${version}:${url}`, { status: 200 });
    },
  });

  await env.dispatchLifecycle('install');

  // Deep-link navigation online updates canonical index.html without creating duplicate query-string entries
  const navReq = { url: 'https://example.com/loops/?book=8x8-medium&puzzle=5', method: 'GET', mode: 'navigate' };
  const navOnline = await env.dispatchFetch(navReq);
  assert.equal(navOnline.handled, true);
  assert.match(await navOnline.response.text(), /^v1:/);
  const appKeysAfterNav = [...env.store.get(env.exports.APP_CACHE).keys()];
  assert.equal(appKeysAfterNav.some((u) => u.includes('?book=')), false, 'query-string URL should not be cached');

  // Non-root navigation (solving guide) caches under its own URL
  const guideReq = { url: 'https://example.com/loops/docs/how_to_solve.html', method: 'GET', mode: 'navigate' };
  const guideOnline = await env.dispatchFetch(guideReq);
  assert.match(await guideOnline.response.text(), /how_to_solve\.html/);

  // Book CSV cache miss -> fetches v1 and caches in BOOK_CACHE
  const csvUrl = 'https://example.com/loops/data/intro-masyu.csv';
  const csvMiss = await env.dispatchFetch(new Request(csvUrl));
  assert.equal(await csvMiss.response.text(), `v1:${csvUrl}`);

  // Bump server version -> book CSV cache hit returns v1 immediately, background SWR updates to v2
  version = 2;
  const csvHit = await env.dispatchFetch(new Request(csvUrl));
  assert.equal(await csvHit.response.text(), `v1:${csvUrl}`);
  await Promise.all(csvHit.waits);
  const csvAfterSwr = await env.dispatchFetch(new Request(csvUrl));
  assert.equal(await csvAfterSwr.response.text(), `v2:${csvUrl}`);
  await Promise.all(csvAfterSwr.waits);

  // Forced reload (cache: 'reload') bypasses BOOK_CACHE and fetches v3 immediately
  version = 3;
  const csvReload = await env.dispatchFetch(new Request(csvUrl, { cache: 'reload' }));
  assert.equal(await csvReload.response.text(), `v3:${csvUrl}`);

  // Go offline: deep-link navigation serves atomic precached index.html, JS asset, solving guide, and cached CSV all work
  online = false;
  const navOffline = await env.dispatchFetch({
    url: 'https://example.com/loops/?book=12x12-hard&puzzle=99',
    method: 'GET',
    mode: 'navigate',
  });
  assert.equal(await navOffline.response.text(), 'v1:https://example.com/loops/index.html');

  const jsOffline = await env.dispatchFetch(new Request('https://example.com/loops/js/main.js'));
  assert.equal(await jsOffline.response.text(), 'v1:https://example.com/loops/js/main.js');

  const guideOffline = await env.dispatchFetch(guideReq);
  assert.match(await guideOffline.response.text(), /how_to_solve\.html/);

  // Unvisited non-root page does NOT wrongly return index.html
  await assert.rejects(() => env.dispatchFetch({
    url: 'https://example.com/loops/docs/other.html',
    method: 'GET',
    mode: 'navigate',
  }));

  const csvOffline = await env.dispatchFetch(new Request(csvUrl));
  assert.equal(await csvOffline.response.text(), `v3:${csvUrl}`);
  await Promise.all(csvOffline.waits); // background SWR error swallowed cleanly

  // Cross-origin, out-of-scope same-origin, and non-GET requests are not intercepted
  const xOrigin = await env.dispatchFetch(new Request('https://other.example/foo.js'));
  assert.equal(xOrigin.handled, false);
  const outScope = await env.dispatchFetch(new Request('https://example.com/other/app.js'));
  assert.equal(outScope.handled, false);
  const postReq = await env.dispatchFetch(new Request('https://example.com/loops/data/intro-masyu.csv', { method: 'POST' }));
  assert.equal(postReq.handled, false);

  // REFRESH_APP message refreshes app shell when online and reports error when offline
  online = true;
  version = 4;
  const reply = await env.dispatchMessage({ type: 'REFRESH_APP' });
  assert.equal(reply?.ok, true);
  online = false;
  const jsRefreshed = await env.dispatchFetch(new Request('https://example.com/loops/js/main.js'));
  assert.equal(await jsRefreshed.response.text(), 'v4:https://example.com/loops/js/main.js');
  const failReply = await env.dispatchMessage({ type: 'REFRESH_APP' });
  assert.equal(failReply?.ok, false);
  assert.ok(failReply?.error);
});

test('sw.js handles redirected responses, non-200/206 responses, QuotaExceededError, and atomic precache rollback', async () => {
  let mode = 'ok';
  let version = 1;
  let quotaFail = false;
  const env = makeMockEnv({
    fetchImpl: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      if (mode === 'fail-one' && url.endsWith('js/rotate.js')) {
        return new Response('err', { status: 500 });
      }
      if (mode === 'status-500') return new Response('server error', { status: 500 });
      if (mode === 'status-206') return new Response('partial', { status: 206 });
      if (mode === 'redirect') {
        const res = new Response('redirected-body', { status: 200 });
        Object.defineProperty(res, 'redirected', { value: true });
        return res;
      }
      return new Response(`v${version}:${url}`, { status: 200 });
    },
  });

  // Initial clean install at v1
  await env.dispatchLifecycle('install');

  // Atomic precacheAppShell: bump to v2 and fail 1 file -> prior v1 APP_CACHE must stay untouched
  version = 2;
  mode = 'fail-one';
  const failedRefresh = await env.dispatchMessage({ type: 'REFRESH_APP' });
  assert.equal(failedRefresh?.ok, false);
  const cachedMain = await (await env.caches.open(env.exports.APP_CACHE)).match('https://example.com/loops/js/main.js');
  assert.equal(await cachedMain.text(), 'v1:https://example.com/loops/js/main.js');

  // Redirected navigation response is cleaned before returning and caching (e.g. reload or uncached doc)
  mode = 'redirect';
  const redNav = await env.dispatchFetch({ url: 'https://example.com/loops/', method: 'GET', mode: 'navigate', cache: 'reload' });
  assert.equal(redNav.response.redirected, false);
  assert.equal(await redNav.response.text(), 'redirected-body');

  // Non-200 / 206 responses never overwrite good cached entries and never fail online fetches
  mode = 'ok';
  const csvUrl = 'https://example.com/loops/data/intro-masyu.csv';
  await env.dispatchFetch(new Request(csvUrl));
  mode = 'status-500';
  const badAsset = await env.dispatchFetch(new Request('https://example.com/loops/data/manifest.json'));
  assert.equal(badAsset.response.status, 500);
  const stillGoodManifest = await (await env.caches.open(env.exports.APP_CACHE)).match('https://example.com/loops/data/manifest.json');
  assert.equal(await stillGoodManifest.text(), 'v1:https://example.com/loops/data/manifest.json');
  // Versioned app-shell modules stay cache-first and resilient to server 500s
  const cachedMainOn500 = await env.dispatchFetch(new Request('https://example.com/loops/js/main.js'));
  assert.equal(cachedMainOn500.response.status, 200);
  assert.equal(await cachedMainOn500.response.text(), 'v1:https://example.com/loops/js/main.js');

  mode = 'status-206';
  const partialRes = await env.dispatchFetch(new Request('https://example.com/loops/data/other.csv'));
  assert.equal(partialRes.response.status, 206);
  assert.equal(await (await env.caches.open(BOOK_CACHE)).match('https://example.com/loops/data/other.csv'), undefined);

  // QuotaExceededError during cache.put must not break normal online fetches, but MUST fail cache: 'reload'
  const origOpen = env.caches.open.bind(env.caches);
  env.caches.open = async (name) => {
    const c = await origOpen(name);
    return {
      ...c,
      async put(k, v) {
        if (quotaFail) throw new Error('QuotaExceededError');
        return c.put(k, v);
      },
    };
  };
  mode = 'ok';
  quotaFail = true;
  const onlineRes = await env.dispatchFetch(new Request('https://example.com/loops/data/new.csv'));
  assert.equal(onlineRes.response.status, 200);
  assert.equal(await onlineRes.response.text(), 'v2:https://example.com/loops/data/new.csv');
  await assert.rejects(
    () => env.dispatchFetch(new Request('https://example.com/loops/data/new.csv', { cache: 'reload' })),
    /QuotaExceededError/,
  );
});

test('js/offline.js controller handles status, cacheBooks pruning/abort, enableOffline, disableOffline, and syncMissingBooks', async () => {
  const base = 'https://example.com/loops/';
  const books = [
    { id: 'intro-masyu', file: 'data/intro-masyu.csv' },
    { id: 'masyu-8x8-beginner', file: 'data/masyu-8x8-beginner.csv' },
    { id: 'armory', file: 'data/armory.csv', hidden: true },
  ];

  // Build in-memory browser globals for js/offline.js
  const store = new Map();
  const getMap = (name) => { if (!store.has(name)) store.set(name, new Map()); return store.get(name); };
  const makeCache = (name) => ({
    async put(req, res) { getMap(name).set(typeof req === 'string' ? req : req.url, res.clone()); },
    async match(req) { const h = getMap(name).get(typeof req === 'string' ? req : req.url); return h ? h.clone() : undefined; },
    async delete(req) { return getMap(name).delete(typeof req === 'string' ? req : req.url); },
    async keys() { return [...getMap(name).keys()].map((u) => new Request(u)); },
  });
  const mockCaches = {
    async open(name) { return makeCache(name); },
    async has(name) { return store.has(name); },
    async keys() { return [...store.keys()]; },
    async delete(name) { return store.delete(name); },
  };

  let currentReg = null;
  let refreshReply = { ok: true };
  let online = true;
  const makeReg = (scriptURL = `${base}sw.js`, initialState = 'activated') => {
    const listeners = new Set();
    const worker = {
      scriptURL,
      state: initialState,
      addEventListener(t, fn) { if (t === 'statechange') listeners.add(fn); },
      removeEventListener(t, fn) { if (t === 'statechange') listeners.delete(fn); },
      postMessage(msg, [port]) {
        if (msg?.type === 'REFRESH_APP') setTimeout(() => port?.postMessage(refreshReply), 0);
      },
      _setState(next) { worker.state = next; for (const fn of [...listeners]) fn(); },
    };
    const reg = {
      active: initialState === 'activated' ? worker : null,
      installing: initialState === 'installing' ? worker : null,
      waiting: null,
      async update() {},
      async unregister() { if (currentReg === reg) currentReg = null; return true; },
      _worker: worker,
    };
    return reg;
  };

  let registerCount = 0;
  const mockNav = {
    get onLine() { return online; },
    serviceWorker: {
      controller: null,
      async getRegistration() { return currentReg; },
      async register(path) {
        registerCount++;
        currentReg = makeReg(new URL(path, base).href, 'activated');
        return currentReg;
      },
    },
  };

  let fetchFailUrl = null;
  const keysToPatch = ['window', 'location', 'caches', 'navigator', 'fetch'];
  const origDescs = Object.fromEntries(keysToPatch.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

  try {
    Object.defineProperty(globalThis, 'window', { value: { isSecureContext: true, caches: mockCaches }, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'location', { value: new URL(`${base}index.html`), configurable: true, writable: true });
    Object.defineProperty(globalThis, 'caches', { value: mockCaches, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'navigator', { value: mockNav, configurable: true, writable: true });
    globalThis.fetch = async (req, opts) => {
      if (opts?.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      const url = typeof req === 'string' ? req : req.url;
      if (fetchFailUrl && url === fetchFailUrl) return new Response('err', { status: 500 });
      return new Response(`csv:${url}`, { status: 200 });
    };

    assert.equal(isOfflineSupported(), true);

    // Pre-aborted signal returns immediately without registering SW
    const preAbort = new AbortController();
    preAbort.abort();
    const preRes = await enableOffline(books, { signal: preAbort.signal });
    assert.equal(preRes.aborted, true);
    assert.equal(registerCount, 0);

    // Disabled by default
    let st = await getOfflineStatus(books);
    assert.deepEqual(st, { supported: true, enabled: false, cached: 0, total: 2 });

    // Foreign SW scriptURL must not count as enabled
    currentReg = makeReg('https://example.com/other-sw.js');
    st = await getOfflineStatus(books);
    assert.equal(st.enabled, false);
    currentReg = null;

    // Enable offline: caches all 3 files (2 visible + hidden armory) and reports visible progress
    const progress = [];
    const res = await enableOffline(books, { onProgress: (d, t) => progress.push([d, t]) });
    assert.equal(res.ok, true);
    assert.equal(res.cached, 2);
    assert.equal(res.total, 2);
    assert.deepEqual(progress[progress.length - 1], [2, 2]);
    assert.equal(getMap(BOOK_CACHE).size, 3);

    st = await getOfflineStatus(books);
    assert.deepEqual(st, { supported: true, enabled: true, cached: 2, total: 2 });

    // Foreign SW controller must NOT skip cache.put on force: true
    mockNav.serviceWorker.controller = { scriptURL: 'https://example.com/other-sw.js' };
    getMap(BOOK_CACHE).clear();
    const foreignRes = await cacheBooks(books, { force: true });
    assert.equal(foreignRes.ok, true);
    assert.equal(getMap(BOOK_CACHE).size, 3);
    mockNav.serviceWorker.controller = null;

    // Empty books array must NEVER prune BOOK_CACHE
    const emptyRes = await cacheBooks([]);
    assert.equal(emptyRes.total, 0);
    assert.equal(getMap(BOOK_CACHE).size, 3);

    // Retired book gets pruned when manifest drops it
    await (await mockCaches.open(BOOK_CACHE)).put(`${base}data/retired.csv`, new Response('old'));
    assert.equal(getMap(BOOK_CACHE).size, 4);
    await syncMissingBooks(books);
    assert.equal(getMap(BOOK_CACHE).has(`${base}data/retired.csv`), false);
    assert.equal(getMap(BOOK_CACHE).size, 3);

    // Force refresh propagates REFRESH_APP failure into res.ok === false
    refreshReply = { ok: false, error: 'offline' };
    const failRefresh = await enableOffline(books, { force: true });
    assert.equal(failRefresh.appOk, false);
    assert.equal(failRefresh.ok, false);
    refreshReply = { ok: true };

    // Book fetch failure increments failed count cleanly
    fetchFailUrl = `${base}data/intro-masyu.csv`;
    const partial = await enableOffline(books, { force: true });
    assert.equal(partial.ok, false);
    assert.equal(partial.failed, 1);
    fetchFailUrl = null;

    // AbortSignal cancels enableOffline cleanly without disabling already-enabled offline mode
    const ctrl = new AbortController();
    ctrl.abort();
    const aborted = await enableOffline(books, { force: true, signal: ctrl.signal });
    assert.equal(aborted.aborted, true);
    assert.ok(currentReg !== null, 'aborting a force-refresh must keep offline enabled');

    // disableOffline unregisters SW and deletes all loops-* caches (preserving unrelated caches)
    await (await mockCaches.open('loops-app-v0')).put(`${base}index.html`, new Response('html'));
    await (await mockCaches.open('unrelated-v1')).put(`${base}x`, new Response('x'));
    await disableOffline();
    assert.equal(currentReg, null);
    assert.equal(await mockCaches.has(BOOK_CACHE), false);
    assert.equal(await mockCaches.has('loops-app-v0'), false);
    assert.equal(await mockCaches.has('unrelated-v1'), true);

    // syncMissingBooks is a no-op when offline or disabled
    online = false;
    assert.equal(await syncMissingBooks(books), null);
    online = true;
    assert.equal(await syncMissingBooks(books), null);
  } finally {
    for (const k of keysToPatch) {
      if (origDescs[k]) Object.defineProperty(globalThis, k, origDescs[k]);
      else delete globalThis[k];
    }
  }
});

test('bookUrlsOf separates visible and hidden books and ignores file uploads', () => {
  const books = [
    { id: 'intro-masyu', file: 'data/intro-masyu.csv' },
    { id: 'masyu-8x8-beginner', file: 'data/masyu-8x8-beginner.csv' },
    { id: 'armory', file: 'data/armory.csv', hidden: true },
    { id: 'file:custom.csv', puzzles: [] },
  ];
  const { all, visible } = bookUrlsOf(books, 'https://example.com/loops/index.html?book=intro');
  assert.deepEqual(all, [
    'https://example.com/loops/data/intro-masyu.csv',
    'https://example.com/loops/data/masyu-8x8-beginner.csv',
    'https://example.com/loops/data/armory.csv',
  ]);
  assert.deepEqual(visible, [
    'https://example.com/loops/data/intro-masyu.csv',
    'https://example.com/loops/data/masyu-8x8-beginner.csv',
  ]);
});

test('sw.js enforces network timeout fallback, keeps app-shell atomic on interrupted updates, and precaches docs/ + diagrams', async () => {
  let version = 1;
  let hang = false;
  let docImgs = ['images/whiteStraight.svg', 'images/blackWall.svg'];
  const env = makeMockEnv({
    networkTimeoutMs: 40,
    fetchImpl: async (req, opts) => {
      if (hang) {
        return new Promise((_, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
        });
      }
      const url = typeof req === 'string' ? req : req.url;
      if (url.endsWith('docs/how_to_solve.html')) {
        const imgs = docImgs.map((p) => `<img src="${p}">`).join('');
        return new Response(`<html>v${version}:${imgs}</html>`, { status: 200 });
      }
      return new Response(`v${version}:${url}`, { status: 200 });
    },
  });

  // 1. Install precaches docs/how_to_solve.html and every referenced docs/images/*.svg before first visit
  await env.dispatchLifecycle('install');
  const appCache = await env.caches.open(env.exports.APP_CACHE);
  assert.ok(await appCache.match('https://example.com/loops/docs/how_to_solve.html'));
  assert.ok(await appCache.match('https://example.com/loops/docs/images/whiteStraight.svg'));
  assert.ok(await appCache.match('https://example.com/loops/docs/images/blackWall.svg'));

  // 2. Network-first timeout falls back cleanly to cached navigation, JS asset, and precached docs/
  hang = true;
  const navTimeout = await env.dispatchFetch({ url: 'https://example.com/loops/?book=intro', method: 'GET', mode: 'navigate' });
  assert.equal(await navTimeout.response.text(), 'v1:https://example.com/loops/index.html');
  const jsTimeout = await env.dispatchFetch(new Request('https://example.com/loops/js/main.js'));
  assert.equal(await jsTimeout.response.text(), 'v1:https://example.com/loops/js/main.js');
  const docTimeout = await env.dispatchFetch({ url: 'https://example.com/loops/docs/how_to_solve.html', method: 'GET', mode: 'navigate' });
  assert.match(await docTimeout.response.text(), /v1:.*whiteStraight\.svg/);
  const imgTimeout = await env.dispatchFetch(new Request('https://example.com/loops/docs/images/whiteStraight.svg'));
  assert.equal(await imgTimeout.response.text(), 'v1:https://example.com/loops/docs/images/whiteStraight.svg');
  hang = false;

  // 3. Versioned app-shell modules stay cache-first at coherent v1 until atomic upgrade;
  //    manifest.json is network-first and updates independently.
  version = 2;
  const cachedMain = await env.dispatchFetch(new Request('https://example.com/loops/js/main.js'));
  assert.equal(await cachedMain.response.text(), 'v1:https://example.com/loops/js/main.js');
  // Manifest.json IS allowed to update independently
  await env.dispatchFetch(new Request('https://example.com/loops/data/manifest.json'));
  assert.equal(await (await appCache.match('https://example.com/loops/data/manifest.json')).text(), 'v2:https://example.com/loops/data/manifest.json');
  // Meanwhile js/main.js and js/helptext.js in APP_CACHE both stay coherently at v1!
  assert.equal(await (await appCache.match('https://example.com/loops/js/main.js')).text(), 'v1:https://example.com/loops/js/main.js');
  assert.equal(await (await appCache.match('https://example.com/loops/js/helptext.js')).text(), 'v1:https://example.com/loops/js/helptext.js');

  // 4. Atomic REFRESH_APP upgrades everything together into a new cache and prunes removed doc diagrams
  docImgs = ['images/whiteStraight.svg'];
  const reply = await env.dispatchMessage({ type: 'REFRESH_APP' });
  assert.equal(reply?.ok, true);
  assert.equal(await (await env.caches.match('https://example.com/loops/js/main.js')).text(), 'v2:https://example.com/loops/js/main.js');
  assert.equal(await env.caches.match('https://example.com/loops/docs/images/blackWall.svg'), undefined);
});

test('syncMissingBooks revalidates regenerated books via ETag (304 vs 200) and manifest count fallback', async () => {
  const base = 'https://example.com/loops/';
  const books = [
    { id: 'intro-masyu', file: 'data/intro-masyu.csv', count: 2 },
    { id: 'corral-7x7-beginner', file: 'data/corral-7x7-beginner.csv', count: 2 },
    { id: 'no-etag-book', file: 'data/no-etag-book.csv', count: 2 },
  ];

  const store = new Map();
  const getMap = (name) => { if (!store.has(name)) store.set(name, new Map()); return store.get(name); };
  const makeCache = (name) => ({
    async put(req, res) { getMap(name).set(typeof req === 'string' ? req : req.url, res.clone()); },
    async match(req) { const h = getMap(name).get(typeof req === 'string' ? req : req.url); return h ? h.clone() : undefined; },
    async delete(req) { return getMap(name).delete(typeof req === 'string' ? req : req.url); },
    async keys() { return [...getMap(name).keys()].map((u) => new Request(u)); },
  });
  const mockCaches = {
    async open(name) { return makeCache(name); },
    async has(name) { return store.has(name); },
    async keys() { return [...store.keys()]; },
    async delete(name) { return store.delete(name); },
  };

  const server = new Map([
    [`${base}data/intro-masyu.csv`, { etag: '"v1"', body: 'h\nr1\nr2\n' }],
    [`${base}data/corral-7x7-beginner.csv`, { etag: '"v1"', body: 'h\nc1\nc2\n' }],
    [`${base}data/no-etag-book.csv`, { etag: '', body: 'h\nn1\nn2\n' }],
  ]);

  const reg = { active: { scriptURL: `${base}sw.js`, state: 'activated' } };
  const mockNav = {
    onLine: true,
    serviceWorker: { controller: null, async getRegistration() { return reg; } },
  };
  const keysToPatch = ['window', 'location', 'caches', 'navigator', 'fetch'];
  const origDescs = Object.fromEntries(keysToPatch.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

  try {
    Object.defineProperty(globalThis, 'window', { value: { isSecureContext: true, caches: mockCaches }, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'location', { value: new URL(`${base}index.html`), configurable: true, writable: true });
    Object.defineProperty(globalThis, 'caches', { value: mockCaches, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'navigator', { value: mockNav, configurable: true, writable: true });

    const seenIfNoneMatch = [];
    globalThis.fetch = async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      const inm = req.headers?.get?.('if-none-match');
      if (inm) seenIfNoneMatch.push([url, inm]);
      const item = server.get(url);
      if (item.etag && inm === item.etag) return new Response(null, { status: 304 });
      const headers = item.etag ? { ETag: item.etag } : {};
      return new Response(item.body, { status: 200, headers });
    };

    // Initial cache
    await cacheBooks(books, { force: false, revalidate: false });
    assert.equal(getMap(BOOK_CACHE).size, 3);

    // Regenerate corral-7x7-beginner (new ETag, same row count) and grow no-etag-book (no ETag, count 2 -> 3)
    server.set(`${base}data/corral-7x7-beginner.csv`, { etag: '"v2"', body: 'h\nc1_new\nc2_new\n' });
    server.set(`${base}data/no-etag-book.csv`, { etag: '', body: 'h\nn1\nn2\nn3\n' });
    books[2].count = 3;

    const syncRes = await syncMissingBooks(books);
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.updated, 2);
    // intro stayed at 304 (v1), corral updated to v2, no-etag-book updated via count mismatch!
    assert.equal(await (await (await mockCaches.open(BOOK_CACHE)).match(`${base}data/intro-masyu.csv`)).text(), 'h\nr1\nr2\n');
    assert.equal(await (await (await mockCaches.open(BOOK_CACHE)).match(`${base}data/corral-7x7-beginner.csv`)).text(), 'h\nc1_new\nc2_new\n');
    assert.equal(await (await (await mockCaches.open(BOOK_CACHE)).match(`${base}data/no-etag-book.csv`)).text(), 'h\nn1\nn2\nn3\n');
    assert.ok(seenIfNoneMatch.some(([u, e]) => u.endsWith('intro-masyu.csv') && e === '"v1"'));
  } finally {
    for (const k of keysToPatch) {
      if (origDescs[k]) Object.defineProperty(globalThis, k, origDescs[k]);
      else delete globalThis[k];
    }
  }
});

test('sw.js REFRESH_APP stages writes atomically (quota fail leaves live cache pure) and pins open tabs', async () => {
  let version = 1;
  let quotaFailAfter = Infinity;
  let stagedPuts = 0;
  const env = makeMockEnv({
    openClients: ['tab-v1'],
    onPut(cacheName) {
      if (cacheName.includes('-r')) {
        stagedPuts++;
        if (stagedPuts > quotaFailAfter) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
      }
    },
    fetchImpl: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      return new Response(`v${version}:${url}`, { status: 200 });
    },
  });

  await env.dispatchLifecycle('install');
  await env.dispatchLifecycle('activate');

  // 1. Mid-write QuotaExceededError during REFRESH_APP -> partial staging cache deleted, live cache stays 100% v1
  version = 2;
  quotaFailAfter = 20;
  const failReply = await env.dispatchMessage({ type: 'REFRESH_APP' });
  assert.equal(failReply?.ok, false);
  const appCachesAfterFail = (await env.caches.keys()).filter((n) => n.startsWith('loops-app-'));
  assert.deepEqual(appCachesAfterFail, [env.exports.APP_CACHE], 'partial staging cache must be deleted on quota failure');
  for (const res of env.store.get(env.exports.APP_CACHE).values()) {
    assert.match(await res.clone().text(), /^v1:/, 'every cached asset must remain v1');
  }

  // 2. Successful REFRESH_APP to v3 -> already-open tab-v1 stays pinned to v1; newly navigated tab-v3 gets v3
  version = 3;
  quotaFailAfter = Infinity;
  const okReply = await env.dispatchMessage({ type: 'REFRESH_APP' });
  assert.equal(okReply?.ok, true);
  assert.equal(okReply?.needsReload, true);

  const openTabLazy = await env.dispatchFetch(
    new Request('https://example.com/loops/js/hintworker.js'),
    { clientId: 'tab-v1' },
  );
  assert.equal(await openTabLazy.response.text(), 'v1:https://example.com/loops/js/hintworker.js');

  const freshNav = await env.dispatchFetch(
    { url: 'https://example.com/loops/', method: 'GET', mode: 'navigate' },
    { resultingClientId: 'tab-v3' },
  );
  assert.equal(await freshNav.response.text(), 'v3:https://example.com/loops/index.html');
  const freshLazy = await env.dispatchFetch(
    new Request('https://example.com/loops/js/hintworker.js'),
    { clientId: 'tab-v3' },
  );
  assert.equal(await freshLazy.response.text(), 'v3:https://example.com/loops/js/hintworker.js');
});

test('sw.js handover from v1 SW to v2 SW keeps open tabs and dedicated workers isolated across deploys and SW restarts', async () => {
  const sharedStore = new Map();
  let version = 1;
  const liveClients = ['tab-v1'];
  const fetchImpl = async (req) => new Response(`v${version}:${typeof req === 'string' ? req : req.url}`, { status: 200 });

  // 1. Boot SW v1 and navigate tab-v1 on v1
  const sw1 = makeMockEnv({ sharedStore, shellVersionOverride: 'ver1111111', openClients: liveClients, fetchImpl });
  await sw1.dispatchLifecycle('install');
  await sw1.dispatchLifecycle('activate');
  const nav1 = await sw1.dispatchFetch(
    { url: 'https://example.com/loops/', method: 'GET', mode: 'navigate' },
    { resultingClientId: 'tab-v1' },
  );
  await Promise.all(nav1.waits);
  assert.equal(await nav1.response.text(), 'v1:https://example.com/loops/index.html');

  // 2. Deploy SW v2 while tab-v1 stays open (simulates real deploy with a brand-new SW global)
  version = 2;
  const sw2 = makeMockEnv({
    sharedStore, shellVersionOverride: 'ver2222222', hasActiveSw: true, openClients: liveClients, fetchImpl,
  });
  await sw2.dispatchLifecycle('install');
  assert.equal(sw2.skipWaitingCalled, true, 'v2 SW must activate immediately so existing offline clients do not time out');
  await sw2.dispatchLifecycle('activate');
  assert.equal(await sw2.caches.has('loops-app-ver1111111'), true, 'v1 cache must stay alive while tab-v1 is open');
  assert.equal(await sw2.caches.has('loops-app-ver2222222'), true);

  // 3. tab-v1 spawns hintworker.js (and worker imports rating.js) -> BOTH stay on v1!
  liveClients.push('worker-v1');
  const wBoot = await sw2.dispatchFetch(
    new Request('https://example.com/loops/js/hintworker.js'),
    { clientId: 'tab-v1', resultingClientId: 'worker-v1' },
  );
  await Promise.all(wBoot.waits);
  assert.equal(await wBoot.response.text(), 'v1:https://example.com/loops/js/hintworker.js');

  // 4. Simulate browser stopping idle SW v2 and restarting a fresh SW v2 instance -> pins survive via META_CACHE
  const sw2Restarted = makeMockEnv({
    sharedStore, shellVersionOverride: 'ver2222222', openClients: liveClients, fetchImpl,
  });
  const wImport = await sw2Restarted.dispatchFetch(
    new Request('https://example.com/loops/js/rating.js'),
    { clientId: 'worker-v1' },
  );
  assert.equal(await wImport.response.text(), 'v1:https://example.com/loops/js/rating.js');

  // 5. A fresh navigation gets v2; once tab-v1 & worker-v1 close, the next navigation prunes loops-app-ver1111111
  liveClients.length = 0;
  liveClients.push('tab-v2');
  const nav2 = await sw2Restarted.dispatchFetch(
    { url: 'https://example.com/loops/', method: 'GET', mode: 'navigate' },
    { resultingClientId: 'tab-v2' },
  );
  await Promise.all(nav2.waits);
  assert.equal(await nav2.response.text(), 'v2:https://example.com/loops/index.html');
  assert.equal(await sw2Restarted.caches.has('loops-app-ver1111111'), false, 'old cache must be pruned after old tabs close');

  // 6. Legacy upgrade (no META_CACHE yet, simulating old d3434ff SW): open tab still gets pinned to older cache
  const legacyStore = new Map();
  legacyStore.set('loops-app-legacy0001', new Map([
    ['https://example.com/loops/js/hintworker.js', new Response('legacy:hintworker')],
  ]));
  const swUpgrade = makeMockEnv({
    sharedStore: legacyStore, shellVersionOverride: 'ver3333333', hasActiveSw: true, openClients: ['legacy-tab'], fetchImpl,
  });
  await swUpgrade.dispatchLifecycle('install');
  await swUpgrade.dispatchLifecycle('activate');
  const legacyLazy = await swUpgrade.dispatchFetch(
    new Request('https://example.com/loops/js/hintworker.js'),
    { clientId: 'legacy-tab' },
  );
  assert.equal(await legacyLazy.response.text(), 'legacy:hintworker');
});

test('enableOffline force-update sends SKIP_WAITING when an installing worker transitions to installed (waiting)', async () => {
  const base = 'https://example.com/loops/';
  const books = [{ id: 'intro-masyu', file: 'data/intro-masyu.csv' }];
  const store = new Map();
  const getMap = (name) => { if (!store.has(name)) store.set(name, new Map()); return store.get(name); };
  const mockCaches = {
    async open(name) {
      return {
        async put(req, res) { getMap(name).set(typeof req === 'string' ? req : req.url, res.clone()); },
        async match(req) { const h = getMap(name).get(typeof req === 'string' ? req : req.url); return h ? h.clone() : undefined; },
        async delete(req) { return getMap(name).delete(typeof req === 'string' ? req : req.url); },
        async keys() { return [...getMap(name).keys()].map((u) => new Request(u)); },
      };
    },
    async has(name) { return store.has(name); },
    async keys() { return [...store.keys()]; },
    async delete(name) { return store.delete(name); },
  };

  let skipSent = 0;
  let refreshSent = 0;
  const makeWorker = (state) => {
    const ls = new Set();
    const w = {
      scriptURL: `${base}sw.js`,
      state,
      addEventListener(t, fn) { if (t === 'statechange') ls.add(fn); },
      removeEventListener(t, fn) { if (t === 'statechange') ls.delete(fn); },
      postMessage(msg, ports) {
        if (msg?.type === 'SKIP_WAITING') {
          skipSent++;
          setTimeout(() => {
            reg.waiting = null;
            reg.active = w;
            w._setState('activated');
          }, 5);
        } else if (msg?.type === 'REFRESH_APP') {
          refreshSent++;
          setTimeout(() => ports?.[0]?.postMessage({ ok: true, needsReload: true }), 0);
        }
      },
      _setState(next) { w.state = next; for (const fn of [...ls]) fn(); },
    };
    return w;
  };

  const oldWorker = makeWorker('activated');
  const newWorker = makeWorker('installing');
  const reg = {
    active: oldWorker,
    installing: null,
    waiting: null,
    async update() {
      // Simulate real browser: reg.update() resolves while new worker is still installing, then later reaches installed
      reg.installing = newWorker;
      setTimeout(() => {
        reg.installing = null;
        reg.waiting = newWorker;
        newWorker._setState('installed');
      }, 10);
    },
    async unregister() { return true; },
  };

  const keysToPatch = ['window', 'location', 'caches', 'navigator', 'fetch'];
  const origDescs = Object.fromEntries(keysToPatch.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  try {
    Object.defineProperty(globalThis, 'window', { value: { isSecureContext: true, caches: mockCaches }, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'location', { value: new URL(`${base}index.html`), configurable: true, writable: true });
    Object.defineProperty(globalThis, 'caches', { value: mockCaches, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        onLine: true,
        serviceWorker: {
          controller: oldWorker,
          async getRegistration() { return reg; },
          async register() { return reg; },
        },
      },
      configurable: true,
      writable: true,
    });
    globalThis.fetch = async (req) => new Response(`csv:${typeof req === 'string' ? req : req.url}`, { status: 200 });

    const res = await enableOffline(books, { force: true });
    assert.equal(res.ok, true);
    assert.equal(res.needsReload, true);
    assert.equal(skipSent, 1, 'SKIP_WAITING must fire when installing worker transitions to installed');
    assert.equal(refreshSent, 0, 'newly activated SW already precached app shell during install');
  } finally {
    for (const k of keysToPatch) {
      if (origDescs[k]) Object.defineProperty(globalThis, k, origDescs[k]);
      else delete globalThis[k];
    }
  }
});
