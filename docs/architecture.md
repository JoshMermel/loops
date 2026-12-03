# Loops Architecture & Onboarding Guide

A concise map of how the **Loops** codebase fits together — from grid coordinates and the variant registry to the exact solver, human-style scorer, browser UI, and CLI book pipeline.

## 1. Coordinate Grids & State Encodings

Every compiled puzzle `P = compile(raw)` mixes three orthogonal grids on the same board:

| Grid | Dimensions | Indexing | What lives here |
| --- | --- | --- | --- |
| **Vertex (intersection)** | `rows × cols` (`N = rows * cols`) | `i = r * cols + c`, dirs `0=U, 1=R, 2=D, 3=L` | Masyu circles (`P.clue` / `P.clueCells`), `P.isVoid`, `P.castle`, adjacency `P.nb`, `P.ed`, `P.step2`, `P.ed2` |
| **Edge (segment)** | `numEdges = 2 * N` | `2*i` = right edge `(r,c)↔(r,c+1)`, `2*i+1` = bottom edge `(r,c)↔(r+1,c)` | `P.edgeA[x]` / `P.edgeB[x]` (`< 0` if out-of-bounds or void-incident), `P.givenE[x]`, Mid-loop `MH`/`MV` |
| **Dual face (square)** | `(rows - 1) × (cols - 1)` (`F = fr * fc`) | `f = r * fc + c`, plus virtual exterior `EXT = F` | `P.slither`, `P.corral`, `P.inout`, `P.myopia`, void topology (`P.faceExterior`, `P.faceHoleId`, `P.faceRep`, `P.holeList`) |

### Subtle Naming Gotchas
- **`P.clues` / `P.clue` / `P.clueCells` are Masyu-only** (`W` / `B` / `G` intersection circles), not Slitherlink/Corral/etc. clues.
- **`P.isVoid[i]` covers all non-traversable vertices**: plain Swiss-cheese cutouts, Castle Wall blocks, and void-backed Inside/Outside rooms. Use `isPlainVoidCell(P, i)` from [`js/constants.js`](../js/constants.js) when you need plain cutouts only.
- **UI `marks` vs solver `st` vs raw `givens`:**
  - Solver state `st`: `st.e[x]` (`E_UNKNOWN=0`, `E_ON=1`, `E_OFF=2`), `st.cell[i]` (`UNKNOWN=0`, `OFF=1`, `LOOP=2`), `st.clue[i]` (`NONE=0`, `WHITE=1`, `BLACK=2`, `GRAY=3`).
  - UI `marks` ([`js/session.js`](../js/session.js)): `edges[x]` (`0` blank, `1` line, `2` cross `✕`), `faces[f]` (`0` blank, `1` Inside, `2` Outside), and `grays[k]` (`0` unlabeled, `1` `WHITE`, `2` `BLACK`) **indexed by `k = P.grayAt[cell]`** rather than by vertex index.
  - Raw `P.givens` entries use `v: 0 | 1`, whereas compiled `P.givenE[x]` stores `0` (none), `E_ON = 1`, or `E_OFF = 2`.

---

## 2. Solver, Scorer & Hint Pipeline

```text
CSV / raw puzzle
  └─► js/logic.js: compile(), initialState(), propagate(), solve(), isSolved()
        │             (exact uniqueness solver; brute-force tested in tests/reference_solver.mjs)
        ▼
  js/rating.js: RULES -> HUMAN_ORDER -> closure() -> nextSteps() -> rate()
        ├── js/variants/*.js   (per-variant rules, propagators, & explainers)
        ├── js/faceparity.js   (dual-face Inside/Outside union-find & Tarjan bottlenecks)
        └── js/imagine.js      (bounded hypothesis lookahead + ablation chain pruning)
        │
        ▼
  js/explain.js + js/hintstep.js
        └─► turns { rule, sets, info } into sentences, highlight roles, ghost marks, & chains
```

- **No undo stack in the solver:** `solve()` in [`js/logic.js`](../js/logic.js) branches via `cloneState(st)`. Inside `propagate()`, deductions mutate typed arrays directly via `setCell` / `setEdge` / `setGray`. In [`js/rating.js`](../js/rating.js), human rules return `{ sets: [['e'|'c'|'g', idx, val], ...], info }`, applied via `applySets()` in [`js/topology.js`](../js/topology.js).
- **Rule ordering:** `closure()` drains `free: true` bookkeeping rules first, then `HUMAN_ORDER` scans non-free, non-virtual rules by `weight` ascending (tie-breaking by `RULES` index, which follows `VARIANTS_CANONICAL`). Above `IMAGINE_AFTER = 20`, `imagine.js` competes dynamically as `imagineLocal` (22–28), `imagineTrace` (36–75), or `imagineChain` (≥80).

