import { Request, Response } from "express";
import { addQuestion, listRuns, listTestSets, QuestionRefused, runEvaluation, TestSetError } from "../services/evaluationService";
import { readNewQuestion } from "../services/testSetFile";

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

// Adds a question to a test set: { question, kind, answers: quotes from the passages that answer it,
// optional feedbackId: the feedback it came from, then marked ADDED }
export async function addQuestionController(req: Request<{ id: string }>, res: Response) {
  const { value, error } = readNewQuestion(req.body);
  if (error !== undefined) return res.status(400).json({ error });
  const feedbackId = req.body?.feedbackId;
  if (feedbackId !== undefined && typeof feedbackId !== "string") return res.status(400).json({ error: "feedbackId must be text" });

  try {
    const added = await addQuestion(req.params.id, value, feedbackId);
    if (!added) return res.status(404).json({ error: `No test set called "${req.params.id}"` });
    return res.status(201).json(added);
  } catch (err) {
    if (err instanceof QuestionRefused) return res.status(err.status).json({ error: err.message, unmatched: err.unmatched });
    if (err instanceof TestSetError) return res.status(422).json({ error: err.message });
    throw err;
  }
}

// Past runs of a test set, newest first: ?testSet=student-handbook
export async function listRunsController(req: Request, res: Response) {
  const testSet = req.query.testSet;
  if (typeof testSet !== "string" || !testSet) return res.status(400).json({ error: "Choose a test set" });
  return res.json(await listRuns(testSet));
}
