import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from "react";
import { flushSync } from "react-dom";
import {
  AlertCircle,
  ArrowRight,
  BedDouble,
  Binary,
  BookOpen,
  Car,
  ChevronDown,
  CornerDownRight,
  Hash,
  Loader2,
  Merge,
  MessageSquarePlus,
  Phone,
  Scissors,
  Search,
  ShieldCheck,
  TextSearch,
  Wallet,
} from "lucide-react";
import {
  API_URL,
  type Answer,
  type AskResponse,
  type HistoryTurn,
  type SearchResponse,
  type SearchResult,
} from "../lib/api";
import { VectorStrip } from "../components/charts";
import { Pipeline, type PipelineStep } from "../components/Pipeline";

// Starter questions by topic, for a first-time visitor. All of them are in the test set, and search ranks
// a passage that answers them first or second
const TOPICS = [
  { icon: <Phone size={16} />, title: "Contacts", questions: ["What is the library's phone number?", "How do I call ITS?"] },
  { icon: <Wallet size={16} />, title: "Fees", questions: ["How do I pay my tuition fees?", "How much is the damage deposit?"] },
  { icon: <BedDouble size={16} />, title: "Housing", questions: ["Can I keep a cat in my dorm room?", "Where can I wash my clothes?"] },
  { icon: <Car size={16} />, title: "Getting around", questions: ["Can I have a car on campus?", "Is there a bus to get to and from campus?"] },
  { icon: <ShieldCheck size={16} />, title: "Rules and safety", questions: ["What time do I have to be back on campus at night?", "What should I do if I think someone is following me?"] },
  { icon: <BookOpen size={16} />, title: "Academics", questions: ["What happens if I cheat on an exam?", "What is FYE 1101?"] },
];

// Earlier turns sent with a follow-up. The API keeps at most this many too
const HISTORY_TURNS = 6;
const STORAGE_KEY = "aui-assistant:conversation";

type ChatTurn = { question: string; data: AskResponse };

// The conversation lives in this tab's sessionStorage, so it survives opening a passage in the
// Inspector and coming back. Storage can be blocked or full, so every access is guarded
function loadTurns(): ChatTurn[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveTurns(turns: ChatTurn[]) {
  try {
    if (turns.length > 0) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(turns));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // The conversation still works, it just won't survive leaving the page
  }
}

function answerText(answer: Answer) {
  return answer.parts.map((part) => part.text).join("");
}

// Turns saved before the HNSW index have no `compared`: they compared with every passage
function meaningStep(p: SearchResponse["processing"]): PipelineStep {
  const step = { icon: <Binary size={18} />, title: "Meaning search" };
  if (p.compared === undefined) {
    return { ...step, result: `${p.indexed} compared`, text: `Its ${p.dims}-number vector against every passage's vector` };
  }
  if (p.parts > 1) {
    return { ...step, result: `${p.compared.toLocaleString()} compared`, text: `${p.parts} vectors, each walking the HNSW graph of ${p.indexed} passages` };
  }
  return { ...step, result: `${p.compared} of ${p.indexed}`, text: `Passages compared on the way through the HNSW graph` };
}

const COMBINED_TEXT = {
  hybrid: "Passages both searches chose come first, then the best of each",
  meaning: "Ranked by meaning only",
  keywords: "Ranked by keywords only",
};

function processingSteps(data: SearchResponse): PipelineStep[] {
  const { processing: p, results } = data;
  // Turns saved before keyword search existed have no keyword fields
  const terms = p.keywordTerms ?? [];
  return [
    {
      icon: <Hash size={18} />,
      title: "Tokens counted",
      result: `${p.tokens} of ${p.maxTokens}`,
      text: "The model reads a limited number of tokens at a time",
    },
    {
      icon: <Scissors size={18} />,
      title: "Chunking",
      result: p.chunked ? `${p.parts} parts` : "Not needed",
      text: p.chunked ? "Too long for the model, so it was split" : "It fits, so it stays in one piece",
    },
    meaningStep(p),
    {
      icon: <TextSearch size={18} />,
      title: "Keyword search",
      result: `${p.keywordMatches ?? 0} ${p.keywordMatches === 1 ? "match" : "matches"}`,
      text: terms.length > 0 ? `Passages with the words: ${terms.join(", ")}` : "No distinctive words to look for",
    },
    {
      icon: <Merge size={18} />,
      title: "Combined",
      result: `Top ${results.length}`,
      text: `${COMBINED_TEXT[p.mode ?? "meaning"]}, in ${p.tookMs} ms`,
    },
  ];
}

