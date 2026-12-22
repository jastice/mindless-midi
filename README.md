# Mindless Midi

Endless background music in a browser tab. Pick one or more styles (Metroid
Vibes, Retro Games, Lo-fi Hip Hop, Jazz Piano Trio, Minimalist Piano, Monkey
Island Vibes, Electro Swing, Synthwave, Bossa Nova, 70s Funk, Spaghetti
Western, Celtic Tavern, Café Musette, Liquid Drum & Bass, Castlevania Vibes,
16-bit JRPG, Mirrorball Disco, Baroque Court, Orbital Glass, Midnight Platform,
Courtyard Nine, Low Log, Tokyo Fusion, Lantern Current, The Long Way Round) and it plays forever, never repeating, without streaming anything: every note
is arranged and synthesized live in the
page.

**Live:** https://mindless-midi.trurl.systems/ (the old GitHub Pages address redirects here)

- **LLM-seeded.** Claude, Astra, Grok, Neon, and Codex author each style's checked-in *corpus*: chord
  progressions, motifs, bass and arpeggio ostinatos, comping rhythms, drum
  grooves, song forms, instrumentation. The corpora are checked in, so builds
  are hermetic and need no API key.
- **Algorithmically arranged.** In the browser, a seeded arranger picks key,
  tempo and form for each piece, binds material to sections, develops lead
  motifs (sequence, inversion, mutation, cadences), voice-leads the chords,
  swings and humanizes, and rotates between your selected styles. A style can
  also ask for trills on long notes, a ritardando into the final chord and a
  Picardy third (Baroque Court asks for all three). Optional beat groups let
  melodies land naturally in additive meters: Orbital Glass uses 7/4 (2+2+3)
  with drifting bell figures; Midnight Platform is a 5/4 (3+2) jazz quintet;
  Courtyard Nine is a 9/8 aksak (2+2+2+3) in a double-harmonic mode, so a flat
  second can lean against a major third. Low Log stays in 4/4 and puts the
  tune in a late, hummable bass cell; the chords follow a half-beat behind.
  Lantern Current rolls in 12/8. A marimba and a plucked string share a
  single line, swapping notes every four bars. Try seeds `RIVER` for flute,
  `LANTERN` for muted horn or `NIGHT` for vibraphone with only this style selected.
  The Long Way Round rings real English changes: bells that may only swap with a
  neighbour go through every order of five there is, once each, and home. The
  other players sing whichever bell leads and whichever lies last, the bells
  choose the way through the chords, and the page draws their path.
- **Still just MIDI, played like it means it.** The arranger writes notes,
  velocities, program changes and pitch bend (slides, swells, accents, chokes),
  and **Save MIDI** keeps all of it. By default *Synth* (modelled instruments,
  nothing to download) or *Samples* (recorded instruments, downloaded on
  demand) render per-instrument stems in a worker, where velocity shapes tone,
  and mix them through a per-style studio bus: ducking from the kick, drive on
  kick and bass, parallel drum compression, mono low end, reverb, echo and tape,
  with a leveller that keeps quiet sections quiet. *FM chip* sends the notes to
  [libADLMIDI](https://github.com/Wohlstand/libADLMIDI) (Nuked OPL3 emulation,
  WebAssembly) in an AudioWorklet with classic DOS-era patch banks.
- **Bazel all the way.** Corpus validation, loudness calibration, bundling, the
  static site, the dev server and deployment are all Bazel targets.

## Quick start

Requires [Bazelisk](https://github.com/bazelbuild/bazelisk) (Bazel 9.2 is pinned
in `.bazelversion`). Everything else, including Node, is fetched by Bazel.

```bash
bazel run //site:serve
```

Then open http://localhost:8080. Other entry points:

```bash
bazel test //...
```

```bash
bazel build //site
```

```bash
bazel run //tools/render -- --styles lofi,jazz_trio --seconds 120 --out /tmp/mix.wav --midi /tmp/mix.mid
```

