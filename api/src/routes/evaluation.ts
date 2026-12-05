import { Router } from "express";
import { addQuestionController, listTestSetsController, runEvaluationController } from "../controllers/evaluationController";

const router = Router();
router.get("/evaluation/test-sets", listTestSetsController);
router.post("/evaluation/test-sets/:id/questions", addQuestionController);
router.post("/evaluation/run", runEvaluationController);

export default router;
