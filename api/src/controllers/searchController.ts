import { Request, Response } from "express";
import { isSearchMode, searchPassages, SEARCH_MODES } from "../services/searchService";
import { answerFromPassages, describeAnswerError, standaloneQuestion, type Turn } from "../services/answerService";

const MAX_QUERY_CHARS = 5000;
const DEFAULT_K = 5;
const MAX_K = 20;

// Only the latest turns are sent back to the model: older ones cost tokens and rarely matter to a follow-up
const MAX_HISTORY_TURNS = 6;
const MAX_ANSWER_CHARS = 8000;
// A follow-up is a short question. Longer text is a pasted passage, searched as written
const MAX_REWRITE_CHARS = 500;

function readQuery(req: Request) {
  const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
  if (!query) return { error: "Write something to search for" };
  if (query.length > MAX_QUERY_CHARS) return { error: `Text is too long (limit ${MAX_QUERY_CHARS} characters)` };

  const k = Math.min(Math.max(Math.floor(Number(req.body.k)) || DEFAULT_K, 1), MAX_K);
  const mode = req.body.mode ?? "hybrid";
  if (!isSearchMode(mode)) return { error: `mode must be one of: ${SEARCH_MODES.join(", ")}` };
  return { query, k, mode };
}

export async function searchController(req: Request, res: Response) {
  const { query, k, mode, error } = readQuery(req);
  if (error !== undefined) return res.status(400).json({ error });

  try {
    return res.json(await searchPassages(query, k, mode));
  } catch (err) {
    console.error("Search failed:", err);
    return res.status(502).json({ error: "Search is unavailable. Is the ML service running?" });
  }
}

// The earlier turns of the conversation, oldest first. The page keeps them, so the API stays stateless
function readHistory(req: Request) {
  const raw = req.body?.history ?? [];
  if (!Array.isArray(raw)) return { error: "history must be a list of turns" };

  const history: Turn[] = [];
  for (const turn of raw) {
    const question = typeof turn?.question === "string" ? turn.question.trim() : "";
    const answer = typeof turn?.answer === "string" ? turn.answer.trim() : "";
    if (!question || !answer) return { error: "Each turn in history needs a question and an answer" };
    if (question.length > MAX_QUERY_CHARS) return { error: "A question in history is too long" };
    // An earlier answer only gives context, so a very long one is cut rather than refused
    history.push({ question, answer: answer.slice(0, MAX_ANSWER_CHARS) });
  }
  return { history: history.slice(-MAX_HISTORY_TURNS) };
}

export async function askController(req: Request, res: Response) {
  const { query, k, mode, error } = readQuery(req);
  if (error !== undefined) return res.status(400).json({ error });
  const { history, error: historyError } = readHistory(req);
  if (historyError !== undefined) return res.status(400).json({ error: historyError });

  // A follow-up is searched as a standalone question. If the rewrite fails, the question is
  // searched as written, which still works when it names what it's about
  let searchQuery = query;
  if (history.length > 0 && query.length <= MAX_REWRITE_CHARS) {
    try {
      searchQuery = await standaloneQuestion(history, query);
    } catch (err) {
      console.error("Rewrite failed:", err);
    }
  }

  let search;
  try {
    search = await searchPassages(searchQuery, k, mode);
  } catch (err) {
    console.error("Search failed:", err);
    return res.status(502).json({ error: "Search is unavailable. Is the ML service running?" });
  }

  const found = { ...search, searchQuery };
  if (search.results.length === 0) {
    return res.json({ ...found, answer: null, answerError: "Nothing to answer from yet. Upload a document first." });
  }

  // A failed answer doesn't lose the passages that were already found
  try {
    const answer = await answerFromPassages(query, search.results, history);
    return res.json({ ...found, answer, answerError: null });
  } catch (err) {
    console.error("Answer failed:", err);
    return res.json({ ...found, answer: null, answerError: describeAnswerError(err) });
  }
}
