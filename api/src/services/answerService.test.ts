import { test } from "node:test";
import assert from "node:assert/strict";
import type Anthropic from "@anthropic-ai/sdk";
import { describeAnswerError, toAnswer } from "./answerService";

// Only the fields toAnswer reads; the rest of a real Message doesn't matter here
const message = (content: unknown[], stop_reason = "end_turn") =>
  ({
    content,
    stop_reason,
    model: "claude-haiku-5-5",
    usage: { input_tokens: 1200, output_tokens: 80 },
  }) as unknown as Anthropic.Message;

const cite = (document_index: number, cited_text: string) => ({
  type: "char_location",
  document_index,
  cited_text,
  start_char_index: 0,
  end_char_index: cited_text.length,
  document_title: "handbook.pdf",
});

test("each text block is a part, and its citations point to passages by index", () => {
  const answer = toAnswer(
    message([
      { type: "text", text: "Only authorized vehicles may enter campus.", citations: [cite(0, "Only AUI vehicles and those authorized in writing")] },
      { type: "text", text: " Freshmen take FYE 1101.", citations: [cite(2, "FYE 1101 is required of all freshmen.")] },
    ])
  );
  assert.deepEqual(answer, {
    parts: [
      { text: "Only authorized vehicles may enter campus.", citations: [{ passage: 0, quote: "Only AUI vehicles and those authorized in writing" }] },
      { text: " Freshmen take FYE 1101.", citations: [{ passage: 2, quote: "FYE 1101 is required of all freshmen." }] },
    ],
    truncated: false,
    model: "claude-haiku-5-5",
    inputTokens: 1200,
    outputTokens: 80,
  });
});

test("a block without citations is a part with none, and other blocks are skipped", () => {
  const answer = toAnswer(
    message([
      { type: "thinking", thinking: "The passages say...", signature: "sig" },
      { type: "text", text: "I couldn't find that in the official documents.", citations: null },
    ])
  );
  assert.deepEqual(answer.parts, [{ text: "I couldn't find that in the official documents.", citations: [] }]);
});

test("only char_location citations are kept, since the passages are sent as plain text", () => {
  const answer = toAnswer(
    message([{ type: "text", text: "See page 3.", citations: [{ type: "page_location", document_index: 1, cited_text: "x" }, cite(1, "page three")] }])
  );
  assert.deepEqual(answer.parts[0].citations, [{ passage: 1, quote: "page three" }]);
});

test("an answer cut off at the token limit is marked truncated", () => {
  assert.equal(toAnswer(message([{ type: "text", text: "Freshmen may", citations: null }], "max_tokens")).truncated, true);
});

test("a refusal is an error, not an empty answer", () => {
  assert.throws(() => toAnswer(message([], "refusal")), /declined/);
});

test("without a key, the page is told to set ANTHROPIC_API_KEY", () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.match(describeAnswerError(new Error("anything")), /ANTHROPIC_API_KEY isn't set/);
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  }
});
