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
  const proc = spawn(chromePath, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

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

  try {
    const launched = await launchChrome(chromePath, userDataDir);
    proc = launched.proc;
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
    cdp.on('Runtime.exceptionThrown', (params) => {
      const text = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception';
      pageErrors.push(text);
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        consoleErrors.push((params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });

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
      const btn = [...document.querySelectorAll('#bp-body button')].find((b) => /Puzzle Builder/i.test(b.textContent));
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(openedBuilder, true, 'expected Puzzle Builder button in book picker');
    await waitFor(cdp, '!document.getElementById("builder-modal").classList.contains("modal-hidden") && document.querySelectorAll("#builder-body .bld-pill").length > 5', 5000, 'builder modal loaded');
    await evalVal(cdp, 'document.querySelector("#builder-modal [data-close]").click()');

    // 5. Deep-link to Vertex Slitherlink 7x7 and verify square dimensions render as 7×7
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html?book=vslither-7x7&puzzle=1` });
    await waitFor(cdp, 'window.__loopsReady === true && document.getElementById("puz-info").textContent.includes("VSLITHER")', 8000, 'vslither load');
    const vsInfo = await evalVal(cdp, 'document.getElementById("puz-info").textContent');
    assert.ok(vsInfo.includes('7×7'), `expected Vertex Slitherlink header to show 7×7 squares, got: ${vsInfo}`);

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log(`E2E smoke test PASSED in ${((Date.now() - t0) / 1000).toFixed(2)}s (boot, hint worker + apply/undo, modals, dark theme, Puzzle Builder, vslither 7×7, 0 console/page errors).`);
  } finally {
    try { cdp?.close(); } catch { /* ignore */ }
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
