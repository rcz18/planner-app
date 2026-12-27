/* Planner engine: draws a project's plan (beats, text, animations, camera) live over the video.
   The project file carries its own CSS for its animations; it runs inside a shadow root so it
   never touches the app's own look. */
/* ---------- real 3D layers (Three.js, loaded only when a plan uses them) ----------
   An element with  three: { scene: '<name in scenes3d/>' | code: '<module source>', opts: {...} }  gets a WebGL canvas.
   The scene module's default export receives { THREE, renderer, canvas, opts, dur, RoomEnvironment, RoundedBoxGeometry }
   and returns { render(localTime, planTime), resize?(w, h) }. Rendering follows the plan time, so pause, scrub and export match. */
let LIB3 = null;
const lib3 = () => LIB3 ||= Promise.all([import('./vendor/three.module.min.js'), import('./vendor/RoomEnvironment.js'), import('./vendor/RoundedBoxGeometry.js')])
  .then(([THREE, a, b]) => ({ THREE, RoomEnvironment: a.RoomEnvironment, RoundedBoxGeometry: b.RoundedBoxGeometry }));
/* the frame's width / height: project or sequence "frame" {w,h} or "aspect" "w:h", else the .frame aspect-ratio in its CSS, else 16:9 */
export function frameAR(p) {
  if (!p) return 16 / 9;
  const f = p.frame || p._frame; if (f && +f.w > 0 && +f.h > 0) return f.w / f.h;
  const a = String(p.aspect || p._aspect || '').match(/^\s*([\d.]+)\s*[:/x]\s*([\d.]+)\s*$/); if (a && +a[2]) return a[1] / a[2];
  let r = 16 / 9; for (const m of String(p.css || '').matchAll(/\.frame\s*\{[^}]*?aspect-ratio\s*:\s*([\d.]+)\s*\/\s*([\d.]+)/g)) if (+m[2]) r = m[1] / m[2];
  return r;
}
/* v17.37: no picture stays on screen past a cut, not even one frame (Renz's most hated mistake). A layer is shown by whole frames: a time
   rounded to 4 decimals ("out" 4.3377 for a cut at 4.33767) kept the old shot's picture on the first frame of the next shot. A picture that
   runs 1-3 frames over a cut is an accident: it ends (or starts) on the cut. 4-12 frames = warn, the app asks before Export. Longer = meant.
   export_fast.py (trim_pictures) does the same for the clips that go to Premiere: keep the two alike. */
