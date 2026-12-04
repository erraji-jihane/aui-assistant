"""Hierarchical Navigable Small World (HNSW) index, written from scratch.

Follows Malkov & Yashunin, "Efficient and robust approximate nearest neighbor search using Hierarchical
Navigable Small World graphs" (2016). The algorithm numbers below refer to that paper.

Every vector is a node in a stack of graphs. Layer 0 holds every node, and each layer above holds a random
~1/M of the one below, like express lanes. A search enters at the top, greedily walks to the node closest to
the query, drops a layer, and repeats. On layer 0 it widens into a beam search that keeps the ef best nodes
found so far. It compares the query with the nodes it walks past, not with every node.

Vectors are expected to be normalized, so the inner product is the cosine similarity: higher is closer.
"""
import heapq
import math
import random

import numpy as np

# Defaults from the paper and hnswlib, the reference implementation
DEFAULT_M = 16  # links per node on the upper layers (layer 0 allows twice as many)
DEFAULT_EF_CONSTRUCTION = 200  # beam width while building: wider is slower but finds better neighbors
DEFAULT_EF_SEARCH = 50  # beam width while searching: wider is slower but misses fewer true neighbors


class HNSW:
    def __init__(self, vectors, m=DEFAULT_M, ef_construction=DEFAULT_EF_CONSTRUCTION,
                 ef_search=DEFAULT_EF_SEARCH, keep_pruned=True, seed=42):
        """Builds the graph over `vectors` (one row per vector), inserted in order.

        The index is built once and then only read, so searches from several threads are safe. When the
        data changes, build a new one: HNSW has no clean way to delete a node.
        """
        self.m = m
        self.m0 = 2 * m  # layer 0 holds every node, so it gets more links
        self.ef_construction = ef_construction
        self.ef_search = ef_search
        self.keep_pruned = keep_pruned
        # Level multiplier: a node reaches level l with probability (1/M)^l
        self._level_mult = 1 / math.log(m)
        self._rng = random.Random(seed)  # seeded, so the same data always builds the same graph

        self._vectors = np.ascontiguousarray(vectors, dtype=np.float32)
        if self._vectors.ndim != 2:
            raise ValueError("vectors must be 2-D: one row per vector (an empty index is shape (0, dims))")
        self.size = len(self._vectors)
        # _links[node][layer] = the node's neighbors on that layer. A node exists on layers 0..its level
        self._links: list[list[list[int]]] = []
        self._entry = None  # the node searches start from: one of those on the top layer
        self.top_level = -1

        for node in range(self.size):
            self._insert(node)

    def _random_level(self) -> int:
        # Exponentially decaying: about 1 node in M reaches level 1, 1 in M² level 2, and so on
        return int(-math.log(1.0 - self._rng.random()) * self._level_mult)

    def _search_layer(self, query, entries, ef, layer, compared=None):
        """Algorithm 2: beam search on one layer.

        entries: (similarity, node) pairs to start from. Returns the ef closest nodes found, as
        (similarity, node) pairs sorted closest first. Adds every node it compared to `compared`, if given.
        """
        visited = {node for _, node in entries}
        candidates = [(-sim, node) for sim, node in entries]  # nodes still to expand, closest on top
        heapq.heapify(candidates)
        found = list(entries)  # the best ef so far, worst on top so it's cheap to replace
        heapq.heapify(found)
        while len(found) > ef:
            heapq.heappop(found)

        while candidates:
            neg_sim, node = heapq.heappop(candidates)
            # The closest unexpanded node is worse than everything kept: nothing better is reachable
            if -neg_sim < found[0][0]:
                break

            neighbors = [n for n in self._links[node][layer] if n not in visited]
            if not neighbors:
                continue
            visited.update(neighbors)
            sims = self._vectors[neighbors] @ query  # all of this node's new neighbors in one product

            for sim, neighbor in zip(sims.tolist(), neighbors):
                if len(found) < ef or sim > found[0][0]:
                    heapq.heappush(candidates, (-sim, neighbor))
                    heapq.heappush(found, (sim, neighbor))
                    if len(found) > ef:
                        heapq.heappop(found)

        if compared is not None:
            compared.update(visited)
        return sorted(found, reverse=True)

    def _select_neighbors(self, candidates, m):
        """Algorithm 4 (the heuristic): pick up to m neighbors from candidates sorted closest first.

        A candidate is skipped when it's closer to a neighbor already picked than to the base node. That
        spreads the links in different directions instead of spending them all on one tight cluster, which
        keeps the graph navigable between clusters. Same rule as hnswlib.
        """
        if len(candidates) <= m:
            return [node for _, node in candidates]
        picked = []
        # The picked vectors, filled in as they're chosen, so each check is one small product
        # (measured faster than one big candidate × candidate product, because the loop usually stops early)
        picked_vectors = np.empty((m, self._vectors.shape[1]), dtype=np.float32)
        for sim_to_base, node in candidates:
            if len(picked) == m:
                break
            vector = self._vectors[node]
            if picked and float((picked_vectors[: len(picked)] @ vector).max()) > sim_to_base:
                continue
            picked_vectors[len(picked)] = vector
            picked.append(node)

        # Paper's keepPrunedConnections: fill free slots with the closest skipped candidates. Without it,
        # identical vectors (a document uploaded twice) prune each other's links until nodes are cut off
        if self.keep_pruned and len(picked) < m:
            chosen = set(picked)
            picked += [node for _, node in candidates if node not in chosen][: m - len(picked)]
        return picked

    def _insert(self, node):
        """Algorithm 1: add a node, linking it to its closest nodes on every layer up to its level."""
        query = self._vectors[node]
        level = self._random_level()
        self._links.append([[] for _ in range(level + 1)])

        if self._entry is None:
            self._entry, self.top_level = node, level
            return

        entries = [(float(self._vectors[self._entry] @ query), self._entry)]
        # Above the new node's level, just walk greedily down to a good starting point
        for layer in range(self.top_level, level, -1):
            entries = self._search_layer(query, entries, 1, layer)[:1]

        for layer in range(min(level, self.top_level), -1, -1):
            found = self._search_layer(query, entries, self.ef_construction, layer)
            neighbors = self._select_neighbors(found, self.m)
            self._links[node][layer] = neighbors

            # Links go both ways. A neighbor with too many links keeps the best ones by the same heuristic
            max_links = self.m0 if layer == 0 else self.m
            for neighbor in neighbors:
                links = self._links[neighbor][layer]
                links.append(node)
                if len(links) > max_links:
                    sims = self._vectors[links] @ self._vectors[neighbor]
                    ranked = sorted(zip(sims.tolist(), links), reverse=True)
                    self._links[neighbor][layer] = self._select_neighbors(ranked, max_links)

            entries = found  # the next layer down starts from everything found here

        if level > self.top_level:
            self._entry, self.top_level = node, level

    def search(self, query, k, ef=None):
        """Algorithm 5: the k nodes closest to `query`.

        Returns (nodes, similarities, compared), closest first. `compared` is how many distinct vectors the
        query was compared with, out of `size`: brute force compares all of them. ef below k is raised to k.
        """
        if self._entry is None:
            return [], [], 0
        ef = max(ef or self.ef_search, k)
        query = np.asarray(query, dtype=np.float32)

        entries = [(float(self._vectors[self._entry] @ query), self._entry)]
        compared = set()  # a node met on several layers is compared again, but counted once
        for layer in range(self.top_level, 0, -1):
            entries = self._search_layer(query, entries, 1, layer, compared)[:1]

        top = self._search_layer(query, entries, ef, 0, compared)[:k]
        return [node for _, node in top], [sim for sim, _ in top], len(compared)

    def stats(self) -> dict:
        """How the graph came out: nodes per layer, and the average number of links per node."""
        per_layer = [0] * (self.top_level + 1)
        links = [0] * (self.top_level + 1)
        for node_links in self._links:
            for layer, neighbors in enumerate(node_links):
                per_layer[layer] += 1
                links[layer] += len(neighbors)
        return {
            "nodes": self.size,
            "m": self.m,
            "ef_construction": self.ef_construction,
            "ef_search": self.ef_search,
            "nodes_per_layer": per_layer,
            "avg_links_per_layer": [round(links[i] / per_layer[i], 1) for i in range(len(per_layer))],
        }
