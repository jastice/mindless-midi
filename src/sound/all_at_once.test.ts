import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Role, StyleBundle } from "../corpus/schema.js";
import { MAX_TEMPO_STEP, SetConductor } from "../engine/set.js";
import { type ModeName, keysCompatible, pitchClass } from "../theory/theory.js";
import { stereo } from "./dsp.js";
import { bandShare, lowCorrelation } from "./measure.js";
import { partLevels } from "./sound_set.js";
import { renderSynthNote, styleSound } from "./synth.js";

const pack = (JSON.parse(readFileSync("styles/claudia.json", "utf8")) as { styles: StyleBundle[] }).styles;
const style = pack.find((s) => s.id === "all_at_once")!;
const c = style.corpus;

test("All at Once mixes with every other style: keys, edges and sounds of its own", () => {
  const key = (k: { tonic: string; mode: string }) => ({ tonic: pitchClass(k.tonic), mode: k.mode as ModeName });
  for (const other of pack.filter((s) => s !== style)) {
    for (const k of c.keys) assert.ok(other.corpus.keys.some((x) => keysCompatible(key(k), key(x))), `${other.id} has no neighbour of ${k.tonic}`);
    assert.notDeepEqual(c.synthKit, other.corpus.synthKit);
    for (const p of c.patches!) for (const q of other.corpus.patches ?? []) assert.notDeepEqual({ ...p, id: "" }, { ...q, id: "" });
  }
  for (const f of c.forms) {
    assert.ok(f.sections.every((s) => [16, 32].includes(s.bars)));
    assert.ok(f.sections.reduce((n, s) => n + s.bars, 0) >= 128);
    assert.deepEqual([f.sections[0]!.label, f.sections.at(-1)!.label], ["in", "out"]);
    // Nothing of the tune comes in over another record, and one thinning voice of it goes out.
    assert.equal(f.sections[0]!.round, undefined);
    assert.equal(f.sections.at(-1)!.round!.voices, 1);
  }
  // The line that runs over other records stays on degrees both neighbouring keys have.
  for (const m of c.motifs.filter((m) => m.role === "arp")) {
    assert.equal(m.anchor, "key");
    assert.ok(m.notes.every((n) => [0, 1, 4, 7, 8].includes(n.deg)), m.id);
  }
});

test("sets travel into and out of All at Once on one beat", () => {
  let incoming = 0;
  let outgoing = 0;
  for (const seed of ["ROUND", "AFTER YOU"]) {
    const set = new SetConductor(pack, seed);
    for (let i = 0; i < 3000; i++) {
      const slice = set.nextSlice();
      for (const { bar } of slice.decks) assert.equal(bar.bpm, slice.bpm);
      const t = slice.transition;
      if (!t || t.bar !== 0) continue;
      const a = set.trackInfo(t.from)!;
      const b = set.trackInfo(t.to)!;
      assert.ok(keysCompatible(a.key, b.key));
      assert.ok(Math.abs(b.bpm / a.bpm - 1) <= MAX_TEMPO_STEP + 1e-9);
      if (t.bars && a.styleId === style.id) outgoing++;
      if (t.bars && b.styleId === style.id) incoming++;
    }
  }
  assert.ok(incoming && outgoing, `${incoming} in, ${outgoing} out`);
});

const sr = 24000;
const sound = styleSound(c)!;
function hit(role: Role, key: number, vel: number, patch = c.instruments.find((i) => i.role === role)!.patch, dur = 0.51) {
  const inst = c.instruments.find((i) => i.role === role)!;
  const s = stereo(sr);
  renderSynthNote(s, { t: 0, dur, key, vel, role, program: inst.program, ch: role === "drums" ? 9 : 0, beat: 60 / 124, pos: 0, ...(patch && { patch }) }, sr, style.id, undefined, true, sound);
  return s;
}
const energy = (x: Float32Array) => x.reduce((a, v) => a + v * v, 0);

test("the four voices stand in four places and leave the low end alone", () => {
  const levels = partLevels(c)!;
  const place = new Map<string, number>();
  for (const p of c.parts!.filter((p) => p.voice)) {
    const patch = p.patch ?? c.instruments.find((i) => i.role === "lead")!.patch!;
    const s = hit("lead", 12 * (p.octave! + 1) + 7, 100, patch);
    const [l, r] = [energy(s.l), energy(s.r)];
    assert.ok(l + r > 0, p.id);
    place.set(p.id, (r - l) / (r + l));
    assert.ok(bandShare(s, sr, 0, 180) < 0.06, `${p.id} has ${bandShare(s, sr, 0, 180)} of its energy in the bass`);
    assert.ok(levels[p.id]! > 0, p.id);
  }
  const at = [...place.values()].sort((a, b) => a - b);
  at.slice(1).forEach((x, i) => assert.ok(x - at[i]! > 0.05, [...place].map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")));
  assert.ok(at[0]! < -0.2 && at.at(-1)! > 0.2);
});

test("the floor is centred and every drum speaks", () => {
  for (const s of [hit("bass", 36, 110), hit("drums", 36, 120)]) {
    assert.ok(lowCorrelation(s, sr) > 0.99);
    assert.ok(bandShare(s, sr, 0, 180) > 0.7);
  }
  for (const key of [36, 37, 38, 39, 42, 45, 46, 49, 50, 51, 70]) for (const vel of [45, 99]) {
    const s = hit("drums", key, vel);
    const peak = s.l.reduce((p, x, i) => Math.max(p, Math.abs(x), Math.abs(s.r[i]!)), 0);
    assert.ok(peak > 0.001 && peak < 1, `drum ${key} at ${vel}: ${peak}`);
  }
});
