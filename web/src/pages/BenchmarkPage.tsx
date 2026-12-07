import { useEffect, useState } from "react";
import { AlertCircle, Gauge, Loader2, X } from "lucide-react";
import { API_URL, type BenchmarkPoint, type BenchmarkResult, type ScalingResult, type TestSetInfo } from "../lib/api";
import StatTile from "../components/StatTile";
import XYChart, { LegendKey, type Shape, type XYSeries } from "../components/XYChart";

// Colors checked for color blindness against the white cards; each series also has its own marker shape
const METHODS: Record<"ours" | "faiss_hnsw" | "exact", { label: string; short: string; color: string; shape: Shape }> = {
  ours: { label: "Our HNSW (Python)", short: "Our HNSW", color: "#1F8A5B", shape: "circle" },
  faiss_hnsw: { label: "FAISS HNSW (C++)", short: "FAISS HNSW", color: "#3366B8", shape: "square" },
  exact: { label: "FAISS exact search", short: "Exact search", color: "#D07A2C", shape: "diamond" },
};
const K_OPTIONS = [1, 3, 5, 10, 20];
const DEFAULT_EF = 50; // what the Ask page searches with

const ratio = (n: number) => n.toFixed(2);

// 23 µs, 450 µs, 1.2 ms
function duration(us: number) {
  if (us < 1000) return `${us < 10 ? us.toFixed(1) : Math.round(us)} µs`;
  return `${(us / 1000).toFixed(us < 10000 ? 1 : 0)} ms`;
}

const compact = (n: number) => (n >= 1000 ? `${n / 1000}K` : String(n));

function RecallChart(props: { result: BenchmarkResult }) {
  const { result } = props;
  const curve = (id: "ours" | "faiss_hnsw"): XYSeries => ({
    id,
    ...METHODS[id],
    points: result[id].map((p) => ({
      x: p.median_us,
      y: p.recall,
      value: `Recall ${ratio(p.recall)} · ${duration(p.median_us)}`,
      details: [`efSearch ${p.ef}`, `${Math.round(p.compared)} vectors compared of ${result.vectors}`],
    })),
  });
  const series: XYSeries[] = [
    curve("ours"),
    curve("faiss_hnsw"),
    {
      id: "exact",
      ...METHODS.exact,
      points: [
        {
          x: result.exact.median_us,
          y: result.exact.recall,
          value: `Recall ${ratio(result.exact.recall)} · ${duration(result.exact.median_us)}`,
          details: [`Compares with all ${result.vectors} vectors`],
        },
      ],
    },
  ];
  const lowest = Math.min(...[...result.ours, ...result.faiss_hnsw].map((p) => p.recall));
  return (
    <XYChart
      series={series}
      label={`Recall@${result.k} against query time for our HNSW, FAISS's HNSW and exact search`}
      x={{ label: "Query time (median, log scale) →", log: true, format: duration }}
      y={{ label: `↑ Recall@${result.k}`, min: Math.min(0.9, Math.floor(lowest * 20) / 20), max: 1.01, format: (v) => v.toFixed(2) }}
    />
  );
}

function PointCells(props: { point: BenchmarkPoint }) {
  return (
    <>
      <td className="px-3 py-2 tabular-nums">{ratio(props.point.recall)}</td>
      <td className="px-3 py-2 tabular-nums text-muted">{Math.round(props.point.compared)}</td>
      <td className="px-3 py-2 tabular-nums">{duration(props.point.median_us)}</td>
    </>
  );
}

