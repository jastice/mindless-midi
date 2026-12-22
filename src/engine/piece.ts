/**
 * A piece: one style, one key and tempo, one form, a few minutes long.
 * Planning happens up front (cheap); notes are rendered lazily bar by bar.
 */
import type { CompPattern, DrumPattern, Instrument, Motif, Part, Progression, Role, StyleBundle, StyleCorpus } from "../corpus/schema.js";
import { melodicRange, pitchRange } from "../corpus/sound.js";
import { Rng } from "../theory/rng.js";
import { MODES, type ModeName, foldIntoRange, keyLabel, mod, parseRoman, pitchClass } from "../theory/theory.js";
import { bendRangeControls, gestureControls, gestureCurve } from "./gestures.js";
import { DEFAULT_RATES, type Grid, type GridPart, PHRASE_BARS, type Turn, mixBars, planGrid } from "./grid.js";
import { Harmony } from "./harmony.js";
import { type MovePart, MovePlan } from "./moves.js";
import {
  type BarContext,
  composePhrase,
  evolveLanes,
  evolveMotif,
  hasCymbals,
  holdChord,
  newMemory,
  type PartMemory,
  type PhraseNote,
  writeChords,
  writeDrums,
  writeMelody,
  writeOstinato,
  writeRoll,
} from "./parts.js";
import { type BellBar, type RingingPlan, homeChord, planRinging, singChanges, walkChords, writeBells, writeTenor } from "./ringing.js";
import { type RoundPlan, Tune, castVoices, shareAt, voicesAt, writeRound } from "./round.js";
import { type Bar, type BarInfo, CHANNELS, type ControlEvent, type NoteEvent } from "./types.js";

export interface PieceOptions {
  minSeconds: number;
  maxSeconds: number;
  /** How notes are played. Omitted: velocity as written by the default floor, no gestures. */
  expression?: Expression;
  /** Play at this tempo and in this key instead of drawing them (the draws still happen, so the rest of the piece is unchanged). */
  fixed?: { bpm: number; tonic: number; mode?: ModeName };
  /**
   * "set": a track in a DJ set. No ending chord, no gap, no ritardando and no
   * transposing on later passes (a track is in one key); sections are padded to
   * a multiple of 4 bars and the last one so the piece is whole 8-bar phrases.
   * A style with parts mixes itself in and out in its arrangement grid.
   */
  frame?: "piece" | "set";
  /** Added to every section's intensity (clamped to 0..1), to play the same form hotter or cooler. */
  lift?: number;
}

/**
 * Performance the arranger adds on top of the notes. None of it changes which
 * notes are written or draws from their random streams, so a seed gives the
 * same piece with or without it.
 */
export interface Expression {
  /** Share of written velocity the quietest section plays at (default 0.62). Lower leaves more dynamic range. */
  velocityFloor?: number;
  /** Write slides, swells, accents and chokes, and their pitch bend and CC11 events. */
  gestures?: boolean;
}

export const DEFAULT_PIECE_OPTIONS: PieceOptions = { minSeconds: 150, maxSeconds: 330 };

interface Material {
  progression: Progression;
  motifs: Record<"lead" | "counter" | "arp" | "bass", Motif[]>;
  comping: Partial<Record<"pad" | "comp", CompPattern>>;
}

interface PlannedSection {
  index: number;
  label: string;
  bars: number;
  startBar: number;
  intensity: number;
  roles: Role[];
  hocket?: string;
  round?: RoundPlan;
  ringing?: RingingPlan;
  pass: number;
  transpose: number;
  material: Material;
  harmony: Harmony;
  grooves: DrumPattern[];
  fill: DrumPattern | undefined;
}

/** What a part plays in a section: its own pick from its pool, or the section's material for a part without a tag. */
interface PartMaterial {
  motifs: Motif[];
  comp: CompPattern | undefined;
  grooves: DrumPattern[];
  fill: DrumPattern | undefined;
}

/** Chance per phrase that a part's pattern takes one small step, where the style does not say. */
const DEFAULT_EVOLVE = 0.2;
/** Most a set's track cools going into the section before its last, where the next track is mixed in. */
export const TAIL_COOLING = 0.1;

/** A stretch of a piece: a section, or the ending. */
export interface Segment {
  label: string;
  /** First bar, counted from the start of the piece. */
  start: number;
  bars: number;
  /** The section's intensity, 0..1, lift included (the ending's is its last section's). */
  intensity: number;
}

const FRAME_LABELS = /^(intro|outro|ending|coda)/i;

export class Piece {
  readonly style: StyleBundle;
  readonly corpus: StyleCorpus;
  readonly seed: string;
  readonly index: number;
  readonly tonic: number;
  readonly mode: ModeName;
  readonly bpm: number;
  readonly sections: PlannedSection[];
  /** Section bars + ending bar + gap bar. */
  readonly totalBars: number;
  readonly formId: string;
  /** The form's area tag, if any (e.g. "lava caverns"). */
  readonly palette: string | undefined;

  private readonly rng: Rng;
  private readonly instruments = new Map<Role, Instrument>();
  private readonly overridden = new Set<Role>();
  private readonly memory: PartMemory = newMemory();
  private readonly bodyBars: number;
  private readonly beatGroups: readonly number[] | undefined;
  private readonly expression: Expression;
  private readonly set: boolean;
  /** The style's parts; undefined for a style without, which is one part per role. */
  private readonly parts: Part[] | undefined;
  /** Which parts play in each bar (see grid.ts), for a style with parts. */
  readonly grid: Grid | undefined;
  private readonly partMaterials = new Map<string, PartMaterial>();
  private readonly evolved = new Map<string, unknown>();
  /** The low end: parts whose patterns keep their place. */
  private readonly steady = new Set<string>();
  /** Parts whose patch slides or accents, so their notes take gestures like a line's. */
  private readonly glides = new Set<string>();
  /** The style's rounds by id, and the parts that sing them in the order this track has them come in. */
  private readonly tunes = new Map<string, Tune>();
  private cast: string[] = [];
  /** What the bells ring in each bar (see ringing.ts), for a form with sections that ring. */
  private bells: (BellBar | undefined)[] = [];
  /** Sweeps, builds and stutters, for a style with parts and `moves`. */
  private moves: MovePlan | undefined;

