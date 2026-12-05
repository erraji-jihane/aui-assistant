import { Router } from "express";
import {
  createFeedbackController,
  listFeedbackController,
  updateFeedbackController,
} from "../controllers/feedbackController";

const router = Router();
router.post("/feedback", createFeedbackController);
router.patch("/feedback/:id", updateFeedbackController);
router.get("/feedback", listFeedbackController);

export default router;
