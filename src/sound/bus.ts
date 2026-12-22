/**
 * The mix bus: per-style production for every stem-based engine. Each role
 * gets high-pass cleanup, optional chorus, kick-driven ducking, panning and
 * sends to a tempo-synced ping-pong delay and a generated reverb (a
 * `DeckStrip`, one per deck in a set); the master has an optional tape/vinyl
 * chain, glue compression and a limiter.
 *
 * Every per-style setting is an AudioParam change scheduled at a time, so a
 * live stream can switch styles exactly at a piece boundary. The same class
 * renders offline clips in the bench.
 */
import { ROLES, type Role } from "../corpus/constants.js";
import type { Move } from "../engine/types.js";
import { Noise, type Stereo, activeRms } from "./dsp.js";

type PerRole = Partial<Record<Role, number>>;

export interface MixPreset {
  reverb: { seconds: number; predelay: number; bright: number; send: PerRole };
  delay?: { beats: number; feedback: number; send: PerRole };
  chorus?: Role[];
  duck?: { depth: PerRole; release: number };
  lofi?: { drive: number; lowpass: number; wow: number; flutter: number; crackle: number };
  highpass: PerRole;
}

export const PRESETS: Record<string, MixPreset> = {
  minimalist: {
    reverb: { seconds: 2.8, predelay: 0.025, bright: 0.5, send: { lead: 0.32, arp: 0.3, counter: 0.35, pad: 0.45, bass: 0.15 } },
    highpass: { lead: 90, arp: 90, counter: 120, pad: 140 },
  },
  lofi: {
    reverb: { seconds: 1.2, predelay: 0.015, bright: 0.3, send: { lead: 0.25, counter: 0.2, comp: 0.18, pad: 0.3, drums: 0.06 } },
    delay: { beats: 0.75, feedback: 0.3, send: { lead: 0.18, counter: 0.1 } },
    duck: { depth: { pad: 0.35, comp: 0.25 }, release: 0.25 },
    lofi: { drive: 1.6, lowpass: 6500, wow: 0.0014, flutter: 0.00015, crackle: 0.012 },
    highpass: { lead: 150, counter: 150, comp: 120, pad: 180 },
  },
  synthwave: {
    reverb: { seconds: 2.4, predelay: 0.03, bright: 0.65, send: { lead: 0.3, counter: 0.3, arp: 0.22, pad: 0.35, comp: 0.25, drums: 0.12 } },
    delay: { beats: 0.75, feedback: 0.38, send: { lead: 0.25, counter: 0.22, arp: 0.15 } },
    chorus: ["pad", "comp"],
    duck: { depth: { pad: 0.55, comp: 0.45, arp: 0.3, bass: 0.3 }, release: 0.22 },
    highpass: { lead: 120, counter: 150, arp: 150, pad: 150, comp: 150 },
  },
  electro_swing: {
    reverb: { seconds: 1.3, predelay: 0.012, bright: 0.45, send: { lead: 0.2, counter: 0.2, pad: 0.18, comp: 0.12, arp: 0.15, drums: 0.05 } },
    duck: { depth: { pad: 0.45, comp: 0.35, arp: 0.3, bass: 0.35 }, release: 0.18 },
    lofi: { drive: 1.2, lowpass: 12000, wow: 0.0004, flutter: 0.00005, crackle: 0.006 },
    highpass: { lead: 150, counter: 150, comp: 150, pad: 160, arp: 140 },
  },
};

