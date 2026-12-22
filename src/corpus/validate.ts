/**
 * Structural (zod) + musical validation of a style corpus. Used at build time
 * (a broken corpus fails the build) and by the generator, which feeds the
 * errors back to Claude for a repair round.
 */
import type { Kit, Patch } from "./patch.js";
import { DRUM_LANES, type Role, type Round, StyleCorpus } from "./schema.js";
import { type MethodSpec, compose, leadsOf } from "../theory/changes.js";
import { Rng } from "../theory/rng.js";
import { type ModeName, chordPitchClasses, degreeToMidi, mod, modeScale, parseRoman } from "../theory/theory.js";
import { nameAt, nameCount } from "./names.js";

export type ValidationResult =
  | { ok: true; corpus: StyleCorpus; warnings: string[] }
  | { ok: false; errors: string[]; warnings: string[] };

const EPS = 1e-6;

/** Settings of a patch that are valid but do nothing, or will not do what they seem to. */
export function patchWarnings(p: Patch): string[] {
  const out: string[] = [];
  const { osc } = p;
  if (osc.pw !== undefined && osc.wave !== "pulse") out.push(`osc.pw does nothing on wave "${osc.wave}"`);
  if (osc.voices === 1 && osc.detune > 0) out.push("osc.detune does nothing with one voice");
  if (osc.spread && osc.voices === 1 && osc.wave !== "noise") out.push("osc.spread needs voices >= 2");
  if (osc.wave === "noise" && osc.fm) out.push("osc.fm does nothing on noise");
  for (const [i, m] of (p.mod ?? []).entries()) {
    if (m.target === "pw" && osc.wave !== "pulse") out.push(`mod[${i}]: target "pw" needs wave "pulse"`);
    if (m.target === "width" && !osc.spread) out.push(`mod[${i}]: target "width" needs osc.spread`);
    if (m.target === "pitch" && osc.wave === "noise") out.push(`mod[${i}]: noise has no pitch to modulate`);
    if (m.depth === 0) out.push(`mod[${i}]: depth 0 does nothing`);
  }
  if (p.amp.s === 0 && p.amp.d > 5) out.push("amp: no sustain and a decay over 5 s; the note still ends with its length");
  return out;
}

/** The same for a kit. */
export function kitWarnings(k: Kit): string[] {
  const out: string[] = [];
  if (k.kick.f0 < k.kick.f1) out.push("kick: f0 below f1, the pitch sweeps up");
  if (k.toms && k.toms.low > k.toms.high) out.push("toms: low is above high");
  if (k.hat && k.hat.hp > k.hat.tone * 1.5) out.push("hat: hp is far above tone, little of the hat is left");
  const lanes = new Set<string>();
  for (const p of k.perc ?? []) {
    if (lanes.has(p.lane)) out.push(`perc: lane "${p.lane}" is taken twice; the first wins`);
    lanes.add(p.lane);
    if (p.lane === "kick") out.push("perc: lane \"kick\" replaces the kick, and its sub tail and rumble with it");
  }
  return out;
}

/** Fewest titles a name theme may make: enough that a long set does not repeat one. */
export const MIN_NAMES = 100;
/** Longest title, in characters: the page sets the playing one large. */
export const MAX_NAME_LENGTH = 22;
/** Most titles checked one by one; past this only the lists are. */
const NAME_CHECK_LIMIT = 50_000;

