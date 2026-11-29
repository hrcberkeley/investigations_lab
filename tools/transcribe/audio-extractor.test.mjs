// Run: node audio-extractor.test.mjs
import assert from 'node:assert/strict';
import { gateSilence, ungate } from './audio-extractor.js';

const R = 16000, tone = (s) => Float32Array.from({ length: s * R }, (_, i) => 0.2 * Math.sin(i / 3));
const join = (...a) => { const o = new Float32Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

// 5 s silence, 2 s speech, 10 s silence, 3 s speech
const g = gateSilence(join(new Float32Array(5 * R), tone(2), new Float32Array(10 * R), tone(3)));
assert.equal(g.segs.length, 2);
assert.ok(g.keptSec > 5 && g.keptSec < 6.5, `kept ${g.keptSec}`);
assert.ok(Math.abs(ungate(0.3, g.segs) - 5) < 0.05);                 // first speech starts at 5 s
assert.ok(Math.abs(ungate(g.segs[1].at + 0.3, g.segs) - 17) < 0.05);   // second at 17 s

assert.equal(gateSilence(new Float32Array(10 * R)).audio.length, 0);   // pure silence: nothing to transcribe
assert.equal(gateSilence(tone(10)).droppedSec, 0);                     // continuous speech: untouched
// a time inside the joining gap snaps to the edges of the speech around it
const gap = g.segs[1].at - 0.2;
assert.ok(Math.abs(ungate(gap, g.segs, true) - (g.segs[0].from + g.segs[0].len)) < 1e-9);
assert.ok(Math.abs(ungate(gap, g.segs) - g.segs[1].from) < 1e-9);
assert.ok(Math.abs(ungate(1.2, gateSilence(tone(3)).segs) - 1.2) < 1e-9);   // ungated audio: identity
console.log('ok');
