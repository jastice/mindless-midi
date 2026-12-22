import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Role, StyleBundle } from "../corpus/schema.js";
import { declareSound } from "../corpus/sound.js";
import { MODES, chordPitchClasses, mod, parseRoman } from "../theory/theory.js";
import { EV_BEND, EV_CC, barEvents } from "../audio/events.js";
import { Conductor, MAX_SEEK_PIECE } from "./conductor.js";
import { BEND_CENTER, BEND_RANGE, bendValue, curveAt, levelValue } from "./gestures.js";
import { DEFAULT_PIECE_OPTIONS, Piece, type PieceOptions } from "./piece.js";
import { barsToMidi } from "./midi_file.js";
import { type Bar, CHANNELS } from "./types.js";
import { Harmony } from "./harmony.js";
import { newMemory, writeMelody, writeOstinato, type BarContext } from "./parts.js";
import { Rng } from "../theory/rng.js";

const { styles } = JSON.parse(readFileSync("styles/styles.json", "utf8")) as { styles: StyleBundle[] };

function take(c: Conductor, n: number): Bar[] {
  return Array.from({ length: n }, () => c.nextBar());
}

for (const style of styles) {
  test(`${style.id}: notes are well-formed and mostly consonant`, () => {
    const bars = take(new Conductor([style], `engine-test-${style.id}`), 600);
    let total = 0;
    let inKey = 0;
    const roles = new Set<string>();
    for (const bar of bars) {
      const ranges = [style.corpus.tempo, ...style.corpus.forms.flatMap((f) => (f.tempo ? [f.tempo] : []))];
      // A style may slow into its final chord: the last bar of the body and the chord itself.
      const closing = (style.corpus.ending?.ritardando ?? 0) > 0 && bar.info.barInPiece >= bar.info.pieceBars - 3 && !bar.info.gap;
      assert.ok(closing || ranges.some((r) => bar.bpm >= r.min && bar.bpm <= r.max), `${bar.bpm} bpm outside every tempo range`);
      const { tonic, mode } = bar.info;
      assert.doesNotMatch(bar.info.keyName, /[A-Z][a-z]+[A-Z]/, "display name has no camelCase");
      const allowed = new Set(MODES[mode].map((i) => mod(tonic + i, 12)));
      for (const sym of bar.info.chords) for (const pc of chordPitchClasses(tonic, parseRoman(sym))) allowed.add(pc);
      for (const n of bar.notes) {
        assert.ok(Number.isInteger(n.key) && n.key >= 0 && n.key <= 127, `key ${n.key}`);
        assert.ok(Number.isInteger(n.vel) && n.vel >= 1 && n.vel <= 127, `vel ${n.vel}`);
        assert.ok(n.dur > 0, `dur ${n.dur}`);
        assert.ok(n.beat >= 0 && n.beat < bar.beats + 0.05, `beat ${n.beat}`);
        roles.add(n.role);
        if (n.role === "drums") continue;
        total++;
        // Chromatic approach tones are deliberate; everything else should fit.
        if (allowed.has(mod(n.key, 12))) inKey++;
      }
    }
    const ratio = inKey / total;
    assert.ok(total > 500, `only ${total} pitched notes`);
    assert.ok(ratio > 0.9, `only ${(ratio * 100).toFixed(1)}% of notes fit key/chord`);
    const used = new Set(style.corpus.forms.flatMap((f) => f.sections.flatMap((s) => s.roles)));
    for (const r of used) assert.ok(roles.has(r), `role ${r} never played`);
  });
}

// The build fetches exactly the samples the declaration names, so a note outside it would be silent.
for (const style of styles) {
  test(`${style.id}: notes stay within the declared instruments and ranges`, () => {
    const sound = declareSound(style.corpus);
    for (const inst of sound.instruments) assert.ok(inst.range[0] < inst.range[1], `${inst.role} range ${inst.range}`);
    let checked = 0;
    for (const seed of ["a", "b", "c"]) {
      const program = new Map<number, number>();
      for (const bar of take(new Conductor([style], `bounds-${style.id}-${seed}`), 500)) {
        for (const c of bar.controls) if (c.kind === "program") program.set(c.ch, c.value);
        for (const n of bar.notes) {
          checked++;
          if (n.role === "drums") {
            assert.ok(sound.drums.includes(n.key), `drum key ${n.key} not in [${sound.drums}]`);
            continue;
          }
          const p = program.get(n.ch);
          const fits = sound.instruments.filter((i) => i.role === n.role && i.program === p);
          assert.ok(fits.length, `${n.role} played program ${p}, which the style does not declare`);
          assert.ok(
            fits.some((i) => n.key >= i.range[0] && n.key <= i.range[1]),
            `${n.role} (program ${p}) played ${n.key}, outside ${fits.map((i) => `[${i.range}]`).join(" ")}`,
          );
        }
      }
    }
    assert.ok(checked > 1000, `only ${checked} notes checked`);
  });
}

