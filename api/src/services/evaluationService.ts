import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { findRelevant, scoreRanking, summarize, type Kind, type Score, type Summary, type TestQuestion } from "./evaluationMetrics";
import { CANDIDATES, RRF_K, SEARCH_MODES, searchPassages, type SearchMode } from "./searchService";
import { CHUNK_OVERLAP, CHUNK_SIZE } from "./documentService";
import { findDuplicate, formatTestSet, questionId, type NewQuestion } from "./testSetFile";
import { markAdded, reviewError } from "./feedbackService";

// Test sets live in eval/ at the repository root, one JSON file each (format in eval/README.md)
export const TEST_SET_DIR = path.resolve(__dirname, "../../../eval");
const TEST_SET_ID = /^[a-z0-9-]+$/; // the file name without .json; also keeps paths inside TEST_SET_DIR
const KINDS: Kind[] = ["exact", "meaning"];
const PREVIEW_CHARS = 160;
const RUN_HISTORY = 50; // runs listed per test set

type TestSet = { name: string; description: string | null; questions: TestQuestion[] };
type ModeSummary = { all: Summary; exact: Summary; meaning: Summary; medianMs: number };

// A test set file that exists but doesn't follow the format. The message says what's wrong
export class TestSetError extends Error {}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

// null when there's no such test set
export async function readTestSet(id: string): Promise<TestSet | null> {
  if (!TEST_SET_ID.test(id)) return null;
  let raw: string;
  try {
    raw = await fs.readFile(path.join(TEST_SET_DIR, `${id}.json`), "utf8");
  } catch {
    return null;
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new TestSetError(`${id}.json is not valid JSON: ${(err as Error).message}`);
  }
  if (!isNonEmptyString(data?.name)) throw new TestSetError(`${id}.json needs a "name"`);
  if (!Array.isArray(data.questions) || data.questions.length === 0) {
    throw new TestSetError(`${id}.json needs a non-empty "questions" list`);
  }

  const seen = new Set<string>();
  data.questions.forEach((q: Partial<TestQuestion>, i: number) => {
    const where = `${id}.json, question ${i + 1}`;
    if (!isNonEmptyString(q.id)) throw new TestSetError(`${where}: needs an "id"`);
    if (seen.has(q.id)) throw new TestSetError(`${where}: the id "${q.id}" is used twice`);
    seen.add(q.id);
    if (!isNonEmptyString(q.question)) throw new TestSetError(`${where}: needs a "question"`);
    if (!KINDS.includes(q.kind as Kind)) throw new TestSetError(`${where}: "kind" must be one of: ${KINDS.join(", ")}`);
    if (!Array.isArray(q.answers) || q.answers.length === 0 || !q.answers.every(isNonEmptyString)) {
      throw new TestSetError(`${where}: "answers" must be a non-empty list of quotes`);
    }
  });
  return { name: data.name, description: isNonEmptyString(data.description) ? data.description : null, questions: data.questions };
}

// A question that can't be added. status is the HTTP status to answer with
export class QuestionRefused extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 422,
    readonly unmatched: string[] = []
  ) {
    super(message);
  }
}

// One write at a time, so two questions added at once can't overwrite each other's
let writing: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = writing.then(task, task);
  writing = run.catch(() => undefined);
  return run;
}

// Adds a question to a test set file, after checking that every quote is in a passage, so the
// evaluation can score it. Given the feedback it came from, marks that feedback ADDED.
// Returns null when there's no such test set
export function addQuestion(testSetId: string, question: NewQuestion, feedbackId?: string) {
  return oneAtATime(async () => {
    const set = await readTestSet(testSetId);
    if (!set) return null;

    const duplicate = findDuplicate(question.question, set.questions);
    if (duplicate) throw new QuestionRefused(`The test set already asks this, as "${duplicate.id}"`, 409);

    if (feedbackId !== undefined) {
      const feedback = await prisma.feedback.findUnique({ where: { id: feedbackId }, select: { status: true } });
      if (!feedback) throw new QuestionRefused("No such feedback", 404);
      const error = reviewError(feedback.status);
      if (error) throw new QuestionRefused(error, 409);
    }

    const passages = await prisma.chunk.findMany({
      select: { id: true, content: true, chunkIndex: true, pageStart: true, pageEnd: true, document: { select: { filename: true } } },
    });
    const { relevant, unmatched } = findRelevant(question.answers, passages);
    if (unmatched.length > 0) {
      const message = unmatched.length === 1 ? "A quote isn't in any passage" : `${unmatched.length} quotes aren't in any passage`;
      throw new QuestionRefused(message, 422, unmatched);
    }

    // Written from the file as it is, so fields the format doesn't know about are kept
    const added = { id: questionId(question.question, new Set(set.questions.map((q) => q.id))), ...question };
    const file = path.join(TEST_SET_DIR, `${testSetId}.json`);
    const raw = await fs.readFile(file, "utf8");
    const data = JSON.parse(raw);
    data.questions.push(added);
    const text = formatTestSet(data);
    // Written next to it and then renamed over it, so a crash mid-write can't leave half a file
    await fs.writeFile(`${file}.tmp`, raw.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text, "utf8");
    await fs.rename(`${file}.tmp`, file);

    if (feedbackId !== undefined) await markAdded(feedbackId, testSetId, added.id);

    const matches = passages
      .filter((p) => relevant.has(p.id))
      .map((p) => ({ filename: p.document.filename, chunkIndex: p.chunkIndex, pageStart: p.pageStart, pageEnd: p.pageEnd }))
      .sort((a, b) => a.filename.localeCompare(b.filename) || a.chunkIndex - b.chunkIndex);
    return { question: added, matches };
  });
}

