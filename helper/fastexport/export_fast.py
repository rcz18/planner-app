"""Preview Studio FAST EXPORT: render one part (P1, P2, …) and put it in Premiere with no Claude.

usage: python export_fast.py <project .planner> <part, e.g. P1> [--request-at <ISO>] [--chunks 8] [--no-place] [--local]

What it does (prints JSON lines: progress / done / needs_claude / error):
  1. size  : the Premiere sequence's size (read-only Claude Apply job), else the A-roll's, never smaller than the A-roll
  2. camera: the Studio camera of every frame, read from the engine (seconds), turned into ONE adjustment layer with a
             Transform effect (Scale / Position keyframes, only as many keys as the move needs) above the A-roll
  3. layers: Graphics / Behind-speaker / Background layers rendered in Chrome at the sequence size, ONLY the frames where
             they have something on screen (empty frames are copied as blank), all Chrome windows at once, smooth_glow
  4. stock : the originals from Approve Stock (Downloads/_stock_map.json), never downloaded here
--local (the Export arrow's "Local"): no Claude at all. Scene backgrounds are rendered too, the parts that need a person cutout get a
ROTO marker and a free track for the user's own roto, what Local cannot do is only listed, and your unsent notes / edits are kept.
  5. place : one Claude Apply job: removes this part's old layers, places adjustment layer, stock, layers (split at the
             A-roll cuts), checks them, writes the result
Anything it cannot do the same way as the Studio (a stock clip with a tint / grayscale / box / animation, blur or
darkening or grayscale on the camera) is listed in `needs_claude`, so the helper can hand only that to Claude.
"""
import json, math, os, re, shutil, socket, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import open_premiere
REPO_CANDIDATES = [Path.home() / 'planner-app-src' / 'repo']
ADJ_ITEM = 'Claude Camera Adjustment'


def say(**kw):
    print(json.dumps(kw), flush=True)


def prog(pct, step):
    say(type='progress', pct=pct, step=step)


# ------------------------------------------------------------------ small helpers
def free_port(start):
    p = start
    while True:
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', p)) != 0:
                return p
        p += 1


def probe(f):
    try:
        r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate',
                            '-of', 'json', str(f)], capture_output=True, text=True, timeout=60)
        s = json.loads(r.stdout)['streams'][0]
        return int(s['width']), int(s['height'])
    except Exception:
        return 0, 0


def project_root(planner):
    d = planner.parent
    return d.parent if d.name.lower() in ('planner app', 'projectfiles') else d


def find_repo():
    for r in REPO_CANDIDATES:
        if (r / 'engine.js').is_file():
            try:
                subprocess.run(['git', '-C', str(r), 'pull', '-q'], capture_output=True, timeout=60)
            except Exception:
                pass
            return r
    r = REPO_CANDIDATES[0]
    r.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(['git', 'clone', '-q', '--depth', '1', 'https://github.com/rcz18/planner-app.git', str(r)], check=True)
    return r


def status(planner, P, seq, pct, step, state='working'):
    for d in (planner.parent / 'Planner App', planner.parent):
        f = d / 'planner-status.json'
        if d.is_dir():
            try:
                st = json.loads(f.read_text(encoding='utf-8')) if f.exists() else {'jobs': []}
            except Exception:
                st = {'jobs': []}
            jobs = [j for j in st.get('jobs', []) if not (j.get('project') == P.get('id') and str(j.get('seq')).lower() == seq.lower())]
            j = {'project': P.get('id'), 'seq': seq, 'pct': pct, 'step': step, 'state': state}
            if state in ('done', 'error'):
                j['at'] = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())
            jobs.append(j)
            f.write_text(json.dumps({'jobs': jobs}), encoding='utf-8')
            return


# ------------------------------------------------------------------ Claude Apply (Premiere) jobs
def apply_job(root, name, jsx, wait=180):
    a = root / 'Assets' / 'AI render' / '_apply'
    a.mkdir(parents=True, exist_ok=True)
    res = a / f'{name}.result.txt'
    for f in (a / f'{name}.done.json', res):
        try:
            f.unlink()
        except Exception:
            pass
    jsx = jsx.replace('__RESULT__', json.dumps(str(res).replace('\\', '/')))
    if '\n(function(){' in jsx and not jsx.lstrip().startswith('('):   # the Claude Apply panel runs ONE expression: put the helpers inside it
        lib, body = jsx.split('\n(function(){', 1)
        jsx = '(function(){\n' + lib + '\nreturn (function(){' + body.rstrip().rstrip(';') + ';\n})()'
    (a / f'{name}.job.json').write_text(jsx, encoding='utf-8')
    t0 = time.time()
    while time.time() - t0 < wait:
        if (a / f'{name}.done.json').exists():
            time.sleep(0.5)
            return res.read_text(encoding='utf-8') if res.exists() else ''
        time.sleep(1)
    return None