---

## 3. Variant Registry & Where Variants Wire In

[`js/variants/index.js`](../js/variants/index.js) exports two frozen arrays:
- **`VARIANTS`** (priority order: `corral`, `castlewall`, `midloop`, `slitherlink`, `inout`, `myopia`): used for solving-guide links and hint clue-label precedence.
- **`VARIANTS_CANONICAL`** (canonical order: `slitherlink`, `midloop`, `castlewall`, `corral`, `inout`, `myopia`): used for CSV serialization, `symmetryKey`, `RULES` registration tie-breaks, and `tools/audit_books.mjs`.

Registering a descriptor in `js/variants/index.js` automatically wires CSV I/O, symmetry, rotation, `RULES` inclusion, hints, board/print/doc rendering, Help modal, and auditing. Three hot-path / dispatch locations still list variants explicitly for performance or generation routing:
1. [`js/logic.js`](../js/logic.js) (`propagate()` CSR edge-wakeups and typed-array worklists)
2. [`js/imagine.js`](../js/imagine.js) (`isFrontierEdge` and variant step/contradiction fast paths)
3. [`js/generator.js`](../js/generator.js) (`STYLE_DISPATCH` to `js/gen/*.js`)

---

## 4. Browser Runtime Control Flow

1. **Startup & book loading:** [`js/main.js`](../js/main.js) loads `data/manifest.json`, restores custom CSVs via [`js/storage.js`](../js/storage.js), wires [`js/board.js`](../js/board.js), [`js/modals.js`](../js/modals.js), [`js/offline_ui.js`](../js/offline_ui.js), and opens the selected puzzle.
2. **Canonical vs screen orientation:** [`js/rotate.js`](../js/rotate.js) rotates tall boards 90° CW on landscape screens (`chooseLayout`, `rotatePuzzleCW`). [`js/session.js`](../js/session.js) always persists marks in **canonical (unrotated) orientation** keyed by `puzzleHash`, rotating them on load/save.
3. **Input → Auto-marks → Render:** `Board` delegates hit-testing to [`js/board_geom.js`](../js/board_geom.js) and pointer drags to [`js/drag.js`](../js/drag.js), emitting callbacks to `main.js`. `main.js` mutates `state.marks`, runs `reconcileAuto()` ([`js/marks.js`](../js/marks.js)), schedules the red-error grace timer ([`js/grace.js`](../js/grace.js)), saves via `session.js`, and calls `analyseBoard()` (`clues.js` + `earlyLoopEdges` + `trappedFullCells`) → `board.render()`.
4. **Offline cache:** [`sw.js`](../sw.js) is opt-in (toggled in Settings via `offline_ui.js`), using an atomic content-hashed `APP_CACHE` (`tools/stamp_sw.mjs`) for app shell assets and stale-while-revalidate `BOOK_CACHE` for `data/*.csv`.

---

## 5. Generator & CLI `tools/` Pipeline

- **Generation (`js/generator.js` → `js/gen/*.js`):** Node-only solution-first generators (`core.js` shared loop samplers + per-family generators).
- **Primary book pipeline:**
  1. [`tools/catalog.mjs`](../tools/catalog.mjs): Single source of truth (`MANIFEST_META`, `BOOK_RECIPES`, `POOL_JOBS`).
  2. [`tools/fill_pools.mjs`](../tools/fill_pools.mjs): Resumable, parallel pool builder writing to gitignored `tools/library/*.csv`.
  3. [`tools/build_all_books.mjs`](../tools/build_all_books.mjs): Assembles `data/<id>.csv` and `data/manifest.json` with cross-book `symmetryKey` deduplication.
  4. [`tools/audit_books.mjs`](../tools/audit_books.mjs): Independent solver + uniqueness + `--rate` verification.
  5. [`tools/stamp_sw.mjs`](../tools/stamp_sw.mjs): Updates `SHELL_VERSION` in `sw.js` after any browser asset edit (`--check` in tests).
- **Maintenance & docs:** `tools/generate.mjs` (single-book CLI), `tools/overnight.mjs` (timed chunks), `tools/build_book.mjs` (single book), `tools/rescore.mjs` (refresh CSV scores after `rating.js` edits), `tools/rate_puzzles.mjs` (inspect rule steps), and the doc pipeline (`tools/how_to_examples.mjs` → `tools/render_how_to_images.mjs` → `tools/build_how_to_solve.mjs`).
