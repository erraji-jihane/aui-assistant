"""HNSW vs FAISS: how many true neighbors each index finds (recall@k) against how long a query takes.

Three ways to find the k vectors closest to a query:
- our HNSW, written in Python (hnsw.py),
- FAISS's HNSW (IndexHNSWFlat, C++), built with the same settings, so the algorithm is the same and only
  the implementation differs,
- FAISS's exact search (IndexFlatIP), which compares the query with every vector: always right, and the
  baseline an approximate index has to beat.

`compare` measures them on one collection at several efSearch values (the Evaluation page runs it on the
knowledge base). `scaling` repeats it on larger synthetic collections, to find the size where walking a graph
beats comparing with everything. Run that one from ml/ with `python benchmark.py`: building the Python graph on
tens of thousands of vectors takes minutes, too long for a web request.

FAISS runs on one thread here, like our HNSW, so the times compare one core against one core.
"""
import argparse
import json
import os
import platform
import statistics
import subprocess
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

import faiss
import numpy as np

from hnsw import DEFAULT_EF_CONSTRUCTION, DEFAULT_M, HNSW

EF_VALUES = [5, 10, 20, 50, 100, 200]
ROUNDS = 5  # each query is timed this many times and the median kept, so one slow run doesn't count
WARM_UP_SECONDS = 0.3

REPO_DIR = Path(__file__).resolve().parent.parent
SCALING_RESULTS = REPO_DIR / "eval" / "benchmarks" / "hnsw-scaling.json"


@contextmanager
def faiss_threads(n: int):
    before = faiss.omp_get_max_threads()
    faiss.omp_set_num_threads(n)
    try:
        yield
    finally:
        faiss.omp_set_num_threads(before)


def exact_neighbors(vectors: np.ndarray, queries: np.ndarray, k: int) -> list[list[int]]:
    """The true k closest vectors to each query, by comparing with all of them: what recall is measured against."""
    sims = queries @ vectors.T
    return [[int(i) for i in np.argsort(-row, kind="stable")[:k]] for row in sims]


def _accuracy(search, count, queries: np.ndarray, truth: list[list[int]]) -> dict:
    """search(query) -> the ids found, closest first. count(query) -> how many vectors that search compared."""
    recalls, top1, compared = [], [], []
    for query, true_ids in zip(queries, truth):
        found = list(search(query))
        recalls.append(len(set(found) & set(true_ids)) / len(true_ids))
        top1.append(bool(found) and found[0] == true_ids[0])
        compared.append(count(query))
    return {
        "recall": round(float(np.mean(recalls)), 4),
        "top1": round(float(np.mean(top1)), 4),
        "compared": round(float(np.mean(compared)), 1),
    }


def _time_interleaved(searches: list, queries: np.ndarray, rounds: int) -> list[dict]:
    """Each search's query time: every query timed `rounds` times and its median kept.

    The rounds go through every search in turn rather than finishing one search before the next, so a change in
    CPU speed during the run (the clock rising, heat, another program) is shared by every setting instead of
    landing on one of them.
    """
    samples = [[[] for _ in queries] for _ in searches]
    for _ in range(rounds):
        for s, search in enumerate(searches):
            for q, query in enumerate(queries):
                started = time.perf_counter_ns()
                search(query)
                samples[s][q].append(time.perf_counter_ns() - started)
    times = [[statistics.median(per_query) / 1000 for per_query in per_search] for per_search in samples]
    return [{"median_us": round(statistics.median(t), 1), "mean_us": round(float(np.mean(t)), 1)} for t in times]


def build_faiss_hnsw(vectors: np.ndarray, m: int, ef_construction: int):
    index = faiss.IndexHNSWFlat(vectors.shape[1], m, faiss.METRIC_INNER_PRODUCT)
    index.hnsw.efConstruction = ef_construction
    index.add(vectors)
    return index


def _faiss_search(index, k: int, params=None):
    return lambda query: index.search(query.reshape(1, -1), k, params=params)[1][0]


def _faiss_hnsw_count(index, k: int, params):
    def count(query):
        faiss.cvar.hnsw_stats.reset()
        index.search(query.reshape(1, -1), k, params=params)
        return faiss.cvar.hnsw_stats.ndis

    return count


