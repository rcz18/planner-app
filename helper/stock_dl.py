#!/usr/bin/env python3
"""Preview Studio: Approve Stock Footage downloader (run by the Planner Helper).

For one part (e.g. P7) it gets the ORIGINAL file of every stock clip the user picked:
  1. reuse it if the project already has it (Downloads/_stock_map.json, or a file in the project's
     Downloads / Downloads/_unused / the PC's own Downloads folder whose name matches the clip),
  2. else download it with the Stock Chrome window (Envato Elements / Motion Array, the user's own sign-in),
     at the resolution of the video (1080 project -> 1080 file, 4K project -> 4K file).
Files go into <project>/Downloads. Clips this part no longer uses (and no other part uses) move to
Downloads/_unused. If Chrome cannot play the original (ProRes etc.), a light playback copy is made in
~/.preview-studio/preview (outside the project, so nothing doubles up on Drive) for the Studio preview only; Premiere always gets the original.

Usage: python stock_dl.py <job.json>      (progress is printed as JSON lines)
job = { root, project, seq, frame:{w,h}, projectName, items:[{k, src, url, name, file}] }
"""
import json, os, re, sys, time, shutil, socket, subprocess, zipfile, hashlib, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILE = HERE / 'stock-browser'          # the Stock Chrome window's own profile (sign in once)
PORT = 9334
VIDEO_EXT = {'.mp4', '.mov', '.m4v', '.mxf', '.avi', '.mkv', '.webm'}
PC_DOWNLOADS = Path.home() / 'Downloads'


def say(**kw):
    print(json.dumps(kw), flush=True)


# ---------------------------------------------------------------- ids and names
def clip_id(it):
    u = (it.get('url') or '').strip().rstrip('/')
    m = re.search(r'elements\.envato\.com/(?:[a-z]{2}/)?(?:[^/?#]*/)*?([^/?#]+)-([A-Z0-9]{6,8})(?:[/?#]|$)', u + '/')
    if m:
        return 'envato:' + m.group(2), m.group(1).lower()
    m = re.search(r'motionarray\.com/.*?([a-z0-9-]+?)-(\d{5,})', u)
    if m:
        return 'ma:' + m.group(2), m.group(1).lower()
    base = u or it.get('file') or it.get('name') or ''
    return 'x:' + hashlib.sha1(base.encode()).hexdigest()[:10], ''


def norm(s):
    return re.sub(r'[^a-z0-9]+', '', s.lower())


def name_matches(fname, cid, slug):
    n = fname.lower()
    if Path(n).suffix not in VIDEO_EXT and Path(n).suffix != '.zip':
        return False
    if cid.startswith('ma:'):
        return re.search(r'(?<!\d)' + cid[3:] + r'(?!\d)', n) is not None
    if cid.startswith('envato:'):
        if cid[7:].lower() in n:
            return True
        return bool(slug) and len(slug) >= 12 and norm(n).startswith(norm(slug)[:45])
    return False


# ---------------------------------------------------------------- the map of stock the project has
def load_map(dl):
    try:
        return json.loads((dl / '_stock_map.json').read_text(encoding='utf-8'))
    except Exception:
        return {'version': 1, 'items': {}, 'parts': {}}


def save_map(dl, M):
    tmp = dl / '_stock_map.json.tmp'
    tmp.write_text(json.dumps(M, indent=1), encoding='utf-8')
    os.replace(tmp, dl / '_stock_map.json')


def rel(root, p):
    return Path(os.path.relpath(p, root)).as_posix()


def find_existing(root, dl, cid, slug):
    places = [dl, dl / '_unused']
    try:
        places += [d for d in dl.iterdir() if d.is_dir() and not d.name.startswith(('_', '.'))]
    except Exception:
        pass
    for d in places:
        try:
            for f in d.iterdir():
                if f.is_file() and name_matches(f.name, cid, slug) and f.suffix.lower() in VIDEO_EXT:
                    return f
        except Exception:
            pass
    try:   # the PC's own Downloads (where a browser download lands): move it into the project
        for f in sorted(PC_DOWNLOADS.iterdir(), key=lambda x: -x.stat().st_mtime):
            if f.is_file() and name_matches(f.name, cid, slug):
                return f
    except Exception:
        pass
    return None