/** The name theme: slots resolve, every list is used, enough distinct titles, none too long. */
function checkNames(c: StyleCorpus, errors: string[], warnings: string[]): void {
  const theme = c.names;
  if (!theme) return;
  const used = new Set<string>();
  theme.patterns.forEach((p, i) => {
    if (/[{}]/.test(p.replace(/\{[a-z]+\}/g, ""))) errors.push(`names.patterns[${i}]: stray brace in "${p}"`);
    for (const m of p.matchAll(/\{([a-z]+)\}/g)) {
      used.add(m[1]!);
      if (!theme.lists[m[1]!]) errors.push(`names.patterns[${i}]: no list "${m[1]}"`);
    }
  });
  for (const [name, list] of Object.entries(theme.lists)) {
    if (!used.has(name)) warnings.push(`names.lists.${name}: no pattern uses it`);
    const seen = new Set<string>();
    for (const w of list) {
      if (seen.has(w)) errors.push(`names.lists.${name}: "${w}" is listed twice`);
      seen.add(w);
    }
  }
  if (errors.some((e) => e.startsWith("names."))) return;
  const n = nameCount(theme);
  if (n < MIN_NAMES) errors.push(`names: makes ${n} titles, needs at least ${MIN_NAMES}`);
  if (n > NAME_CHECK_LIMIT) return;
  const titles = new Set<string>();
  const long: string[] = [];
  for (let k = 0; k < n; k++) {
    const t = nameAt(theme, k);
    if (t !== t.trim() || /\s\s/.test(t)) errors.push(`names: "${t}" has stray spaces`);
    if (titles.has(t)) errors.push(`names: "${t}" can be made two ways`);
    if (t.length > MAX_NAME_LENGTH) long.push(t);
    titles.add(t);
  }
  if (long.length) errors.push(`names: ${long.length} titles longer than ${MAX_NAME_LENGTH} characters, e.g. "${long[0]}"`);
}

/** What a part of each role reads its material from. */
function materialOf(c: StyleCorpus, role: Role): { kind: string; items: { id: string; material?: string | undefined }[] } {
  if (role === "drums") return { kind: "drum patterns", items: c.drums };
  if (role === "pad" || role === "comp") return { kind: `${role} comping patterns`, items: c.comping.filter((p) => p.role === role) };
  return { kind: `${role} motifs`, items: c.motifs.filter((m) => m.role === role) };
}

/** The parts block: ids, roles, patches, lanes and material all resolve, and no lane or tag is claimed twice. */
function checkParts(c: StyleCorpus, patches: Set<string>, patched: Set<string>, errors: string[], warnings: string[]): void {
  const tagged: [string, { id: string; material?: string | undefined }, Role[]][] = [
    ...c.motifs.map((m, i) => [`motifs[${i}]`, m, [m.role]] as [string, typeof m, Role[]]),
    ...c.comping.map((p, i) => [`comping[${i}]`, p, [p.role]] as [string, typeof p, Role[]]),
    ...c.drums.map((d, i) => [`drums[${i}]`, d, ["drums"]] as [string, typeof d, Role[]]),
  ];
  const parts = c.parts;
  if (!parts) {
    for (const [where, item] of tagged) if (item.material !== undefined) errors.push(`${where} "${item.id}": material "${item.material}" needs a parts block with a part of that material`);
    if (c.arrangement) warnings.push("arrangement: does nothing without parts");
    if (c.moves) warnings.push("moves: do nothing without parts");
    return;
  }
  const ids = new Set<string>();
  const lanes = new Map<string, string>();
  const instruments = new Set(c.instruments.map((i) => i.role));
  parts.forEach((p, i) => {
    const where = `parts[${i}] "${p.id}"`;
    if (ids.has(p.id)) errors.push(`${where}: duplicate part id`);
    if (p.group !== undefined && c.arrangement?.groups?.[p.group] === undefined) warnings.push(`${where}: group "${p.group}" has no limit in arrangement.groups, so it does nothing`);
    ids.add(p.id);
    if (!instruments.has(p.role)) errors.push(`${where}: role "${p.role}" has no instrument`);
    if (p.patch !== undefined) {
      patched.add(p.patch);
      if (!patches.has(p.patch)) errors.push(`${where}: unknown patch "${p.patch}"`);
      else if (p.role === "drums") warnings.push(`${where}: drums play the kit; patch "${p.patch}" is ignored`);
    }
    if (p.role === "drums") {
      if (!p.lanes) errors.push(`${where}: a drums part names the lanes it plays`);
      if (p.volume !== undefined) warnings.push(`${where}: a kit is levelled as one; volume is ignored`);
    } else if (p.lanes) errors.push(`${where}: lanes are for drums parts`);
    for (const lane of p.lanes ?? []) {
      const other = lanes.get(lane);
      if (other !== undefined) errors.push(`${where}: lane "${lane}" is already played by part "${other}"`);
      else lanes.set(lane, p.id);
    }
    if (p.roll) {
      // A roll is written by the arranger, not read from patterns.
      if (p.role !== "drums") errors.push(`${where}: a roll is a drums part`);
      if (!c.moves?.build) warnings.push(`${where}: a roll plays only in builds, and the style has none (moves.build)`);
      return;
    }
    if (p.voice) {
      // A voice sings the rounds, not motifs.
      if (p.role !== "lead" && p.role !== "counter") errors.push(`${where}: a voice is a lead or counter part`);
      if (p.material !== undefined) errors.push(`${where}: a voice sings the style's rounds and reads no material`);
      if (!c.rounds) errors.push(`${where}: a voice needs rounds to sing`);
      return;
    }
    const { kind, items } = materialOf(c, p.role);
    const pool = items.filter((x) => x.material === p.material);
    if (!pool.length) errors.push(p.material === undefined ? `${where}: there are no untagged ${kind} for it to play` : `${where}: unknown material "${p.material}" (no ${kind} are tagged with it)`);
    else if (p.role === "drums" && p.lanes && !c.drums.some((d) => d.kind === "groove" && d.material === p.material && p.lanes!.some((l) => d.lanes[l].length > 0 && /[Xxo]/.test(d.lanes[l])))) {
      errors.push(`${where}: no groove${p.material === undefined ? "" : ` of material "${p.material}"`} has anything on its lanes (${p.lanes.join(", ")})`);
    }
  });
  for (const [where, item, roles] of tagged) {
    if (item.material !== undefined && !parts.some((p) => p.material === item.material && roles.includes(p.role))) {
      errors.push(`${where} "${item.id}": unknown material "${item.material}" (no ${roles[0]} part has it)`);
    }
  }
  if (!lanes.has("kick")) warnings.push("parts: no part plays the kick lane");
  if (c.moves?.build && !parts.some((p) => p.roll)) warnings.push("moves: builds have no roll without a part with `roll`");
}

