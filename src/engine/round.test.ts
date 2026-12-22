import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { StyleBundle } from "../corpus/schema.js";
import { validateCorpus } from "../corpus/validate.js";
import { Rng } from "../theory/rng.js";
import { Tune, castVoices, shareAt, voicesAt } from "./round.js";
import { SetConductor } from "./set.js";
import type { NoteEvent } from "./types.js";

const style = (JSON.parse(readFileSync("styles/claudia.json", "utf8")) as { styles: StyleBundle[] }).styles.find((s) => s.id === "all_at_once")!;
const c = style.corpus;
const voices = c.parts!.filter((p) => p.voice).map((p) => p.id);
const corpus = () => JSON.parse(readFileSync("styles/all_at_once/corpus.json", "utf8"));

/** The notes of a tune known at a fixed share, by their place in it. */
const heard = (t: Tune, share: number) => t.between(0, t.beats, () => share).map((n) => n.t);

test("a tune gathers note by note, spread over its whole length, and nothing known is forgotten on the way", () => {
  for (const r of c.rounds!) {
    const t = new Tune(r, c.beatsPerBar);
    assert.deepEqual([...t.arrival].sort((a, b) => a - b), t.notes.map((_, i) => i));
    let before: number[] = [];
    for (let k = 1; k <= t.notes.length; k++) {
      const now = heard(t, k / t.notes.length);
      assert.equal(now.length, k);
      assert.ok(before.every((x) => now.includes(x)), `${r.id}: ${k} notes`);
      before = now;
    }
    // Eight notes are the whole tune, thinly: something in every phrase, and no long silence.
    const eight = heard(t, 8 / t.notes.length);
    for (let p = 0; p < r.phrases.length; p++) assert.ok(eight.some((x) => Math.floor(x / t.phraseBeats) === p), `${r.id}: phrase ${p + 1}`);
    eight.forEach((x, i) => assert.ok((i + 1 < eight.length ? eight[i + 1]! : eight[0]! + t.beats) - x <= t.phraseBeats));
    assert.equal(heard(t, 0).length, 0);
    assert.equal(heard(t, 0.001).length, 1);
  }
});

test("a note rings on where the next is still unknown, and never over a known one", () => {
  const t = new Tune({ id: "x", phraseBars: 1, phrases: [[{ t: 0, d: 1, deg: 0, v: 1 }, { t: 1, d: 1, deg: 1, v: 0.2 }], [{ t: 0, d: 1, deg: 2, v: 1 }]] }, 4);
  assert.deepEqual(t.between(0, 8, () => 0.6).map((n) => [n.t, n.d]), [[0, 2], [4, 2]]);
  assert.deepEqual(t.between(0, 8, () => 1).map((n) => [n.t, n.d]), [[0, 1], [1, 2], [4, 2]]);
});

test("voices come in together or a phrase apart, in an order the seed draws", () => {
  const cast = castVoices(c.parts!, new Rng("a"));
  assert.deepEqual([...cast].sort(), [...voices].sort());
  assert.deepEqual(castVoices(c.parts!, new Rng("a")), cast);
  assert.ok(new Set(Array.from({ length: 40 }, (_, i) => castVoices(c.parts!, new Rng(`s${i}`))[0])).size === voices.length);
  assert.deepEqual(voicesAt({ id: "x", voices: 2 }, cast, 0, 4), cast.slice(0, 2));
  assert.deepEqual([0, 3, 4, 8, 12, 31].map((b) => voicesAt({ id: "x", voices: 4, oneByOne: true }, cast, b, 4).length), [1, 1, 2, 3, 4, 4]);
  assert.deepEqual(voicesAt(undefined, cast, 0, 4), []);
  assert.equal(shareAt({ id: "x", voices: 1 }, 9, 64), 1);
  assert.equal(shareAt({ id: "x", voices: 1, known: { from: 0.6, to: 0 } }, 63, 64), 0);
});

