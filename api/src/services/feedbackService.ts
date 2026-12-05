import { FeedbackStatus, Prisma } from "@prisma/client";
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

// The review outcomes an admin sets by hand. ADDED is set only by adding the question to a test set
export const REVIEW_STATUSES = [FeedbackStatus.OPEN, FeedbackStatus.MISSING, FeedbackStatus.DISMISSED] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export function isReviewStatus(value: unknown): value is ReviewStatus {
  return REVIEW_STATUSES.includes(value as ReviewStatus);
}

// Feedback whose question is in a test set stays ADDED: undoing that means editing the test set file
export function reviewError(current: FeedbackStatus) {
  return current === FeedbackStatus.ADDED ? "Its question is already in a test set" : null;
}

export class ReviewRefused extends Error {}

// Returns null for an unknown id; throws ReviewRefused when the change isn't allowed
export async function reviewFeedback(id: string, status: ReviewStatus) {
  const current = await prisma.feedback.findUnique({ where: { id }, select: { status: true } });
  if (!current) return null;
  const error = reviewError(current.status);
  if (error) throw new ReviewRefused(error);
  return prisma.feedback.update({
    where: { id },
    data: { status, reviewedAt: status === FeedbackStatus.OPEN ? null : new Date() },
    select: { id: true, status: true, reviewedAt: true },
  });
}

// Marks feedback as answered by a question now in a test set
export function markAdded(id: string, testSet: string, questionId: string) {
  return prisma.feedback.update({
    where: { id },
    data: { status: FeedbackStatus.ADDED, testSet, questionId, reviewedAt: new Date() },
  });
}

// "To review": unhelpful and not reviewed yet. Helpful answers need no review
const TO_REVIEW = { helpful: false, status: FeedbackStatus.OPEN };

// The newest feedback first, optionally filtered, with counts over all of it
export async function listFeedback(filter: { helpful?: boolean; status?: FeedbackStatus } = {}) {
  const [items, total, helpfulCount, withComment, toReview, byStatus] = await Promise.all([
    prisma.feedback.findMany({ where: filter, orderBy: { createdAt: "desc" }, take: LIST_LIMIT }),
    prisma.feedback.count(),
    prisma.feedback.count({ where: { helpful: true } }),
    prisma.feedback.count({ where: { comment: { not: null } } }),
    prisma.feedback.count({ where: TO_REVIEW }),
    prisma.feedback.groupBy({ by: ["status"], _count: true }),
  ]);
  const statusCount = (status: FeedbackStatus) => byStatus.find((s) => s.status === status)?._count ?? 0;
  return {
    summary: {
      total,
      helpful: helpfulCount,
      notHelpful: total - helpfulCount,
      withComment,
      toReview,
      added: statusCount(FeedbackStatus.ADDED),
      missing: statusCount(FeedbackStatus.MISSING),
      dismissed: statusCount(FeedbackStatus.DISMISSED),
    },
    items: items.map((item) => ({ ...item, sources: item.sources as FeedbackSource[] })),
  };
}
