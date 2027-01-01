# Changelog

<!--
  Shown to players as a "What's new" popup. Add a new `## ` section at the TOP
  whenever you ship something worth announcing (new books, new features).

  - Each `## ` heading must be unique — the browser remembers which headings
    it has already shown, so a heading is the ID of an entry. A date works
    ("## 2026-12-11"), or add a title ("## 2026-12-11 — New books") if you
    post twice in a day.
  - Editing the body of an entry that's already shipped does NOT re-show it;
    only a new heading does.
  - Supported markdown: bullets (- ), paragraphs, **bold**, *italic*, `code`,
    and [links](https://example.com). Anything above the first `## ` (this
    comment, the title) is ignored.
-->

## 2026-12-31 — Loops Originals, streamlined shelves & Patterns

- **New ✨ Loops Originals section & Cape & Cove**: Three experimental single-loop genres invented for Loops — **⚡ Switchback**, **●◆ Turncoat**, and **⫽ Corridor & Elbow** — plus **◐ Cape & Cove** in **🧪 Labs** (closely related to Inturnal and Elbschiffer Loop), each with a full **500+ puzzle** book spanning gentle `6×6` warm-ups through **Expert**, **Expert+**, and oversized bonus finales.
- **Streamlined shelves & built-in warm-ups**: Simplified **Simple Loop** (combining Classic givens into one book and promoting **🪞 Symmetry** to a top-level card) and folded separate **Intro** books into the front of each **Simple Loop**, **Originals**, and **Labs** book, with a new **Warm-up** jump chip in **Browse**. *(Solved checkmarks carry over automatically for kept puzzles.)*
- **🔍 Stuck Endgames in Labs**: Grouped all 9 **Stuck Endgames** workshops together under **🧪 Labs** alongside new experimental genres (**Water Walk**, **Vertex Slitherlink**, **Mukkonn Enn**, and **Maxi Loop**).
- **💠 Patterns bonus books**: Added curated geometric-motif **Patterns** tasting books under **Bonus** for Slitherlink, Corral, Castle Wall, Geradeweg, Shingoki, and Balance Loop, alongside a refreshed **Masyu Patterns** book.
- **Puzzle Builder, Sheep & Wolves & polish**: Promoted **🛠 Build** to the top of the Book Picker (pre-filled for whatever family you’re browsing), made **🐑 Sheep & Wolves** the default look for Inside/Outside clues in custom hybrids (with `IN`/`OUT` badges reserved for pure Uchisoto), improved satisfied-clue dimming when Auto-X is off, and trimmed redundant Settings and catalog clutter.

## 2026-12-28 — Block Slitherlink graduates into Slitherlink

- **Block Slitherlink promoted to Slitherlink**: Moved out of **Labs** into **Slitherlink → Block Slitherlink** (alongside **Sheep & Wolves**) with consistent square-dimension sizing across all 6 books:
  - **Intro (`5×5–6×6`)**: 100 Beginner Jigsaw warm-ups matching the full-tiled polyomino style.
  - **Jigsaw (`7×7` & `10×10`)**: Two 500-puzzle full-tiled polyomino books (Beginner through Expert, plus **Expert+** where found).
  - **Pentominoes (`6×10`)**: Scaled up to a full 500-puzzle book tiled by all 12 free pentominoes.
  - **Monolith `3×3` (`7×7`) & Quad Monolith (`12×12`)**: The 500-puzzle `3×3` center-monolith book plus a new 24-puzzle **Quad Monolith (`12×12`)** tasting book with four symmetric `3×3` pillars separated by 2-square lanes.
- **Snappier hints & book switching**: Hints now warm in the background shortly after a puzzle loads (and on Hint button hover), and hovering a book in the Book Picker prefetches it cleanly without double-fetching.

## 2026-12-28 — Sheep & Wolves, Stuck Endgames, smarter hints & solve timer

- **Sheep & Wolves (Slitherlink)**: New **Slitherlink → Sheep & Wolves** shelf across 4 sizes (`7×7`, `10×10`, `12×12`, and `10×16`) with sketched sheep and wolf icons, plus **No 3s** and **Odd only** tasting books under **Slitherlink → Bonus**.
- **Stuck Endgames & new twists**: Added **🔍 Stuck endgames** books under **Bonus** for all 9 top-level genres (36 pre-filled Expert bottlenecks plus truly stuck **Expert+** positions beyond all hints), **Gray Shingoki** tap-to-color diamonds with tasting books under **Shingoki → Bonus**, and **Block Slitherlink** (including Jigsaw, Monolith, and Pentominoes) plus **Dotchi-Loop** in **🧪 Labs**.
- **Richer hints & pre-filled Armory**: Added a **Do it for me** button on hints, numbered on-board badges (`① ② ③`), dashed focus boxes on tight proofs, and player-friendly rule names (with a `Show rule IDs & costs` toggle in **Settings**). Opening any rule from **How to Solve** (or browsing **Armory**, now grouped by family) loads the board pre-filled to that exact step in your Auto-X / Auto-Shade style.
- **Difficulty calibration & rescore**: Redesigned Corral around shading-first logic and added new named Hard and Expert rules across Corral, Slitherlink, Castle Wall, Mid-loop, Geradeweg, Shingoki, Balance Loop, and hybrids, then rescored and audited all affected books (**112,900+** verified puzzles).
- **Solve timer, Random & polish**: Added an opt-in local **Show timer** setting (with best times saved in backups), scoped **Random** buttons in **Browse** and the **Book Picker**, link sharing for custom **Puzzle Builder** boards, a win-wave loop animation, smarter path recoloring, smoother mobile scrolling, and ~40% lighter startup JS.