Object.assign(PRESETS, {
  jazz_trio: {
    reverb: { seconds: 1.4, predelay: 0.012, bright: 0.4, send: { lead: 0.18, comp: 0.18, bass: 0.06, drums: 0.12 } },
    highpass: { lead: 70, comp: 70 },
  },
  retro: {
    reverb: { seconds: 0.9, predelay: 0.01, bright: 0.5, send: { lead: 0.12, counter: 0.12, arp: 0.1, comp: 0.1 } },
    delay: { beats: 0.5, feedback: 0.25, send: { counter: 0.12, arp: 0.1 } },
    highpass: { lead: 120, counter: 150, arp: 150, comp: 150 },
  },
  metroid: {
    reverb: { seconds: 3.6, predelay: 0.04, bright: 0.35, send: { lead: 0.35, counter: 0.4, arp: 0.3, pad: 0.5, drums: 0.15 } },
    delay: { beats: 0.75, feedback: 0.42, send: { lead: 0.2, counter: 0.25, arp: 0.12 } },
    duck: { depth: { pad: 0.2 }, release: 0.3 },
    highpass: { lead: 120, counter: 150, arp: 150, pad: 120 },
  },
  monkey_island: {
    reverb: { seconds: 1.2, predelay: 0.015, bright: 0.45, send: { lead: 0.18, counter: 0.2, arp: 0.15, comp: 0.12, pad: 0.2, drums: 0.08 } },
    highpass: { lead: 120, counter: 150, arp: 120, comp: 150, pad: 150 },
  },
  bossa_nova: {
    reverb: { seconds: 1.6, predelay: 0.02, bright: 0.45, send: { lead: 0.22, counter: 0.25, arp: 0.2, comp: 0.12, pad: 0.35, drums: 0.08 } },
    highpass: { lead: 100, counter: 150, arp: 120, comp: 90, pad: 150 },
  },
  funk: {
    reverb: { seconds: 0.9, predelay: 0.01, bright: 0.5, send: { lead: 0.12, counter: 0.12, pad: 0.1, comp: 0.06, arp: 0.08, drums: 0.04 } },
    highpass: { lead: 120, counter: 150, arp: 180, comp: 120, pad: 150 },
  },
  western: {
    reverb: { seconds: 3.2, predelay: 0.05, bright: 0.5, send: { lead: 0.4, counter: 0.35, arp: 0.25, comp: 0.15, pad: 0.45, drums: 0.2 } },
    delay: { beats: 0.75, feedback: 0.35, send: { lead: 0.2, counter: 0.15, arp: 0.12 } },
    highpass: { lead: 150, counter: 150, arp: 80, comp: 120, pad: 150 },
  },
  celtic: {
    reverb: { seconds: 1.4, predelay: 0.015, bright: 0.5, send: { lead: 0.2, counter: 0.2, arp: 0.25, comp: 0.1, pad: 0.25, drums: 0.1 } },
    highpass: { lead: 200, counter: 150, arp: 100, comp: 120, pad: 150 },
  },
  musette: {
    reverb: { seconds: 1.1, predelay: 0.012, bright: 0.4, send: { lead: 0.15, counter: 0.18, arp: 0.12, comp: 0.1, pad: 0.2, drums: 0.06 } },
    lofi: { drive: 1.15, lowpass: 11000, wow: 0.0006, flutter: 0.00008, crackle: 0.008 },
    highpass: { lead: 150, counter: 150, arp: 150, comp: 120, pad: 150 },
  },
  liquid_dnb: {
    reverb: { seconds: 2.6, predelay: 0.03, bright: 0.55, send: { lead: 0.3, counter: 0.4, arp: 0.3, comp: 0.22, pad: 0.4, drums: 0.06 } },
    delay: { beats: 0.75, feedback: 0.35, send: { lead: 0.2, counter: 0.15, arp: 0.15 } },
    chorus: ["pad", "comp"],
    duck: { depth: { pad: 0.35, comp: 0.25, arp: 0.15 }, release: 0.2 },
    highpass: { lead: 150, counter: 200, arp: 200, comp: 150, pad: 200 },
  },
  castlevania: {
    reverb: { seconds: 2.2, predelay: 0.03, bright: 0.45, send: { lead: 0.2, counter: 0.25, arp: 0.18, comp: 0.08, pad: 0.35, drums: 0.1 } },
    delay: { beats: 0.5, feedback: 0.25, send: { lead: 0.12 } },
    highpass: { lead: 120, counter: 150, arp: 150, comp: 100, pad: 120 },
  },
  jrpg: {
    reverb: { seconds: 2.8, predelay: 0.035, bright: 0.5, send: { lead: 0.3, counter: 0.35, arp: 0.35, comp: 0.2, pad: 0.45, drums: 0.2, bass: 0.08 } },
    highpass: { lead: 100, counter: 150, arp: 120, comp: 120, pad: 120 },
  },
  // A dry, wide dance floor: strings and electric piano in chorus, everything breathing with the kick.
  disco: {
    reverb: { seconds: 1.6, predelay: 0.02, bright: 0.6, send: { lead: 0.3, counter: 0.2, arp: 0.1, comp: 0.15, pad: 0.35, drums: 0.08 } },
    delay: { beats: 0.75, feedback: 0.25, send: { lead: 0.1, counter: 0.08 } },
    chorus: ["pad", "comp"],
    duck: { depth: { pad: 0.35, comp: 0.2, arp: 0.12 }, release: 0.18 },
    highpass: { lead: 180, counter: 150, arp: 200, comp: 150, pad: 180 },
  },
  // A stone hall: long and even, the continuo included.
  baroque: {
    reverb: { seconds: 2.5, predelay: 0.03, bright: 0.5, send: { lead: 0.3, counter: 0.3, arp: 0.22, comp: 0.18, pad: 0.38, bass: 0.12, drums: 0.25 } },
    highpass: { lead: 150, counter: 150, arp: 100, comp: 80, pad: 110 },
  },
  // Bells in a dark observatory; keep the low foundation dry and centered.
  orbital_glass: {
    reverb: { seconds: 4.2, predelay: 0.045, bright: 0.35, send: { lead: 0.4, counter: 0.45, arp: 0.3, pad: 0.5 } },
    delay: { beats: 0.75, feedback: 0.3, send: { lead: 0.12, counter: 0.18, arp: 0.1 } },
    chorus: ["pad"],
    highpass: { lead: 250, counter: 300, arp: 180, pad: 180 },
  },
  // A dry log in front, a small room on the late chords. The bass does not duck.
  low_log: {
    reverb: { seconds: 1.05, predelay: 0.01, bright: 0.28, send: { lead: 0.16, pad: 0.22, drums: 0.04, bass: 0.02 } },
    duck: { depth: { pad: 0.28 }, release: 0.22 },
    highpass: { lead: 160, pad: 180 },
  },
  // A stone court: the oboe and zither bloom, the oud and frame drum stay close.
  courtyard_nine: {
    reverb: { seconds: 2.1, predelay: 0.026, bright: 0.32, send: { lead: 0.2, counter: 0.36, arp: 0.26, pad: 0.4, bass: 0.05, drums: 0.07 } },
    delay: { beats: 2, feedback: 0.22, send: { counter: 0.14, arp: 0.06 } },
    highpass: { lead: 90, counter: 220, arp: 140, pad: 130 },
  },
  // A small club: room around the soloists, clear attacks on piano and bass.
  midnight_platform: {
    reverb: { seconds: 1.35, predelay: 0.018, bright: 0.35, send: { lead: 0.22, counter: 0.18, comp: 0.12, bass: 0.04, drums: 0.06 } },
    highpass: { lead: 140, counter: 130, comp: 100 },
  },
  // Tokyo Fusion: warm glossy 80s studio plate, subtle dotted-eighth shimmer, chorused keys/guitar/pad, clean tight low end.
  tokyo_fusion: {
    reverb: { seconds: 1.85, predelay: 0.022, bright: 0.5, send: { lead: 0.28, counter: 0.26, arp: 0.24, comp: 0.2, pad: 0.38, drums: 0.09 } },
    delay: { beats: 0.75, feedback: 0.26, send: { lead: 0.14, counter: 0.12, arp: 0.12 } },
    chorus: ["pad", "comp", "arp"],
    duck: { depth: { pad: 0.22, comp: 0.1 }, release: 0.18 },
    highpass: { lead: 160, counter: 140, arp: 180, comp: 140, pad: 200 },
  },
  // Keep the two hands close and distinct. The lead gets a dotted-quarter echo.
  lantern_current: {
    reverb: { seconds: 2.15, predelay: 0.032, bright: 0.38, send: { lead: 0.31, counter: 0.18, arp: 0.16, comp: 0.14, pad: 0.4, drums: 0.07 } },
    delay: { beats: 1.5, feedback: 0.27, send: { lead: 0.19, comp: 0.08 } },
    chorus: ["pad"],
    duck: { depth: { pad: 0.17, comp: 0.08 }, release: 0.16 },
    highpass: { lead: 160, counter: 145, arp: 120, comp: 110, pad: 185 },
  },
  // The Long Way Round: a stone tower. The bells and the voices share its height; the bass stands at the foot of the stairs.
  long_way_round: {
    reverb: { seconds: 3.4, predelay: 0.038, bright: 0.42, send: { arp: 0.24, lead: 0.36, counter: 0.3, pad: 0.42, comp: 0.24, bass: 0.07 } },
    highpass: { arp: 70, lead: 140, counter: 90, pad: 150, comp: 110 },
  },
  // DJ Claudia. A dark room: dotted-eighth echoes on the stab and the bleep, everything breathing with the kick.
  minimal_techno: {
    reverb: { seconds: 2.4, predelay: 0.02, bright: 0.35, send: { arp: 0.22, comp: 0.3, pad: 0.4, drums: 0.05 } },
    delay: { beats: 0.75, feedback: 0.45, send: { arp: 0.28, comp: 0.35 } },
    chorus: ["pad"],
    duck: { depth: { bass: 0.35, pad: 0.5, comp: 0.3, arp: 0.2 }, release: 0.18 },
    highpass: { arp: 200, comp: 180, pad: 200 },
  },
  // A warmer room: long dotted-eighth echoes on the acid line, the pluck and the stabs, a chorused pad, a gentler pump.
  psychedelic_house: {
    reverb: { seconds: 2.2, predelay: 0.02, bright: 0.5, send: { arp: 0.2, comp: 0.25, pad: 0.4, drums: 0.08 } },
    delay: { beats: 0.75, feedback: 0.5, send: { arp: 0.32, comp: 0.3 } },
    chorus: ["pad"],
    duck: { depth: { bass: 0.15, pad: 0.4, comp: 0.2, arp: 0.15 }, release: 0.22 },
    highpass: { arp: 140, comp: 180, pad: 220 },
  },
  // A live warehouse room: slap eighth-note echoes on the hooks and siren, room on the breakbeat, tight punchy ducking.
  big_beat: {
    reverb: { seconds: 1.5, predelay: 0.015, bright: 0.55, send: { lead: 0.22, arp: 0.16, comp: 0.2, pad: 0.34, drums: 0.1 } },
    delay: { beats: 0.5, feedback: 0.38, send: { lead: 0.24, arp: 0.2, comp: 0.22 } },
    chorus: ["pad"],
    duck: { depth: { bass: 0.22, pad: 0.4, comp: 0.22, arp: 0.15, lead: 0.12 }, release: 0.16 },
    highpass: { lead: 220, arp: 160, comp: 180, pad: 220 },
  },
  // Open Channel: a tight booth, a dotted-eighth slap on the voice and the stab, the 808 left dry.
  electro: {
    reverb: { seconds: 0.7, predelay: 0.01, bright: 0.45, send: { arp: 0.12, comp: 0.1, pad: 0.16, drums: 0.03 } },
    delay: { beats: 0.75, feedback: 0.32, send: { arp: 0.22, comp: 0.16 } },
    duck: { depth: { bass: 0.28, arp: 0.16, comp: 0.22, pad: 0.35 }, release: 0.14 },
    highpass: { arp: 180, comp: 240, pad: 700 },
  },
  // Razor Breaks: a tight room and short echoes leave the chopped drums exposed.
  big_beat_razor_breaks: {
    reverb: { seconds: 0.65, predelay: 0.012, bright: 0.35, send: { arp: 0.08, comp: 0.12, pad: 0.18, drums: 0.035 } },
    delay: { beats: 0.75, feedback: 0.28, send: { arp: 0.12, comp: 0.14 } },
    duck: { depth: { bass: 0.22, arp: 0.18, comp: 0.25, pad: 0.4 }, release: 0.12 },
    highpass: { arp: 200, comp: 280, pad: 600 },
  },
  // French Electro: tight bright club room, dotted-eighth ping-pong shimmer, chorused chords and hard French-touch sidechain pump.
  french_electro: {
    reverb: { seconds: 1.7, predelay: 0.018, bright: 0.62, send: { lead: 0.28, arp: 0.22, comp: 0.26, pad: 0.4, drums: 0.09 } },
    delay: { beats: 0.75, feedback: 0.38, send: { lead: 0.24, arp: 0.26, comp: 0.2 } },
    chorus: ["pad", "comp"],
    duck: { depth: { bass: 0.36, pad: 0.62, comp: 0.48, arp: 0.28, lead: 0.22 }, release: 0.17 },
    highpass: { lead: 240, arp: 200, comp: 220, pad: 220 },
  },
  // Pull Up: dry sub, flick the end of each syllable across the room.
  pull_up: {
    reverb: { seconds: 1.35, predelay: 0.028, bright: 0.48, send: { lead: 0.22, arp: 0.15, comp: 0.12, pad: 0.39, drums: 0.045 } },
    delay: { beats: 0.75, feedback: 0.34, send: { lead: 0.27, arp: 0.18, comp: 0.1 } },
    chorus: ["pad"],
    duck: { depth: { bass: 0.3, pad: 0.58, comp: 0.26, arp: 0.2, lead: 0.12 }, release: 0.13 },
    highpass: { lead: 215, arp: 260, comp: 185, pad: 240 },
  },
  // All at Once: a tall room the voices stand in, each a phrase behind the last; the floor under them stays dry.
  all_at_once: {
    reverb: { seconds: 2.7, predelay: 0.03, bright: 0.52, send: { lead: 0.3, arp: 0.2, comp: 0.16, pad: 0.38, drums: 0.05 } },
    delay: { beats: 0.75, feedback: 0.4, send: { lead: 0.16, arp: 0.28, comp: 0.12 } },
    chorus: ["pad"],
    duck: { depth: { bass: 0.28, pad: 0.5, comp: 0.3, arp: 0.18, lead: 0.1 }, release: 0.19 },
    highpass: { lead: 150, arp: 240, comp: 200, pad: 220 },
  },
} satisfies Record<string, MixPreset>);

