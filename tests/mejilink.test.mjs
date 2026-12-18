import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, encodeSolution, decodeSolution,
  toCsvRow, parseCsv, symmetryKey, puzzleHash, E_ON, E_OFF,
} from '../js/logic.js';
import { rate } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { computeHint } from '../js/hintstep.js';
import { mejiStates, canonicalizeMeji } from '../js/variants/mejilink.js';
import { autoXForced, applyAutoShade, facesFromSolvedLoop } from '../js/marks.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { makeRng, generatePuzzle } from '../js/generator.js';
import { referenceCount } from './reference_solver.mjs';

/** Build a random connected polyomino tile partition of an `fr x fc` dual grid. */
function randomTilePartition(fr, fc, rng, targetTiles) {
  const F = fr * fc;
  const tile = new Int16Array(F).fill(-1);
  const dirs = [[-1, 0], [0, 1], [1, 0], [0, -1]];
  const seeds = [];
  const order = Array.from({ length: F }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    [order[i], order[j]] = [order[j], order[i]];
  }
  const k = Math.max(2, Math.min(F, targetTiles));
  for (let i = 0; i < k; i++) {
    tile[order[i]] = i;
    seeds.push([order[i]]);
  }
  let assigned = k;
  while (assigned < F) {
    let progressed = false;
    for (let t = 0; t < k && assigned < F; t++) {
      const cells = seeds[t];
      const nbrs = [];
      for (const f of cells) {
        const r = (f / fc) | 0, c = f % fc;
        for (const [dr, dc] of dirs) {
          const nr = r + dr, nc = c + dc;
          if (nr < 0 || nc < 0 || nr >= fr || nc >= fc) continue;
          const g = nr * fc + nc;
          if (tile[g] < 0) nbrs.push(g);
        }
      }
      if (nbrs.length) {
        const pick = nbrs[(rng() * nbrs.length) | 0];
        tile[pick] = t;
        cells.push(pick);
        assigned++;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return canonicalizeMeji(Array.from(tile), fr, fc);
}

/** Build a solution-first valid Mejilink tile partition on a tiny `rows x cols` board (or null). */
function solutionFirstTilePartition(rows, cols, rng) {
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const dirs = [[-1, 0], [0, 1], [1, 0], [0, -1]];
  const inS = new Uint8Array(F).fill(1);
  const compOk = (targetVal) => {
    const seen = new Uint8Array(F);
    const q = [];
    for (let f0 = 0; f0 < F; f0++) {
      if (inS[f0] !== targetVal || seen[f0]) continue;
      let area = 0, eBoard = 0;
      seen[f0] = 1; q.length = 0; q.push(f0);
      for (let qi = 0; qi < q.length; qi++) {
        const f = q[qi]; area++;
        const r = (f / fc) | 0, c = f % fc;
        for (const [dr, dc] of dirs) {
          const nr = r + dr, nc = c + dc;
          if (nr < 0 || nc < 0 || nr >= fr || nc >= fc) { if (targetVal === 0) eBoard++; continue; }
          const g = nr * fc + nc;
          if (inS[g] === targetVal && !seen[g]) { seen[g] = 1; q.push(g); }
        }
      }
      if (area < eBoard || ((area - eBoard) & 1) !== 0) return false;
    }
    return true;
  };
  const isSimpleLoop = () => {
    const seen = new Uint8Array(F);
    let inComps = 0, inCnt = 0;
    const q = [];
    for (let f0 = 0; f0 < F; f0++) {
      if (!inS[f0] || seen[f0]) continue;
      inComps++; seen[f0] = 1; q.length = 0; q.push(f0);
      for (let qi = 0; qi < q.length; qi++) {
        const f = q[qi]; inCnt++;
        const r = (f / fc) | 0, c = f % fc;
        for (const [dr, dc] of dirs) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nc >= 0 && nr < fr && nc < fc && inS[nr * fc + nc] && !seen[nr * fc + nc]) {
            seen[nr * fc + nc] = 1; q.push(nr * fc + nc);
          }
        }
      }
    }
    if (inComps !== 1 || inCnt < 2) return false;
    seen.fill(0);
    for (let f0 = 0; f0 < F; f0++) {
      if (inS[f0] || seen[f0]) continue;
      let touchesBorder = false;
      seen[f0] = 1; q.length = 0; q.push(f0);
      for (let qi = 0; qi < q.length; qi++) {
        const f = q[qi], r = (f / fc) | 0, c = f % fc;
        if (r === 0 || c === 0 || r === fr - 1 || c === fc - 1) touchesBorder = true;
        for (const [dr, dc] of dirs) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nc >= 0 && nr < fr && nc < fc && !inS[nr * fc + nc] && !seen[nr * fc + nc]) {
            seen[nr * fc + nc] = 1; q.push(nr * fc + nc);
          }
        }
      }
      if (!touchesBorder) return false;
    }
    for (let r = 0; r < fr - 1; r++) {
      for (let c = 0; c < fc - 1; c++) {
        const a = inS[r * fc + c], b = inS[r * fc + c + 1];
        const d = inS[(r + 1) * fc + c], e = inS[(r + 1) * fc + c + 1];
        if (a === e && b === d && a !== b) return false;
      }
    }
    return true;
  };
  if (F & 1) {
    const border = [];
    for (let c = 1; c < fc - 1; c++) { border.push(c); border.push((fr - 1) * fc + c); }
    for (let r = 1; r < fr - 1; r++) { border.push(r * fc); border.push(r * fc + fc - 1); }
    inS[border[(rng() * border.length) | 0]] = 0;
  }
  for (let s = 0; s < F * 4; s++) {
    const kind = (rng() * 3) | 0;
    const cells = [];
    if (kind === 0) cells.push((rng() * F) | 0);
    else if (kind === 1 && fc >= 2) { const r = (rng() * fr) | 0, c = (rng() * (fc - 1)) | 0; cells.push(r * fc + c, r * fc + c + 1); }
    else if (fr >= 2) { const r = (rng() * (fr - 1)) | 0, c = (rng() * fc) | 0; cells.push(r * fc + c, (r + 1) * fc + c); }
    if (!cells.length) continue;
    const prev = cells.map((f) => inS[f]);
    if (!prev.every((v) => v === prev[0])) continue;
    for (const f of cells) inS[f] = prev[0] ? 0 : 1;
    if (!isSimpleLoop() || !compOk(1) || !compOk(0)) {
      for (let i = 0; i < cells.length; i++) inS[cells[i]] = prev[i];
    }
  }
  if (!isSimpleLoop() || !compOk(1) || !compOk(0)) return null;

  const isLoopSide = (f, d) => {
    const r = (f / fc) | 0, c = f % fc;
    const nr = r + dirs[d][0], nc = c + dirs[d][1];
    const other = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? inS[nr * fc + nc] : 0;
    return other !== inS[f];
  };
  const meji = new Int16Array(F).fill(-1);
  let nextId = 0;
  const vis = new Uint8Array(F);
  for (let f0 = 0; f0 < F; f0++) {
    if (vis[f0]) continue;
    const comp = [f0]; vis[f0] = 1;
    for (let qi = 0; qi < comp.length; qi++) {
      const f = comp[qi], r = (f / fc) | 0, c = f % fc;
      for (const [dr, dc] of dirs) {
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nc >= 0 && nr < fr && nc < fc && !vis[nr * fc + nc] && inS[nr * fc + nc] === inS[f0]) {
          vis[nr * fc + nc] = 1; comp.push(nr * fc + nc);
        }
      }
    }
    // Simple backtracking carver for this component
    const rem = new Uint8Array(F);
    for (const f of comp) rem[f] = 1;
    const tiles = [];
    const subOk = () => {
      const s2 = new Uint8Array(F);
      const q = [];
      for (const f of comp) {
        if (!rem[f] || s2[f]) continue;
        let area = 0, off = 0;
        s2[f] = 1; q.length = 0; q.push(f);
        for (let qi = 0; qi < q.length; qi++) {
          const u = q[qi]; area++;
          const r = (u / fc) | 0, c = u % fc;
          for (let d = 0; d < 4; d++) {
            const nr = r + dirs[d][0], nc = c + dirs[d][1];
            const g = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
            if (g >= 0 && rem[g]) { if (!s2[g]) { s2[g] = 1; q.push(g); } }
            else if (!isLoopSide(u, d)) off++;
          }
        }
        if (area < off || ((area - off) & 1) !== 0) return false;
      }
      return true;
    };
    const bt = () => {
      const seed = comp.find((f) => rem[f]);
      if (seed === undefined) return true;
      const cands = [];
      const seenT = new Set();
      const cur = [seed];
      const inCur = new Uint8Array(F);
      inCur[seed] = 1;
      const grow = (perim, loopCnt) => {
        if (perim - loopCnt === cur.length) {
          const key = cur.slice().sort((a, b) => a - b).join(',');
          if (!seenT.has(key)) { seenT.add(key); cands.push(cur.slice()); }
        }
        if (cur.length >= 6 || cands.length >= 20) return;
        const front = [];
        const fSeen = new Uint8Array(F);
        for (const u of cur) {
          const r = (u / fc) | 0, c = u % fc;
          for (const [dr, dc] of dirs) {
            const nr = r + dr, nc = c + dc;
            if (nr >= 0 && nc >= 0 && nr < fr && nc < fc) {
              const g = nr * fc + nc;
              if (rem[g] && !inCur[g] && !fSeen[g]) { fSeen[g] = 1; front.push(g); }
            }
          }
        }
        for (const g of front) {
          const r = (g / fc) | 0, c = g % fc;
          let sh = 0, gl = 0;
          for (let d = 0; d < 4; d++) {
            if (isLoopSide(g, d)) gl++;
            const nr = r + dirs[d][0], nc = c + dirs[d][1];
            if (nr >= 0 && nc >= 0 && nr < fr && nc < fc && inCur[nr * fc + nc]) sh++;
          }
          inCur[g] = 1; cur.push(g);
          grow(perim + 4 - 2 * sh, loopCnt + gl);
          cur.pop(); inCur[g] = 0;
        }
      };
      let sl = 0;
      for (let d = 0; d < 4; d++) if (isLoopSide(seed, d)) sl++;
      grow(4, sl);
      for (const tile of cands) {
        for (const f of tile) rem[f] = 0;
        if (subOk()) {
          tiles.push(tile);
          if (bt()) return true;
          tiles.pop();
        }
        for (const f of tile) rem[f] = 1;
      }
      return false;
    };
    if (!bt()) return null;
    for (const tile of tiles) { for (const f of tile) meji[f] = nextId; nextId++; }
  }
  return canonicalizeMeji(Array.from(meji), fr, fc);
}

