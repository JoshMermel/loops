// Opt-in service worker for offline Loops play.
// Registered only when the user enables "Offline play" in Settings.
const CACHE_PREFIX = 'loops-';
const SHELL_VERSION = '94c732d0d2';
const APP_CACHE = `loops-app-${SHELL_VERSION}`;
const BOOK_CACHE = 'loops-books-v1';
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
  'docs/how_to_solve.html',
  'js/board.js',
  'js/board_geom.js',
  'js/bookpicker.js',
  'js/builder_ui.js',
  'js/changelog.js',
  'js/clues.js',
  'js/colormath.js',
  'js/constants.js',
  'js/drag.js',
  'js/dual.js',
  'js/explain.js',
  'js/faceparity.js',
  'js/gen/balance.js',
  'js/gen/castlewall.js',
  'js/gen/core.js',
  'js/gen/corral.js',
  'js/gen/custom.js',
  'js/gen/detour.js',
  'js/gen/geradeweg.js',
  'js/gen/linesweeper.js',
  'js/gen/masyu.js',
  'js/gen/midloop.js',
  'js/gen/moonsun.js',
  'js/gen/myopia.js',
  'js/gen/nagareru.js',
  'js/gen/regions.js',
  'js/gen/regionvisits.js',
  'js/gen/shingoki.js',
  'js/gen/slalom.js',
  'js/gen/slitherlink.js',
  'js/gen/tapaloop.js',
  'js/gen/vertex_hybrids.js',
  'js/generator.js',
  'js/genrunner.js',
  'js/genworker.js',
  'js/grace.js',
  'js/helptext.js',
  'js/hint_ui.js',
  'js/hintstep.js',
  'js/hintrunner.js',
  'js/hintworker.js',
  'js/imagine.js',
  'js/lineends.js',
  'js/logic.js',
  'js/main.js',
  'js/marks.js',
  'js/modals.js',
  'js/offline.js',
  'js/offline_ui.js',
  'js/palette_presets.js',
  'js/palette_ui.js',
  'js/palettes.js',
  'js/pathcolors.js',
  'js/print.js',
  'js/rating.js',
  'js/rotate.js',
  'js/session.js',
  'js/storage.js',
  'js/symmetry.js',
  'js/sync.js',
  'js/topology.js',
  'js/variants/castlewall.js',
  'js/variants/corral.js',
  'js/variants/hybrids.js',
  'js/variants/index.js',
  'js/variants/_segment_rays.js',
  'js/variants/_regions.js',
  'js/variants/inout.js',
  'js/variants/midloop.js',
  'js/variants/myopia.js',
  'js/variants/geradeweg.js',
  'js/variants/shingoki.js',
  'js/variants/balance.js',
  'js/variants/regionvisits.js',
  'js/variants/detour.js',
  'js/variants/moonsun.js',
  'js/variants/nagareru.js',
  'js/variants/slalom.js',
  'js/variants/linesweeper.js',
  'js/variants/tapaloop.js',
  'js/variants/slitherlink.js',
];

const scopeUrl = () => new URL('./', self.registration.scope);
const resolveAsset = (path) => new URL(path, self.registration.scope).href;
const isCacheable = (res) => Boolean(res && res.status === 200 && res.type !== 'opaque');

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

async function precacheAppShell() {
  // Fetch all shell assets (and any rule diagrams referenced by docs/how_to_solve.html) BEFORE writing
  // so a transient failure never leaves a mixed-version app-shell cache.
  const fetchAsset = async (p) => {
    const url = resolveAsset(p);
    const res = await fetch(new Request(url, { cache: 'reload' }));
    if (!isCacheable(res)) throw new Error(`Failed to cache ${p}: HTTP ${res.status}`);
    return [url, await cleanResponse(res), p];
  };
  const fetched = await mapConcurrent(APP_SHELL, 8, fetchAsset);

  const docEntry = fetched.find(([, , p]) => p === 'docs/how_to_solve.html');
  if (docEntry) {
    const html = await docEntry[1].clone().text();
    const imgPaths = extractDocImages(html);
    if (imgPaths.length) {
      const imgFetched = await mapConcurrent(imgPaths, 8, fetchAsset);
      fetched.push(...imgFetched);
    }
  }

  const cache = await caches.open(APP_CACHE);
  await Promise.all(fetched.map(([url, res]) => cache.put(url, res)));
  const keep = new Set(fetched.map(([url]) => url));
  const keys = await cache.keys();
  await Promise.all(
    keys
      .filter((req) => !keep.has(req.url))
      .map((req) => cache.delete(req)),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith(CACHE_PREFIX) && name !== APP_CACHE && name !== BOOK_CACHE)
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

async function handleNavigation(request, url) {
  const cache = await caches.open(APP_CACHE);
  const indexUrl = resolveAsset('index.html');
  const rootNav = isAppRootNavigation(url);
  const canonicalDoc = url.pathname.startsWith(`${scopeUrl().pathname}docs/`)
    ? `${url.origin}${url.pathname}`
    : null;
  const cached = rootNav
    ? (await cache.match(indexUrl)) || (await cache.match(resolveAsset('./')))
    : (await cache.match(request)) || (canonicalDoc ? await cache.match(canonicalDoc) : undefined);
  try {
    const raw = cached ? await fetchWithTimeout(request) : await fetch(request);
    const res = raw.redirected && isCacheable(raw) ? await cleanResponse(raw) : raw;
    if (isCacheable(res)) {
      // Never overwrite an already-precached root index.html individually (keeps app shell atomic);
      // populate on miss or update non-shell docs pages.
      if (rootNav) {
        if (!cached) await safePut(cache, indexUrl, res.clone());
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

async function handleAsset(request, url) {
  const cache = await caches.open(APP_CACHE);
  const cached = await cache.match(request);
  const isShell = isVersionedShellUrl(url.href);
  try {
    const res = cached ? await fetchWithTimeout(request) : await fetch(request);
    // Keep versioned app-shell modules atomic: only cache individually if not yet cached or non-shell
    if (isCacheable(res) && (!isShell || !cached)) {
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
    event.respondWith(handleNavigation(request, url));
  } else {
    event.respondWith(handleAsset(request, url));
  }
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'REFRESH_APP') return;
  const port = event.ports?.[0];
  event.waitUntil(
    precacheAppShell().then(
      () => port?.postMessage({ ok: true }),
      (err) => port?.postMessage({ ok: false, error: err?.message || 'Refresh failed' }),
    ),
  );
});