  constructor(
    style: StyleBundle,
    seed: string,
    index: number,
    opts: PieceOptions = DEFAULT_PIECE_OPTIONS,
    /** The form this style used last time, to avoid back-to-back repeats. */
    previousForm?: string,
  ) {
    this.style = style;
    this.corpus = style.corpus;
    this.seed = seed;
    this.index = index;
    this.rng = new Rng(seed);
    this.expression = opts.expression ?? {};
    this.set = opts.frame === "set";
    const c = this.corpus;
    this.beatGroups = c.compound ? Array(c.beatsPerBar / 1.5).fill(1.5) : c.beatGroups;
    this.parts = c.parts?.length ? c.parts : undefined;
    for (const inst of c.instruments) this.instruments.set(inst.role, inst);

    const plan = this.rng.fork("plan");
    const styleKey = plan.pick(c.keys);
    const styleBpm = plan.float(c.tempo.min, c.tempo.max);
    const fresh = c.forms.filter((f) => f.id !== previousForm);
    const form = plan.pick(fresh.length ? fresh : c.forms);
    this.formId = form.id;
    this.palette = form.palette;
    // Forms can define an "area" with its own keys, tempo and instruments.
    // (A separate stream, so pieces from forms without overrides keep their seeds.)
    const area = this.rng.fork("area");
    const key = form.keys?.length ? area.pick(form.keys) : styleKey;
    const fixed = opts.fixed;
    this.tonic = fixed ? mod(fixed.tonic, 12) : pitchClass(key.tonic);
    this.mode = fixed?.mode ?? (key.mode as ModeName);
    const bpm = Math.round(form.tempo ? area.float(form.tempo.min, form.tempo.max) : styleBpm);
    this.bpm = fixed ? fixed.bpm : bpm;
    for (const inst of form.instruments ?? []) {
      this.instruments.set(inst.role, inst);
      this.overridden.add(inst.role);
    }

    // How many passes through the body to hit the target duration.
    const barSec = (c.beatsPerBar * 60) / this.bpm;
    const head = leadingFrame(form.sections);
    const tail = trailingFrame(form.sections);
    const body = form.sections.slice(head.length, form.sections.length - tail.length);
    const secOf = (ss: typeof body) => ss.reduce((a, s) => a + s.bars, 0) * barSec;
    const target = plan.float(opts.minSeconds, opts.maxSeconds);
    let passes = 1;
    // Changes are rung once: a second pass would ring the same rows again.
    const rings = form.sections.some((s) => s.ringing);
    if (body.length && !rings) {
      while (passes < 12 && secOf(head) + secOf(tail) + secOf(body) * (passes + 1) <= target) passes++;
      while (passes < 12 && secOf(head) + secOf(tail) + secOf(body) * passes < opts.minSeconds) passes++;
    }

    // One set of material per section label so repeats are recognisable.
    const materials = new Map<string, Material>();
    const usedProgressions = new Set<string>();
    const materialFor = (label: string, progressionId: string | undefined): Material => {
      let m = materials.get(label);
      if (!m) {
        m = this.pickMaterial(plan.fork(`material:${label}`), usedProgressions, progressionId);
        materials.set(label, m);
      }
      return m;
    };

    const sections: PlannedSection[] = [];
    let bar = 0;
    let transpose = 0;
    const push = (s: (typeof body)[number], pass: number, vary: Rng, hold = false) => {
      let roles = [...s.roles];
      let intensity = s.intensity;
      if (pass > 0 && !FRAME_LABELS.test(s.label)) {
        roles = this.varyRoles(roles, vary, s.hocket);
        intensity = clamp01(intensity + vary.float(-0.08, 0.12));
      }
      if (opts.lift) intensity = clamp01(intensity + opts.lift);
      // A set mixes out of a track's body: the section before its last stays near the one before it, and the mix does the cooling.
      const before = sections[sections.length - 1];
      if (hold && before) intensity = Math.max(intensity, before.intensity - TAIL_COOLING);
      const bars = this.set ? Math.ceil(s.bars / 4) * 4 : s.bars;
      const material = materialFor(s.label, s.progression);
      const harmony = new Harmony(material.progression, bars * c.beatsPerBar);
      const grooveRng = vary.fork("groove");
      const grooves = this.inPalette(this.untagged(c.drums).filter((d) => d.kind === "groove"));
      const byFit = grooveRng.shuffle(grooves).sort((a, b) => Math.abs(a.intensity - intensity) - Math.abs(b.intensity - intensity));
      const fills = this.inPalette(this.untagged(c.drums).filter((d) => d.kind === "fill"));
      sections.push({
        index: sections.length,
        label: s.label,
        bars,
        startBar: bar,
        intensity,
        roles,
        hocket: s.hocket,
        round: s.round,
        ringing: s.ringing,
        pass,
        transpose,
        material,
        harmony,
        grooves: byFit.slice(0, 2),
        fill: fills.length ? grooveRng.weighted(fills, (f) => 1 / (0.15 + Math.abs(f.intensity - intensity))) : undefined,
      });
      bar += bars;
    };
    // Only a set's track with parts hands over in an overlap (see set.ts).
    const holdsTail = this.set && c.parts !== undefined && tail.length === 0;
    for (const s of head) push(s, 0, plan.fork(`head:${s.label}`));
    for (let p = 0; p < passes; p++) {
      const vary = plan.fork(`pass:${p}`);
      if (p > 0 && vary.chance(0.22)) {
        const step = vary.pick([2, -2, 5, -3, 1]);
        if (!this.set) transpose += step;
      }
      for (const [i, s] of body.entries()) push(s, p, vary.fork(`${s.label}:${sections.length}`), holdsTail && p === passes - 1 && i === body.length - 2);
    }
    for (const s of tail) push(s, 0, plan.fork(`tail:${s.label}`));
    const last = sections[sections.length - 1]!;
    if (this.set && bar % 8) {
      last.bars += 8 - (bar % 8);
      last.harmony = new Harmony(last.material.progression, last.bars * c.beatsPerBar);
      bar = last.startBar + last.bars;
    }
    if (rings) this.ring(sections);
    this.sections = sections;
    this.bodyBars = bar;
    this.totalBars = this.set ? bar : bar + 2;
    if (this.parts) this.grid = this.planParts(this.parts, bar);
  }

