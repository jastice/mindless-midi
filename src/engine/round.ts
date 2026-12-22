/**
 * Rounds: one written tune, sung by several parts that each started at a
 * different moment (a canon at the unison, as in "Frère Jacques").
 *
 * Everywhere else the arranger develops short motifs, so no melody is ever
 * quite what was written. A round is the opposite: its notes are played as
 * written, and what changes is how much of the tune is known and how many
 * voices have it.
 *
 *   - Every voice sings the phrases in order, each voice one phrase behind the
 *     last. With as many voices as phrases, all of the tune sounds at once.
 *   - A section may know only a share of the tune. Its notes arrive one by one,
 *     spread as evenly in time as they can be, so a tenth of a tune is a slow
 *     tune and not its first bar. A share that falls takes them away again, the
 *     last to arrive first.
 *
 * Which part is the first voice is drawn per track.
 */
import type { Part, Round, StyleCorpus } from "../corpus/schema.js";
import type { PitchRange } from "../corpus/sound.js";
import { degreeToMidi, foldIntoRange, modeScale, mod, nearestWithPitchClass } from "../theory/theory.js";
import type { Rng } from "../theory/rng.js";
import type { BarContext } from "./parts.js";
import { velocityScale } from "./parts.js";
import { CHANNELS, type NoteEvent } from "./types.js";

/** What a section does with a round (see corpus `Section.round`). */
export type RoundPlan = NonNullable<StyleCorpus["forms"][number]["sections"][number]["round"]>;

/** A note of the tune, in beats from its start. */
interface TuneNote {
  t: number;
  d: number;
  deg: number;
  v: number;
  g?: "slide" | "swell" | "accent" | "choke";
}

/** How much longer than written a note may ring while the one after it is still unknown. */
const RING = 2;

export class Tune {
  readonly notes: readonly TuneNote[];
  /** For each note, how many arrive before it. */
  readonly arrival: readonly number[];
  readonly phraseBeats: number;
  readonly beats: number;

  constructor(round: Round, beatsPerBar: number) {
    this.phraseBeats = round.phraseBars * beatsPerBar;
    this.beats = round.phrases.length * this.phraseBeats;
    this.notes = round.phrases.flatMap((p, i) => p.map(({ t, g, ...n }) => ({ ...n, t: t + i * this.phraseBeats, ...(g && { g }) })));
    this.arrival = arrivals(this.notes, this.beats);
  }

  /** How many notes are known at a share of the tune: at least one, unless the share is 0. */
  known(share: number): number {
    return share <= 0 ? 0 : Math.max(1, Math.round(Math.min(1, share) * this.notes.length));
  }

  /** The known note that sounds after note `i`, in beats from it. */
  private gapAfter(i: number, known: number): number {
    const n = this.notes.length;
    for (let k = 1; k <= n; k++) {
      const j = (i + k) % n;
      if (this.arrival[j]! < known) return mod(this.notes[j]!.t - this.notes[i]!.t, this.beats) || this.beats;
    }
    return this.beats;
  }

  /** The notes starting in `[from, to)` beats of the tune (within one pass of it) that are known at `share(beat)`. */
  between(from: number, to: number, share: (beat: number) => number): TuneNote[] {
    const out: TuneNote[] = [];
    this.notes.forEach((n, i) => {
      if (n.t < from - 1e-9 || n.t >= to - 1e-9) return;
      const known = this.known(share(n.t));
      if (this.arrival[i]! >= known) return;
      // Alone, a note rings on into the silence where the next one will be.
      const d = Math.max(n.d, Math.min(this.gapAfter(i, known), n.d * RING));
      out.push({ ...n, d });
    });
    return out;
  }
}

/**
 * The order a tune's notes arrive in: the strongest of its first phrase, then always the one farthest in time from
 * those already there (the tune is a loop), long and loud notes before passing ones.
 */
export function arrivals(notes: readonly TuneNote[], beats: number): number[] {
  const weight = notes.map((n) => Math.sqrt(n.d * n.v));
  const order: number[] = [];
  const near = notes.map(() => Infinity);
  const rank = notes.map(() => -1);
  while (order.length < notes.length) {
    let best = -1;
    let score = -1;
    notes.forEach((n, i) => {
      if (rank[i]! >= 0) return;
      // Nothing is there yet: the tune's own opening leads.
      const s = order.length ? near[i]! * weight[i]! : weight[i]! * (n.t < beats / 4 ? 1 : 0.5);
      if (s > score + 1e-9) [best, score] = [i, s];
    });
    rank[best] = order.length;
    order.push(best);
    notes.forEach((n, i) => {
      const d = mod(n.t - notes[best]!.t, beats);
      near[i] = Math.min(near[i]!, d, beats - d);
    });
  }
  return rank;
}

/** The parts that are voices of the round, in the order they come in on this track. */
export function castVoices(parts: readonly Part[], rng: Rng): string[] {
  return rng.shuffle(parts.filter((p) => p.voice).map((p) => p.id));
}

/** The voices singing in a bar of a section: all it asks for, or one more each phrase if they come in one by one. */
export function voicesAt(plan: RoundPlan | undefined, cast: readonly string[], barInSection: number, phraseBars: number): string[] {
  if (!plan) return [];
  const entered = plan.oneByOne ? Math.floor(barInSection / phraseBars) + 1 : cast.length;
  return cast.slice(0, Math.min(plan.voices, entered));
}

/** The share of the tune a section knows at a beat of it: moving from its first to its last. */
export function shareAt(plan: RoundPlan, beat: number, sectionBeats: number): number {
  const { from, to } = plan.known ?? { from: 1, to: 1 };
  return from + (to - from) * Math.min(1, beat / Math.max(1, sectionBeats - 1));
}

/** One bar of one voice: `voice` 0 leads, and each after it is a phrase behind. */
export function writeRound(ctx: BarContext, tune: Tune, plan: RoundPlan, voice: number, role: "lead" | "counter", range: PitchRange): NoteEvent[] {
  const sectionBeats = ctx.sectionBars * ctx.beatsPerBar;
  const tonic = nearestWithPitchClass(mod(ctx.tonic, 12), 12 * (ctx.instrument.octave + 1));
  const scale = modeScale(ctx.mode);
  const at = mod(ctx.barStart - voice * tune.phraseBeats, tune.beats);
  const lean = velocityScale(ctx.intensity, ctx.velocityFloor);
  return tune
    .between(at, at + ctx.beatsPerBar, (t) => shareAt(plan, ctx.barStart + t - at, sectionBeats))
    .map((n) => {
      const beat = n.t - at;
      const span = ctx.harmony.at(ctx.barStart + beat);
      return {
        beat,
        // The tune was written against its chords: no note rings into the next one.
        dur: Math.max(0.05, Math.min(n.d, span.end - ctx.barStart - beat) - 0.02),
        ch: CHANNELS[role],
        key: foldIntoRange(degreeToMidi(scale, n.deg, tonic), range[0], range[1]),
        vel: Math.max(1, Math.min(127, Math.round(n.v * lean * 127))),
        role,
        ...(n.g && { gesture: n.g }),
      };
    });
}
