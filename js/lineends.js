// Find the other end of a plain open path starting from `cell`, for hover rings in js/board.js.
export function otherEnd(P, edges, cell) {
  const next = (i, from) => {
    const out = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d], j = P.nb[i * 4 + d];
      if (x >= 0 && edges[x] === 1 && j !== from) out.push(j);
    }
    return out;
  };
  let from = -1, at = cell;
  for (let steps = 0; steps <= P.N; steps++) {
    const ahead = next(at, from);
    if (ahead.length > 1) return -1;
    if (ahead.length === 0) return at === cell ? -1 : at;
    from = at; at = ahead[0];
  }
  return -1;
}

/**
 * The intersections of a single closed loop in order around the cycle (for the post-solve wave animation in js/board.js).
 * Starts at `startCell` when it lies on the loop, else the first intersection on the loop.
 * Returns [] if the drawn segments (`edges[x] === 1`) do not form one simple closed cycle.
 */
export function loopOrder(P, edges, startCell = -1) {
  const deg = new Uint8Array(P.N);
  let total = 0, first = -1;
  for (let x = 0; x < P.numEdges; x++) {
    if (edges[x] !== 1) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a < 0) return [];
    deg[a]++; deg[b]++;
  }
  for (let i = 0; i < P.N; i++) {
    if (deg[i] === 0) continue;
    if (deg[i] !== 2) return [];
    total++;
    if (first < 0) first = i;
  }
  if (total === 0) return [];
  const start = startCell >= 0 && startCell < P.N && deg[startCell] === 2 ? startCell : first;
  const order = [start];
  let prev = -1, cur = start;
  while (order.length <= total) {
    let next = -1;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[cur * 4 + d], j = P.nb[cur * 4 + d];
      if (x >= 0 && edges[x] === 1 && j !== prev) { next = j; break; }
    }
    if (next < 0) return [];
    if (next === start) {
      if (order.length !== total) return [];
      if (P.hasNagareru && P.nagareruTrans) {
        const L = order.length;
        const stepDir = (a, b) => {
          const diff = b - a;
          if (diff === -P.cols) return 0;
          if (diff === 1) return 1;
          if (diff === P.cols) return 2;
          return 3;
        };
        let fwdOk = true;
        for (let k = 0; k < L; k++) {
          const prevC = order[(k - 1 + L) % L], curC = order[k], nxtC = order[(k + 1) % L];
          const inD = stepDir(prevC, curC), outD = stepDir(curC, nxtC);
          if ((P.nagareruTrans[curC] & (1 << (inD * 4 + outD))) === 0) { fwdOk = false; break; }
        }
        if (!fwdOk) {
          // Preserve start cell order[0], reverse cycle traversal to match Nagareru flow
          for (let i = 1, j = L - 1; i < j; i++, j--) {
            const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
          }
        }
      }
      return order;
    }
    order.push(next);
    prev = cur; cur = next;
  }
  return [];
}
