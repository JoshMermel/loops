# Loops

**Play online:** <https://joshmermelstein.com/loops/> · **[How to solve (illustrated guide)](https://joshmermelstein.com/loops/docs/how_to_solve.html)**

A zero-build browser game and puzzle toolkit for **single-loop logic puzzles** — built around an exact uniqueness solver cross-checked against a brute-force reference, a human-style rule scorer, self-explaining progressive hints, a solution-first generator (CLI + in-browser Puzzle Builder), and **221 audited books (96,434 audited puzzles)**.

## Puzzle families

Every puzzle shares one core rule: draw **one single closed loop** orthogonally along the grid lines with no crossings or branches, satisfying every clue on the board.

### Core families (9)
- **Masyu:** go straight through **white circles (○)** and turn 90° immediately before or after; turn 90° at **black circles (●)** with at least two straight segments each way. *(Bonus books add mystery **gray circles**, **Swiss cheese** cutout holes, **Cookie**, **Symmetry**, and **Patterns**.)*
- **Slitherlink:** each number (`0–3`) inside a square counts how many of its 4 sides belong to the loop. Includes **Sheep & Wolves** (inside/outside markers) and **Block Slitherlink** (merged Jigsaw, Pentomino, and Monolith tiles).
- **Mid-loop:** pass straight through every teal dot at the exact midpoint of its straight segment.
- **Castle Wall:** blocked wall tiles cannot be entered — **white** tiles sit inside the loop, **black** outside, **gray** either — and numbered arrows count total parallel loop segments in that direction to the board edge.
- **Corral** *(Bag / Cave)*: every circled number sits inside the loop and counts all inside squares visible orthogonally in four directions (including itself) up to the loop fence.
- **Geradeweg** *(Straight Path)*: every rounded square lies on the loop and gives the exact length of its straight segment (if turning 90°, both arms must have that length).
- **Shingoki:** go straight through **white diamonds** and turn 90° at **dark diamonds**; each number equals the sum of both straight arms.
- **Balance Loop:** visit every hexagon with **equal** straight arms at **white** hexagons and **unequal** arms at **dark** hexagons; numbers give the sum of both arms.
- **Simple Loop:** visit **every** active dot on the grid — guided by given segments/walls, **Uchisoto** (Inside/Outside rooms by Naoki Inaba), or region-bordered sub-genres (**Entry-Exit**, **Double Back**, **Detour**).

### Loops Originals, Hybrids & Labs
- **Loops Originals:** experimental single-loop genres invented for Loops — **Switchback** (go straight through `U`/`Z` badges whose segment ends bend to the same or opposite side), **Turncoat** (go straight through monochrome shafts that alternate circles and diamonds across turns), and **Corridor & Elbow** (full-board loop where squares touch 2 opposite or 2 adjacent edges).
- **Hybrids (36 books):** every pairwise combination of the 9 core families sharing one single loop, necessity-verified so every puzzle genuinely requires both rule sets.
- **Labs:** experimental genres (**Cape & Cove** — closely related to *Inturnal* and *Elbschiffer Loop*, `Myopia`, `Dotchi-Loop`, `Water Walk`, `Vertex Slitherlink`, `Mukkonn Enn`, `Maxi Loop`) plus **Stuck Endgames** (pre-filled solver-stall challenges across all 9 core families).

## Highlights

