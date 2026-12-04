# AUI Assistant

Ask a question about Al Akhawayn University's policies, courses or campus life, and get an answer grounded in the official AUI documents, with the source passages shown.

AUI's official information (catalog, student handbook, policies, academic calendar) is spread across dozens of PDFs. AUI Assistant turns those PDFs into a searchable knowledge base and answers students' questions with retrieval-augmented generation (RAG). The retrieval layer is a **Hierarchical Navigable Small World (HNSW) vector index implemented from scratch**, validated against brute-force search and benchmarked against FAISS. A built-in evaluation view measures retrieval quality (recall@k, MRR).

Full product requirements: [docs/PRD.md](docs/PRD.md).

| Knowledge base | Document inspector |
|---|---|
| ![Knowledge base page with the student handbook uploaded](docs/screenshots/knowledge-base.png) | ![Inspector: pipeline results and each passage's token count against the model's 256-token limit](docs/screenshots/inspector.png) |

## Status

Personal project in active development, started October 2026.

| Milestone | Scope | Status |
|---|---|---|
| M0 | Full stack runs locally (React, Express, FastAPI, Postgres) | Done |
| M1 | Ingestion: upload → extract text → chunk → embed → store | Done |
| | Document inspector (chunk, token and embedding diagnostics) | Done |
| M2 | Retrieval with FAISS + student chat UI | Done (hybrid search, answers cite their sources, follow-up questions work) |
| M3 | HNSW from scratch replaces FAISS | Planned |
| M4 | Evaluation view (recall@k, MRR) | Planned |
| M5 | HNSW vs FAISS benchmark | Planned |
| M6 | Configuration study with Benjamini–Hochberg correction | Planned |
| M7 | Public deployment | To do (database ready) |

**Not built yet:** HNSW, evaluation and deployment. Today the app ingests documents, finds passages by meaning and by keywords, writes an answer that cites them, and keeps the conversation going with follow-up questions. Retrieval quality has only been spot-checked on 19 hand-labelled questions (see the engineering notes).

**Deployment plan (to do):**
- [x] PostgreSQL on Neon, migrations applied
- [ ] ML service on a free host. Free tiers give about 512 MB of memory, which PyTorch exceeds, so the plan is to serve the same all-MiniLM-L6-v2 model through ONNX (`fastembed`) instead
- [ ] API and web app on Vercel
- [ ] Read-only mode for the public demo, so visitors can't upload or delete documents

## Architecture

```
 Browser (React + Vite + Tailwind)
        │  HTTP / JSON
        ▼
 API server (Node.js, Express, Prisma)  ──────►  PostgreSQL
        │  HTTP / JSON                           documents, chunks, embeddings
        ├──────────────────────────────────────►  Claude API (Haiku 5.5)
        │                                          rewrites follow-ups for search,
        │                                          writes the answer from the passages
        ▼
 ML service (Python, FastAPI, sentence-transformers)
    /embed            text → 384-dim normalized vectors (all-MiniLM-L6-v2)
    /tokenize         exact token counts from the model's own tokenizer
    /search           k closest chunks for a vector (FAISS, exact search, in memory)
    /keyword-search   k best chunks for the words of a text (BM25, written from scratch, in memory)
    /reindex          rebuilds both indexes from Postgres after chunks change
```

- **API server** (`api/`): handles uploads, PDF text extraction, chunking, and all database access through Prisma. It calls the ML service over HTTP.
- **ML service** (`ml/`): a Python service, because the embedding model, FAISS and the HNSW index all live in the Python ecosystem. It loads the model once at startup, embeds a whole document's chunks in one batched request, and keeps both search indexes in memory, built from Postgres.
- **Web** (`web/`): an Ask page (a conversation with cited answers), a knowledge-base page (upload, list, delete), and an inspector that shows how each document was processed.

### Ingestion pipeline

1. **Upload:** a PDF or text file (up to 20 MB) is received in memory with multer.
2. **Extract:** the text is pulled out of the PDF. Scanned PDFs are rejected because they contain no text.
3. **Clean:** dot leaders ("Switchboard.......... 9") become a colon ("Switchboard: 9"), because the model counts every dot as a token. The stored text stays as extracted, so re-processing always applies the current rules.
4. **Chunk:** the text is split into 120-word passages, each repeating the last 20 words of the previous one, so no sentence is lost at a boundary.
5. **Embed:** all passages go to the ML service in one request and come back as 384-number vectors, normalized so cosine similarity is a dot product.
6. **Store:** the document and its passages are written in a single Postgres transaction, after the slow embedding call has finished.

