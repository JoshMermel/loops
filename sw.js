// Opt-in service worker for offline Loops play.
// Registered only when the user enables "Offline play" in Settings.
const CACHE_PREFIX = 'loops-';
const SHELL_VERSION = 'b8895aef79';
const APP_CACHE = `loops-app-${SHELL_VERSION}`;
const BOOK_CACHE = 'loops-books-v1';
const META_CACHE = 'loops-sw-meta';
const NETWORK_TIMEOUT_MS = 4000;

const APP_SHELL = [
  './',
  'index.html',
  'style.css',
  'favicon.svg',
  'apple-touch-icon.png',
  'manifest.webmanifest',
  'changelog.md',
  'data/manifest.json',
  'data/armory_states.json',
  'data/stuck_states.json',
  'docs/how_to_solve.html',
  'js/board.js',
  'js/board_geom.js',
  'js/bookpicker.js',
  'js/builder_ui.js',
  'js/changelog.js',
  'js/clues.js',
  'js/colormath.js',
  'js/constants.js',
  'js/core.js',
  'js/drag.js',
  'js/dual.js',
  'js/dual_solver.js',
  'js/explain.js',
  'js/explain/imagine.js',
  'js/explain/masyu.js',
  'js/explain/parity.js',
  'js/explain/shared.js',
  'js/explain/topology.js',
  'js/faceparity.js',
  'js/gen/balance.js',
  'js/gen/blockslither.js',
  'js/gen/castlewall.js',
  'js/gen/core.js',
  'js/gen/corral.js',
  'js/gen/custom.js',
  'js/gen/detour.js',
  'js/gen/dotchi.js',
  'js/gen/waterwalk.js',
  'js/gen/vslither.js',
  'js/gen/mukkonn.js',
  'js/gen/maxiloop.js',
  'js/gen/switchback.js',
  'js/gen/innieoutie.js',
  'js/gen/turncoat.js',
  'js/gen/corridorelbow.js',
  'js/gen/geradeweg.js',
  'js/gen/masyu.js',
  'js/gen/midloop.js',
  'js/gen/myopia.js',
  'js/gen/regions.js',
  'js/gen/regionvisits.js',
  'js/gen/shingoki.js',
  'js/gen/slitherlink.js',
  'js/gen/vertex_hybrids.js',
  'js/generator.js',
  'js/genrunner.js',
  'js/genworker.js',
  'js/gestures.js',
  'js/grace.js',
  'js/help_cards.js',
  'js/helptext.js',
  'js/hint_ui.js',
  'js/hintcheck.js',
  'js/hintstep.js',
  'js/hintrunner.js',
  'js/hintworker.js',
  'js/imagine.js',
  'js/lineends.js',
  'js/logic.js',
  'js/main.js',
  'js/marks.js',
  'js/modals.js',
  'js/navigation.js',
  'js/offline.js',
  'js/offline_ui.js',
  'js/palette_presets.js',
  'js/palette_ui.js',
  'js/palettes.js',
  'js/pathcolors.js',
  'js/print.js',
  'js/rating.js',
  'js/rotate.js',
  'js/rule_names.js',
  'js/session.js',
  'js/storage.js',
  'js/storage_keys.js',
  'js/symmetry.js',
  'js/sync.js',
  'js/timer.js',
  'js/topology.js',
  'js/variants/castlewall.js',
  'js/variants/castlewall_rules.js',
  'js/variants/corral.js',
  'js/variants/corral_rules.js',
  'js/variants/hybrids.js',
  'js/variants/index.js',
  'js/variants/rules_index.js',
  'js/variants/_segment_rays.js',
  'js/variants/_segment_rays_rules.js',
  'js/variants/_regions.js',
  'js/variants/_scratch.js',
  'js/variants/inout.js',
  'js/variants/inout_rules.js',
  'js/variants/midloop.js',
  'js/variants/midloop_rules.js',
  'js/variants/myopia.js',
  'js/variants/myopia_rules.js',
  'js/variants/geradeweg.js',
  'js/variants/geradeweg_rules.js',
  'js/variants/shingoki.js',
  'js/variants/shingoki_rules.js',
  'js/variants/balance.js',
  'js/variants/balance_rules.js',
  'js/variants/blockslither.js',
  'js/variants/blockslither_rules.js',
  'js/variants/regionvisits.js',
  'js/variants/regionvisits_rules.js',
  'js/variants/detour.js',
  'js/variants/detour_rules.js',
  'js/variants/dotchi.js',
  'js/variants/dotchi_rules.js',
  'js/variants/waterwalk.js',
  'js/variants/waterwalk_rules.js',
  'js/variants/vslither.js',
  'js/variants/vslither_rules.js',
  'js/variants/mukkonn.js',
  'js/variants/mukkonn_rules.js',
  'js/variants/maxiloop.js',
  'js/variants/maxiloop_rules.js',
  'js/variants/switchback.js',
  'js/variants/switchback_rules.js',
  'js/variants/innieoutie.js',
  'js/variants/innieoutie_rules.js',
  'js/variants/turncoat.js',
  'js/variants/turncoat_rules.js',
  'js/variants/corridorelbow.js',
  'js/variants/corridorelbow_rules.js',
  'js/variants/slitherlink.js',
  'js/variants/slitherlink_rules.js',
];

