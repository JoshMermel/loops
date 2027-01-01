#!/usr/bin/env node
// Turncoat richness & color-dependence audit CLI (CLI only, never imported on startup).
//
// Measures per tier:
//   - own-rule share of Medium+ steps (Turncoat rules vs. generic loop/shading/lookahead)
//   - lookahead share of Medium+ steps
//   - color dependence: % of valid edges settled with lookahead OFF, with vs. without color rules
//   - Medium+ gray type deductions per puzzle (and % puzzles with >=1 / >=2)
//   - average badge count and gray share
//
// Usage:
//   node tools/turncoat_richness.mjs data/turncoat-8x8.csv [more.csv ...] [--size 8x8] [--limit N] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { compile, parseCsv, E_UNKNOWN } from '../js/logic.js';
import { rate, RULES, TIERS } from '../js/rating.js';
import { arg, assertKnownFlags } from './_cli.mjs';

const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));

export const TC_COLOR_RULES = [
  'tcAdjOpposite', 'tcOppositeBlocker', 'tcNoSameTurn',
  'tcSameAdjBridge', 'tcOneSidedAxis',
  'tcColorCorridor', 'tcAxisColorReach', 'tcColorReach',
  'tcShaftBudget',
  'tcGraySameSeg', 'tcGrayPathTurn', 'tcGrayAdjAxis', 'tcGrayOneColor', 'tcGrayColorReach',
];

export const LOOKAHEAD_RULES = [
  'imagineLocal', 'imagineTrace', 'imagineChain', 'tryEdge', 'tryFace',
];

export const TC_ALL_OWN_RULES = new Set([
  'tcBorder', 'tcStraight', ...TC_COLOR_RULES,
]);

export const TC_GRAY_ALL_RULES = new Set([
  'tcGraySameSeg', 'tcGrayPathTurn', 'tcGrayAdjAxis', 'tcGrayOneColor', 'tcGrayColorReach',
]);

export const TC_GRAY_MED_PLUS_RULES = new Set([
  'tcGrayAdjAxis', 'tcGrayOneColor', 'tcGrayColorReach',
]);

const LOOKAHEAD_SET = new Set(LOOKAHEAD_RULES);
const WITHOUT_LOOKAHEAD = [...LOOKAHEAD_RULES];
const WITHOUT_LOOKAHEAD_AND_COLOR = [...LOOKAHEAD_RULES, ...TC_COLOR_RULES];

/** Fraction of valid grid edges settled (E_ON or E_OFF) in solver state `st`. */
export function settledEdgeShare(P, st) {
  let valid = 0;
  let settled = 0;
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0 || (P.deadEdge && P.deadEdge[x])) continue;
    valid++;
    if (st.e[x] !== E_UNKNOWN) settled++;
  }
  return valid > 0 ? settled / valid : 0;
}

/**
 * Measure a single compiled Turncoat puzzle `P`: full `rate(P)` stats plus color-dependence ablation
 * (edges settled with lookahead off, with vs. without Turncoat color rules).
 */
export function measureTurncoatPuzzle(P, preRated = null) {
  const full = preRated || rate(P);
  const noLA = rate(P, { without: WITHOUT_LOOKAHEAD });
  const noLAColor = rate(P, { without: WITHOUT_LOOKAHEAD_AND_COLOR });

  let medTotal = 0;
  let medOwn = 0;
  let medLA = 0;
  for (const s of full.steps) {
    if (s.info && s.info.bookkeeping) continue;
    const rule = RULE_BY_ID.get(s.rule);
    if (!rule || rule.free) continue;
    if (rule.tier === 'Beginner') continue;
    medTotal++;
    if (TC_ALL_OWN_RULES.has(s.rule)) medOwn++;
    if (LOOKAHEAD_SET.has(s.rule)) medLA++;
  }

  let anyGrayFires = 0;
  let medGrayFires = 0;
  for (const [id, c] of Object.entries(full.counts || {})) {
    if (TC_GRAY_ALL_RULES.has(id)) anyGrayFires += c;
    if (TC_GRAY_MED_PLUS_RULES.has(id)) medGrayFires += c;
  }

  const badges = P.turncoat ? P.turncoat.length : 0;
  const grays = P.tcGrays ? P.tcGrays.length : 0;

  return {
    tier: full.tier,
    solved: full.solved,
    rules: full.rules,
    score: full.score,
    badges,
    grays,
    medTotal,
    medOwn,
    medLA,
    anyGrayFires,
    medGrayFires,
    settledWithColor: settledEdgeShare(P, noLA.state),
    settledNoColor: settledEdgeShare(P, noLAColor.state),
  };
}