  /** Compose what the bells ring, and lay each ringing section's chords under it. */
  private ring(sections: PlannedSection[]): void {
    const c = this.corpus;
    const rng = this.rng.fork("ringing");
    this.bells = planRinging(c, sections, rng);
    let before: string | undefined;
    sections.forEach((s, i) => {
      if (!s.ringing) return void (before = undefined);
      const written = s.material.progression;
      const after = sections[i + 1];
      const turns = before !== undefined && sections[i - 1]!.material.progression.id !== written.id;
      const to = after?.ringing && !after.ringing.changes ? after.material.progression.chords[0]!.symbol : undefined;
      const bars = this.bells.slice(s.startBar, s.startBar + s.bars) as BellBar[];
      const chords = s.ringing.changes ? walkChords(written, bars, this.mode, c.beatsPerBar, rng.fork(`chords:${i}`), before, to, turns) : homeChord(written, c.beatsPerBar);
      s.harmony = new Harmony(chords, s.bars * c.beatsPerBar);
      before = chords.chords[chords.chords.length - 1]!.symbol;
    });
  }

  /** The arrangement grid for a style with parts, from its own random stream. */
  private planParts(parts: Part[], bars: number): Grid {
    const c = this.corpus;
    const kick = parts.find((p) => p.role === "drums" && p.lanes?.includes("kick"));
    const bass = parts.find((p) => p.role === "bass");
    for (const p of [kick, bass]) if (p) this.steady.add(p.id);
    for (const r of c.rounds ?? []) this.tunes.set(r.id, new Tune(r, c.beatsPerBar));
    if (this.tunes.size) this.cast = castVoices(parts, this.rng.fork("voices"));
    const list: GridPart[] = [];
    const moving: MovePart[] = [];
    for (const p of parts) {
      const inst = this.instruments.get(p.role);
      // The sections say when a voice sings, so the grid is planned without them and they join it below.
      if (!inst || p.voice) continue;
      const patch = c.patches?.find((x) => x.id === (p.patch ?? inst.patch));
      const lively = p.role !== "drums" && patch !== undefined && (patch.glide !== undefined || patch.accent !== undefined);
      if (lively) this.glides.add(p.id);
      const roll = p.roll === true;
      list.push({
        id: p.id,
        role: p.role,
        enters: p.enters ?? 0,
        ...(p === kick && { anchor: "kick" as const }),
        ...(p === bass && { anchor: "bass" as const }),
        ...(p.role === "drums" && p !== kick && !roll && { rests: true }),
        ...(roll && { roll: true }),
        ...(p.group !== undefined && { group: p.group }),
      });
      moving.push({
        id: p.id,
        role: p.role,
        ...((p === kick || p === bass || roll) && { fixed: true }),
        ...(p.role !== "drums" && patch?.filter.type === "low" && { cutoff: patch.filter.cutoff }),
        ...(lively && { lively: true }),
      });
    }
    const mix = this.set ? mixBars(bars) : 0;
    // Builds and moves draw from streams of their own, made only for a style that asks for them.
    const builds = c.moves && { chance: c.moves.build, long: c.moves.long, rng: this.rng.fork("builds") };
    const grid = planGrid(list, this.sections, c.arrangement ?? DEFAULT_RATES, this.rng.fork("grid"), mix, builds);
    if (this.cast.length) this.addVoices(grid, parts);
    if (c.moves) this.moves = new MovePlan(grid, this.sections, moving, c.moves, this.rng.fork("moves"), c.beatsPerBar, mix);
    return grid;
  }

  /** The voices of each section's round, added to the grid's bars in the order the style declares its parts. */
  private addVoices(grid: Grid, parts: Part[]): void {
    for (const s of this.sections) {
      const round = this.corpus.rounds?.find((r) => r.id === s.round?.id);
      if (!round) continue;
      for (let b = 0; b < s.bars; b++) {
        const singing = voicesAt(s.round, this.cast, b, round.phraseBars);
        const on = grid.parts[s.startBar + b]!;
        grid.parts[s.startBar + b] = parts.filter((p) => on.includes(p.id) || singing.includes(p.id)).map((p) => p.id);
      }
    }
  }

  /** One voice of the section's round for a bar. */
  private sing(part: Part, ctx: BarContext, plan: RoundPlan | undefined): NoteEvent[] {
    const tune = plan && this.tunes.get(plan.id);
    if (!tune || (part.role !== "lead" && part.role !== "counter")) return [];
    const range = melodicRange(part.role, ctx.instrument.octave, this.corpus.melody);
    const out = writeRound(ctx, tune, plan, this.cast.indexOf(part.id), part.role, range);
    for (const n of out) n.part = part.id;
    return out;
  }

  /** Material a part without a tag may use: with parts, everything not tagged for another. (Without parts nothing is tagged.) */
  private untagged<T extends { material?: string | undefined }>(items: T[]): T[] {
    return this.parts ? items.filter((x) => x.material === undefined) : items;
  }

  get keyName(): string {
    return keyLabel(this.tonic, this.mode);
  }

  /** The chunks a listener can jump between: each section, then the ending (its last bar and the gap) unless the piece is a set's track. */
  get segments(): Segment[] {
    const sections = this.sections.map((s) => ({ label: s.label, start: s.startBar, bars: s.bars, intensity: s.intensity }));
    return this.set ? sections : [...sections, { label: "ending", start: this.bodyBars, bars: this.totalBars - this.bodyBars, intensity: sections[sections.length - 1]?.intensity ?? 0.3 }];
  }

  get seconds(): number {
    return (this.totalBars * this.corpus.beatsPerBar * 60) / this.bpm;
  }