In the page: <kbd>Space</kbd> plays/pauses, <kbd>N</kbd> skips to the next piece, and
**⤓ MIDI** downloads the last 10 minutes as a `.mid`. **↻ Reseed** starts over with a
new random seed. Under the score, **◂ past** and **future ▸** (or <kbd>←</kbd> and
<kbd>→</kbd>) step through a piece's segments: its sections, then its ending, after which
comes the next piece. Going back first restarts the segment you are in if it has been
playing a few seconds. The number between them is the place: `3.4` is piece 3, segment 4.
While a jump waits for its samples to download, it pulses. The progress bar is the piece
cut into the same segments (the gaps are the joins): drag along it to pick one, and let go
to jump there.

The URL is the session: it carries the seed, the place in it (`at=13.4` is piece 13,
bar 4, updated every bar), the style selection and the sound engine, so a link reproduces
the same music from the same spot (a link without `styles` means all of them). Opening the
page without a link picks up the last session you played, from where you left off; browsers
won't start audio on their own, so press Play to continue. A position is replayed from the
seed, so it lands on the same piece as long as the style selection hasn't changed along the
way; within a session, going back always replays what actually played.
The system's play/pause keys, and its previous/next keys (which step by piece; previous
restarts the current piece first if it has been playing a few seconds), work through
the Media Session API, as does the now-playing widget; because browsers only route them
to pages with a media element playing, a silent looping clip plays alongside the music
(`src/app/media_anchor.ts`).

### Synthesis bench

```bash
bazel run //src/bench:serve
```

