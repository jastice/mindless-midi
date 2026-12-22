import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { StyleBundle } from "../corpus/schema.js";
import { validateCorpus } from "../corpus/validate.js";
import { MODES, type ModeName, chordPitchClasses, mod, parseRoman } from "../theory/theory.js";
import { DEFAULT_PIECE_OPTIONS, Piece } from "./piece.js";
import type { Bar, NoteEvent } from "./types.js";

const { styles } = JSON.parse(readFileSync("styles/styles.json", "utf8")) as { styles: StyleBundle[] };
const style = styles.find((s) => s.id === "long_way_round")!;
/** The style with its human looseness taken out, so that times can be compared. */
const strict: StyleBundle = { ...style, corpus: { ...style.corpus, humanize: 0, ending: undefined } };

const play = (s: StyleBundle, seed: string): { piece: Piece; bars: Bar[] } => {
  const piece = new Piece(s, seed, 0, DEFAULT_PIECE_OPTIONS);
  return { piece, bars: Array.from({ length: piece.totalBars }, (_, b) => piece.renderBar(b, b)) };
};
const pieces = Array.from({ length: 12 }, (_, i) => play(strict, `ringing-${i}`));
const bells = (bar: Bar): NoteEvent[] => bar.notes.filter((n) => n.role === "arp");

/** The rows a listener hears in a bar: the pitches of its bells, half a bar at a time. */
const heard = (bar: Bar): [number[], number[]] => {
  const notes = bells(bar);
  return [notes.slice(0, notes.length / 2).map((n) => n.key), notes.slice(notes.length / 2).map((n) => n.key)];
};

test("what is heard is true: between one set of rounds and the next, no order of the pitches comes twice", () => {
  assert.equal(new Set(pieces.map((p) => p.piece.formId)).size, 3, "every form came up");
  for (const { piece, bars } of pieces) {
    for (const first of piece.sections) {
      if (!first.ringing?.changes || (first.index > 0 && piece.sections[first.index - 1]!.ringing?.changes)) continue;
      const rows: number[][] = [];
      let b = first.startBar;
      for (; bars[b]!.info.ringing?.of; b++) rows.push(...heard(bars[b]!));
      const home = heard(bars[first.startBar - 1]!)[1];
      assert.deepEqual(home, [...home].sort((x, y) => y - x), "it starts from rounds");
      assert.equal(rows.length, bars[first.startBar]!.info.ringing!.of);
      assert.equal(new Set(rows.map(String)).size, rows.length);
      assert.deepEqual(rows.at(-1), home, "and ends there");
      // Neighbours only, and the cover never moves.
      let before = home;
      for (const row of rows) {
        row.forEach((key, place) => assert.ok(Math.abs(before.indexOf(key) - place) <= 1));
        assert.equal(row.at(-1), home.at(-1));
        before = row;
      }
    }
  }
});

test("three bells, then four, then five: every order there is", () => {
  const { bars } = pieces.find((p) => p.piece.formId === "three_four_five")!;
  const extents = [...new Set(bars.filter((b) => b.info.ringing?.extent).map((b) => b.info.ringing!.of))];
  assert.deepEqual(extents, [6, 24, 120]);
});

test("the lead sings the bell that leads and the counter the one lying last", () => {
  let sung = 0;
  for (const { bars } of pieces) {
    bars.forEach((bar) => {
      const [hand, back] = heard(bar);
      const cover = bar.info.ringing?.cover ? 1 : 0;
      const lead = bar.notes.find((n) => n.role === "lead");
      const counter = bar.notes.find((n) => n.role === "counter");
      if (!bar.info.ringing?.of) return assert.ok(!lead && !counter, "the voices are silent in rounds");
      assert.equal(hand[0], back[0]);
      if (lead) {
        sung++;
        assert.equal(lead.beat, 0);
        assert.equal(mod(lead.key - hand[0]!, 12), 0);
      }
      if (counter) {
        assert.equal(counter.beat, 3);
        assert.equal(mod(counter.key - back.at(-1 - cover)!, 12), 0);
      }
    });
  }
  assert.ok(sung > 200);
});