  private pickMaterial(rng: Rng, used: Set<string>, progressionId: string | undefined): Material {
    const c = this.corpus;
    const progressions = this.inPalette(c.progressions);
    const fresh = progressions.filter((p) => !used.has(p.id));
    const bound = c.progressions.find((p) => p.id === progressionId);
    const progression = bound ?? rng.pick(fresh.length ? fresh : progressions);
    used.add(progression.id);
    const allMotifs = this.untagged(c.motifs);
    const allComping = this.untagged(c.comping);
    const motifsFor = (role: Motif["role"], n: number) =>
      rng.shuffle(this.inPalette(allMotifs.filter((m) => m.role === role))).slice(0, n);
    let counter = motifsFor("counter", 2);
    const lead = motifsFor("lead", 2);
    if (!counter.length) {
      counter = rng.shuffle(this.inPalette(allMotifs.filter((m) => m.role === "lead")).filter((m) => !lead.includes(m))).slice(0, 2);
    }
    if (!counter.length) counter = lead.slice().reverse();
    const pickComp = (role: CompPattern["role"]) => {
      const options = this.inPalette(allComping.filter((p) => p.role === role));
      return options.length ? rng.pick(options) : undefined;
    };
    return {
      progression,
      motifs: { lead, counter, arp: motifsFor("arp", 2), bass: motifsFor("bass", 2) },
      comping: { pad: pickComp("pad") ?? pickComp("comp"), comp: pickComp("comp") ?? pickComp("pad") },
    };
  }

  /**
   * Material for this piece's area: items tagged with the form's palette if
   * there are any, else untagged items, else anything.
   */
  private inPalette<T extends { palette?: string | undefined }>(items: T[]): T[] {
    if (this.palette !== undefined) {
      const tagged = items.filter((x) => x.palette === this.palette);
      if (tagged.length) return tagged;
    }
    const untagged = items.filter((x) => x.palette === undefined);
    return untagged.length ? untagged : items;
  }

  /** Small orchestration changes on repeats so passes don't sound identical. */
  private varyRoles(roles: Role[], rng: Rng, hocket?: string): Role[] {
    const out = roles.slice();
    const optional: Role[] = hocket ? ["pad", "comp"] : ["counter", "arp", "pad", "comp"];
    if (rng.chance(0.35)) {
      const droppable = out.filter((r) => optional.includes(r));
      if (droppable.length && out.length > 2) out.splice(out.indexOf(rng.pick(droppable)), 1);
    }
    if (rng.chance(0.3)) {
      const addable = optional.filter((r) => !out.includes(r) && this.instruments.has(r) && this.hasMaterial(r));
      if (addable.length) out.push(rng.pick(addable));
    }
    return out;
  }

  private hasMaterial(role: Role): boolean {
    const c = this.corpus;
    switch (role) {
      case "pad":
      case "comp":
        return c.comping.length > 0;
      case "drums":
        return c.drums.some((d) => d.kind === "groove");
      case "counter":
        return c.motifs.some((m) => m.role === "counter" || m.role === "lead");
      default:
        return c.motifs.some((m) => m.role === role);
    }
  }

  sectionAt(barInPiece: number): PlannedSection | undefined {
    return this.sections.find((s) => barInPiece >= s.startBar && barInPiece < s.startBar + s.bars);
  }

  /**
   * The notes and controls of a bar. Roles in `leaveOut` are written as usual
   * (so voicings and random streams are the same either way) and then dropped.
   */
  renderBar(barInPiece: number, globalIndex: number, leaveOut?: ReadonlySet<Role>, play?: readonly string[]): Bar {
    const c = this.corpus;
    const bpb = c.beatsPerBar;
    const notes: NoteEvent[] = [];
    const controls: ControlEvent[] = barInPiece === 0 ? this.setupControls() : [];
    const section = this.sectionAt(barInPiece);
    const last = this.sections[this.sections.length - 1]!;
    const info: BarInfo = {
      ...(c.compound && { compound: true }),
      pieceIndex: this.index,
      pieceSeed: this.seed,
      styleId: this.style.id,
      styleTitle: c.title,
      area: this.palette,
      keyName: keyLabel(this.tonic + (section ?? last).transpose, this.mode),
      tonic: mod(this.tonic + (section ?? last).transpose, 12),
      mode: this.mode,
      section: section?.label ?? (barInPiece === this.bodyBars ? "ending" : ""),
      sectionIndex: section?.index ?? this.sections.length,
      sectionCount: this.sections.length,
      barInSection: section ? barInPiece - section.startBar : 0,
      sectionBars: section?.bars ?? 1,
      barInPiece,
      pieceBars: this.totalBars,
      intensity: section?.intensity ?? 0.3,
      chords: [],
      gap: barInPiece > this.bodyBars,
    };

    if (section) {
      const barInSection = barInPiece - section.startBar;
      const barStart = barInSection * bpb;
      info.chords = section.harmony.between(barStart, barStart + bpb).map((s) => s.chord.symbol);
      const bells = this.bells[barInPiece];
      if (bells) info.ringing = bells.info;
      const rng = this.rng.fork(`bar:${barInPiece}`);
      const context = (stream: string, instrument: Instrument): BarContext => ({
        rng: rng.fork(stream),
        tonic: mod(this.tonic + section.transpose, 12),
        mode: this.mode,
        harmony: section.harmony,
        beatsPerBar: bpb,
        beatGroups: this.beatGroups,
        barStart,
        barInSection,
        sectionBars: section.bars,
        intensity: section.intensity,
        instrument,
        velocityFloor: this.expression.velocityFloor,
      });
      if (this.grid && this.parts) {
        // The grid says which parts are in; the section only shaped the grid.
        const grid = this.grid.parts[barInPiece] ?? [];
        // A set's transition says itself which parts play (`play`); each has its own stream, so its notes are the same either way.
        const on = play ? this.parts.filter((p) => play.includes(p.id)).map((p) => p.id) : grid;
        const thin = this.grid.thin[barInPiece];
        const turn = this.grid.turn[barInPiece];
        const build = this.grid.build?.[barInPiece];
        info.parts = on;
        if (thin) info.thin = thin;
        if (turn) info.turn = turn;
        if (build) info.build = build;
        const tune = section.round && this.tunes.get(section.round.id);
        if (tune) {
          const bars = tune.beats / bpb;
          info.round = {
            id: section.round!.id,
            known: tune.known(shareAt(section.round!, barStart + bpb - 1, section.bars * bpb)),
            of: tune.notes.length,
            at: this.cast.flatMap((id, k) => (on.includes(id) && !thin?.includes(id) ? [mod((barStart - k * tune.phraseBeats) / bpb, bars)] : [])),
            bars,
          };
        }
        for (const part of this.parts) {
          const instrument = this.instruments.get(part.role);
          if (!instrument || !on.includes(part.id) || thin?.includes(part.id)) continue;
          const ctx = context(`part:${part.id}`, part.octave === undefined ? instrument : { ...instrument, octave: part.octave });
          notes.push(...(part.roll ? this.roll(part, ctx, build) : part.voice ? this.sing(part, ctx, section.round) : this.renderPart(part, ctx, section, turn)));
        }
      } else {
        for (const role of section.roles) {
          // The arp writer supplies both halves of a hocket.
          if (section.hocket && role === "counter") continue;
          const instrument = this.instruments.get(role);
          if (!instrument) continue;
          notes.push(...this.renderRole(role, context(role, instrument), section));
        }
      }
    } else if (barInPiece === this.bodyBars) {
      info.chords = [this.finalChord()];
      notes.push(...this.renderEnding(last));
    }

    this.groove(notes, this.rng.fork(`feel:${barInPiece}`), section);
    const played = leaveOut?.size ? notes.filter((n) => !leaveOut.has(n.role)) : notes;
    if (this.expression.gestures) {
      this.gestures(notes, this.rng.fork(`gesture:${barInPiece}`), section, barInPiece);
      controls.push(...gestureControls(played));
    } else for (const n of notes) delete n.gesture;
    const out: Bar = { index: globalIndex, beats: bpb, bpm: this.ritardando(barInPiece, played), notes: played, controls, info };
    const moves = section && this.moves?.at(barInPiece);
    if (moves?.length) out.moves = moves;
    return out;
  }

