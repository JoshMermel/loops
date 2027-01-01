#!/usr/bin/env node
// Scan shipped books and pools by replaying computeHint() from an empty board, pick one clean example
// per non-bookkeeping rule in js/rating.js, write the hidden `armory` book (`data/armory.csv`),
// register it in `data/manifest.json` with `"hidden": true`, and write `docs/examples/examples.json`.
//
// Usage: node tools/how_to_examples.mjs [--refresh] [--only rule1,rule2] [--states-only]
//   Default (sticky): replays existing data/armory.csv examples to refresh hint copy, and only scans
//   the full corpus for rules that are missing, broken, or listed via --only. Pass --refresh for a full rescan.
import fs from 'node:fs';
import path from 'node:path';
import { compile, parseCsv, toCsv, isSolved, symmetryKey, puzzleHash, bookContentVersion, initialState, WHITE, BLACK } from '../js/logic.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from '../js/variants/rules_index.js';
import { RULES, TIERS, rate, ruleApplies } from '../js/rating.js';
import { ruleDisplayName } from '../js/rule_names.js';
import { computeHint } from '../js/hintstep.js';
import { reconcileAutoGray } from '../js/marks.js';
import { repoRoot, writeFileAtomic, writeFileIfChanged, assertKnownFlags } from './_cli.mjs';

assertKnownFlags(['states-only', 'refresh', 'only']);

const root = repoRoot(import.meta.url);
const manifestPath = path.join(root, 'data', 'manifest.json');
const armoryPath = path.join(root, 'data', 'armory.csv');
const examplesPath = path.join(root, 'docs', 'examples', 'examples.json');
const statesPath = path.join(root, 'data', 'armory_states.json');
const refreshAll = process.argv.includes('--refresh');
const onlyArg = process.argv.find((a, i) => process.argv[i - 1] === '--only')
  || (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const onlySet = onlyArg ? new Set(onlyArg.split(',').map((s) => s.trim()).filter(Boolean)) : null;

const GROUP_ORDER = [
  'Loop fundamentals',
  'Masyu',
  'Gray circles',
  'Slitherlink',
  'Block Slitherlink',
  'Mid-loop',
  'Castle Wall',
  'Corral',
  'Geradeweg',
  'Shingoki',
  'Balance Loop',
  'Simple Loop',
  'Hybrids',
  'Myopia',
  'Uchisoto (Inside / Outside)',
  'Entry-Exit & Double Back',
  'Detour',
  'Dotchi-Loop',
];

function ruleGroupOf(r) {
  if (!r) return 'Loop fundamentals';
  if (r.hybridOnly) return 'Hybrids';
  if (r.grayOnly || r.id === 'grayFromShape' || r.id === 'graySameDiag') return 'Gray circles';
  if (r.circleOnly) return 'Masyu';
  for (const v of VARIANTS_CANONICAL) {
    if (r[v.ruleFlag]) return v.docSection.title;
  }
  if (r.fullBoardOnly) return 'Simple Loop';
  return 'Loop fundamentals';
}

function buildArmoryStates(examples, armoryPuzzles = null) {
  const ruleMeta = new Map(RULES.map((r) => [r.id, r]));
  const byRule = {};
  const byPuzzle = {};
  const items = [];
  for (const ex of examples) {
    const r = ruleMeta.get(ex.rule);
    const group = ruleGroupOf(r);
    const raw = armoryPuzzles ? armoryPuzzles[ex.puzzle - 1] : null;
    const entry = {
      p: ex.puzzle,
      ...(raw ? { h: puzzleHash(raw) } : {}),
      e: ex.edges,
      name: ruleDisplayName(ex.rule),
      group,
      tier: ex.tier,
    };
    if (ex.shaded) entry.f = ex.shaded;
    if (ex.grays) entry.g = ex.grays;
    if (ex.shGrays) entry.sg = ex.shGrays;
    byRule[ex.rule] = entry;
    if (!byPuzzle[ex.puzzle]) byPuzzle[ex.puzzle] = ex.rule;
    items.push({ id: ex.rule, group, tier: ex.tier, weight: ex.weight ?? (r?.weight || 0) });
  }
  const groupRank = (g) => {
    const idx = GROUP_ORDER.indexOf(g);
    return idx >= 0 ? idx : GROUP_ORDER.length;
  };
  items.sort((a, b) => (
    groupRank(a.group) - groupRank(b.group)
    || TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier)
    || a.weight - b.weight
    || a.id.localeCompare(b.id)
  ));
  return { byRule, byPuzzle, list: items.map((x) => x.id) };
}

