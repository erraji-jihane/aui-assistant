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
  // The PDF pages the passage covers, or null (a text file, or chunked before pages were recorded)
  pageStart: number | null;
  pageEnd: number | null;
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
  // The PDF pages the passage covers. null for a text file; missing on turns saved before pages existed
  pageStart?: number | null;
  pageEnd?: number | null;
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

// GET /api/evaluation/test-sets. `error`: why the file couldn't be read
export type TestSetInfo = { id: string; name: string; description: string | null; questions: number; error: string | null };

export type EvaluationSummary = {
  questions: number;
  answered: number; // questions with a passage that answers in the top k
  recall: number; // mean share of the answering passages that made the top k
  mrr: number; // mean of 1 / rank of the first answering passage (0 when none is in the top k)
};

export type EvaluationModeResult = {
  firstRank: number | null; // null: no answering passage in the top k
  recall: number;
  reciprocalRank: number;
  tookMs: number;
  top: { chunkIndex: number; filename: string; relevant: boolean; preview: string }[];
};

export type EvaluationQuestion = {
  id: string;
  question: string;
  kind: "exact" | "meaning";
  answers: string[]; // quotes from the passages that answer
  expected: { chunkIndex: number | null; filename: string | null }[]; // the passages that contain a quote
  unmatched: string[]; // quotes found in no passage
  results: Record<SearchMode, EvaluationModeResult> | null; // null: skipped, no passage contains its quotes
};

// POST /api/evaluation/run
export type EvaluationResult = {
  testSet: { id: string; name: string; description: string | null };
  k: number;
  passages: number;
  skipped: number;
  unmatchedQuotes: { questionId: string; quote: string }[];
  summary: Record<SearchMode, { all: EvaluationSummary; exact: EvaluationSummary; meaning: EvaluationSummary; medianMs: number }>;
  questions: EvaluationQuestion[];
  ranAt: string;
  tookMs: number;
  runId: string | null; // null when the run couldn't be saved to the history
};

// GET /api/evaluation/runs: a past run, without its per-question details except the ranks
export type EvaluationRun = {
  id: string;
  testSet: string;
  k: number;
  scored: number;
  skipped: number;
  passages: number;
  summary: EvaluationResult["summary"];
  // Where each search ranked each question's first answering passage, null when outside the top k
  ranks: Record<string, Record<SearchMode, number | null>>;
  config: {
    chunkSize: number;
    chunkOverlap: number;
    candidates: number;
    rrfK: number;
    commit: string | null;
    uncommitted: boolean | null; // the code had changes not yet committed
  };
  tookMs: number;
  createdAt: string;
};

// One way of searching at one setting, measured over every query
export type BenchmarkPoint = {
  recall: number; // share of the true k nearest passages found, averaged over the queries
  top1: number; // share of queries whose first result is the true nearest
  compared: number; // vectors compared per query, on average
  median_us: number; // query time in microseconds, median over the queries
  mean_us: number;
};

// POST /api/benchmark: our HNSW against FAISS on the knowledge base, at each efSearch
export type BenchmarkResult = {
  testSet: { id: string; name: string };
  vectors: number;
  queries: number;
  dims: number;
  k: number;
  m: number;
  ef_construction: number;
  threads: number;
  rounds: number;
  build: { faiss_hnsw_seconds: number };
  ours: (BenchmarkPoint & { ef: number })[];
  faiss_hnsw: (BenchmarkPoint & { ef: number })[];
  exact: BenchmarkPoint;
  ranAt: string;
  tookMs: number;
};

// GET /api/benchmark/scaling: the same comparison on growing synthetic collections, measured offline
export type ScalingResult = {
  measured_at: string;
  commit: string | null;
  machine: { cpu: string; fast_cores: boolean };
  data: string;
  k: number;
  ef: number;
  m: number;
  ef_construction: number;
  threads: number;
  rounds: number;
  crossover: number | null; // the smallest size where our HNSW beat exact search, or null
  rows: {
    vectors: number;
    build: { ours_seconds: number; faiss_hnsw_seconds: number };
    ours: BenchmarkPoint;
    faiss_hnsw: BenchmarkPoint;
    exact: BenchmarkPoint;
  }[];
  took_seconds: number;
};

// The configuration study: retrieval scored on every combination of these settings
export type StudyGrid = { chunkSizes: number[]; overlaps: number[]; ks: number[]; efSearches: number[] };
export type StudyMetric = "mrr" | "recall";

export type StudyTest = {
  difference: number; // this configuration's mean minus today's
  p: number; // paired permutation test against today's settings
  q: number; // p adjusted for testing every configuration (Benjamini–Hochberg)
  differing: number; // questions scored differently from today's settings
  exact: boolean;
};

export type StudyConfig = {
  chunkSize: number;
  overlap: number;
  k: number;
  ef: number;
  passages: number;
  overLimit: number; // passages longer than the model reads
  baseline: boolean; // today's settings
  answered: number;
  mrr: number;
  recall: number;
  unlabelled: number; // questions whose quotes this chunking splits across passages
  perQuestion: { rr: number[]; recall: number[] };
  tests: Record<StudyMetric, StudyTest> | null; // null for today's settings
};

export type StudyResults = {
  baseline: { chunkSize: number; overlap: number; k: number; ef: number };
  alpha: number;
  questions: { id: string; kind: "exact" | "meaning" }[];
  skipped: number;
  chunkings: { chunkSize: number; overlap: number; passages: number; overLimit: number; cached: number; embedSeconds: number }[];
  configs: StudyConfig[];
  tookMs: number;
};

// GET /api/study/:id. GET /api/study lists them without results
export type Study = {
  id: string;
  testSet: string;
  status: "RUNNING" | "DONE" | "FAILED";
  grid: StudyGrid;
  progress: { done: number; total: number; current: string | null };
  results: StudyResults | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
};

// GET /api/feedback
export type FeedbackStatus = "OPEN" | "ADDED" | "MISSING" | "DISMISSED";

export type FeedbackSource = { documentId: string; filename: string; chunkIndex: number; pageStart: number | null; pageEnd: number | null };

export type FeedbackItem = {
  id: string;
  question: string;
  searchQuery: string; // what was searched: a follow-up is rewritten to stand on its own
  helpful: boolean;
  comment: string | null;
  answer: string | null;
  sources: FeedbackSource[];
  createdAt: string;
  status: FeedbackStatus;
  testSet: string | null; // when ADDED
  questionId: string | null;
  reviewedAt: string | null;
};

export type FeedbackList = {
  summary: {
    total: number;
    helpful: number;
    notHelpful: number;
    withComment: number;
    toReview: number; // unhelpful and not reviewed yet
    added: number;
    missing: number;
    dismissed: number;
  };
  items: FeedbackItem[];
};

// "p. 22" or "pp. 22–23", or null without pages (a text file, or a passage chunked before pages existed)
export function pageLabel(passage: { pageStart?: number | null; pageEnd?: number | null }) {
  const { pageStart, pageEnd } = passage;
  if (pageStart == null || pageEnd == null) return null;
  return pageStart === pageEnd ? `p. ${pageStart}` : `pp. ${pageStart}–${pageEnd}`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