  /** The roll part: a build's roll on its first lane, and nothing outside a build. */
  private roll(part: Part, ctx: BarContext, build: { bar: number; bars: number } | undefined): NoteEvent[] {
    const lane = part.lanes?.[0];
    if (!build || !lane) return [];
    const out = writeRoll(ctx, lane, build.bar, build.bars);
    for (const n of out) n.part = part.id;
    return out;
  }

  /** The chord a piece comes to rest on: the tonic, made major in a minor mode if the style ends with a Picardy third. */
  private finalChord(): string {
    return MODES[this.mode][2] === 4 || this.corpus.ending?.picardy ? "I" : "i";
  }

  /**
   * Tempo of a bar, slowing into the final chord if the style asks for it.
   * The last bar of the body eases from the piece's tempo down to the arrival
   * tempo (its notes are moved, in place, so the slowing is gradual rather than
   * a step at the barline: a bar has one tempo), and the final chord is held at
   * the arrival tempo. The silence after it is back in time.
   */
  private ritardando(barInPiece: number, notes: NoteEvent[]): number {
    const amount = this.corpus.ending?.ritardando ?? 0;
    if (amount <= 0 || this.set || barInPiece > this.bodyBars || barInPiece < this.bodyBars - 1) return this.bpm;
    const arrival = this.bpm * (1 - amount);
    if (barInPiece === this.bodyBars) return Math.round(arrival);
    // Seconds per beat grow linearly across the bar, from 60/bpm to 60/arrival,
    // so the bar lasts as long as one at the mean of the two beat lengths.
    const bpb = this.corpus.beatsPerBar;
    const stretch = this.bpm / arrival - 1;
    const warp = (beat: number) => (beat + (stretch * beat * beat) / (2 * bpb)) / (1 + stretch / 2);
    for (const n of notes) {
      const end = warp(n.beat + n.dur);
      n.beat = warp(n.beat);
      n.dur = Math.max(0.03, end - n.beat);
    }
    return Math.round(this.bpm / (1 + stretch / 2));
  }

  private renderRole(role: Role, ctx: BarContext, section: PlannedSection): NoteEvent[] {
    const m = section.material;
    const isLastBar = ctx.barInSection === section.bars - 1;
    if (section.ringing) {
      const at = section.startBar + ctx.barInSection;
      if (role === "arp") return writeBells(ctx, this.bells, at);
      if (role === "lead" || role === "counter") return singChanges(ctx, this.bells, at, role, melodicRange(role, ctx.instrument.octave, this.corpus.melody));
    }
    switch (role) {
      case "drums": {
        let pattern = section.grooves[0];
        if (!pattern) return [];
        if (isLastBar && section.fill && section.bars > 1 && ctx.rng.chance(0.75)) pattern = section.fill;
        else if (section.grooves[1] && ctx.barInSection % 4 === 3 && ctx.rng.chance(0.35)) pattern = section.grooves[1];
        const crash = ctx.barInSection === 0 && section.index > 0 && section.intensity > 0.35 && hasCymbals(pattern);
        const out = writeDrums(ctx, pattern, { crash });
        if (pattern.stepsPerBeat % 2 !== 0) for (const n of out) n.straight = true;
        return out;
      }
      case "bass":
      case "arp": {
        const motifs = m.motifs[role];
        if (!motifs.length) return [];
        const alt = motifs[1] && ctx.barInSection % 8 >= 6 && this.rng.fork(`alt:${section.index}:${role}`).chance(0.6);
        const motif = alt ? motifs[1]! : motifs[0]!;
        const rules = this.corpus.melody;
        const notes = writeOstinato(ctx, motif, melodicRange(role, ctx.instrument.octave, rules));
        if (role === "arp" && section.hocket) {
          // Assign attacks before swing and jitter. A handoff preserves the pitch
          // class even when the second player sits in a different octave.
          const [low, high] = melodicRange("counter", this.instruments.get("counter")!.octave, rules);
          const steps = section.hocket.length / ctx.beatsPerBar;
          const hand = Math.floor(ctx.barInSection / rules.phraseBars) % 2 ? "a" : "c";
          for (const n of notes) {
            if (section.hocket[Math.floor(n.beat * steps + 1e-9)] !== hand) continue;
            n.role = "counter";
            n.ch = CHANNELS.counter;
            n.key = foldIntoRange(n.key, low, high);
          }
        }
        return notes;
      }
      case "pad":
      case "comp": {
        const pattern = m.comping[role];
        return pattern ? writeChords(ctx, pattern, this.memory) : [];
      }
      case "lead":
      case "counter": {
        const rules = this.corpus.melody;
        const phraseBars = Math.max(1, rules.phraseBars);
        const phraseIdx = Math.floor(ctx.barInSection / phraseBars);
        const phrase = this.phrase(section, role, phraseIdx, phraseBars);
        return writeMelody(ctx, phrase, role, melodicRange(role, ctx.instrument.octave, rules), this.memory, role === "lead" ? rules.trill : 0);
      }
    }
  }

