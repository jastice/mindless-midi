/**
 * Page wiring: style picker, transport, now-playing, Media Session, and
 * persistence of the listener's choices. The URL carries the whole session
 * (seed, position in it, styles, sound) so a link shares exactly where you
 * are; localStorage holds the same for a bare reopen.
 */
import wasmUrl from "libadlmidi-js/dist/libadlmidi.nuked.browser.wasm";
import type { StyleBundle } from "../corpus/schema.js";
import { randomSeed } from "../theory/seed.js";
import { chordName } from "../theory/theory.js";
import { BellLines } from "./bells.js";
import { mediaAnchor } from "./media_anchor.js";
import { EXPRESSION, type Engine, Player, type Position, type TimedBar } from "./player.js";

/** Each engine is also an "edition" of the page: its look is in styles.css, keyed on `data-engine`. */
const ENGINES: { id: Engine; label: string; tag: string; edition: string; desc: string }[] = [
  { id: "synth", label: "Synth", tag: "modelled instruments", edition: "Edition I · Schematic", desc: "Modelled instruments (struck strings, plucks, analog voices), mixed in the studio. Nothing to download." },
  { id: "samples", label: "Samples", tag: "recorded instruments", edition: "Edition II · Field notes", desc: "Recorded instruments, downloaded as the music needs them (a few MB per style), mixed in the studio." },
  { id: "fm", label: "FM chip", tag: "OPL3 sound card", edition: "Edition III · FM", desc: "An emulated OPL3 FM chip with classic DOS-era patch banks. The original beepy-boopy sound." },
];
import { Roll } from "./roll.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`mindless-midi:${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(`mindless-midi:${key}`, value);
    } catch {
      /* private mode etc. */
    }
  },
};

/** A position as shown on the page and in links: "13.4" is piece 13, bar 4. */
function formatAt(p: Position): string {
  return `${p.piece + 1}.${p.bar + 1}`;
}

function parseAt(s: string | null): Position | undefined {
  const m = /^(\d{1,6})(?:\.(\d{1,6}))?$/.exec(s ?? "");
  if (!m) return undefined;
  const piece = Number(m[1]) - 1;
  const bar = Number(m[2] ?? 1) - 1;
  return piece >= 0 && bar >= 0 ? { piece, bar } : undefined;
}

function toast(text: string): void {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 2200);
}

