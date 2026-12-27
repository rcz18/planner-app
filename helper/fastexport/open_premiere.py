"""Preview Studio export: make sure Premiere is open on the RIGHT project before anything is sent to it.

ensure(root, seq): the open project already has the sequence -> does nothing. Another project is open -> opens the right one
beside it (nothing is closed or saved). Premiere is closed, or open without a project -> starts it with the right project file and waits for the Claude Apply panel.
The right project = the .prproj in <root>/Projectfiles that holds a sequence with that name.

test: python open_premiere.py <project folder> "<sequence name>"
"""
import gzip, html, json, re, subprocess, sys, time, urllib.request
from pathlib import Path

WIN, MAC = sys.platform == 'win32', sys.platform == 'darwin'
DOT = Path.home() / '.claude-apply'
PANEL = 'In Premiere: Window > Extensions > Claude Apply, then export again.'


def bridge(code, timeout=20):
    """run ExtendScript through the Claude Apply panel. (True, result), or (False, why) when the panel does not answer"""
    try:
        port = (DOT / 'port').read_text().strip() if (DOT / 'port').exists() else '47811'
        rq = urllib.request.Request(f'http://127.0.0.1:{port}/run', json.dumps({'ops': [{'op': 'script', 'code': code}]}).encode(),
                                    {'X-Claude-Apply-Token': (DOT / 'token').read_text().strip(), 'Content-Type': 'application/json'})
        with urllib.request.urlopen(rq, timeout=timeout) as r:
            j = json.loads(r.read().decode('utf-8'))
        x = (j.get('results') or [{}])[0]
        return True, x.get('result') if x.get('ok') else None   # None: the panel is up, no project is open yet
    except Exception as e:
        return False, str(e)


def same(a, b):
    n = lambda p: str(p or '').replace('\\\\?\\', '').replace('\\', '/').rstrip('/').lower()
    return n(a) == n(b)


def root_of(prproj):   # the same rule as the panel's root(): its job folder is <this>/Assets/AI render/_apply
    d = Path(prproj).parent
    return d.parent if d.name.lower() == 'projectfiles' else d


def is_ready(root, seq):
    """(panel answers, path of the open project, that project is this job's folder and has the sequence)"""
    up, r = bridge("(function(){var p=app.project,h=0;for(var i=0;i<p.sequences.numSequences;i++)if(String(p.sequences[i].name)===%s)h=1;"
                   "return h+'|'+p.path;})()" % json.dumps(seq))
    if not up or not r:
        return up, '', False
    has, path = str(r).split('|', 1)
    return True, path, bool(path) and has == '1' and same(root_of(path), root)


def has_sequence(prproj, seq):
    try:
        raw = prproj.read_bytes()
        x = (gzip.decompress(raw) if raw[:2] == b'\x1f\x8b' else raw).decode('utf-8', 'replace')
    except Exception:
        return False
    return any(html.unescape(n) == seq for b in re.findall(r'<Sequence ObjectUID=.*?</Sequence>', x, re.S) for n in re.findall(r'\n\t\t<Name>(.*?)</Name>', b)[:1])


def find_project(root, seq):
    files = [f for d in (root / 'Projectfiles', root) if d.is_dir() for f in sorted(d.glob('*.prproj')) if 'backup' not in f.name.lower()]
    if not files:
        raise RuntimeError(f'No Premiere project file in {root / "Projectfiles"}')
    hit = [f for f in files if has_sequence(f, seq)]
    if not hit:
        raise RuntimeError(f'No Premiere project in {root.name} has the sequence "{seq}" (looked in: ' + ', '.join(f.name for f in files) + ')')
    if len(hit) > 1:   # never guess: the export would land in the wrong project
        raise RuntimeError(f'"{seq}" is in {len(hit)} Premiere projects (' + ', '.join(f.name for f in hit) + '). Open the right one in Premiere, then export again.')
    return hit[0]


def running():
    if WIN:
        r = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq Adobe Premiere Pro.exe', '/NH'], capture_output=True, text=True, errors='replace', creationflags=0x08000000)
        return 'adobe premiere' in r.stdout.lower()
    return subprocess.run(['pgrep', '-f', 'Adobe Premiere Pro.*/Contents/MacOS/'], capture_output=True).returncode == 0


def launch(prproj):
    # through Explorer, so Premiere is not a child of this export: Stop in the Studio kills the export's whole process tree
    subprocess.Popen(['explorer.exe', str(prproj)] if WIN else ['open', str(prproj)])


def ensure(root, seq, say=lambda t: None, wait=300):
    root = Path(root)
    up, path, ok = is_ready(root, seq)
    if ok:
        return path
    target = find_project(root, seq)
    t0 = time.time()
    asked = False   # openDocument was sent
    if not up and not running():
        say(f'Opening Premiere: {target.name}')
        launch(target)
        limit, grace, launched = wait, 60, True
    else:
        say(f'Opening {target.name} in Premiere')
        limit, grace, launched = (wait if up else 90), 0, False
    first_up = time.time() if up else None
    while time.time() - t0 < limit:
        up, path, ok = is_ready(root, seq)
        if ok:
            time.sleep(2)   # the panel's job folder follows the project on its next 2 s tick
            return path
        if up and first_up is None:
            first_up, limit = time.time(), max(limit, time.time() - t0 + 120)
        if up and same(path, target):   # open, but the sequence was renamed or deleted since the last save
            raise RuntimeError(f'{target.name} is open in Premiere but has no sequence "{seq}"')
        if up and not asked and time.time() - first_up >= grace:
            asked = True
            bridge('app.openDocument(%s,true,true,true,true)' % json.dumps(str(target).replace('\\', '/')), timeout=max(30, wait - (time.time() - t0)))
            continue
        if not up and not launched and time.time() - t0 > 12:   # open without a project (Home screen): the panel only runs with one, so hand it the file
            launch(target)
            launched, grace = True, 60
        time.sleep(2)
    if up:
        raise RuntimeError(f'Premiere did not open {target.name}. Check if Premiere is showing a message box, then export again.')
    raise RuntimeError('Premiere is open but the Claude Apply panel did not answer. ' + PANEL)


if __name__ == '__main__':
    t = time.time()
    try:
        print('OK', ensure(sys.argv[1], sys.argv[2], print), f'{time.time() - t:.1f}s')
    except RuntimeError as e:
        print('ERROR', e, f'{time.time() - t:.1f}s')
        sys.exit(2)
