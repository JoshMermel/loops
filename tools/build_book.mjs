#!/usr/bin/env node
// Assemble a book from pool CSVs in tools/library/ into data/<id>.csv and register it in data/manifest.json.
//
// Usage:
//   node tools/build_book.mjs --id masyu-8x8 --name "8×8" --glob balanced_8x8 [--dir tools/library]
//                             [--limit 45] [--even-tiers] [--tiers 15,15,15] [--only-tier Beginner]
//                             [--group Default] [--sub ""] [--blurb "..."] [--exclude data/intro-masyu.csv]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, toCsv, symmetryKey, solutionSymmetryKey, bookContentVersion } from '../js/logic.js';
import { makeRng } from '../js/gen/core.js';
import { repoRoot, arg, byOrder, writeFileAtomic, assertKnownFlags } from './_cli.mjs';

const defaultRoot = repoRoot(import.meta.url);

function parseBands(s) {
  if (!s) return null;
  const parts = s.split(',');
  const out = {};
  ['Beginner', 'Medium', 'Hard', 'Expert'].forEach((t, i) => {
    const seg = parts[i];
    if (!seg) return;
    const [lo, hi] = seg.split(':');
    out[t] = { min: lo !== '' && lo !== undefined ? +lo : null, max: hi !== '' && hi !== undefined ? +hi : null };
  });
  return out;
}

const pickEvenly = (list, n) => {
  if (n <= 0) return [];
  if (list.length <= n) return list.slice();
  const out = [];
  for (let k = 0; k < n; k++) {
    const idx = Math.floor(((k + 0.5) * list.length) / n);
    out.push(list[idx]);
  }
  return out;
};

/** Compute a 0..1 primary symbol share for ratio-bucket stratification across pure & hybrid puzzles. */
export function mixRatioOf(p) {
  const nCl = p.clues ? p.clues.length : 0;
  const nSl = p.slither ? p.slither.length : 0;
  const nMl = p.midloop ? p.midloop.length : 0;
  const nCw = p.castle ? p.castle.length : 0;
  const nKr = p.corral ? p.corral.length : 0;
  const nIo = p.inout ? p.inout.length : 0;
  const nMy = p.myopia ? p.myopia.length : 0;
  const nGw = p.geradeweg ? p.geradeweg.length : 0;
  const nSh = p.shingoki ? p.shingoki.length : 0;
  const nBl = p.balance ? p.balance.length : 0;
  const activeFamilies = [nCl > 0, nSl > 0, nMl > 0, nCw > 0, nKr > 0, nIo > 0, nMy > 0, nGw > 0, nSh > 0, nBl > 0].filter(Boolean).length;
  if (activeFamilies >= 2) {
    const tot = nCl + nSl + nMl + nCw + nKr + nIo + nMy + nGw + nSh + nBl;
    const primary = nBl || nSh || nGw || nMy || nKr || nCw || nMl || nSl || nIo;
    return primary / tot;
  }
  if (nCl > 0) {
    const w = p.clues.filter((c) => c.t === 'W').length;
    return w / nCl;
  }
  if (nSl > 0) {
    const anc = p.slither.filter((s) => s.n === 0 || s.n === 3).length;
    return anc / nSl;
  }
  if (nCw > 0) {
    const w = p.castle.filter((c) => c.wall === 'W').length;
    return w / nCw;
  }
  if (nKr > 0) {
    const ins = p.corral.filter((c) => !c.side || c.side === 'I').length;
    return ins / nKr;
  }
  if (nIo > 0) {
    const ins = p.inout.filter((io) => io.side === 'I').length;
    return ins / nIo;
  }
  if (nMy > 0) {
    const one = p.myopia.filter((m) => (m.mask & (m.mask - 1)) === 0).length;
    return one / nMy;
  }
  if (p.balance && p.balance.length) {
    const w = p.balance.filter((b) => b.t === 'W').length;
    return w / p.balance.length;
  }
  if (p.shingoki && p.shingoki.length) {
    const w = p.shingoki.filter((s) => s.t === 'W').length;
    return w / p.shingoki.length;
  }
  if (p.switchback && p.switchback.length) {
    const u = p.switchback.filter((s) => s.t === 'U').length;
    return u / p.switchback.length;
  }
  if (p.givens && p.givens.length) {
    const on = p.givens.filter((g) => g.v).length;
    return on / p.givens.length;
  }
  return 0.5;
}

/** Pick `n` items from `list` while targeting `[lo, mid, hi]` ratio-bucket shares (default 15% / 70% / 15%). */
export function pickStratifiedMix(list, n, mixTargets = null) {
  if (n <= 0) return [];
  if (list.length <= n) return list.slice();
  const buckets = [[], [], []];
  for (const p of list) {
    const r = mixRatioOf(p);
    buckets[r < 0.42 ? 0 : r > 0.58 ? 2 : 1].push(p);
  }
  const nonEmpty = buckets.filter((b) => b.length > 0).length;
  if (nonEmpty < 2) return pickEvenly(list, n);
  const loFrac = Array.isArray(mixTargets) && mixTargets.length === 3 ? mixTargets[0] : 0.15;
  const hiFrac = Array.isArray(mixTargets) && mixTargets.length === 3 ? mixTargets[2] : 0.15;
  const loT = Math.round(n * loFrac);
  const hiT = Math.round(n * hiFrac);
  const targets = [loT, Math.max(0, n - loT - hiT), hiT];
  const alloc = [0, 0, 0];
  let rem = n;
  for (let i = 0; i < 3; i++) {
    alloc[i] = Math.min(buckets[i].length, targets[i]);
    rem -= alloc[i];
  }
  while (rem > 0) {
    let best = -1, bestSlack = 0;
    for (let i = 0; i < 3; i++) {
      const slack = buckets[i].length - alloc[i];
      if (slack > bestSlack) { bestSlack = slack; best = i; }
    }
    if (best < 0) break;
    alloc[best]++;
    rem--;
  }
  const picked = [];
  for (let i = 0; i < 3; i++) picked.push(...pickEvenly(buckets[i], alloc[i]));
  return picked.sort(byOrder);
}