/** Aggregate per-tier metrics over an array of `measureTurncoatPuzzle` records. */
export function summarizeTurncoatMetrics(rows) {
  const buckets = new Map();
  const addTo = (key, m) => {
    let b = buckets.get(key);
    if (!b) {
      b = {
        n: 0, solved: 0, badges: 0, grays: 0,
        medTotal: 0, medOwn: 0, medLA: 0,
        anyGrayPuzzles: 0, medGray1Puzzles: 0, medGray2Puzzles: 0, medGrayFires: 0,
        settledWithColor: 0, settledNoColor: 0,
      };
      buckets.set(key, b);
    }
    b.n++;
    if (m.solved) b.solved++;
    b.badges += m.badges;
    b.grays += m.grays;
    b.medTotal += m.medTotal;
    b.medOwn += m.medOwn;
    b.medLA += m.medLA;
    if (m.anyGrayFires > 0) b.anyGrayPuzzles++;
    if (m.medGrayFires >= 1) b.medGray1Puzzles++;
    if (m.medGrayFires >= 2) b.medGray2Puzzles++;
    b.medGrayFires += m.medGrayFires;
    b.settledWithColor += m.settledWithColor;
    b.settledNoColor += m.settledNoColor;
  };

  for (const m of rows) {
    addTo(m.tier, m);
    if (m.tier === 'Expert' && m.solved) addTo('Expert(solved)', m);
    if (m.tier === 'Expert' && !m.solved) addTo('Expert+', m);
    addTo('All', m);
  }

  const out = {};
  for (const [k, b] of buckets.entries()) {
    out[k] = {
      n: b.n,
      solved: b.solved,
      avgBadges: b.badges / b.n,
      avgGrays: b.grays / b.n,
      grayShare: b.badges > 0 ? b.grays / b.badges : 0,
      ownPct: b.medTotal > 0 ? (100 * b.medOwn) / b.medTotal : 0,
      laPct: b.medTotal > 0 ? (100 * b.medLA) / b.medTotal : 0,
      medGrayAvg: b.medGrayFires / b.n,
      anyGrayPct: (100 * b.anyGrayPuzzles) / b.n,
      medGray1Pct: (100 * b.medGray1Puzzles) / b.n,
      medGray2Pct: (100 * b.medGray2Puzzles) / b.n,
      settledWithColorPct: (100 * b.settledWithColor) / b.n,
      settledNoColorPct: (100 * b.settledNoColor) / b.n,
      colorLiftPct: (100 * (b.settledWithColor - b.settledNoColor)) / b.n,
    };
  }
  return out;
}

export function formatSummaryTable(label, summary) {
  const order = [...TIERS, 'Expert(solved)', 'Expert+', 'All'].filter((k) => summary[k]);
  const lines = [
    `\n=== ${label} ===`,
    'Tier            n  Badges  Gray%   Own%    LA%   Med+G/p  >=2G%   Settle(Col / NoCol / +Lift)',
    '-'.repeat(94),
  ];
  for (const k of order) {
    const s = summary[k];
    const row = [
      k.padEnd(14),
      String(s.n).padStart(3),
      s.avgBadges.toFixed(1).padStart(7),
      `${(100 * s.grayShare).toFixed(1)}%`.padStart(7),
      `${s.ownPct.toFixed(1)}%`.padStart(7),
      `${s.laPct.toFixed(1)}%`.padStart(7),
      s.medGrayAvg.toFixed(2).padStart(8),
      `${s.medGray2Pct.toFixed(0)}%`.padStart(6),
      `  ${s.settledWithColorPct.toFixed(1)}% / ${s.settledNoColorPct.toFixed(1)}% / +${s.colorLiftPct.toFixed(1)}pp`,
    ].join(' ');
    lines.push(row);
  }
  return lines.join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  assertKnownFlags(['size', 'limit', 'tier-limit', 'json']);
  const sizeFilter = arg('size', '');
  const limitAll = arg('limit', null) !== null ? Number(arg('limit')) : Infinity;
  const tierLimit = arg('tier-limit', null) !== null ? Number(arg('tier-limit')) : Infinity;
  const asJson = process.argv.includes('--json');
  const files = process.argv.slice(2).filter((a, idx, arr) => {
    if (a.startsWith('--')) return false;
    const prev = idx > 0 ? arr[idx - 1] : '';
    if (prev === '--size' || prev === '--limit' || prev === '--tier-limit') return false;
    return true;
  });
  if (!files.length) {
    console.error('Usage: node tools/turncoat_richness.mjs <book.csv> [more.csv ...] [--size 8x8] [--limit N] [--tier-limit N] [--json]');
    process.exit(1);
  }

  const results = {};
  for (const file of files) {
    let raw = parseCsv(fs.readFileSync(file, 'utf8'));
    if (sizeFilter) {
      const [c, r] = sizeFilter.split('x').map(Number);
      raw = raw.filter((p) => p.cols === c && p.rows === r);
    }
    const perTierSeen = {};
    const rows = [];
    for (const p of raw) {
      if (rows.length >= limitAll) break;
      if (tierLimit < Infinity && p.tier) {
        const seen = perTierSeen[p.tier] || 0;
        if (seen >= tierLimit) continue;
        perTierSeen[p.tier] = seen + 1;
      }
      rows.push(measureTurncoatPuzzle(compile(p)));
    }
    const summary = summarizeTurncoatMetrics(rows);
    results[file] = summary;
    if (!asJson) console.log(formatSummaryTable(file, summary));
  }
  if (asJson) console.log(JSON.stringify(results, null, 2));
}