function QuestionBubble(props: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-forest px-4 py-2.5 text-[15px] leading-relaxed text-cream">
        {props.text}
      </p>
    </div>
  );
}

function AnswerCard(props: { answer: Answer; onCite: (passage: number) => void }) {
  const { answer } = props;
  return (
    <section className="rounded-xl bg-white p-6">
      <h2 className="mb-2 text-sm font-semibold text-muted">Answer</h2>
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed">
        {answer.parts.map((part, i) => (
          <span key={i}>
            {part.text}
            {[...new Set(part.citations.map((c) => c.passage))].map((passage) => (
              <button
                key={passage}
                type="button"
                onClick={() => props.onCite(passage)}
                title={part.citations.find((c) => c.passage === passage)?.quote}
                aria-label={`Source ${passage + 1}`}
                className="mx-0.5 rounded bg-forest-light px-1.5 text-xs font-medium tabular-nums text-forest hover:bg-forest hover:text-cream"
              >
                {passage + 1}
              </button>
            ))}
          </span>
        ))}
      </p>
      {answer.truncated && <p className="mt-2 text-xs text-muted">This answer was cut off at the length limit.</p>}
    </section>
  );
}

// Where each search ranked the passage. Missing on turns saved before keyword search existed
function FoundBy(props: { ranks?: SearchResult["ranks"] }) {
  const { ranks } = props;
  if (!ranks) return null;
  const found = [
    { rank: ranks.meaning, label: "Meaning", title: "Rank in the search by meaning (embeddings)" },
    { rank: ranks.keywords, label: "Keywords", title: "Rank in the search by keywords (BM25)" },
  ].filter((search) => search.rank !== null);
  return (
    <span className="hidden shrink-0 gap-2 text-xs text-muted sm:flex">
      {found.map((search) => (
        <span key={search.label} title={search.title}>
          {search.label} <span className="tabular-nums">#{search.rank}</span>
        </span>
      ))}
    </span>
  );
}

// "p. 22" or "pp. 22–23", so a student can find the passage in the PDF itself
function pageLabel(result: SearchResult) {
  const { pageStart, pageEnd } = result;
  if (pageStart == null || pageEnd == null) return null;
  return pageStart === pageEnd ? `p. ${pageStart}` : `pp. ${pageStart}–${pageEnd}`;
}

function ResultCard(props: { result: SearchResult; rank: number; anchor: string }) {
  const { result } = props;
  const [open, setOpen] = useState(false);
  const pages = pageLabel(result);
  return (
    <li id={props.anchor} className="scroll-mt-4 rounded-xl bg-white p-5">
      <div className="flex items-center gap-3 text-sm">
        <span className="tabular-nums text-muted">{props.rank}</span>
        <span className="min-w-0 flex-1 truncate" title={pages ? `${result.filename}, ${pages}` : result.filename}>
          <span className="font-medium">{result.filename}</span>
          {pages && <span className="ml-2 tabular-nums text-muted">{pages}</span>}
        </span>
        <FoundBy ranks={result.ranks} />
        <span className="shrink-0 rounded-md bg-forest-light px-2 py-0.5 text-xs tabular-nums text-forest" title="Cosine similarity, from 0 (unrelated) to 1 (identical)">
          {result.score.toFixed(2)}
        </span>
      </div>
      <p className={`mt-3 break-words text-sm leading-relaxed ${open ? "" : "line-clamp-3"}`}>{result.content}</p>
      <div className="mt-3 flex items-center justify-between text-sm">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="inline-flex items-center gap-1 text-muted hover:text-forest"
        >
          <ChevronDown size={15} className={`transition-transform ${open ? "rotate-180" : ""}`} />
          {open ? "Show less" : "Show all"}
        </button>
        <a href={`#/inspect/${result.documentId}`} className="inline-flex items-center gap-1 text-forest hover:underline">
          Passage #{result.chunkIndex}
          <ArrowRight size={14} />
        </a>
      </div>
    </li>
  );
}

