/**
 * Struck bodies: a bell, a bowl or a bar as the sum of the modes it rings in
 * (see `Body` in corpus/patch.ts). Each mode is a decaying sine, or a pair of
 * them a fraction of a hertz apart, one a little to each side, because nothing
 * cast is perfectly round: the slow beating is what makes a bell sound alive.
 */
import type { Body } from "../corpus/patch.js";
import { Noise, type Stereo, Svf, mtof } from "./dsp.js";
import type { ScoreNote } from "./types.js";

/** Sixty decibels, as the exponent of a decay. */
const SILENT = 6.9;
/** How far apart the two halves of a mode stand. */
const APART = 0.22;

/** One note on a struck body, for at most `longest` seconds. */
export function strike(out: Stereo, n: ScoreNote, sr: number, body: Body, longest: number): void {
  const f = mtof(n.key);
  const v = n.vel / 127;
  const register = Math.pow(2, -(n.key - 60) / 24);
  const start = Math.round(n.t * sr) - (out.base ?? 0);
  const place = (pan: number): [number, number] => {
    const a = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
    return [Math.cos(a) * Math.SQRT2, Math.sin(a) * Math.SQRT2];
  };
  const at = n.pan ?? 0;
  const lowest = Math.min(...body.partials.map((p) => p.ratio));
  const off = Math.round(n.dur * sr);
  const damp = Math.exp(-SILENT / (body.damp * sr));
  const gain = body.level * Math.pow(v, 1.3) * 0.5;
  const reach = Math.max(...body.partials.map((p) => p.decay)) * register;
  const len = Math.min(Math.ceil(Math.min(n.dur + body.damp, reach, longest) * sr), out.l.length - start);
  const fade = Math.round(0.02 * sr);

  // One rotating phasor per half of a mode: [cos, sin, step cos, step sin, amplitude, decay, left, right].
  const modes: Float64Array[] = [];
  for (const p of body.partials) {
    const hz = f * p.ratio;
    if (hz > sr * 0.45) continue;
    const level = p.level * Math.pow(v, body.hardness * Math.max(0, Math.log2(p.ratio / lowest)) * 0.5) * gain;
    const decay = Math.exp(-SILENT / (p.decay * register * sr));
    const halves = p.split ? [-1, 1] : [0];
    for (const side of halves) {
      const w = (2 * Math.PI * (hz + (side * (p.split ?? 0)) / 2)) / sr;
      const [l, r] = place(at + side * APART);
      modes.push(Float64Array.of(1, 0, Math.cos(w), Math.sin(w), level / halves.length, decay, l, r));
    }
  }
  for (let i = 0; i < len; i += 1024) {
    const end = Math.min(len, i + 1024);
    for (const m of modes) {
      let c = m[0]!;
      let s = m[1]!;
      let a = m[4]!;
      const cw = m[2]!;
      const sw = m[3]!;
      const d = m[5]!;
      const gl = m[6]!;
      const gr = m[7]!;
      if (a < 1e-7) continue;
      for (let k = i; k < end; k++) {
        const next = c * cw - s * sw;
        s = c * sw + s * cw;
        c = next;
        let y = s * a;
        a *= d;
        // The clapper comes to rest on the metal, and what is left of the ring goes to nothing.
        if (k >= off) a *= damp;
        if (k >= len - fade) y *= (len - k) / fade;
        out.l[start + k]! += y * gl;
        out.r[start + k]! += y * gr;
      }
      const size = 1 / Math.hypot(c, s);
      m[0] = c * size;
      m[1] = s * size;
      m[4] = a;
    }
  }
  if (!body.strike) return;
  const noise = new Noise(n.key * 6151 + Math.round(n.t * 1000));
  const band = new Svf(sr);
  band.set(body.strike.tone * (0.6 + 0.4 * v), 1.4);
  const [l, r] = place(at);
  const level = body.strike.level * body.level * Math.pow(v, 1.6);
  const knock = Math.min(Math.round(0.03 * sr), out.l.length - start);
  for (let k = 0; k < knock; k++) {
    band.tick(noise.next());
    const y = band.bp * level * Math.exp(-k / (0.005 * sr));
    out.l[start + k]! += y * l;
    out.r[start + k]! += y * r;
  }
}