const DEFAULT_PRESET: MixPreset = { reverb: { seconds: 1.8, predelay: 0.02, bright: 0.5, send: { lead: 0.2, pad: 0.3 } }, highpass: {} };


export function presetFor(styleId: string): MixPreset {
  return PRESETS[styleId] ?? DEFAULT_PRESET;
}

/** Level of a role with corpus volume 1 entering the bus (RMS while sounding). */
export const STEM_REF = 0.05;
const DRIVE_CURVE = 1.6;
const NO_HIGHPASS = 10;

interface RoleChain {
  input: GainNode;
  hp: BiquadFilterNode;
  chorus: GainNode;
  duck: GainNode;
  pan: StereoPannerNode;
  reverb: GainNode;
  delay: GainNode;
}

export interface BusOptions {
  /**
   * Let short peaks through: the limiter reacts in 8 ms instead of 2, so a
   * click survives it, and a soft clipper after it is the actual ceiling.
   */
  openLimiter?: boolean;
  /** Strips: one, or two for a set (each deck's track has its own style's chains, sends and rooms). */
  decks?: 1 | 2;
}

const gain = (ctx: BaseAudioContext, v = 1) => {
  const n = ctx.createGain();
  n.gain.value = v;
  return n;
};

/**
 * One deck's half of the bus: a chain per role (high-pass, chorus, duck,
 * pan), its sends, and the reverb and delay they feed, set from one style.
 * Everything ends in the master's input.
 */
