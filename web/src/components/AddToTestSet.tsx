import { useEffect, useState, type FormEvent } from "react";
import { Check, Loader2, Plus, Search, TextQuote, X } from "lucide-react";
import { API_URL, pageLabel, type FeedbackItem, type SearchResult, type TestSetInfo } from "../lib/api";

// Shorter quotes survive re-chunking: chunks overlap by 20 words, so one this short always fits whole
const SAFE_QUOTE_WORDS = 20;
const RESULTS = 10;

export type AddedQuestion = {
  question: { id: string; question: string; kind: "exact" | "meaning"; answers: string[] };
  matches: { filename: string; chunkIndex: number; pageStart: number | null; pageEnd: number | null }[];
};

// The same matching as the evaluation (api/src/services/evaluationMetrics.ts): case, accents and
// punctuation ignored, whole words only
function normalize(text: string) {
  return ` ${text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

// Turns a question from feedback into a test set question. The admin finds the passages that answer
// it and copies a short quote from each: the evaluation then counts a passage as answering when it
// contains a quote, whatever the chunking
function AddToTestSet(props: { item: FeedbackItem; onAdded: (added: AddedQuestion, testSetName: string) => void; onCancel: () => void }) {
  const { item, onAdded, onCancel } = props;
  const [sets, setSets] = useState<TestSetInfo[]>([]);
  const [setId, setSetId] = useState("");
  const [question, setQuestion] = useState(item.searchQuery);
  const [kind, setKind] = useState<"exact" | "meaning">("meaning");
  const [searchText, setSearchText] = useState(item.searchQuery);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [quotes, setQuotes] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [selection, setSelection] = useState("");
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const search = async (text: string) => {
    if (!text.trim()) return;
    setSearching(true);
    try {
      const res = await fetch(`${API_URL}/api/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: text, k: RESULTS }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setResults(body.results);
    } catch (err) {
      setError((err as Error).message || "Search failed");
    } finally {
      setSearching(false);
    }
  };

  // The test sets, and a first search for the question as it was searched
  useEffect(() => {
    fetch(`${API_URL}/api/evaluation/test-sets`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((rows: TestSetInfo[]) => {
        setSets(rows);
        const usable = rows.find((r) => !r.error);
        if (usable) setSetId(usable.id);
      })
      .catch(() => setError("Failed to load the test sets"));
    fetch(`${API_URL}/api/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: item.searchQuery, k: RESULTS }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((body) => setResults(body.results))
      .catch(() => setError("Search failed. Is the ML service running?"));
  }, [item.searchQuery]);

  const addQuote = (raw: string) => {
    const quote = raw.replace(/\s+/g, " ").trim();
    if (!quote || quotes.some((q) => normalize(q) === normalize(quote))) return;
    setQuotes([...quotes, quote]);
    setUnmatched([]);
  };

  // The text selected inside the passages, offered as a quote
  const readSelection = () => setSelection(window.getSelection()?.toString().replace(/\s+/g, " ").trim() ?? "");

  const covered = (content: string) => quotes.some((q) => normalize(content).includes(normalize(q)));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    setUnmatched([]);
    try {
      const res = await fetch(`${API_URL}/api/evaluation/test-sets/${setId}/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, kind, answers: quotes, feedbackId: item.id }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error || "Couldn't add the question");
        setUnmatched(body.unmatched ?? []);
        return;
      }
      onAdded(body, sets.find((s) => s.id === setId)?.name ?? setId);
    } catch {
      setError("Failed to reach API");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-4 rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs text-muted">
          Question, as it will be asked in the test set
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={300}
            className="rounded-md border border-line bg-white px-2.5 py-1.5 text-sm text-ink"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Test set
          <select value={setId} onChange={(e) => setSetId(e.target.value)} className="rounded-md border border-line bg-white px-2.5 py-1.5 text-sm text-ink">
            {sets.map((s) => (
              <option key={s.id} value={s.id} disabled={s.error !== null}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <legend className="mb-1 text-xs text-muted">Kind</legend>
        <label className="inline-flex items-center gap-1.5">
          <input type="radio" name={`kind-${item.id}`} checked={kind === "exact"} onChange={() => setKind("exact")} />
          Exact lookup: a name, number or code from the documents
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input type="radio" name={`kind-${item.id}`} checked={kind === "meaning"} onChange={() => setKind("meaning")} />
          Meaning: asked in other words than the documents
        </label>
      </fieldset>

      <div className="space-y-2">
        <div className="text-xs text-muted">
          Find every passage that answers it, select a short phrase in each, and add it as a quote
        </div>
        <div className="flex gap-2">
          <input
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                search(searchText);
              }
            }}
            aria-label="Search the documents"
            className="min-w-0 flex-1 rounded-md border border-line bg-white px-2.5 py-1.5 text-sm"
          />
          <button
            type="button"
            onClick={() => search(searchText)}
            disabled={searching || !searchText.trim()}
            className="inline-flex items-center gap-1.5 rounded-md bg-cream px-3 py-1.5 text-sm hover:bg-forest-light hover:text-forest disabled:opacity-50"
          >
            {searching ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
            Search
          </button>
        </div>

        <div className="flex min-h-9 flex-wrap items-center gap-2 rounded-md bg-forest-light/60 px-3 py-1.5 text-sm">
          {selection ? (
            <>
              <span className="min-w-0 flex-1 truncate">
                Selected: <span className="text-ink">“{selection}”</span>
                {wordCount(selection) > SAFE_QUOTE_WORDS && <span className="text-muted"> · {wordCount(selection)} words, shorter is safer</span>}
              </span>
              <button
                type="button"
                onClick={() => {
                  addQuote(selection);
                  setSelection("");
                  window.getSelection()?.removeAllRanges();
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-forest px-2.5 py-1 text-xs font-medium text-cream hover:bg-forest-dark"
              >
                <TextQuote size={14} /> Add as a quote
              </button>
            </>
          ) : (
            <span className="text-muted">Select a phrase in a passage below to quote it</span>
          )}
        </div>

        {results === null ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Loader2 size={15} className="animate-spin" /> Searching
          </p>
        ) : results.length === 0 ? (
          <p className="text-sm text-muted">No passages found</p>
        ) : (
          <ol className="max-h-96 space-y-2 overflow-y-auto pr-1" onMouseUp={readSelection} onKeyUp={readSelection}>
            {results.map((r, i) => {
              const hasQuote = covered(r.content);
              return (
                <li key={r.chunkId} className={`rounded-lg px-3 py-2 text-sm ${hasQuote ? "bg-forest-light" : "bg-cream"}`}>
                  <div className="mb-1 flex items-center gap-2 text-xs text-muted">
                    <span className="tabular-nums">{i + 1}</span>
                    <span className="truncate" title={r.filename}>
                      {r.filename}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {pageLabel(r) ?? ""} · #{r.chunkIndex}
                    </span>
                    {hasQuote && (
                      <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-forest">
                        <Check size={13} /> has a quote
                      </span>
                    )}
                  </div>
                  <p className="break-words leading-relaxed">{r.content}</p>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-xs text-muted">Quotes ({quotes.length})</div>
        {quotes.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {quotes.map((q) => (
              <li
                key={q}
                className={`inline-flex max-w-full items-center gap-1 rounded-md px-2 py-1 text-xs ${
                  unmatched.includes(q) ? "bg-terracotta/10 text-terracotta" : "bg-cream text-ink"
                }`}
                title={unmatched.includes(q) ? "Not found in any passage" : undefined}
              >
                <span className="break-words">“{q}”</span>
                <button
                  type="button"
                  onClick={() => setQuotes(quotes.filter((x) => x !== q))}
                  aria-label={`Remove the quote ${q}`}
                  className="shrink-0 rounded p-0.5 hover:bg-black/5"
                >
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2">
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addQuote(typed);
                setTyped("");
              }
            }}
            placeholder="Or type a quote"
            aria-label="Type a quote"
            className="min-w-0 flex-1 rounded-md border border-line bg-white px-2.5 py-1.5 text-sm"
          />
          <button
            type="button"
            onClick={() => {
              addQuote(typed);
              setTyped("");
            }}
            disabled={!typed.trim()}
            className="inline-flex items-center gap-1 rounded-md bg-cream px-3 py-1.5 text-sm hover:bg-forest-light hover:text-forest disabled:opacity-50"
          >
            <Plus size={15} /> Add
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-terracotta">{error}</p>}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-md px-3 py-1.5 text-sm text-muted hover:text-ink">
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || !setId || !question.trim() || quotes.length === 0}
          className="inline-flex items-center gap-1.5 rounded-md bg-forest px-4 py-1.5 text-sm font-medium text-cream hover:bg-forest-dark disabled:opacity-50"
        >
          {saving && <Loader2 size={15} className="animate-spin" />}
          Add to test set
        </button>
      </div>
    </form>
  );
}

export default AddToTestSet;
