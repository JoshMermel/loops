// Stable colors for separate paths of the loop ("Color separate lines").
export const makeColorKeeper = (numEdges) => ({
  birth: new Int32Array(numEdges), pid: new Int32Array(numEdges), colorOfPid: new Map(), born: 0, nextPid: 1,
});

const USE = 0.5;
const REACH = 5;
const MERGE_SWITCH_MARGIN = 0.08;
const MERGE_CLASH_THRESHOLD = 0.25;
const MERGE_THIRD_GAIN = 0.20;
const MERGE_THIRD_RATIO = 0.45;
const kingDistance = (r1, c1, r2, c2) => Math.max(Math.abs(r1 - r2), Math.abs(c1 - c2));

export function assignPathColors(keeper, on, rootOf, palette, near) {
  const { birth, pid, colorOfPid } = keeper;
  const n = birth.length;
  for (let x = 0; x < n; x++) {
    if (on[x]) { if (!birth[x]) birth[x] = ++keeper.born; }
    else { birth[x] = 0; pid[x] = 0; }
  }
  const oldest = new Map();
  const pidsOf = near ? new Map() : null;
  for (let x = 0; x < n; x++) {
    if (!on[x]) continue;
    const r = rootOf(x);
    if (!oldest.has(r) || birth[x] < birth[oldest.get(r)]) oldest.set(r, x);
    if (pidsOf) {
      const p = pid[x];
      if (p && colorOfPid.has(p)) {
        let s = pidsOf.get(r);
        if (!s) { s = new Set(); pidsOf.set(r, s); }
        s.add(p);
      }
    }
  }
  const identity = new Map();
  const claimed = new Set();
  const fresh = [];
  const merged = [];
  for (const [r, x] of [...oldest.entries()].sort((p, q) => birth[p[1]] - birth[q[1]])) {
    const p = pid[x];
    if (p && colorOfPid.has(p) && !claimed.has(p)) {
      identity.set(r, p);
      claimed.add(p);
      if (pidsOf) {
        const ps = pidsOf.get(r);
        if (ps && ps.size >= 2) {
          const candColors = [colorOfPid.get(p)];
          for (const op of ps) {
            const oc = colorOfPid.get(op);
            if (!candColors.includes(oc)) candColors.push(oc);
          }
          merged.push({ r, p, candColors });
        }
      }
    } else fresh.push(r);
  }
  for (const p of [...colorOfPid.keys()]) if (!claimed.has(p)) colorOfPid.delete(p);
  const uses = new Array(palette).fill(0);
  for (const p of claimed) uses[colorOfPid.get(p)]++;
  const placed = new Map();
  if (near) for (const [r, p] of identity) placed.set(r, colorOfPid.get(p));
  const where = near && lineCells(on, rootOf, near);
  if (near && merged.length) {
    for (const { r, p, candColors } of merged) {
      const pen = penalties(r, placed, where, palette, near);
      const cA = candColors[0];
      let chosen = cA;
      // Tier 2: switch to another merging path's color if it clearly avoids a nearby clash
      for (let i = 1; i < candColors.length; i++) {
        const c = candColors[i];
        if (pen[c] < pen[chosen] - (chosen === cA ? MERGE_SWITCH_MARGIN : 1e-9)) chosen = c;
      }
      // Tier 3: if all merging colors still clash badly, pick a cleaner 3rd color from the palette
      const bestPen = pen[chosen];
      if (bestPen >= MERGE_CLASH_THRESHOLD) {
        uses[cA]--;
        let c3 = chosen;
        let bestScore = pen[c3] + 0.05 * uses[c3];
        for (let k = 0; k < palette; k++) {
          const score = pen[k] + 0.05 * uses[k];
          if (score < bestScore - 1e-9) { bestScore = score; c3 = k; }
        }
        uses[cA]++;
        if (pen[c3] <= bestPen - MERGE_THIRD_GAIN && pen[c3] <= bestPen * MERGE_THIRD_RATIO) {
          chosen = c3;
        }
      }
      if (chosen !== cA) {
        uses[cA]--; uses[chosen]++;
        colorOfPid.set(p, chosen);
        placed.set(r, chosen);
      }
    }
  }
  for (const r of fresh) {
    let c = 0;
    if (near) {
      const pen = penalties(r, placed, where, palette, near);
      for (let k = 1; k < palette; k++) if (USE * uses[k] + pen[k] < USE * uses[c] + pen[c] - 1e-9) c = k;
    } else {
      for (let k = 1; k < palette; k++) if (uses[k] < uses[c]) c = k;
    }
    const p = keeper.nextPid++;
    colorOfPid.set(p, c); uses[c]++; identity.set(r, p); placed.set(r, c);
  }
  const colorOf = new Map();
  for (const [r, p] of identity) colorOf.set(r, colorOfPid.get(p));
  for (let x = 0; x < n; x++) if (on[x]) pid[x] = identity.get(rootOf(x));
  return colorOf;
}

function lineCells(on, rootOf, near) {
  const { cols } = near, out = new Map();
  for (let x = 0; x < on.length; x++) {
    if (!on[x]) continue;
    const a = x >> 1, b = (x & 1) ? a + cols : a + 1;
    const r = rootOf(x);
    if (!out.has(r)) out.set(r, []);
    out.get(r).push((a / cols) | 0, a % cols, (b / cols) | 0, b % cols);
  }
  return out;
}

function penalties(r, placed, where, palette, near) {
  const pen = new Array(palette).fill(0), mine = where.get(r);
  for (const [o, color] of placed) {
    if (o === r) continue;
    const theirs = where.get(o);
    let d = Infinity;
    for (let i = 0; i < mine.length && d > 1; i += 2) {
      for (let j = 0; j < theirs.length; j += 2) {
        const e = kingDistance(mine[i], mine[i + 1], theirs[j], theirs[j + 1]);
        if (e < d) { d = e; if (d <= 1) break; }
      }
    }
    if (d > REACH) continue;
    const w = 1 / (d * d);
    for (let k = 0; k < palette; k++) pen[k] += w * near.alike(k, color);
  }
  return pen;
}