export class DeckStrip {
  private readonly roles = new Map<Role, RoleChain>();
  private readonly reverbs: { input: GainNode; conv: ConvolverNode; style: string | null }[] = [];
  private active = 0;
  private readonly delayL: DelayNode;
  private readonly delayR: DelayNode;
  private readonly feedback: GainNode;
  /** The style whose sends are set, and how far `setSendScale` has them from the preset. */
  private preset: MixPreset | null = null;
  private sendScale = 1;
  /** Send throws scheduled, by role and target, with the time the last one ends. */
  private readonly thrown = new Map<string, number>();

  constructor(
    private readonly ctx: BaseAudioContext,
    master: AudioNode,
    private readonly irCache: Map<string, AudioBuffer>,
  ) {
    const g = (v = 1) => gain(ctx, v);
    // Reverb: two convolvers; a style change loads the idle one and moves the
    // sends over, so the old tail rings out.
    const reverbIn = g();
    for (let i = 0; i < 2; i++) {
      const input = g(0);
      const conv = ctx.createConvolver();
      reverbIn.connect(input).connect(conv).connect(master);
      this.reverbs.push({ input, conv, style: null });
    }

    // Ping-pong delay, darkened on every pass.
    const delayIn = g();
    const mono = g();
    mono.channelCount = 1;
    mono.channelCountMode = "explicit";
    this.delayL = ctx.createDelay(4);
    this.delayR = ctx.createDelay(4);
    this.feedback = g(0);
    const darken = ctx.createBiquadFilter();
    darken.type = "lowpass";
    darken.frequency.value = 3500;
    const merger = ctx.createChannelMerger(2);
    delayIn.connect(mono).connect(this.delayL);
    this.delayL.connect(merger, 0, 0);
    this.delayL.connect(this.delayR);
    this.delayR.connect(merger, 0, 1);
    this.delayR.connect(darken).connect(this.feedback).connect(this.delayL);
    merger.connect(master);
    merger.connect(reverbIn);

    for (const role of ROLES) {
      const input = g();
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = NO_HIGHPASS;
      hp.Q.value = 0.6;
      const sum = g();
      const chorus = g(0);
      const duck = g();
      const pan = ctx.createStereoPanner();
      input.connect(hp);
      hp.connect(sum);
      // Chorus: two slowly modulated short delays, one per side.
      const wide = ctx.createChannelMerger(2);
      [0.012, 0.019].forEach((base, ch) => {
        const d = ctx.createDelay(0.05);
        d.delayTime.value = base;
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 0.31 + ch * 0.12;
        lfo.connect(g(0.003)).connect(d.delayTime);
        lfo.start();
        hp.connect(d).connect(g(0.5)).connect(wide, 0, ch);
      });
      wide.connect(chorus).connect(sum);
      sum.connect(duck).connect(pan).connect(master);
      const reverb = g(0);
      const delay = g(0);
      pan.connect(reverb).connect(reverbIn);
      pan.connect(delay).connect(delayIn);
      this.roles.set(role, { input, hp, chorus, duck, pan, reverb, delay });
    }
  }