export const realFps = f => ({ 23.976: 24000 / 1001, 29.97: 30000 / 1001, 59.94: 60000 / 1001 })[+(+f || 30).toFixed(3)] || +f || 30;
export const isPicture = e => !!e.broll || /<img|<video|url\(/.test(e.html || '');
export function pictureEdges(seq) {
  const F = realFps(seq.fps), fr = x => Math.round(x * F), N = fr(seq.duration), cuts = [...new Set([...seq.beats.filter(b => b.cut).map(b => fr(b.t0)), N])].filter(c => c > 0).sort((a, b) => a - b);
  function span(e) { let a = fr(e.in), z = fr(e.out), cutBy = 0, warn = 0;
    if (isPicture(e)) for (const c of cuts) if (a < c && c < z) { const over = z - c, early = c - a;
      if (over <= 3) { z = c; cutBy = over; } else if (early <= 3) { a = c; cutBy = early; } else if (c < N && Math.min(over, early) <= 12) warn = Math.min(over, early); }
    return { a, z: Math.min(z, Math.max(N, a + 1)), cutBy, warn }; }
  return { F, N, cuts, span, frameAt: t => Math.floor(t * F + 0.05) };
}

/* a canvas / picture size for that frame: the long side is L */
export const frameWH = (ar, L = 960) => ar >= 1 ? [L, Math.round(L / ar)] : [Math.round(L * ar), L];
/* v17.17: ease curves. A key's [6] is how the camera gets to it: 'e' smooth, '' linear, 'b:x1,x2' = cubic-bezier(x1,0,x2,1) (Motion-style presets) */
export function bezEase(x1, x2, f) { if (f <= 0) return 0; if (f >= 1) return 1;
  const bx = u => 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u, by = u => 3 * (1 - u) * u * u + u * u * u;
  let lo = 0, hi = 1, u = f; for (let i = 0; i < 30; i++) { u = (lo + hi) / 2; if (bx(u) < f) lo = u; else hi = u; } return by(u); }
const easeF = (e, f) => { if (e === 'e') return f * f * (3 - 2 * f); if (typeof e === 'string' && e.startsWith('b:')) { const [a, b] = e.slice(2).split(',').map(Number); return bezEase(+a || 0, Number.isFinite(b) ? b : 1, f); } return f; };
/* bounds = the cut times: every clip has its own keys; the camera never glides across a cut (it takes the next clip's first key right at the cut) */
export function camAt(cam, t, bounds) {
  if (!cam.length) return [t, 1, 0, 0, 0];
  if (bounds && bounds.length) { let s0 = 0, s1 = Infinity; for (const b of bounds) { if (b <= t + 1e-6) s0 = b; else { s1 = b; break; } }
    const seg = cam.filter(c => c[0] >= s0 - 1e-6 && c[0] < s1 - 1e-6);
    if (seg.length) return t < seg[0][0] ? seg[0] : camAt(seg, t);
    const before = cam.filter(c => c[0] < s0 - 1e-6); return before.length ? before[before.length - 1] : cam[0]; }
  let k = cam[0];
  for (let i = 0; i < cam.length; i++) { if (cam[i][0] <= t) k = cam[i]; }
  const i = cam.indexOf(k), n = cam[i + 1];
  if (!n || n[5] || n[0] <= k[0]) return k;
  let f = easeF(n[6], Math.min(1, Math.max(0, (t - k[0]) / (n[0] - k[0]))));
  const o = k.map((v, j) => j > 0 && j < 5 ? v + (n[j] - v) * f : v); o[7] = (k[7] || 0) + ((n[7] || 0) - (k[7] || 0)) * f; return o;
}
/* v17.26: joined beats. seq.joins = [["b3","b4"], …]: beats next to each other that the user made one. The plan keeps its own beats
   (their cuts, camera, scenes and element keys stay as they are); the app shows each group as one beat, named after its first one */
export function joinGroups(beats, joins) { const out = [], J = Array.isArray(joins) ? joins : [];
  for (let i = 0; i < beats.length;) { const j = J.find(x => Array.isArray(x) && x[0] === beats[i].id); let n = 1;
    if (j) while (n < j.length && beats[i + n] && beats[i + n].id === j[n]) n++;
    const bs = beats.slice(i, i + n), a = bs[0], z = bs[n - 1], uniq = k => [...new Set(bs.map(b => b[k]).filter(Boolean))];
    out.push(n === 1 ? { id: a.id, ids: [a.id], label: a.id, t0: a.t0, t1: a.t1, title: a.title, what: a.what, kind: a.kind }
      : { id: a.id, ids: bs.map(b => b.id), label: a.id + '–' + z.id, t0: a.t0, t1: z.t1, title: uniq('title').join(' + '), what: uniq('what').join(' · '), kind: a.kind });
    i += n; }
  return out; }
/* a layer can be switched off (Shift+E in the timeline): e.off in the plan, e._off = what the timeline shows now */
export const offOf = e => e._off !== undefined ? !!e._off : !!e.off;
const grayAt = (all, t) => all.some(b => (b.gray || []).some(g => t >= g[0] && t < g[1]));

function loadMatte(m, onReady) {
  if (!m || !m.matte || m._loading) return; m._loading = true;
  const im = new Image();
  im.onload = () => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height), p = d.data; for (let k = 0; k < p.length; k += 4) { p[k + 3] = p[k]; p[k] = p[k + 1] = p[k + 2] = 0; }
    x.putImageData(d, 0, 0); m.alpha = c; onReady && onReady(); };
  im.src = m.matte;
}