test('Mejilink exact solver matches brute-force referenceCount on 120 random & solution-first 4x4 and 5x5 boards', () => {
  const rng = makeRng(20260412);
  let solvedCount = 0;
  let uniqueCount = 0;
  for (let trial = 0; trial < 120; trial++) {
    const rows = trial < 60 ? 4 : 5;
    const cols = trial < 60 ? 4 : (trial < 90 ? 4 : 5);
    const fr = rows - 1, fc = cols - 1;
    let meji = null;
    if (trial % 2 === 0) {
      meji = solutionFirstTilePartition(rows, cols, rng);
    }
    if (!meji) {
      const targetTiles = 3 + ((rng() * Math.max(2, Math.floor(fr * fc * 0.7))) | 0);
      meji = randomTilePartition(fr, fc, rng, targetTiles);
    }
    const raw = { name: `mj_${trial}`, rows, cols, clues: [], meji };
    const ref = referenceCount(raw);
    const P = compile({ ...raw });
    const res = solve(P, { limit: 100 });
    assert.equal(res.exceeded, false, `trial ${trial} must not exceed node limit`);
    assert.equal(res.count, ref, `trial ${trial} (${rows}x${cols}) exact solve=${res.count} vs brute-force=${ref}`);
    for (const sol of res.solutions) {
      assert.equal(isSolved(P, sol.e), true, `trial ${trial} solution must pass isSolved`);
    }
    if (ref > 0) solvedCount++;
    if (ref === 1) uniqueCount++;
  }
  assert.ok(solvedCount >= 40, `expected >= 40 solvable Mejilink boards, got ${solvedCount}`);
  assert.ok(uniqueCount >= 30, `expected >= 30 unique Mejilink boards, got ${uniqueCount}`);
});