  input(role: Role): AudioNode {
    return this.roles.get(role)!.input;
  }

  /** Switch to a style's chains, sends and rooms at time `at`. */
  setStyle(styleId: string, bpm: number, pans: Partial<Record<Role, number>>, at: number): void {
    const p = presetFor(styleId);
    this.preset = p;
    const set = (param: AudioParam, v: number) => param.setValueAtTime(v, at);
    // Reverb: reuse the active convolver for the same style, else load the idle one.
    let idx = this.reverbs.findIndex((r) => r.style === styleId);
    if (idx < 0) {
      idx = 1 - this.active;
      const r = this.reverbs[idx]!;
      let ir = this.irCache.get(styleId);
      if (!ir) this.irCache.set(styleId, (ir = reverbIr(this.ctx, p.reverb.seconds, p.reverb.predelay, p.reverb.bright)));
      r.conv.buffer = ir;
      r.style = styleId;
    }
    this.reverbs.forEach((r, i) => set(r.input.gain, i === idx ? 1 : 0));
    this.active = idx;

    const t = p.delay ? (60 / bpm) * p.delay.beats : 0.3;
    set(this.delayL.delayTime, Math.min(3.9, t));
    set(this.delayR.delayTime, Math.min(3.9, t));
    set(this.feedback.gain, p.delay?.feedback ?? 0);
    for (const [role, c] of this.roles) {
      set(c.hp.frequency, p.highpass[role] ?? NO_HIGHPASS);
      set(c.chorus.gain, p.chorus?.includes(role) ? 1 : 0);
      set(c.pan.pan, Math.max(-1, Math.min(1, pans[role] ?? 0)));
      set(c.reverb.gain, p.reverb.send[role] ?? 0);
      set(c.delay.gain, p.delay?.send[role] ?? 0);
    }
  }

