import { createPreview, frameAR, joinGroups, pictureEdges } from './engine.js?v=17.37';
import { createTimeline, fmtTC } from './timeline.js?v=17.37';
import { easeText } from './zoom.js?v=17.37';
import { createFull } from './full.js?v=17.37';
import { attachTools, wireMic } from './tools.js?v=17.37';
import { openBrand, brandText, brandCount } from './brand.js?v=17.37';
import { wireRefs, refsText } from './refs.js?v=17.37';
import { openDirect, directOf, directText, lookText, directCount } from './direct.js?v=17.37';
import { openIdeas, ideaText, ideaBeats } from './ideas.js?v=17.37';
import { openProgress, sound, kindName } from './progress.js?v=17.37';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TYPES = [{ description: 'Planner project', accept: { 'application/json': ['.planner'] } }];
const VIDEO_TYPES = [{ description: 'Video', accept: { 'video/*': ['.mp4', '.mov', '.m4v', '.webm'] } }];
const canFS = 'showOpenFilePicker' in window;

/* ---------- tiny IndexedDB store: recent projects, linked folders ---------- */
const idb = () => new Promise((r, j) => { const q = indexedDB.open('planner-app', 1); q.onupgradeneeded = () => q.result.createObjectStore('kv'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
async function kvGet(k) { try { const d = await idb(); return await new Promise(r => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(undefined); }); } catch (e) { return undefined; } }
async function kvSet(k, v) { try { const d = await idb(); await new Promise(r => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = r; t.onerror = r; }); } catch (e) {} }

/* ---------- state ----------
   A project holds one or more sequences (e.g. H1…H13). Each sequence has its own video, plan, review and timeline edits. */
let P = null;            // open project
let S = null;            // current sequence
const orig = {};         // Claude's plan per sequence, saved back unchanged
let fh = null, savedSig = '';
let pv = null, tl = null, tools = null, mediaURL = null, refs = null;

const sig = () => P ? JSON.stringify([P.sequences.filter(s => !s.mirror).map(s => [s.review, s.timeline, s.joins || []]), P.brand || null]) : '';
let brandBase = 'null';   // the brand as it was last read from / written to the file (so Claude's brand updates come in when you haven't edited it)
const dirty = () => P && sig() !== savedSig;
function status(t) { if (t) console.log('[Planner]', t); $('#msg').textContent = t || ''; clearTimeout(status._t); if (t) status._t = setTimeout(() => $('#msg').textContent = '', 7000); }
function paintTitle() {
  const name = fh ? fh.name : (P ? (P.name || 'Untitled') + '.planner' : '');
  $('#fileName').innerHTML = P ? `${esc(name)} ${dirty() ? '<span class="dirty">● not saved</span>' : '<span class="ok">saved</span>'}` : '';
  document.title = P ? `${dirty() ? '● ' : ''}${name} · Preview Studio` : 'Preview Studio';
  if (P) paintTabs();
}
setInterval(paintTitle, 800);

function normalize(data) {
  if (!data) return null;
  if (data.brand !== undefined && (typeof data.brand !== 'object' || Array.isArray(data.brand))) delete data.brand;
  if (data.brand) ['rules', 'links'].forEach(k => { const v = data.brand[k]; if (v != null && typeof v !== 'string') data.brand[k] = Array.isArray(v) ? v.join('\n') : String(v); });
  if (!Array.isArray(data.sequences)) {           // single-sequence file (planner/1)
    if (!Array.isArray(data.beats)) return null;
    const { format, id, name, client, ...seq } = data;
    data = { format: 'planner/2', id: id || 'project', name, client, sequences: [{ id: seq.seq || 'seq1', label: seq.label || name, ...seq }] };
  }
  data.sequences.forEach(s => { s.review ||= {}; s.review.picks ||= {}; s.review.notes ||= {}; s.review.general ||= ''; s.review.moves ||= {}; s.review.cams ||= []; s.review.drawings ||= []; s.review.media ||= []; directOf(s.review); s.review.looks ||= {}; s.timeline ||= {}; });
  return data;
}

/* ---------- open / save ---------- */
function serialize(request) {
  const out = JSON.parse(JSON.stringify({ ...P, sequences: P.sequences.map(s => ({ ...s, beats: orig[s.id] })) }));
  out.sequences.forEach(s => Object.entries(s.review?.moves || {}).forEach(([k, m]) => { if (!m || m.x == null || m.y == null) { if (m && Math.abs((m.s || 1) - 1) > .001) { m.x = m.x ?? 0; m.y = m.y ?? 0; } else delete s.review.moves[k]; } }));
  out.current = S && S.id; out.savedAt = new Date().toISOString();
  if (request) out.request = request; else delete out.request;
  return JSON.stringify(out, null, 1);
}
async function writeFile(handle, text) {
  if ((await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted' && (await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') throw new Error('No permission to save this file');
  const w = await handle.createWritable(); await w.write(text); await w.close();
}
const seqKey = s => JSON.stringify([s.version, s.badge, s.beats, s.css, s.media, s.suggest || null, s.ideas || null, s.mirror || null]);
let lastRequest = null;
/* before writing: take every tab Claude changed on disk since we read it (keep your fresh edits only for the tab(s) in this request) */
async function mergeDisk(request, keep) {
  let data; try { const f = await withTimeout(fh.getFile(), 15000, 'Reading the file'); data = normalize(JSON.parse(await f.text())); } catch (e) { return false; }
  if (!data) return false; let cur = false;
  takeBrand(data);
  const mine = new Set(request ? [request.sequence].concat(request.sequences || []) : []);
  data.sequences.forEach(ds => { const i = P.sequences.findIndex(x => x.id === ds.id);
    if (i < 0) { orig[ds.id] = JSON.parse(JSON.stringify(ds.beats)); P.sequences.push(ds); return; }
    const x = P.sequences[i]; if (x.mirror || (keep && keep.has(x.id)) || seqKey({ ...x, beats: orig[x.id] }) === seqKey(ds)) return;
    if (mine.has(x.id) || editCount(x)) { ds.review = x.review; ds.timeline = x.timeline; }
    if (x.history && x.history.length && !(ds.history && ds.history.length >= x.history.length)) ds.history = x.history;
    keepJoins(x, ds); orig[ds.id] = JSON.parse(JSON.stringify(ds.beats)); P.sequences[i] = ds; delete last[ds.id]; if (x === S) { S = ds; cur = true; } });
  return cur;
}
async function save(request, keep) {
  if (!P) return false;
  try { if (!fh) return await saveAs(request);
    const cur = await mergeDisk(request, keep);
    if (request) lastRequest = request;
    await writeFile(fh, serialize(request)); savedSig = sig(); brandBase = JSON.stringify(P.brand || null); paintTitle(); status('Saved ' + fh.name + ' ✓');
    try { lastFileStamp = (await fh.getFile()).lastModified; } catch (e) {}
    if (cur) await switchSeq(S.id);
    return true;
  } catch (e) { if (e?.name !== 'AbortError') status('Could not save: ' + (e?.message || e)); return false; }
}
async function saveAs(request) {
  if (!P) return false;
  try { const h = await window.showSaveFilePicker({ id: 'planner', suggestedName: (P.name || 'project').replace(/[\\/:*?"<>|·]+/g, '-').replace(/\s+/g, ' ').trim() + '.planner', types: TYPES });
    const newFile = !fh || fh.name !== h.name; fh = h; if (newFile) setTimeout(helperLocate, 0); if (request) lastRequest = request; await writeFile(h, serialize(request)); savedSig = sig(); brandBase = JSON.stringify(P.brand || null); await addRecent(h); paintTitle(); status('Saved ' + h.name + ' ✓'); return true;
  } catch (e) { if (e?.name !== 'AbortError') status('Could not save: ' + (e?.message || e)); return false; }
}
async function openPicker() {
  if (!canFS) { $('#fileInput').click(); return; }
  try { const [h] = await window.showOpenFilePicker({ id: 'planner', types: TYPES }); await openHandle(h); }
  catch (e) { if (e?.name !== 'AbortError') status('Could not open: ' + (e?.message || e)); }
}
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' took too long')), ms))]);
async function openHandle(h) {
  const step = t => console.log('[Planner open]', t);
  try {
    step('permission'); let perm = 'granted';
    try { perm = await withTimeout(h.queryPermission?.({ mode: 'readwrite' }) ?? Promise.resolve('granted'), 5000, 'Checking permission');
      if (perm !== 'granted') perm = await h.requestPermission?.({ mode: 'readwrite' }); } catch (e) { step('permission: ' + e.message); }
    step('reading ' + h.name);
    const file = await withTimeout(h.getFile(), 20000, 'Reading the file');
    const text = await withTimeout(file.text(), 20000, 'Reading the file');
    let data; try { data = normalize(JSON.parse(text)); } catch (e) { throw new Error('The file is not a valid planner project (' + e.message + ')'); }
    if (!data) throw new Error('That is not a planner project');
    if (!(await confirmDiscard())) return;
    step('loading');
    fh = h;
    try { await withTimeout(addRecent(h), 3000, 'Updating Recent'); } catch (e) { step('recent: ' + e.message); }
    await load(data);
    step('done');
  } catch (e) {
    console.error('[Planner open] failed', e);
    if (await ask('Could not open the project: ' + (e?.message || e) + '\n\nTry the other way to open it?', 'Open another way', 'Close')) $('#fileInput').click();
  }
}
async function confirmDiscard() { if (!dirty()) return true; return await ask('This project has changes that are not saved. Continue and lose them?', 'Discard changes', 'Cancel'); }
async function addRecent(h) { const list = (await kvGet('recent')) || []; const rest = []; for (const r of list) { try { if (!(await r.h.isSameEntry(h))) rest.push(r); } catch (e) {} } rest.unshift({ h, name: h.name, at: Date.now() }); await kvSet('recent', rest.slice(0, 12)); }

/* ---------- media: link the project folder once, every sequence finds its video inside it ---------- */
async function fileFromFolder(dir, rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean); if (!parts.length) return null;
  /* works whether you picked the project folder or the media folder itself */
  for (let start = 0; start < parts.length; start++) {
    try { let d = dir; for (let i = start; i < parts.length - 1; i++) d = await d.getDirectoryHandle(parts[i]);
      return await (await d.getFileHandle(parts[parts.length - 1])).getFile(); } catch (e) {}
  }
  return null;
}
async function findMedia(seq, interactive) {
  const rel = seq.media && seq.media.video; const fkey = 'folder:' + P.id, vkey = 'media:' + P.id + ':' + seq.id;
  const dir = await kvGet(fkey);
  if (dir) { try { let p = await dir.queryPermission({ mode: 'read' }); if (p !== 'granted' && interactive) p = await dir.requestPermission({ mode: 'read' });
      if (p === 'granted') { const f = await fileFromFolder(dir, rel); if (f) return f; } else return { need: 'allow' }; } catch (e) {} }
  const vh = await kvGet(vkey);
  if (vh) { try { let p = await vh.queryPermission({ mode: 'read' }); if (p !== 'granted' && interactive) p = await vh.requestPermission({ mode: 'read' }); if (p === 'granted') return await vh.getFile(); return { need: 'allow' }; } catch (e) {} }
  return { need: 'link' };
}
function showLink(seq, need) {
  const box = $('#linkMedia'); box.hidden = false;
  box.innerHTML = `<div><b>${need === 'allow' ? 'Allow the project folder again' : need === 'slow' ? 'The video folder is not answering' : 'Link the project folder'}</b>${need === 'slow' ? '<p>Google Drive (J:) did not answer in time. Restart Google Drive, then reopen the project, or choose the video below.</p>' : ''}
    <p>Choose the <b>Planner App</b> folder (or its <b>media</b> folder). It holds <b>${esc(seq.media?.video || 'the video')}</b>${P.sequences.length > 1 ? ' (one time for all ' + P.sequences.length + ' sequences)' : ''}.</p>
    <button type="button" class="btn primary" id="linkFolder">${need === 'allow' ? 'Allow' : need === 'slow' ? 'Try again' : 'Choose folder…'}</button> <button type="button" class="btn" id="linkFile">Choose just this video…</button></div>`;
  $('#linkFolder').onclick = async () => {
    try { if (need !== 'allow' && need !== 'slow') { const d = await window.showDirectoryPicker({ id: 'planner-folder', mode: 'read' }); await kvSet('folder:' + P.id, d); }
      const f = await findMedia(seq, true); if (f instanceof File) mount(f); else if (need !== 'allow') status('Could not find ' + (seq.media?.video || 'the video') + ' in that folder. Pick the folder that has the “media” folder in it.');
    } catch (e) { if (e?.name !== 'AbortError') status('Could not link: ' + (e?.message || e)); } };
  $('#linkFile').onclick = async () => { try { const [h] = await window.showOpenFilePicker({ id: 'planner-media', types: VIDEO_TYPES }); await kvSet('media:' + P.id + ':' + seq.id, h); mount(await h.getFile()); } catch (e) {} };
}

