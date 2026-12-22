/* Premiere-style timeline: ruler, beats, words, V tracks (text / animation / scene), V1 video,
   camera keyframes and A1 audio. Drag a clip to move it, drag its edges to trim. */
import { camAt, offOf, brollNow, bezEase, loadClip, joinGroups } from './engine.js?v=17.32';
import { wireMic } from './tools.js?v=17.32';
import { openStockView } from './stockview.js?v=17.32';
const FPS = 30;
export const fmtTC = t => { t = Math.max(0, t); const f = Math.round(t * FPS), s = Math.floor(f / FPS), fr = f % FPS; return '00:00:' + String(s).padStart(2, '0') + ':' + String(fr).padStart(2, '0'); };
const fmtS = t => t.toFixed(2) + ' s';
const AUDIO = new Map();   // decoded audio of the last source file, shared by every sequence
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createTimeline(box, project, pv, opts = {}) {
  const { onChange, onSelect, onUndo, onMedia, onLayers, onDelete, onAddLayer, onMute, status, ro: readOnly } = opts;
  const v = pv.video, BEATS = project.beats, W = project.words || [], DUR = project.duration;
  project.timeline = project.timeline || {};
  box.innerHTML = `
  <div class="tlBar">
    <button type="button" class="tlBtn tlPlay" title="Play / pause (Space)">▶</button>
    <button type="button" class="tlBtn tlStep" data-d="-1" title="1 frame back (←)">◀︎|</button>
    <button type="button" class="tlBtn tlStep" data-d="1" title="1 frame forward (→)">|▶︎</button>
    <button type="button" class="tlBtn tlGuide" title="Safe margins and center (G)" aria-pressed="false"><svg width="16" height="12" viewBox="0 0 16 12" aria-hidden="true"><rect x=".75" y=".75" width="14.5" height="10.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="3.5" y="3" width="9" height="6" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M8 4.6v2.8M6.6 6h2.8" stroke="currentColor" stroke-width="1"/></svg></button>
    <span class="tlTC">00:00:00:00</span><span class="tlDur">/ ${fmtTC(DUR)}</span>
    <span class="tlSep"></span>
    <button type="button" class="tlBtn tlSnap on" title="Snapping (N)">🧲 Snap</button>
    <button type="button" class="tlBtn tlUndo" title="Undo your last change (Ctrl+Z)">↶ Undo</button>
    <button type="button" class="tlBtn tlReset" disabled title="Put the selected clip back where Claude had it">Reset clip</button>
    <button type="button" class="tlBtn tlResetAll" title="Undo every timing change">Reset all</button>
    <span class="tlSep"></span>
    <button type="button" class="tlBtn tlUp" disabled title="Move the selected layer up, in front (Alt+↑)">▲ Up</button>
    <button type="button" class="tlBtn tlDown" disabled title="Move the selected layer down, behind (Alt+↓)">▼ Down</button>
    <button type="button" class="tlBtn tlDel" disabled title="Delete the selected layer (Delete / Backspace)">🗑</button>
    <button type="button" class="tlBtn tlMute" disabled title="Mute: turn the selected layer off / on, like Premiere's Enable (Shift+E)">⊘ Mute</button>
    <span class="tlSep"></span>
    <button type="button" class="tlBtn tlCutB" title="Cut V1 at the playhead (S). Click a piece, then Delete to remove it (ripple, like Premiere); Delete again puts it back">✂ Cut</button>
    <button type="button" class="tlBtn tlMark" title="Add a marker at the playhead, then write what Claude should do there (M)">📍 Mark</button>
    <span class="tlSel"></span><span class="tlGrow"></span>
    <label class="tlZoom">− <input type="range" min="0" max="100" value="0" aria-label="Timeline zoom"> +</label>
    <span class="tlAddWrap"><button type="button" class="tlBtn tlAdd" title="Add a layer at the playhead">＋ Layer</button>
      <span class="tlAddMenu" hidden><button type="button" data-add="text">T&nbsp; Text layer</button><button type="button" data-add="media">🖼&nbsp; Photo / video</button>
        <span class="tlAddText" hidden><input type="text" placeholder="Type the text, then Enter"><button type="button" data-add="ok">Add</button></span></span></span>
  </div>
  <div class="kfEd" hidden></div>
  <div class="mkPop" hidden></div>
  <div class="tlCtx" hidden></div>
  <div class="tlBody"><div class="tlHeads"></div><div class="tlScroll"><div class="tlInner"><div class="tlPH"><i></i></div></div></div><div class="tlBars"></div></div>`;
  const heads = box.querySelector('.tlHeads'), scroll = box.querySelector('.tlScroll'), inner = box.querySelector('.tlInner'), ph = box.querySelector('.tlPH');
  const tcEl = box.querySelector('.tlTC'), selEl = box.querySelector('.tlSel'), zoomIn = box.querySelector('.tlZoom input');

  const labelOf = e => { if (e.broll) { const b = brollNow(e); const s = '🎞 ' + (b.name || (b.file || 'B-roll').split('/').pop()) + (b.alts && b.alts.length ? ' · +' + b.alts.length : ''); return s.length > 40 ? s.slice(0, 39) + '…' : s; } if (e.three) { const h = e.three.opts && e.three.opts.half; return '3D ' + (e.three.scene || 'scene') + (h && h !== 'all' ? ' · ' + h.toUpperCase() : ''); } const t = document.createElement('div'); t.innerHTML = e.html || ''; t.querySelectorAll('[aria-hidden="true"],style,script,svg').forEach(x => x.remove()); let s = (t.textContent || '').replace(/\s+/g, ' ').trim(); if (!s) s = 'FX · ' + ((e.cls || 'graphic').split(' ')[0]); return s.length > 34 ? s.slice(0, 33) + '…' : s; };
  const clips = [];
  BEATS.forEach(b => b.els.forEach((e, i) => {
    if (e.in === undefined || e.out === undefined || e._del) return;
    const d = pv.byK[e._k];
    const inner_ = d ? [...d.querySelectorAll('[data-show],[data-glow]')].map(n => ({ n, show: n.dataset.show, glow: n.dataset.glow })) : [];
    const o = { in: e.in, out: Math.min(e.out, DUR), fly: e.fly };
    const c = { k: e._k, beat: b.id, i, e, d, bg: !!e.bg, own: !!e.bg && (e._own !== undefined ? e._own : !!e.ownLayer), user: !!e._uid, off: offOf(e), guide: /\bguide\b/.test(e.cls || ''), label: labelOf(e), o, inner: inner_, st: { in: o.in, out: o.out, off: 0 } };
    const saved = project.timeline[e._k]; if (saved) c.st = { in: +saved.in, out: +saved.out, off: +(saved.off || 0) };
    clips.push(c); apply(c);
  }));
  function apply(c) { const e = c.e; e.in = c.st.in; e.out = c.st.out; if (c.o.fly !== undefined) e.fly = c.o.fly + c.st.off;
    c.inner.forEach(x => { if (x.show !== undefined) x.n.dataset.show = String(+x.show + c.st.off); if (x.glow !== undefined) x.n.dataset.glow = String(+x.glow + c.st.off); }); }
  const changed = c => Math.abs(c.st.in - c.o.in) > .004 || Math.abs(c.st.out - c.o.out) > .004;
  function commit(c) { if (changed(c)) project.timeline[c.k] = { in: +c.st.in.toFixed(3), out: +c.st.out.toFixed(3), off: +c.st.off.toFixed(3) }; else delete project.timeline[c.k]; onChange && onChange(); }

  /* layers: a clip that is in front of another one (at the same time) always sits on a higher track, like Premiere */
  const Z = pv.zOrder || { bg: [], fg: [] };
  const zList = bg => { const ks = bg ? Z.bg : Z.fg; return clips.filter(c => c.bg === bg).sort((a, b) => ks.indexOf(a.k) - ks.indexOf(b.k)); };
  const overlap = (a, b) => a.st.in < b.st.out - 1e-3 && b.st.in < a.st.out - 1e-3;
  const TRK = ((project.review || {}).layers || {}).track || {};   // v17.27: the track you dropped a clip on (0 = lowest of its kind)
  function pack(list) { const lanes = [], at = new Map();
    list.forEach((c, j) => { let L = Math.max(0, Math.min(60, +TRK[c.k] || 0)); for (let q = 0; q < j; q++) if (overlap(list[q], c)) L = Math.max(L, at.get(list[q]) + 1);
      at.set(c, L); (lanes[L] ||= { clips: [] }).clips.push(c); });
    return lanes.filter(Boolean); }
  const gL = pack(zList(false)), sL = pack(zList(true));
  const TR = [{ id: 'beats', name: 'Beats', cls: 'trBeats', h: 22 }, { id: 'words', name: 'Words', cls: 'trWords', h: 20 }];
  const nV = gL.length + sL.length + 1;
  gL.slice().reverse().forEach((L, j) => TR.push({ id: 'g' + j, name: 'V' + (nV - j), sub: 'Text / anim', cls: 'trG', h: 24, lane: L }));
  sL.slice().reverse().forEach((L, j) => TR.push({ id: 's' + j, name: 'V' + (sL.length - j + 1), sub: 'Scene', cls: 'trS', h: 24, lane: L }));
  TR.splice(2, 0, { id: 'mine', name: 'Yours', sub: 'Photo / video', cls: 'trM', h: 24 });
  /* Cam track: ◆ makes it tall so every keyframe is big, draggable (time + zoom) and editable */
  const CXKEY = 'planner-camx'; let camX = (() => { try { return localStorage.getItem(CXKEY) === '1'; } catch (e) { return false; } })();
  const camH = () => camX ? 118 : 22;
  TR.push({ id: 'video', name: 'V1', sub: 'Video', cls: 'trV', h: 42 }, { id: 'cam', name: 'Cam', sub: 'Zoom / pan', cls: 'trC', h: camH() }, { id: 'audio', name: 'A1', sub: 'Audio', cls: 'trA', h: 38 });
  const A1KEY = 'planner-a1mute'; let a1m = (() => { try { return localStorage.getItem(A1KEY) === '1'; } catch (e) { return false; } })(); v.muted = a1m;
  const headExtra = t => t.id === 'cam' ? `<button type="button" class="tCamX${camX ? ' on' : ''}" title="Show the camera keyframes big: drag to move, drag up / down to zoom, click to edit, double-click to add">◆ Keys</button>`
    : t.id === 'audio' ? `<button type="button" class="tA1M${a1m ? ' on' : ''}" title="Mute the audio in the preview">${a1m ? '🔇' : '🔊'}</button>` : '';
  const RULER = 24;
  /* track lock (like Premiere): a locked track's clips cannot be picked, moved or deleted */
  const LKEY = 'planner-locks:' + (project.id || '') + ':' + DUR;
  const locks = new Set((() => { try { return JSON.parse(localStorage.getItem(LKEY) || '[]'); } catch (e) { return []; } })());
  const lockable = t => !!t.lane || t.id === 'mine';
  /* v17.30: like Premiere, the video tracks (top) and the audio (bottom) scroll on their own; the ruler always stays */
  const isA = t => t.id === 'audio', panes = row => `<div class="tlPane pV">${TR.filter(t => !isA(t)).map(row).join('')}</div><div class="tlDiv" title="Drag: more room for the video or the audio tracks"></div><div class="tlPane pA">${TR.filter(isA).map(row).join('')}</div>`;
  heads.innerHTML = `<div class="thd thRuler" style="height:${RULER}px"></div>` + panes(t => `<div class="thd ${t.cls}${locks.has(t.id) ? ' lk' : ''}" data-tr="${t.id}" style="height:${t.h}px"><b>${t.name}</b>${t.sub ? `<small>${t.sub}</small>` : ''}${headExtra(t)}${lockable(t) ? `<button type="button" class="tLock" data-lock="${t.id}" title="Lock / unlock this track" aria-pressed="${locks.has(t.id)}">${locks.has(t.id) ? '🔒' : '🔓'}</button>` : ''}</div>`);
  const trackOf = k => { if (String(k).startsWith('m:')) return 'mine'; const t = TR.find(x => x.lane && x.lane.clips.some(c => c.k === k)); return t ? t.id : null; };
  const isLocked = k => { const c = clips.find(x => x.k === k); return (c && c.guide) || locks.has(trackOf(k)); };   // roto guides are always locked
  heads.addEventListener('click', ev => {
    if (ev.target.closest('.tCamX')) { camX = !camX; try { localStorage.setItem(CXKEY, camX ? '1' : ''); } catch (e) {} const h = camH() + 'px';
      heads.querySelector('.thd[data-tr="cam"]').style.height = h; lane('cam').style.height = h; ev.target.closest('.tCamX').classList.toggle('on', camX); draw(); showKf(); paintBars(); if (camX) lane('cam').scrollIntoView({ block: 'nearest' }); return; }
    if (ev.target.closest('.tA1M')) { a1m = !a1m; v.muted = a1m; try { localStorage.setItem(A1KEY, a1m ? '1' : ''); } catch (e) {} const b2 = ev.target.closest('.tA1M'); b2.textContent = a1m ? '🔇' : '🔊'; b2.classList.toggle('on', a1m); return; }
    const b = ev.target.closest('.tLock'); if (!b) return; const id = b.dataset.lock;
    if (locks.has(id)) locks.delete(id); else locks.add(id); try { localStorage.setItem(LKEY, JSON.stringify([...locks])); } catch (e) {}
    const on = locks.has(id); b.textContent = on ? '🔒' : '🔓'; b.setAttribute('aria-pressed', on); b.closest('.thd').classList.toggle('lk', on); lane(id)?.classList.toggle('lk', on);
    if (on && sel && trackOf(sel.k) === id) select(null); if (on && id === 'mine') { msel = null; } draw(); });
  inner.insertAdjacentHTML('afterbegin', `<div class="tlRuler" style="height:${RULER}px"></div>` + panes(t => `<div class="tlLane ${t.cls}${locks.has(t.id) ? ' lk' : ''}" data-tr="${t.id}" style="height:${t.h}px"></div>`));
  const ruler = inner.querySelector('.tlRuler'), lane = id => inner.querySelector(`.tlLane[data-tr="${id}"]`);

  /* ---- the two scrollbars at the right, like Premiere's: drag the bar = scroll, drag a round end = taller / shorter tracks,
     drag the line between them = more room for one side. The mouse wheel scrolls the side it is over. */
  const bars = box.querySelector('.tlBars'), clampN = (x, a, b) => Math.max(a, Math.min(b, x));
  bars.innerHTML = `<div style="height:${RULER}px"></div>` + ['v', 'a'].map(p => `<div class="tlVB" data-p="${p}" title="Drag = scroll · round ends = track height (double-click = normal)"><div class="tlThumb"><i data-e="t"></i><i data-e="b"></i></div></div>`).join('<div class="tlDiv"></div>');
  const VB = {}; ['v', 'a'].forEach(p => { const q = p === 'v' ? '.pV' : '.pA'; VB[p] = { el: inner.querySelector(q), hd: heads.querySelector(q), bar: bars.querySelector(`.tlVB[data-p="${p}"]`) }; VB[p].th = VB[p].bar.firstElementChild; });
  const VKEY = 'planner-tracks', VN = { v: 1, a: 1, h: 58 }; let VS = { ...VN }; try { VS = { ...VN, ...JSON.parse(localStorage.getItem(VKEY) || '{}') }; } catch (e) {}
  const saveVS = () => { try { localStorage.setItem(VKEY, JSON.stringify(VS)); } catch (e) {} };
  function trackHeights() { TR.forEach(t => { if (t.id === 'cam') return; const h = Math.round(isA(t) ? Math.max(t.h * VS.a, VB.a.el.clientHeight) : t.h * VS.v) + 'px'; /* one audio track: it fills its side */ lane(t.id).style.height = h; heads.querySelector(`.thd[data-tr="${t.id}"]`).style.height = h; }); }
  function paintBars() {
    const sbar = scroll.offsetHeight - scroll.clientHeight, room = scroll.clientHeight - RULER - 7, h = clampN(VS.h, 26, Math.max(26, room - 50)) + 'px';
    [inner, heads].forEach(x => { x.querySelector('.pA').style.height = h; }); VB.a.bar.style.height = h; trackHeights(); heads.style.paddingBottom = bars.style.paddingBottom = sbar + 'px';
    Object.values(VB).forEach(b => { const H = b.bar.clientHeight, c = Math.max(1, b.el.scrollHeight), see = b.el.clientHeight, L = clampN(H * see / c, Math.min(34, H), H), max = c - see;
      b.hd.scrollTop = b.el.scrollTop; b.L = L; b.H = H; b.th.style.height = L + 'px'; b.th.style.top = (max > 0 ? (H - L) * b.el.scrollTop / max : 0) + 'px'; b.bar.classList.toggle('all', max <= 0); }); }
  Object.entries(VB).forEach(([p, b]) => {
    b.el.addEventListener('scroll', paintBars);
    [b.el, b.hd, b.bar].forEach(x => x.addEventListener('wheel', ev => { if (ev.ctrlKey || ev.metaKey || ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return; ev.preventDefault(); b.el.scrollTop += ev.deltaY * (ev.deltaMode === 1 ? 24 : 1); }, { passive: false }));
    let d = null;
    b.bar.addEventListener('pointerdown', ev => { if (ev.button !== 0) return; ev.preventDefault(); b.bar.setPointerCapture(ev.pointerId); const e = ev.target.dataset.e, r = b.th.getBoundingClientRect();
      if (!e && (ev.clientY < r.top || ev.clientY > r.bottom)) { b.el.scrollTop += (ev.clientY < r.top ? -1 : 1) * b.el.clientHeight * .9; return; }
      d = { e, y: ev.clientY, s: b.el.scrollTop, L: b.L, k: p === 'a' ? b.el.scrollHeight / TR.find(isA).h : VS.v, c: b.el.scrollHeight, end: b.el.scrollHeight - b.el.scrollTop - b.el.clientHeight }; b.bar.classList.add('on'); });
    b.bar.addEventListener('pointermove', ev => { if (!d) return; const dy = ev.clientY - d.y;
      if (!d.e) { const max = b.el.scrollHeight - b.el.clientHeight; if (b.H > b.L) b.el.scrollTop = d.s + dy * max / (b.H - b.L); return; }
      const L = clampN(d.L + (d.e === 'b' ? dy : -dy), 12, b.H * 1.5); VS[p] = +clampN(d.k * d.L / L, .75, p === 'a' ? 12 : 5).toFixed(3); trackHeights();
      const f = b.el.scrollHeight / d.c; b.el.scrollTop = d.e === 'b' ? d.s * f : b.el.scrollHeight - b.el.clientHeight - d.end * f; paintBars(); });
    const up = () => { if (!d) return; const z = d.e; d = null; b.bar.classList.remove('on'); if (z) { saveVS(); draw(); } }; b.bar.addEventListener('pointerup', up); b.bar.addEventListener('pointercancel', up);
    b.bar.addEventListener('dblclick', ev => { if (!ev.target.dataset.e) return; VS[p] = VN[p]; trackHeights(); saveVS(); draw(); paintBars(); }); });
  box.querySelectorAll('.tlDiv').forEach(x => { let d = null;
    x.addEventListener('pointerdown', ev => { if (ev.button !== 0) return; ev.preventDefault(); ev.stopPropagation(); x.setPointerCapture(ev.pointerId); d = { y: ev.clientY, h: VB.a.el.clientHeight }; });
    x.addEventListener('pointermove', ev => { if (!d) return; VS.h = clampN(d.h + d.y - ev.clientY, 26, Math.max(26, scroll.clientHeight - RULER - 57)); paintBars(); });
    const up = () => { if (d) { d = null; saveVS(); draw(); } }; x.addEventListener('pointerup', up); x.addEventListener('pointercancel', up); });
  trackHeights();

  let pps = 100, sel = null, sels = new Set(), msel = null, mdr = null;
  let kSel = null, kdr = null, mkOpen = null, mkdr = null;   // selected camera key (its time), key drag, open marker, marker drag
  const mineList = () => ((project.review || {}).media || []);
  const fitPPS = () => Math.max(30, (scroll.clientWidth - 8) / DUR);
  const setZoom = z => { pps = fitPPS() * Math.pow(8, z / 100); draw(); };
  zoomIn.oninput = () => setZoom(+zoomIn.value);
  scroll.addEventListener('wheel', ev => { if (!(ev.ctrlKey || ev.metaKey)) return; ev.preventDefault(); const x = ev.clientX - scroll.getBoundingClientRect().left, t = (x + scroll.scrollLeft) / pps; zoomIn.value = Math.max(0, Math.min(100, +zoomIn.value - (ev.deltaY > 0 ? 6 : -6))); setZoom(+zoomIn.value); scroll.scrollLeft = t * pps - x; }, { passive: false });

  /* v17.26: click a beat to pick it, Shift+click to pick more (always a run of neighbours), right-click → Join beats */
  const groups = () => joinGroups(BEATS, project.joins); let bsel = new Set();
  const paintBsel = () => lane('beats').querySelectorAll('.bt').forEach(x => x.classList.toggle('sel', bsel.has(x.dataset.b)));
  function pickBeat(id, add) { const G = groups(), i = G.findIndex(g => g.id === id); if (i < 0) return;
    const on = G.map((g, j) => bsel.has(g.id) ? j : -1).filter(j => j >= 0); let lo = i, hi = i;
    if (add && on.length) { lo = on[0]; hi = on[on.length - 1]; if (i < lo) lo = i; else if (i > hi) hi = i; else if (lo < hi) { if (i === lo) lo++; else hi = i === hi ? hi - 1 : i; } }
    bsel = new Set(G.slice(lo, hi + 1).map(g => g.id)); paintBsel(); if (!add && opts.onBeat) opts.onBeat(id); }
  function drawRuler() { const steps = [0.1, 0.2, 0.5, 1, 2, 5]; const step = steps.find(s => s * pps >= 46) || 5, minor = step / 5; let h = '';
    for (let k = 0; k * minor <= DUR + 1e-6; k++) { const t = k * minor, maj = k % 5 === 0; h += `<i class="${maj ? 'maj' : ''}" style="left:${t * pps}px"></i>`; if (maj) h += `<span style="left:${t * pps}px">${fmtTC(t).slice(6)}</span>`; }
    ruler.innerHTML = h; }
  const clipHTML = c => `<div class="clip ${c.bg ? 'cS' : 'cG'}${c.e.broll ? ' cB' : ''}${c.own ? ' cOwn' : ''}${c.user ? ' cU' : ''}${c.off ? ' off' : ''}${c.guide ? ' cGuide' : ''}${sels.has(c) ? ' sel' : ''}${changed(c) ? ' moved' : ''}" data-k="${c.k}" style="left:${c.st.in * pps}px;width:${Math.max(4, (c.st.out - c.st.in) * pps)}px" title="${esc(c.label)} · ${c.beat} · ${fmtS(c.st.in)} → ${fmtS(c.st.out)}${c.e.broll ? ' · double-click to choose the part of the clip' : ''}"><i class="hl"></i><span>${c.guide ? '🔒 ' : ''}${c.off ? '⊘ ' : ''}${c.own ? '◧ ' : ''}${esc(c.label)}</span><i class="hr"></i></div>`;
  function draw() {
    inner.style.width = (DUR * pps + 40) + 'px'; drawRuler();
    lane('beats').innerHTML = groups().map((b, j) => `<div class="bt b${j % 4}${bsel.has(b.id) ? ' sel' : ''}" data-b="${esc(b.id)}" style="left:${b.t0 * pps}px;width:${(Math.min(b.t1, DUR) - b.t0) * pps}px" title="${esc(b.title)} · Shift+click to pick more, right-click to join"><span>${b.ids.length > 1 ? '🔗 ' : ''}${esc(b.label)} · ${esc(b.kind || '')}</span></div>`).join('');
    lane('words').innerHTML = W.map(w => `<span class="wd" style="left:${w[0] * pps}px;width:${Math.max(6, (w[1] - w[0]) * pps)}px">${esc(w[2])}</span>`).join('');
    TR.filter(t => t.lane).forEach(t => { lane(t.id).innerHTML = t.lane.clips.map(clipHTML).join(''); });
    drawMine();
    const cuts = [...new Set([...BEATS.filter(b => b.cut).map(b => b.t0), ...cutsL.slice(1).map(c => c[0])])];
    lane('video').innerHTML = `<div class="clip cV" style="left:0;width:${DUR * pps}px"><canvas class="thumbs" style="width:100%" width="${Math.round(DUR * pps)}" height="${Math.max(16, lane('video').clientHeight - 2)}"></canvas><span>${esc(project.media?.video?.split('/').pop() || 'Video')}</span>${cuts.map(t => `<i class="cut" style="left:${t * pps}px"></i>`).join('')}${vcHTML()}</div>`;
    paintThumbs();
    drawCam(); drawMarks();
    lane('audio').innerHTML = `<div class="clip cA" style="left:0;width:${DUR * pps}px"><canvas class="wave" style="width:100%" width="${Math.round(DUR * pps)}" height="${Math.max(16, lane('audio').clientHeight - 2)}"></canvas></div>`;
    paintWave(); movePH();
  }

  /* thumbnails + waveform from the linked video */
  const cutsL = pv.cuts || [[0, DUR, 0, DUR]];
  const srcAt = t => { const c = cutsL.find(k => t < k[1] - 1e-4) || cutsL[cutsL.length - 1]; return c[2] + Math.max(0, t - c[0]); };
  const thumbs = []; let thumbsOK = false, peaks = null;
  async function makeThumbs() { try {
    const tv = document.createElement('video'); tv.src = v.src; tv.muted = true; tv.preload = 'auto';
    await new Promise(r => { tv.onloadeddata = r; tv.onerror = r; setTimeout(r, 8000); });
    for (let k = 0; k <= Math.ceil(DUR / 0.5); k++) { const t = Math.min(DUR - 0.05, k * 0.5); const st = srcAt(t); await new Promise(r => { tv.onseeked = r; tv.currentTime = st; setTimeout(r, 1500); });
      const c = document.createElement('canvas'); c.width = 144; c.height = 80; c.getContext('2d').drawImage(tv, 0, 0, 144, 80); thumbs.push({ t, c }); }
    thumbsOK = true; paintThumbs(); } catch (e) {} }
  async function makeWave() { try {
    const blob = await (await fetch(v.src)).blob(); if (blob.size > 600e6) return;
    const key = blob.size + ':' + blob.type; let ab = AUDIO.get(key);
    if (!ab) { const ac = new OfflineAudioContext(1, 44100, 44100); ab = await ac.decodeAudioData(await blob.arrayBuffer()); AUDIO.clear(); AUDIO.set(key, ab); }
    const ch = ab.getChannelData(0), sr = ab.sampleRate, per = Math.floor(sr / 200); peaks = new Float32Array(Math.ceil(DUR * 200));
    for (let i = 0; i < peaks.length; i++) { const s0 = Math.floor(srcAt(i / 200) * sr); let m = 0; for (let j = s0; j < Math.min(ch.length, s0 + per); j++) { const a = Math.abs(ch[j]); if (a > m) m = a; } peaks[i] = m; }
    paintWave(); } catch (e) {} }
  function paintThumbs() { const cv = lane('video')?.querySelector('canvas.thumbs'); if (!cv || !thumbsOK) return; const x = cv.getContext('2d'); x.clearRect(0, 0, cv.width, cv.height);
    const tw = cv.height * 1.8; for (let px = 0; px < cv.width; px += tw) { const t = px / pps; const th = thumbs.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a, thumbs[0]); x.globalAlpha = .85; x.drawImage(th.c, px, 0, tw, cv.height); } }
  function paintWave() { const cv = lane('audio')?.querySelector('canvas.wave'); if (!cv || !peaks) return; const x = cv.getContext('2d'), H = cv.height; x.clearRect(0, 0, cv.width, H); x.fillStyle = 'rgba(170,255,190,.9)';
    let mx = 0; peaks.forEach(p => { if (p > mx) mx = p; }); mx = mx || 1; for (let px = 0; px < cv.width; px++) { const p = (peaks[Math.floor(px / pps * 200)] || 0) / mx * (H / 2 - 2); x.fillRect(px, H / 2 - p, 1, Math.max(1, p * 2)); } }
  if (v.src) { makeThumbs(); makeWave(); }

  /* playhead + transport */
  const now = () => pv.time();
  function movePH() { ph.style.left = (now() * pps) + 'px'; tcEl.textContent = fmtTC(now()); }
  let alive = true; (function loop() { if (!alive) return; movePH(); if (!v.paused) { const x = now() * pps; if (x > scroll.scrollLeft + scroll.clientWidth - 30 || x < scroll.scrollLeft) scroll.scrollLeft = x - 60; } requestAnimationFrame(loop); })();
  const playBtn = box.querySelector('.tlPlay'); const setIcon = () => { playBtn.textContent = v.paused ? '▶' : '❚❚'; };
  v.addEventListener('play', setIcon); v.addEventListener('pause', setIcon);
  function togglePlay() { if (v.paused) { const t = now(); pv.playFrom(t >= DUR - 0.05 ? 0 : t); } else v.pause(); }
  playBtn.onclick = togglePlay;
  function seek(t) { t = Math.max(0, Math.min(DUR, t)); v.pause(); pv.seek(t); movePH(); }
  box.querySelectorAll('.tlStep').forEach(b => b.onclick = () => seek(Math.round(now() * FPS + +b.dataset.d) / FPS));
  let scrub = false; const tAt = cx => (cx - inner.getBoundingClientRect().left) / pps;
  inner.addEventListener('pointerdown', ev => { if (bsel.size && !ev.target.closest('.bt')) { bsel = new Set(); paintBsel(); } }, true);
  inner.addEventListener('pointerdown', ev => { if (ev.target.closest('.clip.cG,.clip.cS,.clip.cM,.trC .kf,.mk')) return;
    const bt = ev.target.closest('.bt'); if (bt) { if (ev.button === 2 || (isMac && ev.ctrlKey)) return;   // right-click keeps the picked beats
      if (sels.size) select(null); pickBeat(bt.dataset.b, ev.shiftKey); if (ev.shiftKey) { ev.preventDefault(); return; } } if (ev.target.closest('.trC') && camX) return; scrub = true; inner.setPointerCapture(ev.pointerId); seek(tAt(ev.clientX)); });
  inner.addEventListener('pointermove', ev => { if (scrub) seek(tAt(ev.clientX)); });
  inner.addEventListener('pointerup', () => { scrub = false; });

  /* edit */
  let snap = true; const snapBtn = box.querySelector('.tlSnap'); const setSnap = on => { snap = on; snapBtn.classList.toggle('on', on); }; snapBtn.onclick = () => setSnap(!snap);
  const undo = [];
  const snapPts = skip => { const p = [now(), 0, DUR]; BEATS.forEach(b => p.push(b.t0, Math.min(b.t1, DUR))); W.forEach(w => p.push(w[0], w[1])); clips.forEach(c => { if (c !== skip) p.push(c.st.in, c.st.out); }); return p; };
  function snapT(t, skip) { if (!snap) return Math.round(t * FPS) / FPS; const th = 7 / pps; let best = null; snapPts(skip).forEach(p => { if (Math.abs(p - t) < th && (best === null || Math.abs(p - t) < Math.abs(best - t))) best = p; }); return best !== null ? best : Math.round(t * FPS) / FPS; }
  let drag = null;
  inner.addEventListener('pointerdown', ev => { const el = ev.target.closest('.clip.cG,.clip.cS'); if (!el) return; ev.preventDefault();
    // right-click or, on a Mac, Control+click (which arrives as button 0 + ctrlKey): the 🎞 clip menu
    if (ev.button === 2 || (isMac && ev.ctrlKey && ev.button === 0)) { openCtx(ev, el); return; }
    const c = clips.find(x => x.k === el.dataset.k); if (!c || c.guide) return;
    /* Shift+click adds / removes a layer; dragging one of the selected layers moves them all */
    const keepGroup = !ev.shiftKey && sels.has(c) && sels.size > 1;
    if (ev.shiftKey) select(c, true); else if (!keepGroup) select(c); else { sel = c; showSel(); }
    if (!sels.has(c)) return;
    const mode = ev.target.classList.contains('hl') ? 'l' : ev.target.classList.contains('hr') ? 'r' : 'm';
    drag = { c, mode, x0: ev.clientX, y0: ev.clientY, st0: { ...c.st }, moved: false, keepGroup, group: mode === 'm' ? [...sels].filter(x => !isLocked(x.k)).map(x => ({ c: x, st0: { ...x.st } })) : [{ c, st0: { ...c.st } }] }; inner.setPointerCapture(ev.pointerId); });
  /* v17.27: drag a clip like in Premiere. Left / right = time, up / down = track (a higher track is in front; the Scene tracks are
     behind the speaker), on top of another clip = the two swap places (Ctrl = no swap). Esc while dragging cancels. */
  const bodyEl = VB.v.el;
  const clipEl = c => inner.querySelector(`.clip[data-k="${CSS.escape(c.k)}"]`);
  const zone = bg => bg ? sL : gL, rowEl = (bg, i) => lane((bg ? 's' : 'g') + (zone(bg).length - 1 - i));
  const rowOf = c => zone(c.bg).findIndex(L => L.clips.includes(c));
  const vName = (bg, i) => 'V' + ((bg ? 0 : sL.length) + i + 2);
  function rowAt(y) { let top = null, low = null;
    for (const bg of [false, true]) for (let i = zone(bg).length - 1; i >= 0; i--) { const r = rowEl(bg, i).getBoundingClientRect(); if (y >= r.top && y < r.bottom) return { bg, i }; top ||= { bg, i, y: r.top }; low = { bg, i }; }
    return top && y < top.y ? { bg: top.bg, i: top.i + 1 } : low ? { bg: low.bg, i: -1 } : null; }
  /* puts clips on their new rows; where one would cover another clip it goes just in front of it (dir 1) or just behind it (dir -1) */
  function layout(moves, key, msg) { const rows = { false: gL.map(L => L.clips.slice()), true: sL.map(L => L.clips.slice()) }, mv = new Set(moves.map(m => m.c)), was = new Map(clips.map(c => [c, c.bg]));
    const locked = new Set(clips.filter(c => !c.guide && isLocked(c.k)));
    [false, true].forEach(bg => rows[bg].forEach((r, i) => { rows[bg][i] = r.filter(c => !mv.has(c)); }));
    moves.slice().sort((p, q) => q.i - p.i).forEach(({ c, bg, i, dir }) => { const R = rows[bg], free = r => r && !r.some(x => overlap(x, c));
      if (i < 0) R.unshift([c]); else if (i >= R.length) R.push([c]); else if (free(R[i])) R[i].push(c);
      else if (dir < 0) { if (i > 0 && free(R[i - 1])) R[i - 1].push(c); else R.splice(i, 0, [c]); }
      else if (free(R[i + 1])) R[i + 1].push(c); else R.splice(i + 1, 0, [c]); });
    const out = { track: {}, bg: moves.filter(m => m.bg !== was.get(m.c)).map(m => [m.c.k, m.bg]) }, at = new Map(), lk = [];
    [false, true].forEach(bg => { const R = rows[bg].filter(r => r.length); R.forEach((r, i) => { r.forEach(c => { out.track[c.k] = i; at.set(c, i); }); if (r.some(c => locked.has(c))) lk.push((bg ? 's' : 'g') + (R.length - 1 - i)); }); rows[bg] = R; });
    /* the layer order is only written when something now draws in front of something else than before */
    const zi = c => (was.get(c) ? Z.bg : Z.fg).indexOf(c.k);
    if (out.bg.length || clips.some(c => clips.some(d => c !== d && c.bg === d.bg && overlap(c, d) && at.get(c) > at.get(d) && zi(c) < zi(d))))
      out.order = [...rows.true.flat(), ...rows.false.flat()].map(c => c.k);
    const L2 = (locks.has('mine') ? ['mine'] : []).concat(lk); if (locks.size || L2.length) { try { localStorage.setItem(LKEY, JSON.stringify(L2)); } catch (e) {} }
    opts.onLayout(out, key, msg); }
  /* after a time change: a clip that now covers another one on its own track goes to the track above */
  function settleRows(list, key, msg) { const hit = list.filter(c => { const L = zone(c.bg)[rowOf(c)]; return L && L.clips.some(x => x !== c && !x.guide && overlap(x, c) && !(list.includes(x) && list.indexOf(x) < list.indexOf(c))); });
    if (!hit.length || !opts.onLayout) return false; layout(hit.map(c => ({ c, bg: c.bg, i: rowOf(c), dir: 1 })), key, msg); return true; }
  const store = c => { if (changed(c)) project.timeline[c.k] = { in: +c.st.in.toFixed(3), out: +c.st.out.toFixed(3), off: +c.st.off.toFixed(3) }; else delete project.timeline[c.k]; };
  const setSt = (c, s0, a, b) => { c.st = { in: a, out: b, off: s0.off + a - s0.in }; apply(c); };
  function dragTarget(ev) { const c = drag.c, r0 = rowOf(c), p = rowAt(ev.clientY); drag.to = drag.swap = null; if (!p || !opts.onLayout) return;
    const one = drag.group.length === 1, moved = p.bg !== c.bg || p.i !== r0;
    if (!one && (p.bg !== c.bg || drag.group.some(g => g.c.bg !== c.bg))) return;   // several layers: they stay in front of / behind the speaker
    const alone = one && zone(c.bg)[r0].clips.length === 1;
    if (p.i >= 0 && p.i < zone(p.bg).length && locks.has((p.bg ? 's' : 'g') + (zone(p.bg).length - 1 - p.i))) { drag.no = 'That track is locked'; return; }
    if (one && !ev.ctrlKey && !ev.metaKey && p.i >= 0 && p.i < zone(p.bg).length) { const t = tAt(ev.clientX);
      const b = zone(p.bg)[p.i].clips.find(x => x !== c && !x.guide && t >= x.st.in && t < x.st.out);
      const s0 = drag.st0, met = b && s0.in < b.st.out - 1e-3 && b.st.in < s0.out - 1e-3;
      if (b && !met && !isLocked(b.k) && (!moved || !!b.e.broll === !!c.e.broll)) { drag.swap = b; return; } }
    if (moved && !(alone && p.bg === c.bg && (p.i < 0 ? r0 === 0 : p.i > r0 && r0 === zone(c.bg).length - 1))) drag.to = { bg: p.bg, i: p.i, dir: (p.bg === c.bg ? p.i > r0 : c.bg) ? 1 : -1 }; }
  function paintDrag() { const c = drag.c, el = clipEl(c); inner.querySelectorAll('.swapT').forEach(x => x.classList.remove('swapT')); inner.querySelectorAll('.dropT').forEach(x => x.classList.remove('dropT'));
    const to = drag.to, r0 = rowOf(c); let dy = 0;
    if (drag.swap) { const b = clipEl(drag.swap); if (b) { b.classList.add('swapT'); dy = b.parentElement.getBoundingClientRect().top - rowEl(c.bg, r0).getBoundingClientRect().top; } }
    else if (to) { const n = zone(to.bg).length, i = Math.max(0, Math.min(n - 1, to.i)), r = rowEl(to.bg, i).getBoundingClientRect(); dy = r.top - rowEl(c.bg, r0).getBoundingClientRect().top + (to.i >= n ? -r.height : to.i < 0 ? r.height : 0); if (to.i >= 0 && to.i < n) rowEl(to.bg, to.i).classList.add('dropT'); }
    drag.group.forEach(g => { const x = clipEl(g.c); if (x) { x.classList.add('drg'); x.style.transform = dy ? `translateY(${dy}px)` : ''; } });
    if (el) el.classList.toggle('drgS', !!drag.swap);
    if (drag.swap) selEl.innerHTML = `<b>⇄ Swap</b> with “${esc(drag.swap.label)}” · hold Ctrl to place it without swapping`;
    else if (to) selEl.innerHTML = `<b>${to.i >= zone(to.bg).length ? '＋ New track on top' : to.i < 0 ? '＋ New track at the bottom' : (to.dir > 0 ? '↑ ' : '↓ ') + vName(to.bg, to.i)}</b>${to.bg !== c.bg ? (to.bg ? ' · Background, behind the speaker' : ' · Foreground, in front of the speaker') : ''} · ${fmtS(c.st.in)} → ${fmtS(c.st.out)}`;
    else if (drag.no) selEl.textContent = drag.no; else showSel(); }
  function endDrag() { inner.querySelectorAll('.drg,.drgS,.swapT,.dropT').forEach(x => { x.classList.remove('drg', 'drgS', 'swapT', 'dropT'); x.style.transform = ''; }); drag = null; }
  function cancelDrag() { if (!drag) return; drag.group.forEach(g => { g.c.st = { ...g.st0 }; apply(g.c); }); if (drag.moved) undo.pop(); endDrag(); pv.refresh(); draw(); showSel(); say('Drag cancelled'); }
  /* two stock clips trade their exact places (each fills the other's time, so the cuts stay on the words);
     anything else keeps its own length: the two trade sides inside the same stretch of time */
  function swapClips(a, b, s0) { const sb = { ...b.st };
    if (a.e.broll && b.e.broll) { setSt(a, s0, sb.in, sb.out); setSt(b, sb, s0.in, s0.out); }
    else { const aFirst = s0.in <= sb.in, la = s0.out - s0.in, lb = sb.out - sb.in, lo = Math.min(s0.in, sb.in), hi = Math.max(s0.out, sb.out);
      if (aFirst) { setSt(b, sb, lo, lo + lb); setSt(a, s0, hi - la, hi); } else { setSt(a, s0, lo, lo + la); setSt(b, sb, hi - lb, hi); } }
    store(a); store(b);
    const short = [a, b].filter(c => { const v2 = c.e.broll && c.d && c.d.querySelector('video.brollV'), B = brollNow(c.e) || {}; return v2 && v2.duration && !B.loop && v2.duration - (+B.at || 0) < (c.st.out - c.st.in) * (+B.speed || 1) - 0.05; });
    const msg = `Swapped “${a.label}” and “${b.label}” · Ctrl+Z to undo` + (short.length ? ` · note: “${short[0].label}” is shorter than its new place, so its last frame holds` : '');
    const ra = rowOf(a), rb = rowOf(b);
    if (a.bg !== b.bg || ra !== rb) layout([{ c: a, bg: b.bg, i: rb, dir: 1 }, { c: b, bg: a.bg, i: ra, dir: 1 }], a.k, msg);
    else if (!settleRows([a, b], a.k, msg)) { pv.refresh(); draw(); showSel(); onChange && onChange(); say(msg); } }
  inner.addEventListener('pointermove', ev => {
    if (!drag) return; const c = drag.c, dx = ev.clientX - drag.x0, dy = ev.clientY - drag.y0; if (!drag.moved && Math.abs(dx) < 3 && (drag.mode !== 'm' || !opts.onLayout || Math.abs(dy) < 8)) return;
    if (!drag.moved) { undo.push({ c, st: { ...drag.st0 } }); drag.moved = true; }
    if (drag.mode === 'm' && Math.abs(dy) >= 8) drag.v = true; if (Math.abs(dx) >= (drag.v ? 8 : 3)) drag.h = true;   // a straight up / down drag keeps the time
    const dt = drag.h ? dx / pps : 0, s0 = drag.st0, len = s0.out - s0.in, MIN = 0.1;
    if (drag.mode === 'm') { let a = s0.in + dt; if (drag.h) { const sa = snapT(a, c), sb = snapT(a + len, c); a = (snap && Math.abs(sb - (a + len)) < Math.abs(sa - a)) ? sb - len : sa; }
      let d = a - s0.in; const lo = Math.min(...drag.group.map(g => g.st0.in)), hi = Math.max(...drag.group.map(g => g.st0.out)); d = Math.max(-lo, Math.min(DUR - hi, d));
      drag.group.forEach(g => { const x = g.c; x.st.in = g.st0.in + d; x.st.out = g.st0.out + d; x.st.off = g.st0.off + d; if (x !== c) { apply(x); const ex = clipEl(x); if (ex) ex.style.left = (x.st.in * pps) + 'px'; } }); }
    else if (drag.mode === 'l') c.st.in = Math.max(0, Math.min(s0.out - MIN, snapT(s0.in + dt, c)));
    else c.st.out = Math.min(DUR, Math.max(s0.in + MIN, snapT(s0.out + dt, c)));
    apply(c); const el = clipEl(c); if (el) { el.style.left = (c.st.in * pps) + 'px'; el.style.width = Math.max(4, (c.st.out - c.st.in) * pps) + 'px'; }
    if (drag.mode === 'l') seek(c.st.in + 0.02); else if (drag.mode === 'r') seek(Math.max(0, c.st.out - 0.04)); else pv.refresh();
    if (drag.mode !== 'm') { showSel(); return; }
    { const r = bodyEl.getBoundingClientRect(); if (ev.clientY > r.bottom - 14) bodyEl.scrollTop += 8; else if (ev.clientY < r.top + 14) bodyEl.scrollTop -= 8; }
    drag.no = ''; drag.to = drag.swap = null; if (drag.v || drag.h) dragTarget(ev); paintDrag(); });
  inner.addEventListener('pointerup', () => { if (!drag) return; const d = drag;
    if (!d.moved) { if (d.keepGroup) select(d.c); drag = null; return; }
    endDrag(); const c = d.c, list = d.group.map(g => g.c);
    if (d.swap) { swapClips(c, d.swap, d.st0); return; }
    list.forEach(store);
    if (d.to) { const r0 = rowOf(c), by = d.to.i - r0;
      layout(list.length === 1 ? [{ c, ...d.to }] : list.map(x => ({ c: x, bg: x.bg, i: Math.max(d.to.i < 0 ? -1 : 0, rowOf(x) + by), dir: d.to.dir })), c.k,
        `${list.length > 1 ? list.length + ' layers' : '“' + c.label + '”'} moved ${d.to.dir > 0 ? 'up' : 'down'}${d.to.bg !== c.bg ? (d.to.bg ? ' to the Background, behind the speaker' : ' to the Foreground, in front of the speaker') : ''} · Ctrl+Z to undo`); return; }
    if (settleRows(list, c.k, 'It covers another clip there, so it went to the track above · Ctrl+Z to undo')) return;
    pv.refresh(); draw(); showSel(); onChange && onChange(); if (d.no) say(d.no); });
  inner.addEventListener('pointercancel', cancelDrag);
  /* v17.28: double-click a 🎞 clip = open it and choose which part of the stock shows. The clip under the FIRST click counts:
     selecting it can wrap the toolbar and push the tracks down, so the second click may land on another row */
  function openStock(c) { if (!c || !c.e.broll || c.guide) return; if (readOnly || !opts.onStart) { say('Open this clip in its own tab; FULL follows'); return; }
    if (isLocked(c.k)) { say('That track is locked'); return; } v.pause();
    openStockView({ e: c.e, len: c.st.out - c.st.in, label: c.label }, { resolve: opts.resolve, onUse: at => { const t = now(); if (t < c.st.in || t >= c.st.out) seek(c.st.in + 0.02); opts.onStart(c.k, at); } }); }
  let taps = []; inner.addEventListener('pointerdown', ev => { const el = ev.target.closest('.clip'); taps = [...taps.slice(-1), { k: el && el.dataset.k, at: ev.timeStamp }]; }, true);
  inner.addEventListener('dblclick', () => { const t = taps[0], c = taps.length === 2 && taps[1].at - t.at < 900 && clips.find(x => x.k === t.k); taps = [];
    if (!c || !c.e.broll) return; if (sel !== c && !c.guide) select(c); openStock(c); });
  function paintSel() { Object.values(pv.byK).forEach(d => d.classList.remove('pa-sel')); sels.forEach(x => x.d && x.d.classList.add('pa-sel'));
    inner.querySelectorAll('.clip.sel').forEach(x => x.classList.remove('sel')); sels.forEach(x => inner.querySelector(`.clip[data-k="${CSS.escape(x.k)}"]`)?.classList.add('sel')); showSel(); }
  function select(c, add) {
    if (c && vSel) { vSel = null; }
    if (add && c) { if (sels.has(c)) { sels.delete(c); if (sel === c) sel = [...sels].pop() || null; } else { sels.add(c); sel = c; } }
    else { sels = new Set(c ? [c] : []); sel = c || null; }
    if (sel) msel = null; if (c && kSel !== null) { kSel = null; kMulti = new Set(); drawCam(); showKf(); } paintSel(); onSelect && onSelect([...sels].map(x => x.k), sel ? sel.k : null); }
  function showSel() { const r = box.querySelector('.tlReset'); upB.disabled = downB.disabled = !sel || sels.size !== 1; delB.disabled = !sels.size && !msel; muteB.disabled = !onMute || (!sels.size && !msel);
    { const offNow = sel ? sel.off : msel ? !!(mineList().find(x => x.id === msel) || {}).off : false; muteB.textContent = offNow ? '◉ Unmute' : '⊘ Mute'; }
    if (!sel) { selEl.textContent = msel ? 'Your photo/video selected' : ''; r.disabled = true; return; } r.disabled = false;
    if (sels.size > 1) { selEl.innerHTML = `<b>${sels.size} layers</b> selected · drag one to move them all · Shift+click to add or remove`; return; }
    selEl.innerHTML = `<b>${esc(sel.label)}</b> · ${sel.beat} · ${fmtS(sel.st.in)} → ${fmtS(sel.st.out)} (${(sel.st.out - sel.st.in).toFixed(2)} s)${changed(sel) ? ' <em>changed</em>' : ''}`; }
  function resetClip(c) { undo.push({ c, st: { ...c.st } }); c.st = { in: c.o.in, out: c.o.out, off: 0 }; apply(c); commit(c); }
  box.querySelector('.tlReset').onclick = () => { if (sel) { const c = sel; resetClip(c); if (settleRows([c], c.k, 'Clip reset')) return; pv.refresh(); draw(); showSel(); } };
  box.querySelector('.tlResetAll').onclick = () => { const L = clips.filter(changed); L.forEach(resetClip); if (settleRows(L, L[0] && L[0].k, 'Timing reset')) return; pv.refresh(); draw(); showSel(); };
  function doUndo() { if (onUndo) { onUndo(); return; } const u = undo.pop(); if (!u) return; u.c.st = u.st; apply(u.c); commit(u.c); pv.refresh(); draw(); select(u.c); }
  box.querySelector('.tlUndo').onclick = doUndo;
  function onKey(ev) { const tg = ev.target; if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) return;
    if (document.querySelector('.ideasWin')) return;   // a window (Brand, Suggestions, progress) is open
    if (ev.key === 'Escape' && drag) { ev.preventDefault(); cancelDrag(); return; }
    if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) { if (sel) { ev.preventDefault(); moveLayer(ev.key === 'ArrowUp' ? 1 : -1); } return; }
    if (vSel && !sel && (ev.key === 'Delete' || ev.key === 'Backspace' || (ev.shiftKey && ev.key.toLowerCase() === 'e')) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); toggleOff(vSel); return; }
    if (ev.key === 'Escape' && vSel) { vSel = null; draw(); showSel(); return; }
    if (ev.shiftKey && ev.key.toLowerCase() === 'e' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); muteSel(); return; }
    if (ev.key.toLowerCase() === 'm' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); addMark(); return; }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && !ev.ctrlKey && !ev.metaKey) { if (sel || msel) { ev.preventDefault(); deleteSel(); } else if (kSel !== null) { ev.preventDefault(); delKey(); } return; }
    if (ev.key === 'Escape' && kSel !== null) { kSel = null; kMulti = new Set(); drawCam(); showKf(); return; }
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'c' && !sel && !msel) { const sl = window.getSelection && String(window.getSelection() || ''); if (!sl) { ev.preventDefault(); copyKeys(); } return; }
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'v' && camClip) { ev.preventDefault(); pasteKeys(); return; }
    if (ev.key.toLowerCase() === 'g' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { setGuides(!guides); return; }
    if (ev.code === 'Space') { ev.preventDefault(); togglePlay(); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); seek(Math.round(now() * FPS - (ev.shiftKey ? FPS : 1)) / FPS); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); seek(Math.round(now() * FPS + (ev.shiftKey ? FPS : 1)) / FPS); }
    else if (ev.key === 'Home') seek(0); else if (ev.key === 'End') seek(DUR);
    else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { if (!onUndo) { ev.preventDefault(); doUndo(); } }
    else if (ev.key.toLowerCase() === 's' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) { ev.preventDefault(); cutAt(now()); }
    else if (ev.key.toLowerCase() === 'n' && !ev.ctrlKey && !ev.metaKey) setSnap(!snap);
    else if (ev.key === '=' || ev.key === '+') { zoomIn.value = Math.min(100, +zoomIn.value + 10); setZoom(+zoomIn.value); }
    else if (ev.key === '-') { zoomIn.value = Math.max(0, +zoomIn.value - 10); setZoom(+zoomIn.value); } }
  document.addEventListener('keydown', onKey);

  /* ---------- ✂ your cuts on V1 (S): review.vcut = { splits: [s], off: [[a, b]] } in plan seconds ----------
     splits = where you cut; off = pieces you removed (skipped in the preview; Claude ripple-deletes them in Premiere) */
  let vSel = null;
  const vc = () => (project.review && project.review.vcut) || { splits: [], off: [] };
  const vcW = () => { const R = project.review ||= {}; const o = R.vcut ||= {}; o.splits ||= []; o.off ||= []; return o; };
  const vcClean = () => { const R = project.review; if (!R || !R.vcut) return; if (!(R.vcut.splits || []).length && !(R.vcut.off || []).length) delete R.vcut; };
  const vBounds = () => [...new Set([0, DUR, ...(vc().splits || []), ...cutsL.slice(1).map(c => c[0])].map(r3))].sort((a, b) => a - b);
  const pieceAt = t => { const B = vBounds(); for (let i = 0; i < B.length - 1; i++) if (t >= B[i] - 1e-4 && t < B[i + 1] - 1e-4) return [B[i], B[i + 1]]; return [B[B.length - 2], B[B.length - 1]]; };
  const isOff = p => (vc().off || []).some(r => Math.abs(r[0] - p[0]) < 2e-3 && Math.abs(r[1] - p[1]) < 2e-3);
  function vcHTML() { const o = vc();
    return (o.splits || []).map(t => `<i class="cut uc" style="left:${t * pps}px" title="Your cut ${fmtS(t)}"></i>`).join('') +
      (o.off || []).map(r => `<b class="vOff" style="left:${r[0] * pps}px;width:${(r[1] - r[0]) * pps}px" title="Removed ${fmtS(r[0])} → ${fmtS(r[1])} · Delete to put it back"></b>`).join('') +
      (vSel ? `<b class="vSelBox" style="left:${vSel[0] * pps}px;width:${(vSel[1] - vSel[0]) * pps}px"></b>` : ''); }
  function showV() { if (!vSel) return; selEl.innerHTML = `<b>V1 piece</b> · ${fmtS(vSel[0])} → ${fmtS(vSel[1])} (${(vSel[1] - vSel[0]).toFixed(2)} s)${isOff(vSel) ? ' <em>removed</em> · Delete puts it back' : ' · Delete removes it (ripple)'}`; }
  function cutAt(t) { if (readOnly) return; t = Math.round(t * FPS) / FPS;
    if (t <= 1 / FPS || t >= DUR - 1 / FPS) { status && status('Move the playhead inside the clip to cut'); return; }
    if (vBounds().some(b => Math.abs(b - t) < 0.5 / FPS)) { status && status('There is already a cut here'); return; }
    const o = vcW(); o.splits.push(r3(t)); o.splits.sort((a, b) => a - b);
    o.off = o.off.flatMap(r => t > r[0] + 1e-3 && t < r[1] - 1e-3 ? [[r[0], r3(t)], [r3(t), r[1]]] : [r]);   // a cut inside a removed piece keeps both halves removed
    onChange && onChange(); draw(); status && status(`✂ Cut at ${fmtTC(t)} · click a piece and press Delete to remove it · Ctrl+Z to undo`); }
  function toggleOff(p) { if (readOnly || !p) return; const o = vcW(), i = o.off.findIndex(r => Math.abs(r[0] - p[0]) < 2e-3 && Math.abs(r[1] - p[1]) < 2e-3);
    if (i >= 0) o.off.splice(i, 1); else { if ((p[1] - p[0]) >= DUR - 1e-3) { status && status('Cut first (S): you cannot remove the whole clip'); return; } o.off.push([r3(p[0]), r3(p[1])]); o.off.sort((a, b) => a[0] - b[0]); }
    vcClean(); onChange && onChange(); pv.refresh(); draw(); showV(); status && status(i >= 0 ? 'Piece put back' : `Removed ${fmtS(p[0])} → ${fmtS(p[1])} · it is skipped in the preview and Claude ripple-deletes it in Premiere · Ctrl+Z to undo`); }
  box.querySelector('.tlCutB').onclick = () => cutAt(now());
  lane('video').addEventListener('pointerdown', ev => { if (ev.button !== 0) return; const t = Math.max(0, Math.min(DUR - 1e-3, (ev.clientX - inner.getBoundingClientRect().left) / pps));
    select(null); vSel = pieceAt(t); seek(t); draw(); showV(); });
  const vcutText = () => { const o = vc(), sp = (o.splits || []), off = (o.off || []); if (!sp.length && !off.length) return '';
    return ' · my cuts on V1 (S): ' + (off.length ? 'REMOVE (ripple delete in Premiere, close the gap, move every later graphic/zoom/word earlier) ' + off.map(r => `${r[0].toFixed(2)}–${r[1].toFixed(2)} s`).join(', ') : '') +
      (sp.length ? (off.length ? '; ' : '') + 'cut points ' + sp.map(t => t.toFixed(2) + ' s').join(', ') + ' (razor here; a cut that only splits = change the angle there: Cam B or the Zoom layer)' : ''); };
  const changesText = bid => { const ch = clips.filter(c => c.beat === bid && !c.user && changed(c)); if (!ch.length) return '';
    return ' · timeline (apply exactly): ' + ch.map(c => `el#${c.i} “${c.label}” in ${c.o.in.toFixed(2)}→${c.st.in.toFixed(2)} s, out ${c.o.out.toFixed(2)}→${c.st.out.toFixed(2)} s${Math.abs(c.st.off) > .004 ? ' (whole clip moved)' : ''}`).join('; '); };
  /* your photos / videos (suggestions for Claude): one lane, drag to move, drag the edges to trim */
  function drawMine() { const L = lane('mine'); if (!L) return;
    L.innerHTML = mineList().map(m => `<div class="clip cM${msel === m.id ? ' sel' : ''}${m.off ? ' off' : ''}" data-m="${esc(m.id)}" style="left:${m.t0 * pps}px;width:${Math.max(4, (m.t1 - m.t0) * pps)}px" title="${esc(m.name || '')} · ${fmtS(m.t0)} → ${fmtS(m.t1)}"><i class="hl"></i><span>${m.off ? '⊘ ' : ''}${m.type === 'video' ? '🎞' : '🖼'} ${esc(m.name || 'media')}</span><i class="hr"></i></div>`).join(''); }
  inner.addEventListener('pointerdown', ev => { const el = ev.target.closest('.clip.cM'); if (!el) return; ev.preventDefault(); const m = mineList().find(x => x.id === el.dataset.m); if (!m) return;
    msel = m.id; select(null); onMedia && onMedia('select', m); mdr = { m, mode: ev.target.classList.contains('hl') ? 'l' : ev.target.classList.contains('hr') ? 'r' : 'm', x0: ev.clientX, a: m.t0, b: m.t1, moved: false }; inner.setPointerCapture(ev.pointerId); drawMine(); });
  inner.addEventListener('pointermove', ev => { if (!mdr) return; const dt = (ev.clientX - mdr.x0) / pps; if (!mdr.moved && Math.abs(ev.clientX - mdr.x0) < 3) return; mdr.moved = true;
    const m = mdr.m, len = mdr.b - mdr.a;
    if (mdr.mode === 'm') { const a = Math.max(0, Math.min(DUR - len, snapT(mdr.a + dt))); m.t0 = +a.toFixed(3); m.t1 = +(a + len).toFixed(3); }
    else if (mdr.mode === 'l') m.t0 = +Math.max(0, Math.min(mdr.b - 0.1, snapT(mdr.a + dt))).toFixed(3);
    else m.t1 = +Math.min(DUR, Math.max(mdr.a + 0.1, snapT(mdr.b + dt))).toFixed(3);
    drawMine(); seek(mdr.mode === 'r' ? Math.max(0, m.t1 - 0.04) : m.t0 + 0.02); onMedia && onMedia('move', m); });
  inner.addEventListener('pointerup', () => { if (mdr && mdr.moved) onChange && onChange(); mdr = null; });
  /* ---------- layers: up / down, delete, add ---------- */
  const upB = box.querySelector('.tlUp'), downB = box.querySelector('.tlDown'), delB = box.querySelector('.tlDel'), muteB = box.querySelector('.tlMute');
  const say = m => { if (status) status(m); else selEl.textContent = m; };
  function moveLayer(dir) { if (!sel || !onLayers) return; if (isLocked(sel.k)) { say('That track is locked'); return; }
    const L = zList(sel.bg), i = L.indexOf(sel);
    const others = dir > 0 ? L.slice(i + 1).filter(c => overlap(c, sel)) : L.slice(0, i).filter(c => overlap(c, sel)).reverse();
    const n = others.find(c => !isLocked(c.k)) || others[0];
    if (!n) { say(dir > 0 ? `“${sel.label}” is already on top` : `“${sel.label}” is already at the bottom`); return; }
    if (opts.onLayout) { layout([{ c: sel, bg: sel.bg, i: rowOf(n), dir }], sel.k, 'Layer moved · Ctrl+Z to undo'); return; }
    const rest = L.filter(c => c !== sel), j = rest.indexOf(n); rest.splice(dir > 0 ? j + 1 : j, 0, sel);
    const other = zList(!sel.bg), bgL = sel.bg ? rest : other, fgL = sel.bg ? other : rest;
    onLayers([...bgL, ...fgL].map(c => c.k), sel.k); }
  function deleteSel() { if (!onDelete) return;
    if (sels.size) { const ks = [...sels].filter(c => !isLocked(c.k)).map(c => c.k); if (!ks.length) { say('That track is locked'); return; } select(null); onDelete(ks); return; }
    if (msel) { if (locks.has('mine')) { say('That track is locked'); return; } const k = 'm:' + msel; msel = null; onDelete(k); } }
  if (!onLayers) [upB, downB, delB, muteB, box.querySelector('.tlAddWrap')].forEach(x => { if (x) x.hidden = true; });
  if (readOnly) box.querySelector('.tlMark').hidden = true;
  /* Mute (Shift+E): the layer stays in the plan but is switched off, like Premiere's Enable */
  function muteSel() { if (!onMute) return; const ks = [...sels].filter(c => !isLocked(c.k)).map(c => c.k);
    if (msel && !locks.has('mine')) ks.push('m:' + msel);
    if (!ks.length) { say(sels.size || msel ? 'That track is locked' : 'Select a layer first, then Shift+E'); return; } onMute(ks); }
  muteB.onclick = muteSel;
  upB.onclick = () => moveLayer(1); downB.onclick = () => moveLayer(-1); delB.onclick = deleteSel;
  const addB = box.querySelector('.tlAdd'), addM = box.querySelector('.tlAddMenu'), addT = box.querySelector('.tlAddText'), addI = addT.querySelector('input');
  const closeAdd = () => { addM.hidden = true; addT.hidden = true; addI.value = ''; };
  addB.onclick = () => { if (addM.hidden) { addM.hidden = false; addT.hidden = true; } else closeAdd(); };
  addM.addEventListener('click', ev => { const a = ev.target.closest('[data-add]'); if (!a) return; const k = a.dataset.add;
    if (k === 'text') { addT.hidden = false; addI.focus(); return; }
    if (k === 'media') { closeAdd(); onAddLayer && onAddLayer('media', null, now()); return; }
    if (k === 'ok') { const t = addI.value.trim(); if (!t) { addI.focus(); return; } closeAdd(); onAddLayer && onAddLayer('text', t, now()); } });
  addI.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter') addM.querySelector('[data-add="ok"]').click(); else if (ev.key === 'Escape') closeAdd(); });
  const onDocDown = ev => { if (!addM.hidden && !ev.target.closest('.tlAddWrap')) closeAdd(); }; document.addEventListener('pointerdown', onDocDown);
  /* ---------- safe margins + center (Premiere's safe margins) ---------- */
  const GKEY = 'planner-guides'; let guides = false; const gBtn = box.querySelector('.tlGuide');
  const gRoot = pv.frame.getRootNode(), gEl = document.createElement('div'); gEl.className = 'pa-guides'; gEl.innerHTML = '<i class="gA"></i><i class="gT"></i><i class="gH"></i><i class="gV"></i>';
  if (gRoot && gRoot.querySelector && !gRoot.querySelector('style.pa-gst')) { const gs = document.createElement('style'); gs.className = 'pa-gst';
    gs.textContent = `.pa-guides{position:absolute;inset:0;z-index:60;pointer-events:none;display:none}.pa-guides.on{display:block}
    .pa-guides i{position:absolute;box-sizing:border-box}.pa-guides .gA{inset:5%;border:1px solid rgba(255,255,255,.75)}.pa-guides .gT{inset:10%;border:1px solid rgba(255,255,255,.55)}
    .pa-guides .gH{left:47%;right:47%;top:50%;height:0;border-top:1px solid rgba(255,255,255,.85)}.pa-guides .gV{top:46.5%;bottom:46.5%;left:50%;width:0;border-left:1px solid rgba(255,255,255,.85)}
    .pa-guides i{filter:drop-shadow(0 0 1px rgba(0,0,0,.9))}`; gRoot.appendChild(gs); }
  pv.frame.appendChild(gEl);
  function setGuides(on) { guides = on; gEl.classList.toggle('on', on); gBtn.classList.toggle('on', on); gBtn.setAttribute('aria-pressed', on); try { localStorage.setItem(GKEY, on ? '1' : ''); } catch (e) {} }
  gBtn.onclick = () => setGuides(!guides);
  setGuides((() => { try { return localStorage.getItem(GKEY) === '1'; } catch (e) { return false; } })());


  /* ---------- camera keyframes (Cam track) ----------
     Claude's keys are orange, yours are green. Editing one of Claude's keys first copies that beat's camera into your keys
     (your keys replace Claude's camera inside their beat), so nothing else in the beat changes. */
  const R_ = () => (project.review ||= {});
  const ukeys = () => (R_().cams ||= []);
  const camsAll = () => pv.camsNow ? pv.camsNow() : BEATS.flatMap(b => b.cam || []);
  const beatOf = t => BEATS.find(b => t >= b.t0 - 1e-6 && t < b.t1 - 1e-6) || BEATS[BEATS.length - 1];
  const r3 = x => Math.round(x * 1000) / 1000;
  const ukeyAt = t => ukeys().find(k => Math.abs(k.t - t) < 0.5 / FPS);
  const easeOf = c => c[5] ? 'cut' : c[6] === 'e' ? 'smooth' : (typeof c[6] === 'string' && c[6].startsWith('b:')) ? c[6] : 'lin';
  /* v17.17: every cut starts its own camera line; keys can be multi-selected (Shift+click), eased with presets, copied and pasted between clips */
  const bounds = () => pv.camBounds ? pv.camBounds() : [];
  const segOf = t => { let s0 = 0, s1 = DUR; for (const b of bounds()) { if (b <= t + 1e-6) s0 = b; else { s1 = b; break; } } return [s0, Math.min(s1, DUR)]; };
  let kMulti = new Set();                       // extra selected keys (times), with kSel
  const selTimes = () => { const a = new Set(kMulti); if (kSel !== null) a.add(kSel); return [...a].sort((x, y) => x - y); };
  const isSelT = t => selTimes().some(x => Math.abs(x - t) < 0.5 / FPS);
  let camClip = null;                           // copied keys: [{ dt, s, x, y, ease }] from the start of their clip
  const EASES = [['hold', 'Hold (jump to this key)', null], ['lin', 'Linear', [0, 0]], ['b:0.9,0.1', 'Sharp ease', [90, 90]], ['b:0.6,0.4', 'Easy ease', [60, 60]],
    ['b:0.4,0.6', 'Soft ease', [40, 40]], ['b:0.15,0.85', 'Quick ease, steady middle', [15, 15]], ['b:0.7,1', 'Ease in (speeds up)', [70, 0]],
    ['b:0,0.3', 'Ease out (slows down)', [0, 70]], ['b:0.8,0.8', 'Slow start, quick stop', [80, 20]], ['b:0.2,0.2', 'Quick start, slow stop', [20, 80]]];
  const easeIcon = e => { if (e === 'hold') return '<svg viewBox="0 0 24 24"><path d="M12 4v15M5 19h14"/></svg>';
    if (e === 'lin') return '<svg viewBox="0 0 24 24"><path d="M3 12h18"/></svg>';
    const [a, b] = e.slice(2).split(',').map(Number), pts = []; let mx = 0; const sm = [];
    for (let i = 0; i <= 24; i++) { const f = i / 24, d = 0.002, v = (bezEase(a, b, Math.min(1, f + d)) - bezEase(a, b, Math.max(0, f - d))) / (Math.min(1, f + d) - Math.max(0, f - d)); sm.push(v); mx = Math.max(mx, v); }
    sm.forEach((v, i) => pts.push(`${(3 + i * 18 / 24).toFixed(1)},${(20 - Math.min(1, v / mx) * 15).toFixed(1)}`)); return `<svg viewBox="0 0 24 24"><polyline points="${pts.join(' ')}"/></svg>`; };
  const ioOf = e => { if (typeof e !== 'string' || !e.startsWith('b:')) return e === 'smooth' ? [50, 50] : [0, 0]; const [a, b] = e.slice(2).split(',').map(Number); return [Math.round(a * 100), Math.round((1 - b) * 100)]; };
  function own(t) { const b = beatOf(t); if (!b) return; if (ukeys().some(k => k.t >= b.t0 && k.t < b.t1)) return;
    camsAll().filter(c => c[0] >= b.t0 - 1e-6 && c[0] < b.t1 - 1e-6).forEach(c => { const e = easeOf(c);
      ukeys().push({ t: r3(c[0]), s: +(+c[1]).toFixed(3), x: +(+c[2]).toFixed(2), y: +(+(c[7] || 0)).toFixed(2), ...(e !== 'smooth' ? { ease: e } : {}) }); });
    ukeys().sort((a, b2) => a.t - b2.t); }
  let zTop = 2;
  const yOf = s => { const H = camH(); return camX ? (H - 10) - (Math.min(zTop, Math.max(1, s)) - 1) / (zTop - 1) * (H - 24) : 20 - Math.min(18, (s - 1) * 60); };
  function drawCam() { const L = lane('cam'); if (!L) return; L.classList.toggle('big', camX); const cams = camsAll(), H = camH(), user = ukeys();
    if (!kdr) zTop = Math.max(2, Math.ceil(Math.max(1, ...cams.map(c => +c[1] || 1)) * 2 + .2) / 2);
    const mine = t => user.some(k => Math.abs(k.t - t) < 0.5 / FPS);
    const B = bounds(), lines = []; if (cams.length) { const W = Math.round(DUR * pps), edges = [0, ...B.map(b => b * pps), W];
      for (let i = 0; i < edges.length - 1; i++) { let p = ''; const a = Math.round(edges[i]), z = Math.max(a, Math.round(edges[i + 1]) - 1);
        for (let px = a; px <= z; px += 3) { const c = camAt(cams, px / pps, B); p += `${px},${yOf(+c[1]).toFixed(1)} `; } { const c = camAt(cams, z / pps, B); p += `${z},${yOf(+c[1]).toFixed(1)}`; } lines.push(p); } }
    const grid = camX ? [1, (1 + zTop) / 2, zTop].map(z => `<i class="kfGrid" style="top:${yOf(z)}px"><b>${Math.round(z * 100)}%</b></i>`).join('') : '';
    L.innerHTML = grid + B.map(b => `<i class="camCut" style="left:${b * pps}px"></i>`).join('') + (lines.length ? `<svg class="camLine" width="${DUR * pps}" height="${H}">${lines.map(p => `<polyline fill="none" points="${p}"/>`).join('')}</svg>` : '') +
      cams.map(c => `<i class="kf${mine(c[0]) ? ' mine' : ''}${isSelT(c[0]) ? ' sel' : ''}" data-t="${c[0]}" style="left:${c[0] * pps}px;top:${yOf(+c[1]) - (camX ? 6 : 4.5)}px" title="${fmtS(c[0])} · zoom ${Math.round(c[1] * 100)}%${mine(c[0]) ? ' · yours' : ' · Claude'}"></i>`).join(''); }
  const kfEd = box.querySelector('.kfEd');
  function showKf() { if (kSel === null) { kfEd.hidden = true; kfEd.innerHTML = ''; return; }
    const c = camsAll().find(x => Math.abs(x[0] - kSel) < 0.5 / FPS); if (!c) { kSel = null; kfEd.hidden = true; return; }
    const isMine = !!ukeyAt(kSel), e = easeOf(c), b = beatOf(kSel), n = selTimes().length, [io, ii] = ioOf(e);
    const f = (k, val, step, w) => `<label>${k === 't' ? 'Time' : k === 's' ? 'Zoom' : k.toUpperCase()} <input type="number" data-kf="${k}" value="${val}" step="${step}" style="width:${w}px">${k === 't' ? ' s' : '%'}</label>`;
    kfEd.hidden = false;
    kfEd.innerHTML = `<b class="${isMine ? 'mine' : ''}">◆ Key ${b ? b.id : ''}</b>${f('t', (+c[0]).toFixed(2), 0.03, 70)}${f('s', Math.round(c[1] * 100), 1, 62)}${f('x', (+c[2]).toFixed(1), 0.5, 62)}${f('y', (+(c[7] || 0)).toFixed(1), 0.5, 62)}
      <span class="kfEase" title="How the camera gets to ${n > 1 ? 'these ' + n + ' keys' : 'this key'} (like Motion 4)">${EASES.map(([v, tip]) => `<button type="button" class="kfE${(v === 'hold' ? e === 'cut' : v === e) ? ' on' : ''}" data-ease="${v}" title="${tip}">${easeIcon(v)}</button>`).join('')}</span>
      <label class="kfIO" title="Ease out of the key before (%)">Out <input type="range" min="0" max="100" value="${io}" data-io="o"><em>${io}</em></label><label class="kfIO" title="Ease into this key (%)">In <input type="range" min="0" max="100" value="${ii}" data-io="i"><em>${ii}</em></label>${n > 1 ? `<span class="kfWho">${n} keys selected</span>` : ''}
      <span class="kfWho">${isMine ? 'Yours' : 'Claude’s'} · ${readOnly ? 'view only' : 'drag it on the Cam track, or type here'}</span><span class="tlGrow"></span>${readOnly ? '' : '<button type="button" class="tlBtn" data-kf="add" title="Add a key at the playhead">＋ Key here</button><button type="button" class="tlBtn" data-kf="del" title="Delete this key (Delete)">🗑 Delete key</button>'}<button type="button" class="tlBtn" data-kf="x" title="Close (Esc)">✕</button>`;
    kfEd.querySelectorAll('input,select').forEach(x => { x.disabled = !!readOnly; }); }
  function camChanged() { pv.render(now()); drawCam(); showKf(); onChange && onChange(); }
  function setEase(v) { if (readOnly) return; const ts = selTimes(); if (!ts.length) return; ts.forEach(own);
    ts.forEach(t => { const k = ukeyAt(t); if (!k) return; if (v === 'hold') k.ease = 'cut'; else if (v === 'smooth') delete k.ease; else k.ease = v; }); camChanged(); say(`Ease set on ${ts.length} key${ts.length > 1 ? 's' : ''} · Ctrl+Z to undo`); }
  function setIO() { const o = +kfEd.querySelector('[data-io="o"]').value, i = +kfEd.querySelector('[data-io="i"]').value; setEase(`b:${(o / 100).toFixed(2)},${(1 - i / 100).toFixed(2)}`); }
  function copyKeys() { let ts = selTimes(); const [s0, s1] = segOf(ts.length ? ts[0] : now()); const cams = camsAll();
    if (!ts.length) ts = cams.filter(c => c[0] >= s0 - 1e-6 && c[0] < s1 - 1e-6).map(c => c[0]);
    if (!ts.length) { say('No camera keys in this clip to copy'); return; }
    camClip = ts.map(t => cams.find(c => Math.abs(c[0] - t) < 0.5 / FPS)).filter(Boolean).map(c => ({ dt: r3(c[0] - s0), s: +(+c[1]).toFixed(3), x: +(+c[2]).toFixed(2), y: +(+(c[7] || 0)).toFixed(2), ease: easeOf(c) }));
    say(`Copied ${camClip.length} camera key${camClip.length > 1 ? 's' : ''} · go to another clip and press Ctrl+V`); }
  function pasteKeys() { if (readOnly || !camClip || !camClip.length) return; const [s0, s1] = segOf(now());
    BEATS.filter(b => b.t0 < s1 - 1e-6 && b.t1 > s0 + 1e-6).forEach(b => own(Math.max(b.t0, s0)));
    R_().cams = ukeys().filter(k => k.t < s0 - 1e-6 || k.t >= s1 - 1e-6);
    const added = []; camClip.forEach(c => { const t = r3(Math.min(s1 - 1 / FPS, Math.round((s0 + c.dt) * FPS) / FPS)); if (added.some(a => Math.abs(a.t - t) < 0.5 / FPS)) return;
      const k = { t, s: c.s, x: c.x, y: c.y }; if (c.ease !== 'smooth') k.ease = c.ease; added.push(k); });
    ukeys().push(...added); ukeys().sort((a, b2) => a.t - b2.t); kMulti = new Set(added.map(k => k.t)); kSel = added.length ? added[0].t : null; camChanged();
    say(`Pasted ${added.length} camera key${added.length > 1 ? 's' : ''} into this clip · Ctrl+Z to undo`); }
  function editKey(field, val) { if (readOnly || kSel === null) return; own(kSel); const k = ukeyAt(kSel); if (!k) return;
    if (field === 't') { const b = beatOf(k.t); let t = Math.round(+val * FPS) / FPS; if (!Number.isFinite(t)) return; t = Math.max(b.t0, Math.min(Math.min(b.t1, DUR) - 1 / FPS, t));
      R_().cams = ukeys().filter(x => x === k || Math.abs(x.t - t) >= 0.5 / FPS); k.t = r3(t); ukeys().sort((a, b2) => a.t - b2.t); kSel = k.t; seek(k.t); }
    else if (field === 's') { const z = +val / 100; if (Number.isFinite(z)) k.s = +Math.max(1, Math.min(4, z)).toFixed(3); }
    else if (field === 'x' || field === 'y') { const n = +val; if (Number.isFinite(n)) k[field] = +n.toFixed(2); }
    else if (field === 'ease') { if (val === 'smooth') delete k.ease; else k.ease = val; }
    camChanged(); }
  function addKey(t) { if (readOnly) return; t = Math.max(0, Math.min(DUR - 1 / FPS, Math.round(t * FPS) / FPS)); own(t); let k = ukeyAt(t);
    if (!k) { const c = camAt(camsAll(), t); k = { t: r3(t), s: +(+c[1]).toFixed(3), x: +(+c[2]).toFixed(2), y: +(+(c[7] || 0)).toFixed(2) }; ukeys().push(k); ukeys().sort((a, b2) => a.t - b2.t); }
    kSel = k.t; seek(k.t); camChanged(); say('Key added · drag it, or type the zoom / position'); }
  function delKey() { if (readOnly || kSel === null) return; const ts = selTimes(); ts.forEach(own); R_().cams = ukeys().filter(x => !ts.some(t => Math.abs(x.t - t) < 0.5 / FPS)); kSel = null; kMulti = new Set(); camChanged(); say(`${ts.length > 1 ? ts.length + ' keys' : 'Key'} deleted · Ctrl+Z to undo`); }
  kfEd.addEventListener('change', ev => { const f = ev.target.dataset.kf; if (f) editKey(f, ev.target.value); else if (ev.target.dataset.io) setIO(); });
  kfEd.addEventListener('input', ev => { if (ev.target.dataset.io) { const em = ev.target.parentElement.querySelector('em'); if (em) em.textContent = ev.target.value; } });
  kfEd.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter' && ev.target.dataset.kf) { editKey(ev.target.dataset.kf, ev.target.value); } else if (ev.key === 'Escape') { kSel = null; kMulti = new Set(); drawCam(); showKf(); } });
  kfEd.addEventListener('click', ev => { const eb = ev.target.closest('[data-ease]'); if (eb) { setEase(eb.dataset.ease); return; } const a = ev.target.dataset.kf; if (a === 'del') delKey(); else if (a === 'add') addKey(now()); else if (a === 'x') { kSel = null; kMulti = new Set(); drawCam(); showKf(); } });
  inner.addEventListener('pointerdown', ev => { const el = ev.target.closest('.trC .kf'); if (!el) return; ev.preventDefault(); ev.stopPropagation();
    const t0 = +el.dataset.t; if (sels.size || msel) { sels = new Set(); sel = null; msel = null; paintSel(); drawMine(); onSelect && onSelect([], null); }
    if (ev.shiftKey) { if (kSel !== null) kMulti.add(kSel); const hit = [...kMulti].find(x => Math.abs(x - t0) < 0.5 / FPS);
      if (hit !== undefined) { kMulti.delete(hit); if (kSel !== null && Math.abs(kSel - t0) < 0.5 / FPS) kSel = kMulti.size ? [...kMulti][0] : null; } else { kMulti.add(t0); kSel = t0; }
      drawCam(); showKf(); return; }
    kMulti = new Set(); kSel = t0; seek(t0); drawCam(); showKf();
    if (readOnly) return; const c = camsAll().find(x => Math.abs(x[0] - t0) < 0.5 / FPS);
    kdr = { t0, s0: c ? +c[1] : 1, x0: ev.clientX, y0: ev.clientY, moved: false, k: null }; inner.setPointerCapture(ev.pointerId); });
  inner.addEventListener('pointermove', ev => { if (!kdr) return; const dx = ev.clientX - kdr.x0, dy = ev.clientY - kdr.y0;
    if (!kdr.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    if (!kdr.moved) { kdr.moved = true; own(kdr.t0); kdr.k = ukeyAt(kdr.t0); if (!kdr.k) { kdr = null; return; } kdr.b = beatOf(kdr.k.t); }
    const k = kdr.k, lockY = ev.shiftKey && Math.abs(dx) > Math.abs(dy), lockX = ev.shiftKey && !lockY;
    if (!lockX) { const t = Math.max(kdr.b.t0, Math.min(Math.min(kdr.b.t1, DUR) - 1 / FPS, Math.round((kdr.t0 + dx / pps) * FPS) / FPS)); k.t = r3(t); }
    if (camX && !lockY) k.s = +Math.max(1, Math.min(4, kdr.s0 - dy / (camH() - 24) * (zTop - 1))).toFixed(3);
    kSel = k.t; pv.seek(k.t); movePH(); pv.render(k.t); drawCam(); showKf(); });
  inner.addEventListener('pointerup', () => { if (!kdr) return; const d = kdr; kdr = null;
    if (d.moved && d.k) { R_().cams = ukeys().filter(x => x === d.k || Math.abs(x.t - d.k.t) >= 0.5 / FPS); ukeys().sort((a, b2) => a.t - b2.t); kSel = d.k.t; camChanged(); say('Key moved · Ctrl+Z to undo'); } });
  inner.addEventListener('dblclick', ev => { if (readOnly || !ev.target.closest('.trC') || ev.target.closest('.kf')) return; addKey(tAt(ev.clientX)); });
  inner.addEventListener('pointerdown', ev => { if (!camX || ev.target.closest('.kf') || !ev.target.closest('.trC')) return; seek(tAt(ev.clientX)); if (kSel !== null) { kSel = null; kMulti = new Set(); drawCam(); showKf(); } });

  /* ---------- markers (M): a comment for Claude at an exact time; Claude removes it when it's done ---------- */
  const marks = () => (R_().marks ||= []);
  const mkPop = box.querySelector('.mkPop');
  function drawMarks() { const list = marks().slice().sort((a, b2) => a.t - b2.t);
    ruler.querySelectorAll('.mk').forEach(x => x.remove()); inner.querySelectorAll('.mkLine').forEach(x => x.remove());
    list.forEach((m, i) => { const has = !!(m.note || '').trim();
      ruler.insertAdjacentHTML('beforeend', `<b class="mk${has ? ' has' : ''}${mkOpen === m.id ? ' open' : ''}" data-mk="${esc(m.id)}" style="left:${m.t * pps}px" title="${esc(fmtS(m.t))}${has ? ' · ' + esc(m.note.trim().slice(0, 120)) : ' · click to write what Claude should do'}">${i + 1}</b>`);
      inner.insertAdjacentHTML('beforeend', `<i class="mkLine${has ? ' has' : ''}" style="left:${m.t * pps}px"></i>`); }); }
  function addMark() { if (readOnly) return; const t = Math.round(now() * FPS) / FPS; let m = marks().find(x => Math.abs(x.t - t) < 0.5 / FPS);
    if (!m) { m = { id: 'k' + Date.now().toString(36), t: r3(t), note: '' }; marks().push(m); marks().sort((a, b2) => a.t - b2.t); onChange && onChange(); }
    openMark(m.id); }
  function openMark(id) { const m = marks().find(x => x.id === id); if (!m) { closeMark(); return; } mkOpen = id; drawMarks();
    const i = marks().slice().sort((a, b2) => a.t - b2.t).indexOf(m) + 1, b = beatOf(m.t);
    mkPop.hidden = false;
    mkPop.innerHTML = `<header><b>📍 Marker ${i}</b><span>${fmtTC(m.t).slice(6)} · ${b ? esc(b.id) : ''}</span><button type="button" class="tlBtn" data-mk="x" title="Close (Esc)">✕</button></header>
      <div class="noteRow"><textarea data-slot="mark:${m.id}" rows="3" placeholder="Ano gagawin ni Claude dito? (e.g. zoom in sa mukha, lagay ng text na …)"${readOnly ? ' readonly' : ''}></textarea><button type="button" class="mic" title="Dictate">🎤</button></div>
      <footer><small>Claude does this at exactly ${m.t.toFixed(2)} s on your next Revise / Apply all, then removes the marker.</small>${readOnly ? '' : '<button type="button" class="tlBtn" data-mk="del">🗑 Delete</button>'}<button type="button" class="tlBtn mkOk" data-mk="x">Done</button></footer>`;
    const ta = mkPop.querySelector('textarea'); ta.value = m.note || ''; wireMic(mkPop.querySelector('.mic'), ta);
    ta.addEventListener('input', () => { m.note = ta.value; drawMarks(); });
    ta.addEventListener('change', () => { onChange && onChange(); });
    ta.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Escape') closeMark(); });
    placeMark(); if (!readOnly) setTimeout(() => ta.focus(), 0); }
  function placeMark() { if (!mkOpen || mkPop.hidden) return; const m = marks().find(x => x.id === mkOpen); if (!m) return;
    const bx = box.getBoundingClientRect(), sx = scroll.getBoundingClientRect(), x = sx.left - bx.left + m.t * pps - scroll.scrollLeft;
    mkPop.style.left = Math.max(6, Math.min(bx.width - 336, x - 40)) + 'px'; mkPop.style.top = (sx.top - bx.top + RULER + 4) + 'px'; }
  function closeMark() { if (!mkOpen) { mkPop.hidden = true; return; } const m = marks().find(x => x.id === mkOpen); mkOpen = null; mkPop.hidden = true; mkPop.innerHTML = '';
    if (m && !readOnly) onChange && onChange(); drawMarks(); }
  mkPop.addEventListener('click', ev => { const a = ev.target.dataset.mk; if (a === 'x') closeMark();
    else if (a === 'del' && mkOpen) { R_().marks = marks().filter(x => x.id !== mkOpen); mkOpen = null; mkPop.hidden = true; onChange && onChange(); drawMarks(); say('Marker deleted · Ctrl+Z to undo'); } });
  scroll.addEventListener('scroll', placeMark);
  inner.addEventListener('pointerdown', ev => { const el = ev.target.closest('.mk'); if (!el) return; ev.preventDefault(); ev.stopPropagation(); const m = marks().find(x => x.id === el.dataset.mk); if (!m) return;
    seek(m.t); mkdr = { m, x0: ev.clientX, t0: m.t, moved: false }; if (!readOnly) inner.setPointerCapture(ev.pointerId); });
  inner.addEventListener('pointermove', ev => { if (!mkdr || readOnly) return; const dx = ev.clientX - mkdr.x0; if (!mkdr.moved && Math.abs(dx) < 3) return; mkdr.moved = true;
    mkdr.m.t = r3(Math.max(0, Math.min(DUR - 1 / FPS, snapT(mkdr.t0 + dx / pps)))); seek(mkdr.m.t); drawMarks(); placeMark(); });
  inner.addEventListener('pointerup', () => { if (!mkdr) return; const d = mkdr; mkdr = null; if (d.moved) { marks().sort((a, b2) => a.t - b2.t); onChange && onChange(); drawMarks(); if (mkOpen) openMark(mkOpen); } else openMark(d.m.id); });
  box.querySelector('.tlMark').onclick = addMark;
  const onDocDown2 = ev => { if (mkOpen && !ev.target.closest('.mkPop,.mk,.tlMark')) closeMark(); }; document.addEventListener('pointerdown', onDocDown2);

  /* right-click a 🎞 B-roll clip: its alternatives, the part that shows, and a search for more stock (v17.31) */
  const ctxM = box.querySelector('.tlCtx'); let ctxKeys = null;
  let ctxN = 0;   // counts menus, so a picture that arrives late never lands in the next one
  const closeCtx = () => { ctxN++; ctxM.hidden = true; ctxKeys = null; ctxM.querySelectorAll('video').forEach(v => { v.removeAttribute('src'); v.load(); v.remove(); }); };
  /* v17.25: the picture of a B-roll option. Its own thumbnail when that still opens (Envato's expire), else a frame of the clip itself; until then the blue box stays */
  function altThumb(dot, x) {
    const id = ctxN, gone = () => id !== ctxN, show = el => { if (!gone()) dot.replaceWith(el); };
    const frame = () => { if (gone() || !x.file || !opts.resolve) return;
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.addEventListener('loadedmetadata', () => { v.currentTime = Math.min(Math.max(0.1, +x.at || 0), Math.max(0, (v.duration || 1) - 0.1)); });
      v.addEventListener('seeked', () => show(v), { once: true });
      loadClip(v, opts.resolve, x.file, x, gone); };
    if (!x.thumb || !opts.resolve) return frame();
    Promise.resolve(opts.resolve(x.thumb)).then(u => { if (gone()) return; if (!u) return frame();
      const im = new Image(); im.alt = ''; im.onload = () => show(im); im.onerror = frame; im.src = u; }).catch(frame); }
  ctxM.addEventListener('contextmenu', ev => ev.preventDefault());   // Control+click can land on the menu that just opened under the pointer
  const isMac = /Mac/.test(navigator.platform);
  inner.addEventListener('contextmenu', ev => { if (ev.target.closest('.clip')) ev.preventDefault(); });
  function paintStockMenu(c, note = '') {
    const B = c.e.broll;
    ctxM.innerHTML = altsHTML(c) + (opts.onStart ? `<button type="button" data-part="1"><i class="dot jn">🎞</i>Choose the part…<em>which part of the stock clip shows · or double-click it</em></button>` : '') +
      (opts.onMoreStock ? `<button type="button" data-more="1"><i class="dot jn">🔍</i>Search more stock footage…<em>${esc(note || 'fits this part and the whole video · from Envato')}</em></button>
        <form class="ctxMore" hidden><label>How many? <input type="number" min="1" max="20" step="1" value="3" required></label><button type="submit">Search</button></form>` : '');
    ctxM.querySelectorAll('[data-alt]').forEach(a => { const i = +a.dataset.alt, dot = a.querySelector('.brd'); if (dot) altThumb(dot, i < 0 ? B : B.alts[i]); }); }
  ctxM.addEventListener('submit', async ev => { ev.preventDefault();
    const c = clips.find(x => x.k === (ctxKeys && ctxKeys[0])), n = Math.max(1, Math.min(20, Math.round(+ev.target.querySelector('input').value) || 3)); if (!c) return;
    const id = ctxN, b = ctxM.querySelector('[data-more]'); ev.target.hidden = true; b.hidden = false; b.disabled = true; b.querySelector('em').textContent = `Searching for ${n} more…`;
    let got = [], note = '';
    try { got = await opts.onMoreStock(c.k, n); note = got.length ? `${got.length} added` + (got.length < n ? `, no more found` : '') + ' · click to search again' : 'Nothing new found for this clip'; }
    catch (e) { note = e.message || String(e); }
    if (got.length) (c.e.broll.alts ||= []).push(...got);
    say(note); if (id !== ctxN || !alive) return;   // the menu was closed: the new options are there the next time it opens
    const y = ctxM.scrollTop; paintStockMenu(c, note); fitCtx(); ctxM.scrollTop = y;
    if (got.length) ctxM.querySelector(`[data-alt="${c.e.broll.alts.length - got.length}"]`)?.scrollIntoView({ block: 'nearest' }); });
  function openCtx(ev, el) {
    const c = clips.find(x => x.k === el.dataset.k); if (!c || c.guide || readOnly) return;
    if (!sels.has(c)) select(c);
    closeCtx(); const list = [...sels].filter(x => !x.guide); if (list.length !== 1 || !c.e || !c.e.broll) return;   // only a 🎞 clip has a menu
    ctxKeys = [c.k]; paintStockMenu(c);
    placeCtx(ev); }
  inner.addEventListener('contextmenu', ev => { const bt = ev.target.closest('.bt'); if (!bt) return; ev.preventDefault();
    if (readOnly || !opts.onJoin) { say('Join beats in their own tab; FULL follows'); return; }
    if (!bsel.has(bt.dataset.b)) pickBeat(bt.dataset.b); closeCtx();
    const G = groups().filter(g => bsel.has(g.id)), n = G.length, one = n === 1 && G[0].ids.length > 1 ? G[0] : null;
    ctxM.innerHTML = (one ? '' : `<button type="button" data-join="1"${n < 2 ? ' disabled' : ''}><i class="dot jn">🔗</i>Join beats${n > 1 ? ` <small>${n} beats</small>` : ''}<em>${n > 1 ? esc(G[0].ids[0] + ' to ' + G[n - 1].ids.slice(-1)[0]) + ' become one beat' : 'Shift+click another beat first'}</em></button>`) +
      (one ? `<button type="button" data-split="${esc(one.id)}"><i class="dot jn">✂</i>Split beats<em>back to ${esc(one.ids.join(', '))}</em></button>` : '');
    placeCtx(ev); });
  function placeCtx(ev) {
    ctxM.hidden = false; const bx = box.getBoundingClientRect(), mw = ctxM.offsetWidth || 260, mh = ctxM.offsetHeight || 80;
    ctxM.style.left = Math.max(4, Math.min(bx.width - mw - 4, ev.clientX - bx.left)) + 'px'; ctxM.style.top = Math.max(4, Math.min(bx.height - mh - 4, ev.clientY - bx.top)) + 'px'; }
  /* the menu grew: keep all of it inside the timeline */
  function fitCtx() { ctxM.style.top = Math.max(4, Math.min(box.clientHeight - ctxM.offsetHeight - 4, parseFloat(ctxM.style.top) || 0)) + 'px'; }
  /* v17.17: B-roll alternatives (right-click a 🎞 clip): the first row is Claude's pick, the rest are the other options; click one to swap it in */
  function altsHTML(c) { const e = c && c.e, B = e && e.broll; if (!B || !B.alts || !B.alts.length || !opts.onSwap) return '';
    const cur = Number.isInteger(B._pick) ? B._pick : -1;
    const row = (x, i) => `<button type="button" class="alt${i === cur ? ' on' : ''}" data-alt="${i}"><i class="dot brd"></i><span>${esc(x.name || (x.file || '').split('/').pop() || 'clip')}${i < 0 ? ' <small>Claude\'s pick</small>' : ''}</span><em>${esc([x.src, x.why].filter(Boolean).join(' · '))}</em></button>`;
    return `<div class="ctxHead">B-roll · ${B.alts.length + 1} options</div>` + row(B, -1) + B.alts.map(row).join('') + '<hr>'; }
  ctxM.addEventListener('click', ev => { const jb = ev.target.closest('[data-join],[data-split]');
    if (jb) { const G = groups().filter(g => bsel.has(g.id)); closeCtx(); if (jb.disabled || !G.length) return;
      if (jb.dataset.split) opts.onSplit(jb.dataset.split); else { bsel = new Set([G[0].id]); opts.onJoin(G.flatMap(g => g.ids)); } return; }
    const a = ev.target.closest('[data-alt]'); if (a) { const ks = ctxKeys; closeCtx(); if (ks && ks.length === 1 && opts.onSwap) opts.onSwap(ks[0], +a.dataset.alt); return; }
    if (ev.target.closest('[data-part]')) { const k = ctxKeys && ctxKeys[0]; closeCtx(); openStock(clips.find(x => x.k === k)); return; }
    const m = ev.target.closest('[data-more]'); if (m) { const f = ctxM.querySelector('.ctxMore'); m.hidden = true; f.hidden = false; fitCtx(); f.scrollIntoView({ block: 'nearest' }); f.querySelector('input').select(); } });
  const onDocDown3 = ev => { if (!ctxM.hidden && !ev.target.closest('.tlCtx')) closeCtx(); }; document.addEventListener('pointerdown', onDocDown3, true);
  const onCtxKey = ev => { if (ev.key !== 'Escape') return; if (!ctxM.hidden) { ev.stopPropagation(); closeCtx(); } else if (bsel.size) { bsel = new Set(); paintBsel(); } }; document.addEventListener('keydown', onCtxKey, true);

  /* re-read your timeline edits after an undo */
  function sync() { if (mkOpen && !marks().some(x => x.id === mkOpen)) closeMark(); clips.forEach(c => { const s = project.timeline[c.k]; c.st = s ? { in: +s.in, out: +s.out, off: +(s.off || 0) } : { in: c.o.in, out: c.o.out, off: 0 }; apply(c); }); pv.refresh(); draw(); showSel(); showKf(); }
  const ro = new ResizeObserver(() => { setZoom(+zoomIn.value); paintBars(); }); ro.observe(scroll);
  setZoom(0); paintBars(); pv.refresh();
  return { view: () => ({ z: +zoomIn.value, x: scroll.scrollLeft, y: bodyEl.scrollTop, ya: VB.a.el.scrollTop }), setView(w) { zoomIn.value = w.z; setZoom(w.z); scroll.scrollLeft = w.x; bodyEl.scrollTop = w.y; VB.a.el.scrollTop = w.ya || 0; paintBars(); },
    seek, togglePlay, changesText, vcutText, sync, redraw: () => draw(), now, isLocked, deleteSel, addMark,
    markSel: keys => { sels = new Set(clips.filter(c => keys.includes(c.k))); sel = sels.size ? [...sels].pop() : null; if (sel) msel = null; paintSel(); },
    selectKey: k => { const c = clips.find(x => x.k === k); if (c) { select(c); const el = inner.querySelector(`.clip[data-k="${CSS.escape(k)}"]`); if (el) { const x = el.offsetLeft; if (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth - 40) scroll.scrollLeft = x - 60; el.scrollIntoView({ block: 'nearest' }); } } },
    selectMedia: id => { msel = id; if (id) { sels = new Set(); sel = null; paintSel(); } drawMine(); showSel(); }, destroy() { alive = false; closeMark(); closeCtx(); document.removeEventListener('pointerdown', onDocDown2); document.removeEventListener('pointerdown', onDocDown3, true); document.removeEventListener('keydown', onCtxKey, true); document.removeEventListener('keydown', onKey); ro.disconnect(); gEl.remove(); document.removeEventListener('pointerdown', onDocDown); } };
}
