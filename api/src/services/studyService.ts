import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { studySearch, type StudySearchResult } from "../lib/embed";
import { chunkText, cleanText } from "./documentService";
import { findRelevant, scoreRanking, type TestQuestion } from "./evaluationMetrics";
import { readTestSet } from "./evaluationService";
import { fuse } from "./searchService";
import { BASELINE, chunkingsOf, isBaseline, type Config, type Grid } from "./studyGrid";
import { benjaminiHochberg, mean, pairedPermutationTest } from "./studyStats";

export const ALPHA = 0.05; // the false discovery rate the correction keeps to, and the uncorrected threshold
const STUDY_HISTORY = 20;
const PERMUTATION_SEED = 1;

export type Metric = "mrr" | "recall";
const METRICS: Metric[] = ["mrr", "recall"];

// One configuration's results, question by question, in the order of the test set
export type ConfigScores = Config & {
  passages: number;
  overLimit: number; // passages longer than the model reads
  rr: number[]; // reciprocal rank of the first passage that answers, 0 when none is in the top k
  recall: number[]; // share of the passages that answer found in the top k
  unlabelled: number[]; // positions of questions whose quotes no passage of this chunking contains whole
};

export type Test = {
  difference: number; // this configuration's mean minus the baseline's
  p: number; // paired permutation test against the baseline
  q: number; // the p-value adjusted for testing every configuration (Benjamini–Hochberg)
  differing: number; // questions scored differently from the baseline: the only ones the test can use
  exact: boolean; // p counted over every sign pattern, rather than estimated from random ones
};

export type ConfigResult = Omit<ConfigScores, "rr" | "recall" | "unlabelled"> & {
  baseline: boolean;
  answered: number; // questions with a passage that answers in the top k
  mrr: number;
  recall: number;
  unlabelled: number;
  perQuestion: { rr: number[]; recall: number[] };
  tests: Record<Metric, Test> | null; // null for the baseline itself
};

// Scores every (k, efSearch) of one chunking. Hybrid search exactly as the Ask page runs it: each search's
// top k, merged by Reciprocal Rank Fusion. A question is answered by the passages that contain one of its
// quotes; when a chunking splits every quote across two passages, nothing answers it and it scores 0
export function scoreChunking(
  chunking: { chunkSize: number; overlap: number },
  chunks: string[],
  questions: TestQuestion[],
  search: Pick<StudySearchResult, "meaning" | "keywords" | "over_limit">,
  grid: Grid
): ConfigScores[] {
  const passages = chunks.map((content, position) => ({ id: String(position), content }));
  const relevant = questions.map((q) => findRelevant(q.answers, passages).relevant);
  const unlabelled = relevant.flatMap((r, i) => (r.size === 0 ? [i] : []));

  return grid.ks.flatMap((k) =>
    grid.efSearches.map((ef) => {
      const meaning = search.meaning.find((m) => m.k === k && m.ef === ef);
      if (!meaning) throw new Error(`The ML service sent no results for k = ${k}, efSearch = ${ef}`);
      const scores = questions.map((_, qi) => {
        const ranking = fuse(k, meaning.results[qi].map(String), search.keywords[qi].slice(0, k).map(String)).slice(0, k);
        return scoreRanking(ranking, relevant[qi], k);
      });
      return {
        ...chunking,
        k,
        ef,
        passages: chunks.length,
        overLimit: search.over_limit,
        rr: scores.map((s) => s.reciprocalRank),
        recall: scores.map((s) => s.recall),
        unlabelled,
      };
    })
  );
}

// Compares every configuration with the baseline on the questions the baseline can score (those with a
// passage that answers under today's chunking), then corrects the p-values of each metric for the number of
// configurations tested
export function compareWithBaseline(configs: ConfigScores[]) {
  const baseline = configs.find(isBaseline);
  if (!baseline) throw new Error("The baseline configuration is missing from the results");
  const scored = baseline.rr.map((_, i) => i).filter((i) => !baseline.unlabelled.includes(i));
  const pick = (values: number[]) => scored.map((i) => values[i]);

  const others = configs.filter((c) => c !== baseline);
  const tests = Object.fromEntries(
    METRICS.map((metric) => {
      const base = pick(metric === "mrr" ? baseline.rr : baseline.recall);
      const raw = others.map((c) => {
        const values = pick(metric === "mrr" ? c.rr : c.recall);
        // One seed for every test, so two configurations with the same differences get the same p-value
        const { p, exact, nonZero } = pairedPermutationTest(values.map((v, j) => v - base[j]), PERMUTATION_SEED);
        return { difference: mean(values) - mean(base), p, differing: nonZero, exact };
      });
      const q = benjaminiHochberg(raw.map((t) => t.p));
      return [metric, raw.map((t, i) => ({ ...t, q: q[i] }))];
    })
  ) as Record<Metric, Test[]>;

  const results: ConfigResult[] = configs.map((c) => {
    const rr = pick(c.rr);
    const recall = pick(c.recall);
    const index = others.indexOf(c);
    return {
      chunkSize: c.chunkSize,
      overlap: c.overlap,
      k: c.k,
      ef: c.ef,
      passages: c.passages,
      overLimit: c.overLimit,
      baseline: c === baseline,
      answered: rr.filter((v) => v > 0).length,
      mrr: mean(rr),
      recall: mean(recall),
      unlabelled: c.unlabelled.filter((i) => scored.includes(i)).length,
      perQuestion: { rr, recall },
      tests: index === -1 ? null : { mrr: tests.mrr[index], recall: tests.recall[index] },
    };
  });
  return { scored, configs: results };
}

