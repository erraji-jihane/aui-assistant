import os
import threading
import time
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import faiss
import numpy as np
import psycopg

from hnsw import HNSW
from keyword_index import KeywordIndex

EMBEDDING_DIMS = 384


def postgres_dsn(url: str) -> str:
    # Prisma's ?schema=public is not a Postgres option, and psycopg rejects it
    parts = urlsplit(url)
    query = [(key, value) for key, value in parse_qsl(parts.query) if key != "schema"]
    return urlunsplit(parts._replace(query=urlencode(query)))


class SearchIndex:
    """Every embedded chunk, searchable three ways, held in memory:
    - by meaning with our own HNSW graph (what /search uses),
    - by meaning with exact search (FAISS, comparing with every chunk): the reference HNSW is checked against,
    - by keywords (BM25).
    All three are built from the same rows, so they always cover the same chunks."""

    def __init__(self):
        # (hnsw, exact index, keyword index, chunk ids): replaced as one, so a search never sees a mix
        self._state = None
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

            self._state = (hnsw, exact, keywords, [chunk_id for chunk_id, *_ in rows])
            self.stats = {**hnsw.stats(), "build_seconds": build_seconds}
            return len(rows)

    @property
    def size(self) -> int | None:
        return None if self._state is None else len(self._state[3])

    def search(self, vectors: list[list[float]], k: int, ef_search: int | None = None, exact: bool = False):
        """The k closest chunks for each vector, and how many chunks each search compared."""
        hnsw, exact_index, _, ids = self._state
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
        _, _, keywords, ids = self._state
        terms, matched, hits = keywords.search(text, k)
        return {
            "terms": terms,
            "matched": matched,
            "results": [{"chunk_id": ids[p], "score": score} for p, score in hits],
        }
