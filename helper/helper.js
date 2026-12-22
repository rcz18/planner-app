#!/usr/bin/env node
/* Planner Helper: lets the Planner app (https://rcz18.github.io/planner-app) run Claude Code on this computer.
   It only listens on 127.0.0.1, only answers the Planner app, and only runs "/planner …" requests
   for .planner files inside the projects folder you picked. No dependencies. */
'use strict';
const http = require('http'), fs = require('fs'), fsp = fs.promises, path = require('path'), os = require('os'), { spawn, spawnSync } = require('child_process');

const VERSION = '1.8.1';   /* 1.8.0: /stocksearch, more stock clips for a B-roll clip; 1.7.0: Export "Local": no Claude at all, any hook or part */
const DIR = __dirname;
const CFG_FILE = path.join(DIR, 'config.json');
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch (e) {}
const PORT = +cfg.port || 47321;
const ROOT = path.resolve(cfg.root || os.homedir());
/* every place a project can live: the folder picked in setup, any extra cfg.roots, and the usual ones found on this computer
   (Google Drive "My Drive/Video Production" on any drive letter, Documents/Planner App). Projects can sit in any of them. */
function existingDir(p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }
function autoRoots() {
  const out = [], home = os.homedir();
  if (process.platform === 'win32') for (const L of 'DEFGHIJKLMNOPQRSTUVWXYZ') out.push(L + ':\\My Drive\\Video Production', L + ':\\Video Production');
  out.push(path.join(home, 'Documents', 'Planner App'), path.join(home, 'Google Drive', 'My Drive', 'Video Production'), path.join(home, 'My Drive', 'Video Production'));
  try { for (const d of fs.readdirSync(path.join(home, 'Library', 'CloudStorage'))) if (/^GoogleDrive/i.test(d)) out.push(path.join(home, 'Library', 'CloudStorage', d, 'My Drive', 'Video Production')); } catch (e) {}
  return out;
}
/* 1.4.1: roots are checked every time (not only at start-up), so a Google Drive letter (J:) that mounts after the helper started still counts */
const roots = () => [...new Set([ROOT].concat(cfg.roots || [], autoRoots()).map(r => path.resolve(String(r))))].filter(existingDir);
const inRoots = p => roots().some(r => { const rel = path.relative(r, p); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); });
const ORIGINS = ['https://rcz18.github.io'].concat(cfg.origins || []);
if (process.platform !== 'win32') {
  const extra = [cfg.claude && path.dirname(cfg.claude), path.dirname(process.execPath), path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean);
  process.env.PATH = [...new Set(extra.concat(String(process.env.PATH || '').split(':')).filter(Boolean))].join(':');
}
const LOGS = path.join(DIR, 'logs'); try { fs.mkdirSync(LOGS, { recursive: true }); } catch (e) {}
const log = (...a) => { const line = new Date().toISOString() + ' ' + a.join(' '); try { fs.appendFileSync(path.join(LOGS, 'helper.log'), line + '\n'); } catch (e) {} if (process.stdout.isTTY) console.log(line); };

/* ---------- find Claude Code ---------- */
function findClaude() {
  const cands = [cfg.claude,
    path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude'),
    process.platform === 'win32' ? path.join(process.env.APPDATA || '', 'npm', 'claude.cmd') : '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'].filter(Boolean);
  for (const c of cands) { try { if (fs.statSync(c).isFile()) return c; } catch (e) {} }
  return null;
}

/* ---------- find the project file the app has open (the browser does not tell us its full path) ---------- */
const SKIP = new Set(['Adobe Premiere Pro Captured and Generated', 'Motion Graphics Template Media', 'Animation Composer', 'Downloads', 'Mogrts', 'media', 'Library', 'node_modules', '.git', '.backups', 'Assets', 'Export', 'Adobe Premiere Pro Auto-Save', 'Adobe Premiere Pro Video Previews', 'Adobe Premiere Pro Audio Previews', '$RECYCLE.BIN', 'System Volume Information']);
const KNOWN_FILE = path.join(DIR, 'known.json');   // remembers where each project file lives, so a big Google Drive folder is not searched every time
const known = new Map(Object.entries((() => { try { return JSON.parse(fs.readFileSync(KNOWN_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return {}; } })())); // "name|id" → path
const saveKnown = () => { try { fs.writeFileSync(KNOWN_FILE, JSON.stringify(Object.fromEntries(known), null, 1)); } catch (e) {} };
const locating = new Map();   // "name|id" → { state: 'finding'|'found'|'missing', path, promise, since }
function locate(name, id) {   // starts (or joins) a background search; never throws
  const key = name + '|' + id, cur = locating.get(key);
  if (cur && (cur.state === 'finding' || cur.state === 'found' || Date.now() - cur.since < 10000)) return cur;
  const st = { state: 'finding', path: null, since: Date.now() };
  st.promise = findPlanner(name, id).then(p => { st.state = p ? 'found' : 'missing'; st.path = p; st.since = Date.now(); return p; }, e => { st.state = 'missing'; st.error = e.message; return null; });
  locating.set(key, st); return st;
}
async function findPlanner(name, id) {
  const key = name + '|' + id, hit = known.get(key);
  if (hit && inRoots(hit) && await matches(hit, id)) return hit;
  const found = [], t0 = Date.now();
  async function walk(d, depth) {
    if (depth > 8 || found.length > 20 || Date.now() - t0 > 15 * 60000) return;
    let ents; try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) if (e.isFile() && e.name === name) found.push(path.join(d, e.name));   // files here first, then the folders
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue;
      await walk(path.join(d, e.name), depth + 1);
      if (found.length) { for (const f of found) if (await matches(f, id)) return; }   // stop as soon as the right file turns up
    }
  }
  for (const r of roots()) {
    log('searching for', name, 'in', r);
    await walk(r, 0);
    log('search done', name, 'in', r, found.length, 'found', Math.round((Date.now() - t0) / 1000) + 's');
    let best = null, bestT = 0;
    for (const p of found) { if (!(await matches(p, id))) continue; const t = (await fsp.stat(p)).mtimeMs; if (t > bestT) { best = p; bestT = t; } }
    if (best) { known.set(key, best); saveKnown(); return best; }
    found.length = 0;
  }
  return null;
}
async function matches(p, id) {
  try { const fd = await fsp.open(p, 'r'); const b = Buffer.alloc(4096); await fd.read(b, 0, 4096, 0); await fd.close();
    const m = /"id"\s*:\s*"([^"]*)"/.exec(b.toString('utf8')); return !id || (m && m[1] === id); } catch (e) { return false; }
}
function projectRoot(file) { const d = path.dirname(file); return ['planner app', 'projectfiles'].includes(path.basename(d).toLowerCase()) ? path.dirname(d) : d; }

