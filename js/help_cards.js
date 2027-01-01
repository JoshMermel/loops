// Lazy-loaded Help modal rule cards & SVG diagrams (extracted from index.html to keep initial HTML lean).
// Pre-fetched on browser idle and on hover/focus of the Help button.
export const HELP_CARDS_HTML = `
          <div class="help-rule-card" id="help-card-white">
            <div class="help-rule-title">White circle (○)</div>
            <p class="help-rule-desc">Go <b>straight through</b>, and <b>turn 90°</b> immediately before or after (or both).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid white circle: straight through then turns">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M12 22H100M12 44H100M12 66H100M12 22V66M34 22V66M56 22V66M78 22V66M100 22V66"/>
                  <g class="hr-dot"><circle cx="12" cy="22" r="1.5"/><circle cx="34" cy="22" r="1.5"/><circle cx="56" cy="22" r="1.5"/><circle cx="78" cy="22" r="1.5"/><circle cx="100" cy="22" r="1.5"/><circle cx="12" cy="44" r="1.5"/><circle cx="34" cy="44" r="1.5"/><circle cx="78" cy="44" r="1.5"/><circle cx="100" cy="44" r="1.5"/><circle cx="12" cy="66" r="1.5"/><circle cx="34" cy="66" r="1.5"/><circle cx="56" cy="66" r="1.5"/><circle cx="78" cy="66" r="1.5"/><circle cx="100" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M12 44H78V22"/>
                  <circle class="circle-white-fill" cx="56" cy="44" r="7.5"/>
                  <circle class="circle-white-ring" cx="56" cy="44" r="7.5"/>
                </svg>
                <figcaption class="ok-text">✓ Turns right after</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid white circle: straight on both sides without turning">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M12 22H100M12 44H100M12 66H100M12 22V66M34 22V66M56 22V66M78 22V66M100 22V66"/>
                  <g class="hr-dot"><circle cx="12" cy="22" r="1.5"/><circle cx="34" cy="22" r="1.5"/><circle cx="56" cy="22" r="1.5"/><circle cx="78" cy="22" r="1.5"/><circle cx="100" cy="22" r="1.5"/><circle cx="12" cy="44" r="1.5"/><circle cx="34" cy="44" r="1.5"/><circle cx="78" cy="44" r="1.5"/><circle cx="100" cy="44" r="1.5"/><circle cx="12" cy="66" r="1.5"/><circle cx="34" cy="66" r="1.5"/><circle cx="56" cy="66" r="1.5"/><circle cx="78" cy="66" r="1.5"/><circle cx="100" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M12 44H100"/>
                  <circle class="circle-white-fill" cx="56" cy="44" r="7.5"/>
                  <circle class="circle-white-ring bad" cx="56" cy="44" r="7.5"/>
                </svg>
                <figcaption class="bad-text">✕ Doesn't turn</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-black">
            <div class="help-rule-title">Black circle (●)</div>
            <p class="help-rule-desc"><b>Turn 90°</b> at the circle, and go straight for at least <b>2 segments</b> both ways.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid black circle: turns 90 degrees with two straight segments each way">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 11H89M23 33H89M23 55H89M23 77H89M23 11V77M45 11V77M67 11V77M89 11V77"/>
                  <g class="hr-dot"><circle cx="23" cy="11" r="1.5"/><circle cx="45" cy="11" r="1.5"/><circle cx="67" cy="11" r="1.5"/><circle cx="89" cy="11" r="1.5"/><circle cx="23" cy="33" r="1.5"/><circle cx="45" cy="33" r="1.5"/><circle cx="67" cy="33" r="1.5"/><circle cx="89" cy="33" r="1.5"/><circle cx="45" cy="55" r="1.5"/><circle cx="67" cy="55" r="1.5"/><circle cx="89" cy="55" r="1.5"/><circle cx="23" cy="77" r="1.5"/><circle cx="45" cy="77" r="1.5"/><circle cx="67" cy="77" r="1.5"/><circle cx="89" cy="77" r="1.5"/></g>
                  <path class="hr-line" d="M23 11V55H67"/>
                  <circle class="circle-black" cx="23" cy="55" r="7.5"/>
                </svg>
                <figcaption class="ok-text">✓ 2 straight each way</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid black circle: turns after only one segment">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 11H89M23 33H89M23 55H89M23 77H89M23 11V77M45 11V77M67 11V77M89 11V77"/>
                  <g class="hr-dot"><circle cx="23" cy="11" r="1.5"/><circle cx="45" cy="11" r="1.5"/><circle cx="67" cy="11" r="1.5"/><circle cx="89" cy="11" r="1.5"/><circle cx="23" cy="33" r="1.5"/><circle cx="45" cy="33" r="1.5"/><circle cx="67" cy="33" r="1.5"/><circle cx="89" cy="33" r="1.5"/><circle cx="45" cy="55" r="1.5"/><circle cx="67" cy="55" r="1.5"/><circle cx="89" cy="55" r="1.5"/><circle cx="23" cy="77" r="1.5"/><circle cx="45" cy="77" r="1.5"/><circle cx="67" cy="77" r="1.5"/><circle cx="89" cy="77" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 11V55H45V77"/>
                  <circle class="circle-black bad" cx="23" cy="55" r="7.5"/>
                </svg>
                <figcaption class="bad-text">✕ Turns too soon</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-gray" hidden>
            <div class="help-rule-title">Gray circle (special rule)</div>
            <p class="help-rule-desc">Secretly either a <b>white</b> or <b>black</b> circle — figuring out which is part of the puzzle.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Gray circle acting as a white circle">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M12 22H100M12 44H100M12 66H100M12 22V66M34 22V66M56 22V66M78 22V66M100 22V66"/>
                  <g class="hr-dot"><circle cx="12" cy="22" r="1.5"/><circle cx="34" cy="22" r="1.5"/><circle cx="56" cy="22" r="1.5"/><circle cx="78" cy="22" r="1.5"/><circle cx="100" cy="22" r="1.5"/><circle cx="12" cy="44" r="1.5"/><circle cx="34" cy="44" r="1.5"/><circle cx="78" cy="44" r="1.5"/><circle cx="100" cy="44" r="1.5"/><circle cx="12" cy="66" r="1.5"/><circle cx="34" cy="66" r="1.5"/><circle cx="56" cy="66" r="1.5"/><circle cx="78" cy="66" r="1.5"/><circle cx="100" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M12 44H78V22"/>
                  <circle class="circle-white-fill" cx="56" cy="44" r="7.5"/>
                  <path class="circle-gray-quad-w" d="M56 44V36.5A7.5 7.5 0 0 1 63.5 44ZM56 44V51.5A7.5 7.5 0 0 1 48.5 44Z"/>
                  <circle class="circle-white-ring" cx="56" cy="44" r="7.5"/>
                </svg>
                <figcaption class="ok-text">✓ Can be white (straight + turn)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Gray circle acting as a black circle">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 11H89M23 33H89M23 55H89M23 77H89M23 11V77M45 11V77M67 11V77M89 11V77"/>
                  <g class="hr-dot"><circle cx="23" cy="11" r="1.5"/><circle cx="45" cy="11" r="1.5"/><circle cx="67" cy="11" r="1.5"/><circle cx="89" cy="11" r="1.5"/><circle cx="23" cy="33" r="1.5"/><circle cx="45" cy="33" r="1.5"/><circle cx="67" cy="33" r="1.5"/><circle cx="89" cy="33" r="1.5"/><circle cx="45" cy="55" r="1.5"/><circle cx="67" cy="55" r="1.5"/><circle cx="89" cy="55" r="1.5"/><circle cx="23" cy="77" r="1.5"/><circle cx="45" cy="77" r="1.5"/><circle cx="67" cy="77" r="1.5"/><circle cx="89" cy="77" r="1.5"/></g>
                  <path class="hr-line" d="M23 11V55H67"/>
                  <circle class="circle-black-fill" cx="23" cy="55" r="7.5"/>
                  <path class="circle-gray-quad-b" d="M23 55V47.5A7.5 7.5 0 0 1 30.5 55ZM23 55V62.5A7.5 7.5 0 0 1 15.5 55Z"/>
                  <circle class="circle-black-ring" cx="23" cy="55" r="7.5"/>
                </svg>
                <figcaption class="ok-text">✓ Or black (turn + 2 straight)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-full" hidden>
            <div class="help-rule-title" id="help-full-title">Simple Loop</div>
            <p class="help-rule-desc" id="help-full-desc">The loop must visit <b>every</b> intersection dot — none may be left empty.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid full-board loop visiting every intersection dot">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V66H67V44H45V66H23Z"/>
                  <path class="hr-given" d="M23 22H45"/>
                  <path class="hr-wall" d="M52.5 62.5L59.5 69.5M52.5 69.5L59.5 62.5"/>
                </svg>
                <figcaption class="ok-text" id="help-full-ok">✓ Visits every dot</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid full-board loop leaving an intersection empty">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <circle class="grid-dot full-board" cx="45" cy="44" r="2.6"/>
                  <circle class="grid-dot full-board" cx="67" cy="44" r="2.6"/>
                  <circle class="trapped-cell" cx="45" cy="44" r="7.5"/>
                  <circle class="trapped-cell" cx="67" cy="44" r="7.5"/>
                </svg>
                <figcaption class="bad-text">✕ Leaves dots unvisited</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-voids" hidden>
            <div class="help-rule-title">Swiss cheese holes (special rule)</div>
            <p class="help-rule-desc">Cutout holes cannot be entered. Every hole sits entirely <b>Inside</b> or entirely <b>Outside</b> the loop.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Swiss cheese hole shaded Inside the loop">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="34" y="22" width="44" height="44"/>
                  <rect class="void-cutout" x="45" y="33" width="22" height="22" rx="4"/>
                  <path class="hr-grid" d="M12 22H100M12 44H34M78 44H100M12 66H100M12 22V66M34 22V66M78 22V66M100 22V66"/>
                  <path class="hr-line" d="M34 22H78V66H34Z"/>
                </svg>
                <figcaption class="ok-text">✓ Hole Inside the loop</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Swiss cheese hole shaded Outside the loop">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-out" x="34" y="22" width="44" height="44"/>
                  <rect class="void-cutout" x="45" y="33" width="22" height="22" rx="4"/>
                  <path class="hr-grid" d="M12 22H100M12 44H34M78 44H100M12 66H100M12 22V66M34 22V66M78 22V66M100 22V66"/>
                  <path class="hr-line" d="M12 22H34V66H12Z"/>
                </svg>
                <figcaption class="ok-text">✓ Hole Outside the loop</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-slither" hidden>
            <div class="help-rule-title">Slitherlink numbers (0–3)</div>
            <p class="help-rule-desc">Each number inside a square tells how many of its <b>4 surrounding grid sides</b> belong to the loop.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Slitherlink numbers matching surrounding segments">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="45" y="22" width="22" height="22"/>
                  <rect class="face-in" x="45" y="44" width="22" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M45 22H67V66H45Z"/>
                  <text class="hr-num" x="56" y="33">3</text>
                  <text class="hr-num" x="78" y="55">1</text>
                </svg>
                <figcaption class="ok-text">✓ Exact side counts</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Slitherlink 2 surrounded by 3 loop segments">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M45 22H67V66H45Z"/>
                  <text class="hr-num bad" x="56" y="33">2</text>
                </svg>
                <figcaption class="bad-text">✕ 3 sides around a 2</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-midloop" hidden>
            <div class="help-rule-title">Mid-loop dots (teal)</div>
            <p class="help-rule-desc">The loop must pass <b>straight through</b> every teal dot, and each dot must sit at the <b>exact midpoint</b> of its straight segment — equal length on both sides up to the 90° turns. Dots on intersections sit on even-length runs (2, 4, …); dots on segment midpoints sit on odd-length runs (1, 3, …).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Mid-loop dots centered on straight segments">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <circle class="midloop-dot" cx="56" cy="22" r="5.5"/>
                  <circle class="midloop-dot" cx="89" cy="44" r="5.5"/>
                </svg>
                <figcaption class="ok-text">✓ Centered (odd &amp; even)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid off-center Mid-loop dot">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <circle class="midloop-dot bad" cx="45" cy="22" r="5.5"/>
                </svg>
                <figcaption class="bad-text">✕ Off-center (1 vs. 2)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-castle" hidden>
            <div class="help-rule-title">Castle Wall tiles (white / black / gray)</div>
            <p class="help-rule-desc">The loop cannot enter blocked Castle Wall tiles. <b>White</b> tiles must sit strictly <b>inside</b> the loop, <b>black</b> tiles strictly <b>outside</b>, and <b>gray</b> tiles may be either. Each numbered arrow counts the <b>total length of parallel loop segments</b> in that direction all the way to the board edge (looking past other tiles); <b>unnumbered</b> tiles just mark inside or outside.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Castle Wall white inside tile with arrow count">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="44" height="44"/>
                  <rect class="face-in" x="67" y="44" width="22" height="22"/>
                  <path class="hr-grid" d="M23 22H89M67 44H89M23 66H89M23 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H67V44H89V66H23Z"/>
                  <rect class="castle-tile-W" x="36" y="35" width="18" height="18" rx="3.5"/>
                  <text class="castle-text-W" x="45" y="44" font-size="9.5">1→</text>
                </svg>
                <figcaption class="ok-text">✓ White inside, 1 seg right</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Castle Wall black outside tile with 0 arrow">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-out" x="23" y="22" width="44" height="44"/>
                  <rect class="face-in" x="67" y="22" width="22" height="44"/>
                  <path class="hr-grid" d="M23 22H89M67 44H89M23 66H89M23 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M67 22H89V66H67Z"/>
                  <rect class="castle-tile-B" x="36" y="35" width="18" height="18" rx="3.5"/>
                  <text class="castle-text-B" x="45" y="44" font-size="9.5">0→</text>
                </svg>
                <figcaption class="ok-text">✓ Black outside, 0 parallel</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Castle Wall gray tiles sitting inside or outside the loop">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="12" y="11" width="44" height="44"/>
                  <rect class="face-in" x="12" y="55" width="22" height="22"/>
                  <rect class="face-out" x="56" y="33" width="44" height="44"/>
                  <path class="hr-grid" d="M12 11H100M56 33H100M12 55H56M12 77H100M12 11V77M34 55V77M56 11V77M78 11V33M100 11V77"/>
                  <path class="hr-line" d="M12 11H56V55H34V77H12Z"/>
                  <rect class="castle-tile-G" x="25" y="24" width="18" height="18" rx="3.5"/>
                  <text class="castle-text-G" x="34" y="30" font-size="8.5">1</text>
                  <text class="castle-text-G" x="34" y="37.5" font-size="7.5">↓</text>
                  <rect class="castle-tile-G" x="69" y="46" width="18" height="18" rx="3.5"/>
                  <text class="castle-text-G" x="78" y="55" font-size="9.5">←1</text>
                </svg>
                <figcaption class="ok-text">✓ Gray: inside or outside</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid unnumbered Castle Wall white inside and black outside tiles">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="12" y="22" width="44" height="44"/>
                  <rect class="face-out" x="56" y="22" width="44" height="44"/>
                  <path class="hr-grid" d="M12 22H100M12 66H100M12 22V66M56 22V66M100 22V66"/>
                  <path class="hr-line" d="M12 22H56V66H12Z"/>
                  <rect class="castle-tile-W" x="25" y="35" width="18" height="18" rx="3.5"/>
                  <rect class="castle-tile-B" x="69" y="35" width="18" height="18" rx="3.5"/>
                </svg>
                <figcaption class="ok-text">✓ Blank: inside/outside only</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-corral" hidden>
            <div class="help-rule-title" id="help-corral-title">Corral numbers (also known as Bag / Cave)</div>
            <p class="help-rule-desc" id="help-corral-desc">Every circled number must lie strictly <b>inside</b> the loop. Its value counts the total number of <b>inside squares</b> visible orthogonally in all four directions (up, down, left, right), <b>including its own square</b>, stopping in each direction at the loop fence or board edge. <i>(In hybrids with Slitherlink, circled numbers are Corral sightline counts and plain numbers are Slitherlink edge counts.)</i></p>
            <div class="help-diagrams">
              <figure class="help-fig" id="help-corral-fig-in">
                <svg viewBox="0 0 112 88" aria-label="Valid Corral square seeing 4 inside squares">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="66" height="22"/>
                  <rect class="face-in" x="45" y="44" width="22" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V44H67V66H45V44H23Z"/>
                  <circle class="corral-badge" cx="56" cy="33" r="8"/>
                  <text class="corral-num" x="56" y="33" font-size="10.5">4</text>
                </svg>
                <figcaption class="ok-text">✓ Inside, sees 4 (1+1+1+1)</figcaption>
              </figure>
              <figure class="help-fig" id="help-corral-fig-bad">
                <svg viewBox="0 0 112 88" aria-label="Invalid Corral square seeing only 3 squares">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="66" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H89V44H23Z"/>
                  <circle class="corral-badge bad" cx="56" cy="33" r="8"/>
                  <text class="corral-num bad" x="56" y="33" font-size="10.5">4</text>
                </svg>
                <figcaption class="bad-text">✕ Only sees 3 squares</figcaption>
              </figure>
              <figure class="help-fig" id="help-corral-fig-out" hidden>
                <svg viewBox="0 0 112 88" aria-label="Valid Outside Corral square seeing 4 outside squares">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-out" x="23" y="22" width="66" height="22"/>
                  <rect class="face-out" x="23" y="44" width="22" height="22"/>
                  <rect class="face-in" x="45" y="44" width="44" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M45 44H89V66H45Z"/>
                  <circle class="corral-badge-O" cx="34" cy="33" r="8"/>
                  <text class="corral-num-O" x="34" y="33" font-size="10.5">4</text>
                </svg>
                <figcaption class="ok-text">✓ Outside, sees 4 Outside</figcaption>
              </figure>
              <figure class="help-fig" id="help-corral-fig-gray" hidden>
                <svg viewBox="0 0 112 88" aria-label="Gray Corral square can be Inside or Outside">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="66" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V44H23Z"/>
                  <circle class="corral-badge-G" cx="56" cy="33" r="8"/>
                  <text class="corral-num-G" x="56" y="33" font-size="10.5">3</text>
                </svg>
                <figcaption class="ok-text">Gray: Inside or Outside</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-inout" hidden>
            <div class="help-rule-title">Inside / Outside squares (IN / OUT)</div>
            <p class="help-rule-desc">Every square marked <b>IN</b> must lie strictly <b>inside</b> the loop, and every square marked <b>OUT</b> must lie strictly <b>outside</b>. Unlabeled squares may lie on either side.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid IN square inside loop and OUT square outside loop">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="44" height="44"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H67V66H23Z"/>
                  <rect class="inout-badge-I" x="26" y="28" width="16" height="10" rx="2.5"/>
                  <text class="inout-text-I" x="34" y="33" font-size="7">IN</text>
                  <rect class="inout-badge-O" x="68" y="50" width="20" height="10" rx="2.5"/>
                  <text class="inout-text-O" x="78" y="55" font-size="7">OUT</text>
                </svg>
                <figcaption class="ok-text">✓ IN inside, OUT outside</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid OUT square inside the loop">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="66" height="44"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <rect class="inout-badge-I" x="26" y="28" width="16" height="10" rx="2.5"/>
                  <text class="inout-text-I" x="34" y="33" font-size="7">IN</text>
                  <rect class="inout-badge-O bad" x="68" y="50" width="20" height="10" rx="2.5"/>
                  <text class="inout-text-O bad" x="78" y="55" font-size="7">OUT</text>
                </svg>
                <figcaption class="bad-text">✕ OUT caught inside</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-sheep" hidden>
            <div class="help-rule-title">Sheep &amp; Wolves</div>
            <p class="help-rule-desc">Every <b>sheep</b> must lie strictly <b>inside</b> the loop, and every <b>wolf</b> must lie strictly <b>outside</b>. Unmarked squares may lie on either side.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid sheep inside loop and wolf outside loop">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="44" height="44"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H67V66H23Z"/>
                  <g class="sw-icon sw-sheep" transform="translate(34,33) scale(0.68)">
                    <rect x="-5.4" y="3.4" width="2.4" height="6.8" rx="1.1" class="sw-sheep-head"/>
                    <rect x="2.6" y="3.4" width="2.4" height="6.8" rx="1.1" class="sw-sheep-head"/>
                    <path d="M-8.8 -2.8 C-10.2 -5.0 -7.6 -7.8 -5.0 -6.8 C-3.6 -9.4 0.4 -9.4 1.8 -7.0 C4.6 -8.4 8.0 -6.4 7.2 -3.4 C9.4 -2.0 8.8 1.6 6.4 2.4 C6.8 4.8 4.2 6.4 2.0 5.2 C0.6 6.6 -2.4 6.6 -3.8 5.2 C-6.4 6.2 -9.4 4.2 -8.6 1.6 C-10.6 0.4 -10.4 -2.0 -8.8 -2.8 Z" class="sw-wool"/>
                    <path d="M6.4 -4.8 C9.2 -5.6 11.8 -4.0 12.0 -1.2 C12.2 1.0 10.4 2.6 8.2 2.4 C6.2 2.2 5.2 0.4 5.4 -1.8 Z" class="sw-sheep-head"/>
                    <ellipse cx="5.2" cy="-1.2" rx="2.0" ry="1.15" transform="rotate(-35 5.2 -1.2)" class="sw-sheep-head"/>
                    <circle cx="9.2" cy="-2.0" r="1.15" class="sw-sheep-eye"/>
                  </g>
                  <g class="sw-icon sw-wolf" transform="translate(78,55) scale(0.68)">
                    <path d="M6.4 -1.0 C9.6 -2.4 12.0 -0.4 11.6 2.8 C10.8 5.0 8.4 4.6 6.8 2.6 Z" class="sw-wolf-body"/>
                    <path d="M-6.4 -3.4 L-5.2 -9.2 L-2.4 -5.4 L0.0 -8.8 L1.2 -4.2 C3.8 -3.6 6.4 -2.8 7.6 -0.6 C8.4 1.2 7.6 3.4 6.0 4.0 L7.6 9.6 L5.2 9.6 L3.6 4.0 L-1.6 3.8 L-2.0 9.6 L-4.4 9.6 L-4.6 3.4 C-6.2 3.0 -7.0 1.8 -7.2 0.6 L-11.6 -0.2 C-12.2 -0.6 -12.0 -1.6 -11.4 -2.0 L-7.2 -3.4 Z" class="sw-wolf-body"/>
                    <path d="M-6.2 0.8 C-5.4 2.6 -2.8 3.2 2.8 3.0 C4.6 2.8 5.4 2.0 4.8 1.0 C2.0 1.4 -2.2 1.2 -5.4 -0.2 Z" class="sw-wolf-muzzle"/>
                    <circle cx="-11.4" cy="-1.1" r="1.0" class="sw-wolf-nose"/>
                    <path d="M-7.2 -2.8 L-4.6 -3.6 L-5.4 -1.6 Z" class="sw-wolf-eye"/>
                  </g>
                </svg>
                <figcaption class="ok-text">✓ Sheep inside, wolf outside</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid wolf caught inside the loop">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="66" height="44"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <g class="sw-icon sw-sheep" transform="translate(34,33) scale(0.68)">
                    <rect x="-5.4" y="3.4" width="2.4" height="6.8" rx="1.1" class="sw-sheep-head"/>
                    <rect x="2.6" y="3.4" width="2.4" height="6.8" rx="1.1" class="sw-sheep-head"/>
                    <path d="M-8.8 -2.8 C-10.2 -5.0 -7.6 -7.8 -5.0 -6.8 C-3.6 -9.4 0.4 -9.4 1.8 -7.0 C4.6 -8.4 8.0 -6.4 7.2 -3.4 C9.4 -2.0 8.8 1.6 6.4 2.4 C6.8 4.8 4.2 6.4 2.0 5.2 C0.6 6.6 -2.4 6.6 -3.8 5.2 C-6.4 6.2 -9.4 4.2 -8.6 1.6 C-10.6 0.4 -10.4 -2.0 -8.8 -2.8 Z" class="sw-wool"/>
                    <path d="M6.4 -4.8 C9.2 -5.6 11.8 -4.0 12.0 -1.2 C12.2 1.0 10.4 2.6 8.2 2.4 C6.2 2.2 5.2 0.4 5.4 -1.8 Z" class="sw-sheep-head"/>
                    <ellipse cx="5.2" cy="-1.2" rx="2.0" ry="1.15" transform="rotate(-35 5.2 -1.2)" class="sw-sheep-head"/>
                    <circle cx="9.2" cy="-2.0" r="1.15" class="sw-sheep-eye"/>
                  </g>
                  <g class="sw-icon sw-wolf bad" transform="translate(78,55) scale(0.68)">
                    <path d="M6.4 -1.0 C9.6 -2.4 12.0 -0.4 11.6 2.8 C10.8 5.0 8.4 4.6 6.8 2.6 Z" class="sw-wolf-body"/>
                    <path d="M-6.4 -3.4 L-5.2 -9.2 L-2.4 -5.4 L0.0 -8.8 L1.2 -4.2 C3.8 -3.6 6.4 -2.8 7.6 -0.6 C8.4 1.2 7.6 3.4 6.0 4.0 L7.6 9.6 L5.2 9.6 L3.6 4.0 L-1.6 3.8 L-2.0 9.6 L-4.4 9.6 L-4.6 3.4 C-6.2 3.0 -7.0 1.8 -7.2 0.6 L-11.6 -0.2 C-12.2 -0.6 -12.0 -1.6 -11.4 -2.0 L-7.2 -3.4 Z" class="sw-wolf-body"/>
                    <path d="M-6.2 0.8 C-5.4 2.6 -2.8 3.2 2.8 3.0 C4.6 2.8 5.4 2.0 4.8 1.0 C2.0 1.4 -2.2 1.2 -5.4 -0.2 Z" class="sw-wolf-muzzle"/>
                    <circle cx="-11.4" cy="-1.1" r="1.0" class="sw-wolf-nose"/>
                    <path d="M-7.2 -2.8 L-4.6 -3.6 L-5.4 -1.6 Z" class="sw-wolf-eye"/>
                  </g>
                </svg>
                <figcaption class="bad-text">✕ Wolf caught inside</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-myopia" hidden>
            <div class="help-rule-title">Myopia arrows</div>
            <p class="help-rule-desc">Arrows inside a square point in <b>all</b> orthogonal directions that tie for the <b>nearest</b> loop segment from that square. Every direction without an arrow must either hit the loop strictly farther away or not hit it at all. Arrow squares may sit inside or outside the loop.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Myopia arrows pointing to nearest loop segments">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H67V44H89V66H23Z"/>
                  <circle class="myopia-hub" cx="56" cy="33" r="1.4"/>
                  <path class="myopia-arrow" d="M56 32L56 26M54 28.5L56 26L58 28.5M57 33L63 33M60.5 31L63 33L60.5 35"/>
                </svg>
                <figcaption class="ok-text">✓ Nearest segments: up &amp; right (dist 1)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Myopia arrow missing a closer segment">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H67V44H89V66H23Z"/>
                  <circle class="myopia-hub bad" cx="56" cy="33" r="1.4"/>
                  <path class="myopia-arrow bad" d="M57 33L63 33M60.5 31L63 33L60.5 35"/>
                </svg>
                <figcaption class="bad-text">✕ Up is equally close (dist 1)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-geradeweg" hidden>
            <div class="help-rule-title">Geradeweg squares</div>
            <p class="help-rule-desc">The loop must pass through every numbered square. If it goes <b>straight through</b> a square, that straight segment must have exact length <b>n</b>. If it <b>turns 90°</b> at a square, <b>both</b> orthogonal straight arms meeting there must each have length <b>n</b> (so a <b>1</b> must always turn with two length-1 arms).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Geradeweg turn with two length-2 arms">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H67V66H23Z"/>
                  <rect class="gerade-circle" x="15.5" y="14.5" width="15" height="15" rx="2.4"/>
                  <text class="gerade-text" x="23" y="22" font-size="11">2</text>
                  <rect class="gerade-circle" x="37.5" y="58.5" width="15" height="15" rx="2.4"/>
                  <text class="gerade-text" x="45" y="66" font-size="11">2</text>
                </svg>
                <figcaption class="ok-text">✓ Turn: both arms length 2; straight: length 2</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Geradeweg turn with unequal arm lengths">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <rect class="gerade-circle bad" x="15.5" y="14.5" width="15" height="15" rx="2.4"/>
                  <text class="gerade-text bad" x="23" y="22" font-size="11">2</text>
                </svg>
                <figcaption class="bad-text">✕ Horizontal arm is length 3, not 2</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-shingoki-white" hidden>
            <div class="help-rule-title">White diamond (straight)</div>
            <p class="help-rule-desc">Go <b>straight through</b>. The number equals the <b>total length</b> of that straight segment.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Shingoki white 3 on length-3 straight segment">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <polygon class="shingoki-w" points="45,12.5 54.5,22 45,31.5 35.5,22"/>
                  <text class="shingoki-text-w" x="45" y="22" font-size="10">3</text>
                </svg>
                <figcaption class="ok-text">✓ Straight, length 3 (1+2)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Shingoki white diamond turning 90 degrees">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H67V66H23Z"/>
                  <polygon class="shingoki-w bad" points="67,12.5 76.5,22 67,31.5 57.5,22"/>
                  <text class="shingoki-text-w bad" x="67" y="22" font-size="10">3</text>
                </svg>
                <figcaption class="bad-text">✕ Turns at white diamond</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-shingoki-black" hidden>
            <div class="help-rule-title">Dark diamond (turn)</div>
            <p class="help-rule-desc"><b>Turn 90°</b> here. The number equals the <b>sum of both</b> straight arms leaving the corner.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Shingoki dark 5 turning with arms 2 and 3">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <polygon class="shingoki-b" points="89,56.5 98.5,66 89,75.5 79.5,66"/>
                  <text class="shingoki-text-b" x="89" y="66" font-size="10">5</text>
                </svg>
                <figcaption class="ok-text">✓ Turn: arms 2 + 3 = 5</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Shingoki dark 5 with arms summing to 4">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H67V66H23Z"/>
                  <polygon class="shingoki-b bad" points="23,56.5 32.5,66 23,75.5 13.5,66"/>
                  <text class="shingoki-text-b bad" x="23" y="66" font-size="10">5</text>
                </svg>
                <figcaption class="bad-text">✕ Arms sum to 4, not 5</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-shingoki-gray" hidden>
            <div class="help-rule-title">Gray diamond (straight or turn)</div>
            <p class="help-rule-desc">May go <b>straight</b> or <b>turn 90°</b>. Either way, the number equals the <b>sum of both</b> straight arms leaving the diamond.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Shingoki gray 3 going straight and gray 5 turning">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <polygon class="shingoki-g" points="45,12.5 54.5,22 45,31.5 35.5,22"/>
                  <text class="shingoki-text-g" x="45" y="22" font-size="10">3</text>
                  <polygon class="shingoki-g" points="89,56.5 98.5,66 89,75.5 79.5,66"/>
                  <text class="shingoki-text-g" x="89" y="66" font-size="10">5</text>
                </svg>
                <figcaption class="ok-text">✓ Straight (3) or turn (2+3=5)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Shingoki gray 5 with arms summing to 4">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H67V66H23Z"/>
                  <polygon class="shingoki-g bad" points="23,56.5 32.5,66 23,75.5 13.5,66"/>
                  <text class="shingoki-text-g bad" x="23" y="66" font-size="10">5</text>
                </svg>
                <figcaption class="bad-text">✕ Arms sum to 4, not 5</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-balance-white" hidden>
            <div class="help-rule-title">White hexagon (equal arms)</div>
            <p class="help-rule-desc">Pass through (<b>straight or 90° turn</b>). Both straight arms leaving the hexagon have <b>equal length</b>; a number gives their <b>sum</b>.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Balance Loop white 4 turn and blank white straight">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H67V66H23Z"/>
                  <polygon class="balance-w" points="14.2,22 18.6,14.4 27.4,14.4 31.8,22 27.4,29.6 18.6,29.6"/>
                  <text class="balance-text-w" x="23" y="22" font-size="11">4</text>
                  <polygon class="balance-w" points="36.2,66 40.6,58.4 49.4,58.4 53.8,66 49.4,73.6 40.6,73.6"/>
                </svg>
                <figcaption class="ok-text">✓ Equal arms (2+2 turn, 1+1 straight)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Balance Loop white 4 with unequal arms 1 and 2">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <polygon class="balance-w bad" points="36.2,22 40.6,14.4 49.4,14.4 53.8,22 49.4,29.6 40.6,29.6"/>
                  <text class="balance-text-w bad" x="45" y="22" font-size="11">4</text>
                </svg>
                <figcaption class="bad-text">✕ Unequal arms (1 vs. 2)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-balance-black" hidden>
            <div class="help-rule-title">Dark hexagon (unequal arms)</div>
            <p class="help-rule-desc">Pass through (<b>straight or 90° turn</b>). The two straight arms leaving the hexagon have <b>unequal length</b>; a number gives their <b>sum</b>.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Balance Loop dark 5 turn and blank dark straight">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <polygon class="balance-b" points="80.2,66 84.6,58.4 93.4,58.4 97.8,66 93.4,73.6 84.6,73.6"/>
                  <text class="balance-text-b" x="89" y="66" font-size="11">5</text>
                  <polygon class="balance-b" points="36.2,22 40.6,14.4 49.4,14.4 53.8,22 49.4,29.6 40.6,29.6"/>
                </svg>
                <figcaption class="ok-text">✓ Unequal arms (2+3 turn, 1+2 straight)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Balance Loop dark hexagon with equal arms 2 and 2">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H67V66H23Z"/>
                  <polygon class="balance-b bad" points="58.2,66 62.6,58.4 71.4,58.4 75.8,66 71.4,73.6 62.6,73.6"/>
                </svg>
                <figcaption class="bad-text">✕ Equal arms (2 vs. 2)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-entryexit" hidden>
            <div class="help-rule-title">Entry-Exit regions</div>
            <p class="help-rule-desc">Thick borders divide the grid into rooms. The loop visits every dot and must <b>enter and exit each room exactly once</b> (2 border crossings per region).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Entry-Exit loop entering and exiting each region once">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 33H89M23 55H89M23 33V55M45 33V55M67 33V55M89 33V55"/>
                  <path class="region-borders" d="M12 22H100V66H12ZM56 22V66"/>
                  <path class="hr-line" d="M23 33H89V55H23Z"/>
                </svg>
                <figcaption class="ok-text">✓ Enters each room once (2 crossings)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Entry-Exit loop entering the same room twice">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 15H89M23 35H89M23 55H89M23 75H89M23 15V75M45 15V75M67 15V75M89 15V75"/>
                  <path class="region-borders" d="M12 5H100V85H12ZM56 5V85"/>
                  <path class="region-bad" d="M15 8H53V82H15Z"/>
                  <path class="hr-line-bad" d="M23 15H89V35H45V55H89V75H23Z"/>
                </svg>
                <figcaption class="bad-text">✕ Enters left room twice (4 crossings)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-doubleback" hidden>
            <div class="help-rule-title">Double Back regions</div>
            <p class="help-rule-desc">Thick borders divide the grid into rooms. The loop visits every dot and must <b>enter and exit each room exactly twice</b> (4 border crossings per region).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Double Back loop entering and exiting each region twice">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 15H89M23 35H89M23 55H89M23 75H89M23 15V75M45 15V75M67 15V75M89 15V75"/>
                  <path class="region-borders" d="M12 5H100V85H12ZM56 5V85"/>
                  <path class="hr-line" d="M23 15H89V35H45V55H89V75H23Z"/>
                </svg>
                <figcaption class="ok-text">✓ Enters each room twice (4 crossings)</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Double Back loop entering each room only once">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 33H89M23 55H89M23 33V55M45 33V55M67 33V55M89 33V55"/>
                  <path class="region-borders" d="M12 22H100V66H12ZM56 22V66"/>
                  <path class="region-bad" d="M15 25H53V63H15Z"/>
                  <path class="hr-line-bad" d="M23 33H89V55H23Z"/>
                </svg>
                <figcaption class="bad-text">✕ Only entered once (2 crossings)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-detour" hidden>
            <div class="help-rule-title">Detour regions</div>
            <p class="help-rule-desc">Thick borders divide the grid into rooms and the loop visits every dot. A corner number counts how many <b>90° turns</b> the loop makes at dots inside that room (unnumbered rooms have no turn limit).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Detour region with 2 turns matching corner number 2">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="region-borders" d="M12 11H100V77H12ZM56 11V55H12"/>
                  <text class="detour-num" x="18" y="17" font-size="9.5">2</text>
                  <path class="hr-line" d="M23 22H89V66H67V44H45V66H23Z"/>
                </svg>
                <figcaption class="ok-text">✓ 2 turns in the 2-room</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Detour region with 3 turns instead of 2">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="region-borders" d="M12 11H100V77H12ZM56 11V55H12"/>
                  <path class="region-bad" d="M15 14H53V52H15Z"/>
                  <text class="detour-num bad" x="18" y="17" font-size="9.5">2</text>
                  <path class="hr-line-bad" d="M23 22H45V44H67V22H89V66H23Z"/>
                </svg>
                <figcaption class="bad-text">✕ 3 turns in room (needs 2)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-blockslither" hidden>
            <div class="help-rule-title">Block Slitherlink</div>
            <p class="help-rule-desc">Like Slitherlink, each number counts how many <b>unit border segments</b> around its square or merged polyomino block belong to the loop. The loop <b>cannot cut through</b> a merged block; blank squares or blank blocks have no edge-count rule.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Block Slitherlink 2x2 6-block and 1x2 4-block">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="bs-block-fill" x="23" y="11" width="44" height="44"/>
                  <rect class="bs-block-fill" x="23" y="55" width="44" height="22"/>
                  <path class="hr-grid" d="M23 11H89M67 33H89M23 55H89M23 77H89M23 11V77M67 11V77M89 11V77"/>
                  <path class="bs-block-border" d="M23 11H67V55H23ZM23 55H67V77H23Z"/>
                  <path class="hr-line" d="M23 11H67V77H23Z"/>
                  <text class="bs-num" x="45" y="33" font-size="13">6</text>
                  <text class="bs-num" x="45" y="66" font-size="12">4</text>
                </svg>
                <figcaption class="ok-text">✓ 6 of 8 sides &amp; 4 of 6 sides</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Block Slitherlink 2x2 6-block with 7 drawn sides">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="bs-block-fill bad" x="23" y="11" width="44" height="44"/>
                  <path class="hr-grid" d="M23 11H89M67 33H89M23 55H89M23 77H89M23 11V77M45 55V77M67 11V77M89 11V77"/>
                  <path class="bs-block-border bad" d="M23 11H67V55H23Z"/>
                  <path class="hr-line-bad" d="M23 11H67V55H45V77H23Z"/>
                  <text class="bs-num bad" x="45" y="33" font-size="13">6</text>
                </svg>
                <figcaption class="bad-text">✕ 7 drawn sides (needs 6)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-dotchi" hidden>
            <div class="help-rule-title">Dotchi-Loop</div>
            <p class="help-rule-desc">Thick borders divide the grid into rooms. Visit every <b>white circle</b> and avoid every <b>black circle</b> (empty dots are optional). Inside each room, the loop must either go <b>straight</b> through all white circles or <b>turn 90°</b> at all white circles (each room chooses independently).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Dotchi-Loop: left room white circles all turn, right room white circles all go straight, black circle avoided">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M45 66H89M23 22V44M45 22V66M67 22V66M89 22V66"/>
                  <path class="region-borders" d="M12 11H100V77H12ZM56 11V77"/>
                  <path class="hr-line" d="M23 22H89V66H45V44H23Z"/>
                  <circle class="dotchi-w" cx="23" cy="22" r="5.5"/>
                  <circle class="dotchi-w" cx="45" cy="44" r="5.5"/>
                  <circle class="dotchi-b" cx="23" cy="66" r="5.2"/>
                  <circle class="dotchi-w" cx="67" cy="22" r="5.5"/>
                  <circle class="dotchi-w" cx="89" cy="44" r="5.5"/>
                </svg>
                <figcaption class="ok-text">✓ Left room turns; right goes straight</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Dotchi-Loop: left room mixes a turn and a straight white circle">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M45 66H89M23 22V44M45 22V66M67 22V66M89 22V66"/>
                  <path class="region-borders" d="M12 11H100V77H12ZM56 11V77"/>
                  <path class="region-bad" d="M15 14H53V74H15Z"/>
                  <path class="hr-line-bad" d="M23 22H89V66H45V44H23Z"/>
                  <circle class="dotchi-w bad" cx="23" cy="22" r="5.5"/>
                  <circle class="dotchi-w bad" cx="45" cy="22" r="5.5"/>
                  <circle class="dotchi-b" cx="23" cy="66" r="5.2"/>
                  <circle class="dotchi-w" cx="67" cy="22" r="5.5"/>
                  <circle class="dotchi-w" cx="89" cy="44" r="5.5"/>
                </svg>
                <figcaption class="bad-text">✕ Room mixes turn &amp; straight</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-waterwalk" hidden>
            <div class="help-rule-title">Water Walk</div>
            <p class="help-rule-desc">Blue wave tiles mark <b>Water</b> intersections; numbered circles mark <b>Land</b> clues that the loop must visit (empty dots and water tiles are optional). The loop may cross at most <b>2 consecutive Water tiles</b> in a row. Each number equals the exact count of consecutive <b>Land dots</b> (turns allowed) in the uninterrupted land stretch containing it.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Water Walk loop: 2 water tiles in a row, land sections of length 4 and 3">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <rect class="ww-water" x="36.5" y="13.5" width="17" height="17" rx="3.2"/>
                  <path class="ww-wave" d="M40.5 19.5Q42.8 18 45 19.5T49.5 19.5M40.5 24.5Q42.8 23 45 24.5T49.5 24.5"/>
                  <rect class="ww-water" x="58.5" y="13.5" width="17" height="17" rx="3.2"/>
                  <path class="ww-wave" d="M62.5 19.5Q64.8 18 67 19.5T71.5 19.5M62.5 24.5Q64.8 23 67 24.5T71.5 24.5"/>
                  <rect class="ww-water" x="58.5" y="57.5" width="17" height="17" rx="3.2"/>
                  <path class="ww-wave" d="M62.5 63.5Q64.8 62 67 63.5T71.5 63.5M62.5 68.5Q64.8 67 67 68.5T71.5 68.5"/>
                  <path class="hr-line" d="M23 22H89V66H45V44H23Z"/>
                  <circle class="ww-num-circle" cx="23" cy="22" r="6.8"/>
                  <text class="ww-num-text" x="23" y="22" font-size="9">4</text>
                  <circle class="ww-num-circle" cx="89" cy="44" r="6.8"/>
                  <text class="ww-num-text" x="89" y="44" font-size="9">3</text>
                </svg>
                <figcaption class="ok-text">✓ Max 2 water; land stretches match</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Water Walk loop crossing 3 consecutive water tiles">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <rect class="ww-water bad" x="36.5" y="13.5" width="17" height="17" rx="3.2"/>
                  <path class="ww-wave bad" d="M40.5 19.5Q42.8 18 45 19.5T49.5 19.5M40.5 24.5Q42.8 23 45 24.5T49.5 24.5"/>
                  <rect class="ww-water bad" x="58.5" y="13.5" width="17" height="17" rx="3.2"/>
                  <path class="ww-wave bad" d="M62.5 19.5Q64.8 18 67 19.5T71.5 19.5M62.5 24.5Q64.8 23 67 24.5T71.5 24.5"/>
                  <rect class="ww-water bad" x="80.5" y="13.5" width="17" height="17" rx="3.2"/>
                  <path class="ww-wave bad" d="M84.5 19.5Q86.8 18 89 19.5T93.5 19.5M84.5 24.5Q86.8 23 89 24.5T93.5 24.5"/>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <circle class="ww-num-circle" cx="23" cy="66" r="6.8"/>
                  <text class="ww-num-text" x="23" y="66" font-size="9">7</text>
                </svg>
                <figcaption class="bad-text">✕ 3 water tiles in a row</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-vslither" hidden>
            <div class="help-rule-title">Vertex Slitherlink</div>
            <p class="help-rule-desc">Each corner-bracketed number (<b>0–4</b>) sits inside a square and counts how many of that square’s <b>four corners (dots)</b> the loop visits — not how many sides it uses. Blank squares can have any number of visited corners.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Vertex Slitherlink: 4 visits all 4 corners, 3 visits 3 corners, 1 visits 1 corner">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="vslither-corners" d="M26.6 27.9V25.6H28.9M39.1 25.6H41.4V27.9M41.4 38.1V40.4H39.1M28.9 40.4H26.6V38.1"/>
                  <text class="vslither-num" x="34" y="33" font-size="11">4</text>
                  <path class="vslither-corners" d="M48.6 49.9V47.6H50.9M61.1 47.6H63.4V49.9M63.4 60.1V62.4H61.1M50.9 62.4H48.6V60.1"/>
                  <text class="vslither-num" x="56" y="55" font-size="11">3</text>
                  <path class="vslither-corners" d="M70.6 49.9V47.6H72.9M83.1 47.6H85.4V49.9M85.4 60.1V62.4H83.1M72.9 62.4H70.6V60.1"/>
                  <text class="vslither-num" x="78" y="55" font-size="11">1</text>
                  <path class="hr-line" d="M23 22H67V44H45V66H23Z"/>
                </svg>
                <figcaption class="ok-text">✓ Visited corners: 4, 3, and 1</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Vertex Slitherlink: a 1 square cannot have a side on the loop because each side visits 2 corners">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="vslither-corners bad" d="M48.6 27.9V25.6H50.9M61.1 25.6H63.4V27.9M63.4 38.1V40.4H61.1M50.9 40.4H48.6V38.1"/>
                  <text class="vslither-num bad" x="56" y="33" font-size="11">1</text>
                  <path class="hr-line-bad" d="M23 22H45V44H23Z"/>
                </svg>
                <figcaption class="bad-text">✕ 1 visits 2 corners along a side</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-mukkonn" hidden>
            <div class="help-rule-title">Mukkonn Enn</div>
            <p class="help-rule-desc">Clue tiles show <b>1–4 directional numbers</b> (top, right, bottom, left). Whenever the loop leaves that dot in a numbered direction, it must run straight for <b>exactly that many segments</b> before turning 90°. Numbers in unused directions are ignored.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Mukkonn Enn: full-board loop leaving right for 2 and left for 1; unused bottom 2 is ignored">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line" d="M23 22H89V66H67V44H45V66H23Z"/>
                  <rect class="mukkonn-tile" x="37" y="14" width="16" height="16" rx="2"/>
                  <path class="mukkonn-cross" d="M38.2 15.2L51.8 28.8M51.8 15.2L38.2 28.8"/>
                  <text class="mukkonn-text" x="49.5" y="22" font-size="6.2">2</text>
                  <text class="mukkonn-text" x="45" y="26.6" font-size="6.2">2</text>
                  <text class="mukkonn-text" x="40.5" y="22" font-size="6.2">1</text>
                </svg>
                <figcaption class="ok-text">✓ Right 2 &amp; left 1; down 2 ignored</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Mukkonn Enn: full-board loop leaving right for 2 segments breaks the right 1 clue">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="hr-line-bad" d="M23 22H89V66H67V44H45V66H23Z"/>
                  <rect class="mukkonn-tile bad" x="37" y="14" width="16" height="16" rx="2"/>
                  <path class="mukkonn-cross bad" d="M38.2 15.2L51.8 28.8M51.8 15.2L38.2 28.8"/>
                  <text class="mukkonn-text bad" x="49.5" y="22" font-size="6.2">1</text>
                  <text class="mukkonn-text bad" x="40.5" y="22" font-size="6.2">1</text>
                </svg>
                <figcaption class="bad-text">✕ Right arm is 2, not 1</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card help-rule-card--wide" id="help-card-maxiloop" hidden>
            <div class="help-rule-title">Maxi Loop</div>
            <p class="help-rule-desc">Thick borders divide the grid into rooms, and the loop visits every dot. A corner number <b>n</b> tells the <b>exact longest unbroken stay</b> (consecutive dots, turns allowed) inside that room: no visit may exceed <b>n</b> dots, and at least one visit must reach <b>n</b> dots. Unnumbered rooms have no cap.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Maxi Loop: a 3-region has visits of length 3 and 1, matching corner number 3">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="region-borders" d="M12 11H100V77H12ZM56 11V55H12"/>
                  <text class="maxiloop-num" x="18" y="17" font-size="9.5">3</text>
                  <path class="hr-line" d="M23 22H89V66H67V44H45V66H23Z"/>
                </svg>
                <figcaption class="ok-text">✓ Longest stay in 3-room is 3</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Maxi Loop: a 2-region has a 4-dot continuous stay, exceeding corner number 2">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <path class="region-borders" d="M12 11H100V77H12ZM56 11V55H12"/>
                  <path class="region-bad" d="M15 14H53V52H15Z"/>
                  <text class="maxiloop-num bad" x="18" y="17" font-size="9.5">2</text>
                  <path class="hr-line-bad" d="M23 22H45V44H67V22H89V66H23Z"/>
                </svg>
                <figcaption class="bad-text">✕ 4 consecutive dots exceeds 2</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-switchback-hairpin" hidden>
            <div class="help-rule-title">Switchback U</div>
            <p class="help-rule-desc">Go <b>straight through</b> the badge. Follow that straight segment to its two 90° turning ends — both ends must bend to the <b>same side</b> (any orientation).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Switchback U: straight horizontal segment with both ends turning upward">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22V44H89V22"/>
                  <g class="sb-badge sb-u" transform="translate(45,44) rotate(-45)">
                    <circle class="sb-ring" r="8.0"/>
                    <path class="sb-glyph" d="M -3.36 -3.36 L -3.36 0.64 A 3.36 3.36 0 0 0 3.36 0.64 L 3.36 -3.36" stroke-width="2.5"/>
                  </g>
                </svg>
                <figcaption class="ok-text">✓ Both ends turn same side</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Switchback U: left end turns upward while right end turns downward">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22V44H67V66"/>
                  <g class="sb-badge sb-u bad" transform="translate(45,44) rotate(-45)">
                    <circle class="sb-ring" r="8.0"/>
                    <path class="sb-glyph" d="M -3.36 -3.36 L -3.36 0.64 A 3.36 3.36 0 0 0 3.36 0.64 L 3.36 -3.36" stroke-width="2.5"/>
                  </g>
                </svg>
                <figcaption class="bad-text">✕ Ends turn opposite sides</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-switchback-chicane" hidden>
            <div class="help-rule-title">Switchback Z</div>
            <p class="help-rule-desc">Go <b>straight through</b> the badge. Follow that straight segment to its two 90° turning ends — the two ends must bend to <b>opposite sides</b> (any orientation).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Switchback Z: straight horizontal segment with left end turning upward and right end turning downward">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22V44H67V66"/>
                  <g class="sb-badge sb-s" transform="translate(45,44) rotate(-45)">
                    <circle class="sb-ring" r="8.0"/>
                    <path class="sb-glyph" d="M -3.84 -3.04 L 0.32 -3.04 L -0.32 3.04 L 3.84 3.04" stroke-width="2.5"/>
                  </g>
                </svg>
                <figcaption class="ok-text">✓ Ends turn opposite sides</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Switchback Z: both ends turning upward to the same side">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22V44H89V22"/>
                  <g class="sb-badge sb-s bad" transform="translate(45,44) rotate(-45)">
                    <circle class="sb-ring" r="8.0"/>
                    <path class="sb-glyph" d="M -3.84 -3.04 L 0.32 -3.04 L -0.32 3.04 L 3.84 3.04" stroke-width="2.5"/>
                  </g>
                </svg>
                <figcaption class="bad-text">✕ Both ends turn same side</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-innieoutie-innie" hidden>
            <div class="help-rule-title">Cove Corner</div>
            <p class="help-rule-desc">Make a <b>90° turn</b> at the solid badge with <b>3 <span class="hr-swatch hr-swatch-in" aria-hidden="true"></span>Inside</b> squares and <b>1 <span class="hr-swatch hr-swatch-out" aria-hidden="true"></span>Outside</b> square around it.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Cove corner: 90 degree turn surrounded by 3 Inside squares and 1 Outside square">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="22" height="22"/>
                  <rect class="face-in" x="23" y="44" width="22" height="22"/>
                  <rect class="face-in" x="45" y="44" width="22" height="22"/>
                  <rect class="face-out" x="45" y="22" width="22" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22H45V44H67V66H23Z"/>
                  <g class="iio-badge iio-in" transform="translate(45,44)">
                    <circle class="iio-halo" r="7.4"/>
                    <circle class="iio-ring" r="6.4"/>
                    <circle class="iio-pip" r="2.2"/>
                  </g>
                </svg>
                <figcaption class="ok-text">✓ 3 Inside, 1 Outside</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Cove corner: only 1 Inside square and 3 Outside squares">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-out" x="23" y="22" width="22" height="22"/>
                  <rect class="face-out" x="45" y="22" width="22" height="22"/>
                  <rect class="face-out" x="23" y="44" width="22" height="22"/>
                  <rect class="face-in" x="45" y="44" width="44" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M45 44H89V66H45Z"/>
                  <g class="iio-badge iio-in bad" transform="translate(45,44)">
                    <circle class="iio-halo" r="7.4"/>
                    <circle class="iio-ring" r="6.4"/>
                    <circle class="iio-pip" r="2.2"/>
                  </g>
                </svg>
                <figcaption class="bad-text">✕ Only 1 Inside square</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-innieoutie-outie" hidden>
            <div class="help-rule-title">Cape Corner</div>
            <p class="help-rule-desc">Make a <b>90° turn</b> at the hollow ring with <b>3 <span class="hr-swatch hr-swatch-out" aria-hidden="true"></span>Outside</b> squares and <b>1 <span class="hr-swatch hr-swatch-in" aria-hidden="true"></span>Inside</b> square around it.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Cape corner: 90 degree turn surrounded by 3 Outside squares and 1 Inside square">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-out" x="23" y="22" width="22" height="22"/>
                  <rect class="face-out" x="45" y="22" width="22" height="22"/>
                  <rect class="face-out" x="23" y="44" width="22" height="22"/>
                  <rect class="face-in" x="45" y="44" width="44" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M45 44H89V66H45Z"/>
                  <g class="iio-badge iio-out" transform="translate(45,44)">
                    <circle class="iio-halo" r="7.4"/>
                    <circle class="iio-ring" r="6.3"/>
                  </g>
                </svg>
                <figcaption class="ok-text">✓ 3 Outside, 1 Inside</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Cape corner: 3 Inside squares and 1 Outside square">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect class="face-in" x="23" y="22" width="22" height="22"/>
                  <rect class="face-in" x="23" y="44" width="22" height="22"/>
                  <rect class="face-in" x="45" y="44" width="22" height="22"/>
                  <rect class="face-out" x="45" y="22" width="22" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22H45V44H67V66H23Z"/>
                  <g class="iio-badge iio-out bad" transform="translate(45,44)">
                    <circle class="iio-halo" r="7.4"/>
                    <circle class="iio-ring" r="6.3"/>
                  </g>
                </svg>
                <figcaption class="bad-text">✕ 3 Inside squares</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-innieoutie-border" hidden>
            <div class="help-rule-title">Board Edges &amp; Corners</div>
            <p class="help-rule-desc">The soft shaded rim around the grid is <b><span class="hr-swatch hr-swatch-out" aria-hidden="true"></span>Outside</b> — squares off the board always count as Outside. A <b>corner Cape</b> already touches 3 off-board Outside squares (so its 1 grid square must be <b><span class="hr-swatch hr-swatch-in" aria-hidden="true"></span>Inside</b>), and a <b>border Cape</b> touches 2 off-board Outside squares (so it must turn inward, with 1 Inside and 1 Outside grid square).</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid border and corner Capes: off-board rim counts as Outside, so corner Cape encloses its 1 grid square and border Cape turns inward">
                  <defs>
                    <linearGradient id="hr-iio-mt1" x1="0" y1="1" x2="0" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <linearGradient id="hr-iio-mb1" x1="0" y1="0" x2="0" y2="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <linearGradient id="hr-iio-ml1" x1="1" y1="0" x2="0" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <linearGradient id="hr-iio-mr1" x1="0" y1="0" x2="1" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <radialGradient id="hr-iio-mtl1" cx="1" cy="1" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                    <radialGradient id="hr-iio-mtr1" cx="0" cy="1" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                    <radialGradient id="hr-iio-mbl1" cx="1" cy="0" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                    <radialGradient id="hr-iio-mbr1" cx="0" cy="0" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                  </defs>
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect x="23" y="8" width="66" height="14" fill="url(#hr-iio-mt1)"/>
                  <rect x="23" y="66" width="66" height="14" fill="url(#hr-iio-mb1)"/>
                  <rect x="9" y="22" width="14" height="44" fill="url(#hr-iio-ml1)"/>
                  <rect x="89" y="22" width="14" height="44" fill="url(#hr-iio-mr1)"/>
                  <rect x="9" y="8" width="14" height="14" fill="url(#hr-iio-mtl1)"/>
                  <rect x="89" y="8" width="14" height="14" fill="url(#hr-iio-mtr1)"/>
                  <rect x="9" y="66" width="14" height="14" fill="url(#hr-iio-mbl1)"/>
                  <rect x="89" y="66" width="14" height="14" fill="url(#hr-iio-mbr1)"/>
                  <rect class="face-in" x="23" y="22" width="22" height="22"/>
                  <rect class="face-out" x="45" y="22" width="22" height="22"/>
                  <rect class="face-in" x="67" y="22" width="22" height="22"/>
                  <rect class="face-in" x="23" y="44" width="66" height="22"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="45" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22H45V44H67V22H89V66H23Z"/>
                  <g class="iio-badge iio-out" transform="translate(23,22)">
                    <circle class="iio-halo" r="7.4"/>
                    <circle class="iio-ring" r="6.3"/>
                  </g>
                  <g class="iio-badge iio-out" transform="translate(67,22)">
                    <circle class="iio-halo" r="7.4"/>
                    <circle class="iio-ring" r="6.3"/>
                  </g>
                </svg>
                <figcaption class="ok-text">✓ Off-board counts as Outside</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid border Cape: going straight along the top edge leaves 2 Inside squares and only 2 off-board Outside squares">
                  <defs>
                    <linearGradient id="hr-iio-mt2" x1="0" y1="1" x2="0" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <linearGradient id="hr-iio-mb2" x1="0" y1="0" x2="0" y2="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <linearGradient id="hr-iio-ml2" x1="1" y1="0" x2="0" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <linearGradient id="hr-iio-mr2" x1="0" y1="0" x2="1" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>
                    <radialGradient id="hr-iio-mtl2" cx="1" cy="1" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                    <radialGradient id="hr-iio-mtr2" cx="0" cy="1" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                    <radialGradient id="hr-iio-mbl2" cx="1" cy="0" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                    <radialGradient id="hr-iio-mbr2" cx="0" cy="0" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>
                  </defs>
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <rect x="23" y="8" width="66" height="14" fill="url(#hr-iio-mt2)"/>
                  <rect x="23" y="66" width="66" height="14" fill="url(#hr-iio-mb2)"/>
                  <rect x="9" y="22" width="14" height="44" fill="url(#hr-iio-ml2)"/>
                  <rect x="89" y="22" width="14" height="44" fill="url(#hr-iio-mr2)"/>
                  <rect x="9" y="8" width="14" height="14" fill="url(#hr-iio-mtl2)"/>
                  <rect x="89" y="8" width="14" height="14" fill="url(#hr-iio-mtr2)"/>
                  <rect x="9" y="66" width="14" height="14" fill="url(#hr-iio-mbl2)"/>
                  <rect x="89" y="66" width="14" height="14" fill="url(#hr-iio-mbr2)"/>
                  <rect class="face-in" x="23" y="22" width="66" height="44"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="45" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <g class="iio-badge iio-out bad" transform="translate(67,22)">
                    <circle class="iio-halo" r="7.4"/>
                    <circle class="iio-ring" r="6.3"/>
                  </g>
                </svg>
                <figcaption class="bad-text">✕ Only 2 Outside (straight)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-turncoat-straight" hidden>
            <div class="help-rule-title">Turncoat — Straight &amp; Same-Type Runs</div>
            <p class="help-rule-desc">Go <b>straight through</b> every circle and diamond (never turn on a badge or skip one). A single straight segment may pass through <b>multiple badges of the same type</b>, but never both a circle and a diamond.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Turncoat loop: two circles share one straight segment, then the loop turns through a diamond">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <g class="tc-badge tc-a" transform="translate(45,22)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-a" transform="translate(67,22)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-b" transform="translate(89,44)"><path class="tc-halo" d="M0 -8L8 0L0 8L-8 0Z"/><path class="tc-outer" d="M0 -6.4L6.4 0L0 6.4L-6.4 0Z"/><path class="tc-core" d="M0 -2.8L2.8 0L0 2.8L-2.8 0Z"/></g>
                </svg>
                <figcaption class="ok-text">✓ Same type on one straight</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Turncoat loop: a circle and a diamond on the same straight segment">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <g class="tc-badge tc-a bad" transform="translate(45,22)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-b bad" transform="translate(67,22)"><path class="tc-halo" d="M0 -8L8 0L0 8L-8 0Z"/><path class="tc-outer" d="M0 -6.4L6.4 0L0 6.4L-6.4 0Z"/><path class="tc-core" d="M0 -2.8L2.8 0L0 2.8L-2.8 0Z"/></g>
                </svg>
                <figcaption class="bad-text">✕ Both types on one straight</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-turncoat-alternate" hidden>
            <div class="help-rule-title">Turncoat — Alternating Across Turns</div>
            <p class="help-rule-desc">Once the loop turns off a clued straight segment, the <b>next</b> badge it visits must be the <b>opposite type</b> — alternating circle → diamond → circle → diamond around the whole loop. <b>Empty turns and unclued segments</b> in between (one or more turns) are allowed.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Turncoat loop: circle on top straight segment, two empty turns along unclued side, then diamond on bottom straight segment">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="89" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <g class="tc-badge tc-a" transform="translate(45,22)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-b" transform="translate(45,66)"><path class="tc-halo" d="M0 -8L8 0L0 8L-8 0Z"/><path class="tc-outer" d="M0 -6.4L6.4 0L0 6.4L-6.4 0Z"/><path class="tc-core" d="M0 -2.8L2.8 0L0 2.8L-2.8 0Z"/></g>
                </svg>
                <figcaption class="ok-text">✓ Opposite after empty turns</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Turncoat loop: two circles connected around a turn with no diamond in between">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <g class="tc-badge tc-a bad" transform="translate(45,22)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-a bad" transform="translate(89,44)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-b" transform="translate(45,66)"><path class="tc-halo" d="M0 -8L8 0L0 8L-8 0Z"/><path class="tc-outer" d="M0 -6.4L6.4 0L0 6.4L-6.4 0Z"/><path class="tc-core" d="M0 -2.8L2.8 0L0 2.8L-2.8 0Z"/></g>
                </svg>
                <figcaption class="bad-text">✕ Same type after turning</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-turncoat-gray" hidden>
            <div class="help-rule-title">Turncoat — Gray Double Agents</div>
            <p class="help-rule-desc">A <b>gray square</b> is secretly either a circle or a diamond. The loop must pass <b>straight through</b> it, and all Turncoat rules apply to its true type: one type per straight segment, and alternating types after turns.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid gray Turncoat loop: a gray square shares a straight segment with a circle and another gray square sits on the next segment after a turn as a diamond">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="45" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line" d="M23 22H89V66H23Z"/>
                  <g class="tc-badge tc-a" transform="translate(45,22)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-g" transform="translate(67,22)"><rect class="tc-halo" x="-6.6" y="-6.6" width="13.2" height="13.2" rx="1.6"/><rect class="tc-outer" x="-5.4" y="-5.4" width="10.8" height="10.8" rx="1.2"/><text class="tc-q" x="0" y="0.4" font-size="7.5">?</text></g>
                  <g class="tc-badge tc-g" transform="translate(89,44)"><rect class="tc-halo" x="-6.6" y="-6.6" width="13.2" height="13.2" rx="1.6"/><rect class="tc-outer" x="-5.4" y="-5.4" width="10.8" height="10.8" rx="1.2"/><text class="tc-q" x="0" y="0.4" font-size="7.5">?</text></g>
                </svg>
                <figcaption class="ok-text">✓ Top is circle, right is diamond</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid gray Turncoat loop: a gray square between a circle and a diamond after turns cannot satisfy both sides">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="1.5"/><circle cx="67" cy="22" r="1.5"/><circle cx="89" cy="22" r="1.5"/><circle cx="23" cy="44" r="1.5"/><circle cx="45" cy="44" r="1.5"/><circle cx="67" cy="44" r="1.5"/><circle cx="23" cy="66" r="1.5"/><circle cx="67" cy="66" r="1.5"/><circle cx="89" cy="66" r="1.5"/></g>
                  <path class="hr-line-bad" d="M23 22H89V66H23Z"/>
                  <g class="tc-badge tc-a bad" transform="translate(45,22)"><circle class="tc-halo" r="6.8"/><circle class="tc-outer" r="5.5"/><circle class="tc-core" r="2.0"/></g>
                  <g class="tc-badge tc-g bad" transform="translate(89,44)"><rect class="tc-halo" x="-6.6" y="-6.6" width="13.2" height="13.2" rx="1.6"/><rect class="tc-outer" x="-5.4" y="-5.4" width="10.8" height="10.8" rx="1.2"/><text class="tc-q" x="0" y="0.4" font-size="7.5">?</text></g>
                  <g class="tc-badge tc-b bad" transform="translate(45,66)"><path class="tc-halo" d="M0 -8L8 0L0 8L-8 0Z"/><path class="tc-outer" d="M0 -6.4L6.4 0L0 6.4L-6.4 0Z"/><path class="tc-core" d="M0 -2.8L2.8 0L0 2.8L-2.8 0Z"/></g>
                </svg>
                <figcaption class="bad-text">✕ 3 badged sides cannot alternate</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-corridorelbow-corridor" hidden>
            <div class="help-rule-title">Corridor Square</div>
            <p class="help-rule-desc">A square with <b>parallel bars</b> must touch <b>2 opposite loop edges</b> — either top &amp; bottom or left &amp; right. Blank squares can touch any number of loop edges.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Corridor square: full-board loop touches top and bottom opposite edges of the square">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="2.0"/><circle cx="45" cy="22" r="2.0"/><circle cx="67" cy="22" r="2.0"/><circle cx="89" cy="22" r="2.0"/><circle cx="23" cy="44" r="2.0"/><circle cx="45" cy="44" r="2.0"/><circle cx="67" cy="44" r="2.0"/><circle cx="89" cy="44" r="2.0"/><circle cx="23" cy="66" r="2.0"/><circle cx="45" cy="66" r="2.0"/><circle cx="67" cy="66" r="2.0"/><circle cx="89" cy="66" r="2.0"/></g>
                  <path class="hr-line" d="M23 22H89V66H67V44H45V66H23Z"/>
                  <g class="ce-badge ce-c" transform="translate(56,33)"><rect class="ce-halo" x="-8.2" y="-8.2" width="16.4" height="16.4" rx="4.2"/><rect class="ce-box" x="-6.6" y="-6.6" width="13.2" height="13.2" rx="3.2"/><line class="ce-glyph" x1="-4.9" y1="1.2" x2="1.2" y2="-4.9" stroke-width="2.0"/><line class="ce-glyph" x1="-1.2" y1="4.9" x2="4.9" y2="-1.2" stroke-width="2.0"/></g>
                </svg>
                <figcaption class="ok-text">✓ 2 opposite edges</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Corridor square: loop touches top and right adjacent edges instead of opposite edges">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="2.0"/><circle cx="45" cy="22" r="2.0"/><circle cx="67" cy="22" r="2.0"/><circle cx="89" cy="22" r="2.0"/><circle cx="23" cy="44" r="2.0"/><circle cx="45" cy="44" r="2.0"/><circle cx="67" cy="44" r="2.0"/><circle cx="89" cy="44" r="2.0"/><circle cx="23" cy="66" r="2.0"/><circle cx="45" cy="66" r="2.0"/><circle cx="67" cy="66" r="2.0"/><circle cx="89" cy="66" r="2.0"/></g>
                  <path class="hr-line-bad" d="M23 22H89V66H67V44H45V66H23Z"/>
                  <g class="ce-badge ce-c bad" transform="translate(78,33)"><rect class="ce-halo" x="-8.2" y="-8.2" width="16.4" height="16.4" rx="4.2"/><rect class="ce-box" x="-6.6" y="-6.6" width="13.2" height="13.2" rx="3.2"/><line class="ce-glyph" x1="-4.9" y1="1.2" x2="1.2" y2="-4.9" stroke-width="2.0"/><line class="ce-glyph" x1="-1.2" y1="4.9" x2="4.9" y2="-1.2" stroke-width="2.0"/></g>
                </svg>
                <figcaption class="bad-text">✕ Adjacent edges (Elbow)</figcaption>
              </figure>
            </div>
          </div>
          <div class="help-rule-card" id="help-card-corridorelbow-elbow" hidden>
            <div class="help-rule-title">Elbow Square</div>
            <p class="help-rule-desc">A square with a <b>chevron</b> must touch <b>2 adjacent loop edges</b> (meeting at one corner of the square). Opposite sides always differ: one line and one blank.</p>
            <div class="help-diagrams">
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Valid Elbow square: full-board loop touches top and right adjacent edges of the square">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="2.0"/><circle cx="45" cy="22" r="2.0"/><circle cx="67" cy="22" r="2.0"/><circle cx="89" cy="22" r="2.0"/><circle cx="23" cy="44" r="2.0"/><circle cx="45" cy="44" r="2.0"/><circle cx="67" cy="44" r="2.0"/><circle cx="89" cy="44" r="2.0"/><circle cx="23" cy="66" r="2.0"/><circle cx="45" cy="66" r="2.0"/><circle cx="67" cy="66" r="2.0"/><circle cx="89" cy="66" r="2.0"/></g>
                  <path class="hr-line" d="M23 22H89V66H67V44H45V66H23Z"/>
                  <g class="ce-badge ce-e" transform="translate(78,33)"><rect class="ce-halo" x="-8.2" y="-8.2" width="16.4" height="16.4" rx="4.2"/><rect class="ce-box" x="-6.6" y="-6.6" width="13.2" height="13.2" rx="3.2"/><polyline class="ce-glyph" points="-3.7,2.1 0,-2.4 3.7,2.1" stroke-width="2.0"/></g>
                </svg>
                <figcaption class="ok-text">✓ 2 adjacent edges</figcaption>
              </figure>
              <figure class="help-fig">
                <svg viewBox="0 0 112 88" aria-label="Invalid Elbow square: loop touches top and bottom opposite edges instead of adjacent edges">
                  <rect class="hr-bg" x="1" y="1" width="110" height="86" rx="6"/>
                  <path class="hr-grid" d="M23 22H89M23 44H89M23 66H89M23 22V66M45 22V66M67 22V66M89 22V66"/>
                  <g class="hr-dot"><circle cx="23" cy="22" r="2.0"/><circle cx="45" cy="22" r="2.0"/><circle cx="67" cy="22" r="2.0"/><circle cx="89" cy="22" r="2.0"/><circle cx="23" cy="44" r="2.0"/><circle cx="45" cy="44" r="2.0"/><circle cx="67" cy="44" r="2.0"/><circle cx="89" cy="44" r="2.0"/><circle cx="23" cy="66" r="2.0"/><circle cx="45" cy="66" r="2.0"/><circle cx="67" cy="66" r="2.0"/><circle cx="89" cy="66" r="2.0"/></g>
                  <path class="hr-line-bad" d="M23 22H89V66H67V44H45V66H23Z"/>
                  <g class="ce-badge ce-e bad" transform="translate(56,33)"><rect class="ce-halo" x="-8.2" y="-8.2" width="16.4" height="16.4" rx="4.2"/><rect class="ce-box" x="-6.6" y="-6.6" width="13.2" height="13.2" rx="3.2"/><polyline class="ce-glyph" points="-3.7,2.1 0,-2.4 3.7,2.1" stroke-width="2.0"/></g>
                </svg>
                <figcaption class="bad-text">✕ Opposite edges (Corridor)</figcaption>
              </figure>
            </div>
          </div>
`;