test("the bells choose the chords, from those written, and mostly along the ways written", () => {
  let along = 0;
  let moves = 0;
  let sore = 0;
  let bars = 0;
  for (const { piece, bars: all } of pieces) {
    for (const s of piece.sections) {
      if (!s.ringing?.changes) continue;
      const written = style.corpus.progressions.find((p) => p.id === s.material.progression.id)!.chords.map((c) => c.symbol);
      const follows = new Set(written.map((c, i) => `${c}>${written[(i + 1) % written.length]}`));
      const got = s.harmony.spans.map((x) => x.chord.symbol);
      assert.ok(got.every((c) => written.includes(c)));
      for (let i = 1; i < got.length; i++) {
        moves++;
        if (follows.has(`${got[i - 1]}>${got[i]}`)) along++;
      }
      for (let b = 0; b < s.bars; b++) {
        const lead = mod(heard(all[s.startBar + b]!)[0][0]! - piece.tonic, 12);
        bars++;
        if (chordPitchClasses(0, parseRoman(got[b]!)).includes(mod(lead - 1, 12)) && !chordPitchClasses(0, parseRoman(got[b]!)).includes(lead)) sore++;
      }
    }
  }
  console.log(`${moves} chord changes, ${((100 * along) / moves).toFixed(0)}% as written; ${sore} of ${bars} led notes a semitone above their chord`);
  assert.ok(along / moves > 0.85);
  assert.equal(sore, 0);
});

test("bells keep their pitch and their place in the room, and ring until their next blow", () => {
  for (const { piece, bars } of pieces) {
    const places = new Map<number, Set<number>>();
    for (const bar of bars) {
      if (!bar.info.ringing) continue;
      for (const n of bells(bar)) {
        assert.ok(n.dur > 0.3);
        const at = places.get(n.key) ?? new Set();
        places.set(n.key, at.add(n.pan!));
        assert.ok((MODES[piece.mode as ModeName] as readonly number[]).includes(mod(n.key - piece.tonic, 12)));
      }
    }
    if (piece.formId !== "three_four_five") for (const at of places.values()) assert.equal(at.size, 1);
  }
});

test("a half-muffled ring answers itself softly until midnight", () => {
  const { bars } = pieces.find((p) => p.piece.formId === "new_years_eve")!;
  const loud = (bar: Bar, half: 0 | 1) => bells(bar).slice(half * 6, half * 6 + 6).reduce((a, n) => a + n.vel, 0);
  const muffled = bars.filter((b) => b.info.ringing?.muffled);
  assert.equal(muffled.length, 43);
  for (const b of muffled) assert.ok(loud(b, 1) < loud(b, 0) * 0.5);
  for (const b of bars.slice(muffled.length)) if (b.info.ringing) assert.ok(loud(b, 1) > loud(b, 0) * 0.85);
});

test("a bar is the same however it is reached", () => {
  const { piece, bars } = play(style, "again");
  const fresh = new Piece(style, "again", 0, DEFAULT_PIECE_OPTIONS);
  for (const b of [40, 7, 61, 20]) assert.deepEqual(fresh.renderBar(b, b).notes.filter((n) => n.role !== "pad" && n.role !== "comp"), bars[b]!.notes.filter((n) => n.role !== "pad" && n.role !== "comp"), `bar ${b} of ${piece.totalBars}`);
});

test("in a set, which stretches sections to whole phrases, the bells ring what fits and stand", () => {
  for (let i = 0; i < 8; i++) {
    const piece = new Piece(style, `set-${i}`, 0, { minSeconds: 60, maxSeconds: 200, frame: "set" });
    const bars = Array.from({ length: piece.totalBars }, (_, b) => piece.renderBar(b, b).info.ringing!);
    assert.equal(piece.totalBars % 8, 0);
    const lasts = bars.filter((r) => r.of && r.rung === r.of);
    assert.equal(lasts.length, piece.formId === "three_four_five" ? 3 : 1, "every touch comes home");
    for (const r of lasts) assert.deepEqual(r.rows[1], Array.from({ length: r.bells }, (_, b) => b));
  }
});

test("the validator knows when bells cannot come home", () => {
  const broken = (change: (c: typeof style.corpus) => void): string => {
    const c = structuredClone(style.corpus);
    change(c);
    const r = validateCorpus(c);
    return r.ok ? "" : r.errors.join("\n");
  };
  assert.equal(broken(() => {}), "");
  const five = (c: typeof style.corpus) => c.forms.find((f) => f.id === "three_four_five")!.sections;
  assert.match(broken((c) => (five(c)[5]!.bars = 19)), /in the middle of a 10-row lead/);
  assert.match(broken((c) => (five(c)[5]!.bars = 25)), /no touch of 130 rows .* comes round/);
  assert.match(broken((c) => (c.rings![2]!.steps = [5, 4, 2, 1, 0])), /is for 5 bells, and 4 change/);
  assert.match(broken((c) => (c.methods![2]!.lead = "5.1.5.2")), /no neighbour to swap with/);
  assert.match(broken((c) => (c.methods![2]!.lead = "5.1.5.3")), /moves the bell in place 1/);
  assert.match(broken((c) => (five(c)[5]!.roles = ["lead"])), /needs the arp role/);
});
