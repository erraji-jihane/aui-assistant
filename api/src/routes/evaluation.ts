import { Router } from "express";
import { listTestSetsController, runEvaluationController } from "../controllers/evaluationController";

const router = Router();
router.get("/evaluation/test-sets", listTestSetsController);
router.post("/evaluation/run", runEvaluationController);

export default router;
