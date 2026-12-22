/**
 * Bells rung in changes (see theory/changes.ts for the rules), and the music
 * that grows out of them.
 *
 * Everywhere else the arranger starts from a tune. Here nobody has one. Each
 * bell has one pitch and only ever trades places with a neighbour, and the
 * rest of the band listens to what comes of it:
 *
 *   - The bell that leads a bar strikes first in both its rows. Sung as a long
 *     note, the leads are a melody at a twelfth of the speed of the bells, and
 *     it is itself a row of the other bells between two notes of the treble.
 *   - The bell lying last does so from the second row of one bar to the first
 *     of the next. Sung, it is a second voice that moves half a bar after the
 *     first: a chain of suspensions that nobody wrote.
 *   - The chords are the style's, but the bells choose the way through them:
 *     from each chord to one the author let follow it, whichever holds what
 *     the two voices are singing.
 */
import type { Progression, Ring, StyleCorpus } from "../corpus/schema.js";
import type { PitchRange } from "../corpus/sound.js";
import { type Call, type Row, type Touch, compose, leadsOf, rounds } from "../theory/changes.js";
import type { Rng } from "../theory/rng.js";
import { type ModeName, chordIntervals, chordScale, degreeToMidi, foldIntoRange, mod, modeScale, nearestWithPitchClass, parseRoman } from "../theory/theory.js";
import { type BarContext, velocityScale } from "./parts.js";
import { CHANNELS, type NoteEvent, type RingingInfo } from "./types.js";

/** What a section asks of the bells (see corpus `Section.ringing`). */
export type RingingPlan = NonNullable<StyleCorpus["forms"][number]["sections"][number]["ringing"]>;

/** A bar of ringing: a row at handstroke and one at backstroke. */
export interface BellBar {
  ring: Ring;
  /** Cover included. */
  rows: [Row, Row];
  /** Which bell leads both rows, and which lies last (the cover aside) in the second. Undefined in rounds. */
  leads?: number;
  behind?: number;
  info: RingingInfo;
}

/** A row lasts this many beats, and two rows and a breath are a bar. */
export const rowBeats = (beatsPerBar: number): number => Math.floor(beatsPerBar / 2);

const factorial = (n: number): number => (n <= 1 ? 1 : n * factorial(n - 1));

/** The runs of consecutive sections that change on one ring: each is one touch. */
export function touches(sections: readonly { bars: number; ringing?: RingingPlan | undefined }[]): { ring: string; first: number; count: number; bars: number }[] {
  const out: { ring: string; first: number; count: number; bars: number }[] = [];
  sections.forEach((s, i) => {
    if (!s.ringing?.changes) return;
    const last = out[out.length - 1];
    if (last && last.first + last.count === i && last.ring === s.ringing.ring) {
      last.count++;
      last.bars += s.bars;
    } else out.push({ ring: s.ringing.ring, first: i, count: 1, bars: s.bars });
  });
  return out;
}