### Search pipeline

Two searches run side by side, because each one finds what the other misses. Search by meaning understands that "Can I have a car on campus?" is about the driving regulations, even though the words differ. Search by keywords finds exact terms such as a course code (`FYE 1101`) or an office's phone extension, which an embedding blurs.

1. **Count tokens:** the text is measured with the model's own tokenizer.
2. **Chunk only if needed:** a question fits the model, so it's embedded whole. Text past the 256-token limit is split with the same chunker as documents, because the model would otherwise ignore everything after the limit.
3. **Embed:** the same model as ingestion, because vectors from different models can't be compared.
4. **Search by meaning:** FAISS compares each vector with every stored passage (exact search). When a long text was split, a passage keeps its best score across the parts.
5. **Search by keywords** (at the same time): the text is split into lowercase words without stopwords ("What is FYE 1101?" → `fye`, `1101`), and BM25 scores each passage by how many of those words it contains, how rare they are across passages, and how long the passage is.
6. **Combine:** each search nominates its top k passages, and Reciprocal Rank Fusion merges them by rank, not score, because the two scores aren't on the same scale. Passages both searches chose come first, then the best of each.
7. **Look up:** Express finds the winning chunk IDs in Postgres and adds the text and the document name.
8. **Answer:** the passages and the question go to Claude. Each passage is sent as its own document with the Citations feature on, so the response quotes the exact text it used and points back to that passage.

If the answer can't be written (no API key, or the API is unreachable), the page still shows the passages.

### Follow-up questions

