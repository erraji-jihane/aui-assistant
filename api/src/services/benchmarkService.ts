import fs from "node:fs/promises";
import path from "node:path";
import { benchmarkIndex } from "../lib/embed";
import { readTestSet, TEST_SET_DIR } from "./evaluationService";

// Written by `python benchmark.py` in ml/: the same comparison on larger synthetic collections. Measured
// offline because building the Python graph on tens of thousands of vectors takes minutes
const SCALING_FILE = path.join(TEST_SET_DIR, "benchmarks", "hnsw-scaling.json");

// Our HNSW against FAISS on the knowledge base, with a test set's questions as the queries.
// null when there's no such test set
export async function runBenchmark(testSetId: string, k: number) {
  const set = await readTestSet(testSetId);
  if (!set) return null;
  const startedAt = Date.now();
  const result = await benchmarkIndex(set.questions.map((q) => q.question), k);
  return { testSet: { id: testSetId, name: set.name }, ...result, ranAt: new Date().toISOString(), tookMs: Date.now() - startedAt };
}

// The saved scaling results, or null before the script has been run
export async function readScaling() {
  try {
    return JSON.parse(await fs.readFile(SCALING_FILE, "utf8"));
  } catch {
    return null;
  }
}