function ResultTable(props: { result: BenchmarkResult }) {
  const { result } = props;
  const head = (id: "ours" | "faiss_hnsw" | "exact") => (
    <th colSpan={3} className="px-3 pt-3 pb-1 text-left font-medium text-ink">
      <span className="inline-flex items-center gap-1.5">
        <LegendKey shape={METHODS[id].shape} color={METHODS[id].color} line={id !== "exact"} />
        {METHODS[id].label}
      </span>
    </th>
  );
  const sub = (id: string) =>
    ["Recall", "Compared", "Time"].map((h) => (
      <th key={`${id}-${h}`} className="px-3 pb-2 font-normal">
        {h}
      </th>
    ));
  return (
    <div className="overflow-x-auto rounded-xl bg-white">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th rowSpan={2} className="px-4 pt-3 align-bottom font-normal">
              efSearch
            </th>
            {head("ours")}
            {head("faiss_hnsw")}
          </tr>
          <tr className="border-b border-line">
            {sub("ours")}
            {sub("faiss")}
          </tr>
        </thead>
        <tbody>
          {result.ours.map((p, i) => (
            <tr key={p.ef} className={`border-b border-line ${p.ef === DEFAULT_EF ? "bg-forest-light/50" : ""}`}>
              <td className="px-4 py-2 tabular-nums">
                {p.ef}
                {p.ef === DEFAULT_EF && <span className="ml-1.5 text-xs text-muted">Ask page</span>}
              </td>
              <PointCells point={p} />
              <PointCells point={result.faiss_hnsw[i]} />
            </tr>
          ))}
          <tr>
            <td className="px-4 py-2">
              <span className="inline-flex items-center gap-1.5">
                <LegendKey shape={METHODS.exact.shape} color={METHODS.exact.color} line={false} />
                Exact
              </span>
            </td>
            <PointCells point={result.exact} />
            <td colSpan={3} className="px-3 py-2 text-xs text-muted">
              Compares with every vector, so it's always right
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Results(props: { result: BenchmarkResult }) {
  const { result } = props;
  const at = (points: (BenchmarkPoint & { ef: number })[]) => points.find((p) => p.ef === DEFAULT_EF) ?? points[points.length - 1];
  const ours = at(result.ours);
  const theirs = at(result.faiss_hnsw);
  return (
    <div className="space-y-6">
      <section>
        <h2 className="mb-3 text-sm font-semibold">At efSearch {DEFAULT_EF}, the setting the Ask page uses</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatTile label={`Recall@${result.k}, our HNSW`} value={ratio(ours.recall)} detail={`FAISS's HNSW: ${ratio(theirs.recall)}`} />
          <StatTile
            label="Vectors compared per question"
            value={`${Math.round(ours.compared)} of ${result.vectors}`}
            detail={`FAISS's HNSW: ${Math.round(theirs.compared)}. Same algorithm, same work`}
          />
          <StatTile label="Query time, our HNSW" value={duration(ours.median_us)} detail={`FAISS's HNSW ${duration(theirs.median_us)} · exact ${duration(result.exact.median_us)}`} />
          <StatTile
            label="Slower than FAISS's HNSW"
            value={`${Math.round(ours.median_us / theirs.median_us)}×`}
            detail="Python instead of C++: the cost of each step, not the number of steps"
          />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Recall against query time</h2>
        <div className="rounded-xl bg-white p-5">
          <RecallChart result={result} />
        </div>
        <p className="text-xs text-muted">
          Up and to the left is better. Each point on a line is one efSearch value, from {result.ours[0].ef} to{" "}
          {result.ours[result.ours.length - 1].ef}: a wider beam finds more of the true neighbors but compares more vectors. Recall
          is measured against exact search, on the {result.queries} questions of {result.testSet.name}.
        </p>
      </section>

      <ResultTable result={result} />

      <p className="text-xs text-muted">
        {result.vectors} passages of {result.dims} dimensions · k = {result.k} · both HNSWs built with M = {result.m} and efConstruction ={" "}
        {result.ef_construction} · FAISS on {result.threads} thread, like our HNSW · each question timed {result.rounds} times, median kept ·
        FAISS counts every distance it computes, repeats on the upper layers included, so it can exceed the number of vectors ·{" "}
        {new Date(result.ranAt).toLocaleString()}
      </p>
    </div>
  );
}

function ScalingSection(props: { scaling: ScalingResult }) {
  const { scaling } = props;
  const line = (id: "ours" | "faiss_hnsw" | "exact"): XYSeries => ({
    id,
    ...METHODS[id],
    points: scaling.rows.map((row) => ({
      x: row.vectors,
      y: row[id].median_us,
      value: `${duration(row[id].median_us)} per query`,
      details: [
        `${row.vectors.toLocaleString()} vectors`,
        `Recall@${scaling.k} ${ratio(row[id].recall)}`,
        `${Math.round(row[id].compared).toLocaleString()} compared`,
      ],
    })),
  });
  const last = scaling.rows[scaling.rows.length - 1];
  // The crossover lies between the last size where exact search was faster and the first where HNSW was
  const crossoverIndex = scaling.rows.findIndex((row) => row.vectors === scaling.crossover);
  const before = crossoverIndex > 0 ? scaling.rows[crossoverIndex - 1].vectors : null;
  const recallDrop = scaling.rows.find((row) => row.ours.recall < 0.95);
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">As the collection grows</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Exact search does more work for every vector added, while HNSW's query time barely moves as the collection grows.{" "}
          {scaling.crossover
            ? `Somewhere ${before ? `between ${before.toLocaleString()} and ${scaling.crossover.toLocaleString()}` : `before ${scaling.crossover.toLocaleString()}`} vectors, our Python HNSW starts answering faster than FAISS's exact search, even though each of its steps costs far more.`
            : `Up to ${last.vectors.toLocaleString()} vectors, FAISS's exact search was still faster than our Python HNSW.`}{" "}
          FAISS's own HNSW is faster than both at every size.
          {recallDrop &&
            ` The speed has a price: from ${recallDrop.vectors.toLocaleString()} vectors, efSearch ${scaling.ef} finds ${Math.round(recallDrop.ours.recall * 100)}% of the true neighbors instead of all of them, and a wider beam would be needed to keep recall up.`}
        </p>
      </div>
      <div className="rounded-xl bg-white p-5">
        <XYChart
          series={[line("ours"), line("faiss_hnsw"), line("exact")]}
          label="Query time against collection size for our HNSW, FAISS's HNSW and exact search"
          x={{ label: "Vectors in the collection (log scale) →", log: true, format: compact }}
          y={{ label: "↑ Query time (median, log scale)", log: true, format: duration }}
          marker={scaling.crossover ? { x: scaling.crossover, label: "Our HNSW faster from here" } : undefined}
        />
      </div>
      <div className="overflow-x-auto rounded-xl bg-white">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="text-left text-xs text-muted">
            <tr className="border-b border-line">
              <th className="px-4 py-2.5 font-normal">Vectors</th>
              <th className="px-3 py-2.5 font-normal">Our HNSW</th>
              <th className="px-3 py-2.5 font-normal">FAISS HNSW</th>
              <th className="px-3 py-2.5 font-normal">Exact search</th>
              <th className="px-3 py-2.5 font-normal">Our HNSW compared</th>
              <th className="px-4 py-2.5 font-normal">Building our HNSW</th>
            </tr>
          </thead>
          <tbody>
            {scaling.rows.map((row) => (
              <tr key={row.vectors} className={`border-b border-line last:border-0 ${row.vectors === scaling.crossover ? "bg-forest-light/50" : ""}`}>
                <td className="px-4 py-2 tabular-nums">{row.vectors.toLocaleString()}</td>
                <td className="px-3 py-2 tabular-nums">
                  {duration(row.ours.median_us)} <span className="text-xs text-muted">recall {ratio(row.ours.recall)}</span>
                </td>
                <td className="px-3 py-2 tabular-nums">
                  {duration(row.faiss_hnsw.median_us)} <span className="text-xs text-muted">recall {ratio(row.faiss_hnsw.recall)}</span>
                </td>
                <td className="px-3 py-2 tabular-nums">{duration(row.exact.median_us)}</td>
                <td className="px-3 py-2 tabular-nums text-muted">
                  {Math.round(row.ours.compared).toLocaleString()} ({Math.round((row.ours.compared / row.vectors) * 100)}%)
                </td>
                <td className="px-4 py-2 tabular-nums text-muted">{row.build.ours_seconds.toFixed(1)} s</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">
        {scaling.data}. efSearch {scaling.ef}, k = {scaling.k}, FAISS on {scaling.threads} thread. Measured offline with{" "}
        <code className="font-mono">python benchmark.py</code> in ml/, because building the Python graph on tens of thousands of vectors
        takes minutes · {new Date(scaling.measured_at).toLocaleDateString()}
        {scaling.commit && ` · code at ${scaling.commit}`} · {scaling.machine.cpu}
      </p>
    </section>
  );
}

function BenchmarkPage() {
  const [sets, setSets] = useState<TestSetInfo[]>([]);
  const [setId, setSetId] = useState("");
  const [k, setK] = useState(5);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BenchmarkResult | null>(null);
  const [scaling, setScaling] = useState<ScalingResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/api/evaluation/test-sets`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((rows: TestSetInfo[]) => {
        setSets(rows);
        const usable = rows.find((r) => !r.error);
        if (usable) setSetId(usable.id);
      })
      .catch(() => setError("Failed to reach API"));
    fetch(`${API_URL}/api/benchmark/scaling`)
      .then((res) => (res.ok ? res.json() : null))
      .then(setScaling)
      .catch(() => setScaling(null));
  }, []);

  const selected = sets.find((s) => s.id === setId);

  const run = async () => {
    setRunning(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/benchmark`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ testSet: setId, k }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "The benchmark failed");
        return;
      }
      setResult(data);
    } catch {
      setError("Failed to reach API");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">HNSW vs FAISS</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          The search index written for this project, against FAISS, the library most systems use. FAISS's HNSW is built with the same
          settings, so the algorithm is the same and only the implementation differs. Exact search compares the question with every
          passage: always right, and the baseline an index has to beat.
        </p>
      </div>

      <section className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-5">
        <label className="flex flex-col gap-1 text-xs text-muted">
          Questions to search with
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
          Neighbors per question (k)
          <select value={k} onChange={(e) => setK(Number(e.target.value))} className="rounded-md border border-line bg-white px-2.5 py-1.5 text-sm text-ink">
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
          {running ? <Loader2 size={15} className="animate-spin" /> : <Gauge size={15} />}
          {running ? "Measuring…" : "Benchmark HNSW vs FAISS"}
        </button>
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
        <div className={running ? "pointer-events-none opacity-50 transition-opacity" : "transition-opacity"}>
          <Results result={result} />
        </div>
      ) : (
        <section className="rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm text-muted">
          {running
            ? "Timing every question with each index at six efSearch values…"
            : "Each question is embedded once, then searched with both HNSWs at efSearch 5 to 200 and with exact search. Takes a few seconds."}
        </section>
      )}

      {scaling ? (
        <ScalingSection scaling={scaling} />
      ) : (
        <p className="text-xs text-muted">
          The comparison on larger collections hasn't been measured yet: run <code className="font-mono">python benchmark.py</code> in ml/.
        </p>
      )}
    </div>
  );
}

export default BenchmarkPage;
