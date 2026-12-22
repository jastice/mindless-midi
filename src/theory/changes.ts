/**
 * Change ringing: the permutations English bell ringers have rung since the
 * 1600s. A few bells are struck one after another in an order (a row), then in
 * another, and so on. Three rules make it music and not a shuffle:
 *
 *   - From one row to the next a bell moves at most one place: a change is
 *     some neighbouring pairs swapping and the rest standing still.
 *   - No row is ever rung twice (the touch is "true").
 *   - It starts from rounds, the bells in order from highest to lowest, and
 *     ends when it comes back to them.
 *
 * On n bells there are n! rows, so the longest way round from rounds to rounds
 * is 6 rows on three bells, 24 on four, 120 on five: the extent.
 *
 * A method is a cycle of changes written in place notation: each change names
 * the places that stand still ("145"), or "x" when every pair swaps. Ringing
 * the cycle once is a lead. At the end of a lead the conductor may call a bob
 * or a single, which swaps in other changes for its last ones and so sends the
 * bells down a different path. `compose` is that conductor.
 */
import type { Rng } from "./rng.js";

/** Which bell (0 = the treble, the highest) is in each place. */
export type Row = readonly number[];

/** The method as a corpus writes it. */
export interface MethodSpec {
  bells: number;
  /** The changes of one lead in place notation, separated by dots. */
  lead: string;
  bob?: string | undefined;
  single?: string | undefined;
}

export type Call = "plain" | "bob" | "single";

/** From rounds to rounds. */
export interface Touch {
  /** Every row rung, in order. Rounds is not at the start (it was already being rung) and is the last. */
  rows: Row[];
  /** What was called at the end of each lead. */
  calls: Call[];
}

export const rounds = (bells: number): number[] => Array.from({ length: bells }, (_, i) => i);

/** One change as the place each place takes its bell from. Throws where the notation leaves a bell without a neighbour to swap with. */
export function parseChange(notation: string, bells: number): number[] {
  const still = new Set(notation === "x" ? [] : [...notation].map((c) => Number(c) - 1));
  for (const p of still) if (!(p >= 0 && p < bells)) throw new Error(`change "${notation}": no such place on ${bells} bells`);
  const from = rounds(bells);
  for (let i = 0; i < bells; i++) {
    if (still.has(i)) continue;
    if (i + 1 >= bells || still.has(i + 1)) throw new Error(`change "${notation}": the bell in place ${i + 1} of ${bells} has no neighbour to swap with`);
    [from[i], from[i + 1]] = [i + 1, i];
    i++;
  }
  return from;
}

export function parseChanges(notation: string, bells: number): number[][] {
  return notation.split(".").map((c) => parseChange(c, bells));
}

/** The changes of one lead under each call the method has. */
export function leadsOf(m: MethodSpec): Map<Call, number[][]> {
  const plain = parseChanges(m.lead, m.bells);
  const out = new Map<Call, number[][]>([["plain", plain]]);
  for (const call of ["bob", "single"] as const) {
    const at = m[call];
    if (at === undefined) continue;
    const swapped = parseChanges(at, m.bells);
    if (swapped.length > plain.length) throw new Error(`${call} "${at}" is longer than the lead`);
    out.set(call, [...plain.slice(0, plain.length - swapped.length), ...swapped]);
  }
  return out;
}

export function applyChange(row: Row, change: readonly number[]): number[] {
  return change.map((p) => row[p]!);
}

/** Leads tried before giving up. The touches styles ask for are found within a few hundred. */
const PATIENCE = 20_000;

/**
 * A touch of exactly `leads` leads: true, and home on its very last row. The
 * calls are tried in random order, so every such touch can come up. Undefined
 * if there is none (or none was found in reasonable time).
 */
export function compose(m: MethodSpec, leads: number, rng: Rng): Touch | undefined {
  const options = [...leadsOf(m)];
  const home = rounds(m.bells).join();
  const seen = new Set<string>();
  const rows: Row[] = [];
  const calls: Call[] = [];
  let tried = 0;
  const from = (start: Row): boolean => {
    for (const [call, changes] of rng.shuffle(options)) {
      if (++tried > PATIENCE) return false;
      const mark = rows.length;
      const last = calls.length === leads - 1;
      let row = start;
      let good = true;
      for (const [i, change] of changes.entries()) {
        row = applyChange(row, change);
        const key = row.join();
        // Home on the last row of all, and not a row sooner.
        if (seen.has(key) || (key === home) !== (last && i === changes.length - 1)) {
          good = false;
          break;
        }
        seen.add(key);
        rows.push(row);
      }
      if (good) {
        calls.push(call);
        if (last || from(row)) return true;
        calls.pop();
      }
      for (const r of rows.splice(mark)) seen.delete(r.join());
    }
    return false;
  };
  return leads > 0 && from(rounds(m.bells)) ? { rows, calls } : undefined;
}
