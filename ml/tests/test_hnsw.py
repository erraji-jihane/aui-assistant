"""HNSW checked against brute-force search, plus the rules the graph must follow.
Run from ml/: python -m unittest discover -s tests"""
import unittest
from collections import deque

import numpy as np

from hnsw import HNSW


def unit_vectors(n, dims, seed):
    vectors = np.random.default_rng(seed).normal(size=(n, dims)).astype(np.float32)
    return vectors / np.linalg.norm(vectors, axis=1, keepdims=True)


def brute_force(vectors, query, k):
    # Compare with every vector: slow but exact, the answer HNSW is checked against
    sims = vectors @ query
    return [int(i) for i in np.argsort(-sims)[:k]]


class TestAgainstBruteForce(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vectors = unit_vectors(1000, 32, seed=1)
        cls.queries = unit_vectors(100, 32, seed=2)
        cls.index = HNSW(cls.vectors, m=16, ef_construction=100)

    def test_exact_when_ef_covers_every_node(self):
        # With ef >= size the beam never fills, so the search visits every node it can reach. On a
        # connected graph that's all of them, and the result must equal brute force exactly
        for query in self.queries[:30]:
            nodes, sims, _ = self.index.search(query, 10, ef=len(self.vectors))
            self.assertEqual(nodes, brute_force(self.vectors, query, 10))
            np.testing.assert_allclose(sims, np.sort(self.vectors @ query)[::-1][:10], rtol=1e-5)

    def test_recall_at_10(self):
        # Share of the true 10 nearest that HNSW returns, at a normal ef
        recalls = [
            len(set(self.index.search(q, 10, ef=50)[0]) & set(brute_force(self.vectors, q, 10))) / 10
            for q in self.queries
        ]
        self.assertGreaterEqual(np.mean(recalls), 0.95)

    def test_top_1_with_high_ef(self):
        # The PRD's success criterion: correct top-1 neighbor on 95%+ of queries when efSearch is high
        correct = [self.index.search(q, 1, ef=200)[0] == brute_force(self.vectors, q, 1) for q in self.queries]
        self.assertGreaterEqual(np.mean(correct), 0.95)

    def test_compares_fewer_vectors_than_brute_force(self):
        # At 1,000 random 32-dimensional vectors HNSW still visits about two thirds of them. The saving
        # grows with size: the work goes up roughly with log(size), brute force with size
        compared = [self.index.search(q, 10, ef=50)[2] for q in self.queries]
        self.assertLess(np.mean(compared), 0.8 * len(self.vectors))
        self.assertTrue(all(c <= len(self.vectors) for c in compared))

    def test_results_sorted_and_distinct(self):
        nodes, sims, _ = self.index.search(self.queries[0], 20)
        self.assertEqual(len(set(nodes)), 20)
        self.assertEqual(sims, sorted(sims, reverse=True))


class TestGraphRules(unittest.TestCase):
    def check_graph(self, index):
        levels = [len(links) - 1 for links in index._links]
        self.assertEqual(levels[index._entry], index.top_level, "the entry point must be on the top layer")
        self.assertEqual(max(levels), index.top_level)
        for node, node_links in enumerate(index._links):
            for layer, neighbors in enumerate(node_links):
                limit = index.m0 if layer == 0 else index.m
                self.assertLessEqual(len(neighbors), limit, f"node {node} has too many links on layer {layer}")
                self.assertNotIn(node, neighbors, "no node links to itself")
                self.assertEqual(len(neighbors), len(set(neighbors)), "no duplicate links")
                for n in neighbors:
                    self.assertGreaterEqual(levels[n], layer, "links only go to nodes that exist on that layer")

        # Every node must be reachable from the entry point on layer 0, or no search could find it
        seen, queue = {index._entry}, deque([index._entry])
        while queue:
            for n in index._links[queue.popleft()][0]:
                if n not in seen:
                    seen.add(n)
                    queue.append(n)
        self.assertEqual(len(seen), index.size, "some nodes can't be reached")

    def test_random_vectors(self):
        self.check_graph(HNSW(unit_vectors(1000, 32, seed=3), m=8, ef_construction=50))

    def test_with_duplicate_vectors(self):
        # Identical vectors tie on every similarity, a classic way to disconnect a graph
        vectors = np.vstack([np.repeat(unit_vectors(1, 16, seed=4), 60, axis=0), unit_vectors(200, 16, seed=5)])
        index = HNSW(vectors, m=8, ef_construction=50)
        self.check_graph(index)
        self.assertEqual(len(index.search(vectors[0], 10)[0]), 10)

    def test_layers_shrink_upwards(self):
        per_layer = HNSW(unit_vectors(1000, 16, seed=6), m=8, ef_construction=40).stats()["nodes_per_layer"]
        self.assertEqual(per_layer[0], 1000)
        self.assertTrue(all(a > b for a, b in zip(per_layer, per_layer[1:])))


class TestEdgeCases(unittest.TestCase):
    def test_empty_index(self):
        self.assertEqual(HNSW(np.zeros((0, 8))).search(np.ones(8), 5), ([], [], 0))

    def test_single_vector(self):
        nodes, sims, compared = HNSW(unit_vectors(1, 8, seed=7)).search(np.ones(8), 5)
        self.assertEqual((nodes, compared), ([0], 1))

    def test_k_larger_than_size(self):
        nodes, _, _ = HNSW(unit_vectors(10, 8, seed=8)).search(np.ones(8), 50)
        self.assertEqual(sorted(nodes), list(range(10)))

    def test_same_seed_same_graph(self):
        vectors = unit_vectors(300, 16, seed=9)
        a, b = HNSW(vectors, seed=1), HNSW(vectors, seed=1)
        self.assertEqual(a._links, b._links)

    def test_rejects_one_dimensional_input(self):
        with self.assertRaises(ValueError):
            HNSW(np.ones(8))


if __name__ == "__main__":
    unittest.main()
