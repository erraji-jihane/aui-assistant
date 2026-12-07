"""The HNSW vs FAISS benchmark: its ground truth, its measurements and its synthetic data.
Run from ml/: python -m unittest discover -s tests"""
import unittest

import numpy as np

import benchmark
from hnsw import HNSW


def unit_vectors(n, dims, seed):
    vectors = np.random.default_rng(seed).normal(size=(n, dims)).astype(np.float32)
    return vectors / np.linalg.norm(vectors, axis=1, keepdims=True)


class TestGroundTruth(unittest.TestCase):
    def test_exact_neighbors_are_the_most_similar(self):
        vectors, queries = unit_vectors(200, 16, 1), unit_vectors(10, 16, 2)
        truth = benchmark.exact_neighbors(vectors, queries, 5)
        for query, ids in zip(queries, truth):
            sims = vectors @ query
            self.assertEqual(ids, [int(i) for i in np.argsort(-sims)[:5]])


class TestCompare(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vectors, cls.queries = unit_vectors(300, 32, 3), unit_vectors(20, 32, 4)
        cls.result = benchmark.compare(cls.vectors, cls.queries, k=5, ef_values=[5, 300], rounds=1)

    def test_exact_search_is_always_right_and_compares_everything(self):
        self.assertEqual(self.result["exact"]["recall"], 1.0)
        self.assertEqual(self.result["exact"]["top1"], 1.0)
        self.assertEqual(self.result["exact"]["compared"], 300)

    def test_both_hnsws_are_exact_when_ef_covers_every_node(self):
        self.assertEqual(self.result["ours"][-1]["recall"], 1.0)
        self.assertEqual(self.result["faiss_hnsw"][-1]["recall"], 1.0)

    def test_one_point_per_ef_with_times(self):
        for name in ("ours", "faiss_hnsw"):
            self.assertEqual([p["ef"] for p in self.result[name]], [5, 300])
            self.assertTrue(all(p["median_us"] > 0 and 0 <= p["recall"] <= 1 for p in self.result[name]))

    def test_reuses_a_given_index_instead_of_building_one(self):
        ours = HNSW(self.vectors)
        result = benchmark.compare(self.vectors, self.queries, k=5, ef_values=[50], ours=ours, rounds=1)
        self.assertNotIn("ours_seconds", result["build"])
        self.assertIn("ours_seconds", self.result["build"])


class TestSyntheticData(unittest.TestCase):
    def test_unit_vectors_near_the_real_ones(self):
        base = unit_vectors(50, 32, 5)
        synthetic = benchmark.synthetic_vectors(base, 400, seed=1)
        self.assertEqual(synthetic.shape, (400, 32))
        np.testing.assert_allclose(np.linalg.norm(synthetic, axis=1), 1, rtol=1e-5)
        # Each new vector lies between two real ones, so it's much closer to its nearest real vector than a
        # random vector would be
        self.assertGreater(float((synthetic @ base.T).max(axis=1).mean()), 0.6)

    def test_same_seed_same_vectors(self):
        base = unit_vectors(50, 32, 5)
        np.testing.assert_array_equal(benchmark.synthetic_vectors(base, 10, 1), benchmark.synthetic_vectors(base, 10, 1))


class TestCrossover(unittest.TestCase):
    def row(self, n, ours, exact):
        return {"vectors": n, "ours": {"median_us": ours}, "exact": {"median_us": exact}}

    def test_first_size_where_hnsw_is_faster(self):
        rows = [self.row(1000, 500, 50), self.row(10000, 700, 600), self.row(50000, 900, 3000)]
        self.assertEqual(benchmark.crossover(rows), 50000)

    def test_none_when_exact_search_always_wins(self):
        self.assertIsNone(benchmark.crossover([self.row(1000, 500, 50)]))


if __name__ == "__main__":
    unittest.main()