if (process.argv.includes('--states-only')) {
  const existing = JSON.parse(fs.readFileSync(examplesPath, 'utf8'));
  const armoryPuzzles = parseCsv(fs.readFileSync(path.join(root, 'data', 'armory.csv'), 'utf8'));
  const states = buildArmoryStates(existing, armoryPuzzles);
  writeFileAtomic(statesPath, JSON.stringify(states) + '\n');
  console.log(`Wrote data/armory_states.json (${Object.keys(states.byRule).length} rules, ${Object.keys(states.byPuzzle).length} puzzles).`);
  process.exit(0);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const targetRules = new Set(RULES.filter((r) => !r.free).map((r) => r.id));
if (onlySet) {
  const unknown = [...onlySet].filter((id) => !targetRules.has(id));
  if (unknown.length) {
    console.error(`Unknown --only rule id(s): ${unknown.join(', ')}`);
    process.exit(1);
  }
}
const best = new Map(); // ruleId -> { puzzleObj, cellsStr, edgesStr, hintsCount, text, score, rule, tier, weight, item }

const variantCount = (p) => {
  let n = (p.fullBoard ? 1 : 0)
    + (p.voids && p.voids.length ? 1 : 0)
    + (p.clues.some((c) => c.t === 'G') ? 1 : 0)
    + (p.givens && p.givens.length ? 1 : 0);
  for (const v of VARIANTS_CANONICAL) {
    if (p[v.field] && p[v.field].length) n++;
  }
  return n;
};

const prefer = (prev, cand) => {
  if (!prev) return true;
  // Strongly prefer plain Masyu boards for core rules (and single-variant boards over hybrids),
  // then smaller boards (6x6 / 8x8), and fewer earlier hints so diagrams stay uncluttered.
  const score = (e) => variantCount(e.puzzleObj) * 100000 + e.puzzleObj.rows * e.puzzleObj.cols * 10 + e.hintsCount;
  return score(cand) < score(prev);
};

const scanCandidate = (raw, requireRules = null, allowedRules = targetRules) => {
  const P = compile({ ...raw });
  if (requireRules && !requireRules.some((r) => ruleApplies(r, P, { hasGray: P.grays.length > 0 }))) return false;
  const numFaces = Math.max(0, (P.rows - 1) * (P.cols - 1));
  const marks = {
    edges: new Uint8Array(P.numEdges),
    grays: new Uint8Array(P.grays.length),
    autoG: new Uint8Array(P.grays.length),
    shGrays: new Uint8Array(P.shGrays ? P.shGrays.length : 0),
    autoSG: new Uint8Array(P.shGrays ? P.shGrays.length : 0),
    faces: new Uint8Array(numFaces),
    autoF: new Uint8Array(numFaces),
  };
  if (P.hasGivens) {
    for (const gv of P.givens) marks.edges[gv.edge] = gv.v ? 1 : 2;
  }
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C') marks.edges[ml.edge] = 1;
  }
  for (let step = 0; step < 300; step++) {
    if (isSolved(P, marks.edges)) break;
    const h = computeHint(P, marks);
    if (h.kind !== 'step') break;
    const item = h.hints[0];
    if (allowedRules.has(h.rule)) {
      const hasShaded = marks.faces.some((v) => v !== 0);
      const cand = {
        puzzleObj: raw,
        edgesStr: Array.from(marks.edges).join(''),
        graysStr: P.grays.length ? Array.from(marks.grays).join('') : '',
        shGraysStr: P.shGrays && P.shGrays.length ? Array.from(marks.shGrays).join('') : '',
        shadedStr: hasShaded ? Array.from(marks.faces).join('') : '',
        hintsCount: step,
        rule: h.rule,
        tier: h.tier,
        weight: h.weight,
        text: item.text,
        roles: item.roles,
        targets: item.targets,
        chain: item.chain,
        faces: item.faces || null,
        ...(item.checker ? { checker: true } : {}),
      };
      if (prefer(best.get(h.rule), cand)) best.set(h.rule, cand);
    }
    let changed = false;
    for (const x of item.targets.segOn) if (marks.edges[x] !== 1) { marks.edges[x] = 1; changed = true; }
    for (const x of item.targets.segOff) if (marks.edges[x] !== 2) { marks.edges[x] = 2; changed = true; }
    for (const f of item.targets.faceIn || []) if (marks.faces[f] !== 1) { marks.faces[f] = 1; marks.autoF[f] = 0; changed = true; }
    for (const f of item.targets.faceOut || []) if (marks.faces[f] !== 2) { marks.faces[f] = 2; marks.autoF[f] = 0; changed = true; }
    for (const cell of item.targets.grayWhite || []) {
      const k = P.grayAt[cell];
      if (k >= 0 && marks.grays[k] !== WHITE) { marks.grays[k] = WHITE; marks.autoG[k] = 0; changed = true; }
      const sk = P.shGrayAt ? P.shGrayAt[cell] : -1;
      if (sk >= 0 && marks.shGrays[sk] !== WHITE) { marks.shGrays[sk] = WHITE; marks.autoSG[sk] = 0; changed = true; }
    }
    for (const cell of item.targets.grayBlack || []) {
      const k = P.grayAt[cell];
      if (k >= 0 && marks.grays[k] !== BLACK) { marks.grays[k] = BLACK; marks.autoG[k] = 0; changed = true; }
      const sk = P.shGrayAt ? P.shGrayAt[cell] : -1;
      if (sk >= 0 && marks.shGrays[sk] !== BLACK) { marks.shGrays[sk] = BLACK; marks.autoSG[sk] = 0; changed = true; }
    }
    reconcileAutoGray(P, marks);
    if (!changed) break;
  }
  return true;
};