def compare(vectors, queries, k=5, ef_values=EF_VALUES, ours: HNSW | None = None, m=DEFAULT_M,
            ef_construction=DEFAULT_EF_CONSTRUCTION, rounds=ROUNDS) -> dict:
    """Our HNSW and FAISS's HNSW at each efSearch, and FAISS's exact search, answering the same queries.

    `ours`: an HNSW already built over `vectors` (the service's live index), so it isn't built twice.
    """
    vectors = np.ascontiguousarray(vectors, dtype=np.float32)
    queries = np.ascontiguousarray(queries, dtype=np.float32)
    k = min(k, len(vectors))
    truth = exact_neighbors(vectors, queries, k)

    with faiss_threads(1):
        build = {}
        if ours is None:
            started = time.perf_counter()
            ours = HNSW(vectors, m=m, ef_construction=ef_construction)
            build["ours_seconds"] = round(time.perf_counter() - started, 3)
        started = time.perf_counter()
        theirs = build_faiss_hnsw(vectors, ours.m, ours.ef_construction)
        build["faiss_hnsw_seconds"] = round(time.perf_counter() - started, 3)
        exact = faiss.IndexFlatIP(vectors.shape[1])
        exact.add(vectors)

        # A few hundred milliseconds of searching before anything is timed. Otherwise the first setting
        # measured runs while the CPU is still raising its clock, and looks slower than it is
        warm_until = time.perf_counter() + WARM_UP_SECONDS
        while time.perf_counter() < warm_until:
            for query in queries:
                ours.search(query, k)
                theirs.search(query.reshape(1, -1), k)
                exact.search(query.reshape(1, -1), k)

        # (method, ef, search, count) for every setting. FAISS's efSearch goes in per-search parameters, so the
        # settings can be timed in turn without changing the index between calls
        settings = []
        for ef in ef_values:
            settings.append(("ours", ef, lambda q, ef=ef: ours.search(q, k, ef=ef)[0],
                             lambda q, ef=ef: ours.search(q, k, ef=ef)[2]))
        for ef in ef_values:
            params = faiss.SearchParametersHNSW(efSearch=max(ef, k))
            settings.append(("faiss_hnsw", ef, _faiss_search(theirs, k, params), _faiss_hnsw_count(theirs, k, params)))
        settings.append(("exact", None, _faiss_search(exact, k), lambda q: len(vectors)))

        times = _time_interleaved([search for _, _, search, _ in settings], queries, rounds)
        measured = {"ours": [], "faiss_hnsw": [], "exact": []}
        for (method, ef, search, count), timing in zip(settings, times):
            point = {**_accuracy(search, count, queries, truth), **timing}
            measured[method].append(point if ef is None else {"ef": ef, **point})
        ours_points, faiss_points, exact_point = measured["ours"], measured["faiss_hnsw"], measured["exact"][0]

    return {
        "vectors": len(vectors),
        "queries": len(queries),
        "dims": int(vectors.shape[1]),
        "k": k,
        "m": ours.m,
        "ef_construction": ours.ef_construction,
        "threads": 1,
        "rounds": rounds,
        "build": build,
        "ours": ours_points,
        "faiss_hnsw": faiss_points,
        "exact": exact_point,
    }


def synthetic_vectors(base: np.ndarray, n: int, seed: int, noise: float = 0.02) -> np.ndarray:
    """n new unit vectors shaped like the real ones: each is a random point between a real vector and one of its
    10 closest neighbors, plus a little noise, normalized again.

    Random vectors would be the wrong test: in 384 dimensions they're all about equally far apart, which no real
    embedding collection looks like, and HNSW relies on that structure. These stay close to where real passages
    are, so the graph has the kind of neighborhoods it has on real data.
    """
    rng = np.random.default_rng(seed)
    sims = base @ base.T
    np.fill_diagonal(sims, -np.inf)
    neighbors = np.argsort(-sims, axis=1)[:, :10]
    a = rng.integers(len(base), size=n)
    b = neighbors[a, rng.integers(neighbors.shape[1], size=n)]
    t = rng.random(n, dtype=np.float32)[:, None]
    mixed = (1 - t) * base[a] + t * base[b] + rng.normal(scale=noise, size=(n, base.shape[1])).astype(np.float32)
    return (mixed / np.linalg.norm(mixed, axis=1, keepdims=True)).astype(np.float32)


