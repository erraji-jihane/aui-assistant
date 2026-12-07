import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, chunkWithPages, PAGE_END_LINE, pageOfEachWord } from "./documentService";

// A fake PDF text: `words` numbered words per page, each page ended the way pdf-parse ends it
function pdfText(pages: number, words: number) {
  const out: string[] = [];
  for (let p = 1; p <= pages; p++) {
    for (let w = 0; w < words; w++) out.push(`p${p}w${w}`);
    out.push(`\n\n-- ${p} of ${pages} --\n\n`);
  }
  return out.join(" ");
}

test("pageOfEachWord reads the end-of-page lines", () => {
  const words = "a b -- 1 of 2 -- c -- 2 of 2 --".split(" ");
  assert.deepEqual(pageOfEachWord(words), [1, 1, null, null, null, null, null, 2, null, null, null, null, null]);
});

test("PAGE_END_LINE tells PDF text from plain text", () => {
  assert.ok(PAGE_END_LINE.test("parking lots only\n\n-- 22 of 126 --\n\n23"));
  assert.ok(!PAGE_END_LINE.test("plain text -- with dashes of all kinds --"));
});

test("text without end-of-page lines has no pages", () => {
  assert.equal(pageOfEachWord("a b -- c of d --".split(" ")), null);
  assert.deepEqual(chunkWithPages("plain text from a .txt file"), [
    { content: "plain text from a .txt file", pageStart: null, pageEnd: null },
  ]);
});

test("chunkWithPages makes the same chunks as chunkText", () => {
  const text = pdfText(5, 90);
  assert.deepEqual(
    chunkWithPages(text).map((c) => c.content),
    chunkText(text)
  );
});

test("a chunk's pages are the first and last it covers", () => {
  // 90 words a page plus a 5-word end line: chunk 0 is words 0-119, so pages 1 and 2
  const chunks = chunkWithPages(pdfText(5, 90));
  assert.deepEqual(chunks.slice(0, 3).map((c) => [c.pageStart, c.pageEnd]), [
    [1, 2],
    [2, 3],
    [3, 4],
  ]);
  // Every chunk of a PDF gets a page range
  assert.ok(chunks.every((c) => c.pageStart !== null && c.pageEnd !== null && c.pageStart <= c.pageEnd));
});

test("empty text gives one empty chunk", () => {
  assert.deepEqual(chunkWithPages(""), [{ content: "", pageStart: null, pageEnd: null }]);
});

test("chunkText takes another size and overlap, for the configuration study", () => {
  const words = Array.from({ length: 10 }, (_, i) => `w${i}`).join(" ");
  assert.deepEqual(chunkText(words, 4, 1), ["w0 w1 w2 w3", "w3 w4 w5 w6", "w6 w7 w8 w9"]);
  assert.deepEqual(chunkText(words, 5, 0), ["w0 w1 w2 w3 w4", "w5 w6 w7 w8 w9"]);
});

test("an overlap as long as the chunk is refused, since the chunker would never move on", () => {
  assert.throws(() => chunkText("a b c", 3, 3), RangeError);
  assert.throws(() => chunkText("a b c", 0, 0), RangeError);
});