- **221 books (96,434 audited puzzles):** Beginner intros in **Start here**, 3 Classic sizes per core family (plus giant `16×24` on Masyu and Slitherlink) across Beginner / Medium / Hard / Expert, curated Bonus themes, **Loops Originals**, 36 Hybrids, and Labs.
- **Self-explaining hints:** two-press progressive hints (first press highlights where to look; second press shows the full deduction, ghost marks, and step-by-step imagined chains) backed by the [illustrated Solving Guide](https://joshmermelstein.com/loops/docs/how_to_solve.html).
- **In-browser Puzzle Builder:** compose arbitrary sizes, difficulties, twists, symmetries, Swiss cheese holes, and multi-genre hybrids on demand in a Web Worker.
- **Play comfort:** drag/tap edge drawing, square shading, auto-rotation + manual `↻ Turn`, optional **Auto-X**, **Auto-Shade**, multi-color separate lines, dark mode, solve timer, printable B&W booklets (A4 / Letter with answer keys), and opt-in **Offline play** (`sw.js`).
- **Privacy-friendly saves:** progress is stored locally in `localStorage` keyed by canonical puzzle hash (surviving book renumbering and rotation), with JSON export/import and optional Google Cloud Sync (Firebase loads only if you sign in; zero analytics or tracking).

## Running locally

Plain static HTML, CSS, and ES modules — no build step required:

```bash
python3 -m http.server 8766
```

Open <http://localhost:8766> (deep-link example: `http://localhost:8766/index.html?book=masyu-8x8-beginner&puzzle=1`).

Run the test suite, linter, and service-worker stamp check:

```bash
npm test
npm run lint
node tools/stamp_sw.mjs --check
```

### Toolkit commands

```bash
# Generate puzzles into a local pool in tools/library/ (gitignored)
node tools/generate.mjs --size 8x8 --count 10 --seed 1 --budget 60 --style balanced --tier any

# Fill pools, build books + data/manifest.json, and independently audit uniqueness & ratings
node tools/fill_pools.mjs --only core
node tools/build_all_books.mjs
node tools/audit_books.mjs --all

# Refresh stored ratings & verify uniqueness after editing js/rating.js
node tools/rescore.mjs --verify data/*.csv

# Refresh the hidden armory book, SVG rule illustrations, and docs/how_to_solve.html
node tools/how_to_examples.mjs
node tools/render_how_to_images.mjs
node tools/build_how_to_solve.mjs

# Update sw.js cache hash & offline size labels after editing app assets or books
node tools/stamp_sw.mjs
```

Every published puzzle is independently verified: its stored solution passes `isSolved()`, and uniqueness is proven by exact search (`solve()`).

## Architecture & layout

See **[`docs/architecture.md`](docs/architecture.md)** for the full data model, CSV token format, solver pipeline, and book-building conventions.

| Path | Purpose |
| --- | --- |
| `index.html`, `style.css`, `sw.js`, `manifest.webmanifest` | App shell, light/dark themes, opt-in offline PWA service worker |
| `js/logic.js`, `js/topology.js`, `js/dual.js`, `js/symmetry.js`, `js/constants.js` | Pure exact uniqueness solver (`propagate` + `solve`), CSV codec, canonical hashes, dual-face & symmetry engines |
| `js/variants/` | Modular variant registry (`index.js` core/UI + `rules_index.js` worker-only rules) for every puzzle genre |
| `js/rating.js`, `js/faceparity.js`, `js/imagine.js`, `js/explain.js`, `js/hintstep.js` | Worker-only human rule ladder, dual-face parity proofs, bounded lookahead, and hint explainers |
| `js/generator.js`, `js/gen/`, `js/genworker.js`, `js/builder_ui.js` | Solution-first generators shared between CLI tools and the lazy-loaded in-browser Puzzle Builder |
| `js/main.js`, `js/board.js`, `js/drag.js`, `js/gestures.js`, `js/navigation.js`, `js/session.js`, `js/bookpicker.js` | App coordinator, SVG board renderer, pointer/touch gestures, book navigation, and picker/browse UI |
| `js/storage.js`, `js/sync.js`, `js/timer.js`, `js/offline.js`, `js/print.js`, `js/help_cards.js` | Local saves/JSON backup, lazy Firebase sync, solve timer, offline controller, printable booklets, lazy Help diagrams |
| `tools/` | Pool generators (`fill_pools.mjs`), book assembler (`build_all_books.mjs`, `catalog.mjs`), auditor (`audit_books.mjs`), rescorer (`rescore.mjs`), guide builder (`build_how_to_solve.mjs`), and SW stamper (`stamp_sw.mjs`) |
| `data/` | Shipped book CSVs, `manifest.json`, and preloaded `armory_states.json` / `stuck_states.json` |
| `docs/` | `architecture.md`, `ruleset_refinement.md`, and generated `how_to_solve.html` + `images/*.svg` |
| `tests/` | `npm test` (`node --test "tests/*.test.mjs"`), including brute-force solver cross-checks (`reference_solver.mjs`) |

## Difficulty: rules, tiers, and score

The human-style scorer (`js/rating.js`) always applies the cheapest applicable rule and never looks at the stored solution:

- **Tier:** set by the hardest rule needed (`Beginner`, `Medium`, `Hard`, or `Expert`).
- **Score:** for **Beginner** puzzles, the sum of all step costs; for **Medium**, **Hard**, and **Expert**, Beginner-tier steps are excluded so the score measures Medium+ reasoning (plus `+100` per undecided cell if the rules stall, marking **Expert+** "beyond hints"). Raw scores order puzzles within the same tier and family.
- **Rule ladder** (defined once in `RULES` and illustrated in the **[Solving Guide](https://joshmermelstein.com/loops/docs/how_to_solve.html)**):
  - **Beginner (`1–8`):** bookkeeping (`1`), direct clue bounds, dead ends, forced exits, early-close avoidance.
  - **Medium (`8–22`):** multi-clue local patterns, border-anchored Inside/Outside shading (`faceShade`), small-pocket checkerboard parity, and genre-specific ray/span/parity rules.
  - **Hard (`25–79`):** clue-powered Inside/Outside shading, 2-clue lookahead (`*Pair`), chokepoints & parity pockets, symmetry, and short single-thread lookahead (`imagineLocal`, `imagineTrace`).
  - **Expert (`≥ 80`):** multi-front / area-parity imagined chains (`imagineChain`) and trial-and-error (`tryEdge`).

## License

MIT — see [LICENSE](LICENSE).
