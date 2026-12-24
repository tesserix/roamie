import unittest
from catalogue import terms, rows


class CatalogueTests(unittest.TestCase):
    def test_directions_and_uniqueness(self):
        calls = []

        def embed(text):
            calls.append(text)
            return [1.0] + [0.0] * 383

        entries = list(rows(terms(), embed))
        self.assertEqual(len(entries), 448)
        self.assertEqual(len(set(row[:3] for row in entries)), 448)
        self.assertEqual(len(calls), 64)
        self.assertEqual(len({(row[1], row[2]) for row in entries}), 56)
        self.assertTrue(all(src != dst for _, src, dst, _ in entries))
        self.assertIn(("station", "hi", "fr"), [row[:3] for row in entries])

    def test_wrong_shape_and_nonfinite_are_rejected(self):
        for bad in [[], [0.0] * 384, [float("nan")] * 384, [1.0] * 384]:
            with self.assertRaises(ValueError):
                list(rows(terms(), lambda _: bad))

    def test_different_model_is_never_ingested(self):
        from io import BytesIO
        from unittest.mock import Mock
        from catalogue import passage

        client = Mock()
        client.invoke.return_value = {
            "StatusCode": 200,
            "Payload": BytesIO(b'{"model":"other","embedding":[]}'),
        }
        with self.assertRaisesRegex(ValueError, "revision mismatch"):
            passage(client, "train station")
