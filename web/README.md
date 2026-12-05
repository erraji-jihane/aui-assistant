# AUI Assistant: web app

The React frontend for AUI Assistant. See the [root README](../README.md) for the whole project.

## Pages

- **Ask** (`#/ask`): a conversation. A first visit offers starter questions by topic. Write a question and get an answer whose numbered sources link to the passages it came from, each with the PDF pages it covers, then ask follow-ups. Each turn has a thumbs up and down; a thumbs-down asks, optionally, what the student was looking for. A follow-up shows the standalone question it was searched as. Each turn can also show how its sources were found: the token count, whether the text was chunked, the search by meaning (how many passages the HNSW index compared) and the text's vector, the words the keyword search looked for, and how the two searches were combined. Each source shows where each search ranked it. The conversation is kept for the browser tab, so it survives opening a passage in the Inspector.
- **Knowledge base** (`#/`): upload PDFs by drag-and-drop or by browsing, see every document with its number of passages, and delete documents.
- **Evaluation** (`#/evaluation`): pick a test set from `eval/` and the number of results per question, then run it. Shows hybrid search's scores (answered in the top k, recall@k, MRR), the three searches side by side, and every question with where each search ranked its first answering passage. A question opens to its answer quotes and each search's top k, with the passages that answer checked. Below, the run history: every past run with its scores, the change since the previous run at the same k, and the git commit; a run opens to its settings and the questions that are now found, now missed or moved.
- **Feedback** (`#/feedback`, for admins): what students said about their answers. The unhelpful answers nobody has reviewed come first, each with the student's comment, the sources they saw and the answer. Each can be added to a test set, marked as missing from the documents, or dismissed. Adding to a test set opens a search of the documents: select a short phrase in each passage that answers and add it as a quote; passages that contain a quote are checked.
- **Inspector** (`#/inspect/<documentId>`): how one document was processed.
  - **Overview:** the pipeline results (file → words → passages → vectors → searchable) and a chart of each passage's token count against the model's 256-token limit.
  - **Passages:** search and browse passages, with the PDF pages each covers, the overlap highlighted, the part the model can't read crossed out, and each embedding as a heat strip.
  - **Similarity:** how similar each passage is to the previous one (dips mark new sections), plus a passage × passage similarity grid for smaller documents.

## Run

```bash
npm install
npm run dev     # http://localhost:5173
```

The app talks to the API at `http://localhost:4000` by default. Set `VITE_API_URL` to point it elsewhere.

## Structure

```
src/
  App.tsx             header and hash-based routing between the pages
  pages/              AskPage, DocumentsPage, EvaluationPage, FeedbackPage, InspectorPage
  components/         charts (vector strip, similarity charts, token chart), Pipeline, StatTile,
                      AddToTestSet (the form that turns feedback into a test question), RunHistory
  lib/api.ts          API URL, response types, formatting helpers
```

Built with React 19, TypeScript, Vite, Tailwind CSS 3 and lucide-react icons. The font is Manrope.