// Sticky seed: replay existing armory examples first so unchanged rules stay pinned to their
// existing puzzles and SVG files while refreshing hint text/highlights.
const existingArmoryOrder = [];
let prevMissing = new Set();
const hasExisting = !refreshAll && fs.existsSync(armoryPath) && fs.existsSync(examplesPath);
if (hasExisting) {
  const existingArmory = parseCsv(fs.readFileSync(armoryPath, 'utf8'));
  const existingExamples = JSON.parse(fs.readFileSync(examplesPath, 'utf8'));
  const existingRuleSet = new Set(existingExamples.map((e) => e.rule));
  prevMissing = new Set([...targetRules].filter((id) => !existingRuleSet.has(id)));
  const pinnedByPuzzle = new Map(); // 0-based index -> Set<ruleId>
  for (const ex of existingExamples) {
    if (!targetRules.has(ex.rule) || (onlySet && onlySet.has(ex.rule))) continue;
    const idx = ex.puzzle - 1;
    if (idx < 0 || idx >= existingArmory.length) continue;
    let set = pinnedByPuzzle.get(idx);
    if (!set) { set = new Set(); pinnedByPuzzle.set(idx, set); }
    set.add(ex.rule);
  }
  for (let idx = 0; idx < existingArmory.length; idx++) {
    existingArmoryOrder.push(symmetryKey(existingArmory[idx]));
    const pinned = pinnedByPuzzle.get(idx);
    if (pinned && pinned.size) scanCandidate(existingArmory[idx], null, pinned);
  }
}

const neededRules = new Set([...targetRules].filter((id) => !best.has(id)));
const newOrBroken = [...neededRules].filter((id) => refreshAll || !hasExisting || !prevMissing.has(id) || (onlySet && onlySet.has(id)));

