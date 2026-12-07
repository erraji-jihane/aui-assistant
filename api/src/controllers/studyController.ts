import { Request, Response } from "express";
import { readGrid } from "../services/studyGrid";
import { getStudy, listStudies, startStudy, StudyRefused } from "../services/studyService";
import { TestSetError } from "../services/evaluationService";

// { testSet, chunkSizes?, overlaps?, ks?, efSearches? }: starts a study in the background. 202 with the
// study; GET /api/study/:id reports its progress, then its results
export async function startStudyController(req: Request, res: Response) {
  const testSet = typeof req.body?.testSet === "string" ? req.body.testSet : "";
  if (!testSet) return res.status(400).json({ error: "Choose a test set" });
  const { grid, error } = readGrid(req.body);
  if (error !== undefined) return res.status(400).json({ error });

  try {
    return res.status(202).json(await startStudy(testSet, grid));
  } catch (err) {
    if (err instanceof StudyRefused) return res.status(err.status).json({ error: err.message });
    if (err instanceof TestSetError) return res.status(422).json({ error: err.message });
    throw err;
  }
}

export async function listStudiesController(_req: Request, res: Response) {
  return res.json(await listStudies());
}

export async function getStudyController(req: Request<{ id: string }>, res: Response) {
  const study = await getStudy(req.params.id);
  if (!study) return res.status(404).json({ error: "No such study" });
  return res.json(study);
}
