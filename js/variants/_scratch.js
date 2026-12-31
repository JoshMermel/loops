// Zero-GC reusable scratch utilities for hot solver/rule loops (worker & core safe).

/**
 * Reusable generation-stamped integer set backed by an Int32Array.
 * Replaces per-call `new Set()` over vertex/edge/region indices with O(1) reset and zero allocations.
 */
export function createStampSet() {
  let buf = new Int32Array(0);
  let gen = 0;
  return {
    /** Start a new empty set supporting indices `0..size - 1`. Returns the active stamp. */
    next(size) {
      if (buf.length < size) buf = new Int32Array(Math.max(size, buf.length * 2, 64));
      if (++gen >= 0x7fffffff) { buf.fill(0); gen = 1; }
      return gen;
    },
    has(idx) { return buf[idx] === gen; },
    add(idx) { buf[idx] = gen; },
    /** Returns true if `idx` was already present; otherwise inserts `idx` and returns false. */
    testAndAdd(idx) {
      if (buf[idx] === gen) return true;
      buf[idx] = gen;
      return false;
    },
    get raw() { return buf; },
    get stamp() { return gen; },
  };
}

/**
 * Monotonic generation counter for guarding module-level scratch buffers cached on `opts.stepCache`.
 * Prevents stale reads when nested `imagine` or `tryEdge` calls overwrite shared scratch on a cloned state.
 */
export function createGenGuard() {
  let gen = 0;
  return {
    bump() {
      if (++gen >= 0x7fffffff) gen = 1;
      return gen;
    },
    get current() { return gen; },
  };
}
