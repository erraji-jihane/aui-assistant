"""Search one chunking of the documents, for the configuration study.

The study scores retrieval on a grid of settings: chunk size, overlap, top-k and efSearch. Changing how documents
are chunked changes every passage, so each chunking needs its own embeddings and its own indexes. They're built
here in memory from the chunk texts the API sends, and thrown away afterwards: the live index the Ask page uses
is never touched.
"""
import threading
import time
from collections import OrderedDict

import numpy as np

from embedder import Embedder
from hnsw import HNSW
from keyword_index import KeywordIndex

CACHE_SIZE = 30_000  # chunk vectors kept between calls, about 46 MB; a study re-run then embeds nothing


class EmbeddingCache:
    """Vectors of recently embedded texts, so running the same study twice doesn't embed the same chunks twice.
    The same text always gets the same vector from the same model, so a cached one is exactly what embedding
    it again would return."""

    def __init__(self, size: int = CACHE_SIZE):
        self.size = size
        self._vectors: OrderedDict[str, np.ndarray] = OrderedDict()
        self._lock = threading.Lock()  # the service answers requests on several threads

    def embed(self, embedder: Embedder, texts: list[str]) -> tuple[np.ndarray, int]:
        """The vectors of `texts`, and how many of them were already cached."""
        with self._lock:
            return self._embed(embedder, texts)

    def _embed(self, embedder: Embedder, texts: list[str]) -> tuple[np.ndarray, int]:
        missing = list(dict.fromkeys(t for t in texts if t not in self._vectors))
        if missing:
            for text, vector in zip(missing, embedder.embed(missing)):
                self._vectors[text] = np.asarray(vector, dtype=np.float32)
        for text in texts:
            self._vectors.move_to_end(text)
        # Read before trimming, so a call with more texts than the cache holds still gets all of its vectors
        vectors = np.array([self._vectors[t] for t in texts], dtype=np.float32).reshape(len(texts), -1)
        while len(self._vectors) > self.size:
            self._vectors.popitem(last=False)
        return vectors, len(set(texts)) - len(missing)


def search_chunking(embedder: Embedder, cache: EmbeddingCache, chunks: list[str], queries: list[str],
                    k_values: list[int], ef_values: list[int]) -> dict:
    """Both searches for every query over these chunks.

    meaning: for each (efSearch, k), the k closest chunks to each query in an HNSW graph built over them, since
    hybrid search merges only each search's top k. keywords: each query's top max(k) by BM25; a smaller k is
    a prefix. Results are positions in `chunks`.
    """
    started = time.perf_counter()
    vectors, cached = cache.embed(embedder, chunks)
    embed_seconds = time.perf_counter() - started
    over_limit = sum(count > embedder.max_tokens for count in embedder.count_tokens(chunks))

    started = time.perf_counter()
    graph = HNSW(vectors)
    keywords = KeywordIndex(chunks)
    build_seconds = time.perf_counter() - started

    query_vectors = embedder.embed(queries)
    meaning = [
        {"ef": ef, "k": k, "results": [graph.search(vector, k, ef=ef)[0] for vector in query_vectors]}
        for ef in ef_values
        for k in k_values
    ]
    deepest = max(k_values)
    keyword_results = [[position for position, _ in keywords.search(query, deepest)[2]] for query in queries]

    return {
        "chunks": len(chunks),
        "over_limit": over_limit,  # chunks longer than the model reads: it ignores their end
        "max_tokens": embedder.max_tokens,
        "cached": cached,
        "embed_seconds": round(embed_seconds, 2),
        "build_seconds": round(build_seconds, 2),
        "meaning": meaning,
        "keywords": keyword_results,
    }