  /** Move every role's reverb send to `scale` times the style's (1 = as set), over a moment from `at`. */
  setSendScale(scale: number, at: number): void {
    const p = this.preset;
    if (!p) return;
    this.sendScale = scale;
    for (const [role, c] of this.roles) c.reverb.gain.setTargetAtTime((p.reverb.send[role] ?? 0) * scale, at, 0.15);
  }

  /**
   * A bar's send throws (its reverbSend and delaySend moves), as ramps from
   * the bar's start `at`, `spb` seconds a beat. A send thrown in an earlier
   * bar and not in this one goes back to the style's level from `at`, so a
   * throw never sticks. Does nothing for a bar without throws when none are out.
   */
  throws(moves: readonly Move[] | undefined, at: number, spb: number): void {
    const list = moves?.filter((m) => m.target === "reverbSend" || m.target === "delaySend") ?? [];
    if (!list.length && !this.thrown.size) return;
    const now = new Set<string>();
    for (const m of list) {
      const roles = m.scope === "master" ? ROLES : m.scope.role !== undefined ? [m.scope.role] : [];
      for (const role of roles) {
        const key = `${role}:${m.target}`;
        const param = this.send(key);
        const t0 = at + (m.at ?? 0) * spb;
        const t1 = t0 + m.beats * spb;
        param.cancelScheduledValues(at);
        param.setValueAtTime(m.from, t0);
        param.linearRampToValueAtTime(m.to, t1);
        this.thrown.set(key, t1);
        now.add(key);
      }
    }
    for (const key of [...this.thrown.keys()]) {
      if (now.has(key)) continue;
      this.restore(key, at);
      this.thrown.delete(key);
    }
  }

  /** A seek: every throw not yet over is called off, and its send goes back to the style's level from `at`. */
  clearThrows(at: number): void {
    for (const [key, end] of this.thrown) if (end > at) {
      this.send(key).cancelScheduledValues(at);
      this.restore(key, at);
    }
    this.thrown.clear();
  }

  private send(key: string): AudioParam {
    const [role, target] = key.split(":") as [Role, string];
    const c = this.roles.get(role)!;
    return target === "reverbSend" ? c.reverb.gain : c.delay.gain;
  }

  private restore(key: string, at: number): void {
    const [role, target] = key.split(":") as [Role, string];
    const p = this.preset;
    const level = target === "reverbSend" ? (p?.reverb.send[role] ?? 0) * this.sendScale : (p?.delay?.send[role] ?? 0);
    this.send(key).setTargetAtTime(level, at, 0.05);
  }