async function main(): Promise<void> {
  const res = await fetch(new URL("styles.json", document.baseURI));
  const { styles } = (await res.json()) as { styles: StyleBundle[] };
  const byId = new Map(styles.map((s) => [s.id, s]));

  // A link carries the session it was made from; a bare visit picks up the last one played.
  const params = new URLSearchParams(location.search);
  const linked = params.get("seed");
  const savedSeed = linked ? null : store.get("seed");
  const seed = linked || savedSeed || randomSeed();
  const at = parseAt(linked ? params.get("at") : savedSeed ? store.get("at") : null);
  // Without `styles` a link means all of them, as it does to whoever made it.
  const wanted = (params.get("styles") ?? (linked ? "" : store.get("styles")) ?? "").split(",").filter((id) => byId.has(id));
  const selected = new Set(wanted.length ? wanted : styles.map((s) => s.id));
  const volume = Number(store.get("volume") ?? "0.8");
  const wantedEngine = params.get("sound") ?? store.get("sound") ?? "synth";
  const engine: Engine = ENGINES.some((e) => e.id === wantedEngine) ? (wantedEngine as Engine) : "synth";

  const player = new Player(
    styles.filter((s) => selected.has(s.id)),
    {
      seed,
      ...(at && { at }),
      engine,
      processorUrl: new URL("worklet.js", import.meta.url).href,
      wasmUrl: new URL(wasmUrl, import.meta.url).href,
      stemWorkletUrl: new URL("stem-worklet.js", import.meta.url).href,
      workerUrl: new URL("render-worker.js", import.meta.url).href,
      expression: EXPRESSION,
      weighted: true,
    },
  );
  player.setVolume(volume);
  // Handle for curious listeners in the dev console.
  Object.assign(window, { mindlessMidi: { player, styles } });
  const roll = new Roll($<HTMLCanvasElement>("roll"), player);
  roll.start();
  const bells = new BellLines($("bells"), player);
  bells.start();

  // --- Styles -------------------------------------------------------------
  const grid = $("styles");
  const cards = new Map<string, HTMLButtonElement>();
  for (const [n, s] of styles.entries()) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "style";
    card.style.setProperty("--swatch", s.color);
    card.setAttribute("aria-pressed", String(selected.has(s.id)));
    card.innerHTML = `<span class="dot" aria-hidden="true"></span><span class="no" aria-hidden="true"></span><span class="nm"><span class="t"></span><span class="badge">Now playing</span></span><span class="ds"></span>`;
    card.querySelector(".no")!.textContent = String(n + 1).padStart(2, "0");
    card.querySelector(".t")!.textContent = s.corpus.title;
    card.querySelector(".ds")!.textContent = s.corpus.description;
    card.addEventListener("click", () => {
      if (selected.has(s.id)) {
        if (selected.size === 1) return toast("Keep at least one style");
        selected.delete(s.id);
      } else {
        selected.add(s.id);
      }
      card.setAttribute("aria-pressed", String(selected.has(s.id)));
      player.setStyles(styles.filter((x) => selected.has(x.id)));
      // Before the first play this can change the piece the position names, and its sections.
      shownSeg = "";
      layoutKey = "";
      renderSeg();
      remember();
    });
    cards.set(s.id, card);
    grid.append(card);
  }

  // --- Sound engine -------------------------------------------------------
  const chips = $("engines");
  const chipFor = new Map<Engine, HTMLButtonElement>();
  for (const [n, e] of ENGINES.entries()) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "opt";
    chip.setAttribute("role", "radio");
    chip.innerHTML = `<span class="top"><span class="dot" aria-hidden="true"></span><span class="ltr" aria-hidden="true"></span></span><span class="nm"><span></span></span><span class="tag"></span>`;
    chip.querySelector(".ltr")!.textContent = String.fromCharCode(65 + n);
    chip.querySelector(".nm > span")!.textContent = e.label;
    chip.querySelector(".tag")!.textContent = e.tag;
    chip.title = e.desc;
    chip.addEventListener("click", () => {
      void player.setEngine(e.id);
      remember();
    });
    chipFor.set(e.id, chip);
    chips.append(chip);
  }
  const mb = (b: number) => `${(b / 1e6).toFixed(1)} MB`;
  function renderEngine(): void {
    const pending = player.pendingEngine;
    const shown = player.audibleEngine;
    const progress = player.loadProgress;
    // The rule above the option that is loading fills up like a progress bar.
    const loadingChip = pending ?? (progress !== null ? shown : null);
    for (const [id, chip] of chipFor) {
      chip.setAttribute("aria-checked", String(id === shown));
      chip.classList.toggle("pending", id === pending);
      const filling = id === loadingChip && progress !== null;
      chip.classList.toggle("filling", filling);
      chip.style.setProperty("--progress", filling ? String(progress) : "0");
      if (filling) chip.setAttribute("aria-label", `${ENGINES.find((x) => x.id === id)!.label}, loading ${Math.round(progress * 100)}%`);
      else chip.removeAttribute("aria-label");
      chip.tabIndex = id === shown ? 0 : -1;
    }
    const e = ENGINES.find((x) => x.id === shown)!;
    // The page re-dresses itself for the engine that is actually audible.
    if (document.documentElement.dataset.engine !== shown) {
      document.documentElement.dataset.engine = shown;
      roll.readTheme();
      bells.readTheme();
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--paper").trim());
    }
    $("edition").textContent = e.edition;
    let desc = player.loading ? "Loading samples…" : e.desc;
    if (pending) {
      const { bytes, rate } = player.downloads;
      const speed = rate ? ` at ${mb(rate)}/s` : "";
      const when = player.switchIn;
      desc =
        when === null
          ? `Getting ${ENGINES.find((x) => x.id === pending)!.label} ready: ${mb(bytes)} downloaded${speed}. Switching at the next phrase once enough is in.`
          : `${ENGINES.find((x) => x.id === pending)!.label} ready: switching in ${Math.ceil(when)} s.`;
    }
    $("engine-desc").textContent = desc;
    const credits = player.sampleCredits;
    const el = $("credits");
    el.hidden = !credits.length;
    if (credits.length) {
      el.textContent = `Sampled instruments: ${credits.join(", ")}.`;
    }
  }
  chips.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
    ev.preventDefault();
    const i = ENGINES.findIndex((x) => x.id === player.engine);
    const next = ENGINES[(i + (ev.key === "ArrowRight" ? 1 : ENGINES.length - 1)) % ENGINES.length]!;
    void player.setEngine(next.id);
    chipFor.get(next.id)?.focus();
    remember();
  });

  function shareUrl(): string {
    const u = new URL(location.href);
    u.search = "";
    u.searchParams.set("seed", player.seed);
    const here = player.position();
    if (here.piece || here.bar) u.searchParams.set("at", formatAt(here));
    if (selected.size !== styles.length) u.searchParams.set("styles", [...selected].join(","));
    if (player.engine !== "synth") u.searchParams.set("sound", player.engine);
    return u.href;
  }

  /** Keep a choice the listener just made for next time (a link's own settings are not choices). */
  function remember(): void {
    store.set("styles", [...selected].join(","));
    store.set("sound", player.engine);
    persist();
  }

  /** Mirror the session into the URL, and, once it is being played, into storage for the next bare visit. */
  function persist(): void {
    if (player.started) {
      store.set("seed", player.seed);
      store.set("at", formatAt(player.position()));
    }
    history.replaceState(null, "", shareUrl());
  }
  persist();
  addEventListener("pagehide", persist);
  $("seed").textContent = seed;
  /** Before the first play, the splash says where it will pick up. */
  function renderSplash(): void {
    const here = player.position();
    const resuming = here.piece > 0 || here.bar > 0;
    $("splash-text").textContent = `${resuming ? `Picks up at piece ${here.piece + 1}, bar ${here.bar + 1}. ` : "Press play. "}Every note is composed and played right here in your browser.`;
    $("splash-play").textContent = resuming ? "▶ Continue" : "▶ Start music";
    $("splash-play").setAttribute("aria-label", resuming ? "Continue music" : "Start music");
  }
  renderSplash();
  $("share").addEventListener("click", (e) => {
    e.preventDefault();
    navigator.clipboard?.writeText(shareUrl()).then(
      () => toast("Link copied — same seed, same place"),
      () => toast(shareUrl()),
    );
  });

  // --- Transport ----------------------------------------------------------
  const playBtn = $<HTMLButtonElement>("play");
  const splash = $("splash");
  // Lets the system's media keys reach the page (see media_anchor.ts); `render` keeps it in step.
  const holdMedia = mediaAnchor();
  async function toggle(): Promise<void> {
    if (!player.playing) holdMedia(true); // inside the click, before any await
    try {
      await player.toggle();
      splash.hidden = true;
    } catch (err) {
      console.error(err);
      toast(`Could not start audio: ${(err as Error).message}`);
    }
    render();
  }
  playBtn.addEventListener("click", toggle);
  $("splash-play").addEventListener("click", toggle);
  $("skip").addEventListener("click", () => {
    jump(() => player.stepPiece(1));
    if (!player.playing) {
      holdMedia(true);
      void player.play().then(() => (splash.hidden = true));
    }
  });
  const vol = $<HTMLInputElement>("volume");
  vol.value = String(volume);
  vol.addEventListener("input", () => {
    player.setVolume(Number(vol.value));
    store.set("volume", vol.value);
  });
  $("reseed").addEventListener("click", () => {
    jump(() => player.reseed(randomSeed()));
    $("seed").textContent = player.seed;
    // Until the new seed's first bar is heard, the display still shows the old one.
    lastKey = "";
    toast(`New seed: ${player.seed}`);
  });
  // Past and future step through the piece's segments; the number between is piece.segment.
  const seg = $("seg");
  let shownSeg = "";
  function renderSeg(): void {
    const s = player.segment();
    const seeking = player.seeking;
    const key = `${player.seed}.${s.piece}.${s.index}.${s.count}.${s.label}.${seeking}`;
    if (key === shownSeg) return;
    shownSeg = key;
    buildLayout(s.piece);
    scrub.setAttribute("aria-valuenow", String(s.index + 1));
    scrub.setAttribute("aria-valuetext", `${s.label}, section ${s.index + 1} of ${s.count}`);
    seg.textContent = `${s.piece + 1}.${s.index + 1}`;
    seg.title = `Piece ${s.piece + 1}, section ${s.index + 1} of ${s.count}${s.label ? ` (${s.label})` : ""}`;
    seg.classList.toggle("seeking", seeking);
  }
  // The progress bar is the piece cut into its sections. Drag over it to pick one, let go to jump there.
  const scrub = $("scrub");
  const bar = $("progress");
  const pickEl = document.createElement("div");
  pickEl.className = "pick";
  let layout: { label: string; start: number; bars: number }[] = [];
  let layoutKey = "";
  let layoutPiece = 0;
  let picked = -1;
  let dragging = false;
  const barsInPiece = () => (layout.length ? layout[layout.length - 1]!.start + layout[layout.length - 1]!.bars : 1);
  function buildLayout(piece: number): void {
    const key = `${player.seed}/${piece}`;
    if (key === layoutKey) return;
    layoutKey = key;
    layoutPiece = piece;
    layout = player.layout(piece) ?? [];
    const ticks = layout.slice(1).map((s) => {
      const t = document.createElement("i");
      t.className = "tick";
      t.style.left = `${(s.start / barsInPiece()) * 100}%`;
      return t;
    });
    bar.replaceChildren(...ticks, pickEl);
    scrub.setAttribute("aria-valuemax", String(layout.length || 1));
    pick(-1);
  }
  function sectionAt(e: PointerEvent): number {
    const r = bar.getBoundingClientRect();
    const here = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 0.9999) * barsInPiece();
    let i = layout.length - 1;
    while (i > 0 && layout[i]!.start > here) i--;
    return i;
  }
  /** Highlight a section of the bar (and name it under the bar) as the one a click would jump to; -1 for none. */
  function pick(i: number): void {
    if (i === picked) return;
    picked = i;
    const s = layout[i];
    pickEl.classList.toggle("on", !!s);
    if (s) {
      pickEl.style.left = `${(s.start / barsInPiece()) * 100}%`;
      pickEl.style.width = `${(s.bars / barsInPiece()) * 100}%`;
      $("prog-where").textContent = `jump to ${s.label} · section ${i + 1} of ${layout.length}`;
    } else {
      lastKey = "";
      describe(player.current());
    }
  }
  scrub.addEventListener("pointermove", (e) => {
    if (layout.length) pick(sectionAt(e));
  });
  scrub.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !layout.length) return;
    dragging = true;
    scrub.setPointerCapture(e.pointerId);
    pick(sectionAt(e));
  });
  scrub.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    const i = sectionAt(e);
    jump(() => player.goTo(layoutPiece, i));
    pick(-1);
  });
  scrub.addEventListener("pointercancel", () => {
    dragging = false;
    pick(-1);
  });
  scrub.addEventListener("pointerleave", () => {
    if (!dragging) pick(-1);
  });

  /** Make a move (to another segment, piece or seed) and show where it is heading. */
  function jump(move: () => void): void {
    move();
    afterJump();
  }
  function afterJump(): void {
    renderSeg();
    renderSplash();
    persist();
  }
  $("past").addEventListener("click", () => jump(() => player.step(-1)));
  $("future").addEventListener("click", () => jump(() => player.step(1)));
  $("midi").addEventListener("click", () => {
    const bytes = player.exportMidi(10);
    if (!bytes) return toast("Nothing played yet");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "audio/midi" }));
    a.download = `mindless-midi-${player.seed}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}.mid`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  document.addEventListener("keydown", (e) => {
    // (The sound options handle their own arrow keys.)
    if (e.defaultPrevented || e.repeat || e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === "Space") {
      e.preventDefault();
      void toggle();
    } else if (e.key === "n" || e.key === "N") {
      jump(() => player.stepPiece(1));
    } else if (e.key === "ArrowRight") {
      jump(() => player.step(1));
    } else if (e.key === "ArrowLeft") {
      jump(() => player.step(-1));
    }
  });

  // --- Now playing --------------------------------------------------------
  let lastKey = "";
  function describe(tb: TimedBar | undefined): void {
    const nowStyle = $("now-style");
    const meta = $("now-meta");
    const chord = $("now-chord");
    if (!tb) {
      if (!player.started) return;
      meta.textContent = player.playing ? "…" : "paused";
      return;
    }
    const i = tb.bar.info;
    const key = `${i.pieceSeed}:${i.barInPiece}:${player.playing}`;
    if (key === lastKey) return;
    lastKey = key;
    persist();
    nowStyle.textContent = i.styleTitle;
    nowStyle.style.setProperty("--swatch", byId.get(i.styleId)?.color ?? "");
    const meter = i.compound ? `${tb.bar.beats * 2}/8` : `${tb.bar.beats}/4`;
    meta.textContent = i.gap
      ? "next piece coming up"
      : `${i.area ? `${i.area} · ` : ""}${i.keyName} · ${meter} · ${tb.bar.bpm} bpm${player.playing ? "" : " · paused"}`;
    $("prog-piece").textContent = `Piece ${i.pieceIndex + 1}`;
    if (picked < 0) $("prog-where").textContent = i.gap ? "" : `${i.section} · bar ${i.barInPiece + 1} of ${i.pieceBars}`;
    const tonic = i.tonic;
    chord.replaceChildren(
      ...i.chords.flatMap((sym, k) => {
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = chordName(tonic, sym);
        const roman = document.createElement("span");
        roman.className = "roman";
        roman.textContent = sym;
        const parts: Node[] = [name, roman];
        if (k > 0) {
          const sep = document.createElement("span");
          sep.className = "sep";
          sep.textContent = "→";
          parts.unshift(sep);
        }
        return parts;
      }),
    );
    $("progress").style.setProperty("--p", String((i.barInPiece + 1) / i.pieceBars));
    for (const [id, card] of cards) card.classList.toggle("playing", id === i.styleId);
    document.title = `${player.playing ? "▶" : "❚❚"} ${i.styleTitle} · Mindless Midi`;
    if ("mediaSession" in navigator && i.barInPiece === 0) updateMediaSession(i.styleTitle, i.keyName, i.pieceIndex);
  }

  function updateMediaSession(title: string, keyName: string, piece: number): void {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `${title} — ${keyName}`,
      artist: "Mindless Midi",
      album: `Session ${player.seed}, piece ${piece + 1}`,
    });
  }
  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("play", () => void player.play());
    navigator.mediaSession.setActionHandler("pause", () => void player.pause());
    navigator.mediaSession.setActionHandler("previoustrack", () => jump(() => player.stepPiece(-1)));
    navigator.mediaSession.setActionHandler("nexttrack", () => jump(() => player.stepPiece(1)));
  }

  function render(): void {
    $("play-glyph").textContent = player.playing ? "❚❚" : "▶";
    $("play-word").textContent = player.playing ? "Pause" : "Play";
    playBtn.setAttribute("aria-label", player.playing ? "Pause" : "Play");
    holdMedia(player.playing);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = player.playing ? "playing" : "paused";
    lastKey = "";
    describe(player.current());
    renderSeg();
  }
  player.onChange(render);
  player.onChange(renderEngine);
  renderEngine();
  // Count down a queued switch.
  let wasBusy = false;
  setInterval(() => {
    const busy = player.pendingEngine !== null || player.loadProgress !== null;
    if (busy || wasBusy) renderEngine();
    wasBusy = busy;
  }, 200);
  // Cheap enough to poll; keeps the display in step with what is audible.
  setInterval(() => {
    describe(player.current());
    renderSeg();
  }, 200);
  render();
}

main().catch((err: unknown) => {
  console.error(err);
  document.body.insertAdjacentHTML("afterbegin", `<p style="padding:16px;color:#d93a18">Failed to start: ${String(err)}</p>`);
});