/** What the bells do in every bar of a piece; undefined where they are silent. */
export function planRinging(corpus: Pick<StyleCorpus, "rings" | "methods">, sections: readonly { bars: number; ringing?: RingingPlan | undefined }[], rng: Rng): (BellBar | undefined)[] {
  const rung = new Map<number, BellBar[]>();
  for (const t of touches(sections)) {
    const ring = ringOf(corpus, t.ring);
    const draw = rng.fork(`touch:${t.first}`);
    const chosen = draw.pick(ring.methods);
    const method = corpus.methods!.find((m) => m.id === chosen)!;
    const lead = leadsOf(method).get("plain")!.length;
    // As written, a touch fills its sections. A set stretches them to whole phrases: ring the longest that fits, and stand.
    let touch: Touch | undefined;
    for (let n = Math.floor((2 * t.bars) / lead); n > 0 && !touch; n--) touch = compose(method, n, draw);
    if (!touch) throw new Error(`${method.name}: no touch of ${2 * t.bars} rows comes round`);
    const bars: BellBar[] = [];
    const every = touch.rows.map((row) => (ring.cover ? [...row, method.bells] : [...row]));
    for (let b = 0; 2 * b < every.length; b++) {
      const back = touch.rows[2 * b + 1]!;
      const call: Call | undefined = (2 * b + 2) % lead === 0 ? touch.calls[(2 * b + 2) / lead - 1] : undefined;
      const rows: [number[], number[]] = [every[2 * b]!, every[2 * b + 1]!];
      bars.push({
        ring,
        rows,
        leads: back[0]!,
        behind: back[method.bells - 1]!,
        info: {
          bells: ring.steps.length,
          cover: ring.cover === true,
          rows,
          method: method.name,
          rung: 2 * b + 2,
          of: every.length,
          touch: every,
          ...(touch.rows.length === factorial(method.bells) && { extent: true }),
          ...(call !== undefined && call !== "plain" && { call }),
        },
      });
    }
    bars.push(...atRest(ring, t.bars - bars.length, undefined, bars[0]!.info));
    let at = 0;
    for (let i = t.first; i < t.first + t.count; i++) {
      rung.set(i, bars.slice(at, at + sections[i]!.bars));
      at += sections[i]!.bars;
    }
  }
  return sections.flatMap((s, i): (BellBar | undefined)[] => {
    if (!s.ringing) return Array<undefined>(s.bars).fill(undefined);
    const bars = rung.get(i) ?? atRest(ringOf(corpus, s.ringing.ring), s.bars, rung.get(i + 1)?.[0]?.info, rung.get(i - 1)?.[0]?.info);
    return s.ringing.muffled ? bars.map((b) => ({ ...b, info: { ...b.info, muffled: true } })) : bars;
  });
}

function ringOf(corpus: Pick<StyleCorpus, "rings">, id: string): Ring {
  const ring = corpus.rings?.find((r) => r.id === id);
  if (!ring) throw new Error(`unknown ring "${id}"`);
  return ring;
}

/** Bars of rounds, before the touch `next` or after `last`. */
function atRest(ring: Ring, bars: number, next?: RingingInfo, last?: RingingInfo): BellBar[] {
  const row = rounds(ring.steps.length);
  const about = [next, last].find((t) => t?.bells === row.length);
  const info: RingingInfo = {
    bells: row.length,
    cover: ring.cover === true,
    rows: [row, [...row]],
    rung: 0,
    of: 0,
    ...(about?.touch && { method: about.method!, touch: about.touch, home: about === last }),
  };
  return Array.from({ length: bars }, () => ({ ring, rows: info.rows, info }));
}

// ---------------------------------------------------------------------------
// Harmony
// ---------------------------------------------------------------------------

/** How badly a held note sits on a chord: at rest on its third or fifth, sore a semitone above one of its notes. */
function strain(pc: number, symbol: string): number {
  const chord = parseRoman(symbol);
  const over = mod(pc - chord.root, 12);
  const tones = chordIntervals(chord);
  if (over === chord.third) return 0;
  if (over === chord.fifth) return 0.15;
  if (over === 0) return 0.35;
  if (over === chord.seventh) return 0.3;
  if (tones.includes(over)) return 0.4;
  return tones.includes(mod(over - 1, 12)) ? 4 : tones.includes(mod(over + 1, 12)) ? 2.2 : 1.2;
}

/** What it costs to stay on a chord, to turn straight back to the one before it, or to go to one the author never put after it. */
const STAY = 1.3;
const TURN = 0.9;
const LEAP = 3;
/** What it costs to open anywhere but on a progression's first chord, where the music turns to a new one in mid-touch. */
const OPENING = 3;
/** How much of the choice is chance. */
const WHIM = 0.8;

/**
 * The chords under a section of changes: a walk through `written`, from each
 * chord to one that follows it somewhere in there, chosen (as a whole, by
 * least strain) for what the voices sing in each bar. `from` is the chord
 * before the section and `to` the one after it, where they are known; `turns`
 * where the section before had another progression.
 */