  /** The material a part plays in a section. A tagged part picks from its own pool; an untagged one shares the section's. */
  private materialOf(section: PlannedSection, part: Part): PartMaterial {
    const role = part.role;
    // Grooves are per section, like the section's own; motifs and comping per label, so repeats are recognisable.
    const key = `${role === "drums" ? section.index : section.label}:${part.id}`;
    let m = this.partMaterials.get(key);
    if (m) return m;
    const c = this.corpus;
    const mine = <T extends { material?: string | undefined }>(items: T[]) => items.filter((x) => x.material === part.material);
    m = { motifs: [], comp: undefined, grooves: [], fill: undefined };
    if (role === "drums") {
      const lanes = part.lanes ?? [];
      const plays = (d: DrumPattern) => lanes.some((l) => /[Xxo]/.test(d.lanes[l]));
      const rng = this.rng.fork(`part-groove:${section.index}:${part.id}`);
      const near = (d: DrumPattern) => Math.abs(d.intensity - section.intensity);
      const grooves = this.inPalette(mine(c.drums).filter((d) => d.kind === "groove" && plays(d)));
      m.grooves = rng.shuffle(grooves).sort((a, b) => near(a) - near(b)).slice(0, 2);
      const fills = this.inPalette(mine(c.drums).filter((d) => d.kind === "fill" && plays(d)));
      m.fill = fills.length ? rng.weighted(fills, (f) => 1 / (0.15 + near(f))) : undefined;
    } else if (part.material === undefined) {
      if (role === "pad" || role === "comp") m.comp = section.material.comping[role];
      else m.motifs = section.material.motifs[role];
    } else {
      const rng = this.rng.fork(`part-material:${section.label}:${part.id}`);
      if (role === "pad" || role === "comp") {
        const options = this.inPalette(mine(c.comping).filter((p) => p.role === role));
        m.comp = options.length ? rng.pick(options) : undefined;
      } else m.motifs = rng.shuffle(this.inPalette(mine(c.motifs).filter((x) => x.role === role))).slice(0, 2);
    }
    this.partMaterials.set(key, m);
    return m;
  }

  /**
   * A part's pattern as it stands in phrase `phrase` of a section: the written
   * one, changed by one small step at each phrase boundary so far that drew
   * one (at the style's `evolve` rate). Each boundary has its own stream, so
   * the result is the same however the bar is reached.
   */
  private evolveOver<T>(key: string, base: T, phrase: number, step: (x: T, rng: Rng) => T): T {
    const rate = this.corpus.arrangement?.evolve ?? DEFAULT_EVOLVE;
    if (phrase <= 0 || rate <= 0) return base;
    const k = `${key}:${phrase}`;
    if (this.evolved.has(k)) return this.evolved.get(k) as T;
    let x = this.evolveOver(key, base, phrase - 1, step);
    const rng = this.rng.fork(`evolve:${k}`);
    if (rng.chance(rate)) x = step(x, rng);
    this.evolved.set(k, x);
    return x;
  }

  /** One part's notes for a bar: the role's writer, on the part's own material, lanes and memory. */
  private renderPart(part: Part, ctx: BarContext, section: PlannedSection, turn: Turn | undefined): NoteEvent[] {
    const m = this.materialOf(section, part);
    const role = part.role;
    const key = `${section.index}:${part.id}`;
    const phrase = Math.floor(ctx.barInSection / PHRASE_BARS);
    const steady = this.steady.has(part.id);
    let out: NoteEvent[] = [];
    switch (role) {
      case "drums": {
        const lanes = part.lanes ?? [];
        let pattern = m.grooves[0];
        if (!pattern) return [];
        if (ctx.barInSection === section.bars - 1 && m.fill && section.bars > 1 && ctx.rng.chance(0.75)) pattern = m.fill;
        else if (m.grooves[1] && ctx.barInSection % 4 === 3 && ctx.rng.chance(0.35)) pattern = m.grooves[1];
        else pattern = this.evolveOver(key, pattern, phrase, (p, rng) => evolveLanes(p, lanes, rng, steady));
        out = writeDrums(ctx, pattern, { crash: lanes.includes("crash") && turn === "drop" }, lanes);
        if (pattern.stepsPerBeat % 2 !== 0) for (const n of out) n.straight = true;
        break;
      }
      case "bass":
      case "arp": {
        if (!m.motifs.length) return [];
        const alt = m.motifs[1] && ctx.barInSection % 8 >= 6 && this.rng.fork(`alt:${section.index}:${part.id}`).chance(0.6);
        const motif = alt ? m.motifs[1]! : this.evolveOver(key, m.motifs[0]!, phrase, (x, rng) => evolveMotif(x, rng, steady));
        out = writeOstinato(ctx, motif, melodicRange(role, ctx.instrument.octave, this.corpus.melody));
        break;
      }
      case "pad":
      case "comp":
        out = m.comp ? writeChords(ctx, m.comp, this.memory, part.id) : [];
        break;
      case "lead":
      case "counter": {
        const rules = this.corpus.melody;
        const phraseBars = Math.max(1, rules.phraseBars);
        const notes = this.phrase(section, role, Math.floor(ctx.barInSection / phraseBars), phraseBars, { id: part.id, motifs: m.motifs });
        out = writeMelody(ctx, notes, role, melodicRange(role, ctx.instrument.octave, rules), this.memory, role === "lead" ? rules.trill : 0, part.id);
        break;
      }
    }
    for (const n of out) {
      n.part = part.id;
      n.role = role;
      n.ch = CHANNELS[role];
    }
    return out;
  }

