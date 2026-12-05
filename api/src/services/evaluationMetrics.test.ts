import { test } from "node:test";
import assert from "node:assert/strict";
import { findRelevant, normalize, scoreRanking, summarize } from "./evaluationMetrics";

test("normalize ignores case, accents, punctuation and dot leaders", () => {
  assert.equal(normalize("Health Center : 2057"), normalize("health center: 2057"));
  assert.equal(normalize("Switchboard.......... 9"), " switchboard 9 ");
  assert.equal(normalize("Réfugié’s"), " refugie s ");
  assert.equal(normalize("5,100 MAD — 28°C"), " 5 100 mad 28 c ");
});

test("a quote matches whole words only", () => {
  const passages = [{ id: "a", content: "Ext. 12057" }, { id: "b", content: "Health Center: 2057." }];
  assert.deepEqual([...findRelevant(["2057"], passages).relevant], ["b"]);
});

test("every passage with any quote is relevant, and unfound quotes are reported", () => {
  const passages = [
    { id: "a", content: "Parking is allowed in the parking lots only, · Parking" },
    { id: "b", content: "· Parking is allowed in the parking lots only. Motorcycles..." },
    { id: "c", content: "Maximum Speed: 20 Km / hour" },
  ];
  const { relevant, unmatched } = findRelevant(["parking is allowed in the parking lots only", "No such text"], passages);
  assert.deepEqual([...relevant].sort(), ["a", "b"]);
  assert.deepEqual(unmatched, ["No such text"]);
});

test("scoreRanking looks at the top k only", () => {
  const relevant = new Set(["x", "y"]);
  assert.deepEqual(scoreRanking(["a", "x", "b", "y"], relevant, 5), { firstRank: 2, recall: 1, reciprocalRank: 0.5 });
  assert.deepEqual(scoreRanking(["a", "x", "b", "y"], relevant, 3), { firstRank: 2, recall: 0.5, reciprocalRank: 0.5 });
  assert.deepEqual(scoreRanking(["a", "b", "x"], relevant, 2), { firstRank: null, recall: 0, reciprocalRank: 0 });
});

test("summarize averages over questions, counting misses as 0", () => {
  const summary = summarize([
    { firstRank: 1, recall: 1, reciprocalRank: 1 },
    { firstRank: 4, recall: 0.5, reciprocalRank: 0.25 },
    { firstRank: null, recall: 0, reciprocalRank: 0 },
  ]);
  assert.deepEqual(summary, { questions: 3, answered: 2, recall: 0.5, mrr: 1.25 / 3 });
  assert.deepEqual(summarize([]), { questions: 0, answered: 0, recall: 0, mrr: 0 });
});
