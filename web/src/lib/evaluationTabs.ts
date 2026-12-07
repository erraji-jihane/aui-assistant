// The measurement views, side by side under Evaluation: retrieval on a test set, the search index against
// FAISS, and the configuration study
export const EVALUATION_TABS = [
  { href: "#/evaluation", label: "Test set" },
  { href: "#/evaluation/benchmark", label: "HNSW vs FAISS" },
  { href: "#/evaluation/study", label: "Configuration study" },
] as const;

export type EvaluationTab = (typeof EVALUATION_TABS)[number]["href"];