/**
 * Apportion `target` across `groups` (evenly by default, or proportionally when `groupWeights`
 * is provided) using Sainte-Laguë / level-fill apportionment with automatic backfill.
 */
function pickBalancedAcrossGroups(poolList, target, groups, existingCounts = null, groupWeights = null) {
  const byG = new Map(groups.map((g) => [g, []]));
  for (const p of poolList) {
    const g = byG.has(p._group) ? p._group : groups[0];
    byG.get(g).push(p);
  }
  const avail = new Map(groups.map((g) => [g, byG.get(g).length]));
  const totalAvail = [...avail.values()].reduce((a, b) => a + b, 0);
  const want = Math.min(target, totalAvail);
  const alloc = new Map(groups.map((g) => [g, 0]));
  const weightOf = (g) => {
    const w = groupWeights instanceof Map ? groupWeights.get(g) : groupWeights?.[g];
    return Number.isFinite(w) && w > 0 ? w : 1;
  };

  // Sainte-Laguë level-fill: repeatedly bump whichever available group has the smallest (tot + 0.5) / weight
  let assigned = 0;
  while (assigned < want) {
    let bestG = null, bestScore = Infinity;
    for (const g of groups) {
      if (alloc.get(g) >= avail.get(g)) continue;
      const tot = (existingCounts ? (existingCounts.get(g) || 0) : 0) + alloc.get(g);
      const sc = (tot + 0.5) / weightOf(g);
      if (sc < bestScore) { bestScore = sc; bestG = g; }
    }
    if (!bestG) break;
    alloc.set(bestG, alloc.get(bestG) + 1);
    assigned++;
  }

  const picked = [];
  for (const g of groups) picked.push(...pickEvenly(byG.get(g), alloc.get(g)));
  return { picked, alloc, avail };
}

function makeSeededRng(seedStr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return makeRng(h >>> 0);
}

/**
 * Organically interleave per-group sorted lists within one slice (e.g. one tier):
 * - Every group stays strictly sorted easiest -> hardest by `byOrder`.
 * - Keeps groups closely aligned in relative difficulty quantile so all subtypes appear right away.
 * - Allows natural doubles and occasional triples while capping consecutive runs at `limitRun`.
 */
function interleaveByGroup(list, groups, { limitRun = 3, seed = 'interleave', carry = null } = {}) {
  if (!list.length || groups.length < 2) return list.slice().sort(byOrder);
  const queues = new Map(groups.map((g) => [g, []]));
  for (const p of list) {
    const g = queues.has(p._group) ? p._group : groups[0];
    queues.get(g).push(p);
  }
  for (const q of queues.values()) q.sort(byOrder);
  const totals = new Map(groups.map((g) => [g, Math.max(1, queues.get(g).length)]));
  const used = new Map(groups.map((g) => [g, 0]));
  const rng = makeSeededRng(seed);

  let prevG = carry ? carry.prevG : null;
  let runLen = carry ? carry.runLen : 0;
  const out = [];

  while (out.length < list.length) {
    const active = groups.filter((g) => queues.get(g).length > 0);
    if (!active.length) break;
    const ratios = new Map(active.map((g) => [g, used.get(g) / totals.get(g)]));
    const minRatio = Math.min(...ratios.values());
    const maxRatio = Math.max(...ratios.values());

    // Keep all groups synchronized in difficulty quantile (within ~12% or 2 puzzles of the lagging group)
    let eligible = active.filter((g) => ratios.get(g) <= minRatio + Math.max(0.12, 2 / totals.get(g)));
    if (!eligible.length) eligible = active;

    // Enforce hard maxRun whenever another eligible group exists
    if (prevG !== null && runLen >= limitRun) {
      const alt = eligible.filter((g) => g !== prevG);
      if (alt.length) eligible = alt;
      else {
        const anyAlt = active.filter((g) => g !== prevG);
        if (anyAlt.length) eligible = anyAlt;
      }
    }

    const totalRem = eligible.reduce((sum, g) => sum + queues.get(g).length, 0);
    const weights = eligible.map((g) => {
      let w = (queues.get(g).length / totalRem) * (1 + Math.max(0, maxRatio - ratios.get(g)) * 6);
      if (g === prevG) {
        if (runLen === 1) w *= 0.55;
        else if (runLen >= 2) w *= 0.18;
      }
      return w;
    });
    const wSum = weights.reduce((a, b) => a + b, 0);
    let r = rng() * wSum;
    let pick = eligible[eligible.length - 1];
    for (let i = 0; i < eligible.length; i++) {
      r -= weights[i];
      if (r <= 0) { pick = eligible[i]; break; }
    }

    out.push(queues.get(pick).shift());
    used.set(pick, used.get(pick) + 1);
    if (pick === prevG) runLen++;
    else { prevG = pick; runLen = 1; }
  }

  if (carry) { carry.prevG = prevG; carry.runLen = runLen; }
  return out;
}

