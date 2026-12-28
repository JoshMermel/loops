#!/usr/bin/env node
// Build `data/stuck_states.json` for all shipped `*-stuck` endgame books.
//
// Captures deduced face shading (and any gray circle/diamond labels) that cannot be represented
// by locked CSV edge givens alone, so opening or resetting a `*-stuck` puzzle via
// `marksFromArmoryState()` lands directly at its true stall position without stray face-only
// opening hints (`corralExact`, `corralBound`, `shadePocket`, `clueShade`, etc.).
//
// Usage: node tools/build_stuck_states.mjs
import fs from 'node:fs';
import path from 'node:path';
import { compile, parseCsv, isSolved, puzzleHash } from '../js/logic.js';
import { emptyMarks } from '../js/session.js';
import { reconcileAutoX, reconcileAutoShade, reconcileAutoGray } from '../js/marks.js';
import { computeHint } from '../js/hintstep.js';
import { repoRoot, writeFileAtomic, assertKnownFlags } from './_cli.mjs';

assertKnownFlags([]);

const root = repoRoot(import.meta.url);
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'manifest.json'), 'utf8'));
const outPath = path.join(root, 'data', 'stuck_states.json');

const encodeMarks = (raw, m) => {
  const e = Array.from(m.edges).join('');
  const f = Array.from(m.faces).join('');
  const entry = { h: puzzleHash(raw), e };
  if (f.includes('1') || f.includes('2')) entry.f = f;
  if (m.grays && m.grays.some((v) => v !== 0)) entry.g = Array.from(m.grays).join('');
  if (m.shGrays && m.shGrays.some((v) => v !== 0)) entry.sg = Array.from(m.shGrays).join('');
  return entry;
};

const byBook = {};
let totalEntries = 0;

for (const b of manifest.books) {
  if (!b.id.endsWith('-stuck')) continue;
  const rows = parseCsv(fs.readFileSync(path.join(root, b.file), 'utf8'));
  const entries = {};

  for (let i = 0; i < rows.length; i++) {
    const P = compile(rows[i]);
    const m = emptyMarks(P);
    if (P.hasGivens) {
      for (const gv of P.givens) { m.edges[gv.edge] = gv.v ? 1 : 2; m.autoE[gv.edge] = 0; }
    }
    if (P.hasMidloop) {
      for (const ml of P.midloop) if (ml.dir !== 'C') { m.edges[ml.edge] = 1; m.autoE[ml.edge] = 0; }
    }
    reconcileAutoGray(P, m);
    const pre0 = reconcileAutoX(P, m, true, { useShade: true });
    reconcileAutoShade(P, m, true, pre0);

    let advanced = 0;
    for (let guard = 0; guard < 40; guard++) {
      if (isSolved(P, m.edges)) break;
      const h = computeHint(P, m, { autoX: true, autoShade: true });
      if (!h || h.kind !== 'step' || h.tier === 'Expert' || !h.hints || !h.hints.length) break;
      const t = h.hints[0].targets || {};
      // Only pre-load pure face-shading / gray-label deductions; never add new loop edges over locked givens.
      if ((t.segOn && t.segOn.length) || (t.segOff && t.segOff.length)) break;
      let changed = false;
      for (const f of t.faceIn || []) {
        if (m.faces[f] !== 1) { m.faces[f] = 1; m.autoF[f] = 0; changed = true; }
      }
      for (const f of t.faceOut || []) {
        if (m.faces[f] !== 2) { m.faces[f] = 2; m.autoF[f] = 0; changed = true; }
      }
      for (const c of t.grayWhite || []) {
        if (P.grayAt && P.grayAt[c] >= 0 && m.grays[P.grayAt[c]] !== 1) {
          m.grays[P.grayAt[c]] = 1; m.autoG[P.grayAt[c]] = 0; changed = true;
        }
        if (P.shGrayAt && P.shGrayAt[c] >= 0 && m.shGrays[P.shGrayAt[c]] !== 1) {
          m.shGrays[P.shGrayAt[c]] = 1; m.autoSG[P.shGrayAt[c]] = 0; changed = true;
        }
      }
      for (const c of t.grayBlack || []) {
        if (P.grayAt && P.grayAt[c] >= 0 && m.grays[P.grayAt[c]] !== 2) {
          m.grays[P.grayAt[c]] = 2; m.autoG[P.grayAt[c]] = 0; changed = true;
        }
        if (P.shGrayAt && P.shGrayAt[c] >= 0 && m.shGrays[P.shGrayAt[c]] !== 2) {
          m.shGrays[P.shGrayAt[c]] = 2; m.autoSG[P.shGrayAt[c]] = 0; changed = true;
        }
      }
      if (!changed) break;
      advanced++;
      reconcileAutoGray(P, m);
      const pre = reconcileAutoX(P, m, true, { useShade: true });
      reconcileAutoShade(P, m, true, pre);
    }

    if (advanced > 0) {
      entries[rows[i].name] = encodeMarks(rows[i], m);
      totalEntries++;
    }
  }

  if (Object.keys(entries).length) byBook[b.id] = entries;
}

writeFileAtomic(outPath, `${JSON.stringify({ byBook })}\n`);
console.log(`Wrote data/stuck_states.json (${totalEntries} puzzles across ${Object.keys(byBook).length} stuck books).`);
