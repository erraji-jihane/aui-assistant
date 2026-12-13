# AUI Assistant

Ask a question about Al Akhawayn University's policies, courses or campus life, and get an answer grounded in the official AUI documents, with the source passages shown.

AUI's official information (catalog, student handbook, policies, academic calendar) is spread across dozens of PDFs. AUI Assistant turns those PDFs into a searchable knowledge base and answers students' questions with retrieval-augmented generation (RAG). The retrieval layer is a **Hierarchical Navigable Small World (HNSW) vector index implemented from scratch**, validated against brute-force search and benchmarked against FAISS. A built-in evaluation view measures retrieval quality (recall@k, MRR), and a configuration study compares 72 combinations of chunking and search settings with paired tests and a Benjamini–Hochberg correction.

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
| M3 | HNSW from scratch replaces FAISS | Done (validated against exact search) |
| M4 | Evaluation view (recall@k, MRR) | Done (32 labelled questions, the three searches compared) |
| M5 | HNSW vs FAISS benchmark | Done (same work per query as FAISS's HNSW; overtakes exact search between 5,000 and 10,000 vectors) |
| M6 | Configuration study with Benjamini–Hochberg correction | Done (72 configurations; see the engineering notes) |
| M7 | Public deployment | To do (database ready) |

**Not built yet:** deployment. Today the app ingests documents, finds passages by meaning and by keywords, writes an answer that cites them, and keeps the conversation going with follow-up questions. The evaluation page measures retrieval on a test set of 32 questions with known answers (see the engineering notes) and keeps a history of runs. Students rate each answer, and admins turn unhelpful answers into new test questions from the Feedback page. Two more views under Evaluation benchmark the HNSW index against FAISS and run the configuration study.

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
        │  HTTP / JSON                           documents, chunks, embeddings,
        │                                        feedback, evaluation runs, studies
        ├──────────────────────────────────────►  Gemini API (3.5 Flash-Lite)
        │                                          rewrites follow-ups for search,
        │                                          writes the answer from the passages
        ▼
 ML service (Python, FastAPI, sentence-transformers)
    /embed            text → 384-dim normalized vectors (all-MiniLM-L6-v2)
    /tokenize         exact token counts from the model's own tokenizer
    /search           k closest chunks for a vector (HNSW, written from scratch; exact FAISS search on request)
    /keyword-search   k best chunks for the words of a text (BM25, written from scratch)
    /query            everything one question needs in one call: token count, embedding, both searches
    /reindex          rebuilds the indexes (in memory) from Postgres after chunks change
    /benchmark        our HNSW against FAISS's HNSW and exact search: recall@k and query time
    /study/search     both searches over one chunking of the documents, in a temporary index
```

- **API server** (`api/`): handles uploads, PDF text extraction, chunking, and all database access through Prisma. It calls the ML service over HTTP.
- **ML service** (`ml/`): a Python service, because the embedding model, FAISS and the HNSW index all live in the Python ecosystem. It loads the model once at startup, embeds a whole document's chunks in one batched request, and keeps its search indexes in memory, built from Postgres.
- **Web** (`web/`): an Ask page (a conversation with cited answers, PDF page numbers on every source, and a thumbs up or down on each turn), a knowledge-base page (upload, list, delete), an inspector that shows how each document was processed, an Evaluation section (the test-set evaluation with its run history, the HNSW vs FAISS benchmark, and the configuration study), and a Feedback page for admins.

### Ingestion pipeline

1. **Upload:** a PDF or text file (up to 20 MB) is received in memory with multer.
2. **Extract:** the text is pulled out of the PDF. Scanned PDFs are rejected because they contain no text.
3. **Clean:** dot leaders ("Switchboard.......... 9") become a colon ("Switchboard: 9"), because the model counts every dot as a token. The stored text stays as extracted, so re-processing always applies the current rules.
4. **Chunk:** the text is split into 120-word passages, each repeating the last 20 words of the previous one, so no sentence is lost at a boundary. Each passage of a PDF records the pages it covers, read from the "-- 22 of 126 --" line the PDF parser writes at the end of every page, so a source can say "p. 22".
5. **Embed:** all passages go to the ML service in one request and come back as 384-number vectors, normalized so cosine similarity is a dot product.
6. **Store:** the document and its passages are written in a single Postgres transaction, after the slow embedding call has finished.

### Search pipeline

Two searches run on every question, because each one finds what the other misses. Search by meaning understands that "Can I have a car on campus?" is about the driving regulations, even though the words differ. Search by keywords finds exact terms such as a course code (`FYE 1101`) or an office's phone extension, which an embedding blurs. Steps 1 to 5 happen in a single call to the ML service (`/query`).

1. **Count tokens:** the text is measured with the model's own tokenizer.
2. **Chunk only if needed:** a question fits the model, so it's embedded whole. Text past the 256-token limit is split with the same chunker as documents and sent again, because the model would otherwise ignore everything after the limit.
3. **Embed:** the same model as ingestion, because vectors from different models can't be compared.
4. **Search by meaning:** the HNSW index walks a graph of the passages toward the ones closest to the vector, comparing it with only part of them (about 285 of 352 today; the share shrinks as documents are added). When a long text was split, a passage keeps its best score across the parts.
5. **Search by keywords:** the text is split into lowercase words without stopwords ("What is FYE 1101?" → `fye`, `1101`), and BM25 scores each passage by how many of those words it contains, how rare they are across passages, and how long the passage is.
6. **Combine:** each search nominates its top k passages, and Reciprocal Rank Fusion merges them by rank, not score, because the two scores aren't on the same scale. Passages both searches chose come first, then the best of each.
7. **Look up:** Express finds the winning chunk IDs in Postgres and adds the text, the document name and the pages. The similarity score shown with each passage comes from the ML service, which holds every vector in memory, so the stored embeddings aren't read.
8. **Answer:** the passages and the question go to Gemini. Each passage is sent as a numbered document, and the answer comes back as JSON in a fixed schema: its parts, each with the documents it relies on and a quote from each. The API keeps a citation only if its quote really is in that passage (spacing aside), so a source can't be invented.

If the answer can't be written (no API key, or the API is unreachable), the page still shows the passages.

### Follow-up questions

The Ask page is a conversation. The browser keeps it (in the tab's session storage) and sends the earlier turns with each new question, so the API stays stateless.

1. **Rewrite for search:** a follow-up such as "And what about freshmen?" is rewritten by Gemini, using the conversation, into a question that stands on its own ("What are the rules for having a car on campus as a freshman?"). That question is what gets embedded and searched. The page shows it under the question.
2. **Answer with context:** the earlier turns go to Gemini as plain messages, and only the latest question carries the passages as cited documents, so each citation still points to a passage on the page.

Only the last 6 turns are sent. Long pasted text isn't rewritten, and if the rewrite fails the question is searched as written.

### Feedback

Each turn asks "Did this help?". A thumbs-down also asks what the student was looking for (optional), because those questions show what the documents or the search are missing. The API stores the question, what was searched, the answer, and a copy of the sources shown (document, passage number, pages), not chunk IDs, because re-processing a document replaces its chunks. It stores no account or personal data, and the comment box asks students to leave personal details out. A student can change their vote afterwards.

### The admin loop: from feedback to measurement

Feedback is only useful if someone acts on it, so the app closes the loop:

1. **Review:** the Feedback page lists the unhelpful answers nobody has looked at, with the student's comment, the sources they saw and the answer.
2. **Decide:** each one is either *added to a test set*, *missing from the documents* (no document answers it: a list of what to upload next), or *dismissed*.
3. **Add to a test set:** the admin searches the documents, selects a short phrase in every passage that answers, and saves. The API checks that every quote is in a passage (otherwise the evaluation couldn't score the question), refuses a question the set already asks, gives it an id from its words, and appends it to the JSON file in the same layout as the hand-written questions, so `git diff` shows only the new lines. Writes go one at a time, through a temporary file renamed into place.
4. **Measure:** every evaluation run is saved with its scores, where each search ranked each question, the settings that shape retrieval (chunk size and overlap, fusion settings) and the git commit, marked when the code had uncommitted changes. The Evaluation page lists past runs and compares each with the previous run at the same k: which questions are now found, now missed, or moved, and which are new.

So a student's "this didn't help" becomes a test question, and every later change to chunking or search is checked against it.

Postgres stays the source of truth and the search indexes are a copy of it in memory, so every upload, re-process and delete triggers a rebuild.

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

Merging deep lists let passages that both searches ranked around 30th outrank a passage one search ranked first, which is exactly the course-code or phone-number match hybrid search is for. Merging only each search's top k fixed that without losing any meaning question. The phone directory is where keywords help most: a passage listing 20 offices and their extensions gets one vector for all of them, so a question about one office matches a dedicated section better, while BM25 matches the office's exact name. (Measured after collapsing dot leaders; before it, hybrid got 17 of 19.) The set is small and written by hand, so these numbers are a sanity check. The evaluation below grew it to 32 questions.

**HNSW was validated against exact search before it replaced FAISS.** The index follows the original paper (Malkov & Yashunin), with NumPy only for the dot products: M = 16 links per node (32 on layer 0), efConstruction = 200. On the handbook it builds 3 layers of 352, 25 and 5 passages in under a second. Unit tests check it against brute force on random data: identical results when efSearch covers every node, recall@10 ≥ 0.95, a correct top-1 on 95%+ of queries, and a graph where every node can be reached. On 30 real questions against FAISS's exact search:

| efSearch | recall@5 | top-1 correct | Passages compared (of 352) | HNSW time | Exact (FAISS) time |
|---|---|---|---|---|---|
| 5 | 0.980 | 100% | 111 | 0.3 ms | 0.07 ms |
| 20 | 1.000 | 100% | 203 | 0.6 ms | 0.02 ms |
| **50** (default) | **1.000** | **100%** | **285** | **1.0 ms** | **0.02 ms** |
| 100 | 1.000 | 100% | 332 | 1.0 ms | 0.02 ms |

Times vary from run to run; the comparison counts don't.

Two findings. First, at 352 passages HNSW compares most of them and is slower than FAISS's brute force, which is optimized C++ against plain Python. HNSW's cost grows roughly with the logarithm of the collection size and brute force grows linearly, so the gap reverses on large collections; the M5 benchmark below measures where. Second, the standard neighbor heuristic cut nodes off the graph when vectors were identical (44 of 260 unreachable in a test), which is what uploading the same PDF twice would do. Keeping the closest skipped candidates as links (the paper's *keepPrunedConnections*) keeps every node reachable, at the cost of 20 to 35% more comparisons.

**Most of the slowness was Windows, not the code.** On a laptop with a hybrid CPU (an Intel i5-1245U: 2 performance cores and 8 efficiency cores), Windows 11 moves any process that keeps the CPU busy for a few seconds onto the efficiency cores. Embedding a document did exactly that, and the ML service stayed there: every embedding ran about 3 times slower and every small NumPy call in HNSW about 5 times slower. The ML service now opts out at startup through the documented `SetProcessInformation` API (`ml/power.py`; it does nothing on other systems). Second, a search used to make four calls to the ML service, three of them one after another. Each round trip cost about 5 ms, and after a pause between questions each one waited for the CPU to wake up again. Now one call (`/query`) does it all. That call also returns each passage's similarity score, so the API no longer reads the stored embeddings, which had been 6 of the 8 ms of its database lookup.

| Measured on the laptop above | Before | Fast cores | Fast cores and one call (current) |
|---|---|---|---|
| A search, questions back to back | 106 ms | 41 ms | **24 ms** |
| A search, questions 7 s apart | not measured | 91 to 182 ms | **29 to 50 ms** |
| Embedding the student handbook (352 chunks) | 26.2 s | **10.2 s** | |
| Rebuilding the search indexes | 4.0 s | **0.9 s** | |

These didn't help: changing PyTorch's thread count (its default of 10 was fastest), the embedding batch size (no consistent difference; the same run took 9 to 19 s as the laptop heated up), and calling `127.0.0.1` instead of `localhost` (3 ms). The 19 labelled questions give the same results as before.

**Retrieval is measured on 32 questions with known answers (M4).** The test set (`eval/student-handbook.json`) has 15 exact lookups (phone extensions, course codes, fees) and 17 questions worded differently from the handbook. Each question is labelled with short quotes from every passage that answers it, not with chunk IDs, so the labels survive re-chunking (format in [eval/README.md](eval/README.md)). The evaluation page runs every question through the same search the Ask page uses and scores the top 5:

| Search | Exact lookups | Meaning questions | Answered in top 5 | Recall@5 | MRR@5 |
|---|---|---|---|---|---|
| Meaning only | 9 of 15 | 17 of 17 | 26 of 32 | 0.76 | 0.68 |
| Keywords only | 11 of 15 | 10 of 17 | 21 of 32 | 0.57 | 0.53 |
| **Hybrid** (current) | **12 of 15** | **17 of 17** | **29 of 32** | **0.83** | **0.67** |

Recall@5 is the share of the passages that answer which made the top 5, averaged over questions. MRR is 1 divided by the rank of the first one (1, ½, ⅓…, or 0 when none is in the top 5), averaged. Hybrid finds an answer for more questions but sometimes ranks it a little lower than meaning search alone, so its MRR is about the same. With 10 results per question it answers 31 of 32, with 20 all of them.

The three questions hybrid misses at 5 results:
- *Phone number of the Language Center:* the phone directory is split across two passages, and every search returns the first half; the extension is in the second.
- *How much is the registration fee?:* keyword search ranks the answer 3rd, but in the merge it ties with the passage meaning search ranked 3rd, loses the tie and comes 6th. Other tie-breaks were tested on all 32 questions: letting keyword results win ties, or alternating between the searches, answered fewer questions at 3 results (26 instead of 28) and didn't fix this one, and breaking ties by cosine similarity changed nothing. So meaning results still win ties.
- *What GPA do I need to join the honors program?:* every search returns the passage on keeping a 3.5 GPA once in the program. It has the right number, but the label counts only the passage on who can apply.

**Our HNSW does the same work per query as FAISS's HNSW, and is 5 to 12 times slower (M5).** The benchmark (Evaluation → HNSW vs FAISS, or `POST /api/benchmark`) builds FAISS's `IndexHNSWFlat` with the same settings (M = 16, efConstruction = 200, inner product) over the same vectors, and searches it and our index with the 32 test-set questions. Both are scored against exact search on recall@5 and top-1, and both count how many vectors each query is compared with. Timing runs on one thread, after a warm-up, with the settings interleaved over 5 rounds so a CPU speeding up or heating mid-run hits them all alike. On the handbook (352 passages):

| efSearch | Our recall@5 | FAISS HNSW recall@5 | Ours compared | FAISS compared | Our median time | FAISS median time |
|---|---|---|---|---|---|---|
| 5 | 0.981 | 0.944 | 109 | 87 | 122 µs | 13 µs |
| 10 | 0.994 | 0.988 | 148 | 120 | 179 µs | 15 µs |
| 20 | 1.000 | 1.000 | 203 | 173 | 272 µs | 22 µs |
| **50** (default) | **1.000** | **1.000** | **285** | **264** | **472 µs** | **40 µs** |
| 100 | 1.000 | 1.000 | 332 | 327 | 689 µs | 71 µs |
| 200 | 1.000 | 1.000 | 351 | 361 | 922 µs | 151 µs |

Exact search (FAISS `IndexFlatIP`) compares all 352 in 22 µs. Both graphs compare about the same number of vectors (ours 8% more at efSearch 50, partly from keeping pruned links), so the algorithm matches. The time gap is Python's loop and NumPy call overhead against FAISS's C++, not extra work.

To find where HNSW beats exact search, `python benchmark.py` in `ml/` grows the collection with synthetic vectors and times all three at efSearch 50. Each synthetic vector is a random point between a real chunk embedding and one of its 10 nearest neighbors, plus a little noise. Purely random vectors would all be about equally far apart, which no real collection is, and HNSW depends on the neighborhoods real data has. The results are committed in [eval/benchmarks/hnsw-scaling.json](eval/benchmarks/hnsw-scaling.json):

| Vectors | Our recall@5 | FAISS HNSW recall@5 | Ours compared | Our time | FAISS HNSW time | Exact time | Our build |
|---|---|---|---|---|---|---|---|
| 352 | 1.000 | 1.000 | 263 | 456 µs | 39 µs | 21 µs | 0.7 s |
| 1,000 | 1.000 | 1.000 | 366 | 654 µs | 79 µs | 94 µs | 3.3 s |
| 2,000 | 1.000 | 1.000 | 382 | 621 µs | 67 µs | 119 µs | 6.7 s |
| 5,000 | 0.994 | 0.994 | 346 | 640 µs | 88 µs | 508 µs | 20 s |
| **10,000** | **1.000** | **1.000** | **359** | **650 µs** | **92 µs** | **1,114 µs** | **40 s** |
| 20,000 | 0.919 | 0.956 | 355 | 704 µs | 117 µs | 2,540 µs | 78 s |
| 50,000 | 0.913 | 0.963 | 386 | 686 µs | 133 µs | 6,558 µs | 228 s |

HNSW's work stays flat, at 350 to 390 comparisons whatever the size, while exact search's grows with the collection. Our HNSW overtakes exact search between 5,000 and 10,000 vectors, and FAISS's between 352 and 1,000. Two costs come with it: building takes minutes at 50,000 vectors (FAISS: 19 s), and at efSearch 50 recall drops to about 0.92 from 20,000 vectors (FAISS keeps 0.96), so a large collection would need a wider beam. At the handbook's size, exact search would be faster, and HNSW is there to learn from and for collections that grow.

**Changing the chunk size, overlap or k didn't make retrieval measurably better (M6).** The configuration study (Evaluation → Configuration study, or `POST /api/study`) re-chunks every document under each combination of chunk size (80, 120, 160, 200 words), overlap (0, 20, 40 words), k (3, 5, 10) and efSearch (10, 50): 72 configurations. It embeds each chunking into a temporary index and scores the 32 test-set questions with the same hybrid search as the Ask page. The labels are quotes, so they find the passages that answer under any chunking. Each configuration is compared with today's settings (120 words, overlap 20, k 5, efSearch 50) on the same questions with a paired permutation test, and the p-values are corrected for testing 71 configurations with Benjamini–Hochberg, which keeps the expected share of false discoveries at 5%. Embeddings are cached by text, so a second study takes about 40 s.

| At efSearch 50 | Passages | Over the token limit | Answered at k 5 | MRR@5 | MRR p | Recall@5 |
|---|---|---|---|---|---|---|
| 80 words, overlap 20 | 586 | 0 | 26 of 32 | 0.63 | 0.60 | 0.71 |
| **120 words, overlap 20** (current) | **352** | **1** | **29 of 32** | **0.67** | | **0.83** |
| 160 words, overlap 20 | 251 | 11 | 30 of 32 | 0.71 | 0.56 | 0.79 |
| 200 words, overlap 0 | 176 | 66 (38%) | 28 of 32 | 0.77 | 0.12 | 0.82 |
| 200 words, overlap 20 | 196 | 83 (42%) | 29 of 32 | 0.76 | 0.31 | 0.82 |

- **MRR:** no configuration differs from today's settings, even before correction (smallest p = 0.08). 200-word chunks score highest (0.77 against 0.67) though 38 to 42% of them are longer than the model reads and lose their end. The test can't tell that apart from chance on 32 questions.
- **Recall:** 18 configurations differ before correction (4 better, 14 worse) and 10 after it, all worse. Each of the 10 has k 3 or 5 with 80- or 120-word chunks, mostly at overlap 40. Part of that is how recall is counted here: with more overlap, a quote lands in two passages and both count as answers, so a small k finds a smaller share of them. The 4 better ones all use k 10, which shows more passages.
- **efSearch 10 and 50 give identical results** at every chunking: with at most 878 passages, both beams find the same neighbors.

So the settings stay as they are. 200-word chunks are worth testing again on a larger test set, where a 0.1 difference in MRR would be detectable. They would need either an embedding model that reads more than 256 tokens or splitting on sentence boundaries.

**Follow-ups are rewritten before they're searched, because on their own they find the wrong passages.** In a conversation about cars on campus, the follow-up "And what about freshmen?" searched as written returns course-level and attendance passages (top score 0.52). Rewritten as "What are the rules for having a car on campus as a freshman?", it returns the driving and parking regulations (top score 0.65).

## Run it locally

Requirements: Node.js 20+, Python 3.11+, PostgreSQL.

**1. Database and API** (port 4000)

```bash
cd api
npm install
cp .env.example .env        # then set DATABASE_URL and GEMINI_API_KEY (free at aistudio.google.com/apikey)
npx prisma migrate dev      # creates the tables
npm run dev
npm test                    # optional: unit tests (evaluation metrics, chunking, study statistics, answer citations)
```

**2. ML service** (port 8000). The first start downloads the embedding model (about 90 MB).

```bash
cd ml
python -m venv .venv
source .venv/Scripts/activate   # Windows (Git Bash); on macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # then set DATABASE_URL, the same database as the API
uvicorn main:app --reload --port 8000
python -m unittest discover -s tests   # optional: HNSW against brute force, the benchmark, the study search (~30 s)
python benchmark.py                    # optional: HNSW vs FAISS from 352 to 50,000 vectors (~7 min), writes eval/benchmarks/
```

**3. Web app** (port 5173)

```bash
cd web
npm install
npm run dev
```

Open http://localhost:5173, upload a PDF, then ask about it from the Ask page. With the student handbook uploaded, the Evaluation page runs the 32-question test set, the HNSW vs FAISS benchmark and the configuration study. `GET http://localhost:4000/api/health` reports whether the API and the ML service are both up.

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
| `GET` | `/api/evaluation/test-sets` | List the test sets in `eval/` |
| `POST` | `/api/evaluation/test-sets/:id/questions` | Add a question to a test set (JSON: `question`, `kind`: `exact` or `meaning`, `answers`: quotes from the passages that answer it, optional `feedbackId`, then marked as added). 422 lists any quote found in no passage, 409 for a question already in the set |
| `POST` | `/api/evaluation/run` | Run a test set through every search mode and score it: recall@k and MRR for each question and overall (JSON: `testSet`, the file name without `.json`, optional `k`, default 5). The run is saved to the history |
| `GET` | `/api/evaluation/runs` | Past runs of a test set, newest first, with their scores, per-question ranks, settings and git commit (`?testSet=student-handbook`) |
| `POST` | `/api/benchmark` | Our HNSW against FAISS's HNSW and exact search on the current documents, with a test set's questions as queries: recall@k, top-1, vectors compared and median time at each efSearch (JSON: `testSet`, optional `k`, default 5) |
| `GET` | `/api/benchmark/scaling` | The committed scaling results from `ml/benchmark.py` (404 until it has been run) |
| `POST` | `/api/study` | Start a configuration study in the background and return it at once with 202 (JSON: `testSet`, optional `chunkSizes`, `overlaps`, `ks`, `efSearches`; today's settings are always added). 409 while another study runs |
| `GET` | `/api/study` | The latest 20 studies, newest first, with their progress |
| `GET` | `/api/study/:id` | One study with its results: every configuration's scores per question, and its paired test against today's settings (p and Benjamini–Hochberg q, for MRR and recall) |
| `POST` | `/api/feedback` | Save a verdict on one turn (JSON: `question`, `searchQuery`, `helpful`, `answer` or null, `sources`: `{ documentId, filename, chunkIndex, pageStart, pageEnd }`, optional `comment`). Returns its `id` |
| `PATCH` | `/api/feedback/:id` | Change the vote (`helpful`) or add a `comment` |
| `GET` | `/api/feedback` | The latest 200 verdicts, newest first, with counts (optional `?helpful=false`, and `?status=OPEN`, `ADDED`, `MISSING` or `DISMISSED`) |
| `PATCH` | `/api/feedback/:id/review` | An admin's review: `status` `MISSING`, `DISMISSED` or back to `OPEN` (`ADDED` is set only by adding the question to a test set) |

ML service: `POST /embed` and `POST /tokenize` take `{ "texts": [...] }`, `POST /search` takes `{ "vectors": [...], "k": 5 }` (optional `ef_search`, HNSW's beam width, default 50, and `exact: true` to compare with every chunk instead), `POST /keyword-search` takes `{ "text": "...", "k": 5 }`, `POST /query` takes `{ "text": "...", "k": 5 }` (optional `parts` to embed instead of the whole text, and `ef_search`) and returns the token count, embeddings, both searches' results and each found passage's similarity, `POST /reindex` rebuilds the indexes, `POST /benchmark` takes `{ "queries": [...], "k": 5 }` (optional `ef_values`), and `POST /study/search` takes `{ "chunks": [...], "queries": [...], "k_values": [...], "ef_values": [...] }` and searches those chunks without touching the live index. Interactive docs are at http://localhost:8000/docs.

## Project structure

```
api/    Express + Prisma API (routes → controllers → services)
ml/     FastAPI embedding and search service
web/    React + Vite + Tailwind frontend
eval/   Test sets: questions with the passages that answer them; benchmarks/ holds measured results
docs/   Product requirements (PRD.md)
```

## Tech stack

TypeScript, React 19, Vite, Tailwind CSS · Node.js, Express 5, Prisma 6, multer, pdf-parse · PostgreSQL · Python, FastAPI, sentence-transformers (all-MiniLM-L6-v2), HNSW and BM25 (both written from scratch), FAISS (exact search, the reference) · Gemini API (3.5 Flash-Lite, structured output).
