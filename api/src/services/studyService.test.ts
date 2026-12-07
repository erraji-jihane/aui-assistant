import { test } from "node:test";
import assert from "node:assert/strict";
import { compareWithBaseline, scoreChunking, type ConfigScores } from "./studyService";
import { BASELINE } from "./studyGrid";

const grid = { chunkSizes: [120], overlaps: [20], ks: [1, 2], efSearches: [50] };
const chunks = ["the library closes at midnight", "Health Center: 2057 for the nurse", "parking permits for cars"];
const questions = [
  { id: "health", question: "Health center phone?", kind: "exact" as const, answers: ["Health Center : 2057"] },
  { id: "parking", question: "Can I park my car?", kind: "meaning" as const, answers: ["parking permits"] },
  { id: "split", question: "A quote no passage holds whole", kind: "meaning" as const, answers: ["midnight Health"] },
];

test("scoreChunking merges each search's top k like the Ask page and scores the result", () => {
  const search = {
    over_limit: 0,
    // Meaning finds the health passage second for the first question; keywords find it first
    meaning: [
      { ef: 50, k: 1, results: [[0], [2], [0]] },
      { ef: 50, k: 2, results: [[0, 1], [2, 0], [0, 1]] },
    ],
    keywords: [[1], [2], []],
  };
  const [k1, k2] = scoreChunking({ chunkSize: 120, overlap: 20 }, chunks, questions, search, grid);
  assert.deepEqual([k1.k, k2.k], [1, 2]);
  // k = 1: both searches nominate one passage each (0 and 1), tied in fusion; meaning's comes first
  assert.deepEqual(k1.rr, [0, 1, 0]);
  // k = 2: passage 1 is nominated by both searches, so it ranks first
  assert.deepEqual(k2.rr, [1, 1, 0]);
  assert.deepEqual(k2.unlabelled, [2]);
});

function config(overrides: Partial<ConfigScores>): ConfigScores {
  return { ...BASELINE, passages: 10, overLimit: 0, rr: [], recall: [], unlabelled: [], ...overrides };
}

test("compareWithBaseline tests every other configuration, on the questions the baseline can score", () => {
  const baseline = config({ rr: [1, 0.5, 0, 0, 1, 0.5], recall: [1, 1, 0, 0, 1, 1], unlabelled: [5] });
  const better = config({ k: 10, rr: [1, 1, 1, 1, 1, 0], recall: [1, 1, 1, 1, 1, 0], unlabelled: [] });
  const same = config({ k: 3, rr: [1, 0.5, 0, 0, 1, 1], recall: [1, 1, 0, 0, 1, 1] });
  const { scored, configs } = compareWithBaseline([baseline, better, same]);

  assert.deepEqual(scored, [0, 1, 2, 3, 4]); // question 5 isn't answerable under the baseline's chunking
  const [b, up, flat] = configs;
  assert.equal(b.baseline, true);
  assert.equal(b.tests, null);
  assert.equal(b.mrr, 0.5);
  assert.equal(up.mrr, 1);
  assert.equal(up.answered, 5);
  assert.ok(up.tests && flat.tests);
  assert.equal(up.tests.mrr.differing, 3);
  assert.equal(up.tests.mrr.p, 2 / 8); // 3 better questions: all-plus or all-minus of 8 patterns
  assert.equal(flat.tests.mrr.p, 1); // identical on every scored question
  // Two tests: the smaller p is doubled by the correction, the larger one stays
  assert.equal(up.tests.mrr.q, 0.5);
  assert.equal(flat.tests.mrr.q, 1);
});

test("compareWithBaseline needs the baseline among the configurations", () => {
  assert.throws(() => compareWithBaseline([config({ k: 3, rr: [1], recall: [1] })]), /baseline/);
});