/* ---------- load a project / switch sequence ---------- */
async function load(data) {
  tl && tl.destroy(); tools && tools.destroy(); tl = tools = null;
  if (P && P.id !== data.id) { stockMap = null; mediaCache.clear(); }   // another project: its clips are not this one's
  P = data; P.sequences.forEach(s => { if (s.review && s.review.sent === undefined && s.review.approved) s.review.sent = keptSig(s); unsentWas[s.id] = s.review ? unsentCount(s) : 0; });
  P.sequences.forEach(s => { /* the project's frame size reaches every tab (kept out of the saved file) */
    if (P.frame) Object.defineProperty(s, '_frame', { value: P.frame, configurable: true, writable: true, enumerable: false });
    if (P.aspect) Object.defineProperty(s, '_aspect', { value: P.aspect, configurable: true, writable: true, enumerable: false }); });
  Object.keys(orig).forEach(k => delete orig[k]); brandBase = JSON.stringify(P.brand || null); closeBrand();
  P.sequences.forEach(s => { orig[s.id] = JSON.parse(JSON.stringify(s.beats)); });
  savedSig = sig();
  $('#start').hidden = true; $('#work').hidden = false; $('#renderBtn').hidden = false; $('#exportAllBtn').hidden = false; $('#exportMode').hidden = false; $('#applyAllBtn').hidden = false; $('#brandBtn').hidden = false; paintBrandBtn(); helperPing().then(helperLocate);
  Object.keys(hist).forEach(k => delete hist[k]); Object.keys(redo).forEach(k => delete redo[k]); Object.keys(last).forEach(k => delete last[k]);
  paintTitle();
  await switchSeq((P.current && P.sequences.find(s => s.id === P.current)) ? P.current : P.sequences[0].id);
  try { lastFileStamp = fh ? (await fh.getFile()).lastModified : 0; } catch (e) {}
  Object.keys(jobs).forEach(k => delete jobs[k]); firstPoll = true; pollSoon(500);
}
async function switchSeq(id) {
  const seq = P.sequences.find(s => s.id === id); if (!seq) return;
  closeDirect(); closeIdeas(); if (trying && trying.seq !== id) endTry(false);
  if (pv) pv.video.pause();
  tl && tl.destroy(); tools && tools.destroy(); tl = tools = null;
  S = seq; P.current = id;
  if (S.mirror) deriveMirror(S); else if (!(S.id in last)) last[S.id] = snap(S);
  $('#reviseBtn').disabled = $('#approveBtn').disabled = !!S.mirror; $('.side').classList.toggle('ro', !!S.mirror); paintApprove(); if (!stockMap) loadStockMap(); else paintStock();
  $('#projTitle').textContent = `${P.name || ''}${P.sequences.length > 1 ? ' · ' + (S.name || S.id.toUpperCase()) : ''}`;
  $('#projBadge').textContent = S.badge || S.version || ''; $('#projBadge').hidden = !(S.badge || S.version); paintPrev();
  $('#sendMsg').textContent = '';
  paintTabs(); paintBeats();
  const mine = S; let f;
  try { f = await withTimeout(findMedia(S, false), 8000, 'Finding the video'); } catch (e) { console.warn('[Planner] video:', e.message); f = { need: 'slow' }; }
  if (S !== mine) return;
  if (f instanceof File) mount(f); else { mount(null); showLink(S, f.need); }
}
const KEEP = Symbol('keep video');
function mount(file) {
  closeDirect();
  if (file !== KEEP) {
    if (file) $('#linkMedia').hidden = true;
    if (mediaURL) URL.revokeObjectURL(mediaURL);
    mediaURL = file ? URL.createObjectURL(file) : '';
  }
  tl && tl.destroy(); tools && tools.destroy(); tools = null;
  S.beats = JSON.parse(JSON.stringify(orig[S.id]));
  let proj = S; const tr = trying && trying.seq === S.id ? trying : null;
  if (tr) { const t = ideaBeats(orig[S.id], tr.idea); S.beats = t.beats; proj = { ...S, css: (S.css || '') + '\n' + t.css }; }
  if (!tr) applyLayers(S.beats, S.review.layers);
  paintTry();
  if (pv && pv.dispose) pv.dispose();
  { const ar = frameAR(proj), mon = $('#monitor'); mon.style.setProperty('--ar', String(ar)); document.documentElement.style.setProperty('--sar', String(ar)); mon.classList.toggle('tall', ar < 1); }
  $('#timeline').classList.toggle('full', !!S.mirror); if (S.mirror && mountFull()) return;
  pv = createPreview($('#monitor'), proj, mediaURL, { resolve: brollSrc });
  const ro = !!S.mirror;
  tl = createTimeline($('#timeline'), S, pv, { onChange: changedNow, onUndo: undo, status,
    onMedia: (k, m) => { if (!tools) return; if (k === 'move') tools.sync(); else if (k === 'select' && !ro) { tools.use('move'); tools.pick('m:' + m.id); } },
    onSelect: (keys, main) => { if (!tools || ro) return; if (keys.length) tools.use('move'); tools.selectKeys(keys, main); },
    onLayers: ro ? null : setLayerOrder, onDelete: ro ? null : deleteLayer, onAddLayer: ro ? null : addLayer, onMute: ro ? null : muteLayers, onSwap: ro ? null : setSwap, onMoreStock: ro ? null : moreStock, onStart: ro ? null : setStart, onLayout: ro ? null : setLayout, onJoin: ro ? null : joinBeats, onSplit: ro ? null : splitBeats, onBeat: id => { const c = document.querySelector(`.beat[data-id="${CSS.escape(id)}"]`); if (c) c.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, resolve: brollSrc, speaker: speakerName(), ro });
  tools = attachTools({ P: S, pv, tl, host: $('#monitor'), bar: $('#tools'), hint: $('#toolHint'), onChange: changedNow, onAddMedia: addMedia, mediaSrc, onDelete: ro ? null : deleteLayer });
  $('#tools').hidden = !!S.mirror; if (S.mirror) $('#toolHint').textContent = 'View only: this tab shows P1–P8 back to back, with every change you make in those tabs.';
  pv.video.addEventListener('loadedmetadata', () => fitFrameToVideo(pv && pv.video), { once: true });
  pv.video.addEventListener('timeupdate', markBeat); pv.video.addEventListener('seeked', markBeat);
}
/* v17.33: FULL = the P tabs played back to back by full.js, each one from its own plan, CSS, edits and video. Nothing is copied into FULL and
   nothing is rendered, so it always shows the newest version of every tab, with no Claude. View only, no layers */
let fullURLs = [];
function mountFull() {
  const parts = (S.mirror || []).map(m => P.sequences.find(s => s.id === m.seq)).filter(Boolean).map(s => { const p = { ...s, beats: JSON.parse(JSON.stringify(orig[s.id] || s.beats)) }; applyLayers(p.beats, s.review.layers); return p; });
  if (!parts.length) return false;
  fullURLs.forEach(u => URL.revokeObjectURL(u)); fullURLs = [];
  const nm = p => p.name || p.id.toUpperCase();
  pv = tl = createFull($('#monitor'), $('#timeline'), parts, { fps: P.fps, resolve: brollSrc, onTime: () => pv && markBeat(),
    srcOf: async s => { let f = null; try { f = await withTimeout(findMedia(s, false), 8000, 'Finding the video'); } catch (e) {} if (!(f instanceof File)) return ''; const u = URL.createObjectURL(f); fullURLs.push(u); return u; } });
  $('#tools').hidden = true; $('#toolHint').textContent = `View only: ${nm(parts[0])}–${nm(parts[parts.length - 1])} back to back, always the newest version of each tab. Edit a part in its own tab.`;
  return true;
}
/* ---------- layers (timeline): your order, deleted layers and new text layers, kept in review.layers ---------- */
function applyLayers(beats, L) { if (!L) return beats;
  const del = new Set(L.deleted || []), mute = new Set(L.mute || []);
  beats.forEach(b => b.els.forEach((e, i) => { if (del.has(b.id + ':' + i)) e._del = true; }));
  (L.added || []).forEach(a => { const b = beats.find(x => a.t0 >= x.t0 && a.t0 < x.t1) || beats[beats.length - 1]; if (!b) return;
    b.els.push({ _uid: a.id, in: a.t0, out: a.t1, cls: 'uLayer', pos: 'left:0;right:0;top:62%;display:flex;justify-content:center', html: `<div class="uTxt">${esc(a.text)}</div>` }); });
  /* right-click Background / Foreground: every key in L.bg sits on the other side of Richard from the plan */
  const bgx = new Set(L.bg || []);
  if (bgx.size) beats.forEach(b => b.els.forEach((e, i) => { const k = e._uid ? 'u:' + e._uid : b.id + ':' + i; if (bgx.has(k)) { e.bg = !e.bg; e._own = !!e.bg; } }));
  /* v17.17 B-roll swap (right-click a 🎞 clip): L.swap[key] = index in broll.alts (-1 = Claude's pick) */
  const sw = L.swap || {};
  if (Object.keys(sw).length) beats.forEach(b => b.els.forEach((e, i) => { const k = e._uid ? 'u:' + e._uid : b.id + ':' + i; if (e.broll && sw[k] !== undefined) e.broll = { ...e.broll, _pick: +sw[k] }; }));
  /* v17.28 the part of a stock clip you picked (double-click it): L.start[key] = seconds into the source */
  const stt = L.start || {};
  if (Object.keys(stt).length) beats.forEach(b => b.els.forEach((e, i) => { const k = b.id + ':' + i; if (e.broll && !e._uid && stt[k] !== undefined) e.broll = { ...e.broll, _at: +stt[k] }; }));
  /* Mute (Shift+E): every key in L.mute is switched the other way from the plan (off ↔ on) */
  if (mute.size) beats.forEach(b => b.els.forEach((e, i) => { const k = e._uid ? 'u:' + e._uid : b.id + ':' + i; if (mute.has(k)) e._off = !e.off; }));
  return beats; }
const cleanLayers = R => { const L = R.layers; if (!L) return; ['deleted', 'added', 'order', 'mute', 'bg'].forEach(x => { if (L[x] && !L[x].length) delete L[x]; }); ['swap', 'track', 'start'].forEach(x => { if (L[x] && !Object.keys(L[x]).length) delete L[x]; }); if (!Object.keys(L).length) delete R.layers; };
/* rebuild the preview + timeline, keeping the time, the tool and the selection */
function remount(k) { if (!S || !pv) return; const view = tl && tl.view ? tl.view() : null, t = pv.time(), m = tools && tools.mode ? tools.mode() : '';
  mount(KEEP); const go = () => pv.seek(t);
  go(); if (pv.video.readyState < 1) pv.video.addEventListener('loadedmetadata', go, { once: true });
  if (m && tools) tools.use(m); if (k) { tl.selectKey && tl.selectKey(k); if (m === 'move' && tools) tools.pick(k); } if (view && tl) tl.setView(view); }
/* drag a layer to the other side of the speaker: Background = behind him (Roto plate), Foreground = in front of him (Graphics) */
function flipBg(ks, toBg) { const L = S.review.layers ||= {}; let n = 0;
  const planBg = k => { if (k.startsWith('u:')) return false; const [bid, i] = k.split(':'); const b = (orig[S.id] || []).find(x => x.id === bid); return !!(b && b.els[+i] && b.els[+i].bg); };
  ks.filter(k => !k.startsWith('m:')).forEach(k => { const list = L.bg ||= [], i = list.indexOf(k); if (toBg !== planBg(k)) { if (i < 0) list.push(k); } else if (i >= 0) list.splice(i, 1); n++; }); return n; }
/* v17.17: right-click a 🎞 B-roll clip → pick one of its alternatives (i = index in broll.alts, -1 = back to Claude's pick) */
function setSwap(k, i) { if (!S || S.mirror || !k) return; const [bid, ix] = k.split(':'); const b = (orig[S.id] || []).find(x => x.id === bid), e = b && b.els[+ix];
  if (!e || !e.broll) return; const L = S.review.layers ||= {}; L.swap ||= {};
  if (L.start) delete L.start[k];   // another clip: its own start again
  if (i < 0) delete L.swap[k]; else L.swap[k] = i; cleanLayers(S.review); changedNow(); remount(k);
  const x = i < 0 ? e.broll : e.broll.alts[i]; status(`B-roll: ${(x && (x.name || (x.file || '').split('/').pop())) || 'clip'}${i < 0 ? " (Claude's pick)" : ''} · Ctrl+Z to undo`); }
/* v17.31: search n more stock clips like the one on the timeline (the helper reads Envato's public search page, no Claude) and add them to its options */
/* v17.32: a clip must fit the whole video, not only its own line: search from the plan's clip (never from the option that is on, that drifts away),
   add the topic of the video (brand.stock, e.g. "online business laptop"), and leave out children, school and cartoons unless the plan's clip shows them */
const STOCK_OFF = /\b(child(ren)?s?|kids?|toddlers?|bab(y|ies)|boys?|girls?|teen(s|ager|agers)?|preschool|kindergarten|elementary|school|classrooms?|crayons?|pencils?|toys?|animat(ed|ion)|cartoon|flat design|2d|icons?)\b/i;
function stockWords(x, b, topic) {   // "BURNED OUT: stressed man, papers" -> "stressed man papers online business laptop"
  const w = String(x.name || '').replace(/^[^a-z]{3,}:\s*/, '').replace(/\([^)]*\)/g, ' ').replace(/\.\w{3,4}$/, '').replace(/[\p{L}\p{N}]+['\u2019]s\b/gu, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const T = String(topic || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4), out = [];
  if (!T.length) return (w || b.text || b.title || '').slice(0, 90);
  for (const x of (w || b.text || b.title || '').toLowerCase().split(/\s+/)) {   // Envato answers a long search with an error: the key words only, about 52 letters with the topic
    if (/^(a|an|the|on|in|at|to|of|for|and|with|his|her|their|own|up)$/.test(x) || T.includes(x) || out.includes(x)) continue;
    if (out.concat(x, T).join(' ').length > 52) break; out.push(x); }
  return out.concat(T).join(' '); }
const stockFits = (x, clip) => STOCK_OFF.test(clip.name || '') || !STOCK_OFF.test(x.name || '');
async function moreStock(k, n) {
  const p0 = P, sid = S.id, [bid, ix] = k.split(':');
  const spot = () => { const b = (orig[sid] || []).find(x => x.id === bid), e = b && b.els[+ix]; return e && e.broll ? { b, B: e.broll } : null; };
  const working = () => !!hq && [hq.job, ...(hq.queue || [])].some(j => j && /^(running|queued)$/.test(j.state) && [seqName().toLowerCase(), 'all'].includes(String(j.seq).toLowerCase()));
  const at = spot(); if (!at) throw new Error('This is not a stock clip');
  if (!fh) throw new Error('Save the project file first');
  if (working()) throw new Error(`Claude is working on ${seqName()}. Try again when it is done`);
  if (!(helper && helper.stockSearch)) await helperPing();
  if (!helper) throw new Error('The Planner Helper is not running on this computer');
  if (!helper.stockSearch) throw new Error('This needs Planner Helper 1.8+. Run the helper setup again');
  const { b, B } = at, all = [B, ...(B.alts || [])], fr = P.frame || {};
  const r = await hfetch('/stocksearch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: stockWords(B, b, (P.brand || {}).stock), n: Math.min(20, n + 8), tall: +fr.h > +fr.w, skip: all.map(x => stockIdOf(x.url, x.file)).filter(Boolean) }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); j.items = j.items.filter(x => stockFits(x, B)).slice(0, n); if (!j.items.length) return [];
  const changed = new Error('This part changed while searching. Try again');
  if (P !== p0 || S.id !== sid || working()) throw changed;
  const cur = await mergeDisk(), now = spot();   // Claude may have saved this part since we read it
  if (!now || now.B.file !== B.file) { if (cur) await switchSeq(sid); throw changed; }
  const old = now.B.alts; now.B.alts = (old || []).concat(j.items);
  if (!await save(undefined, new Set([sid]))) { now.B.alts = old; throw new Error('Could not save the new clips'); }
  if (cur) await switchSeq(sid);
  return JSON.parse(JSON.stringify(j.items)); }
/* v17.28: the stock clip window (double-click a 🎞 clip): at = seconds into the source where the clip starts, null = the plan's own start */
function setStart(k, at) { if (!S || S.mirror || !k) return; const L = S.review.layers ||= {}; L.start ||= {};
  if (at === null) delete L.start[k]; else L.start[k] = at; cleanLayers(S.review); changedNow(); remount(k);
  status((at === null ? "Stock clip: the plan's part again" : `Stock clip now starts at ${at.toFixed(2)} s of the source`) + ' · Ctrl+Z to undo'); }
/* v17.26 Join beats (timeline): seq.joins groups neighbours into one beat; its note, pick and 📎 live on the first beat's id */
const keepJoins = (old, nu) => { const a = JSON.stringify((old && old.joins) || []), b = JSON.stringify(nu.joins || []); if (a === b || nu.mirror) return false; if (a === '[]') delete nu.joins; else nu.joins = JSON.parse(a); return true; };
const repaintJoins = () => { tl && tl.redraw(); paintBeats(); tools && tools.sync && tools.sync(); };
function joinBeats(ids) { if (!S || S.mirror || !ids || ids.length < 2) return; const R = S.review, a = ids[0];
  S.joins = (S.joins || []).filter(j => !j.some(x => ids.includes(x))).concat([ids]);
  const note = ids.map(x => (R.notes[x] || '').trim()).filter(Boolean).join('\n'), pick = ids.map(x => R.picks[x]).find(Boolean);
  ids.forEach(x => { delete R.notes[x]; delete R.picks[x]; }); if (note) R.notes[a] = note; if (pick) R.picks[a] = pick;
  if (R.refs) { const all = ids.flatMap(x => R.refs['beat:' + x] || []); ids.forEach(x => delete R.refs['beat:' + x]); if (all.length) R.refs['beat:' + a] = all; }
  changedNow(); repaintJoins(); status(`${ids.join(' + ')} joined into one beat · Ctrl+Z to undo`); }
function splitBeats(id) { if (!S || S.mirror) return; const j = (S.joins || []).find(x => x.includes(id)); if (!j) return;
  S.joins = S.joins.filter(x => x !== j); if (!S.joins.length) delete S.joins;
  changedNow(); repaintJoins(); status(`Split back into ${j.join(', ')} · Ctrl+Z to undo`); }
const joinedTo = (s, id) => { const g = joinGroups(orig[s.id] || [], s.joins).find(x => x.ids.includes(id)); return g && g.ids.length > 1 ? g : null; };
function joinText(s) { const G = joinGroups(orig[s.id] || [], s.joins).filter(g => g.ids.length > 1); if (!G.length) return [];
  return ['Joined beats (I made each of these ONE beat: one idea, one continuous design over its whole time; the pick and note on its first beat are for all of it): ' + G.map(g => `${g.ids.join(' + ')} = ${g.t0.toFixed(2)}–${(+g.t1).toFixed(2)} s`).join('; ') + '. Keep the beat ids, their t0 / t1, cut and scene, and the "joins" field as they are.']; }
/* v17.27: clips dragged to another track: their tracks, the layer order when it changed, and the side of the speaker (times are already in S.timeline) */
function setLayout(o, k, msg) { if (!S || S.mirror) return; const L = S.review.layers ||= {};
  (o.bg || []).forEach(([key, toBg]) => flipBg([key], toBg)); L.track = o.track; if (o.order) L.order = o.order;
  cleanLayers(S.review); changedNow(); remount(k); status(msg || 'Layer moved · Ctrl+Z to undo'); }
function setLayerOrder(order, k) { if (!S || S.mirror) return; (S.review.layers ||= {}).order = order; changedNow(); remount(k); status('Layer moved · Ctrl+Z to undo'); }
function deleteLayer(ks) { if (!S || S.mirror || !ks) return; const R = S.review; ks = [].concat(ks); let n = 0;
  ks.forEach(k => {
    if (k.startsWith('m:')) { const i = (R.media || []).findIndex(x => 'm:' + x.id === k); if (i >= 0) { R.media.splice(i, 1); n++; } return; }
    const L = R.layers ||= {};
    if (k.startsWith('u:')) L.added = (L.added || []).filter(a => 'u:' + a.id !== k); else { L.deleted ||= []; if (!L.deleted.includes(k)) L.deleted.push(k); }
    delete S.timeline[k]; if (R.moves) delete R.moves[k]; if (L.order) L.order = L.order.filter(x => x !== k); if (L.track) delete L.track[k]; if (L.start) delete L.start[k]; n++; });
  cleanLayers(R); changedNow(); remount(); status((n > 1 ? n + ' layers' : 'Layer') + ' deleted · Ctrl+Z to undo'); }
function addLayer(kind, text, t) { if (!S || S.mirror) return;
  if (kind === 'media') { $('#tools .addMedia')?.click(); return; }
  t = Math.max(0, Math.min(S.duration - 0.2, +t || 0)); const id = 't' + Date.now().toString(36);
  ((S.review.layers ||= {}).added ||= []).push({ id, text, t0: +t.toFixed(3), t1: +Math.min(S.duration, t + 2).toFixed(3) });
  changedNow(); if (tools) tools.use('move'); remount('u:' + id); status('Text layer added · drag it, resize it, trim it on the timeline'); }
function muteLayers(ks) { if (!S || S.mirror || !ks || !ks.length) return; const R = S.review; let nowOff = null;
  const elOf = k => { if (k.startsWith('u:')) { for (const b of S.beats) { const e = b.els.find(x => 'u:' + x._uid === k); if (e) return e; } return null; } const [bid, i] = k.split(':'); const b = S.beats.find(x => x.id === bid); return b && b.els[+i]; };
  ks.forEach(k => {
    if (k.startsWith('m:')) { const m = (R.media || []).find(x => 'm:' + x.id === k); if (!m) return; m.off = !m.off; if (!m.off) delete m.off; if (nowOff === null) nowOff = !!m.off; return; }
    const e = elOf(k), wasOff = e ? (e._off !== undefined ? !!e._off : !!e.off) : false; if (nowOff === null) nowOff = !wasOff;
    const L = R.layers ||= {}; L.mute ||= []; const i = L.mute.indexOf(k); if (i >= 0) L.mute.splice(i, 1); else L.mute.push(k); });
  cleanLayers(R); changedNow(); remount(ks[0]); status((ks.length > 1 ? ks.length + ' layers ' : 'Layer ') + (nowOff ? 'muted (off)' : 'on again') + ' · Shift+E to switch back'); }
const plainLabel = e => { if (e.broll) return 'B-roll ' + (e.broll.name || (e.broll.file || '').split('/').pop()); if (e.three) return '3D ' + (e.three.scene || 'scene') + ((e.three.opts || {}).half ? ' ' + e.three.opts.half : ''); const t = document.createElement('div'); t.innerHTML = e.html || ''; t.querySelectorAll('[aria-hidden="true"],style,script,svg').forEach(x => x.remove()); const s2 = (t.textContent || '').replace(/\s+/g, ' ').trim(); return s2 ? s2.slice(0, 40) : 'graphic ' + ((e.cls || '').split(' ')[0] || ''); };
function layersText(s) { const L = s.review.layers; if (!L) return []; const out = [], base = orig[s.id] || [], del = L.deleted || [];
  const elAt = k => { const [bid, i] = k.split(':'); const b = base.find(x => x.id === bid); return b && b.els[+i]; };
  const added = k => (L.added || []).find(x => 'u:' + x.id === k);
  const name = k => k.startsWith('u:') ? `my text “${(added(k) || {}).text || ''}”` : `${k.split(':')[0]} el#${k.split(':')[1]} “${elAt(k) ? plainLabel(elAt(k)) : '?'}”`;
  if (del.length) out.push('Deleted layers (remove them from the plan): ' + del.map(name).join('; '));
  (L.added || []).forEach(a => { const k = 'u:' + a.id, tm = (s.timeline || {})[k], mv = (s.review.moves || {})[k];
    out.push(`My new text layer “${a.text}”: show ${(tm ? +tm.in : a.t0).toFixed(2)}–${(tm ? +tm.out : a.t1).toFixed(2)} s, centered across the frame at 62% height${mv ? `, then moved x${mv.x >= 0 ? '+' : ''}${mv.x} y${mv.y >= 0 ? '+' : ''}${mv.y} (cqw of frame width)${Math.abs((mv.s || 1) - 1) > .001 ? ', size ' + Math.round(mv.s * 100) + '%' : ''}` : ''}. Build it in the brand text style at exactly that place and time.`); });
  if ((L.mute || []).length) { const isOffInPlan = k => { const e = elAt(k); return !!(e && e.off); };
    const off = L.mute.filter(k => !isOffInPlan(k)), on = L.mute.filter(isOffInPlan);
    if (off.length) out.push('Muted layers (Shift+E): keep them in the plan but switched off (set off: true on the element; never render them): ' + off.map(name).join('; '));
    if (on.length) out.push('Unmuted layers: switch them back on (remove off from the element): ' + on.map(name).join('; ')); }
  if ((L.bg || []).length) { const pb = k => { const e = elAt(k); return !!(e && e.bg); };
    const toB = L.bg.filter(k => !pb(k)), toF = L.bg.filter(pb);
    if (toB.length) out.push('Set to Background (behind Richard: set bg: true on the element, render it in the Roto plate / scene layer): ' + toB.map(name).join('; '));
    if (toF.length) out.push('Set to Foreground (in front of Richard: remove bg from the element, render it in the Graphics layer): ' + toF.map(name).join('; ')); }
  Object.entries(L.swap || {}).forEach(([k, i]) => { const e = elAt(k); if (!e || !e.broll) return; const B = e.broll, x = i < 0 ? B : (B.alts || [])[i]; if (!x) return;
    out.push(`B-roll swap ${k}: use “${x.name || x.file}” (${x.file}${x.src ? ', ' + x.src : ''}${x.url ? ', ' + x.url : ''}) instead of “${B.name || B.file}”. Make it the main broll (file/name/src/url/at) and keep “${B.name || B.file}” in alts.`); });
  Object.entries(L.start || {}).forEach(([k, at]) => { const e = elAt(k); if (e && e.broll && !del.includes(k)) out.push(`Stock clip part ${k}: start the source of “${plainLabel(e)}” at exactly ${(+at).toFixed(3)} s (set broll.at of the clip in use, after any swap above; its time on the timeline stays).`); });
  if ((L.order || []).length) out.push('Layer order I set (back → front, keep exactly; later = in front): ' + L.order.filter(k => !del.includes(k) && (!k.startsWith('u:') || added(k))).map(name).join(' · '));
  return out; }

function markBeat() { const t = pv.time(); document.querySelectorAll('.beat').forEach(c => c.classList.toggle('live', t >= +c.dataset.t0 && t < +c.dataset.t1)); }

/* ---------- sequence tabs ---------- */
function paintTabs() {
  const bar = $('#seqTabs'); if (!P) { bar.hidden = true; paintJobBar(); return; } bar.hidden = false;
  const html = P.sequences.map(s => { const r = s.review, n = s.mirror ? 0 : unsentCount(s);
    return `<button type="button" class="seqTab${s === S ? ' cur' : ''}${r.approved ? ' appr' : ''}" data-seq="${esc(s.id)}" title="${esc(s.label || '')}"><b>${esc(s.name || s.id.toUpperCase())}${r.approved ? ' <i class="ok">✓</i>' : ''}</b><span>${esc(s.label || '')}</span>${n ? '<i class="edits" title="Has changes Claude has not got yet (Revise / Export / Direct)"></i>' : ''}</button>`; }).join('');
  const pend = Object.values(jobs).filter(j => j.state !== 'done' && !P.sequences.some(s => (s.name || '').toLowerCase() === j.seq.toLowerCase())).map(j =>
    `<div class="seqTab pend" title="${esc(j.step || '')}"><b>${esc(j.seq)}</b><span>being made…</span></div>`).join('');
  const all = html + pend + `<button type="button" class="seqTab newSeq" data-new="1" title="Ask Claude to plan a new sequence"><b>＋ New</b><span>ask Claude</span></button>`;
  if (bar._h !== all) { bar.innerHTML = all; bar._h = all; }
  paintJobBar();
}
/* one progress bar for everything Claude is working on (next to Apply all changes) */
function paintJobBar() {
  const jb = $('#jobBar'); if (!jb) return;
  const hcur = hq && hq.job && hq.job.state === 'running' ? hq.job : null;
  if (P && hq && (hcur || hq.queue.length)) {   // the helper's queue knows exactly what runs now and what waits
    const lp = hcur ? Math.round(+hcur.pct || 0) : 0, n = hq.queue.length;
    jb.hidden = false; jb.className = 'jobBar'; jb.querySelector('i').style.width = Math.max(3, lp) + '%';
    jb.querySelector('span').textContent = hcur ? `${hcur.seq === 'all' ? 'All' : hcur.seq} · ${kindName(hcur.kind)} · ${hcur.step || ''} · ${lp}%${n ? ` · +${n} in line` : ''}` : `Starting the next one… · ${n} in line`;
    jb.title = 'Click to see the progress and the queue'; return;
  }
  const act = Object.values(jobs).filter(j => j.state !== 'done' || j._fresh);
  if (!P || !act.length) { jb.hidden = true; return; }
  const pct = Math.round(act.reduce((a, j) => a + Math.max(0, Math.min(100, +j.pct || 0)), 0) / act.length);
  const err = act.find(j => j.state === 'error'), busy = act.filter(j => j.state !== 'done'), done = !busy.length;
  const lead = err || busy.find(j => j.state === 'working') || busy[0] || act[0];
  const names = act.map(j => j.seq).join(', ');
  jb.hidden = false; jb.className = 'jobBar' + (err ? ' err' : done ? ' done' : '');
  jb.querySelector('i').style.width = (done ? 100 : pct) + '%';
  const waiting = busy.filter(j => j.state === 'waiting' && j !== lead).length, lp = Math.round(+lead.pct || 0);
  jb.querySelector('span').textContent = err ? `Problem: ${err.step || ''}` : done ? `Done ✓ ${names}` : `${lead.seq} · ${lead.step || 'Waiting…'} · ${lp}%${waiting ? ` · +${waiting} in line` : ''}`;
  jb.querySelector('i').style.width = (done ? 100 : Math.max(3, lp)) + '%';
  jb.title = act.map(j => `${j.seq}: ${j.step || ''} ${j.state === 'done' ? '✓' : (+j.pct || 0) + '%'}`).join('\n');
}
$('#seqTabs').onclick = e => { if (e.target.closest('[data-new]')) { newSeqDialog(); return; } const b = e.target.closest('[data-seq]'); if (b && P && b.dataset.seq !== S.id) switchSeq(b.dataset.seq); };


/* ---------- Claude Code on this computer (Planner Helper: helper/setup.ps1 on Windows, helper/setup-mac.sh on Mac) ---------- */
const HELPER = 'http://127.0.0.1:47321';
const IS_MAC = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
const SETUP_CMD = IS_MAC ? 'curl -fsSL https://raw.githubusercontent.com/rcz18/planner-app/main/helper/setup-mac.sh | bash'
  : 'irm https://raw.githubusercontent.com/rcz18/planner-app/main/helper/setup.ps1 | iex';
let helper = null, helperJobT = null;
const hfetch = (p, o = {}) => fetch(HELPER + p, { cache: 'no-store', targetAddressSpace: 'loopback', ...o });
async function helperPing() {
  const was = !!(helper && helper.claude);
  try { const r = await hfetch('/status'); helper = r.ok ? await r.json() : null; } catch (e) { helper = null; }
  if (helper && helper.queue && !hqT) watchQueue();
  if (!was && helper && helper.claude) helperLocate();   // just connected: find the open project right away
  paintHelper(); return helper;
}
/* every project connects by itself: as soon as one is opened (or the helper comes up), the helper finds its file in the background,
   so Revise / Apply go straight to Claude Code instead of the chat. Checked again every 20 s while the helper is not running. */
let locState = null, locKey = '', locT = null;
async function helperLocate() {
  clearTimeout(locT);
  if (!P || !fh || !(helper && helper.claude && helper.locate)) { locState = null; paintHelper(); return; }
  const key = fh.name + '|' + P.id; if (key !== locKey) { locKey = key; locState = 'finding'; paintHelper(); }
  try { const r = await hfetch('/locate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: fh.name, project: P.id }) });
    const j = await r.json(); if (key !== locKey) return; locState = j.state || null; helper.found = j.file || null; helper.roots = j.roots || helper.roots;
    if (locState === 'found' && !stockMap) loadStockMap().then(() => { if (S && stockState(S).ready) remount(); });
  } catch (e) { locState = null; }
  paintHelper();
  if (locState === 'finding') locT = setTimeout(helperLocate, 3000);
}
setInterval(() => { if (P && !(helper && helper.claude)) helperPing(); }, 20000);
function paintHelper() {
  const b = $('#ccBadge'); if (!b) return; const on = !!(helper && helper.claude);
  b.hidden = !P; b.className = 'ccBadge' + (on ? ' on' : '') + (helperOld() ? ' old' : '');
  const lost = on && locState === 'missing', finding = on && locState === 'finding';
  if (lost) b.className += ' old';
  b.textContent = on ? (helper.busy ? '● Claude Code · working' : helperOld() ? '● Claude Code · update' : lost ? '⚠ Claude Code · project not found' : finding ? '● Claude Code · finding project…' : '● Claude Code') : '○ Claude chat';
  b.title = helperOld() ? `Planner Helper ${helper.helper} is old: it can't find projects outside its folder by itself or use the model and effort you pick beside Revise. Click to copy the update command.`
    : lost ? `Claude Code could not find "${fh && fh.name}" in ${(helper.roots || [helper.root]).join(' or ')}. Requests for this project go to the Claude chat. Move the project into one of those folders, or click to copy the setup command and pick its folder.`
    : finding ? 'Claude Code is finding this project on your computer (only the first time for each project).'
    : on ? `Claude Code on this computer does your requests (Planner Helper ${helper.helper}). Projects folder: ${helper.root}`
    : helper ? 'The Planner Helper is running but Claude Code is not installed. Click to copy the setup command again.'
    : 'Requests are copied for the Claude chat. Click to copy the setup command that lets Claude Code on this computer do them.';
}
/* Revise: which Claude does it. Claude Code on this computer runs with this model and effort (Planner Helper 1.3+); remembered on this computer */
const CC_MODELS = { 'claude-opus-5-6': 'Opus 5.6', 'claude-opus-5-5': 'Opus 5.5', 'claude-fable-5-2': 'Fable 5.2', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5' };
const CC_EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' };
const CC_MIN = '1.4.0';
const ccGet = (k, list, def) => { let v = null; try { v = localStorage.getItem(k); } catch (e) {} return v && list[v] ? v : def; };
const ccSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
$('#ccModel').value = ccGet('planner.ccModel', CC_MODELS, 'claude-sonnet-5-5');
$('#ccEffort').value = ccGet('planner.ccEffort', CC_EFFORTS, 'low');
$('#ccModel').onchange = () => ccSet('planner.ccModel', $('#ccModel').value);
$('#ccEffort').onchange = () => ccSet('planner.ccEffort', $('#ccEffort').value);
const ccChoice = () => ({ model: $('#ccModel').value, effort: $('#ccEffort').value });
const ccLabel = c => `${CC_MODELS[c.model] || c.model} · ${CC_EFFORTS[c.effort] || c.effort}`;
const verAtLeast = (v, min) => { const a = String(v || '0').split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); return true; };
const helperOld = () => !!(helper && helper.claude && !verAtLeast(helper.helper, CC_MIN));
/* send a saved request: straight to Claude Code when the helper runs, otherwise copy it for the Claude chat */
async function dispatch(line, names, cc) {
  const local = !!(cc && cc.local), ready = h => !!(h && (local ? h.localExport : h.claude));
  if (ready(helper) || ready(await helperPing())) {
    try {
      const r = await hfetch('/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: fh.name, project: P.id, command: line, request: lastRequest, ...(cc || {}) }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      names.forEach(n => { const k = n.toLowerCase(); jobs[k] = { ...(jobs[k] || { seq: n }), seq: n, pct: 0, state: 'waiting', step: j.position > 1 ? `In line #${j.position}` : 'Starting…', hid: j.id, since: new Date().toISOString() }; });
      watchQueue(); return 'code';
    } catch (e) { if (local) { status('Local export: ' + e.message); return 'nolocal'; } status('Claude Code: ' + e.message + ' (copied for the chat instead)'); }
  }
  if (local) return 'nolocal';
  try { await navigator.clipboard.writeText(line); return 'copied'; } catch (e) { return 'type'; }
}
function sentText(mode, line, extra = '', cc = null) {
  if (mode === 'code') return `Claude Code${cc ? ' (' + esc(ccLabel(cc)) + ')' : ''} is on it ✓ ${extra} Watch the progress bar at the top; the tab updates by itself.`
    + (cc && helper && helper.claude && !verAtLeast(helper.helper, '1.3.0') ? `<br>⚠ Your Planner Helper (${esc(helper.helper)}) is old, so it used its own model and effort. Click the yellow <b>● Claude Code · update</b> badge at the top to update it.` : '');
  return (mode === 'copied' ? 'Now paste in the Claude chat (' + (IS_MAC ? 'Cmd+V' : 'Ctrl+V') + ') and send.' : 'Now type in the Claude chat: <b>' + esc(line) + '</b>') + ' ' + extra
    + (cc ? ` In the chat, pick <b>${esc(CC_MODELS[cc.model] || cc.model)}</b> and effort <b>${esc(CC_EFFORTS[cc.effort] || cc.effort)}</b> first.` : '');
}
/* ---------- the helper's queue: one request after another, a sound when each is done ---------- */
let hq = null, hqT = null, doneSeen = null, hadWork = false, progWin = null;
async function fetchQueue() { try { const r = await hfetch('/queue'); if (!r.ok) return null; const d = await r.json(); return d && d.history ? d : null; } catch (e) { return null; } }
function watchQueue() { clearTimeout(hqT); hqT = setTimeout(tickQueue, 600); }
async function tickQueue() {
  const d = await fetchQueue(); hq = d;
  if (!d) { hqT = setTimeout(tickQueue, 5000); return; }
  if (!doneSeen) doneSeen = new Set(d.history.map(h => h.id));
  const cur = d.job && d.job.state === 'running' ? d.job : null, label = j => (j.seq === 'all' ? 'All' : j.seq);
  const touch = (j, o) => { const k = String(label(j)).toLowerCase(); jobs[k] = { ...(jobs[k] || {}), seq: label(j), hid: j.id, ...o }; };
  if (cur) { hadWork = true; touch(cur, { state: 'working', pct: cur.pct, step: `${kindName(cur.kind)} · ${cur.step || ''}`, since: cur.started }); }
  d.queue.forEach((j, i) => { hadWork = true; touch(j, { state: 'waiting', pct: 0, step: `${kindName(j.kind)} · in line #${i + (cur ? 2 : 1)}`, since: j.queuedAt }); });
  let newDone = false;
  for (const h of d.history) { if (doneSeen.has(h.id)) continue; doneSeen.add(h.id);
    if (h.state === 'cancelled') { const k = String(label(h)).toLowerCase(); if (jobs[k] && jobs[k].hid === h.id) delete jobs[k]; continue; }
    newDone = true; const ok = h.state === 'done';
    touch(h, ok ? { state: 'done', pct: 100, step: 'Done', at: h.ended, _fresh: true, _doneAt: Date.now() } : { state: 'error', step: h.step });
    ok ? sound.ding() : sound.err();
    if (h.result && h.result.text) status('Claude Code: ' + h.result.text.split('\n')[0].slice(0, 160)); }
  if (newDone && fh) { lastFileStamp = 0; try { await pullNewSequences(); } catch (e) {} }
  const busy = !!cur || d.queue.length > 0;
  if (!busy && hadWork && newDone) { hadWork = false; setTimeout(() => sound.all(), 700); }
  paintTabs();
  hqT = setTimeout(tickQueue, busy ? 1500 : 6000);
}
$('#jobBar').onclick = () => { if (progWin) return;
  progWin = openProgress({ get: () => hq, jobsFallback: () => Object.values(jobs),
    cancel: async id => { try { await hfetch('/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); } catch (e) {} tickQueue(); },
    stop: async () => { try { await hfetch('/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (e) {} tickQueue(); },
    onClose: () => { progWin = null; } }); };

/* ---------- progress from Claude: Claude writes "Planner App/planner-status.json" while it works ---------- */
const jobs = {};             // seq name (lower case) → { seq, pct, step, state }
let pollT = null, lastFileStamp = 0, firstPoll = true;
function pollSoon(ms = 1500) { clearTimeout(pollT); pollT = setTimeout(poll, ms); }
async function poll() {
  if (!P) return;
  try {
    const dir = await kvGet('folder:' + P.id);
    if (dir && (await dir.queryPermission({ mode: 'read' })) === 'granted') {
      const f = await fileFromFolder(dir, 'Planner App/planner-status.json');
      if (f) { const st = JSON.parse(await f.text()); (st.jobs || []).filter(j => !j.project || j.project === P.id).forEach(j => { const k = String(j.seq).toLowerCase(), was = jobs[k];
        /* a job we asked for (waiting) must not be closed by an old "done" line from an earlier request */
        if (was && was.state === 'waiting' && j.state === 'done' && (!j.at || j.at < was.since)) return;
        if (j.state === 'done' && !firstPoll && (!was || was.state !== 'done')) { j._fresh = true; j._doneAt = Date.now(); }
        jobs[k] = { ...was, ...j }; }); }
    }
    firstPoll = false;
    Object.values(jobs).forEach(j => { if (j._fresh && Date.now() - j._doneAt > 12000) j._fresh = false; });
  } catch (e) {}
  if (fh) { try { await pullNewSequences(); } catch (e) {} }   // v17.29: also when the file changed without a job from here
  paintTabs();
  const busy = Object.values(jobs).some(j => (j.state !== 'done' && j.state !== 'error') || j._fresh);
  pollSoon(busy ? 2000 : 5000);
}
/* add sequences Claude put in the file, without touching your unsaved edits */
/* v17.29: a job that ended in the last 3 minutes may replace its own tab (you sent it) and plays it. Any other change of the file
   comes in quietly: only tabs without unsent notes or edits, you stay on your tab and time, and it waits while you play or type */
const jobDone = s => { const j = jobs[(s.name || s.id).toLowerCase()]; return !!j && j.state === 'done' && Date.now() - (j._doneAt || 0) < 180000; };
const handsOn = () => (pv && !pv.video.paused) || !!trying || !!document.querySelector('dialog[open]') || /^(TEXTAREA|INPUT|SELECT)$/.test((document.activeElement || {}).tagName || '');
async function pullNewSequences() {
  const f = await fh.getFile(); if (f.lastModified === lastFileStamp) return;
  if (!P.sequences.some(jobDone) && handsOn()) return;   // looked at again on the next check
  const data = normalize(JSON.parse(await f.text())); if (!data) return; lastFileStamp = f.lastModified;
  const wasDirty = dirty();
  { const was = dirty(); if (takeBrand(data)) { if (!was) savedSig = sig(); status('Brand updated ✓'); } }
  const added = data.sequences.filter(s => !P.sequences.some(x => x.id === s.id));
  const key = s => JSON.stringify([s.version, s.badge, s.beats, s.css, s.media, s.suggest || null, s.ideas || null, s.mirror || null]);
  const done = jobDone;
  const updated = data.sequences.filter(s => { const x = P.sequences.find(y => y.id === s.id); return x && (done(s) || x.mirror || s.mirror || !unsentCount(x)) && key({ ...x, beats: orig[x.id] }) !== key(s); });
  let joinsNew = false;   // joins you have not saved yet stay "not saved"
  updated.forEach(s => { const i = P.sequences.findIndex(x => x.id === s.id); if (keepJoins(P.sequences[i], s)) joinsNew = true; orig[s.id] = JSON.parse(JSON.stringify(s.beats)); P.sequences[i] = s; settle(s); delete last[s.id]; delete hist[s.id]; delete redo[s.id]; });
  const ik = pendingIdeas && updated.find(s => s.id === pendingIdeas);
  if (ik) { pendingIdeas = null; savedSig = sig(); await switchSeq(ik.id); setTimeout(() => startIdeas(), 300);
    const n = ik.name || ik.id.toUpperCase(); status(`4 suggestions for ${n} are ready ✓`); $('#sendMsg').innerHTML = `<b>4 suggestions for ${esc(n)}</b> are ready ✓`; }
  const lk = !ik && pendingLook && updated.find(s => s.id === pendingLook.seq);
  if (ik) {} else if (lk) { const want = pendingLook; pendingLook = null; savedSig = sig(); await switchSeq(lk.id); const b = orig[lk.id].find(x => x.id === want.beat);
    if (b) setTimeout(() => startDirect(b.id), 300);
    const n = lk.name || lk.id.toUpperCase(); status(`Looks for ${n} ${want.beat} are ready ✓`); $('#sendMsg').innerHTML = `<b>Looks for ${esc(n)} ${esc(want.beat)}</b> are ready ✓`; }
  else if (updated.length && !updated.some(done)) {
    if (!wasDirty && !joinsNew) savedSig = sig();
    const parts = updated.filter(s => !s.mirror);
    if (parts.some(s => s.id === S.id) || (S.mirror && parts.length)) { const t = pv ? pv.time() : 0; await switchSeq(S.id); setTimeout(() => { try { tl && tl.seek(t); } catch (e) {} }, 400); }
    if (parts.length) { paintTabs(); status(parts.map(s => `${s.name || s.id.toUpperCase()} ${s.version || ''}`.trim()).join(', ') + ' updated from the file ✓'); } }
  else if (updated.length) { savedSig = joinsNew ? '' : sig(); const u = updated.find(s => s.id === S.id) || updated[0];
    await switchSeq(u.id); setTimeout(() => pv && pv.playFrom(0), 400);
    const n = u.name || u.id.toUpperCase(); status(`${n} ${u.version || ''} is ready ✓`);
    $('#sendMsg').innerHTML = `<b>${esc(n)} ${esc(u.version || '')}</b> is ready ✓ playing it now.`; }
  if (!added.length) return;
  added.forEach(s => { orig[s.id] = JSON.parse(JSON.stringify(s.beats)); P.sequences.push(s); });
  if (!wasDirty) savedSig = sig();   // the new tabs come from the file, so they are not unsaved changes
  paintTabs();
  const n = added.map(s => s.name || s.id.toUpperCase()).join(', ');
  status(n + ' is ready ✓'); $('#sendMsg').innerHTML = `<b>${esc(n)}</b> is ready ✓ <button type="button" class="btn" id="openNew">Open ${esc(added[0].name || added[0].id)}</button>`;
  $('#openNew').onclick = () => switchSeq(added[0].id);
}

/* ---------- ask Claude for a new sequence (e.g. H14) ---------- */
function newSeqDialog() {
  const d = $('#newDlg'); const nums = P.sequences.map(s => +((s.name || '').match(/^H(\d+)$/i) || [])[1] || 0).concat(Object.values(jobs).map(j => +(j.seq.match(/^H(\d+)$/i) || [])[1] || 0)); const next = 'H' + (Math.max(0, ...nums) + 1);
  d.querySelector('[name=sname]').value = /^H\d+$/.test(S?.name || '') ? next : ''; d.querySelector('[name=snote]').value = '';
  wireMic(d.querySelector('.mic'), d.querySelector('[name=snote]'));
  d.querySelector('.no').onclick = () => d.close();
  d.querySelector('.yes').onclick = async () => {
    const name = d.querySelector('[name=sname]').value.trim(); if (!name) return;
    const note = d.querySelector('[name=snote]').value.trim(); d.close();
    const ok = await save({ kind: 'new', sequence: name, at: new Date().toISOString(), summary: `New sequence ${name} for ${P.name}. ${note ? 'Notes: ' + note : ''}`.trim() });
    if (!ok) return;
    const line = `/planner new ${name}`;
    jobs[name.toLowerCase()] = { seq: name, pct: 0, step: 'Waiting for Claude', state: 'waiting', since: new Date().toISOString() };
    const mode = await dispatch(line, [name]);
    $('#sendMsg').innerHTML = `Request for <b>${esc(name)}</b> saved in <b>${esc(fh.name)}</b> ✓ ` + sentText(mode, line, 'The new tab opens by itself when it’s ready.');
    status(mode === 'code' ? 'Claude Code is making ' + name : 'Request saved: paste it in the Claude chat');
    if (mode !== 'code') jobs[name.toLowerCase()].step = 'Paste the line in the Claude chat';
    paintTabs(); pollSoon();
  };
  d.showModal();
}

/* ---------- Direct: screenshots + drawings + comments for a whole beat, and Claude's looks ---------- */
let direct = null, pendingLook = null;
function paintDirectBtn() { const btn = $('#directBtn'); if (!btn || !S) return; const d = S.review.direct || {}, n = (d.shots || []).length;
  btn.disabled = !!S.mirror; btn.textContent = `🎬 Direct ${S.name || S.id.toUpperCase()}` + (n ? ` · ${n}` : (d.note || '').trim() ? ' ✓' : ''); }
function closeDirect() { if (direct) { const d = direct; direct = null; d.close(); } }
function startDirect(lookBeat) {
  if (!S || S.mirror || !pv) return; closeDirect();
  $('.side').classList.add('directing');
  direct = openDirect({ S, beats: orig[S.id], lookBeat, pv, tools, mediaURL, pane: $('#directPane'), monBox: $('.monitor'), monitor: $('#monitor'),
    seek: t => tl ? tl.seek(t) : pv.seek(t), status,
    onChange: () => { changedNow(); },
    onSend: () => { closeDirect(); send('revise'); },
    onAskLooks: askLooks,
    busy: bid => { const j = jobs[seqName().toLowerCase()]; return !!(pendingLook && pendingLook.seq === S.id && pendingLook.beat === bid && j && j.state !== 'done' && j.state !== 'error'); },
    saveImage, loadImage: rel => mediaSrc({ id: rel, file: rel }),
    onClose: () => { $('.side').classList.remove('directing'); direct = null; paintBeats(); } });
}
$('#directBtn').onclick = () => startDirect();

/* ---------- ▶ Try a suggestion in the live preview (nothing is saved), then Apply it or go back ---------- */
let trying = null, trySnap = null;
function paintTry() { const b = $('#tryBar'); if (!b) return; const on = !!(trying && S && trying.seq === S.id);
  b.hidden = !on; if (on) b.querySelector('b').textContent = `Trying suggestion ${trying.idea.id} · ${trying.idea.title || ''}`; }
function tryIdea(it) { if (!S) return; closeIdeas(); if (!trying) trySnap = snap(S); trying = { seq: S.id, idea: it }; mount(KEEP);
  setTimeout(() => { const sh = (it.shots || [])[0]; pv && pv.playFrom(sh != null ? Math.max(0, +sh - 1.5) : 0); }, 400);
  status(`Trying ${it.id} “${it.title || ''}”: nothing is saved until you press Apply`); }
function endTry(remount = true) { if (!trying) return; const sid = trying.seq; trying = null;
  if (S && S.id === sid && trySnap) restore(trySnap); trySnap = null; paintTry(); if (remount && S && S.id === sid) mount(KEEP); }
$('#tryBack').onclick = () => { endTry(); status('Back to the original ✓'); };
$('#tryApply').onclick = () => { if (!trying) return; const id = trying.idea.id; endTry(); S.review.idea = id; changedNow(); send('revise'); };
$('#tryMore').onclick = () => { endTry(); startIdeas(); };

/* ---------- ↩ previous version: the app keeps the last 5 versions of each part ---------- */
function remember(list) { const at = new Date().toISOString();
  list.forEach(s => { if (s.mirror) return; const v = { version: s.version || '', badge: s.badge || '', beats: JSON.parse(JSON.stringify(orig[s.id] || s.beats)), css: s.css || '', at };
    const h = (s.history || []).filter(x => x.version !== v.version || x.badge !== v.badge); s.history = [v].concat(h).slice(0, 5); }); }
function paintPrev() { const b = $('#prevBtn'); if (!b || !S) return; const p = (S.history || [])[0]; b.hidden = !p || !!S.mirror; if (p) { b.textContent = `↩ ${p.version || 'previous'}`; b.title = `Go back to ${p.version || 'the previous version'} (${S.version || 'this one'} stays in history so you can come back)`; } }
$('#prevBtn').onclick = async () => {
  const p = (S.history || [])[0]; if (!p) return;
  const j = jobs[seqName().toLowerCase()]; if (j && (j.state === 'working' || j.state === 'waiting') && !/Paste/.test(j.step || '')) { status(`Wait: Claude is still working on ${seqName()}`); return; }
  if (!(await ask(`Go back to ${p.version || 'the previous version'}? ${S.version || 'This version'} stays in history, so you can come back with the same button.`, 'Go back', 'Cancel'))) return;
  endTry(false);
  const cur = { version: S.version || '', badge: S.badge || '', beats: JSON.parse(JSON.stringify(orig[S.id])), css: S.css || '', at: new Date().toISOString() };
  S.history = [cur].concat(S.history.slice(1)); S.version = p.version; S.badge = p.badge; S.css = p.css; orig[S.id] = JSON.parse(JSON.stringify(p.beats));
  P.sequences.filter(x => x.mirror).forEach(F => deriveMirror(F));
  await save(); await switchSeq(S.id); status(`Back to ${p.version} ✓`);
};

/* ---------- 💡 Suggestions from Claude: 4 looks for the whole part, Liked list for every project ---------- */
let ideasWin = null, pendingIdeas = null, likesMem = null;
kvGet('likes').then(v => { likesMem = Array.isArray(v) ? v : []; });
function closeIdeas() { if (ideasWin) { const w = ideasWin; ideasWin = null; w.close(); } }
function paintIdeasBtn() { const b = $('#ideasBtn'); if (!b || !S) return; const n = ((S.ideas || {}).list || []).length; b.disabled = !!S.mirror; b.textContent = '💡 Suggestions' + (n ? ' · ' + n : ''); }
async function setLikes(list, item, added) {
  likesMem = list; await kvSet('likes', list);
  /* the project file keeps the names of what you liked, so Claude learns your taste */
  P.likes ||= []; const k = item && item.key;
  if (k) { P.likes = P.likes.filter(x => x.key !== k); if (added) P.likes.unshift({ key: k, seq: item.seq, id: item.id, title: item.title, skill: item.skill, read: item.read, at: item.at }); }
  P.likes = P.likes.slice(0, 40);   // saved with the next Save / request
}
function startIdeas() {
  if (!S || S.mirror) return; closeIdeas();
  ideasWin = openIdeas({ P, S, beats: orig[S.id], mediaURL, status,
    getLikes: () => likesMem || [], setLikes,
    onGenerate: askIdeas, onApply: () => send('revise'), onChange: changedNow, onTry: tryIdea,
    busy: () => { const j = jobs[seqName().toLowerCase()]; return !!(pendingIdeas === S.id && j && j.state !== 'done' && j.state !== 'error'); },
    onClose: () => { ideasWin = null; paintIdeasBtn(); } });
}
$('#ideasBtn').onclick = () => startIdeas();
async function askIdeas(note) {
  if (!P || !S) return;
  const prev = ((S.ideas || {}).list || []).map(x => x.title).filter(Boolean);
  const ok = await save({ kind: 'ideas', sequence: S.id, at: new Date().toISOString(),
    summary: `Make 4 new suggestions for the whole ${seqName()} (${(S.duration || 0).toFixed(2)} s), clearly different from each other, each with the skill that fits it best. Only write them into ideas; do not change the beats.${note ? ' What I want: ' + note : ''}${prev.length ? ' Not again: ' + prev.join(', ') + '.' : ''}${directText(S).length ? ' My direction for this part: ' + directText(S).join(' · ') : ''}` });
  if (!ok) return;
  pendingIdeas = S.id;
  const line = `/planner ideas ${seqName()}`;
  jobs[seqName().toLowerCase()] = { seq: seqName(), pct: 0, step: 'Making 4 suggestions', state: 'waiting', since: new Date().toISOString() };
  const mode = await dispatch(line, [seqName()]);
  if (mode !== 'code') jobs[seqName().toLowerCase()].step = 'Paste the line in the Claude chat';
  $('#sendMsg').innerHTML = `Suggestions for <b>${esc(seqName())}</b> asked ✓ ` + sentText(mode, line, 'They show in the Suggestions window when ready.');
  status(mode === 'code' ? `Claude Code is making 4 suggestions for ${seqName()}` : mode === 'copied' ? 'Copied: ' + line : 'Saved');
  paintTabs(); pollSoon();
}
/* any file (inspiration images / videos) into "Planner App/<folder>/" of the linked project folder */
async function saveFile(file, name, folder = 'refs') {
  const dir = await projectDir('readwrite'); if (!dir) return null;
  try { let base = dir, pre = ''; try { base = await dir.getDirectoryHandle('Planner App'); pre = 'Planner App/'; } catch (e) {}
    const sub = await base.getDirectoryHandle(folder, { create: true }); const fname = name.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 140);
    const w = await (await sub.getFileHandle(fname, { create: true })).createWritable(); await w.write(file); await w.close();
    const rel = pre + folder + '/' + fname; mediaCache.set(rel, URL.createObjectURL(file)); return rel; } catch (e) { return null; }
}
/* screenshots go into "Planner App/direct/" (Claude reads them there); without the folder they stay inside the project file */
async function saveImage(name, dataURL, folder = 'direct') {
  const dir = await projectDir('readwrite'); if (!dir) return null;
  try { let base = dir, pre = ''; try { base = await dir.getDirectoryHandle('Planner App'); pre = 'Planner App/'; } catch (e) {}
    const sub = await base.getDirectoryHandle(folder, { create: true }); const fname = name.replace(/[\\/:*?"<>|]+/g, '-');
    const blob = await (await fetch(dataURL)).blob(); const w = await (await sub.getFileHandle(fname, { create: true })).createWritable(); await w.write(blob); await w.close();
    const rel = pre + folder + '/' + fname; mediaCache.set(rel, URL.createObjectURL(blob)); return rel; } catch (e) { return null; }
}
async function askLooks(b, note) {
  if (!P || !S) return;
  const ok = await save({ kind: 'suggest', sequence: S.id, beat: b.id, at: new Date().toISOString(),
    summary: `Suggest 3 different looks for ${seqName()} ${b.id} (“${b.title || ''}”, ${b.t0.toFixed(2)}–${b.t1.toFixed(2)} s). Only write them into suggest.${b.id}; do not change the beats.${note ? ' What I want: ' + note : ''}${directText(S).length ? ' My direction for this part: ' + directText(S).join(' · ') : ''}` });
  if (!ok) return;
  pendingLook = { seq: S.id, beat: b.id };
  const line = `/planner suggest ${seqName()} ${b.id}`;
  jobs[seqName().toLowerCase()] = { seq: seqName(), pct: 0, step: 'Making looks for ' + b.id, state: 'waiting', since: new Date().toISOString() };
  const mode = await dispatch(line, [seqName()]);
  if (mode !== 'code') jobs[seqName().toLowerCase()].step = 'Paste the line in the Claude chat';
  $('#sendMsg').innerHTML = `Looks for <b>${esc(seqName())} ${esc(b.id)}</b> asked ✓ ` + sentText(mode, line, 'They show in the Direct panel when ready.');
  status(mode === 'code' ? `Claude Code is making looks for ${b.id}` : mode === 'copied' ? 'Copied: ' + line : 'Saved');
  paintTabs(); pollSoon();
}

/* ---------- 🎨 Brand: the project's brand guidelines (colors, fonts, logos, rules), saved in the project file ---------- */
let brandWin = null;
function closeBrand() { if (brandWin) { const w = brandWin; brandWin = null; w.close(); } }
function paintBrandBtn() { const b = $('#brandBtn'); if (!b) return; const n = P ? brandCount(P.brand) : 0; b.classList.toggle('has', !!n); b.title = n ? 'Brand guidelines of this project (Claude uses them in every request)' : 'No brand yet: click to add colors, fonts, logos and rules'; }
/* take Claude's brand from the file when you haven't changed yours since it was read */
function takeBrand(data) { const disk = JSON.stringify(data.brand || null), mine = JSON.stringify(P.brand || null);
  if (disk === mine || mine !== brandBase) { if (disk === mine) brandBase = disk; return false; }
  P.brand = data.brand ? JSON.parse(disk) : undefined; if (!P.brand) delete P.brand; brandBase = disk; paintBrandBtn(); if (brandWin) brandWin.refresh(); return true; }
$('#brandBtn').onclick = () => { if (!P) return; if (brandWin) { closeBrand(); return; }
  brandWin = openBrand({ P, status, saveImage, loadImage: rel => mediaSrc({ id: rel, file: rel }),
    onChange: () => { paintBrandBtn(); paintTitle(); },
    onAsk: askBrand, busy: () => { const j = jobs.brand; return !!(j && j.state !== 'done' && j.state !== 'error'); },
    onClose: () => { brandWin = null; paintBrandBtn(); } }); };
async function askBrand(note) {
  if (!P) return;
  const ok = await save({ kind: 'brand', sequence: 'brand', at: new Date().toISOString(),
    summary: `Fill in / update the project's brand guidelines in the top-level "brand" field of the project file (the Planner's 🎨 Brand window). Take them from the project's CLAUDE.md brand rules${(P.brand && P.brand.links) ? ', the brand links (' + P.brand.links + ')' : ''} and what the existing graphics use. Format: brand = { colors: [{ name, hex, use }], fonts: [{ role, family, weight, use }], logos: [{ name, file }] (file = path relative to the project folder; copy logo files into "Planner App/brand/"), rules: "short lines: text style, caption style, do's and don'ts", links: "brand website / guideline links" }. Keep what I already wrote unless it is wrong; add what is missing. Do not change any sequence.${note ? ' What I want: ' + note : ''}` });
  if (!ok) return;
  const line = '/planner brand';
  jobs.brand = { seq: 'Brand', pct: 0, step: 'Filling the brand', state: 'waiting', since: new Date().toISOString() };
  const mode = await dispatch(line, ['Brand']);
  if (mode !== 'code') jobs.brand.step = 'Paste the line in the Claude chat';
  status(mode === 'code' ? 'Claude Code is filling the brand' : mode === 'copied' ? 'Copied: ' + line : 'Saved');
  paintTabs(); pollSoon();
}

/* ---------- beats panel ---------- */
function paintBeats() {
  setTimeout(() => refs && refs.refresh(), 0);
  const R = S.review; paintDirectBtn(); paintIdeasBtn();
  $('#beats').innerHTML = joinGroups(orig[S.id], S.joins).map(b => `
    <article class="beat" data-id="${b.id}" data-ids="${esc(b.ids.join(' '))}" data-t0="${b.t0}" data-t1="${b.t1}">
      <header><button type="button" class="playBeat" title="Play this beat">▶</button><span class="tc">${fmtTC(b.t0).slice(6)}</span><b>${b.ids.length > 1 ? '🔗 ' : ''}${esc(b.label)}</b><span class="kind ${esc(b.kind)}">${esc(b.kind || '')}</span></header>
      <h4>${esc(b.title)}</h4>
      ${b.what ? `<p class="what">${esc(b.what)}</p>` : ''}
      <div class="picks" role="group" aria-label="Your pick">
        <button type="button" data-c="approve">Approve</button><button type="button" data-c="other">Make something else</button><button type="button" data-c="none">No graphic</button>
      </div>
      <div class="noteRow"><textarea data-note="${b.id}" rows="2" placeholder="Notes for this beat"></textarea><button type="button" class="mic" title="Dictate">🎤</button></div>
    </article>`).join('');
  $('#general').value = R.general || ''; wireMic($('#genMic'), $('#general'));
  document.querySelectorAll('.beat').forEach(c => {
    const id = c.dataset.id;
    c.querySelector('textarea').value = R.notes[id] || '';
    wireMic(c.querySelector('.mic'), c.querySelector('textarea'));
    const paintPick = () => c.querySelectorAll('.picks button').forEach(x => x.setAttribute('aria-pressed', R.picks[id] === x.dataset.c ? 'true' : 'false'));
    c.querySelectorAll('.picks button').forEach(b => b.onclick = () => { R.picks[id] = R.picks[id] === b.dataset.c ? '' : b.dataset.c; paintPick(); changedNow(); });
    paintPick();
    c.querySelector('.playBeat').onclick = () => pv && pv.playFrom(+c.dataset.t0, Math.min(S.duration, +c.dataset.t1 + 0.8));
    c.querySelector('h4').onclick = () => tl && tl.seek(+c.dataset.t0 + 0.02);
  });
}
document.addEventListener('input', e => { if (!S) return; const t = e.target;
  if (t.dataset.note) { S.review.notes[t.dataset.note] = t.value; paintTitle(); }
  if (t.id === 'general') { S.review.general = t.value; paintTitle(); } });

/* ---------- Revise / Apply: saved into the project file, one line for the Claude chat ---------- */
const seqName = () => S.name || S.id.toUpperCase();
function summary(kind) {
  const R = S.review;
  const L = [`${kind === 'apply' ? `Apply ${seqName()} to sequence (this version is approved). RENDER SIZE: ${frameSizeText()}.` : `Revise ${seqName()} plan.`} (${S.version || ''}) My picks and notes:`];
  orig[S.id].forEach(b => L.push(`${b.id} (${b.title}): ${R.picks[b.id] || ((g => g && g.id !== b.id ? 'joined with ' + g.id : 'no pick')(joinedTo(S, b.id)))}${R.notes[b.id] ? ' · note: ' + R.notes[b.id].trim() : ''}${tl ? tl.changesText(b.id) : ''}${tools ? tools.text(b.id) : ''}${lookText(S, b.id)}`));
  joinText(S).forEach(x => L.push(x));
  directText(S).forEach(x => L.push(x));
  if (ideaText(S)) L.push(ideaText(S));
  mediaText(S).forEach(x => L.push(x));
  layersText(S).forEach(x => L.push(x));
  if (ownText(S)) L.push(ownText(S).trim());
  marksText(S).forEach(x => L.push(x));
  vcutLines(S).forEach(x => L.push(x));
  refsText(S, orig[S.id]).forEach(x => L.push(x));
  if ((R.general || '').trim()) L.push('General: ' + R.general.trim());
  if (brandText(P)) L.push(brandText(P));
  if (kind === 'apply' && brollText(S)) L.push(brollText(S).trim());
  return L.join('\n');
}
async function send(kind) {
  if (!P) return; endTry();
  if (kind === 'revise') { remember([S]); paintPrev(); }
  const cc = kind === 'revise' ? ccChoice() : null;
  const sent0 = S.review.sent; markSent(S);
  const ok = await save({ kind, sequence: S.id, at: new Date().toISOString(), summary: summary(kind), ...(cc || {}) });
  if (!ok) { S.review.sent = sent0; return; }
  const line = `/planner ${kind === 'apply' ? 'apply' : 'revise'} ${seqName()}`;
  jobs[seqName().toLowerCase()] = { seq: seqName(), pct: 0, step: 'Waiting for Claude', state: 'waiting', since: new Date().toISOString() };
  const mode = await dispatch(line, [seqName()], cc);
  if (mode !== 'code') jobs[seqName().toLowerCase()].step = 'Paste the line in the Claude chat';
  $('#sendMsg').innerHTML = `Saved in <b>${esc(fh.name)}</b> ✓ ` + sentText(mode, line, `The ${esc(seqName())} tab plays the result when it’s ready.`, cc);
  paintTabs(); pollSoon();
}
/* ---------- Revise "Local": no Claude. Your own edits (timing, position, size, layers, camera keys) become part of the plan,
   and the text and colours can be changed here. Comments and notes stay: those still need Claude. ---------- */
const REVISE_MODES = { claude: 'Claude', local: 'Local' };
const paintReviseMode = () => { const m = $('#reviseMode').value; $('.ccPick').hidden = m === 'local'; $('#reviseBtn').textContent = m === 'local' ? 'Revise · Local' : 'Revise'; };
$('#reviseMode').value = ccGet('planner.reviseMode', REVISE_MODES, 'claude'); paintReviseMode();
$('#reviseMode').onchange = () => { ccSet('planner.reviseMode', $('#reviseMode').value); paintReviseMode(); };
function textNodes(html) { const t = document.createElement('template'); t.innerHTML = html || '';
  const w = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT), out = [];
  while (w.nextNode()) { const n = w.currentNode; if (n.textContent.trim() && !n.parentElement?.closest('style,script,svg,[aria-hidden="true"]')) out.push(n); }
  return { t, out }; }
/* the beats exactly as the preview shows them now, with your edits written into them */
function bakedBeats(edits) {
  const R = S.review, moves = R.moves || {}, keyMap = {};
  const beats = S.beats.map(b => {
    const els = [];
    b.els.forEach(src => {
      const k = src._k; if (src._del) return;
      const e = JSON.parse(JSON.stringify(src));
      if (e._off !== undefined) { if (e._off) e.off = true; else delete e.off; }
      if (e.broll && Number.isFinite(e.broll._at)) { const B = e.broll, j = B._pick, x = Number.isInteger(j) && j >= 0 && (B.alts || [])[j] ? B.alts[j] : B; x.at = B._at; delete B._at; }
      if (e._own) e.ownLayer = true; else if (e._own === false) delete e.ownLayer;
      const off = +((S.timeline[k] || {}).off || 0);
      if (off && e.html) e.html = e.html.replace(/(data-(?:show|glow)=")([\d.]+)(")/g, (m, a, v, z) => a + (+v + off).toFixed(3) + z);
      const mv = moves[k], base = pv.base[k];
      if (mv && base && !/\bguide\b/.test(e.cls || '')) {
        const pos = (e.pos || '').split(';').filter(d => d.trim() && !/^\s*(translate|scale)\s*:/.test(d));
        pos.push(`translate:${(base.x + (+mv.x || 0)).toFixed(2)}cqw ${(base.y + (+mv.y || 0)).toFixed(2)}cqw`, `scale:${+(base.s * (+mv.s || 1)).toFixed(3)}`);
        e.pos = pos.join(';');
      }
      const ed = edits[k];
      if (ed && e.html) { const { t, out } = textNodes(e.html);
        ed.forEach((c, i) => { const n = out[i]; if (!n || !c) return; if (c.text !== undefined) n.textContent = c.text;
          if (c.color) n.parentElement && (n.parentElement.style.color = c.color);
          if (c.box) n.parentElement && (n.parentElement.style.background = c.box); });
        e.html = t.innerHTML; }
      Object.keys(e).filter(x => x.startsWith('_')).forEach(x => delete e[x]);
      keyMap[k] = b.id + ':' + els.length; els.push(e);
    });
    const nb = JSON.parse(JSON.stringify(b)); nb.els = els; return nb;
  });
  if ((R.cams || []).length) { const cams = pv.camsNow();
    beats.forEach((b, i) => { const c = cams.filter(x => x[0] >= b.t0 - 1e-4 && (x[0] < b.t1 - 1e-4 || i === beats.length - 1)); if (c.length || b.cam) b.cam = JSON.parse(JSON.stringify(c)); }); }
  const order = ((R.layers || {}).order || []).map(k => keyMap[k]).filter(Boolean);
  const track = {}; Object.entries((R.layers || {}).track || {}).forEach(([k, i]) => { if (keyMap[k]) track[keyMap[k]] = i; });
  return { beats, order, track };
}
const bumpVersion = v => /\d+\s*$/.test(v || '') ? v.replace(/(\d+)\s*$/, (m, n) => +n + 1) : 'v2';
function localRevise() {
  if (!P || !S || !pv || S.mirror) return;
  if (trying && trying.seq === S.id) return status('Keep or discard the suggestion you are trying first.');
  const j = jobs[seqName().toLowerCase()]; if (j && (j.state === 'working' || j.state === 'waiting') && !/Paste/.test(j.step || '')) return status(`Wait: ${seqName()} is still being worked on`);
  const d = $('#localDlg'), rows = d.querySelector('.rows'), edits = {}; rows.innerHTML = '';
  S.beats.forEach(b => { let head = false;
    b.els.forEach(e => { if (e._del || !e.html) return; textNodes(e.html).out.forEach((n, i) => {
      if (!head) { rows.insertAdjacentHTML('beforeend', `<h4>${esc(b.id)} · ${esc(b.title || '')}</h4>`); head = true; }
      const r = document.createElement('div'); r.className = 'row';
      r.innerHTML = '<input type="text"><label>Text <input type="color" data-c="color" value="#ffffff"></label><label>Box <input type="color" data-c="box" value="#000000"></label>';
      const inp = r.querySelector('input[type=text]'), was = n.textContent; inp.value = was;
      const at = () => (edits[e._k] ||= [])[i] ||= {};
      inp.oninput = () => { if (inp.value === was) delete at().text; else at().text = inp.value; };
      r.querySelectorAll('input[type=color]').forEach(c => c.oninput = () => { at()[c.dataset.c] = c.value; });
      rows.appendChild(r); }); }); });
  const n = keptCount(S);
  d.querySelector('h3').textContent = `Local Revise · ${seqName()}`;
  d.querySelector('.info').textContent = `Ilalapat ang ${n} na edit mo sa timing, puwesto, laki, layer at camera. Palitan din ang text o kulay sa ibaba kung gusto mo. Hindi kasama ang mga comment at note.`;
  d.querySelector('.no').onclick = () => d.close();
  d.querySelector('.yes').onclick = async () => {
    d.close();
    const changed = Object.values(edits).some(a => a.some(c => c && Object.keys(c).length));
    if (!changed && !keptCount(S)) return status('Wala pang edit na ilalapat.');
    const seq = S, R = seq.review; remember([seq]);
    const { beats, order, track } = bakedBeats(edits);
    orig[seq.id] = beats;
    R.moves = {}; R.cams = []; delete R.layers; if (order.length) R.layers = { order }; if (Object.keys(track).length) (R.layers ||= {}).track = track;
    Object.keys(seq.timeline).forEach(k => delete seq.timeline[k]);
    seq.version = bumpVersion(seq.version); seq.badge = seq.version;
    P.sequences.filter(x => x.mirror).forEach(F => deriveMirror(F));
    settle(seq);
    await save(undefined, new Set([seq.id])); await switchSeq(seq.id);
    const left = unsentCount(seq);
    $('#sendMsg').innerHTML = `Local Revise ✓ <b>${esc(seqName())} ${esc(seq.version)}</b>. Walang Claude, walang credits.` + (left ? '<br>⚠ May comment o note ka pa: Claude ang kailangan doon.' : '');
  };
  d.showModal();
}
$('#reviseBtn').onclick = () => $('#reviseMode').value === 'local' ? localRevise() : send('revise');
/* the arrow beside Export: Claude (as before) or Local = this computer only, no Claude and no credits (Planner Helper 1.7+) */
const EXPORT_MODES = { claude: 'Claude', local: 'Local' };
const paintExportMode = () => { $('#renderBtn').textContent = '⬆ Export · ' + EXPORT_MODES[$('#exportMode').value]; };
$('#exportMode').value = ccGet('planner.exportMode', EXPORT_MODES, 'claude'); paintExportMode();
$('#exportMode').onchange = () => { ccSet('planner.exportMode', $('#exportMode').value); paintExportMode(); };
/* v17.37: pictures that run 4-12 frames over a cut (1-3 frames are trimmed by themselves, see pictureEdges in engine.js) */
const overCut = s => { const E = pictureEdges({ fps: s.fps || P.fps, duration: s.duration, beats: s.beats }); return s.beats.flatMap(b => b.els.filter(e => !e._del && !e.off).map(e => [e, E.span(e).warn]).filter(x => x[1]).map(([e, n]) => `“${e.label || b.title || b.id}” (${n} frames)`)); };
/* one button: render this exact version and apply it to its Premiere sequence (no plan changes) */
async function exportOne(all) {
  if (!P || !S) return false;
  const local = $('#exportMode').value === 'local';
  if (local && !(await helperPing())?.localExport) { status('Local export needs Planner Helper 1.7+ running on this computer. Pick Claude, or update the helper.'); return false; }
  const R = S.review, edits = Object.values(R.picks).filter(Boolean).length + Object.values(R.notes).filter(x => x && x.trim()).length + Object.keys(S.timeline).length + Object.keys(R.moves || {}).length + (R.cams || []).length + (R.drawings || []).length + ((R.general || '').trim() ? 1 : 0) + layerCount(R) + markCount(R);
  if (edits && !all && !(await ask(`${seqName()} has notes or edits that Claude hasn't done yet. Export ${S.version || 'this version'} as it is now (your notes are ignored)?`, 'Export as is', 'Cancel'))) return false;
  const over = overCut(S); if (over.length && !(await ask(`${seqName()}: a picture stays on screen past the cut, over another shot: ${over.join(', ')}. Export anyway?`, 'Export anyway', 'Cancel, I will fix it'))) return false;
  const sent0 = S.review.sent; if (!local) markSent(S);
  const ok = await save({ kind: 'apply', sequence: S.id, at: new Date().toISOString(), summary: `Export ${seqName()} ${S.version || ''}: render exactly as it is in the planner and apply it to its Premiere sequence. No plan changes. RENDER SIZE: ${frameSizeText()}.${muteText(S)}${ownText(S)}${brollText(S)}` });
  if (!ok) { S.review.sent = sent0; return false; }
  const line = `/planner export ${seqName()}`;
  jobs[seqName().toLowerCase()] = { seq: seqName(), pct: 0, step: 'Waiting for Claude', state: 'waiting', since: new Date().toISOString() };
  if (local) {
    const name = seqName(), key = name.toLowerCase(), btn = $('#renderBtn');
    jobs[key].step = 'Local export: getting the stock'; btn.disabled = true;
    try { await stockFirst(); } finally { btn.disabled = false; }
    if (seqName() !== name) { delete jobs[key]; status(`Open ${name} again and press Export: you moved to another tab while the stock was downloading.`); return false; }
    jobs[key] = { ...(jobs[key] || {}), seq: name, step: 'Local export: waiting', state: 'waiting' };
    const m = await dispatch(line, [name], { local: true });
    if (m !== 'code') delete jobs[key];
    $('#sendMsg').innerHTML = m === 'code' ? `Local export for <b>${esc(name)}</b> started ✓ No Claude, no credits. Premiere opens by itself on the right project.` : 'Local export did not start.';
    paintTabs(); pollSoon(); return m === 'code';
  }
  /* Export goes to Claude Code on this computer (Planner Helper) like Revise; without the helper it is copied for the Claude chat */
  const mode = await dispatch(line, [seqName()]);
  if (mode !== 'code') jobs[seqName().toLowerCase()].step = 'Paste the line in the Claude chat';
  const nb = brollList(S).length;
  $('#sendMsg').innerHTML = `Export for <b>${esc(seqName())} ${esc(S.version || '')}</b> saved ✓ ` + sentText(mode, line, `Premiere opens by itself on the right project.${nb ? ` Claude downloads ${nb} stock clip${nb > 1 ? 's' : ''} straight into Downloads (no clicks for you) and places ${nb > 1 ? 'them' : 'it'} on ${nb > 1 ? 'their' : 'its'} own track${nb > 1 ? 's' : ''}.` : ''}`);
  status(mode === 'code' ? 'Claude Code is exporting ' + seqName() : mode === 'copied' ? 'Copied: ' + line : 'Saved');
  paintTabs(); pollSoon(); return true;
}
$('#renderBtn').onclick = () => exportOne();
/* v17.33: Export all parts = the Export of every P tab (P1, P2, …), one after the other, in the helper's line. FULL itself is never exported */
$('#exportAllBtn').onclick = async () => {
  if (!P || !S) return; const parts = P.sequences.filter(s => !s.mirror), back = S.id, btn = $('#exportAllBtn'), local = $('#exportMode').value === 'local', nm = s => s.name || s.id.toUpperCase();
  if (!parts.length) return;
  if (!(await helperPing())?.[local ? 'localExport' : 'claude']) return status('Export all parts needs the Planner Helper running on this computer.');
  const open = parts.filter(s => unsentCount(s)).map(nm);
  if (!(await ask(`Export all ${parts.length} parts (${nm(parts[0])}–${nm(parts[parts.length - 1])}) with ${local ? 'Local (no credits)' : 'Claude'}? Each part is rendered as it is now and put on its Premiere sequence.${open.length ? ' Notes or edits not done yet are ignored in: ' + open.join(', ') + '.' : ''}`, 'Export all parts', 'Cancel'))) return;
  btn.disabled = true; let n = 0;
  try { for (const s of parts) { await switchSeq(s.id); if (S !== s) break; if (await exportOne(true)) n++; else break; } } finally { btn.disabled = false; }
  await switchSeq(back); $('#sendMsg').textContent = ''; status(n === parts.length ? `Export all parts: ${n} parts are in line ✓ Premiere opens by itself on the right project.` : `Export all parts stopped: ${n} of ${parts.length} parts are in line.`);
};


/* layers you set to Background (right-click) are rendered on their own: one "… - Background.mov" on its own track */
function ownKeys(s) { const L = (s.review || {}).layers || {}, flip = new Set(L.bg || []), out = [];
  (orig[s.id] || []).forEach(b => b.els.forEach((e, i) => { const k = b.id + ':' + i; if (e._del || (e.cls || '').includes('guide')) return; const bgNow = flip.has(k) ? !e.bg : !!e.bg; if (bgNow && (e.ownLayer || flip.has(k))) out.push(k); }));
  ((L.added || [])).forEach(a => { if (flip.has('u:' + a.id)) out.push('u:' + a.id); });
  return out; }
function ownText(s) { const ks = ownKeys(s); if (!ks.length) return '';
  return ` My own Background layers (right-click): ${ks.join(', ')}: render ONLY these, with alpha, as their own file “<hook render name> - Background.mov” on their own video track above the Roto plate and below Graphics (move Graphics up a track if it sits right there). Keep them out of the Roto plate, the Camera and the Graphics file. Mark each one ownLayer: true in the plan.`; }
/* v17.17: Export / Apply must bring the stock in. Every live B-roll layer (with the user's swap) is listed with times and source;
   Claude downloads the licensed file into the project's Downloads folder, places it on its own track and checks it, and never skips one silently. */
function frameSizeText() { const f = P && P.frame; return `${f ? f.w + '×' + f.h : 'the frame'} = the Premiere sequence size; probe the sequence first and if it is bigger (e.g. 3840×2160) render Camera, Graphics, Roto and every layer at the sequence size, never smaller`; }
function brollList(s) { const L = (s.review || {}).layers || {}, del = new Set(L.deleted || []), mute = new Set(L.mute || []), sw = L.swap || {}, stt = L.start || {}, off = (s.place && +s.place.at) || 0, out = [];
  (orig[s.id] || []).forEach(b => b.els.forEach((e, i) => { const k = b.id + ':' + i; if (!e.broll || e._del || del.has(k)) return; if (mute.has(k) ? !e.off : e.off) return;
    const B = e.broll, j = Object.prototype.hasOwnProperty.call(sw, k) ? sw[k] : B._pick, x = Number.isInteger(j) && j >= 0 && (B.alts || [])[j] ? { ...B, ...B.alts[j] } : B;
    const mv = ((s.review || {}).moves || {})[k], t = s.timeline && s.timeline[k], tin = t && t.in != null ? t.in : e.in, tout = t && t.out != null ? t.out : e.out;
    out.push({ k, name: x.name || x.file, src: x.src || '', url: x.url || '', file: x.file || '', at: +(stt[k] ?? x.at ?? 0), tin, tout, seqIn: +(tin + off).toFixed(3), seqOut: +(tout + off).toFixed(3), pos: e.pos || 'inset:0', css: x.css || '', bg: !!e.bg, move: mv || null, slip: t && +t.off ? +t.off : 0 }); }));
  return out; }
function brollText(s) { const list = brollList(s); if (!list.length) return '';
  return `\nB-ROLL TO DOWNLOAD AND PLACE (${list.length}, required, do not skip): for each one, get the LICENSED full file with NO clicks from Renz (never ask him to press Download, approve a save box or move a file): never download a second copy of a clip that already exists (reuse it, Renz's PC is short on space). First look in the project's Downloads folder (and the client's other project folders), then in C:\\Users\\renza\\Downloads (where Claude's Chrome downloads land; match the Envato item by its title words or the item id in the request) and MOVE it into the project's Downloads folder yourself; only if it is in neither place, license and download it with a signed-in browser if you have one, else stop and list the missing item ids, then place it with a Claude Apply job as its own clip on its own video track (never baked into the graphics render), starting at the sequence time below with that source in-point, framed like the plan (pos / crop / object-position / grayscale as given, Crop effect for split panels, Black & White or Lumetri saturation 0 for grayscale). Then probe the sequence and confirm every one is there. If a stock clip is missing (not on the PC and no browser to get it), do NOT stop the export: render and place everything else, leave that slot as plain A-roll, read Downloads/_stock_map.json for clips Renz already has, and end with the list of missing item ids (state \"done\" with the list, \"error\" only if nothing could be placed). Never report a missing clip as placed.\n` +
    list.map((x, n) => `${n + 1}. ${x.k} “${x.name}” (${x.src}${x.url ? ' ' + x.url : ''})${stockEntry(x) ? ' · ORIGINAL ALREADY IN THE PROJECT (Approve Stock): ' + stockEntry(x).file + ', use this file, do not download it again' : ''} · tab ${x.tin.toFixed(3)}–${x.tout.toFixed(3)} s = sequence ${x.seqIn.toFixed(3)}–${x.seqOut.toFixed(3)} s · source in ${x.at.toFixed(2)} s · pos ${x.pos}${x.css ? ' · ' + x.css : ''}${x.bg ? ' · Background (behind the presenter)' : ''}${x.move ? ' · your move ' + JSON.stringify(x.move) : ''}${x.slip ? ' · your slip ' + x.slip + ' s' : ''}`).join('\n'); }
function muteText(s) { const L = (s.review || {}).layers, off = []; (orig[s.id] || []).forEach(b => b.els.forEach((e, i) => { const k = b.id + ':' + i, m = L && (L.mute || []).includes(k); if (m ? !e.off : e.off) off.push(k); }));
  return off.length ? ` Muted layers (switched off, do not render them): ${off.join(', ')}.` : ''; }
/* ---------- edits: count, undo / redo (Ctrl+Z / Ctrl+Y) ---------- */
function editCount(s) { const r = s.review; return Object.values(r.picks).filter(Boolean).length + Object.values(r.notes).filter(x => x && x.trim()).length + Object.keys(s.timeline || {}).length + Object.keys(r.moves || {}).length + (r.cams || []).length + (r.drawings || []).length + (r.media || []).length + directCount(r) + (r.idea ? 1 : 0) + ((r.general || '').trim() ? 1 : 0) + layerCount(r) + markCount(r); }
/* v17.12: your lasting settings (timing, moves, zoom/pan keys, layers) count as "not sent" only when they changed since the last Revise / Export / Direct of that tab */
const stable = o => o && typeof o === 'object' ? (Array.isArray(o) ? '[' + o.map(stable).join(',') + ']' : '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}') : JSON.stringify(o === undefined ? null : o);
const keptSig = s => { const r = s.review, L = r.layers || {}; return stable({ t: s.timeline || {}, m: r.moves || {}, c: r.cams || [], l: { deleted: L.deleted || [], added: L.added || [], order: L.order || [], mute: L.mute || [], bg: L.bg || [], ...(L.start ? { start: L.start } : {}) } }); };
const keptCount = s => Object.keys(s.timeline || {}).length + Object.keys(s.review.moves || {}).length + (s.review.cams || []).length + layerCount(s.review);
function unsentCount(s) { const r = s.review;
  const now = Object.values(r.picks).filter(Boolean).length + Object.values(r.notes).filter(x => x && x.trim()).length + (r.drawings || []).length + (r.media || []).length + directCount(r) + (r.idea ? 1 : 0) + ((r.general || '').trim() ? 1 : 0) + markCount(r);
  return now + (keptCount(s) && keptSig(s) !== r.sent ? 1 : 0); }
/* a tab Claude just updated: what it holds counts as sent (keeps the frame info too) */
function settle(s) { if (!s || !s.review) return; s.review.sent = keptSig(s); unsentWas[s.id] = unsentCount(s);
  if (P && P.frame && !s._frame) Object.defineProperty(s, '_frame', { value: P.frame, configurable: true, writable: true, enumerable: false });
  if (P && P.aspect && !s._aspect) Object.defineProperty(s, '_aspect', { value: P.aspect, configurable: true, writable: true, enumerable: false }); }
/* a tab's request went to Claude: what it holds now counts as sent */
function markSent(list) { [].concat(list).forEach(s => { if (s && s.review) s.review.sent = keptSig(s); }); }
const layerCount = r => r.layers ? (r.layers.deleted || []).length + (r.layers.added || []).length + (r.layers.mute || []).length + Object.keys(r.layers.swap || {}).length + Object.keys(r.layers.start || {}).length + ((r.layers.order || []).length ? 1 : 0) : 0;
const markCount = r => (r.marks || []).filter(m => (m.note || '').trim()).length + vcutCount(r);
/* ✂ your cuts on V1 (S in the timeline): review.vcut = { splits, off } */
const vcutCount = r => (r.vcut ? (r.vcut.splits || []).length + (r.vcut.off || []).length : 0) + (r.refs ? Object.values(r.refs).reduce((n, v) => n + (v || []).length, 0) : 0);
function vcutLines(s) { const o = (s.review || {}).vcut; if (!o || !vcutCount(s.review)) return [];
  const seq = (s.place && s.place.sequence) || 'the Premiere sequence of this tab', off = o.off || [], sp = o.splits || [];
  const L = [];
  if (off.length) L.push(`My cuts (✂ S): REMOVE these parts of ${seq} (plan seconds = sequence seconds from the start of this tab), ripple delete so no gap is left, on every track (Cam A, Cam B, Zoom layers, audio): ${off.map(r => r[0].toFixed(2) + '–' + r[1].toFixed(2) + ' s').join(', ')}. Then move every later graphic, camera key and word earlier by the removed time, update media/cuts, words and duration of this tab, and re-export its preview video.`);
  if (sp.length) L.push(`My cut points (✂ S) in ${seq}: ${sp.map(t => t.toFixed(2) + ' s').join(', ')}. Razor there on every track; where I only cut (nothing removed), change the angle at that cut (Cam B, or the Zoom layer on Cam A).`);
  return L; }
/* markers with a comment: Claude does each one at its exact time, then the marker goes away (empty markers are only your bookmarks) */
function marksText(s) { const list = ((s.review || {}).marks || []).filter(m => (m.note || '').trim()); if (!list.length) return [];
  const bs = orig[s.id] || s.beats || [];
  return ['Markers (do each one at exactly its time, then remove that marker from review.marks; keep markers that have no note): ' + list.map(m => { const b = bs.find(x => m.t >= x.t0 && m.t < x.t1); return `[marker ${m.id}] ${m.t.toFixed(2)} s${b ? ' (' + b.id + ')' : ''}: ${m.note.trim()}`; }).join(' | ')]; }
const hist = {}, redo = {}, last = {};
const snap = s => JSON.stringify({ review: s.review, timeline: s.timeline, joins: s.joins });
const typing = () => { const a = document.activeElement; return a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|search|)$/.test(a.type || ''))); };
const unsentWas = {};
function checkpoint(force) {
  if (!S || S.mirror || (!force && typing())) return;
  { const n = unsentCount(S); if (S.review.approved && n > (unsentWas[S.id] || 0)) { S.review.approved = false; paintApprove(); status(`${seqName()} is no longer approved: it has a new change for Claude`); } unsentWas[S.id] = n; }
  const now = snap(S); if (last[S.id] === undefined) { last[S.id] = now; return; }
  if (now === last[S.id]) return;
  (hist[S.id] ||= []).push(last[S.id]); if (hist[S.id].length > 200) hist[S.id].shift();
  redo[S.id] = []; last[S.id] = now;
}
function changedNow() { checkpoint(true); paintTitle(); }
setInterval(() => checkpoint(false), 700);
function restore(str) {
  const o = JSON.parse(str), lay0 = JSON.stringify(S.review.layers || null);
  Object.keys(S.timeline).forEach(k => delete S.timeline[k]); Object.assign(S.timeline, o.timeline);
  Object.keys(S.review).forEach(k => delete S.review[k]); Object.assign(S.review, o.review);
  if (o.joins) S.joins = o.joins; else delete S.joins;
  last[S.id] = str; refs && refs.refresh(); if (JSON.stringify(S.review.layers || null) !== lay0) remount(); else { tl && tl.sync && tl.sync(); tools && tools.sync && tools.sync(); } paintBeats(); paintApprove(); paintStock(); paintTitle();
}
function undo() { if (!S || S.mirror) return; checkpoint(true); const h = hist[S.id] || []; if (!h.length) { status('Nothing to undo'); return; }
  (redo[S.id] ||= []).push(last[S.id]); restore(h.pop()); status('Undo ✓'); }
function redoFn() { if (!S || S.mirror) return; const r = redo[S.id] || []; if (!r.length) { status('Nothing to redo'); return; }
  (hist[S.id] ||= []).push(last[S.id]); restore(r.pop()); status('Redo ✓'); }
document.addEventListener('keydown', e => { if (!(e.ctrlKey || e.metaKey) || !P || typing()) return; const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); undo(); }
  else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); e.stopImmediatePropagation(); redoFn(); } }, true);
document.addEventListener('change', e => { if (e.target.matches && e.target.matches('textarea,input[type=text]')) setTimeout(() => checkpoint(true), 0); });

/* ---------- FULL tab: shows every P tab's edits live (view only) ---------- */
/* FULL = the P tabs back to back: rebuild its beats from theirs, so every new version of a P tab shows in FULL too */
const r3 = x => Math.round((+x + 1e-9) * 1000) / 1000;
const tcShift = (str, off) => String(str).replace(/\b(\d+):(\d{2}(?:\.\d+)?)\b/g, (m, mm, ss) => { const t = +mm * 60 + +ss + off; return Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0'); });
function shiftBeat(b, off, pre) {
  const n = JSON.parse(JSON.stringify(b)); n.id = pre + b.id;
  ['t0', 't1', 'hero'].forEach(k => { if (n[k] !== undefined && n[k] !== null && n[k] !== '') n[k] = r3(+n[k] + off); });
  (n.els || []).forEach(e => { ['in', 'out'].forEach(k => { if (e[k] !== undefined && e[k] !== '') e[k] = r3(+e[k] + off); });
    if (e.html) e.html = e.html.replace(/(data-(?:show|glow)=")([\d.]+)(")/g, (m, a, v, z) => a + (+v + off).toFixed(3) + z); });
  if (Array.isArray(n.cam)) n.cam = n.cam.map(c => [r3(c[0] + off), ...c.slice(1)]);
  if (Array.isArray(n.fx)) n.fx = n.fx.map(f => Array.isArray(f) ? [r3(+f[0] + off), r3(+f[1] + off), ...f.slice(2)] : f);
  if (n.scene && typeof n.scene === 'object') ['t0', 't1'].forEach(k => { if (n.scene[k] !== undefined) n.scene[k] = r3(+n.scene[k] + off); });
  if (Array.isArray(n.cues)) n.cues = n.cues.map(c => tcShift(c, off));
  return n;
}
function deriveBeats(F) {
  let off = 0; const beats = [];
  for (const m of (F.mirror || [])) { const src = P.sequences.find(s => s.id === m.seq); if (!src) return null;
    (orig[src.id] || src.beats || []).forEach(b => beats.push(shiftBeat(b, off, m.prefix || ''))); off += +src.duration || 0; }
  return beats.length ? beats : null;
}
function deriveMirror(F) {
  const nb = deriveBeats(F); if (nb) { F.beats = nb; orig[F.id] = JSON.parse(JSON.stringify(nb)); }
  const R = F.review; R.moves = {}; R.cams = []; R.media = []; R.picks = {}; R.notes = {}; R.drawings = []; R.direct = { note: '', shots: [] }; R.looks = {}; R.idea = ''; R.general = ''; R.marks = []; R.layers = {}; F.timeline = {}; delete F.joins;
  let at = 0;   // v17.33: where each part starts and how long FULL is come from the parts as they are now, not from numbers saved when FULL was made
  (F.mirror || []).forEach(m => { const src = P.sequences.find(s => s.id === m.seq); if (!src) return; const off = at, pre = m.prefix || ''; at += +src.duration || 0;
    (src.joins || []).forEach(j => (F.joins ||= []).push(j.map(x => pre + x)));
    Object.entries(src.review.moves || {}).forEach(([k, v]) => { R.moves[pre + k] = { ...v }; });
    Object.entries(src.timeline || {}).forEach(([k, v]) => { F.timeline[pre + k] = { in: +(v.in + off).toFixed(3), out: +(v.out + off).toFixed(3), off: v.off || 0 }; });
    (src.review.cams || []).forEach(c => R.cams.push({ ...c, t: +(c.t + off).toFixed(3) }));
    (src.review.media || []).forEach(x => R.media.push({ ...x, id: pre + x.id, t0: +(x.t0 + off).toFixed(3), t1: +(x.t1 + off).toFixed(3) }));
    Object.entries(src.review.picks || {}).forEach(([k, v]) => { if (v) R.picks[pre + k] = v; });
    (src.review.marks || []).forEach(x => R.marks.push({ ...x, id: pre + x.id, t: +(x.t + off).toFixed(3) }));
    const SL = src.review.layers || {}; ['deleted', 'mute'].forEach(f => (SL[f] || []).forEach(k => { if (!k.startsWith('u:')) (R.layers[f] ||= []).push(pre + k); }));
    Object.entries(SL.swap || {}).forEach(([k, i]) => { (R.layers.swap ||= {})[pre + k] = i; });
    Object.entries(SL.start || {}).forEach(([k, v]) => { (R.layers.start ||= {})[pre + k] = v; }); });
  R.cams.sort((a, b) => a.t - b.t); if (at) F.duration = +at.toFixed(4);
}

/* v17.23: the project's frame follows the A-roll. A 4K A-roll (= a 4K Premiere sequence) makes the frame 3840×2160, so every
   Export renders 4K from the start. Only bigger, same shape (a vertical crop project keeps its own frame). */
function fitFrameToVideo(v) {
  const vw = v && v.videoWidth, vh = v && v.videoHeight; if (!vw || !vh || !P || S && S.mirror) return;
  const f = P.frame; if (f && +f.w >= vw && +f.h >= vh) return;
  if (f && Math.abs(f.w / f.h - vw / vh) > 0.02) return;
  if (f) { f.w = vw; f.h = vh; } else { P.frame = { w: vw, h: vh }; P.sequences.forEach(s => Object.defineProperty(s, '_frame', { value: P.frame, configurable: true, writable: true, enumerable: false })); }
  paintTitle(); const m = `Frame is now ${vw}×${vh}, the size of the A-roll / Premiere sequence: every Export renders at this size. Save to keep it.`;
  status(m); $('#sendMsg').innerHTML = esc(m);
}

/* ---------- approve this tab ---------- */
function paintApprove() { const b = $('#approveBtn'); if (!b || !S) return; const on = !!S.review.approved; b.classList.toggle('on', on); b.textContent = on ? '✓ Approved' : '✓ Approve'; }
$('#approveBtn').onclick = () => { if (!S || S.mirror) return; S.review.approved = !S.review.approved; paintApprove(); changedNow(); status(S.review.approved ? `${seqName()} approved ✓ (Save to keep it)` : `${seqName()} not approved`); };

/* ---------- v17.23 Approve Stock Footage: the helper downloads the ORIGINAL of every stock clip this part uses into the project's
   Downloads folder (reuses what is there, never twice; clips this part dropped go to Downloads/_unused). The preview then plays
   the originals (Downloads/_stock_map.json: item id → file). Nothing is put in Premiere until Export. ---------- */
let stockMap = null, stockPoll = null;
const stockIdOf = (url, file) => { const u = String(url || '').replace(/\/+$/, '');
  let m = /elements\.envato\.com\/(?:[^?#]*\/)?[^/?#]+-([A-Z0-9]{6,8})(?:[/?#]|$)/.exec(u + '/'); if (m) return 'envato:' + m[1];
  m = /motionarray\.com\/.*?-(\d{5,})/.exec(u); if (m) return 'ma:' + m[1]; return ''; };
const stockEntry = b => { if (!b || !stockMap) return null; const id = stockIdOf(b.url); const e = id && stockMap.items && stockMap.items[id]; return e && !e.unused && e.play ? e : null; };
async function loadStockMap() {
  stockMap = null; if (!P) return;
  if (fh && helper && helper.stock) { try { const r = await hfetch(`/stockmap?file=${encodeURIComponent(fh.name)}&project=${encodeURIComponent(P.id)}`); if (r.ok) stockMap = (await r.json()).map; } catch (e) {} }
  if (!stockMap) { try { const dir = await kvGet('folder:' + P.id); if (dir && (await dir.queryPermission({ mode: 'read' })) === 'granted') { const f = await fileFromFolder(dir, 'Downloads/_stock_map.json'); if (f) stockMap = JSON.parse(await f.text()); } } catch (e) {} }
  paintStock();
}
async function stockSrc(e) {   // the original (or its playback copy) for a clip that has been downloaded
  const k = 'stock:' + e.play; if (mediaCache.has(k)) return mediaCache.get(k);
  let u = ''; try { const dir = await kvGet('folder:' + P.id); if (dir && (await dir.queryPermission({ mode: 'read' })) === 'granted') { const f = await fileFromFolder(dir, e.play); if (f && f.size) u = URL.createObjectURL(f); } } catch (err) {}
  if (!u && fh && helper && helper.mediaToken) u = `${HELPER}/media?file=${encodeURIComponent(fh.name)}&project=${encodeURIComponent(P.id)}&p=${encodeURIComponent(e.play)}&t=${helper.mediaToken}`;
  if (u) mediaCache.set(k, u); return u;
}
function stockState(s) { const list = s && !s.mirror ? brollList(s) : [], n = list.length, ready = list.filter(x => stockEntry(x)).length; return { list, n, ready }; }
function paintStock(job) {
  const b = $('#stockBtn'); if (!b) return; if (!S) { b.hidden = true; return; }
  const { n, ready } = stockState(S); b.hidden = !n && !S.mirror; b.disabled = !!S.mirror || !n;
  const run = job && job.seq === seqName() && (job.state === 'running' || job.state === 'queued');
  b.classList.toggle('on', !!n && ready === n && !run); b.classList.toggle('busy', !!run);
  b.textContent = run ? `⏳ Stock ${Math.min((job.i || 0) + 1, job.n || n)}/${job.n || n}` : n && ready === n ? `✓ Stock ${ready}/${n}` : `⬇ Approve Stock${n ? ` (${n})` : ''}`;
  b.title = S.mirror ? 'Approve the stock in each P tab' : n ? `Download the original of the ${n} stock clip${n > 1 ? 's' : ''} in ${seqName()} into the project's Downloads folder and play them here. ${ready}/${n} ready.` : 'This part has no stock clips';
}
/* ask the helper for the originals of this part's stock (the button, and a Local export that is missing some) */
async function requestStock() {
  if (!S || S.mirror) return; const { list, n } = stockState(S); if (!n) return status('This part has no stock clips');
  if (!helper) await helperPing();
  if (!(helper && helper.stock)) return status('Approve Stock needs the Planner Helper 1.5+. Run the helper setup again (copy it from the ⚙ helper button).');
  if (!fh) return status('Save the project file first');
  const seq = seqName();
  try { const r = await hfetch('/stock', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: fh.name, project: P.id, seq, frame: P.frame || null, projectName: [P.client, P.name].filter(Boolean).join(' · '), items: list.map(x => ({ k: x.k, src: x.src, url: x.url, name: x.name, file: x.file })) }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
    status(`${seq}: getting the original of ${n} stock clip${n > 1 ? 's' : ''}…`); paintStock(j.job); watchStock(j.job.id, seq);
    return j.job;
  } catch (e) { status('Approve Stock: ' + (e.message || e)); }
}
$('#stockBtn').onclick = () => requestStock();
/* wait until that download is over (the export goes on either way: what is still missing is listed) */
async function stockFirst() {
  if (!stockMap) await loadStockMap();
  const { n, ready } = stockState(S); if (!n || ready >= n || !(helper && helper.stock)) return;
  const job = await requestStock(); if (!job) return;
  for (;;) {
    await new Promise(r => setTimeout(r, 2000));
    let snap; try { snap = await (await hfetch('/stock')).json(); } catch (e) { return; }
    const j = [snap.job, ...(snap.queue || []), ...(snap.history || [])].filter(Boolean).find(x => x.id === job.id);
    if (!j || (j.state !== 'running' && j.state !== 'queued')) break;
  }
  await loadStockMap();
}
function watchStock(id, seq) {
  clearTimeout(stockPoll);
  const tick = async () => { let snap; try { snap = await (await hfetch('/stock')).json(); } catch (e) { stockPoll = setTimeout(tick, 3000); return; }
    const all = [snap.job, ...(snap.queue || []), ...(snap.history || [])].filter(Boolean), j = all.find(x => x.id === id);
    if (!j) return paintStock();
    if (j.state === 'running' || j.state === 'queued') { if (S && seqName() === seq) paintStock(j); status(`${seq} stock: ${j.step || '…'}`); stockPoll = setTimeout(tick, 1500); return; }
    await loadStockMap(); [...mediaCache.keys()].forEach(k => { if (k.startsWith('stock:')) { const u = mediaCache.get(k); if (u.startsWith('blob:')) URL.revokeObjectURL(u); mediaCache.delete(k); } });
    if (S && seqName() === seq) remount();
    const un = (j.unused || []).length ? ` · moved to Downloads/_unused: ${j.unused.join(', ')}` : '';
    const msg = j.state === 'done' ? `${seq}: ${j.ok}/${j.n} stock originals ready in Downloads ✓ the preview plays them now${un}` : `${seq} stock: ${j.step}${un}`;
    status(msg); $('#sendMsg').innerHTML = esc(msg); paintStock(); };
  stockPoll = setTimeout(tick, 800);
}

/* ---------- your photos / videos as suggestions ---------- */
const MEDIA_TYPES = [{ description: 'Photo or video', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif'], 'video/*': ['.mp4', '.mov', '.m4v', '.webm'] } }];
const mediaCache = new Map();
async function projectDir(mode) { const dir = await kvGet('folder:' + P.id); if (!dir) return null;
  try { let p = await dir.queryPermission({ mode }); if (p !== 'granted') p = await dir.requestPermission({ mode }); return p === 'granted' ? dir : null; } catch (e) { return null; } }
async function addMedia(t) {
  let file; try { const [h] = await window.showOpenFilePicker({ id: 'planner-suggest', types: MEDIA_TYPES }); file = await h.getFile(); } catch (e) { return null; }
  const isVid = file.type.startsWith('video'), id = 'u' + Date.now().toString(36);
  const m = { id, type: isVid ? 'video' : 'image', name: file.name, t0: t, t1: +Math.min(S.duration, t + 3).toFixed(3), x: 35, y: 8, w: 30, w0: 30, note: '' };
  if (isVid) { try { const d = await new Promise(r => { const vv = document.createElement('video'); vv.preload = 'metadata'; vv.onloadedmetadata = () => r(vv.duration); vv.onerror = () => r(3); vv.src = URL.createObjectURL(file); setTimeout(() => r(3), 4000); }); m.t1 = +Math.min(S.duration, t + Math.max(0.5, d || 3)).toFixed(3); } catch (e) {} }
  mediaCache.set(id, URL.createObjectURL(file));
  const dir = await projectDir('readwrite'); let saved = false;
  if (dir) { try { let base = dir, pre = ''; try { base = await dir.getDirectoryHandle('Planner App'); pre = 'Planner App/'; } catch (e) {}
      const sub = await base.getDirectoryHandle('suggestions', { create: true }); const fname = `${(S.name || S.id)}-${id}-${file.name}`.replace(/[\\/:*?"<>|]+/g, '-');
      const w = await (await sub.getFileHandle(fname, { create: true })).createWritable(); await w.write(file); await w.close(); m.file = pre + 'suggestions/' + fname; saved = true; } catch (e) {} }
  if (!saved && !isVid && file.size < 2.5e6) { m.data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); }); saved = true; }
  if (!saved) status('Link the project folder (with save permission) so Claude can get this file. It shows here for now.');
  S.review.media.push(m); tl && tl.redraw(); status(`Added ${file.name} at ${t.toFixed(2)} s · drag it, resize it, and write a note for Claude`);
  return m;
}
/* v17.17: B-roll files (and their thumbnails) live in the project folder, e.g. "Planner App/broll/P2 gym 01.mp4" */
/* v17.25: "again" = how many ways already failed for this clip (0, 1, 2), see loadClip in engine.js */
async function brollSrc(f, b, again = 0) {
  const st = stockEntry(b);   // v17.23: the approved original
  if (st && again < 2) { if (again) { mediaCache.delete('stock:' + st.play); await helperFresh(); } const u = await stockSrc(st); if (u) return u; }
  if (!f) return ''; if (/^(data:|blob:|https?:)/.test(f)) return f;
  if (!again) { const u = await mediaSrc({ id: f, file: f }); if (u) return u; }
  return helperClip(f, again); }
/* a clip in the project's Downloads that the linked folder cannot give (it is often only "Planner App"): the helper plays it.
   First the file itself; if that does not play (codec, old link after a helper restart), its light H.264 copy */
let freshT = 0, freshP = null;
const helperFresh = () => { if (!freshP || Date.now() - freshT > 3000) { freshT = Date.now(); freshP = helperPing(); } return freshP; };
async function helperClip(f, again) {
  const rel = String(f).replace(/\\/g, '/'); if (!fh || !/^Downloads\/.+\.(mp4|m4v|mov|webm|mkv)$/i.test(rel)) return '';
  if (again || !(helper && helper.mediaToken)) await helperFresh();
  if (!fh || !P || !helper || !helper.stock || !helper.mediaToken) return '';
  return `${HELPER}/media?file=${encodeURIComponent(fh.name)}&project=${encodeURIComponent(P.id)}&p=${encodeURIComponent(again ? 'preview-cache/' + rel + '.mp4' : rel)}&t=${helper.mediaToken}`; }
const speakerName = () => (S && S.speaker) || P.speaker || (/impact/i.test((P.name || '') + ' ' + (P.client || '')) ? 'Richard' : 'the speaker');
async function mediaSrc(m) { const key = m.file || m.id; if (m.data) return m.data; if (mediaCache.has(key)) return mediaCache.get(key); if (mediaCache.has(m.id)) return mediaCache.get(m.id);
  const baseId = String(m.id).replace(/^p\d+/, ''); if (mediaCache.has(baseId)) return mediaCache.get(baseId);
  if (!m.file) return ''; const dir = await kvGet('folder:' + P.id); if (!dir) return '';
  try { if ((await dir.queryPermission({ mode: 'read' })) !== 'granted') return ''; const f = await fileFromFolder(dir, m.file); if (!f) return ''; const u = URL.createObjectURL(f); mediaCache.set(key, u); return u; } catch (e) { return ''; } }
function mediaText(s) { return (s.review.media || []).map(m => `My ${m.type === 'video' ? 'video' : 'photo'} suggestion “${m.name}” (${m.file ? 'file: ' + m.file : m.data ? 'image embedded in the project file' : 'not saved to the folder'}): show it ${m.t0.toFixed(2)}–${m.t1.toFixed(2)} s at x ${m.x} y ${m.y} width ${m.w} (cqw of frame width)${m.note ? ' · note: ' + m.note : ''}`); }

/* ---------- Apply all changes: every tab's notes and edits in one request ---------- */
function seqText(s) {
  const r = s.review, L = [`== ${s.name || s.id.toUpperCase()} (${s.version || ''})${r.approved ? ' · APPROVED' : ''}`];
  (orig[s.id] || []).forEach(b => { const bits = [];
    if (r.picks[b.id]) bits.push(r.picks[b.id]); if ((r.notes[b.id] || '').trim()) bits.push('note: ' + r.notes[b.id].trim());
    const mv = Object.entries(r.moves || {}).filter(([k]) => k.startsWith(b.id + ':') && !/\bguide\b/.test((b.els[+k.split(':')[1]] || {}).cls || '')); if (mv.length) bits.push('moved (apply exactly, cqw of frame width): ' + mv.map(([k, m]) => `el#${k.split(':')[1]} x${m.x >= 0 ? '+' : ''}${m.x} y${m.y >= 0 ? '+' : ''}${m.y}${Math.abs((m.s || 1) - 1) > .001 ? ' size ' + Math.round(m.s * 100) + '%' : ''}`).join('; '));
    const tm = Object.entries(s.timeline || {}).filter(([k]) => k.startsWith(b.id + ':')); if (tm.length) bits.push('timeline (apply exactly): ' + tm.map(([k, v]) => `el#${k.split(':')[1]} in ${(+v.in).toFixed(2)} s, out ${(+v.out).toFixed(2)} s${Math.abs(v.off || 0) > .004 ? ' (whole clip moved)' : ''}`).join('; '));
    const ks = (r.cams || []).filter(k => k.t >= b.t0 && k.t < b.t1); if (ks.length) bits.push('my zoom/pan (use exactly): ' + ks.map(k => `${k.t.toFixed(2)} s zoom ${Math.round(k.s * 100)}% x ${k.x}% y ${k.y || 0}%${easeText(k.ease) ? ` (${easeText(k.ease)})` : ''}`).join('; '));
    (r.drawings || []).filter(d => d.beat === b.id).forEach(d => bits.push(`drawing at 0:${d.t.toFixed(1)}${d.note ? ': ' + d.note : ''} (sketch in project file)`));
    { const lt = lookText(s, b.id); if (lt) bits.push(lt.slice(3)); }
    if (bits.length) L.push(`${b.id} (${b.title}): ${bits.join(' · ')}`); });
  joinText(s).forEach(x => L.push(x));
  directText(s).forEach(x => L.push(x));
  if (ideaText(s)) L.push(ideaText(s));
  mediaText(s).forEach(x => L.push(x));
  layersText(s).forEach(x => L.push(x));
  if (ownText(s)) L.push(ownText(s).trim());
  marksText(s).forEach(x => L.push(x));
  vcutLines(s).forEach(x => L.push(x));
  refsText(s, orig[s.id] || s.beats).forEach(x => L.push(x));
  if ((r.general || '').trim()) L.push('General: ' + r.general.trim());
  return L;
}
$('#ccBadge').onclick = async () => {
  await helperPing();
  if (helper && helper.claude && !helperOld() && locState !== 'missing') { status(`Claude Code is connected (Planner Helper ${helper.helper})` + (helper.found ? ` · this project: ${helper.found}` : '')); helperLocate(); return; }
  let copied = false; try { await navigator.clipboard.writeText(SETUP_CMD); copied = true; } catch (e) {}
  await ask((copied ? (helperOld() ? 'Update command copied. ' : 'Setup command copied. ') : '') + (helperOld() ? 'To update the Planner Helper (so Revise uses the model and effort you pick): ' : 'To let Claude Code on this computer do your requests: ') + (IS_MAC ? 'open Terminal (Cmd+Space → type Terminal), paste the command (Cmd+V)' : 'open PowerShell (Start → type PowerShell), paste the command (right-click)') + ' and press Enter. Then reload this page.\n\n' + SETUP_CMD, 'OK', 'Close');
};
$('#applyAllBtn').onclick = async () => {
  if (!P) return; checkpoint(true);
  const list = P.sequences.filter(s => !s.mirror && (editCount(s) || s.review.approved));
  if (!list.length) { status('No changes yet in any tab'); return; }
  const summary = ['Apply all my changes (revise every tab listed; tabs marked APPROVED need no changes unless they have notes):'].concat(...list.map(seqText), brandText(P) ? [brandText(P)] : []).join('\n');
  remember(list.filter(s => !s.review.approved || editCount(s)));
  const sent0 = list.map(s => s.review.sent); markSent(list);
  const ok = await save({ kind: 'revise-all', sequence: 'all', sequences: list.map(s => s.id), at: new Date().toISOString(), summary });
  if (!ok) { list.forEach((s, i) => { s.review.sent = sent0[i]; }); return; }
  const line = '/planner apply all changes';
  const names = [];
  list.forEach(s => { const n = s.name || s.id.toUpperCase(); if (!s.review.approved || editCount(s)) { names.push(n); jobs[n.toLowerCase()] = { seq: n, pct: 0, step: 'Waiting for Claude', state: 'waiting', since: new Date().toISOString() }; } });
  const mode = await dispatch(line, names);
  $('#sendMsg').innerHTML = `All changes (${list.map(s => esc(s.name || s.id)).join(', ')}) saved in <b>${esc(fh.name)}</b> ✓ ` + sentText(mode, line);
  status(mode === 'code' ? 'Claude Code is applying all changes' : mode === 'copied' ? 'Copied: ' + line : 'Saved');
  paintTabs(); pollSoon();
};

/* ---------- notes grow while you type ---------- */
const grow = t => { t.style.height = 'auto'; t.style.height = Math.min(window.innerHeight * 0.45, Math.max(130, t.scrollHeight + 4)) + 'px'; };
document.addEventListener('focusin', e => { const t = e.target; if (t.tagName === 'TEXTAREA' && t.closest('.side')) { t.classList.add('big'); grow(t); } });
document.addEventListener('input', e => { const t = e.target; if (t.tagName === 'TEXTAREA' && t.classList.contains('big')) grow(t); });
document.addEventListener('focusout', e => { const t = e.target; if (t.tagName === 'TEXTAREA' && t.classList.contains('big')) { t.classList.remove('big'); t.style.height = ''; } });

/* ---------- timeline height: drag the bar above it (like Premiere) ---------- */
(() => { const sp = $('#tlSplit'); if (!sp) return; const setH = h => { h = Math.max(150, Math.min(window.innerHeight - 260, h)); document.documentElement.style.setProperty('--tlh', h + 'px'); return h; };
  const saved = +localStorage.getItem('planner-tlh'); if (saved) setH(saved);
  let d = null; sp.addEventListener('pointerdown', e => { e.preventDefault(); d = { y: e.clientY, h: $('#timeline').getBoundingClientRect().height }; sp.setPointerCapture(e.pointerId); sp.classList.add('on'); });
  sp.addEventListener('pointermove', e => { if (d) setH(d.h - (e.clientY - d.y)); });
  sp.addEventListener('pointerup', () => { if (!d) return; d = null; sp.classList.remove('on'); localStorage.setItem('planner-tlh', parseInt(getComputedStyle(document.documentElement).getPropertyValue('--tlh')) || 300); window.dispatchEvent(new Event('resize')); });
  window.addEventListener('resize', () => { const v = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--tlh')); if (v) setH(v); }); })();

/* ---------- small dialog ---------- */
function ask(text, yes, no) { return new Promise(r => { const d = $('#dlg'); d.querySelector('p').textContent = text; d.querySelector('.yes').textContent = yes; d.querySelector('.no').textContent = no;
  d.querySelector('.yes').onclick = () => { d.close(); r(true); }; d.querySelector('.no').onclick = () => { d.close(); r(false); }; d.showModal(); }); }

/* ---------- start screen ---------- */
async function paintRecent() {
  const list = (await kvGet('recent')) || [];
  $('#recent').innerHTML = list.length ? list.map((r, i) => `<li><button type="button" data-i="${i}">📄 <b>${esc(r.name)}</b><small>${new Date(r.at).toLocaleString()}</small></button></li>`).join('') : '<li class="none">No projects yet. Open a .planner file to start.</li>';
  $('#recent').querySelectorAll('button').forEach(b => b.onclick = async () => { try { await openHandle(list[+b.dataset.i].h); } catch (e) { status('Could not open: ' + (e?.message || e)); } });
}
async function goStart() { if (!(await confirmDiscard())) return; tl && tl.destroy(); tools && tools.destroy(); tl = tools = null; P = S = null; fh = null; $('#work').hidden = true; $('#start').hidden = false; paintRecent(); paintTitle(); }

/* ---------- menu + keys ---------- */
document.addEventListener('click', e => { const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
  if (a === 'open') openPicker(); else if (a === 'save') save(); else if (a === 'saveas') saveAs(); else if (a === 'home') goStart(); });
document.addEventListener('keydown', e => { if (!(e.ctrlKey || e.metaKey)) return; const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); e.shiftKey ? saveAs() : save(); } else if (k === 'o') { e.preventDefault(); openPicker(); }
  else if (P && P.sequences.length > 1 && (e.key === 'PageDown' || e.key === 'PageUp')) { e.preventDefault(); const i = P.sequences.indexOf(S) + (e.key === 'PageDown' ? 1 : -1); if (P.sequences[i]) switchSeq(P.sequences[i].id); } }, true);
window.addEventListener('beforeunload', e => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
/* v17.11: a press on the preview area clears any stray text selection */
document.addEventListener('pointerdown', e => { if (e.target.closest && e.target.closest('.monitor')) { const sl = window.getSelection(); if (sl && sl.rangeCount && !e.target.closest('input,textarea')) sl.removeAllRanges(); } }, true);
$('#fileInput').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { const d = normalize(JSON.parse(await f.text())); if (!d) throw new Error('not a planner project'); fh = null; await load(d); status('Opened ' + f.name + ' · use Save As… once to choose where it saves'); } catch (err) { console.error(err); await ask('Could not open: ' + err.message, 'OK', 'Close'); } };
window.addEventListener('unhandledrejection', e => console.error('[Planner] error', e.reason));

if ('launchQueue' in window) launchQueue.setConsumer(async p => { if (p.files && p.files[0]) { try { await openHandle(p.files[0]); } catch (e) { status('Could not open: ' + e.message); } } });
if (!canFS) $('#fsNote').hidden = false;
paintRecent();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
window.__planner = { load: d => { fh = null; return load(normalize(d)); }, peek: () => ({ S, summary: S ? summary('revise') : '', seq: S ? seqText(S).join('\n') : '' }), mountFile: f => mount(f), switchSeq: id => switchSeq(id), seek: t => tl && tl.seek(t), dispatch: (l, n) => dispatch(l, n), _fh: h => { fh = h; } };

/* 📎 inspiration on every note box (paste / drop / pick images and videos) */
refs = wireRefs({ getS: () => S, saveFile, srcOf: r => mediaSrc({ id: r.id, file: r.file, data: r.data }), onChange: () => { changedNow(); }, status });

/* v17.18: Editing Office link. Every 1.5 s the open project, its parts and what Claude is doing go to
   localStorage "editingOffice", which office.html (same site) reads to move its pixel team. */
function publishOffice() {
  try {
    if (!P) { localStorage.setItem('editingOffice', JSON.stringify({ ts: Date.now(), project: null })); return; }
    const seqs = (P.sequences || []).filter(s => !s.mirror).map(s => ({ id: s.id, name: s.name || s.id, label: s.label || '', version: s.version || '', approved: !!(s.review && s.review.approved) }));
    const cur = hq && hq.job && hq.job.state === 'running' ? hq.job : null;
    const jl = Object.values(jobs || {}).map(j => ({ seq: j.seq, pct: j.pct, step: j.step, state: j.state }));
    const lead = cur || jl.find(j => j.state === 'working') || null;
    const b = P.brand || null;
    localStorage.setItem('editingOffice', JSON.stringify({
      ts: Date.now(), project: P.name || P.id, client: P.client || '', id: P.id, cur: S && S.id, seqs,
      brand: b ? { colors: (b.colors || []).map(c => ({ name: c.name, hex: c.hex, use: c.use })), fonts: (b.fonts || []).map(f => ({ role: f.role, family: f.family, use: f.use })), rules: b.rules || '' } : null,
      running: lead ? { seq: lead.seq, kind: lead.kind || '', step: lead.step || '', pct: lead.pct } : null,
      queue: hq && hq.queue ? hq.queue.map(q => ({ seq: q.seq, kind: q.kind })) : [],
      jobs: jl
    }));
  } catch (e) {}
}
setInterval(publishOffice, 1500);