/**
 * Spread repeated solution loops apart (when a pool was too small to avoid repeats)
 * by swapping colliding puzzles with the nearest compatible same-tier/same-size puzzle.
 * Tries `minGap` first and steps down (`50, 25, 10, 5, 2`) so tight 50-puzzle tiers still
 * avoid adjacent/near-neighbor repeats without degrading any wider gap already achieved.
 */
export function spaceRepeatedSolutions(puzzles, minGap = 100) {
  if (puzzles.length < 40 || minGap <= 1) return puzzles;
  const keys = puzzles.map((p) => p._solKey ?? (p._solKey = solutionSymmetryKey(p)));
  const seen = new Map();
  let hasCloseRepeat = false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!k) continue;
    const prev = seen.get(k);
    if (prev !== undefined && i - prev < minGap) { hasCloseRepeat = true; break; }
    seen.set(k, i);
  }
  if (!hasCloseRepeat) return puzzles;

  const out = puzzles.slice();
  const outKeys = keys.slice();
  const compatible = (a, b) => (
    a.rows * a.cols === b.rows * b.cols
    && a.tier === b.tier
    && (a.rules === 'unsolved') === (b.rules === 'unsolved')
  );
  const nearestDist = (key, pos, ignorePos, cap) => {
    if (!key) return Infinity;
    const lo = Math.max(0, pos - cap + 1);
    const hi = Math.min(outKeys.length - 1, pos + cap - 1);
    let best = Infinity;
    for (let j = lo; j <= hi; j++) {
      if (j === pos || j === ignorePos) continue;
      if (outKeys[j] === key) {
        const d = Math.abs(j - pos);
        if (d < best) best = d;
      }
    }
    return best;
  };

  const gaps = [minGap, 50, 25, 10, 5, 2].filter((g, idx, arr) => g > 1 && g <= minGap && arr.indexOf(g) === idx);
  for (const gap of gaps) {
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (let i = 0; i < out.length; i++) {
        const ki = outKeys[i];
        if (!ki) continue;
        const curDistI = nearestDist(ki, i, -1, gap);
        if (curDistI >= gap) continue;
        let bestJ = -1;
        let bestDist = Infinity;
        for (let j = 0; j < out.length; j++) {
          if (j === i || !compatible(out[i], out[j])) continue;
          const kj = outKeys[j];
          if (kj === ki) continue;
          if (nearestDist(ki, j, i, gap) < gap) continue;
          const reqJ = Math.min(gap, nearestDist(kj, j, -1, minGap));
          if (nearestDist(kj, i, j, reqJ) < reqJ) continue;
          const d = Math.abs(j - i);
          if (d < bestDist) { bestDist = d; bestJ = j; }
        }
        if (bestJ >= 0) {
          [out[i], out[bestJ]] = [out[bestJ], out[i]];
          [outKeys[i], outKeys[bestJ]] = [outKeys[bestJ], outKeys[i]];
          moved = true;
        }
      }
      if (!moved) break;
    }
  }
  return out;
}

/** Compute expected `[minCount, maxCount]` bounds for a book recipe (`expertPlus` is an up-to cap). */
export function expectedBookRange(opts) {
  const tierShares = opts.tiers
    ? (Array.isArray(opts.tiers) ? opts.tiers.map(Number) : String(opts.tiers).split(',').map(Number))
    : null;
  const limit = +(opts.limit || 0);
  const baseTarget = tierShares
    ? tierShares.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)
    : (limit > 0 ? limit : 0);
  const warmupPrefixes = opts.warmupGlob
    ? (Array.isArray(opts.warmupGlob) ? opts.warmupGlob : String(opts.warmupGlob).split(',').filter(Boolean))
    : [];
  const warmupTarget = warmupPrefixes.length ? Math.max(0, +(opts.warmupCount || 0)) : 0;
  const bonusPrefixes = opts.bonusGlob
    ? (Array.isArray(opts.bonusGlob) ? opts.bonusGlob : String(opts.bonusGlob).split(',').filter(Boolean))
    : [];
  const bonusCounts = Array.isArray(opts.bonusCounts) ? opts.bonusCounts.map((n) => Math.max(0, +n || 0)) : null;
  const bonusTarget = bonusPrefixes.length
    ? (bonusCounts ? bonusCounts.reduce((a, b) => a + b, 0) : Math.max(0, +(opts.bonusCount || 0)))
    : 0;
  const expertPlusCap = Math.max(0, +(opts.expertPlus || 0));
  const minCount = warmupTarget + baseTarget + bonusTarget > 0 ? warmupTarget + baseTarget + bonusTarget : 1;
  const maxCount = baseTarget > 0 ? warmupTarget + baseTarget + bonusTarget + expertPlusCap : Infinity;
  return { warmupTarget, baseTarget, bonusTarget, expertPlusCap, minCount, maxCount };
}

/**
 * Assemble one book CSV and update the manifest entry.
 * Optional `ctx` enables fast in-process batch runs (shared `excludedKeys`, `poolCache`, `dirFiles`, `manifest`).
 */
