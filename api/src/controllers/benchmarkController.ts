import { Request, Response } from "express";
import { readScaling, runBenchmark } from "../services/benchmarkService";
import { TestSetError } from "../services/evaluationService";

const DEFAULT_K = 5;
const MAX_K = 20;

// { testSet, optional k }: our HNSW against FAISS's HNSW and exact search, on recall@k and query time
export async function runBenchmarkController(req: Request, res: Response) {
  const testSet = typeof req.body?.testSet === "string" ? req.body.testSet : "";
  if (!testSet) return res.status(400).json({ error: "Choose a test set: its questions are the queries" });
  const k = Math.min(Math.max(Math.floor(Number(req.body.k)) || DEFAULT_K, 1), MAX_K);

  try {
    const result = await runBenchmark(testSet, k);
    if (!result) return res.status(404).json({ error: `No test set called "${testSet}"` });
    return res.json(result);
  } catch (err) {
    if (err instanceof TestSetError) return res.status(422).json({ error: err.message });
    console.error("Benchmark failed:", err);
    const message = err instanceof Error && err.message.startsWith("Nothing is indexed") ? err.message : "The benchmark failed. Is the ML service running?";
    return res.status(502).json({ error: message });
  }
}

// The same comparison on growing synthetic collections, saved by `python benchmark.py` in ml/
export async function scalingController(_req: Request, res: Response) {
  const scaling = await readScaling();
  if (!scaling) return res.status(404).json({ error: "Not measured yet: run python benchmark.py in ml/" });
  return res.json(scaling);
}
