/**
 * A style's own sounds as the synth takes them: its patches by name and its
 * modelled drum kit (see corpus/patch.ts). Kept apart from the synth so the
 * main thread can build one without bundling the voices.
 */
import type { Body, Kit, Patch } from "../corpus/patch.js";
import type { ScoreNote } from "./types.js";

export interface SoundSet {
  /** A note names one in `patch`. */
  patches?: Record<string, Patch>;
  /** Struck bodies, which a note names in `patch` too. */
  bodies?: Record<string, Body>;
  kit?: Kit;
}

/** A style's declared sounds. Undefined for styles using only stock voices and kits. */
export function styleSound(corpus: { patches?: (Patch & { id: string })[] | undefined; bodies?: (Body & { id: string })[] | undefined; synthKit?: Kit | undefined }): SoundSet | undefined {
  if (!corpus.patches?.length && !corpus.bodies?.length && !corpus.synthKit) return undefined;
  return {
    ...(corpus.patches?.length && { patches: Object.fromEntries(corpus.patches.map((p) => [p.id, p])) }),
    ...(corpus.bodies?.length && { bodies: Object.fromEntries(corpus.bodies.map((b) => [b.id, b])) }),
    ...(corpus.synthKit && { kit: corpus.synthKit }),
  };
}

/** The mix level of each part that sets its own (see corpus `parts`). Undefined for a style without parts. */
export function partLevels(corpus: { parts?: { id: string; role: string; volume?: number | undefined }[] | undefined }): Record<string, number> | undefined {
  if (!corpus.parts?.length) return undefined;
  return Object.fromEntries(corpus.parts.filter((p) => p.volume !== undefined && p.role !== "drums").map((p) => [p.id, p.volume!]));
}

/**
 * Whether a note plays one of the style's patches or bodies. Only the synth has those, so it plays the note
 * under the samples engine too. (Drums stay with the engine: sampled there, the declared kit in the synth.)
 */
export function playsPatch(n: ScoreNote, sound: SoundSet | undefined): boolean {
  return n.role !== "drums" && n.patch !== undefined && (sound?.patches?.[n.patch] !== undefined || sound?.bodies?.[n.patch] !== undefined);
}
