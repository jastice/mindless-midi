import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { StyleBundle } from "../corpus/schema.js";
import { SetConductor } from "../engine/set.js";
import { stripNotes, stripWords, voicePlaces } from "./round_strip.js";

const style = (JSON.parse(readFileSync("styles/claudia.json", "utf8")) as { styles: StyleBundle[] }).styles.find((s) => s.id === "all_at_once")!;

test("the strip lays the whole tune out, in the order its notes arrive", () => {
  for (const r of style.corpus.rounds!) {
    const notes = stripNotes(r, 4);
    assert.equal(notes.length, r.phrases.flat().length);
    assert.ok(notes.every((n) => n.x >= 0 && n.w > 0 && n.x + n.w <= 1 + 1e-9 && n.y >= 0 && n.y <= 1));
    assert.deepEqual([Math.min(...notes.map((n) => n.y)), Math.max(...notes.map((n) => n.y))], [0, 1]);
    assert.equal(new Set(notes.map((n) => n.arrival)).size, notes.length);
  }
});

test("each voice is shown on the notes it is singing", () => {
  const piece = new SetConductor([style], "ROUND").trackPiece(0);
  const voices = new Set(style.corpus.parts!.filter((p) => p.voice).map((p) => p.id));
  let checked = 0;
  let most = 0;
  for (let b = 0; b < piece.totalBars; b++) {
    const { info, notes } = piece.renderBar(b, b);
    if (!info.round) continue;
    const sung = info.round;
    most = Math.max(most, sung.at.length);
    assert.equal(sung.at.length, info.parts!.filter((p) => voices.has(p)).length);
    const lit = stripNotes(style.corpus.rounds!.find((r) => r.id === sung.id)!, 4).filter((n) => n.arrival < sung.of);
    for (const n of notes.filter((n) => voices.has(n.part!))) {
      const places = voicePlaces(sung, n.beat / 4);
      assert.ok(places.some((x) => lit.some((m) => Math.abs(m.x - x) * sung.bars * 4 < 0.1)), `bar ${b} beat ${n.beat}`);
      checked++;
    }
  }
  assert.equal(most, 4);
  assert.ok(checked > 200);
});

test("the strip says what it shows", () => {
  assert.equal(stripWords({ id: "x", known: 3, of: 35, at: [0], bars: 16 }), "3 of 35 notes · 1 voice");
  assert.equal(stripWords({ id: "x", known: 35, of: 35, at: [0, 12, 8, 4], bars: 16 }), "All 35 notes · 4 voices");
});
