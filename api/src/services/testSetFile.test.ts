import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { findDuplicate, formatTestSet, questionId, readNewQuestion } from "./testSetFile";

const HANDBOOK = path.resolve(__dirname, "../../../eval/student-handbook.json");

test("formatTestSet writes the hand-written test set back byte for byte", () => {
  const raw = fs.readFileSync(HANDBOOK, "utf8").replace(/\r\n/g, "\n");
  assert.equal(formatTestSet(JSON.parse(raw)), raw);
});

test("a short list of answers stays on one line, a long one gets a line per quote", () => {
  const text = formatTestSet({
    name: "t",
    questions: [
      { id: "a", question: "Short?", kind: "exact", answers: ["one", "two"] },
      { id: "b", question: "Long?", kind: "meaning", answers: ["x".repeat(80), "y".repeat(80)] },
    ],
  });
  assert.ok(text.includes(`      "answers": ["one", "two"]\n`));
  assert.ok(text.includes(`      "answers": [\n        "${"x".repeat(80)}",\n        "${"y".repeat(80)}"\n      ]\n`));
  assert.deepEqual(JSON.parse(text).questions[1].answers, ["x".repeat(80), "y".repeat(80)]);
});

test("questionId: a slug of the question, cut at a word, unique in the set", () => {
  assert.equal(questionId("Can I park near the library?", new Set()), "can-i-park-near-the-library");
  assert.equal(questionId("Can I park near the library?", new Set(["can-i-park-near-the-library"])), "can-i-park-near-the-library-2");
  const long = questionId("What happens if I lose my student identification card during the exam period?", new Set());
  assert.ok(long.length <= 40 && /^[a-z0-9-]+$/.test(long) && !long.endsWith("-"));
  assert.equal(questionId("Où est la cafétéria ?", new Set()), "ou-est-la-cafeteria");
  assert.equal(questionId("أين المكتبة؟", new Set()), "question");
});

test("readNewQuestion trims, drops repeated quotes and refuses what can't be saved", () => {
  const { value } = readNewQuestion({ question: " Where is the gym? ", kind: "meaning", answers: [" Sports complex ", "Sports complex", ""] });
  assert.deepEqual(value, { question: "Where is the gym?", kind: "meaning", answers: ["Sports complex"] });
  assert.ok(readNewQuestion({ question: "", kind: "exact", answers: ["a"] }).error);
  assert.ok(readNewQuestion({ question: "q", kind: "fuzzy", answers: ["a"] }).error);
  assert.ok(readNewQuestion({ question: "q", kind: "exact", answers: ["  "] }).error);
  assert.ok(readNewQuestion({ question: "q", kind: "exact", answers: "a" }).error);
  assert.ok(readNewQuestion({ question: "q", kind: "exact", answers: ["x".repeat(301)] }).error);
});

test("findDuplicate ignores case and punctuation", () => {
  const questions = [{ id: "library-phone", question: "What is the library's phone number?", kind: "exact" as const, answers: ["Library: 2190"] }];
  assert.equal(findDuplicate("what is the library s phone number", questions)?.id, "library-phone");
  assert.equal(findDuplicate("What is the library's email?", questions), null);
});
