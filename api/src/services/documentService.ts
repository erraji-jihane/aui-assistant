import { prisma } from "../lib/prisma";
import { Prisma } from "@prisma/client";
import { embedTexts, refreshIndex } from "../lib/embed";

// 120 words keeps almost every chunk under the model's 256-token limit, measured on real AUI PDFs
// (course codes like "CSC 4352" cost ~1.5 tokens per word, so 200-word chunks were often cut off)
export const CHUNK_SIZE = 120; // words per chunk
export const CHUNK_OVERLAP = 20;

// Dot leaders ("Switchboard.......... 9") cost the embedding model one token per dot, so one line of
// the phone directory used ~100 tokens and the model never read most entries. A run of 4 or more
// dots becomes a colon ("Switchboard: 9"), which keeps each name tied to its number. The dots are
// part of the word before them, so word counts and chunk boundaries don't change
const DOT_LEADER = /\.{4,}/g;

export function cleanText(text: string) {
  return text.replace(DOT_LEADER, ":");
}

const splitWords = (text: string) => text.split(/\s+/).filter(Boolean);

// The words [start, end) of each chunk: `size` words (CHUNK_SIZE by default), each chunk repeating the
// last `overlap` words of the one before. Only the configuration study passes other values
function chunkRanges(wordCount: number, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP): [number, number][] {
  if (!Number.isInteger(size) || !Number.isInteger(overlap) || size < 1 || overlap < 0 || overlap >= size) {
    throw new RangeError(`Chunks of ${size} words can't overlap by ${overlap}`);
  }
  const ranges: [number, number][] = [];
  const step = size - overlap;
  for (let i = 0; i < wordCount; i += step) {
    ranges.push([i, Math.min(i + size, wordCount)]);
    if (i + size >= wordCount) break;
  }
  return ranges;
}

export function chunkText(text: string, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP): string[] {
  const words = splitWords(text);
  const chunks = chunkRanges(words.length, size, overlap).map(([start, end]) => words.slice(start, end).join(" "));
  return chunks.length > 0 ? chunks : [""];
}

// The line pdf-parse writes at the end of every page of a PDF
export const PAGE_END_LINE = /-- \d+ of \d+ --/;

// pdf-parse ends every page with a line like "-- 22 of 126 --". Returns the page each word is on (null
// for the words of those lines themselves), or null for text without them, such as a .txt upload
export function pageOfEachWord(words: string[]): (number | null)[] | null {
  const isNumber = (word: string | undefined) => word !== undefined && /^\d+$/.test(word);
  const pages: (number | null)[] = [];
  let page = 1;
  let found = false;
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "--" && isNumber(words[i + 1]) && words[i + 2] === "of" && isNumber(words[i + 3]) && words[i + 4] === "--") {
      pages.push(null, null, null, null, null);
      page = Number(words[i + 1]) + 1;
      found = true;
      i += 4;
    } else {
      pages.push(page);
    }
  }
  return found ? pages : null;
}

// The same chunks as chunkText, with the first and last page each one covers (null without pages)
export function chunkWithPages(text: string) {
  const words = splitWords(text);
  const pages = pageOfEachWord(words);
  const chunks = chunkRanges(words.length).map(([start, end]) => {
    const covered = pages ? pages.slice(start, end).filter((p): p is number => p !== null) : [];
    return {
      content: words.slice(start, end).join(" "),
      pageStart: covered.length > 0 ? covered[0] : null,
      pageEnd: covered.length > 0 ? covered[covered.length - 1] : null,
    };
  });
  return chunks.length > 0 ? chunks : [{ content: "", pageStart: null, pageEnd: null }];
}

// Clean, chunk and embed outside any transaction: the embedding call is slow. The stored document
// text stays as extracted; only the chunks are cleaned, so re-processing applies the current rules
async function buildChunks(text: string) {
  const chunks = chunkWithPages(cleanText(text));
  const embeddings = await embedTexts(chunks.map((chunk) => chunk.content));
  return chunks.map((chunk, index) => ({
    ...chunk,
    chunkIndex: index,
    embedding: embeddings[index],
  }));
}

export async function createDocumentWithChunks(params: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  text: string;
}) {
  const chunks = await buildChunks(params.text);

  const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const doc = await tx.document.create({
      data: {
        filename: params.filename,
        mimeType: params.mimeType,
        sizeBytes: params.sizeBytes,
        text: params.text,
      },
    });

    await tx.chunk.createMany({
      data: chunks.map((chunk) => ({ ...chunk, documentId: doc.id })),
    });

    return { document: doc, chunkCount: chunks.length };
  });

  await refreshIndex();
  return result;
}

// Re-chunk and re-embed a stored document with the current settings, replacing its old chunks
export async function reprocessDocument(id: string) {
  const doc = await prisma.document.findUnique({ where: { id } });
  if (!doc) return null;

  const chunks = await buildChunks(doc.text);

  await prisma.$transaction([
    prisma.chunk.deleteMany({ where: { documentId: id } }),
    prisma.chunk.createMany({ data: chunks.map((chunk) => ({ ...chunk, documentId: id })) }),
  ]);

  await refreshIndex();
  return { documentId: id, chunkCount: chunks.length };
}
