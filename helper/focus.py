"""Focused Revise: give Claude only the beats the user commented on, then write them back. No Claude in this script.

usage: python focus.py extract <project .planner> <part, e.g. H10> <out folder>   (prints one JSON line)
       python focus.py merge <focus.json>

A beat counts as mentioned when it has a note, a pick, a move, a timing / layer / camera edit, a marker or a drawing, or when
a comment names it ("B4"). A part-wide comment that names no beat ("make everything blue") takes the whole part.
"""
import base64, json, re, sys, time
from pathlib import Path

BEAT_RE = re.compile(r'\bb(\d{1,3})\b', re.I)


def load(p):
    return json.loads(Path(p).read_text(encoding='utf-8'))


def find(P, part):
    for s in P['sequences']:
        if part.lower() in (str(s.get('name', '')).lower(), str(s.get('id', '')).lower()):
            return s
    raise SystemExit('No part ' + part)


def mentioned(s):
    """(beat ids, True when the whole part is needed)"""
    R, beats = s.get('review') or {}, s.get('beats') or []
    ids = {str(b['id']) for b in beats}
    got, whole = set(), False

    def at(t):
        for b in beats:
            if float(b.get('t0', 0)) - 1e-3 <= float(t) < float(b.get('t1', 0)):
                got.add(str(b['id']))

    def named(text):
        hit = {'b' + n for n in BEAT_RE.findall(text or '')} & ids
        got.update(hit)
        return bool(hit)

    for k, v in list((R.get('picks') or {}).items()) + list((R.get('notes') or {}).items()) + list((R.get('looks') or {}).items()):
        if str(v or '').strip() and k in ids:
            got.add(k)
            named(str(v))
    L = R.get('layers') or {}
    keys = list(R.get('moves') or {}) + list(s.get('timeline') or {}) + [k for n in ('deleted', 'mute', 'bg') for k in L.get(n) or []] + list(L.get('swap') or {}) + list(L.get('start') or {})
    for k in keys:
        if k.split(':')[0] in ids:
            got.add(k.split(':')[0])
    for a in L.get('added') or []:
        at(a.get('t0', 0))
    for c in R.get('cams') or []:
        at(c.get('t', 0))
    for m in R.get('marks') or []:
        if str(m.get('note') or '').strip():
            at(m.get('t', 0))
            named(m['note'])
    for d in R.get('drawings') or []:
        if d.get('beat') in ids:
            got.add(d['beat'])
        elif d.get('t') is not None:
            at(d['t'])
    D = R.get('direct') or {}
    for sh in D.get('shots') or []:
        if sh.get('beat') in ids:
            got.add(sh['beat'])
        named(sh.get('note'))
    for text in (R.get('general'), D.get('note')):
        if str(text or '').strip() and not named(text):
            whole = True
    if R.get('idea') or R.get('media') or not got:
        whole = True
    for j in s.get('joins') or []:   # beats the user joined are one beat: one of them means all of them
        if got & {str(x) for x in j}:
            got |= {str(x) for x in j} & ids
    return got, whole


def pictures(o, out, n, kept):
    """pictures become files Claude can open; kept remembers the originals, so merge can put them back"""
    if isinstance(o, str) and o.startswith('data:image'):
        n[0] += 1
        f = out / f'picture-{n[0]}.jpg'
        f.write_bytes(base64.b64decode(o.split(',', 1)[1]))
        kept[str(f)] = o
        return str(f)
    if isinstance(o, list):
        return [pictures(x, out, n, kept) for x in o]
    if isinstance(o, dict):
        return {k: pictures(v, out, n, kept) for k, v in o.items()}
    return o


TEMP_PIC = re.compile(r'planner-focus-[^/]+/picture-\d+\.jpg$', re.I)


def put_back(o, kept):
    """the opposite of pictures(): no link to a temp file may stay in the project (the Studio cannot open it, and Temp gets cleaned)"""
    if isinstance(o, str):
        p = re.sub('^file:/+', '', o).replace('\\', '/')
        if not TEMP_PIC.search(p):
            return o
        if p.lower() in kept:
            return kept[p.lower()]
        f = Path(p)   # left by an older Revise: the file still holds the picture
        if not f.is_file():
            return o
        raw = f.read_bytes()
        kind = 'webp' if raw[8:12] == b'WEBP' else 'png' if raw[:4] == b'\x89PNG' else 'gif' if raw[:3] == b'GIF' else 'jpeg'
        return f'data:image/{kind};base64,' + base64.b64encode(raw).decode('ascii')
    if isinstance(o, list):
        return [put_back(x, kept) for x in o]
    if isinstance(o, dict):
        return {k: put_back(v, kept) for k, v in o.items()}
    return o


