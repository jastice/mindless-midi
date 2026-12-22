/**
 * The tune on the HUD while a round is sung: every note of it at its place in
 * time and pitch, lit once it is known, and where in it each voice is. Pure:
 * from the round as written and the heard bar.
 */
import type { Round } from "../corpus/schema.js";
import { Tune } from "../engine/round.js";
import type { BarInfo } from "../engine/types.js";

export interface StripNote {
  /** Start and length, as shares of the tune. */
  x: number;
  w: number;
  /** Height in the tune's range, 0 its lowest note and 1 its highest. */
  y: number;
  /** How many notes arrive before it. */
  arrival: number;
}

export function stripNotes(round: Round, beatsPerBar: number): StripNote[] {
  const tune = new Tune(round, beatsPerBar);
  const degs = tune.notes.map((n) => n.deg);
  const low = Math.min(...degs);
  const span = Math.max(1, Math.max(...degs) - low);
  return tune.notes.map((n, i) => ({ x: n.t / tune.beats, w: n.d / tune.beats, y: (n.deg - low) / span, arrival: tune.arrival[i]! }));
}

/** Where each voice is in the tune, as shares of it, `into` (0 to 1) of the way through a bar. */
export function voicePlaces(sung: NonNullable<BarInfo["round"]>, into: number): number[] {
  return sung.at.map((bar) => (bar + Math.min(1, Math.max(0, into))) / sung.bars);
}

/** The strip in words: "12 of 35 notes · 1 voice". */
export function stripWords(sung: NonNullable<BarInfo["round"]>): string {
  const notes = sung.known < sung.of ? `${sung.known} of ${sung.of} notes` : `All ${sung.of} notes`;
  return `${notes} · ${sung.at.length} voice${sung.at.length === 1 ? "" : "s"}`;
}