A separate app (http://localhost:8090) that renders one score through every
engine offline (FM as shipped, FM through the bus, synths, samples, and an
experimental Magenta DDSP neural lead), loudness-matches them and lets you A/B
them at the same playhead, blind if you like, with per-instrument solos and a
spectrogram. CI deploys it to its own Cloudflare Pages project (see
Deploying); `bazel run //src/bench:deploy` publishes it to a `bench-pages`
branch by hand instead.

## How it fits together

For a fuller map (every module, app, build rule and how-to guide), see the
knowledge base in [docs/knowledge](docs/knowledge/index.md).

![Architecture: style briefs are turned into corpora by Claude, validated and calibrated by Bazel rules, then played by the engine through an AudioWorklet or rendered offline](docs/architecture.svg)

- `src/theory`: seeded RNG, modes, roman-numeral chord parsing, chord-scales,
  voice-leading.
- `src/corpus`: the corpus schema (zod). Its field descriptions double as the
  generation instructions sent to Claude. Also the validator, and `sound.ts`,
  which declares the instruments each style can sound and the key range of
  each part (the arranger takes its registers from it, and a test keeps it
  inside). Forms can be
  *areas* (e.g. Metroid's Crateria, Brinstar, Norfair, Maridia, Wrecked Ship)
  with their own tempo, keys and instrument swaps, using material tagged with
  the same palette.
- `src/engine`: `Conductor` strings pieces together forever; `Piece` plans one
  piece (key, tempo, form, repeats, orchestration changes) and renders it bar by
  bar; `parts.ts` writes drums, ostinatos, chords and developed melodies. It is
  deterministic: the same seed gives the same music.
- `src/audio`: the sample-accurate event queue, the output leveler (calibrated
  style gain, slow ±6 dB auto-gain, soft limiter) and the AudioWorklet
  processor. Scheduling is driven by ticks from the audio thread rather than
  timers, so playback keeps going in background tabs.
- `src/sound`: the other engines. DSP voices (modal piano, FM e-piano,
  Karplus-Strong, PolyBLEP subtractive, analog kit), the sampler (SFZ and GM
  soundfont instruments, per-style drum kits), the schedulable mix bus, the
  render worker and the stem worklet.
- `src/bench`: the synthesis bench.
- `src/app`: the page.
- `tools/generate`: regenerates corpora with Claude.
- `tools/stylec`: the build-time style compiler used by the rules.
- `tools/samples`: the offline sample packaging step and reach check (see `style_samples`).
- `tools/packs`: writes sample pack manifests (`samples/`) from upstream, by hand.
- `tools/render`: offline WAV/MIDI rendering and loudness calibration (Node + the same WASM synth).
- `tools/social`: the link-preview card; `tools/social/render.sh` re-renders `src/app/social.png` (headless Chrome) after you edit `card.html`.
- `site`: assembles the static site; dev server; deploy target.

## Bazel rules

Custom rules live in `bazel/`:

| Rule / macro | File | What it does |
| --- | --- | --- |
| `music_style` | `bazel/music.bzl` | Validates a corpus (an invalid corpus fails the build), binds the FM bank and UI colour, and calibrates per-instrument CC7 levels plus a style gain by rendering through the synth. `--output_groups=+calibration` emits a report. |
| `style_pack` | `bazel/music.bzl` | Merges styles into the `styles.json` the app fetches. |
| `style_samples` | `bazel/music.bzl` | Packages, offline, the sample files the styles' declarations (`sound.json`, from `music_style`) can reach, from the sample packs each style declares (`music_style(packs = ..., kit = ...)`). The site serves them as `samples/`. Fails, naming the style, keys and pack, if a declared range reaches a pack the style does not declare. `--output_groups=+report` lists the files; `superset` holds every declared file, for the dev servers. |
| `sample_kit`, `sample_pack` | `bazel/samples.bzl` | A drum kit of `@samples` hits; a whole pack (`@samples//<pack id>`), declared by the `samples` extension from the checked-in manifests and `samples/instruments.json`. |
| `gh_pages_deploy` | `bazel/deploy.bzl` | `bazel run` target that commits the built site to a branch and pushes it. |
| `stamp_build_info` | `bazel/stamp.bzl` | Fills the footer's build line (commit hash linked to GitHub) from workspace status. Needs `--config=stamp`. |
| `ts_lib`, `ts_test`, `ts_binary` | `bazel/ts.bzl` | Repo conventions over rules_ts/rules_js (browser vs Node tsconfig, `node:test` tests). |

Third-party rules: `aspect_rules_js`, `aspect_rules_ts`, `aspect_rules_esbuild`,
`bazel_lib`, `rules_nodejs`.

## Regenerating a style with Claude

```bash
bazel run //styles:regen -- styles/metroid
```

This sends `styles/metroid/brief.md` to Claude (`claude-opus-5-5`, adaptive
thinking, structured JSON output against the corpus schema), runs the same
validator the build uses, feeds any errors back for up to two repair rounds,
and overwrites `styles/metroid/corpus.json`. Several directories can be passed
at once. Credentials come from `ANTHROPIC_API_KEY` or an `ant auth login`
profile. Use `--dry-run` to print the prompts without calling the API, and
`--model <id>` to pick another model. Review the diff, rebuild (which
re-calibrates loudness), listen, commit.

The original eighteen corpora were written by Claude (Opus 5.5) directly
during development. Astra added Orbital Glass and Midnight Platform. Grok added
Courtyard Nine and Low Log. Neon added Tokyo Fusion. Codex added Lantern Current. Claude
(Opus 5.6) added The Long Way Round. Running
the generation tool replaces the selected corpus with an API-generated one.

### Adding a style

1. Create `styles/<id>/brief.md` describing the music.
2. Run `bazel run //styles:regen -- styles/<id>`.
3. Add `styles/<id>/BUILD.bazel` (copy another style's) and pick an FM `bank`
   (libADLMIDI embedded bank number; e.g. 1 = Bisqwit, 14 = Doom's Bobby
   Prince set, 58 = The Fat Man, 68 = Nguyen/Wohlstand 4-op GM, 72 = DMXOPL3)
   and a `color`. Check the calibration report
   (`bazel build //styles/<id>:style --output_groups=+calibration`): an
   instrument stuck at CC7 127 is too quiet in that bank.
4. Add the id to `STYLES` in `styles/BUILD.bazel`.

## Deploying

The workflow in `.github/workflows/pages.yml` runs `bazel test //...` and
`bazel build --config=stamp //site` on every push to `main` and every PR.
`.github/workflows/pages-redirect.yml` publishes only a small redirect
(`.github/pages-redirect/`) to GitHub Pages when that directory changes (or via
manual dispatch), forwarding old links, with their path and session query, to
Cloudflare. This needs **Settings → Pages → Source: GitHub Actions**.

`.github/workflows/cloudflare.yml` deploys the real site: it builds `//site`
and publishes to Cloudflare Pages (production from a push to the `prod` branch, a preview URL per
same-repo PR). It does nothing until you set it up once:

1. Create the project: `npx wrangler pages project create <name>
   --production-branch prod` (or Workers & Pages → Create → Pages → Direct
   Upload in the dashboard).
2. Create an API token with the **Cloudflare Pages: Edit** permission, and note
   your account ID.
3. In the GitHub repo, add secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID`, and the variable `CLOUDFLARE_PAGES_PROJECT=<name>`.
4. Optional: enable Web Analytics for the project in the Cloudflare dashboard
   (cookieless, no consent banner needed).

The same workflow deploys the synthesis bench (`//src/bench:site`) as a
separate Pages project, `<project>-bench`, which it creates on first run.

A push to `main` only builds and tests. To release, fast-forward `prod/mindless` (or `prod/claudia` for DJ Claudia, which
deploys to the `dj-claudia` Pages project at djclaudia.trurl.systems):
`git push origin main:prod/mindless`.

To publish by hand to a `gh-pages` branch instead:

```bash
bazel run --config=stamp //site:deploy -- --dry-run
```

`--config=stamp` bakes the commit hash into the footer; without it the build
line is left out. Drop `--dry-run` to push. The site is fully static and uses relative URLs, so
it works from any sub-path or static host. It needs a secure context (HTTPS or
localhost) for AudioWorklet.

## Notes

- Synthesis uses 4 emulated OPL3 chips (72 two-operator voices) with Nuked OPL3,
  at roughly 4% of one CPU core. Offline it renders about 25x faster than
  realtime.
- Licensing: this project is [MIT](LICENSE). The bundled synth is not:
  libadlmidi-js is LGPL-3.0, and upstream libADLMIDI mixes GPL and LGPL by
  component (only the Nuked OPL3 profile is bundled here).
- The Samples engine plays recordings from [danigb/samples](https://github.com/danigb/samples)
  and [gleitz/midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts).
  Each source is converted once to a checked-in sample pack manifest
  (`samples/`, commit- and hash-pinned, with its licence), and Bazel downloads
  the packs each style declares. The site serves its own copies under
  `samples/`, so the page makes no requests to other hosts. Only what the
  styles can play ships: each style declares its instruments and key ranges,
  so a soundfont program contributes just the notes its parts can reach
  (about 2,900 files, 95 MB for all styles; a listener downloads the slice a
  piece needs). The files are not checked in. The recordings: Splendid Grand
  Piano (public domain), VCSL (CC0), D. Smolken double bass (CC0), Greg
  Sullivan's Wurlitzer (CC BY 3.0), MusyngKite (CC BY-SA 3.0), plus
  drum-machine and Sonic Pi kits (each style's `sample_kit`). The page credits
  the packs it has played, from the licence blocks (`samples/credits.json`). The
  bench streams the audio from each manifest's pinned upstream URL, and
  additionally loads the Magenta DDSP checkpoints (Apache 2.0).
- Dev console: `mindlessMidi.player` and `mindlessMidi.styles` are exposed for tinkering.
