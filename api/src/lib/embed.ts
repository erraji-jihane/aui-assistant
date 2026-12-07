export const ML_URL = process.env.ML_URL || "http://localhost:8000";

// Sends texts to the ML service and returns one 384-number vector per text
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const res = await fetch(`${ML_URL}/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ texts }),
  });

  if (!res.ok) {
    throw new Error(`ML service /embed failed with status ${res.status}`);
  }

  const data = (await res.json()) as { embeddings: number[][] };
  return data.embeddings;
}

// Exact token counts from the model's own tokenizer, and the most tokens it reads per text
export async function countTokens(texts: string[]): Promise<{ counts: number[]; maxTokens: number }> {
  const res = await fetch(`${ML_URL}/tokenize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ texts }),
  });

  if (!res.ok) {
    throw new Error(`ML service /tokenize failed with status ${res.status}`);
  }

  const data = (await res.json()) as { counts: number[]; max_tokens: number };
  return { counts: data.counts, maxTokens: data.max_tokens };
}

export type SearchHit = { chunk_id: string; score: number };

export type QueryResult = {
  tokens: number; // in the text, comparable to max_tokens
  max_tokens: number;
  embeddings: number[][]; // one per part
  meaning: SearchHit[][]; // the k closest chunks for each part, from the HNSW graph
  compared: number[]; // how many chunks each HNSW search compared, out of `indexed`
  // The k chunks that share the most, and the rarest, words with the text (BM25), the words searched
  // for, and how many chunks contain at least one of them
  keywords: { terms: string[]; matched: number; results: SearchHit[] };
  similarity: Record<string, number>; // cosine with the closest part, for every chunk either search found
  indexed: number;
};

// Counts the text's tokens, embeds it and runs both searches, in one call to the ML service.
// `parts`: what to embed instead of the whole text, when it's longer than the model reads
export async function queryIndex(text: string, k: number, parts?: string[]): Promise<QueryResult> {
  const res = await fetch(`${ML_URL}/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, k, parts }),
  });

  if (!res.ok) {
    throw new Error(`ML service /query failed with status ${res.status}`);
  }

  return (await res.json()) as QueryResult;
}

type BenchmarkPoint = { recall: number; top1: number; compared: number; median_us: number; mean_us: number };

export type BenchmarkResult = {
  vectors: number;
  queries: number;
  dims: number;
  k: number;
  m: number;
  ef_construction: number;
  threads: number;
  rounds: number;
  build: { faiss_hnsw_seconds: number };
  ours: (BenchmarkPoint & { ef: number })[]; // our HNSW at each efSearch
  faiss_hnsw: (BenchmarkPoint & { ef: number })[]; // FAISS's HNSW, built with the same settings
  exact: BenchmarkPoint; // FAISS's exact search: compares with every vector
};

// Our HNSW against FAISS's HNSW and exact search on the indexed chunks, answering these questions
export async function benchmarkIndex(queries: string[], k: number): Promise<BenchmarkResult> {
  const res = await fetch(`${ML_URL}/benchmark`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ queries, k }),
  });

  if (!res.ok) {
    const detail = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
    throw new Error(typeof detail === "string" ? detail : `ML service /benchmark failed with status ${res.status}`);
  }

  return (await res.json()) as BenchmarkResult;
}

export type StudySearchResult = {
  chunks: number;
  over_limit: number; // chunks longer than the model reads
  max_tokens: number;
  cached: number; // chunks whose vector was already cached from an earlier study
  embed_seconds: number;
  build_seconds: number;
  // For each (efSearch, k): each query's k closest chunks, as positions in the chunks sent
  meaning: { ef: number; k: number; results: number[][] }[];
  keywords: number[][]; // each query's best chunks by BM25, as deep as the largest k
};

// The configuration study's searches over one chunking of the documents. The ML service builds its own
// embeddings and indexes for these chunks; the live index isn't touched
export async function studySearch(chunks: string[], queries: string[], kValues: number[], efValues: number[]): Promise<StudySearchResult> {
  const res = await fetch(`${ML_URL}/study/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chunks, queries, k_values: kValues, ef_values: efValues }),
  });

  if (!res.ok) {
    throw new Error(`ML service /study/search failed with status ${res.status}`);
  }

  return (await res.json()) as StudySearchResult;
}

// Rebuilds the in-memory search index after chunks change. Doesn't throw: the database write
// already succeeded, and the index catches up on the next rebuild or ML restart
export async function refreshIndex() {
  try {
    const res = await fetch(`${ML_URL}/reindex`, { method: "POST" });
    if (!res.ok) throw new Error(`status ${res.status}`);
  } catch (err) {
    console.warn("Search index not refreshed:", err);
  }
}
