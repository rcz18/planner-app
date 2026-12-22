/* Zoom layers (v17.34): the camera keys of a tab shown and edited like Premiere's adjustment layers.
   A layer is a stretch of one clip where the camera is not at 100% / centered: an in point, an out point and its own keyframes.
   Outside every layer the picture is at 100%. Nothing new is saved: layers are read from the camera keys (parseZooms) and written
   back as camera keys (writeZooms), so Revise, Export and older projects keep working. */
import { camAt, bezEase } from './engine.js?v=17.35';

export const FPS = 30, F = 1 / FPS, EPS = 0.5 / FPS;
/* 4 decimals, like the beat and cut times in the plan: with 3, a key on the cut at 9.3844 s became 9.384 s and landed in the clip before */
export const r4 = x => Math.round(x * 10000) / 10000;
const near = (a, b) => Math.abs(a - b) < EPS;
export const neutral = k => Math.abs(k.s - 1) < 0.0015 && Math.abs(k.x) < 0.05 && Math.abs(k.y) < 0.05;
const same = (a, b) => Math.abs(a.s - b.s) < 0.0015 && Math.abs(a.x - b.x) < 0.05 && Math.abs(a.y - b.y) < 0.05;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/* engine camera key [t, zoom, x, blur, scrim, cut, ease, y, new layer] ↔ { t, s, x, y, ease } */
export const easeOf = c => c[5] ? 'cut' : c[6] === 'e' ? 'smooth' : (typeof c[6] === 'string' && c[6].startsWith('b:')) ? c[6] : 'lin';
export const fromCam = c => ({ t: +c[0], s: +(+c[1]).toFixed(3), x: +(+c[2]).toFixed(2), y: +(+(c[7] || 0)).toFixed(2), ease: easeOf(c), ...(c[8] ? { z: 1 } : {}), ...(c[3] || c[4] ? { fx: 1 } : {}) });
const toCam = k => [k.t, k.s, k.x, 0, 0, k.ease === 'cut', k.ease === 'smooth' ? 'e' : k.ease === 'lin' || k.ease === 'cut' ? '' : k.ease, k.y];
/* a layer's zoom / position at time t */
export function valAt(L, t) { const c = camAt(L.keys.map(toCam), t); return { s: +c[1], x: +c[2], y: +(c[7] || 0) }; }

/* the keys of one clip (s0–s1) → its layers. held = the camera before the clip, used when the clip has no key of its own */
export function parseZooms(keys, s0, s1, held) {
  if (!keys.length) return !held || neutral(held) ? [] : [{ t0: s0, t1: s1, keys: [{ ...held, t: s0, ease: 'cut' }] }];
  const out = []; let L = null; const K = keys.map(k => ({ ...k, t: Math.min(k.t, r4(s1 - F)) })).sort((a, b) => a.t - b.t);
  const open = (t0, k) => { L = { t0, t1: t0, keys: [{ ...k }] }; out.push(L); };
  K.forEach((k, i) => {
    if (!i) { if (!neutral(k)) open(s0, k); return; }
    if (L) { L.t1 = k.t;
      if (k.z) { L = null; if (!neutral(k)) open(k.t, k); }
      else if (k.ease === 'cut') { if (neutral(k)) L = null; else L.keys.push({ ...k }); }
      else { L.keys.push({ ...k }); if (neutral(k)) L = null; } }
    else if (!neutral(k)) { if (k.ease === 'cut') open(k.t, k); else { open(K[i - 1].t, K[i - 1]); L.keys.push({ ...k }); } } });
  if (L) L.t1 = s1;
  return out;
}

/* layers of one clip → its keys. loose = keys outside the layers that carry blur or darkening, kept as they are */
export function writeZooms(layers, s0, s1, loose = []) {
  const out = [], ls = layers.filter(L => L.keys.length).sort((a, b) => a.t0 - b.t0), end = r4(s1 - F);
  const put = k => { const p = out[out.length - 1], pp = out[out.length - 2];
    if (p && k.t < p.t + EPS) {
      if (same(p, k) && !(k.z && !neutral(k))) return;
      if (p.t - F > (pp ? pp.t + EPS : s0 - EPS)) p.t = r4(k.t - F); else out.pop(); }   // the key before gives way one frame, so both values are reached
    out.push(k); };
  if (!ls.length || ls[0].t0 > s0 + EPS) put({ t: r4(s0), s: 1, x: 0, y: 0, ease: 'cut' });
  ls.forEach((L, i) => { const ks = L.keys.map(k => ({ t: r4(Math.min(k.t, end)), s: k.s, x: k.x, y: k.y, ease: k.ease })), seam = i > 0 && L.t0 <= ls[i - 1].t1 + EPS, p = out[out.length - 1];
    if (!neutral(ks[0])) { if (ks[0].t > L.t0 + EPS && out.length) ks.unshift({ ...ks[0], t: r4(L.t0) }); ks[0].ease = 'cut'; if (seam) ks[0].z = 1; }
    else if (p && !neutral(p)) { ks[0].ease = 'cut'; ks[0].t = Math.min(ks[0].t, r4(L.t0)); }
    ks.forEach(put);
    const z = out[out.length - 1], n = ls[i + 1];
    if (!neutral(z) && L.t1 < s1 - EPS && !(n && n.t0 <= L.t1 + EPS)) put({ t: r4(L.t1), s: 1, x: 0, y: 0, ease: 'cut' }); });
  loose.forEach(k => { if (!out.some(o => near(o.t, k.t)) && !ls.some(L => k.t > L.t0 && k.t < L.t1)) out.push({ t: k.t, s: 1, x: 0, y: 0, ease: k.ease }); });
  return out.sort((a, b) => a.t - b.t).map(k => { if (k.ease === 'smooth') { const { ease, ...o } = k; return o; } return k; });
}