test('Mejilink CSV round-trip, dihedral symmetryKey/puzzleHash invariance, 90° CW rotation, and print SVG', () => {
  // 4x4 vertex grid (3x3 dual squares) with 5 tiles:
  //   0 0 1
  //   2 2 1
  //   3 4 4
  const raw = {
    name: 'mj_rt',
    rows: 4,
    cols: 4,
    clues: [],
    meji: [0, 0, 1, 2, 2, 1, 3, 4, 4],
  };
  const P = compile({ ...raw });
  const row = toCsvRow({ ...raw, solution: '', rules: '', tier: '', score: 0 });
  const parsed = parseCsv(`name,rows,cols,clues,solution,rules,tier,score\n${row}`)[0];
  assert.deepEqual(parsed.meji, raw.meji);
  assert.equal(symmetryKey(parsed), symmetryKey(raw));
  assert.equal(puzzleHash(compile({ ...parsed })), puzzleHash(P));

  // 4 consecutive 90° CW rotations return to the exact original tile layout & hash, keeping symmetryKey invariant
  let cur = { ...raw };
  for (let k = 0; k < 4; k++) {
    cur = rotatePuzzleCW(cur);
    assert.equal(symmetryKey(cur), symmetryKey(raw), `rotation ${k + 1} preserves symmetryKey`);
  }
  assert.deepEqual(cur.meji, raw.meji);
  assert.equal(puzzleHash(compile({ ...cur })), puzzleHash(P), '4 rotations return to original puzzleHash');
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(puzzleHash(rot1), puzzleHash(P), 'rotatePuzzleCW carries hashKey for save continuity');
  assert.notEqual(puzzleHash(compile({ ...rot1, hashKey: undefined })), puzzleHash(P), 'asymmetric 90° rotation has a distinct geometric puzzleHash');

  // Print SVG renders cleanly
  const svg = boardSvg(P);
  assert.ok(svg.includes('meji-print-border'), 'print SVG should render Mejilink dotted borders');
});

