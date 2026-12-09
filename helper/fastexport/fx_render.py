"""Preview Studio fast export: one Chrome worker that renders some frames of one layer.

usage: python fx_render.py <rend dir> <mode gfx|plate|bgown> <out dir> <frames.json> <port> <layoutW> <layoutH> <scale> <fps>
frames.json = sorted list of frame numbers to screenshot. The worker steps the plan through every frame from 0 up to the
last one it needs (so CSS animations are exactly where the preview has them) and saves g_####.png only for its frames.
"""
import asyncio, functools, http.server, json, os, sys, threading
from playwright.async_api import async_playwright

ROOT, MODE, OUT, FR, PORT, LW, LH, DSF, FPS = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), int(sys.argv[6]), int(sys.argv[7]), float(sys.argv[8]), float(sys.argv[9])
WANT = set(json.load(open(FR)))
LAST = max(WANT) if WANT else -1


class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


threading.Thread(target=lambda: http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Q, directory=ROOT)).serve_forever(), daemon=True).start()
os.makedirs(OUT, exist_ok=True)


async def main():
    if LAST < 0:
        return
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome')
        pg = await b.new_page(viewport={'width': LW, 'height': LH}, device_scale_factor=DSF)
        pg.on('pageerror', lambda e: print('PAGEERR', e, flush=True))
        await pg.goto(f'http://127.0.0.1:{PORT}/page.html')
        await pg.wait_for_function('window.ready===true', timeout=120000)
        await pg.evaluate("async()=>{ await document.fonts.ready; }")
        await pg.wait_for_timeout(600)
        await pg.evaluate("""()=>{ const st=document.createElement('style'), root=pv.frame.getRootNode();   /* the frame lives in a shadow root */
          st.textContent='.frame{border-radius:0!important;background:transparent!important} .frame>video,.scrim,canvas.person{visibility:hidden!important} .ov.guide{display:none!important} .scenebg{display:none!important}';
          (root.head||root).appendChild(st); }""")
        await pg.evaluate("""async(mode)=>{ const s=await (await fetch('seq.json')).json(); const grp={};
           s.beats.forEach(b=>b.els.forEach((e,i)=>{ grp[b.id+':'+i]= e.broll?'broll': e.ownLayer?'bgown': e.bg?'plate':'gfx'; }));
           pv.frame.querySelectorAll('.ov[data-k]').forEach(d=>{ if(grp[d.dataset.k]!==mode) d.style.display='none'; }); }""", MODE)
        dt = 1000 / FPS
        for k in range(LAST + 1):
            t = k / FPS + 1e-4
            await pg.evaluate("""([t,dt,first])=>{
              if(!first) pv.frame.getAnimations({subtree:true}).forEach(a=>{ try{ a.currentTime=(a.currentTime||0)+dt; }catch(e){} });
              pv.render(t); pv.frame.getBoundingClientRect();
              pv.frame.getAnimations({subtree:true}).forEach(a=>{ if(!a._i){ a._i=1; try{ a.pause(); a.currentTime=0; }catch(e){} } });
            }""", [t, dt, k == 0])
            if k in WANT:
                await pg.screenshot(path=f'{OUT}/g_{k:04d}.png', omit_background=True, type='png')
        await b.close()
    print('done', MODE, len(WANT), flush=True)


asyncio.run(main())
