import { test } from "node:test";
import assert from "node:assert/strict";
import { BASELINE, chunkingsOf, configsOf, DEFAULT_GRID, readGrid } from "./studyGrid";

test("the default grid has 72 configurations over 12 chunkings, the baseline among them", () => {
  const { grid } = readGrid({});
  assert.ok(grid);
  assert.deepEqual(grid, DEFAULT_GRID);
  assert.equal(chunkingsOf(grid).length, 12);
  assert.equal(configsOf(grid).length, 72);
  assert.ok(configsOf(grid).some((c) => JSON.stringify(c) === JSON.stringify(BASELINE)));
});

test("the baseline's values are always added, and values are sorted and kept once", () => {
  const { grid } = readGrid({ chunkSizes: [200, 80, 80], overlaps: [40], ks: [10], efSearches: [100] });
  assert.deepEqual(grid, { chunkSizes: [80, 120, 200], overlaps: [20, 40], ks: [5, 10], efSearches: [50, 100] });
});

test("an overlap as long as the chunk is left out of the chunkings", () => {
  const { grid } = readGrid({ chunkSizes: [20], overlaps: [0, 20] });
  assert.ok(grid);
  assert.deepEqual(chunkingsOf(grid), [
    { chunkSize: 20, overlap: 0 },
    { chunkSize: 120, overlap: 0 },
    { chunkSize: 120, overlap: 20 },
  ]);
});

test("values outside the limits, or not whole numbers, are refused", () => {
  assert.match(readGrid({ ks: [0] }).error ?? "", /Values of k/);
  assert.match(readGrid({ chunkSizes: [1000] }).error ?? "", /Chunk sizes/);
  assert.match(readGrid({ efSearches: [2.5] }).error ?? "", /efSearch/);
  assert.match(readGrid({ overlaps: "20" }).error ?? "", /Overlaps/);
});

test("too many chunkings to embed are refused", () => {
  assert.match(readGrid({ chunkSizes: [40, 60, 80, 100, 140, 160], overlaps: [0, 10, 30] }).error ?? "", /chunkings/);
});
