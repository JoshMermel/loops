#!/usr/bin/env node
// Opt-in real-browser headless Chrome E2E smoke test (`npm run test:e2e`).
// Zero external dependencies: serves the static app on 127.0.0.1:0 and drives Chrome via CDP over native WebSocket.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const cleanPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
    const full = path.resolve(root, rel);
    if (!full.startsWith(root) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function launchChrome(chromePath, userDataDir) {
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--user-data-dir=${userDataDir}`,
  ];
  if (process.env.CI) args.push('--no-sandbox', '--disable-dev-shm-usage');
  args.push('about:blank');
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });

  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome startup timed out:\n${stderr}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, browserWsUrl: m[1] });
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });
}

async function connectCdp(wsUrl) {
  const ws = new globalThis.WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params);
    }
  });
  return {
    send(method, params = {}) {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    close() { ws.close(); },
  };
}

async function waitFor(cdp, expr, timeoutMs = 10000, label = expr) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error(`Eval error while waiting for ${label}: ${res.exceptionDetails.text}`);
    }
    if (res.result?.value) return res.result.value;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

async function evalVal(cdp, expr) {
  const res = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
    throw new Error(`Eval threw: ${desc}`);
  }
  return res.result?.value;
}

async function run() {
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('No Chrome/Chromium binary found (set CHROME_PATH to run E2E smoke test).');
    process.exit(1);
  }
  const t0 = Date.now();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loops-e2e-'));
  const { server, baseUrl } = await startStaticServer();
  let proc = null;
  let cdp = null;
  let cdpB = null;
  let browserCdp = null;

  try {
    const launched = await launchChrome(chromePath, userDataDir);
    proc = launched.proc;
    browserCdp = await connectCdp(launched.browserWsUrl);
    const debugPort = new URL(launched.browserWsUrl).port;
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'expected a Chrome page target');

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1024, height: 820, deviceScaleFactor: 1, mobile: false,
    });

    const pageErrors = [];
    const consoleErrors = [];
    const attachErrorCollectors = (client, label) => {
      client.on('Runtime.exceptionThrown', (params) => {
        const text = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception';
        pageErrors.push(`${label}: ${text}`);
      });
      client.on('Runtime.consoleAPICalled', (params) => {
        if (params.type === 'error') {
          consoleErrors.push(`${label}: ${(params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')}`);
        }
      });
    };
    attachErrorCollectors(cdp, 'tabA');

    // 1. Boot app cleanly and verify SVG board + info bar render
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=1` });
    await waitFor(cdp, 'window.__loopsReady === true && !!document.querySelector("#board svg")', 10000, 'app boot');
    const bootInfo = await evalVal(cdp, 'document.getElementById("puz-info").textContent');
    assert.ok(bootInfo && bootInfo.includes('Beginner'), `expected puzzle info bar, got: ${bootInfo}`);

    // 2. Request a real hint (exercises Web Worker js/hintworker.js), advance to full hint, and apply via "Do it for me"
    await evalVal(cdp, 'document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!document.getElementById("hint-box").hidden && document.getElementById("hint-box").textContent.trim().length > 10', 8000, 'nudge hint toast');
    await evalVal(cdp, 'document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!!document.querySelector("#hint-box .hint-toggle--apply")', 5000, 'full hint apply button');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply").click()');
    await waitFor(cdp, '!document.getElementById("undo-btn").disabled', 3000, 'undo enabled after applying hint');

    // 3. Undo reverts applied hint cleanly
    await evalVal(cdp, 'document.getElementById("undo-btn").click()');
    await waitFor(cdp, 'document.getElementById("undo-btn").disabled', 3000, 'undo disabled after reverting');

    // 4. Open Help modal, Settings modal (toggle Dark theme), and Puzzle Builder modal
    await evalVal(cdp, 'document.getElementById("help-btn").click()');
    await waitFor(cdp, '!document.getElementById("help-modal").classList.contains("modal-hidden")', 3000, 'help modal open');
    await evalVal(cdp, 'document.querySelector("#help-modal [data-close]").click()');
    await waitFor(cdp, 'document.getElementById("help-modal").classList.contains("modal-hidden")', 3000, 'help modal closed');

    await evalVal(cdp, 'document.getElementById("settings-btn").click()');
    await waitFor(cdp, '!document.getElementById("settings-modal").classList.contains("modal-hidden")', 3000, 'settings modal open');
    await evalVal(cdp, 'document.querySelector("#setting-theme [data-theme-mode=\\"dark\\"]").click()');
    const theme = await evalVal(cdp, 'document.documentElement.dataset.theme');
    assert.equal(theme, 'dark', `expected dark theme, got: ${theme}`);
    await evalVal(cdp, 'document.querySelector("#settings-modal [data-close]").click()');

    await evalVal(cdp, 'document.getElementById("book-btn").click()');
    await waitFor(cdp, '!document.getElementById("book-modal").classList.contains("modal-hidden")', 3000, 'book modal open');
    const openedBuilder = await evalVal(cdp, `(() => {
      const btn = document.querySelector('#bp-body [data-action="open-builder"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(openedBuilder, true, 'expected open-builder button in book picker');
    await waitFor(cdp, '!document.getElementById("builder-modal").classList.contains("modal-hidden") && document.querySelectorAll("#builder-body .bld-pill").length > 5', 5000, 'builder modal loaded');
    await evalVal(cdp, 'document.querySelector("#builder-modal [data-close]").click()');

    // 5. Deep-link to Vertex Slitherlink 7x7 (#26, past the 5×5 warm-ups) and verify square dimensions render as 7×7
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=vslither-7x7&puzzle=26` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-info").textContent.includes("VSLITHER") && document.getElementById("puz-num").value === "26"', 8000, 'vslither load');
    const vsInfo = await evalVal(cdp, 'document.getElementById("puz-info").textContent');
    assert.ok(vsInfo.includes('7×7'), `expected Vertex Slitherlink header to show 7×7 squares, got: ${vsInfo}`);

    // 6. Share link preserves puzzle hash and resolves exact puzzle even when index shifts
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=2` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-num").value === "2"', 8000, 'intro-masyu puzzle 2');
    const sharedUrl = await evalVal(cdp, `(async () => {
      let copied = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (txt) => { copied = txt; } },
      });
      document.getElementById('share-btn').click();
      await new Promise((r) => setTimeout(r, 100));
      return copied;
    })()`);
    const parsedShare = new URL(sharedUrl);
    assert.equal(parsedShare.searchParams.get('book'), 'intro-masyu', `expected book param in ${sharedUrl}`);
    assert.equal(parsedShare.searchParams.get('puzzle'), '2', `expected puzzle=2 in ${sharedUrl}`);
    const shareHash = parsedShare.searchParams.get('h');
    assert.ok(shareHash && shareHash.length >= 6, `expected non-empty puzzle hash in ${sharedUrl}`);
    // Navigate with wrong puzzle index (1) but puzzle 2's hash -> must resolve to puzzle 2
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=1&h=${encodeURIComponent(shareHash)}` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-num").value === "2"', 8000, 'share hash resolved puzzle 2');

    // 7. Two tabs stay in step on board moves and custom puzzles without clobbering each other
    const { targetId: tabBId } = await browserCdp.send('Target.createTarget', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=1` });
    const allTargets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
    const tabBTarget = allTargets.find((t) => t.id === tabBId);
    assert.ok(tabBTarget?.webSocketDebuggerUrl, 'expected second tab target');
    cdpB = await connectCdp(tabBTarget.webSocketDebuggerUrl);
    await cdpB.send('Page.enable');
    await cdpB.send('Runtime.enable');
    attachErrorCollectors(cdpB, 'tabB');

    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=1` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-num").value === "1"', 8000, 'tabA puzzle 1');
    await waitFor(cdpB, 'window.__loopsReady === true && document.getElementById("puz-num").value === "1"', 8000, 'tabB puzzle 1');

    // Apply a hint move in tab A -> tab B should pick up the drawn edge(s) via storage event
    await evalVal(cdp, 'document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!!document.querySelector("#hint-box .hint-toggle--apply") || !document.getElementById("hint-box").hidden', 8000, 'tabA hint');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply") ? null : document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!!document.querySelector("#hint-box .hint-toggle--apply")', 5000, 'tabA apply btn');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply").click()');
    await waitFor(cdpB, 'window.__loops.state.marks.edges.some((v) => v > 0)', 5000, 'tabB synced board marks from tabA');

    // Concurrent custom shared links in tab A and tab B, then a third custom link in tab A -> all 3 preserved & synced
    const [tok1, tok2, tok3] = await evalVal(cdp, `(async () => {
      const { encodeSharedPuzzle } = await import('./js/session.js');
      const { compile } = await import('./js/core.js');
      return [
        encodeSharedPuzzle(compile({ name: 'E2E-C1', rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'W' }] })),
        encodeSharedPuzzle(compile({ name: 'E2E-C2', rows: 4, cols: 4, clues: [{ r: 0, c: 1, t: 'B' }] })),
        encodeSharedPuzzle(compile({ name: 'E2E-C3', rows: 4, cols: 4, clues: [{ r: 1, c: 0, t: 'W' }] })),
      ];
    })()`);
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?p=${encodeURIComponent(tok1)}` });
    await waitFor(cdp, 'window.__loopsReady === true && window.__loops.state.book?.id === "file:custom-builder"', 8000, 'tabA custom 1');
    await cdpB.send('Page.navigate', { url: `${baseUrl}/index.html?p=${encodeURIComponent(tok2)}` });
    await waitFor(cdpB, 'window.__loopsReady === true && window.__loops.state.book?.id === "file:custom-builder" && document.getElementById("puz-total").textContent === "2"', 8000, 'tabB custom 2');
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?p=${encodeURIComponent(tok3)}` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-total").textContent === "3"', 8000, 'tabA custom 3 preserved all 3');
    await waitFor(cdpB, 'document.getElementById("puz-total").textContent === "3"', 5000, 'tabB synced custom total to 3');

    cdpB.close();
    cdpB = null;
    await browserCdp.send('Target.closeTarget', { targetId: tabBId });

    // 8. Timer pauses in a background tab (visibilitychange hidden -> elapsed stops advancing)
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=3` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-num").value === "3"', 8000, 'puzzle 3 for timer');
    await evalVal(cdp, `(() => {
      const cb = document.getElementById('setting-show-timer');
      if (!cb.checked) cb.click();
    })()`);
    await waitFor(cdp, '!document.getElementById("timer-display").hidden', 3000, 'timer visible');
    // Trigger a move via hint apply to start timer
    await evalVal(cdp, 'document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!document.getElementById("hint-box").hidden', 8000, 'timer puzzle hint');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply") ? null : document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!!document.querySelector("#hint-box .hint-toggle--apply")', 5000, 'timer apply btn');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply").click()');
    await waitFor(cdp, 'document.getElementById("timer-display").textContent !== "00:00"', 4000, 'timer ticked past 00:00');
    const timeBeforeHide = await evalVal(cdp, `(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      return document.getElementById('timer-display').textContent;
    })()`);
    await new Promise((r) => setTimeout(r, 1500));
    const timeWhileHidden = await evalVal(cdp, 'document.getElementById("timer-display").textContent');
    assert.equal(timeWhileHidden, timeBeforeHide, `timer should pause while hidden (was ${timeBeforeHide}, became ${timeWhileHidden})`);
    await evalVal(cdp, `(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);

    // 9. Storage-full warning stays visible across tap + Auto-X grace, undo, and Hint "Do it for me", and clears once saving succeeds
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=4` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-num").value === "4"', 8000, 'puzzle 4 for storage-full');
    await evalVal(cdp, `(() => {
      const ax = document.getElementById('setting-auto-x');
      if (!ax.checked) ax.click();
      window.__origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (String(k).startsWith('loops_save_')) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        return window.__origSetItem.call(this, k, v);
      };
    })()`);
    // Tap a real horizontal edge on the SVG board (with Auto-X ON) via CDP mouse events and wait past the 180ms grace window
    const edgePt = await evalVal(cdp, `(async () => {
      const { CELL_SIZE, PAD, LABEL } = await import('./js/board_geom.js');
      const svg = document.querySelector('#board svg');
      const rect = svg.getBoundingClientRect();
      const vb = svg.viewBox.baseVal;
      const sx = rect.width / vb.width;
      const sy = rect.height / vb.height;
      return {
        x: rect.left + (LABEL + PAD + CELL_SIZE * 0.5 - vb.x) * sx,
        y: rect.top + (LABEL + PAD - vb.y) * sy,
      };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: edgePt.x, y: edgePt.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: edgePt.x, y: edgePt.y, button: 'left', clickCount: 1 });
    const tapped = await evalVal(cdp, 'window.__loops.state.marks.edges.some((v) => v > 0)');
    assert.equal(tapped, true, 'board tap should draw an edge');
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(await evalVal(cdp, 'document.getElementById("storage-notice").hidden'), false, 'storage notice must stay visible after tap + Auto-X grace flush');
    // Undo the tapped move -> notice must stay visible
    await evalVal(cdp, 'document.getElementById("undo-btn").click()');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await evalVal(cdp, 'document.getElementById("storage-notice").hidden'), false, 'storage notice must stay visible after Undo');
    // Hint "Do it for me" -> notice must stay visible
    await evalVal(cdp, 'document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!document.getElementById("hint-box").hidden', 8000, 'storage-full hint');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply") ? null : document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!!document.querySelector("#hint-box .hint-toggle--apply")', 5000, 'storage-full apply btn');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply").click()');
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await evalVal(cdp, 'document.getElementById("storage-notice").hidden'), false, 'storage notice must stay visible after Hint "Do it for me" + refresh');
    // Dismiss hides it, and restoring storage + succeeding save clears/resets it
    await evalVal(cdp, 'document.getElementById("storage-notice-dismiss").click()');
    assert.equal(await evalVal(cdp, 'document.getElementById("storage-notice").hidden'), true, 'dismiss button hides storage notice');
    await evalVal(cdp, 'Storage.prototype.setItem = window.__origSetItem;');
    await evalVal(cdp, 'document.getElementById("undo-btn").click()');
    await evalVal(cdp, 'document.getElementById("redo-btn").click()');
    await waitFor(cdp, 'document.getElementById("storage-notice").hidden === true', 2000, 'notice stays hidden after successful save');

    // 9b. Realistic partial quota (~90 chars free): board save (~400 chars) fails while small timer save (~20 chars) succeeds;
    // banner must NOT flash off on subsequent taps or when switching puzzles until the failed key actually saves.
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=6` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-num").value === "6"', 8000, 'puzzle 6 for partial quota');
    await evalVal(cdp, `(() => {
      const usedChars = () => {
        let total = 0;
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          total += k.length + (localStorage.getItem(k) || '').length;
        }
        return total;
      };
      const maxChars = usedChars() + 90;
      window.__origSetItem2 = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        const ks = String(k), vs = String(v);
        const prev = this.getItem(ks);
        const delta = prev !== null ? vs.length - prev.length : ks.length + vs.length;
        if (usedChars() + delta > maxChars) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        return window.__origSetItem2.call(this, ks, vs);
      };
    })()`);
    const tapTopEdge = async (colIdx = 0) => {
      const pt = await evalVal(cdp, `(async () => {
        const { CELL_SIZE, PAD, LABEL } = await import('./js/board_geom.js');
        const svg = document.querySelector('#board svg');
        const rect = svg.getBoundingClientRect();
        const vb = svg.viewBox.baseVal;
        const sx = rect.width / vb.width;
        const sy = rect.height / vb.height;
        return {
          x: rect.left + (LABEL + PAD + CELL_SIZE * (${colIdx} + 0.5) - vb.x) * sx,
          y: rect.top + (LABEL + PAD - vb.y) * sy,
        };
      })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    };
    // First tap starts timer + attempts board save (fails); wait > 1.1s so elapsed_times write (~20 chars) succeeds on second tap
    await tapTopEdge(0);
    await new Promise((r) => setTimeout(r, 1150));
    assert.equal(await evalVal(cdp, 'window.__loops.state.marks.edges.some((v) => v > 0)'), true, 'first partial-quota tap should draw an edge');
    assert.equal(await evalVal(cdp, 'document.getElementById("storage-notice").hidden'), false, 'partial-quota notice must be visible after first tap');
    // Second tap: board save fails again, while solveTimer.persistProgress() succeeds with ~20 chars -> notice MUST stay visible!
    await tapTopEdge(1);
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(await evalVal(cdp, 'document.getElementById("storage-notice").hidden'), false, 'small elapsed-time save must NOT hide storage-full notice while board save still fails');
    // Moving to next puzzle triggers small timer/nav writes -> notice MUST still stay visible!
    await evalVal(cdp, 'document.getElementById("next-puz").click()');
    await waitFor(cdp, 'document.getElementById("puz-num").value === "7"', 5000, 'moved to puzzle 7');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await evalVal(cdp, 'document.getElementById("storage-notice").hidden'), false, 'switching puzzles must NOT hide storage-full notice while prior board save failed');
    // Restore storage, return to puzzle 6, draw an edge so the failed board save key succeeds -> notice clears cleanly
    await evalVal(cdp, 'Storage.prototype.setItem = window.__origSetItem2;');
    await evalVal(cdp, 'document.getElementById("prev-puz").click()');
    await waitFor(cdp, 'document.getElementById("puz-num").value === "6"', 5000, 'returned to puzzle 6');
    await tapTopEdge(0);
    await waitFor(cdp, 'document.getElementById("storage-notice").hidden === true', 3000, 'notice clears once failed board save key succeeds');

    // 10. Reset -> tap -> Undo twice back to solved must not overwrite best solve time with 00:01
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=5` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-num").value === "5"', 8000, 'puzzle 5 for undo-best-time');
    const p5Hash = await evalVal(cdp, `(async () => {
      const { puzzleHash } = await import('./js/core.js');
      const h = puzzleHash(window.__loops.state.baseP);
      const solved = JSON.parse(localStorage.getItem('loops_solved') || '[]');
      if (!solved.includes(h)) solved.push(h);
      localStorage.setItem('loops_solved', JSON.stringify(solved));
      const times = JSON.parse(localStorage.getItem('loops_solve_times') || '{}');
      times[h] = 301;
      localStorage.setItem('loops_solve_times', JSON.stringify(times));
      localStorage.removeItem('loops_save_' + h);
      return h;
    })()`);
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=5` });
    await waitFor(cdp, 'window.__loopsReady === true && window.__loops.state.solved === true', 8000, 'puzzle 5 loaded solved with 5:01 best time');
    await evalVal(cdp, 'document.getElementById("reset-btn").click()');
    await waitFor(cdp, 'window.__loops.state.solved === false', 3000, 'puzzle 5 reset');
    // Make one move via hint apply, then undo twice to restore the solved board
    await evalVal(cdp, 'document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!document.getElementById("hint-box").hidden', 8000, 'p5 hint');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply") ? null : document.getElementById("hint-btn").click()');
    await waitFor(cdp, '!!document.querySelector("#hint-box .hint-toggle--apply")', 5000, 'p5 apply btn');
    await evalVal(cdp, 'document.querySelector("#hint-box .hint-toggle--apply").click()');
    await evalVal(cdp, 'document.getElementById("undo-btn").click()');
    await evalVal(cdp, 'document.getElementById("undo-btn").click()');
    await waitFor(cdp, 'window.__loops.state.solved === true', 3000, 'puzzle 5 restored solved via undo');
    const bestAfterUndo = await evalVal(cdp, `JSON.parse(localStorage.getItem('loops_solve_times') || '{}')[${JSON.stringify(p5Hash)}]`);
    assert.equal(bestAfterUndo, 301, `expected best solve time to remain 301s after reset+tap+undo, got: ${bestAfterUndo}`);

    // 11. Resetting a solved puzzle in Tab A unlocks the timer in Tab B
    const { targetId: tabResetId } = await browserCdp.send('Target.createTarget', { url: `${baseUrl}/index.html?book=intro-masyu&puzzle=5` });
    const resetTargets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
    const tabResetTarget = resetTargets.find((t) => t.id === tabResetId);
    assert.ok(tabResetTarget?.webSocketDebuggerUrl, 'expected second tab for timer reset sync');
    cdpB = await connectCdp(tabResetTarget.webSocketDebuggerUrl);
    await cdpB.send('Page.enable');
    await cdpB.send('Runtime.enable');
    attachErrorCollectors(cdpB, 'tabResetB');
    await waitFor(cdpB, 'window.__loopsReady === true && window.__loops.state.solved === true && document.getElementById("timer-display").classList.contains("solved")', 8000, 'tabB loaded solved with locked timer');
    await evalVal(cdp, 'document.getElementById("reset-btn").click()');
    await waitFor(cdpB, 'window.__loops.state.solved === false', 5000, 'tabB synced reset from tabA');
    assert.equal(await evalVal(cdpB, 'document.getElementById("timer-display").classList.contains("solved")'), false, 'tabB timer must unlock after tabA resets solved puzzle');
    assert.equal(await evalVal(cdpB, 'document.getElementById("timer-display").textContent'), '00:00', 'tabB timer must reset to 00:00 after tabA resets');
    cdpB.close();
    cdpB = null;
    await browserCdp.send('Target.closeTarget', { targetId: tabResetId });

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log(`E2E smoke test PASSED in ${((Date.now() - t0) / 1000).toFixed(2)}s (boot, hint worker + apply/undo, modals, dark theme, Puzzle Builder, vslither 7×7, share hash, 2-tab sync + custom merge, background timer pause, storage-full banner, 0 console/page errors).`);
  } finally {
    try { cdpB?.close(); } catch { /* ignore */ }
    try { cdp?.close(); } catch { /* ignore */ }
    try { browserCdp?.close(); } catch { /* ignore */ }
    if (proc) {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 200));
    }
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('E2E smoke test FAILED:', err);
  process.exit(1);
});
