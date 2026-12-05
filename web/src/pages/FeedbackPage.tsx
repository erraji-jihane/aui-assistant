import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, FileQuestion, ListPlus, Loader2, MessageSquare, RotateCcw, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { API_URL, pageLabel, type FeedbackItem, type FeedbackList, type FeedbackStatus } from "../lib/api";
import StatTile from "../components/StatTile";
import AddToTestSet, { type AddedQuestion } from "../components/AddToTestSet";

type View = "review" | "missing" | "added" | "dismissed" | "helpful" | "all";
type Summary = FeedbackList["summary"];

const VIEWS: { view: View; label: string; query: string; count: (s: Summary) => number; empty: string }[] = [
  {
    view: "review",
    label: "To review",
    query: "helpful=false&status=OPEN",
    count: (s) => s.toReview,
    empty: "Nothing to review. When a student says an answer didn't help, it shows up here.",
  },
  {
    view: "missing",
    label: "Missing from the documents",
    query: "status=MISSING",
    count: (s) => s.missing,
    empty: "No question has been marked as missing from the documents.",
  },
  { view: "added", label: "Added to a test set", query: "status=ADDED", count: (s) => s.added, empty: "No question has been added to a test set yet." },
  { view: "dismissed", label: "Dismissed", query: "status=DISMISSED", count: (s) => s.dismissed, empty: "Nothing dismissed." },
  { view: "helpful", label: "Helpful", query: "helpful=true", count: (s) => s.helpful, empty: "No answer has been marked helpful yet." },
  { view: "all", label: "All", query: "", count: (s) => s.total, empty: "No feedback yet. Students can rate each answer on the Ask page." },
];

