# Test sets

Questions with known answers, used by the evaluation page to measure retrieval (recall@k and MRR). Each file is one test set.

```json
{
  "name": "Student handbook 2026-2027",
  "description": "What the set covers",
  "questions": [
    {
      "id": "library-phone",
      "question": "What is the library's phone number?",
      "kind": "exact",
      "answers": ["Library: 2190"]
    }
  ]
}
```

- **`kind`**: `exact` when the question looks up a name, number or code that appears in the documents (a phone extension, a course code, a fee). `meaning` when it's asked in different words from the documents ("Can I keep a cat in my dorm room?" for "Animals or pets are not permitted in all AUI residences").
- **`answers`**: short quotes copied from the passages that answer the question. A passage counts as relevant when it contains one of the quotes. List a quote for **every** passage that answers, or recall will look better than it is.

## Why quotes and not chunk IDs

Chunk IDs change every time a document is re-processed, and the configuration study re-chunks documents with different sizes. A quote finds its passage again whatever the chunking.

Matching ignores case, accents and punctuation, so "Health Center : 2057" matches "Health Center: 2057" and dot leaders don't matter. Keep each quote under about 20 words: chunks overlap by 20 words, so a quote that short always fits whole inside at least one chunk.

## Adding questions from the app

The Feedback page can add a question to a test set: from a student's unhelpful answer, or any rated answer. The admin selects the quotes in the passages that answer it, and the API checks that every quote is in a passage, refuses a question the set already asks, gives the question an id made from its words, and appends it to the file in this same layout. Edit the file by hand to remove or fix a question.

## Checking labels

The evaluation reports every quote it can't find in any passage (a typo, or a document that isn't uploaded). A question whose quotes all go unfound is skipped, not scored as a miss.

## Answer support

`python eval/answer_support.py --summary` recounts the recorded run of 16 December 2026
(`benchmarks/answer-support.json`). Without `--summary` it asks all 32 questions again through
the live API; answers vary slightly between runs.

The script checks whether a cited passage holds a labelled quote, not whether the answer's
wording is correct. Answers citing other passages or none were looked at by hand: campus
security was correct, the SSE extension was wrong (2427 instead of 2114), and the campus
shuttle answer was not checked (it said "not found" when asked again).