/* move a whole layer by dt */
export const shiftZoom = (L, dt) => ({ ...L, t0: r4(L.t0 + dt), t1: r4(L.t1 + dt), keys: L.keys.map(k => ({ ...k, t: r4(k.t + dt) })) });
/* drag an edge: the zoom in / zoom out at that edge goes along at its own speed, the rest stays. lo, hi = the free room */
export function trimZoom(L, side, t, lo, hi) {
  const K = L.keys.map(k => ({ ...k })), n = K.length, min = F * Math.max(2, n - 1), out = { ...L };
  if (side === 'r') { t = clamp(t, L.t0 + min, hi); const z = K[n - 1], m = n < 2 ? 0 : neutral(z) ? (n > 3 ? 2 : 1) : z.t > L.t1 - 1.5 * F ? 1 : 0;
    for (let i = n - m; i < n; i++) K[i].t += t - L.t1; out.t1 = r4(t); }
  else { t = clamp(t, lo, L.t1 - min); const m = neutral(K[0]) && n > 3 ? 2 : 1;
    for (let i = 0; i < m; i++) K[i].t += t - L.t0; out.t0 = r4(t); }
  const a = () => { for (let i = 0, low = out.t0; i < n; i++, low += F) { K[i].t = Math.max(K[i].t, low); low = K[i].t; } }, b = () => { for (let i = n - 1, top = out.t1; i >= 0; i--, top -= F) { K[i].t = Math.min(K[i].t, top); top = K[i].t; } };
  if (side === 'r') { a(); b(); } else { b(); a(); }   // keys that run out of room close up, one frame apart
  out.keys = K.map(k => ({ ...k, t: r4(k.t) })); return out;
}
/* a new layer: eases in to 115%, holds, eases out (it holds to the end when it ends on the cut) */
export function newZoom(t0, t1, s1, s = 1.15) { const len = t1 - t0, e = 'b:0.6,0.4', K = (t, z, ease) => ({ t: r4(t), s: z, x: 0, y: 0, ease });
  const ramp = Math.min(0.4, len / 3); if (len < 0.4) return { t0, t1, keys: [K(t0, s, 'cut')] };
  const keys = [K(t0, 1, 'cut'), K(t0 + ramp, s, e)]; if (t1 < s1 - EPS) keys.push(K(t1 - ramp, s, e), K(t1, 1, e));
  return { t0: r4(t0), t1: r4(t1), keys }; }
/* Renz's own names and colors for his Premiere zoom layers */
export function zoomName(L) { const S = L.keys.map(k => k.s), a = S[0], z = S[S.length - 1], mx = Math.max(...S), mn = Math.min(...S), P = v => Math.round(v * 100), d = 0.004;
  if (mx - 1 < 0.0015) return L.keys.some(k => !neutral(k)) ? ['Pan', 'zP', ''] : ['Zoom', 'zZ', '100%'];
  if (mx - mn < d) return mx >= 1.43 ? ['Zoom tight', 'zT', P(mx) + '%'] : ['Zoom', 'zZ', P(mx) + '%'];
  if (z - a > d) return ['Zooming in', 'zI', `${P(a)} → ${P(z)}%`];
  if (a - z > d) return ['Zooming out', 'zO', `${P(a)} → ${P(z)}%`];
  return ['Zoom', 'zZ', `${P(mn)} → ${P(mx)} → ${P(z)}%`]; }

/* ---------- interpolation, like Motion 4: presets, and how long it eases out of one key and into the next ---------- */
export const EASES = [['cut', 'Hold (jump to the key)'], ['lin', 'Linear'], ['b:0.9,0.1', 'Sharp ease'], ['b:0.6,0.4', 'Easy ease'],
  ['b:0.4,0.6', 'Soft ease'], ['b:0.15,0.85', 'Quick ease, steady middle'], ['b:0.7,1', 'Ease in (speeds up)'],
  ['b:0,0.3', 'Ease out (slows down)'], ['b:0.8,0.8', 'Slow start, quick stop'], ['b:0.2,0.2', 'Quick start, slow stop']];
const bez = e => e.slice(2).split(',').map(Number);
const curve = (e, f) => e === 'cut' ? (f < 1 ? 0 : 1) : e === 'lin' ? f : e === 'smooth' ? f * f * (3 - 2 * f) : bezEase(...bez(e), f);
export const ioOf = e => e === 'smooth' ? [50, 50] : e.startsWith('b:') ? (([a, b]) => [Math.round(a * 100), Math.round((1 - b) * 100)])(bez(e)) : [0, 0];
const path = (e, x, y, w, h, n = 32) => { const p = []; for (let i = 0; i <= n; i++) p.push(`${(x + w * i / n).toFixed(1)},${(y + h - h * curve(e, i / n)).toFixed(1)}`); return e === 'cut' ? `${x},${y + h} ${x + w},${y + h} ${x + w},${y}` : p.join(' '); };
export const easeText = e => e === 'cut' ? 'jump to it' : e === 'lin' ? 'linear into it' : e && e.startsWith('b:') ? (([o, i]) => `ease out ${o}%, ease in ${i}%`)(ioOf(e)) : '';