  /** `part`: a part's own phrase from its own motifs, for a style with parts. */
  private phrase(section: PlannedSection, role: "lead" | "counter", phraseIdx: number, phraseBars: number, part?: { id: string; motifs: Motif[] }): PhraseNote[] {
    const who = part ? `${role}@${part.id}` : role;
    const cacheKey = `${section.index}:${who}:${phraseIdx}`;
    const cached = this.memory.phrases.get(cacheKey);
    if (cached) return cached;
    const rules = this.corpus.melody;
    const bpb = this.corpus.beatsPerBar;
    // Repeated sections usually replay the same melody; later passes sometimes vary it.
    const decide = this.rng.fork(`phrase-variant:${section.index}:${who}:${phraseIdx}`);
    const variant = section.pass > 0 && decide.chance(0.45) ? `:v${section.pass}` : "";
    const rng = this.rng.fork(`phrase:${section.label}:${who}:${phraseIdx}${variant}`);
    const bars = Math.min(phraseBars, section.bars - phraseIdx * phraseBars);
    let notes: PhraseNote[] = [];
    let rest = rng.chance(rules.restProbability);
    if (role === "counter" && section.roles.includes("lead")) {
      const leadPhrase = this.phrase(section, "lead", phraseIdx, phraseBars);
      rest = leadPhrase.length > 0 ? rng.chance(0.55) : rng.chance(0.15);
    }
    if (!rest) {
      const pool = part ? part.motifs : section.material.motifs[role];
      const motifs = phraseIdx % 2 === 1 && pool.length > 1 ? [pool[1]!, pool[0]!] : pool;
      notes = composePhrase(motifs, rules, rng, phraseIdx * phraseBars * bpb, bars * bpb, role === "counter" ? 0.35 : 0);
    }
    this.memory.phrases.set(cacheKey, notes);
    return notes;
  }

  private renderEnding(last: PlannedSection): NoteEvent[] {
    const c = this.corpus;
    const bpb = c.beatsPerBar;
    const span = { chord: parseRoman(this.finalChord()), start: 0, end: bpb };
    const out: NoteEvent[] = [];
    const dur = bpb * 1.5;
    const ctxFor = (role: Role): BarContext | undefined => {
      const instrument = this.instruments.get(role);
      if (!instrument) return undefined;
      return {
        rng: this.rng.fork(`ending:${role}`),
        tonic: mod(this.tonic + last.transpose, 12),
        mode: this.mode,
        harmony: last.harmony,
        beatsPerBar: bpb,
        barStart: 0,
        barInSection: 0,
        sectionBars: 1,
        intensity: Math.min(0.6, last.intensity),
        instrument,
        velocityFloor: this.expression.velocityFloor,
      };
    };
    const chordRole = (["pad", "comp", "arp", "lead"] as const).find((r) => last.roles.includes(r) && this.instruments.has(r))
      ?? (["pad", "comp"] as const).find((r) => this.instruments.has(r));
    if (chordRole) {
      const ctx = ctxFor(chordRole)!;
      // Pads and comps are voiced inside their declared range already; a lead or arp
      // holding the chord folds into its own register (merging notes that land together).
      const [low, high] = pitchRange(ctx.instrument, this.corpus);
      const held = holdChord(ctx, span, chordRole, dur, this.memory, 0.55);
      for (const n of held) n.key = foldIntoRange(n.key, low, high);
      out.push(...held.filter((n, i) => held.findIndex((m) => m.key === n.key) === i));
    }
    const lastBells = this.bells[this.bodyBars - 1];
    const bellCtx = lastBells && ctxFor("arp");
    if (bellCtx && chordRole !== "arp") out.push(writeTenor(bellCtx, lastBells, dur));
    const bassCtx = ctxFor("bass");
    if (bassCtx && last.roles.includes("bass")) {
      const root = 12 * (bassCtx.instrument.octave + 1) + bassCtx.tonic;
      const [low, high] = pitchRange(bassCtx.instrument, this.corpus);
      out.push({ beat: 0, dur, ch: CHANNELS.bass, key: foldIntoRange(root > 50 ? root - 12 : root, low, high), vel: 70, role: "bass" });
    }
    if (last.roles.includes("drums")) {
      if (!last.grooves[0] || hasCymbals(last.grooves[0])) {
        out.push({ beat: 0, dur: 1, ch: CHANNELS.drums, key: 49, vel: 60, role: "drums" });
        out.push({ beat: 0, dur: 1, ch: CHANNELS.drums, key: 36, vel: 70, role: "drums" });
      } else {
        // Hand percussion ends on its low drum instead of a kit's crash.
        out.push({ beat: 0, dur: 1, ch: CHANNELS.drums, key: 45, vel: 75, role: "drums" });
      }
    }
    return out;
  }

  private setupControls(): ControlEvent[] {
    const out: ControlEvent[] = [
      { beat: 0, kind: "reset" },
      { beat: 0, kind: "bank", value: this.style.bank },
      { beat: 0, kind: "gain", value: this.style.gain ?? 1 },
    ];
    for (const inst of this.instruments.values()) {
      const ch = CHANNELS[inst.role];
      if (inst.role !== "drums") out.push({ beat: 0, kind: "program", ch, value: inst.program, ...(inst.patch !== undefined && { patch: inst.patch }) });
      const calibrated = this.overridden.has(inst.role)
        ? this.style.formMixers?.[this.formId]?.[inst.role]
        : this.style.mixer?.[inst.role];
      const level = calibrated ?? Math.round(Math.max(0, Math.min(1, inst.volume)) * 110);
      out.push({ beat: 0, kind: "cc", ch, cc: 7, value: level });
      out.push({ beat: 0, kind: "cc", ch, cc: 10, value: Math.round(64 + Math.max(-1, Math.min(1, inst.pan)) * 63) });
      out.push({ beat: 0, kind: "cc", ch, cc: 11, value: 127 });
      if (this.expression.gestures && inst.role !== "drums") out.push(...bendRangeControls(ch), { beat: 0, kind: "bend", ch, value: 8192 });
    }
    // Each part's own sound: a program change that names the part, and its patch if it plays one.
    for (const part of this.parts ?? []) {
      const inst = this.instruments.get(part.role);
      if (!inst || part.role === "drums") continue;
      const patch = part.patch ?? inst.patch;
      out.push({ beat: 0, kind: "program", ch: CHANNELS[part.role], value: inst.program, part: part.id, ...(patch !== undefined && { patch }) });
    }
    return out;
  }

