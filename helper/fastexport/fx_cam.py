"""Preview Studio fast export: read the camera (zoom / pan / blur / darkening / grayscale) of every frame from the engine.
No screenshots, so it takes seconds. Writes cam.json = [{s, x, y, ox, oy, blur, scrim, gray, st}] in layout pixels.
st = {stock key: [left, top, width, height, opacity, blend, box left, box top, box width, box height, box corner radius, tilt]} of every
stock video on screen that frame (the first four are the video itself, which a style may make bigger than its box).
tilt = null for a straight box; for a turned one (CSS perspective / rotateY / rotate / skew: the rect above is then only its bounding
box) {q: its 4 real corners on screen, UL UR LR LL, w, h: the box before the turn, v: the video inside that box [x, y, w, h]}.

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
              /* a point-sized child in each corner: the browser itself says where that corner lands after the perspective */
              const tilt=(d,vb,fr)=>{ if(!d._pr) d._pr=['left:0;top:0','right:0;top:0','right:0;bottom:0','left:0;bottom:0'].map(p=>{ const x=document.createElement('i');
                  x.style.cssText=p.split(';').concat(['position:absolute','display:block','width:0','height:0','margin:0','padding:0','border:0','transform:none','translate:none','scale:none','animation:none','inset:auto']).reverse().map(r=>r+'!important').join(';'); d.appendChild(x); return x; });
                const q=d._pr.flatMap(x=>{ const r=x.getBoundingClientRect(); return [r.left-fr.left, r.top-fr.top]; });
                if([q[1]-q[3],q[2]-q[4],q[5]-q[7],q[6]-q[0]].every(v=>Math.abs(v)<0.3)) return null;
                let x0=vb.offsetLeft, y0=vb.offsetTop, w=vb.offsetWidth, h=vb.offsetHeight; const c=getComputedStyle(vb);
                if(c.transform!=='none'){ const m=new DOMMatrix(c.transform), o=c.transformOrigin.split(' ').map(parseFloat), P=[[0,0],[w,0],[w,h],[0,h]].map(p=>{ const z=m.transformPoint(new DOMPoint(p[0]-o[0],p[1]-o[1])); return [z.x+o[0],z.y+o[1]]; }), X=P.map(p=>p[0]), Y=P.map(p=>p[1]);
                  x0+=Math.min(...X); y0+=Math.min(...Y); w=Math.max(...X)-Math.min(...X); h=Math.max(...Y)-Math.min(...Y); }
                return {q, w:d.clientWidth, h:d.clientHeight, v:[x0,y0,w,h]}; };
              Object.keys(pv.byK).forEach(k=>{ const d=pv.byK[k], vb=d.querySelector('video.brollV'); if(!vb) return;
                const ds=getComputedStyle(d); if(ds.display==='none'||ds.visibility==='hidden') return; const r=vb.getBoundingClientRect(); if(r.width<1) return;
                const bx=d.getBoundingClientRect(); st[k]=[r.left-fr.left, r.top-fr.top, r.width, r.height, +ds.opacity, ds.mixBlendMode, bx.left-fr.left, bx.top-fr.top, bx.width, bx.height, parseFloat(ds.borderTopLeftRadius)||0, tilt(d,vb,fr)]; });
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
