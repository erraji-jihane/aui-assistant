// Pure functions behind the evaluation: which passages answer a question, and how well a ranking did.
// No database or network here, so they can be unit tested directly

export type Kind = "exact" | "meaning";

export type TestQuestion = {
  id: string;
  question: string;
  kind: Kind;
  answers: string[]; // quotes from the passages that answer the question
};

// Lowercase, accents dropped, and every run of punctuation or spaces turned into one space, so a quote
// still matches after PDF extraction changed dashes, apostrophes or dot leaders. Padded with spaces
// so a match can't start or end in the middle of a word ("2057" doesn't match inside "12057")
export function normalize(text: string) {
  const plain = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return ` ${plain} `;
}

// The passages that contain at least one of the answer quotes, and the quotes found in no passage
// (a typo in the test set, or a document that isn't uploaded)
export function findRelevant(answers: string[], passages: { id: string; content: string }[]) {
  const normalized = passages.map((p) => ({ id: p.id, text: normalize(p.content) }));
  const relevant = new Set<string>();
  const unmatched: string[] = [];
  for (const answer of answers) {
    const quote = normalize(answer);
    const matches = normalized.filter((p) => p.text.includes(quote));
    if (matches.length === 0) unmatched.push(answer);
    for (const p of matches) relevant.add(p.id);
  }
  return { relevant, unmatched };
}

export type Score = {
  firstRank: number | null; // where the first relevant passage came, from 1, or null if not in the top k
  recall: number; // share of the relevant passages that are in the top k
  reciprocalRank: number; // 1 / firstRank, or 0
};

// How one ranking did for one question, looking at its top k only
export function scoreRanking(ranking: string[], relevant: Set<string>, k: number): Score {
  const top = ranking.slice(0, k);
  const index = top.findIndex((id) => relevant.has(id));
  const found = top.filter((id) => relevant.has(id)).length;
  return {
    firstRank: index === -1 ? null : index + 1,
    recall: relevant.size === 0 ? 0 : found / relevant.size,
    reciprocalRank: index === -1 ? 0 : 1 / (index + 1),
  };
}

export type Summary = {
  questions: number;
  answered: number; // questions with a relevant passage in the top k
  recall: number; // mean recall@k
  mrr: number; // mean reciprocal rank, counting 0 when nothing relevant is in the top k
};

export function summarize(scores: Score[]): Summary {
  const mean = (values: number[]) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);
  return {
    questions: scores.length,
    answered: scores.filter((s) => s.firstRank !== null).length,
    recall: mean(scores.map((s) => s.recall)),
    mrr: mean(scores.map((s) => s.reciprocalRank)),
  };
}
