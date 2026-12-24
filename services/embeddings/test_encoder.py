import math
import unittest
from encoder import handler, MODEL


class EncoderTests(unittest.TestCase):
    def test_invalid_events(self):
        for event in [
            None,
            {},
            {"kind": "query", "text": " "},
            {"kind": "bad", "text": "x"},
            {"kind": "query", "text": "a" * 513},
            {"kind": "query", "text": ["x"]},
        ]:
            self.assertEqual(handler(event, None), {"error": "invalid"})

    def test_multilingual_retrieval(self):
        def vector(kind, text):
            answer = handler({"kind": kind, "text": text}, None)
            self.assertEqual(set(answer), {"model", "embedding"})
            self.assertEqual(answer["model"], MODEL)
            v = answer["embedding"]
            self.assertEqual(len(v), 384)
            self.assertAlmostEqual(math.hypot(*v), 1, places=5)
            return v

        q = vector("query", "¿Dónde está la estación de tren?")

        def score(text):
            return sum(a * b for a, b in zip(q, vector("passage", text), strict=True))

        self.assertGreater(score("train station"), score("lost and found"))
