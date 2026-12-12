"""Smooth glows / gradients of the export's graphics layers (same math as Video Production/_tools/smooth_glow.py "gfx"),
made for speed: only the part of a frame that has something drawn is processed, a held frame is processed once, it runs on
the GPU (NVIDIA CUDA or Apple Metal, needs PyTorch) and falls back to the CPU, and it writes QuickTime Animation with alpha.

usage: python smooth_glow.py "<frames g_%04d.png, from 0>" "<out .mov>" <fps>
"""
import os, subprocess, sys
from collections import deque
from multiprocessing import Pool
import numpy as np

S = 4    # the blurred parts work at 1/4 size
M = 64   # margin around the drawn area, wider than any blur below reaches


def area(frame, W, H):
    """(y0, y1, x0, x1) around everything that is not transparent, on the 1/4-size grid; None for an empty frame"""
    a = frame[..., 3]
    ys, xs = np.flatnonzero(a.any(axis=1)), np.flatnonzero(a.any(axis=0))
    if not len(ys):
        return None
    return (max(0, ys[0] - M) // S * S, min(H, (ys[-1] + M) // S * S + S), max(0, xs[0] - M) // S * S, min(W, (xs[-1] + M) // S * S + S))


# ------------------------------------------------------------------ CPU
def box(x, r):
    for ax in (0, 1):
        pad = [(0, 0)] * x.ndim
        pad[ax] = (r + 1, r)
        c = np.cumsum(np.pad(x, pad, mode='edge'), axis=ax, dtype=np.float32)
        n = x.shape[ax]
        x = (np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=ax) - np.take(c, np.arange(n), axis=ax)) / (2 * r + 1)
    return x


def up(x, h, w):
    for ax, n in ((0, h), (1, w)):
        m = x.shape[ax]
        pos = np.clip((np.arange(n) + 0.5) / S - 0.5, 0, m - 1)
        i0 = np.floor(pos).astype(int)
        i1 = np.minimum(i0 + 1, m - 1)
        shp = [1] * x.ndim
        shp[ax] = n
        f = (pos - i0).astype(np.float32).reshape(shp)
        x = np.take(x, i0, axis=ax) * (1 - f) + np.take(x, i1, axis=ax) * f
    return x


