import { test } from "node:test";
import assert from "node:assert/strict";
import { benjaminiHochberg, EXACT_LIMIT, pairedPermutationTest } from "./studyStats";

test("no difference on any question gives p = 1", () => {
  assert.deepEqual(pairedPermutationTest([0, 0, 0]), { p: 1, exact: true, nonZero: 0 });
});

test("p counts the sign patterns at least as extreme: all of 5 better is 2 of 32", () => {
  // Only all-plus and all-minus reach a sum of 5
  assert.equal(pairedPermutationTest([1, 1, 1, 1, 1]).p, 2 / 32);
});

test("zero differences are ignored", () => {
  assert.equal(pairedPermutationTest([1, 1, 1, 0, 0, 1, 1, 0]).p, 2 / 32);
});

test("balanced differences are not significant", () => {
  assert.equal(pairedPermutationTest([0.5, -0.5]).p, 1);
});

test("two-sided: better and worse by the same amounts give the same p", () => {
  const d = [1, 0.5, 0.5, -0.25, 1, 0.33];
  assert.equal(pairedPermutationTest(d).p, pairedPermutationTest(d.map((x) => -x)).p);
});

test("many differences switch to random patterns, reproducibly, and close to the exact answer", () => {
  const d = Array.from({ length: EXACT_LIMIT + 4 }, (_, i) => (i % 3 === 0 ? -0.5 : 1));
  const first = pairedPermutationTest(d, 7);
  assert.equal(first.exact, false);
  assert.equal(first.p, pairedPermutationTest(d, 7).p);
  // 20 differences: 7 of -0.5 and 13 of +1, observed sum 9.5. The exact p, by counting all 2^20 patterns
  let count = 0;
  for (let mask = 0; mask < 1 << d.length; mask++) {
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += mask & (1 << i) ? -d[i] : d[i];
    if (Math.abs(sum) >= 9.5 - 1e-9) count++;
  }
  assert.ok(Math.abs(first.p - count / (1 << d.length)) < 0.005);
});

test("Benjamini-Hochberg matches R's p.adjust(method = 'BH')", () => {
  // p.adjust(c(0.01, 0.04, 0.03, 0.005), "BH") = 0.02 0.04 0.04 0.02
  const q = benjaminiHochberg([0.01, 0.04, 0.03, 0.005]);
  [0.02, 0.04, 0.04, 0.02].forEach((expected, i) => assert.ok(Math.abs(q[i] - expected) < 1e-12));
});

test("Benjamini-Hochberg never lowers a p-value and keeps their order", () => {
  const p = [0.001, 0.2, 0.03, 0.04, 0.5, 0.012];
  const q = benjaminiHochberg(p);
  p.forEach((value, i) => assert.ok(q[i] >= value));
  const byP = p.map((value, i) => [value, q[i]]).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < byP.length; i++) assert.ok(byP[i][1] >= byP[i - 1][1]);
});

test("Benjamini-Hochberg caps at 1 and handles an empty list", () => {
  assert.deepEqual(benjaminiHochberg([0.9, 1, 0.95]), [1, 1, 1]);
  assert.deepEqual(benjaminiHochberg([]), []);
});
