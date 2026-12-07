import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Check, FlaskConical, Loader2, X } from "lucide-react";
import { API_URL, type Study, type StudyConfig, type StudyGrid, type StudyMetric, type StudyResults, type TestSetInfo } from "../lib/api";
import StatTile from "../components/StatTile";
import XYChart, { type XYSeries } from "../components/XYChart";

// The values offered for each setting. Today's value is always included, as the baseline
const OPTIONS: { key: keyof StudyGrid; label: string; values: number[] }[] = [
  { key: "chunkSizes", label: "Chunk size (words)", values: [60, 80, 120, 160, 200, 240] },
  { key: "overlaps", label: "Overlap (words)", values: [0, 10, 20, 40, 60] },
  { key: "ks", label: "Results per question (k)", values: [1, 3, 5, 10, 20] },
  { key: "efSearches", label: "efSearch", values: [5, 10, 20, 50, 100, 200] },
];
const TODAY: Record<keyof StudyGrid, number> = { chunkSizes: 120, overlaps: 20, ks: 5, efSearches: 50 };
const DEFAULT_GRID: StudyGrid = { chunkSizes: [80, 120, 160, 200], overlaps: [0, 20, 40], ks: [3, 5, 10], efSearches: [10, 50] };
const SECONDS_PER_CHUNKING = 10; // embedding the student handbook once, measured
const POLL_MS = 1500;

const METRIC_LABEL: Record<StudyMetric, string> = { mrr: "MRR@k", recall: "Recall@k" };
type Filter = "all" | "uncorrected" | "corrected";

const ratio = (n: number) => n.toFixed(2);
const pValue = (p: number) => (p >= 0.995 ? "1" : p >= 0.001 ? p.toFixed(3) : "<0.001");

function counts(grid: StudyGrid) {
  const chunkings = grid.chunkSizes.reduce((n, size) => n + grid.overlaps.filter((o) => o < size).length, 0);
  return { chunkings, configs: chunkings * grid.ks.length * grid.efSearches.length };
}

const describe = (c: StudyConfig) => `${c.chunkSize} words, overlap ${c.overlap}, k ${c.k}, efSearch ${c.ef}`;