if (refreshAll || !hasExisting || newOrBroken.length > 0) {
  const activeSearchSet = refreshAll || !hasExisting ? targetRules : neededRules;
  const activeSearchRuleObjs = refreshAll || !hasExisting ? null : RULES.filter((r) => neededRules.has(r.id));

  // Collect candidate puzzles: smallest boards first so examples are easy to read!
  const candidates = [];
  const seen = new Set();
  const addFile = (f, optional = false) => {
    if (!fs.existsSync(f)) return;
    let parsed;
    try {
      parsed = parseCsv(fs.readFileSync(f, 'utf8'));
    } catch (err) {
      if (optional) return; // skip retired/local pool files with unknown clue tokens
      throw err;
    }
    for (const p of parsed) {
      if (p.rows * p.cols > 196) continue; // keep how-to-solve diagrams readable
      const sk = symmetryKey(p);
      if (seen.has(sk)) continue;
      seen.add(sk);
      candidates.push(p);
    }
  };

  for (const b of manifest.books) {
    if (b.hidden) continue;
    addFile(path.join(root, b.file));
  }
  const libDir = path.join(root, 'tools', 'library');
  if (fs.existsSync(libDir)) {
    for (const f of fs.readdirSync(libDir).filter((x) => x.endsWith('.csv')).sort()) {
      addFile(path.join(libDir, f), true);
    }
  }

  candidates.sort((a, b) => (a.rows * a.cols) - (b.rows * b.cols) || (a.score ?? 0) - (b.score ?? 0));

  // Prioritize up to 12 smallest puzzles per rule ID (matching p.rules), plus dedicated quotas per
  // puzzle family (Slitherlink, Hamilton cycle, Swiss cheese, Gray circles) so newer/smaller families
  // are never crowded out by 2,000+ 8x8 classic Masyu boards, plus general smallest boards up to 1200.
  const prioritized = [];
  const pickedKey = new Set();
  const addCand = (p) => {
    const sk = symmetryKey(p);
    if (pickedKey.has(sk)) return false;
    pickedKey.add(sk);
    prioritized.push(p);
    return true;
  };
  const perRule = new Map();
  for (const p of candidates) {
    const n = perRule.get(p.rules) || 0;
    if (activeSearchSet.has(p.rules) && n < 12) {
      perRule.set(p.rules, n + 1);
      addCand(p);
    }
  }
  const isHybridCand = (p) => {
    let n = (p.clues && p.clues.length ? 1 : 0) + (p.fullBoard ? 1 : 0);
    for (const v of VARIANTS_CANONICAL) {
      if (p[v.field] && p[v.field].length) n++;
    }
    return n >= 2;
  };
  const familyQuota = {
    masyuHard: 120,
    slither: 200, slitherHard: 80, slitherExpert: 80, midloop: 150, castle: 180, castleHard: 120, castleExpert: 60, corral: 180, corralHard: 120,
    geradeweg: 150, shingoki: 150, shingokiGray: 60, balance: 150,
    inout: 60, myopia: 150, myopiaHard: 120, blockslither: 120, dotchi: 60, waterwalk: 80, vslither: 80, mukkonn: 80, maxiloop: 80, switchback: 80, innieoutie: 80, turncoat: 80, corridorelbow: 80,
    full: 120, voids: 80, gray: 120,
    hybridSlitherMasyu: 60, hybridSlitherFull: 60, hybridFullMasyu: 60, hybridMidloop: 60,
    hybridCastle: 60, hybridCorral: 60, hybridCorralSlither: 100, hybridMyopia: 60,
    hybridVertex: 90,
  };
  for (const p of candidates) {
    if (isHybridCand(p)) {
      const hasS = p.slither && p.slither.length > 0;
      const hasM = p.midloop && p.midloop.length > 0;
      const hasCW = p.castle && p.castle.length > 0;
      const hasKR = p.corral && p.corral.length > 0;
      const hasMY = p.myopia && p.myopia.length > 0;
      const hasC = p.clues && p.clues.length > 0;
      if (hasKR && hasS && familyQuota.hybridCorralSlither > 0 && addCand(p)) { familyQuota.hybridCorralSlither--; continue; }
      if (hasMY && familyQuota.hybridMyopia > 0 && addCand(p)) { familyQuota.hybridMyopia--; continue; }
      if (hasKR && familyQuota.hybridCorral > 0 && addCand(p)) { familyQuota.hybridCorral--; continue; }
      if (hasCW && familyQuota.hybridCastle > 0 && addCand(p)) { familyQuota.hybridCastle--; continue; }
      if (hasM && familyQuota.hybridMidloop > 0 && addCand(p)) { familyQuota.hybridMidloop--; continue; }
      if (hasS && hasC && familyQuota.hybridSlitherMasyu > 0 && addCand(p)) { familyQuota.hybridSlitherMasyu--; continue; }
      if (hasS && p.fullBoard && familyQuota.hybridSlitherFull > 0 && addCand(p)) { familyQuota.hybridSlitherFull--; continue; }
      if (hasC && p.fullBoard && familyQuota.hybridFullMasyu > 0 && addCand(p)) { familyQuota.hybridFullMasyu--; continue; }
      if ((p.geradeweg?.length || p.shingoki?.length || p.balance?.length) && familyQuota.hybridVertex > 0 && addCand(p)) { familyQuota.hybridVertex--; continue; }
    }
    if (p.shingoki && p.shingoki.some((c) => c.t === 'G') && familyQuota.shingokiGray > 0 && addCand(p)) familyQuota.shingokiGray--;
    else if (p.castle && p.castle.length && p.tier === 'Expert' && familyQuota.castleExpert > 0 && addCand(p)) familyQuota.castleExpert--;
    else if (p.castle && p.castle.length && p.tier === 'Hard' && familyQuota.castleHard > 0 && addCand(p)) familyQuota.castleHard--;
    else if (p.corral && p.corral.length && p.tier === 'Hard' && familyQuota.corralHard > 0 && addCand(p)) familyQuota.corralHard--;
    else if (p.myopia && p.myopia.length && p.tier === 'Hard' && familyQuota.myopiaHard > 0 && addCand(p)) familyQuota.myopiaHard--;
    else if (p.geradeweg && p.geradeweg.length && familyQuota.geradeweg > 0 && addCand(p)) familyQuota.geradeweg--;
    else if (p.shingoki && p.shingoki.length && familyQuota.shingoki > 0 && addCand(p)) familyQuota.shingoki--;
    else if (p.balance && p.balance.length && familyQuota.balance > 0 && addCand(p)) familyQuota.balance--;
    else if (p.slither && p.slither.length && p.tier === 'Expert' && familyQuota.slitherExpert > 0 && addCand(p)) familyQuota.slitherExpert--;
    else if (p.slither && p.slither.length && p.tier === 'Hard' && familyQuota.slitherHard > 0 && addCand(p)) familyQuota.slitherHard--;
    else if (p.slither && p.slither.length && familyQuota.slither > 0 && addCand(p)) familyQuota.slither--;
    else if (p.midloop && p.midloop.length && familyQuota.midloop > 0 && addCand(p)) familyQuota.midloop--;
    else if (p.castle && p.castle.length && familyQuota.castle > 0 && addCand(p)) familyQuota.castle--;
    else if (p.corral && p.corral.length && familyQuota.corral > 0 && addCand(p)) familyQuota.corral--;
    else if (p.myopia && p.myopia.length && familyQuota.myopia > 0 && addCand(p)) familyQuota.myopia--;
    else if (p.blocks && p.blocks.length && familyQuota.blockslither > 0 && addCand(p)) familyQuota.blockslither--;
    else if (p.dotchi && p.dotchi.length && familyQuota.dotchi > 0 && addCand(p)) familyQuota.dotchi--;
    else if (p.waterwalk && p.waterwalk.length && familyQuota.waterwalk > 0 && addCand(p)) familyQuota.waterwalk--;
    else if (p.vslither && p.vslither.length && familyQuota.vslither > 0 && addCand(p)) familyQuota.vslither--;
    else if (p.mukkonn && p.mukkonn.length && familyQuota.mukkonn > 0 && addCand(p)) familyQuota.mukkonn--;
    else if (p.maxiloop && p.maxiloop.length && familyQuota.maxiloop > 0 && addCand(p)) familyQuota.maxiloop--;
    else if (p.switchback && p.switchback.length && familyQuota.switchback > 0 && addCand(p)) familyQuota.switchback--;
    else if (p.innieoutie && p.innieoutie.length && familyQuota.innieoutie > 0 && addCand(p)) familyQuota.innieoutie--;
    else if (p.turncoat && p.turncoat.length && familyQuota.turncoat > 0 && addCand(p)) familyQuota.turncoat--;
    else if (p.corridorelbow && p.corridorelbow.length && familyQuota.corridorelbow > 0 && addCand(p)) familyQuota.corridorelbow--;
    else if (p.inout && p.inout.length && familyQuota.inout > 0 && addCand(p)) familyQuota.inout--;
    else if (p.fullBoard && familyQuota.full > 0 && addCand(p)) familyQuota.full--;
    else if (p.voids && p.voids.length && familyQuota.voids > 0 && addCand(p)) familyQuota.voids--;
    else if (p.clues.some((c) => c.t === 'G') && familyQuota.gray > 0 && addCand(p)) familyQuota.gray--;
    else if (variantCount(p) === 0 && p.tier === 'Hard' && familyQuota.masyuHard > 0 && addCand(p)) familyQuota.masyuHard--;
  }
  for (const p of candidates) {
    if (prioritized.length >= 2000) break;
    addCand(p);
  }

  // Sort prioritized: plain Masyu boards first, then single-variant boards, then hybrids, smallest-first within each band
  // so core Masyu rules never get crowded out by smaller Slitherlink/Hamilton/Gray examples.
  prioritized.sort((a, b) => (
    variantCount(a) - variantCount(b)
    || (a.rows * a.cols) - (b.rows * b.cols)
    || (a.score ?? 0) - (b.score ?? 0)
  ));

  for (const raw of prioritized) {
    if (best.size === targetRules.size) break;
    scanCandidate(raw, activeSearchRuleObjs, activeSearchSet);
  }

  // Targeted fallback for any remaining non-noDoc rules not yet hit in the initial quota scan
  const TIER_ORD = { Beginner: 0, Medium: 1, Hard: 2, Expert: 3 };
  let missingDocRules = RULES.filter((r) => !r.free && !r.noDoc && activeSearchSet.has(r.id) && !best.has(r.id));
  if (missingDocRules.length) {
    let scanned = 0;
    const minOrd = Math.min(...missingDocRules.map((r) => TIER_ORD[r.tier] ?? 0));
    // Pass 1: O(1) initial-state pre-filter for static clue patterns (finds e.g. slitherCornerDiag3 immediately)
    for (const raw of candidates) {
      if (!missingDocRules.length || scanned >= 400) break;
      if ((TIER_ORD[raw.tier] ?? 0) < minOrd) continue;
      const sk = symmetryKey(raw);
      if (pickedKey.has(sk)) continue;
      const P = compile({ ...raw });
      const st0 = initialState(P);
      if (!missingDocRules.some((r) => ruleApplies(r, P, st0) && r.find(P, st0, { fast: true }).length > 0)) continue;
      pickedKey.add(sk);
      if (scanCandidate(raw, missingDocRules, activeSearchSet)) {
        scanned++;
        missingDocRules = missingDocRules.filter((r) => !best.has(r.id));
      }
    }
    // Pass 2: general fallback scan if any mid-solve-only rule is still missing
    for (const raw of candidates) {
      if (!missingDocRules.length || scanned >= 800) break;
      if ((TIER_ORD[raw.tier] ?? 0) < minOrd) continue;
      const sk = symmetryKey(raw);
      if (pickedKey.has(sk)) continue;
      pickedKey.add(sk);
      if (scanCandidate(raw, missingDocRules, activeSearchSet)) {
        scanned++;
        missingDocRules = missingDocRules.filter((r) => !best.has(r.id));
      }
    }
  }
}

