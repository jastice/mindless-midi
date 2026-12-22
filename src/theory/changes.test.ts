import assert from "node:assert/strict";
import { test } from "node:test";
import { type MethodSpec, applyChange, compose, leadsOf, parseChange, rounds } from "./changes.js";
import { Rng } from "./rng.js";

const HUNT_3: MethodSpec = { bells: 3, lead: "3.1.3.1.3.1" };
const BOB_4: MethodSpec = { bells: 4, lead: "x.14.x.14.x.14.x.12" };
const BOB_5: MethodSpec = { bells: 5, lead: "5.1.5.1.5.1.5.1.5.125", bob: "145", single: "123" };
const GRANDSIRE_5: MethodSpec = { bells: 5, lead: "3.1.5.1.5.1.5.1.5.1", bob: "3.1", single: "3.123" };
const print = (row: readonly number[]) => row.map((b) => b + 1).join("");

test("place notation: what is named stands still, the rest swap in pairs", () => {
  assert.equal(print(applyChange(rounds(5), parseChange("5", 5))), "21435");
  assert.equal(print(applyChange(rounds(5), parseChange("1", 5))), "13254");
  assert.equal(print(applyChange(rounds(4), parseChange("x", 4))), "2143");
  assert.equal(print(applyChange(rounds(5), parseChange("123", 5))), "12354");
  assert.throws(() => parseChange("x", 5), /no neighbour/);
  assert.throws(() => parseChange("2", 5), /no neighbour/);
  assert.throws(() => parseChange("7", 5), /no such place/);
});

test("the shortest way round there is", () => {
  const { rows } = compose(HUNT_3, 1, new Rng("a"))!;
  assert.deepEqual(rows.map(print), ["213", "231", "321", "312", "132", "123"]);
});

test("a touch is true, moves every bell at most a place, and is home on its last row and no sooner", () => {
  for (const [m, leads] of [[HUNT_3, 1], [BOB_4, 3], [BOB_5, 4], [BOB_5, 8], [BOB_5, 12], [GRANDSIRE_5, 3], [GRANDSIRE_5, 6], [GRANDSIRE_5, 12]] as const) {
    for (let seed = 0; seed < 8; seed++) {
      const { rows, calls } = compose(m, leads, new Rng(`${seed}`))!;
      const home = print(rounds(m.bells));
      assert.equal(calls.length, leads);
      assert.equal(rows.length, leads * leadsOf(m).get("plain")!.length);
      assert.equal(new Set(rows.map(print)).size, rows.length, "no row twice");
      assert.equal(rows.map(print).indexOf(home), rows.length - 1);
      let before: readonly number[] = rounds(m.bells);
      for (const row of rows) {
        assert.deepEqual([...row].sort(), rounds(m.bells));
        row.forEach((bell, place) => assert.ok(Math.abs(before.indexOf(bell) - place) <= 1, `${print(before)} to ${print(row)}`));
        before = row;
      }
    }
  }
});

test("three, four and five bells are rung to the extent: every order there is", () => {
  assert.equal(compose(HUNT_3, 1, new Rng("x"))!.rows.length, 6);
  assert.equal(compose(BOB_4, 3, new Rng("x"))!.rows.length, 24);
  assert.equal(compose(BOB_5, 12, new Rng("x"))!.rows.length, 120);
  // There is more than one way to do it, and seeds find different ones.
  const ways = new Set(Array.from({ length: 40 }, (_, i) => compose(BOB_5, 12, new Rng(`${i}`))!.calls.join()));
  assert.ok(ways.size >= 8, `${ways.size} compositions`);
});

test("where no touch comes round there is none", () => {
  assert.equal(compose(BOB_5, 1, new Rng("a")), undefined);
  assert.equal(compose(GRANDSIRE_5, 9, new Rng("a")), undefined);
  // Five bells have 120 orders; a thirteenth lead would have to repeat some.
  assert.equal(compose(BOB_5, 13, new Rng("a")), undefined);
});
