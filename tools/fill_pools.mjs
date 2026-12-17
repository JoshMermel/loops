#!/usr/bin/env node
// Multi-core pool filler for Loops using worker_threads.
// Supports both single-tier jobs and streaming multi-bucket jobs with score bands & Expert+.
// Independently verifies every puzzle (valid solution, exact uniqueness, human-rated) before storing.
//
// Usage:
//   node tools/fill_pools.mjs [--workers 9] [--only groupName] [--pool pool1,pool2] [--max-budget sec] [--skip-expert-plus]
//
// Groups: core | giants | bonus | bonus-cookie | bonus-gray | full-board | uchisoto | swiss | slither | slither-classic | midloop | midloop-classic | midloop-bonus | slither-hybrid-grow | gray-hybrid-token | castle-hybrids | castle-classic | castle-bonus | corral-intro | corral-hybrids | corral-classic | myopia-intro | myopia-classic | myopia-bonus | myopia-hybrids | variants-token | intro-extra | bonus-patterns | bonus-finales | all (default: all)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { toCsvRow, parseCsv, CSV_HEADER, symmetryKey } from '../js/logic.js';
import { generatePuzzle, makeRng } from '../js/generator.js';
import { repoRoot, arg, verifyPuzzle, assertKnownFlags } from './_cli.mjs';
import { POOL_JOBS } from './catalog.mjs';

function bucketOf(p, buckets) {
  if (p.rules === 'unsolved') return buckets['Expert+'] ? 'Expert+' : null;
  const spec = buckets[p.tier];
  if (!spec) return null;
  if (spec.minScore != null && p.score < spec.minScore) return null;
  if (spec.maxScore != null && p.score > spec.maxScore) return null;
  return p.tier;
}

function pickJobMix(job, rng) {
  if (job.targetMix) return job.targetMix;
  const pal = job.mixPalette;
  if (!pal || !pal.length) return null;
  let totalW = 0;
  for (const entry of pal) totalW += entry.weight ?? 1;
  let r = rng() * totalW;
  for (const entry of pal) {
    r -= entry.weight ?? 1;
    if (r <= 0) return entry.mix || entry;
  }
  const last = pal[pal.length - 1];
  return last.mix || last;
}