/* host: an element in the app. project: the parsed .planner file. src: object URL of the video. */
/* v17.17: a B-roll layer = a real stock clip (e.broll). Right-click it on the timeline to swap in one of its alternatives (e.broll._pick = index in alts). */
/* v17.25: give a <video> its clip. If the clip does not play, ask again for another way to it (try 1, then 2); onFail runs when none works */
export function loadClip(vb, resolve, file, b, dead, onFail) {
  let n = 0; const next = () => Promise.resolve(resolve(file, b, n)).then(u => { if (dead()) return; if (u) vb.src = u; else if (n < 2) { n++; next(); } else onFail && onFail(); }).catch(() => { if (!dead() && onFail) onFail(); });
  vb.addEventListener('error', () => { if (dead() || !vb.getAttribute('src')) return; if (n < 2) { n++; next(); } else onFail && onFail(); });
  next();
}
/* v17.28: e.broll._at = the start you picked in the stock clip window (seconds into the source), it wins over the plan's at */
export function brollNow(e) { const b = e && e.broll; if (!b) return null; const i = b._pick, x = Number.isInteger(i) && i >= 0 && b.alts && b.alts[i] ? { ...b, ...b.alts[i] } : b; return Number.isFinite(b._at) ? { ...x, at: b._at } : x; }
/* v17.18: Chrome ignores @font-face inside a shadow root, so the project's font
   rules (@import font CSS and @font-face) are also added to the page itself. */
