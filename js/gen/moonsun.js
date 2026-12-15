// Moon or Sun puzzle generator (pure Node-side solution-first generator).
// Non-full-board single loop + even-count organic rooms sliced along the loop + alternating Moon/Sun clues
// (pruned for minimality while keeping >= 1 true-mode symbol per room and healthy mixed-room diversity).
import { compile } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import { canonicalizeRegions } from '../variants/_regions.js';
import {
  shuffle, randomLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';
import { extractCycleOrder } from './regions.js';

export const MOONSUN_STYLES = new Set(['moonsun']);

/**
 * Partition `rows x cols` into an even number `numRooms` of connected rooms such that
 * `cycle` visits every room in a single contiguous arc (1 entry & 1 exit per room),
 * and unvisited cells attach organically to adjacent rooms.
 */
function buildMoonSunRooms(rows, cols, cycle, rand, numRooms) {
  const N = rows * cols;
  const L = cycle.length;
  if ((numRooms & 1) !== 0 || numRooms < 4 || L < numRooms * 2) return null;

  // Pick a random starting rotation of the cycle and slice into `numRooms` contiguous arcs of length >= 2
  const shift = (rand() * L) | 0;
  const rot = new Int16Array(L);
  for (let i = 0; i < L; i++) rot[i] = cycle[(i + shift) % L];

  const minArc = 2;
  const maxArc = Math.max(4, Math.ceil((L / numRooms) * 1.8));
  const lens = new Int16Array(numRooms).fill(minArc);
  let rem = L - numRooms * minArc;
  let guard = rem * 20 + 50;
  while (rem > 0 && guard-- > 0) {
    const idx = (rand() * numRooms) | 0;
    if (lens[idx] < maxArc) { lens[idx]++; rem--; }
  }
  if (rem > 0) return null;

  const reg = new Int16Array(N).fill(-1);
  const roomSizes = new Int16Array(numRooms);
  const visitedArcs = new Array(numRooms);
  const frontier = [];
  let pos = 0;
  for (let a = 0; a < numRooms; a++) {
    const arc = [];
    for (let j = 0; j < lens[a]; j++) {
      const u = rot[pos++];
      reg[u] = a;
      roomSizes[a]++;
      arc.push(u);
      frontier.push(u);
    }
    visitedArcs[a] = arc;
  }

  // Assign every unvisited cell to an orthogonally adjacent room via randomized BFS growth
  // (keeps rooms balanced and every room orthogonally connected!)
  const maxRoomSize = Math.max(6, Math.ceil((N / numRooms) * 1.9));
  let unassigned = N - L;
  let stale = 0;
  while (unassigned > 0 && stale < N * 4) {
    // Pick a random cell already assigned and try to expand to one unassigned neighbor
    const u = frontier[(rand() * frontier.length) | 0];
    const rid = reg[u];
    const r = (u / cols) | 0, c = u % cols;
    const cands = [];
    if (r > 0 && reg[u - cols] < 0) cands.push(u - cols);
    if (r + 1 < rows && reg[u + cols] < 0) cands.push(u + cols);
    if (c > 0 && reg[u - 1] < 0) cands.push(u - 1);
    if (c + 1 < cols && reg[u + 1] < 0) cands.push(u + 1);
    if (!cands.length) { stale++; continue; }
    if (roomSizes[rid] >= maxRoomSize && stale < N * 2) { stale++; continue; }
    const v = cands[(rand() * cands.length) | 0];
    reg[v] = rid;
    roomSizes[rid]++;
    frontier.push(v);
    unassigned--;
    stale = 0;
  }
  if (unassigned > 0) return null;

  // Remap to canonical region IDs while tracking each canonical room's cycle arc & unvisited cells
  const rawArr = Array.from(reg);
  const canon = canonicalizeRegions(rawArr);
  const oldToNew = new Int16Array(numRooms).fill(-1);
  for (let i = 0; i < N; i++) {
    if (oldToNew[rawArr[i]] < 0) oldToNew[rawArr[i]] = canon[i];
  }

  const flip = rand() < 0.5 ? 0 : 1;
  const roomTrueMode = new Array(numRooms);
  const roomVisited = Array.from({ length: numRooms }, () => []);
  const roomUnvisited = Array.from({ length: numRooms }, () => []);
  const onCycle = new Uint8Array(N);
  for (let a = 0; a < numRooms; a++) {
    const nid = oldToNew[a];
    roomTrueMode[nid] = ((a + flip) & 1) === 0 ? 'M' : 'S';
    for (const u of visitedArcs[a]) {
      onCycle[u] = 1;
      roomVisited[nid].push(u);
    }
  }
  for (let i = 0; i < N; i++) {
    if (!onCycle[i]) roomUnvisited[canon[i]].push(i);
  }

  return { regions: canon, numRooms, roomTrueMode, roomVisited, roomUnvisited };
}

/** Generate one verified, human-rated Moon or Sun puzzle (`regions` + `moonsun`). */
export function generateMoonSunPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 48 ? 10000 : N <= 64 ? 15000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const emptyP = compile({ name: 'em_ms', rows, cols, clues: [] });

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);

  // Even room count range tuned by board area (e.g. 6x6 -> 4..6 rooms, 8x8 -> 6..10 rooms)
  const minRooms = N <= 36 ? 4 : 6;
  const maxRooms = N <= 36 ? 6 : N <= 64 ? 10 : Math.min(18, Math.floor(N / 5) & ~1);
  const evenRoomChoices = [];
  for (let r = minRooms; r <= maxRooms; r += 2) evenRoomChoices.push(r);

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    // Non-full-board loop covering ~55%..80% of cells so rooms have both visited dots AND unvisited decoy slots
    const loop = randomLoop(rows, cols, rand, { targetFill: 0.42 + rand() * 0.16 });
    const fillFrac = loop.loopCells / N;
    if (fillFrac < 0.48 || fillFrac > 0.84) continue;
    if (rows >= 6 && cols >= 6 && loop.emptyBorders > 1) continue;

    const cycle = extractCycleOrder(emptyP, loop.edges);
    if (!cycle || cycle.length < minRooms * 2) continue;

    const validChoices = evenRoomChoices.filter((r) => cycle.length >= r * 2);
    if (!validChoices.length) continue;
    const numRooms = validChoices[(rand() * validChoices.length) | 0];

    const part = buildMoonSunRooms(rows, cols, cycle, rand, numRooms);
    if (!part) continue;
    const { regions, roomTrueMode, roomVisited, roomUnvisited } = part;

    // Build initial symbol pool: true-mode symbols on visited cells, opposite-mode decoys on unvisited cells
    const allClues = [];
    const truePerRoom = new Int16Array(numRooms);
    const decoyPerRoom = new Int16Array(numRooms);
    for (let rid = 0; rid < numRooms; rid++) {
      const T = roomTrueMode[rid];
      const O = T === 'M' ? 'S' : 'M';
      for (const u of roomVisited[rid]) {
        allClues.push({ r: (u / cols) | 0, c: u % cols, t: T, rid, isTrue: true });
        truePerRoom[rid]++;
      }
      for (const u of roomUnvisited[rid]) {
        allClues.push({ r: (u / cols) | 0, c: u % cols, t: O, rid, isTrue: false });
        decoyPerRoom[rid]++;
      }
    }

    const compileM = (list) => compile({
      name, rows, cols, clues: [], regions,
      moonsun: list.map(({ r, c, t }) => ({ r, c, t })),
    });

    const p0 = checkFullPoolSolvable(compileM(sortCell(allClues)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap,
    });
    if (!p0.ok) continue;

    // Order clues for pruning: prune redundant true-mode duplicates and excess decoys while encouraging mixed rooms!
    const ordered = shuffle(allClues.slice(), rand);
    // Slightly prefer testing non-mixed extras first by putting decoys of rooms with >1 decoy earlier
    ordered.sort((a, b) => {
      const aDecoyFirst = (!a.isTrue && decoyPerRoom[a.rid] > 1) ? 0 : (a.isTrue ? 1 : 2);
      const bDecoyFirst = (!b.isTrue && decoyPerRoom[b.rid] > 1) ? 0 : (b.isTrue ? 1 : 2);
      return aDecoyFirst - bDecoyFirst;
    });
    const active = new Uint8Array(ordered.length).fill(1);
    const curTrue = Int16Array.from(truePerRoom);
    const curDecoy = Int16Array.from(decoyPerRoom);
    let activeCount = ordered.length;
    const minTotal = Math.max(numRooms + 2, Math.floor(numRooms * 1.4));

    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) cur.push(ordered[i]);
      return compileM(sortCell(cur));
    };
    const canDropIdx = (idx) => {
      if (activeCount <= minTotal) return false;
      const item = ordered[idx];
      // Every room MUST keep at least 1 true-mode symbol!
      if (item.isTrue && curTrue[item.rid] <= 1) return false;
      return true;
    };
    const applyDropIdx = (idx) => {
      const item = ordered[idx];
      active[idx] = 0;
      activeCount--;
      if (item.isTrue) curTrue[item.rid]--;
      else curDecoy[item.rid]--;
      return () => {
        active[idx] = 1;
        activeCount++;
        if (item.isTrue) curTrue[item.rid]++;
        else curDecoy[item.rid]++;
      };
    };
    const buildActiveIdxs = (reOrder) => {
      const rem = [];
      for (let i = 0; i < ordered.length; i++) if (active[i] && canDropIdx(i)) rem.push(i);
      if (!reOrder) { rem.reverse(); return rem; }
      return shuffle(rem, rand);
    };

    if (p0.baseTight) {
      pruneRulePass(buildActiveIdxs(false), {
        deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'propagate',
      });
    }
    pruneRulePass(buildActiveIdxs(true), {
      deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: () => buildActiveIdxs(true),
      deadline,
      canAct: canDropIdx,
      applyAct: applyDropIdx,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(2, Math.min(10, Math.ceil(rem.length * 0.45)))),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
    });

    if (Date.now() >= deadline) break;
    const fin = [];
    let nM = 0, nS = 0, mixedRooms = 0;
    for (let rid = 0; rid < numRooms; rid++) {
      if (curTrue[rid] > 0 && curDecoy[rid] > 0) mixedRooms++;
    }
    for (let i = 0; i < ordered.length; i++) {
      if (!active[i]) continue;
      fin.push(ordered[i]);
      if (ordered[i].t === 'M') nM++;
      else nS++;
    }
    if (nM === 0 || nS === 0) continue;
    // Require genuine mixed rooms (the signature mechanic of Moon or Sun!) on 6x6+ boards
    if (N >= 36 && mixedRooms < Math.max(2, Math.floor(numRooms * 0.35))) continue;

    const P = compileM(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
