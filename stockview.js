/* v17.28: double-click a 🎞 stock clip on the timeline to open it, like opening a nest in Premiere. The whole source clip is on a
   filmstrip; the bright window is the part the plan shows. Drag the window (the clip's place and length on the timeline stay the same),
   then "Use this part". Nothing changes until then. */
import { brollNow, loadClip } from './engine.js?v=17.34';
const FPS = 30, esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tc = t => { const f = Math.round(Math.max(0, t) * FPS); return `${Math.floor(f / FPS / 60)}:${String(Math.floor(f / FPS) % 60).padStart(2, '0')}:${String(f % FPS).padStart(2, '0')}`; };

/* c = { e: the element, len: seconds it is on screen, label }, onUse(seconds | null): null = back to the plan's own start */
export function openStockView(c, { resolve, onUse }) {
  document.querySelector('.srcWin')?.remove();
  const b = brollNow(c.e), own = brollNow({ broll: { ...c.e.broll, _at: undefined } }), rate = +b.speed || 1, need = c.len * rate;
  const was = +b.at || 0, plan = +own.at || 0; let at = was, D = 0, dead = false, playing = false, raf = 0, drag = null;
  const win = document.createElement('div'); win.className = 'ideasWin srcWin';
  win.innerHTML = `<div class="svBox" role="dialog" aria-modal="true" aria-label="Choose the part of the stock clip">
    <header><b>🎞 ${esc(b.name || (b.file || 'Stock clip').split('/').pop())}</b><span class="svLen"></span><button type="button" class="btn sm" data-sv="x" title="Close without changing (Esc)">✕</button></header>
    <div class="svPic"><video muted playsinline preload="auto"></video><p class="svMsg">Loading the clip…</p></div>
    <div class="svStrip"><canvas></canvas><i class="svDim l"></i><i class="svDim r"></i><div class="svWin" tabindex="0" role="slider" aria-label="Start of the part"></div><i class="svPH"></i></div>
    <div class="svTimes"><span class="svIn"></span><span class="svHint">Drag the bright window, or click anywhere on the strip. ← → = 1 frame, Shift = 1 second</span><span class="svAll"></span></div>
    <footer><button type="button" class="btn" data-sv="play" title="Play only this part (Space)">▶ Play this part</button><button type="button" class="btn" data-sv="plan" title="The start the plan had">↺ Plan's part</button><span class="grow"></span><button type="button" class="btn" data-sv="x">Cancel</button><button type="button" class="btn primary" data-sv="use" title="Enter">✓ Use this part</button></footer></div>`;
  document.body.appendChild(win);
  const $ = q => win.querySelector(q), v = $('video'), strip = $('.svStrip'), box = $('.svWin'), msg = $('.svMsg'), cv = $('canvas');
  const maxAt = () => Math.max(0, D - need), clamp = t => Math.max(0, Math.min(maxAt(), t)), fr = t => Math.round(t * FPS) / FPS;
  const head = t => { $('.svPH').style.left = D ? Math.min(100, t / D * 100) + '%' : 0; };
  function paint() { if (!D) return; const a = at / D * 100, w = Math.min(100 - a, need / D * 100);
    box.style.left = a + '%'; box.style.width = w + '%'; $('.svDim.l').style.width = a + '%'; $('.svDim.r').style.left = (a + w) + '%';
    const end = Math.min(D, at + need); $('.svIn').textContent = `${tc(at)} → ${tc(end)}`; $('.svAll').textContent = 'Whole clip ' + tc(D);
    box.setAttribute('aria-valuemin', '0'); box.setAttribute('aria-valuemax', maxAt().toFixed(2)); box.setAttribute('aria-valuenow', at.toFixed(2)); box.setAttribute('aria-valuetext', tc(at));
    $('[data-sv="use"]').disabled = Math.abs(at - was) < 0.004; $('[data-sv="plan"]').disabled = Math.abs(at - clamp(plan)) < 0.004; }
  /* one seek at a time while dragging: the newest place always wins */
  let want = null; const show = t => { head(t); if (v.seeking) { want = t; return; } want = null; v.currentTime = Math.min(t, Math.max(0, D - 0.04)); };
  v.addEventListener('seeked', () => { if (want !== null) show(want); });
  function stop() { playing = false; v.pause(); cancelAnimationFrame(raf); $('[data-sv="play"]').textContent = '▶ Play this part'; }
  function play() { if (!D) return; if (playing) { stop(); show(at); return; } playing = true; want = null; v.playbackRate = rate; v.currentTime = at; v.play().catch(stop); $('[data-sv="play"]').textContent = '❚❚ Stop';
    const tick = () => { if (!playing) return; again(); raf = requestAnimationFrame(tick); }; tick(); }
  const again = () => { if (!playing) return; head(v.currentTime); if (!v.seeking && (v.currentTime >= at + need - 0.02 || v.ended)) { v.currentTime = at; if (v.paused) v.play().catch(stop); } };
  v.addEventListener('timeupdate', again); v.addEventListener('ended', again);
  function move(t) { if (!D) return; if (playing) stop(); at = clamp(fr(t)); paint(); show(at); }
  const tv = document.createElement('video'); tv.muted = true; tv.playsInline = true; tv.preload = 'auto';
  async function film() { const R = strip.getBoundingClientRect(), n = Math.max(6, Math.round(R.width / 92)), dpr = Math.min(2, devicePixelRatio || 1); cv.width = Math.round(R.width * dpr); cv.height = Math.round(R.height * dpr);
    const x = cv.getContext('2d'), w = cv.width / n, h = cv.height;
    await new Promise(r => { tv.onloadeddata = r; tv.onerror = r; setTimeout(r, 10000); tv.src = v.currentSrc || v.src; });
    for (let i = 0; i < n && !dead; i++) { await new Promise(r => { const t = setTimeout(r, 4000); tv.onseeked = () => { clearTimeout(t); r(); }; tv.currentTime = Math.min(D - 0.05, (i + 0.5) / n * D); });
      if (dead || !tv.videoWidth) return; const s = Math.max(w / tv.videoWidth, h / tv.videoHeight), sw = w / s, sh = h / s;
      try { x.drawImage(tv, (tv.videoWidth - sw) / 2, (tv.videoHeight - sh) / 2, sw, sh, i * w, 0, w + 1, h); } catch (e) { return; } } }
  function ready() { if (D || !Number.isFinite(v.duration) || !v.duration) return; D = v.duration; msg.hidden = true; win.classList.add('ok');
    $('.svLen').textContent = `${c.len.toFixed(2)} s on the timeline${rate !== 1 ? ` · plays at ${rate}×` : ''}`;
    if (need > D + 0.05) { msg.hidden = false; msg.classList.add('low'); msg.textContent = `This clip is shorter than its place on the timeline (${D.toFixed(1)} s): ${b.loop ? 'it loops' : 'its last frame holds'}.`; }
    at = clamp(was); paint(); show(at); film(); }
  v.addEventListener('loadedmetadata', ready); v.addEventListener('durationchange', ready);
  const fail = () => { if (dead || D) return; msg.textContent = 'This clip cannot be opened now. Press Approve Stock for this part, or link the project folder, then try again.'; };
  if (b.file && resolve) loadClip(v, resolve, b.file, b, () => dead, fail); else fail();
  strip.addEventListener('pointerdown', ev => { if (!D || ev.button) return; ev.preventDefault(); box.focus({ preventScroll: true }); const R = strip.getBoundingClientRect(), t = (ev.clientX - R.left) / R.width * D;
    if (!ev.target.closest('.svWin')) move(t - need / 2); drag = { x: ev.clientX, at, w: R.width }; strip.setPointerCapture(ev.pointerId); });
  strip.addEventListener('pointermove', ev => { if (drag && Math.abs(ev.clientX - drag.x) > 1) move(drag.at + (ev.clientX - drag.x) / drag.w * D); });
  ['pointerup', 'pointercancel'].forEach(n => strip.addEventListener(n, () => { drag = null; }));
  function close() { dead = true; stop(); window.removeEventListener('keydown', key, true); [v, tv].forEach(x => { x.removeAttribute('src'); x.load(); }); win.remove(); }
  function use() { if (!D || $('[data-sv="use"]').disabled) return; const t = +at.toFixed(3); close(); onUse(Math.abs(t - plan) < 0.004 ? null : t); }
  /* this window takes the keys first, so Space, the arrows and Ctrl+Z never reach the timeline behind it */
  function key(ev) { ev.stopImmediatePropagation(); const k = ev.key, btn = ev.target.closest && ev.target.closest('.srcWin button');
    if (k === 'Escape') { ev.preventDefault(); close(); } else if (k === 'Tab') { const f = [...win.querySelectorAll('button:not(:disabled),.svWin')], i = f.indexOf(document.activeElement); ev.preventDefault(); f[(i + (ev.shiftKey ? -1 : 1) + f.length) % f.length].focus(); }
    else if (btn && (k === 'Enter' || k === ' ')) return;
    else if (k === 'Enter') { ev.preventDefault(); use(); } else if (k === ' ') { ev.preventDefault(); play(); }
    else if (k === 'ArrowLeft' || k === 'ArrowRight') { ev.preventDefault(); move(at + (k === 'ArrowLeft' ? -1 : 1) * (ev.shiftKey ? 1 : 1 / FPS)); }
    else if (k === 'Home') { ev.preventDefault(); move(0); } else if (k === 'End') { ev.preventDefault(); move(D); } else if (ev.ctrlKey || ev.metaKey) ev.preventDefault(); }
  window.addEventListener('keydown', key, true);
  win.addEventListener('click', ev => { const a = ev.target.closest('[data-sv]')?.dataset.sv; if (a === 'x') close(); else if (a === 'play') play(); else if (a === 'plan') move(plan); else if (a === 'use') use(); });
  box.focus({ preventScroll: true });
}