JSX_LIB = r"""
var BS=String.fromCharCode(92), TPS=254016000000;
function norm(p){return String(p||'').split(BS).join('/').toLowerCase();}
function tm(s){var t=new Time();t.ticks=String(Math.round(s*TPS));return t;}
/* frame-exact times (28 Dec 2026): a clip end 0.002 of a frame past the cut shows one whole frame of the old picture over the next shot */
var TB=1;
function tfr(s){var t=new Time();t.ticks=String(Math.round(s*TPS/TB)*TB);return t;}
function offBy(x,s){return Number(x.ticks)-Math.round(s*TPS/TB)*TB;}
function clipFrom(tr,s){for(var c=0;c<tr.clips.numItems;c++){if(Math.abs(tr.clips[c].start.seconds-s)<0.02)return tr.clips[c];}return null;}
function fixEnd(tr,s,b){for(var n=0;n<3;n++){var c=clipFrom(tr,s);if(!c||offBy(c.end,b)===0)return c;c.end=tfr(b);}return clipFrom(tr,s);}
/* every render / stock clip of the sequence whose end is a hair off the frame grid goes back on it. Returns [fixed, still off] */
function snapEnds(seq){var fixed=[],bad=[];for(var t=1;t<seq.videoTracks.numTracks;t++){var tr=seq.videoTracks[t];for(var c=0;c<tr.clips.numItems;c++){var x=tr.clips[c],mp='';try{mp=norm(x.projectItem.getMediaPath());}catch(e){}
  if(mp.indexOf('/ai render/')<0&&mp.indexOf('/downloads/')<0&&String(x.name).indexOf(' Claude - ')<0)continue;
  var d=offBy(x.end,x.end.seconds)/TB,a=offBy(x.start,x.start.seconds)/TB,L='V'+(t+1)+' '+x.start.seconds.toFixed(4)+'-'+x.end.seconds.toFixed(4)+' '+x.name;
  if(d!==0&&Math.abs(d)<0.1){var s0=x.start.seconds,e0=x.end.seconds;var y=fixEnd(tr,s0,e0);if(y&&offBy(y.end,e0)===0)fixed.push(L);else bad.push(L);}else if(d!==0)bad.push(L);
  if(a!==0)bad.push('start '+L);}}return [fixed,bad];}
function findSeq(n){for(var i=0;i<app.project.sequences.numSequences;i++){if(String(app.project.sequences[i].name)===n)return app.project.sequences[i];}return null;}
function findByPath(item,path){var w=norm(path);for(var i=0;i<item.children.numItems;i++){var c=item.children[i];if(c.type===ProjectItemType.BIN){var r=findByPath(c,path);if(r)return r;}else{try{if(norm(c.getMediaPath())===w)return c;}catch(e){}}}return null;}
function findByName(item,name){for(var i=0;i<item.children.numItems;i++){var c=item.children[i];if(c.type===ProjectItemType.BIN){var r=findByName(c,name);if(r)return r;}else if(String(c.name)===name)return c;}return null;}
function findBin(item,name){for(var i=0;i<item.children.numItems;i++){var c=item.children[i];if(c.type===ProjectItemType.BIN){if(c.name===name)return c;var r=findBin(c,name);if(r)return r;}}return null;}
function out(S){var o=new File(__RESULT__);o.encoding='UTF-8';o.open('w');o.write(S.join('\n'));o.close();}
"""


def premiere_size(root, seq_name):
    jsx = JSX_LIB + """(function(){var S=[];try{var s=findSeq(%s);if(!s){S.push('NOSEQ');}else{var st=s.getSettings();S.push('SIZE '+st.videoFrameWidth+' '+st.videoFrameHeight);}}catch(e){S.push('ERR '+e);}out(S);return {type:'ping'};})()""" % json.dumps(seq_name)
    r = apply_job(root, 'fast_size', jsx, wait=45)
    if r is None:
        return None
    m = re.search(r'SIZE (\d+) (\d+)', r)
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)


# ------------------------------------------------------------------ the plan
def layer_of(e):
    return 'broll' if e.get('broll') else 'bgown' if e.get('ownLayer') else 'plate' if e.get('bg') else 'gfx'


def prepare(P, s, rend, repo, LW):
    rend.mkdir(parents=True, exist_ok=True)
    shutil.copy(repo / 'engine.js', rend / 'engine.js')
    for d in ('vendor', 'scenes3d'):
        if (repo / d).is_dir():
            shutil.copytree(repo / d, rend / d, dirs_exist_ok=True)
    (rend / 'page.html').write_text(f"""<!doctype html><html><head><style>html,body{{margin:0;background:transparent}}#m{{width:{LW}px}}</style></head><body><div id="m"></div>
<script type="module">
import {{createPreview}} from './engine.js';
const s=await (await fetch('seq.json')).json();
window.pv=createPreview(document.getElementById('m'), s, '');
try{{await pv.ready3d();}}catch(e){{console.log('3d',e)}} window.ready=true;
</script></body></html>""", encoding='utf-8')
    h = json.loads(json.dumps(s))
    for k in ('history', 'ideas', 'review', 'timeline', 'suggest'):
        h.pop(k, None)
    h['media'] = {'video': '', 'cuts': (s.get('media') or {}).get('cuts')}
    if P.get('frame'):
        h['frame'] = P['frame']
    for b in h.get('beats', []):
        for e in b.get('els', []):
            if e.get('broll'):
                e['broll']['thumb'] = ''
                e['broll']['file'] = ''
                for a in e['broll'].get('alts') or []:
                    a['thumb'] = ''
    (rend / 'seq.json').write_text(json.dumps(h), encoding='utf-8')


def real_fps(f):
    return {23.976: 24000 / 1001, 29.97: 30000 / 1001, 59.94: 60000 / 1001}.get(round(float(f), 3), float(f))


def trim_pictures(s, fps):
    """no picture runs over a cut, not even one frame: the same rule as pictureEdges in engine.js (keep the two alike).
    1-3 frames over = it ends / starts on the cut. Returns what was trimmed."""
    F, out = real_fps(fps), []
    fr = lambda x: int(math.floor(float(x) * F + 0.5))
    N = fr(s.get('duration'))
    cuts = sorted({fr(b['t0']) for b in s.get('beats', []) if b.get('cut') and fr(b['t0']) > 0} | {N})
    for b in s.get('beats', []):
        for e in b.get('els', []):
            a, z = fr(e.get('in', 0)), fr(e.get('out', 0))
            a0, z0 = a, z
            if e.get('broll') or re.search(r'<img|<video|url\(', e.get('html') or ''):
                for c in cuts:
                    if a < c < z:
                        if z - c <= 3:
                            z = c
                        elif c - a <= 3:
                            a = c
            z = min(z, max(N, a + 1))
            if (a, z) != (a0, z0) or e.get('broll'):   # stock goes to Premiere by these times: always whole frames
                e['in'], e['out'] = round(a / F, 5), round(z / F, 5)
            if (a, z) != (a0, z0):
                out.append(f"{e.get('label') or b.get('id')}: {abs(z0 - z) + abs(a - a0)} frame(s)")
    return out


