import { Request, Response } from "express";
import { createFeedback, listFeedback, readComment, readFeedback, updateFeedback } from "../services/feedbackService";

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

// ?helpful=false lists only the answers students found unhelpful
export async function listFeedbackController(req: Request, res: Response) {
  const filter = req.query.helpful;
  if (filter !== undefined && filter !== "true" && filter !== "false") {
    return res.status(400).json({ error: "helpful must be true or false" });
  }
  return res.json(await listFeedback(filter === undefined ? undefined : filter === "true"));
}