## 2026-12-15 — Geradeweg, Shingoki & Balance Loop graduate from Labs + 21 new Hybrids

- **Geradeweg, Shingoki, and Balance Loop are now top-level puzzle families**: Each now has full **Classic** shelves across **4 sizes** (`8×8`, `10×10`, `12×12`, and `10×16`) and all **4 difficulties** (500 puzzles per book — 24,000 new Classic puzzles), their Beginner warm-ups in **Start here**, and their themed books (`All white`, `All black`, and Balance Loop tasting twists) under **Bonus**.
- **21 new pairwise Hybrid books (10,500 puzzles)**: Every pair across all 9 top-level puzzle families now has its own 500-puzzle hybrid book (cross-listed under both families' **Hybrids** shelves), with every puzzle verified to genuinely require both rule sets.
- **Distinct clue shapes & Puzzle Builder**: Vertex clue genres now each have their own unmistakable shape — **Masyu** circles, **Geradeweg** rounded squares, **Shingoki** diamonds, and **Balance Loop** hexagons — and you can combine any of them freely in the **🛠 Puzzle Builder** card inside the Book Picker.

## 2026-12-12 — Labs section (6 new puzzle types) & friendlier mobile defaults

- **New 🧪 Labs section with 6 puzzle types**: Added a **Labs** section featuring **Geradeweg** (exact straight-segment lengths), **Shingoki** (white straight / black turn arm-sum circles), **Balance Loop** (equal vs. unequal straight arms), and three room-border Simple Loop genres — **Entry-Exit** (enter each room once), **Double Back** (enter each room twice), and **Detour** (match each room's 90° turn count). Each comes with a Beginner intro and a full 8×8 book with bonus finales, hints, and printable booklets.
- **Auto-X & Auto-shade now off by default**: New boards start clean without automatically placing locked **✕** marks or tints. If you love **Auto-X** or **Auto-shade**, you can flip them right back on in **Settings (⚙)**.
- **Easier tapping on mobile & clearer rules**: Widened touch targets along grid segments to cut down accidental square shading on phones, clarified **How to Play** rules (including that empty dots have no restrictions), improved error highlights over colored lines, and switched printed help diagrams to crisp black and white.

## 2026-12-11 — Richer Myopia arrow variety & Far-sighted tasting book

- **Refreshed Myopia & Myopia-hybrid books**: Regenerated all 29 classic, bonus, intro, and hybrid Myopia books (14,160 puzzles) so arrows span a much wider, unpredictable mix of distances (`d=1`, `d=2`, and `d≥3`, including multi-direction far ties) instead of resolving mostly to length 1.
- **New tasting book — Far-sighted Myopia (8×8)**: Added a 24-puzzle playtest book under **Myopia → Bonus** where at least 45% of arrows are length ≥ 2, with length ≥ 3 sightlines and multi-direction far ties in every puzzle.
- **Clearer shading-connectivity hints**: Replaced "Advanced shading" hint jargon with plain explanations of which wall squares trap a relative group, and fixed inverted Inside/Outside preview tints on `shadeConnectClue`.

## 2026-12-11 — Clearer hints, 16×24 Slitherlink, and What's New

- **What's New popup**: You can now see recent updates right here (and reopen them anytime from the **?** Help menu).
- **Clearer hints & difficulty calibration**: Overhauled lookahead (`imagine`) hints with cleaner single-clue Hard vs. multi-clue Expert tiering, new named rules (`blackBothTurnsFail`, `blackStraightShade`, `midNoEarlyClose`), non-spoiling stage-1 nudges, and distinct line styles (dotted orange for imagined paths vs. bold green dashes for moves to draw). All affected books were rescored and backfilled.
- **Multi-label axis hover**: Hovering an edge highlights both endpoint row/column labels, and hovering a square highlights all four surrounding labels.
- **New books**: Added full-page **16×24 Slitherlink** (2,000 puzzles across Beginner–Expert) and **Myopia + Gray circles** (500 puzzles), and nested **Hybrids** under each puzzle family in the book picker.
- **Sharing & controls polish**: Added a **Share** button for puzzle links, long-press for **✕** on touch screens, trackpad drag reliability fixes, and fine dotted grid lines for printed booklets.
