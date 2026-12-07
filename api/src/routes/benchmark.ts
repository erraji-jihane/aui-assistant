import { Router } from "express";
import { runBenchmarkController, scalingController } from "../controllers/benchmarkController";

const router = Router();
router.post("/benchmark", runBenchmarkController);
router.get("/benchmark/scaling", scalingController);

export default router;