def scaling(base, queries, sizes, k=5, ef=50, rounds=ROUNDS, seed=7, log=print) -> list[dict]:
    """compare() at one efSearch on synthetic collections of each size, with build times."""
    rows = []
    for n in sizes:
        vectors = synthetic_vectors(base, n, seed)
        log(f"{n:,} vectors: building our HNSW…")
        started = time.perf_counter()
        ours = HNSW(vectors)
        ours_seconds = round(time.perf_counter() - started, 2)
        result = compare(vectors, queries, k=k, ef_values=[ef], ours=ours, rounds=rounds)
        row = {
            "vectors": n,
            "build": {"ours_seconds": ours_seconds, **result["build"]},
            "ours": result["ours"][0],
            "faiss_hnsw": result["faiss_hnsw"][0],
            "exact": result["exact"],
        }
        rows.append(row)
        log(f"  ours {row['ours']['median_us']} µs (recall {row['ours']['recall']}), "
            f"FAISS HNSW {row['faiss_hnsw']['median_us']} µs, exact {row['exact']['median_us']} µs, "
            f"built in {ours_seconds} s")
    return rows


def crossover(rows: list[dict]) -> int | None:
    """The smallest measured size at which our HNSW answered faster than exact search, or None."""
    return next((row["vectors"] for row in rows if row["ours"]["median_us"] < row["exact"]["median_us"]), None)


def _load_real_data():
    """The stored chunk embeddings, and the test set's questions embedded by the same model."""
    import psycopg
    from dotenv import load_dotenv

    from embedder import Embedder
    from search_index import EMBEDDING_DIMS, postgres_dsn

    load_dotenv()
    with psycopg.connect(postgres_dsn(os.environ["DATABASE_URL"])) as conn:
        rows = conn.execute(
            'SELECT embedding FROM "Chunk" WHERE cardinality(embedding) = %s ORDER BY "documentId", "chunkIndex"',
            (EMBEDDING_DIMS,),
        ).fetchall()
    base = np.array([embedding for (embedding,) in rows], dtype=np.float32)

    test_set = json.loads((REPO_DIR / "eval" / "student-handbook.json").read_text(encoding="utf-8"))
    questions = [q["question"] for q in test_set["questions"]]
    return base, Embedder().embed(questions).astype(np.float32), len(questions)


def _git_commit() -> str | None:
    try:
        out = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=REPO_DIR, capture_output=True, text=True,
                             timeout=5, check=True)
        return out.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def main():
    from power import opt_out_of_power_throttling

    parser = argparse.ArgumentParser(description="HNSW vs FAISS on synthetic collections of growing size")
    parser.add_argument("--sizes", default="352,1000,2000,5000,10000,20000",
                        help="collection sizes, comma-separated (default: %(default)s)")
    parser.add_argument("--k", type=int, default=5)
    parser.add_argument("--ef", type=int, default=50, help="efSearch for both HNSWs (default: %(default)s)")
    parser.add_argument("--out", type=Path, default=SCALING_RESULTS)
    args = parser.parse_args()

    fast_cores = opt_out_of_power_throttling()
    base, queries, question_count = _load_real_data()
    print(f"{len(base)} real chunk vectors, {question_count} test questions as queries")
    sizes = [int(s) for s in args.sizes.split(",")]
    started = time.perf_counter()
    rows = scaling(base, queries, sizes, k=args.k, ef=args.ef)

    result = {
        "measured_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "commit": _git_commit(),
        "machine": {"cpu": platform.processor() or platform.machine(), "fast_cores": fast_cores},
        "data": f"Synthetic vectors made from the {len(base)} real chunk embeddings; the {question_count} test-set "
                "questions as queries",
        "k": args.k,
        "ef": args.ef,
        "m": DEFAULT_M,
        "ef_construction": DEFAULT_EF_CONSTRUCTION,
        "threads": 1,
        "rounds": ROUNDS,
        "crossover": crossover(rows),
        "rows": rows,
        "took_seconds": round(time.perf_counter() - started, 1),
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(f"Saved to {args.out}")


if __name__ == "__main__":
    main()