// Assemble data/armory.csv (deduplicating puzzles shared by multiple rules, preserving existing armory order)
const armoryPuzzles = [];
const puzzleNumByKey = new Map();
const examples = [];
const rawByKey = new Map();
for (const r of RULES) {
  if (r.free) continue;
  const ex = best.get(r.id);
  if (!ex) continue;
  const sk = symmetryKey(ex.puzzleObj);
  if (!rawByKey.has(sk)) rawByKey.set(sk, ex.puzzleObj);
}
const addArmoryPuzzle = (sk, raw) => {
  if (puzzleNumByKey.has(sk)) return puzzleNumByKey.get(sk);
  const rated = rate(compile({ ...raw }));
  const copy = {
    ...raw,
    name: `ARMORY-${String(armoryPuzzles.length + 1).padStart(2, '0')}`,
    rules: rated.rules,
    tier: rated.tier,
    score: rated.score,
  };
  armoryPuzzles.push(copy);
  const num = armoryPuzzles.length;
  puzzleNumByKey.set(sk, num);
  return num;
};
for (const sk of existingArmoryOrder) {
  if (rawByKey.has(sk)) addArmoryPuzzle(sk, rawByKey.get(sk));
}
for (const r of RULES) {
  if (r.free) continue;
  const ex = best.get(r.id);
  if (!ex) continue;
  const sk = symmetryKey(ex.puzzleObj);
  const num = addArmoryPuzzle(sk, ex.puzzleObj);
  examples.push({
    rule: ex.rule,
    tier: ex.tier,
    weight: ex.weight,
    puzzle: num,
    name: armoryPuzzles[num - 1].name,
    rows: ex.puzzleObj.rows,
    cols: ex.puzzleObj.cols,
    hints: ex.hintsCount,
    edges: ex.edgesStr,
    ...(ex.graysStr ? { grays: ex.graysStr } : {}),
    ...(ex.shGraysStr ? { shGrays: ex.shGraysStr } : {}),
    ...(ex.shadedStr ? { shaded: ex.shadedStr } : {}),
    text: ex.text,
    roles: ex.roles,
    targets: ex.targets,
    chain: ex.chain,
    faces: ex.faces || null,
    ...(ex.checker ? { checker: true } : {}),
  });
}