/* ---------- the zoom track and the editor that opens on double-click ----------
   T = what the timeline gives: { box, inner, lane, pv, DUR, BEATS, words, pps(), now, seek, tAt, snapT, reviewOf, onChange, say, onPick, readOnly } */
export function zoomTrack(T) {
  const { pv, DUR, BEATS } = T, R = () => T.reviewOf(), ukeys = () => (R().cams ||= []);
  const cams = () => pv.camsNow(), bounds = () => pv.camBounds();
  let Z = [], sig = '', ids = 0, sel = null, clip = null, drag = null;
  const ed = T.box.querySelector('.zEd'); let ks = new Set(), prop = 's', view = null, gd = null, tap = null;   // the editor: picked keys (index), the property in the graph, its time range, a drag, the last press
  const sigNow = () => JSON.stringify([cams(), bounds()]);
  const segAt = t => Z.find(g => t < g.s1 - 1e-6) || Z[Z.length - 1];
  const find = id => { for (const g of Z) { const L = g.layers.find(x => x.id === id); if (L) return { g, L }; } return null; };
  /* read the layers again when the keys changed from outside (undo, a new version, another tool); your picked layer stays picked */
  function load() { const s = sigNow(); if (s === sig) return; const old = sel !== null && find(sel); sig = s;
    const C = cams(), B = [0, ...bounds().filter(b => b < DUR - EPS), DUR]; let held = null; Z = [];
    for (let i = 0; i < B.length - 1; i++) { const s0 = B[i], s1 = B[i + 1], K = C.filter(c => c[0] >= s0 - 1e-6 && (c[0] < s1 - 1e-6 || i === B.length - 2)).map(fromCam);
      const layers = parseZooms(K, s0, s1, held).map(L => ({ ...L, id: ++ids }));
      Z.push({ s0, s1, layers, loose: K.filter(k => k.fx && !layers.some(L => L.keys.some(x => near(x.t, k.t)))) }); if (K.length) held = K[K.length - 1]; }
    if (old) { const hit = Z.flatMap(g => g.layers).map(L => [Math.min(L.t1, old.L.t1) - Math.max(L.t0, old.L.t0), L]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0])[0]; sel = hit ? hit[1].id : null; }
    if (sel === null && !ed.hidden) close(); ks = new Set([...ks].filter(i => sel !== null && i < find(sel).L.keys.length)); }
  /* your keys replace Claude's camera inside their beat, so its other keys are copied to yours first */
  function own(b) { if (ukeys().some(k => k.t >= b.t0 - 1e-6 && k.t < b.t1 - 1e-6)) return; const lastB = b === BEATS[BEATS.length - 1];
    cams().filter(c => c[0] >= b.t0 - 1e-6 && (c[0] < b.t1 - 1e-6 || lastB)).forEach(c => { const { fx, ease, ...k } = fromCam(c); k.t = r4(Math.min(k.t, Math.min(b.t1, DUR) - F)); ukeys().push(ease === 'smooth' ? k : { ...k, ease }); }); }
  /* write one clip's layers back as camera keys */
  function write(g, done) { const i = Z.indexOf(g), n = Z[i + 1], C = cams(), base = BEATS.filter(b => (b.cam || []).length);
    const beats = BEATS.filter(b => b.t0 < g.s1 - 1e-6 && b.t1 > g.s0 + 1e-6);
    let next = null; if (n && !C.some(c => c[0] >= n.s0 - 1e-6 && c[0] < n.s1 - 1e-6)) { const c = camAt(C, n.s0 + 1e-6, bounds()); next = { ...fromCam(c), t: r4(n.s0), ease: 'cut' }; delete next.fx; delete next.z; }   // the clip after this one had no key and kept this camera: it keeps it
    beats.forEach(own); if (next) BEATS.filter(b => next.t >= b.t0 - 1e-6 && next.t < b.t1 - 1e-6).forEach(own);
    const lastG = i === Z.length - 1, out = writeZooms(g.layers, g.s0, g.s1, g.loose);
    R().cams = ukeys().filter(k => k.t < g.s0 - 1e-6 || (!lastG && k.t >= g.s1 - 1e-6)).concat(out, next ? [next] : []);
    beats.forEach(b => { if (!base.includes(b) || ukeys().some(k => k.t >= b.t0 - 1e-6 && k.t < b.t1 - 1e-6)) return; const t = Math.max(b.t0, g.s0), L = g.layers.find(x => t >= x.t0 && t < x.t1), v = L ? valAt(L, t) : { s: 1, x: 0, y: 0 }; ukeys().push({ t: r4(t), s: +v.s.toFixed(3), x: +v.x.toFixed(2), y: +v.y.toFixed(2), ease: 'lin' }); });
    ukeys().sort((a, b) => a.t - b.t); sig = sigNow(); pv.render(T.now()); paint(); if (done) T.onChange(); }
  const put = (id, L2, done) => { const h = find(id); Object.assign(h.L, L2, { id }); write(h.g, done); };
  /* free room around time t in clip g, leaving layer id out */
  function room(g, t, id) { let lo = g.s0, hi = g.s1; g.layers.forEach(L => { if (L.id === id) return; if (L.t1 <= t + 1e-6) lo = Math.max(lo, L.t1); else if (L.t0 >= t - 1e-6) hi = Math.min(hi, L.t0); else lo = hi = t; }); return [lo, hi]; }

  /* ---- the track ---- */
  const ico = (L, w, h) => { const mx = Math.max(1.05, ...L.keys.map(k => k.s)), y = s => h - 3 - (Math.min(mx, Math.max(1, s)) - 1) / (mx - 1) * (h - 7), x = t => (t - L.t0) * T.pps(); let p = '';
    for (let px = 0; px <= w; px += 3) p += `${px},${y(valAt(L, L.t0 + px / T.pps()).s).toFixed(1)} `; return `<svg width="${w}" height="${h}"><polygon points="0,${h} ${p}${w},${h}"/><polyline points="${p}"/></svg>` + L.keys.map(k => `<i class="zk" style="left:${x(k.t).toFixed(1)}px;top:${y(k.s).toFixed(1)}px"></i>`).join(''); };
  function draw() { load(); const el = T.lane(); if (!el) return; const h = Math.max(16, el.clientHeight - 5), pps = T.pps();
    el.innerHTML = Z.slice(1).map(g => `<i class="camCut" style="left:${g.s0 * pps}px"></i>`).join('') + Z.flatMap(g => g.layers).map(L => { const w = Math.max(6, (L.t1 - L.t0) * pps), [n, c, v] = zoomName(L);
      return `<div class="clip cZ ${c}${L.id === sel ? ' sel' : ''}" data-k="z:${L.id}" style="left:${L.t0 * pps}px;width:${w}px" title="${n} ${v} · ${L.t0.toFixed(2)} s → ${L.t1.toFixed(2)} s · drag to move, drag an edge to change how long, double-click for the keyframes">${ico(L, Math.round(w), h)}<i class="hl"></i><span><b>fx</b> ${n} ${v}</span><i class="hr"></i></div>`; }).join(''); }
  const paint = () => { draw(); if (!ed.hidden) paintEd(); };
  function pick(id) { if (sel === id) return; sel = id; ks = new Set(); T.lane().querySelectorAll('.cZ').forEach(x => x.classList.toggle('sel', x.dataset.k === 'z:' + id)); if (id !== null) T.onPick(info()); }
  const info = () => { const h = sel !== null && find(sel); if (!h) return ''; const [n, , v] = zoomName(h.L); return `${n} ${v} · ${(h.L.t1 - h.L.t0).toFixed(2)} s`; };
  T.inner.addEventListener('pointerdown', ev => { const el = ev.target.closest('.clip.cZ'); if (!el || ev.button !== 0) return; ev.preventDefault(); const id = +el.dataset.k.slice(2); pick(id); if (T.readOnly) return; const h = find(id); if (!h) return;
    drag = { id, g: h.g, L: JSON.parse(JSON.stringify(h.L)), x0: ev.clientX, mode: ev.target.classList.contains('hl') ? 'l' : ev.target.classList.contains('hr') ? 'r' : 'm', moved: false }; T.inner.setPointerCapture(ev.pointerId); });
  T.inner.addEventListener('pointermove', ev => { if (!drag) return; const d = drag, dx = ev.clientX - d.x0; if (!d.moved && Math.abs(dx) < 4) return; d.moved = true; const dt = dx / T.pps(), len = d.L.t1 - d.L.t0;
    if (d.mode !== 'm') { const [lo, hi] = room(d.g, (d.L.t0 + d.L.t1) / 2, d.id); put(d.id, trimZoom(d.L, d.mode, T.snapT((d.mode === 'l' ? d.L.t0 : d.L.t1) + dt), lo, hi)); return; }
    let t = T.snapT(d.L.t0 + dt); if (near(t, Math.round((d.L.t0 + dt) * FPS) / FPS)) { const e = T.snapT(d.L.t1 + dt); if (!near(e, Math.round((d.L.t1 + dt) * FPS) / FPS)) t = e - len; }   // either end snaps
    const g = segAt(clamp(T.tAt(ev.clientX), 0, DUR - F)), [lo, hi] = room(g, clamp(t + len / 2, g.s0, g.s1), d.id); if (hi - lo < len - EPS) return; t = clamp(t, lo, hi - len);
    const h = find(d.id), L2 = { ...shiftZoom(d.L, t - d.L.t0), id: d.id }; if (h.g === g) put(d.id, L2);
    else { h.g.layers = h.g.layers.filter(x => x.id !== d.id); write(h.g); g.layers.push(L2); g.layers.sort((a, b) => a.t0 - b.t0); write(g); } });
  const drop = () => { if (!drag) return; const d = drag; drag = null; if (!d.moved) return; T.onChange(); T.onPick(info()); T.say(d.mode === 'm' ? 'Zoom layer moved · Ctrl+Z to undo' : 'Zoom layer trimmed · Ctrl+Z to undo'); };
  T.inner.addEventListener('pointerup', drop); T.inner.addEventListener('pointercancel', drop);
  function add(t) { if (T.readOnly) return; load(); t = clamp(Math.round(t * FPS) / FPS, 0, DUR - F); const g = segAt(t); if (g.layers.some(L => t >= L.t0 - 1e-6 && t < L.t1 - EPS)) { T.say('There is already a zoom layer here: double-click it to edit'); return; }
    let [lo, hi] = room(g, t); t = Math.max(t, lo); if (hi - t < 0.4) t = Math.max(lo, hi - 0.4); if (hi - t < 3 * F) { T.say('No room for a zoom layer here'); return; }
    const L = { ...newZoom(r4(t), r4(hi - t < 2.4 ? hi : t + 2), g.s1), id: ++ids }; g.layers.push(L); g.layers.sort((a, b) => a.t0 - b.t0); pick(L.id); write(g, true); T.onPick(info()); T.say('Zoom layer added · double-click it for the keyframes'); }
  function del() { const h = sel !== null && find(sel); if (!h || T.readOnly) return; h.g.layers = h.g.layers.filter(x => x !== h.L); sel = null; if (!ed.hidden) close(); write(h.g, true); T.onPick(''); T.say('Zoom layer deleted · Ctrl+Z to undo'); }
  function copy() { const h = sel !== null && find(sel); if (!h) return false; clip = JSON.parse(JSON.stringify(h.L)); T.say('Zoom layer copied · move the playhead, then Ctrl+V'); return true; }
  function paste() { if (!clip || T.readOnly) return false; load(); const t = Math.round(T.now() * FPS) / FPS, g = segAt(t); if (g.layers.some(L => t >= L.t0 - 1e-6 && t < L.t1 - EPS)) { T.say('There is already a zoom layer here'); return true; }
    const [lo, hi] = room(g, t), at = Math.max(lo, Math.min(t, hi - (clip.t1 - clip.t0))); let L = shiftZoom(clip, at - clip.t0); if (hi - lo < F * (L.keys.length + 2)) { T.say('No room for that zoom layer here'); return true; }
    if (L.t1 > hi) L = trimZoom(L, 'r', hi, lo, hi); L = { ...L, id: ++ids }; g.layers.push(L); g.layers.sort((a, b) => a.t0 - b.t0); pick(L.id); write(g, true); T.say('Zoom layer pasted · Ctrl+Z to undo'); return true; }

  /* ---- the editor ---- */
  const cur = () => { const h = sel !== null && find(sel); return h ? h.L : null; };
  function open(id) { load(); if (id !== undefined) pick(id); const h = sel !== null && find(sel); if (!h) return; pv.video.pause(); const L = h.L, pad = Math.max(0.25, (L.t1 - L.t0) * 0.12);
    view = [Math.max(h.g.s0, L.t0 - pad), Math.min(h.g.s1, L.t1 + pad)]; prop = L.keys.some(k => k.s > 1.0015) ? 's' : 'x'; const far = k => (k.s - 1) * 1000 + Math.abs(k.x) + Math.abs(k.y), top = L.keys.reduce((b, k, i) => far(k) > far(L.keys[b]) ? i : b, 0); ks = new Set([top]);   // starts on the key where the zoom / pan is strongest
    ed.hidden = false; T.seek(L.keys[top].t); paintEd(); T.onPick(info()); }
  function close() { ed.hidden = true; ed.innerHTML = ''; ks = new Set(); gd = null; }
  /* interpolation belongs to the way INTO a key; with only the first key picked it is the way out of it */
  const easeKeys = L => { const n = L.keys.length; if (n < 2) return []; const a = (ks.size ? [...ks] : L.keys.map((_, i) => i)).filter(i => i > 0); return a.length ? a : [1]; };
  const PROPS = { s: ['Zoom', '%', 100, 1, 4], x: ['Position X', '%', 1, -100, 100], y: ['Position Y', '%', 1, -100, 100] };
  const nowIn = L => clamp(T.now(), L.t0, Math.max(L.t0, L.t1 - F));
  const shown = L => ks.size ? L.keys[[...ks].sort((a, b) => a - b)[0]] : valAt(L, nowIn(L));
  function setProp(p, v, done = true) { const L = cur(); if (!L || !Number.isFinite(v) || T.readOnly) return; v = +clamp(v / PROPS[p][2], PROPS[p][3], PROPS[p][4]).toFixed(p === 's' ? 3 : 2);
    if (!ks.size) { const i = L.keys.length === 1 ? 0 : keyAt(L, T.now()); ks = new Set([i]); } ks.forEach(i => { L.keys[i][p] = v; }); write(find(sel).g, done); }
  /* the key at time t (one is made there when there is none) */
  function keyAt(L, t) { t = r4(clamp(Math.round(t * FPS) / FPS, L.t0, L.t1 - F)); let i = L.keys.findIndex(k => near(k.t, t)); if (i >= 0) return i; const v = valAt(L, t), n = L.keys.find(k => k.t > t);
    const k = { t, s: +v.s.toFixed(3), x: +v.x.toFixed(2), y: +v.y.toFixed(2), ease: n && n.ease !== 'cut' ? n.ease : 'b:0.6,0.4' }; L.keys.push(k); L.keys.sort((a, b) => a.t - b.t); return L.keys.indexOf(k); }
  function setEase(e, done = true) { const L = cur(); if (!L || T.readOnly) return; const a = easeKeys(L); if (!a.length) return; a.forEach(i => { L.keys[i].ease = e; }); write(find(sel).g, done); }
  function delKeys() { const L = cur(); if (!L || !ks.size || T.readOnly) return; if (ks.size >= L.keys.length) return del(); L.keys = L.keys.filter((_, i) => !ks.has(i)); ks = new Set(); write(find(sel).g, true); T.say('Key deleted · Ctrl+Z to undo'); }
  const G = { l: 40, r: 10, t: 26, b: 12 };   // room around the graph
  let W = 400, H = 180, top = 1.3, bot = 1; const X = t => G.l + (t - view[0]) / (view[1] - view[0]) * (W - G.l - G.r), Xt = x => view[0] + (x - G.l) / (W - G.l - G.r) * (view[1] - view[0]), Y = v => G.t + (top - v) / (top - bot) * (H - G.t - G.b);
  function graph(L) { const g = ed.querySelector('.zG'); W = Math.max(160, g.clientWidth); H = Math.max(90, g.clientHeight);
    if (!gd) { const V = L.keys.map(k => k[prop]); if (prop === 's') { bot = 1; top = Math.max(1.2, Math.ceil(Math.max(...V) * 10 + 1) / 10); } else { const m = Math.max(10, Math.ceil(Math.max(...V.map(Math.abs)) / 5 + 1) * 5); bot = -m; top = m; } }
    const u = PROPS[prop][2], fmt = v => +(v * u).toFixed(1) + '%', N = 90; let p = ''; for (let i = 0; i <= N; i++) { const t = L.t0 + (L.t1 - L.t0) * i / N; p += `${X(t).toFixed(1)},${Y(valAt(L, Math.min(t, L.t1 - 1e-4))[prop]).toFixed(1)} `; }
    let free = 0; const words = (T.words || []).filter(w => { if (w[1] <= view[0] || w[0] >= view[1]) return false; const x = X(Math.max(w[0], view[0])); if (x < free) return false; free = x + String(w[2]).length * 5.6 + 6; return true; }).map(w => `<text class="w" x="${X(Math.max(w[0], view[0])).toFixed(1)}" y="17">${T.esc(w[2])}</text>`).join(''), base = prop === 's' ? 1 : 0;
    g.innerHTML = `<svg width="${W}" height="${H}"><rect class="rng" x="${X(L.t0)}" y="${G.t - 4}" width="${Math.max(1, X(L.t1) - X(L.t0))}" height="${H - G.t - G.b + 8}"/>${words}` +
      [bot, (bot + top) / 2, top].map(v => `<line class="gl" x1="${G.l}" x2="${W - G.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${G.l - 5}" y="${Y(v) + 3}">${fmt(v)}</text>`).join('') +
      `<line class="off" x1="${X(view[0])}" x2="${X(L.t0)}" y1="${Y(base)}" y2="${Y(base)}"/><line class="off" x1="${X(L.t1)}" x2="${X(view[1])}" y1="${Y(base)}" y2="${Y(base)}"/><polyline class="cv" points="${p}"/>` +
      L.keys.map((k, i) => `<rect class="k${ks.has(i) ? ' on' : ''}" data-i="${i}" x="${X(k.t) - 6}" y="${Y(k[prop]) - 6}" width="12" height="12" transform="rotate(45 ${X(k.t)} ${Y(k[prop])})"><title>${k.t.toFixed(2)} s · ${fmt(k[prop])}</title></rect>`).join('') + '<line class="ph" y1="4" y2="' + (H - 4) + '"/></svg>'; ph(); }
  function ph() { const l = ed.querySelector('.zG .ph'); if (!l || !view) return; const x = X(clamp(T.now(), view[0], view[1])).toFixed(1); if (l.getAttribute('x1') !== x) { l.setAttribute('x1', x); l.setAttribute('x2', x); if (!ks.size) fields(); } }
  function fields() { const L = cur(); if (!L) return; const v = shown(L); ed.querySelectorAll('[data-p]').forEach(i => { if (i !== document.activeElement) i.value = (v[i.dataset.p] * PROPS[i.dataset.p][2]).toFixed(1); }); }
  function paintEd() { const L = cur(); if (!L) return close(); const [n, c, v] = zoomName(L), first = !ed.firstChild;
    if (first) { ed.innerHTML = `<div class="zL"><div class="zH"><button type="button" class="tlBtn" data-z="x" title="Back to the timeline (Esc)">◂ Timeline</button><b class="zN"></b></div>
        ${Object.entries(PROPS).map(([p, q]) => `<div class="zP" data-row="${p}"><button type="button" data-g="${p}" title="Show this one in the graph">${q[0]}</button><input type="number" data-p="${p}" step="${p === 's' ? 1 : 0.5}" aria-label="${q[0]}"><i>${q[1]}</i></div>`).join('')}
        <div class="zP"><span>Start</span><input type="number" data-e="l" step="0.1" aria-label="Start of the layer"><i>s</i></div><div class="zP"><span>End</span><input type="number" data-e="r" step="0.1" aria-label="End of the layer"><i>s</i></div></div>
      <div class="zM"><div class="zK"><button type="button" class="tlBtn" data-z="prev" title="Previous key">◀</button><button type="button" class="tlBtn" data-z="add" title="Add a key at the playhead (or double-click the graph)">◆ Add key</button><button type="button" class="tlBtn" data-z="next" title="Next key">▶</button><button type="button" class="tlBtn" data-z="all">All keys</button><button type="button" class="tlBtn" data-z="del" title="Delete the picked keys (Delete)">🗑 Key</button><span class="zW"></span></div><div class="zG"></div></div>
      <div class="zR"><b>Interpolation</b><span class="zS"></span><div class="zE">${EASES.map(([e, tip]) => `<button type="button" class="kfE" data-ease="${e}" title="${tip}"><svg viewBox="0 0 24 24"><polyline points="${path(e, 3, 4, 18, 16, 16)}"/></svg></button>`).join('')}</div>
        <div class="zC"><svg class="zB" viewBox="0 0 120 100" title="Drag the two dots"></svg><div><label class="kfIO">Out <input type="range" min="0" max="100" data-io="0" aria-label="Ease out of the key before"><em></em></label><label class="kfIO">In <input type="range" min="0" max="100" data-io="1" aria-label="Ease into the key"><em></em></label></div></div>
        <div class="zF"><button type="button" class="tlBtn" data-z="reset" title="Drop your zoom changes in this beat">↺ Claude’s zoom</button><button type="button" class="tlBtn" data-z="kill">🗑 Layer</button></div></div>`; }
    const q = s => ed.querySelector(s); q('.zN').className = 'zN ' + c; q('.zN').textContent = `${n} ${v}`; ed.querySelectorAll('[data-row]').forEach(r => r.classList.toggle('on', r.dataset.row === prop)); fields();
    ed.querySelectorAll('[data-e]').forEach(i => { if (i !== document.activeElement) i.value = (i.dataset.e === 'l' ? L.t0 : L.t1).toFixed(2); });
    const a = easeKeys(L), e = a.length ? L.keys[a[0]].ease : '', io = e ? ioOf(e) : [0, 0], one = [...ks].sort((x, y) => x - y);
    q('.zW').textContent = one.length > 1 ? `${one.length} keys picked` : one.length ? `Key ${one[0] + 1} of ${L.keys.length} · ${L.keys[one[0]].t.toFixed(2)} s · drag it left / right, type its value at the left` : L.keys.length > 1 ? 'No key picked: a new value makes a key at the playhead' : '';
    q('.zS').textContent = !a.length ? 'Add a second key to ease between them' : a.length > 1 ? `${a.length} moves` : `Key ${a[0]} → key ${a[0] + 1}`; q('.zR').classList.toggle('none', !a.length);
    ed.querySelectorAll('[data-ease]').forEach(b => b.classList.toggle('on', b.dataset.ease === e)); ed.querySelectorAll('[data-io]').forEach(i => { i.value = io[+i.dataset.io]; i.parentElement.querySelector('em').textContent = io[+i.dataset.io]; });
    const hx = [10 + io[0], 110 - io[1]]; q('.zB').innerHTML = `<rect x="10" y="10" width="100" height="80"/>${e ? `<polyline points="${path(e, 10, 10, 100, 80)}"/>` : ''}${e && e !== 'cut' ? `<line x1="10" y1="90" x2="${hx[0]}" y2="90"/><line x1="110" y1="10" x2="${hx[1]}" y2="10"/><circle data-h="0" cx="${hx[0]}" cy="90" r="6"/><circle data-h="1" cx="${hx[1]}" cy="10" r="6"/>` : ''}`;
    graph(L); }
  function nav(d) { const L = cur(), t = T.now(), i = d > 0 ? L.keys.findIndex(k => k.t > t + EPS) : L.keys.length - 1 - [...L.keys].reverse().findIndex(k => k.t < t - EPS); if (i < 0 || i >= L.keys.length) return; ks = new Set([i]); T.seek(L.keys[i].t); paintEd(); }
  const setIO = (i, v, done) => { const L = cur(), a = L && easeKeys(L); if (!a || !a.length) return; const io = ioOf(L.keys[a[0]].ease); io[i] = Math.round(clamp(v, 0, 100)); setEase(`b:${(io[0] / 100).toFixed(2)},${(1 - io[1] / 100).toFixed(2)}`, done); };
  function setEdge(side, t) { const h = find(sel); if (!h || !Number.isFinite(t) || T.readOnly) return; const [lo, hi] = room(h.g, (h.L.t0 + h.L.t1) / 2, h.L.id); put(sel, trimZoom(h.L, side, Math.round(t * FPS) / FPS, lo, hi), true); view = [Math.min(view[0], h.L.t0), Math.max(view[1], h.L.t1)]; paintEd(); }
  ed.addEventListener('click', ev => { const b = ev.target.closest('button'); if (!b) return; b.blur(); const z = b.dataset.z; if (b.dataset.ease) return setEase(b.dataset.ease); if (b.dataset.g) { prop = b.dataset.g; return paintEd(); }
    if (z === 'x') close(); else if (z === 'prev') nav(-1); else if (z === 'next') nav(1); else if (z === 'all') { ks = new Set(cur().keys.map((_, i) => i)); paintEd(); } else if (z === 'del') delKeys(); else if (z === 'kill') del();
    else if (z === 'add') addKey(T.now()); else if (z === 'reset') { const g = find(sel).g, bs = BEATS.filter(x => x.t0 < g.s1 - 1e-6 && x.t1 > g.s0 + 1e-6); R().cams = ukeys().filter(k => !bs.some(x => k.t >= x.t0 - 1e-6 && k.t < x.t1 - 1e-6)); pv.render(T.now()); paint(); T.onChange(); T.say('Back to Claude’s zoom here · Ctrl+Z to undo'); } });
  function addKey(t) { const L = cur(); if (!L || T.readOnly) return; if (t < L.t0 - EPS || t > L.t1 + EPS) { T.say('Put the playhead inside the zoom layer first'); return; } ks = new Set([keyAt(L, t)]); write(find(sel).g, true); T.seek(L.keys[[...ks][0]].t); paintEd(); }
  ed.addEventListener('change', ev => { const d = ev.target.dataset; if (d.p) setProp(d.p, parseFloat(ev.target.value)); else if (d.e) setEdge(d.e, parseFloat(ev.target.value)); else if (d.io) setIO(+d.io, +ev.target.value, true); });
  ed.addEventListener('input', ev => { const d = ev.target.dataset; if (d.io) setIO(+d.io, +ev.target.value, false); });
  ed.addEventListener('keydown', ev => { if (ev.target.tagName !== 'INPUT') return; ev.stopPropagation(); if (ev.key === 'Enter' || ev.key === 'Escape') ev.target.blur(); });
  /* graph: drag a key = its time only (Renz, 23 Dec 2026: up / down is locked, the value is typed at the left). Drag anywhere else = the playhead */
  ed.addEventListener('pointerdown', ev => { if (ev.button !== 0) return; const L = cur(), h = ev.target.dataset.h; if (!L) return;
    if (h !== undefined) { if (T.readOnly) return; ev.preventDefault(); gd = { h: +h }; ed.setPointerCapture(ev.pointerId); return; }
    const g = ev.target.closest('.zG'); if (!g) return; ev.preventDefault(); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); ed.setPointerCapture(ev.pointerId); const box = g.getBoundingClientRect(), i = ev.target.dataset.i;
    if (i === undefined) { const two = tap && ev.timeStamp - tap[0] < 450 && Math.hypot(ev.clientX - tap[1], ev.clientY - tap[2]) < 6; tap = two ? null : [ev.timeStamp, ev.clientX, ev.clientY];   // the graph is drawn again on every press, so the browser sends no dblclick here
      if (two) { addKey(Xt(ev.clientX - box.left)); return; }
      gd = { ph: true, box }; ks = new Set(); T.seek(clamp(Xt(ev.clientX - box.left), view[0], view[1])); paintEd(); return; }
    const n = +i; if (ev.shiftKey) { if (ks.has(n)) ks.delete(n); else ks.add(n); } else if (!ks.has(n)) ks = new Set([n]); gd = { n, box, x: ev.clientX, L: JSON.parse(JSON.stringify(L)), moved: false, solo: !ev.shiftKey }; T.seek(L.keys[n].t); paintEd(); });
  ed.addEventListener('pointermove', ev => { if (!gd) return; const d = gd;
    if (d.h !== undefined) { const r = ed.querySelector('.zB').getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * 120; setIO(d.h, d.h ? 110 - x : x - 10, false); d.moved = true; return; }
    if (d.ph) { T.seek(clamp(Xt(ev.clientX - d.box.left), view[0], view[1])); return; }
    const dx = ev.clientX - d.x; if (!d.moved && Math.abs(dx) < 4) return; if (T.readOnly || !ks.has(d.n)) return; d.moved = true;
    const h = find(sel), O = d.L, a = [...ks].sort((x, y) => x - y), [lo, hi] = room(h.g, (O.t0 + O.t1) / 2, O.id); let dt = dx / (W - G.l - G.r) * (view[1] - view[0]); dt = T.snapT(O.keys[d.n].t + dt, true) - O.keys[d.n].t;
    a.forEach(i => { const p = i ? O.keys[i - 1] : null, n = O.keys[i + 1]; if (!ks.has(i - 1)) dt = Math.max(dt, (p ? p.t + F : lo) - O.keys[i].t); if (!ks.has(i + 1)) dt = Math.min(dt, (n ? n.t - F : hi) - O.keys[i].t); });
    const L2 = JSON.parse(JSON.stringify(O)); a.forEach(i => { const k = L2.keys[i]; k.t = r4(k.t + dt); });
    const f = L2.keys[0], z = L2.keys[L2.keys.length - 1], of = O.keys[0], oz = O.keys[O.keys.length - 1]; if (f.t < O.t0 || (near(of.t, O.t0) && neutral(of))) L2.t0 = f.t; if (z.t > O.t1 - F / 2 || (near(oz.t, O.t1) && neutral(oz))) L2.t1 = Math.min(hi, z.t);
    if (L2.t1 - L2.t0 < 2 * F) return; put(sel, L2); T.seek(Math.min(L2.keys[d.n].t, L2.t1 - (L2.keys.length > 1 && neutral(L2.keys[d.n]) ? 0 : F))); });
  const up = () => { if (!gd) return; const d = gd; gd = null; if (d.moved) { T.onChange(); if (d.n !== undefined) T.say('Key moved · Ctrl+Z to undo'); } else if (d.n !== undefined && d.solo && ks.size > 1) ks = new Set([d.n]); if (cur()) paintEd(); }; ed.addEventListener('pointerup', up); ed.addEventListener('pointercancel', up);
  const ro = new ResizeObserver(() => { if (!ed.hidden && cur()) graph(cur()); }); ro.observe(ed);

  /* the preview's scroll = zoom / drag = pan: the key it changes. In a layer = a key at the playhead (a layer with one key: that one);
     where there is no layer, a new one over the free part of the clip */
  function camKey(t) { load(); const g = segAt(t); let L = g.layers.find(x => t >= x.t0 - EPS && t < x.t1 - 1e-6);
    if (!L) { const [lo, hi] = room(g, t); L = { t0: lo, t1: hi, keys: [{ t: lo, s: 1, x: 0, y: 0, ease: 'cut' }], id: ++ids }; g.layers.push(L); g.layers.sort((a, b) => a.t0 - b.t0); }
    pick(L.id); const i = L.keys.length === 1 ? 0 : keyAt(L, t), k = L.keys[i]; ks = new Set([i]); const o = {};
    ['s', 'x', 'y'].forEach(p => Object.defineProperty(o, p, { enumerable: true, get: () => k[p], set: v => { k[p] = v; write(g); } })); return o; }
  const at = t => { load(); const L = Z.flatMap(g => g.layers).find(x => t >= x.t0 - EPS && t < x.t1 - 1e-6); return L ? { id: L.id, zoom: valAt(L, t).s, name: zoomName(L)[0] } : null; };
  return { draw: paint, add, open, close, del, copy, paste, delKeys, camKey, at, tick: () => { if (!ed.hidden) ph(); }, isOpen: () => !ed.hidden, picked: () => sel, keysPicked: () => ks.size, clear: () => { if (sel !== null) { pick(null); if (!ed.hidden) close(); } }, layers: () => { load(); return Z.map(g => ({ s0: g.s0, s1: g.s1, layers: g.layers })); }, destroy: () => ro.disconnect() };
}