/** Shortest time two notes may rub before it is heard as a wrong note, beats. */
const RUB = 0.5;

/**
 * Where two phrases of a round, sung together, hold notes a semitone apart (in any octave), and where
 * they move together in octaves from one shared attack to the next, which makes two voices one.
 */
function roundClashes(round: Round, mode: ModeName): string[] {
  const out: string[] = [];
  const scale = modeScale(mode);
  const pc = (deg: number) => mod(degreeToMidi(scale, deg, 0), 12);
  round.phrases.forEach((a, i) => {
    round.phrases.slice(i + 1).forEach((b, k) => {
      const who = `phrases ${i + 1} and ${i + k + 2}`;
      for (const x of a) for (const y of b) {
        const over = Math.min(x.t + x.d, y.t + y.d) - Math.max(x.t, y.t);
        if (over >= RUB - EPS && [1, 11].includes(mod(pc(x.deg) - pc(y.deg), 12))) out.push(`${who} hold a semitone for ${over} beats from beat ${Math.max(x.t, y.t)}`);
      }
      const joint = [...a].sort((x, y) => x.t - y.t).flatMap((x) => b.filter((y) => Math.abs(y.t - x.t) < EPS).map((y) => ({ t: x.t, p: pc(x.deg), q: pc(y.deg) })));
      joint.forEach((n, j) => {
        const m = joint[j + 1];
        if (m && n.p === n.q && m.p === m.q && n.p !== m.p) out.push(`${who} move in octaves from beat ${n.t} to ${m.t}`);
      });
    });
  });
  return out;
}

