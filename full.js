/* FULL (v17.33): the P tabs played back to back, to watch the whole video.
   Every part is drawn by its own engine from its own plan, CSS, edits and video, so FULL can never be older than the tabs:
   nothing is copied into it, nothing is rendered, Claude is never asked. Only the part on screen (and the next one, made
   ready ahead of time) is in the page, so it plays as light as one P tab. Parts that use the same video file share one
   <video>: it plays straight through their joins, with no seek and no gap in the sound. */
import { createPreview } from './engine.js?v=17.37';

const idle = window.requestIdleCallback ? f => requestIdleCallback(f, { timeout: 1500 }) : f => setTimeout(f, 200);
const tc = (t, fps) => { const F = Math.round(fps), f = Math.round(Math.max(0, t) * fps), s = Math.floor(f / F); return [Math.floor(s / 60), s % 60, f % F].map(n => String(n).padStart(2, '0')).join(':'); };
/* your timing changes of a part (its timeline edits), the way its own timeline applies them */
function retime(seq, pv) { const T = seq.timeline || {};
  seq.beats.forEach(b => b.els.forEach(e => { const s = T[e._k]; if (!s) return; const off = +s.off || 0; e.in = +s.in; e.out = +s.out; if (!off) return;
    if (e.fly !== undefined) { if (e._fly === undefined) e._fly = e.fly; e.fly = e._fly + off; }
    const d = pv.byK[e._k]; if (d) d.querySelectorAll('[data-show],[data-glow]').forEach(n => ['show', 'glow'].forEach(a => { if (n.dataset[a] !== undefined) n.dataset[a] = String(+n.dataset[a] + off); })); })); }

/* host: the monitor. bar: the timeline box. parts: the sequences in order, each with its own copy of beats (layers applied).
   opts: { fps, resolve (stock clips), srcOf(part) → Promise<video URL>, onTime(t) } */
