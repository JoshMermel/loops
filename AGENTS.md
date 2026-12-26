# Loops — Project Working Preferences & Architecture

## Working Preferences & Guardrails

- **Git:** Never run `git push` without explicit user approval. Check `git status` first, never revert or reformat changes you didn't make, stage files by name (never `git add -A`), and write self-contained commit messages (never reference untracked local TODO or review item numbers).
- **Local planning:** Keep `TODO.md` untracked and gitignored (local planning only). Check `TODO.md` for current priorities and playtest books. When finishing a tracked review item, tick it with its commit hash (or note why it was skipped).
- **Changelog discipline:** Reserve `changelog.md` ("What's New") for major shipped milestones — do **not** add entries while iterating on early Labs experiments.
- **Tasting books before full books:** For any new gimmick or variant, build a **24-puzzle tasting book** (`4 / 8 / 8 / 4` across Beginner / Medium / Hard / Expert) first for playtesting and track it in `TODO.md` before growing to 500. Standard 500-puzzle books use `50 / 200 / 200 / 50` (Beginner / Medium / Hard / Expert), plus a few harder-than-Expert (`Expert+`) bonus puzzles where applicable.
- **Mandatory verification:** Always verify changes with:
  - `npm test` (`node --test "tests/*.test.mjs"`), `npm run lint`, and `node tools/stamp_sw.mjs --check`
  - `node tools/audit_books.mjs --book <changed> --rate` for newly generated/rebuilt books (proves uniqueness via exact `solve()`, verifies full-board/hybrid necessity, and checks zero rating drift), OR `node tools/rescore.mjs --verify [--for-rule <id>] [--min-tier <tier>] data/*.csv` when rescoring unchanged clues after a solver/rule change (proves exact `solve()` uniqueness, cross-book duplicates, and manifest counts before writing). Exact `solve()` proves uniqueness; `rate()` never does.

## Protecting Players

- **Never lose progress silently.** For any change to saving or sync, consider storage full, two tabs open, signed in on two devices, and saves from older versions. If data must be dropped or skipped, tell the player.
- **Derived data is a cache.** Solved counts and similar totals must be version-tagged and recomputable from solved hashes plus current books — never sync or merge raw unversioned counts as truth.
- **Keep promises to players accurate.** Whenever changing networking, storage, accounts, or offline mode, re-read Help and Settings copy; generate sizes and counts (`tools/stamp_sw.mjs`), don't hardcode them.
- **Test service worker upgrades across two open tabs.** Whenever changing `sw.js` or offline refresh logic, test the live upgrade transition with two tabs open so already-open tabs neither stall waiting to update nor run mixed old/new ES modules.
- **Respect mobile double-tap grace periods.** Any reactive visual feedback (Auto-Shade dimming, conflict outlines, error highlights) must respect the tap/double-tap grace window so the first tap of a double-tap never causes distracting flashes.

## Proving a Change Works

- **Look at it.** Check visual changes in light and dark mode, at phone width, on pure books, and on hybrids sharing the board. Two clue types on one board must be distinguishable without relying on color or theme alone.
- **Bug fixes start with a failing test.** Confirm the test fails without the fix (a stale `sw.js` stamp failing `offline.test.mjs` does not count).
- **Rules must hold on boards with several solutions.** Never assume uniqueness inside a rule except in rules explicitly marked `usesUniqueness: true` (`symmetry`).
- **The solver and rules check each other.** Never use human rules to vouch for uniqueness or for themselves.
- **Report honestly.** State what was actually run, what was skipped, and what was only read — "tests pass" is not "verified in the browser".

## Architecture & Hard-Won Lessons

- **Zero-build static app:** Plain HTML/CSS/ES modules with no bundler (`js/logic.js`, `js/variants/*`, `js/rating.js`, `js/faceparity.js`, `js/imagine.js`, `js/generator.js`, `js/board.js`, `js/main.js`, `js/print.js`, `sw.js`).
- **One source of truth & variant hooks:** Generate rule tables, counts, and offline sizes from code or guard copies with tests. Adding a variant means updating every hook and extending `tests/variants.test.mjs` in the same change.
- **Watch startup weight:** Keep code needed only for hints, generation, or printing lazy-loaded or in a worker; call it out if a change adds a startup file.
- **Batch rule-ladder changes:** Group rule additions, moves, and cost changes into one rescore/rebuild, and report per-book tier shifts before writing `data/`. Read `docs/ruleset_refinement.md` before starting a ruleset, rule-ladder, or hint-refinement pass on any genre.
- **Targeted subsystem reviews:** For bug hunts and code health passes, audit one subsystem deeply at a time (input/Auto-X/Auto-Shade, storage/sync, offline/SW, solver/hints) rather than doing a shallow whole-repo sweep.
- **Quality bar & Labs build loop for new variants:**
  - Exact solver first, brute-force cross-checked in `tests/reference_solver.mjs` on ≥80 random boards before writing a generator or UI.
  - Reuse shared variant primitives (`js/variants/_segment_rays.js`, `js/variants/_regions.js`, and `VARIANTS_CANONICAL` hooks `hashOrd` / `vertexParity` / `printLegend`).
  - Split umbrella layout-intersection rules (`*Placements` or similar) into named human rules *during the 24-puzzle tasting phase* so hints read naturally from day one without rescoring full 500-puzzle books later.
  - **Hint-text style:** Explain *why* a move is forced in terms of the puzzle's rules and concrete board facts (exact caps, blockers, pivots, arm lengths, clue counts — highlighting key blockers/pivots in `roles.focus`), never tautologies like *"every valid layout agrees"*. Keep copy concise and light on coordinates: assume the player knows the genre rules (avoid re-defining mechanics inline), format number lists/ranges cleanly (`5–7`), summarize long `imagineChain` proofs, and compute extra diagnostic text lazily at explain-time rather than inside the hot solver loop.
  - Run a 100+ puzzle human-rule soundness fuzz + `imagineLocal` scan *and* a rule-richness / Med+ solve-composition check on the tasting book *before* scaling to 500 — checking distinct own rules firing per Hard/Expert puzzle and % of Med+ steps driven by genre mechanics vs. generic loop/shading/imagine.
  - Zero-false-positive live error highlights + `.done` satisfied dimming (`js/clues.js` / variant state helpers), dark-mode contrast check, and mutual-necessity checks for hybrids in `js/generator.js`.
  - Ship experimental genres under **Labs** (`intro` + 24-puzzle `8×8` tasting book) without pairwise hybrids; skip `changelog.md` until polished.
- **Book hierarchy & recipes:** All eight multi-size Classic families (Masyu, Slitherlink, Mid-loop, Castle Wall, Corral, Geradeweg, Shingoki, Balance Loop) follow the 3-level `Family → Classic → Size → Difficulty` hierarchy; single-child subcategories auto-unwrap in the book picker. See `docs/architecture.md` for hybrid mix-ratio stratification, Castle Wall placement rules, and rule-ladder design rationale.
- **Resumable pools:** `tools/library/` stores gitignored puzzle pools; `tools/fill_pools.mjs` is resumable and idempotent. Never run a book build unless `tools/library/` exists (`build_book.mjs` refuses missing/short pools or shrinking books unless `--allow-short` is passed).
- **PNG artwork from SVG:** Render `og-image.png`, `apple-touch-icon.png`, and similar PNG assets via **headless Chrome** rather than ImageMagick (`magick`'s MSVG renderer drops strokes).