  /** Duck the style's ducked roles under each kick (context times). */
  duck(styleId: string, kicks: number[]): void {
    const d = presetFor(styleId).duck;
    if (!d) return;
    for (const [role, c] of this.roles) {
      const depth = d.depth[role];
      if (!depth) continue;
      for (const k of kicks) {
        c.duck.gain.setTargetAtTime(1 - depth, k, 0.004);
        c.duck.gain.setTargetAtTime(1, k + 0.03, d.release / 3);
      }
    }
  }
}

/**
 * The bus: a `DeckStrip` (one, or one per deck in a set) into one master
 * (an optional tape/vinyl chain, glue compression, a limiter, a trim for the
 * loudness AGC and a meter). A method that names no deck is deck 0's, which
 * is all there is outside a set.
 */
export class Bus {
  readonly output: GainNode;
  /** Master trim before the compressor, for a live loudness AGC. */
  readonly trim: GainNode;
  /** Taps the bus output (pre-volume) for that AGC. */
  readonly meter: AnalyserNode;
  private readonly strips: DeckStrip[] = [];
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly drivePre: GainNode;
  private readonly drivePost: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly wow: GainNode[] = [];
  private readonly crackle: GainNode;
  private readonly irCache = new Map<string, AudioBuffer>();

  constructor(ctx: BaseAudioContext, opts: BusOptions = {}) {
    const g = (v = 1) => gain(ctx, v);
    const master = g();
    this.output = g();
    for (let d = 0; d < (opts.decks ?? 1); d++) this.strips.push(new DeckStrip(ctx, master, this.irCache));

    // Master: dry, or through saturation, a tone filter and tape wow.
    this.dry = g();
    this.wet = g(0);
    this.drivePre = g(0.6);
    this.drivePost = g(1 / 0.6);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2048);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * DRIVE_CURVE) / Math.tanh(DRIVE_CURVE);
    }
    shaper.curve = curve;
    shaper.oversample = "2x";
    this.tone = ctx.createBiquadFilter();
    this.tone.type = "lowpass";
    this.tone.Q.value = 0.5;
    const tape = ctx.createDelay(0.05);
    tape.delayTime.value = 0.01;
    for (const rate of [0.55, 6.5]) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rate;
      const depth = g(0);
      lfo.connect(depth).connect(tape.delayTime);
      lfo.start();
      this.wow.push(depth);
    }
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.ratio.value = 2.5;
    comp.knee.value = 8;
    comp.attack.value = 0.02;
    comp.release.value = 0.25;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    this.trim = g();
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 2048;
    master.connect(this.dry).connect(this.trim);
    master.connect(this.drivePre).connect(shaper).connect(this.drivePost).connect(this.tone).connect(tape).connect(this.wet).connect(this.trim);
    if (opts.openLimiter) {
      limiter.attack.value = 0.008;
      const ceiling = ctx.createWaveShaper();
      const knee = new Float32Array(4097);
      for (let i = 0; i < knee.length; i++) {
        // Straight up to 0.7, then bending toward 1 (the shaper clamps past its ends).
        const x = (i / (knee.length - 1)) * 2 - 1;
        const a = Math.abs(x);
        knee[i] = Math.sign(x) * (a <= 0.7 ? a : 0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3));
      }
      ceiling.curve = knee;
      ceiling.oversample = "2x";
      this.trim.connect(comp).connect(limiter).connect(ceiling).connect(this.output);
    } else this.trim.connect(comp).connect(limiter).connect(this.output);
    limiter.connect(this.meter);

    this.crackle = g(0);
    const vinylSrc = ctx.createBufferSource();
    vinylSrc.buffer = vinyl(ctx, Math.round(ctx.sampleRate * 7.3));
    vinylSrc.loop = true;
    vinylSrc.connect(this.crackle).connect(this.output);
    vinylSrc.start();
  }

  /** A deck's strip (deck 0 is the only one outside a set). */
  strip(deck: 0 | 1 = 0): DeckStrip {
    return this.strips[deck] ?? this.strips[0]!;
  }

  input(role: Role, deck: 0 | 1 = 0): AudioNode {
    return this.strip(deck).input(role);
  }

  /** Switch a deck to a style's production at time `at` (seconds on the context clock); the master follows the style too. */
  setStyle(styleId: string, bpm: number, pans: Partial<Record<Role, number>>, at: number, deck: 0 | 1 = 0): void {
    this.strip(deck).setStyle(styleId, bpm, pans, at);
    const set = (param: AudioParam, v: number) => param.setValueAtTime(v, at);
    const lf = presetFor(styleId).lofi;
    set(this.dry.gain, lf ? 0 : 1);
    set(this.wet.gain, lf ? 1 : 0);
    const drive = (lf?.drive ?? DRIVE_CURVE) / DRIVE_CURVE;
    set(this.drivePre.gain, 0.6 * drive);
    set(this.drivePost.gain, 1 / (0.6 * drive));
    set(this.tone.frequency, lf?.lowpass ?? 20000);
    set(this.wow[0]!.gain, lf?.wow ?? 0);
    set(this.wow[1]!.gain, lf?.flutter ?? 0);
    set(this.crackle.gain, lf?.crackle ?? 0);
  }

  /** Move a deck's reverb sends to `scale` times its style's (1 = as set), over a moment from `at`. */
  setSendScale(scale: number, at: number, deck: 0 | 1 = 0): void {
    this.strip(deck).setSendScale(scale, at);
  }

  /** A deck's send throws for a bar (see `DeckStrip.throws`). */
  throws(moves: readonly Move[] | undefined, at: number, spb: number, deck: 0 | 1 = 0): void {
    this.strip(deck).throws(moves, at, spb);
  }

  /** A seek: every throw on every deck not yet over is called off. */
  clearThrows(at: number): void {
    for (const s of this.strips) s.clearThrows(at);
  }

  /** Duck a deck's style's ducked roles under each kick (context times). */
  duck(styleId: string, kicks: number[], deck: 0 | 1 = 0): void {
    this.strip(deck).duck(styleId, kicks);
  }
}

