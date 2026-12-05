// Pure helpers for writing test set files (format in eval/README.md): checking a new question, giving it
// an id, and writing the file back in the same layout, so adding a question changes only its own lines
// in git. No file system here, so they can be unit tested directly
import { normalize, type Kind, type TestQuestion } from "./evaluationMetrics";

const KINDS: Kind[] = ["exact", "meaning"];
const MAX_QUESTION_CHARS = 300;
const MAX_QUOTES = 10;
const MAX_QUOTE_CHARS = 300;
const MAX_ID_CHARS = 40;
// A list of answers stays on one line up to this width, as in the hand-written files
const LINE_WIDTH = 150;

export type NewQuestion = Omit<TestQuestion, "id">;
type Result<T> = { value: T; error?: undefined } | { value?: undefined; error: string };

// Checks the body of a request to add a question. Quotes are trimmed and repeats dropped
export function readNewQuestion(body: unknown): Result<NewQuestion> {
  const b = (body ?? {}) as Record<string, unknown>;
  const question = typeof b.question === "string" ? b.question.trim() : "";
  if (!question) return { error: "Write the question" };
  if (question.length > MAX_QUESTION_CHARS) return { error: `The question is too long (limit ${MAX_QUESTION_CHARS} characters)` };
  if (!KINDS.includes(b.kind as Kind)) return { error: `kind must be one of: ${KINDS.join(", ")}` };
  if (!Array.isArray(b.answers) || !b.answers.every((a) => typeof a === "string")) {
    return { error: "answers must be a list of quotes" };
  }
  const answers = [...new Set(b.answers.map((a: string) => a.trim()).filter(Boolean))];
  if (answers.length === 0) return { error: "Add at least one quote from a passage that answers it" };
  if (answers.length > MAX_QUOTES) return { error: `At most ${MAX_QUOTES} quotes` };
  if (answers.some((a) => a.length > MAX_QUOTE_CHARS)) {
    return { error: `Keep each quote short (limit ${MAX_QUOTE_CHARS} characters): a quote only has to find its passage` };
  }
  return { value: { question, kind: b.kind as Kind, answers } };
}

// The same question asked twice, ignoring case and punctuation
export function findDuplicate(question: string, questions: TestQuestion[]) {
  const asked = normalize(question);
  return questions.find((q) => normalize(q.question) === asked) ?? null;
}

// "Can I park near the library?" → "can-i-park-near-the-library", cut at a word and made unique
export function questionId(question: string, taken: Set<string>) {
  const words = normalize(question).trim().split(" ").filter(Boolean);
  let base = "";
  for (const word of words) {
    const next = base ? `${base}-${word}` : word;
    if (next.length > MAX_ID_CHARS) break;
    base = next;
  }
  // Ids must match ^[a-z0-9-]+$ like test set ids: a question in another alphabet gets a plain one
  base = base.replace(/[^a-z0-9-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "") || "question";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

const json = JSON.stringify;

function formatQuestion(q: Record<string, unknown>) {
  const fields = Object.entries(q).map(([key, value]) => {
    if (!Array.isArray(value)) return `      ${json(key)}: ${json(value)}`;
    const inline = `      ${json(key)}: [${value.map((v) => json(v)).join(", ")}]`;
    if (inline.length <= LINE_WIDTH) return inline;
    return `      ${json(key)}: [\n${value.map((v) => `        ${json(v)}`).join(",\n")}\n      ]`;
  });
  return `    {\n${fields.join(",\n")}\n    }`;
}

// A test set as text, laid out like the hand-written files: one field per line, and each list of
// answers on one line when it fits. Any other top-level field is kept as it is
export function formatTestSet(data: Record<string, unknown> & { questions: Record<string, unknown>[] }) {
  const fields = Object.entries(data).map(([key, value]) =>
    key === "questions"
      ? `  "questions": [\n${data.questions.map(formatQuestion).join(",\n")}\n  ]`
      : `  ${json(key)}: ${json(value, null, 2).replace(/\n/g, "\n  ")}`
  );
  return `{\n${fields.join(",\n")}\n}\n`;
}
