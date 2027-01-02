// SVG single-loop board renderer and pointer gestures (intersection-grid layout).
//
// Coordinates: intersection (r, c) sits at (PAD + c*S, PAD + r*S). Grid tracks connect adjacent
// intersections; circles sit on intersections; drawn segments and small ✕ marks sit directly on tracks;
// dual squares sit between tracks and can be shaded Inside / Outside as a solving aid.
//
// Gestures (purely geometric):
//   * tap a grid track                -> handlers.onEdgeTap(edgeIdx)                   (cycle empty -> line -> ✕ -> empty)
//   * drag across intersections       -> handlers.onStep(fromNode, toNode, isFirst)    (draw/erase loop segments)
//   * right-click a grid track        -> handlers.onEdgeRight(edgeIdx)                 (toggle ✕ directly)
//   * right-drag across intersections -> handlers.onCrossStep(fromNode, toNode, first) (swipe-place/erase ✕)
//   * tap a square center             -> handlers.onFaceTap(faceIdx)                   (cycle blank -> Inside -> Outside -> blank)
//   * right-click a square center     -> handlers.onFaceRight(faceIdx)                 (cycle blank -> Outside -> Inside -> blank)
//   * tap a gray circle               -> handlers.onCellTap(cellIdx)                   (cycle gray -> white -> black -> gray)
//   * right-click a gray circle       -> handlers.onCellRight(cellIdx)                 (cycle gray -> black -> white -> gray)
//   * tap any other intersection      -> no-op (prevents accidental marks)
// handlers.onStart() / handlers.onEnd(cancelled) bracket every gesture (1 undo step per gesture).
import { colName, edgeCells, WHITE, BLACK, GRAY, E_ON, E_OFF } from './core.js';
import { VARIANTS_CANONICAL, hasAnyVertexClue } from './variants/index.js';
import { regionBordersPath } from './variants/_regions.js';
import { makeColorKeeper, assignPathColors } from './pathcolors.js';
import { makeGrace } from './grace.js';
import { otherEnd, loopOrder } from './lineends.js';
import { CELL_SIZE, PAD, LABEL, getShapePaths, getBlockTileInsetPaths, hitTestCoords, tilesOutlinePath } from './board_geom.js';
import { faceGroupOf } from './marks.js';
import { advanceDrag, advanceFaceDrag } from './drag.js';

export { CELL_SIZE, LABEL, tilesOutlinePath, interiorPlainVoids, hitTestCoords } from './board_geom.js';
export { advanceDrag, advanceFaceDrag } from './drag.js';

const S = CELL_SIZE;
const DRAG_SLOP_PX = 6; // ignore sub-6px pointer jitter before starting a drag
const BAD_DELAY_MS = 400; // > LONG_PRESS_MS so mobile long-press doesn't flash red before triggering
const DONE_DELAY_MS = 180; // matches autoGrace so double-tapping empty -> line -> X doesn't flash clues dimmed
const LONG_PRESS_MS = 350;

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

