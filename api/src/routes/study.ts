import { Router } from "express";
import { getStudyController, listStudiesController, startStudyController } from "../controllers/studyController";

const router = Router();
router.post("/study", startStudyController);
router.get("/study", listStudiesController);
router.get("/study/:id", getStudyController);

export default router;
