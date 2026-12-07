"""The embedding model, all-MiniLM-L6-v2. Everything that embeds text or counts its tokens goes through here,
so the service, the benchmark and the configuration study always use the same model in the same way."""
import numpy as np
from sentence_transformers import SentenceTransformer

MODEL_NAME = "all-MiniLM-L6-v2"


class Embedder:
    def __init__(self):
        # Loading takes seconds: build one and keep it
        self._model = SentenceTransformer(MODEL_NAME)
        # The model reads at most this many tokens, counting [CLS] and [SEP], and ignores the rest
        self.max_tokens: int = self._model.max_seq_length

    def embed(self, texts: list[str]) -> np.ndarray:
        """One 384-number vector per text, normalized so the dot product of two is their cosine similarity."""
        return self._model.encode(texts, normalize_embeddings=True)

    def count_tokens(self, texts: list[str]) -> list[int]:
        """Tokens in each text as the model splits it, counting [CLS] and [SEP], so they compare to max_tokens."""
        ids = self._model.tokenizer(texts, add_special_tokens=True)["input_ids"]
        return [len(x) for x in ids]
