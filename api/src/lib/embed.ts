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

export type VectorSearch = {
  results: SearchHit[][]; // one ranked list per vector
  compared: number[]; // how many chunks each search compared, out of `indexed`
  method: "hnsw" | "exact";
  indexed: number;
};

// Finds the k closest chunks for each vector by walking the ML service's HNSW graph
export async function searchVectors(vectors: number[][], k: number): Promise<VectorSearch> {
  const res = await fetch(`${ML_URL}/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ vectors, k }),
  });

  if (!res.ok) {
    throw new Error(`ML service /search failed with status ${res.status}`);
  }

  return (await res.json()) as VectorSearch;
}

export type KeywordSearch = { terms: string[]; matched: number; results: SearchHit[]; indexed: number };

// Finds the k chunks that share the most, and the rarest, words with the text (BM25). Also returns
// the words it searched for and how many chunks contain at least one of them
export async function searchKeywords(text: string, k: number): Promise<KeywordSearch> {
  const res = await fetch(`${ML_URL}/keyword-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, k }),
  });

  if (!res.ok) {
    throw new Error(`ML service /keyword-search failed with status ${res.status}`);
  }

  return (await res.json()) as KeywordSearch;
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
