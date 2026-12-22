import assert from "node:assert/strict";
import { test } from "node:test";
import type { RingingInfo } from "../engine/types.js";
import { blowAt, caption, followed, rowsRung } from "./bells.js";

const info: RingingInfo = { bells: 6, cover: true, rows: [[1, 0, 3, 2, 4, 5], [1, 3, 0, 4, 2, 5]], method: "Plain Bob Doubles", rung: 2, of: 120 };

test("the blow of the moment", () => {
  assert.deepEqual(blowAt(0, 7, 6), { row: 0, place: 0 });
  assert.deepEqual(blowAt(2.99, 7, 6), { row: 0, place: 5 });
  assert.deepEqual(blowAt(3, 7, 6), { row: 1, place: 0 });
  assert.deepEqual(blowAt(4.1, 7, 8), { row: 1, place: 2 });
  assert.deepEqual(blowAt(6.5, 7, 6), { row: 1, place: undefined }, "nobody strikes in the breath");
});

test("the rows count from one to the last, and rounds stand at either end", () => {
  assert.deepEqual([rowsRung(info, 0), rowsRung(info, 1)], [1, 2]);
  assert.equal(rowsRung({ ...info, rung: 120 }, 1), 120);
  const touch = Array.from({ length: 120 }, () => info.rows[0]);
  assert.equal(rowsRung({ ...info, rung: 0, of: 0, touch, home: false }, 1), 0);
  assert.equal(rowsRung({ ...info, rung: 0, of: 0, touch, home: true }, 0), 120);
});

test("the line follows a bell that works, not the cover", () => {
  assert.equal(followed(info), 4);
  assert.equal(followed({ ...info, cover: false }), 5);
});

test("the caption", () => {
  assert.equal(caption(info, 0), "Plain Bob Doubles · row 1 of 120");
  assert.equal(caption({ ...info, extent: true, muffled: true, call: "bob" }, 1), "Plain Bob Doubles · row 2 of all 120 · half-muffled · bob!");
  assert.equal(caption({ ...info, of: 0, rung: 0, home: false }, 0), "Rounds · next, Plain Bob Doubles");
  assert.equal(caption({ ...info, of: 0, rung: 0, home: true }, 0), "Rounds · home from Plain Bob Doubles");
});