const scopeUrl = () => new URL('./', self.registration.scope);
const resolveAsset = (path) => new URL(path, self.registration.scope).href;
const metaPinsUrl = () => resolveAsset('__sw_meta_pins__');
const isCacheable = (res) => Boolean(res && res.status === 200 && res.type !== 'opaque');

// Active app-shell cache name (can advance atomically on REFRESH_APP via a staged `-r<N>` cache)
// and per-tab/per-worker cache pinning persisted in META_CACHE so open pages never mix v1 and v2
// modules across deploys or service-worker restarts.
let activeAppCache = null;
let refreshSeq = 0;
const clientCacheMap = new Map();
let pinsLoaded = false;
let pinsLoadPromise = null;
let metaWriteQueue = Promise.resolve();

function isAppCacheName(name) {
  return name.startsWith(`${CACHE_PREFIX}app-`);
}

function isCurrentShellCache(name) {
  return name === APP_CACHE || name.startsWith(`${APP_CACHE}-r`);
}

async function readMetaRaw() {
  try {
    if (!(await caches.has(META_CACHE))) return null;
    const cache = await caches.open(META_CACHE);
    const res = await cache.match(metaPinsUrl());
    if (!res) return null;
    const data = await res.json();
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function persistMeta() {
  const snapshot = {
    activeCache: activeAppCache,
    pins: Object.fromEntries(clientCacheMap.entries()),
  };
  metaWriteQueue = metaWriteQueue.catch(() => {}).then(async () => {
    try {
      const cache = await caches.open(META_CACHE);
      await cache.put(
        metaPinsUrl(),
        new Response(JSON.stringify(snapshot), { headers: { 'Content-Type': 'application/json' } }),
      );
    } catch { /* ignore storage quota errors */ }
  });
  return metaWriteQueue;
}

async function ensurePinsLoaded() {
  if (pinsLoaded) return;
  if (!pinsLoadPromise) {
    pinsLoadPromise = (async () => {
      const data = await readMetaRaw();
      if (data) {
        if (data.pins && typeof data.pins === 'object') {
          for (const [cid, cname] of Object.entries(data.pins)) {
            if (typeof cname === 'string' && !clientCacheMap.has(cid)) {
              clientCacheMap.set(cid, cname);
            }
          }
        }
        if (!activeAppCache && typeof data.activeCache === 'string' && isCurrentShellCache(data.activeCache)) {
          if (await caches.has(data.activeCache)) activeAppCache = data.activeCache;
        }
      }
      pinsLoaded = true;
    })();
  }
  await pinsLoadPromise;
}

async function listLiveClientIds() {
  if (typeof self.clients?.matchAll !== 'function') return null;
  try {
    const list = await self.clients.matchAll({ type: 'all', includeUncontrolled: true });
    return new Set(list.map((c) => c?.id).filter(Boolean));
  } catch {
    return null;
  }
}

async function resolveActiveAppCache() {
  await ensurePinsLoaded();
  if (activeAppCache && await caches.has(activeAppCache)) return activeAppCache;
  const names = await caches.keys();
  const matching = names.filter(isCurrentShellCache).sort();
  activeAppCache = matching.length ? matching[matching.length - 1] : APP_CACHE;
  return activeAppCache;
}

async function resolveCacheForClient(clientId) {
  await ensurePinsLoaded();
  if (clientId && clientCacheMap.has(clientId)) {
    const pinned = clientCacheMap.get(clientId);
    if (await caches.has(pinned)) return pinned;
    clientCacheMap.delete(clientId);
  }
  return resolveActiveAppCache();
}

async function pruneUnusedAppCaches(keepSet) {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => isAppCacheName(name) && !keepSet.has(name))
      .map((name) => caches.delete(name)),
  );
}

async function pruneDeadPinsAndCaches(extraKeepIds = [], dropIds = []) {
  await ensurePinsLoaded();
  const liveIds = await listLiveClientIds();
  let changed = false;
  for (const cid of dropIds) {
    if (cid && clientCacheMap.delete(cid)) changed = true;
  }
  if (liveIds) {
    for (const cid of [...clientCacheMap.keys()]) {
      if (!liveIds.has(cid) && !extraKeepIds.includes(cid)) {
        clientCacheMap.delete(cid);
        changed = true;
      }
    }
  }
  const active = await resolveActiveAppCache();
  const keepCaches = new Set([active, ...clientCacheMap.values()]);
  await pruneUnusedAppCaches(keepCaches);
  if (changed) await persistMeta();
}