/** Rounds: they resolve, sections can sing them, and the counterpoint holds, voice against voice and against every progression it is sung over. */
function checkRounds(c: StyleCorpus, errors: string[], warnings: string[]): void {
  const rounds = new Map((c.rounds ?? []).map((r) => [r.id, r]));
  const voices = (c.parts ?? []).filter((p) => p.voice).length;
  const sung = new Map<string, { many: boolean; over: Set<string>; modes: Set<ModeName> }>();
  c.rounds?.forEach((r, i) => {
    if (c.rounds!.findIndex((x) => x.id === r.id) !== i) errors.push(`rounds: duplicate id "${r.id}"`);
    const beats = r.phraseBars * c.beatsPerBar;
    r.phrases.forEach((p, k) => p.forEach((n, j) => {
      if (n.t + n.d > beats + EPS) errors.push(`rounds[${i}] "${r.id}".phrases[${k}][${j}]: ends at beat ${n.t + n.d} of a ${beats}-beat phrase`);
    }));
  });
  c.forms.forEach((f, i) => f.sections.forEach((s, j) => {
    if (!s.round) return;
    const where = `forms[${i}].sections[${j}].round`;
    if (!rounds.has(s.round.id)) errors.push(`${where}: unknown round "${s.round.id}"`);
    if (s.round.voices > voices) errors.push(`${where}: ${s.round.voices} voices, and the style has ${voices} parts marked voice`);
    if (s.progression === undefined) warnings.push(`${where}: bind a progression the round was written for`);
    const x = sung.get(s.round.id) ?? { many: false, over: new Set(), modes: new Set() };
    x.many ||= s.round.voices > 1;
    if (s.progression !== undefined) x.over.add(s.progression);
    for (const k of f.keys ?? c.keys) x.modes.add(k.mode as ModeName);
    sung.set(s.round.id, x);
  }));
  for (const [id, r] of rounds) {
    const use = sung.get(id);
    if (!use) {
      warnings.push(`rounds "${id}": no section sings it`);
      continue;
    }
    const beats = r.phraseBars * c.beatsPerBar;
    for (const mode of use.modes) {
      if (use.many) for (const x of roundClashes(r, mode)) warnings.push(`rounds "${id}" (${mode}): ${x}`);
      for (const p of c.progressions.filter((x) => use.over.has(x.id))) {
        const total = p.chords.reduce((a, x) => a + x.beats, 0);
        if (beats % total) errors.push(`rounds "${id}": progression "${p.id}" lasts ${total} beats, which does not divide its ${beats}-beat phrase, so no two voices would have the same chords`);
        for (const [k, phrase] of r.phrases.entries()) for (const n of phrase) {
          let at = n.t % total;
          const slot = p.chords.find((x) => (at -= x.beats) < -EPS);
          if (!slot || n.d < RUB) continue;
          let chord;
          try {
            chord = parseRoman(slot.symbol);
          } catch {
            continue; // reported with the progression
          }
          const key = mod(degreeToMidi(modeScale(mode), n.deg, 0), 12);
          if (chordPitchClasses(0, chord, true).includes(mod(key - 1, 12))) warnings.push(`rounds "${id}" (${mode}): phrase ${k + 1}, beat ${n.t} sits a semitone above a note of ${slot.symbol} in "${p.id}"`);
        }
      }
    }
  }
}

