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
- **Rule ordering:** `closure()` drains `free: true` bookkeeping rules first, then `HUMAN_ORDER` scans non-free, non-virtual rules by `weight` ascending (tie-breaking by `RULES` index, which follows `VARIANTS_CANONICAL`). Above `IMAGINE_AFTER = 58`, `imagine.js` competes dynamically as `imagineLocal` (60–63, Hard), `imagineTrace` (70–79, Hard), or `imagineChain` (≥80, Expert).
- **Intentional ladder design notes:**
  - **Pair lookahead rules (`slitherPair`, `blockPair`, `geradePair`, `midPair`, `shingokiPair`, `balancePair`) intentionally sit at Hard `w=42` after `faceSlither` (`w=30`):** even though they span only two clues visually, spotting pair lookahead feels harder to players than direct shading (decided in `5485e51`).
  - **`noDoc` defensive rules:** A few `RULES` entries carry an explicit `noDoc` reason (e.g. `slitherBlackCorner`) because cheaper rules currently resolve all shipped corpus positions before they fire; they are kept as sound fallbacks for custom/edge positions (and rare hybrid rules like `slither3Gerade2` fire only on specific hybrid books, so always check the full corpus rather than a small sample).

---

## 3. Variant Registry & Where Variants Wire In

[`js/variants/index.js`](../js/variants/index.js) exports two frozen arrays:
- **`VARIANTS`** (priority order: `corral`, `castlewall`, `midloop`, `slitherlink`, `vslither`, `inout`, `myopia`, `geradeweg`, `shingoki`, `balance`, `regionVisits`, `detour`, `blockslither`, `dotchi`, `waterwalk`, `mukkonn`, `maxiloop`, `switchback`, `innieoutie`, `turncoat`, `corridorelbow`): used for solving-guide links and hint clue-label precedence.
- **`VARIANTS_CANONICAL`** (canonical order: `slitherlink`, `midloop`, `castlewall`, `corral`, `inout`, `myopia`, `geradeweg`, `shingoki`, `balance`, `regionVisits`, `detour`, `blockslither`, `dotchi`, `waterwalk`, `vslither`, `mukkonn`, `maxiloop`, `switchback`, `innieoutie`, `turncoat`, `corridorelbow`): used for CSV serialization, `symmetryKey`, `RULES` registration tie-breaks, and `tools/audit_books.mjs`.

Every variant separates startup core/display/propagation (`js/variants/<id>.js`) from worker-only human rules, explainers, parity copy, and lookahead helpers (`js/variants/<id>_rules.js`), merged via [`js/variants/rules_index.js`](../js/variants/rules_index.js) (`VARIANTS_WITH_RULES`) so initial page load never fetches or parses solver/explainer code (guarded by `tests/variants.test.mjs`).

### Variant Wiring Checklist
Registering a descriptor in [`js/variants/index.js`](../js/variants/index.js) and its companion rules bundle in [`js/variants/rules_index.js`](../js/variants/rules_index.js) wires CSV I/O, symmetry, rotation, `RULES` inclusion, hints, board/print/doc rendering, Help modal, and auditing. Adding a new variant still requires wiring these explicit locations (enforced by `tests/variants.test.mjs`):
1. [`js/variants/index.js`](../js/variants/index.js): register the descriptor in both `VARIANTS` and `VARIANTS_CANONICAL` (and implement `occupiesVoidCell(P, u)` if the variant uses void-backed cells).
2. [`js/logic.js`](../js/logic.js): wire hot-path CSR edge-wakeups / typed-array worklists in `propagate()` and `solve()`.
3. [`js/imagine.js`](../js/imagine.js): wire `isFrontierEdge` and any variant step/contradiction fast paths.
4. [`js/generator.js`](../js/generator.js): add generator dispatch entries in `STYLE_DISPATCH` pointing to `js/gen/*.js`.
5. [`sw.js`](../sw.js) & [`tools/catalog.mjs`](../tools/catalog.mjs): add new browser modules to `APP_SHELL` (then run `node tools/stamp_sw.mjs`) and register book/pool recipes.

---

## 4. Browser Runtime Control Flow