test("a hocket shares one ostinato, exchanging hands every phrase before humanization", () => {
  const style = styles.find((s) => s.id === "lantern_current")!;
  const hocket = "accaacacacca";
  const section = { label: "test", bars: 8, intensity: 0.7 };
  const piece = (split: boolean) => new Piece({
    ...style,
    corpus: {
      ...style.corpus,
      forms: [{ id: "test", sections: [split
        ? { ...section, roles: ["counter", "arp"], hocket }
        : { ...section, roles: ["arp"] }] }],
    },
  }, "hands", 0);
  const solo = piece(false);
  const duet = piece(true);
  const muted = piece(true);
  for (let b = 0; b < 8; b++) {
    const line = solo.renderBar(b, b).notes;
    const shared = duet.renderBar(b, b).notes;
    assert.equal(shared.length, line.length);
    assert.equal(new Set(shared.map((n) => n.role)).size, 2);
    shared.forEach((n, i) => {
      const original = line[i]!;
      const counter = hocket[Math.round(original.beat * 2)] === (b < 4 ? "c" : "a");
      assert.equal(n.role, counter ? "counter" : "arp");
      assert.equal(n.ch, CHANNELS[n.role]);
      assert.equal(n.key % 12, original.key % 12);
      assert.deepEqual([n.beat, n.dur, n.vel], [original.beat, original.dur, original.vel]);
    });
    assert.deepEqual(muted.renderBar(b, b, new Set(["arp"])).notes, shared.filter((n) => n.role === "counter"));
  }
});

test("Lantern Current exports 12/8 with a dotted-quarter click on the same quarter-note clock", () => {
  const style = styles.find((s) => s.id === "lantern_current")!;
  const bar = new Conductor([style], "RIVER").nextBar();
  assert.equal(bar.beats, 6);
  assert.equal(bar.info.compound, true);
  const midi = Buffer.from(barsToMidi([bar]));
  assert.ok(midi.includes(Buffer.from([0xff, 0x58, 4, 12, 3, 36, 8])));
});

test("pieces stay within the target length", () => {
  const c = new Conductor(styles, "length-test");
  let pieceStart = 0;
  let seconds = 0;
  let pieces = 0;
  for (let i = 0; i < 3000 && pieces < 12; i++) {
    const bar = c.nextBar();
    if (bar.info.barInPiece === 0 && i > 0) {
      assert.ok(seconds >= 120 && seconds <= 420, `piece of ${seconds.toFixed(0)}s`);
      pieces++;
      seconds = 0;
      pieceStart = i;
    }
    seconds += (bar.beats * 60) / bar.bpm;
  }
  assert.ok(pieces >= 10, `${pieces} pieces (last started at bar ${pieceStart})`);
});

