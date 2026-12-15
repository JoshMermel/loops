# Loops — Project Working Preferences & Architecture

## Working Preferences & Guardrails

- **Git:** Never run `git push` without explicit user approval.
- **Local planning:** Keep `TODO.md` untracked and gitignored (local planning only). Check `TODO.md` for current priorities and playtest books.
- **Changelog discipline:** Reserve `changelog.md` ("What's New") for major shipped milestones — do **not** add entries while iterating on early Labs experiments.
- **Tasting books before full books:** For any new gimmick or variant, build a **24-puzzle tasting book** (`4 / 8 / 8 / 4` across Beginner / Medium / Hard / Expert) first for playtesting and track it in `TODO.md` before growing to 500. Standard 500-puzzle books use `50 / 200 / 200 / 50` (Beginner / Medium / Hard / Expert), plus a few harder-than-Expert (`Expert+`) bonus puzzles where applicable.
- **Mandatory verification:** Always verify changes with:
  - `node --test tests/*.test.mjs`
  - `node tools/audit_books.mjs --book <changed> --rate` (for newly generated/rebuilt books so stored `rules` / `tier` / `score` match live `rate()` with zero drift), OR `node tools/rescore.mjs --verify [--for-rule <id>] [--min-tier <tier>] data/*.csv` when rescoring after a solver/rule change (verifies invariants, uniqueness via sound `rate()` solutions, cross-book duplicates, and manifest counts in a single pass without running `rate()` twice).

## Architecture & Hard-Won Lessons

- **Zero-build static app:** Plain HTML/CSS/ES modules with no bundler (`js/logic.js`, `js/variants/*`, `js/rating.js`, `js/faceparity.js`, `js/imagine.js`, `js/generator.js`, `js/board.js`, `js/main.js`, `js/print.js`, `sw.js`).
- **Quality bar & Labs build loop for new variants:**
  - Exact solver first, brute-force cross-checked in `tests/reference_solver.mjs` on ≥80 random boards before writing a generator or UI.
  - Reuse shared variant primitives (`js/variants/_segment_rays.js`, `js/variants/_regions.js`, and `VARIANTS_CANONICAL` hooks `hashOrd` / `vertexParity` / `printLegend`).
  - Split umbrella layout-intersection rules (`*Placements` or similar) into named human rules *during the 24-puzzle tasting phase* so hints read naturally from day one without rescoring full 500-puzzle books later.
  - **Hint-text style:** Explain *why* a move is forced in terms of the puzzle's rules and concrete board facts (exact caps, blockers, pivots, arm lengths, clue counts — highlighting key blockers/pivots in `roles.focus`), never tautologies like *"every valid layout agrees"*. Keep copy concise and light on coordinates: assume the player knows the genre rules (avoid re-defining mechanics inline), format number lists/ranges cleanly (`5–7`), summarize long `imagineChain` proofs, and compute extra diagnostic text lazily at explain-time rather than inside the hot solver loop.
  - Run a 100+ puzzle human-rule soundness fuzz + `imagineLocal` scan *and* a rule-richness / Med+ solve-composition check on the tasting book *before* scaling to 500 — checking distinct own rules firing per Hard/Expert puzzle and % of Med+ steps driven by genre mechanics vs. generic loop/shading/imagine.
  - For 2-flavor clue genres (e.g. white/black circles, moons/suns) **and** pairwise hybrids between top-level genres, wire `mixRatioOf` (`tools/build_book.mjs`) + `mixPalette` (`PAL_*`) + `stratifyMix: true` *before* filling 500-puzzle pools. For hybrids with asymmetric clue density/strength, use live ratio-tracking interleaved pruning (and Bresenham-interleaved Pass 2, as in `js/gen/vertex_hybrids.js`) rather than a static once-per-pass sort, give pools ~40% slack (`[70, 280, 280, 70]`), and verify the final `lo / mid / hi` bucket counts after building.
  - Zero-false-positive live error highlights + `.done` satisfied dimming (`js/clues.js` / variant state helpers), dark-mode contrast check, and mutual-necessity checks for hybrids in `js/generator.js`.
  - Ship experimental genres under **Labs** (`intro` + 24-puzzle `8×8` tasting book) without pairwise hybrids; skip `changelog.md` until polished.
- **Book hierarchy:** All eight multi-size Classic families (Masyu, Slitherlink, Mid-loop, Castle Wall, Corral, Geradeweg, Shingoki, Balance Loop) follow the 3-level `Family → Classic → Size → Difficulty` hierarchy; single-child subcategories auto-unwrap in the book picker.
- **Resumable pools:** `tools/library/` stores gitignored puzzle pools; `tools/fill_pools.mjs` is resumable and idempotent.
- **Castle Wall specifics:**
  - `tools/audit_books.mjs` forbids exterior White/Gray tiles, unnumbered exterior Black tiles, and zero-length arrow rays.
  - Pure unnumbered Castle Wall (zero arrows) was already probed and does not scale past 8×8 Beginner.
- **PNG artwork from SVG:** Render `og-image.png`, `apple-touch-icon.png`, and similar PNG assets via **headless Chrome** rather than ImageMagick (`magick`'s MSVG renderer drops strokes).