def active_frames(s, group, N, fps):
    fr = set()
    for b in s.get('beats', []):
        for e in b.get('els', []):
            if e.get('off') or layer_of(e) != group:
                continue
            a = max(0, int(math.floor(float(e.get('in', 0)) * fps)) - 1)
            z = min(N - 1, int(math.ceil(float(e.get('out', 0)) * fps)) + 1)
            fr.update(range(a, z + 1))
    return sorted(fr)


def stock_backdrops_under(s):
    """what the Studio draws BEHIND the stock (a split-screen backdrop) must sit under the stock in Premiere too: an element that
    comes before every stock clip it shares the screen with goes to the Background layer. Without this it covered the video."""
    els = [e for b in s.get('beats', []) for e in b.get('els', [])]
    stock = [(i, float(e.get('in', 0)), float(e.get('out', 0))) for i, e in enumerate(els) if e.get('broll') and not e.get('off')]
    for i, e in enumerate(els):
        if e.get('broll') or e.get('bg') or e.get('ownLayer') or e.get('off'):
            continue
        same = [j for j, a, z in stock if a < float(e.get('out', 0)) and z > float(e.get('in', 0))]
        if same and i < min(same):
            e['bg'] = True


def quad_map(w, h, q):
    """the perspective that puts a w x h box on the 4 corners q (UL UR LR LL as x, y, ...): returns f(x, y) -> (X, Y) and its 3x3 matrix"""
    x0, y0, x1, y1, x2, y2, x3, y3 = q
    dx1, dx2, sx = x1 - x2, x3 - x2, x0 - x1 + x2 - x3
    dy1, dy2, sy = y1 - y2, y3 - y2, y0 - y1 + y2 - y3
    det = dx1 * dy2 - dx2 * dy1
    g, k = (sx * dy2 - dx2 * sy) / det, (dx1 * sy - sx * dy1) / det
    M = [[(x1 - x0 + g * x1) / w, (x3 - x0 + k * x3) / h, x0], [(y1 - y0 + g * y1) / w, (y3 - y0 + k * y3) / h, y0], [g / w, k / h, 1.0]]

    def f(x, y):
        z = M[2][0] * x + M[2][1] * y + 1.0
        return (M[0][0] * x + M[0][1] * y + M[0][2]) / z, (M[1][0] * x + M[1][1] * y + M[1][2]) / z
    return f, M


def inv3(m):
    (a, b, c), (d, e, f), (g, h, i) = m
    A, B, C = e * i - f * h, f * g - d * i, d * h - e * g
    det = a * A + b * B + c * C
    return [[A / det, (c * h - b * i) / det, (b * f - c * e) / det], [B / det, (a * i - c * g) / det, (c * d - a * f) / det], [C / det, (b * g - a * h) / det, (a * e - b * d) / det]]


def tilt_place(tilts, sw, sh, LW, LH, kpx):
    """a turned stock box (perspective) for Premiere: Crop effect -> Corner Pin -> Motion. tilts = fx_cam's tilt of every frame.
    Motion only holds the area the turned picture uses, the pins (one row per frame, 0-1 of the clip's own frame) make the shape.
    -> (Motion scale %, centre x, centre y, [[8 pin numbers: UL UR LL LR] per frame], [crop % left / top / right / bottom per frame:
    a picture that slowly zooms inside its box needs another crop every frame, or the box itself would grow])"""
    quads, crops = [], []
    for t in tilts:
        f, _ = quad_map(t['w'], t['h'], t['q'])
        vx, vy, vw, vh = t['v']
        cov = max(vw / sw, vh / sh)                     # object-fit: cover
        pw, ph = sw * cov, sh * cov
        px, py = vx + (vw - pw) / 2, vy + (vh - ph) / 2   # the whole picture, before the turn
        quads.append([c for p in ((px, py), (px + pw, py), (px, py + ph), (px + pw, py + ph)) for c in f(*p)])
        left, top, right, bottom = max(0, vx), max(0, vy), min(t['w'], vx + vw), min(t['h'], vy + vh)
        crops.append([max(0, v) * 100 for v in ((left - px) / pw, (top - py) / ph, (px + pw - right) / pw, (py + ph - bottom) / ph)])
    xs, ys = [c for q in quads for c in q[0::2]], [c for q in quads for c in q[1::2]]
    S = max((max(xs) - min(xs)) / sw, (max(ys) - min(ys)) / sh) * 1.01   # a little air, so the turned edges stay smooth
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    pins = [[(c - (cx - S * sw / 2)) / (S * sw) if i % 2 == 0 else (c - (cy - S * sh / 2)) / (S * sh) for i, c in enumerate(q)] for q in quads]
    return S * kpx * 100, cx / LW, cy / LH, pins, crops