const _fontKeys = new Set();
function hoistFonts(css) {
  css = String(css || '');
  for (const m of css.matchAll(/@import\s+url\(\s*['"]?([^'")]+)['"]?\s*\)[^;]*;/g)) {
    const href = m[1]; if (_fontKeys.has(href)) continue; _fontKeys.add(href);
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
  }
  const ff = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)].map(m => m[0]).filter(r => !_fontKeys.has(r));
  if (ff.length) { ff.forEach(r => _fontKeys.add(r)); const s = document.createElement('style'); s.textContent = ff.join('\n'); document.head.appendChild(s); }
}
export function createPreview(host, project, src, opts) {
  opts = opts || {};
  host.innerHTML = '';
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
  root.innerHTML = '';
  const st = document.createElement('style');
  st.textContent = (project.css || '').replace(/:root\b/g, ':host') +
    `\n:host{display:block}\n.frame{border-radius:0!important}\n.playBtn,.tcLive{display:none!important}\n.ov.pa-sel{outline:2px dashed rgba(255,224,138,.9);outline-offset:4px}` +
    `\n.uTxt{font:900 italic 6.4cqw/1.05 'Roboto Condensed',Roboto,sans-serif;color:#fff;text-align:center;white-space:pre-line;text-shadow:0 .25cqw .9cqw rgba(0,0,0,.65),0 0 .15cqw rgba(0,0,0,.5)}`;
  root.appendChild(st);
  hoistFonts(project.css);
  /* v17.11: the app's monitor sizes itself to the frame shape; an older per-project :host size rule in the plan's CSS must not crop it */
  if (host.id === 'monitor') { const fit = document.createElement('style'); fit.textContent = ':host{width:min(100cqw,calc(100cqh * var(--ar,1.7778)))!important;max-height:100cqh!important;aspect-ratio:var(--ar,16/9)!important}'; root.appendChild(fit); }
  /* animations that only start when a [data-show] turns on (their CSS rule has .show); every other animation keeps the element's own start */
  const SHOW_ANIMS = (() => { const css = project.css || '', set = new Set();
    const names = new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(m => m[1]));
    for (const m of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) if (/\.show\b/.test(m[1])) for (const w of m[2].match(/[\w-]+/g) || []) if (names.has(w)) set.add(w);
    return set; })();
  const el = document.createElement('div'); el.className = 'frame'; el.id = 'frame-all'; root.appendChild(el);

  const FPSRC = project.fps || 30, DUR = project.duration;
  const edges = pictureEdges({ fps: FPSRC, duration: DUR, beats: project.beats }), spans = new Map();
  const shown = (e, t) => { const k = e.in + '|' + e.out; let s = spans.get(e); if (!s || s.k !== k) spans.set(e, s = { k, ...edges.span(e) }); const f = edges.frameAt(t); return !offOf(e) && f >= s.a && f < s.z; };
  const all = project.beats; all.forEach(b => b.els.forEach((e, i) => { e._k = e._uid ? 'u:' + e._uid : b.id + ':' + i; }));
  /* layer order (back → front) the user set on the timeline; new layers go on top */
  const ORDER = ((project.review && project.review.layers && project.review.layers.order) || []);
  const rank = e => { const i = ORDER.indexOf(e._k); return i < 0 ? 1e6 : i; };
  const live = all.flatMap(b => b.els.filter(e => !e._del));
  const byRank = list => list.map((e, j) => [e, j]).sort((a, b) => (rank(a[0]) - rank(b[0])) || (a[1] - b[1])).map(x => x[0]);
  const bgEls = byRank(live.filter(e => e.bg)), fgEls = byRank(live.filter(e => !e.bg));
  /* v17.33: opts.video = a video that FULL (full.js) owns and plays. This preview only draws on it (render): it never loads, plays or seeks it */
  const own = !opts.video, v = opts.video || document.createElement('video');
  if (own) { v.src = src || ''; v.preload = 'auto'; v.playsInline = true; el.appendChild(v); }
  const scrim = document.createElement('div'); scrim.className = 'scrim'; el.appendChild(scrim);
  const ovs = [], byK = {}, threes = [], brolls = [];
  const scs = all.filter(b => b.scene); let sbg = null, pc = null, pctx = null;
  const base = {};
  const mk = e => { const d = document.createElement('div'); d.className = 'ov ' + (e.cls || ''); d.style.cssText = e.pos || ''; d.innerHTML = e.html || ''; d.dataset.k = e._k; el.appendChild(d); ovs.push([e, d]); byK[e._k] = d;
    if (e.broll) { const b = brollNow(e), vb = document.createElement('video'); vb.className = 'brollV'; vb.muted = true; vb.playsInline = true; vb.preload = 'auto';
      vb.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:' + (b.fit || 'cover') + ';display:block;pointer-events:none' + (b.css ? ';' + b.css : '');
      d.prepend(vb); const r = { e, d, vb, b }; brolls.push(r);
      if (b.file && opts.resolve) { vb.addEventListener('loadeddata', () => { if (!dead && (own || lt !== undefined)) syncBroll(lt === undefined ? 0 : lt); }); loadClip(vb, opts.resolve, b.file, b, () => dead); } }
    if (e.three) { const cv = document.createElement('canvas'); cv.className = 'c3d'; cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none'; d.appendChild(cv); const r = { e, d, cv, inst: null }; threes.push(r); r.ready = start3(r); }
    const tr = /translate:\s*(-?[\d.]+)cqw\s+(-?[\d.]+)cqw/.exec(e.pos || ''), sc = /(?:^|;)\s*scale:\s*([\d.]+)/.exec(e.pos || '');
    base[e._k] = { x: tr ? +tr[1] : 0, y: tr ? +tr[2] : 0, s: sc ? +sc[1] : 1 }; };
  if (scs.length) { sbg = document.createElement('div'); sbg.className = 'scenebg'; el.appendChild(sbg); }
  bgEls.forEach(mk);
  if (scs.length) { pc = document.createElement('canvas'); pc.className = 'person'; pc.width = 640; pc.height = 360; el.appendChild(pc); pctx = pc.getContext('2d'); scs.forEach(b => loadMatte(b.scene, () => { if (own) render(time()); else if (lt !== undefined) render(lt); })); }
  fgEls.forEach(mk);
  const baseCams = all.flatMap(b => b.cam || []);
  /* your Zoom/Pan keys replace Claude's camera inside the beats where you set them (blur / darkening kept) */
  function camsNow() {
    const keys = (project.review && project.review.cams) || []; if (!keys.length) return baseCams;
    const inUser = t => all.some((b, i) => t >= b.t0 && (t < b.t1 || (i === all.length - 1 && t < b.t1 + 1e-3)) && keys.some(k => k.t >= b.t0 && k.t < b.t1));   // the last beat owns a key right on its end too
    const out = baseCams.filter(c => !inUser(c[0]));
    keys.forEach(k => { const b = camAt(baseCams, k.t); out.push([k.t, k.s, k.x, b[3] || 0, b[4] || 0, k.ease === 'cut', k.ease === 'lin' ? '' : (typeof k.ease === 'string' && k.ease.startsWith('b:')) ? k.ease : 'e', k.y || 0, ...(k.z ? [1] : [])]); });   // [8] = a new zoom layer starts here (zoom.js)
    return out.sort((a, b) => a[0] - b[0]);
  }
  function applyMoves() { const mv = (project.review && project.review.moves) || {};
    Object.keys(byK).forEach(k => { const d = byK[k], b = base[k], m = mv[k];
      if (!m || d.classList.contains('guide')) { d.style.translate = b.x || b.y ? `${b.x}cqw ${b.y}cqw` : ''; d.style.scale = b.s !== 1 ? String(b.s) : ''; return; }
      d.style.translate = `${(b.x + m.x).toFixed(2)}cqw ${(b.y + m.y).toFixed(2)}cqw`; d.style.scale = String(+(b.s * m.s).toFixed(3)); }); }
  let lt;
  /* the cut times inside this tab: Claude's cut beats, the Premiere cuts in media.cuts and your own S cuts */
  function camBounds() { const vs = (project.review && project.review.vcut && project.review.vcut.splits) || [], mc = (project.media && Array.isArray(project.media.cuts)) ? project.media.cuts.slice(1).map(c => c[0]) : [];
    const out = []; [...all.filter(b => b.cut).map(b => b.t0), ...mc, ...vs].forEach(x => { if (x > 1e-6 && !out.some(o => Math.abs(o - x) < 0.01)) out.push(x); });   // the exact beat time wins: rounded to 3 decimals, a key on the cut fell in the clip before
    return out.sort((a, b) => a - b); }
  function render(t) {
    if (lt !== undefined && t < lt - 0.05) { ovs.forEach(([, d]) => d.classList.remove('on')); void el.offsetWidth; } lt = t;
    const c = camAt(camsNow(), t, camBounds());
    v.style.transformOrigin = '50% 12%'; v.style.transform = `translate(${c[2]}%, ${c[7] || 0}%) scale(${c[1]})`;
    const gr = grayAt(all, t); v.style.filter = ((c[3] ? `blur(${c[3]}cqw)` : '') + (gr ? ' grayscale(1)' : '')) || 'none';
    { const fk = camBounds().filter(x => t >= x - 1e-6).length; const cutNow = el._fk !== undefined && el._fk !== fk; v.style.transition = cutNow ? 'none' : 'transform .35s cubic-bezier(.3,.9,.3,1)'; if (cutNow) void v.offsetWidth; el._fk = fk; }
    scrim.style.opacity = c[4] || 0; all.flatMap(x => x.fx || []).forEach(f => el.classList.toggle('fx-' + f[2], t >= f[0] && t < f[1]));
    if (sbg) { const sc = scs.find(b => t >= b.scene.t0 && t < b.scene.t1); sbg.classList.toggle('on', !!sc); sbg.classList.toggle('noperson', !!sc && sc.scene.person === false); pc.classList.toggle('on', !!sc && sc.scene.person !== false);
      if (sc && sc.scene.person !== false) { try { pctx.globalCompositeOperation = 'source-over'; pctx.clearRect(0, 0, 640, 360); pctx.drawImage(v, 0, 0, 640, 360); const m = sc.scene; if (m.alpha) { const i = Math.max(0, Math.min(m.n - 1, Math.round(t * FPSRC) - m.f0)); pctx.globalCompositeOperation = 'destination-in'; pctx.drawImage(m.alpha, (i % m.cols) * m.w, Math.floor(i / m.cols) * m.h, m.w, m.h, 0, 0, 640, 360); pctx.globalCompositeOperation = 'source-over'; } } catch (err) {} } }
    ovs.forEach(([e, d]) => { d.classList.toggle('on', shown(e, t)); if (e.fly !== undefined) d.classList.toggle('flying', t >= e.fly);
      d.querySelectorAll('[data-glow]').forEach(g => g.classList.toggle('glow', t >= +g.dataset.glow)); d.querySelectorAll('[data-show]').forEach(g => g.classList.toggle('show', t >= +g.dataset.show)); });
    syncAnims(t);
    syncBroll(t);
    threes.forEach(r => { const on = shown(r.e, t); r.cv.style.visibility = on ? '' : 'hidden';   // a 3D layer never stays on screen outside its time, even if the plan's CSS forgets to hide it
      if (r.inst && on) { try { r.inst.render(t - r.e.in, t); } catch (err) {} } });
  }
  /* B-roll clips follow the plan time: play with the main video, freeze on the playhead when paused */
  function syncBroll(t) { brolls.forEach(r => { const vb = r.vb, e = r.e, on = shown(e, t);
    if (!on) { if (!vb.paused) vb.pause(); return; } if (vb.readyState < 1) return;
    const rate = +r.b.speed || 1, D = vb.duration || 1e9; let want = (+r.b.at || 0) + Math.max(0, t - e.in) * rate; if (want > D - 0.04) want = r.b.loop ? want % D : D - 0.04;
    vb.playbackRate = rate;
    if (!v.paused) { if (vb.paused) { vb.currentTime = want; vb.play().catch(() => {}); } else if (Math.abs(vb.currentTime - want) > 0.25) vb.currentTime = want; }
    else { if (!vb.paused) vb.pause(); if (Math.abs(vb.currentTime - want) > 0.03) vb.currentTime = want; } }); }
  async function start3(r) {
    try { const L = await lib3(), T = r.e.three;
      const mod = T.code ? await import(URL.createObjectURL(new Blob([T.code], { type: 'text/javascript' }))) : await import(new URL('./scenes3d/' + T.scene + '.js', import.meta.url).href);
      if (dead) return;
      const renderer = new L.THREE.WebGLRenderer({ canvas: r.cv, alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
      renderer.setClearColor(0x000000, 0); renderer.outputColorSpace = L.THREE.SRGBColorSpace; renderer.toneMapping = L.THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1;
      r.renderer = renderer; r.inst = await mod.default({ ...L, renderer, canvas: r.cv, opts: T.opts || {}, dur: r.e.out - r.e.in });
      size3(r); const t = lt === undefined ? 0 : lt; if (t >= r.e.in && t < r.e.out) r.inst.render(t - r.e.in, t);
    } catch (err) { console.warn('3D layer failed', r.e._k, err); } }
  function size3(r) { if (!r.renderer) return; const w = el.clientWidth || 960, h = el.clientHeight || 540; const pr = Math.min(2, Math.max(1, 1920 / w, window.devicePixelRatio || 1));
    r.renderer.setPixelRatio(pr); r.renderer.setSize(w, h, false); if (r.inst && r.inst.resize) r.inst.resize(w, h); }
  let dead = false;
  const ro3 = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { threes.forEach(size3); if (lt !== undefined) threes.forEach(r => { if (r.inst && lt >= r.e.in && lt < r.e.out) r.inst.render(lt - r.e.in, lt); }); }) : null;
  if (ro3) ro3.observe(el);
  function dispose() { dead = true; brolls.forEach(r => { try { r.vb.pause(); r.vb.removeAttribute('src'); r.vb.load(); } catch (err) {} }); if (ro3) ro3.disconnect(); threes.forEach(r => { try { r.inst && r.inst.dispose && r.inst.dispose(); r.renderer && (r.renderer.dispose(), r.renderer.forceContextLoss()); } catch (err) {} }); }
  /* paused = every animation freezes at the playhead (and scrubbing shows the right pose); play = they carry on from there */
  let wasPaused = null;
  function syncAnims(t) {
    const paused = v.paused;
    if (!paused && wasPaused === false) return; wasPaused = paused;
    ovs.forEach(([e, d]) => { if (!d.classList.contains('on')) return; let an; try { an = d.getAnimations({ subtree: true }); } catch (err) { return; }
      an.forEach(a => { try {
        if (paused) {
          const tg = a.effect && a.effect.target, ds = tg && tg.closest ? tg.closest('[data-show]') : null;
          const t0 = ds && d.contains(ds) && ds.classList.contains('show') && SHOW_ANIMS.has(a.animationName) ? +ds.dataset.show : e.in;
          a.currentTime = Math.max(0, (t - t0) * 1000); a.pause();
        } else if (a.playState === 'paused') { const end = a.effect ? a.effect.getComputedTiming().endTime : Infinity; if (a.currentTime >= end) a.finish(); else a.play(); }
      } catch (err) {} }); });
  }
  /* plan time ↔ source time: the preview plays the original footage following the exact cuts from Premiere */
  const cuts = (project.media && Array.isArray(project.media.cuts) && project.media.cuts.length) ? project.media.cuts : [[0, DUR, 0, DUR]];
  let seg = 0;
  const segAt = t => { for (let i = 0; i < cuts.length; i++) if (t < cuts[i][1] - 1e-4) return i; return cuts.length - 1; };
  const toSrc = t => { const i = segAt(t), c = cuts[i]; seg = i; return c[2] + Math.max(0, t - c[0]); };
  const toPlan = src => { const c = cuts[seg]; if (src >= c[2] - 0.05 && src <= c[3] + 0.05) return c[0] + (src - c[2]);
    for (let i = 0; i < cuts.length; i++) { const k = cuts[i]; if (src >= k[2] - 1e-3 && src <= k[3] + 1e-3) { seg = i; return k[0] + (src - k[2]); } } return 0; };
  const time = () => Math.min(DUR, Math.max(0, toPlan(v.currentTime)));
  let raf = null, stopAt = DUR, jumping = false;
  /* your cuts (S in the timeline): pieces you removed (review.vcut.off) are skipped while playing, like a ripple delete */
  const offR = () => ((project.review && project.review.vcut && project.review.vcut.off) || []);
  const inOff = t => offR().find(r => t >= r[0] - 1e-3 && t < r[1] - 1e-3);
  function loop() {
    { const t0 = time(), sk = !jumping && inOff(t0);
      if (sk) { if (sk[1] >= Math.min(stopAt, DUR) - 1e-3) { v.pause(); render(sk[0]); return; }
        jumping = true; v.currentTime = toSrc(sk[1]); raf = requestAnimationFrame(loop); return; } }
    const c = cuts[seg];
    if (!jumping && v.currentTime >= c[3] - 0.5 / FPSRC) {
      if (seg + 1 < cuts.length && cuts[seg + 1][0] < stopAt - 1e-3) { seg++; jumping = true; v.currentTime = cuts[seg][2]; }
      else { v.pause(); render(Math.min(stopAt, c[1])); return; }
    }
    const t = time(); render(t); if (t >= stopAt - 1e-3) v.pause();
    if (!v.paused) raf = requestAnimationFrame(loop);
  }
  function seek(t) { t = Math.max(0, Math.min(DUR, t)); v.currentTime = toSrc(t); render(t); }
  function playFrom(s, until) { stopAt = until || DUR; s = s >= DUR - 0.05 ? 0 : s; for (let i = 0; i < 20; i++) { const sk = inOff(s); if (!sk) break; s = sk[1]; } seek(Math.min(s, DUR)); v.play().catch(() => {}); }
  if (own) {
  v.addEventListener('play', () => { cancelAnimationFrame(raf); loop(); });
  v.addEventListener('pause', () => render(time()));
  v.addEventListener('play', () => syncBroll(time()));
  v.addEventListener('seeked', () => { jumping = false; if (v.paused) render(time()); });
  v.addEventListener('loadedmetadata', () => { v.currentTime = toSrc(Math.min(2, DUR / 2)); });
  }
  applyMoves(); if (own) render(0);
  /* FULL moved on to another part: this one stops its stock clips and waits */
  function rest() { lt = undefined; brolls.forEach(r => { try { r.vb.pause(); } catch (err) {} }); }
  function refresh() { ovs.forEach(([, d]) => d.classList.remove('on')); void el.offsetWidth; lt = undefined; render(time()); }
  return { video: v, render, rest, refresh, playFrom, seek, time, toSrc, cuts, byK, frame: el, applyMoves, camsNow, camBounds, base, dispose, ready3d: () => Promise.all(threes.map(r => r.ready)), has3d: () => threes.length > 0, brolls: () => brolls.map(r => ({ k: r.e._k, file: r.b.file })), zOrder: { bg: bgEls.map(e => e._k), fg: fgEls.map(e => e._k) } };
}
