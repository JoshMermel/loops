# Loops

**Play online:** <https://joshmermelstein.com/loops/> · **[How to solve (illustrated guide)](https://joshmermelstein.com/loops/docs/how_to_solve.html)**

A browser game and puzzle toolkit for **single-loop logic puzzles** (**Masyu**, **Slitherlink**, **Mid-loop**, **Castle Wall**, **Corral**, **Geradeweg**, **Shingoki**, **Balance Loop**, **Simple Loop**, **Labs**, and cross-family **Hybrids**), built in the same puzzle-toolkit pattern as `yajilin`, `polyomino-panel`, and `multiverse-star-battle`: an exact uniqueness solver cross-checked against a brute-force reference, a human-style rule scorer, self-explaining hints, a solution-first generator, verified books, and a zero-build static HTML/CSS/ES-modules GUI.

**Rules:** draw **one single closed loop** along the grid lines orthogonally with no crossings or branches, satisfying every clue family on the board:

- **White circle (○):** the loop goes **straight through** it, and must **turn 90°** at least once at the immediately adjacent intersections along the loop.
- **Black circle (●):** the loop **turns 90°** at it, and must go **straight through** both immediately adjacent intersections along the loop (at least two segments straight in each direction).
- **Gray circle:** secretly either white or black — the loop must visit it and satisfy either rule. Tap a gray circle in the app to label it white or black as a note (optional).
- **Simple Loop:** the loop must visit **every** intersection dot on the grid (guided by permanent given lines, given walls, or both — or combined with Masyu / Slitherlink / Mid-loop / Castle Wall / Corral / Myopia in Hybrids).
- **Swiss cheese:** cutout holes (`X`) cannot be entered; each enclosed interior hole acts as one Inside/Outside region (tap anywhere in a hole to shade it).
- **Slitherlink & Hybrids:** each numbered square (`0–3`) tells how many of its four sides belong to the single closed loop (**Block Slitherlink** extends this to merged polyomino tiles — Jigsaw, Pentominoes, and Monoliths — where the loop cannot cut through a tile and each number counts unit border segments around it). In **Hybrids** books, two loop rule sets share one loop (`Masyu`, `Slitherlink`, `Mid-loop`, `Castle Wall`, `Corral`, `Myopia`, and `Simple Loop` in pairs), and every puzzle is verified to require both.
- **Mid-loop:** the loop must pass straight through every teal dot at the exact midpoint of its straight segment (dots on intersections sit on even-length runs; dots on segment midpoints sit on odd-length runs).
- **Castle Wall:** blocked wall tiles cannot be entered — **white** walls lie inside the loop, **black** walls lie outside, **gray** walls may lie on either side, and each numbered arrow counts the total parallel loop segments in that direction to the board edge.
- **Corral** *(also known as Bag / Cave)*: every circled number lies strictly **inside** the loop and counts the total inside squares visible orthogonally in all four directions (including itself) up to the loop fence.
- **Myopia** *(Arrows, in Labs)*: arrows inside squares point toward the closest orthogonal loop segment(s).
- **Geradeweg** *(Straight Path)*: every rounded square number lies on the loop and gives the exact length of its straight segment (if turning 90° at the square, **both** orthogonal arms must have that length).
- **Shingoki**: the loop goes **straight through white** numbered diamonds and **turns 90° at dark** numbered diamonds, with each number equal to the **sum of its two straight arms**.
- **Balance Loop**: the loop visits every hexagon (straight or turning 90°), with **equal** straight arm lengths at **white** hexagons and **unequal** arm lengths at **dark** hexagons; any number gives the **sum of both arms**.
- **Entry-Exit & Double Back** *(under Simple Loop)*: thick region borders divide the grid into rooms and the loop visits every dot (Simple Loop), entering and exiting every room **exactly once** (Entry-Exit, 2 border crossings) or **exactly twice** (Double Back, 4 border crossings).
- **Detour** *(under Simple Loop)*: thick region borders divide the grid into rooms and the loop visits every dot (Simple Loop); each corner number counts the exact number of **90° turns** the loop makes at dots inside that room.
- **Inside/Outside** *(Uchisoto, created by Naoki Inaba, under Simple Loop)*: shaded squares (`FI` / `FO`) are fixed strictly inside or strictly outside the loop.
- Empty intersections may or may not be on the loop (except in **Simple Loop** books and hybrids).

## Status