def round_corners(work, items, cam, fps, N, LW, DSF):
    """a panel's rounded corners: Premiere's crop is square, so the Background's own pixels are laid back over the four corners
    (in the Stock Extras frames, under the panel's ring)."""
    from PIL import Image, ImageDraw
    jobs = {}
    for it in items:
        k = it['k']
        for f in range(max(0, int(round(float(it['e']['in']) * fps))), min(N, int(round(float(it['e']['out']) * fps)))):
            v = cam[f].get('st', {}).get(k)
            if v and v[10] > 0.5:
                jobs.setdefault(f, []).append(v[6:12])

    def one(f):
        back, top = work / 'out_plate' / f'g_{f:04d}.png', work / 'out_extras' / f'g_{f:04d}.png'
        if not back.exists() or not top.exists():
            return
        under, over = Image.open(back).convert('RGBA'), Image.open(top).convert('RGBA')
        base = Image.new('RGBA', over.size, (0, 0, 0, 0))
        for l, t, w, h, r, tilt in jobs[f]:
            box = (int(round(l * DSF)), int(round(t * DSF)), int(round((l + w) * DSF)), int(round((t + h) * DSF)))
            bw, bh, rr = box[2] - box[0], box[3] - box[1], int(round(r * DSF))
            if bw < 2 or bh < 2:
                continue
            mask = Image.new('L', (bw * 2, bh * 2), 255)   # drawn at 2x, then shrunk: smooth edge
            ImageDraw.Draw(mask).rounded_rectangle((0, 0, bw * 2 - 1, bh * 2 - 1), radius=rr * 2, fill=0)
            mask = mask.resize((bw, bh), Image.LANCZOS)
            if tilt:   # a turned box: its corners, turned the same way
                k = DSF * 2
                lw, lh = int(round(tilt['w'] * k)), int(round(tilt['h'] * k))
                cut = Image.new('L', (lw, lh), 255)
                ImageDraw.Draw(cut).rounded_rectangle((0, 0, lw - 1, lh - 1), radius=r * k, fill=0)
                q = [(c * DSF - box[i % 2]) * 2 for i, c in enumerate(tilt['q'])]
                m = [c for row in inv3(quad_map(lw, lh, q)[1]) for c in row]
                mask = cut.transform((bw * 2, bh * 2), Image.PERSPECTIVE, [c / m[8] for c in m[:8]], Image.BICUBIC).resize((bw, bh), Image.LANCZOS)
            piece = under.crop(box)
            piece.putalpha(Image.composite(piece.getchannel('A'), Image.new('L', (bw, bh), 0), mask))
            base.alpha_composite(piece, (box[0], box[1]))
        base.alpha_composite(over)
        base.save(top, compress_level=1)

    with ThreadPoolExecutor(8) as ex:
        list(ex.map(one, sorted(jobs)))


def broll_items(s):
    L = ((s.get('review') or {}).get('layers') or {})
    dele, mute, sw = set(L.get('deleted') or []), set(L.get('mute') or []), L.get('swap') or {}
    start = L.get('start') or {}   # the part of the stock clip the user picked (Studio v17.28): seconds into the source
    out = []
    for b in s.get('beats', []):
        for i, e in enumerate(b.get('els', [])):
            k = f"{b['id']}:{i}"
            if not e.get('broll') or k in dele:
                continue
            if (not e.get('off')) if k in mute else e.get('off'):
                continue
            B = e['broll']
            j = sw.get(k, B.get('_pick'))
            x = dict(B, **B['alts'][j]) if isinstance(j, int) and j >= 0 and j < len(B.get('alts') or []) else B
            if k in start:
                x = dict(x, at=start[k])
            out.append({'k': k, 'e': e, 'x': x})
    return out


TINT = re.compile(r'<div class="tint" style="background:\s*(#[0-9a-fA-F]{6,8})\s*;?"\s*>\s*</div>')


def is_panel(e):
    pos = (e.get('pos') or '').replace(' ', '')
    return bool(re.search(r'(^|;)(left|top|width|height|right|bottom):', pos)) and 'inset:0' not in pos


def stock_id(url):
    m = re.search(r'elements\.envato\.com/(?:[^?#]*/)?[^/?#]+-([A-Z0-9]{6,8})(?:[/?#]|$)', (url or '') + '/')
    if m:
        return 'envato:' + m.group(1)
    m = re.search(r'motionarray\.com/.*?-(\d{5,})', url or '')
    return 'ma:' + m.group(1) if m else ''


# ------------------------------------------------------------------ camera -> adjustment layer keys
def simplify(vals, tol):
    """keep the fewest frames so straight lines between them stay within tol of every frame (per channel)."""
    n = len(vals)
    keep = {0, n - 1}

    def rec(a, b):
        if b - a < 2:
            return
        worst, wi = 0, -1
        for i in range(a + 1, b):
            f = (i - a) / (b - a)
            d = max(abs(vals[a][c] + (vals[b][c] - vals[a][c]) * f - vals[i][c]) / tol[c] for c in range(len(tol)))
            if d > worst:
                worst, wi = d, i
        if worst > 1:
            keep.add(wi)
            rec(a, wi)
            rec(wi, b)
    rec(0, n - 1)
    return sorted(keep)