  /**
   * Decide how the bar's notes are played, in place, and return the bend and
   * CC11 events that say so. Gestures written in the corpus are kept; the rest
   * come from rules that only look at this bar, so a bar is played the same
   * however it was reached:
   *
   *   slide   a line note that starts where the last one ended, a step to a fifth away
   *   swell   a long note on an instrument that sustains (a held pad chord swells as one)
   *   accent  bass and kick landing on the downbeat that opens a full section
   *   choke   an open hi-hat, stopped by the next closed one
   *
   * `gestureControls` turns the curves into events.
   */
  private gestures(notes: NoteEvent[], rng: Rng, section: PlannedSection | undefined, barInPiece: number): void {
    // The line a note belongs to: its part, or its role in a style without parts.
    const prev = new Map<string, NoteEvent>();
    const padSwell = new Map<number, boolean>();
    const landing = section !== undefined && barInPiece === section.startBar && section.index > 0 && section.intensity >= 0.5;
    notes.forEach((n, i) => {
      const before = prev.get(n.part ?? n.role);
      prev.set(n.part ?? n.role, n);
      if (n.role === "drums") {
        delete n.gesture;
        if (n.key === 46) {
          const closed = notes.find((m, j) => j > i && m.role === "drums" && (m.key === 42 || m.key === 44) && m.beat > n.beat + 0.05);
          if (closed) {
            n.gesture = "choke";
            n.dur = closed.beat - n.beat;
          }
        } else if (landing && n.beat < 0.05 && (n.key === 35 || n.key === 36)) n.gesture = "accent";
        if (n.gesture === "accent") n.vel = Math.min(127, Math.round(n.vel * 1.15));
        return;
      }
      const program = this.instruments.get(n.role)?.program ?? 0;
      const line = n.role === "lead" || n.role === "counter" || n.role === "bass" || (n.part !== undefined && this.glides.has(n.part));
      // A gesture written in the corpus stands, where the part and the note can carry it.
      let gesture = line && n.dur >= 0.2 && n.gesture !== "choke" ? n.gesture : undefined;
      const interval = before ? before.key - n.key : 0;
      const joined = before !== undefined && n.beat - (before.beat + before.dur) < 0.08 && n.beat > before.beat + 0.05;
      if (!gesture && line) {
        const reach = n.role === "bass" ? 5 : 7;
        if (joined && interval !== 0 && Math.abs(interval) <= reach && n.dur >= 0.4 && bends(program) && rng.chance(n.role === "bass" ? 0.16 : 0.24)) gesture = "slide";
        else if (n.role !== "bass" && n.dur >= 2 && sustains(program) && rng.chance(0.5)) gesture = "swell";
        else if (n.role === "bass" && landing && n.beat < 0.05) gesture = "accent";
      } else if (n.role === "pad" && n.dur >= 2.5 && sustains(program)) {
        // One decision per chord: the channel has a single expression lane.
        const slot = Math.round(n.beat * 2);
        if (!padSwell.has(slot)) padSwell.set(slot, rng.chance(0.4));
        if (padSwell.get(slot)) gesture = "swell";
      }
      delete n.gesture;
      delete n.curve;
      if (!gesture) return;
      n.gesture = gesture;
      if (gesture === "accent") n.vel = Math.min(127, Math.round(n.vel * 1.15));
      const curve = gestureCurve(gesture, n.dur, joined && interval !== 0 ? interval : -1);
      if (curve) n.curve = curve;
    });
  }

  /** Swing + humanization, in place. */
  private groove(notes: NoteEvent[], rng: Rng, section: PlannedSection | undefined): void {
    const c = this.corpus;
    const unit = c.swingUnit === "8th" ? 0.5 : 0.25;
    const swing = (b: number): number => {
      if (c.swing <= 0) return b;
      const pos = b / unit;
      const r = Math.round(pos);
      return Math.abs(pos - r) < 1e-6 && mod(r, 2) === 1 ? b + (c.swing * unit) / 3 : b;
    };
    const loose = c.humanize;
    for (const n of notes) {
      const start = n.straight ? n.beat : swing(n.beat);
      const end = n.straight ? n.beat + n.dur : swing(n.beat + n.dur);
      const jitter = section && n.beat > 0 ? rng.gauss() * loose * 0.02 : 0;
      n.beat = Math.max(0, start + jitter);
      n.dur = Math.max(0.03, end - start);
      if (loose > 0) n.vel = Math.max(1, Math.min(127, Math.round(n.vel + rng.gauss() * loose * 7)));
      delete n.straight;
    }
    notes.sort((a, b) => a.beat - b.beat);
  }
}

function leadingFrame<T extends { label: string }>(ss: T[]): T[] {
  const out: T[] = [];
  for (const s of ss) {
    if (!/^intro/i.test(s.label)) break;
    out.push(s);
  }
  return out.length === ss.length ? [] : out;
}

function trailingFrame<T extends { label: string }>(ss: T[]): T[] {
  const out: T[] = [];
  for (let i = ss.length - 1; i >= 0; i--) {
    if (!/^(outro|ending|coda)/i.test(ss[i]!.label)) break;
    out.unshift(ss[i]!);
  }
  return out.length === ss.length ? [] : out;
}

/** Programs whose pitch can be bent between notes: guitars, basses, bowed strings, winds, synth leads, folk instruments. */
function bends(program: number): boolean {
  return (program >= 24 && program <= 44) || (program >= 56 && program <= 87) || (program >= 104 && program <= 111);
}

/** Programs that hold a note at level, so a swell has something to act on. */
function sustains(program: number): boolean {
  return (program >= 16 && program <= 23) || (program >= 40 && program <= 44) || (program >= 48 && program <= 95) || (program >= 109 && program <= 111);
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}
