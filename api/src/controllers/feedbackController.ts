import { Request, Response } from "express";
import { FeedbackStatus } from "@prisma/client";
import {
  createFeedback,
  isReviewStatus,
  listFeedback,
  readComment,
  readFeedback,
  REVIEW_STATUSES,
  ReviewRefused,
  reviewFeedback,
  updateFeedback,
} from "../services/feedbackService";

export async function createFeedbackController(req: Request, res: Response) {
  const { value, error } = readFeedback(req.body);
  if (error !== undefined) return res.status(400).json({ error });
  return res.status(201).json(await createFeedback(value));
}

// Change the vote or add a comment to feedback already sent
export async function updateFeedbackController(req: Request<{ id: string }>, res: Response) {
  const change: { helpful?: boolean; comment?: string | null } = {};
  if (req.body?.helpful !== undefined) {
    if (typeof req.body.helpful !== "boolean") return res.status(400).json({ error: "helpful must be true or false" });
    change.helpful = req.body.helpful;
  }
  if (req.body?.comment !== undefined) {
    const { value, error } = readComment(req.body.comment);
    if (error !== undefined) return res.status(400).json({ error });
    change.comment = value;
  }
  if (Object.keys(change).length === 0) return res.status(400).json({ error: "Nothing to change" });

  const updated = await updateFeedback(req.params.id, change);
  if (!updated) return res.status(404).json({ error: "No such feedback" });
  return res.json(updated);
}

// An admin's review: MISSING (the documents don't answer it), DISMISSED, or back to OPEN
export async function reviewFeedbackController(req: Request<{ id: string }>, res: Response) {
  const status = req.body?.status;
  if (!isReviewStatus(status)) return res.status(400).json({ error: `status must be one of: ${REVIEW_STATUSES.join(", ")}` });
  try {
    const reviewed = await reviewFeedback(req.params.id, status);
    if (!reviewed) return res.status(404).json({ error: "No such feedback" });
    return res.json(reviewed);
  } catch (err) {
    if (err instanceof ReviewRefused) return res.status(409).json({ error: err.message });
    throw err;
  }
}

const STATUSES = Object.values(FeedbackStatus);

// Optional filters: ?helpful=false for the unhelpful answers, ?status=OPEN for those not reviewed yet
export async function listFeedbackController(req: Request, res: Response) {
  const { helpful, status } = req.query;
  if (helpful !== undefined && helpful !== "true" && helpful !== "false") {
    return res.status(400).json({ error: "helpful must be true or false" });
  }
  if (status !== undefined && !STATUSES.includes(status as FeedbackStatus)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(", ")}` });
  }
  return res.json(
    await listFeedback({
      ...(helpful !== undefined && { helpful: helpful === "true" }),
      ...(status !== undefined && { status: status as FeedbackStatus }),
    })
  );
}
