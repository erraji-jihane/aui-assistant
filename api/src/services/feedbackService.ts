import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

const MAX_QUESTION_CHARS = 5000; // the same limit as a question
const MAX_ANSWER_CHARS = 20000; // an answer is only kept for context, so a longer one is cut
export const MAX_COMMENT_CHARS = 1000;
const MAX_SOURCES = 20; // the most passages a search returns
const LIST_LIMIT = 200;

// A copy of a passage the student was shown
export type FeedbackSource = {
  documentId: string;
  filename: string;
  chunkIndex: number;
  pageStart: number | null;
  pageEnd: number | null;
};

export type NewFeedback = {
  question: string;
  searchQuery: string;
  helpful: boolean;
  comment: string | null;
  answer: string | null;
  sources: FeedbackSource[];
};

type Result<T> = { value: T; error?: undefined } | { value?: undefined; error: string };

const isPage = (x: unknown): x is number | null => x === null || (Number.isInteger(x) && (x as number) > 0);

function readText(raw: unknown, name: string): Result<string> {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { error: `${name} is missing` };
  if (text.length > MAX_QUESTION_CHARS) return { error: `${name} is too long` };
  return { value: text };
}

// An empty comment is no comment
export function readComment(raw: unknown): Result<string | null> {
  if (raw === undefined || raw === null) return { value: null };
  if (typeof raw !== "string") return { error: "comment must be text" };
  const comment = raw.trim();
  if (comment.length > MAX_COMMENT_CHARS) return { error: `Comment is too long (limit ${MAX_COMMENT_CHARS} characters)` };
  return { value: comment || null };
}

// Only the fields a source needs are kept, so the page can't store anything else
function readSources(raw: unknown): Result<FeedbackSource[]> {
  if (!Array.isArray(raw)) return { error: "sources must be a list" };
  if (raw.length > MAX_SOURCES) return { error: `At most ${MAX_SOURCES} sources` };
  const sources: FeedbackSource[] = [];
  for (const s of raw) {
    const ok =
      typeof s?.documentId === "string" &&
      typeof s?.filename === "string" &&
      Number.isInteger(s?.chunkIndex) &&
      s.chunkIndex >= 0 &&
      isPage(s.pageStart ?? null) &&
      isPage(s.pageEnd ?? null);
    if (!ok) return { error: "Each source needs a documentId, filename and chunkIndex" };
    sources.push({
      documentId: s.documentId,
      filename: s.filename,
      chunkIndex: s.chunkIndex,
      pageStart: s.pageStart ?? null,
      pageEnd: s.pageEnd ?? null,
    });
  }
  return { value: sources };
}

// Checks a POST /api/feedback body
export function readFeedback(body: unknown): Result<NewFeedback> {
  const b = (body ?? {}) as Record<string, unknown>;
  const question = readText(b.question, "question");
  if (question.error !== undefined) return question;
  const searchQuery = readText(b.searchQuery, "searchQuery");
  if (searchQuery.error !== undefined) return searchQuery;
  if (typeof b.helpful !== "boolean") return { error: "helpful must be true or false" };
  const comment = readComment(b.comment);
  if (comment.error !== undefined) return comment;
  if (b.answer !== undefined && b.answer !== null && typeof b.answer !== "string") return { error: "answer must be text" };
  const answer = typeof b.answer === "string" && b.answer.trim() ? b.answer.trim().slice(0, MAX_ANSWER_CHARS) : null;
  const sources = readSources(b.sources);
  if (sources.error !== undefined) return sources;

  return {
    value: {
      question: question.value,
      searchQuery: searchQuery.value,
      helpful: b.helpful,
      comment: comment.value,
      answer,
      sources: sources.value,
    },
  };
}

export function createFeedback(feedback: NewFeedback) {
  return prisma.feedback.create({ data: feedback, select: { id: true } });
}

// A student can change their vote or add a comment after voting. Returns null for an unknown id
export async function updateFeedback(id: string, change: { helpful?: boolean; comment?: string | null }) {
  try {
    return await prisma.feedback.update({ where: { id }, data: change, select: { id: true, helpful: true, comment: true } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") return null;
    throw err;
  }
}

// The newest feedback first, optionally only the helpful or unhelpful, with counts over all of it
export async function listFeedback(helpful?: boolean) {
  const [items, total, helpfulCount, withComment] = await Promise.all([
    prisma.feedback.findMany({
      where: helpful === undefined ? {} : { helpful },
      orderBy: { createdAt: "desc" },
      take: LIST_LIMIT,
    }),
    prisma.feedback.count(),
    prisma.feedback.count({ where: { helpful: true } }),
    prisma.feedback.count({ where: { comment: { not: null } } }),
  ]);
  return {
    summary: { total, helpful: helpfulCount, notHelpful: total - helpfulCount, withComment },
    items: items.map((item) => ({ ...item, sources: item.sources as FeedbackSource[] })),
  };
}