def sblur(x, r):
    h, w = x.shape[0] // S * S, x.shape[1] // S * S
    s = x[:h, :w].reshape(h // S, S, w // S, S, -1).mean(axis=(1, 3))
    rr = max(1, r // S)
    return up(box(box(box(s, rr), rr), rr), x.shape[0], x.shape[1])


def work(job):
    buf, k, W, H = job
    full = np.frombuffer(buf, np.uint8).reshape(H, W, 4)
    at = area(full, W, H)
    if at is None:
        return buf
    y0, y1, x0, x1 = at
    f = full[y0:y1, x0:x1].astype(np.float32) / 255
    a = f[..., 3:4]
    pm = np.concatenate([f[..., :3] * a, a], axis=2)
    b = sblur(pm, 12)
    thr = 4.0 / 255
    wt = np.clip((thr - np.abs(pm - b).max(axis=2, keepdims=True)) / (thr * 0.5), 0, 1)
    pm = pm * (1 - wt) + b * wt
    rng = np.random.default_rng(k)
    soft = (pm[..., 3:4] > 0) & (pm[..., 3:4] < 0.999)
    pm = pm + (rng.random(pm.shape, dtype=np.float32) - rng.random(pm.shape, dtype=np.float32)) / 255 * soft
    pm[..., 3:4] = np.clip(pm[..., 3:4], 0, 1)
    pm[..., :3] = np.clip(pm[..., :3], 0, pm[..., 3:4])
    a2 = pm[..., 3:4]
    wide = sblur(pm, 10)
    c_wide = wide[..., :3] / np.maximum(wide[..., 3:4], 1e-4)
    c_exact = pm[..., :3] / np.maximum(a2, 1e-6)
    kk = np.clip((a2 - 0.02) / 0.10, 0, 1)
    c = np.clip(c_exact * kk + c_wide * (1 - kk), 0, 1)
    out = np.round(np.concatenate([c, a2], axis=2) * 255).astype(np.uint8)
    out[..., :3][out[..., 3] == 0] = 0
    res = np.zeros_like(full)
    res[y0:y1, x0:x1] = out
    return res.tobytes()


# ------------------------------------------------------------------ GPU
def gpu_worker():
    """a function frame-bytes -> smoothed bytes on the GPU, or None when this computer has no usable one"""
    try:
        import torch
        import torch.nn.functional as F
        if torch.cuda.is_available():
            dev = torch.device('cuda')
        elif getattr(torch.backends, 'mps', None) and torch.backends.mps.is_available():
            dev = torch.device('mps')
        else:
            return None
    except Exception:
        return None
    kind = torch.half   # half precision: same look, less video memory (Premiere is using the card too)

    def box_t(x, r):
        x = F.avg_pool2d(F.pad(x, (0, 0, r, r), mode='replicate'), (2 * r + 1, 1), stride=1)
        return F.avg_pool2d(F.pad(x, (r, r, 0, 0), mode='replicate'), (1, 2 * r + 1), stride=1)

    def sblur_t(x, r):
        s = F.avg_pool2d(x, S)
        rr = max(1, r // S)
        return F.interpolate(box_t(box_t(box_t(s, rr), rr), rr), size=x.shape[2:], mode='bilinear', align_corners=False)

    def run(job):
        buf, k, W, H = job
        full = np.frombuffer(buf, np.uint8).reshape(H, W, 4)
        at = area(full, W, H)
        if at is None:
            return buf
        y0, y1, x0, x1 = at
        with torch.inference_mode():
            f = torch.from_numpy(full[y0:y1, x0:x1].copy()).to(dev).permute(2, 0, 1).unsqueeze(0).to(kind) / 255
            a = f[:, 3:4]
            pm = torch.cat([f[:, :3] * a, a], dim=1)
            b = sblur_t(pm, 12)
            thr = 4.0 / 255
            wt = ((thr - (pm - b).abs().amax(dim=1, keepdim=True)) / (thr * 0.5)).clamp(0, 1)
            pm = pm * (1 - wt) + b * wt
            g = torch.Generator(device=dev).manual_seed(int(k))
            soft = (pm[:, 3:4] > 0) & (pm[:, 3:4] < 0.999)
            pm = pm + (torch.rand(pm.shape, generator=g, device=dev, dtype=pm.dtype) - torch.rand(pm.shape, generator=g, device=dev, dtype=pm.dtype)) / 255 * soft
            a2 = pm[:, 3:4].clamp(0, 1)
            rgb = torch.minimum(pm[:, :3].clamp(min=0), a2)
            wide = sblur_t(torch.cat([rgb, a2], dim=1), 10)
            c_wide = wide[:, :3] / wide[:, 3:4].clamp(min=1e-4)
            c_exact = rgb / a2.clamp(min=1e-4)
            kk = ((a2 - 0.02) / 0.10).clamp(0, 1)
            c = (c_exact * kk + c_wide * (1 - kk)).clamp(0, 1)
            out = (torch.cat([c, a2], dim=1) * 255).round().to(torch.uint8)
            out[:, :3] *= (out[:, 3:4] > 0)
            res = np.zeros_like(full)
            res[y0:y1, x0:x1] = out[0].permute(1, 2, 0).cpu().numpy()
        return res.tobytes()
    return run


# ------------------------------------------------------------------ main
def run(src, dst, fps, use_gpu=True):
    o = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', src % 0],
                       capture_output=True, text=True).stdout.strip().split(',')
    W, H = int(o[0]), int(o[1])
    gpu = gpu_worker() if use_gpu else None
    dec = subprocess.Popen(['ffmpeg', '-v', 'error', '-framerate', fps, '-i', src, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], stdout=subprocess.PIPE)
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', f'{W}x{H}', '-framerate', fps, '-i', '-',
                            '-c:v', 'qtrle', '-pix_fmt', 'argb', '-video_track_timescale', fps.split('/')[0], '-an', dst], stdin=subprocess.PIPE)
    workers = 0 if gpu else max(1, (os.cpu_count() or 2) // 2)
    pool = Pool(workers) if workers else None
    print('glow on', 'GPU' if gpu else f'CPU ({workers} workers)', flush=True)
    n, last, res, q = 0, None, None, deque()
    try:
        while True:
            buf = dec.stdout.read(W * H * 4)
            if len(buf) < W * H * 4:
                break
            if buf != last:   # a held frame is smoothed once
                last = buf
                job = (buf, len(q) + n, W, H)
                res = gpu(job) if gpu else pool.apply_async(work, (job,))
            q.append(res)
            while len(q) > (0 if gpu else workers * 2):   # bounded: frames do not pile up in RAM
                r = q.popleft()
                enc.stdin.write(r if gpu else r.get())
                n += 1
        while q:
            r = q.popleft()
            enc.stdin.write(r if gpu else r.get())
            n += 1
    except RuntimeError:
        if not gpu:
            raise
        print('GPU failed (memory?), doing it again on the CPU', flush=True)
        dec.kill()
        enc.kill()
        enc.wait()
        return run(src, dst, fps, use_gpu=False)
    finally:
        if pool:
            pool.close()
    enc.stdin.close()
    enc.wait()
    dec.wait()
    if enc.returncode or not n:
        sys.exit('smooth_glow failed')
    print('done', n, 'frames ->', dst)


if __name__ == '__main__':
    run(sys.argv[1], sys.argv[2], sys.argv[3])
