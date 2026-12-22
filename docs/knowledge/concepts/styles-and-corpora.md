---
type: Concept
title: Styles and corpora
description: A style is a prose brief plus an LLM-written JSON corpus of musical material, compiled and loudness-calibrated by Bazel; this page explains the pipeline and lists every style.
resource: ../../../styles
tags: [styles, corpus, pipeline, catalog]
status: stable
generated: { by: claude-code/claude-opus-5-5, at: 2026-11-13T00:00:00Z }
sources:
  - id: readme
    resource: ../../../README.md
    title: README
---

# Styles and corpora

Each style lives in `styles/<id>/`:

| File | Role |
| --- | --- |
| `brief.md` | Prose description of the music: the input to generation. |
| `corpus.json` | The material, conforming to the [corpus schema](../modules/corpus.md). Checked in, so builds need no API key. |
| `BUILD.bazel` | A `music_style` target with the FM `bank` and UI `color`, plus a `corpus` copy for tests. |

`styles/BUILD.bazel` holds the `STYLES` list, the `style_pack` that merges
them into the `styles.json` the app fetches, `style_samples` (see
[samples](../build/samples.md)) and the `regen` alias.

## Pipeline

1. **Write** `brief.md`.
2. **Generate** with `bazel run //styles:regen -- styles/<id>`
   ([guide](../guides/regenerate-style.md)): Claude returns structured JSON
   against the schema, the build's validator checks it, errors are fed back for
   up to two repair rounds.
3. **Compile** at build time with `music_style` → `tools/stylec`: validate (an
   invalid corpus fails the build), attach bank and colour, and calibrate
   per-instrument CC7 levels and a style gain by rendering through the FM synth.
4. **Pack** into `styles.json` and fetch samples.
5. **Play**: the [engine](../modules/engine.md) recombines the material endlessly.

Claude (Opus 5.5) wrote the original eighteen corpora during development.
Astra added Orbital Glass and Midnight Platform. Grok added Courtyard Nine
and Low Log. Neon added Tokyo Fusion, Codex added Lantern Current and Claude
(Opus 5.6) added The Long Way Round.[^readme]

# Catalog

| id | Title | FM bank |
| --- | --- | --- |
| `metroid` | Metroid Vibes | 14 |
| `retro` | Retro Games | 58 |
| `lofi` | Lo-fi Hip Hop | 72 |
| `jazz_trio` | Jazz Piano Trio | 68 |
| `minimalist` | Minimalist Piano | 72 |
| `monkey_island` | Monkey Island Vibes | 1 |
| `electro_swing` | Electro Swing | 72 |
| `synthwave` | Synthwave | 68 |
| `bossa_nova` | Bossa Nova | 72 |
| `funk` | 70s Funk | 72 |
| `western` | Spaghetti Western | 68 |
| `celtic` | Celtic Tavern (jigs in 6/8) | 1 |
| `musette` | Café Musette (3/4 valse) | 68 |
| `liquid_dnb` | Liquid Drum & Bass | 68 |
| `castlevania` | Castlevania Vibes | 68 |
| `jrpg` | 16-bit JRPG | 68 |
| `disco` | Mirrorball Disco | 68 |
| `baroque` | Baroque Court (trills, ritardando, Picardy third) | 68 |
| `orbital_glass` | Orbital Glass (7/4 as 2+2+3) | 68 |
| `midnight_platform` | Midnight Platform (5/4 as 3+2 jazz quintet) | 68 |
| `courtyard_nine` | Courtyard Nine (9/8 aksak 2+2+2+3, double harmonic) | 68 |
| `low_log` | Low Log (4/4, the tune is in the bass) | 68 |
| `tokyo_fusion` | Tokyo Fusion (80s Japanese jazz fusion, 3 coastal-to-midnight scenes) | 68 |
| `lantern_current` | Lantern Current (12/8, marimba and plucked strings in hocket) | 68 |
| `long_way_round` | The Long Way Round (change ringing in 7/4 as 3+3+1, no drums) | 68 |

Some forms are *areas* (e.g. Metroid's Crateria, Brinstar, Norfair) with their
own tempo, keys and instrument swaps, using material tagged with the same
palette. To add a style: [add a style](../guides/add-a-style.md).

## Sharing a line in compound meter

In [Lantern Current](../../../styles/lantern_current/brief.md), `beatsPerBar: 6`
and `compound: true` give four dotted-quarter pulses per bar. The score and
MIDI file show 12/8. Pattern times and BPM still count quarters, so the
twelve eighths start at 0, 0.5, 1 and so on through 5.5.

A section with both `arp` and `counter` can split one ostinato between them.
For example, `"hocket": "accaccacaaca"` gives the marimba the first attack
and the plucked string the next two, if all three eighths are played.
Rests keep their place. The players exchange letters every `melody.phraseBars`
bars. Omit `hocket` for an independent countermelody. This works in styles
that arrange by role, without a `parts` block.

## Singing a round

Elsewhere the arranger develops short motifs. A `rounds` entry is a whole tune
in phrases, played as written by the parts marked `voice`, each a phrase
behind the last. A section asks for it with `round`: how many `voices`,
whether they come in `oneByOne`, and how much of the tune is `known` from its
start to its end. A share that rises gathers the tune note by note, spread
over its whole length; one that falls takes the newest notes away first. Bind
a `progression` the round was written for. `validateCorpus` warns when two
phrases hold a semitone or move in octaves, or a note sits a semitone above
its chord. See [All at Once](../../../styles/all_at_once/brief.md) and
`src/engine/round.ts`.

## Ringing changes

A section with `ringing` has no tune. The `arp` plays a set of bells (`rings`)
through the rows of a method (`methods`, in place notation): from one row to
the next a bell moves at most one place, no row comes twice, and the last row
is the order it started from. A bar holds two rows and a breath, so 7/4 as
3+3+1 fits six bells in eighths. Consecutive sections with `changes: true` on
the same ring are one *touch*, composed afresh for each piece by
`compose` in `src/theory/changes.ts`. `validateCorpus` checks that the
notation can be rung and that a touch of that length exists.

The rest follows from the bells. The `lead` sings the bell that leads each bar
and the `counter` the one lying last. The chords are the bound progression's,
reordered: each goes to a chord that follows it somewhere in the progression,
whichever holds the bells best. Write a progression as a long walk with
several ways on from each chord. In mid-touch, a section with a different
progression tends to open on its first chord.

`bodies` are struck sounds built from their partials (bells, bowls, bars), and
an instrument names one in `patch`. Synth and Samples both play them. FM and
Save MIDI use the instrument's `program`. See
[The Long Way Round](../../../styles/long_way_round/brief.md),
`src/engine/ringing.ts` and `src/sound/struck.ts`.

[^readme]: README