def extract(planner, part, out):
    planner, out = Path(planner).resolve(), Path(out)
    out.mkdir(parents=True, exist_ok=True)
    P = load(planner)
    s = find(P, part)
    got, whole = mentioned(s)
    beats = [b for b in s['beats'] if whole or str(b['id']) in got]
    pick = [str(b['id']) for b in beats]
    review = {k: v for k, v in (s.get('review') or {}).items() if v not in ('', None, [], {}) and k not in ('sent', 'approved')}
    for k in ('picks', 'notes', 'looks'):
        if k in review:
            review[k] = {a: b for a, b in review[k].items() if b}
    F = {
        'planner': str(planner), 'part': s.get('name') or s['id'], 'seqId': s['id'], 'version': s.get('version'), 'requestAt': (P.get('request') or {}).get('at'),
        'only': pick, 'wholePart': whole, 'fps': s.get('fps') or P.get('fps'), 'duration': s.get('duration'), 'frame': P.get('frame'),
        'brand': P.get('brand'), 'css': s.get('css'), 'beats': beats, 'review': review, 'timeline': s.get('timeline') or {},
        'joins': s.get('joins') or [],
        'otherBeats': [{'id': b['id'], 't0': b.get('t0'), 't1': b.get('t1'), 'title': b.get('title')} for b in s['beats'] if str(b['id']) not in pick],
    }
    kept = {}
    F = pictures(F, out, [0], kept)
    (out / 'pictures.json').write_text(json.dumps(kept), encoding='utf-8')
    f = out / 'focus.json'
    f.write_text(json.dumps(F, indent=1, ensure_ascii=False), encoding='utf-8')
    print(json.dumps({'file': str(f), 'only': pick, 'wholePart': whole, 'kb': f.stat().st_size // 1024, 'fullKb': planner.stat().st_size // 1024}))


def merge(focus):
    F = load(focus)
    planner = Path(F['planner'])
    raw = planner.read_text(encoding='utf-8')
    P = json.loads(raw)
    s = find(P, F['seqId'])
    if s.get('version') != F['version']:
        raise SystemExit(f"{F['part']} changed to {s.get('version')} while you worked (you started from {F['version']}). Extract again.")
    new = {str(b['id']): b for b in F['beats']}
    if set(new) - set(F['only']):
        raise SystemExit('focus.json holds beats that were not asked for: ' + ', '.join(sorted(set(new) - set(F['only']))))
    bk = planner.parent / 'Planner App' / '.backups'
    bk.mkdir(parents=True, exist_ok=True)
    (bk / f"{planner.stem} {time.strftime('%Y-%m-%d_%H%M%S')} before focused revise {F['part']}.planner").write_text(raw, encoding='utf-8')
    old = {'version': s.get('version') or '', 'badge': s.get('badge') or '', 'beats': s['beats'], 'css': s.get('css') or '', 'at': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())}
    s['history'] = ([old] + (s.get('history') or []))[:5]
    s['beats'] = [new.get(str(b['id']), b) for b in s['beats']]
    s['css'] = F.get('css') or s.get('css')
    m = re.search(r'(\d+)\s*$', s.get('version') or '')
    s['version'] = s['version'][:m.start(1)] + str(int(m.group(1)) + 1) if m else 'v2'
    s['badge'] = s['version']
    R = s.get('review') or {}
    keep = {}
    if R.get('approved') is not None:
        keep['approved'] = R['approved']
    marks = [x for x in R.get('marks') or [] if not str(x.get('note') or '').strip()]
    if marks:
        keep['marks'] = marks
    s['review'] = keep
    s['timeline'] = {}
    pf = Path(focus).parent / 'pictures.json'
    kept = {k.replace('\\', '/').lower(): v for k, v in (load(pf) if pf.exists() else {}).items()}
    for k in ('beats', 'history'):
        s[k] = put_back(s[k], kept)
    if (P.get('request') or {}).get('at') == F.get('requestAt') and P.get('request'):
        P['request']['handled'] = True
    P['savedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())
    planner.write_text(json.dumps(P, indent=1, ensure_ascii=False), encoding='utf-8')
    print(f"saved {F['part']} {s['version']}: {', '.join(F['only'])}")


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    a = sys.argv[1:]
    if a[:1] == ['extract']:
        extract(a[1], a[2], a[3])
    elif a[:1] == ['merge']:
        merge(a[1])
    else:
        raise SystemExit(__doc__)