writeFileIfChanged(armoryPath, toCsv(armoryPuzzles));
fs.mkdirSync(path.join(root, 'docs', 'examples'), { recursive: true });
writeFileIfChanged(examplesPath, JSON.stringify(examples, null, 2) + '\n');
writeFileIfChanged(statesPath, JSON.stringify(buildArmoryStates(examples, armoryPuzzles)) + '\n');

// Register hidden armory book in manifest.json
const at = manifest.books.findIndex((b) => b.id === 'armory');
const entry = {
  id: 'armory',
  name: 'Armory (How-to-solve examples)',
  label: 'Armory',
  group: 'Hidden',
  file: 'data/armory.csv',
  count: armoryPuzzles.length,
  hidden: true,
  v: bookContentVersion(armoryPuzzles),
};
if (at >= 0) manifest.books[at] = entry;
else manifest.books.push(entry);
writeFileIfChanged(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

const missing = [...targetRules].filter((id) => !best.has(id));
const modeTag = refreshAll || !hasExisting ? 'full scan' : (newOrBroken.length ? `sticky + ${newOrBroken.length} searched` : 'sticky replay');
console.log(`Found examples for ${examples.length}/${targetRules.size} rules (${armoryPuzzles.length} unique armory puzzles; ${modeTag}).`);
if (missing.length) console.log('Rules without an example in current corpus:', missing.join(', '));
