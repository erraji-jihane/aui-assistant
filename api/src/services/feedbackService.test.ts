import { test } from "node:test";
import assert from "node:assert/strict";
import { FeedbackStatus } from "@prisma/client";
import { isReviewStatus, MAX_COMMENT_CHARS, readComment, readFeedback, reviewError } from "./feedbackService";

const source = { documentId: "doc1", filename: "handbook.pdf", chunkIndex: 35, pageStart: 22, pageEnd: 23 };
const valid = {
  question: " Can I have a car on campus? ",
  searchQuery: "Can I have a car on campus?",
  helpful: false,
  answer: "Only AUI vehicles and those authorized in writing...",
  sources: [source],
};

test("a valid body is trimmed and kept", () => {
  const { value, error } = readFeedback(valid);
  assert.equal(error, undefined);
  assert.equal(value?.question, "Can I have a car on campus?");
  assert.equal(value?.helpful, false);
  assert.equal(value?.comment, null);
  assert.deepEqual(value?.sources, [source]);
});

test("missing or wrong fields are refused", () => {
  assert.ok(readFeedback(undefined).error);
  assert.ok(readFeedback({ ...valid, question: "  " }).error);
  assert.ok(readFeedback({ ...valid, searchQuery: undefined }).error);
  assert.ok(readFeedback({ ...valid, helpful: "yes" }).error);
  assert.ok(readFeedback({ ...valid, sources: "none" }).error);
  assert.ok(readFeedback({ ...valid, sources: [{ ...source, chunkIndex: -1 }] }).error);
  assert.ok(readFeedback({ ...valid, sources: [{ ...source, pageStart: 0 }] }).error);
  assert.ok(readFeedback({ ...valid, sources: Array(21).fill(source) }).error);
});

test("only the fields a source needs are stored", () => {
  const { value } = readFeedback({ ...valid, sources: [{ ...source, content: "the whole passage", score: 0.6 }] });
  assert.deepEqual(value?.sources, [source]);
});

test("a source from a text file has no pages", () => {
  const { value } = readFeedback({ ...valid, sources: [{ documentId: "d", filename: "notes.txt", chunkIndex: 0 }] });
  assert.deepEqual(value?.sources, [{ documentId: "d", filename: "notes.txt", chunkIndex: 0, pageStart: null, pageEnd: null }]);
});

test("no written answer is stored as null", () => {
  assert.equal(readFeedback({ ...valid, answer: null }).value?.answer, null);
  assert.equal(readFeedback({ ...valid, answer: undefined }).value?.answer, null);
  assert.ok(readFeedback({ ...valid, answer: 42 }).error);
});

test("comments: empty is none, too long is refused", () => {
  assert.equal(readComment(undefined).value, null);
  assert.equal(readComment("   ").value, null);
  assert.equal(readComment(" the bus times ").value, "the bus times");
  assert.ok(readComment("x".repeat(MAX_COMMENT_CHARS + 1)).error);
  assert.ok(readComment(5).error);
});

test("an admin sets OPEN, MISSING or DISMISSED by hand, never ADDED", () => {
  assert.ok(isReviewStatus("OPEN") && isReviewStatus("MISSING") && isReviewStatus("DISMISSED"));
  assert.ok(!isReviewStatus("ADDED"));
  assert.ok(!isReviewStatus("open"));
});

test("feedback whose question joined a test set can't be reviewed again", () => {
  assert.ok(reviewError(FeedbackStatus.ADDED));
  assert.equal(reviewError(FeedbackStatus.OPEN), null);
  assert.equal(reviewError(FeedbackStatus.DISMISSED), null);
});