export function createFull(host, bar, parts, opts = {}) {
  const FPS = opts.fps || 30, offs = []; let DUR = 0; parts.forEach(p => { offs.push(DUR); DUR += +p.duration || 0; });
  let dead = false, playing = false, jumping = false, at = 0, ix = 0, cur = -1, raf = 0, stopAt = DUR;
  const vids = new Map(), segs = [], slots = [];
  const V = () => segs[ix].v;
  const vidOf = p => { const key = (p.media && p.media.video) || p.id; let v = vids.get(key); if (v) return v;
    v = document.createElement('video'); v.preload = 'auto'; v.playsInline = true; vids.set(key, v);
    v.addEventListener('seeked', () => { if (v !== V()) return; jumping = false; if (!playing) draw(at); });
    v.addEventListener('loadedmetadata', () => { v.currentTime = v === V() ? src(at) : (segs.find((x, j) => j > ix && x.v === v) || segs.find(x => x.v === v)).s0; });
    const halt = () => { if (playing && v === V()) pause(); }; v.addEventListener('pause', halt); v.addEventListener('ended', halt);
    Promise.resolve(opts.srcOf ? opts.srcOf(p) : '').then(u => { if (!dead && u) v.src = u; }).catch(() => {});
    return v; };
  /* every cut of every part on one line: plan time g0–g1 plays source time s0–s1 of video v */
  parts.forEach((p, i) => { const cuts = (p.media && Array.isArray(p.media.cuts) && p.media.cuts.length) ? p.media.cuts : [[0, p.duration, 0, p.duration]];
    cuts.forEach(c => segs.push({ p: i, v: vidOf(p), g0: offs[i] + c[0], g1: offs[i] + c[1], s0: c[2], s1: c[3] })); });
  const segAt = g => { for (let i = 0; i < segs.length; i++) if (g < segs[i].g1 - 0.25 / FPS) return i; return segs.length - 1; };
  const src = g => { const s = segs[ix]; return s.s0 + Math.max(0, g - s.g0); };
  const now = () => { const s = segs[ix]; return Math.min(s.g1, Math.max(s.g0, s.g0 + (s.v.currentTime - s.s0))); };

  host.innerHTML = '';
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>:host{display:block;position:relative;background:#000;width:min(100cqw,calc(100cqh * var(--ar,1.7778)))!important;max-height:100cqh!important;aspect-ratio:var(--ar,16/9)!important}.part{position:absolute!important;inset:0!important;width:100%!important;height:100%!important}</style>';
  function build(i) { if (slots[i] || !parts[i]) return slots[i];
    const h = document.createElement('div'); h.className = 'part'; h.style.display = 'none'; root.appendChild(h);
    const v = vidOf(parts[i]), pv = createPreview(h, parts[i], '', { resolve: opts.resolve, video: v }); retime(parts[i], pv);
    if (v !== V() && v.readyState) { try { v.currentTime = segs.find(x => x.p === i).s0; } catch (e) {} }   // another video file: have its first frame ready
    return slots[i] = { h, pv }; }
  /* put part i on screen at its own time t. Only this part and its two neighbours stay in the page */
  function show(i, t) {
    if (cur === i) return slots[i].pv.render(t);
    const old = slots[cur], s = build(i), v = vidOf(parts[i]), f = s.pv.frame;
    if (old) { old.h.style.display = 'none'; old.pv.rest(); }
    if (v.parentNode !== f) { try { f.moveBefore(v, f.firstChild); } catch (e) { f.prepend(v); } }   // moveBefore keeps a playing video playing
    s.h.style.display = ''; cur = i;
    slots.forEach((x, j) => { if (x && Math.abs(j - i) > 1) { x.pv.dispose(); x.h.remove(); slots[j] = null; } });
    s.pv.render(t); v.style.transition = 'none'; void v.offsetWidth;   // the camera starts where this part has it: it never glides in from the part before
    idle(() => { if (!dead && cur === i) build(i + 1); });   // the next part is made while this one plays, so the join costs nothing
    segEls.forEach((e, j) => e.classList.toggle('on', j === i));
  }
  function draw(g) { at = g; const s = segs[ix]; show(s.p, g - offs[s.p]); tcEl.textContent = tc(g, FPS); ph.style.left = (DUR ? g / DUR * 100 : 0) + '%'; opts.onTime && opts.onTime(g); }
  function tick() { if (!playing) return;
    let s = segs[ix];
    if (s.v.readyState < 1) { raf = requestAnimationFrame(tick); return; }
    if (jumping && !s.v.seeking) jumping = false;
    if (!jumping && s.v.currentTime >= s.s1 - 0.5 / FPS) { const n = segs[ix + 1];
      if (!n || n.g0 >= stopAt - 1e-3) return pause(Math.min(stopAt, s.g1));
      ix++; at = n.g0;
      if (n.v !== s.v) { s.v.pause(); if (Math.abs(n.v.currentTime - n.s0) > 0.02) { jumping = n.v.readyState > 0; n.v.currentTime = n.s0; } n.v.play().catch(() => {}); }
      else if (Math.abs(n.s0 - s.s1) > 1.5 / FPS) { jumping = true; n.v.currentTime = n.s0; }
      /* else: the same file and the next frame of it, so the video just keeps playing */
      s = n; }
    const g = jumping ? at : now(); draw(g);
    if (g >= stopAt - 1e-3) return pause(stopAt);
    raf = requestAnimationFrame(tick); }
  function pause(g) { const was = playing; playing = false; cancelAnimationFrame(raf); vids.forEach(v => v.pause());
    if (was || g !== undefined) draw(g !== undefined ? g : jumping ? at : now()); playBtn.textContent = '▶'; }
  function seek(g) { g = Math.max(0, Math.min(DUR, g)); ix = segAt(g); const v = V(); vids.forEach(x => { if (x !== v) x.pause(); });
    if (v.readyState && Math.abs(v.currentTime - src(g)) > 1e-3) { jumping = playing; v.currentTime = src(g); } draw(g); }
  function playFrom(g, until) { stopAt = until || DUR; if (g >= DUR - 0.05) g = 0; playing = true; seek(g); playBtn.textContent = '❚❚';
    V().play().catch(() => {}); cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); }
  const toggle = () => playing ? pause() : playFrom(at);
  const step = d => { pause(); seek(at + d / FPS); };

  /* the bar: play, time, and one block per part to jump or scrub. No layers here: edit a part in its own tab */
  bar.innerHTML = `<div class="tlBar"><button type="button" class="tlBtn tlPlay" title="Play / pause (Space)">▶</button>
    <button type="button" class="tlBtn tlStep" data-d="-1" title="1 frame back (←)">◀︎|</button><button type="button" class="tlBtn tlStep" data-d="1" title="1 frame forward (→)">|▶︎</button>
    <span class="tlTC">00:00:00</span><span class="tlDur">/ ${tc(DUR, FPS)}</span><span class="tlSel">FULL: all ${parts.length} parts back to back, always the newest version of each tab. View only.</span></div>
  <div class="fullTrack"><i class="fullPH"></i></div>`;
  const playBtn = bar.querySelector('.tlPlay'), tcEl = bar.querySelector('.tlTC'), track = bar.querySelector('.fullTrack'), ph = bar.querySelector('.fullPH');
  const segEls = parts.map((p, i) => { const e = document.createElement('div'); e.className = 'fullSeg'; e.style.flex = `${Math.max(0.01, +p.duration || 0)} 0 0`; e.textContent = p.name || String(p.id).toUpperCase();
    e.title = `${e.textContent} · ${tc(offs[i], FPS)} · ${(+p.duration || 0).toFixed(1)} s`; track.insertBefore(e, ph); return e; });
  playBtn.onclick = toggle; bar.querySelectorAll('.tlStep').forEach(b => b.onclick = () => step(+b.dataset.d));
  const gAt = ev => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * DUR; };
  track.onpointerdown = ev => { const was = playing; pause(); track.setPointerCapture(ev.pointerId); seek(gAt(ev));
    track.onpointermove = e => seek(gAt(e));
    track.onpointerup = track.onpointercancel = () => { track.onpointermove = track.onpointerup = track.onpointercancel = null; if (was) playFrom(at); }; };
  const onKey = ev => { const tg = ev.target; if (ev.ctrlKey || ev.metaKey || ev.altKey || (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) || document.querySelector('.ideasWin,dialog[open]')) return;
    if (ev.code === 'Space') { ev.preventDefault(); toggle(); } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); step(ev.key === 'ArrowRight' ? 1 : -1); } };
  document.addEventListener('keydown', onKey);
  bar.addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) b.blur(); });   // or Space would also press the button you clicked last

  function dispose() { if (dead) return; dead = true; playing = false; cancelAnimationFrame(raf); document.removeEventListener('keydown', onKey);
    slots.forEach(x => { if (x) { try { x.pv.dispose(); } catch (e) {} } });
    vids.forEach(v => { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {} }); }
  draw(0);
  /* what the app asks of a preview and of a timeline: FULL is both */
  return { video: { get paused() { return !playing; }, pause: () => pause(), readyState: 4, addEventListener() {}, removeEventListener() {} },
    time: () => at, seek: g => { pause(); seek(g); }, playFrom, togglePlay: toggle, dispose, destroy: dispose, duration: DUR,
    changesText: () => '', vcutText: () => '', redraw() {}, sync() {} };
}
