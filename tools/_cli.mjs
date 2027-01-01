// Shared CLI helpers for Loops tooling scripts in tools/.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compile, solve, isSolved, decodeSolution, encodeSolution } from '../js/logic.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from '../js/variants/rules_index.js';
import { rate, TIERS } from '../js/rating.js';

/** Absolute path to repository root from any script directly inside `tools/`. */
export const repoRoot = (metaUrl) => fileURLToPath(new URL('..', metaUrl));

/** Atomically write `content` to `filePath` via a sibling temp file + rename so interruptions never truncate data. */
export function writeFileAtomic(filePath, content, encoding = 'utf8') {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, encoding);
  fs.renameSync(tmp, filePath);
}

/** Atomically write `content` only if `filePath` does not already match byte-for-byte. Returns true iff written. */
export function writeFileIfChanged(filePath, content, encoding = 'utf8') {
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, encoding) === content) return false;
  writeFileAtomic(filePath, content, encoding);
  return true;
}

/** Reject unknown `--flag` arguments so CLI typos (e.g. `--ratee`) fail fast instead of silently doing nothing. */
export function assertKnownFlags(allowed, argv = process.argv) {
  const ok = new Set(allowed);
  const bad = [];
  for (let i = 2; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--') || tok === '--') continue;
    const eq = tok.indexOf('=');
    const name = eq >= 0 ? tok.slice(2, eq) : tok.slice(2);
    if (!ok.has(name)) bad.push(`--${name}`);
  }
  if (bad.length) {
    console.error(`Unknown flag(s): ${bad.join(', ')} (allowed: ${[...ok].map((f) => `--${f}`).join(', ')})`);
    process.exit(1);
  }
}

/** Read `--name value` from argv; returns `def` when absent or missing a value (next token is another `--flag`). */
export function arg(name, def = null, argv = process.argv) {
  const i = argv.indexOf(`--${name}`);
  if (i <= 0 || i + 1 >= argv.length) return def;
  const val = argv[i + 1];
  if (val.startsWith('--')) return def;
  return val;
}

/** Canonical puzzle ordering: board area -> tier -> solved before Expert+ (unsolved) -> score. */
export const byOrder = (a, b) => (
  (a.rows * a.cols) - (b.rows * b.cols)
  || TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier)
  || (a.rules === 'unsolved' ? 1 : 0) - (b.rules === 'unsolved' ? 1 : 0)
  || (a.score ?? 0) - (b.score ?? 0)
);

/**
 * Measure difficulty-order drift across adjacent puzzles in a book:
 * counts same-size/same-tier/same-solved-status adjacent pairs whose score decreases,
 * plus any tier regressions (excluding mixed-size jumps).
 */
export function measureOrderDrift(ps) {
  let sameTierPairs = 0;
  let inversions = 0;
  let tierInversions = 0;
  for (let i = 1; i < ps.length; i++) {
    const a = ps[i - 1], b = ps[i];
    if (a.rows * a.cols !== b.rows * b.cols) continue;
    const ta = TIERS.indexOf(a.tier), tb = TIERS.indexOf(b.tier);
    if (ta >= 0 && tb >= 0 && ta > tb) {
      tierInversions++;
      continue;
    }
    if (a.tier !== b.tier) continue;
    if ((a.rules === 'unsolved') !== (b.rules === 'unsolved')) continue;
    sameTierPairs++;
    if ((a.score ?? 0) > (b.score ?? 0)) inversions++;
  }
  const pct = sameTierPairs > 0 ? (inversions * 100) / sameTierPairs : 0;
  return { inversions, sameTierPairs, pct, tierInversions };
}