// Versioned app-shell URLs (everything in APP_SHELL except standalone data/manifest.json, changelog.md, and docs/).
// These are only written atomically by precacheAppShell() so an interrupted load never mixes module versions.
let versionedShellUrls = null;
function isVersionedShellUrl(href) {
  if (!versionedShellUrls) {
    versionedShellUrls = new Set(
      APP_SHELL
        .filter((p) => p !== 'data/manifest.json' && p !== 'changelog.md' && !p.startsWith('docs/'))
        .map((p) => resolveAsset(p)),
    );
  }
  return versionedShellUrls.has(href);
}

async function cleanResponse(res) {
  if (!res.redirected) return res;
  const buf = await res.arrayBuffer();
  return new Response(buf, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function safePut(cache, key, res) {
  if (!isCacheable(res)) return;
  try {
    await cache.put(key, res);
  } catch { /* ignore storage quota or non-cacheable errors */ }
}

function fetchWithTimeout(request, timeoutMs = NETWORK_TIMEOUT_MS) {
  if (!(timeoutMs > 0) || typeof setTimeout !== 'function') return fetch(request);
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (ctrl) ctrl.abort();
      reject(new Error('Network timeout'));
    }, timeoutMs);
  });
  const fetchPromise = ctrl ? fetch(request, { signal: ctrl.signal }) : fetch(request);
  fetchPromise.catch(() => {});
  return Promise.race([fetchPromise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function extractDocImages(html) {
  const seen = new Set();
  const re = /src="(images\/[^"]+)"/g;
  let m;
  while ((m = re.exec(html))) seen.add(`docs/${m[1]}`);
  return [...seen];
}

async function mapConcurrent(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

async function precacheAppShell({ staged = false } = {}) {
  // Write all shell assets (and any rule diagrams referenced by docs/how_to_solve.html) directly
  // into a fresh target cache, deleting the target cache on any fetch or quota error so a failed
  // update never leaves a mixed-version app-shell cache or buffers 250+ responses in memory.
  const prevCache = staged ? await resolveActiveAppCache() : null;
  const targetName = staged
    ? `${APP_CACHE}-r${String(Date.now()).padStart(13, '0')}-${String(++refreshSeq).padStart(4, '0')}`
    : APP_CACHE;
  const cache = await caches.open(targetName);
  let docHtml = '';
  const fetchAndPut = async (p) => {
    const url = resolveAsset(p);
    const res = await fetch(new Request(url, { cache: 'reload' }));
    if (!isCacheable(res)) throw new Error(`Failed to cache ${p}: HTTP ${res.status}`);
    const clean = await cleanResponse(res);
    if (p === 'docs/how_to_solve.html') docHtml = await clean.clone().text();
    await cache.put(url, clean);
  };
  try {
    await mapConcurrent(APP_SHELL, 8, fetchAndPut);
    if (docHtml) {
      const imgPaths = extractDocImages(docHtml);
      if (imgPaths.length) await mapConcurrent(imgPaths, 8, fetchAndPut);
    }
  } catch (err) {
    await caches.delete(targetName);
    throw err;
  }

  // Pin any currently open clients to the previous cache so lazy imports stay on the version they booted with.
  if (staged && prevCache && prevCache !== targetName) {
    await ensurePinsLoaded();
    const liveIds = await listLiveClientIds();
    if (liveIds) {
      for (const cid of liveIds) {
        if (!clientCacheMap.has(cid)) clientCacheMap.set(cid, prevCache);
      }
    }
  }

  activeAppCache = targetName;
  if (staged) {
    await persistMeta();
    await pruneDeadPinsAndCaches();
  }
  return { cacheName: targetName, switched: Boolean(staged && prevCache !== targetName) };
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    await precacheAppShell({ staged: false });
    // Activate immediately so both older and newer clients update cleanly; open tabs stay
    // pinned to their boot cache via META_CACHE in activate so they never mix versions.
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const prevMeta = await readMetaRaw();
    await ensurePinsLoaded();
    const allNames = await caches.keys();
    let priorActive = null;
    if (
      prevMeta
      && typeof prevMeta.activeCache === 'string'
      && !isCurrentShellCache(prevMeta.activeCache)
      && allNames.includes(prevMeta.activeCache)
    ) {
      priorActive = prevMeta.activeCache;
    } else {
      const older = allNames.filter((n) => isAppCacheName(n) && !isCurrentShellCache(n)).sort();
      if (older.length) priorActive = older[older.length - 1];
    }

    const liveIds = await listLiveClientIds();
    if (liveIds) {
      for (const cid of [...clientCacheMap.keys()]) {
        if (!liveIds.has(cid)) clientCacheMap.delete(cid);
      }
      if (priorActive) {
        for (const cid of liveIds) {
          if (!clientCacheMap.has(cid)) clientCacheMap.set(cid, priorActive);
        }
      }
    }

    activeAppCache = await resolveActiveAppCache();
    await persistMeta();
    const keep = new Set([activeAppCache, ...clientCacheMap.values()]);
    await Promise.all(
      allNames
        .filter((name) => name.startsWith(CACHE_PREFIX) && name !== BOOK_CACHE && name !== META_CACHE && !keep.has(name))
        .map((name) => caches.delete(name)),
    );
    await self.clients.claim();
  })());
});