function Toggle(props: { open: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-expanded={props.open}
      className="inline-flex items-center gap-1 text-muted hover:text-forest"
    >
      <ChevronDown size={15} className={`transition-transform ${props.open ? "rotate-180" : ""}`} />
      {props.label}
    </button>
  );
}

function TurnView({ turn, index, latest, ref }: { turn: ChatTurn; index: number; latest: boolean; ref?: Ref<HTMLLIElement> }) {
  const { data } = turn;
  // Sources stay open on the latest turn and fold away when a newer one arrives, unless toggled by hand
  const [sourcesToggle, setSourcesToggle] = useState<boolean | null>(null);
  const sourcesOpen = sourcesToggle ?? latest;
  const [detailsOpen, setDetailsOpen] = useState(false);

  const anchor = (rank: number) => `turn-${index}-passage-${rank}`;
  const showPassage = (rank: number) => {
    // The passage has to be on the page before it can be scrolled to
    flushSync(() => setSourcesToggle(true));
    document.getElementById(anchor(rank))?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <li ref={ref} className="scroll-mt-4 space-y-3">
      <QuestionBubble text={turn.question} />

      {data.searchQuery !== turn.question && (
        <p className="flex items-start gap-1.5 text-xs text-muted" title="A follow-up is rewritten with the conversation so it can be searched on its own">
          <CornerDownRight size={14} className="mt-px shrink-0" />
          <span>
            Searched for: <span className="text-ink">{data.searchQuery}</span>
          </span>
        </p>
      )}

      {data.answer && <AnswerCard answer={data.answer} onCite={(passage) => showPassage(passage + 1)} />}
      {data.answerError && (
        <div className="flex items-center gap-2 rounded-lg bg-gold-light/60 px-3 py-2 text-sm">
          <AlertCircle size={16} className="shrink-0 text-gold" /> {data.answerError}
        </div>
      )}

      {data.results.length > 0 && (
        <>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <Toggle
              open={sourcesOpen}
              onClick={() => setSourcesToggle(!sourcesOpen)}
              label={`${data.results.length} ${data.results.length === 1 ? "source" : "sources"}`}
            />
            <Toggle open={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)} label="How they were found" />
          </div>

          {detailsOpen && (
            <div className="space-y-3">
              <Pipeline layout="flow" steps={processingSteps(data)} />
              <section className="rounded-xl bg-white p-5">
                <div className="mb-2 text-sm font-medium">
                  {data.processing.chunked ? "The vector of its first part" : "Its vector"}
                </div>
                <VectorStrip
                  values={data.processing.embedding}
                  maxAbs={data.processing.embedding.reduce((max, v) => Math.max(max, Math.abs(v)), 0.01)}
                  label={`Vector of the searched text, ${data.processing.dims} numbers`}
                />
              </section>
            </div>
          )}

          {sourcesOpen && (
            <ol className="space-y-3">
              {data.results.map((result, i) => (
                <ResultCard key={result.chunkId} result={result} rank={i + 1} anchor={anchor(i + 1)} />
              ))}
            </ol>
          )}
        </>
      )}
    </li>
  );
}

