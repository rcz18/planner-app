"""Put files in a Premiere sequence FAST: one Claude Apply job, about 10 s. Use this instead of writing a place script.

usage: python place_more.py <spec.json>

spec = {
  "project": "<project folder, the one with Assets/AI render/_apply>",
  "seq": "<Premiere sequence name>",
  "items": [            # bottom -> top: each item goes on the lowest free track above minTrack and above
                        # every earlier item at the same time
    {"file": "<abs path>", "a": 20.5667, "b": 43.2,     # sequence seconds
     "in": 0.5,                                          # source seconds at a (default 0; ignored for stills)
     "split": [23.8667, 28.0667],                        # optional: cut into pieces here (the A-roll cuts), same track
     "minTrack": 2,                                      # optional, V number (default 2)
     "scale": 114, "pos": [0.5, 0.5],                    # optional Motion (pos normalised 0-1)
     "crop": [l, t, r, b],                               # optional Motion Crop %, for framed panels
     "keys": [[sec_from_a, scale, px, py, opacity?], ...],   # optional Motion keys instead of scale/pos
     "opacity": 30, "blend": "screen",                   # optional (screen = 22 in this Premiere)
     "effects": ["Black & White", {"name": "Brightness & Contrast", "set": {"Contrast": 15}}],
     "videoOnly": true}                                  # stock .mp4 with audio: video-only subclip (default)
  ]}
Clips of the same file inside an item's time are replaced, so re-running is safe.
Prints the Premiere result (one line per item, then OK or ERROR ...). Exit code 0 only when OK.
"""
import json, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import export_fast as E
import open_premiere

sp = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
items = []
for it in sp['items']:
    cuts = sorted(float(c) for c in it.get('split') or [] if float(it['a']) + 0.01 < float(c) < float(it['b']) - 0.01)
    if not cuts:
        items.append(it)
        continue
    edges = [float(it['a'])] + cuts + [float(it['b'])]
    for i in range(len(edges) - 1):
        p = {k: v for k, v in it.items() if k != 'split'}
        p.update(a=edges[i], b=edges[i + 1], clearA=it['a'], clearB=it['b'], samePrev=i > 0)
        p['in'] = float(it.get('in') or 0) + edges[i] - float(it['a'])
        if it.get('keys'):
            p['keys'] = [[k[0] - (edges[i] - float(it['a']))] + k[1:] for k in it['keys']]
        items.append(p)
spec = dict(sp, items=items)
try:
    open_premiere.ensure(sp['project'], sp['seq'], print)   # opens Premiere on the right project when needed
except RuntimeError as e:
    print('ERROR', e)
    sys.exit(3)
r = E.apply_job(Path(sp['project']), 'place_more', E.JSX_LIB + (HERE / 'place_more.jsx').read_text(encoding='utf-8').replace('__SPEC__', json.dumps(spec)), wait=300)
if r is None:
    print('Premiere did not answer (is the Claude Apply panel open?)')
    sys.exit(3)
print(r)
sys.exit(0 if r.rstrip().endswith('OK') else 2)