/* ---------- the queue: one job runs at a time, the rest wait their turn ---------- */
let job = null, child = null, seq = 0;
const queue = [], history = [];
function stepFrom(ev) {
  if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
    for (const c of ev.message.content.slice().reverse()) {
      if (c.type === 'tool_use') {
        const i = c.input || {};
        const what = i.description || (i.file_path && path.basename(i.file_path)) || i.pattern || i.skill || i.command || '';
        return { tool: true, text: (c.name + (what ? ': ' + String(what) : '')).slice(0, 90) };
      }
      if (c.type === 'text' && c.text && c.text.trim()) return { tool: false, text: c.text.trim().split('\n')[0].slice(0, 140) };
    }
  }
  return null;
}
function parse(command) {   // "/planner revise P2" → { kind: 'revise', seq: 'P2' }
  const w = String(command || '').replace(/^\/planner\s*/, '').trim().split(/\s+/);
  const kind = (w[0] || 'request').toLowerCase();
  if (kind === 'apply' && /^all$/i.test(w[1] || '')) return { kind: 'apply all changes', seq: 'all' };
  return { kind, seq: w[1] || '', beat: w[2] || '' };
}
/* model / effort for one job (the app's pickers beside Revise); anything unexpected is ignored */
const MODEL_RE = /^[A-Za-z0-9._:\[\]-]{1,80}$/, EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const pickModel = m => typeof m === 'string' && MODEL_RE.test(m) ? m : '';
const pickEffort = e => EFFORTS.includes(e) ? e : '';
let effortCheck = { at: 0, ok: false };
function effortOk(claude) {   // older Claude Code has no --effort: ask its --help once in a while instead of failing the job
  if (Date.now() - effortCheck.at < 10 * 60 * 1000) return effortCheck.ok;
  let ok = false;
  try { const r = spawnSync(claude, ['--help'], { encoding: 'utf8', timeout: 30000, windowsHide: true, shell: /\.(cmd|bat)$/i.test(claude) }); ok = /--effort\b/.test(String(r.stdout || '') + String(r.stderr || '')); } catch (e) {}
  effortCheck = { at: Date.now(), ok }; log('claude --effort', ok ? 'supported' : 'not supported (update Claude Code to use it)'); return ok;
}
const pub = j => j && { id: j.id, local: !!j.local, seq: j.seq, kind: j.kind, beat: j.beat, command: j.command, model: j.model || '', effort: j.effort || '', file: path.basename(j.file || ''), state: j.state, step: j.step, pct: j.pct, steps: j.steps.slice(-8),
  queuedAt: j.queuedAt, started: j.started, ended: j.ended, result: j.result };