/**
 * Offline mix for the bench: stems are level-matched by their active
 * loudness over the whole clip, then played through a Bus.
 */
export async function mixStems(
  stems: Map<Role, Stereo>,
  sr: number,
  style: { id: string; bpm: number; kicks: number[]; instruments: Map<Role, { volume: number; pan: number }> },
): Promise<Stereo> {
  const frames = [...stems.values()][0]?.l.length ?? 0;
  const ctx = new OfflineAudioContext(2, frames, sr);
  const bus = new Bus(ctx);
  const pans = Object.fromEntries([...style.instruments].map(([r, i]) => [r, i.pan]));
  bus.setStyle(style.id, style.bpm, pans, 0);
  bus.duck(style.id, style.kicks);
  bus.output.connect(ctx.destination);
  for (const [role, stem] of stems) {
    const rms = activeRms(stem, sr);
    if (rms < 1e-6) continue;
    const buf = ctx.createBuffer(2, frames, sr);
    buf.copyToChannel(stem.l, 0);
    buf.copyToChannel(stem.r, 1);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const level = ctx.createGain();
    level.gain.value = ((style.instruments.get(role)?.volume ?? 0.5) * STEM_REF) / rms;
    src.connect(level).connect(bus.input(role));
    src.start();
  }
  const r = await ctx.startRendering();
  return { l: r.getChannelData(0), r: r.getChannelData(1) };
}

/** A generated stereo room: sparse early reflections, then a darkening exponential tail. */
function reverbIr(ctx: BaseAudioContext, seconds: number, predelay: number, bright: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.ceil((seconds * 1.2 + predelay) * sr);
  const ir = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    const noise = new Noise(1234 + ch * 777);
    const pre = Math.round(predelay * sr);
    for (let k = 0; k < 10; k++) {
      const at = pre + Math.round((0.004 + noise.next() * 0.5 * 0.06 + 0.03) * sr);
      if (at < len) d[at] = (d[at] ?? 0) + (noise.next() * 0.6) * (1 - k / 12);
    }
    let y = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      const cutoff = 1500 + bright * 9000 * Math.exp(-t / (seconds * 0.35));
      const a = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
      y += a * (noise.next() - y);
      d[i]! += y * Math.exp((-6.9 * t) / seconds) * Math.min(1, t / 0.01);
    }
  }
  return ir;
}

/** Vinyl surface: soft hiss plus sparse, filtered clicks. */
function vinyl(ctx: BaseAudioContext, frames: number, level = 1): AudioBuffer {
  const sr = ctx.sampleRate;
  const b = ctx.createBuffer(2, frames, sr);
  const noise = new Noise(99);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let hiss = 0;
    let click = 0;
    for (let i = 0; i < frames; i++) {
      hiss += 0.08 * (noise.next() - hiss);
      if (Math.abs(noise.next()) > 0.99985) click = (noise.next() > 0 ? 1 : -1) * (0.3 + Math.abs(noise.next()));
      click *= 0.6;
      d[i] = (hiss * 0.5 + click) * level;
    }
  }
  return b;
}