function isAppRootNavigation(url) {
  const basePath = scopeUrl().pathname;
  return url.pathname === basePath || url.pathname === `${basePath}index.html`;
}

function isBookCsv(url) {
  const basePath = scopeUrl().pathname;
  return url.pathname.startsWith(`${basePath}data/`) && url.pathname.endsWith('.csv');
}

async function handleBookRequest(event, request) {
  const cache = await caches.open(BOOK_CACHE);
  const isReload = request.cache === 'reload';
  const isRevalidate = request.cache === 'no-cache'
    || Boolean(request.headers && (request.headers.has('if-none-match') || request.headers.has('if-modified-since')));
  const cached = (isReload || isRevalidate) ? null : await cache.match(request);
  const networkPromise = fetch(request).then(async (res) => {
    if (isCacheable(res)) {
      if (isReload) await cache.put(request.url, res.clone());
      else await safePut(cache, request.url, res.clone());
    }
    return res;
  });
  if (cached) {
    event.waitUntil(networkPromise.catch(() => {}));
    return cached;
  }
  return networkPromise;
}

async function handleNavigation(event, request, url) {
  const cacheName = await resolveActiveAppCache();
  if (event.resultingClientId) {
    clientCacheMap.set(event.resultingClientId, cacheName);
    const dropIds = event.clientId && event.clientId !== event.resultingClientId ? [event.clientId] : [];
    event.waitUntil(
      persistMeta().then(() => pruneDeadPinsAndCaches([event.resultingClientId], dropIds)),
    );
  }
  const cache = await caches.open(cacheName);
  const indexUrl = resolveAsset('index.html');
  const rootNav = isAppRootNavigation(url);
  const canonicalDoc = url.pathname.startsWith(`${scopeUrl().pathname}docs/`)
    ? `${url.origin}${url.pathname}`
    : null;
  const cached = rootNav
    ? (await cache.match(indexUrl)) || (await cache.match(resolveAsset('./')))
    : (await cache.match(request)) || (canonicalDoc ? await cache.match(canonicalDoc) : undefined);
  if (rootNav && cached && request.cache !== 'reload') return cached;
  try {
    const raw = cached ? await fetchWithTimeout(request) : await fetch(request);
    const res = raw.redirected && isCacheable(raw) ? await cleanResponse(raw) : raw;
    if (isCacheable(res)) {
      if (rootNav) {
        await safePut(cache, indexUrl, res.clone());
      } else {
        await safePut(cache, canonicalDoc || request, res.clone());
      }
    }
    return res;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

async function handleAsset(event, request, url) {
  const cacheName = await resolveCacheForClient(event.clientId);
  if (event.resultingClientId) {
    // Propagate parent tab's pinned cache to newly spawned dedicated workers (hintworker.js, genworker.js)
    clientCacheMap.set(event.resultingClientId, cacheName);
    event.waitUntil(persistMeta());
  }
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const isShell = isVersionedShellUrl(url.href);
  // Serve versioned app-shell modules cache-first for atomic upgrades (driven by SHELL_VERSION)
  // and instant startup even on stalled/lie-fi networks.
  if (isShell && cached && request.cache !== 'reload') return cached;
  try {
    const res = cached ? await fetchWithTimeout(request) : await fetch(request);
    if (isCacheable(res)) {
      await safePut(cache, request, res.clone());
    }
    return res;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(scopeUrl().pathname)) return;

  if (isBookCsv(url)) {
    event.respondWith(handleBookRequest(event, request));
  } else if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event, request, url));
  } else {
    event.respondWith(handleAsset(event, request, url));
  }
});

self.addEventListener('message', (event) => {
  const type = event.data?.type;
  if (type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (type !== 'REFRESH_APP') return;
  const port = event.ports?.[0];
  event.waitUntil(
    precacheAppShell({ staged: true }).then(
      (res) => port?.postMessage({ ok: true, needsReload: Boolean(res?.switched) }),
      (err) => port?.postMessage({ ok: false, error: err?.message || 'Refresh failed' }),
    ),
  );
});
