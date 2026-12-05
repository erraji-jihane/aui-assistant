import { useCallback, useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, Check, ChevronDown, Loader2, Play, X } from "lucide-react";
import {
  API_URL,
  type EvaluationQuestion,
  type EvaluationRun,
  type EvaluationResult,
  type EvaluationSummary,
  type SearchMode,
  type TestSetInfo,
} from "../lib/api";
import StatTile from "../components/StatTile";
import RunHistory from "../components/RunHistory";

const MODES: { mode: SearchMode; label: string; note: string }[] = [
  { mode: "hybrid", label: "Hybrid", note: "What the Ask page uses" },
  { mode: "meaning", label: "Meaning only", note: "Embeddings, HNSW" },
  { mode: "keywords", label: "Keywords only", note: "BM25" },
];
const K_OPTIONS = [1, 3, 5, 10, 20];

type Filter = "all" | "missed" | "exact" | "meaning";

const ratio = (n: number) => n.toFixed(2);

// Darker = the first passage that answers ranked higher. The rank is always printed too
function rankCell(rank: number | null) {
  if (rank === null) return "text-terracotta";
  if (rank === 1) return "bg-forest text-cream";
  if (rank <= 3) return "bg-forest/40 text-ink";
  return "bg-forest-light text-ink";
}

function rankTitle(label: string, rank: number | null, k: number) {
  return rank === null ? `${label}: no passage that answers is in the top ${k}` : `${label}: the first passage that answers is #${rank}`;
}

// A thin bar and the figure beside it. Hybrid in the accent, the other searches in gray
function Meter(props: { summary: EvaluationSummary; emphasis: boolean }) {
  const { answered, questions } = props.summary;
  const share = questions === 0 ? 0 : (answered / questions) * 100;
  return (
    <div className="flex items-center gap-3">
      <div className={`h-1.5 w-20 shrink-0 overflow-hidden rounded-full ${props.emphasis ? "bg-forest-light" : "bg-line"}`}>
        <div className={`h-full rounded-full ${props.emphasis ? "bg-forest" : "bg-muted/50"}`} style={{ width: `${share}%` }} />
      </div>
      <span className="tabular-nums">
        {answered} of {questions}
      </span>
    </div>
  );
}