test("same seed, same music; different seed, different music", () => {
  const a = JSON.stringify(take(new Conductor(styles, "det"), 80));
  const b = JSON.stringify(take(new Conductor(styles, "det"), 80));
  const c = JSON.stringify(take(new Conductor(styles, "other"), 80));
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("style rotation never repeats a style back to back and uses the pool", () => {
  const pool = styles.slice(0, 3);
  const c = new Conductor(pool, "rotation", { minSeconds: 20, maxSeconds: 30 });
  const order: string[] = [];
  for (let i = 0; i < 2000 && order.length < 30; i++) {
    const bar = c.nextBar();
    if (bar.info.barInPiece === 0) order.push(bar.info.styleId);
  }
  for (let i = 1; i < order.length; i++) assert.notEqual(order[i], order[i - 1]);
  assert.deepEqual(new Set(order), new Set(pool.map((s) => s.id)));
});

test("setStyles and skip take effect at the next bar", () => {
  const c = new Conductor([styles[0]!], "skip");
  take(c, 3);
  c.setStyles([styles[1]!]);
  assert.equal(c.nextBar().info.styleId, styles[0]!.id, "current piece continues");
  c.skip();
  const bar = c.nextBar();
  assert.equal(bar.info.styleId, styles[1]!.id);
  assert.equal(bar.info.barInPiece, 0);
  assert.ok(bar.controls.some((x) => x.kind === "reset"));
});

test("seek resumes exactly where a straight run was, skips included", () => {
  const pool = styles.slice(0, 4);
  const opts = { minSeconds: 20, maxSeconds: 30 };
  const run = new Conductor(pool, "seek", opts);
  const bars = take(run, 7);
  run.skip();
  bars.push(...take(run, 500));
  const key = (b: Bar) => JSON.stringify([b.beats, b.bpm, b.notes, b.info]);
  for (const [piece, bar] of [[0, 0], [1, 0], [4, 5], [6, 13]] as const) {
    const at = bars.findIndex((b) => b.info.pieceIndex === piece && b.info.barInPiece === bar);
    assert.ok(at >= 0, `piece ${piece} bar ${bar} reached`);
    const c = new Conductor(pool, "seek", opts);
    c.seek(piece, bar);
    const resumed = take(c, 60);
    let same = 0;
    for (const [j, b] of resumed.entries()) {
      const was = bars[at + j]!;
      if (was.info.pieceIndex !== b.info.pieceIndex) break; // the straight run skipped away from piece 0 here
      assert.equal(key(b), key(was), `piece ${piece} bar ${bar} + ${j}`);
      same++;
    }
    assert.equal(same, piece === 0 ? 7 : 60);
    // The setup of the piece's earlier bars comes along with the first bar, and only with it.
    const setup = bars.slice(at - bar, at + 1).flatMap((b) => b.controls.map((x) => ({ ...x, beat: 0 })));
    assert.deepEqual(resumed[0]!.controls, setup);
    for (const b of resumed.slice(1, 40)) if (b.info.barInPiece > 0) assert.deepEqual(b.controls, []);
  }
});

test("seek clamps wild positions", () => {
  const c = new Conductor(styles, "wild");
  const landed = c.seek(10 ** 9, 10 ** 9);
  const bar = c.nextBar();
  assert.equal(landed.piece, bar.info.pieceIndex);
  assert.equal(landed.bar, bar.info.barInPiece);
  assert.equal(bar.info.pieceIndex, MAX_SEEK_PIECE);
  assert.equal(bar.info.barInPiece, bar.info.pieceBars - 1);
});

test("seeking back replays the pieces as they were, even after the style pool changed", () => {
  const opts = { minSeconds: 20, maxSeconds: 30 };
  const c = new Conductor(styles.slice(0, 4), "log", opts);
  const played = take(c, 150);
  c.setStyles(styles.slice(4, 8));
  played.push(...take(c, 400));
  const pieces = new Set(played.map((b) => b.info.pieceIndex));
  assert.ok(pieces.size >= 6, `${pieces.size} pieces`);
  assert.ok(new Set(played.map((b) => b.info.styleId)).size > 4, "both pools were heard");
  const key = (b: Bar) => JSON.stringify([b.beats, b.bpm, b.notes, b.info]);
  const at = played.findIndex((b) => b.info.pieceIndex === 1 && b.info.barInPiece === 3);
  c.seek(1, 3);
  // Back through the old pool's pieces and on through the new pool's, as they played.
  take(c, played.length - at).forEach((b, j) => assert.equal(key(b), key(played[at + j]!), `bar +${j}`));
  // Changing the pool after going back forgets the pieces that were ahead.
  c.seek(1, 0);
  c.setStyles(styles.slice(8, 10));
  c.skip();
  const next = c.nextBar();
  assert.equal(next.info.pieceIndex, 2);
  assert.ok(styles.slice(8, 10).some((s) => s.id === next.info.styleId));
});

test("a pool change before anything has played redoes the start with the new pool", () => {
  const first = styles.slice(0, 4);
  const second = styles.slice(4, 6);
  const inSecond = (id: string) => second.some((s) => s.id === id);
  // A fresh player starts at the beginning as soon as it loads, long before play.
  const fresh = new Conductor(first, "pre-play");
  fresh.seek(0, 0);
  assert.ok(fresh.setStyles(second));
  const bar = fresh.nextBar();
  assert.equal(bar.info.pieceIndex, 0);
  assert.ok(inSecond(bar.info.styleId), `${bar.info.styleId} is not in the new pool`);
  // So does a position from a link, or a jump made before play: same place, new pool.
  for (const go of [(c: Conductor) => c.seek(3, 5), (c: Conductor) => c.seekSegment(2, 2)]) {
    const c = new Conductor(first, "pre-play-2");
    const was = go(c);
    const now = c.setStyles(second)!;
    assert.equal(now.piece, was.piece);
    const b = c.nextBar();
    assert.equal(b.info.pieceIndex, now.piece);
    assert.equal(b.info.barInPiece, now.bar);
    assert.ok(inSecond(b.info.styleId));
  }
  // Once a bar has been played, a change waits for the next piece as before.
  const live = new Conductor(first, "pre-play-3");
  live.seek(0, 0);
  const playing = live.nextBar().info.styleId;
  assert.equal(live.setStyles(second), null);
  assert.equal(live.nextBar().info.styleId, playing);
});

test("seekSegment lands on the first bar of a section or the ending", () => {
  const c = new Conductor(styles, "segments", { minSeconds: 20, maxSeconds: 30 });
  const straight = new Conductor(styles, "segments", { minSeconds: 20, maxSeconds: 30 });
  const bars = take(straight, 300);
  for (const segment of [0, 1, 2]) {
    const landing = c.seekSegment(1, segment);
    const bar = c.nextBar();
    assert.equal(bar.info.pieceIndex, 1);
    assert.equal(bar.info.barInPiece, landing.bar);
    assert.equal(bar.info.sectionIndex, segment);
    assert.equal(bar.info.barInSection, 0);
    assert.equal(landing.segment, segment);
    assert.equal(landing.label, bar.info.section);
    assert.equal(landing.segments, bar.info.sectionCount + 1);
    const was = bars.find((b) => b.info.pieceIndex === 1 && b.info.barInPiece === landing.bar)!;
    assert.deepEqual(bar.notes, was.notes);
  }
  const last = c.seekSegment(1, -1);
  const ending = c.nextBar();
  assert.equal(last.segment, ending.info.sectionCount);
  assert.equal(ending.info.section, "ending");
  assert.equal(c.seekSegment(1, 99).segment, last.segment);
  // The layout agrees with where each segment starts, and covers the whole piece.
  const layout = c.layout(1)!;
  assert.equal(layout.length, last.segments);
  layout.forEach((s, i) => assert.equal(c.seekSegment(1, i).bar, s.start));
  assert.equal(layout[0]!.start, 0);
  layout.slice(1).forEach((s, i) => assert.equal(s.start, layout[i]!.start + layout[i]!.bars));
  assert.ok(c.layout(0)!.length > 0);
  assert.equal(c.layout(500), null);
  assert.equal(c.seekSegment(1, -99).segment, 0);
});

test("MIDI export is a valid format-0 file", () => {
  const bars = take(new Conductor(styles, "midi"), 64);
  const bytes = barsToMidi(bars);
  assert.deepEqual([...bytes.slice(0, 4)], [0x4d, 0x54, 0x68, 0x64]);
  assert.deepEqual([...bytes.slice(8, 10)], [0, 0]); // format 0
  assert.deepEqual([...bytes.slice(14, 18)], [0x4d, 0x54, 0x72, 0x6b]);
  const len = (bytes[18]! << 24) | (bytes[19]! << 16) | (bytes[20]! << 8) | bytes[21]!;
  assert.equal(len, bytes.length - 22);
  assert.deepEqual([...bytes.slice(-3)], [0xff, 0x2f, 0x00]);
  const noteOns = bars.reduce((a, b) => a + b.notes.length, 0);
  let found = 0;
  for (let i = 22; i < bytes.length - 2; i++) if ((bytes[i]! & 0xf0) === 0x90 && bytes[i + 2]! > 0) found++;
  assert.ok(found >= noteOns * 0.95, `${found} note-on-like bytes for ${noteOns} notes`);
});

test("area forms use their own tempo, keys, instruments and material", () => {
  const metroid = styles.find((s) => s.id === "metroid")!;
  const forms = new Map(metroid.corpus.forms.map((f) => [f.id, f]));
  const c = new Conductor([metroid], "areas", { minSeconds: 20, maxSeconds: 30 });
  const seen = new Set<string>();
  let pieceProgressions = new Set<string>();
  let area: (typeof metroid.corpus.forms)[number] | undefined;
  const checkPalette = () => {
    if (!area?.palette) return;
    const allowed = new Set(
      metroid.corpus.progressions.filter((p) => p.palette === area!.palette).flatMap((p) => p.chords.map((ch) => ch.symbol)),
    );
    for (const sym of pieceProgressions) assert.ok(allowed.has(sym), `${area.id}: chord ${sym} is not from its palette`);
  };
  for (let i = 0; i < 6000 && seen.size < 5; i++) {
    const bar = c.nextBar();
    if (bar.info.barInPiece === 0) {
      checkPalette();
      pieceProgressions = new Set();
      area = metroid.corpus.forms.find((f) => f.palette !== undefined && f.palette === bar.info.area);
      if (area) {
        seen.add(area.id);
        if (area.tempo) assert.ok(bar.bpm >= area.tempo.min && bar.bpm <= area.tempo.max, `${area.id}: ${bar.bpm} bpm`);
        if (area.keys) {
          assert.ok(
            area.keys.some((k) => bar.info.mode === k.mode && bar.info.keyName.startsWith(k.tonic + " ")),
            `${area.id}: key ${bar.info.keyName}`,
          );
        }
        for (const inst of area.instruments ?? []) {
          if (inst.role === "drums") continue;
          const ch = { lead: 0, counter: 1, arp: 2, pad: 3, comp: 4, bass: 5 }[inst.role];
          assert.ok(
            bar.controls.some((x) => x.kind === "program" && x.ch === ch && x.value === inst.program),
            `${area.id}: ${inst.role} should switch to program ${inst.program}`,
          );
        }
      }
    }
    if (area && !bar.info.gap && bar.info.section !== "ending") for (const sym of bar.info.chords) pieceProgressions.add(sym);
  }
  assert.ok(forms.size > 5);
  assert.equal(seen.size, 5, `areas heard: ${[...seen].join(", ")}`);
});

test("a style never plays the same form twice in a row", () => {
  for (const style of styles) {
    if (style.corpus.forms.length < 2) continue;
    const c = new Conductor([style], `forms-${style.id}`, { minSeconds: 20, maxSeconds: 30 });
    let last = "";
    let pieces = 0;
    for (let i = 0; i < 3000 && pieces < 15; i++) {
      const bar = c.nextBar();
      if (bar.info.barInPiece !== 0) continue;
      const form = c.currentPiece!.formId;
      assert.notEqual(form, last, `${style.id} repeated form ${form}`);
      last = form;
      pieces++;
    }
  }
});

/** A copy of a style that ends its pieces the given way, with short pieces so endings come round quickly. */
function endingWith(style: StyleBundle, ending: StyleBundle["corpus"]["ending"]): StyleBundle {
  return { ...style, corpus: { ...style.corpus, ending } };
}

function pieces(style: StyleBundle, seed: string, n: number): Bar[][] {
  const c = new Conductor([style], seed, { minSeconds: 20, maxSeconds: 30 });
  const out: Bar[][] = [];
  while (out.length <= n) {
    const bar = c.nextBar();
    if (bar.info.barInPiece === 0) out.push([]);
    out[out.length - 1]!.push(bar);
  }
  return out.slice(0, n);
}

test("a ritardando slows the last bar into the final chord and nothing else", () => {
  const base = styles.find((s) => s.id === "jazz_trio")!;
  const plain = pieces(endingWith(base, undefined), "rit", 3);
  const slowed = pieces(endingWith(base, { ritardando: 0.3 }), "rit", 3);
  for (const [i, piece] of slowed.entries()) {
    const bpm = piece[0]!.bpm;
    const [lastBar, chord, gap] = piece.slice(-3) as [Bar, Bar, Bar];
    for (const bar of piece.slice(0, -3)) assert.equal(bar.bpm, bpm);
    assert.equal(chord.info.section, "ending");
    assert.equal(chord.bpm, Math.round(bpm * 0.7));
    assert.ok(lastBar.bpm < bpm && lastBar.bpm > chord.bpm, `last bar at ${lastBar.bpm}, between ${chord.bpm} and ${bpm}`);
    assert.equal(gap.bpm, bpm);
    // Same notes as in tempo, pushed later and later within the bar, never past its end.
    const inTempo = plain[i]!.at(-3)!;
    assert.deepEqual(lastBar.notes.map((n) => n.key), inTempo.notes.map((n) => n.key));
    for (const [k, n] of lastBar.notes.entries()) {
      const was = inTempo.notes[k]!.beat;
      assert.ok(n.beat <= was + 1e-9 && n.beat < lastBar.beats, `beat ${was} moved to ${n.beat}`);
      // In seconds, each note is later than it would have been.
      assert.ok(n.beat / lastBar.bpm >= was / bpm - 1e-9);
    }
    assert.deepEqual(piece.slice(0, -3), plain[i]!.slice(0, -3));
  }
});

test("a Picardy third ends minor pieces on the major tonic", () => {
  const base = styles.find((s) => s.id === "castlevania")!;
  const thirdOf = (piece: Bar[]): number[] => {
    const chord = piece.at(-2)!;
    return [...new Set(chord.notes.filter((n) => n.role !== "drums").map((n) => mod(n.key - chord.info.tonic, 12)))];
  };
  let minor = 0;
  const plain = pieces(endingWith(base, undefined), "picardy", 8);
  for (const [i, piece] of pieces(endingWith(base, { picardy: true }), "picardy", 8).entries()) {
    const chord = piece.at(-2)!;
    assert.deepEqual(chord.info.chords, ["I"]);
    assert.ok(thirdOf(piece).includes(4) && !thirdOf(piece).includes(3), `${chord.info.keyName} ended on ${thirdOf(piece)}`);
    if (MODES[chord.info.mode][2] === 3) {
      minor++;
      assert.deepEqual(plain[i]!.at(-2)!.info.chords, ["i"]);
      assert.ok(thirdOf(plain[i]!).includes(3));
    }
  }
  assert.ok(minor > 0, "no minor piece to check");
});

test("trills decorate long lead notes, start on the upper neighbour and stay in range", () => {
  const base = styles.find((s) => s.id === "jrpg")!;
  const withTrill = (trill: number | undefined): StyleBundle => ({ ...base, corpus: { ...base.corpus, melody: { ...base.corpus.melody, trill } } });
  const plain = take(new Conductor([withTrill(undefined)], "trill"), 300);
  const trilled = take(new Conductor([withTrill(1)], "trill"), 300);
  const { low, high } = base.corpus.melody;
  let shakes = 0;
  for (const [i, bar] of trilled.entries()) {
    // The other parts play the same notes (their humanized timing shifts with the note count).
    const others = (b: Bar) => b.notes.filter((n) => n.role !== "lead").map((n) => `${n.role}:${n.key}`).sort();
    assert.deepEqual(others(bar), others(plain[i]!), "only the lead changes");
    const lead = bar.notes.filter((n) => n.role === "lead");
    for (const n of lead) assert.ok(n.key >= low && n.key <= high, `trill note ${n.key} outside ${low}..${high}`);
    for (const [k, n] of lead.entries()) {
      const next = lead[k + 1];
      if (n.dur > 0.12 || !next || next.dur > 0.12 || next.beat - n.beat > 0.2) continue;
      // The first two notes of a shake: a step apart.
      const step = Math.abs(n.key - next.key);
      if (step >= 1 && step <= 2) shakes++;
    }
  }
  assert.ok(shakes > 20, `only ${shakes} trills`);
});

test("an octave bass line keeps its octaves in every key", () => {
  const base = styles.find((s) => s.id === "synthwave")!;
  const hop = base.corpus.motifs.find((m) => m.id === "octave-pulse")!;
  for (const tonic of ["C", "D", "E", "F#", "G#", "Bb"] as const) {
    const style: StyleBundle = {
      ...base,
      corpus: {
        ...base.corpus,
        keys: [{ tonic, mode: "aeolian" }],
        motifs: base.corpus.motifs.filter((m) => m.role !== "bass").concat(hop),
        forms: [{ id: "bass", sections: [{ label: "A", bars: 8, intensity: 0.6, roles: ["bass"] }] }],
      },
    };
    for (const bar of take(new Conductor([style], `octaves-${tonic}`), 8)) {
      const keys = bar.notes.map((n) => n.key);
      for (let i = 0; i + 1 < keys.length; i += 2) {
        assert.equal(keys[i + 1]! - keys[i]!, 12, `${tonic}, ${bar.info.chords}: ${keys}`);
      }
    }
  }
});

test("additive meter gives melodies stable group starts in every bar", () => {
  for (const groups of [[3, 2], [2, 2, 3]]) {
    const beatsPerBar = groups.reduce((a, b) => a + b, 0);
    const starts = groups.length === 2 ? [0, 3] : [0, 2, 4];
    const harmony = new Harmony({ id: "held", mood: "test", chords: [{ symbol: "I", beats: beatsPerBar * 3 }] }, beatsPerBar * 3);
    for (let t = 0; t < beatsPerBar * 3; t++) {
      const ctx: BarContext = {
        rng: new Rng("meter"), tonic: 0, mode: "ionian", harmony, beatsPerBar, beatGroups: groups,
        barStart: Math.floor(t / beatsPerBar) * beatsPerBar, barInSection: Math.floor(t / beatsPerBar),
        sectionBars: 3, intensity: 0.5,
        instrument: { role: "lead", name: "piano", program: 0, octave: 4, volume: 0.5, pan: 0 },
      };
      // A ninth is allowed on a weak beat; group starts resolve it to a chord tone.
      const phrase = [{ t, d: 0.5, deg: 1, v: 0.7, anchor: "key" as const }];
      const pc = mod(writeMelody(ctx, phrase, "lead", [60, 72], newMemory())[0]!.key, 12);
      assert.equal(pc === 2, !starts.includes(t % beatsPerBar), `${groups} at beat ${t}: pitch class ${pc}`);
      // Omitting the setting retains the previous phrasing, even across odd barlines.
      const legacy = mod(writeMelody({ ...ctx, beatGroups: undefined }, phrase, "lead", [60, 72], newMemory())[0]!.key, 12);
      assert.equal(legacy === 2, t % 2 !== 0);
    }
  }
});

test("a three-beat ostinato drifts across seven-beat bars without resetting or duplicating notes", () => {
  const harmony = new Harmony({ id: "orbit", mood: "test", chords: [{ symbol: "Imaj7", beats: 21 }] }, 21);
  const motif = {
    id: "satellite", role: "arp" as const, anchor: "chord" as const, lengthBeats: 3,
    notes: [{ t: 0, d: 0.5, deg: 0, v: 0.7 }, { t: 1, d: 0.5, deg: 4, v: 0.5 }, { t: 2, d: 0.5, deg: 6, v: 0.5 }],
  };
  const notes = [0, 1, 2].flatMap((bar) => writeOstinato({
    rng: new Rng("orbit"), tonic: 0, mode: "ionian", harmony, beatsPerBar: 7,
    barStart: bar * 7, barInSection: bar, sectionBars: 3, intensity: 0.5,
    instrument: { role: "arp", name: "vibes", program: 11, octave: 4, volume: 0.5, pan: 0 },
  }, motif, [53, 79]).map((n) => ({ beat: bar * 7 + n.beat, pc: mod(n.key, 12) })));
  assert.deepEqual(notes.map((n) => n.beat), Array.from({ length: 21 }, (_, i) => i));
  assert.deepEqual(notes.map((n) => n.pc), Array.from({ length: 21 }, (_, i) => [0, 7, 11][i % 3]));
});

// --- Expression: gestures, pitch bend, velocity range -------------------------

const expressive = { ...DEFAULT_PIECE_OPTIONS, expression: { gestures: true, velocityFloor: 0.42 } };

test("without expression a piece has no gestures, curves or bends", () => {
  for (const bar of take(new Conductor(styles, "plain"), 200)) {
    assert.ok(!bar.controls.some((c) => c.kind === "bend"));
    assert.ok(!bar.controls.some((c) => c.kind === "cc" && c.cc !== 7 && c.cc !== 10 && c.cc !== 11));
    for (const n of bar.notes) assert.ok(n.gesture === undefined && n.curve === undefined);
  }
});

test("expression plays the same notes: only velocity, a choked hat's length and controllers differ", () => {
  const plain = take(new Conductor(styles, "same-notes"), 3000);
  const played = take(new Conductor(styles, "same-notes", expressive), 3000);
  const kinds = new Set<string>();
  let quieter = 0;
  plain.forEach((bar, i) => {
    const other = played[i]!;
    assert.equal(other.notes.length, bar.notes.length);
    assert.equal(other.bpm, bar.bpm);
    bar.notes.forEach((n, k) => {
      const m = other.notes[k]!;
      assert.deepEqual([m.beat, m.key, m.ch, m.role], [n.beat, n.key, n.ch, n.role]);
      if (m.gesture) kinds.add(m.gesture);
      if (m.gesture === "choke") assert.ok(m.dur > 0 && m.beat + m.dur <= bar.beats + 1e-9);
      else assert.equal(m.dur, n.dur);
      if (m.vel < n.vel) quieter++;
    });
  });
  assert.deepEqual([...kinds].sort(), ["accent", "choke", "slide", "swell"]);
  assert.ok(quieter > 100, "a lower velocity floor leaves quiet sections quieter");
});

test("a gesture is one curve: the FM events, the MIDI file and the note agree on it", () => {
  const bars = take(new Conductor(styles, "curves", expressive), 400);
  let slides = 0;
  let swells = 0;
  for (const bar of bars) {
    const midi = barsToMidi([bar]);
    for (const n of bar.notes) {
      if (!n.curve) continue;
      // Skip notes whose lane another gesture on the channel takes over before the curve is done.
      const lane = n.curve.bend ?? n.curve.level!;
      const length = lane[lane.length - 1]![0];
      const others = bar.notes.filter((m) => m.ch === n.ch && m.curve && Math.abs(m.beat - n.beat) > 1e-6 && Math.abs(m.beat - n.beat) < length + 0.05);
      if (others.length) continue;
      const isBend = n.curve.bend !== undefined;
      const mine = bar.controls.filter(
        (c) => (isBend ? c.kind === "bend" : c.kind === "cc" && c.cc === 11) && "ch" in c && c.ch === n.ch && c.beat >= n.beat - 1e-9 && c.beat <= n.beat + length + 1e-9,
      );
      assert.ok(mine.length >= 2, "a curve is at least a start and a rest");
      for (const c of mine) {
        if (c.kind !== "bend" && c.kind !== "cc") continue;
        const want = isBend ? bendValue(curveAt(lane, c.beat - n.beat)) : levelValue(curveAt(lane, c.beat - n.beat));
        // (The onset is added and taken away again, which can move a value by one step.)
        assert.ok(Math.abs(c.value - want) <= 1, `${c.value} for ${want}`);
      }
      const last = mine[mine.length - 1]!;
      assert.equal("value" in last && last.value, isBend ? BEND_CENTER : 127, "ends at rest");
      // Same frames and values as the bar's FM events.
      const events = barEvents(bar, 0, 48000).filter((e) => e.ch === n.ch && (isBend ? e.type === EV_BEND : e.type === EV_CC && e.a === 11));
      for (const c of mine) {
        if (c.kind !== "bend" && c.kind !== "cc") continue;
        const frame = Math.round((c.beat * 48000 * 60) / bar.bpm);
        assert.ok(events.some((e) => e.frame === frame && (isBend ? e.a : e.b) === c.value));
      }
      // And the same bytes in the file.
      const status = isBend ? 0xe0 | n.ch : 0xb0 | n.ch;
      for (const c of mine) {
        if (c.kind !== "bend" && c.kind !== "cc") continue;
        const bytes = isBend ? [status, c.value & 0x7f, c.value >> 7] : [status, 11, c.value];
        let found = false;
        for (let i = 22; i + 2 < midi.length && !found; i++) found = midi[i] === bytes[0] && midi[i + 1] === bytes[1] && midi[i + 2] === bytes[2];
        assert.ok(found, `MIDI file carries ${bytes}`);
      }
      if (isBend) slides++;
      else swells++;
    }
  }
  assert.ok(slides > 5 && swells > 5, `${slides} slides, ${swells} swells`);
});

test("bends stay on line parts and a piece sets its bend range first", () => {
  const bars = take(new Conductor(styles, "range", expressive), 300);
  const first = bars[0]!;
  const rpn = first.controls.filter((c) => c.kind === "cc" && (c.cc === 101 || c.cc === 100 || c.cc === 6));
  assert.ok(rpn.some((c) => c.kind === "cc" && c.cc === 6 && c.value === BEND_RANGE));
  for (const bar of bars) {
    for (const n of bar.notes) {
      if (n.curve?.bend) assert.ok(n.role === "lead" || n.role === "counter" || n.role === "bass");
      for (const [, v] of n.curve?.bend ?? []) assert.ok(Math.abs(v) <= BEND_RANGE);
    }
    for (const c of bar.controls) if (c.kind === "bend") assert.ok(c.value >= 0 && c.value <= 16383 && c.ch !== 9);
  }
});

test("seeking into an expressive piece lands on the same bars", () => {
  const straight = take(new Conductor(styles, "seek-x", expressive), 40);
  const c = new Conductor(styles, "seek-x", expressive);
  c.seek(0, 25);
  const bar = c.nextBar();
  assert.deepEqual(bar.notes, straight[25]!.notes);
});


function render(piece: Piece, leaveOut?: (bar: number) => ReadonlySet<Role> | undefined): Bar[] {
  return Array.from({ length: piece.totalBars }, (_, b) => piece.renderBar(b, b, leaveOut?.(b)));
}

test("a fixed tempo and key replace the drawn ones and change nothing else in the plan", () => {
  for (const style of styles) {
    const drawn = new Piece(style, "fixed", 0);
    const fixed = new Piece(style, "fixed", 0, { ...DEFAULT_PIECE_OPTIONS, fixed: { bpm: drawn.bpm, tonic: drawn.tonic + 2, mode: "phrygian" } });
    assert.equal(fixed.formId, drawn.formId);
    assert.equal(fixed.tonic, (drawn.tonic + 2) % 12);
    assert.equal(fixed.mode, "phrygian");
    assert.deepEqual(fixed.sections.map((s) => [s.label, s.bars, s.intensity, s.roles]), drawn.sections.map((s) => [s.label, s.bars, s.intensity, s.roles]));
    const keepMode = new Piece(style, "fixed", 0, { ...DEFAULT_PIECE_OPTIONS, fixed: { bpm: 123.5, tonic: 3 } });
    assert.equal(keepMode.mode, drawn.mode);
    assert.equal(keepMode.bpm, 123.5);
    assert.equal(keepMode.renderBar(0, 0).info.tonic, 3);
  }
});

test("a set's track has no ending, no gap, no ritardando, one key, and whole phrases", () => {
  const opts: PieceOptions = { minSeconds: 60, maxSeconds: 200, frame: "set" };
  let ritardandos = 0;
  for (const style of styles) {
    for (const seed of ["a", "b", "c", "d"]) {
      const piece = new Piece(style, `set-${seed}`, 0, opts);
      if ((style.corpus.ending?.ritardando ?? 0) > 0) ritardandos++;
      assert.equal(piece.totalBars % 8, 0, `${style.id} ${piece.totalBars} bars`);
      for (const s of piece.sections) assert.equal(s.bars % 4, 0, `${style.id} ${s.label} ${s.bars} bars`);
      const segments = piece.segments;
      assert.equal(segments.length, piece.sections.length);
      assert.equal(segments.at(-1)!.start + segments.at(-1)!.bars, piece.totalBars);
      for (const bar of render(piece)) {
        assert.equal(bar.bpm, piece.bpm);
        assert.equal(bar.info.gap, false);
        assert.notEqual(bar.info.section, "ending");
        assert.equal(bar.info.tonic, piece.tonic);
      }
    }
  }
  assert.ok(ritardandos > 0, "some style slows into its ending, and here does not");
});

test("lift raises every section's intensity, within range", () => {
  for (const style of styles) {
    const base = new Piece(style, "lift", 0);
    for (const lift of [0.2, -0.3, 2]) {
      const lifted = new Piece(style, "lift", 0, { ...DEFAULT_PIECE_OPTIONS, lift });
      assert.deepEqual(lifted.sections.map((s) => s.intensity), base.sections.map((s) => Math.max(0, Math.min(1, s.intensity + lift))));
      assert.deepEqual(lifted.sections.map((s) => s.roles), base.sections.map((s) => s.roles));
    }
  }
});

test("roles left out of a bar are written and dropped: the rest of the bar, and every later bar, are unchanged", () => {
  const opts: PieceOptions = { minSeconds: 40, maxSeconds: 60, expression: { gestures: true } };
  for (const style of styles) {
    const leave = new Set<Role>(["pad", "comp", "lead", "bass"]);
    const out = (b: number) => (b % 3 === 0 ? leave : undefined);
    const full = render(new Piece(style, "leave", 0, opts));
    const thinned = render(new Piece(style, "leave", 0, opts), out);
    const gone = new Set([...leave].map((r) => CHANNELS[r]));
    full.forEach((bar, b) => {
      const was = thinned[b]!;
      if (!out(b)) return assert.deepEqual(was, bar, `${style.id} bar ${b}`);
      assert.deepEqual(was.notes, bar.notes.filter((n) => !leave.has(n.role)));
      assert.deepEqual(was.info, bar.info);
      // Bends and expression on the left-out channels go with their notes; the rest is as it was.
      if (b > 0) assert.deepEqual(was.controls, bar.controls.filter((c) => !("ch" in c && gone.has(c.ch))));
    });
  }
});