function snapshot() { return { job: pub(job && job.state === 'running' ? job : job), running: !!child, queue: queue.map(pub), history: history.slice(0, 15).map(pub), helper: VERSION }; }
async function readStatusPct(j) {   // the % Claude writes into planner-status.json (if any)
  for (const f of [path.join(path.dirname(j.file), 'planner-status.json'), path.join(path.dirname(j.file), 'Planner App', 'planner-status.json')]) {
    try { const st = JSON.parse(await fsp.readFile(f, 'utf8')); const it = (st.jobs || []).find(x => String(x.seq).toLowerCase() === String(j.seq).toLowerCase() && (!x.at || x.at >= j.started || x.state !== 'done'));
      if (it && +it.pct) return Math.min(99, +it.pct); } catch (e) {}
  }
  return 0;
}
async function enqueue({ file, project, command, request, model, effort, local }) {
  const isLocal = local === true && /^\/planner\s+export\s/i.test(command || '');
  if (!/^\/planner(\s+[\w .,#&()'-]{1,80})?$/.test(command || '')) throw Object.assign(new Error('Only /planner requests can be run.'), { code: 400 });
  if (!/\.planner$/i.test(file || '') || /[\\/]/.test(file)) throw Object.assign(new Error('Bad project file name.'), { code: 400 });
  if (!isLocal && !findClaude()) throw Object.assign(new Error('Claude Code is not installed on this computer. Run the Planner Helper setup again.'), { code: 412 });
  const loc = locate(file, project);
  const pf = loc.state === 'found' ? loc.path : await Promise.race([loc.promise, new Promise(r => setTimeout(() => r(undefined), 15000))]);
  if (pf === null) throw Object.assign(new Error(`Could not find "${file}" in ${roots().join(' or ')}. Move it into one of those folders, or run the Planner Helper setup again and pick its folder.`), { code: 404 });
  const rq = request && typeof request === 'object' ? request : null;
  const jm = pickModel(model || (rq && rq.model)), je = pickEffort(effort || (rq && rq.effort));
  const same = queue.find(q => (pf ? q.file === pf : q.name === file) && q.command === command);
  if (same) { if (jm) same.model = jm; if (je) same.effort = je; if (rq) same.request = rq; same.local = isLocal; return { id: same.id, file: pf, position: queue.indexOf(same) + 1 + (child ? 1 : 0), queued: true }; }
  const p = parse(command);
  const j = { id: ++seq, local: isLocal, file: pf || null, name: file, ready: pf ? null : loc.promise, command, request: rq, model: jm, effort: je, ...p, state: 'queued', step: pf ? 'Waiting in line' : 'Finding the project file…', pct: 0, steps: [], lines: [], queuedAt: new Date().toISOString(), result: null };
  queue.push(j); log('queued', j.id, command, '(' + queue.length + ' waiting)');
  setImmediate(next);
  return { id: j.id, file: pf, position: queue.indexOf(j) + 1 + (child ? 1 : 0), queued: !!child };
}
let waitingFile = false;
function next() {
  if (child || waitingFile || !queue.length) return;
  const head = queue[0];
  if (!head.file) {   // its project file is still being looked for: wait for that, then go on
    waitingFile = true; head.step = 'Finding the project file…';
    head.ready.then(p => { waitingFile = false;
      if (p) { head.file = p; head.step = 'Waiting in line'; }
      else { queue.splice(queue.indexOf(head), 1); head.state = 'error'; head.step = `Could not find "${head.name}" in ${roots().join(' or ')}`; finish(head); return; }
      setImmediate(next); });
    return;
  }
  const j = queue.shift(); job = j;
  if (fastOk(j)) return runFast(j);
  if (j.local) { j.state = 'error'; j.step = 'Local export is missing on this computer (fastexport folder). Run the helper setup again.'; finish(j); return; }
  const claude = findClaude(); if (!claude) { j.state = 'error'; j.step = 'Claude Code is not installed'; finish(j); return; }
  const cwd = projectRoot(j.file);
  const prompt = `Use the planner skill.\nProject file: ${j.file}\nComputer: ${process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows PC' : process.platform}\nRequest: ${j.command}\n${j.request ? 'Request details for THIS job (the project file\'s `request` field may already be a newer queued request, so use these): ' + JSON.stringify(j.request).slice(0, 60000) + '\n' : ''}${j.fastNote ? j.fastNote + '\n' : ''}${focusNote(j)}Do the request now, from start to finish, without asking questions. Reply to the user in short, simple Taglish at the end.`;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
    '--allowedTools', 'Read,Write,Edit,MultiEdit,Glob,Grep,Bash,' + (process.platform === 'win32' ? 'PowerShell,' : '') + 'WebFetch,WebSearch,TodoWrite,Skill,Task'];
  let model = cfg.model; try { model = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, '')).model; } catch (e) {}   // read fresh, so a fixed config works without a restart
  if (j.model) model = j.model;   // picked beside Revise in the app
  if (model && MODEL_RE.test(model)) args.push('--model', model);
  if (j.effort && effortOk(claude)) args.push('--effort', j.effort);
  const logFile = path.join(LOGS, `job-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  Object.assign(j, { state: 'running', step: 'Starting Claude Code…', pct: 3, started: new Date().toISOString() });
  log('job', j.id, j.command, j.file, (j.model || model || 'default model') + (j.effort ? ' · effort ' + j.effort : ''));
  const isCmd = /\.(cmd|bat)$/i.test(claude);
  try { child = spawn(claude, args, { cwd, windowsHide: true, shell: isCmd, env: { ...process.env, PLANNER_FILE: j.file, PONYTAIL_DEFAULT_MODE: 'off' } }); }   // the Ponytail plugin ("smallest version that works") is for coding, not for graphics
  catch (e) { j.state = 'error'; j.step = 'Could not start Claude Code: ' + e.message; finish(j); return; }
  child.stdin.end(prompt);
  const out = fs.createWriteStream(logFile);
  let buf = '', tools = 0;
  const tick = setInterval(async () => { if (j.state !== 'running') return clearInterval(tick);
    const mins = (Date.now() - Date.parse(j.started)) / 60000, est = Math.min(92, 5 + tools * 6 + mins * 4);
    j.pct = Math.round(Math.max(j.pct, est, await readStatusPct(j))); }, 2000);
  child.stdout.on('data', d => { out.write(d); buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch (e) { continue; }
      const s = stepFrom(ev); if (s) { if (s.tool) tools++; j.step = s.text; j.steps.push({ t: new Date().toISOString(), text: s.text, said: !s.tool }); if (j.steps.length > 60) j.steps.shift(); }
      if (ev.type === 'result') { j.result = { ok: !ev.is_error, text: String(ev.result || '').slice(0, 2000), turns: ev.num_turns, seconds: Math.round((ev.duration_ms || 0) / 1000) }; }
    } });
  let err = ''; child.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); out.write(d); });
  child.on('error', e => { j.state = 'error'; j.step = 'Could not start Claude Code: ' + e.message; });
  child.on('close', code => {
    out.end(); clearInterval(tick);
    if (j.state === 'running') {
      const ok = code === 0 && (!j.result || j.result.ok);
      j.state = ok ? 'done' : 'error';
      j.step = ok ? 'Done' : (/login|log in|authenticat/i.test(err + (j.result && j.result.text || '')) ? 'Claude Code is not logged in. Open a terminal, type claude, and log in.' : (j.result && j.result.text || err.trim().split('\n').pop() || 'Claude Code stopped (code ' + code + ')').slice(0, 200));
    }
    child = null; finish(j);
  });
}
/* ---------- 1.6.0: FAST EXPORT. "/planner export P1" runs fastexport/export_fast.py with no Claude: camera = an adjustment
   layer with Transform keys, only the graphics frames with something on screen are rendered (all Chrome windows at once),
   smooth_glow, stock originals from Approve Stock, placed by one Claude Apply job. What it cannot do the Studio's way
   (framed stock panels, behind-speaker roto, camera blur…) goes to Claude as a short follow-up job; if the fast path
   fails, the normal Claude export runs. config.json "fastExport": false turns it off. ---------- */
const FAST_PY = path.join(DIR, 'fastexport', 'export_fast.py');
function fastOk(j) {
  let on = cfg.fastExport; try { on = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^﻿/, '')).fastExport; } catch (e) {}
  if (j.local) return !j.fastTried && !!j.seq && fs.existsSync(FAST_PY);
  return on !== false && !j.fastTried && j.kind === 'export' && /^p\d+$/i.test(j.seq || '') && fs.existsSync(FAST_PY);
}
function runFast(j) {
  j.fastTried = true;
  Object.assign(j, { state: 'running', step: j.local ? 'Local export…' : 'Fast export (no Claude)…', pct: 2, started: new Date().toISOString() });
  const args = ['-u', FAST_PY, j.file, j.seq]; if (j.request && j.request.at) args.push('--request-at', String(j.request.at));
  if (j.local) args.push('--local');
  log('fast export', j.id, j.seq, j.file);
  try { child = spawn(pythonExe(), args, { cwd: path.dirname(FAST_PY), windowsHide: true }); }
  catch (e) { child = null; if (j.local) { j.state = 'error'; j.step = 'Local export could not start: ' + e.message; return finish(j); } j.fastNote = 'The fast export could not start (' + e.message + '): do the whole export.'; j.state = 'queued'; queue.unshift(j); return setImmediate(next); }
  const out = fs.createWriteStream(path.join(LOGS, `fast-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`));
  let buf = '', last = null, err = '';
  child.stdout.on('data', d => { out.write(d); buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch (e) { continue; }
      if (ev.type === 'progress') { j.pct = Math.max(j.pct, Math.min(99, +ev.pct || 0)); j.step = String(ev.step || '').slice(0, 160); j.steps.push({ t: new Date().toISOString(), text: j.step, said: false }); if (j.steps.length > 60) j.steps.shift(); }
      else last = ev; } });
  child.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); out.write(d); });
  child.on('error', e => { err += String(e.message); });
  child.on('close', code => { out.end(); child = null;
    if (j.state === 'cancelled') return finish(j);
    if (j.local) {   // Local never hands anything to Claude: what it cannot do is only listed
      if (last && (last.type === 'done' || last.type === 'needs_claude')) { const miss = last.needs || []; j.state = 'done';
        j.step = (String(last.step || 'Done') + (miss.length ? ' · Hindi kinaya ng Local: ' + miss.join('; ') : '')).slice(0, 600); j.result = { ok: true, text: j.step, seconds: last.seconds, fast: true }; }
      else { j.state = 'error'; j.step = ('Local export failed: ' + String((last && last.error) || err.trim().split('\n').pop() || ('code ' + code))).slice(0, 300); }
      return finish(j); }
    if (last && last.type === 'done') { j.state = 'done'; j.step = String(last.step || 'Done').slice(0, 300); j.result = { ok: true, text: j.step, seconds: last.seconds, fast: true }; return finish(j); }
    const where = 'Fast export work folder: ' + ((last && last.work) || '~/render_fast') + '.';
    if (last && last.type === 'needs_claude') {
      j.fastNote = 'FAST EXPORT ALREADY DID most of this (no Claude): ' + last.step + '. ' + where + ' Do NOT render or place again the camera adjustment layer, graphics or stock it placed. Finish ONLY these, in the same Premiere sequence, in the planner style (render them, then put them in Premiere with ONE run of `python "' + path.join(DIR, 'fastexport', 'place_more.py') + '" <spec.json>` (read its top comment; about 10 s), never a hand-written place script): ' + (last.needs || []).join(' | ') + '. Its Premiere result: ' + String(last.result || '').slice(-1500);
      j.step = 'Fast export done; Claude finishes ' + (last.needs || []).length + ' item(s)';
    } else {
      j.fastNote = 'The fast export (no Claude) failed: ' + String((last && last.error) || err.trim().split('\n').pop() || ('code ' + code)).slice(0, 400) + '. ' + where + ' Do the whole export the normal way.';
      j.step = 'Fast export failed, Claude does it';
    }
    log('fast export', j.id, j.step); j.state = 'queued'; queue.unshift(j); setImmediate(next); });
}
/* Focused Revise: Claude gets only the beats the user commented on (focus.py), never the whole project file */
const FOCUS_PY = path.join(DIR, 'focus.py');
function focusNote(j) {
  if (j.kind !== 'revise' || !j.seq || !fs.existsSync(FOCUS_PY)) return '';
  try {
    const out = path.join(os.tmpdir(), `planner-focus-${process.pid}-${j.id}`);
    const r = spawnSync(pythonExe(), [FOCUS_PY, 'extract', j.file, j.seq, out], { encoding: 'utf8', timeout: 60000, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    if (r.status !== 0) { log('focus failed', j.id, String(r.stderr || '').slice(-300)); return ''; }
    const x = JSON.parse(String(r.stdout).trim().split('\n').pop());
    log('focus', j.id, j.seq, x.only.join(','), x.kb + ' KB of ' + x.fullKb + ' KB');
    return `FOCUSED REVISE (saves tokens; this replaces the skill's "Read" step and its rules for writing the project file): do NOT read, print or edit the .planner file. Your whole input is ${x.file} (part ${j.seq}, only ${x.wholePart ? 'all its beats' : 'beats ' + x.only.join(', ')}; picture paths in it are images you can Read). Still read the project's CLAUDE.md and keep planner-status.json updated. Change only the beats and css inside that JSON file, keeping its structure and leaving "planner", "seqId", "version", "requestAt" and "only" as they are. Then run: python "${FOCUS_PY}" merge "${x.file}" (it writes the beats into the project, bumps the version, clears the review and marks the request handled).\n`;
  } catch (e) { log('focus failed', j.id, e.message); return ''; }
}
function finish(j) {
  j.ended = new Date().toISOString(); if (j.state === 'done') j.pct = 100;
  history.unshift(j); if (history.length > 30) history.pop();
  log('job', j.id, j.state, j.step); child = null; setImmediate(next);
}
function cancel(id) {
  const i = queue.findIndex(q => q.id === +id);
  if (i >= 0) { const [j] = queue.splice(i, 1); j.state = 'cancelled'; j.step = 'Removed from the queue'; j.ended = new Date().toISOString(); history.unshift(j); return true; }
  if (job && job.id === +id && child) { job.state = 'cancelled'; job.step = 'Stopped'; killChild(); return true; }
  return false;
}
/* ---------- 1.5.0: Approve Stock Footage. Downloads the ORIGINAL of each stock clip a part uses into <project>/Downloads
   (stock_dl.py beside this file: reuses what is there, never downloads twice, old picks go to Downloads/_unused).
   One stock job at a time; it runs beside Claude jobs (it does not use Claude). ---------- */
const STOCK_PY = path.join(DIR, 'stock_dl.py');
/* 1.8.0: more stock for one clip, read from Envato's public search pages (watermarked previews; nothing is downloaded or licensed) */
const unHtml = s => String(s || '').replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function stockCards(html) {
  return html.split('data-testid="video-card"').slice(1).map(c => {
    const g = re => unHtml((re.exec(c) || [])[1]), href = g(/data-testid="title-link" href="(\/[^"]+-[A-Z0-9]{6,8})"/);
    return { id: 'envato:' + href.split('-').pop(), ar: +g(/--ar:([\d.]+)/) || 0, file: g(/<video[^>]* src="(https:\/\/[^"]+\.mp4[^"]*)"/), thumb: g(/ poster="(https:\/\/[^"]+)"/),
      name: g(/data-testid="title-link".*?<span[^>]*>([^<]+)</).trim(), url: href && 'https://elements.envato.com' + href }; }).filter(x => x.url && x.file && x.name); }
async function stockSearch(b) {
  const q = String(b.q || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 90), n = Math.max(1, Math.min(20, Math.round(+b.n) || 3));
  if (!q) throw Object.assign(new Error('This clip has no name to search with.'), { code: 400 });
  const seen = new Set(Array.isArray(b.skip) ? b.skip.map(String) : []), out = [];
  for (let pg = 1; pg <= 4 && out.length < n; pg++) {
    let r; try { r = await fetch('https://elements.envato.com/stock-video/' + q.split(' ').map(encodeURIComponent).join('+') + (pg > 1 ? '/pg-' + pg : ''), { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw Object.assign(new Error('Could not reach Envato. Check the internet and try again.'), { code: 502 }); }
    if (r.status === 404) break;
    if (!r.ok) throw Object.assign(new Error('Envato did not answer the search (' + r.status + '). Try again later.'), { code: 502 });
    const html = await r.text(), cards = stockCards(html);
    if (!cards.length) { if (pg === 1 && html.includes('video-card')) throw Object.assign(new Error('Envato changed its search page, so the helper cannot read it.'), { code: 502 }); break; }
    for (const { id, ar, ...x } of cards) if (out.length < n && !seen.has(id) && (b.tall ? ar < 1 : ar >= 1)) { seen.add(id); out.push({ ...x, src: 'Envato', at: 1, why: '' }); }
  }
  log('stock search', JSON.stringify(q), out.length + '/' + n); return out;
}
const stockQ = [], stockHist = []; let stockJob = null, stockSeq = 0;
const stockPub = j => j && { id: j.id, seq: j.seq, project: j.project, state: j.state, step: j.step, i: j.i, n: j.n, items: j.items, ok: j.ok, unused: j.unused, error: j.error, queuedAt: j.queuedAt, ended: j.ended };
function pythonExe() { return cfg.python || (process.platform === 'win32' ? 'python' : 'python3'); }
async function enqueueStock(b) {
  if (!/\.planner$/i.test(b.file || '') || /[\\/]/.test(b.file)) throw Object.assign(new Error('Bad project file name.'), { code: 400 });
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 60).map(x => ({ k: String(x.k || '').slice(0, 40), src: String(x.src || '').slice(0, 40), url: String(x.url || '').slice(0, 400), name: String(x.name || '').slice(0, 200), file: String(x.file || '').slice(0, 400) }));
  if (!items.length) throw Object.assign(new Error('This part has no stock clips.'), { code: 400 });
  if (!fs.existsSync(STOCK_PY)) throw Object.assign(new Error('stock_dl.py is missing beside helper.js. Run the Planner Helper setup again.'), { code: 412 });
  const loc = locate(b.file, b.project);
  const pf = loc.state === 'found' ? loc.path : await Promise.race([loc.promise, new Promise(r => setTimeout(() => r(undefined), 15000))]);
  if (!pf) throw Object.assign(new Error(`Could not find "${b.file}" yet. Try again in a moment.`), { code: 404 });
  const seqName = String(b.seq || '').slice(0, 20);
  const same = stockQ.find(q => q.file === pf && q.seq === seqName); if (same) { same.items = items; same.n = items.length; return stockPub(same); }
  const j = { id: ++stockSeq, file: pf, root: projectRoot(pf), project: String(b.project || '').slice(0, 80), seq: seqName, projectName: String(b.projectName || '').slice(0, 80),
    frame: { w: +(b.frame && b.frame.w) || 1920, h: +(b.frame && b.frame.h) || 1080 }, items, n: items.length, i: 0, state: 'queued', step: 'Waiting in line', queuedAt: new Date().toISOString() };
  stockQ.push(j); log('stock queued', j.id, j.seq, items.length + ' clips'); setImmediate(nextStock); return stockPub(j);
}
function nextStock() {
  if (stockJob || !stockQ.length) return;
  const j = stockJob = stockQ.shift(); j.state = 'running'; j.step = 'Starting…';
  const jf = path.join(os.tmpdir(), `planner-stock-${process.pid}-${j.id}.json`);
  fs.writeFileSync(jf, JSON.stringify({ root: j.root, plannerFile: j.file, project: j.project, seq: j.seq, frame: j.frame, projectName: j.projectName, items: j.items }));
  let ch; try { ch = spawn(pythonExe(), ['-u', STOCK_PY, jf], { cwd: DIR, windowsHide: true }); }
  catch (e) { j.state = 'error'; j.error = j.step = 'Could not start Python: ' + e.message; return endStock(j, jf); }
  let buf = '', err = '';
  ch.stdout.on('data', d => { buf += d; let k;
    while ((k = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1); if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch (e) { continue; }
      if (ev.type === 'progress') { j.step = ev.step; if (Number.isInteger(ev.i)) j.i = ev.i; }
      else if (ev.type === 'done') { j.ok = ev.ok; j.unused = ev.unused; j.results = ev.results; }
      else if (ev.type === 'error') j.error = ev.error; } });
  ch.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); });
  ch.on('error', e => { j.error = 'Could not start Python: ' + e.message; });
  ch.on('close', code => {
    if (j.results) { j.items = j.results; j.state = j.ok === j.n ? 'done' : j.ok ? 'partial' : 'error';
      j.step = j.ok === j.n ? `${j.ok}/${j.n} originals ready` : `${j.ok}/${j.n} ready · ` + j.results.filter(r => !r.ok).map(r => r.name + ': ' + r.error).join(' · ').slice(0, 300); }
    else { j.state = 'error'; j.step = (j.error || err.trim().split('\n').pop() || 'Stock download stopped (code ' + code + ')').slice(0, 300); }
    endStock(j, jf); });
}
function endStock(j, jf) { try { fs.unlinkSync(jf); } catch (e) {} j.ended = new Date().toISOString(); stockHist.unshift(j); if (stockHist.length > 20) stockHist.pop(); log('stock', j.id, j.seq, j.state, j.step); stockJob = null; setImmediate(nextStock); }
/* the Studio plays the originals from <project>/Downloads through the helper (the folder linked in the app may not include Downloads) */
const MEDIA_TOKEN = require('crypto').randomBytes(16).toString('hex');
const MEDIA_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' };
async function rootFor(file, project) {
  if (!/\.planner$/i.test(file || '') || /[\\/]/.test(file)) return null;
  const st = locate(file, project || '');
  const pf = st.state === 'found' ? st.path : await Promise.race([st.promise, new Promise(r => setTimeout(() => r(null), 15000))]);
  return pf ? projectRoot(pf) : null;
}
/* playback copies live outside the project (~/.preview-studio/preview), made on demand on whichever computer plays them */
const PREVIEWS = path.join(os.homedir(), '.preview-studio', 'preview'), making = new Map();
function previewOf(orig, size) {
  const out = path.join(PREVIEWS, require('crypto').createHash('sha1').update(`${path.basename(orig)}|${size}`, 'utf8').digest('hex') + '.mp4');
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (!making.has(out)) making.set(out, new Promise(done => {
    fs.mkdirSync(PREVIEWS, { recursive: true });
    const tmp = out.replace(/\.mp4$/, '.part.mp4');
    const ch = spawn('ffmpeg', ['-y', '-v', 'error', '-i', orig, '-vf', "scale=-2:'min(1080,ih)':flags=lanczos,format=yuv420p", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-an', '-movflags', '+faststart', tmp], { windowsHide: true });
    const end = ok => { making.delete(out); if (ok) { try { fs.renameSync(tmp, out); } catch (e) { ok = false; } } done(ok ? out : null); };
    ch.on('error', () => end(false)); ch.on('close', c => end(c === 0));
  }));
  return making.get(out);
}
async function serveMedia(req, res, url) {
  const no = c => { res.writeHead(c); res.end(); };
  if (url.searchParams.get('t') !== MEDIA_TOKEN) return no(403);
  const root = await rootFor(url.searchParams.get('file'), url.searchParams.get('project')); if (!root) return no(404);
  let p = String(url.searchParams.get('p') || '');
  const copy = p.startsWith('preview-cache/') && p.endsWith('.mp4'); if (copy) p = p.slice('preview-cache/'.length, -4);
  const dl = path.join(root, 'Downloads'); let f = path.resolve(root, p);
  const relD = path.relative(dl, f); if (!relD || relD.startsWith('..') || path.isAbsolute(relD) || !MEDIA_TYPES[path.extname(f).toLowerCase()]) return no(403);
  let st; try { st = await fsp.stat(f); } catch (e) { return no(404); }
  if (copy) { f = await previewOf(f, st.size); if (!f) return no(500); st = await fsp.stat(f); }
  const type = MEDIA_TYPES[path.extname(f).toLowerCase()], m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) { let a = m[1] ? +m[1] : st.size - +m[2], b = m[1] && m[2] ? +m[2] : st.size - 1; a = Math.max(0, a); b = Math.min(b, st.size - 1);
    if (a > b) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    return fs.createReadStream(f, { start: a, end: b }).on('error', () => res.destroy()).pipe(res); }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
}
function stockSnapshot() { return { job: stockPub(stockJob), queue: stockQ.map(stockPub), history: stockHist.slice(0, 10).map(stockPub), helper: VERSION }; }

function killChild() { if (!child) return; if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }); else child.kill('SIGTERM'); }

/* ---------- http ---------- */
function reply(res, origin, code, body) {
  const h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (origin) Object.assign(h, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' });
  res.writeHead(code, h); res.end(JSON.stringify(body));
}
const server = http.createServer(async (req, res) => {
  const host = String(req.headers.host || '').toLowerCase();
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) { res.writeHead(403); return res.end(); }    // DNS-rebinding guard
  const origin = req.headers.origin && ORIGINS.includes(req.headers.origin) ? req.headers.origin : null;
  if (req.headers.origin && !origin) return reply(res, null, 403, { error: 'Not allowed' });
  if (req.method === 'OPTIONS') return reply(res, origin, 204, {});
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/status') {
      const claude = findClaude();
      return reply(res, origin, 200, { ok: true, helper: VERSION, claude: !!claude, root: ROOT, roots: roots(), locate: true, localExport: fs.existsSync(FAST_PY), stock: fs.existsSync(STOCK_PY), stockSearch: true, mediaToken: origin ? MEDIA_TOKEN : undefined, busy: !!child, queued: queue.length, queue: true, platform: process.platform,
        loggedIn: (fs.existsSync(path.join(os.homedir(), '.claude', '.credentials.json')) || process.platform === 'darwin') ? true : null });
    }
    if (req.method === 'GET' && url.pathname === '/job') return reply(res, origin, 200, snapshot());
    if (req.method === 'GET' && url.pathname === '/queue') return reply(res, origin, 200, snapshot());
    if (req.method === 'GET' && url.pathname === '/stock') return reply(res, origin, 200, stockSnapshot());
    if (req.method === 'GET' && url.pathname === '/media') return serveMedia(req, res, url);   // <video src>: no Origin header, so it carries the token from /status
    if (req.method === 'GET' && url.pathname === '/stockmap' && origin) {
      const root = await rootFor(url.searchParams.get('file'), url.searchParams.get('project'));
      if (!root) return reply(res, origin, 404, { error: 'Project not found yet' });
      let map = { version: 1, items: {}, parts: {} }; try { map = JSON.parse(await fsp.readFile(path.join(root, 'Downloads', '_stock_map.json'), 'utf8')); } catch (e) {}
      return reply(res, origin, 200, { ok: true, map });
    }
    if (!origin) return reply(res, null, 403, { error: 'Only the Planner app can do that' });
    if (req.method === 'POST' && url.pathname === '/run') {
      let body = ''; for await (const c of req) { body += c; if (body.length > 400000) break; }
      const r = await enqueue(JSON.parse(body || '{}'));
      return reply(res, origin, 200, { ok: true, ...r });
    }
    if (req.method === 'POST' && url.pathname === '/locate') {   // the app asks this as soon as a project is opened, so Revise never waits for a search
      let body = ''; for await (const c of req) { body += c; if (body.length > 2000) break; }
      const { file, project } = JSON.parse(body || '{}');
      if (!/\.planner$/i.test(file || '') || /[\\/]/.test(file)) return reply(res, origin, 400, { error: 'Bad project file name.' });
      const st = locate(file, project);
      return reply(res, origin, 200, { ok: true, state: st.state, file: st.path, folder: st.path ? projectRoot(st.path) : null, roots: roots() });
    }
    if (req.method === 'POST' && url.pathname === '/stock') {
      let body = ''; for await (const c of req) { body += c; if (body.length > 200000) break; }
      return reply(res, origin, 200, { ok: true, job: await enqueueStock(JSON.parse(body || '{}')) });
    }
    if (req.method === 'POST' && url.pathname === '/stocksearch') {
      let body = ''; for await (const c of req) { body += c; if (body.length > 20000) break; }
      return reply(res, origin, 200, { ok: true, items: await stockSearch(JSON.parse(body || '{}')) });
    }
    if (req.method === 'POST' && url.pathname === '/cancel') {
      let body = ''; for await (const c of req) { body += c; if (body.length > 1000) break; }
      return reply(res, origin, 200, { ok: cancel((JSON.parse(body || '{}')).id) });
    }
    if (req.method === 'POST' && url.pathname === '/stop') {
      if (child && job) { job.state = 'cancelled'; job.step = 'Stopped'; killChild(); }
      return reply(res, origin, 200, { ok: true });
    }
    reply(res, origin, 404, { error: 'Not found' });
  } catch (e) { reply(res, origin, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message }); }
});
/* 1.4.1: when helper.js is updated, restart by itself (when nothing is running), so updates need no manual restart */
/* 1.5.0: on Windows the helper runs from a scheduled task, and Windows ends every process of the task when this one exits,
   so a plain spawn died with it. Start the new helper through WMI (outside the task), the same way the task does. */
function relaunch() {
  if (process.platform !== 'win32') return spawn(process.execPath, [SELF], { cwd: DIR, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  const q = x => "'" + String(x).replace(/'/g, "''") + "'";
  const cmd = `conhost.exe --headless "${process.execPath}" "${SELF}"`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${q(cmd)}; CurrentDirectory = ${q(DIR)} }; exit $r.ReturnValue`],
    { windowsHide: true, timeout: 30000 });
  if (r.status !== 0) { log('relaunch through WMI failed (' + r.status + '), trying a plain start'); spawn(process.execPath, [SELF], { cwd: DIR, detached: true, stdio: 'ignore', windowsHide: true }).unref(); }
}
const SELF = __filename; let selfT = 0; try { selfT = fs.statSync(SELF).mtimeMs; } catch (e) {}
setInterval(() => {
  let t = 0; try { t = fs.statSync(SELF).mtimeMs; } catch (e) { return; }
  if (!t || t === selfT || child || queue.length) return;
  log('helper.js updated, restarting');
  server.close(() => { try { relaunch(); } catch (e) { log('restart failed', e.message); } process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}, 20000).unref();
server.on('error', e => { log('server error', e.code || e.message); if (e.code === 'EADDRINUSE') process.exit(0); });
server.listen(PORT, '127.0.0.1', () => log(`Planner Helper ${VERSION} on http://127.0.0.1:${PORT} · projects: ${roots().join(' | ')} · claude: ${findClaude() || 'not found'}`));