def into_project(f, dl):
    """Move a file into <project>/Downloads (unzip a .zip first). Returns the final path."""
    f = Path(f)
    if f.suffix.lower() == '.zip':
        with zipfile.ZipFile(f) as z:
            vids = [i for i in z.infolist() if Path(i.filename).suffix.lower() in VIDEO_EXT and '__MACOSX' not in i.filename]
            if not vids:
                raise RuntimeError('The zip has no video in it: ' + f.name)
            best = max(vids, key=lambda i: i.file_size)
            out = unique(dl / Path(best.filename).name)
            with z.open(best) as src, open(out, 'wb') as dst:
                shutil.copyfileobj(src, dst, 1 << 22)
        try:
            f.unlink()
        except Exception:
            pass
        return out
    if f.parent.resolve() == dl.resolve():
        return f
    out = dl / f.name
    if out.exists() and out.stat().st_size == f.stat().st_size:
        try:
            f.unlink()
        except Exception:
            pass
        return out
    out = unique(out)
    shutil.move(str(f), str(out))
    return out


def unique(p):
    p = Path(p)
    if not p.exists():
        return p
    for i in range(2, 999):
        q = p.with_name(f'{p.stem} ({i}){p.suffix}')
        if not q.exists():
            return q
    return p


# ---------------------------------------------------------------- probe + playback copy
def probe(f):
    try:
        r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                            'stream=codec_name,width,height,pix_fmt', '-of', 'json', str(f)],
                           capture_output=True, text=True, timeout=60)
        s = json.loads(r.stdout)['streams'][0]
        return {'codec': s.get('codec_name'), 'w': s.get('width'), 'h': s.get('height'), 'pix': s.get('pix_fmt')}
    except Exception:
        return {}


def playable(info, f):
    return info.get('codec') == 'h264' and (info.get('pix') or '').startswith('yuv420p') and Path(f).suffix.lower() in {'.mp4', '.mov', '.m4v'}


PREVIEWS = Path.home() / '.preview-studio' / 'preview'


def preview_path(f):   # same name on every computer for the same original (the helper computes it too)
    return PREVIEWS / (hashlib.sha1(f'{Path(f).name}|{Path(f).stat().st_size}'.encode('utf-8')).hexdigest() + '.mp4')


def move_previews_out(root, M):
    """playback copies an earlier version left inside the project move to this computer"""
    for e in (M.get('items') or {}).values():
        play, file = e.get('play') or '', e.get('file') or ''
        if not play.startswith('Downloads/_preview/') or not (root / file).is_file():
            continue
        old, new = root / play, preview_path(root / file)
        try:
            new.parent.mkdir(parents=True, exist_ok=True)
            if old.is_file():
                if new.is_file():
                    old.unlink()
                else:
                    shutil.move(str(old), str(new))
            e['play'] = 'preview-cache/' + file + '.mp4'
        except OSError:
            pass


def make_preview(f):
    out = preview_path(f)
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists() and out.stat().st_size > 0:
        return out
    tmp = out.with_suffix('.part.mp4')
    vf = "scale=-2:'min(1080,ih)':flags=lanczos,format=yuv420p"
    for enc in (['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '21'], ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20']):
        r = subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', str(f), '-vf', vf, *enc, '-an', '-movflags', '+faststart', str(tmp)],
                           capture_output=True, text=True)
        if r.returncode == 0 and tmp.exists():
            os.replace(tmp, out)
            return out
    raise RuntimeError('Could not make a playback copy of ' + Path(f).name)


# ---------------------------------------------------------------- the Stock Chrome window
def chrome_exe():
    for p in [os.environ.get('PROGRAMFILES', r'C:\Program Files') + r'\Google\Chrome\Application\chrome.exe',
              os.environ.get('PROGRAMFILES(X86)', r'C:\Program Files (x86)') + r'\Google\Chrome\Application\chrome.exe',
              os.environ.get('LOCALAPPDATA', '') + r'\Google\Chrome\Application\chrome.exe',
              '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
              os.environ.get('PROGRAMFILES(X86)', r'C:\Program Files (x86)') + r'\Microsoft\Edge\Application\msedge.exe']:
        if p and Path(p).is_file():
            return p
    raise RuntimeError('Google Chrome is not installed on this PC')


def port_open():
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(('127.0.0.1', PORT)) == 0