1. **Startup & book loading:** [`js/main.js`](../js/main.js) loads `data/manifest.json`, restores custom CSVs via [`js/storage.js`](../js/storage.js), wires [`js/board.js`](../js/board.js), [`js/modals.js`](../js/modals.js), [`js/offline_ui.js`](../js/offline_ui.js), and opens the selected puzzle.
2. **Canonical vs screen orientation:** [`js/rotate.js`](../js/rotate.js) rotates tall boards 90° CW on landscape screens (`chooseLayout`, `rotatePuzzleCW`). [`js/session.js`](../js/session.js) always persists marks in **canonical (unrotated) orientation** keyed by `puzzleHash`, rotating them on load/save.
3. **Input → Auto-marks → Render:** `Board` delegates hit-testing to [`js/board_geom.js`](../js/board_geom.js) and pointer drags to [`js/drag.js`](../js/drag.js), emitting callbacks to `main.js`. `main.js` mutates `state.marks`, runs `reconcileAuto()` ([`js/marks.js`](../js/marks.js)), schedules the red-error grace timer ([`js/grace.js`](../js/grace.js)), saves via `session.js`, and calls `analyseBoard()` (`clues.js` + `earlyLoopEdges` + `trappedFullCells`) → `board.render()`.
4. **Offline cache:** [`sw.js`](../sw.js) is opt-in (toggled in Settings via `offline_ui.js`), using an atomic content-hashed `APP_CACHE` (`tools/stamp_sw.mjs`) for app shell assets and stale-while-revalidate `BOOK_CACHE` for `data/*.csv`.
5. **Optional cloud sync:** [`js/sync.js`](../js/sync.js) uses Firebase Auth (Google) + Firestore (`loops_users/{uid}`, project `multiverse-star-battle`) pinned to SDK `13.5.1` with SRI hashes. The SDK is lazy-loaded only on Sign-in click or when `loops_owner` shows a returning signed-in browser (zero third-party requests for signed-out visitors). Only solved puzzle hashes, version-tagged book counts, and `clearedAt` sync — in-progress marks stay local.

---

## 5. Generator & CLI `tools/` Pipeline

- **Generation (`js/generator.js` → `js/gen/*.js`):** Pure-JS solution-first generators (`core.js` shared loop samplers + per-family generators) with no DOM dependencies — shared between Node CLI tools (`tools/`) and the browser custom-puzzle builder worker (`js/genworker.js` / `js/builder_ui.js`, hence included in `sw.js` `APP_SHELL`).
- **Primary book pipeline:**
  1. [`tools/catalog.mjs`](../tools/catalog.mjs): Single source of truth (`MANIFEST_META`, `BOOK_RECIPES`, `POOL_JOBS`).
  2. [`tools/fill_pools.mjs`](../tools/fill_pools.mjs): Resumable, parallel pool builder writing to gitignored `tools/library/*.csv`.
  3. [`tools/build_all_books.mjs`](../tools/build_all_books.mjs): Assembles `data/<id>.csv` and `data/manifest.json` with cross-book `symmetryKey` deduplication.
  4. [`tools/audit_books.mjs`](../tools/audit_books.mjs): Independent solver + uniqueness + `--rate` verification.
  5. [`tools/stamp_sw.mjs`](../tools/stamp_sw.mjs): Updates `SHELL_VERSION` in `sw.js` after any browser asset edit (`--check` in CI and tests).
- **Pool persistence warning:** `tools/library/` is gitignored local state and generators are deadline-based (`Date.now() < deadline`), so the same `--seed` does not reproduce an identical pool. Run `npm run backup-pools` (`node tools/backup_pools.mjs [--out <path>]`) periodically to archive `tools/library/` outside the repo.
- **Generator & book-building specifics:**
  - **Hybrid & 2-flavor mix stratification:** For 2-flavor clue genres (e.g. white/black circles) and pairwise hybrids between top-level genres, wire `mixRatioOf` (`tools/build_book.mjs`) + `mixPalette` (`PAL_*`) + `stratifyMix: true` before filling 500-puzzle pools. For hybrids with asymmetric clue strength, use live ratio-tracking interleaved pruning (and Bresenham-interleaved Pass 2, as in `js/gen/vertex_hybrids.js`), give pools ~40% slack (`[70, 280, 280, 70]`), and verify final `lo / mid / hi` bucket counts.
  - **Castle Wall placement rules:** `tools/audit_books.mjs` forbids exterior White/Gray tiles, unnumbered exterior Black tiles, and zero-length arrow rays. Pure unnumbered Castle Wall (zero arrows) was probed and does not scale past 8×8 Beginner.
- **Maintenance & docs:** `tools/generate.mjs` (single-book CLI), `tools/build_book.mjs` (single book, with missing/short/shrink guards unless `--allow-short`), `tools/rescore.mjs` (refresh CSV scores after `rating.js` edits; `--verify` proves exact `solve()` uniqueness, cross-book duplicates, and manifest counts before writing), `tools/rate_puzzles.mjs` (inspect rule steps), `tools/blindspots.mjs` (local window blind-spot analyzer for `imagineChain`/`tryEdge`), and the doc pipeline (`tools/how_to_examples.mjs` → `tools/render_how_to_images.mjs` → `tools/build_how_to_solve.mjs`).
- **Rendering PNG artwork from SVG** (`og-image.png`, `apple-touch-icon.png`): use headless Chrome rather than ImageMagick (whose MSVG renderer drops strokes):
  ```bash
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --disable-gpu --screenshot=og-image.png --window-size=1200,630 "file://$(pwd)/og-image.svg"
  ```
