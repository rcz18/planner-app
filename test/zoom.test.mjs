/* node test/zoom.test.mjs : zoom layers must read and write camera keys without changing the picture */
import assert from 'node:assert/strict';
import { parseZooms, writeZooms, fromCam, trimZoom, shiftZoom, newZoom, zoomName, valAt, neutral, F } from '../zoom.js';
import { camAt } from '../engine.js';
const cam = k => [k.t, k.s, k.x, 0, 0, k.ease === 'cut', !k.ease || k.ease === 'smooth' ? 'e' : k.ease === 'lin' || k.ease === 'cut' ? '' : k.ease, k.y];
const back = (ks, s0, s1) => parseZooms(ks.map(cam).map((c, i) => fromCam(ks[i].z ? [...c, 1] : c)), s0, s1);
const look = (cams, t) => { const c = camAt(cams, t); return [c[1], c[2], c[7] || 0]; };
/* real cameras of Brian Body 2 and the Curiosity hooks: [clip start, clip end, keys, number of layers] */
const REAL = [
  [0, 2.5025, [[0, 1.08, 0, 0, 0, true, '', 0], [1, 1, 0, 0, 0, false, 'e', 0], [1.2075, 1.13, 0, 0, 0, true, '', 0], [2.5025, 1.16, 0, 0, 0, false, 'e', 0]], 2],
  [9.3844, 13.8472, [[9.3844, 1.541, -15.17, 0, 0, true, '', 2.23], [9.5, 1.541, -15.17, 0, 0, false, 'e', 2.23], [12.667, 1.541, -16.24, 0, 0, false, 'e', -4.44]], 1],
  [0, 6.0477, [[0, 1, 0, 0, 0, true, '', 0], [1.067, 1.075, -0.12, 0, 0, false, 'e', -2.06], [1.4, 1.17, 19.16, 0, 0, false, 'e', -3.65]], 1],
  [0, 23.9268, [[0, 1, 0, 0, 0, true, '', 0], [5.22, 1, 0, 0, 0, true, '', 0], [5.67, 1, 13, 0, 0, false, 'e', 0]], 1],
  [0, 0.9176, [[0, 1, 0, 0, 0, true, '', 0], [0.2502, 1.07, 0, 0, 0, true, '', 0], [0.8759, 1.12, 0, 0, 0, false, 'e', 0]], 1],
  [0, 5, [[0, 1, 0, 0, 0, true, '', 0]], 0] ];
for (const [s0, s1, cams, n] of REAL) {
  const L = parseZooms(cams.map(fromCam), s0, s1); assert.equal(L.length, n);
  const w = writeZooms(L, s0, s1); assert.deepEqual(back(w, s0, s1).map(x => [x.t0, x.t1, x.keys.length]), L.map(x => [x.t0, x.t1, x.keys.length]), 'read → write → read gives the same layers');
  for (let t = s0; t < s1 - 2 * F; t += F / 2) look(cams, t).forEach((v, i) => assert.ok(Math.abs(v - look(w.map(cam), t)[i]) < (i ? 0.35 : 0.004), `same picture at ${t} s of ${s0}–${s1}: ${look(cams, t)} / ${look(w.map(cam), t)}`));
}
/* outside a layer = 100%, inside = the layer, after moves and trims, on a grid of cases */
const inOut = (ls, s0, s1) => { const c = writeZooms(ls, s0, s1).map(cam); for (let t = s0 + F / 2; t < s1 - 2 * F; t += F) { const L = ls.find(x => t > x.t0 && t < x.t1), v = look(c, t), e = L ? valAt(L, t) : { s: 1 }; if (ls.some(x => Math.abs(t - x.t0) < 1.6 * F || Math.abs(t - x.t1) < 1.6 * F)) continue; assert.ok(Math.abs(v[0] - e.s) < 0.012 || (L && (v[0] - e.s) * (v[0] - valAt(L, t + F).s) <= 0), /* touching layers give way one frame */ `t ${t.toFixed(3)} is ${v[0]}, should be ${e.s}`); } };
const A = newZoom(1, 3, 10), flat = { t0: 4, t1: 5, keys: [{ t: 4, s: 1.3, x: 5, y: 0, ease: 'cut' }] };
inOut([A], 0, 10); inOut([A, flat], 0, 10); inOut([shiftZoom(A, 2.0), { ...flat, t0: 5, t1: 6, keys: [{ ...flat.keys[0], t: 5 }] }], 0, 10);
for (const side of ['l', 'r']) for (let t = 0; t <= 10; t += 0.37) for (const L of [A, newZoom(6, 10, 10), flat]) { const T = trimZoom(L, side, t, 0, 10); assert.ok(T.t1 - T.t0 > F && T.t0 >= 0 && T.t1 <= 10); T.keys.forEach((k, i) => assert.ok(k.t >= T.t0 - 1e-3 && k.t <= T.t1 + 1e-3 && (!i || k.t > T.keys[i - 1].t), 'keys stay in order inside the layer')); inOut([T], 0, 10); }
const long = trimZoom(A, 'r', 5, 0, 10); assert.ok(Math.abs((long.keys[3].t - long.keys[2].t) - 0.4) < 0.002 && long.t1 === 5, 'a longer layer keeps the speed of its zoom out');
/* two layers that touch stay two */
const t1 = { t0: 2, t1: 4, keys: [{ t: 2, s: 1.2, x: 0, y: 0, ease: 'cut' }] }; assert.equal(back(writeZooms([t1, flat], 0, 10), 0, 10).length, 2);
assert.deepEqual(back(writeZooms([t1, { t0: 4, t1: 5, keys: [{ ...flat.keys[0], s: 1.2, x: 0 }] }], 0, 10), 0, 10).length, 2);
assert.equal(writeZooms([], 3, 6)[0].s, 1, 'no layer left = a 100% key, so Claude’s zoom does not come back'); assert.ok(neutral(writeZooms([A], 0, 10).at(-1)));
assert.equal(zoomName(flat)[0], 'Zoom'); assert.equal(zoomName(parseZooms(REAL[3][2].map(fromCam), 0, 23.9)[0])[0], 'Pan');
console.log('zoom layers ok');