/** Validate raw puzzle invariants, compile `raw`, and run variant compiled audits. Returns `{ P }` or `{ err }`. */
export function verifyRawAndCompile(raw) {
  const seenV = new Set();
  for (const v of raw.voids || []) {
    if (v.r < 0 || v.c < 0 || v.r >= raw.rows || v.c >= raw.cols) return { err: 'void outside the board' };
    const idx = v.r * raw.cols + v.c;
    if (seenV.has(idx)) return { err: 'duplicate void' };
    seenV.add(idx);
  }
  const allVoids = new Set(seenV);
  for (const v of VARIANTS_CANONICAL) {
    if (!v.auditPreVoid) continue;
    const res = v.auditPreVoid(raw, seenV);
    if (res.err) return { err: res.err };
    for (const idx of res.cells) allVoids.add(idx);
  }
  const seen = new Set();
  for (const c of raw.clues) {
    if (c.r < 0 || c.c < 0 || c.r >= raw.rows || c.c >= raw.cols) return { err: 'clue outside the board' };
    const idx = c.r * raw.cols + c.c;
    if (allVoids.has(idx)) return { err: 'clue on void/castle cell' };
    if (seen.has(idx)) return { err: 'two clues on one cell' };
    seen.add(idx);
    if (c.t !== 'W' && c.t !== 'B' && c.t !== 'G') return { err: `bad clue type "${c.t}"` };
  }
  const seenG = new Set();
  const givenWalls = new Set();
  for (const gv of raw.givens || []) {
    if (gv.dir !== 'H' && gv.dir !== 'V') return { err: `bad given dir "${gv.dir}"` };
    if (gv.v !== 0 && gv.v !== 1) return { err: `bad given value "${gv.v}"` };
    if (gv.r < 0 || gv.c < 0 || (gv.dir === 'H' ? (gv.r >= raw.rows || gv.c >= raw.cols - 1) : (gv.r >= raw.rows - 1 || gv.c >= raw.cols))) {
      return { err: 'given edge outside the board' };
    }
    const a = gv.r * raw.cols + gv.c;
    const b = gv.dir === 'H' ? a + 1 : a + raw.cols;
    if (allVoids.has(a) || allVoids.has(b)) return { err: 'given edge touches a void/castle cell' };
    const ek = `${gv.r}:${gv.c}:${gv.dir}`;
    if (seenG.has(ek)) return { err: 'duplicate given edge' };
    seenG.add(ek);
    if (gv.v === 0) givenWalls.add(ek);
  }
  const rawAuditCtx = { allVoids, seenCircles: seen, givenWalls };
  for (const v of VARIANTS_CANONICAL) {
    if (!v.auditRaw) continue;
    const err = v.auditRaw(raw, rawAuditCtx);
    if (err) return { err };
  }
  let P;
  try { P = compile(raw); } catch (e) { return { err: `does not compile: ${e.message}` }; }
  for (const v of VARIANTS_CANONICAL) {
    if (!v.active(P) || !v.auditCompiled) continue;
    const err = v.auditCompiled(P);
    if (err) return { err };
  }
  return { P };
}

/**
 * Independently verify a generated puzzle (compiles cleanly, stored solution is valid,
 * complete exact search confirms uniqueness and matches stored solution) and compute its human rating.
 * Returns the rating object from `rate()`, or `null` if verification fails.
 */
export function verifyPuzzle(p, { maxNodes = 500000 } = {}) {
  const variantFields = {};
  for (const v of VARIANTS_CANONICAL) {
    if (p[v.field] && p[v.field].length) variantFields[v.field] = p[v.field];
  }
  const fresh = compile({
    name: p.name,
    rows: p.rows,
    cols: p.cols,
    clues: p.clues,
    ...(p.fullBoard ? { fullBoard: true } : {}),
    ...(p.regions && p.regions.length ? { regions: p.regions } : {}),
    ...(p.voids && p.voids.length ? { voids: p.voids } : {}),
    ...(p.givens && p.givens.length ? { givens: p.givens } : {}),
    ...variantFields,
  });
  const dec = decodeSolution(fresh, p.solution);
  if (!isSolved(fresh, dec.e)) return null;
  const rated = rate(fresh);
  if (rated.solved && !rated.counts.symmetry) {
    if (encodeSolution(fresh, rated.state) !== p.solution) return null;
  } else {
    const exact = solve(fresh, { limit: 2, maxNodes });
    if (exact.exceeded || exact.count !== 1) return null;
    if (encodeSolution(fresh, exact.solutions[0]) !== p.solution) return null;
  }
  return rated;
}
