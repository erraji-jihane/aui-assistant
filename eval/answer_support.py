"""Measures answer support: every test question goes through POST /api/ask.

  python eval/answer_support.py             run it (API + ML service up, handbook uploaded,
                                            GEMINI_API_KEY set); writes answer-support-new.json
  python eval/answer_support.py --summary   recount the recorded run in the report, no key needed
"""
import json
import re
import sys
import time
import unicodedata
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
API = "http://localhost:4000/api/ask"
RECORDED = HERE / "benchmarks" / "answer-support.json"
NEW = HERE / "answer-support-new.json"
NOT_FOUND = r"couldn.t find|could not find|not (in|found in) the (official )?documents"


def norm(text):
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return f" {re.sub(r'[^\w]+|_', ' ', text).strip()} "


def ask(question):
    body = json.dumps({"query": question["question"], "k": 5}).encode()
    request = urllib.request.Request(API, body, {"Content-Type": "application/json"})
    started = time.time()
    try:
        data = json.load(urllib.request.urlopen(request, timeout=120))
    except Exception as error:
        return {"id": question["id"], "error_msg": str(error)}
    seconds = time.time() - started

    quotes = [norm(a) for a in question["answers"]]
    holds_answer = lambda passage: any(q in norm(passage["content"]) for q in quotes)
    answer = data.get("answer")
    parts = answer["parts"] if answer else []
    cited = [p for p in parts if p["citations"]]
    not_found = bool(re.search(NOT_FOUND, " ".join(p["text"] for p in parts), re.I))
    return {
        "id": question["id"],
        "kind": question["kind"],
        "retrieval_hit": any(holds_answer(r) for r in data["results"]),
        "answered": bool(parts) and not not_found,
        "notfound": not_found,
        "parts": len(parts),
        "cited_parts": len(cited),
        "cites_answer_passage": any(
            holds_answer(data["results"][c["passage"]]) for p in cited for c in p["citations"]
        ),
        "error_msg": data.get("answerError"),
        "secs": round(seconds, 1),
    }


def summary(rows):
    ok = [r for r in rows if not r.get("error_msg")]
    count = lambda test: sum(1 for r in ok if test(r))
    hit = lambda r: r["retrieval_hit"]
    print("questions:", len(rows), "| failed requests:", len(rows) - len(ok))
    print("retrieval found the answer:", count(hit))
    print("  cites a labelled passage:", count(lambda r: hit(r) and r["answered"] and r["cites_answer_passage"]))
    print("  answered, cites other passages or none:", count(lambda r: hit(r) and r["answered"] and not r["cites_answer_passage"]))
    print("  said not found:", count(lambda r: hit(r) and r["notfound"]))
    print("retrieval missed, said not found:", count(lambda r: not hit(r) and r["notfound"]))
    print("retrieval missed, answered anyway:", count(lambda r: not hit(r) and r["answered"]))
    seconds = sorted(r["secs"] for r in ok)
    if seconds:
        print("seconds: median", seconds[len(seconds) // 2], "| max", seconds[-1],
              "| over 5 s:", sum(s > 5 for s in seconds))


if __name__ == "__main__":
    if "--summary" in sys.argv:
        summary(json.loads(RECORDED.read_text(encoding="utf-8")))
    else:
        test_set = json.loads((HERE / "student-handbook.json").read_text(encoding="utf-8"))
        rows = []
        for question in test_set["questions"]:
            rows.append(ask(question))
            time.sleep(1.5)  # stay inside the free tier's rate limit
        NEW.write_text(json.dumps(rows, indent=1), encoding="utf-8")
        summary(rows)