export class Board {
  constructor(el, handlers) {
    this.el = el;
    this.h = handlers;
    this.P = null;
    this._resetViewState();
    this.opts = { colorLines: false, pathColors: null, pathAlike: null };
    this.grace = makeGrace();
    this._badTimer = 0;
    this._graceNow = true;
    this.doneGrace = makeGrace();
    this._doneTimer = 0;
    this._deferDoneOnce = false;
    this._wave = null;
    this._waveSeq = 0;
    this._waveTimer = 0;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => {
      if (!this.gesture || e.pointerId !== this.gesture.id) return;
      if (e.pointerType === 'touch' && !this.gesture.dragged) this.cancel();
      else this.finish();
    });
    el.addEventListener('lostpointercapture', (e) => {
      if (this.gesture && e.pointerId === this.gesture.id) this.finish();
    });
    el.addEventListener('pointerleave', () => { if (!this.gesture) this.setHover(-1, -1, -1); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dragstart', (e) => e.preventDefault());
  }

  _clearLongPress() {
    if (this._longTimer) {
      clearTimeout(this._longTimer);
      this._longTimer = 0;
    }
  }

  _resetViewState() {
    this._clearLongPress();
    this.clearSolveWave();
    this.gesture = null;
    this.hoverCell = -1;
    this.hoverEdge = -1;
    this.hoverFace = -1;
    this._svg = null;
    this._svgRect = null;
    this._mountedP = null;
    this._layers = null;
    this._layerHtml = null;
    this._faceHoverG = null;
    this._topHoverG = null;
    this._colLabels = null;
    this._rowLabels = null;
    this._lines = null;
    this._hc = [];
    this._hr = [];
  }

  setPuzzle(P) {
    this.P = P;
    this._resetViewState();
    this.colors = null;
    this.grace.reset();
    clearTimeout(this._badTimer);
    this._graceNow = true;
    this.doneGrace.reset();
    clearTimeout(this._doneTimer);
    this._doneTimer = 0;
    this._deferDoneOnce = false;
  }

  /** Defer newly-entered `.done` dimming briefly on the next render (for empty -> line tap grace). */
  deferDone() {
    this._deferDoneOnce = true;
  }

  /** Trigger a one-shot highlight pulse that sweeps once around the completed loop. */
  playSolveWave(startCell = -1) {
    const P = this.P;
    if (!P || !this.marks) return;
    const order = loopOrder(P, this.marks.edges, startCell);
    if (!order.length) { this.clearSolveWave(); return; }
    const d = 'M' + order.map((i) => `${PAD + (i % P.cols) * S} ${PAD + ((i / P.cols) | 0) * S}`).join('L') + 'Z';
    const dur = Math.min(1400, Math.max(550, order.length * 12));
    clearTimeout(this._waveTimer);
    const id = ++this._waveSeq;
    this._wave = { d, start: performance.now(), dur, id };
    if (this._layers && this._layers.wave) {
      const html = this._waveMarkup(true);
      this._layers.wave.innerHTML = html;
      this._layerHtml.wave = html;
      this._waveTimer = setTimeout(() => {
        if (!this._wave || this._wave.id !== id) return;
        this._wave = null;
        this._waveTimer = 0;
        if (this._layers && this._layers.wave) {
          this._layers.wave.innerHTML = '';
          this._layerHtml.wave = '';
        }
      }, dur + 60);
      return;
    }
    this.render(this.marks, this.info, this.hint);
  }

  clearSolveWave() {
    clearTimeout(this._waveTimer);
    this._waveTimer = 0;
    this._wave = null;
  }

  _waveMarkup(incremental) {
    if (!this._wave) return '';
    const elapsed = performance.now() - this._wave.start;
    if (elapsed >= this._wave.dur) {
      this.clearSolveWave();
      return '';
    }
    const delayStyle = incremental ? '' : `;animation-delay:${-Math.round(elapsed)}ms`;
    return `<path class="solve-wave" data-wave="${this._wave.id}" pathLength="1" stroke-width="${S * 0.20}" style="animation-duration:${this._wave.dur}ms${delayStyle}" d="${this._wave.d}"/>`;
  }

  setOptions(opts) {
    if ((opts.pathColors && this.opts.pathColors && opts.pathColors.length !== this.opts.pathColors.length)
      || (opts.colorLines && !this.opts.colorLines)) {
      this.colors = null;
    }
    Object.assign(this.opts, opts);
    if (this.marks) this.render(this.marks, this.info, this.hint);
  }

  size() {
    if (!this.P) return { W: 0, H: 0 };
    return {
      W: (this.P.cols - 1) * S + 2 * PAD + LABEL,
      H: (this.P.rows - 1) * S + 2 * PAD + LABEL,
    };
  }

  analyseLines(marks) {
    const P = this.P;
    const deg = new Uint8Array(P.N);
    if (!this.opts.colorLines) {
      for (let x = 0; x < P.numEdges; x++) {
        if (marks.edges[x] !== 1) continue;
        const a = P.edgeA[x];
        if (a < 0) continue;
        deg[a]++; deg[P.edgeB[x]]++;
      }
      return { deg, colorOf: null, find: null };
    }
    const onOnly = new Uint8Array(P.numEdges);
    const parent = new Int32Array(P.N);
    for (let i = 0; i < P.N; i++) parent[i] = i;
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    for (let x = 0; x < P.numEdges; x++) {
      if (marks.edges[x] !== 1) continue;
      const a = P.edgeA[x], b = P.edgeB[x];
      if (a < 0) continue;
      onOnly[x] = 1;
      deg[a]++; deg[b]++;
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    }
    if (!this.colors || this.colors.birth.length !== P.numEdges) this.colors = makeColorKeeper(P.numEdges);
    const alike = this.opts.pathAlike;
    const near = alike ? { cols: P.cols, alike: (i, j) => alike[i][j] } : null;
    const colorOf = assignPathColors(this.colors, onOnly, (x) => find(P.edgeA[x]), (this.opts.pathColors || [0]).length, near);
    return { deg, colorOf, find };
  }

  render(marks, info, hint = null) {
    const P = this.P;
    if (!P) {
      this.el.innerHTML = '';
      this._svg = null;
      this._mountedP = null;
      this._layers = null;
      this._layerHtml = null;
      return;
    }
    this.marks = marks; this.info = info; this.hint = hint;
    this._renderSeq = (this._renderSeq || 0) + 1;

    const wanted = new Set();
    (info.clueState || []).forEach((st, k) => { if (st === 'bad') wanted.add(`c${k}`); });
    for (const v of VARIANTS_CANONICAL) {
      if (!v.active(P)) continue;
      (info[v.stateKey] || []).forEach((st, k) => { if (st === 'bad') wanted.add(`${v.badKeyPrefix}${k}`); });
    }
    if (info.badFaces) for (const f of info.badFaces) wanted.add(`f${f}`);
    if (info.earlyLoops) for (const x of info.earlyLoops) wanted.add(`l${x}`);
    if (info.trappedCells) for (const i of info.trappedCells) wanted.add(`t${i}`);
    const { show, waiting, fresh } = this.grace.update(wanted, this._graceNow);
    this._graceNow = false;
    if (!waiting.size) clearTimeout(this._badTimer);
    else if (fresh) {
      clearTimeout(this._badTimer);
      this._badTimer = setTimeout(() => {
        this.grace.commit();
        if (this.marks) this.render(this.marks, this.info, this.hint);
      }, BAD_DELAY_MS);
    }

    const wantedDone = new Set();
    for (const v of VARIANTS_CANONICAL) {
      if (!v.active(P)) continue;
      (info[v.stateKey] || []).forEach((st, k) => { if (st === 'done') wantedDone.add(`${v.badKeyPrefix}${k}`); });
    }
    const doneRes = this.doneGrace.update(wantedDone, !this._deferDoneOnce);
    this._deferDoneOnce = false;
    if (!doneRes.waiting.size) {
      clearTimeout(this._doneTimer);
      this._doneTimer = 0;
    } else if (doneRes.fresh) {
      clearTimeout(this._doneTimer);
      this._doneTimer = setTimeout(() => {
        this._doneTimer = 0;
        this.doneGrace.commit();
        if (this.marks) this.render(this.marks, this.info, this.hint);
      }, DONE_DELAY_MS);
    }
    const statesFor = (v) => {
      const raw = info[v.stateKey] || [];
      if (!doneRes.waiting.size || !raw.length) return raw;
      return raw.map((st, k) => (st === 'done' && !doneRes.show.has(`${v.badKeyPrefix}${k}`) ? '' : st));
    };

    const { W, H } = this.size();
    const vx = (c) => PAD + c * S;
    const vy = (r) => PAD + r * S;
    const ix = (i) => PAD + (i % P.cols) * S;
    const iy = (i) => PAD + ((i / P.cols) | 0) * S;
    const segCoords = (x) => {
      const [a, b] = edgeCells(P, x);
      return [ix(a), iy(a), ix(b), iy(b)];
    };

    const { deg, colorOf, find } = this.analyseLines(marks);
    const shape = getShapePaths(P);
    const needMount = this._mountedP !== P || !this._svg || !this._layers;

    // 1. Dynamic dual-face Inside / Outside shading
    let facesHtml = '';
    const fr = P.rows - 1, fc = P.cols - 1;
    const faceExt = P.hasVoids ? P.faceExterior : null;
    const faceExtShade = P.faceExtShade || null;
    const faceHoleId = P.hasVoids ? P.faceHoleId : null;
    if (marks.faces && fr > 0 && fc > 0) {
      let wrongFaceSet = null;
      if (hint && hint.wrongFaces && hint.wrongFaces.length) {
        wrongFaceSet = new Set();
        for (const wf of hint.wrongFaces) {
          for (const g of faceGroupOf(P, wf)) wrongFaceSet.add(g);
        }
      }
      const doneHoles = faceHoleId ? new Set() : null;
      for (let f = 0; f < fr * fc; f++) {
        if (faceExt && faceExt[f] && !(faceExtShade && faceExtShade[f])) continue;
        const v = marks.faces[f];
        const isBadFace = show.has(`f${f}`) || (wrongFaceSet !== null && wrongFaceSet.has(f));
        if (!v && !isBadFace) continue;
        const hid = faceHoleId ? faceHoleId[f] : -1;
        if (hid >= 0) {
          if (doneHoles.has(hid)) continue;
          doneHoles.add(hid);
          if (v) {
            const cls = (v === 1 ? 'face-in' : 'face-out') + ((marks.autoF && marks.autoF[f]) || (info.impliedShade && info.impliedShade[f] === v) ? ' auto' : '');
            facesHtml += `<path class="${cls}" fill-rule="evenodd" d="${shape.holePaths[hid]}"/>`;
          }
          if (isBadFace) {
            facesHtml += `<path class="face-bad" fill-rule="evenodd" d="${shape.holeInsetPaths[hid]}"/>`;
          }
          continue;
        }
        const r = (f / fc) | 0, c = f % fc;
        if (v) {
          const cls = (v === 1 ? 'face-in' : 'face-out') + ((marks.autoF && marks.autoF[f]) || (info.impliedShade && info.impliedShade[f] === v) ? ' auto' : '');
          facesHtml += `<rect class="${cls}" x="${vx(c)}" y="${vy(r)}" width="${S}" height="${S}"/>`;
        }
        if (isBadFace) {
          facesHtml += `<rect class="face-bad" x="${vx(c) + 2.5}" y="${vy(r) + 2.5}" width="${S - 5}" height="${S - 5}" rx="3"/>`;
        }
      }
    }

    // 2. Dynamic hint dual-tile tints (centered on intersections, under the lattice tracks)
    let hintUnderHtml = '';
    if (hint) {
      if (fr > 0 && fc > 0) {
        const bsTiles = P.hasBlockSlither ? getBlockTileInsetPaths(P) : null;
        const emitHintFaces = (list, cls, skipVal = 0) => {
          const mFaces = skipVal && marks.faces ? marks.faces : null;
          const seenH = faceHoleId ? new Set() : null;
          const seenB = bsTiles ? new Set() : null;
          for (const f of list || []) {
            if (faceExt && faceExt[f] && !(faceExtShade && faceExtShade[f])) continue;
            if (mFaces && mFaces[f] === skipVal) continue;
            const hid = faceHoleId ? faceHoleId[f] : -1;
            if (hid >= 0) {
              if (seenH.has(hid)) continue;
              seenH.add(hid);
              hintUnderHtml += `<path class="${cls}" fill-rule="evenodd" d="${shape.holeInsetPaths[hid]}"/>`;
            } else if (bsTiles && bsTiles.tileId[f] >= 0) {
              const tid = bsTiles.tileId[f];
              if (seenB.has(tid)) continue;
              seenB.add(tid);
              hintUnderHtml += `<path class="${cls}" fill-rule="evenodd" d="${bsTiles.paths[tid]}"/>`;
            } else {
              const r = (f / fc) | 0, c = f % fc;
              const pad = cls === 'hint-face-focus' ? 4.5 : 2;
              hintUnderHtml += `<rect class="${cls}" x="${vx(c) + pad}" y="${vy(r) + pad}" width="${S - 2 * pad}" height="${S - 2 * pad}" rx="4"/>`;
            }
          }
        };
        if (hint.faces) {
          const hasFaceTargets = Boolean(hint.targets && ((hint.targets.faceIn && hint.targets.faceIn.length) || (hint.targets.faceOut && hint.targets.faceOut.length)));
          const relativeSides = !hint.faces.anchored && !hasFaceTargets;
          emitHintFaces(hint.faces.in, relativeSides ? 'hint-face-a' : 'hint-face-in', relativeSides ? 0 : 1);
          emitHintFaces(hint.faces.out, relativeSides ? 'hint-face-b' : 'hint-face-out', relativeSides ? 0 : 2);
          if (relativeSides) {
            const emitSideTags = (list, tag, cls) => {
              const seenRep = P.faceRep ? new Set() : null;
              for (const f of list || []) {
                if ((faceExt && faceExt[f]) || (faceHoleId && faceHoleId[f] >= 0)) continue;
                if (seenRep) {
                  const rep = P.faceRep[f];
                  if (seenRep.has(rep)) continue;
                  seenRep.add(rep);
                }
                const r = (f / fc) | 0, c = f % fc;
                hintUnderHtml += `<text class="hint-side-tag ${cls}" x="${vx(c) + 6}" y="${vy(r) + 13}">${tag}</text>`;
              }
            };
            emitSideTags(hint.faces.in, 'A', 'hint-side-tag-a');
            emitSideTags(hint.faces.out, 'B', 'hint-side-tag-b');
          }
          emitHintFaces(hint.faces.clue, 'hint-clue');
          emitHintFaces(hint.faces.focus, 'hint-face-focus');
          emitHintFaces(hint.faces.problem, 'hint-problem');
        }
        if (hint.targets) {
          emitHintFaces(hint.targets.faceIn, 'ghost-face-in');
          emitHintFaces(hint.targets.faceOut, 'ghost-face-out');
        }
      }
      const tile = (i, cls, pad = 0) => `<rect class="${cls}" x="${ix(i) - S / 2 + pad}" y="${iy(i) - S / 2 + pad}" width="${S - 2 * pad}" height="${S - 2 * pad}" rx="${pad ? 8 : 0}"/>`;
      for (const i of hint.undecided || []) if (!P.hasVoids || !P.isVoid[i]) hintUnderHtml += tile(i, 'hint-undecided', 2);
      const roles = hint.roles || {};
      const isChecker = Boolean(hint.checker);
      for (const i of roles.area || []) {
        if (P.hasVoids && P.isVoid[i]) continue;
        if (isChecker) {
          const r = (i / P.cols) | 0, c = i % P.cols;
          hintUnderHtml += tile(i, ((r + c) & 1) === 0 ? 'hint-checker-light' : 'hint-checker-dark', 0);
        } else {
          hintUnderHtml += tile(i, 'hint-area', 0);
        }
      }
      for (const role of ['clue', 'path', 'problem', 'focus']) {
        for (const i of roles[role] || []) if (!P.hasVoids || !P.isVoid[i]) hintUnderHtml += tile(i, `hint-${role}`, 3);
      }
    }

    // 3. Dynamic anchor dots at empty active intersections
    let dotsHtml = '';
    const dotR = P.fullBoard ? 2.6 : 1.4;
    const dotCls = P.fullBoard ? 'grid-dot full-board' : 'grid-dot';
    for (let i = 0; i < P.N; i++) {
      if ((P.hasVoids && P.isVoid[i]) || P.clue[i] || deg[i] > 0) continue;
      if (P.hasMidloop && P.midloopAtCell[i] >= 0) continue;
      if (P.hasBlockSlither && P.bsVertDeg[i] === 0) continue;
      dotsHtml += `<circle class="${dotCls}" cx="${ix(i)}" cy="${iy(i)}" r="${dotR}"/>`;
    }

    // 4. Face-layer variant clues (Slitherlink, Corral) & under-loop terrain (Water Walk tiles) above shading & grid lines
    let faceCluesHtml = '';
    for (const v of VARIANTS_CANONICAL) {
      if (!v.active(P)) continue;
      if (v.renderLayer === 'face' && v.renderBoard) {
        faceCluesHtml += v.renderBoard(P, { S, vx, vy, states: statesFor(v), show, marks });
      } else if (v.renderBoardUnder) {
        faceCluesHtml += v.renderBoardUnder(P, { S, vx, vy, states: statesFor(v), show, marks });
      }
    }

    // 5. Dynamic error rings, drawn loop segments, and hint chain / ghost segments
    let segsHtml = '';
    for (let i = 0; i < P.N; i++) {
      if (deg[i] > 2) segsHtml += `<circle class="over" cx="${ix(i)}" cy="${iy(i)}" r="${S * 0.30}"/>`;
      else if (show.has(`t${i}`)) segsHtml += `<circle class="trapped-cell" cx="${ix(i)}" cy="${iy(i)}" r="${S * 0.21}"/>`;
    }
    const pc = this.opts.pathColors;
    const givenE = P.hasGivens ? P.givenE : null;
    let badHaloHtml = '';
    for (let x = 0; x < P.numEdges; x++) {
      if (marks.edges[x] !== 1 || !show.has(`l${x}`)) continue;
      const [x1, y1, x2, y2] = segCoords(x);
      badHaloHtml += `<line class="seg-bad-halo" stroke-width="${S * 0.34}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
    }
    if (badHaloHtml) segsHtml += `<g class="seg-bad-halo-group">${badHaloHtml}</g>`;
    let givenHaloHtml = '';
    let userSegsHtml = '';
    let givenSegsHtml = '';
    let badStripeHtml = '';
    for (let x = 0; x < P.numEdges; x++) {
      if (marks.edges[x] !== 1) continue;
      const [x1, y1, x2, y2] = segCoords(x);
      const isBadLoop = show.has(`l${x}`);
      const isGiven = (givenE && givenE[x] === E_ON) || (P.hasMidloop && P.midloopAtEdge[x] >= 0);
      const a = P.edgeA[x];
      const compColor = !isBadLoop && this.opts.colorLines && pc
        ? pc[colorOf.get(find(a)) % pc.length]
        : null;
      if (isGiven) {
        if (compColor) {
          givenHaloHtml += `<line class="seg-given-halo" style="stroke:${compColor}" stroke-width="${S * 0.23}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
        }
        givenSegsHtml += `<line class="seg-given${isBadLoop ? ' bad' : ''}" stroke-width="${S * 0.145}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
      } else {
        const style = compColor ? ` style="stroke:${compColor}"` : '';
        userSegsHtml += `<line class="seg${isBadLoop ? ' bad' : ''}"${style} stroke-width="${S * 0.14}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
      }
      if (isBadLoop) {
        badStripeHtml += `<line class="seg-bad-stripe" stroke-width="${S * 0.065}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
      }
    }
    if (givenHaloHtml) segsHtml += `<g class="seg-given-halo-group">${givenHaloHtml}</g>`;
    segsHtml += userSegsHtml + givenSegsHtml + badStripeHtml;
    if (hint) {
      const targets = hint.targets || {};
      const hypEdge = hint.hypEdge !== undefined ? hint.hypEdge : -1;
      const hypVal = hint.hypVal || 0;
      for (const x of hint.chain || []) {
        if (x === hypEdge && hypVal === E_ON) continue;
        const [x1, y1, x2, y2] = segCoords(x);
        segsHtml += `<line class="chain-seg" stroke-width="${S * 0.10}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
      }
      if (hypEdge >= 0 && hypVal === E_ON) {
        const [x1, y1, x2, y2] = segCoords(hypEdge);
        segsHtml += `<line class="hyp-seg-halo" stroke-width="${S * 0.22}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
        segsHtml += `<line class="hyp-seg" stroke-width="${S * 0.145}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
      }
      for (const x of targets.segOn || []) {
        const [x1, y1, x2, y2] = segCoords(x);
        const len = Math.hypot(x2 - x1, y2 - y1);
        const inset = (P.hasMidloop && P.midloopAtEdge[x] >= 0) ? S * 0.12 : S * 0.24;
        const k = inset / len;
        const gx1 = x1 + (x2 - x1) * k, gy1 = y1 + (y2 - y1) * k;
        const gx2 = x2 - (x2 - x1) * k, gy2 = y2 - (y2 - y1) * k;
        segsHtml += `<line class="ghost-seg-halo" stroke-width="${S * 0.22}" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}"/>`;
        segsHtml += `<line class="ghost-seg" stroke-width="${S * 0.145}" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}"/>`;
      }
    }