The Ask page is a conversation. The browser keeps it (in the tab's session storage) and sends the earlier turns with each new question, so the API stays stateless.

1. **Rewrite for search:** a follow-up such as "And what about freshmen?" is rewritten by Claude, using the conversation, into a question that stands on its own ("What are the rules for having a car on campus as a freshman?"). That question is what gets embedded and searched. The page shows it under the question.
2. **Answer with context:** the earlier turns go to Claude as plain messages, and only the latest question carries the passages as cited documents, so each citation still points to a passage on the page.

Only the last 6 turns are sent. Long pasted text isn't rewritten, and if the rewrite fails the question is searched as written.

Postgres stays the source of truth and the two search indexes are a copy of it in memory, so every upload, re-process and delete triggers a rebuild.

## Engineering notes

**Chunk size was chosen by measurement, not by rule of thumb.** The embedding model reads at most 256 tokens and silently ignores the rest. The usual estimate (≈1.3 tokens per word) said 200-word chunks were safe, but counting with the model's own tokenizer on real AUI documents showed otherwise. Course codes such as `CSC 4352` cost about 1.5 tokens per word.

| Chunk size | Student handbook: chunks cut off | Course catalog: chunks cut off |
|---|---|---|
| 200 words | 84 of 220 (38%) | 7 of 9 |
| 120 words | 3 of 352 (0.9%) | 0 of 14 |
| **120 words, dot leaders collapsed** (current) | **1 of 352 (0.3%)** | |

Two of those 3 chunks were the phone directory, where dot leaders between each office and its extension cost one token per dot: 2,000 and 925 tokens, so the model read only the first entries. Collapsing each run of dots into a colon brought them to 179 and 183 tokens. The last chunk over the limit (282 tokens) loses only its tail, which the next chunk repeats as its overlap.

**The document inspector** exists to catch problems like this. For every document it shows the pipeline results, each chunk's exact token count against the model's limit, the measured overlap, every embedding as a heat strip, and how similar consecutive chunks are. It can re-process a document with the current settings from its stored text.

**Hybrid search was checked on labelled questions before it replaced meaning-only search, and the textbook settings made it worse.** On 19 questions labelled with every passage that holds the answer (10 exact lookups such as phone extensions and course codes, 9 questions worded differently from the handbook), counting a question as answered when one of those passages is in the top 5:

| Search | Exact lookups | Meaning questions | Total | MRR@5 |
|---|---|---|---|---|
| Meaning only (before) | 6 of 10 | 9 of 9 | 15 of 19 | 0.67 |
| Keywords only | 8 of 10 | 5 of 9 | 13 of 19 | 0.51 |
| Hybrid, merging each search's top 50 (the usual setting) | 5 of 10 | 9 of 9 | 14 of 19 | 0.61 |
| **Hybrid, merging each search's top 5** (current) | **9 of 10** | **9 of 9** | **18 of 19** | **0.70** |

Merging deep lists let passages that both searches ranked around 30th outrank a passage one search ranked first, which is exactly the course-code or phone-number match hybrid search is for. Merging only each search's top k fixed that without losing any meaning question. The phone directory is where keywords help most: a passage listing 20 offices and their extensions gets one vector for all of them, so a question about one office matches a dedicated section better, while BM25 matches the office's exact name. (Measured after collapsing dot leaders; before it, hybrid got 17 of 19.) The set is small and written by hand, so these numbers are a sanity check. M4 will measure retrieval properly.

**Follow-ups are rewritten before they're searched, because on their own they find the wrong passages.** In a conversation about cars on campus, the follow-up "And what about freshmen?" searched as written returns course-level and attendance passages (top score 0.52). Rewritten as "What are the rules for having a car on campus as a freshman?", it returns the driving and parking regulations (top score 0.65).

## Run it locally

Requirements: Node.js 20+, Python 3.11+, PostgreSQL.

**1. Database and API** (port 4000)

```bash
cd api
npm install
cp .env.example .env        # then set DATABASE_URL and ANTHROPIC_API_KEY
npx prisma migrate dev      # creates the tables
npm run dev
```

**2. ML service** (port 8000). The first start downloads the embedding model (about 90 MB).

```bash
cd ml
python -m venv .venv
source .venv/Scripts/activate   # Windows (Git Bash); on macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # then set DATABASE_URL, the same database as the API
uvicorn main:app --reload --port 8000
```

**3. Web app** (port 5173)

```bash
cd web
npm install
npm run dev
```

Open http://localhost:5173, upload a PDF, then ask about it from the Ask page. `GET http://localhost:4000/api/health` reports whether the API and the ML service are both up.

## API

| Method | Endpoint | What it does |
|---|---|---|
| `GET` | `/api/health` | Health of the API and the ML service |
| `POST` | `/api/ask` | Find the best passages and write an answer that cites them (JSON: `query`, optional `k`, optional `mode`, optional `history`: earlier `{ question, answer }` turns, oldest first) |
| `POST` | `/api/search` | Find the best passages only, and report how the text was processed (JSON: `query`, optional `k`, optional `mode`: `hybrid` by default, or `meaning` or `keywords` to run one search alone) |
| `POST` | `/api/upload` | Upload a PDF or text file (form field `file`): extract, chunk, embed, store |
| `GET` | `/api/documents` | List documents with their chunk counts |
| `GET` | `/api/documents/:id` | Short summary of one document |
| `GET` | `/api/documents/:id/inspect` | Full diagnostics: chunks, exact token counts, overlap, embeddings, similarity |
| `POST` | `/api/documents/:id/reprocess` | Re-chunk and re-embed a document from its stored text |
| `DELETE` | `/api/documents/:id` | Delete a document and, by cascade, its chunks |

ML service: `POST /embed` and `POST /tokenize` take `{ "texts": [...] }`, `POST /search` takes `{ "vectors": [...], "k": 5 }`, `POST /keyword-search` takes `{ "text": "...", "k": 5 }`, and `POST /reindex` rebuilds both indexes. Interactive docs are at http://localhost:8000/docs.

## Project structure

```
api/    Express + Prisma API (routes → controllers → services)
ml/     FastAPI embedding and search service
web/    React + Vite + Tailwind frontend
docs/   Product requirements (PRD.md)
```

## Tech stack

TypeScript, React 19, Vite, Tailwind CSS · Node.js, Express 5, Prisma 6, multer, pdf-parse · PostgreSQL · Python, FastAPI, sentence-transformers (all-MiniLM-L6-v2), FAISS, BM25 (written from scratch) · Claude API (Haiku 5.5, Citations). Coming in M3: an HNSW index written from scratch.