function GridPicker(props: { grid: StudyGrid; onChange: (grid: StudyGrid) => void; disabled: boolean }) {
  const { grid } = props;
  const toggle = (key: keyof StudyGrid, value: number) => {
    const values = grid[key].includes(value) ? grid[key].filter((v) => v !== value) : [...grid[key], value].sort((a, b) => a - b);
    props.onChange({ ...grid, [key]: values });
  };
  return (
    <div className="space-y-3">
      {OPTIONS.map(({ key, label, values }) => (
        <div key={key} className="flex flex-wrap items-center gap-2">
          <span className="w-48 text-xs text-muted">{label}</span>
          {values.map((value) => {
            const today = value === TODAY[key];
            const on = today || grid[key].includes(value);
            return (
              <button
                key={value}
                type="button"
                disabled={props.disabled || today}
                onClick={() => toggle(key, value)}
                aria-pressed={on}
                title={today ? "Today's setting: always included, as the baseline" : undefined}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-sm tabular-nums transition-colors disabled:cursor-not-allowed ${
                  on ? "border-forest bg-forest text-cream" : "border-line bg-white text-muted hover:border-forest hover:text-forest"
                } ${today ? "opacity-90" : ""}`}
              >
                {on && <Check size={13} aria-hidden="true" />}
                {value}
                {today && <span className="text-[10px] uppercase tracking-wide text-cream/75">today</span>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Progress(props: { study: Study }) {
  const { done, total, current } = props.study.progress;
  return (
    <section className="space-y-2 rounded-xl bg-white p-5">
      <div className="flex items-center gap-2 text-sm">
        <Loader2 size={15} className="animate-spin text-forest" />
        {current ? `Chunking ${done + 1} of ${total}: ${current}` : `Starting: ${total} chunkings to embed`}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-forest-light">
        <div className="h-full rounded-full bg-forest transition-all" style={{ width: `${(done / Math.max(total, 1)) * 100}%` }} />
      </div>
      <p className="text-xs text-muted">
        Each chunking is embedded into its own temporary index, so the Ask page keeps working on the real one. Chunkings embedded
        before come from a cache.
      </p>
    </section>
  );
}

function significance(c: StudyConfig, metric: StudyMetric, alpha: number) {
  const t = c.tests?.[metric];
  return { uncorrected: !!t && t.p <= alpha, corrected: !!t && t.q <= alpha, better: !!t && t.difference > 0 };
}

// The study's p-values from smallest to largest, against both thresholds: what the correction changes
function PValueChart(props: { results: StudyResults; metric: StudyMetric }) {
  const { results, metric } = props;
  const tested = results.configs.filter((c) => c.tests).sort((a, b) => a.tests![metric].p - b.tests![metric].p);
  const m = tested.length;
  if (m === 0) return null;
  const floor = Math.max(1e-4, Math.min(...tested.map((c) => c.tests![metric].p)) / 2);
  const series: XYSeries[] = [
    {
      id: "p",
      label: "p-value of each configuration, smallest first",
      color: "#1F8A5B",
      shape: "circle",
      line: false,
      endLabel: false,
      points: tested.map((c, i) => {
        const t = c.tests![metric];
        return {
          x: i + 1,
          y: Math.max(t.p, floor),
          value: `p ${pValue(t.p)} · q ${pValue(t.q)}`,
          details: [describe(c), `${METRIC_LABEL[metric]} ${t.difference >= 0 ? "+" : "−"}${Math.abs(t.difference).toFixed(3)} vs today`],
        };
      }),
    },
    {
      id: "uncorrected",
      label: `Uncorrected: p ≤ ${results.alpha}`,
      color: "#D07A2C",
      shape: "diamond",
      markers: false,
      endLabel: false,
      points: [1, m].map((x) => ({ x, y: results.alpha, value: "", details: [] })),
    },
    {
      id: "bh",
      label: `Benjamini–Hochberg: the i-th smallest p ≤ i/${m} × ${results.alpha}`,
      color: "#3366B8",
      shape: "square",
      markers: false,
      endLabel: false,
      points: tested.map((_, i) => ({ x: i + 1, y: Math.max(((i + 1) / m) * results.alpha, floor), value: "", details: [] })),
    },
  ];
  return (
    <XYChart
      series={series}
      height={280}
      label="Sorted p-values against the uncorrected and Benjamini–Hochberg thresholds"
      x={{ label: `Configurations, from the smallest p-value to the largest (${m}) →`, min: 0, max: m + 1, format: (v) => String(Math.round(v)) }}
      y={{ label: "↑ p-value (log scale)", log: true, min: floor, max: 1.3, format: (v) => String(Number(v.toPrecision(1))) }}
    />
  );
}

function SignificanceCell(props: { on: boolean; better: boolean; label: string }) {
  if (!props.on) return <span className="text-muted">–</span>;
  return (
    <span className={`inline-flex items-center gap-1 font-medium ${props.better ? "text-forest" : "text-terracotta"}`} title={props.label}>
      <Check size={13} aria-hidden="true" />
      {props.better ? "better" : "worse"}
    </span>
  );
}

function ResultsView(props: { results: StudyResults }) {
  const { results } = props;
  const [metric, setMetric] = useState<StudyMetric>("mrr");
  const [filter, setFilter] = useState<Filter>("all");
  const [kShown, setKShown] = useState<number | null>(null); // null: every k
  const { alpha } = results;
  const kValues = [...new Set(results.configs.map((c) => c.k))].sort((a, b) => a - b);
  const baseline = results.configs.find((c) => c.baseline)!;
  const tested = results.configs.filter((c) => c.tests);
  const marks = tested.map((c) => significance(c, metric, alpha));
  const uncorrected = marks.filter((s) => s.uncorrected);
  const corrected = marks.filter((s) => s.corrected);
  const sorted = [...results.configs].sort((a, b) => b[metric] - a[metric] || Number(b.baseline) - Number(a.baseline));
  const best = sorted[0];
  const shown = sorted.filter((c) => {
    if (kShown !== null && c.k !== kShown) return false;
    if (filter === "all") return true;
    const s = significance(c, metric, alpha);
    return filter === "uncorrected" ? s.uncorrected : s.corrected;
  });
  const split = (list: { better: boolean }[]) => `${list.filter((s) => s.better).length} better, ${list.filter((s) => !s.better).length} worse`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-sm font-semibold">Compare on</span>
        {(Object.keys(METRIC_LABEL) as StudyMetric[]).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMetric(m)}
            aria-pressed={metric === m}
            className={`rounded-md px-2.5 py-1 text-xs transition-colors ${metric === m ? "bg-forest text-cream" : "bg-white text-muted hover:text-forest"}`}
          >
            {METRIC_LABEL[m]}
          </button>
        ))}
        <span className="text-xs text-muted">
          {metric === "mrr"
            ? "How high the first passage that answers ranks."
            : "How many of the passages that answer make the top k. It rises with k by construction (more results, more chances), so compare configurations with the same k; a larger k costs a longer prompt for the model."}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Configurations compared with today's" value={String(tested.length)} detail={`On ${results.questions.length} questions each`} />
        <StatTile label={`Differ at p ≤ ${alpha}, uncorrected`} value={String(uncorrected.length)} detail={split(uncorrected)} />
        <StatTile
          label="Still differ after Benjamini–Hochberg"
          value={String(corrected.length)}
          detail={corrected.length === 0 ? "None: those differences could be luck" : split(corrected)}
        />
        <StatTile
          label={`Highest ${METRIC_LABEL[metric]}`}
          value={ratio(best[metric])}
          detail={`${best.baseline ? "Today's settings" : describe(best)} (today ${ratio(baseline[metric])})`}
        />
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">What the correction changes</h2>
        <div className="rounded-xl bg-white p-5">
          <PValueChart results={results} metric={metric} />
        </div>
        <p className="max-w-3xl text-xs text-muted">
          Each dot is one configuration compared with today's settings. Testing {tested.length} configurations at once, a few would
          fall under {alpha} by luck alone even if none were better, so counting every dot under the orange line overstates what was
          found. Benjamini–Hochberg compares the i-th smallest p-value with i/{tested.length} × {alpha} (the blue line) and keeps only
          the dots up to the last one under it, which keeps the expected share of false discoveries under {alpha * 100}%.
        </p>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-sm font-semibold">Every configuration</h2>
          {(
            [
              ["all", "All", results.configs.length],
              ["uncorrected", `p ≤ ${alpha}`, uncorrected.length],
              ["corrected", "After correction", corrected.length],
            ] as [Filter, string, number][]
          ).map(([id, label, n]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              aria-pressed={filter === id}
              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${filter === id ? "bg-forest text-cream" : "bg-white text-muted hover:text-forest"}`}
            >
              {label} <span className="tabular-nums">{n}</span>
            </button>
          ))}
          <span className="ml-auto flex items-center gap-1 text-xs text-muted">
            Results per question
            {[null, ...kValues].map((k) => (
              <button
                key={k ?? "all"}
                type="button"
                onClick={() => setKShown(k)}
                aria-pressed={kShown === k}
                className={`rounded-md px-2 py-1 tabular-nums transition-colors ${kShown === k ? "bg-forest text-cream" : "bg-white hover:text-forest"}`}
              >
                {k === null ? "all" : `k ${k}`}
              </button>
            ))}
          </span>
        </div>
        <div className="overflow-x-auto rounded-xl bg-white">
          <table className="w-full min-w-[920px] text-sm">
            <thead className="text-left text-xs text-muted">
              <tr className="border-b border-line">
                <th className="px-4 py-2.5 font-normal">Chunk</th>
                <th className="px-2 py-2.5 font-normal">Overlap</th>
                <th className="px-2 py-2.5 font-normal">k</th>
                <th className="px-2 py-2.5 font-normal">efSearch</th>
                <th className="px-2 py-2.5 font-normal" title="Passages, and how many are longer than the model reads">
                  Passages
                </th>
                <th className="px-2 py-2.5 font-normal">Answered</th>
                <th className={`px-2 py-2.5 font-normal ${metric === "recall" ? "text-ink" : ""}`}>Recall@k</th>
                <th className={`px-2 py-2.5 font-normal ${metric === "mrr" ? "text-ink" : ""}`}>MRR@k</th>
                <th className="px-2 py-2.5 font-normal">vs today</th>
                <th className="border-l border-line px-3 py-2.5 font-normal">p</th>
                <th className="px-2 py-2.5 font-normal">p ≤ {alpha}</th>
                <th className="border-l border-line px-3 py-2.5 font-normal">q (BH)</th>
                <th className="px-4 py-2.5 font-normal">q ≤ {alpha}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const t = c.tests?.[metric];
                const s = significance(c, metric, alpha);
                return (
                  <tr key={describe(c)} className={`border-b border-line last:border-0 ${c.baseline ? "bg-forest-light/60" : ""}`}>
                    <td className="px-4 py-2 tabular-nums">
                      {c.chunkSize}
                      {c.baseline && <span className="ml-1.5 rounded bg-forest px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-cream">today</span>}
                    </td>
                    <td className="px-2 py-2 tabular-nums">{c.overlap}</td>
                    <td className="px-2 py-2 tabular-nums">{c.k}</td>
                    <td className="px-2 py-2 tabular-nums">{c.ef}</td>
                    <td className="px-2 py-2 tabular-nums text-muted">
                      {c.passages}
                      {c.overLimit > 0 && (
                        <span className={c.overLimit / c.passages > 0.05 ? "text-terracotta" : ""} title="Longer than the model reads: it ignores their end">
                          {" "}
                          ({c.overLimit} cut)
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2 tabular-nums">
                      {c.answered} of {results.questions.length}
                    </td>
                    <td className={`px-2 py-2 tabular-nums ${metric === "recall" ? "font-medium" : "text-muted"}`}>{ratio(c.recall)}</td>
                    <td className={`px-2 py-2 tabular-nums ${metric === "mrr" ? "font-medium" : "text-muted"}`}>{ratio(c.mrr)}</td>
                    <td className="px-2 py-2 tabular-nums">
                      {t ? (
                        <span className={t.difference > 0 ? "text-forest" : t.difference < 0 ? "text-terracotta" : "text-muted"}>
                          {t.difference > 0 ? "+" : t.difference < 0 ? "−" : "±"}
                          {Math.abs(t.difference).toFixed(3)}
                        </span>
                      ) : (
                        <span className="text-muted">baseline</span>
                      )}
                    </td>
                    <td className="border-l border-line px-3 py-2 tabular-nums" title={t ? `${t.differing} questions scored differently` : undefined}>
                      {t ? pValue(t.p) : ""}
                    </td>
                    <td className="px-2 py-2">{t && <SignificanceCell on={s.uncorrected} better={s.better} label="Uncorrected" />}</td>
                    <td className="border-l border-line px-3 py-2 tabular-nums">{t ? pValue(t.q) : ""}</td>
                    <td className="px-4 py-2">{t && <SignificanceCell on={s.corrected} better={s.better} label="After Benjamini–Hochberg" />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="max-w-3xl text-xs text-muted">
          p: a paired permutation test on the questions both configurations answer differently (the signs of the differences are flipped
          in every possible way; questions scored the same carry no information). q: the p-value after the Benjamini–Hochberg correction.
          A question whose quotes a chunking splits across two passages has nothing that answers it there, and scores 0.
          {results.skipped > 0 && ` ${results.skipped} questions with no answering passage under today's chunking are left out.`} The
          study took {Math.round(results.tookMs / 1000)} s.
        </p>
      </section>
    </div>
  );
}

function PastStudies(props: { studies: Study[]; currentId: string | null; onOpen: (id: string) => void }) {
  if (props.studies.length === 0) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">Past studies</h2>
      <div className="overflow-x-auto rounded-xl bg-white">
        <table className="w-full text-sm">
          <tbody>
            {props.studies.map((s) => {
              const { chunkings, configs } = counts(s.grid);
              return (
                <tr key={s.id} className={`border-b border-line last:border-0 ${s.id === props.currentId ? "bg-forest-light/50" : ""}`}>
                  <td className="px-4 py-2">{new Date(s.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                  <td className="px-3 py-2 tabular-nums text-muted">
                    {configs} configurations, {chunkings} chunkings
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {s.status === "DONE" ? "Done" : s.status === "RUNNING" ? "Running" : <span className="text-terracotta">Failed: {s.error}</span>}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {s.id !== props.currentId && s.status !== "FAILED" && (
                      <button type="button" onClick={() => props.onOpen(s.id)} className="text-xs font-medium text-forest hover:underline">
                        Open
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function StudyPage() {
  const [sets, setSets] = useState<TestSetInfo[]>([]);
  const [setId, setSetId] = useState("");
  const [grid, setGrid] = useState<StudyGrid>(DEFAULT_GRID);
  const [studies, setStudies] = useState<Study[]>([]);
  const [study, setStudy] = useState<Study | null>(null);
  const [error, setError] = useState("");

  const loadStudies = useCallback(
    () =>
      fetch(`${API_URL}/api/study`)
        .then((res) => (res.ok ? res.json() : Promise.reject()))
        .then((rows: Study[]) => {
          setStudies(rows);
          return rows;
        })
        .catch(() => [] as Study[]),
    []
  );

  const open = useCallback((id: string) => {
    fetch(`${API_URL}/api/study/${id}`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then(setStudy)
      .catch(() => setError("Failed to load the study"));
  }, []);

  useEffect(() => {
    fetch(`${API_URL}/api/evaluation/test-sets`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((rows: TestSetInfo[]) => {
        setSets(rows);
        const usable = rows.find((r) => !r.error);
        if (usable) setSetId(usable.id);
      })
      .catch(() => setError("Failed to reach API"));
    // Open the latest study that finished or is still running
    loadStudies().then((rows) => {
      const latest = rows.find((s) => s.status !== "FAILED");
      if (latest) open(latest.id);
    });
  }, [loadStudies, open]);

  // While a study runs, check back on it until it's done
  const runningId = study?.status === "RUNNING" ? study.id : null;
  useEffect(() => {
    if (!runningId) return;
    const timer = setInterval(() => {
      fetch(`${API_URL}/api/study/${runningId}`)
        .then((res) => (res.ok ? res.json() : Promise.reject()))
        .then((next: Study) => {
          setStudy(next);
          if (next.status !== "RUNNING") loadStudies();
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [runningId, loadStudies]);

  const start = async () => {
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/study`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ testSet: setId, ...grid }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "The study couldn't start");
        return;
      }
      setStudy(data);
      loadStudies();
    } catch {
      setError("Failed to reach API");
    }
  };

  const withToday = Object.fromEntries(OPTIONS.map(({ key }) => [key, [...new Set([...grid[key], TODAY[key]])]])) as StudyGrid;
  const { chunkings, configs } = counts(withToday);
  const running = study?.status === "RUNNING";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Configuration study</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Would other settings find answers better? Every combination of the values below is scored on a test set and compared with
          today's settings question by question. With dozens of comparisons, some look better by luck alone, so the p-values are
          corrected for how many were tested.
        </p>
      </div>

      <section className="space-y-4 rounded-xl bg-white p-5">
        <GridPicker grid={grid} onChange={setGrid} disabled={running} />
        <div className="flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <label className="flex flex-col gap-1 text-xs text-muted">
            Test set
            <select value={setId} onChange={(e) => setSetId(e.target.value)} className="min-w-56 rounded-md border border-line bg-white px-2.5 py-1.5 text-sm text-ink">
              {sets.length === 0 && <option value="">No test sets in eval/</option>}
              {sets.map((s) => (
                <option key={s.id} value={s.id} disabled={s.error !== null}>
                  {s.name} ({s.error ? "can't be read" : `${s.questions} questions`})
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={start}
            disabled={running || !setId || configs < 2}
            className="inline-flex items-center gap-2 rounded-md bg-forest px-4 py-2 text-sm font-medium text-cream hover:bg-forest-dark disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? <Loader2 size={15} className="animate-spin" /> : <FlaskConical size={15} />}
            {running ? "Running…" : "Run study"}
          </button>
          <p className="text-xs text-muted">
            {configs} configurations · {chunkings} chunkings to embed, about {Math.max(1, Math.round((chunkings * SECONDS_PER_CHUNKING) / 60))} min the
            first time, under a minute after
          </p>
        </div>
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

      {study?.status === "RUNNING" && <Progress study={study} />}
      {study?.status === "FAILED" && (
        <div className="rounded-md border border-terracotta/30 bg-terracotta/5 px-3 py-2 text-sm text-terracotta">The study failed: {study.error}</div>
      )}
      {study?.status === "DONE" && study.results ? (
        <ResultsView key={study.id} results={study.results} />
      ) : (
        !study && (
          <section className="rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm text-muted">
            No study yet. The default grid tries 72 configurations, from 80- to 200-word chunks.
          </section>
        )
      )}

      <PastStudies studies={studies} currentId={study?.id ?? null} onOpen={open} />
    </div>
  );
}

export default StudyPage;