    // 6. Overlay-layer clues (Masyu circles, Mid-loop dots, Castle Wall tiles)
    let overlayCluesHtml = '';
    const rWhite = S * 0.21;
    const rBlack = S * 0.22;
    const rGray = S * 0.215;
    const rChecker = S * 0.22;
    const grayLabel = (cell) => {
      const k = P.grayAt ? P.grayAt[cell] : -1;
      return k >= 0 && marks.grays ? marks.grays[k] : 0;
    };
    const checkerQuads = (cx, cy, r) => (
      `M${cx} ${cy}V${cy - r}A${r} ${r} 0 0 1 ${cx + r} ${cy}ZM${cx} ${cy}V${cy + r}A${r} ${r} 0 0 1 ${cx - r} ${cy}Z`
    );
    for (let k = 0; k < P.clues.length; k++) {
      const cl = P.clues[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const st = info.clueState[k] === 'bad' && show.has(`c${k}`) ? 'bad' : '';
      if (cl.t === 'W') {
        overlayCluesHtml += `<circle class="circle-white-fill ${st}" cx="${cx}" cy="${cy}" r="${rWhite}"/>`;
        overlayCluesHtml += `<circle class="circle-white-ring ${st}" cx="${cx}" cy="${cy}" r="${rWhite}"/>`;
      } else if (cl.t === 'G') {
        const lbl = grayLabel(cl.r * P.cols + cl.c);
        if (lbl === 0) {
          overlayCluesHtml += `<circle class="circle-gray-fill ${st}" cx="${cx}" cy="${cy}" r="${rGray}"/>`;
          overlayCluesHtml += `<circle class="circle-gray-ring ${st}" cx="${cx}" cy="${cy}" r="${rGray}"/>`;
        } else if (lbl === WHITE) {
          overlayCluesHtml += `<circle class="circle-white-fill ${st}" cx="${cx}" cy="${cy}" r="${rChecker}"/>`;
          overlayCluesHtml += `<path class="circle-gray-quad-w" d="${checkerQuads(cx, cy, rChecker)}"/>`;
          overlayCluesHtml += `<circle class="circle-white-ring ${st}" cx="${cx}" cy="${cy}" r="${rChecker}"/>`;
        } else if (lbl === BLACK) {
          overlayCluesHtml += `<circle class="circle-black-fill ${st}" cx="${cx}" cy="${cy}" r="${rChecker}"/>`;
          overlayCluesHtml += `<path class="circle-gray-quad-b" d="${checkerQuads(cx, cy, rChecker)}"/>`;
          overlayCluesHtml += `<circle class="circle-black-ring ${st}" cx="${cx}" cy="${cy}" r="${rChecker}"/>`;
        }
      } else {
        overlayCluesHtml += `<circle class="circle-black ${st}" cx="${cx}" cy="${cy}" r="${rBlack}"/>`;
      }
    }
    for (const v of VARIANTS_CANONICAL) {
      if (v.active(P) && v.renderLayer === 'overlay' && v.renderBoard) {
        overlayCluesHtml += v.renderBoard(P, { S, vx, vy, states: statesFor(v), show, marks });
      }
    }

    // 7. Dynamic X marks and top hint overlays
    let marksTopHtml = '';
    let dGiven = '', dManual = '', dAuto = '';
    for (let x = 0; x < P.numEdges; x++) {
      if (marks.edges[x] !== 2 || (P.deadEdge && P.deadEdge[x])) continue;
      const [x1, y1, x2, y2] = segCoords(x);
      const isGivenWall = givenE && givenE[x] === E_OFF;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, d = isGivenWall ? S * 0.105 : S * 0.085;
      const seg = `M${mx - d} ${my - d}L${mx + d} ${my + d}M${mx - d} ${my + d}L${mx + d} ${my - d}`;
      if (isGivenWall) dGiven += seg;
      else if ((marks.autoE && marks.autoE[x]) || (info.impliedX && info.impliedX[x])) dAuto += seg;
      else dManual += seg;
    }
    if (dAuto) marksTopHtml += `<path class="edge-x-halo auto" d="${dAuto}"/><path class="edge-x auto" d="${dAuto}"/>`;
    if (dManual) marksTopHtml += `<path class="edge-x-halo" d="${dManual}"/><path class="edge-x" d="${dManual}"/>`;
    if (dGiven) marksTopHtml += `<path class="wall-given-halo" d="${dGiven}"/><path class="wall-given" d="${dGiven}"/>`;

    if (hint) {
      if (hint.focusBox) {
        const { minR, maxR, minC, maxC } = hint.focusBox;
        const pad = 10;
        const x = vx(minC) - pad;
        const y = vy(minR) - pad;
        const w = (maxC - minC) * S + pad * 2;
        const h = (maxR - minR) * S + pad * 2;
        marksTopHtml += `<rect class="hint-focus-box" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>`;
      }
      const roles = hint.roles || {};
      const targets = hint.targets || {};
      for (const v of VARIANTS_CANONICAL) {
        if (v.active(P) && v.renderBoardHint) {
          marksTopHtml += v.renderBoardHint(P, { S, ix, iy, roles });
        }
      }
      if (hint.checker && roles.area && roles.area.length) {
        const rDot = S * 0.125;
        for (const i of roles.area) {
          if ((P.hasVoids && P.isVoid[i]) || hasAnyVertexClue(P, i)) continue;
          const r = (i / P.cols) | 0, c = i % P.cols;
          const cls = ((r + c) & 1) === 0 ? 'hint-checker-dot-light' : 'hint-checker-dot-dark';
          marksTopHtml += `<circle class="${cls}" cx="${ix(i)}" cy="${iy(i)}" r="${rDot}"/>`;
        }
      }
      for (const i of roles.exit || []) marksTopHtml += `<circle class="hint-exit" cx="${ix(i)}" cy="${iy(i)}" r="${S * 0.30}"/>`;
      for (const i of roles.focus || []) {
        if (VARIANTS_CANONICAL.some((v) => v.active(P) && v.suppressFocusRing && v.suppressFocusRing(P, i))) continue;
        marksTopHtml += `<circle class="hint-focus-ring" cx="${ix(i)}" cy="${iy(i)}" r="${S * 0.32}"/>`;
      }
      if (hint.hypEdge >= 0 && hint.hypVal === E_OFF) {
        const [x1, y1, x2, y2] = segCoords(hint.hypEdge);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, d = S * 0.125;
        const path = `M${mx - d} ${my - d}L${mx + d} ${my + d}M${mx - d} ${my + d}L${mx + d} ${my - d}`;
        marksTopHtml += `<path class="hyp-x-halo" d="${path}"/><path class="hyp-x" d="${path}"/>`;
      }
      for (const x of hint.prereqOff || []) {
        const [x1, y1, x2, y2] = segCoords(x);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, d = S * 0.125;
        const path = `M${mx - d} ${my - d}L${mx + d} ${my + d}M${mx - d} ${my + d}L${mx + d} ${my - d}`;
        marksTopHtml += `<circle class="prereq-x-halo" cx="${mx}" cy="${my}" r="${S * 0.195}"/><path class="prereq-x" d="${path}"/>`;
      }
      if (hint.flowArrows && hint.flowArrows.length && fr > 0 && fc > 0) {
        const fCx = (f) => vx(f % fc) + S * 0.5;
        const fCy = (f) => vy((f / fc) | 0) + S * 0.5;
        for (let i = 0; i < hint.flowArrows.length; i++) {
          const a = hint.flowArrows[i];
          if (a.to < 0 || a.to >= fr * fc) continue;
          const [ex1, ey1, ex2, ey2] = segCoords(a.edge);
          const mx = (ex1 + ex2) / 2, my = (ey1 + ey2) / 2;
          let x1, y1;
          const x2 = fCx(a.to), y2 = fCy(a.to);
          if (a.from < 0) {
            const dx0 = x2 - mx, dy0 = y2 - my;
            const l0 = Math.hypot(dx0, dy0) || 1;
            x1 = mx - (dx0 / l0) * 14;
            y1 = my - (dy0 / l0) * 14;
          } else {
            x1 = fCx(a.from);
            y1 = fCy(a.from);
          }
          const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
          let sx, sy, tx, ty;
          if (len > S * 1.25) {
            // Merged polyomino tile where faceRep is far from the crossed edge: center a compact arrow on the edge
            const ux = dx / len, uy = dy / len;
            sx = mx - ux * 14; sy = my - uy * 14;
            tx = mx + ux * 14; ty = my + uy * 14;
          } else {
            sx = x1 + (dx / len) * 8; sy = y1 + (dy / len) * 8;
            tx = x2 - (dx / len) * 9; ty = y2 - (dy / len) * 9;
          }
          const cls = a.flip ? 'sf-arrow flip' : 'sf-arrow same';
          const mk = a.flip ? 'url(#sf-arr-flip)' : 'url(#sf-arr-same)';
          marksTopHtml += `<line class="${cls}" x1="${sx.toFixed(1)}" y1="${sy.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" marker-end="${mk}"/>`;
        }
      }
      for (const x of targets.segOff || []) {
        const [x1, y1, x2, y2] = segCoords(x);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, d = S * 0.11;
        const path = `M${mx - d} ${my - d}L${mx + d} ${my + d}M${mx - d} ${my + d}L${mx + d} ${my - d}`;
        marksTopHtml += `<path class="ghost-x-halo" d="${path}"/><path class="ghost-x" d="${path}"/>`;
      }
      for (const i of targets.grayWhite || []) {
        if (P.hasGrayShingoki && P.shGrayAt[i] >= 0) {
          const bx = ix(i) + S * 0.27, by = iy(i) - S * 0.27, br = S * 0.145;
          marksTopHtml += `<polygon class="ghost-shingoki-white" points="${bx},${by - br} ${bx + br},${by} ${bx},${by + br} ${bx - br},${by}"/>`;
        } else if (P.hasGrayTurncoat && P.tcGrayAt[i] >= 0) {
          marksTopHtml += `<circle class="ghost-tc-a" cx="${ix(i)}" cy="${iy(i)}" r="${(S * 0.22).toFixed(1)}"/><circle class="ghost-tc-a-core" cx="${ix(i)}" cy="${iy(i)}" r="${(S * 0.08).toFixed(1)}"/>`;
        } else {
          marksTopHtml += `<circle class="ghost-gray-white" cx="${ix(i)}" cy="${iy(i)}" r="${S * 0.165}"/>`;
        }
      }
      for (const i of targets.grayBlack || []) {
        if (P.hasGrayShingoki && P.shGrayAt[i] >= 0) {
          const bx = ix(i) + S * 0.27, by = iy(i) - S * 0.27, br = S * 0.145;
          marksTopHtml += `<polygon class="ghost-shingoki-black" points="${bx},${by - br} ${bx + br},${by} ${bx},${by + br} ${bx - br},${by}"/>`;
        } else if (P.hasGrayTurncoat && P.tcGrayAt[i] >= 0) {
          const gx = ix(i), gy = iy(i), gd = S * 0.26, gi = S * 0.11;
          marksTopHtml += `<polygon class="ghost-tc-b" points="${gx},${gy - gd} ${gx + gd},${gy} ${gx},${gy + gd} ${gx - gd},${gy}"/><polygon class="ghost-tc-b-core" points="${gx},${gy - gi} ${gx + gi},${gy} ${gx},${gy + gi} ${gx - gi},${gy}"/>`;
        } else {
          marksTopHtml += `<circle class="ghost-gray-black" cx="${ix(i)}" cy="${iy(i)}" r="${S * 0.165}"/>`;
        }
      }
      let wrongSegHaloHtml = '';
      let wrongEdgesFgHtml = '';
      for (const x of hint.wrongEdges || []) {
        const [x1, y1, x2, y2] = segCoords(x);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const r = S * 0.145, d = S * 0.068;
        if (marks.edges[x] === 1) {
          wrongSegHaloHtml += `<line class="wrong-seg-halo" stroke-width="${S * 0.34}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
          wrongEdgesFgHtml += `<line class="wrong-seg" stroke-width="${S * 0.155}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
          wrongEdgesFgHtml += `<line class="wrong-seg-stripe" stroke-width="${S * 0.065}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
        } else {
          wrongEdgesFgHtml += `<circle class="wrong-badge-halo" cx="${mx}" cy="${my}" r="${S * 0.24}"/>`;
        }
        wrongEdgesFgHtml += `<circle class="wrong-badge" cx="${mx}" cy="${my}" r="${r}"/>`;
        wrongEdgesFgHtml += `<path class="wrong-badge-x" d="M${mx - d} ${my - d}L${mx + d} ${my + d}M${mx - d} ${my + d}L${mx + d} ${my - d}"/>`;
      }
      if (wrongSegHaloHtml) marksTopHtml += `<g class="wrong-seg-halo-group">${wrongSegHaloHtml}</g>`;
      marksTopHtml += wrongEdgesFgHtml;
      for (const i of hint.wrongClues || []) {
        marksTopHtml += `<circle class="wrong-clue" cx="${ix(i)}" cy="${iy(i)}" r="${S * 0.30}"/>`;
      }
      if (hint.annotations && hint.annotations.length) {
        const hasSideTags = Boolean(
          hint.faces && !hint.faces.anchored
          && !(hint.targets && ((hint.targets.faceIn && hint.targets.faceIn.length) || (hint.targets.faceOut && hint.targets.faceOut.length))),
        );
        const sideTagFaces = hasSideTags ? new Set([...(hint.faces.in || []), ...(hint.faces.out || [])]) : null;
        const focusRingSet = new Set([
          ...(roles.focus || []),
          ...(roles.exit || []),
          ...(hint.wrongClues || []),
        ]);
        const activeEdgeSet = new Set([...(targets.segOn || []), ...(hint.chain || [])]);
        if (hint.hypEdge >= 0 && hint.hypVal === E_ON) activeEdgeSet.add(hint.hypEdge);
        const xEdgeSet = new Set(targets.segOff || []);
        if (hint.hypEdge >= 0 && hint.hypVal === E_OFF) xEdgeSet.add(hint.hypEdge);
        const edgeHasLine = (e) => e >= 0 && (marks.edges[e] === 1 || activeEdgeSet.has(e));
        const edgeHasCenterMark = (e) => e >= 0 && (
          marks.edges[e] === 2 || xEdgeSet.has(e) || (P.hasMidloop && P.midloopAtEdge[e] >= 0)
        );
        const hasFaceClue = (f) => {
          if (f < 0 || f >= fr * fc) return false;
          if ((P.hasSlither && P.slitherNum[f] >= 0)
            || (P.hasCorral && P.corralAt[f] >= 0)
            || (P.hasInout && P.inoutAt[f] >= 0)
            || (P.hasMyopia && P.myopiaAt[f] >= 0)
            || (P.hasVslither && P.vsAt[f] >= 0)
            || (P.hasCorridorElbow && P.ceAt[f] >= 0)) return true;
          if (P.hasBlockSlither && P.bsBlockAt[f] >= 0) {
            const blk = P.bsBlocks[P.bsBlockAt[f]];
            const r = (f / fc) | 0, c = f % fc;
            return Math.hypot((c + 0.5) - blk.lx, (r + 0.5) - blk.ly) < 0.75;
          }
          return false;
        };
        const hasVertexClue = (v) => hasAnyVertexClue(P, v);
        const placed = [];
        const collides = (x, y) => placed.some(([px, py]) => Math.hypot(px - x, py - y) < 14.5);
        const boardMinX = PAD - 4, boardMaxX = PAD + (P.cols - 1) * S + 4;
        const boardMinY = PAD - 4, boardMaxY = PAD + (P.rows - 1) * S + 4;
        const pickLowest = (cands) => {
          let best = cands[0];
          for (let i = 1; i < cands.length; i++) if (cands[i].score < best.score) best = cands[i];
          return best;
        };
        const edgePenalty = (e) => (edgeHasLine(e) ? 40 : (edgeHasCenterMark(e) ? 15 : 0));
        for (const a of hint.annotations) {
          let bx = 0, by = 0, sz = 16;
          if (a.kind === 'face') {
            if (fr <= 0 || fc <= 0 || a.id < 0 || a.id >= fr * fc) continue;
            if (faceExt && faceExt[a.id]) continue;
            const r = (a.id / fc) | 0, c = a.id % fc;
            const x0 = vx(c), y0 = vy(r);
            if (!hasFaceClue(a.id) && !collides(x0 + S / 2, y0 + S / 2)) {
              bx = x0 + S / 2;
              by = y0 + S / 2;
            } else {
              sz = 14;
              const off = 9;
              const vTL = r * P.cols + c;
              const vTR = r * P.cols + (c + 1);
              const vBR = (r + 1) * P.cols + (c + 1);
              const vBL = (r + 1) * P.cols + c;
              const hasRightSideTag = Boolean(sideTagFaces && c + 1 < fc && sideTagFaces.has(a.id + 1));
              const corners = [
                { x: x0 + S - off, y: y0 + off, v: vTR, e1: P.ed[vTR * 4 + 3], e2: P.ed[vTR * 4 + 2], skip: false, extra: hasRightSideTag ? 10 : 0, tie: 0 },
                { x: x0 + S - off, y: y0 + S - off, v: vBR, e1: P.ed[vBR * 4 + 3], e2: P.ed[vBR * 4 + 0], skip: false, extra: 0, tie: 1 },
                { x: x0 + off, y: y0 + S - off, v: vBL, e1: P.ed[vBL * 4 + 1], e2: P.ed[vBL * 4 + 0], skip: false, extra: 0, tie: 2 },
                { x: x0 + off, y: y0 + off, v: vTL, e1: P.ed[vTL * 4 + 1], e2: P.ed[vTL * 4 + 2], skip: Boolean(sideTagFaces && sideTagFaces.has(a.id)), extra: 0, tie: 3 },
              ];
              for (const q of corners) {
                q.score = (q.skip ? 1000 : 0)
                  + (collides(q.x, q.y) ? 500 : 0)
                  + (hasVertexClue(q.v) ? 80 : 0)
                  + (focusRingSet.has(q.v) ? 60 : 0)
                  + edgePenalty(q.e1) + edgePenalty(q.e2)
                  + q.extra + q.tie;
              }
              const pick = pickLowest(corners);
              bx = pick.x;
              by = pick.y;
            }
          } else if (a.kind === 'edge') {
            if (a.id < 0 || a.id >= P.numEdges || P.edgeA[a.id] < 0) continue;
            const [x1, y1, x2, y2] = segCoords(a.id);
            const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
            sz = 15;
            if (!edgeHasCenterMark(a.id) && !collides(mx, my)) {
              bx = mx;
              by = my;
            } else {
              const u = P.edgeA[a.id];
              const ru = (u / P.cols) | 0, cu = u % P.cols;
              const isH = y1 === y2;
              const off = 11;
              const cands = isH
                ? [
                    { x: mx, y: my - off, f: ru > 0 ? (ru - 1) * fc + cu : -1, tie: 0 },
                    { x: mx, y: my + off, f: ru < fr ? ru * fc + cu : -1, tie: 1 },
                  ]
                : [
                    { x: mx + off, y: my, f: cu < fc ? ru * fc + cu : -1, tie: 0 },
                    { x: mx - off, y: my, f: cu > 0 ? ru * fc + (cu - 1) : -1, tie: 1 },
                  ];
              for (const q of cands) {
                const oob = q.x < boardMinX || q.x > boardMaxX || q.y < boardMinY || q.y > boardMaxY;
                q.score = (oob ? 1000 : 0)
                  + (collides(q.x, q.y) ? 500 : 0)
                  + (q.f >= 0 && hasFaceClue(q.f) ? 80 : 0)
                  + (q.f >= 0 && sideTagFaces && sideTagFaces.has(q.f) ? 20 : 0)
                  + q.tie;
              }
              const pick = pickLowest(cands);
              bx = pick.x;
              by = pick.y;
            }
          } else if (a.kind === 'cell' || a.kind === 'room') {
            if (a.id < 0 || a.id >= P.N) continue;
            const cx = ix(a.id), cy = iy(a.id);
            if (!hasVertexClue(a.id) && deg[a.id] === 0 && !focusRingSet.has(a.id) && !collides(cx, cy)) {
              bx = cx;
              by = cy;
              sz = a.kind === 'room' ? 16 : 15;
            } else {
              sz = 15;
              const dOff = 12;
              const vr = (a.id / P.cols) | 0, vc = a.id % P.cols;
              const quads = [
                { x: cx + dOff, y: cy - dOff, f: (vr > 0 && vc < fc) ? (vr - 1) * fc + vc : -1, e1: P.ed[a.id * 4 + 0], e2: P.ed[a.id * 4 + 1], tlSide: false, tie: 0 },
                { x: cx + dOff, y: cy + dOff, f: (vr < fr && vc < fc) ? vr * fc + vc : -1, e1: P.ed[a.id * 4 + 2], e2: P.ed[a.id * 4 + 1], tlSide: true, tie: 1 },
                { x: cx - dOff, y: cy - dOff, f: (vr > 0 && vc > 0) ? (vr - 1) * fc + (vc - 1) : -1, e1: P.ed[a.id * 4 + 0], e2: P.ed[a.id * 4 + 3], tlSide: false, tie: 2 },
                { x: cx - dOff, y: cy + dOff, f: (vr < fr && vc > 0) ? vr * fc + (vc - 1) : -1, e1: P.ed[a.id * 4 + 2], e2: P.ed[a.id * 4 + 3], tlSide: false, tie: 3 },
              ];
              for (const q of quads) {
                const oob = q.x < boardMinX || q.x > boardMaxX || q.y < boardMinY || q.y > boardMaxY;
                q.score = (oob ? 1000 : 0)
                  + (collides(q.x, q.y) ? 500 : 0)
                  + (q.f >= 0 && hasFaceClue(q.f) ? 80 : 0)
                  + (q.tlSide && q.f >= 0 && sideTagFaces && sideTagFaces.has(q.f) ? 40 : 0)
                  + (edgeHasLine(q.e1) ? 30 : (edgeHasCenterMark(q.e1) ? 15 : 0))
                  + (edgeHasLine(q.e2) ? 30 : (edgeHasCenterMark(q.e2) ? 15 : 0))
                  + q.tie;
              }
              const pick = pickLowest(quads);
              bx = pick.x;
              by = pick.y;
            }
          } else {
            continue;
          }
          placed.push([bx, by]);
          const isStep = a.tone === 'step';
          const bgCls = isStep ? 'hint-badge-bg--step' : 'hint-badge-bg';
          const txCls = isStep ? 'hint-badge-text--step' : 'hint-badge-text';
          const w = a.n >= 10 ? sz + 3 : sz;
          const rx = sz <= 14 ? 3.5 : 4.5;
          marksTopHtml += `<rect class="${bgCls}" x="${bx - w / 2}" y="${by - sz / 2}" width="${w}" height="${sz}" rx="${rx}"/>`;
          marksTopHtml += `<text class="${txCls}" x="${bx}" y="${by}">${a.n}</text>`;
        }
      }
    }

    const waveHtml = this._waveMarkup(!needMount);
    const dynHtml = {
      faces: facesHtml,
      hintUnder: hintUnderHtml,
      dots: dotsHtml,
      faceClues: faceCluesHtml,
      segs: segsHtml,
      wave: waveHtml,
      overlayClues: overlayCluesHtml,
      marksTop: marksTopHtml,
    };

    if (!needMount) {
      // Incremental browser patch: static <defs>, axis labels, board bg, cutouts, and grid lines stay untouched!
      for (const key of Object.keys(dynHtml)) {
        if (this._layerHtml[key] !== dynHtml[key]) {
          this._layers[key].innerHTML = dynHtml[key];
          this._layerHtml[key] = dynHtml[key];
        }
      }
      this._svg.setAttribute?.('aria-label', `${P.name ? `${P.name}, ` : ''}${P.cols} by ${P.rows} loop puzzle${info.solved ? ', solved' : ''}`);
      this._lines = { deg, colorOf, find };
      this.renderHover();
      return;
    }

    // Initial full mount for puzzle P (builds static layers once; also emits full SVG for non-DOM test mocks)
    const boardW = (P.cols - 1) * S + 2 * PAD;
    const boardH = (P.rows - 1) * S + 2 * PAD;
    let bgHtml = (shape && shape.boardPath)
      ? `<path class="board-bg" fill-rule="evenodd" d="${shape.boardPath}"/>`
      : `<rect class="board-bg" x="1.5" y="1.5" width="${boardW - 3}" height="${boardH - 3}" rx="8"/>`;
    let iioMoatDefs = '';
    if (P.hasInnieOutie && !(shape && shape.boardPath)) {
      const gw = (P.cols - 1) * S;
      const gh = (P.rows - 1) * S;
      const rim = Math.min(PAD - 4, 18);
      iioMoatDefs = '<linearGradient id="iio-moat-t" x1="0" y1="1" x2="0" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>'
        + '<linearGradient id="iio-moat-b" x1="0" y1="0" x2="0" y2="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>'
        + '<linearGradient id="iio-moat-l" x1="1" y1="0" x2="0" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>'
        + '<linearGradient id="iio-moat-r" x1="0" y1="0" x2="1" y2="0"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></linearGradient>'
        + '<radialGradient id="iio-moat-tl" cx="1" cy="1" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>'
        + '<radialGradient id="iio-moat-tr" cx="0" cy="1" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>'
        + '<radialGradient id="iio-moat-bl" cx="1" cy="0" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>'
        + '<radialGradient id="iio-moat-br" cx="0" cy="0" r="1"><stop class="iio-moat-stop" offset="0%" stop-opacity="1"/><stop class="iio-moat-stop" offset="100%" stop-opacity="0"/></radialGradient>';
      bgHtml += '<g class="iio-moat">'
        + `<rect x="${PAD}" y="${PAD - rim}" width="${gw}" height="${rim}" fill="url(#iio-moat-t)"/>`
        + `<rect x="${PAD}" y="${PAD + gh}" width="${gw}" height="${rim}" fill="url(#iio-moat-b)"/>`
        + `<rect x="${PAD - rim}" y="${PAD}" width="${rim}" height="${gh}" fill="url(#iio-moat-l)"/>`
        + `<rect x="${PAD + gw}" y="${PAD}" width="${rim}" height="${gh}" fill="url(#iio-moat-r)"/>`
        + `<rect x="${PAD - rim}" y="${PAD - rim}" width="${rim}" height="${rim}" fill="url(#iio-moat-tl)"/>`
        + `<rect x="${PAD + gw}" y="${PAD - rim}" width="${rim}" height="${rim}" fill="url(#iio-moat-tr)"/>`
        + `<rect x="${PAD - rim}" y="${PAD + gh}" width="${rim}" height="${rim}" fill="url(#iio-moat-bl)"/>`
        + `<rect x="${PAD + gw}" y="${PAD + gh}" width="${rim}" height="${rim}" fill="url(#iio-moat-br)"/>`
        + '</g>';
    }

    let gridStaticHtml = '';
    if (shape && shape.voidHatchPath) {
      gridStaticHtml += `<path class="void-cutout" d="${shape.voidHatchPath}"/>`;
      gridStaticHtml += `<path class="void-cutout-frame" d="${shape.voidHatchPath}"/>`;
    }
    if (P.hasVoids || P.hasBlockSlither) {
      let dGrid = '';
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] < 0 || (P.deadEdge && P.deadEdge[x])) continue;
        const [x1, y1, x2, y2] = segCoords(x);
        dGrid += `M${x1} ${y1}L${x2} ${y2}`;
      }
      if (dGrid) gridStaticHtml += `<path class="grid-line" d="${dGrid}"/>`;
    } else {
      for (let r = 0; r < P.rows; r++) {
        gridStaticHtml += `<line class="grid-line" x1="${vx(0)}" y1="${vy(r)}" x2="${vx(P.cols - 1)}" y2="${vy(r)}"/>`;
      }
      for (let c = 0; c < P.cols; c++) {
        gridStaticHtml += `<line class="grid-line" x1="${vx(c)}" y1="${vy(0)}" x2="${vx(c)}" y2="${vy(P.rows - 1)}"/>`;
      }
    }
    if (P.hasRegions) {
      const rb = regionBordersPath(P, vx(0) - S / 2, vy(0) - S / 2, S, S);
      if (rb) gridStaticHtml += `<path class="region-borders" d="${rb}"/>`;
    }

    let colLabels = '<g data-layer="col-labels">';
    for (let c = 0; c < P.cols; c++) {
      colLabels += `<text class="axis-label" x="${LABEL + vx(c)}" y="${LABEL - 3}">${colName(c)}</text>`;
    }
    colLabels += '</g>';
    let rowLabels = '<g data-layer="row-labels">';
    for (let r = 0; r < P.rows; r++) {
      rowLabels += `<text class="axis-label side" x="${LABEL - 4}" y="${LABEL + vy(r)}">${r + 1}</text>`;
    }
    rowLabels += '</g>';

    const defs = '<defs>'
      + '<pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hatch-bg" width="8" height="8"/><line class="hatch-line" x1="0" y1="0" x2="0" y2="8" stroke-width="3"/></pattern>'
      + '<pattern id="void-hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line class="void-hatch-line" x1="0" y1="0" x2="0" y2="10" stroke-width="1.2"/></pattern>'
      + '<marker id="sf-arr-flip" viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto"><path class="sf-arrow-head flip" d="M0.8 1L7 4L0.8 7Z"/></marker>'
      + '<marker id="sf-arr-same" viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto"><path class="sf-arrow-head same" d="M0.8 1L7 4L0.8 7Z"/></marker>'
      + iioMoatDefs
      + '</defs>';
    const g = `<g data-layer="board-bg">${bgHtml}</g>`
      + `<g data-layer="faces">${facesHtml}</g>`
      + '<g data-layer="face-hover"></g>'
      + `<g data-layer="hint-under">${hintUnderHtml}</g>`
      + `<g data-layer="grid-static">${gridStaticHtml}</g>`
      + `<g data-layer="dots">${dotsHtml}</g>`
      + `<g data-layer="face-clues">${faceCluesHtml}</g>`
      + `<g data-layer="segs">${segsHtml}</g>`
      + `<g data-layer="wave">${waveHtml}</g>`
      + `<g data-layer="overlay-clues">${overlayCluesHtml}</g>`
      + `<g data-layer="marks-top">${marksTopHtml}</g>`
      + '<g data-layer="top-hover"></g>';
    const boardLabel = `${P.name ? `${P.name}, ` : ''}${P.cols} by ${P.rows} loop puzzle${info.solved ? ', solved' : ''}`
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    this.el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${boardLabel}" viewBox="0 0 ${W} ${H}">${defs}${colLabels}${rowLabels}<g transform="translate(${LABEL} ${LABEL})">${g}</g></svg>`;
    this._lines = { deg, colorOf, find };
    this._svg = this.el.firstElementChild || null;
    if (this._svg && typeof this._svg.querySelector === 'function') {
      const q = (name) => this._svg.querySelector(`[data-layer="${name}"]`);
      const layers = {
        faces: q('faces'),
        hintUnder: q('hint-under'),
        dots: q('dots'),
        faceClues: q('face-clues'),
        segs: q('segs'),
        wave: q('wave'),
        overlayClues: q('overlay-clues'),
        marksTop: q('marks-top'),
      };
      this._layers = Object.values(layers).every(Boolean) ? layers : null;
      this._layerHtml = this._layers ? dynHtml : null;
      this._mountedP = this._layers ? P : null;
      this._faceHoverG = q('face-hover');
      this._topHoverG = q('top-hover');
      this._colLabels = q('col-labels')?.children || null;
      this._rowLabels = q('row-labels')?.children || null;
    } else {
      this._layers = null;
      this._layerHtml = null;
      this._mountedP = null;
      this._faceHoverG = null;
      this._topHoverG = null;
      this._colLabels = null;
      this._rowLabels = null;
    }
    this._hc = [];
    this._hr = [];
    this.renderHover();
  }

  renderHover() {
    if (!this._svg || !this.P || !this.marks || typeof document === 'undefined') return;
    const P = this.P, marks = this.marks;

    // Update axis highlight classes in O(1):
    //   - edge C5-D5 highlights both endpoint cols/rows (C, D + 5)
    //   - dual square C5-D6 highlights all four bounding labels (C, D + 5, 6)
    //   - intersection C5 highlights C + 5
    let hc = [];
    let hr = [];
    if (!this.gesture) {
      if (this.hoverEdge >= 0) {
        const [a, b] = edgeCells(P, this.hoverEdge);
        const ca = a % P.cols, ra = (a / P.cols) | 0;
        const cb = b % P.cols, rb = (b / P.cols) | 0;
        hc = ca === cb ? [ca] : [ca, cb];
        hr = ra === rb ? [ra] : [ra, rb];
      } else if (this.hoverFace >= 0 && P.rows > 1 && P.cols > 1) {
        const fc = P.cols - 1;
        const grp = faceGroupOf(P, this.hoverFace);
        if (grp.length > 1) {
          const colsSet = new Set(), rowsSet = new Set();
          for (let i = 0; i < grp.length; i++) {
            const g = grp[i];
            const r = (g / fc) | 0, c = g % fc;
            colsSet.add(c); colsSet.add(c + 1);
            rowsSet.add(r); rowsSet.add(r + 1);
          }
          hc = [...colsSet];
          hr = [...rowsSet];
        } else {
          const r = (this.hoverFace / fc) | 0, c = this.hoverFace % fc;
          hc = [c, c + 1];
          hr = [r, r + 1];
        }
      } else if (this.hoverCell >= 0) {
        hc = [this.hoverCell % P.cols];
        hr = [(this.hoverCell / P.cols) | 0];
      }
    }
    const syncAxis = (labels, prev, next) => {
      if (!labels) return next;
      for (let i = 0; i < prev.length; i++) {
        const idx = prev[i];
        if (!next.includes(idx) && labels[idx]) labels[idx].classList.remove('here');
      }
      for (let i = 0; i < next.length; i++) {
        const idx = next[i];
        if (!prev.includes(idx) && labels[idx]) labels[idx].classList.add('here');
      }
      return next;
    };
    this._hc = syncAxis(this._colLabels, this._hc, hc);
    this._hr = syncAxis(this._rowLabels, this._hr, hr);

    const vx = (c) => PAD + c * S;
    const vy = (r) => PAD + r * S;
    const ix = (i) => PAD + (i % P.cols) * S;
    const iy = (i) => PAD + ((i / P.cols) | 0) * S;

    // Face hover layer (below void cutouts, grid lines, and hints)
    if (this._faceHoverG) {
      const fr = P.rows - 1, fc = P.cols - 1;
      const hoverFaceVal = this.hoverFace >= 0 && marks.faces ? marks.faces[this.hoverFace] : 0;
      const hoverAutoFace = hoverFaceVal !== 0 && (
        (marks.autoF && marks.autoF[this.hoverFace])
        || (this.info && this.info.impliedShade && this.info.impliedShade[this.hoverFace] === hoverFaceVal)
      );
      if (!this.gesture && this.hoverFace >= 0 && !hoverAutoFace && fr > 0 && fc > 0) {
        const faceHoleId = P.hasVoids ? P.faceHoleId : null;
        const hid = faceHoleId ? faceHoleId[this.hoverFace] : -1;
        if (hid >= 0) {
          const shape = getShapePaths(P);
          this._faceHoverG.replaceChildren(svgEl('path', { class: 'face-hover', 'fill-rule': 'evenodd', d: shape.holeInsetPaths[hid] }));
        } else {
          const grp = faceGroupOf(P, this.hoverFace);
          if (grp.length > 1) {
            const grpSet = new Set(grp);
            const d = tilesOutlinePath(fr, fc, (r, c) => grpSet.has(r * fc + c), PAD, PAD, S, S, 3);
            this._faceHoverG.replaceChildren(svgEl('path', { class: 'face-hover', 'fill-rule': 'evenodd', d }));
          } else {
            const r = (this.hoverFace / fc) | 0, c = this.hoverFace % fc;
            this._faceHoverG.replaceChildren(svgEl('rect', { class: 'face-hover', x: vx(c) + 3, y: vy(r) + 3, width: S - 6, height: S - 6, rx: 4 }));
          }
        }
      } else {
        this._faceHoverG.replaceChildren();
      }
    }

    // Top hover layer (track midpoint highlight, tappable gray circle ring, or open line-end diamonds)
    if (this._topHoverG) {
      const nodes = [];
      if (!this.gesture) {
        const givenE = P.hasGivens ? P.givenE : null;
        const hoverAutoX = this.hoverEdge >= 0 && marks.edges[this.hoverEdge] === 2 && (
          (marks.autoE && marks.autoE[this.hoverEdge])
          || (this.info && this.info.impliedX && this.info.impliedX[this.hoverEdge])
        );
        const hoverGiven = this.hoverEdge >= 0 && (
          (givenE && givenE[this.hoverEdge] !== 0)
          || (P.hasMidloop && P.midloopAtEdge[this.hoverEdge] >= 0)
        );
        if (this.hoverEdge >= 0 && !hoverAutoX && !hoverGiven) {
          const [a, b] = edgeCells(P, this.hoverEdge);
          const mx = (ix(a) + ix(b)) / 2, my = (iy(a) + iy(b)) / 2;
          nodes.push(svgEl('circle', { class: 'edge-hover', cx: mx, cy: my, r: S * 0.16 }));
        } else if (this.hoverCell >= 0) {
          if (P.clue[this.hoverCell] === GRAY) {
            const k = P.grayAt ? P.grayAt[this.hoverCell] : -1;
            const lbl = k >= 0 && marks.grays ? marks.grays[k] : 0;
            const auto = !!(lbl && marks.autoG && marks.autoG[k]);
            if (!auto) nodes.push(svgEl('circle', { class: 'circle-hover', cx: ix(this.hoverCell), cy: iy(this.hoverCell), r: S * 0.29 }));
          } else if (P.hasGrayShingoki && P.shGrayAt[this.hoverCell] >= 0) {
            const sk = P.shGrayAt[this.hoverCell];
            const lbl = marks.shGrays ? marks.shGrays[sk] : 0;
            const auto = !!(lbl && marks.autoSG && marks.autoSG[sk]);
            if (!auto) {
              const cx = ix(this.hoverCell), cy = iy(this.hoverCell), hr = S * 0.43;
              nodes.push(svgEl('polygon', { class: 'shingoki-hover', points: `${cx},${cy - hr} ${cx + hr},${cy} ${cx},${cy + hr} ${cx - hr},${cy}` }));
            }
          } else if (P.hasGrayTurncoat && P.tcGrayAt[this.hoverCell] >= 0) {
            const tk = P.tcGrayAt[this.hoverCell];
            const lbl = marks.tcGrays ? marks.tcGrays[tk] : 0;
            const auto = !!(lbl && marks.autoTCG && marks.autoTCG[tk]);
            if (!auto) {
              const cx = ix(this.hoverCell), cy = iy(this.hoverCell), hh = S * 0.34;
              nodes.push(svgEl('rect', { class: 'tc-hover', x: cx - hh, y: cy - hh, width: hh * 2, height: hh * 2, rx: S * 0.08 }));
            }
          }
          if (this._lines && this._lines.deg[this.hoverCell] === 1) {
            const far = otherEnd(P, marks.edges, this.hoverCell);
            if (far >= 0) {
              const pc = this.opts.pathColors;
              const stroke = this.opts.colorLines && pc
                ? pc[this._lines.colorOf.get(this._lines.find(this.hoverCell)) % pc.length]
                : null;
              for (const i of [this.hoverCell, far]) {
                const x = ix(i), y = iy(i);
                const hasDot = Boolean(P.clue[i] || (P.hasMidloop && P.midloopAtCell[i] >= 0));
                const d = hasDot ? S * 0.28 : S * 0.20;
                const path = `M${x} ${y - d}L${x + d} ${y}L${x} ${y + d}L${x - d} ${y}Z`;
                nodes.push(svgEl('path', { class: 'line-end-halo', d: path }));
                const attrs = { class: 'line-end', d: path };
                if (stroke) attrs.style = `stroke:${stroke}`;
                nodes.push(svgEl('path', attrs));
              }
            }
          }
        }
      }
      this._topHoverG.replaceChildren(...nodes);
    }
  }

  // ---- pointer handling

  coordsFromEvent(e) {
    const svg = this._svg || this.el.querySelector('svg');
    if (!svg || !this.P) return null;
    const rect = (this.gesture && this._svgRect) || svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const { W, H } = this.size();
    const sx = ((e.clientX - rect.left) / rect.width) * W;
    const sy = ((e.clientY - rect.top) / rect.height) * H;
    return { gx: sx - LABEL - PAD, gy: sy - LABEL - PAD };
  }

  setHover(cell, edge, face = -1) {
    if (this.hoverCell === cell && this.hoverEdge === edge && this.hoverFace === face) return;
    this.hoverCell = cell;
    this.hoverEdge = edge;
    this.hoverFace = face;
    this.renderHover();
  }

  down(e) {
    if (!this.P) return;
    if (this.gesture) {
      if (e.pointerType === 'touch' && e.pointerId !== this.gesture.id) this.cancel();
      return;
    }
    if ((e.pointerType === 'touch' && e.isPrimary === false) || (e.button !== 0 && e.button !== 2)) return;
    const svg = this._svg || this.el.querySelector('svg');
    this._svgRect = svg ? svg.getBoundingClientRect() : null;
    const c = this.coordsFromEvent(e);
    const hit = c ? hitTestCoords(this.P, c.gx, c.gy, { touch: e.pointerType === 'touch' }) : null;
    if (!hit) { this._svgRect = null; return; }
    e.preventDefault();
    try { this.el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    this._clearLongPress();
    this.h.onStart();
    const g = {
      id: e.pointerId,
      right: e.button === 2,
      startHit: hit,
      startX: e.clientX,
      startY: e.clientY,
      lastGx: c.gx,
      lastGy: c.gy,
      paintedFaces: hit.kind === 'face' ? new Set([hit.face]) : null,
      curCell: hit.cell,
      dragged: false,
      firstStep: true,
      lastEdge: -1,
      trail: [],
    };
    this.gesture = g;
    // Apply edge and square clicks immediately on pointerdown for instant feedback
    // (if an edge press transitions into a drag or touch long-press, onBeginDrag restores pre-click state;
    //  if a square press transitions into a drag, it keeps painting the color just applied on pointerdown)
    if (hit.kind === 'edge') {
      if (e.button === 2) this.h.onEdgeRight(hit.edge);
      else this.h.onEdgeTap(hit.edge);
    } else if (hit.kind === 'face') {
      if (e.button === 2) this.h.onFaceRight?.(hit.face);
      else this.h.onFaceTap?.(hit.face);
    } else {
      this.renderHover();
    }
    // Touch long-press on a grid edge or square acts like right-click (direct ✕ or Outside shade,
    // and transitions seamlessly into drag).
    if (e.pointerType === 'touch' && !g.right && (hit.kind === 'edge' || hit.kind === 'face')) {
      const delay = this.opts.longPressMs ?? LONG_PRESS_MS;
      this._longTimer = setTimeout(() => {
        this._longTimer = 0;
        if (this.gesture !== g || g.dragged) return;
        g.right = true;
        this.h.onBeginDrag?.();
        if (hit.kind === 'edge') this.h.onEdgeRight(hit.edge);
        else this.h.onFaceRight?.(hit.face);
        try { globalThis.navigator?.vibrate?.(12); } catch { /* ignore */ }
      }, delay);
    }
  }

  move(e) {
    if (!this.P) return;
    const c = this.coordsFromEvent(e);
    if (!this.gesture) {
      if (e.pointerType === 'touch') return;
      const hit = c ? hitTestCoords(this.P, c.gx, c.gy) : null;
      if (!hit) this.setHover(-1, -1, -1);
      else if (hit.kind === 'face') this.setHover(-1, -1, hit.face);
      else this.setHover(hit.cell, hit.kind === 'edge' ? hit.edge : -1, -1);
      return;
    }
    if (e.pointerId !== this.gesture.id || !c) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      this.finish();
      return;
    }
    if (!this.gesture.dragged && Math.hypot(e.clientX - this.gesture.startX, e.clientY - this.gesture.startY) < DRAG_SLOP_PX) {
      return;
    }
    this._clearLongPress();
    if (this.gesture.startHit.kind === 'face') {
      advanceFaceDrag(this.P, this.gesture, c.gx, c.gy, (f) => this.h.onFaceDrag?.(f));
      return;
    }
    const step = this.gesture.right
      ? (a, b, first) => this.h.onCrossStep(a, b, first)
      : (a, b, first) => this.h.onStep(a, b, first);
    const undoStep = this.h.onUndoStep ? () => this.h.onUndoStep() : null;
    const beginDrag = this.h.onBeginDrag ? () => this.h.onBeginDrag() : null;
    const canExtendTip = !this.gesture.right && this.h.onCanExtendTip
      ? (startEdge, tipCell, nextEdge) => this.h.onCanExtendTip(startEdge, tipCell, nextEdge)
      : null;
    advanceDrag(this.P, this.gesture, c.gx, c.gy, step, undoStep, beginDrag, canExtendTip);
  }

  up(e) {
    if (!this.gesture || e.pointerId !== this.gesture.id) return;
    this._clearLongPress();
    const g = this.gesture;
    this.gesture = null;
    this._svgRect = null;
    try { this.el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    const isTappableCell = this.P && (
      this.P.clue[g.startHit.cell] === GRAY
      || (this.P.hasGrayShingoki && this.P.shGrayAt[g.startHit.cell] >= 0)
      || (this.P.hasGrayTurncoat && this.P.tcGrayAt[g.startHit.cell] >= 0)
    );
    if (!g.dragged && g.startHit.kind === 'cell' && isTappableCell) {
      if (g.right) this.h.onCellRight?.(g.startHit.cell);
      else this.h.onCellTap?.(g.startHit.cell);
    }
    if (e.pointerType === 'touch') {
      this.hoverCell = -1; this.hoverEdge = -1; this.hoverFace = -1;
    } else {
      const c = this.coordsFromEvent(e);
      const hit = c ? hitTestCoords(this.P, c.gx, c.gy) : null;
      if (!hit) { this.hoverCell = -1; this.hoverEdge = -1; this.hoverFace = -1; }
      else if (hit.kind === 'face') { this.hoverCell = -1; this.hoverEdge = -1; this.hoverFace = hit.face; }
      else { this.hoverCell = hit.cell; this.hoverEdge = hit.kind === 'edge' ? hit.edge : -1; this.hoverFace = -1; }
    }
    const prevRender = this._renderSeq || 0;
    this.h.onEnd(false);
    if (this.marks && (this._renderSeq || 0) === prevRender) this.renderHover();
  }

  finish() {
    this._clearLongPress();
    if (!this.gesture) return;
    const id = this.gesture.id;
    this.gesture = null;
    this._svgRect = null;
    try { this.el.releasePointerCapture(id); } catch { /* ignore */ }
    const prevRender = this._renderSeq || 0;
    this.h.onEnd(false);
    if (this.marks && (this._renderSeq || 0) === prevRender) this.renderHover();
  }

  cancel() {
    this._clearLongPress();
    if (!this.gesture) return;
    const id = this.gesture.id;
    this.gesture = null;
    this._svgRect = null;
    try { this.el.releasePointerCapture(id); } catch { /* ignore */ }
    const prevRender = this._renderSeq || 0;
    this.h.onEnd(true);
    if (this.marks && (this._renderSeq || 0) === prevRender) this.renderHover();
  }
}
