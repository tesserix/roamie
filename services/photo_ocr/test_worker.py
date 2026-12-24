import base64
import unittest
from unittest.mock import Mock

from services.photo_ocr.worker import process

PHOTO = b"\x89PNG\r\n\x1a\nexample"
EVENT = dict(data=base64.b64encode(PHOTO).decode(), mime="image/png",
             source="vi", owner="a"*64)
GOOD = {"pages": [{"observations": [{"confidence": .93, "text": "Xin chào"}]}]}
POOR = {"pages": [{"observations": [{"confidence": .31, "text": "Xin"}]}]}


class WorkerTests(unittest.TestCase):
    def test_reuses_only_same_owner_source_and_bytes(self):
        store = {}
        scan = Mock(return_value=GOOD)
        def read(**changes):
            return process(EVENT | changes, scan, store.get, store.__setitem__)
        self.assertEqual(read()["document"], GOOD)
        self.assertTrue(read()["cached"])
        read(owner="b"*64)
        read(source="auto")
        read(data=base64.b64encode(PHOTO+b"2").decode())
        self.assertEqual(scan.call_count, 4)
        self.assertFalse(any("Xin" in k or "a"*64 in k for k in store))

    def test_low_confidence_retries_then_requires_review(self):
        scan = Mock(side_effect=[POOR, GOOD])
        put = Mock()
        result = process(EVENT, scan, Mock(return_value=None), put)
        self.assertEqual(result["document"], GOOD)
        self.assertEqual(scan.call_count, 2)
        self.assertEqual(scan.call_args.args[-1], "11")
        put.assert_called_once()
        put.reset_mock()
        result = process(EVENT, Mock(return_value=POOR), Mock(return_value=None), put)
        self.assertEqual(result["status"], "review_required")
        put.assert_not_called()

    def test_reject_unscoped_invalid_and_oversize_before_reading(self):
        never = Mock(side_effect=AssertionError)
        for changes in [dict(owner=""), dict(source="../../"), dict(mime="image/jpeg"),
                        dict(data="!"), dict(data="A"*6000000)]:
            with self.assertRaises(ValueError):
                process(EVENT | changes, never, never, never)

    def test_cache_outage_does_not_prevent_recognition(self):
        failed = Mock(side_effect=OSError)
        self.assertEqual(process(EVENT, Mock(return_value=GOOD), failed, failed)["document"], GOOD)

    def test_pdf_only_for_stateless_document_worker(self):
        event = EVENT | dict(mime="application/pdf", data=base64.b64encode(b"%PDF-1.5").decode())
        with self.assertRaises(ValueError):
            process(event, Mock(return_value=GOOD), Mock(), Mock())
        never = Mock(side_effect=AssertionError)
        self.assertEqual(process(event, Mock(return_value=GOOD), never, never, documents=True)["document"], GOOD)

    def test_timeout_is_distinct_from_empty_photo(self):
        import subprocess
        expired = Mock(side_effect=subprocess.TimeoutExpired("reader", 4))
        never = Mock(side_effect=AssertionError)
        outcome = process(EVENT, expired, lambda _: None, never)
        self.assertEqual(outcome["status"], "timeout")
        self.assertEqual(expired.call_count, 2)

    def test_mixed_screen_retries_in_the_detected_script(self):
        result = {"pages": [{"observations": [
            {"text": "Images News Videos", "confidence": .95},
            {"text": "ଓଡ଼ିଶା ଭାରତର ପୂର୍ବ ଉପକୂଳରେ", "confidence": .42},
        ]}]}
        scan = Mock(side_effect=[result, GOOD])
        process(EVENT | {"source": "auto"}, scan, lambda _: None, Mock())
        self.assertEqual(scan.call_args.args[-2], "or")
        scan = Mock(side_effect=[result, GOOD])
        process(EVENT, scan, lambda _: None, Mock())
        self.assertEqual(scan.call_args.args[-2], "vi")

    def test_slow_preprocessing_still_attempts_original_with_remaining_budget(self):
        import json
        import subprocess
        from unittest.mock import patch
        from services.photo_ocr import worker
        with patch.object(worker, "prepare", side_effect=subprocess.TimeoutExpired("ffmpeg", 1)), \
             patch.object(worker.subprocess, "run", return_value=Mock(stdout=json.dumps(GOOD).encode())) as reader:
            self.assertEqual(worker.recognize(PHOTO, "image/png", "or", "6"), GOOD)
            self.assertEqual(reader.call_args.kwargs["input"], PHOTO)
            self.assertIn("image/png", reader.call_args.args[0])
            self.assertLessEqual(reader.call_args.kwargs["timeout"], 6.5)