def cam_keys(cam, LW, LH, W, H, fps):
    """the camera as TWO keys per zoom / pan (Premiere eases between them, see place.jsx):
    a move the Studio animates keeps its own start and end; a jump between two levels becomes a short eased move
    (except into or out of a split layout, which stays a cut);
    a part that ends zoomed eases back to full frame."""
    k = W / LW
    ax, ay = LW / 2, LH / 2
    vals = []
    for c in cam:
        s = c['s']
        px = s * ax + (1 - s) * c['ox'] + c['x']
        py = s * ay + (1 - s) * c['oy'] + c['y']
        vals.append((s * 100, px * k / W, py * k / H))
    tol = (0.05, 0.5 / W, 0.5 / H)
    full = (100.0, 0.5, 0.5)

    def differs(a, b):
        return any(abs(a[i] - b[i]) > tol[i] for i in range(3))

    def bare(v):   # the picture does not fill the screen (moved aside for a split layout)
        return any(c - v[0] / 200 > 0.002 or c + v[0] / 200 < 0.998 for c in v[1:])

    idle = not any(differs(v, full) for v in vals)
    if idle:
        return True, []
    N, short = len(vals), max(2, int(round(0.4 * fps)))
    seq = [full] + vals                      # seq[f + 1] is frame f; frame -1 is full frame
    changes = [f for f in range(N) if differs(seq[f + 1], seq[f])]
    runs = []                                # consecutive changing frames belong to one move
    for f in changes:
        turn = False
        if runs and f == runs[-1][1] + 1 and f - 1 > 0:
            d0, d1 = seq[f][0] - seq[f - 1][0], seq[f + 1][0] - seq[f][0]
            turn = d0 * d1 < -1e-6           # zoom in then straight out: two moves
        if runs and f == runs[-1][1] + 1 and not turn:
            runs[-1][1] = f
        else:
            runs.append([f, f])
    keys = {}
    for n, (a, b) in enumerate(runs):
        before, after = seq[a], seq[b + 1]
        nxt = runs[n + 1][0] if n + 1 < len(runs) else N - 1
        if a == b and (bare(before) or bare(after)):
            start, end = max(0, a - 1), a    # into / out of a split layout: a slide would show black or half a face, so cut
        elif a == b:                         # a jump: ease over 0.4 s from where the Studio jumps
            start, end = a, min(a + short, max(a + 1, nxt))
        else:
            start, end = max(0, a - 1), b
        end = min(end, N - 1)
        keys[start], keys[end] = before, after
    last = vals[-1]
    if differs(last, full):
        start = max(max(keys), N - 1 - short)
        if start < N - 1:
            keys[start], keys[N - 1] = last, full
    if 0 not in keys:
        keys[0] = full if 0 in changes else vals[0]
    return False, [[f, round(v[0], 4), round(v[1], 6), round(v[2], 6)] for f, v in sorted(keys.items())]


