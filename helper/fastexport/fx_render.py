"""Preview Studio fast export: one Chrome worker that renders some frames of one layer.

usage: python fx_render.py <rend dir> <mode gfx|plate|bgown> <out dir> <frames.json> <port> <layoutW> <layoutH> <scale> <fps>
frames.json = sorted list of frame numbers to screenshot. The worker steps the plan through every frame from 0 up to the
last one it needs (so CSS animations are exactly where the preview has them) and saves g_####.png only for its frames.
"""
import asyncio, base64, functools, http.server, json, os, sys, threading
from playwright.async_api import async_playwright

ROOT, MODE, OUT, FR, PORT, LW, LH, DSF, FPS = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), int(sys.argv[6]), int(sys.argv[7]), float(sys.argv[8]), float(sys.argv[9])
SCENE = 'scene' in sys.argv[10:]   # Local export: the plate layer also gets the scene's replacement background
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
        if SCENE:
            await pg.evaluate("""()=>{ const st=document.createElement('style'), root=pv.frame.getRootNode();
              st.textContent='.scenebg.on{display:block!important}'; (root.head||root).appendChild(st); }""")
        if MODE == 'extras':   # what is drawn ON a stock clip (ring, glow, grids), without the video and its tint (those are placed in Premiere)
            await pg.evaluate("""()=>{ const st=document.createElement('style'), root=pv.frame.getRootNode();
              st.textContent='video.brollV{visibility:hidden!important} .ov .tint{display:none!important} .ov[data-panel] .tint{display:block!important}';
              (root.head||root).appendChild(st);
              /* a framed panel's tint is drawn here, inside its rounded box; Premiere mixes in linear light, so more alpha */
              /* the box's own fill (a style may give it one) would cover the video Premiere places underneath */
              pv.frame.querySelectorAll('.ov[data-k]').forEach(d=>{ if(d.querySelector('video.brollV')) d.style.setProperty('background','transparent','important'); });
              pv.frame.querySelectorAll('.ov[data-k]').forEach(d=>{ const p=(d.style.cssText||'').replace(/ /g,'');
                if(!/(^|;)(left|top|width|height|right|bottom):/.test(p) || p.includes('inset:0')) return; d.setAttribute('data-panel','1');
                d.querySelectorAll('.tint').forEach(t=>{ const m=/rgba?\\(([^)]+)\\)/.exec(getComputedStyle(t).backgroundColor); if(!m) return; const c=m[1].split(',').map(Number), a=c.length>3?c[3]:1;
                  t.style.background='rgba('+c[0]+','+c[1]+','+c[2]+','+(1-Math.pow(1-a,1.96)).toFixed(4)+')'; }); }); }""")
        await pg.evaluate("""async(mode)=>{ const s=await (await fetch('seq.json')).json(); const grp={};
           s.beats.forEach(b=>b.els.forEach((e,i)=>{ grp[b.id+':'+i]= e.broll?'broll': e.ownLayer?'bgown': e.bg?'plate':'gfx'; }));
           pv.frame.querySelectorAll('.ov[data-k]').forEach(d=>{ if(grp[d.dataset.k]!==(mode==='extras'?'broll':mode)) d.style.display='none'; }); }""", MODE)
        dt = 1000 / FPS
        cdp = await pg.context.new_cdp_session(pg)   # Chrome's own capture, quick PNG: about a third faster than page.screenshot
        await cdp.send('Emulation.setDefaultBackgroundColorOverride', {'color': {'r': 0, 'g': 0, 'b': 0, 'a': 0}})
        for k in range(LAST + 1):
            t = k / FPS + 1e-4
            await pg.evaluate("""([t,dt,first])=>{
              if(!first) pv.frame.getAnimations({subtree:true}).forEach(a=>{ try{ a.currentTime=(a.currentTime||0)+dt; }catch(e){} });
              pv.render(t); pv.frame.getBoundingClientRect();
              pv.frame.getAnimations({subtree:true}).forEach(a=>{ if(!a._i){ a._i=1; try{ a.pause(); a.currentTime=0; }catch(e){} } });
            }""", [t, dt, k == 0])
            if k in WANT:
                shot = await cdp.send('Page.captureScreenshot', {'format': 'png', 'optimizeForSpeed': True, 'clip': {'x': 0, 'y': 0, 'width': LW, 'height': LH, 'scale': DSF}})
                with open(f'{OUT}/g_{k:04d}.png', 'wb') as fh:
                    fh.write(base64.b64decode(shot['data']))
        await b.close()
    print('done', MODE, len(WANT), flush=True)


asyncio.run(main())