class Stock:
    def __init__(self):
        self.pw = self.browser = self.ctx = self.page = None
        self.tmp = Path(tempfile.mkdtemp(prefix='stockdl-'))

    def open(self):
        if self.page:
            return
        if not port_open():
            PROFILE.mkdir(parents=True, exist_ok=True)
            subprocess.Popen([chrome_exe(), f'--remote-debugging-port={PORT}', f'--user-data-dir={PROFILE}',
                              '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank'],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(60):
                if port_open():
                    break
                time.sleep(0.5)
        from playwright.sync_api import sync_playwright
        self.pw = sync_playwright().start()
        self.browser = self.pw.chromium.connect_over_cdp(f'http://127.0.0.1:{PORT}')
        self.ctx = self.browser.contexts[0] if self.browser.contexts else self.browser.new_context()
        self.page = self.ctx.new_page()
        cdp = self.browser.new_browser_cdp_session()
        cdp.send('Browser.setDownloadBehavior', {'behavior': 'allow', 'downloadPath': str(self.tmp), 'eventsEnabled': True})

    def close(self):
        try:
            self.page and self.page.close()
        except Exception:
            pass
        try:
            self.pw and self.pw.stop()   # leaves the Stock Chrome window open, signed in, for next time
        except Exception:
            pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def wait_file(self, before, timeout=1800):
        t0 = time.time()
        while time.time() - t0 < timeout:
            files = [f for f in self.tmp.iterdir() if f.name not in before]
            done = [f for f in files if not f.name.endswith(('.crdownload', '.tmp')) and f.stat().st_size > 0]
            if done and not any(f.name.endswith('.crdownload') for f in files):
                time.sleep(1)
                return done[0]
            time.sleep(1)
        raise RuntimeError('The download did not finish in time')

    def need_sign_in(self, site, ready, step):
        """Wait for the user to sign in in the Stock Chrome window (only the first time)."""
        if ready():
            return
        try:
            self.page.bring_to_front()
        except Exception:
            pass
        step(f'Sign in to {site} in the Stock Chrome window (only once)')
        t0 = time.time()
        while time.time() - t0 < 600:
            time.sleep(3)
            if ready():
                return
        raise RuntimeError(f'Not signed in to {site} (sign in in the Stock Chrome window, then press Approve Stock again)')

    def pick_res(self, scope, want_h):
        """Click the resolution option nearest the video's size (never lower if a higher one exists)."""
        labels = {2160: ['4K', '2160', 'UHD'], 1440: ['2K', '1440'], 1080: ['1080', 'Full HD', 'HD'], 720: ['720']}
        found = []
        for h, words in labels.items():
            for w in words:
                loc = scope.get_by_text(re.compile(r'\b' + re.escape(w) + r'\b', re.I))
                try:
                    if loc.count() and loc.first.is_visible():
                        found.append((h, loc.first))
                        break
                except Exception:
                    pass
        if not found:
            return None
        found.sort(key=lambda x: x[0])
        pick = next((x for x in found if x[0] >= want_h), found[-1])
        try:
            pick[1].click()
            return pick[0]
        except Exception:
            return None

    def title_slugs(self):
        """Titles on the item page, as file-name slugs (Envato names the file after the item's current title)."""
        out = []
        try:   # "Call Center Employees Typing at Computers - Videos - Envato" (older: "<title>, People Stock Footage ft. …")
            t = re.split(r'\s+-\s+|,\s', self.page.title() or '')[0].strip()
            if len(t) >= 8:
                out.append(re.sub(r'[^a-z0-9]+', '-', t.lower()).strip('-'))
        except Exception:
            pass
        try:
            hs = self.page.get_by_role('heading')
            for i in range(min(hs.count(), 12)):
                t = (hs.nth(i).inner_text() or '').strip()
                if 8 <= len(t) <= 120:
                    out.append(re.sub(r'[^a-z0-9]+', '-', t.lower()).strip('-'))
        except Exception:
            pass
        return out

    def envato_sizes(self):
        """Heights Envato offers for this item (the format menu), [] when it has only one file."""
        p = self.page
        trig = p.locator('[data-cy=idp-format-dropdown-trigger]')
        out = []
        try:
            if trig.count() and trig.first.is_visible():
                trig.first.click()
                p.wait_for_timeout(1200)
                opts = p.locator('[data-cy=idp-format-option]')
                for i in range(opts.count()):
                    m = re.search(r'(\d{3,5})\s*[x×]\s*(\d{3,5})', opts.nth(i).inner_text())
                    if m:
                        out.append(int(m.group(2)))
                trig.first.click()   # close the menu (Escape would close the whole item on app.envato.com)
                p.wait_for_timeout(600)
        except Exception:
            pass
        return out

    def envato_format(self, want_h, step):
        """Envato's format menu beside Download, e.g. "4K (4096 x 2160 / 786 MB)" and "2K (2048 x 1080 / 3.96 MB)":
        take the smallest one that is at least the video's height (1080 project -> the 1080 file), else the biggest."""
        p = self.page
        trig = p.locator('[data-cy=idp-format-dropdown-trigger]')
        try:
            if not trig.count() or not trig.first.is_visible():
                return None
            trig.first.click()
            p.wait_for_timeout(1200)
            opts = p.locator('[data-cy=idp-format-option]')
            got = []
            for i in range(opts.count()):
                t = opts.nth(i).inner_text()
                m = re.search(r'(\d{3,5})\s*[x×]\s*(\d{3,5})', t)
                if m:
                    got.append((int(m.group(2)), t.split('(')[0].strip(), opts.nth(i)))
            if not got:
                trig.first.click()
                return None
            got.sort(key=lambda x: x[0])
            pick = next((g for g in got if g[0] >= want_h * 0.95), got[-1])
            pick[2].click()
            p.wait_for_timeout(800)
            step(f'Envato format: {pick[1]} ({pick[0]}p)')
            return pick[0]
        except Exception:
            return None

    def envato(self, url, want_h, project_name, step, dl=None, have=None):
        # 2026 Envato: elements.envato.com opens the item on app.envato.com, and "Download <size>" starts the original
        # straight away (licence is automatic). Older pages had a licence dialog; that is still handled below.
        p = self.page
        p.goto(url, wait_until='domcontentloaded', timeout=90000)
        dl_btn = lambda: p.get_by_role('button', name=re.compile(r'^\s*download\b', re.I))
        def ready():
            try:
                return dl_btn().count() > 0 and dl_btn().first.is_visible()
            except Exception:
                return False
        for _ in range(30):   # app.envato.com can take a while to show the item
            if ready():
                break
            p.wait_for_timeout(500)
        if not ready():
            self.need_sign_in('Envato Elements', ready, step)
            p.goto(url, wait_until='domcontentloaded', timeout=90000)
            p.wait_for_timeout(2500)
        sizes = self.envato_sizes()
        def good_enough(f):   # reuse a file we have unless Envato has a bigger one that the video needs
            h = int(probe(f).get('h') or 0)
            return h >= want_h * 0.95 or not sizes or max(sizes) <= h
        if have is not None and good_enough(have):
            return have
        if dl is not None and have is None:   # the file may already be here under the item's title (no second download)
            for s in self.title_slugs():
                hit = next((f for f in dl.iterdir() if f.is_file() and f.suffix.lower() in VIDEO_EXT and norm(f.name).startswith(norm(s)[:45])), None)
                if hit and good_enough(hit):
                    return hit
                if hit:
                    step(f'Have {probe(hit).get("h")}p, getting the {want_h}p file')
        self.envato_format(want_h, step)
        before = {f.name for f in self.tmp.iterdir()}
        dl_btn().first.click()
        p.wait_for_timeout(2500)
        if [f for f in self.tmp.iterdir() if f.name not in before]:   # started straight away
            step('Downloading from Envato…')
            return self.wait_file(before)
        dlg = p.get_by_role('dialog')
        scope = dlg.last if dlg.count() and dlg.last.is_visible() else p
        self.pick_res(scope, want_h)
        # license box: type the project name (or keep the one already there), then the dialog's download button
        try:
            box = scope.get_by_role('textbox')
            if box.count() and box.first.is_visible() and not box.first.input_value().strip():
                box.first.fill(project_name)
                p.wait_for_timeout(600)
        except Exception:
            pass
        for name in [r'license\s*(&|and)\s*download', r'add\s*(&|and)\s*download', r'^\s*download\s*$', r'download']:
            b = scope.get_by_role('button', name=re.compile(name, re.I))
            try:
                if b.count() and b.last.is_visible() and b.last.is_enabled():
                    b.last.click()
                    break
            except Exception:
                pass
        step('Downloading from Envato…')
        return self.wait_file(before)

    def motion_array(self, url, want_h, step):
        p = self.page
        p.goto(url, wait_until='domcontentloaded', timeout=90000)
        dl_btn = lambda: p.get_by_role('button', name=re.compile(r'download', re.I))
        def ready():
            try:
                signed_out = p.get_by_role('link', name=re.compile(r'^\s*(log ?in|sign ?in)\s*$', re.I)).count() > 0
                return not signed_out and dl_btn().count() > 0
            except Exception:
                return False
        p.wait_for_timeout(2500)
        if not ready():
            self.need_sign_in('Motion Array', ready, step)
            p.goto(url, wait_until='domcontentloaded', timeout=90000)
            p.wait_for_timeout(2500)
        before = {f.name for f in self.tmp.iterdir()}
        dl_btn().first.click()
        p.wait_for_timeout(1500)
        if not [f for f in self.tmp.iterdir() if f.name not in before]:
            if self.pick_res(p, want_h) is None:
                b = dl_btn()
                if b.count() > 1:
                    b.last.click()
        step('Downloading from Motion Array…')
        return self.wait_file(before)


# ---------------------------------------------------------------- the size to download
def video_height(job, root):
    """The real size of the edit: the A-roll of this part (what the Premiere sequence is made from), never smaller than
    the Studio frame. A 4K A-roll with a 1080 Studio frame still gets 4K stock."""
    fr = job.get('frame') or {}
    h = 2160 if int(fr.get('h') or 1080) >= 2000 or int(fr.get('w') or 1920) >= 3800 else 1080
    src = f"Studio frame {fr.get('w') or 1920}x{fr.get('h') or 1080}"
    try:
        P = json.loads(Path(job['plannerFile']).read_text(encoding='utf-8'))
        seqs = P.get('sequences') or []
        s = next((x for x in seqs if str(x.get('name') or x.get('id')).lower() == str(job.get('seq')).lower() or str(x.get('id')).lower() == str(job.get('seq')).lower()), None) or (seqs[0] if seqs else {})
        rel_v = ((s or {}).get('media') or {}).get('video')
        if rel_v:
            info = probe(root / rel_v)
            vw, vh = int(info.get('w') or 0), int(info.get('h') or 0)
            if vw >= 3800 or vh >= 2000:
                return 2160, f"A-roll {vw}x{vh}"
            if vh and h < 2160:
                return 1080, f"A-roll {vw}x{vh}"
    except Exception:
        pass
    return h, src


# ---------------------------------------------------------------- main
def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    root = Path(job['root'])
    dl = root / 'Downloads'
    dl.mkdir(exist_ok=True)
    want_h, size_from = video_height(job, root)
    say(type='progress', i=0, n=len(job.get('items') or []), step=f'Stock size: {want_h}p (from {size_from})')
    pk = f"{job.get('project', '')}/{job.get('seq', '')}"
    M = load_map(dl)
    move_previews_out(root, M)
    save_map(dl, M)
    items = job.get('items') or []
    n = len(items)
    results, stock = [], None
    want_ids = []

    def step(t, i=None):
        say(type='progress', i=i, n=n, step=t)

    try:
        for i, it in enumerate(items):
            cid, slug = clip_id(it)
            want_ids.append(cid)
            name = it.get('name') or slug or cid
            say(type='progress', i=i, n=n, step=f'{i + 1}/{n} {name}')
            res = {'k': it.get('k'), 'id': cid, 'name': name}
            try:
                e = M['items'].get(cid)
                f = None
                if e and e.get('file') and (root / e['file']).is_file():
                    f = root / e['file']
                    res['how'] = 'already in Downloads'
                local = (it.get('file') or '')
                if not f and local and not re.match(r'^(https?:|data:|blob:)', local) and (root / local).is_file():
                    f = root / local
                    res['how'] = 'already in the project'
                if not f:
                    hit = find_existing(root, dl, cid, slug)
                    if hit:
                        f = into_project(hit, dl)
                        res['how'] = 'already on the PC (moved into Downloads)' if PC_DOWNLOADS in hit.parents else 'already in Downloads'
                url0 = it.get('url') or ''
                if f and ('envato.com' in url0) and int(probe(f).get('h') or 0) < want_h * 0.95:
                    # what we have is smaller than the video (e.g. 1080 stock in a 4K edit): get the bigger file if Envato has one
                    stock = stock or Stock()
                    stock.open()
                    step(f'{i + 1}/{n} checking for a {want_h}p file', i)
                    got = stock.envato(url0, want_h, job.get('projectName') or 'Preview Studio', lambda t: step(t, i), dl, have=f)
                    if Path(got).resolve() != f.resolve():
                        un = dl / '_unused'
                        un.mkdir(exist_ok=True)
                        old_play = (M['items'].get(cid) or {}).get('play')
                        if old_play and old_play != (M['items'].get(cid) or {}).get('file'):
                            try:
                                (root / old_play).unlink()
                            except Exception:
                                pass
                        if f.parent.name != '_unused':
                            shutil.move(str(f), str(unique(un / f.name)))
                        f = into_project(got, dl)
                        res['how'] = f'got the bigger file (the smaller one is in _unused)'
                if f and f.parent.name == '_unused':   # picked again: bring it back
                    back = unique(dl / f.name)
                    shutil.move(str(f), str(back))
                    f = back
                if not f:
                    src = (it.get('src') or '').lower()
                    url = it.get('url') or ''
                    if not url:
                        raise RuntimeError('No stock page link for this clip')
                    stock = stock or Stock()
                    stock.open()
                    if 'envato' in src or 'envato.com' in url:
                        got = stock.envato(url, want_h, job.get('projectName') or 'Preview Studio', lambda t: step(t, i), dl)
                    elif 'motion' in src or 'motionarray.com' in url:
                        got = stock.motion_array(url, want_h, lambda t: step(t, i))
                    else:
                        raise RuntimeError('Unknown stock site: ' + (it.get('src') or url))
                    was_here = Path(got).parent.resolve() == dl.resolve()
                    f = into_project(got, dl)
                    res['how'] = 'already in Downloads (same title)' if was_here else 'downloaded'
                info = probe(f)
                play = rel(root, f)
                if not playable(info, f):
                    step(f'{i + 1}/{n} making a playback copy for the Studio', i)
                    make_preview(f)
                    play = 'preview-cache/' + rel(root, f) + '.mp4'
                old = M['items'].get(cid) or {}
                parts = set(old.get('parts') or []) | {pk}
                M['items'][cid] = {'id': cid, 'src': it.get('src') or '', 'url': it.get('url') or '', 'name': name,
                                   'file': rel(root, f), 'play': play, 'w': info.get('w'), 'h': info.get('h'),
                                   'codec': info.get('codec'), 'parts': sorted(parts), 'at': time.strftime('%Y-%m-%dT%H:%M:%S')}
                save_map(dl, M)
                res.update(ok=True, file=rel(root, f), play=play, w=info.get('w'), h=info.get('h'))
            except Exception as ex:
                res.update(ok=False, error=str(ex)[:300])
            results.append(res)
            say(type='item', **res)

        # clips this part used before but not any more -> _unused (unless another part still uses them)
        moved = []
        for cid in set(M['parts'].get(pk) or []) - set(want_ids):
            e = M['items'].get(cid)
            if not e:
                continue
            e['parts'] = [x for x in (e.get('parts') or []) if x != pk]
            if e['parts']:
                continue
            un = dl / '_unused'
            un.mkdir(exist_ok=True)
            if e.get('play') and e.get('play') != e.get('file'):   # the Studio playback copy is only a helper file: remove it
                try:
                    (root / e['play']).unlink()
                except Exception:
                    pass
            fp = root / (e.get('file') or '')
            if e.get('file') and fp.is_file() and fp.parent.name != '_unused':
                to = unique(un / fp.name)
                shutil.move(str(fp), str(to))
                e['file'] = rel(root, to)
            e['play'] = e.get('file')
            e['unused'] = True
            moved.append(e.get('name') or cid)
        for cid in want_ids:
            if cid in M['items']:
                M['items'][cid].pop('unused', None)
        M['parts'][pk] = sorted({r['id'] for r in results if r.get('ok')})
        save_map(dl, M)
        ok = sum(1 for r in results if r.get('ok'))
        say(type='done', ok=ok, n=n, unused=moved, results=results)
    finally:
        if stock:
            stock.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as ex:
        say(type='error', error=str(ex)[:500])
        sys.exit(1)