function AskPage() {
  const [turns, setTurns] = useState<ChatTurn[]>(loadTurns);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  // The newest question: scrolled into view when it's asked and when its answer arrives
  const latestRef = useRef<HTMLLIElement>(null);

  useEffect(() => saveTurns(turns), [turns]);

  const scrollToLatest = () => latestRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });

  const ask = async (raw: string) => {
    const query = raw.trim();
    if (!query || pending !== null) return;

    // Turns without an answer add nothing the model could use
    const history: HistoryTurn[] = turns
      .flatMap((turn) => (turn.data.answer ? [{ question: turn.question, answer: answerText(turn.data.answer) }] : []))
      .slice(-HISTORY_TURNS);

    setText("");
    setError("");
    flushSync(() => setPending(query));
    scrollToLatest();

    try {
      const res = await fetch(`${API_URL}/api/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, history }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error || "Something went wrong");
        setText(query);
        return;
      }
      flushSync(() => {
        setPending(null);
        setTurns((prev) => [...prev, { question: query, data: body }]);
      });
      scrollToLatest();
    } catch {
      setError("Failed to reach API");
      setText(query);
    } finally {
      setPending(null);
    }
  };

  const startOver = () => {
    setTurns([]);
    setError("");
    setText("");
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    ask(text);
  };

  // Enter sends, Shift+Enter starts a new line
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      ask(text);
    }
  };

  const started = turns.length > 0 || pending !== null;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Ask</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Ask a question about AUI, then follow up in the same conversation. Answers come only from the official
            documents, and each number links to the passage it came from.
          </p>
        </div>
        {turns.length > 0 && (
          <button
            type="button"
            onClick={startOver}
            disabled={pending !== null}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm text-muted hover:text-forest disabled:opacity-50"
          >
            <MessageSquarePlus size={15} />
            New conversation
          </button>
        )}
      </div>

      {started && (
        <ol className="space-y-10" aria-label="Conversation">
          {turns.map((turn, i) => {
            const latest = i === turns.length - 1 && pending === null;
            return <TurnView key={i} turn={turn} index={i} latest={latest} ref={latest ? latestRef : undefined} />;
          })}
          {pending !== null && (
            <li ref={latestRef} className="scroll-mt-4 space-y-3">
              <QuestionBubble text={pending} />
              <p className="flex items-center gap-2 text-sm text-muted" role="status">
                <Loader2 size={15} className="animate-spin" />
                {turns.length > 0 ? "Reading the conversation and searching the documents" : "Searching the documents"}
              </p>
            </li>
          )}
        </ol>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg bg-terracotta/10 px-3 py-2 text-sm text-terracotta">
          <AlertCircle size={16} className="shrink-0" /> {error}
        </div>
      )}

      <form onSubmit={onSubmit} className="rounded-xl bg-white p-4">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={started ? 2 : 3}
          maxLength={5000}
          placeholder={started ? "Ask a follow-up question" : "Write your question"}
          aria-label="Your question"
          className="w-full resize-y bg-transparent text-sm leading-relaxed placeholder:text-muted/70 focus:outline-none"
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <span className="text-xs tabular-nums text-muted">{text.length.toLocaleString()} / 5,000</span>
          <button
            type="submit"
            disabled={!text.trim() || pending !== null}
            className="inline-flex items-center gap-2 rounded-lg bg-forest px-4 py-2 text-sm font-medium text-cream hover:bg-forest-dark disabled:opacity-50"
          >
            {pending !== null ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
            Ask
          </button>
        </div>
      </form>

      {!started && !error && (
        <section aria-label="Example questions" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {TOPICS.map((topic) => (
            <div key={topic.title} className="rounded-xl bg-white p-4">
              <div className="mb-2 flex items-center gap-2 text-sm font-medium text-forest">
                {topic.icon}
                {topic.title}
              </div>
              <ul className="space-y-1">
                {topic.questions.map((question) => (
                  <li key={question}>
                    <button
                      type="button"
                      onClick={() => ask(question)}
                      className="w-full rounded-md px-2 py-1 text-left text-sm text-muted hover:bg-forest-light hover:text-forest"
                    >
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

export default AskPage;