test('Mejilink live error states (zero false positives), Auto-X, Auto-Shade, and human rules/explanations', () => {
  // Simple 3x3 vertex grid (2x2 dual squares): two 1x2 domino tiles -> unique outer-border loop!
  //   0 0
  //   1 1
  const raw = { name: 'mj_2x2', rows: 3, cols: 3, clues: [], meji: [0, 0, 1, 1] };
  const P = compile({ ...raw });
  const res = solve(P, { limit: 10 });
  assert.equal(res.count, 1, 'two 1x2 dominoes on 2x2 squares must have unique outer-border loop');
  const sol = res.solutions[0];
  const solStr = encodeSolution(P, sol);
  assert.equal(isSolved(P, decodeSolution(P, solStr).e), true);

  // Human rater solves cleanly and explains every step
  const rated = rate(P);
  assert.equal(rated.solved, true);
  assert.ok(rated.steps.length >= 1);
  for (const step of rated.steps) {
    const exp = explainStep(P, step);
    assert.ok(exp.text && exp.text.length > 10, `expected non-empty explanation for ${step.rule}`);
  }

  // Live UI error states: empty & partial valid marks have zero 'bad'; contradicting mark flags 'bad'
  const empty = { edges: new Uint8Array(P.numEdges), faces: new Uint8Array(4), autoE: new Uint8Array(P.numEdges), autoF: new Uint8Array(4) };
  assert.deepEqual(mejiStates(P, empty), ['ok', 'ok']);

  const solvedMarks = {
    edges: Uint8Array.from(sol.e, (v) => (v === E_ON ? 1 : v === E_OFF ? 2 : 0)),
    faces: new Uint8Array(4),
    autoE: new Uint8Array(P.numEdges),
    autoF: new Uint8Array(4),
  };
  assert.deepEqual(mejiStates(P, solvedMarks), ['done', 'done']);

  // Mark the shared middle border edge ON (impossible: would leave > 4 ON or break outer loop)
  const badMarks = { edges: new Uint8Array(P.numEdges), faces: new Uint8Array(4) };
  // Shared horizontal middle border: row 1, col 0 & col 1 -> edges 2*(1*3+0)=6 and 2*(1*3+1)=8
  // Cross out 3 outer edges on tile 0 (needs only 2 unused!) -> immediate 'bad' on tile 0
  badMarks.edges[0] = 2; // (0,0)-(0,1)
  badMarks.edges[2] = 2; // (0,1)-(0,2)
  badMarks.edges[1] = 2; // (0,0)-(1,0)
  assert.equal(mejiStates(P, badMarks)[0], 'bad');

  // Auto-Shade & facesFromSolvedLoop treat each Mejilink tile as one unified face
  const sf = facesFromSolvedLoop(P, solvedMarks.edges);
  assert.equal(sf[0], sf[1], 'both squares of tile 0 must share Inside/Outside color');
  assert.equal(sf[2], sf[3], 'both squares of tile 1 must share Inside/Outside color');

  // Auto-X crosses out remaining blank edges when tile hits needOn, and computeHint works cleanly
  const mHint = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges), faces: new Uint8Array(4), autoF: new Uint8Array(4) };
  const h = computeHint(P, mHint);
  assert.equal(h.kind, 'step');
  applyAutoShade(P, solvedMarks, true);
  assert.equal(solvedMarks.faces[0], solvedMarks.faces[1]);
  const xMarks = autoXForced(P, solvedMarks);
  assert.equal(xMarks.length, P.numEdges);
  // Partial board: drawing tile 0's 4 outer borders satisfies tile 0 (needOn=4) and auto-X's its 2 shared middle borders!
  const partial = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges), faces: new Uint8Array(4), autoF: new Uint8Array(4) };
  for (const x of P.mejiTiles[0].edges) if (sol.e[x] === E_ON) partial.edges[x] = 1;
  const xPart = autoXForced(P, partial);
  for (const x of P.mejiTiles[0].edges) {
    if (sol.e[x] === E_OFF) assert.equal(xPart[x], 1, 'remaining border of satisfied Mejilink tile must be auto-X\'d');
  }
});