/** Bells: the methods can be rung, the rings have methods for them, and every touch a form asks for exists. */
function checkRinging(c: StyleCorpus, errors: string[], warnings: string[]): void {
  const bpb = c.beatsPerBar;
  const methods = new Map((c.methods ?? []).map((m) => [m.id, m]));
  /** Rows in a lead, of the methods that can be rung. */
  const leads = new Map<string, number>();
  if (methods.size !== (c.methods?.length ?? 0)) errors.push("methods: two have the same id");
  c.methods?.forEach((m, i) => {
    const where = `methods[${i}] "${m.id}"`;
    try {
      const all = leadsOf(m);
      const plain = all.get("plain")!;
      for (const [call, changes] of all) if (changes.some((x, k) => k % 2 === 1 && x[0] !== 0)) errors.push(`${where}: in a ${call} lead a second change moves the bell in place 1, so no one bell leads the bar`);
      if (plain.length % 2) errors.push(`${where}: a lead of ${plain.length} rows ends in the middle of a bar`);
      else leads.set(m.id, plain.length);
    } catch (e) {
      errors.push(`${where}: ${(e as Error).message}`);
    }
  });
  const rings = new Map((c.rings ?? []).map((r) => [r.id, r]));
  if (rings.size !== (c.rings?.length ?? 0)) errors.push("rings: two have the same id");
  c.rings?.forEach((r, i) => {
    const where = `rings[${i}] "${r.id}"`;
    if (r.steps.some((s, k) => k > 0 && s >= r.steps[k - 1]!)) errors.push(`${where}: steps go down from the treble, each bell lower than the last`);
    const working = r.steps.length - (r.cover ? 1 : 0);
    for (const id of r.methods) {
      const m = methods.get(id);
      if (!m) errors.push(`${where}: unknown method "${id}"`);
      else if (m.bells !== working) errors.push(`${where}: method "${id}" is for ${m.bells} bells, and ${working} change here`);
    }
    if (new Set(r.methods.map((id) => leads.get(id))).size > 1) errors.push(`${where}: its methods have leads of different lengths`);
  });
  const usedRings = new Set<string>();
  const known = new Map<string, boolean>();
  const comesRound = (m: MethodSpec & { id: string }, n: number): boolean => {
    const key = `${m.id}:${n}`;
    if (!known.has(key)) known.set(key, compose(m, n, new Rng(key)) !== undefined);
    return known.get(key)!;
  };
  c.forms.forEach((f, i) => {
    /** Bars of the touch being rung, up to section j. */
    let bars = 0;
    f.sections.forEach((s, j) => {
      const p = s.ringing;
      if (!p) return;
      const where = `forms[${i}].sections[${j}].ringing`;
      if (c.parts) errors.push(`${where}: ringing is for styles without parts`);
      if (s.hocket) errors.push(`${where}: the bells are the arp, so there is no line to hocket`);
      if (bpb < 4) errors.push(`${where}: two rows need at least 4 beats in a bar`);
      if (!s.roles.includes("arp")) errors.push(`${where}: needs the arp role, which rings the bells`);
      const ring = rings.get(p.ring);
      if (!ring) return void errors.push(`${where}: unknown ring "${p.ring}"`);
      usedRings.add(ring.id);
      if (s.progression === undefined) warnings.push(`${where}: bind a progression for the bells to walk through`);
      const walk = c.progressions.find((x) => x.id === s.progression);
      if (walk && walk.chords.some((x) => x.beats !== walk.chords[0]!.beats || x.beats % bpb)) errors.push(`${where}: the chords of "${walk.id}" last different times or parts of a bar; the bells need them equal and whole`);
      if (!p.changes) return;
      bars += s.bars;
      const next = f.sections[j + 1]?.ringing;
      if (next?.changes && next.ring === p.ring) return;
      for (const id of ring.methods) {
        const m = methods.get(id);
        const lead = leads.get(id);
        if (!m || !lead || m.bells !== ring.steps.length - (ring.cover ? 1 : 0)) continue;
        if ((2 * bars) % lead) errors.push(`${where}: the touch ends after ${2 * bars} rows, in the middle of a ${lead}-row lead of "${id}"`);
        else if (!comesRound(m, (2 * bars) / lead)) errors.push(`${where}: no touch of ${2 * bars} rows of "${id}" is true and comes round`);
      }
      bars = 0;
    });
  });
  for (const id of rings.keys()) if (!usedRings.has(id)) warnings.push(`rings "${id}": no section rings it`);
}