export function walkChords(written: Progression, bars: readonly BellBar[], mode: ModeName, beatsPerBar: number, rng: Rng, from?: string, to?: string, turns = false): Progression {
  const symbols = [...new Set(written.chords.map((c) => c.symbol))];
  const follows = new Set(written.chords.map((c, i) => `${c.symbol}>${written.chords[(i + 1) % written.chords.length]!.symbol}`));
  const move = (a: string, b: string): number => (follows.has(`${a}>${b}`) ? 0 : a === b ? STAY : LEAP);
  const scale = modeScale(mode);
  const pitch = (b: BellBar, bell: number | undefined) => (bell === undefined ? undefined : mod(degreeToMidi(scale, b.ring.steps[bell]!, 0), 12));
  const span = Math.max(1, Math.round(written.chords[0]!.beats / beatsPerBar));
  const steps = Math.ceil(bars.length / span);
  const cost = (k: number, symbol: string): number => {
    let sum = rng.float(0, WHIM);
    for (let i = k * span; i < Math.min(bars.length, (k + 1) * span); i++) {
      const b = bars[i]!;
      // The second voice crosses the barline: it is still on the last bar's bell when the chord arrives.
      for (const [pc, weight] of [[pitch(b, b.leads), 1], [pitch(b, b.behind), 0.45], [i > 0 ? pitch(bars[i - 1]!, bars[i - 1]!.behind) : undefined, 0.35]] as const) {
        if (pc !== undefined) sum += weight * strain(pc, symbol);
      }
    }
    return sum;
  };
  // The state is the last two chords, so that going back where one just came from can be told from going on.
  const all = symbols.map((_, j) => j);
  const turn = (a: number, b: number): number => (a === b ? TURN : 0);
  const pair = (i: number, j: number): number => i * symbols.length + j;
  const first = symbols.map((s, j) => cost(0, s) + (turns ? (j ? OPENING : 0) : from === undefined ? 0 : move(from, s)));
  let best = all.flatMap(() => first);
  const came: number[][] = [];
  for (let k = 1; k < steps; k++) {
    const here = symbols.map((s) => cost(k, s));
    const won: number[] = [];
    const next: number[] = [];
    for (const i of all) {
      for (const j of all) {
        const ways = all.map((h) => best[pair(h, i)]! + (k > 1 && h !== i ? turn(h, j) : 0));
        const h = ways.indexOf(Math.min(...ways));
        won.push(h);
        next.push(ways[h]! + move(symbols[i]!, symbols[j]!) + here[j]!);
      }
    }
    came.push(won);
    best = next;
  }
  const ends = best.map((x, s) => x + (to === undefined ? 0 : move(symbols[s % symbols.length]!, to)));
  let at = ends.indexOf(Math.min(...ends));
  const path = [at % symbols.length];
  for (let k = came.length - 1; k >= 0; k--) {
    const i = Math.floor(at / symbols.length);
    path.unshift(i);
    at = pair(came[k]![at]!, i);
  }
  return { ...written, chords: path.map((i) => ({ symbol: symbols[i]!, beats: span * beatsPerBar })) };
}

