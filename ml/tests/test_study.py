"""The configuration study's searches over one chunking, with a stand-in for the embedding model.
Run from ml/: python -m unittest discover -s tests"""
import hashlib
import unittest

import numpy as np

from study import EmbeddingCache, search_chunking


class FakeEmbedder:
    """Words hashed into 32 dimensions: texts that share words get similar vectors, like a real model."""

    max_tokens = 8

    def __init__(self):
        self.embedded = 0

    def embed(self, texts):
        self.embedded += len(texts)
        vectors = np.zeros((len(texts), 32), dtype=np.float32)
        for row, text in enumerate(texts):
            for word in text.lower().split():
                vectors[row, int(hashlib.md5(word.encode()).hexdigest(), 16) % 32] += 1
        return vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)

    def count_tokens(self, texts):
        return [len(t.split()) + 2 for t in texts]


CHUNKS = [
    "the library is open until midnight",
    "parking permits are required for every car on campus",
    "the health center phone extension is 2057",
    "pets are not allowed in the residences",
    "tuition fees are paid each semester at the business office",
]


class TestEmbeddingCache(unittest.TestCase):
    def test_second_call_embeds_nothing_new(self):
        embedder, cache = FakeEmbedder(), EmbeddingCache()
        first, cached_first = cache.embed(embedder, CHUNKS)
        second, cached_second = cache.embed(embedder, CHUNKS)
        self.assertEqual((cached_first, cached_second), (0, len(CHUNKS)))
        self.assertEqual(embedder.embedded, len(CHUNKS))
        np.testing.assert_array_equal(first, second)

    def test_oldest_texts_are_dropped_past_the_size(self):
        embedder, cache = FakeEmbedder(), EmbeddingCache(size=2)
        cache.embed(embedder, CHUNKS[:3])
        _, cached = cache.embed(embedder, CHUNKS[:1])
        self.assertEqual(cached, 0)  # the first text was pushed out by the two after it

    def test_a_call_larger_than_the_cache_still_gets_every_vector(self):
        vectors, _ = EmbeddingCache(size=2).embed(FakeEmbedder(), CHUNKS)
        np.testing.assert_array_equal(vectors, FakeEmbedder().embed(CHUNKS))


class TestSearchChunking(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.result = search_chunking(FakeEmbedder(), EmbeddingCache(), CHUNKS,
                                     ["health center phone", "can I keep pets in the residences"], [1, 3], [10, 50])

    def test_one_meaning_ranking_per_ef_and_k(self):
        settings = [(m["ef"], m["k"]) for m in self.result["meaning"]]
        self.assertEqual(settings, [(10, 1), (10, 3), (50, 1), (50, 3)])
        for m in self.result["meaning"]:
            self.assertEqual([len(r) for r in m["results"]], [m["k"], m["k"]])

    def test_finds_the_passage_that_shares_the_words(self):
        top = self.result["meaning"][0]["results"]
        self.assertEqual(top, [[2], [3]])
        self.assertEqual([r[0] for r in self.result["keywords"]], [2, 3])

    def test_keyword_rankings_go_as_deep_as_the_largest_k(self):
        self.assertTrue(all(len(r) <= 3 for r in self.result["keywords"]))

    def test_counts_chunks_past_the_token_limit(self):
        # The fake model reads 8 tokens: a chunk of 7+ words plus [CLS] and [SEP] is cut off
        self.assertEqual(self.result["over_limit"], sum(len(c.split()) + 2 > 8 for c in CHUNKS))
        self.assertEqual(self.result["chunks"], len(CHUNKS))


if __name__ == "__main__":
    unittest.main()
