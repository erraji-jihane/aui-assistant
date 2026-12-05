import { Router } from "express";
import {
  createFeedbackController,
  listFeedbackController,
  reviewFeedbackController,
  updateFeedbackController,
} from "../controllers/feedbackController";

const router = Router();
router.post("/feedback", createFeedbackController);
router.patch("/feedback/:id", updateFeedbackController);
router.get("/feedback", listFeedbackController);
// The admin's side
router.patch("/feedback/:id/review", reviewFeedbackController);

export default router;