// "just now", "5 min ago", "3 h ago", then the date
function timeAgo(iso: string) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function ActionButton(props: { onClick: () => void; disabled: boolean; icon: ReactNode; label: string; primary?: boolean }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm disabled:opacity-50 ${
        props.primary ? "bg-forest font-medium text-cream hover:bg-forest-dark" : "bg-cream text-ink hover:bg-forest-light hover:text-forest"
      }`}
    >
      {props.icon}
      {props.label}
    </button>
  );
}

function StatusLine(props: { item: FeedbackItem }) {
  const { item } = props;
  if (item.status === "ADDED") {
    return (
      <p className="text-sm text-forest">
        Added to <span className="font-medium">{item.testSet}</span> as “{item.questionId}”
      </p>
    );
  }
  if (item.status === "MISSING") return <p className="text-sm text-muted">Marked as missing from the documents</p>;
  if (item.status === "DISMISSED") return <p className="text-sm text-muted">Dismissed</p>;
  return null;
}

function FeedbackCard(props: {
  item: FeedbackItem;
  busy: boolean;
  onReview: (status: FeedbackStatus) => void;
  onAdded: (added: AddedQuestion, testSetName: string) => void;
}) {
  const { item, busy, onReview, onAdded } = props;
  const [answerOpen, setAnswerOpen] = useState(false);
  const [adding, setAdding] = useState(false);

  return (
    <li className="space-y-3 rounded-xl bg-white p-5">
      <div className="flex items-start gap-3">
        <span
          className={`mt-0.5 shrink-0 ${item.helpful ? "text-forest" : "text-terracotta"}`}
          title={item.helpful ? "The student found it helpful" : "The student found it unhelpful"}
        >
          {item.helpful ? <ThumbsUp size={16} /> : <ThumbsDown size={16} />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">{item.question}</p>
          {item.searchQuery !== item.question && (
            <p className="mt-0.5 text-xs text-muted">
              Searched for: <span className="text-ink">{item.searchQuery}</span>
            </p>
          )}
        </div>
        <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString()} className="shrink-0 text-xs text-muted">
          {timeAgo(item.createdAt)}
        </time>
      </div>

      {item.comment && (
        <p className="flex items-start gap-2 rounded-lg bg-gold-light/60 px-3 py-2 text-sm">
          <MessageSquare size={15} className="mt-0.5 shrink-0 text-gold" />
          <span className="break-words">
            <span className="text-muted">Looking for: </span>
            {item.comment}
          </span>
        </p>
      )}

      <div className="text-sm">
        <span className="text-muted">{item.sources.length > 0 ? "Sources shown: " : "No sources were shown"}</span>
        <span className="inline-flex flex-wrap gap-1.5 align-middle">
          {item.sources.map((source, i) => (
            <a
              key={`${source.documentId}-${source.chunkIndex}-${i}`}
              href={`#/inspect/${source.documentId}`}
              className="rounded-md bg-cream px-2 py-0.5 text-xs text-ink hover:bg-forest-light hover:text-forest"
              title={source.filename}
            >
              {i + 1}. {pageLabel(source) ?? source.filename} · #{source.chunkIndex}
            </a>
          ))}
        </span>
      </div>

      {item.answer ? (
        <div className="text-sm">
          <button
            type="button"
            onClick={() => setAnswerOpen(!answerOpen)}
            aria-expanded={answerOpen}
            className="inline-flex items-center gap-1 text-muted hover:text-forest"
          >
            <ChevronDown size={15} className={`transition-transform ${answerOpen ? "rotate-180" : ""}`} />
            {answerOpen ? "Hide the answer" : "Show the answer"}
          </button>
          {answerOpen && <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-cream px-3 py-2 leading-relaxed">{item.answer}</p>}
        </div>
      ) : (
        <p className="text-xs text-muted">No written answer: the student saw the passages only</p>
      )}

      <StatusLine item={item} />

      {item.status === "OPEN" && adding && (
        <AddToTestSet
          item={item}
          onAdded={(added, testSetName) => {
            setAdding(false);
            onAdded(added, testSetName);
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      {/* A helpful answer can join a test set too, so the evaluation notices if it stops being found */}
      {item.status === "OPEN" && !adding && (
        <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          <ActionButton onClick={() => setAdding(true)} disabled={busy} icon={<ListPlus size={15} />} label="Add to test set" primary />
          {!item.helpful && (
            <>
              <ActionButton
                onClick={() => onReview("MISSING")}
                disabled={busy}
                icon={<FileQuestion size={15} />}
                label="Missing from the documents"
              />
              <ActionButton onClick={() => onReview("DISMISSED")} disabled={busy} icon={<X size={15} />} label="Dismiss" />
            </>
          )}
        </div>
      )}
      {(item.status === "MISSING" || item.status === "DISMISSED") && (
        <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          <ActionButton onClick={() => onReview("OPEN")} disabled={busy} icon={<RotateCcw size={15} />} label="Reopen" />
        </div>
      )}
    </li>
  );
}

function FeedbackPage() {
  const [view, setView] = useState<View>("review");
  const [list, setList] = useState<FeedbackList | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const current = VIEWS.find((v) => v.view === view)!;

  // State is only set once the response arrives, so the effect below can call it
  const load = useCallback(
    () =>
      fetch(`${API_URL}/api/feedback?${current.query}`)
        .then((res) => (res.ok ? res.json() : Promise.reject()))
        .then((data: FeedbackList) => {
          setList(data);
          setError("");
        })
        .catch(() => setError("Failed to reach API"))
        .finally(() => setLoading(false)),
    [current.query]
  );

  // Loads when the page opens and whenever the view changes
  useEffect(() => {
    load();
  }, [load]);

  const changeView = (next: View) => {
    if (next === view) return;
    setLoading(true);
    setView(next);
  };

  const review = async (id: string, status: FeedbackStatus) => {
    setBusyId(id);
    try {
      const res = await fetch(`${API_URL}/api/feedback/${id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error || "Couldn't save the review");
      }
      await load();
    } catch {
      setError("Failed to reach API");
    } finally {
      setBusyId(null);
    }
  };

  const added = ({ question, matches }: AddedQuestion, testSetName: string) => {
    const pages = [...new Set(matches.map((m) => pageLabel(m) ?? `#${m.chunkIndex}`))].join(", ");
    setNotice(
      `Added “${question.id}” to ${testSetName}. Its quotes are in ${matches.length} ${matches.length === 1 ? "passage" : "passages"} (${pages}). The next evaluation run scores it.`
    );
    load();
  };

  const summary = list?.summary;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Feedback</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          What students said about their answers. Review the unhelpful ones: add the question to a test set so the
          evaluation keeps checking it, or mark it as missing from the documents so you know what to upload next.
        </p>
      </div>

      {summary && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatTile label="To review" value={String(summary.toReview)} detail="Unhelpful answers nobody has looked at" />
          <StatTile
            label="Found helpful"
            value={summary.total === 0 ? "–" : `${Math.round((summary.helpful / summary.total) * 100)}%`}
            detail={`${summary.helpful} of ${summary.total} rated answers`}
          />
          <StatTile label="Added to a test set" value={String(summary.added)} detail="Now checked by every evaluation" />
          <StatTile label="Missing from the documents" value={String(summary.missing)} detail="No document answers them yet" />
        </div>
      )}

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Which feedback to show">
        {VIEWS.map((v) => (
          <button
            key={v.view}
            type="button"
            role="tab"
            aria-selected={view === v.view}
            onClick={() => changeView(v.view)}
            className={`rounded-md px-3 py-1.5 text-sm ${view === v.view ? "bg-forest text-cream" : "bg-white text-muted hover:text-forest"}`}
          >
            {v.label}
            {summary && <span className="ml-1.5 tabular-nums opacity-80">{v.count(summary)}</span>}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-md border border-terracotta/30 bg-terracotta/5 px-3 py-2 text-sm text-terracotta">
          <AlertCircle size={16} className="shrink-0" />
          <span>{error}</span>
          <button type="button" onClick={() => setError("")} aria-label="Dismiss" title="Dismiss" className="ml-auto rounded p-1 hover:bg-terracotta/10">
            <X size={14} />
          </button>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 rounded-md border border-forest/20 bg-forest-light px-3 py-2 text-sm text-forest">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice("")} aria-label="Dismiss" title="Dismiss" className="ml-auto rounded p-1 hover:bg-forest/10">
            <X size={14} />
          </button>
        </div>
      )}

      {list === null ? (
        loading && (
          <p className="flex items-center gap-2 text-sm text-muted" role="status">
            <Loader2 size={15} className="animate-spin" /> Loading feedback
          </p>
        )
      ) : list.items.length === 0 ? (
        <section className="rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm text-muted">{current.empty}</section>
      ) : (
        <ol className={`space-y-3 ${loading ? "opacity-60 transition-opacity" : "transition-opacity"}`}>
          {list.items.map((item) => (
            <FeedbackCard
              key={item.id}
              item={item}
              busy={busyId === item.id}
              onReview={(status) => review(item.id, status)}
              onAdded={added}
            />
          ))}
        </ol>
      )}
    </div>
  );
}

export default FeedbackPage;