export function validateCorpus(input: unknown): ValidationResult {
  const parsed = StyleCorpus.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
      warnings: [],
    };
  }
  const c = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  const bpb = c.beatsPerBar;

  if (c.compound && (bpb % 3 || c.beatGroups)) {
    errors.push("compound: use a multiple of three quarter notes per bar and omit beatGroups");
  }
  if (c.beatGroups && c.beatGroups.reduce((sum, beats) => sum + beats, 0) !== bpb) {
    errors.push(`beatGroups: must sum to beatsPerBar (${bpb})`);
  }

  checkNames(c, errors, warnings);
  if (c.tempo.min > c.tempo.max) errors.push(`tempo: min ${c.tempo.min} > max ${c.tempo.max}`);
  if (c.melody.low >= c.melody.high) errors.push(`melody: low ${c.melody.low} >= high ${c.melody.high}`);
  if (c.melody.high - c.melody.low < 12) warnings.push("melody: range narrower than an octave");

  const roles = new Map<Role, number>();
  c.instruments.forEach((inst, i) => {
    if (roles.has(inst.role)) errors.push(`instruments[${i}]: duplicate role "${inst.role}"`);
    roles.set(inst.role, i);
  });

  const ids = new Set<string>();
  const uniq = (kind: string, id: string) => {
    const key = `${kind}:${id}`;
    if (ids.has(key)) errors.push(`${kind}: duplicate id "${id}"`);
    ids.add(key);
  };

  const patches = new Set((c.patches ?? []).map((p) => p.id));
  const patched = new Set<string>();
  c.bodies?.forEach((b, i) => {
    uniq("patch", b.id);
    patches.add(b.id);
    if (b.partials.every((p) => p.decay > 9)) warnings.push(`bodies[${i}] "${b.id}": every partial rings past the 9 s a note may last`);
  });
  (c.patches ?? []).forEach((p, i) => {
    uniq("patch", p.id);
    for (const w of patchWarnings(p)) warnings.push(`patches[${i}] "${p.id}": ${w}`);
  });
  const checkPatch = (where: string, inst: { role: Role; patch?: string | undefined }) => {
    if (inst.patch === undefined) return;
    patched.add(inst.patch);
    if (!patches.has(inst.patch)) errors.push(`${where}: unknown patch "${inst.patch}"`);
    else if (inst.role === "drums") warnings.push(`${where}: drums play the kit; patch "${inst.patch}" is ignored`);
  };
  c.instruments.forEach((inst, i) => checkPatch(`instruments[${i}]`, inst));
  checkParts(c, patches, patched, errors, warnings);
  checkRounds(c, errors, warnings);
  checkRinging(c, errors, warnings);
  if (c.synthKit) for (const w of kitWarnings(c.synthKit)) warnings.push(`synthKit: ${w}`);

  c.progressions.forEach((p, i) => {
    uniq("progression", p.id);
    let total = 0;
    p.chords.forEach((ch, j) => {
      total += ch.beats;
      try {
        parseRoman(ch.symbol);
      } catch (e) {
        errors.push(`progressions[${i}].chords[${j}]: ${(e as Error).message}`);
      }
    });
    if (Math.abs(total / bpb - Math.round(total / bpb)) > EPS) {
      errors.push(`progressions[${i}] "${p.id}": ${total} beats is not a whole number of ${bpb}-beat bars`);
    }
  });

  c.motifs.forEach((m, i) => {
    uniq("motif", m.id);
    m.notes.forEach((n, j) => {
      if (n.t >= m.lengthBeats - EPS) errors.push(`motifs[${i}] "${m.id}".notes[${j}]: onset ${n.t} outside length ${m.lengthBeats}`);
      if (n.t + n.d > m.lengthBeats + 1 + EPS) warnings.push(`motifs[${i}] "${m.id}".notes[${j}]: rings ${n.t + n.d - m.lengthBeats} beats past the pattern`);
      if (n.approach && m.role !== "bass") warnings.push(`motifs[${i}] "${m.id}": approach tones only apply to bass`);
    });
  });

  c.comping.forEach((p, i) => {
    uniq("comping", p.id);
    p.hits.forEach((h, j) => {
      if (h.t >= p.lengthBeats - EPS) errors.push(`comping[${i}] "${p.id}".hits[${j}]: onset ${h.t} outside length ${p.lengthBeats}`);
    });
  });

  c.drums.forEach((p, i) => {
    uniq("drums", p.id);
    const steps = bpb * p.stepsPerBeat;
    let any = false;
    for (const lane of DRUM_LANES) {
      const s = p.lanes[lane];
      if (s.length === 0) continue;
      any = true;
      if (s.length !== steps) errors.push(`drums[${i}] "${p.id}".${lane}: ${s.length} steps, expected ${steps} (${bpb} beats x ${p.stepsPerBeat})`);
      if (!/^[Xxo.]*$/.test(s)) errors.push(`drums[${i}] "${p.id}".${lane}: only X x o . allowed`);
    }
    if (!any) errors.push(`drums[${i}] "${p.id}": all lanes empty`);
  });

  // Where bells ring, the arp and the voices have the changes for their material.
  const rung = (role: Role) => c.forms.every((f) => f.sections.every((s) => s.ringing || !s.roles.includes(role))) && c.rings !== undefined;
  // A role whose parts are all voices has the rounds for its material.
  const sings = (role: Role) => c.parts?.some((p) => p.voice && p.role === role) === true && c.parts.every((p) => p.voice || p.role !== role);
  const needs: Record<Role, () => boolean> = {
    lead: () => c.motifs.some((m) => m.role === "lead") || sings("lead") || rung("lead"),
    counter: () => sings("counter") || rung("counter") || c.motifs.some((m) => m.role === "counter" || m.role === "lead")
      || c.forms.every((f) => f.sections.every((s) => !s.roles.includes("counter") || s.hocket)),
    arp: () => c.motifs.some((m) => m.role === "arp") || rung("arp"),
    bass: () => c.motifs.some((m) => m.role === "bass"),
    pad: () => c.comping.some((p) => p.role === "pad"),
    comp: () => c.comping.some((p) => p.role === "comp"),
    drums: () => c.drums.some((p) => p.kind === "groove"),
  };
  const used = new Set<Role>();
  const palettes = new Set(
    [...c.progressions, ...c.motifs, ...c.comping, ...c.drums].map((m) => m.palette).filter((p) => p !== undefined),
  );
  c.forms.forEach((f, i) => {
    uniq("form", f.id);
    if (f.tempo && f.tempo.min > f.tempo.max) errors.push(`forms[${i}] "${f.id}": tempo min ${f.tempo.min} > max ${f.tempo.max}`);
    if (f.palette !== undefined && !palettes.has(f.palette)) {
      warnings.push(`forms[${i}] "${f.id}": no material is tagged with palette "${f.palette}"`);
    }
    const formRoles = new Set(roles.keys());
    const overridden = new Set<Role>();
    (f.instruments ?? []).forEach((inst, k) => {
      if (overridden.has(inst.role)) errors.push(`forms[${i}].instruments[${k}]: duplicate role "${inst.role}"`);
      checkPatch(`forms[${i}].instruments[${k}]`, inst);
      overridden.add(inst.role);
      formRoles.add(inst.role);
    });
    f.sections.forEach((s, j) => {
      if (s.hocket) {
        const where = `forms[${i}].sections[${j}].hocket`;
        if (c.parts) errors.push(`${where}: hocket is for styles without parts`);
        if (!s.roles.includes("arp") || !s.roles.includes("counter")) errors.push(`${where}: needs both arp and counter roles`);
        if (s.hocket.length % bpb !== 0) errors.push(`${where}: use a whole number of steps per beat`);
        if (!s.hocket.includes("a") || !s.hocket.includes("c")) errors.push(`${where}: give notes to both a and c`);
      }
      if (s.round) for (const p of c.parts ?? []) if (p.voice) used.add(p.role);
      if (s.progression !== undefined && !c.progressions.some((p) => p.id === s.progression)) {
        errors.push(`forms[${i}].sections[${j}]: unknown progression "${s.progression}"`);
      }
      for (const r of s.roles) {
        used.add(r);
        if (!formRoles.has(r)) errors.push(`forms[${i}].sections[${j}]: role "${r}" has no instrument`);
      }
    });
  });
  for (const p of palettes) {
    if (!c.forms.some((f) => f.palette === p)) warnings.push(`palette "${p}" is never used by a form`);
  }
  for (const r of used) {
    if (!needs[r]()) errors.push(`role "${r}" is used in a form but has no material (motifs/comping/drums)`);
  }
  for (const r of roles.keys()) {
    if (!used.has(r)) warnings.push(`instrument for role "${r}" is never used by any form`);
  }
  for (const id of patches) {
    if (!patched.has(id)) warnings.push(`patch "${id}" is not used by any instrument`);
  }

  return errors.length ? { ok: false, errors, warnings } : { ok: true, corpus: c, warnings };
}