# ------------------------------------------------------------------ main
def main():
    a = sys.argv[1:]
    planner = Path(a[0]).resolve()
    part = a[1]
    req_at = a[a.index('--request-at') + 1] if '--request-at' in a else None
    chunks = int(a[a.index('--chunks') + 1]) if '--chunks' in a else 8   # measured: 8 is fastest on a 3080 Ti, 12 drew wrong frames
    no_place = '--no-place' in a
    local = '--local' in a
    P = json.loads(planner.read_text(encoding='utf-8'))
    s = next((x for x in P['sequences'] if str(x.get('name') or x['id']).lower() == part.lower() or str(x['id']).lower() == part.lower()), None)
    if not s:
        raise RuntimeError('No part ' + part)
    if s.get('mirror'):
        raise RuntimeError(part + ' is a mirror tab (FULL): export its parts instead')
    seqn = s.get('name') or s['id'].upper()
    root = project_root(planner)
    place = s.get('place') or {}
    pseq, at = place.get('sequence'), float(place.get('at') or 0)
    if not pseq and not no_place:
        raise RuntimeError(f'{seqn} has no Premiere sequence (place.sequence) yet')
    fps = float(s.get('fps') or P.get('fps') or 30)
    dur = float(s.get('duration'))
    N = int(round(dur * fps))
    t_start = time.time()
    needs = []
    status(planner, P, seqn, 5, 'Fast export: reading sizes')

    # 1. size
    vid = (s.get('media') or {}).get('video') or ''
    aw, ah = probe(root / vid) if vid else (0, 0)
    W, H = (0, 0)
    if pseq and not no_place:
        def opening(t):
            prog(3, t)
            status(planner, P, seqn, 3, t)
        open_premiere.ensure(root, pseq, opening)   # Premiere closed, or on another project: open the right one first
        prog(4, 'Asking Premiere for the sequence size')
        ps = premiere_size(root, pseq)
        if ps is None:
            raise RuntimeError('Premiere did not answer (open Premiere with the Claude Apply panel)')
        if ps == (0, 0):
            raise RuntimeError(f'Premiere has no sequence "{pseq}"')
        W, H = ps
    if aw * ah > W * H:
        W, H = aw, ah
    if not W:
        fr = P.get('frame') or {}
        W, H = int(fr.get('w') or 1920), int(fr.get('h') or 1080)
    LW = 1920 if W >= H else 1080
    LH = int(round(LW * H / W))
    DSF = W / LW
    if (P.get('frame') or {}).get('w') != W or (P.get('frame') or {}).get('h') != H:
        P['frame'] = {'w': W, 'h': H}   # saved at the end: the project frame follows the sequence
    prog(8, f'Size {W}x{H}, {N} frames at {fps:g} fps')

    # 2. render folder
    work = Path.home() / 'render_fast' / f"{P.get('id', 'project')}_{seqn}"
    rend = work / 'rend'
    if work.exists():
        shutil.rmtree(work, ignore_errors=True)
    trimmed = trim_pictures(s, fps)
    if trimmed:
        prog(9, 'Trimmed at the cut: ' + ', '.join(trimmed)[:140])
    stock_backdrops_under(s)
    prepare(P, s, rend, find_repo(), LW)
    dst = (work / 'final') if no_place else (root / 'Assets' / 'AI render')
    dst.mkdir(parents=True, exist_ok=True)

    # 3. camera
    prog(12, 'Reading the camera from the Studio engine')
    status(planner, P, seqn, 12, 'Fast export: camera')
    camf = work / 'cam.json'
    subprocess.run([sys.executable, str(HERE / 'fx_cam.py'), str(rend), str(N), str(free_port(9300)), str(LW), str(LH), str(fps), str(camf)], check=True, capture_output=True, text=True)
    cam = json.loads(camf.read_text())
    idle, ckeys = cam_keys(cam, LW, LH, W, H, fps)
    if any(c['blur'] > 0.01 for c in cam):
        needs.append('camera blur (add Gaussian Blur keys on the Claude camera adjustment layer)')
    if any(c['scrim'] > 0.01 for c in cam):
        needs.append('camera darkening / scrim (add a black layer with opacity keys above the adjustment layer)')
    if any(c['gray'] for c in cam):
        needs.append('grayscale on the camera (Black & White on the adjustment layer where the plan has it)')

    # 4. layers
    groups = {g: active_frames(s, g, N, fps) for g in ('gfx', 'plate', 'bgown')}
    ex = set()   # Stock Extras: what the Studio draws ON a stock clip besides the video and its tint (panel ring/glow, grids, text)
    for it in broll_items(s):
        e = it['e']
        if is_panel(e) or TINT.sub('', e.get('html') or '').strip():
            ex.update(range(max(0, int(float(e['in']) * fps) - 1), min(N, int(math.ceil(float(e['out']) * fps)) + 1)))
    groups['extras'] = sorted(ex)
    groups = {g: f for g, f in groups.items() if f}
    scenes = [b for b in s.get('beats', []) if isinstance(b.get('scene'), dict)]
    roto = []
    if local and scenes:   # the scene's replacement background goes in the plate layer; the speaker cutout on top of it is the user's
        fr = set(groups.get('plate', []))
        for b in scenes:
            sc = b['scene']
            fa, fb = max(0, int(round(float(sc['t0']) * fps))), min(N, int(round(float(sc['t1']) * fps)))
            fr.update(range(fa, fb))
            if sc.get('person') is not False and fb > fa:
                roto.append({'beat': str(b.get('id')), 'a': round(at + fa / fps, 4), 'b': round(at + fb / fps, 4), 'fa': fa, 'fb': fb})
        if fr:
            groups['plate'] = sorted(fr)
    elif 'plate' in groups and any(b.get('scene') and (b['scene'] or {}).get('person') is not False for b in s.get('beats', [])):
        needs.append('behind-the-speaker layer with a person cutout (roto scene): not rendered here')
        groups.pop('plate')
    names = {'gfx': 'Graphics', 'plate': 'Background', 'bgown': 'Background 2', 'extras': 'Stock Extras'}
    prefix = re.split(r'\s+-\s+', P.get('name') or 'Project')[0].strip()
    for r in roto:
        cs = cam[r['fa']:r['fb']]
        if any(abs(c['s'] - cs[0]['s']) > 0.001 or abs(c['x'] - cs[0]['x']) > 0.5 or abs(c['y'] - cs[0]['y']) > 0.5 for c in cs) or any(abs(c['s'] - 1) > 0.001 for c in cs[:1]):
            needs.append(f"roto {r['beat']}: may zoom ang camera dito, i-copy ang Transform ng \u201cClaude - Camera\u201d layer sa roto clip mo")
    files = {}
    if groups:
        total = sum(len(f) for f in groups.values())
        prog(18, f'Rendering {total} frames with something on screen ({", ".join(names[g] for g in groups)}), {N * len(groups) - total} empty frames skipped')
        status(planner, P, seqn, 18, f'Fast export: rendering {total} frames')
        procs, port = [], free_port(9400)
        per = max(1, chunks)
        for g, frs in groups.items():
            outd = work / f'out_{g}'
            k = max(1, min(per, len(frs)))
            step = -(-len(frs) // k)
            for i in range(0, len(frs), step):
                part_frames = frs[i:i + step]
                ff = work / f'frames_{g}_{i}.json'
                ff.write_text(json.dumps(part_frames))
                log = open(work / f'log_{g}_{i}.txt', 'w')
                procs.append((g, part_frames, subprocess.Popen([sys.executable, str(HERE / 'fx_render.py'), str(rend), g, str(outd), str(ff), str(port), str(LW), str(LH), str(DSF), str(fps)] + (['scene'] if local and scenes and g == 'plate' else []), stdout=log, stderr=subprocess.STDOUT)))
                port = free_port(port + 1)
        while any(p.poll() is None for _, _, p in procs):
            done = sum(len(list((work / f'out_{g}').glob('g_*.png'))) for g in groups if (work / f'out_{g}').exists())
            prog(18 + int(50 * done / max(1, total)), f'Rendered {done}/{total} frames')
            time.sleep(3)
        if 'extras' in groups and 'plate' in groups:
            round_corners(work, [it for it in broll_items(s) if is_panel(it['e'])], cam, fps, N, LW, DSF)
        for g, frs in groups.items():
            outd = work / f'out_{g}'
            miss = [f for f in frs if not (outd / f'g_{f:04d}.png').exists()]
            if miss:
                raise RuntimeError(f'{names[g]}: {len(miss)} frames did not render (see {work})')
            blank = outd / '_blank.png'
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c=black@0.0:s={W}x{H},format=rgba', '-frames:v', '1', str(blank)], check=True)
            have = set(frs)
            for f in range(N):
                if f not in have:
                    shutil.copy(blank, outd / f'g_{f:04d}.png')
        prog(70, 'Smoothing glows (smooth_glow)')
        status(planner, P, seqn, 70, 'Fast export: smooth_glow')
        sp, outs = [], {}
        (work / 'enc').mkdir(exist_ok=True)
        for g in groups:   # encode on the local disk (writing straight to Google Drive ran at ~4 MB/s), copy once at the end
            outs[g] = work / 'enc' / f'{prefix} {seqn} Claude - {names[g]}.mov'
            sp.append(subprocess.Popen([sys.executable, str(HERE / 'smooth_glow.py'), str(work / f'out_{g}' / 'g_%04d.png'), str(outs[g]), f'{fps:g}'], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True))
        t_sg = time.time()
        while any(p.poll() is None for p in sp):
            mb = sum(f.stat().st_size for f in outs.values() if f.exists()) / 1e6
            prog(70, f'Smoothing glows (smooth_glow): {int(time.time() - t_sg)} s, {mb:.0f} MB written')
            time.sleep(4)
        for p in sp:
            o = p.communicate()[0]
            if p.returncode:
                raise RuntimeError('smooth_glow failed: ' + o[-400:])
        for g, f in outs.items():
            w2, h2 = probe(f)
            if (w2, h2) != (W, H):
                raise RuntimeError(f'{f.name} is {w2}x{h2}, not {W}x{H}')
            files[g] = dst / f.name
            if files[g] != f:
                prog(80, f'Copying {f.name} ({f.stat().st_size / 1e6:.0f} MB) to {dst.name}')
                n = 2
                while True:   # Premiere keeps the last export's file open: a re-export then takes the next free name
                    try:
                        shutil.copyfile(f, files[g])
                        break
                    except PermissionError:
                        if n > 40:
                            raise
                        files[g] = dst / f'{f.stem} {n}{f.suffix}'
                        n += 1

    # 5. stock
    M = {}
    try:
        M = json.loads((root / 'Downloads' / '_stock_map.json').read_text(encoding='utf-8'))
    except Exception:
        pass
    stock = []
    kpx = W / LW
    for it in broll_items(s):
        e, x, k = it['e'], it['x'], it['k']
        nm = x.get('name') or k
        sid = stock_id(x.get('url'))
        ent = (M.get('items') or {}).get(sid) if sid else None
        f = root / ent['file'] if ent and ent.get('file') else (root / x['file'] if x.get('file') and not re.match(r'^(https?:|data:|blob:)', x['file']) else None)
        if x.get('master') and (root / x['master']).is_file():   # a see-through clip: the Studio plays a light .webm, Premiere gets its ProRes 4444 master
            f = root / x['master']
        if not f or not f.is_file():
            needs.append(f"stock {k} “{nm}” is not in Downloads yet (press Approve Stock on {seqn})")
            continue
        panel = is_panel(e)
        fa, fb = int(round(float(e['in']) * fps)), int(round(float(e['out']) * fps))
        smp = {}
        for fi in range(fa, min(fb, N)):
            v = cam[fi].get('st', {}).get(k)
            if v:
                smp[fi] = v
        if not smp:
            needs.append(f"stock {k} “{nm}” is never on screen in the Studio (skipped)")
            continue
        sw, sh = probe(f)
        if not sw:
            needs.append(f"stock {k} “{nm}”: cannot read {f.name}")
            continue
        last = None
        rows, trows, blend = [], [], 'normal'
        for fi in range(fa, min(fb, N)):
            v = smp.get(fi) or last or next(iter(smp.values()))
            last = v
            l, t, w, h, op, bm = v[:6]
            if bm == 'screen':
                blend = 'screen'
            cov = max(w / sw, h / sh)
            cx, cy = (l + w / 2) / LW, (t + h / 2) / LH
            rows.append((cov * kpx * 100, cx, cy, op * 100))
            trows.append((w / LW * 100, cx, cy))
        crop = None
        if panel:   # framed panel: the scaled frame is bigger than the box (object-fit cover + overflow hidden): Motion crop to the box
            on = sorted(smp)
            l, t, w, h, _, _, bl, bt, bw, bh = smp[on[len(on) // 2]][:10]   # mid clip: past any entrance animation
            cov = max(w / sw, h / sh)
            dw, dh = sw * cov, sh * cov
            x0, y0 = l + (w - dw) / 2, t + (h - dh) / 2                     # where the whole picture would lie
            left, top_, right, bottom = max(l, bl), max(t, bt), min(l + w, bl + bw), min(t + h, bt + bh)   # what shows: inside the video AND the box
            crop = [round(max(0, v_) * 100, 3) for v_ in ((left - x0) / dw, (top_ - y0) / dh, (x0 + dw - right) / dw, (y0 + dh - bottom) / dh)]
        pin, cropk, tl_ = None, None, [(smp.get(fi) or next(iter(smp.values()))) for fi in range(fa, min(fb, N))]
        tl_ = [v[11] if len(v) > 11 else None for v in tl_]
        if any(tl_):   # a turned box (CSS perspective): Corner Pin with the Studio's own four corners
            if not all(tl_):
                needs.append(f"stock {k} “{nm}”: its turn starts or ends while it is on screen (the turned shape is used all the time)")
                one = next(t for t in tl_ if t)
                tl_ = [t or one for t in tl_]
            sc_, cx_, cy_, pins, crops = tilt_place(tl_, sw, sh, LW, LH, kpx)
            crop = [round(c, 3) for c in crops[len(crops) // 2]]
            cropk = [[f2] + [round(c, 3) for c in crops[f2]] for f2 in simplify(crops, (0.02,) * 4)]
            rows = [(sc_, cx_, cy_, r[3]) for r in rows]
            pin = [[f2] + [round(c, 6) for c in pins[f2]] for f2 in simplify(pins, (0.25 / W,) * 8)]
        keep = simplify(rows, (0.03, 0.25 / W, 0.25 / H, 0.3))
        keys = [[f2, round(rows[f2][0], 4), round(rows[f2][1], 6), round(rows[f2][2], 6), round(rows[f2][3], 2)] for f2 in keep]
        css = x.get('css') or ''
        gray = 'grayscale' in css
        if re.search(r'contrast|brightness|saturate|blur|sepia|hue', css):
            needs.append(f"stock {k} “{nm}”: filter {css[:50]} (only grayscale copied)")
        if abs(float(x.get('rate') or 1) - 1) > 1e-3:
            needs.append(f"stock {k} “{nm}”: plays at speed {x.get('rate')} (placed at normal speed)")
        html = e.get('html') or ''
        tint = None
        tm_ = TINT.findall(html)
        rest = TINT.sub('', html).strip()
        if tm_ and not (len(tm_[0]) == 9 and tm_[0].endswith('00')) and not panel:   # a panel's tint is drawn in the Stock Extras layer
            col = tm_[0][1:]
            a_css = int(col[6:8], 16) / 255 if len(col) == 8 else 1.0
            a_png = 1 - (1 - a_css) ** 1.96  # sequence composites in linear light (measured 9 Dec)
            tf = dst / f'{prefix} {seqn} Claude - Tint {col[:6]}{int(round(a_css * 100)):02d}.png'
            if probe(tf) != (W, H):   # the same tint from an earlier export is reused (Premiere holds the file)
                subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c=0x{col[:6]}@{a_png:.4f}:s={W}x{H},format=rgba', '-frames:v', '1', str(tf)], check=True)
            tk = simplify(trows, (0.03, 0.25 / W, 0.25 / H))
            tint = {'file': str(tf).replace(chr(92), '/'), 'keys': [[f2, round(trows[f2][0], 4), round(trows[f2][1], 6), round(trows[f2][2], 6)] for f2 in tk]}
        a_s = round(at + fa / fps, 4)
        stock.append({'k': k, 'file': str(f).replace(chr(92), '/'), 'a': a_s, 'b': round(at + min(fb, N) / fps, 4), 'in': float(x.get('at') or 0),
                      'keys': keys, 'blend': blend, 'gray': gray, 'tint': tint, 'crop': crop, 'pin': pin, 'cropk': cropk, 'behind': bool(e.get('bg'))})

    cuts = [c for c in ((s.get('media') or {}).get('cuts') or []) if isinstance(c, list)]
    bounds = sorted({round(float(c[1]), 4) for c in cuts if 0 < float(c[1]) < dur - 1e-3}) if cuts else []
    plan = {'local': local, 'seq': pseq, 'at': at, 'dur': dur, 'fps': fps, 'W': W, 'H': H, 'adjItem': ADJ_ITEM, 'adjName': f'{prefix} {seqn} Claude - Camera',
            'idle': idle, 'keys': ckeys, 'cuts': [round(at + b, 4) for b in bounds],
            'layers': [{'g': g, 'file': str(f).replace('\\', '/'), 'name': f.name} for g, f in files.items()],
            'stock': stock, 'roto': roto, 'part': seqn,
            'adjTemplate': str(HERE / 'adjustment_template.prproj').replace(chr(92), '/') if (HERE / 'adjustment_template.prproj').is_file() else '', 'old': [f'{prefix} {seqn} Claude - Camera.mov', f'{prefix} {seqn} Claude - Stock Tint.png']}
    (work / 'plan.json').write_text(json.dumps(plan, indent=1))
    if no_place:
        say(type='done', placed=False, work=str(work), keys=len(ckeys), stock=len(stock), needs=needs, seconds=round(time.time() - t_start))
        return

    # 6. place
    prog(85, 'Placing in Premiere')
    status(planner, P, seqn, 85, 'Fast export: placing in Premiere')
    open_premiere.ensure(root, pseq, lambda t: prog(85, t))   # closed or switched while it was rendering
    r = apply_job(root, f'fast_place_{seqn}', JSX_LIB + (HERE / 'place.jsx').read_text(encoding='utf-8').replace('__PLAN__', json.dumps(plan)), wait=300)
    if r is None:
        raise RuntimeError('Premiere did not answer the place job (it stays queued in _apply and runs when the Claude Apply panel opens)')
    (work / 'place_result.txt').write_text(r, encoding='utf-8')
    for l in r.splitlines():   # the last check, read back from Premiere: a picture must not run over a cut
        if l.startswith('EDGE'):
            needs.append(l[5:])
    if 'NO_ADJ' in r:
        needs.append('walang adjustment layer sa Premiere project na ito, kaya walang zoom: gumawa ng isa (File > New > Adjustment Layer) at i-export ulit')
    if 'ERROR' in r or 'NEED_ADJ' in r:
        raise RuntimeError('Premiere: ' + ' / '.join(l for l in r.splitlines() if 'ERROR' in l or 'NEED_ADJ' in l)[:400])

    # 7. save the project file (frame, request handled, review cleared like a Claude export)
    raw = planner.read_text(encoding='utf-8')
    bk = planner.parent / 'Planner App' / '.backups'
    bk.mkdir(parents=True, exist_ok=True)
    (bk / f"{planner.stem} {time.strftime('%Y-%m-%d_%H%M%S')} before fast export {seqn}.planner").write_text(raw, encoding='utf-8')
    J = json.loads(raw)
    J['frame'] = {'w': W, 'h': H}
    for x in J['sequences']:
        if x['id'] == s['id']:
            ap = (x.get('review') or {}).get('approved')
            if not local:   # Local renders the saved plan only: unsent notes and edits stay for the next Revise
                x['review'] = {'approved': ap} if ap is not None else {}
                x['timeline'] = {}
    if req_at and J.get('request') and J['request'].get('at') == req_at:
        J['request']['handled'] = True
    J['savedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())
    planner.write_text(json.dumps(J), encoding='utf-8')
    secs = round(time.time() - t_start)
    msg = f'{seqn} in Premiere ({W}x{H}) in {secs // 60}m {secs % 60}s: camera = adjustment layer ({len(ckeys)} keys), ' + \
          ', '.join(n['name'].split(' - ')[-1].replace('.mov', '') for n in plan['layers']) + (f', {len(stock)} stock' if stock else '')
    if roto:
        msg += f', {len(roto)} ROTO marker' + ('s' if len(roto) > 1 else '')
    if local:
        status(planner, P, seqn, 100, msg + (' \u00b7 Hindi kinaya ng Local: ' + '; '.join(needs) if needs else ''), 'done')
    else:
        status(planner, P, seqn, 100 if not needs else 90, msg if not needs else msg + ' \u00b7 Claude finishes: ' + '; '.join(needs), 'done' if not needs else 'working')
    say(type='needs_claude' if needs else 'done', step=msg, needs=needs, result=r[-3000:], seconds=secs, work=str(work))


if __name__ == '__main__':
    try:
        main()
    except Exception as ex:
        say(type='error', error=str(ex)[:600])
        sys.exit(2)
