import { Fragment, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { EvaluationRun } from "../lib/api";

type Changes = {
  found: string[]; // missed by hybrid before, found now
  lost: string[]; // found before, missed now
  moved: { id: string; from: number; to: number }[];
  added: string[]; // questions new to the test set
  removed: string[];
};

// Compares where hybrid search ranked each question in two runs
function compare(run: EvaluationRun, previous: EvaluationRun): Changes {
  const changes: Changes = { found: [], lost: [], moved: [], added: [], removed: [] };
  for (const [id, ranks] of Object.entries(run.ranks)) {
    const before = previous.ranks[id];
    if (!before) changes.added.push(id);
    else if (before.hybrid === null && ranks.hybrid !== null) changes.found.push(id);
    else if (before.hybrid !== null && ranks.hybrid === null) changes.lost.push(id);
    else if (before.hybrid !== null && ranks.hybrid !== null && before.hybrid !== ranks.hybrid) {
      changes.moved.push({ id, from: before.hybrid, to: ranks.hybrid });
    }
  }
  changes.removed = Object.keys(previous.ranks).filter((id) => !(id in run.ranks));
  return changes;
}

const changeCount = (c: Changes) => c.found.length + c.lost.length + c.moved.length + c.added.length + c.removed.length;

// "+0.03" or "−1", with the sign spelled out so a change doesn't rely on color alone
function Delta(props: { value: number; digits?: number }) {
  const { value, digits = 0 } = props;
  const shown = Math.abs(value).toFixed(digits);
  if (Number(shown) === 0) return null;
  return (
    <span className={`ml-1 text-xs tabular-nums ${value > 0 ? "text-forest" : "text-terracotta"}`}>
      {value > 0 ? "+" : "−"}
      {shown}
    </span>
  );
}

function ChangeList(props: { label: string; ids: string[] }) {
  if (props.ids.length === 0) return null;
  return (
    <div>
      <span className="text-muted">{props.label}: </span>
      {props.ids.join(", ")}
    </div>
  );
}

function RunDetails(props: { run: EvaluationRun; previous: EvaluationRun | null }) {
  const { run, previous } = props;
  const { config } = run;
  const changes = previous ? compare(run, previous) : null;
  return (
    <div className="space-y-2 text-sm">
      <div className="text-xs text-muted">
        Chunks of {config.chunkSize} words overlapping by {config.chunkOverlap} · fusion of each search's top k (RRF k = {config.rrfK},{" "}
        {config.candidates} candidates) · {run.passages.toLocaleString()} passages · {run.skipped} skipped ·{" "}
        {config.commit ? `code at ${config.commit}${config.uncommitted ? " with uncommitted changes" : ""}` : "code version unknown"} · took{" "}
        {(run.tookMs / 1000).toFixed(1)} s
      </div>
      {!changes ? (
        <p className="text-muted">The first run at k = {run.k}: nothing to compare with.</p>
      ) : changeCount(changes) === 0 ? (
        <p className="text-muted">Hybrid search ranked every question as in the previous run at k = {run.k}.</p>
      ) : (
        <div className="space-y-1">
          <div className="text-xs text-muted">Hybrid search, compared with the previous run at k = {run.k}:</div>
          <ChangeList label="Now found" ids={changes.found} />
          <ChangeList label="Now missed" ids={changes.lost} />
          <ChangeList label="Moved" ids={changes.moved.map((m) => `${m.id} (#${m.from} → #${m.to})`)} />
          <ChangeList label="New questions" ids={changes.added} />
          <ChangeList label="Removed questions" ids={changes.removed} />
        </div>
      )}
    </div>
  );
}

// Past runs of a test set, newest first. Each is compared with the run before it at the same k,
// so a change in the score can be traced to the questions behind it
function RunHistory(props: { runs: EvaluationRun[]; latestId: string | null }) {
  const { runs, latestId } = props;
  const [openId, setOpenId] = useState<string | null>(null);

  if (runs.length === 0) return null;

  // The previous run at the same k, or null for the first one
  const previousOf = (index: number) => runs.slice(index + 1).find((r) => r.k === runs[index].k) ?? null;

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">Run history</h2>
      <div className="overflow-x-auto rounded-xl bg-white">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="text-left text-xs text-muted">
            <tr className="border-b border-line">
              <th className="px-4 py-2.5 font-normal">When</th>
              <th className="px-3 py-2.5 font-normal">k</th>
              <th className="px-3 py-2.5 font-normal">Questions</th>
              <th className="px-3 py-2.5 font-normal">Hybrid: answered</th>
              <th className="px-3 py-2.5 font-normal">Recall@k</th>
              <th className="px-3 py-2.5 font-normal">MRR@k</th>
              <th className="px-3 py-2.5 font-normal">Meaning only</th>
              <th className="px-3 py-2.5 font-normal">Keywords only</th>
              <th className="px-4 py-2.5 font-normal">Code</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run, i) => {
              const previous = previousOf(i);
              const hybrid = run.summary.hybrid.all;
              const before = previous?.summary.hybrid.all;
              const open = openId === run.id;
              return (
                <Fragment key={run.id}>
                  <tr className={`border-b border-line last:border-0 ${run.id === latestId ? "bg-forest-light/50" : ""}`}>
                    <td className="px-4 py-2">
                      <button
                        type="button"
                        onClick={() => setOpenId(open ? null : run.id)}
                        aria-expanded={open}
                        className="inline-flex items-center gap-1 text-left hover:text-forest"
                      >
                        <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
                        {new Date(run.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </button>
                    </td>
                    <td className="px-3 py-2 tabular-nums">{run.k}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {run.scored}
                      {previous && <Delta value={run.scored - previous.scored} />}
                    </td>
                    <td className="px-3 py-2 tabular-nums">
                      {hybrid.answered} of {hybrid.questions}
                      {before && <Delta value={hybrid.answered - before.answered} />}
                    </td>
                    <td className="px-3 py-2 tabular-nums">
                      {hybrid.recall.toFixed(2)}
                      {before && <Delta value={hybrid.recall - before.recall} digits={2} />}
                    </td>
                    <td className="px-3 py-2 tabular-nums">
                      {hybrid.mrr.toFixed(2)}
                      {before && <Delta value={hybrid.mrr - before.mrr} digits={2} />}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-muted">{run.summary.meaning.all.answered}</td>
                    <td className="px-3 py-2 tabular-nums text-muted">{run.summary.keywords.all.answered}</td>
                    <td className="px-4 py-2 font-mono text-xs text-muted" title={run.config.uncommitted ? "With uncommitted changes" : undefined}>
                      {run.config.commit ?? "–"}
                      {run.config.uncommitted && "*"}
                    </td>
                  </tr>
                  {open && (
                    <tr className="border-b border-line last:border-0">
                      <td colSpan={9} className="bg-cream/50 px-4 py-3">
                        <RunDetails run={run} previous={previous} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">
        Changes are against the previous run at the same k. * marks code with uncommitted changes. A changed question count
        means questions were added to or removed from the test set.
      </p>
    </section>
  );
}

export default RunHistory;
