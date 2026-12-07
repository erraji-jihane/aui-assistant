import os
import threading
import time
from typing import NamedTuple
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import faiss
import numpy as np
import psycopg

import benchmark
from hnsw import HNSW
from keyword_index import KeywordIndex

EMBEDDING_DIMS = 384


def postgres_dsn(url: str) -> str:
    # Prisma's ?schema=public is not a Postgres option, and psycopg rejects it
    parts = urlsplit(url)
    query = [(key, value) for key, value in parse_qsl(parts.query) if key != "schema"]
    return urlunsplit(parts._replace(query=urlencode(query)))


class _Built(NamedTuple):
    hnsw: HNSW
    exact: faiss.IndexFlatIP
    keywords: KeywordIndex
    ids: list[str]  # chunk id at each position
    vectors: np.ndarray  # one normalized embedding per position (the same array HNSW reads)


class SearchIndex:
    """Every embedded chunk, searchable three ways, held in memory:
    - by meaning with our own HNSW graph (what /search uses),
    - by meaning with exact search (FAISS, comparing with every chunk): the reference HNSW is checked against,
    - by keywords (BM25).
    All three are built from the same rows, so they always cover the same chunks."""

    def __init__(self):
        # Replaced as one, so a search never sees a mix of two builds
        self._state: _Built | None = None
        self.stats = None  # how the last HNSW build came out
        self._rebuild_lock = threading.Lock()

    def rebuild(self) -> int:
        with self._rebuild_lock:
            with psycopg.connect(postgres_dsn(os.environ["DATABASE_URL"])) as conn:
                # A fixed order, so the same data always builds the same graph
                rows = conn.execute(
                    'SELECT id, embedding, content FROM "Chunk" WHERE cardinality(embedding) = %s'
                    ' ORDER BY "documentId", "chunkIndex"',
                    (EMBEDDING_DIMS,),
                ).fetchall()

            vectors = np.array([embedding for _, embedding, _ in rows], dtype=np.float32).reshape(-1, EMBEDDING_DIMS)
            started = time.perf_counter()
            hnsw = HNSW(vectors)
            build_seconds = round(time.perf_counter() - started, 2)

            # Normalized vectors, so inner product (IP) is cosine similarity
            exact = faiss.IndexFlatIP(EMBEDDING_DIMS)
            exact.add(vectors)
            keywords = KeywordIndex([content for *_, content in rows])

            self._state = _Built(hnsw, exact, keywords, [chunk_id for chunk_id, *_ in rows], vectors)
            self.stats = {**hnsw.stats(), "build_seconds": build_seconds}
            return len(rows)

    @property
    def size(self) -> int | None:
        return None if self._state is None else len(self._state.ids)

    def search(self, vectors: list[list[float]], k: int, ef_search: int | None = None, exact: bool = False):
        """The k closest chunks for each vector, and how many chunks each search compared."""
        hnsw, exact_index, _, ids, _ = self._state
        if not ids:
            return [[] for _ in vectors], [0 for _ in vectors]

        if exact:
            scores, positions = exact_index.search(np.array(vectors, dtype=np.float32), min(k, len(ids)))
            results = [list(zip(row_positions.tolist(), row_scores.tolist())) for row_positions, row_scores in zip(positions, scores)]
            compared = [len(ids)] * len(vectors)  # brute force compares with every chunk
        else:
            results, compared = [], []
            for vector in vectors:
                nodes, sims, count = hnsw.search(vector, k, ef=ef_search)
                results.append(list(zip(nodes, sims)))
                compared.append(count)

        hits = [[{"chunk_id": ids[p], "score": float(s)} for p, s in row] for row in results]
        return hits, compared

    def keyword_search(self, text: str, k: int) -> dict:
        _, _, keywords, ids, _ = self._state
        terms, matched, hits = keywords.search(text, k)
        return {
            "terms": terms,
            "matched": matched,
            "results": [{"chunk_id": ids[p], "score": score} for p, score in hits],
        }

    def query(self, vectors: np.ndarray, text: str, k: int, ef_search: int | None = None) -> dict:
        """Both searches for one question: by meaning (HNSW) with each vector, and by keywords with the text.

        Also returns the cosine similarity of every chunk either search found with the closest vector, so a
        chunk found only by keywords has one too, without the caller fetching stored embeddings.
        """
        hnsw, _, keywords, ids, stored = self._state
        meaning, compared, found = [], [], set()
        for vector in vectors:
            nodes, sims, count = hnsw.search(vector, k, ef=ef_search)
            meaning.append([{"chunk_id": ids[n], "score": s} for n, s in zip(nodes, sims)])
            compared.append(count)
            found.update(nodes)

        terms, matched, keyword_hits = keywords.search(text, k)
        found.update(p for p, _ in keyword_hits)
        positions = sorted(found)
        best = (stored[positions] @ np.asarray(vectors, dtype=np.float32).T).max(axis=1) if positions else []
        return {
            "meaning": meaning,
            "compared": compared,
            "keywords": {
                "terms": terms,
                "matched": matched,
                "results": [{"chunk_id": ids[p], "score": score} for p, score in keyword_hits],
            },
            "similarity": {ids[p]: float(sim) for p, sim in zip(positions, best)},
        }

    def benchmark(self, queries: np.ndarray, k: int, ef_values: list[int]) -> dict:
        """Our HNSW against FAISS's HNSW and exact search on the indexed chunks (see benchmark.py). The live
        graph is reused, so the numbers describe the index the Ask page searches."""
        state = self._state
        return benchmark.compare(state.vectors, queries, k=k, ef_values=ef_values, ours=state.hnsw)
