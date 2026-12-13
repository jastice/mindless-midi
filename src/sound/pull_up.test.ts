import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Role, StyleBundle } from "../corpus/schema.js";
import { validateCorpus } from "../corpus/validate.js";
import { MAX_TEMPO_STEP, SetConductor } from "../engine/set.js";
import { MODES, type ModeName, chordPitchClasses, keysCompatible, mod, parseRoman, pitchClass } from "../theory/theory.js";
import { stereo } from "./dsp.js";
import { bandShare, lowCorrelation } from "./measure.js";
import { renderSynthNote, styleSound } from "./synth.js";

const pack = (JSON.parse(readFileSync("styles/claudia.json", "utf8")) as { styles: StyleBundle[] }).styles;
const style = pack.find((s) => s.id === "pull_up")!;
const c = style.corpus;

test("Pull Up has two drum feels, safe mix edges and a key neighbour in every style", () => {
  const result = validateCorpus(JSON.parse(readFileSync("styles/pull_up/corpus.json", "utf8")));
  assert.ok(result.ok, result.ok ? "" : result.errors.join("\n"));
  assert.deepEqual(result.warnings, []);
  const key = (k: { tonic: string; mode: string }) => ({ tonic: pitchClass(k.tonic), mode: k.mode as ModeName });
  for (const other of pack.filter((s) => s !== style)) {
    for (const k of c.keys) assert.ok(other.corpus.keys.some((x) => keysCompatible(key(k), key(x))), other.id);
    assert.notDeepEqual(c.synthKit, other.corpus.synthKit);
    for (const p of c.patches!) for (const q of other.corpus.patches ?? []) assert.notDeepEqual({ ...p, id: "" }, { ...q, id: "" });
  }
  const scale = new Set<number>(MODES.aeolian);
  for (const p of c.progressions) for (const slot of p.chords) {
    for (const pc of chordPitchClasses(0, parseRoman(slot.symbol), true)) assert.ok(scale.has(mod(pc, 12)), slot.symbol);
  }
  for (const f of c.forms) {
    assert.ok(f.sections.every((s) => [16, 32].includes(s.bars)));
    assert.ok(f.sections.reduce((n, s) => n + s.bars, 0) >= 128);
    for (const edge of [f.sections[0]!, f.sections.at(-1)!]) {
      assert.equal(edge.bars, 16);
      assert.equal(edge.progression, "locked");
      assert.deepEqual(edge.roles, ["drums", "bass", "arp"]);
    }
  }
  for (const m of c.motifs.filter((m) => m.role === "arp")) {
    assert.equal(m.anchor, "key");
    assert.ok(m.notes.every((n) => [0, 3, 4, 7].includes(n.deg)));
  }
  const four = new Set<boolean>();
  for (const { lanes } of c.drums.filter((d) => d.kind === "groove")) {
    assert.ok([4, 12].every((i) => lanes.clap[i] === "x"));
    four.add([0, 4, 8, 12].every((i) => lanes.kick[i] === "X"));
  }
  assert.equal(four.size, 2);
});

test("the vocal returns on the drop and the seeded stop stays on the final build beat", () => {
  let stops = 0;
  const forms = new Set<string>();
  for (const seed of ["REWIND", "DUB", "RINSE", "PULL-UP", "HOLD"]) {
    const set = new SetConductor([style], seed);
    const piece = set.trackPiece(0);
    forms.add(piece.formId);
    const replay = new SetConductor([style], seed).trackPiece(0);
    for (let b = 0; b < piece.totalBars; b++) {
      const bar = piece.renderBar(b, b);
      assert.deepEqual(bar.moves, replay.renderBar(b, b).moves);
      if (bar.info.turn === "drop" && bar.info.intensity >= 0.7 && bar.moves?.some((m) => m.target === "impact")) {
        assert.ok(bar.notes.some((n) => n.part === "vox"));
        assert.ok(bar.notes.some((n) => n.key === 36 && n.role === "drums"));
      }
      const stop = bar.moves?.find((m) => m.target === "brake");
      if (!stop) continue;
      assert.equal(stop.at, 3);
      assert.equal(bar.info.build!.bar + 1, bar.info.build!.bars);
      assert.equal(piece.grid!.turn[b + 1], "drop");
      stops++;
    }
  }
  assert.equal(forms.size, c.forms.length);
  assert.ok(stops > 0);
});

test("both decks travel into and out of Pull Up on the same beat", () => {
  const visited = new Set<string>();
  let incoming = 0;
  let outgoing = 0;
  for (const seed of ["RELOAD", "PULL UP", "RINSE"]) {
    const set = new SetConductor(pack, seed);
    for (let i = 0; i < 3000; i++) {
      const slice = set.nextSlice();
      for (const { bar } of slice.decks) {
        visited.add(bar.info.styleId);
        assert.equal(bar.bpm, slice.bpm);
      }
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
  assert.equal(visited.size, pack.length);
  assert.ok(incoming && outgoing);
});

const sr = 24000;
const sound = styleSound(c)!;
function hit(role: Role, key: number, vel: number) {
  const inst = c.instruments.find((i) => i.role === role)!;
  const s = stereo(sr);
  renderSynthNote(s, { t: 0, dur: 0.51, key, vel, role, program: inst.program, ch: role === "drums" ? 9 : 0,
    beat: 60 / 132, pos: 0, ...(inst.patch && { patch: inst.patch }) }, sr, style.id, undefined, true, sound);
  return s;
}

test("the vowel opens, the low end stays centred and the kit speaks at ghost velocities", () => {
  const v = hit("lead", 60, 120);
  const band = (from: number) => bandShare({ l: v.l.slice(from, from + 960), r: v.r.slice(from, from + 960) }, sr, 700, 870);
  assert.ok(band(3000) > band(0) * 1.3);
  for (const role of ["arp", "lead", "pad", "comp"] as const) assert.ok(bandShare(hit(role, 60, 120), sr, 0, 180) < 0.04, role);
  for (const s of [hit("bass", 36, 120), hit("drums", 36, 120)]) {
    assert.ok(lowCorrelation(s, sr) > 0.99);
    assert.ok(bandShare(s, sr, 0, 180) > 0.7);
  }
  for (const key of [36, 37, 38, 39, 42, 45, 46, 49, 50, 70]) for (const vel of [45, 99]) {
    const s = hit("drums", key, vel);
    const peak = s.l.reduce((p, x, i) => Math.max(p, Math.abs(x), Math.abs(s.r[i]!)), 0);
    assert.ok(peak > 0.001 && peak < 1, `drum ${key} at ${vel}: ${peak}`);
  }
});
