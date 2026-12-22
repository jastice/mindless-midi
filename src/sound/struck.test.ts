/** Struck bodies: the partials they ring in, how long, how bright, where, and what a clapper does to them. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Body } from "../corpus/patch.js";
import { type Stereo, mtof, stereo } from "./dsp.js";
import { renderSynthNote } from "./synth.js";
import type { ScoreNote } from "./types.js";

const SR = 32000;
const BELL: Body = {
  partials: [{ ratio: 0.5, level: 0.3, decay: 6 }, { ratio: 1, level: 0.8, decay: 5 }, { ratio: 1.19, level: 0.3, decay: 4 }, { ratio: 2, level: 1, decay: 2 }, { ratio: 3, level: 0.4, decay: 1 }],
  hardness: 1,
  damp: 0.5,
  level: 0.5,
};

function ring(body: Body, seconds: number, more: Partial<ScoreNote> = {}, sr = SR): Stereo {
  const out = stereo(Math.round(seconds * sr));
  const n: ScoreNote = { t: 0, dur: seconds, key: 60, vel: 100, ch: 3, role: "arp", program: 14, patch: "b", ...more };
  renderSynthNote(out, n, sr, "none", undefined, false, { bodies: { b: body } } as never);
  return out;
}

/** Level of one frequency between two moments, in one channel. */
function at(x: Float32Array | Float64Array, hz: number, from: number, to: number): number {
  let c = 0;
  let s = 0;
  const [a, b] = [Math.round(from * SR), Math.round(to * SR)];
  for (let i = a; i < b; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - a)) / (b - a));
    c += w * x[i]! * Math.cos((2 * Math.PI * hz * i) / SR);
    s += w * x[i]! * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return (4 * Math.hypot(c, s)) / (b - a);
}
const F = mtof(60);

test("it rings in its own partials and nowhere between, the high ones dying first", () => {
  const { l } = ring(BELL, 3);
  for (const p of BELL.partials) assert.ok(at(l, F * p.ratio, 0, 0.5) > 8 * at(l, F * (p.ratio + 0.31), 0, 0.5), `partial ${p.ratio}`);
  const fall = (ratio: number) => at(l, F * ratio, 2, 2.5) / at(l, F * ratio, 0, 0.5);
  assert.ok(fall(0.5) > fall(1) && fall(1) > fall(2) && fall(2) > fall(3));
  // 60 dB in `decay` seconds.
  assert.ok(Math.abs(20 * Math.log10(fall(2)) + 60) < 6, `${20 * Math.log10(fall(2))} dB in the prime's two seconds`);
});

test("a harder blow is brighter as well as louder", () => {
  const share = (vel: number) => {
    const { l } = ring(BELL, 1, { vel });
    return at(l, 3 * F, 0, 0.3) / at(l, F, 0, 0.3);
  };
  assert.ok(share(120) > 1.3 * share(50));
});

test("the clapper stops it at its next blow", () => {
  const { l } = ring(BELL, 3, { dur: 1 });
  const free = ring(BELL, 3).l;
  assert.ok(at(free, F, 1.4, 1.6) > 10 * at(l, F, 1.4, 1.6));
  assert.ok(Math.abs(l.at(-1)!) < 1e-6);
});

test("a split partial beats, and a bell stands where its ringer does", () => {
  const split: Body = { ...BELL, partials: [{ ratio: 1, level: 1, decay: 9, split: 2 }] };
  const { l, r } = ring(split, 2);
  const mid = l.map((x, i) => x + r[i]!);
  // Two halves 2 Hz apart cancel a quarter of a second in and are together again at a half.
  assert.ok(at(mid, F, 0.45, 0.55) > 5 * at(mid, F, 0.2, 0.3), "it beats");
  const left = ring(BELL, 1, { pan: -0.8 });
  assert.ok(at(left.l, F, 0, 0.5) > 3 * at(left.r, F, 0, 0.5));
});

test("no partial folds over at a low sample rate", () => {
  const high: Body = { ...BELL, partials: [{ ratio: 1, level: 1, decay: 1 }, { ratio: 30, level: 1, decay: 1 }] };
  const { l } = ring(high, 0.5, { key: 84 }, SR);
  assert.ok(l.every((x) => Number.isFinite(x)));
  assert.ok(at(l, SR - 30 * mtof(84), 0, 0.3) < 1e-3);
});
