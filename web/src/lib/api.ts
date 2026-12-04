export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:4000";

// One item from GET /api/documents
export type DocumentRow = {
  id: string;
  filename: string;
  sizeBytes: number;
  uploadedAt: string;
  chunkCount: number;
};

// GET /api/documents/:id/inspect
export type InspectChunk = {
  id: string;
  index: number;
  content: string;
  wordCount: number;
  charCount: number;
  tokens: number;
  overLimit: boolean;
  keptWords: number;
  overlapWords: number;
  hasEmbedding: boolean;
  norm: number | null;
  simPrev: number | null;
  embedding: number[];
};

export type InspectReport = {
  document: {
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    uploadedAt: string;
    textChars: number;
    totalWords: number;
  };
  config: {
    chunkSize: number;
    chunkOverlap: number;
    step: number;
    model: string;
    dims: number;
    maxTokens: number;
    tokenCountsExact: boolean;
  };
  stats: {
    chunkCount: number;
    embeddedCount: number;
    emptyCount: number;
    overLimitCount: number;
    avgWords: number;
    minWords: number;
    maxWords: number;
    avgTokens: number;
    maxTokensSeen: number;
    avgOverlapWords: number;
    meanSimPrev: number | null;
    vectorBytes: number;
    outdated: boolean;
  };
  similarity: { indexes: number[]; values: number[][] } | null;
  chunks: InspectChunk[];
};

// POST /api/search
// hybrid (the default): by meaning and by keywords, merged. The other two run one search alone
export type SearchMode = "hybrid" | "meaning" | "keywords";

export type SearchResult = {
  chunkId: string;
  chunkIndex: number;
  documentId: string;
  filename: string;
  content: string;
  // Cosine similarity with the searched text
  score: number;
  // BM25 score, or null when the passage shares no searched word
  keywordScore: number | null;
  // Where each search ranked the passage, from 1, or null when outside that search's top 50
  ranks: { meaning: number | null; keywords: number | null };
};

export type SearchResponse = {
  processing: {
    mode: SearchMode;
    tokens: number;
    maxTokens: number;
    chunked: boolean;
    parts: number;
    dims: number;
    embedding: number[];
    indexed: number;
    // Passages the meaning search compared the text with (summed over its parts). HNSW skips most of them
    compared: number;
    // The words the keyword search looked for (lowercased, without stopwords), and how many passages contain one
    keywordTerms: string[];
    keywordMatches: number;
    tookMs: number;
  };
  results: SearchResult[];
};

// POST /api/ask: the same search, plus an answer written from the passages
export type Answer = {
  // `passage` is a position in `results`
  parts: { text: string; citations: { passage: number; quote: string }[] }[];
  truncated: boolean;
  model: string;
  inputTokens: number;
  outputTokens: number;
};

export type AskResponse = SearchResponse & {
  // What was actually searched: a follow-up is rewritten into a question that stands on its own
  searchQuery: string;
  answer: Answer | null;
  answerError: string | null;
};

// One earlier exchange, sent back with a follow-up so the answer can use the conversation
export type HistoryTurn = { question: string; answer: string };

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