/** Rounds stay on the chord the progression starts from. */
export function homeChord(written: Progression, beatsPerBar: number): Progression {
  return { ...written, chords: [{ symbol: written.chords[0]!.symbol, beats: beatsPerBar }] };
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

/** How far round the circle the ringers stand from the middle. */
const CIRCLE = 0.8;
/** How hard a bell is struck at handstroke, at backstroke, and through leather. */
const HAND = 0.76;
const BACK = 0.7;
const MUFFLED = 0.3;

const vel = (v: number, ctx: BarContext): number => Math.max(1, Math.min(127, Math.round(v * velocityScale(ctx.intensity, ctx.velocityFloor) * 127)));

const tonicNear = (ctx: BarContext): number => nearestWithPitchClass(mod(ctx.tonic, 12), 12 * (ctx.instrument.octave + 1));

/** A bar of bells. Each rings until its own next blow, when the clapper would stop it anyway. */
export function writeBells(ctx: BarContext, bars: readonly (BellBar | undefined)[], at: number): NoteEvent[] {
  const bar = bars[at]!;
  const { steps, cover } = bar.ring;
  const n = steps.length;
  const row = rowBeats(ctx.beatsPerBar);
  const blow = row / n;
  const scale = modeScale(ctx.mode);
  const tonic = tonicNear(ctx);
  const next = bars[at + 1]?.ring === bar.ring ? bars[at + 1]!.rows[0] : undefined;
  return bar.rows.flatMap((bells, r) =>
    bells.map((bell, place): NoteEvent => {
      const beat = r * row + place * blow;
      const again = r === 0 ? row + bar.rows[1].indexOf(bell) * blow : next ? ctx.beatsPerBar + next.indexOf(bell) * blow : beat + 2 * row;
      const touch = r === 0 ? HAND : bar.info.muffled ? MUFFLED : BACK;
      // The lead and the cover frame the row.
      const lean = place === 0 ? 1.08 : cover && place === n - 1 ? 1.05 : 1;
      return {
        beat,
        dur: again - beat,
        ch: CHANNELS.arp,
        key: degreeToMidi(scale, steps[bell]!, tonic),
        vel: vel(touch * lean, ctx),
        role: "arp",
        pan: stand(bell, n),
      };
    }),
  );
}

/** Where a bell's ringer stands: the treble on the left, the tenor on the right. */
const stand = (bell: number, bells: number): number => CIRCLE * ((2 * bell) / (bells - 1) - 1);

/** The bell everyone else changed over, once more, under the last chord. */
export function writeTenor(ctx: BarContext, bar: BellBar, dur: number): NoteEvent {
  const n = bar.ring.steps.length;
  return { beat: 0, dur, ch: CHANNELS.arp, key: degreeToMidi(modeScale(ctx.mode), bar.ring.steps[n - 1]!, tonicNear(ctx)), vel: vel(HAND, ctx), role: "arp", pan: stand(n - 1, n) };
}

/** Octaves to move the whole ring by so that it lies in a singer's range, nearest the middle: the tune keeps its shape. */
function transposition(keys: readonly number[], [low, high]: PitchRange): number {
  const middle = (Math.min(...keys) + Math.max(...keys)) / 2;
  let best = 0;
  let far = Infinity;
  for (let shift = -48; shift <= 48; shift += 12) {
    const out = keys.filter((k) => k + shift < low || k + shift > high).length;
    const d = out * 100 + Math.abs(middle + shift - (low + high) / 2);
    if (d < far) [far, best] = [d, shift];
  }
  return best;
}

/** One bar of a voice that sings the changes: the lead has the bell that leads, the counter the one lying last. Silent in rounds. */
export function singChanges(ctx: BarContext, bars: readonly (BellBar | undefined)[], at: number, role: "lead" | "counter", range: PitchRange): NoteEvent[] {
  const bar = bars[at]!;
  if (bar.leads === undefined || bar.behind === undefined) return [];
  const scale = modeScale(ctx.mode);
  const steps = bar.ring.steps;
  const working = steps.slice(0, steps.length - (bar.ring.cover ? 1 : 0)).map((s) => degreeToMidi(scale, s, 60 + mod(ctx.tonic, 12)));
  const shift = transposition(working, range);
  const key = (step: number) => foldIntoRange(degreeToMidi(scale, step, 60 + mod(ctx.tonic, 12)) + shift, range[0], range[1]);
  const row = rowBeats(ctx.beatsPerBar);
  const breath = ctx.beatsPerBar - 2 * row;
  const note = (beat: number, dur: number, step: number, v: number): NoteEvent => ({ beat, dur, ch: CHANNELS[role], key: key(step), vel: vel(v, ctx), role });
  const following = (i: number) => (bars[i]?.ring === bar.ring ? bars[i] : undefined);
  if (role === "counter") {
    if (following(at - 1)?.behind === bar.behind) return [];
    // Held until another bell gets to the back.
    let until = at + 1;
    while (following(until)?.behind === bar.behind) until++;
    return [note(row, (until - at) * ctx.beatsPerBar - 0.1, steps[bar.behind]!, 0.6)];
  }
  const here = steps[bar.leads]!;
  const to = following(at + 1)?.leads;
  const next = to === undefined ? here : steps[to]!;
  // While the bells breathe, the voice may walk: into the next note, from the side it is coming from.
  const pass = next - Math.sign(next - here);
  const span = ctx.harmony.at(ctx.barStart + 2 * row);
  const inside = chordScale(ctx.mode, span.chord).some((i) => mod(ctx.tonic + span.chord.root + i, 12) === mod(key(pass), 12));
  const walks = breath > 0 && Math.abs(next - here) > 1 && inside && ctx.rng.chance(0.2 + 0.6 * ctx.intensity);
  if (!walks) return [note(0, ctx.beatsPerBar - 0.3, here, 0.7)];
  return [note(0, 2 * row, here, 0.7), note(2 * row, breath, pass, 0.56)];
}
