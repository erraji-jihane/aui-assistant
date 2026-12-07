import { prisma } from "../lib/prisma";
import { queryIndex } from "../lib/embed";
import { chunkText } from "./documentService";

// hybrid: both searches, merged. meaning or keywords: one search's ranking alone, to compare them
export const SEARCH_MODES = ["hybrid", "meaning", "keywords"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export function isSearchMode(value: unknown): value is SearchMode {
  return SEARCH_MODES.includes(value as SearchMode);
}

// How many chunks each search returns. Only each search's top k are merged; the deeper list shows
// where one search ranked a chunk the other search found
export const CANDIDATES = 50;
// Reciprocal Rank Fusion's usual constant
export const RRF_K = 60;

// Both searches in one call to the ML service: by meaning (embed the text, find the closest vectors in
// the HNSW index) and by keywords (BM25). Separate calls to count tokens, embed and search, one after
// another, each cost a round trip, and after a pause each one waited for the CPU to wake up again
async function runSearches(query: string) {
  // A question is embedded whole. Only one past the model's limit is chunked and sent again, because
  // the model would silently ignore the rest of it
  let result = await queryIndex(query, CANDIDATES);
  const chunked = result.tokens > result.max_tokens;
  const parts = chunked ? chunkText(query) : [query];
  if (chunked) result = await queryIndex(query, CANDIDATES, parts);

  // A chunk can match several parts: keep its best score
  const bestScores = new Map<string, number>();
  for (const { chunk_id, score } of result.meaning.flat()) {
    bestScores.set(chunk_id, Math.max(bestScores.get(chunk_id) ?? -1, score));
  }
  const meaningRanking = [...bestScores]
    .sort((a, b) => b[1] - a[1])
    .slice(0, CANDIDATES)
    .map(([id]) => id);

  return {
    tokens: result.tokens,
    maxTokens: result.max_tokens,
    chunked,
    parts: parts.length,
    vectors: result.embeddings,
    indexed: result.indexed,
    // Chunks compared, summed over the parts. HNSW compares fewer than `indexed` per part
    compared: result.compared.reduce((sum, count) => sum + count, 0),
    meaningRanking,
    keywords: result.keywords,
    similarity: result.similarity,
  };
}

// Reciprocal Rank Fusion: each search nominates its top k, each nomination is worth 1 / (RRF_K + rank),
// and the sums decide the order. Only ranks are used because the scores can't be compared: cosine
// similarity is at most 1, while a BM25 score has no upper bound.
// With k up to 20, chunks both searches nominated come first, then the rest alternate between the two
// searches by rank. Merging deeper lists did worse: chunks that both searches ranked 30th outranked a
// chunk one search ranked first, which is exactly the course-code or phone-number match hybrid is for
export function fuse(k: number, ...rankings: string[][]) {
  const fused = new Map<string, number>();
  for (const ranking of rankings) {
    ranking.slice(0, k).forEach((id, i) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + i + 1)));
  }
  return [...fused].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

// Position in a ranking, from 1, or null when the search didn't return the chunk
function rankIn(ranking: string[], id: string) {
  const i = ranking.indexOf(id);
  return i === -1 ? null : i + 1;
}

export async function searchPassages(query: string, k: number, mode: SearchMode = "hybrid") {
  const startedAt = Date.now();

  const search = await runSearches(query);
  const { meaningRanking, keywords } = search;
  const keywordRanking = keywords.results.map((hit) => hit.chunk_id);
  const keywordScores = new Map(keywords.results.map((hit) => [hit.chunk_id, hit.score]));

  const order =
    mode === "meaning" ? meaningRanking : mode === "keywords" ? keywordRanking : fuse(k, meaningRanking, keywordRanking);
  const top = order.slice(0, k);

  // No embeddings: the ML service already sent each chunk's similarity, and reading 384 numbers per
  // chunk was most of this query's time
  const chunks = await prisma.chunk.findMany({
    where: { id: { in: top } },
    select: {
      id: true,
      chunkIndex: true,
      pageStart: true,
      pageEnd: true,
      content: true,
      document: { select: { id: true, filename: true } },
    },
  });
  const chunksById = new Map(chunks.map((c) => [c.id, c]));

  return {
    processing: {
      mode,
      tokens: search.tokens,
      maxTokens: search.maxTokens,
      chunked: search.chunked,
      parts: search.parts,
      dims: search.vectors[0].length,
      embedding: search.vectors[0],
      indexed: search.indexed,
      compared: search.compared,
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
          // The PDF pages the passage covers, or null (a text file, or chunked before pages were recorded)
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
          documentId: chunk.document.id,
          filename: chunk.document.filename,
          content: chunk.content,
          // Cosine similarity with the searched text (its closest part). A chunk found only by
          // keywords has one too
          score: search.similarity[id],
          keywordScore: keywordScores.get(id) ?? null,
          ranks: { meaning: rankIn(meaningRanking, id), keywords: rankIn(keywordRanking, id) },
        },
      ];
    }),
  };
}