export function buildBook(opts, ctx = {}) {
  const root = ctx.root || defaultRoot;
  const id = opts.id;
  if (!id) throw new Error('Missing book id');
  const name = opts.name ?? id;
  const label = opts.label ?? name;
  const prefixes = Array.isArray(opts.glob) ? opts.glob : String(opts.glob ?? id).split(',');
  const dir = path.resolve(root, opts.dir || 'tools/library');
  const allowShort = Boolean(opts.allowShort || ctx.allowShort);
  if (!ctx.dirFiles && !fs.existsSync(dir)) {
    throw new Error(`Pool directory not found: ${dir} (tools/library/ is gitignored). Refusing to build "${id}".`);
  }
  const limit = +(opts.limit || 0);
  const evenTiers = Boolean(opts.evenTiers);
  const tierShares = opts.tiers
    ? (Array.isArray(opts.tiers) ? opts.tiers.map(Number) : String(opts.tiers).split(',').map(Number))
    : null;
  const onlyTier = opts.onlyTier ?? null;
  const minScore = opts.minScore !== undefined && opts.minScore !== null ? +opts.minScore : null;
  const maxScore = opts.maxScore !== undefined && opts.maxScore !== null ? +opts.maxScore : null;
  const expertPlus = +(opts.expertPlus || 0);
  const warmupPrefixes = opts.warmupGlob
    ? (Array.isArray(opts.warmupGlob) ? opts.warmupGlob : String(opts.warmupGlob).split(',').filter(Boolean))
    : [];
  const warmupCount = +(opts.warmupCount || 0);
  const bonusPrefixes = opts.bonusGlob
    ? (Array.isArray(opts.bonusGlob) ? opts.bonusGlob : String(opts.bonusGlob).split(',').filter(Boolean))
    : [];
  const bonusCounts = Array.isArray(opts.bonusCounts) ? opts.bonusCounts.map((n) => Math.max(0, +n || 0)) : null;
  const bonusCount = bonusCounts ? bonusCounts.reduce((a, b) => a + b, 0) : +(opts.bonusCount || 0);
  const tierBands = typeof opts.tierBands === 'string' ? parseBands(opts.tierBands) : (opts.tierBands || null);
  const group = opts.group ?? null;
  const sub = opts.sub ?? null;
  const sub2 = opts.sub2 ?? null;
  const alsoIn = opts.alsoIn ?? null;
  const blurb = opts.blurb ?? null;
  const hidden = Boolean(opts.hidden);
  const preserveExisting = Boolean(opts.preserveExisting);
  const balanceGroups = Boolean(opts.balanceGroups);
  const groupWeights = opts.groupWeights
    ? (Array.isArray(opts.groupWeights)
      ? new Map(prefixes.map((g, i) => [g, +opts.groupWeights[i] || 1]))
      : new Map(Object.entries(opts.groupWeights).map(([k, v]) => [k, +v || 1])))
    : null;
  const interleaveGroups = Boolean(opts.interleaveGroups);
  const sortByGroup = Boolean(opts.sortByGroup);
  const maxRun = Math.max(1, +(opts.maxRun || 3));
  const excludeFiles = opts.exclude
    ? (Array.isArray(opts.exclude) ? opts.exclude : String(opts.exclude).split(',').filter(Boolean))
    : [];

  const poolCache = ctx.poolCache || new Map();
  const readPool = (filePath) => {
    let cached = poolCache.get(filePath);
    if (!cached) {
      cached = parseCsv(fs.readFileSync(filePath, 'utf8')).map((p) => ({
        p, sk: symmetryKey(p), solKey: solutionSymmetryKey(p),
      }));
      poolCache.set(filePath, cached);
    }
    return cached;
  };
  const dirFiles = ctx.dirFiles || (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort() : []);

  const matchesBand = (p) => {
    if (p.rules === 'unsolved') return expertPlus > 0;
    if (onlyTier && p.tier !== onlyTier) return false;
    const sc = p.score ?? 0;
    if (minScore !== null && sc < minScore) return false;
    if (maxScore !== null && sc > maxScore) return false;
    if (tierBands && tierBands[p.tier]) {
      const b = tierBands[p.tier];
      if (b.min !== null && sc < b.min) return false;
      if (b.max !== null && sc > b.max) return false;
    }
    return true;
  };

  const excluded = ctx.excludedKeys ? new Set(ctx.excludedKeys) : new Set();
  for (const ef of excludeFiles) {
    const p = path.resolve(root, ef);
    if (fs.existsSync(p)) {
      for (const { sk } of readPool(p)) excluded.add(sk);
    }
  }

  const seen = new Set(excluded);
  const usedSolKeys = new Set();
  const locked = [];
  const lockedExpertPlus = [];
  const lockedWarmup = [];
  const lockedBonus = [];
  const lockedBySk = new Map();
  const warmupKeyToGrp = new Map();
  if (preserveExisting && warmupPrefixes.length && warmupCount > 0 && dirFiles.length) {
    const wFiles = dirFiles.filter((f) => warmupPrefixes.some((pre) => f.startsWith(pre)));
    for (const f of wFiles) {
      const grp = warmupPrefixes.find((pre) => f.startsWith(pre)) || f;
      for (const { sk } of readPool(path.join(dir, f))) {
        if (!warmupKeyToGrp.has(sk)) warmupKeyToGrp.set(sk, grp);
      }
    }
  }
  const bonusKeyToGrp = new Map();
  if (preserveExisting && bonusPrefixes.length && bonusCount > 0 && dirFiles.length) {
    const bFiles = dirFiles.filter((f) => bonusPrefixes.some((pre) => f.startsWith(pre)));
    for (const f of bFiles) {
      const grp = bonusPrefixes.find((pre) => f.startsWith(pre)) || f;
      for (const { sk } of readPool(path.join(dir, f))) {
        if (!bonusKeyToGrp.has(sk)) bonusKeyToGrp.set(sk, grp);
      }
    }
  }
  const existingBookPath = path.join(root, 'data', `${id}.csv`);
  const existingRows = fs.existsSync(existingBookPath)
    ? parseCsv(fs.readFileSync(existingBookPath, 'utf8'))
    : [];
  const prevCount = existingRows.length;
  const prevNonPlusCount = existingRows.filter((p) => p.rules !== 'unsolved').length;
  if (preserveExisting && prevCount > 0) {
    for (const raw of existingRows) {
      const p = { ...raw, _solKey: solutionSymmetryKey(raw) };
      const sk = symmetryKey(p);
      if (seen.has(sk)) continue;
      if (warmupKeyToGrp.has(sk)) {
        seen.add(sk);
        if (p._solKey) usedSolKeys.add(p._solKey);
        p._group = warmupKeyToGrp.get(sk);
        lockedWarmup.push(p);
        continue;
      }
      if (bonusKeyToGrp.has(sk)) {
        seen.add(sk);
        if (p._solKey) usedSolKeys.add(p._solKey);
        p._group = bonusKeyToGrp.get(sk);
        lockedBonus.push(p);
        continue;
      }
      if (!matchesBand(p)) continue;
      seen.add(sk);
      if (p._solKey) usedSolKeys.add(p._solKey);
      lockedBySk.set(sk, p);
      if (p.rules === 'unsolved') lockedExpertPlus.push(p);
      else locked.push(p);
    }
  }

  let puzzles = [];
  const expertPlusPool = [];
  if (dirFiles.length) {
    const files = dirFiles.filter((f) => prefixes.some((pre) => f.startsWith(pre)));
    for (const f of files) {
      const grp = prefixes.find((pre) => f.startsWith(pre)) || f;
      for (const { p: src, sk, solKey } of readPool(path.join(dir, f))) {
        if (!matchesBand(src)) continue;
        if (lockedBySk.has(sk)) {
          const lp = lockedBySk.get(sk);
          if (!lp._group) lp._group = grp;
          continue;
        }
        if (seen.has(sk)) continue;
        seen.add(sk);
        const p = { ...src, _group: grp, _sk: sk, _solKey: solKey };
        if (p.rules === 'unsolved') expertPlusPool.push(p);
        else puzzles.push(p);
      }
    }
  }

  puzzles.sort(byOrder);
  expertPlusPool.sort(byOrder);

  const stratifyMix = opts.stratifyMix || false;
  const mixTargets = Array.isArray(opts.mixTargets) && opts.mixTargets.length === 3 ? opts.mixTargets : null;
  const softMinScore = (tName, rows, cols) => {
    const cells = rows * cols;
    if (tName === 'Medium') return cells <= 64 ? 16 : cells <= 144 ? 24 : 32;
    if (tName === 'Hard') return cells <= 64 ? 40 : cells <= 144 ? 65 : cells <= 256 ? 100 : 140;
    if (tName === 'Expert') return cells <= 64 ? 110 : cells <= 144 ? 200 : cells <= 256 ? 350 : 550;
    return 0;
  };
  const pickSlice = (list, n, tierHint = null) => {
    const rawPick = (arr, k) => (stratifyMix ? pickStratifiedMix(arr, k, mixTargets) : pickEvenly(arr, k));
    const tName = tierHint || onlyTier;
    const floor = list.length ? softMinScore(tName, list[0].rows, list[0].cols) : 0;
    if (!floor || n <= 0 || list.length <= n) return rawPick(list, n);
    const pref = list.filter((p) => (p.score ?? 0) >= floor);
    if (pref.length >= n) return rawPick(pref, n);
    const rest = list.filter((p) => (p.score ?? 0) < floor);
    const short = n - pref.length;
    console.log(`[soft-floor] ${id} (${tName}): ${short}/${n} backfilled below score ${floor}`);
    return [...pref, ...rawPick(rest, short)].sort(byOrder);
  };
  const pickDistinctSolutions = (poolList, need, picker) => {
    if (need <= 0 || !poolList.length) return [];
    const seenFresh = new Set();
    const fresh = [];
    const repeats = [];
    for (const p of poolList) {
      const k = p._solKey;
      if (k && !usedSolKeys.has(k) && !seenFresh.has(k)) {
        seenFresh.add(k);
        fresh.push(p);
      } else {
        repeats.push(p);
      }
    }
    let chosen;
    if (fresh.length >= need) {
      chosen = picker(fresh, need);
    } else {
      const rem = need - fresh.length;
      // Backfill repeats round-robin by occurrence count so no single loop piles up
      const byLoop = new Map();
      for (const p of repeats) {
        const k = p._solKey || '';
        if (!byLoop.has(k)) byLoop.set(k, []);
        byLoop.get(k).push(p);
      }
      const backfill = [];
      let remNeed = rem;
      for (let round = 0; remNeed > 0; round++) {
        const layer = [];
        for (const list of byLoop.values()) {
          if (round < list.length) layer.push(list[round]);
        }
        if (!layer.length) break;
        layer.sort(byOrder);
        const take = layer.length <= remNeed ? layer : picker(layer, remNeed);
        backfill.push(...take);
        remNeed -= take.length;
      }
      chosen = [...fresh, ...backfill].sort(byOrder);
    }
    for (const p of chosen) {
      if (p._solKey) usedSolKeys.add(p._solKey);
    }
    return chosen;
  };
  const pickWithLocked = (lockedList, poolList, target, tierHint = null) => {
    if (!target) {
      const fresh = pickDistinctSolutions(poolList, poolList.length, (arr, k) => arr.slice(0, k));
      return [...lockedList, ...fresh];
    }
    if (lockedList.length >= target) return lockedList.slice(0, target);
    const need = target - lockedList.length;
    if (balanceGroups && prefixes.length > 1) {
      const existingCounts = new Map(prefixes.map((g) => [g, 0]));
      for (const p of lockedList) {
        const g = existingCounts.has(p._group) ? p._group : prefixes[0];
        existingCounts.set(g, existingCounts.get(g) + 1);
      }
      const picked = pickDistinctSolutions(poolList, need, (arr, k) => {
        const res = pickBalancedAcrossGroups(arr, k, prefixes, existingCounts, groupWeights).picked;
        for (const p of res) {
          const g = existingCounts.has(p._group) ? p._group : prefixes[0];
          existingCounts.set(g, existingCounts.get(g) + 1);
        }
        return res;
      });
      return [...lockedList, ...picked];
    }
    return [...lockedList, ...pickDistinctSolutions(poolList, need, (arr, k) => pickSlice(arr, k, tierHint))];
  };

  const runCarry = { prevG: null, runLen: 0 };
  const interleavePerTier = (res) => {
    const byT = { Beginner: [], Medium: [], Hard: [], Expert: [] };
    for (const p of res) if (byT[p.tier]) byT[p.tier].push(p);
    const out = [];
    for (const tierName of ['Beginner', 'Medium', 'Hard', 'Expert']) {
      if (!byT[tierName].length) continue;
      out.push(...interleaveByGroup(byT[tierName], prefixes, { limitRun: maxRun, seed: `${id}:${tierName}`, carry: runCarry }));
    }
    return out;
  };

  const groupReport = [];
  if (tierShares) {
    const lByT = { Beginner: [], Medium: [], Hard: [], Expert: [] };
    const byT = { Beginner: [], Medium: [], Hard: [], Expert: [] };
    for (const p of locked) if (lByT[p.tier]) lByT[p.tier].push(p);
    for (const p of puzzles) if (byT[p.tier]) byT[p.tier].push(p);
    const picked = [];
    const specs = [
      ['Beginner', tierShares[0] || 0],
      ['Medium', tierShares[1] || 0],
      ['Hard', tierShares[2] || 0],
      ['Expert', tierShares[3] || 0],
    ];
    for (const [tierName, target] of specs) {
      if (target <= 0) continue;
      const res = pickWithLocked(lByT[tierName], byT[tierName], target, tierName);
      const ordered = (interleaveGroups && prefixes.length > 1)
        ? interleaveByGroup(res, prefixes, { limitRun: maxRun, seed: `${id}:${tierName}`, carry: runCarry })
        : res.sort(byOrder);
      picked.push(...ordered);
      if (balanceGroups && prefixes.length > 1) {
        const counts = prefixes.map((g) => `${g}=${res.filter((p) => p._group === g).length}`).join(' ');
        groupReport.push(`  ${tierName}: ${counts}`);
      }
    }
    puzzles = interleaveGroups ? picked : picked.sort(byOrder);
  } else if (evenTiers && limit > 0) {
    const lByT = { Beginner: [], Medium: [], Hard: [], Expert: [] };
    const byT = { Beginner: [], Medium: [], Hard: [], Expert: [] };
    for (const p of locked) if (lByT[p.tier]) lByT[p.tier].push(p);
    for (const p of puzzles) if (byT[p.tier]) byT[p.tier].push(p);
    const activeTiers = byT.Expert.length + lByT.Expert.length > 0 ? ['Beginner', 'Medium', 'Hard', 'Expert'] : ['Beginner', 'Medium', 'Hard'];
    const per = Math.floor(limit / activeTiers.length);
    const rem = limit - per * activeTiers.length;
    const picked = [];
    activeTiers.forEach((tierName, idx) => {
      const target = per + (idx < rem ? 1 : 0);
      const res = pickWithLocked(lByT[tierName], byT[tierName], target, tierName);
      const ordered = (interleaveGroups && prefixes.length > 1)
        ? interleaveByGroup(res, prefixes, { limitRun: maxRun, seed: `${id}:${tierName}`, carry: runCarry })
        : res.sort(byOrder);
      picked.push(...ordered);
      if (balanceGroups && prefixes.length > 1) {
        const counts = prefixes.map((g) => `${g}=${res.filter((p) => p._group === g).length}`).join(' ');
        groupReport.push(`  ${tierName}: ${counts}`);
      }
    });
    puzzles = interleaveGroups ? picked : picked.sort(byOrder);
  } else if (limit > 0) {
    const res = pickWithLocked(locked, puzzles, limit);
    puzzles = (interleaveGroups && prefixes.length > 1)
      ? interleavePerTier(res)
      : res.sort(byOrder);
  } else {
    const res = [...locked, ...puzzles];
    puzzles = (interleaveGroups && prefixes.length > 1)
      ? interleavePerTier(res)
      : res.sort(byOrder);
  }

  if (expertPlus > 0) {
    const rawPlus = pickWithLocked(lockedExpertPlus, expertPlusPool, expertPlus);
    const pickedPlus = (interleaveGroups && prefixes.length > 1)
      ? interleaveByGroup(rawPlus, prefixes, { limitRun: maxRun, seed: `${id}:expertPlus`, carry: runCarry })
      : rawPlus.sort(byOrder);
    // Keep Expert+ (beyond hints) grouped at the end even on mixed-size books so Browse shows a dedicated Expert+ section
    puzzles = [...puzzles, ...pickedPlus];
  }

  if (sortByGroup) {
    const gIdx = (g) => { const idx = prefixes.indexOf(g); return idx >= 0 ? idx : prefixes.length; };
    puzzles.sort((a, b) => gIdx(a._group) - gIdx(b._group) || byOrder(a, b));
  }

  let warmupPickedCount = 0;
  if (warmupPrefixes.length && warmupCount > 0 && dirFiles.length) {
    const warmupPool = [];
    const warmupFiles = dirFiles.filter((f) => warmupPrefixes.some((pre) => f.startsWith(pre)));
    for (const f of warmupFiles) {
      const grp = warmupPrefixes.find((pre) => f.startsWith(pre)) || f;
      for (const { p: src, sk, solKey } of readPool(path.join(dir, f))) {
        if (src.rules === 'unsolved' || src.tier !== 'Beginner') continue;
        if (seen.has(sk)) continue;
        seen.add(sk);
        warmupPool.push({ ...src, _group: grp, _sk: sk, _solKey: solKey });
      }
    }
    warmupPool.sort(byOrder);
    const needWarmup = Math.max(0, warmupCount - lockedWarmup.length);
    // Warm-ups intentionally pick the easiest Beginner puzzles first for a gentle onboarding ramp
    const extraWarmup = needWarmup > 0
      ? pickDistinctSolutions(warmupPool, needWarmup, (arr, k) => (
        warmupPrefixes.length > 1
          ? pickBalancedAcrossGroups(arr, k, warmupPrefixes).picked
          : arr.slice(0, k)
      ))
      : [];
    const rawWarmup = [...lockedWarmup.slice(0, warmupCount), ...extraWarmup].sort(byOrder);
    warmupPickedCount = rawWarmup.length;
    puzzles = [...rawWarmup, ...puzzles];
  }

  let bonusPickedCount = 0;
  if (bonusPrefixes.length && bonusCount > 0 && dirFiles.length) {
    const bonusPool = [];
    const bonusFiles = dirFiles.filter((f) => bonusPrefixes.some((pre) => f.startsWith(pre)));
    for (const f of bonusFiles) {
      const grp = bonusPrefixes.find((pre) => f.startsWith(pre)) || f;
      for (const { p: src, sk, solKey } of readPool(path.join(dir, f))) {
        if (src.rules === 'unsolved') continue;
        if (seen.has(sk)) continue;
        seen.add(sk);
        bonusPool.push({ ...src, _group: grp, _sk: sk, _solKey: solKey });
      }
    }
    bonusPool.sort(byOrder);
    let rawBonus;
    if (bonusCounts && bonusCounts.length === bonusPrefixes.length) {
      rawBonus = [];
      for (let bi = 0; bi < bonusPrefixes.length; bi++) {
        const grp = bonusPrefixes[bi];
        const cap = bonusCounts[bi];
        if (cap <= 0) continue;
        const lockedG = lockedBonus.filter((p) => p._group === grp).slice(0, cap);
        const needG = Math.max(0, cap - lockedG.length);
        const poolG = bonusPool.filter((p) => p._group === grp);
        const extraG = needG > 0 ? pickDistinctSolutions(poolG, needG, pickEvenly) : [];
        rawBonus.push(...lockedG, ...extraG);
      }
    } else {
      const needBonus = Math.max(0, bonusCount - lockedBonus.length);
      const extraBonus = needBonus > 0
        ? pickDistinctSolutions(bonusPool, needBonus, (arr, k) => (
          (balanceGroups && bonusPrefixes.length > 1)
            ? pickBalancedAcrossGroups(arr, k, bonusPrefixes, null, groupWeights).picked
            : pickEvenly(arr, k)
        ))
        : [];
      rawBonus = [...lockedBonus.slice(0, bonusCount), ...extraBonus];
    }
    const pickedBonus = (interleaveGroups && bonusPrefixes.length > 1 && !bonusCounts)
      ? interleaveByGroup(rawBonus, bonusPrefixes, { limitRun: maxRun, seed: `${id}:bonus`, carry: runCarry })
        .sort((a, b) => (a.rows * a.cols) - (b.rows * b.cols))
      : rawBonus.sort(byOrder);
    bonusPickedCount = pickedBonus.length;
    puzzles = [...puzzles, ...pickedBonus];
  }

  // If a pool was too small to avoid repeated solution loops on non-tiny boards, keep repeats >= 100 puzzles apart
  if (!sortByGroup && puzzles.length >= 40 && puzzles.some((p) => p.rows * p.cols > 36)) {
    puzzles = spaceRepeatedSolutions(puzzles, 100);
  }

  const pad = Math.max(2, String(puzzles.length).length);
  const tag = (opts.namePrefix || id).toUpperCase().replace(/[^A-Z0-9]+/g, '-');
  if (sortByGroup) {
    const perGroupCount = new Map();
    puzzles.forEach((p) => {
      const rawG = (p._group || id).replace(/^shape_/, '');
      const gTag = rawG.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
      const n = (perGroupCount.get(gTag) || 0) + 1;
      perGroupCount.set(gTag, n);
      p.name = `${gTag}-${String(n).padStart(2, '0')}`;
    });
  } else {
    puzzles.forEach((p, i) => {
      p.name = `${tag}-${String(i + 1).padStart(pad, '0')}`;
    });
  }

  for (const p of puzzles) {
    if (String(p.name || '').includes(',')) {
      throw new Error(`Puzzle name must not contain a comma (parseCsv splits unquoted CSV): "${p.name}"`);
    }
  }

  const { warmupTarget, baseTarget, bonusTarget } = expectedBookRange(opts);
  const builtPlusCount = puzzles.filter((p) => p.rules === 'unsolved').length;
  const builtBaseCount = puzzles.length - builtPlusCount - bonusPickedCount - warmupPickedCount;
  if (!allowShort) {
    if (puzzles.length === 0) {
      throw new Error(`Refusing to write empty book "${id}" (0 puzzles matched in ${dir}; pass --allow-short to override).`);
    }
    if (warmupTarget > 0 && warmupPickedCount < warmupTarget) {
      throw new Error(`Refusing to write short book "${id}": built ${warmupPickedCount}/${warmupTarget} warm-up puzzles (pass --allow-short to override).`);
    }
    if (baseTarget > 0 && builtBaseCount < baseTarget) {
      throw new Error(`Refusing to write short book "${id}": built ${builtBaseCount}/${baseTarget} base puzzles (pass --allow-short to override).`);
    }
    if (bonusTarget > 0 && bonusPickedCount < bonusTarget) {
      throw new Error(`Refusing to write short book "${id}": built ${bonusPickedCount}/${bonusTarget} bonus puzzles (pass --allow-short to override).`);
    }
    if (prevNonPlusCount > 0 && (warmupPickedCount + builtBaseCount + bonusPickedCount) < prevNonPlusCount) {
      throw new Error(`Refusing to shrink existing book "${id}" from ${prevNonPlusCount} to ${warmupPickedCount + builtBaseCount + bonusPickedCount} non-Expert+ puzzles (pass --allow-short to override).`);
    }
  }

  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  writeFileAtomic(path.join(root, 'data', `${id}.csv`), toCsv(puzzles));

  if (ctx.excludedKeys) {
    for (const p of puzzles) ctx.excludedKeys.add(p._sk || symmetryKey(p));
  }

  const manifestPath = path.join(root, 'data', 'manifest.json');
  const manifest = ctx.manifest || (fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : { groups: [], books: [] });
  manifest.books = manifest.books || [];
  const at = manifest.books.findIndex((b) => b.id === id);
  const prev = at >= 0 ? manifest.books[at] : {};
  const tc = { Beginner: 0, Medium: 0, Hard: 0, Expert: 0, Plus: 0 };
  const tierCounts = {};
  for (const p of puzzles) {
    if (p.rules === 'unsolved') tc.Plus++;
    else tc[p.tier] = (tc[p.tier] || 0) + 1;
    if (p.tier) tierCounts[p.tier] = (tierCounts[p.tier] || 0) + 1;
  }
  const orderedTiers = {};
  for (const t of ['Beginner', 'Medium', 'Hard', 'Expert']) {
    if (tierCounts[t]) orderedTiers[t] = tierCounts[t];
  }
  const entry = {
    ...prev,
    id,
    name,
    label,
    file: `data/${id}.csv`,
    count: puzzles.length,
    v: bookContentVersion(puzzles),
    tiers: orderedTiers,
  };
  if (group !== null) entry.group = group;
  if (sub !== null) { if (sub) entry.sub = sub; else delete entry.sub; }
  if (sub2 !== null) { if (sub2) entry.sub2 = sub2; else delete entry.sub2; }
  if (alsoIn !== null) { if (alsoIn.length) entry.alsoIn = alsoIn; else delete entry.alsoIn; }
  if (blurb !== null) entry.blurb = blurb;
  if (hidden) entry.hidden = true;

  if (at >= 0) manifest.books[at] = entry;
  else manifest.books.push(entry);
  if (!manifest.default && !hidden) manifest.default = id;
  if (ctx.writeManifest !== false) {
    writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }

  const plusTag = tc.Plus ? ` E+=${tc.Plus}` : '';
  const bonusTag = bonusPickedCount ? ` +${bonusPickedCount} bonus` : '';
  const prevTag = prevCount > 0 ? ` (was ${prevCount})` : '';
  console.log(`Built data/${id}.csv: ${puzzles.length} puzzles${prevTag} (B=${tc.Beginner} M=${tc.Medium} H=${tc.Hard} E=${tc.Expert}${plusTag}${bonusTag})`);
  for (const line of groupReport) console.log(line);
  return { entry, puzzles, prevCount };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  assertKnownFlags([
    'id', 'name', 'label', 'glob', 'dir', 'limit', 'even-tiers', 'tiers', 'only-tier',
    'min-score', 'max-score', 'expert-plus', 'bonus-glob', 'bonus-count', 'tier-bands',
    'group', 'sub', 'sub2', 'blurb', 'hidden', 'preserve-existing', 'balance-groups',
    'interleave-groups', 'sort-by-group', 'stratify-mix', 'max-run', 'exclude', 'allow-short',
  ]);
  const hasFlag = (flag) => process.argv.includes(`--${flag}`);
  const id = arg('id');
  if (!id) { console.error('Missing --id'); process.exit(1); }
  buildBook({
    id,
    name: arg('name', id),
    label: arg('label', arg('name', id)),
    glob: arg('glob', id),
    dir: arg('dir', 'tools/library'),
    limit: +arg('limit', 0),
    evenTiers: hasFlag('even-tiers'),
    tiers: arg('tiers', ''),
    onlyTier: arg('only-tier', null),
    minScore: arg('min-score', null),
    maxScore: arg('max-score', null),
    expertPlus: +arg('expert-plus', 0),
    bonusGlob: arg('bonus-glob', ''),
    bonusCount: +arg('bonus-count', 0),
    tierBands: arg('tier-bands', ''),
    group: arg('group', null),
    sub: arg('sub', null),
    sub2: arg('sub2', null),
    blurb: arg('blurb', null),
    hidden: hasFlag('hidden'),
    preserveExisting: hasFlag('preserve-existing'),
    balanceGroups: hasFlag('balance-groups'),
    interleaveGroups: hasFlag('interleave-groups'),
    sortByGroup: hasFlag('sort-by-group'),
    stratifyMix: hasFlag('stratify-mix'),
    maxRun: +arg('max-run', 3),
    exclude: arg('exclude', ''),
    allowShort: hasFlag('allow-short'),
  });
}
