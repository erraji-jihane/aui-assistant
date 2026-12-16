import { test } from "node:test";
import assert from "node:assert/strict";
import { FinishReason, type GenerateContentResponse } from "@google/genai";
import { answerFromPassages, describeAnswerError, standaloneQuestion, toAnswer, toParts } from "./answerService";

const passages = [
  { filename: "handbook.pdf", chunkIndex: 35, pageStart: 22, pageEnd: 23, content: "Only AUI vehicles and those\nauthorized in writing may enter campus." },
  { filename: "catalog.pdf", chunkIndex: 4, pageStart: 3, pageEnd: 3, content: "FYE 1101 is required of all freshmen." },
];

const reply = (parts: unknown) => JSON.stringify({ parts });

test("a quote found in its passage is kept, with the passage numbered from 0", () => {
  const parts = toParts(reply([{ text: "Freshmen take FYE 1101.", citations: [{ document: 2, quote: "FYE 1101 is required" }] }]), passages);
  assert.deepEqual(parts, [{ text: "Freshmen take FYE 1101.", citations: [{ passage: 1, quote: "FYE 1101 is required" }] }]);
});

test("line breaks and spacing don't stop a quote from matching", () => {
  const parts = toParts(reply([{ text: "Cars need written permission.", citations: [{ document: 1, quote: "those  authorized in writing" }] }]), passages);
  assert.deepEqual(parts[0].citations, [{ passage: 0, quote: "those authorized in writing" }]);
});

test("an invented quote, a quote from another passage, or a missing passage is dropped", () => {
  const parts = toParts(
    reply([
      {
        text: "Cars are allowed.",
        citations: [
          { document: 1, quote: "Students may park anywhere" },
          { document: 1, quote: "FYE 1101 is required" },
          { document: 3, quote: "FYE 1101 is required" },
          { document: 0, quote: "Only AUI vehicles" },
        ],
      },
    ]),
    passages
  );
  assert.deepEqual(parts, [{ text: "Cars are allowed.", citations: [] }]);
});

test("parts are spaced so they read as one answer, and empty parts are skipped", () => {
  const parts = toParts(
    reply([
      { text: "First.", citations: [] },
      { text: "  ", citations: [] },
      { text: "Second.", citations: [] },
      { text: "\nThird.", citations: [] },
    ]),
    passages
  );
  assert.deepEqual(parts.map((part) => part.text), ["First.", " Second.", "\nThird."]);
});

test("a reply that isn't the expected JSON is refused", () => {
  assert.throws(() => toParts("Freshmen take FYE 1101.", passages));
  assert.throws(() => toParts(JSON.stringify({ answer: "yes" }), passages));
});

const response = (finishReason: FinishReason, text = reply([{ text: "Yes.", citations: [] }])) =>
  ({
    candidates: [{ content: { role: "model", parts: [{ text: "thinking...", thought: true }, { text }] }, finishReason }],
    modelVersion: "gemini-test",
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 },
  }) as unknown as GenerateContentResponse;

test("a finished reply becomes an answer, without the model's thinking", () => {
  const answer = toAnswer(response(FinishReason.STOP), passages, "fallback");
  assert.deepEqual(answer, {
    parts: [{ text: "Yes.", citations: [] }],
    truncated: false,
    model: "gemini-test",
    inputTokens: 100,
    outputTokens: 25,
  });
});

test("a cut-off, blocked or empty reply is an error", () => {
  assert.throws(() => toAnswer(response(FinishReason.MAX_TOKENS), passages, "m"), /cut off/);
  assert.throws(() => toAnswer(response(FinishReason.SAFETY), passages, "m"), /stopped early/);
  assert.throws(() => toAnswer(response(FinishReason.STOP, reply([])), passages, "m"), /empty/);
  assert.throws(() => toAnswer({ promptFeedback: { blockReason: "SAFETY" } } as unknown as GenerateContentResponse, passages, "m"), /declined/);
});

test("without a key, nothing is sent and the page is told to set GEMINI_API_KEY", async () => {
  const saved = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await assert.rejects(answerFromPassages("When does the library open?", passages), /GEMINI_API_KEY isn't set/);
    await assert.rejects(standaloneQuestion([{ question: "a", answer: "b" }], "c"), /GEMINI_API_KEY isn't set/);
    assert.match(describeAnswerError(new Error("anything")), /GEMINI_API_KEY isn't set/);
  } finally {
    if (saved !== undefined) process.env.GEMINI_API_KEY = saved;
  }
});
