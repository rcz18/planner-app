/* node test/edges.test.mjs : no picture stays on screen past a cut, not even one frame */
import assert from 'node:assert/strict';
import { pictureEdges } from '../engine.js';
const F = 24000 / 1001, r4 = x => +x.toFixed(4), pic = (a, z) => ({ in: r4(a / F), out: r4(z / F), broll: { file: 'x' } });
const on = (E, e, f) => { const s = E.span(e), n = E.frameAt(f / F); return n >= s.a && n < s.z; };
/* every cut frame up to 3 minutes, times rounded to 4 decimals like the plans have them */
for (let c = 5; c < 4300; c++) { const E = pictureEdges({ fps: 23.976, duration: r4((c + 40) / F), beats: [{ t0: 0, cut: true }, { t0: r4(c / F), cut: true }] }), A = pic(c - 5, c), B = pic(c, c + 40);
  assert.ok(on(E, A, c - 1) && !on(E, A, c), `old picture gone on frame ${c}`); assert.ok(!on(E, B, c - 1) && on(E, B, c), `new picture there on frame ${c}`); }
const E = pictureEdges({ fps: 23.976, duration: r4(200 / F), beats: [{ t0: 0, cut: true }, { t0: r4(100 / F), cut: true }] });
const sp = (a, z, x) => { const s = E.span({ ...pic(a, z), ...x }); return [s.a, s.z, s.cutBy, s.warn]; };
assert.deepEqual(sp(50, 102), [50, 100, 2, 0]); assert.deepEqual(sp(98, 150), [100, 150, 2, 0]);
assert.deepEqual(sp(50, 108), [50, 108, 0, 8]); assert.deepEqual(sp(50, 140), [50, 140, 0, 0]);
assert.deepEqual(sp(50, 102, { broll: null, html: '<b>title</b>' }), [50, 102, 0, 0], 'text may lead or trail'); assert.deepEqual(sp(150, 206), [150, 200, 0, 0], 'never past the end of the part, and no question about it');
console.log('edges ok');