export async function listTestSets() {
  let files: string[];
  try {
    files = (await fs.readdir(TEST_SET_DIR)).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return [];
  }
  return Promise.all(
    files.map(async (file) => {
      const id = file.slice(0, -".json".length);
      try {
        const set = await readTestSet(id);
        return { id, name: set?.name ?? id, description: set?.description ?? null, questions: set?.questions.length ?? 0, error: null };
      } catch (err) {
        // Listed with its problem, so one broken file doesn't hide the others
        return { id, name: id, description: null, questions: 0, error: (err as Error).message };
      }
    })
  );
}

function median(values: number[]) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Runs every question through the same search the Ask page uses, in each mode, and scores the top k.
// Questions run one at a time, so the timings are what one user would see. null: no such test set
export async function runEvaluation(testSetId: string, k: number) {
  const set = await readTestSet(testSetId);
  if (!set) return null;
  const startedAt = Date.now();

  const passages = await prisma.chunk.findMany({
    select: { id: true, content: true, chunkIndex: true, document: { select: { filename: true } } },
  });
  const passageById = new Map(passages.map((p) => [p.id, p]));
  const describe = (id: string) => {
    const p = passageById.get(id);
    return { chunkIndex: p?.chunkIndex ?? null, filename: p?.document.filename ?? null };
  };

  const questions = [];
  for (const q of set.questions) {
    const { relevant, unmatched } = findRelevant(q.answers, passages);
    const expected = [...relevant].map(describe).sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0));

    // Nothing to find (a typo in every quote, or the document isn't uploaded): skipped, not a miss
    if (relevant.size === 0) {
      questions.push({ ...q, expected, unmatched, results: null });
      continue;
    }

    const results = {} as Record<SearchMode, Score & { tookMs: number; top: object[] }>;
    for (const mode of SEARCH_MODES) {
      const search = await searchPassages(q.question, k, mode);
      results[mode] = {
        ...scoreRanking(search.results.map((r) => r.chunkId), relevant, k),
        tookMs: search.processing.tookMs,
        top: search.results.map((r) => ({
          chunkIndex: r.chunkIndex,
          filename: r.filename,
          relevant: relevant.has(r.chunkId),
          preview: r.content.slice(0, PREVIEW_CHARS),
        })),
      };
    }
    questions.push({ ...q, expected, unmatched, results });
  }

  const scored = questions.filter((q) => q.results !== null);
  const summary = Object.fromEntries(
    SEARCH_MODES.map((mode) => {
      const of = (kind?: Kind) => summarize(scored.filter((q) => !kind || q.kind === kind).map((q) => q.results![mode]));
      return [mode, { all: of(), exact: of("exact"), meaning: of("meaning"), medianMs: median(scored.map((q) => q.results![mode].tookMs)) }];
    })
  ) as Record<SearchMode, ModeSummary>;

  const skipped = questions.length - scored.length;
  const tookMs = Date.now() - startedAt;
  const ranks = Object.fromEntries(
    scored.map((q) => [q.id, Object.fromEntries(SEARCH_MODES.map((mode) => [mode, q.results![mode].firstRank]))])
  );
  const runId = await saveRun({ testSet: testSetId, k, scored: scored.length, skipped, passages: passages.length, summary, ranks, tookMs });

  return {
    runId,
    testSet: { id: testSetId, name: set.name, description: set.description },
    k,
    passages: passages.length,
    skipped,
    unmatchedQuotes: questions.flatMap((q) => q.unmatched.map((quote) => ({ questionId: q.id, quote }))),
    summary,
    questions,
    ranAt: new Date().toISOString(),
    tookMs,
  };
}

const REPO_DIR = path.resolve(__dirname, "../../..");

// The commit the code is at, and whether it has uncommitted changes, so a run can be traced back to the
// code that produced it. null when git isn't available (a deployed copy)
async function gitVersion() {
  const git = (...args: string[]) =>
    new Promise<string>((resolve, reject) =>
      execFile("git", args, { cwd: REPO_DIR, timeout: 5000 }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim())))
    );
  try {
    const [commit, changes] = await Promise.all([git("rev-parse", "--short", "HEAD"), git("status", "--porcelain", "--", "api", "ml")]);
    return { commit, uncommitted: changes !== "" };
  } catch {
    return { commit: null, uncommitted: null };
  }
}

// Kept so runs can be compared over time. A failed save doesn't lose the run's results: runId is null
async function saveRun(run: Omit<Prisma.EvaluationRunCreateInput, "config">) {
  try {
    const config = { chunkSize: CHUNK_SIZE, chunkOverlap: CHUNK_OVERLAP, candidates: CANDIDATES, rrfK: RRF_K, ...(await gitVersion()) };
    const saved = await prisma.evaluationRun.create({ data: { ...run, config }, select: { id: true } });
    return saved.id;
  } catch (err) {
    console.error("Saving the evaluation run failed:", err);
    return null;
  }
}

// The latest runs of a test set, newest first
export async function listRuns(testSetId: string) {
  return prisma.evaluationRun.findMany({ where: { testSet: testSetId }, orderBy: { createdAt: "desc" }, take: RUN_HISTORY });
}