function ComparisonTable(props: { result: EvaluationResult }) {
  const { summary, k } = props.result;
  return (
    <div className="overflow-x-auto rounded-xl bg-white">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr className="border-b border-line">
            <th className="px-5 py-3 font-medium">Search</th>
            <th className="px-3 py-3 font-medium">Answered in top {k}</th>
            <th className="px-3 py-3 font-medium">Recall@{k}</th>
            <th className="px-3 py-3 font-medium">MRR@{k}</th>
            <th className="px-3 py-3 font-medium">Exact lookups</th>
            <th className="px-3 py-3 font-medium">Meaning questions</th>
            <th className="px-5 py-3 text-right font-medium">Median time</th>
          </tr>
        </thead>
        <tbody>
          {MODES.map(({ mode, label, note }) => {
            const s = summary[mode];
            const emphasis = mode === "hybrid";
            return (
              <tr key={mode} className="border-b border-line last:border-0">
                <td className="px-5 py-3">
                  <div className={emphasis ? "font-semibold" : "font-medium"}>{label}</div>
                  <div className="text-xs text-muted">{note}</div>
                </td>
                <td className="px-3 py-3">
                  <Meter summary={s.all} emphasis={emphasis} />
                </td>
                <td className="px-3 py-3 tabular-nums">{ratio(s.all.recall)}</td>
                <td className="px-3 py-3 tabular-nums">{ratio(s.all.mrr)}</td>
                <td className="px-3 py-3 tabular-nums">
                  {s.exact.answered} of {s.exact.questions}
                </td>
                <td className="px-3 py-3 tabular-nums">
                  {s.meaning.answered} of {s.meaning.questions}
                </td>
                <td className="px-5 py-3 text-right tabular-nums">{Math.round(s.medianMs)} ms</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function QuestionDetails(props: { question: EvaluationQuestion; k: number }) {
  const { question, k } = props;
  return (
    <div className="space-y-4 bg-cream/60 px-5 py-4 text-sm">
      <div>
        <div className="text-xs font-medium text-muted">Passages that answer (they contain one of these quotes)</div>
        <ul className="mt-1 space-y-1">
          {question.answers.map((quote) => {
            const missing = question.unmatched.includes(quote);
            return (
              <li key={quote} className={missing ? "text-terracotta" : ""}>
                “{quote}”{missing && " (not found in any passage)"}
              </li>
            );
          })}
        </ul>
        <div className="mt-1 text-xs text-muted">
          {question.expected.map((p) => `#${p.chunkIndex}`).join(", ") || "None"}
          {question.expected[0]?.filename && ` in ${question.expected[0].filename}`}
        </div>
      </div>

      {question.results && (
        <div className="grid gap-4 md:grid-cols-3">
          {MODES.map(({ mode, label }) => (
            <div key={mode}>
              <div className="text-xs font-medium text-muted">
                {label}: top {k}
              </div>
              <ol className="mt-1 space-y-1.5">
                {question.results![mode].top.map((p, i) => (
                  <li key={`${p.chunkIndex}-${i}`} className="flex gap-2">
                    <span className="w-4 shrink-0 text-right tabular-nums text-muted">{i + 1}</span>
                    <span className="min-w-0">
                      <span className={`inline-flex items-center gap-1 ${p.relevant ? "font-medium text-forest" : ""}`}>
                        {p.relevant && <Check size={13} aria-label="Answers the question" />}#{p.chunkIndex}
                      </span>{" "}
                      <span className="line-clamp-2 text-xs text-muted">{p.preview}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function QuestionRow(props: { question: EvaluationQuestion; k: number }) {
  const { question, k } = props;
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="border-b border-line">
        <td className="px-5 py-2.5">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="flex w-full items-start gap-2 text-left hover:text-forest"
          >
            <ChevronDown size={15} className={`mt-0.5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
            <span>{question.question}</span>
          </button>
        </td>
        <td className="px-3 py-2.5 text-xs text-muted">{question.kind === "exact" ? "Exact" : "Meaning"}</td>
        {MODES.map(({ mode, label }) => {
          const rank = question.results ? question.results[mode].firstRank : null;
          return (
            <td key={mode} className="px-1.5 py-1.5 text-center">
              {question.results ? (
                <span
                  title={rankTitle(label, rank, k)}
                  className={`inline-flex h-7 w-10 items-center justify-center rounded-md text-xs font-medium tabular-nums ${rankCell(rank)}`}
                >
                  {rank ?? "–"}
                </span>
              ) : (
                <span className="text-xs text-muted" title="Skipped: no passage contains its quotes">
                  skipped
                </span>
              )}
            </td>
          );
        })}
      </tr>
      {open && (
        <tr className="border-b border-line">
          <td colSpan={2 + MODES.length} className="p-0">
            <QuestionDetails question={question} k={k} />
          </td>
        </tr>
      )}
    </>
  );
}

function QuestionsTable(props: { result: EvaluationResult }) {
  const { questions, k } = props.result;
  const [filter, setFilter] = useState<Filter>("all");
  const missedByHybrid = (q: EvaluationQuestion) => q.results !== null && q.results.hybrid.firstRank === null;
  const filters: { id: Filter; label: string; keep: (q: EvaluationQuestion) => boolean }[] = [
    { id: "all", label: "All", keep: () => true },
    { id: "missed", label: "Missed by hybrid", keep: missedByHybrid },
    { id: "exact", label: "Exact lookups", keep: (q) => q.kind === "exact" },
    { id: "meaning", label: "Meaning questions", keep: (q) => q.kind === "meaning" },
  ];
  const shown = questions.filter(filters.find((f) => f.id === filter)!.keep);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-sm font-semibold">Questions</h2>
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            aria-pressed={filter === f.id}
            className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
              filter === f.id ? "bg-forest text-cream" : "bg-white text-muted hover:text-forest"
            }`}
          >
            {f.label} <span className="tabular-nums">{questions.filter(f.keep).length}</span>
          </button>
        ))}
        <span className="ml-auto flex items-center gap-1.5 text-xs text-muted" aria-hidden="true">
          Rank of the first passage that answers:
          <span className={`rounded px-1.5 py-0.5 ${rankCell(1)}`}>1</span>
          <span className={`rounded px-1.5 py-0.5 ${rankCell(2)}`}>2–3</span>
          {k > 3 && <span className={`rounded px-1.5 py-0.5 ${rankCell(4)}`}>4–{k}</span>}
          <span className={`px-1 ${rankCell(null)}`}>– not in top {k}</span>
        </span>
      </div>

      <div className="overflow-x-auto rounded-xl bg-white">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr className="border-b border-line">
              <th className="px-5 py-3 font-medium">Question</th>
              <th className="px-3 py-3 font-medium">Kind</th>
              {MODES.map(({ mode, label }) => (
                <th key={mode} className="w-24 px-1.5 py-3 text-center font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((q) => (
              <QuestionRow key={q.id} question={q} k={k} />
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={2 + MODES.length} className="px-5 py-6 text-center text-sm text-muted">
                  No questions here.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Results(props: { result: EvaluationResult }) {
  const { result } = props;
  const hybrid = result.summary.hybrid;
  return (
    <div className="space-y-6">
      {(result.unmatchedQuotes.length > 0 || result.skipped > 0) && (
        <div className="rounded-md border border-gold/40 bg-gold-light/60 px-4 py-3 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle size={16} className="shrink-0" />
            {result.unmatchedQuotes.length} {result.unmatchedQuotes.length === 1 ? "quote" : "quotes"} not found in any passage
            {result.skipped > 0 && `, ${result.skipped} ${result.skipped === 1 ? "question" : "questions"} skipped`}
          </div>
          <ul className="mt-2 space-y-0.5 text-muted">
            {result.unmatchedQuotes.map((u) => (
              <li key={`${u.questionId}-${u.quote}`}>
                {u.questionId}: “{u.quote}”
              </li>
            ))}
          </ul>
        </div>
      )}

      <section>
        <h2 className="mb-3 text-sm font-semibold">Hybrid search, the one the Ask page uses</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatTile
            label={`Answered in the top ${result.k}`}
            value={`${hybrid.all.answered} of ${hybrid.all.questions}`}
            detail="A passage that answers is in the results"
          />
          <StatTile label={`Recall@${result.k}`} value={ratio(hybrid.all.recall)} detail="Share of the answering passages found" />
          <StatTile label={`MRR@${result.k}`} value={ratio(hybrid.all.mrr)} detail="1 if the first result answers, ½ if the second…" />
          <StatTile label="Median search time" value={`${Math.round(hybrid.medianMs)} ms`} detail="On this machine, during the run" />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Each search on its own</h2>
        <ComparisonTable result={result} />
        <p className="text-xs text-muted">
          Exact lookups ask for a name, number or code that's in the documents. Meaning questions use different words
          from the documents. MRR counts 0 for a question with no answering passage in the top {result.k}.
        </p>
      </section>

      <QuestionsTable result={result} />

      <p className="text-xs text-muted">
        {result.questions.length} questions × 3 searches over {result.passages.toLocaleString()} passages, in{" "}
        {(result.tookMs / 1000).toFixed(1)} s · {new Date(result.ranAt).toLocaleString()}
      </p>
    </div>
  );
}

function EvaluationPage() {
  const [sets, setSets] = useState<TestSetInfo[]>([]);
  const [setId, setSetId] = useState("");
  const [k, setK] = useState(5);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<EvaluationResult | null>(null);
  const [error, setError] = useState("");
  const [runs, setRuns] = useState<EvaluationRun[]>([]);

  // The selected test set's past runs. State is only set once the response arrives
  const loadRuns = useCallback(
    () =>
      setId
        ? fetch(`${API_URL}/api/evaluation/runs?testSet=${encodeURIComponent(setId)}`)
            .then((res) => (res.ok ? res.json() : Promise.reject()))
            .then(setRuns)
            .catch(() => setRuns([]))
        : Promise.resolve(),
    [setId]
  );

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    fetch(`${API_URL}/api/evaluation/test-sets`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((rows: TestSetInfo[]) => {
        setSets(rows);
        const usable = rows.find((r) => !r.error);
        if (usable) setSetId(usable.id);
      })
      .catch(() => setError("Failed to reach API"));
  }, []);

  const selected = sets.find((s) => s.id === setId);

  const run = async () => {
    setRunning(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/evaluation/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ testSet: setId, k }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Evaluation failed");
        return;
      }
      setResult(data);
      loadRuns();
    } catch {
      setError("Failed to reach API");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Evaluation</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          How often search finds the passage that answers a question, on a test set of questions with known answers.
          Run it after changing chunking, the embedding model or the search settings, to see whether retrieval got
          better or worse.
        </p>
      </div>

      <section className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-5">
        <label className="flex flex-col gap-1 text-xs text-muted">
          Test set
          <select
            value={setId}
            onChange={(e) => setSetId(e.target.value)}
            className="min-w-56 rounded-md border border-line bg-white px-2.5 py-1.5 text-sm text-ink"
          >
            {sets.length === 0 && <option value="">No test sets in eval/</option>}
            {sets.map((s) => (
              <option key={s.id} value={s.id} disabled={s.error !== null}>
                {s.name} ({s.error ? "can't be read" : `${s.questions} questions`})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Results per question (k)
          <select
            value={k}
            onChange={(e) => setK(Number(e.target.value))}
            className="rounded-md border border-line bg-white px-2.5 py-1.5 text-sm text-ink"
          >
            {K_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={run}
          disabled={running || !selected || selected.error !== null}
          className="inline-flex items-center gap-2 rounded-md bg-forest px-4 py-2 text-sm font-medium text-cream hover:bg-forest-dark disabled:cursor-not-allowed disabled:opacity-50"
        >
          {running ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
          {running ? "Running…" : "Run evaluation"}
        </button>
        {selected?.description && <p className="w-full text-xs text-muted">{selected.description}</p>}
        {sets.filter((s) => s.error).map((s) => (
          <p key={s.id} className="w-full text-xs text-terracotta">
            {s.error}
          </p>
        ))}
      </section>

      {error && (
        <div className="flex items-center gap-2 rounded-md border border-terracotta/30 bg-terracotta/5 px-3 py-2 text-sm text-terracotta">
          <AlertCircle size={16} className="shrink-0" />
          <span>{error}</span>
          <button type="button" onClick={() => setError("")} aria-label="Dismiss" title="Dismiss" className="ml-auto rounded p-1 hover:bg-terracotta/10">
            <X size={14} />
          </button>
        </div>
      )}

      {result ? (
        // A new run keeps the previous results on screen, dimmed, instead of a blank page
        <div className={running ? "pointer-events-none opacity-50 transition-opacity" : "transition-opacity"}>
          <Results result={result} />
        </div>
      ) : (
        <section className="rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm text-muted">
          {running
            ? `Asking ${selected?.questions ?? ""} questions with each of the 3 searches…`
            : "Each question goes through hybrid search, meaning only and keywords only, and is checked against the passages that answer it."}
        </section>
      )}

      <RunHistory runs={runs} latestId={result?.runId ?? null} />
    </div>
  );
}

export default EvaluationPage;
