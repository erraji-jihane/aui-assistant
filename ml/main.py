import logging
from contextlib import asynccontextmanager
from typing import Annotated

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from benchmark import EF_VALUES
from embedder import Embedder
from power import opt_out_of_power_throttling
from search_index import EMBEDDING_DIMS, SearchIndex
from study import EmbeddingCache, search_chunking

load_dotenv()

logger = logging.getLogger("uvicorn.error")

# Before the model loads. On Windows this keeps embedding and HNSW on the fast cores (see power.py)
FAST_CORES = opt_out_of_power_throttling()

# Load once at startup, not on every request (loading takes seconds)
embedder = Embedder()
index = SearchIndex()
study_cache = EmbeddingCache()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if FAST_CORES:
        logger.info("Windows power throttling turned off for this process: it stays on the fast cores")
    # Embedding still works without the database, so a failure here doesn't stop the service
    try:
        logger.info("Search index loaded with %d chunks. HNSW: %s", index.rebuild(), index.stats)
    except Exception:
        logger.exception("Search index not loaded: /search answers 503 until /reindex succeeds")
    yield


app = FastAPI(title="AUI Assistant - ML Service", lifespan=lifespan)


class EmbedRequest(BaseModel):
    texts: list[str]


class EmbedResponse(BaseModel):
    embeddings: list[list[float]]


class SearchRequest(BaseModel):
    vectors: list[list[float]] = Field(min_length=1)
    k: int = Field(default=5, ge=1, le=50)
    # HNSW's beam width: higher misses fewer true neighbors but compares more chunks. Default 50
    ef_search: int | None = Field(default=None, ge=1, le=1000)
    # Compare with every chunk instead of walking the HNSW graph: the exact answer, to check HNSW against
    exact: bool = False


class SearchHit(BaseModel):
    chunk_id: str
    score: float


class SearchResponse(BaseModel):
    results: list[list[SearchHit]]  # one ranked list per input vector
    compared: list[int]  # how many chunks each search compared the vector with, out of `indexed`
    method: str  # "hnsw" or "exact"
    indexed: int


class KeywordSearchRequest(BaseModel):
    text: str = Field(min_length=1)
    k: int = Field(default=5, ge=1, le=50)


class KeywordResults(BaseModel):
    terms: list[str]  # the words searched for: lowercased, plurals folded, stopwords dropped
    matched: int  # how many chunks contain at least one of them
    results: list[SearchHit]  # ranked by BM25 score


class KeywordSearchResponse(KeywordResults):
    indexed: int


class QueryRequest(BaseModel):
    text: str = Field(min_length=1)
    # What to embed when the text is longer than the model reads (the API splits it). Default: the text whole
    parts: list[str] | None = Field(default=None, min_length=1)
    k: int = Field(default=5, ge=1, le=50)
    ef_search: int | None = Field(default=None, ge=1, le=1000)


class QueryResponse(BaseModel):
    tokens: int  # in the text, counting [CLS] and [SEP], so it compares directly to max_tokens
    max_tokens: int
    embeddings: list[list[float]]  # one per part
    meaning: list[list[SearchHit]]  # HNSW results, one ranked list per part
    compared: list[int]  # how many chunks each HNSW search compared, out of `indexed`
    keywords: KeywordResults  # BM25 results for the whole text
    similarity: dict[str, float]  # cosine with the closest part, for every chunk either search returned
    indexed: int


class BenchmarkRequest(BaseModel):
    queries: list[str] = Field(min_length=1, max_length=500)  # questions, embedded like a search
    k: int = Field(default=5, ge=1, le=50)
    ef_values: list[Annotated[int, Field(ge=1, le=1000)]] = Field(default=EF_VALUES, min_length=1, max_length=12)


class StudySearchRequest(BaseModel):
    chunks: list[str] = Field(min_length=1, max_length=20_000)  # one chunking of every document
    queries: list[str] = Field(min_length=1, max_length=500)
    k_values: list[Annotated[int, Field(ge=1, le=50)]] = Field(min_length=1, max_length=10)
    ef_values: list[Annotated[int, Field(ge=1, le=1000)]] = Field(min_length=1, max_length=10)


class ReindexResponse(BaseModel):
    indexed: int
    hnsw: dict  # how the graph came out: nodes per layer, links per node, build time


@app.get("/health")
def health_check():
    return {"status": "healthy"}

class TokenizeResponse(BaseModel):
    counts: list[int]
    max_tokens: int


@app.post("/tokenize", response_model=TokenizeResponse)
def tokenize(request: EmbedRequest):
    # Counts include the [CLS] and [SEP] tokens the model adds, so they compare directly to max_tokens
    return {"counts": embedder.count_tokens(request.texts), "max_tokens": embedder.max_tokens}


@app.post("/embed", response_model=EmbedResponse)
def embed(request: EmbedRequest):
    return {"embeddings": embedder.embed(request.texts).tolist()}


@app.post("/search", response_model=SearchResponse)
def search(request: SearchRequest):
    if index.size is None:
        raise HTTPException(status_code=503, detail="Search index is not loaded")
    if any(len(vector) != EMBEDDING_DIMS for vector in request.vectors):
        raise HTTPException(status_code=422, detail=f"Vectors must have {EMBEDDING_DIMS} numbers")
    results, compared = index.search(request.vectors, request.k, request.ef_search, request.exact)
    return {
        "results": results,
        "compared": compared,
        "method": "exact" if request.exact else "hnsw",
        "indexed": index.size,
    }


@app.post("/keyword-search", response_model=KeywordSearchResponse)
def keyword_search(request: KeywordSearchRequest):
    if index.size is None:
        raise HTTPException(status_code=503, detail="Search index is not loaded")
    return {**index.keyword_search(request.text, request.k), "indexed": index.size}


@app.post("/query", response_model=QueryResponse)
def query(request: QueryRequest):
    """Everything one search needs, in one round trip: the token count, the embedding, and both searches.
    Done as separate calls, each extra round trip cost the API 5 ms, and 15 ms after a pause."""
    if index.size is None:
        raise HTTPException(status_code=503, detail="Search index is not loaded")
    tokens = embedder.count_tokens([request.text])[0]
    vectors = embedder.embed(request.parts or [request.text])
    return {
        "tokens": tokens,
        "max_tokens": embedder.max_tokens,
        "embeddings": vectors.tolist(),
        **index.query(vectors, request.text, request.k, request.ef_search),
        "indexed": index.size,
    }


@app.post("/benchmark")
def run_benchmark(request: BenchmarkRequest):
    """Our HNSW vs FAISS's HNSW and exact search on the indexed chunks: recall@k and query time at each
    efSearch (see benchmark.py). Takes a few seconds: every query is timed several times."""
    if index.size is None:
        raise HTTPException(status_code=503, detail="Search index is not loaded")
    if index.size == 0:
        raise HTTPException(status_code=409, detail="Nothing is indexed yet: upload a document first")
    return index.benchmark(embedder.embed(request.queries), request.k, sorted(set(request.ef_values)))


@app.post("/study/search")
def study_search(request: StudySearchRequest):
    """The configuration study's searches over one chunking of the documents (see study.py). Builds its own
    embeddings and indexes in memory; the live index isn't touched."""
    return search_chunking(embedder, study_cache, request.chunks, request.queries,
                           sorted(set(request.k_values)), sorted(set(request.ef_values)))


@app.post("/reindex", response_model=ReindexResponse)
def reindex():
    return {"indexed": index.rebuild(), "hnsw": index.stats}