if (!isMainThread) {
  const { job, seedStart, targetCount, budgetMs, initialDeficits } = workerData;
  const rng = makeRng(seedStart);
  const deadline = Date.now() + budgetMs;

  if (job.buckets) {
    // Streaming multi-bucket worker: adapts stripMode dynamically to remaining deficits
    let deficits = { ...initialDeficits };
    let stopped = false;
    parentPort.on('message', (msg) => {
      if (msg.stop) stopped = true;
      if (msg.deficits) deficits = msg.deficits;
    });

    let seq = 0;
    const totalDef = () => Object.values(deficits).reduce((a, b) => a + Math.max(0, b), 0);

    const pickMode = () => {
      const dB = Math.max(0, deficits.Beginner || 0);
      const dM = Math.max(0, deficits.Medium || 0);
      const dH = Math.max(0, deficits.Hard || 0);
      const dE = Math.max(0, deficits.Expert || 0);
      const dP = Math.max(0, deficits['Expert+'] || 0);
      const tot = dB + dM + dH + dE + dP;
      if (tot === 0) return null;
      const maxTier = (dP > 0 || dE > 0) ? 'Expert' : dH > 0 ? 'Hard' : dM > 0 ? 'Medium' : 'Beginner';
      const activeTiers = [];
      if (dB > 0) activeTiers.push('Beginner');
      if (dM > 0) activeTiers.push('Medium');
      if (dH > 0) activeTiers.push('Hard');
      if (dE > 0) activeTiers.push('Expert');
      if (dP > 0) activeTiers.push('Expert+');
      if (activeTiers.length === 1) {
        const only = activeTiers[0];
        if (only === 'Expert+') return { targetTier: 'Expert+', maxTier: 'Expert', stripMode: 'deep', allowUnsolved: true };
        return {
          targetTier: only,
          maxTier: only,
          stripMode: only === 'Beginner' ? 'beginner' : only === 'Medium' ? 'medium' : 'deep',
          allowUnsolved: false,
        };
      }
      const r = rng() * tot;
      if (r < dB) return { targetTier: null, maxTier: 'Beginner', stripMode: 'beginner', allowUnsolved: false };
      if (r < dB + dM) return { targetTier: null, maxTier: dH + dE + dP === 0 ? 'Medium' : maxTier, stripMode: 'medium', allowUnsolved: false };
      return { targetTier: null, maxTier, stripMode: 'deep', allowUnsolved: dP > 0 };
    };

    const run = async () => {
      while (!stopped && totalDef() > 0 && Date.now() < deadline) {
        // Yield briefly to process incoming deficit/stop messages from main thread
        await new Promise((r) => setImmediate(r));
        if (stopped || totalDef() === 0) break;
        const mode = pickMode();
        if (!mode) break;
        const remMs = Math.min(job.perPuzzleMs || 15000, Math.max(500, deadline - Date.now()));
        const p = generatePuzzle({
          rows: job.rows,
          cols: job.cols,
          rng,
          style: job.style || 'balanced',
          layout: job.layout || 'none',
          minFill: job.minFill ?? null,
          maxTier: mode.maxTier || 'Expert',
          targetTier: mode.targetTier,
          stripMode: mode.stripMode,
          allowUnsolved: mode.allowUnsolved,
          keepFrac: job.keepFrac ?? null,
          targetMix: pickJobMix(job, rng),
          budgetMs: remMs,
          name: `${job.pool}_${seedStart}_${++seq}`,
        });
        if (!p) continue;
        // Skip independent re-verification when the puzzle already falls outside needed buckets
        const preB = bucketOf(p, job.buckets);
        if (!preB || (deficits[preB] || 0) <= 0) continue;
        // Independent re-verification
        const r = verifyPuzzle(p);
        if (!r) continue;
        p.rules = r.rules;
        p.tier = r.tier;
        p.score = r.score;
        const b = bucketOf(p, job.buckets);
        if (!b || (deficits[b] || 0) <= 0) continue;
        parentPort.postMessage({ type: 'puzzle', key: symmetryKey(p), row: toCsvRow(p), bucket: b });
      }
      parentPort.postMessage({ type: 'done' });
      process.exit(0);
    };
    run();
  } else {
    // Classic single-job worker
    const out = [];
    let seq = 0;
    while (out.length < targetCount && Date.now() < deadline) {
      const remMs = Math.min(job.perPuzzleMs || 15000, Math.max(500, deadline - Date.now()));
      const p = generatePuzzle({
        rows: job.rows,
        cols: job.cols,
        rng,
        style: job.style || 'balanced',
        layout: job.layout || 'none',
        minFill: job.minFill ?? null,
        maxTier: job.maxTier || 'Expert',
        targetTier: job.tier || null,
        allowUnsolved: job.tier === 'Expert+',
        keepFrac: job.keepFrac ?? null,
        targetMix: pickJobMix(job, rng),
        budgetMs: remMs,
        name: `${job.pool}_${seedStart}_${++seq}`,
      });
      if (!p) continue;
      const r = verifyPuzzle(p);
      if (!r) continue;
      if (job.tier === 'Expert+') {
        if (r.solved) continue;
      } else {
        if (!r.solved) continue;
        if (job.tier && r.tier !== job.tier) continue;
      }
      p.rules = r.rules;
      p.tier = r.tier;
      p.score = r.score;
      out.push({ key: symmetryKey(p), row: toCsvRow(p), tier: p.tier });
    }
    parentPort.postMessage(out);
    process.exit(0);
  }
} else {
  assertKnownFlags(['workers', 'only', 'pool', 'max-budget', 'skip-expert-plus']);
  const rawWorkers = Number(arg('workers', Math.max(1, os.cpus().length - 1)));
  if (!Number.isFinite(rawWorkers) || rawWorkers < 1) {
    console.error(`Invalid --workers value: ${arg('workers')}`);
    process.exit(1);
  }
  const numWorkers = Math.max(1, Math.min(os.cpus().length, Math.trunc(rawWorkers)));
  const onlyGroup = arg('only', 'all');
  const onlyPoolArg = arg('pool', '');
  const rawMaxBudget = arg('max-budget', '');
  const maxBudgetSec = rawMaxBudget ? Number(rawMaxBudget) : null;
  if (maxBudgetSec !== null && (!Number.isFinite(maxBudgetSec) || maxBudgetSec <= 0)) {
    console.error(`Invalid --max-budget value: ${rawMaxBudget}`);
    process.exit(1);
  }
  const skipExpertPlus = process.argv.includes('--skip-expert-plus');
  const libDir = path.resolve(repoRoot(import.meta.url), 'tools', 'library');
  fs.mkdirSync(libDir, { recursive: true });

  const JOBS = POOL_JOBS;

  const knownGroups = new Set(JOBS.map((j) => j.group));
  const groups = onlyGroup === 'all' ? null : new Set(onlyGroup.split(',').filter(Boolean));
  if (groups) {
    const unknown = [...groups].filter((g) => !knownGroups.has(g));
    if (unknown.length) {
      console.error(`Unknown --only group(s): ${unknown.join(', ')}. Known: ${[...knownGroups].join(', ')}`);
      process.exit(1);
    }
  }
  let selected = groups ? JOBS.filter((j) => groups.has(j.group)) : JOBS;
  if (onlyPoolArg) {
    const knownPools = new Set(JOBS.map((j) => j.pool));
    const pools = new Set(onlyPoolArg.split(',').filter(Boolean));
    const unknown = [...pools].filter((p) => !knownPools.has(p));
    if (unknown.length) {
      console.error(`Unknown --pool value(s): ${unknown.join(', ')}`);
      process.exit(1);
    }
    selected = selected.filter((j) => pools.has(j.pool));
  }

  async function runBucketedJob(job, jobIdx) {
    const outPath = path.join(libDir, `${job.pool}.csv`);
    const seen = new Set();
    const have = {};
    for (const k of Object.keys(job.buckets)) have[k] = 0;
    let totalHave = 0;
    if (fs.existsSync(outPath)) {
      for (const p of parseCsv(fs.readFileSync(outPath, 'utf8'))) {
        seen.add(symmetryKey(p));
        totalHave++;
        const b = bucketOf(p, job.buckets);
        if (b) have[b]++;
      }
    } else {
      fs.writeFileSync(outPath, CSV_HEADER + '\n', 'utf8');
    }

    const deficits = {};
    let totalNeed = 0;
    for (const [k, spec] of Object.entries(job.buckets)) {
      if (skipExpertPlus && k === 'Expert+') { deficits[k] = 0; continue; }
      deficits[k] = Math.max(0, spec.need - have[k]);
      totalNeed += deficits[k];
    }
    const fmtCounts = () => Object.entries(job.buckets).map(([k, s]) => `${k}=${have[k]}/${s.need}`).join(' ');
    if (totalNeed === 0) {
      console.log(`[skip] ${job.pool}: ${fmtCounts()}`);
      return;
    }

    const wCount = Math.min(numWorkers, Math.max(1, totalNeed));
    const t0 = Date.now();
    const baseSeed = 50000 + jobIdx * 10000 + totalHave * 13;
    console.log(`[start] ${job.pool}: need ${totalNeed} (${fmtCounts()}) across ${wCount} workers...`);

    const pendingRows = [];
    const flush = () => {
      if (!pendingRows.length) return;
      fs.appendFileSync(outPath, pendingRows.join('\n') + '\n', 'utf8');
      pendingRows.length = 0;
    };

    const workers = [];
    let added = 0;
    let lastLog = Date.now();

    const broadcast = (msg) => {
      for (const w of workers) {
        try { w.postMessage(msg); } catch { /* exited */ }
      }
    };

    const effBudgetSec = maxBudgetSec != null ? Math.min(job.budgetSec || 300, maxBudgetSec) : (job.budgetSec || 300);
    const donePromises = [];
    let doneAll = false;
    for (let i = 0; i < wCount; i++) {
      donePromises.push(new Promise((resolve, reject) => {
        const w = new Worker(new URL(import.meta.url), {
          workerData: {
            job,
            seedStart: baseSeed + i * 131,
            budgetMs: effBudgetSec * 1000,
            initialDeficits: { ...deficits },
          },
        });
        workers.push(w);
        w.on('message', (msg) => {
          if (msg.type === 'done') return resolve();
          if (msg.type !== 'puzzle') return;
          if (seen.has(msg.key)) return;
          if ((deficits[msg.bucket] || 0) <= 0) return;
          seen.add(msg.key);
          have[msg.bucket]++;
          deficits[msg.bucket]--;
          totalNeed--;
          added++;
          pendingRows.push(msg.row);
          if (pendingRows.length >= 15) flush();

          const bucketFilled = deficits[msg.bucket] === 0;
          if (totalNeed <= 0) {
            doneAll = true;
            flush();
            broadcast({ stop: true });
            for (const wk of workers) { try { wk.terminate(); } catch { /* ignore */ } }
          } else if (bucketFilled || added % 25 === 0) {
            broadcast({ deficits: { ...deficits } });
          }
          if (Date.now() - lastLog >= 15000 || bucketFilled) {
            lastLog = Date.now();
            const dt = ((Date.now() - t0) / 1000).toFixed(0);
            console.log(`  [${job.pool} ${dt}s] +${added} | ${fmtCounts()}`);
          }
        });
        w.on('error', reject);
        w.on('exit', (code) => { if (!doneAll && code !== 0) reject(new Error(`worker exit ${code}`)); else resolve(); });
      }));
    }

    let failed = false;
    try {
      await Promise.all(donePromises);
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      for (const w of workers) {
        try {
          if (failed) w.terminate();
          else w.postMessage({ stop: true });
        } catch { /* ignore */ }
      }
      flush();
    }
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[done] ${job.pool}: +${added} in ${dt}s | ${fmtCounts()}`);
  }

  async function runJob(job, jobIdx) {
    if (job.buckets) return runBucketedJob(job, jobIdx);
    if (skipExpertPlus && job.tier === 'Expert+') {
      console.log(`[skip] ${job.pool} (Expert+): skipped by --skip-expert-plus`);
      return;
    }
    const outPath = path.join(libDir, `${job.pool}.csv`);
    const seen = new Set();
    const tierHave = { Beginner: 0, Medium: 0, Hard: 0, Expert: 0, 'Expert+': 0 };
    let totalHave = 0;
    if (fs.existsSync(outPath)) {
      for (const p of parseCsv(fs.readFileSync(outPath, 'utf8'))) {
        seen.add(symmetryKey(p));
        totalHave++;
        const k = p.rules === 'unsolved' ? 'Expert+' : p.tier;
        tierHave[k] = (tierHave[k] || 0) + 1;
      }
    } else {
      fs.writeFileSync(outPath, CSV_HEADER + '\n', 'utf8');
    }

    const need = job.totalTier != null
      ? Math.max(0, job.totalTier - (tierHave[job.tier] || 0))
      : Math.max(0, job.total - totalHave);
    if (need === 0) {
      console.log(`[skip] ${job.pool}${job.tier ? ` (${job.tier})` : ''}: already has ${job.totalTier != null ? tierHave[job.tier] : totalHave}`);
      return;
    }

    const wCount = Math.min(numWorkers, need);
    const perWorker = Math.ceil((need * 1.15) / wCount);
    const t0 = Date.now();
    const baseSeed = 10000 + jobIdx * 1000 + totalHave * 7;

    const effBudgetSec = maxBudgetSec != null ? Math.min(job.budgetSec || 60, maxBudgetSec) : (job.budgetSec || 60);
    const workers = [];
    const promises = [];
    for (let w = 0; w < wCount; w++) {
      promises.push(new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: {
            job,
            seedStart: baseSeed + w * 97,
            targetCount: perWorker,
            budgetMs: effBudgetSec * 1000,
          },
        });
        workers.push(worker);
        let settled = false;
        worker.on('message', (msg) => { settled = true; resolve(msg); });
        worker.on('error', (err) => { settled = true; reject(err); });
        worker.on('exit', (code) => {
          if (!settled) reject(new Error(`worker exited without result (code ${code})`));
        });
      }));
    }

    let chunks;
    try {
      chunks = await Promise.all(promises);
    } catch (err) {
      for (const wk of workers) { try { wk.terminate(); } catch { /* ignore */ } }
      throw err;
    }
    let added = 0;
    const rows = [];
    for (const list of chunks) {
      for (const item of list) {
        if (added >= need) break;
        if (seen.has(item.key)) continue;
        seen.add(item.key);
        rows.push(item.row);
        added++;
      }
    }
    if (rows.length) fs.appendFileSync(outPath, rows.join('\n') + '\n', 'utf8');
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[done] ${job.pool}${job.tier ? ` (${job.tier})` : ''}: +${added}/${need} in ${dt}s`);
  }

  const startAll = Date.now();
  for (let i = 0; i < selected.length; i++) {
    await runJob(selected[i], i);
  }
  console.log(`\nAll selected jobs finished in ${((Date.now() - startAll) / 1000).toFixed(1)}s.`);
}