test('Mejilink with neutral (unclued) tiles matches brute-force referenceCount on 80 boards + CSV/symmetry round-trip', () => {
  const rng = makeRng(20260499);
  let solvedCount = 0;
  let uniqueCount = 0;
  for (let trial = 0; trial < 80; trial++) {
    const rows = trial < 40 ? 4 : 5;
    const cols = trial < 40 ? 4 : (trial < 60 ? 4 : 5);
    const fr = rows - 1, fc = cols - 1;
    let base = trial % 2 === 0 ? solutionFirstTilePartition(rows, cols, rng) : null;
    if (!base) base = randomTilePartition(fr, fc, rng, 3 + ((rng() * 4) | 0));
    const maxId = Math.max(...base);
    // Mark 1..ceil(numTiles/2) tiles as neutral (negative IDs)
    const neut = new Set();
    const nDrop = 1 + ((rng() * Math.max(1, Math.floor((maxId + 1) / 2))) | 0);
    for (let k = 0; k < nDrop; k++) neut.add((rng() * (maxId + 1)) | 0);
    if (neut.size > maxId) neut.delete(0); // keep at least 1 clued tile
    const meji = canonicalizeMeji(base.map((v) => (neut.has(v) ? -(v + 1) : v)), fr, fc);
    const raw = { name: `mjn_${trial}`, rows, cols, clues: [], meji };
    const ref = referenceCount(raw);
    const P = compile({ ...raw });
    assert.equal(P.mejiHasNeutral, true);
    const res = solve(P, { limit: 100 });
    assert.equal(res.exceeded, false, `neutral trial ${trial} exceeded node limit`);
    assert.equal(res.count, ref, `neutral trial ${trial} (${rows}x${cols}) solve=${res.count} vs ref=${ref}`);
    for (const sol of res.solutions) assert.equal(isSolved(P, sol.e), true);
    if (ref > 0) solvedCount++;
    if (ref === 1) uniqueCount++;
    if (trial === 0) {
      // Round-trip CSV (`MJ...N...`) + 4x 90° CW rotation + dihedral symmetryKey/puzzleHash invariance
      const row = toCsvRow({ ...raw, solution: '', rules: '', tier: '', score: 0 });
      assert.ok(row.includes('MJ') && row.includes('N'), 'neutral Mejilink CSV should use MJ<walls>N<neutral>');
      const parsed = parseCsv(`name,rows,cols,clues,solution,rules,tier,score\n${row}`)[0];
      assert.deepEqual(parsed.meji, raw.meji);
      assert.equal(symmetryKey(parsed), symmetryKey(raw));
      assert.equal(puzzleHash(compile({ ...parsed })), puzzleHash(P));
      let cur = { ...raw };
      for (let k = 0; k < 4; k++) {
        cur = rotatePuzzleCW(cur);
        assert.equal(symmetryKey(cur), symmetryKey(raw), `neutral rot ${k + 1} symmetryKey`);
      }
      assert.deepEqual(cur.meji, raw.meji);
      assert.equal(puzzleHash(compile({ ...cur })), puzzleHash(P), 'neutral 4 rotations return to original puzzleHash');
    }
  }
  assert.ok(solvedCount >= 40, `expected >= 40 solvable neutral Mejilink boards, got ${solvedCount}`);
  assert.ok(uniqueCount >= 10, `expected >= 10 unique neutral Mejilink boards, got ${uniqueCount}`);
});

test('Mejilink generator produces unique, rated puzzles for both mejilink-pure and pruned mejilink', () => {
  const pPure = generatePuzzle({ style: 'mejilink-pure', rows: 6, cols: 6, targetTier: 'Beginner', seed: 101, maxMs: 2000 });
  assert.ok(pPure && pPure.meji && pPure.meji.every((v) => v >= 0), 'mejilink-pure should generate all-clued tiles');
  const PP = compile(pPure);
  assert.equal(PP.mejiHasNeutral, false);
  assert.equal(solve(PP, { limit: 2 }).count, 1);

  const pPruned = generatePuzzle({ style: 'mejilink', rows: 7, cols: 7, targetTier: 'Medium', seed: 202, maxMs: 2500 });
  assert.ok(pPruned && pPruned.meji && pPruned.meji.some((v) => v < 0), 'pruned mejilink should contain at least one neutral tile');
  const PN = compile(pPruned);
  assert.equal(PN.mejiHasNeutral, true);
  assert.equal(solve(PN, { limit: 2 }).count, 1);
  assert.equal(rate(PN).solved, true);
});
