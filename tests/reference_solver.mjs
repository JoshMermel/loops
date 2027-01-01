// Slow, obviously-correct single-loop reference solver for tiny boards (<= 5x5),
// used only to cross-check js/logic.js.
// Enumerates every simple cycle on the grid by pure vertex-list DFS, completely independent of logic.js's
// edge numbering, propagation, union-find, or checkSolved().

const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];

function isTurn(a, b, c, cols) {
  const ar = (a / cols) | 0, ac = a % cols;
  const br = (b / cols) | 0, bc = b % cols;
  const cr = (c / cols) | 0, cc = c % cols;
  return (br - ar) !== (cr - br) || (bc - ac) !== (cc - bc);
}

/**
 * Count all valid single-loop solutions for puzzle `p = { rows, cols, clues: [{r, c, t}], ... }`.
 * Enumerates every undirected simple cycle on the grid and checks all active clue rules directly on the cycle's vertices.
 */
export function referenceCount(p) {
  const { rows, cols, clues = [], slither = [], vslither = [], midloop = [], castle = [], corral = [], inout = [], myopia = [], geradeweg = [], shingoki = [], balance = [], switchback = [], innieoutie = [], turncoat = [], corridorelbow = [], regions = null, regionVisits = [], detour = [], blocks = [], dotchi = [], waterwalk = [], mukkonn = [], maxiloop = [], fullBoard = false, givens = [], voids = [] } = p;
  const N = rows * cols;
  const voidSet = new Set([
    ...voids.map((v) => v.r * cols + v.c),
    ...castle.map((cw) => cw.r * cols + cw.c),
    ...dotchi.filter((dc) => dc.t === 'B').map((dc) => dc.r * cols + dc.c),
  ]);
  const activeCount = N - voidSet.size;
  const clueType = new Map();
  for (const cl of clues) clueType.set(cl.r * cols + cl.c, cl.t);
  const reqEdges = new Set();
  const banEdges = new Set();
  const edgeKey = (a, b) => (a < b ? a * N + b : b * N + a);
  for (const gv of givens) {
    const a = gv.r * cols + gv.c;
    const b = gv.dir === 'H' ? a + 1 : a + cols;
    if (gv.v === 1) reqEdges.add(edgeKey(a, b));
    else banEdges.add(edgeKey(a, b));
  }
  const midVerts = new Set();
  const midEdges = new Set();
  for (const md of midloop) {
    if (md.dir === 'C') midVerts.add(md.r * cols + md.c);
    else {
      const a = md.r * cols + md.c;
      const b = md.dir === 'H' ? a + 1 : a + cols;
      midEdges.add(edgeKey(a, b));
      reqEdges.add(edgeKey(a, b));
    }
  }

  const geradeMap = new Map();
  for (const gw of geradeweg) geradeMap.set(gw.r * cols + gw.c, gw.n);

  const shingokiMap = new Map();
  for (const sh of shingoki) shingokiMap.set(sh.r * cols + sh.c, sh);

  const balanceMap = new Map();
  for (const bl of balance) balanceMap.set(bl.r * cols + bl.c, bl);

  const switchbackMap = new Map();
  for (const sb of switchback) switchbackMap.set(sb.r * cols + sb.c, sb.t);

  const innieoutieMap = new Map();
  for (const io of innieoutie) innieoutieMap.set(io.r * cols + io.c, io.t);

  const turncoatMap = new Map();
  for (const tc of turncoat) turncoatMap.set(tc.r * cols + tc.c, tc.t);

  const mukkonnMap = new Map();
  for (const mk of mukkonn) mukkonnMap.set(mk.r * cols + mk.c, mk.dirs);

  const dotchiWhites = new Set();
  for (const dc of dotchi) if (dc.t === 'W') dotchiWhites.add(dc.r * cols + dc.c);

  const wwWater = new Set();
  const wwNums = new Map();
  for (const w of waterwalk) {
    const cell = w.r * cols + w.c;
    if (w.n === 0) wwWater.add(cell);
    else wwNums.set(cell, w.n);
  }

  // Block Slitherlink: ban internal edges strictly inside any multi-square block, and collect perimeter edge keys
  const bsBlocks = [];
  if (blocks && blocks.length) {
    const fr = rows - 1, fc = cols - 1;
    for (const blk of blocks) {
      const faces = Array.isArray(blk.cells)
        ? blk.cells.map(([r, c]) => r * fc + c)
        : (Array.isArray(blk.faces) ? blk.faces : [blk.r * fc + blk.c]);
      const fset = new Set(faces);
      const bEdges = [];
      for (const f of faces) {
        const r = (f / fc) | 0, c = f % fc;
        if (r > 0 && fset.has((r - 1) * fc + c)) banEdges.add(edgeKey(r * cols + c, r * cols + c + 1));
        else bEdges.push(edgeKey(r * cols + c, r * cols + c + 1));
        if (r + 1 < fr && fset.has((r + 1) * fc + c)) banEdges.add(edgeKey((r + 1) * cols + c, (r + 1) * cols + c + 1));
        else bEdges.push(edgeKey((r + 1) * cols + c, (r + 1) * cols + c + 1));
        if (c > 0 && fset.has(r * fc + (c - 1))) banEdges.add(edgeKey(r * cols + c, (r + 1) * cols + c));
        else bEdges.push(edgeKey(r * cols + c, (r + 1) * cols + c));
        if (c + 1 < fc && fset.has(r * fc + (c + 1))) banEdges.add(edgeKey(r * cols + c + 1, (r + 1) * cols + c + 1));
        else bEdges.push(edgeKey(r * cols + c + 1, (r + 1) * cols + c + 1));
      }
      if (blk.n !== null && blk.n !== undefined && blk.n >= 0) {
        bsBlocks.push({ n: blk.n, bEdges });
      }
    }
  }

  // Build plain adjacency list per vertex (skipping voids and banned given walls)
  const adj = Array.from({ length: N }, (_, i) => {
    if (voidSet.has(i)) return [];
    const r = (i / cols) | 0, c = i % cols;
    const out = [];
    for (const [dr, dc] of DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nc >= 0 && nr < rows && nc < cols) {
        const j = nr * cols + nc;
        if (!voidSet.has(j) && !banEdges.has(edgeKey(i, j))) out.push(j);
      }
    }
    return out;
  });

  // If fullBoard, any cycle must start at the first active cell; else min cell index <= smallest clue cell index.
  let firstActive = 0;
  while (firstActive < N && voidSet.has(firstActive)) firstActive++;
  if (firstActive >= N) return 0;
  let maxStart = fullBoard ? firstActive : N - 1;
  if (!fullBoard) {
    for (const i of clueType.keys()) if (i < maxStart) maxStart = i;
    for (const i of geradeMap.keys()) if (i < maxStart) maxStart = i;
    for (const i of shingokiMap.keys()) if (i < maxStart) maxStart = i;
    for (const i of balanceMap.keys()) if (i < maxStart) maxStart = i;
    for (const i of switchbackMap.keys()) if (i < maxStart) maxStart = i;
    for (const i of turncoatMap.keys()) if (i < maxStart) maxStart = i;
    for (const i of dotchiWhites) if (i < maxStart) maxStart = i;
    for (const i of wwNums.keys()) if (i < maxStart) maxStart = i;
  }

  const visited = new Uint8Array(N);
  const path = [];
  let directedCount = 0;

  const checkCycle = () => {
    const L = path.length;
    if (L < 4) return false;
    if (fullBoard && L !== activeCount) return false;
    // Must visit every clue cell, Mid-loop vertex dot, Geradeweg circle, and Shingoki circle
    for (const ci of clueType.keys()) if (!visited[ci]) return false;
    for (const mi of midVerts) if (!visited[mi]) return false;
    for (const gi of geradeMap.keys()) if (!visited[gi]) return false;
    for (const si of shingokiMap.keys()) if (!visited[si]) return false;
    for (const bi of balanceMap.keys()) if (!visited[bi]) return false;
    for (const sbi of switchbackMap.keys()) if (!visited[sbi]) return false;
    for (const iio of innieoutieMap.keys()) if (!visited[iio]) return false;
    for (const tci of turncoatMap.keys()) if (!visited[tci]) return false;
    for (const di of dotchiWhites) if (!visited[di]) return false;
    // Must include every required given edge (and Mid-loop edge dot)
    let cycEdges = null;
    if (reqEdges.size > 0 || slither.length > 0 || castle.length > 0 || corral.length > 0 || inout.length > 0 || myopia.length > 0 || bsBlocks.length > 0 || innieoutieMap.size > 0 || corridorelbow.length > 0) {
      cycEdges = new Set();
      for (let k = 0; k < L; k++) cycEdges.add(edgeKey(path[k], path[(k + 1) % L]));
      if (reqEdges.size > 0) {
        for (const rk of reqEdges) if (!cycEdges.has(rk)) return false;
      }
    }
    // Check Mid-loop dots independently by measuring straight runs along the cycle vertex list
    if (midloop.length > 0) {
      const turnIdx = [];
      for (let k = 0; k < L; k++) {
        if (isTurn(path[(k - 1 + L) % L], path[k], path[(k + 1) % L], cols)) turnIdx.push(k);
      }
      const exactVertMids = new Set();
      const exactEdgeMids = new Set();
      for (let ti = 0; ti < turnIdx.length; ti++) {
        const s = turnIdx[ti];
        const eIdx = turnIdx[(ti + 1) % turnIdx.length];
        const runLen = (eIdx - s + L) % L;
        if ((runLen & 1) === 0) {
          exactVertMids.add(path[(s + (runLen >> 1)) % L]);
        } else {
          const half = runLen >> 1;
          exactEdgeMids.add(edgeKey(path[(s + half) % L], path[(s + half + 1) % L]));
        }
      }
      for (const mv of midVerts) if (!exactVertMids.has(mv)) return false;
      for (const me of midEdges) if (!exactEdgeMids.has(me)) return false;
    }
    // Check Geradeweg clues independently by verifying every straight run touching each clue has length === n
    if (geradeMap.size > 0) {
      const turnIdx = [];
      for (let k = 0; k < L; k++) {
        if (isTurn(path[(k - 1 + L) % L], path[k], path[(k + 1) % L], cols)) turnIdx.push(k);
      }
      for (let ti = 0; ti < turnIdx.length; ti++) {
        const s = turnIdx[ti];
        const eIdx = turnIdx[(ti + 1) % turnIdx.length];
        const runLen = (eIdx - s + L) % L;
        for (let step = 0; step <= runLen; step++) {
          const u = path[(s + step) % L];
          const want = geradeMap.get(u);
          if (want !== undefined && want !== runLen) return false;
        }
      }
    }
    // Check Shingoki clues independently along the cycle's straight runs between consecutive turns:
    // White: must be strictly interior to a straight run (not a turn) with runLen === n.
    // Black: must be a turn vertex whose incoming + outgoing straight run lengths sum to n.
    if (shingokiMap.size > 0) {
      const turnIdx = [];
      for (let k = 0; k < L; k++) {
        if (isTurn(path[(k - 1 + L) % L], path[k], path[(k + 1) % L], cols)) turnIdx.push(k);
      }
      const nT = turnIdx.length;
      const runLens = new Array(nT);
      for (let ti = 0; ti < nT; ti++) {
        runLens[ti] = (turnIdx[(ti + 1) % nT] - turnIdx[ti] + L) % L;
      }
      for (let ti = 0; ti < nT; ti++) {
        const s = turnIdx[ti];
        const runLen = runLens[ti];
        const prevLen = runLens[(ti - 1 + nT) % nT];
        // Turn vertex at `s`
        const shTurn = shingokiMap.get(path[s]);
        if (shTurn) {
          if (shTurn.t === 'W' || prevLen + runLen !== shTurn.n) return false;
        }
        // Strictly interior vertices of this straight run
        for (let step = 1; step < runLen; step++) {
          const shInt = shingokiMap.get(path[(s + step) % L]);
          if (shInt) {
            if (shInt.t === 'B' || runLen !== shInt.n) return false;
          }
        }
      }
    }
    // Check Balance Loop clues independently along the cycle's straight runs between consecutive turns:
    // At a turn vertex: arm lengths are (prevLen, runLen).
    // At an interior vertex at offset `step` along a run of length `runLen`: arm lengths are (step, runLen - step).
    // White: l1 === l2; Black: l1 !== l2; if n > 0: l1 + l2 === n.
    if (balanceMap.size > 0) {
      const turnIdx = [];
      for (let k = 0; k < L; k++) {
        if (isTurn(path[(k - 1 + L) % L], path[k], path[(k + 1) % L], cols)) turnIdx.push(k);
      }
      const nT = turnIdx.length;
      const runLens = new Array(nT);
      for (let ti = 0; ti < nT; ti++) {
        runLens[ti] = (turnIdx[(ti + 1) % nT] - turnIdx[ti] + L) % L;
      }
      const checkArms = (bl, a, b) => {
        if (bl.t === 'W' && a !== b) return false;
        if (bl.t === 'B' && a === b) return false;
        if (bl.n > 0 && a + b !== bl.n) return false;
        return true;
      };
      for (let ti = 0; ti < nT; ti++) {
        const s = turnIdx[ti];
        const runLen = runLens[ti];
        const prevLen = runLens[(ti - 1 + nT) % nT];
        const blTurn = balanceMap.get(path[s]);
        if (blTurn && !checkArms(blTurn, prevLen, runLen)) return false;
        for (let step = 1; step < runLen; step++) {
          const blInt = balanceMap.get(path[(s + step) % L]);
          if (blInt && !checkArms(blInt, step, runLen - step)) return false;
        }
      }
    }
    // Check Switchback clues independently: must sit strictly inside a straight run (never at a turn),
    // with Hairpin ('U') = both end turns bend to the same side, Chicane ('S') = opposite sides.
    if (switchbackMap.size > 0) {
      const turnIdx = [];
      for (let k = 0; k < L; k++) {
        if (isTurn(path[(k - 1 + L) % L], path[k], path[(k + 1) % L], cols)) turnIdx.push(k);
      }
      const nT = turnIdx.length;
      for (let ti = 0; ti < nT; ti++) {
        const s = turnIdx[ti];
        const e = turnIdx[(ti + 1) % nT];
        if (switchbackMap.has(path[s])) return false;
        const runLen = (e - s + L) % L;
        const prevV = path[(s - 1 + L) % L];
        const nextV = path[(e + 1) % L];
        const dr1 = ((prevV / cols) | 0) - ((path[s] / cols) | 0);
        const dc1 = (prevV % cols) - (path[s] % cols);
        const dr2 = ((nextV / cols) | 0) - ((path[e] / cols) | 0);
        const dc2 = (nextV % cols) - (path[e] % cols);
        const expected = (dr1 === dr2 && dc1 === dc2) ? 'U' : 'S';
        for (let step = 1; step < runLen; step++) {
          const t = switchbackMap.get(path[(s + step) % L]);
          if (t && t !== expected) return false;
        }
      }
    }
    // Check Innie & Outie clues independently via Jordan-curve ray-casting on each of the 4 surrounding dual quadrants
    if (innieoutieMap.size > 0) {
      const fr = rows - 1, fc = cols - 1;
      const faceIn = (r, c) => {
        if (r < 0 || r >= fr || c < 0 || c >= fc) return 0;
        let crossings = 0;
        for (let cc = c + 1; cc < cols; cc++) {
          if (cycEdges.has(edgeKey(r * cols + cc, (r + 1) * cols + cc))) crossings++;
        }
        return crossings & 1;
      };
      for (const io of innieoutie) {
        const cnt = faceIn(io.r - 1, io.c - 1) + faceIn(io.r - 1, io.c) + faceIn(io.r, io.c) + faceIn(io.r, io.c - 1);
        const want = io.t === 'I' ? 3 : 1;
        if (cnt !== want) return false;
      }
    }
    // Check Turncoat clues independently: must sit strictly inside a straight run (never at a turn),
    // every maximal straight segment is monochrome, and consecutive clued segments alternate A <-> B.
    // Gray ('G') badges secretly take type 'A' or 'B' so all colored segments must agree on parity
    // and cycles with >= 2 badged segments must have an even number of badged segments.
    if (turncoatMap.size > 0) {
      const turnIdx = [];
      for (let k = 0; k < L; k++) {
        if (isTurn(path[(k - 1 + L) % L], path[k], path[(k + 1) % L], cols)) turnIdx.push(k);
      }
      const nT = turnIdx.length;
      const segCols = [];
      for (let ti = 0; ti < nT; ti++) {
        const s = turnIdx[ti];
        const e = turnIdx[(ti + 1) % nT];
        if (turncoatMap.has(path[s])) return false;
        const runLen = (e - s + L) % L;
        let hasBadge = false;
        let segT = '';
        for (let step = 1; step < runLen; step++) {
          const t = turncoatMap.get(path[(s + step) % L]);
          if (t) {
            hasBadge = true;
            if (t !== 'G') {
              if (segT && segT !== t) return false;
              segT = t;
            }
          }
        }
        if (hasBadge) segCols.push(segT);
      }
      if (segCols.length >= 2) {
        if ((segCols.length & 1) === 1) return false;
        let parity = -1;
        for (let k = 0; k < segCols.length; k++) {
          if (!segCols[k]) continue;
          const p = (segCols[k] === 'A' ? 0 : 1) ^ (k & 1);
          if (parity < 0) parity = p;
          else if (parity !== p) return false;
        }
      }
    }
    // Check Corridor & Elbow clues independently: C = 2 opposite edges (N+S or E+W), E = 2 adjacent edges (NE/ES/SW/WN)
    if (corridorelbow.length > 0) {
      for (const ce of corridorelbow) {
        const tl = ce.r * cols + ce.c;
        const nOn = cycEdges.has(edgeKey(tl, tl + 1)) ? 1 : 0;
        const eOn = cycEdges.has(edgeKey(tl + 1, tl + cols + 1)) ? 1 : 0;
        const sOn = cycEdges.has(edgeKey(tl + cols, tl + cols + 1)) ? 1 : 0;
        const wOn = cycEdges.has(edgeKey(tl, tl + cols)) ? 1 : 0;
        const mask = nOn | (eOn << 1) | (sOn << 2) | (wOn << 3);
        if (ce.t === 'C') {
          if (mask !== 0b0101 && mask !== 0b1010) return false;
        } else if (mask !== 0b0011 && mask !== 0b0110 && mask !== 0b1100 && mask !== 0b1001) {
          return false;
        }
      }
    }
    // Check Region Visits (Entry-Exit / Double Back) independently by counting cycle entries into each region
    if (regionVisits.length > 0 && regions && regions.length === N) {
      for (const rv of regionVisits) {
        const targetReg = regions[rv.r * cols + rv.c];
        let entries = 0;
        for (let k = 0; k < L; k++) {
          const rCur = regions[path[k]];
          const rPrev = regions[path[(k - 1 + L) % L]];
          if (rCur === targetReg && rPrev !== targetReg) entries++;
        }
        if (entries !== rv.k) return false;
      }
    }
    // Check Detour independently by counting 90° cycle turns at dots inside each numbered region
    if (detour.length > 0 && regions && regions.length === N) {
      for (const dt of detour) {
        const targetReg = regions[dt.r * cols + dt.c];
        let turns = 0;
        for (let k = 0; k < L; k++) {
          if (regions[path[k]] === targetReg && isTurn(path[(k - 1 + L) % L], path[k], path[(k + 1) % L], cols)) {
            turns++;
          }
        }
        if (turns !== dt.n) return false;
      }
    }
    // Check Maxi Loop independently by measuring the exact maximum contiguous run of dots inside each numbered region
    if (maxiloop.length > 0 && regions && regions.length === N) {
      for (const mx of maxiloop) {
        const targetReg = regions[mx.r * cols + mx.c];
        let outsideIdx = -1;
        for (let k = 0; k < L; k++) {
          if (regions[path[k]] !== targetReg) { outsideIdx = k; break; }
        }
        if (outsideIdx < 0) {
          if (L !== mx.n) return false;
          continue;
        }
        let maxRun = 0, curRun = 0;
        for (let step = 0; step < L; step++) {
          if (regions[path[(outsideIdx + step) % L]] === targetReg) {
            curRun++;
            if (curRun > maxRun) maxRun = curRun;
          } else {
            curRun = 0;
          }
        }
        if (maxRun !== mx.n) return false;
      }
    }
    // Check Dotchi-Loop independently: within each region, all white circles must either all go straight or all turn 90°
    if (dotchiWhites.size > 0 && regions && regions.length === N) {
      const regMode = new Map(); // regId -> boolean (true=turn, false=straight)
      for (let k = 0; k < L; k++) {
        const u = path[k];
        if (!dotchiWhites.has(u)) continue;
        const rid = regions[u];
        const t = isTurn(path[(k - 1 + L) % L], u, path[(k + 1) % L], cols);
        const prev = regMode.get(rid);
        if (prev === undefined) regMode.set(rid, t);
        else if (prev !== t) return false;
      }
    }
    // Check Castle Wall arrow counts & point-in-polygon W/B parity completely independently (ray-casting!)
    if (castle.length > 0) {
      for (const cw of castle) {
        if (cw.dir) {
          const dr = cw.dir === 'U' ? -1 : cw.dir === 'D' ? 1 : 0;
          const dc = cw.dir === 'R' ? 1 : cw.dir === 'L' ? -1 : 0;
          let cnt = 0;
          let rr = cw.r + dr, cc = cw.c + dc;
          while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
            const nr = rr + dr, nc = cc + dc;
            if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) break;
            if (cycEdges.has(edgeKey(rr * cols + cc, nr * cols + nc))) cnt++;
            rr = nr; cc = nc;
          }
          if (cnt !== cw.n) return false;
        }
        if (cw.wall === 'W' || cw.wall === 'B') {
          // Independent Jordan-curve ray-casting from (cw.r + 0.25, cw.c + 0.25) toward +x:
          // a vertical loop segment (rr, cc)-(rr+1, cc) crosses y = cw.r + 0.25 iff rr === cw.r && cc > cw.c.
          let crossings = 0;
          if (cw.r < rows - 1) {
            for (let cc = cw.c + 1; cc < cols; cc++) {
              if (cycEdges.has(edgeKey(cw.r * cols + cc, (cw.r + 1) * cols + cc))) crossings++;
            }
          }
          const inside = (crossings & 1) === 1;
          if ((cw.wall === 'W') !== inside) return false;
        }
      }
    }

    // Check Slitherlink face numbers independently
    for (const sc of slither) {
      const a = sc.r * cols + sc.c;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      let cnt = 0;
      if (cycEdges.has(edgeKey(a, b))) cnt++;
      if (cycEdges.has(edgeKey(b, d))) cnt++;
      if (cycEdges.has(edgeKey(c, d))) cnt++;
      if (cycEdges.has(edgeKey(a, c))) cnt++;
      if (cnt !== sc.n) return false;
    }

    // Check Vertex Slitherlink face numbers independently (visited corner count)
    for (const vs of vslither) {
      const a = vs.r * cols + vs.c;
      const cnt = (visited[a] ? 1 : 0) + (visited[a + 1] ? 1 : 0)
        + (visited[a + cols] ? 1 : 0) + (visited[a + cols + 1] ? 1 : 0);
      if (cnt !== vs.n) return false;
    }

    // Check Corral face numbers independently via Jordan-curve ray-casting
    if (corral.length > 0) {
      const fr = rows - 1, fc = cols - 1;
      const inside = Array.from({ length: fr }, (_, r) => {
        const row = new Uint8Array(fc);
        for (let c = 0; c < fc; c++) {
          let crossings = 0;
          for (let cc = c + 1; cc < cols; cc++) {
            if (cycEdges.has(edgeKey(r * cols + cc, (r + 1) * cols + cc))) crossings++;
          }
          row[c] = crossings & 1;
        }
        return row;
      });
      for (const kr of corral) {
        const mySide = inside[kr.r][kr.c];
        if ((kr.side || 'I') === 'I' && !mySide) return false;
        if (kr.side === 'O' && mySide) return false;
        let vis = 1;
        for (const [dr, dc] of DIRS) {
          let rr = kr.r + dr, cc = kr.c + dc;
          while (rr >= 0 && rr < fr && cc >= 0 && cc < fc && inside[rr][cc] === mySide) {
            vis++;
            rr += dr; cc += dc;
          }
        }
        if (vis !== kr.n) return false;
      }
    }
    // Check Inside/Outside face clues independently via Jordan-curve ray-casting
    if (inout.length > 0) {
      for (const io of inout) {
        let crossings = 0;
        for (let cc = io.c + 1; cc < cols; cc++) {
          if (cycEdges.has(edgeKey(io.r * cols + cc, (io.r + 1) * cols + cc))) crossings++;
        }
        const inside = (crossings & 1) === 1;
        if ((io.side === 'I') !== inside) return false;
      }
    }
    // Check Myopia arrow clues independently by scanning orthogonal rays for closest loop segment
    if (myopia.length > 0) {
      const fr = rows - 1, fc = cols - 1;
      for (const my of myopia) {
        let minD = 1e9, gotMask = 0;
        const record = (bit, d) => {
          if (d < minD) { minD = d; gotMask = bit; }
          else if (d === minD && d < 1e9) gotMask |= bit;
        };
        let dU = 1e9;
        for (let s = 0; s <= my.r; s++) {
          const a = (my.r - s) * cols + my.c;
          if (cycEdges.has(edgeKey(a, a + 1))) { dU = s + 1; break; }
        }
        record(1, dU);
        let dR = 1e9;
        for (let s = 0; s < fc - my.c; s++) {
          const a = my.r * cols + (my.c + 1 + s);
          if (cycEdges.has(edgeKey(a, a + cols))) { dR = s + 1; break; }
        }
        record(2, dR);
        let dD = 1e9;
        for (let s = 0; s < fr - my.r; s++) {
          const a = (my.r + 1 + s) * cols + my.c;
          if (cycEdges.has(edgeKey(a, a + 1))) { dD = s + 1; break; }
        }
        record(4, dD);
        let dL = 1e9;
        for (let s = 0; s <= my.c; s++) {
          const a = my.r * cols + (my.c - s);
          if (cycEdges.has(edgeKey(a, a + cols))) { dL = s + 1; break; }
        }
        record(8, dL);
        if (minD >= 1e9 || gotMask !== my.mask) return false;
      }
    }
    if (bsBlocks.length > 0) {
      for (const blk of bsBlocks) {
        let used = 0;
        for (const ek of blk.bEdges) if (cycEdges.has(ek)) used++;
        if (used !== blk.n) return false;
      }
    }
    // Check Water Walk rules directly on the enumerated vertex cycle
    if (waterwalk.length > 0) {
      for (const cell of wwNums.keys()) {
        if (!visited[cell]) return false;
      }
      let wCount = 0;
      let firstW = -1;
      for (let k = 0; k < L; k++) {
        if (wwWater.has(path[k])) {
          wCount++;
          if (firstW < 0) firstW = k;
        }
      }
      if (wCount === L) return false; // all-water cycle has >= 4 consecutive water
      if (wCount === 0) {
        for (const n of wwNums.values()) if (n !== L) return false;
      } else {
        // Start at a Land cell immediately following a Water cell so every land/water run is contiguous
        let startIdx = -1;
        for (let k = 0; k < L; k++) {
          if (!wwWater.has(path[k]) && wwWater.has(path[(k - 1 + L) % L])) { startIdx = k; break; }
        }
        let rw = 0, rl = 0, need = 0;
        for (let step = 0; step <= L; step++) {
          const v = path[(startIdx + step) % L];
          if (wwWater.has(v)) {
            if (rl > 0) {
              if (need > 0 && rl !== need) return false;
              rl = 0; need = 0;
            }
            if (step < L) {
              rw++;
              if (rw > 2) return false;
            }
          } else {
            rw = 0;
            if (step < L) {
              rl++;
              const n = wwNums.get(v) || 0;
              if (n > 0) {
                if (need > 0 && need !== n) return false;
                need = n;
              }
            }
          }
        }
      }
    }
    // Check Mukkonn Enn clues independently: for each visited clue dot and each exit direction d,
    // if dirs[d] > 0, the straight arm leaving in direction d until the next 90° turn must equal dirs[d].
    if (mukkonnMap.size > 0) {
      const dirOf = (a, b) => {
        if (b === a - cols) return 0;
        if (b === a + 1) return 1;
        if (b === a + cols) return 2;
        return 3;
      };
      for (let k = 0; k < L; k++) {
        const dirs = mukkonnMap.get(path[k]);
        if (!dirs) continue;
        for (const step of [1, -1]) {
          const d0 = dirOf(path[k], path[(k + step + L) % L]);
          const want = dirs[d0];
          if (!want) continue;
          let len = 1;
          let idx = (k + step + L) % L;
          while (len < L) {
            const nxt = (idx + step + L) % L;
            if (dirOf(path[idx], path[nxt]) !== d0) break;
            len++;
            idx = nxt;
          }
          if (len !== want) return false;
        }
      }
    }
    // Check white and black rules along the cycle
    for (let k = 0; k < L; k++) {
      const cur = path[k];
      const t = clueType.get(cur);
      if (!t) continue;
      const p2 = path[(k - 2 + L) % L];
      const p1 = path[(k - 1 + L) % L];
      const n1 = path[(k + 1) % L];
      const n2 = path[(k + 2) % L];
      const turnHere = isTurn(p1, cur, n1, cols);
      const turnPrev = isTurn(p2, p1, cur, cols);
      const turnNext = isTurn(cur, n1, n2, cols);
      if (t === 'W') {
        if (turnHere) return false;
        if (!turnPrev && !turnNext) return false;
      } else if (t === 'B') {
        if (!turnHere) return false;
        if (turnPrev || turnNext) return false;
      } else if (t === 'G') {
        const okW = !turnHere && (turnPrev || turnNext);
        const okB = turnHere && !turnPrev && !turnNext;
        if (!okW && !okB) return false;
      }
    }
    return true;
  };

  for (let start = firstActive; start <= maxStart; start++) {
    if (voidSet.has(start)) continue;
    visited[start] = 1;
    path.push(start);
    const dfs = (cur) => {
      for (const nxt of adj[cur]) {
        if (nxt === start) {
          if (path.length >= 4 && checkCycle()) directedCount++;
        } else if (nxt > start && !visited[nxt]) {
          visited[nxt] = 1;
          path.push(nxt);
          dfs(nxt);
          path.pop();
          visited[nxt] = 0;
        }
      }
    };
    dfs(start);
    path.pop();
    visited[start] = 0;
  }

  // Every undirected cycle is traversed twice (clockwise and counterclockwise)
  return directedCount / 2;
}
