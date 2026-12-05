import { Request, Response } from "express";
import { listTestSets, runEvaluation, TestSetError } from "../services/evaluationService";

const DEFAULT_K = 5;
const MAX_K = 20; // the same limit as search

export async function listTestSetsController(_req: Request, res: Response) {
  return res.json(await listTestSets());
}

export async function runEvaluationController(req: Request, res: Response) {
  const testSet = typeof req.body?.testSet === "string" ? req.body.testSet : "";
  if (!testSet) return res.status(400).json({ error: "Choose a test set" });
  const k = Math.min(Math.max(Math.floor(Number(req.body.k)) || DEFAULT_K, 1), MAX_K);

  try {
    const result = await runEvaluation(testSet, k);
    if (!result) return res.status(404).json({ error: `No test set called "${testSet}"` });
    return res.json(result);
  } catch (err) {
    if (err instanceof TestSetError) return res.status(422).json({ error: err.message });
    console.error("Evaluation failed:", err);
    return res.status(502).json({ error: "Search is unavailable. Is the ML service running?" });
  }
}
