/**
 * The way round. While a piece rings bells in changes (see engine/ringing.ts),
 * a strip under the score shows the whole touch from rounds to rounds: a
 * column for every row and a line for the path of every bell. The treble only
 * hunts, up and down like a pulse. The others are thrown off course at the end
 * of every lead, and one of them is drawn thick in the spot colour: the "blue
 * line" ringers learn a method by. What has been rung is inked. Under it stands
 * the row of the moment, the followed bell underlined.
 */
import type { RingingInfo } from "../engine/types.js";
import type { Player } from "./player.js";

const MAX_DPR = 2;

/** Where in its bar the ringing is: the row (0 or 1) and the place being struck, or none in the breath at the end of the bar. */
export function blowAt(beat: number, beatsPerBar: number, bells: number): { row: 0 | 1; place: number | undefined } {
  const row = Math.floor(beatsPerBar / 2);
  if (beat >= 2 * row) return { row: 1, place: undefined };
  const r = beat < row ? 0 : 1;
  return { row: r, place: Math.min(bells - 1, Math.floor(((beat - r * row) / row) * bells)) };
}

/** Rows of the touch rung once the row of the moment has begun, counting the rounds it starts from as 0. */
export function rowsRung(i: RingingInfo, row: 0 | 1): number {
  if (i.of) return i.rung - 1 + row;
  return i.home ? (i.touch?.length ?? 0) : 0;
}

export function caption(i: RingingInfo, row: 0 | 1): string {
  const softly = i.muffled ? " · half-muffled" : "";
  if (!i.of) return `Rounds${i.method ? ` · ${i.home ? "home from" : "next,"} ${i.method}` : ""}${softly}`;
  const call = i.call && row === 1 ? ` · ${i.call}!` : "";
  return `${i.method} · row ${rowsRung(i, row)} of ${i.extent ? "all " : ""}${i.of}${softly}${call}`;
}

/** The bell whose line is drawn thick: the lowest that changes places. */
export const followed = (i: RingingInfo): number => i.bells - (i.cover ? 2 : 1);

export class BellLines {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly what: HTMLElement;
  private readonly row: HTMLElement;
  private colours = { ink: "", spot: "", rule: "" };
  /** What is on show, so that nothing is redrawn until a blow falls. */
  private shown = "";
  private theme = 0;
  private width = 0;
  private height = 0;

  constructor(
    private readonly figure: HTMLElement,
    private readonly player: Player,
  ) {
    this.canvas = figure.querySelector("canvas")!;
    this.ctx = this.canvas.getContext("2d")!;
    this.what = figure.querySelector("#bells-what")!;
    this.row = figure.querySelector("#bells-row")!;
    this.readTheme();
    new ResizeObserver(() => {
      this.width = this.canvas.clientWidth;
      this.height = this.canvas.clientHeight;
    }).observe(this.canvas);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.readTheme());
  }

  readTheme(): void {
    const css = getComputedStyle(document.documentElement);
    const of = (name: string) => css.getPropertyValue(name).trim() || "#888";
    this.colours = { ink: of("--ink"), spot: of("--spot"), rule: of("--rule") };
    this.theme++;
  }

  start(): void {
    const frame = () => {
      this.update();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  private update(): void {
    const tb = this.player.started ? this.player.current() : undefined;
    const i = tb?.bar.info.ringing;
    if (!tb || !i) {
      // Between two bars, or paused on nothing, what was there stays.
      if (tb && !this.figure.hidden) {
        this.figure.hidden = true;
        this.shown = "";
      }
      return;
    }
    const { row, place } = blowAt(((this.player.now - tb.start) * tb.bar.bpm) / 60, tb.bar.beats, i.bells);
    const key = [tb.start, row, place, this.width, this.height, this.theme].join();
    if (key === this.shown) return;
    this.shown = key;
    this.figure.hidden = false;
    this.what.textContent = caption(i, row);
    this.row.replaceChildren(
      ...i.rows[row].map((bell, k) => {
        const b = document.createElement("b");
        b.textContent = String(bell + 1);
        b.classList.toggle("struck", k === place);
        b.classList.toggle("followed", bell === followed(i));
        return b;
      }),
    );
    this.draw(i, rowsRung(i, row));
  }

  private draw(i: RingingInfo, rung: number): void {
    const { canvas, ctx, colours } = this;
    const dpr = Math.min(devicePixelRatio || 1, MAX_DPR);
    const w = Math.round(this.width * dpr);
    const h = Math.round(this.height * dpr);
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    ctx.clearRect(0, 0, w, h);
    // The rounds it starts from, then every row.
    const rows = [Array.from({ length: i.bells }, (_, b) => b), ...(i.touch ?? [])];
    const pad = 5 * dpr;
    const x = (r: number) => pad + ((w - 2 * pad) * r) / Math.max(1, rows.length - 1);
    const y = (place: number) => pad + ((h - 2 * pad) * place) / (i.bells - 1);
    const places = rows.map((row) => {
      const at: number[] = [];
      row.forEach((bell, place) => (at[bell] = place));
      return at;
    });
    const path = (bell: number, from: number, to: number) => {
      ctx.beginPath();
      for (let r = from; r <= to; r++) ctx.lineTo(x(r), y(places[r]![bell]!));
      ctx.stroke();
    };
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const line = followed(i);
    // The followed bell last, over the others.
    for (const bell of [...rows[0]!.filter((b) => b !== line), line]) {
      const thick = bell === line;
      ctx.lineWidth = (thick ? 2.6 : bell === 0 ? 1.4 : 1) * dpr;
      ctx.strokeStyle = thick ? colours.spot : colours.ink;
      ctx.globalAlpha = thick ? 0.3 : 0.12;
      path(bell, rung, rows.length - 1);
      ctx.globalAlpha = thick ? 1 : bell === 0 ? 0.75 : 0.38;
      path(bell, 0, rung);
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = colours.rule;
    ctx.fillRect(Math.round(x(rung)), 0, Math.max(1, dpr), h);
    ctx.fillStyle = colours.spot;
    ctx.beginPath();
    ctx.arc(x(rung), y(places[rung]![line]!), 4 * dpr, 0, 2 * Math.PI);
    ctx.fill();
  }
}