test("a record plays its tune as written, every voice a phrase behind the last, and forgets it at the end", () => {
  const forms = new Set<string>();
  for (const seed of ["ROUND", "CANON", "STAIR", "FERRY"]) for (let k = 0; k < 4; k++) {
    const piece = new SetConductor([style], seed).trackPiece(k);
    const replay = new SetConductor([style], seed).trackPiece(k);
    forms.add(piece.formId);
    const known: Record<string, number[]> = {};
    const sung = new Map<string, NoteEvent[]>(voices.map((v) => [v, []]));
    const start = piece.grid!.parts.findIndex((p) => voices.every((v) => p.includes(v)) && p.includes("kick"));
    const last = Array.from({ length: piece.totalBars }, (_, b) => b);
    // Rendered backwards, so no voice may depend on the bars before (a pad's voice leading does).
    const sings = (notes: NoteEvent[]) => notes.filter((n) => voices.includes(n.part!));
    const backwards = last.slice().reverse().map((b) => sings(replay.renderBar(b, b).notes)).reverse();
    for (const b of last) {
      const bar = piece.renderBar(b, b);
      assert.deepEqual(sings(bar.notes), backwards[b]);
      if (bar.info.round) {
        assert.equal(bar.info.round.of, c.rounds!.find((r) => r.id === bar.info.round!.id)!.phrases.flat().length);
        (known[bar.info.section] ??= []).push(bar.info.round.known);
      }
      for (const n of sings(bar.notes)) {
        assert.ok(piece.grid!.parts[b]!.includes(n.part!));
        if (b >= start && b < start + 16) sung.get(n.part!)!.push({ ...n, beat: (b - start) * 4 + n.beat });
      }
    }
    const rising = (xs: number[]) => xs.every((x, i) => !i || x >= xs[i - 1]!);
    assert.ok(rising(known.gather!) && known.gather![0]! <= 3 && known.gather!.at(-1)! > 8, known.gather!.join(" "));
    assert.ok(rising(known.out!.slice().reverse()) && known.out!.at(-1)! <= 2, known.out!.join(" "));

    // One pass of the whole tune in each voice: the same notes, moved by whole phrases and whole octaves.
    const of = known.all![0]!;
    const shape = (v: string, by: number) => new Map(sung.get(v)!.map((n) => [Math.round((n.beat + by) * 4) % 256, n.key]));
    const base = shape(voices[0]!, 0);
    assert.equal(base.size, of);
    const offsets = new Set<number>([0]);
    for (const v of voices.slice(1)) {
      const by = [16, 32, 48].find((x) => [...shape(v, x).keys()].every((t) => base.has(t)));
      assert.ok(by, `${v} is not a phrase behind`);
      offsets.add(by);
      const steps = new Set([...shape(v, by)].map(([t, key]) => key - base.get(t)!));
      assert.equal(steps.size, 1, `${seed}/${k} ${v}: moved by ${[...steps]}`);
      assert.equal([...steps][0]! % 12, 0);
    }
    assert.equal(offsets.size, 4, "every phrase sounds at once");
  }
  assert.ok(forms.size >= 5, [...forms].join());
});

test("a round is checked like the counterpoint it is", () => {
  const base = validateCorpus(corpus());
  assert.ok(base.ok, base.ok ? "" : base.errors.join("\n"));
  assert.deepEqual(base.warnings, []);
  const at = (x: any, label: string) => x.forms[0].sections.find((s: any) => s.label === label);
  const cases: Array<[string, (x: any) => void, RegExp]> = [
    ["a round nobody wrote", (x) => (at(x, "all").round.id = "nope"), /unknown round "nope"/],
    ["more voices than singers", (x) => (at(x, "all").round.voices = 5), /5 voices, and the style has 4/],
    ["a duplicate", (x) => x.rounds.push(x.rounds[0]), /duplicate id/],
    ["a phrase that overruns", (x) => (x.rounds[0].phrases[0][0].d = 40), /ends at beat/],
    ["a voice on the bass", (x) => (x.parts.find((p: any) => p.id === "choir").role = "bass"), /a voice is a lead or counter/],
    ["voices without rounds", (x) => { delete x.rounds; for (const f of x.forms) for (const s of f.sections) delete s.round; }, /a voice needs rounds/],
    ["chords out of step with the phrases", (x) => (x.progressions.find((p: any) => p.id === at(x, "all").progression).chords[0].beats = 5), /does not divide/],
    ["a semitone held between two voices", (x) => { x.rounds[0].phrases[0] = [{ t: 0, d: 4, deg: 0, v: 0.7 }]; x.rounds[0].phrases[1] = [{ t: 0, d: 4, deg: 6, v: 0.7 }]; }, /phrases 1 and 2 hold a semitone for 4 beats/],
    ["two voices in octaves", (x) => { const p = [{ t: 0, d: 1, deg: 0, v: 0.7 }, { t: 1, d: 1, deg: 4, v: 0.7 }]; x.rounds[0].phrases[0] = p; x.rounds[0].phrases[1] = p; }, /phrases 1 and 2 move in octaves/],
    ["a tune over chords it wasn't written for", (x) => delete at(x, "all").progression, /bind a progression/],
  ];
  for (const [name, mutate, re] of cases) {
    const x = corpus();
    mutate(x);
    const r = validateCorpus(x);
    const said = r.ok ? r.warnings : r.errors;
    assert.ok(said.some((s) => re.test(s)), `${name}: ${said.join(" | ") || "nothing said"}`);
  }
});