// A study that can't start. status is the HTTP status to answer with
export class StudyRefused extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409
  ) {
    super(message);
  }
}

// Starts a study in the background and returns it at once: embedding a dozen chunkings takes minutes, longer
// than a request should wait. The page checks back on its progress. One study runs at a time
export async function startStudy(testSetId: string, grid: Grid) {
  const set = await readTestSet(testSetId);
  if (!set) throw new StudyRefused(`No test set called "${testSetId}"`, 404);
  if (await prisma.configStudy.findFirst({ where: { status: "RUNNING" }, select: { id: true } })) {
    throw new StudyRefused("A study is already running: wait for it to finish", 409);
  }
  if ((await prisma.document.count()) === 0) throw new StudyRefused("There are no documents to search: upload one first", 409);

  const total = chunkingsOf(grid).length;
  const study = await prisma.configStudy.create({
    data: { testSet: testSetId, grid, progress: { done: 0, total, current: null } },
  });
  runStudy(study.id, set.questions, grid).catch(async (err) => {
    console.error("Configuration study failed:", err);
    await prisma.configStudy
      .update({
        where: { id: study.id },
        data: { status: "FAILED", error: err instanceof Error ? err.message : String(err), finishedAt: new Date() },
      })
      .catch(() => undefined);
  });
  return study;
}

async function runStudy(id: string, questions: TestQuestion[], grid: Grid) {
  const startedAt = Date.now();
  const documents = await prisma.document.findMany({ select: { text: true }, orderBy: { uploadedAt: "asc" } });
  const queries = questions.map((q) => q.question);
  const chunkings = chunkingsOf(grid);

  const scores: ConfigScores[] = [];
  const embedded = [];
  for (const [i, chunking] of chunkings.entries()) {
    await prisma.configStudy.update({
      where: { id },
      data: { progress: { done: i, total: chunkings.length, current: `${chunking.chunkSize} words, overlap ${chunking.overlap}` } },
    });
    // Cleaned and chunked exactly as an upload would be, with this chunking's size and overlap
    const chunks = documents.flatMap((d) => chunkText(cleanText(d.text), chunking.chunkSize, chunking.overlap)).filter((c) => c !== "");
    const search = await studySearch(chunks, queries, grid.ks, grid.efSearches);
    scores.push(...scoreChunking(chunking, chunks, questions, search, grid));
    embedded.push({ ...chunking, passages: search.chunks, overLimit: search.over_limit, cached: search.cached, embedSeconds: search.embed_seconds });
  }

  const { scored, configs } = compareWithBaseline(scores);
  const results = {
    baseline: BASELINE,
    alpha: ALPHA,
    questions: scored.map((i) => ({ id: questions[i].id, kind: questions[i].kind })),
    skipped: questions.length - scored.length,
    chunkings: embedded,
    configs,
    tookMs: Date.now() - startedAt,
  };
  await prisma.configStudy.update({
    where: { id },
    data: {
      status: "DONE",
      results: results as unknown as Prisma.InputJsonValue,
      progress: { done: chunkings.length, total: chunkings.length, current: null },
      finishedAt: new Date(),
    },
  });
}

// A study still marked RUNNING when the API starts was cut off by a restart: it will never finish
export async function failInterruptedStudies() {
  try {
    await prisma.configStudy.updateMany({
      where: { status: "RUNNING" },
      data: { status: "FAILED", error: "The API restarted while the study was running", finishedAt: new Date() },
    });
  } catch (err) {
    console.warn("Couldn't check for interrupted studies:", err);
  }
}

// The latest studies, newest first, without their results
export async function listStudies() {
  return prisma.configStudy.findMany({
    orderBy: { createdAt: "desc" },
    take: STUDY_HISTORY,
    select: { id: true, testSet: true, status: true, grid: true, progress: true, error: true, createdAt: true, finishedAt: true },
  });
}

export async function getStudy(id: string) {
  return prisma.configStudy.findUnique({ where: { id } });
}