| Part | State |
| --- | --- |
| Exact solver / uniqueness counter (`js/logic.js`, `js/variants/`) | done: modular single-loop engine with worklist-driven incremental `propagate()` and CSR edge-clue wakeups, direct cycle tracing, mystery gray-circle resolution (`W`/`B`/`G`), Simple Loop mode (`simple`), permanent given lines/walls (`H1`/`H0`/`V1`/`V0`), cutout voids (`X`), Slitherlink (`S0`–`S3`), Mid-loop (`MC`/`MH`/`MV`), Castle Wall (`CW`/`CB`/`CG` + optional arrows), Corral (`K<n>`), Geradeweg (`G<n>`), Shingoki (`SW`/`SB`/`SG<n>`), Balance Loop (`BW`/`BB<n>`), Entry-Exit / Double Back (`RV`), Detour (`DT`), Inside/Outside (`FI`/`FO`), and Myopia (`A[U][R][D][L]`), cross-checked against a brute-force reference (`tests/reference_solver.mjs`) |
| Human-style scorer (`js/rating.js`, `js/faceparity.js`, `js/imagine.js`, `js/variants/`) | done: multi-tier rule ladder across Beginner, Medium, Hard, and Expert covering core loop topology, gray-circle deductions, checkerboard parity (`checkerPocket`/`checkerParity`), dual-face parity across interior holes & exterior cutouts, uniqueness-based `symmetry`, bounded lookahead (`imagineLocal`/`imagineTrace`/`imagineChain`), and dedicated rule sets for every puzzle family and cross-family hybrid (all documented in [`docs/how_to_solve.md`](docs/how_to_solve.md)); soundness-tested against exact solutions and `data/armory.csv` |
| Hint button (`js/explain.js`, `js/hintstep.js`) | done: two-press progressive hints with Settings toggle for immediate full hints (first press highlights where to look without spoiling the move; second press replays the scorer's next step, explains imagined chains step by step, and draws ghost edge/gray-label marks, face highlights, and dashed chains; further presses cycle alternate firings); tested end-to-end across all puzzle families, hybrids, and `data/armory.csv` |
| Generator (`js/generator.js`, `js/gen/`, `tools/fill_pools.mjs`) | done: solution-first loop & clue generators (shared between Node CLI scripts and the browser custom-puzzle builder worker), verified by complete search; supports `--size`, `--seed`, `--budget`, `--style`, `--layout`, `--min-fill`, `--tier`, `--max-tier`, `--keep` |
| Corpus and books (`tools/library/`, `tools/build_book.mjs`, `tools/build_all_books.mjs`, `tools/audit_books.mjs`) | 276 visible books (**117,115 audited puzzles**) across 11 top-level sections: **Start here** (Beginner intros for `Masyu`, `Slitherlink`, `Mid-loop`, `Castle Wall`, `Corral`, `Geradeweg`, `Shingoki`, `Balance Loop`, and `Simple Loop`, 100 each); **Masyu** (`Classic` across 5 sizes `8×8`–`16×24`, 2,000–2,010 per size; `Bonus`: `Gray circles`, `All gray`, `Swiss cheese (10×10)`, `All white`, `All black`, `Cookie`, `Skyscraper`, `Symmetry`, `Patterns`, `Stuck endgames`); **Slitherlink** (`Classic` across 5 sizes `7×7`, `10×10`, `12×12`, `10×16`, `16×24` × 4 difficulties = 20 books × 500; `Sheep & Wolves` across 4 sizes `7×7`, `10×10`, `12×12`, `10×16`; `Block Slitherlink`: `Intro (5×5–6×6)`, `Jigsaw (7×7)`, `Jigsaw (10×10)`, `Pentominoes (6×10)`, `Monolith 3×3 (7×7)`, `Quad Monolith (12×12)`; `Bonus`: `Swiss cheese`, `Skyscraper`, `Symmetry`, `All 3s`, `No 3s`, `Odd only`, & `Patterns` tasting books, `Stuck endgames`); **Mid-loop** (`Classic` across 4 sizes `7×7`, `10×10`, `12×12`, `10×16` × 4 difficulties = 16 books × 500; `Bonus`: `All even`, `All odd`, `Swiss cheese`, `Skyscraper`, `Symmetry`, `Stuck endgames`); **Castle Wall** (`Classic` across 4 sizes `7×7`, `10×10`, `12×12`, `10×16` × 4 difficulties = 16 books × 500; `Bonus`: `All gray`, `All white`, `All black`, `Skyscraper`, `Symmetry`, `Patterns` tasting book, `Stuck endgames`); **Corral** (`Classic` across 4 sizes `7×7`, `10×10`, `12×12`, `10×16` × 4 difficulties = 16 books × 500; `Bonus`: `Outside only`, `Inside & Outside`, `Gray mixed`, `All gray`, `Skyscraper`, `Symmetry`, `Patterns` tasting book, `Stuck endgames`); **Geradeweg** (`Classic` across 4 sizes `8×8`, `10×10`, `12×12`, `10×16` × 4 difficulties = 16 books × 500; `Bonus`: `Skyscraper`, `Symmetry`, `Patterns` tasting book, `Stuck endgames`); **Shingoki** (`Classic` across 4 sizes `8×8`, `10×10`, `12×12`, `10×16` × 4 difficulties = 16 books × 500; `Bonus`: `All white`, `All black`, `Skyscraper`, `Symmetry`, plus `Gray mixed`, `All gray`, & `Patterns` 24-puzzle tasting books, `Stuck endgames`); **Balance Loop** (`Classic` across 4 sizes `8×8`, `10×10`, `12×12`, `10×16` × 4 difficulties = 16 books × 500; `Bonus`: `Skyscraper`, `Symmetry`, plus `Unnumbered`, `All white`, `All black`, & `Patterns` 24-puzzle tasting books, `Stuck endgames`); **Simple Loop** (`Classic`: `Given lines`, `Given walls`, `Lines & walls`; `Uchisoto`: `Intro`, `8×8`; `Entry-Exit`: `Intro`, `8×8`; `Double Back`: `Intro`, `8×8`; `Detour`: `Intro`, `8×8`; `Bonus`: `Swiss cheese`, `Symmetry`, `Stuck endgames`); **Hybrids** nested under every top-level family covering all 36 genre pairs (36×500 necessity-verified Classic hybrid books); **Labs** (`Myopia`, `Dotchi-Loop`, `Water Walk`, `Vertex Slitherlink`, `Mukkonn Enn`, & `Maxi Loop`: each with an `Intro` + `7×7`/`8×8` book, plus `Ties only` `Myopia`); and hidden `armory` |
| Browser GUI (`index.html`, `style.css`, `js/board.js`, `js/main.js`, `js/rotate.js`, `js/storage.js`, `js/offline.js`, `sw.js`) | playable: intersection-grid edge controls (tap segment to cycle empty/line/✕, drag to draw/erase loop, right-click/drag for ✕, tap/right-click square center or anywhere inside a cutout hole to shade Inside/Outside, tap/right-click gray circles for 0° checkerboard white/black labels with auto-labeling, locked permanent given lines & walls + full-board trapped-dot highlights, exact rounded board silhouettes for shaped boards), auto-rotation + manual `↻ Turn` for tall boards, undo/redo, localStorage saves by canonical puzzle hash + JSON progress export/import & IndexedDB large-CSV persistence, "Correct so far?", Hint (with Two-step hints toggle), Book picker modal, Browse grid, dark mode, line-color palettes, locked Auto-X and Auto-Shade modes, opt-in **Offline play** service worker (`sw.js` + `manifest.webmanifest`), `?book=<id>&puzzle=N` deep links |
| Printing (`js/print.js`, Settings → Print puzzles) | done: fixed black-and-white SVG booklet for any range (`1-10, 15`), optional answer key, laid out by cell size for A4 and Letter, every page header linking to the site |
| Docs (`docs/how_to_solve.md`, `docs/how_to_solve.html`, `docs/architecture.md`) | solving guide generated from `js/rating.js` with `armory` illustrations, plus a codebase architecture & data-model overview |

## Run

Plain static HTML/CSS/ES modules, no build step:

```bash
python3 -m http.server 8766
```

Then open <http://localhost:8766> (deep-link example: `http://localhost:8766/index.html?book=masyu-8x8-beginner&puzzle=1`).

Run the full test suite and linter:

```bash
npm test
npm run lint
```

### Toolkit commands

```bash
# Generate puzzles into a pool in tools/library/ (COLSxROWS)
node tools/generate.mjs --size 8x8 --count 10 --seed 1 --budget 60 --style balanced --tier any

# Fill pools in parallel (groups: core | giants | bonus | bonus-cookie | bonus-gray | full-board | swiss | slither | midloop | variants-token | intro-extra | bonus-patterns | bonus-finales | all)
node tools/fill_pools.mjs --only core
node tools/fill_pools.mjs --only giants
node tools/build_all_books.mjs
node tools/audit_books.mjs --all

# Long unattended generation runs (resumable chunks)
node tools/overnight.mjs --sizes 8x8,12x12,16x16 --minutes 60 --chunk 10

# Refresh stored ratings after editing costs or tiers in js/rating.js
node tools/rescore.mjs

# Refresh the hidden armory book, hint illustrations, and docs/how_to_solve.{md,html}
node tools/how_to_examples.mjs
node tools/render_how_to_images.mjs
node tools/build_how_to_solve.mjs
```

`tools/generate.mjs`, `tools/fill_pools.mjs`, and `tools/audit_books.mjs` re-verify every puzzle independently: the stored solution must pass `isSolved()`, and uniqueness must be proven by sound rules or a complete exhaustive search (`exceeded` never counts as proof).

## Puzzle CSV format

```text
name,rows,cols,clues,solution,rules,tier,score
```

- `clues`: semicolon-separated tokens: optional `full` (full-board rule), circle clues `row:col:W|B|G` (0-based row/col, `W` = white, `B` = black, `G` = mystery gray), Slitherlink face numbers `row:col:S0|S1|S2|S3` (0-based dual-square row/col), Mid-loop midpoint dots `row:col:MC|MH|MV` (`C` = vertex, `H`/`V` = right/bottom segment midpoint), Castle Wall tiles `row:col:CW|CB|CG[U|R|D|L<n>]` (`W` = inside, `B` = outside, `G` = either, optional direction + parallel segment count), Corral sightline numbers `row:col:K<n>` (0-based dual-square row/col), Inside/Outside fixed squares `row:col:FI|FO` (`FI` = inside, `FO` = outside, 0-based dual-square row/col), Myopia arrow masks `row:col:A[U][R][D][L]` (0-based dual-square row/col), cutout voids `row:col:X`, and optional permanent given edges `row:col:H1|H0|V1|V0` (`H`/`V` = right/bottom track, `1` = given segment, `0` = given wall).
- `solution`: one char per cell, row-major: a hex digit of the loop cell's exits (`U=1, R=2, D=4, L=8`, so `3`=UR, `5`=UD, `6`=RD, `9`=UL, `a`=RL, `c`=DL), or `#` for a cell not on the loop.
- `rules`, `tier`, `score`: hardest rule needed, difficulty tier (`Beginner`, `Medium`, `Hard`, `Expert`), and integer step-cost sum from `js/rating.js`.

Progress is saved in `localStorage` keyed by `loops_save_<puzzleHash>` (a stable hash of size and clues), so saves survive book renumbering and board rotation. Optional **Google cloud sync** (`js/sync.js`, Firebase Auth + Firestore `loops_users/{uid}` in project `multiverse-star-battle`) loads only when a player signs in or returns signed in (`loops_owner`), syncing solved puzzle hashes and versioned book counts (in-progress board marks stay local; signed-out visits make no third-party requests).

## Layout

| Path | Purpose |
| --- | --- |
| `js/constants.js`, `js/topology.js`, `js/dual.js`, `js/symmetry.js` | Shared grid/state constants, `isPlainVoidCell`, CSR helpers, loop topology/chokepoints, dual-face parity engine, and dihedral symmetry detection |
| `js/logic.js` | Pure logic (no DOM): compile, incremental `propagate()` + exact uniqueness solver (`solve`), `isSolved`, CSV, `symmetryKey`, `puzzleHash` |
| `js/variants/` | Modular single-loop variant registry (`index.js`, exporting priority `VARIANTS` and canonical `VARIANTS_CANONICAL`) and puzzle-specific modules (`slitherlink.js`, `midloop.js`, `castlewall.js`, `corral.js`, `myopia.js`, `inout.js`: exact propagators, CSV/symmetry/rotation, Auto-X & Auto-Shade anchors, live error states, human rules, hints, board/print/doc SVG renderers, audit hooks, and Help/guide descriptors) |
| `js/rating.js` | Rule table (`RULES`), `closure`, `nextSteps`, `rate`, `solvedByRules` |
| `js/faceparity.js` | Dual-face Inside/Outside parity union-find & proof paths (lines, crosses, white diagonals, black 3-to-1 + 2-step legs) |
| `js/imagine.js` | Unified "imagine a segment on/off" lookahead with ablation chain pruning and dynamic pricing |
| `js/explain.js`, `js/hintstep.js`, `js/helptext.js` | Turns solver steps into sentences, highlight roles, ghost marks, dashed imagined chains, and registry-driven Help modal / Hint legend text |
| `js/generator.js`, `js/gen/` | Solution-first generator facade (`js/generator.js`) dispatching to modular pure-JS generators (used by both CLI tools and the browser custom-puzzle builder worker `js/genworker.js`) |
| `js/board.js`, `js/board_geom.js`, `js/drag.js`, `js/main.js`, `js/session.js`, `js/bookpicker.js`, `js/modals.js`, `js/hint_ui.js`, `js/palette_ui.js`, `js/rotate.js`, `js/storage.js` | SVG board, grid geometry/hit-testing, edge/face drag state machines, pure 90° CW rotation, app coordinator, session/save/history tracker, book picker & browse models, modal/hint/palette controllers, JSON backup & IndexedDB persistence |
| `sw.js`, `js/offline.js`, `js/offline_ui.js`, `manifest.webmanifest` | Opt-in offline service worker (content-hashed atomic app shell, stale-while-revalidate book CSVs, Settings UI controller + update/cleanup) and PWA manifest |
| `js/marks.js`, `js/clues.js`, `js/grace.js`, `js/lineends.js` | Pure UI logic: tap cycles, Auto-X & Auto-Shade, live circle error checks, red grace period, open-end rings |
| `js/palettes.js`, `js/palette_presets.js`, `js/colormath.js`, `js/pathcolors.js` | Lab-optimized color-blind-friendly palettes and stable per-path colors |
| `js/print.js` | Fixed black-and-white SVG booklet layout and generator (A4 and Letter) |
| `tools/_cli.mjs`, `tools/generate.mjs`, `tools/fill_pools.mjs`, `tools/overnight.mjs` | Shared CLI helpers and pool generators writing to `tools/library/` (git-ignored) |
| `tools/build_book.mjs`, `tools/build_all_books.mjs` | Assemble pools into `data/<id>.csv` and `data/manifest.json` |
| `tools/audit_books.mjs`, `tools/rescore.mjs`, `tools/rate_puzzles.mjs` | Independent verification, parallel rescoring, and step inspection |
| `tools/how_to_examples.mjs`, `tools/render_how_to_images.mjs`, `tools/build_how_to_solve.mjs`, `tools/capture_how_to_images.py` | Build the hidden `armory` book, SVG rule illustrations (`render_how_to_images.mjs` is the primary renderer; `capture_how_to_images.py` is an optional Playwright screenshot script), and `docs/how_to_solve.{md,html}` |
| `tests/` | `npm test` (`node --test "tests/*.test.mjs"`), including `tests/reference_solver.mjs` brute-force cross-check |
| `data/manifest.json`, `data/*.csv` | Shipped puzzle books and metadata |
| `docs/architecture.md`, `docs/how_to_solve.*`, `docs/images/` | Codebase architecture overview and generated solving guide with an example for each rule |

## Difficulty: rules, tiers, and score

The human-style solver (`js/rating.js`) always applies the cheapest applicable rule and never looks at the stored solution. Ties among equally cheap firings break by board scan order, so rotated or reflected copies of the same puzzle can occasionally follow different step paths and score slightly differently.

- **Tier:** the tier of the hardest rule needed (`Beginner`, `Medium`, `Hard`, or `Expert`).
- **Score:** for **Beginner** puzzles, the sum of all step costs; for **Medium**, **Hard**, and **Expert** puzzles, **Beginner-tier steps are excluded** (`js/rating.js`) so the score measures only Medium+ reasoning (plus `+100` per undecided cell if the rules get stuck, making it **Expert**, "beyond the hints"). Because of that exclusion — and because board sizes and clue densities vary across genres — raw scores are only meaningful for ordering puzzles **within the same tier and family**, never for comparing across tiers or families.
- **Rule ladder:** every non-free rule (core loop topology, dual-face Inside/Outside shading, checkerboard parity, bounded lookahead, and all variant/hybrid rules) is defined once in `RULES` (`js/rating.js` + `js/variants/*.js`) and documented automatically with worked illustrations in **[`docs/how_to_solve.md`](docs/how_to_solve.md)** ([HTML version](https://joshmermelstein.com/loops/docs/how_to_solve.html)):
  - **Beginner (`1–8`):** bookkeeping (`1`), direct clue walls/axes/counts, dead ends, forced exits, early-close avoidance.
  - **Medium (`8–22`):** multi-clue local patterns, basic Inside/Outside border shading (`faceShade`), small-pocket checkerboard parity (`checkerPocket`), and variant-specific ray/span/parity rules.
  - **Hard (`25–79`):** advanced Inside/Outside shading (`faceClue`, `faceSlither`, `shadeConnectClue`), pair lookahead (`*Pair`, `42`), chokepoints & odd-end parity pockets, plus bounded lookahead (`imagineLocal` `60–63`, `imagineTrace` `70–79`).
  - **Expert (`≥ 80`):** multi-front / area-parity imagined chains (`imagineChain`, `≥ 80`) and full trial-and-error (`tryEdge`, `120`).

Re-binning a rule or changing a cost is a single edit in `RULES`; run `node tools/rescore.mjs --verify` afterward to refresh book scores.

## License

MIT — see [LICENSE](LICENSE).
