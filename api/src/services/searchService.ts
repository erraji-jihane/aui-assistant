import { prisma } from "../lib/prisma";
import { countTokens, embedTexts, searchKeywords, searchVectors } from "../lib/embed";
import { chunkText } from "./documentService";

// hybrid: both searches, merged. meaning or keywords: one search's ranking alone, to compare them
export const SEARCH_MODES = ["hybrid", "meaning", "keywords"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export function isSearchMode(value: unknown): value is SearchMode {
  return SEARCH_MODES.includes(value as SearchMode);
}

// How many chunks each search returns. Only each search's top k are merged; the deeper list shows
// where one search ranked a chunk the other search found
const CANDIDATES = 50;
// Reciprocal Rank Fusion's usual constant
const RRF_K = 60;

// By meaning: embed the text and find the chunks whose vectors are closest, with the HNSW index
async function searchByMeaning(query: string) {
  // A question is embedded whole. Only text past the model's limit is chunked, because the
  // model would silently ignore the rest of it
  const { counts, maxTokens } = await countTokens([query]);
  const tokens = counts[0];
  const chunked = tokens > maxTokens;
  const parts = chunked ? chunkText(query) : [query];

  const vectors = await embedTexts(parts);
  const { results, indexed, compared } = await searchVectors(vectors, CANDIDATES);

  // A chunk can match several parts: keep its best score
  const bestScores = new Map<string, number>();
  for (const { chunk_id, score } of results.flat()) {
    bestScores.set(chunk_id, Math.max(bestScores.get(chunk_id) ?? -1, score));
  }
  const ranking = [...bestScores]
    .sort((a, b) => b[1] - a[1])
    .slice(0, CANDIDATES)
    .map(([id]) => id);

  // Chunks compared, summed over the parts. HNSW compares fewer than `indexed` per part
  const totalCompared = compared.reduce((sum, count) => sum + count, 0);
  return { tokens, maxTokens, chunked, parts: parts.length, vectors, indexed, compared: totalCompared, ranking };
}

// Reciprocal Rank Fusion: each search nominates its top k, each nomination is worth 1 / (RRF_K + rank),
// and the sums decide the order. Only ranks are used because the scores can't be compared: cosine
// similarity is at most 1, while a BM25 score has no upper bound.
// With k up to 20, chunks both searches nominated come first, then the rest alternate between the two
// searches by rank. Merging deeper lists did worse: chunks that both searches ranked 30th outranked a
// chunk one search ranked first, which is exactly the course-code or phone-number match hybrid is for
function fuse(k: number, ...rankings: string[][]) {
  const fused = new Map<string, number>();
  for (const ranking of rankings) {
    ranking.slice(0, k).forEach((id, i) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + i + 1)));
  }
  return [...fused].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

function dot(a: number[], b: number[]) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// Position in a ranking, from 1, or null when the search didn't return the chunk
function rankIn(ranking: string[], id: string) {
  const i = ranking.indexOf(id);
  return i === -1 ? null : i + 1;
}

export async function searchPassages(query: string, k: number, mode: SearchMode = "hybrid") {
  const startedAt = Date.now();

  // The keyword search needs no vector, so it runs while the text is being embedded
  const [meaning, keywords] = await Promise.all([searchByMeaning(query), searchKeywords(query, CANDIDATES)]);
  const keywordRanking = keywords.results.map((hit) => hit.chunk_id);
  const keywordScores = new Map(keywords.results.map((hit) => [hit.chunk_id, hit.score]));

  const order =
    mode === "meaning" ? meaning.ranking : mode === "keywords" ? keywordRanking : fuse(k, meaning.ranking, keywordRanking);
  const top = order.slice(0, k);

  const chunks = await prisma.chunk.findMany({
    where: { id: { in: top } },
    select: {
      id: true,
      chunkIndex: true,
      content: true,
      embedding: true,
      document: { select: { id: true, filename: true } },
    },
  });
  const chunksById = new Map(chunks.map((c) => [c.id, c]));

  return {
    processing: {
      mode,
      tokens: meaning.tokens,
      maxTokens: meaning.maxTokens,
      chunked: meaning.chunked,
      parts: meaning.parts,
      dims: meaning.vectors[0].length,
      embedding: meaning.vectors[0],
      indexed: meaning.indexed,
      compared: meaning.compared,
      keywordTerms: keywords.terms,
      keywordMatches: keywords.matched,
      tookMs: Date.now() - startedAt,
    },
    // flatMap skips a chunk deleted after the index was last built
    results: top.flatMap((id) => {
      const chunk = chunksById.get(id);
      if (!chunk) return [];
      return [
        {
          chunkId: id,
          chunkIndex: chunk.chunkIndex,
          documentId: chunk.document.id,
          filename: chunk.document.filename,
          content: chunk.content,
          // Cosine similarity with the searched text (its closest part), computed from the stored
          // vector so a chunk found only by keywords has one too
          score: Math.max(...meaning.vectors.map((vector) => dot(vector, chunk.embedding))),
          keywordScore: keywordScores.get(id) ?? null,
          ranks: { meaning: rankIn(meaning.ranking, id), keywords: rankIn(keywordRanking, id) },
        },
      ];
    }),
  };
}
