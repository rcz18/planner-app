"""Preview Studio fast export: read the camera (zoom / pan / blur / darkening / grayscale) of every frame from the engine.
No screenshots, so it takes seconds. Writes cam.json = [{s, x, y, ox, oy, blur, scrim, gray, st}] in layout pixels.
st = {stock key: [left, top, width, height, opacity, blend, box left, box top, box width, box height, box corner radius]} of every
stock video on screen that frame (the first four are the video itself, which a style may make bigger than its box).

usage: python fx_cam.py <rend dir> <N frames> <port> <layoutW> <layoutH> <fps> <out cam.json>
"""
import asyncio, functools, http.server, json, re, sys, threading
from playwright.async_api import async_playwright

ROOT, N, PORT, LW, LH, FPS, OUT = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), float(sys.argv[6]), sys.argv[7]


class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


threading.Thread(target=lambda: http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Q, directory=ROOT)).serve_forever(), daemon=True).start()


def num(s, d=0.0):
    try:
        return float(s)
    except Exception:
        return d


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome')
        pg = await b.new_page(viewport={'width': LW, 'height': LH})
        await pg.goto(f'http://127.0.0.1:{PORT}/page.html')
        await pg.wait_for_function('window.ready===true', timeout=120000)
        dt, out = 1000 / FPS, []
        for k in range(N):
            r = await pg.evaluate("""([t,dt,first])=>{
              if(!first) pv.frame.getAnimations({subtree:true}).forEach(a=>{ try{ a.currentTime=(a.currentTime||0)+dt; }catch(e){} });
              pv.render(t); pv.frame.getBoundingClientRect();
              pv.frame.getAnimations({subtree:true}).forEach(a=>{ if(!a._i){ a._i=1; try{ a.pause(); a.currentTime=0; }catch(e){} } });
              const v=pv.video, cs=getComputedStyle(v), sc=pv.frame.querySelector('.scrim');
              const fr=pv.frame.getBoundingClientRect(), st={};
              Object.keys(pv.byK).forEach(k=>{ const d=pv.byK[k], vb=d.querySelector('video.brollV'); if(!vb) return;
                const ds=getComputedStyle(d); if(ds.display==='none'||ds.visibility==='hidden') return; const r=vb.getBoundingClientRect(); if(r.width<1) return;
                const bx=d.getBoundingClientRect(); st[k]=[r.left-fr.left, r.top-fr.top, r.width, r.height, +ds.opacity, ds.mixBlendMode, bx.left-fr.left, bx.top-fr.top, bx.width, bx.height, parseFloat(ds.borderTopLeftRadius)||0]; });
              return [cs.transform, cs.transformOrigin, cs.filter, sc ? +getComputedStyle(sc).opacity : 0, v.offsetWidth, v.offsetHeight, fr.width, st];
            }""", [k / FPS + 1e-4, dt, k == 0])
            m = re.findall(r'-?[\d.e+-]+', r[0]) if r[0] and r[0] != 'none' else ['1', '0', '0', '1', '0', '0']
            o = re.findall(r'-?[\d.]+', r[1])
            bl = re.search(r'blur\(([\d.]+)px\)', r[2] or '')
            out.append({'s': num(m[0], 1), 'x': num(m[4]), 'y': num(m[5]), 'ox': num(o[0]), 'oy': num(o[1]),
                        'blur': num(bl.group(1)) if bl else 0, 'scrim': num(r[3]), 'gray': 'grayscale' in (r[2] or ''), 'vw': r[4], 'vh': r[5], 'fw': r[6], 'st': r[7]})
        json.dump(out, open(OUT, 'w'))
        await b.close()
    print('cam done', N, flush=True)


asyncio.run(main())
