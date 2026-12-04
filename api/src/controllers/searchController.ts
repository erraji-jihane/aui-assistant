import { Request, Response } from "express";
import { searchPassages } from "../services/searchService";
import { answerFromPassages, describeAnswerError } from "../services/answerService";

const MAX_QUERY_CHARS = 5000;
const DEFAULT_K = 5;
const MAX_K = 20;

function readQuery(req: Request) {
  const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
  if (!query) return { error: "Write something to search for" };
  if (query.length > MAX_QUERY_CHARS) return { error: `Text is too long (limit ${MAX_QUERY_CHARS} characters)` };

  const k = Math.min(Math.max(Math.floor(Number(req.body.k)) || DEFAULT_K, 1), MAX_K);
  return { query, k };
}

export async function searchController(req: Request, res: Response) {
  const { query, k, error } = readQuery(req);
  if (error !== undefined) return res.status(400).json({ error });

  try {
    return res.json(await searchPassages(query, k));
  } catch (err) {
    console.error("Search failed:", err);
    return res.status(502).json({ error: "Search is unavailable. Is the ML service running?" });
  }
}

export async function askController(req: Request, res: Response) {
  const { query, k, error } = readQuery(req);
  if (error !== undefined) return res.status(400).json({ error });

  let search;
  try {
    search = await searchPassages(query, k);
  } catch (err) {
    console.error("Search failed:", err);
    return res.status(502).json({ error: "Search is unavailable. Is the ML service running?" });
  }

  if (search.results.length === 0) {
    return res.json({ ...search, answer: null, answerError: "Nothing to answer from yet. Upload a document first." });
  }

  // A failed answer doesn't lose the passages that were already found
  try {
    const answer = await answerFromPassages(query, search.results);
    return res.json({ ...search, answer, answerError: null });
  } catch (err) {
    console.error("Answer failed:", err);
    return res.json({ ...search, answer: null, answerError: describeAnswerError(err) });
  }
}
