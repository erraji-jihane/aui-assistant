"""BM25 keyword search, written from scratch: ranks passages by the exact words they share with the query."""
import math
import re
from collections import Counter, defaultdict

import numpy as np

# Okapi BM25's usual settings. K1: how much a word repeated in a passage still adds (it saturates).
# B: how strongly long passages are scaled down, so they don't win just by containing more words
K1 = 1.5
B = 0.75

# Words too common to say what a passage is about
STOPWORDS = frozenset(
    """
    a about above after again against all am an and any are as at be because been before being below between both
    but by can could did do does doing down during each few for from further had has have having he her here hers
    herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on
    once only or other our ours ourselves out over own same she should so some such than that the their theirs them
    themselves then there these they this those through to too under until up very was we were what when where which
    while who whom why will with would you your yours yourself yourselves
    """.split()
)

# Runs of letters or digits in any alphabet. Punctuation, dot leaders and symbols separate words
WORD = re.compile(r"[^\W_]+")


def fold_plural(word: str) -> str:
    # A light stand-in for stemming, so "fees" matches "fee" and "policies" matches "policy". The same rule
    # runs on passages and queries, so an odd cut on both sides ("series" -> "sery") still matches
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        return word[:-1]
    return word


def tokenize(text: str) -> list[str]:
    """Lowercase words and numbers without stopwords: "Is CSC 4352 required?" -> ["csc", "4352", "required"]"""
    return [
        fold_plural(word)
        for word in WORD.findall(text.lower())
        # A lone letter is noise, like the "s" of "library's". A lone digit can be an answer (extension 9)
        if word not in STOPWORDS and not (len(word) == 1 and word.isalpha())
    ]


class KeywordIndex:
    """BM25 over a fixed list of passages, through an inverted index: word -> the passages that contain it."""

    def __init__(self, texts: list[str]):
        self.size = len(texts)
        lengths = np.zeros(self.size, dtype=np.float32)
        postings = defaultdict(lambda: ([], []))
        for position, text in enumerate(texts):
            words = tokenize(text)
            lengths[position] = len(words)
            for word, count in Counter(words).items():
                postings[word][0].append(position)
                postings[word][1].append(count)

        # word -> (positions of the passages that contain it, how many times each contains it)
        self._postings = {
            word: (np.array(positions), np.array(counts, dtype=np.float32))
            for word, (positions, counts) in postings.items()
        }
        # The length part of BM25's denominator, computed once per passage
        average = float(lengths.mean()) if self.size else 0.0
        self._length_norm = K1 * (1 - B + B * lengths / average) if average > 0 else np.full(self.size, K1)

    def idf(self, word: str) -> float:
        # Rarity: a word found in few passages says more about them. This form never goes negative
        found_in = len(self._postings[word][0])
        return math.log(1 + (self.size - found_in + 0.5) / (found_in + 0.5))

    def search(self, text: str, k: int) -> tuple[list[str], int, list[tuple[int, float]]]:
        """Returns the words searched for, how many passages contain at least one, and the top k (position, score)."""
        terms = list(dict.fromkeys(tokenize(text)))  # each word once, in the query's order
        scores = np.zeros(self.size, dtype=np.float32)
        for term in terms:
            if term not in self._postings:
                continue
            positions, counts = self._postings[term]
            scores[positions] += self.idf(term) * counts * (K1 + 1) / (counts + self._length_norm[positions])

        matched = np.flatnonzero(scores)
        top = matched[np.argsort(-scores[matched], kind="stable")][:k]
        return terms, len(matched), [(int(p), float(scores[p])) for p in top]
