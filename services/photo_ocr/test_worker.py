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
    def test_dense_text_needs_many_separate_rows(self):
        from services.photo_ocr.worker import dense_page
        stripe = (b"\xff\xff\x00\x00" * 180) * 12 + b"\xff" * 720 * 12
        self.assertTrue(dense_page(stripe * 15, 720))
        self.assertFalse(dense_page(stripe * 3, 720))
        self.assertFalse(dense_page(b"\xff" * 720 * 400, 720))

    def test_dense_script_does_not_force_hindi_for_marathi(self):
        import local_media
        from unittest.mock import patch
        page = b"P5\n100 900\n255\n" + b"x" * 90000
        for text, model in [("येथे प्रवासी आहेत", "mar"), ("यह एक शहर है", "hin"),
                            ("हाम्रो देश नेपाल हो", "nep")]:
            with patch.object(local_media, "photo_languages", return_value="hin+mar+eng"), \
                 patch.object(local_media, "scan", return_value={"observations": [{"text": text}]}) as probe:
                self.assertEqual(local_media.dense_models(page), model)
                self.assertLess(len(probe.call_args.args[0]), len(page) // 2)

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

    def test_fragmented_noise_and_wrong_script_never_reach_cache(self):
        for source, texts in [('auto', ['€ #', '8 e', 'Judge', 'a']), ('or', ['Judge'])]:
            noise = dict(pages=[dict(observations=[dict(text=t, confidence=.92) for t in texts])])
            put = Mock()
            result = process(EVENT | dict(source=source), Mock(return_value=noise), lambda _: None, put)
            self.assertEqual(result['status'], 'unreadable')
            put.assert_not_called()

    def test_sparse_retry_does_not_replace_a_paragraph_with_navigation(self):
        passage = dict(pages=[dict(observations=[
            dict(text='ଓଡ଼ିଶା ଭାରତର ପୂର୍ବ ଉପକୂଳରେ ଅବସ୍ଥିତ । ଓଡ଼ିଆ ଭାଷା ଆମର ମାତୃଭାଷା ।', confidence=.15)
        ])])
        result = process(EVENT | dict(source='auto'), Mock(side_effect=[passage, GOOD]), lambda _: None, Mock())
        self.assertEqual(result['document'], passage)

    def test_locate_dense_rows_inside_a_screen_without_cutting_off_edges(self):
        from services.photo_ocr.worker import paragraph_region
        row = b'\xff' * 400
        ink = b'\xff' * 40 + (b'\x00' * 4 + b'\xff' * 4) * 40 + b'\xff' * 40
        image = row * 10 + ink * 5 + row * 60 + (ink * 12 + row * 8) * 4 + row * 45
        top, bottom = paragraph_region(image, 400, 200)
        self.assertTrue(15 < top <= 75 and 147 <= bottom < 200)
        self.assertEqual(paragraph_region(row * 200, 400, 200), (0, 200))

    def test_confident_latin_detection_avoids_unrelated_models(self):
        import local_media
        from unittest.mock import patch
        for confidence, expected in [(8, "eng+vie"), (0, "eng+vie+ori+hin+jpn+tha")]:
            answer = f"Script: Latin\nScript confidence: {confidence}.00\n".encode()
            with patch.object(local_media, "execute", return_value=answer):
                self.assertEqual(local_media.photo_languages(PHOTO, "auto"), expected)

    def test_numbers_and_short_cjk_signs_are_not_fragment_noise(self):
        for source, values in [('ja', ['入', '口', '駅']), ('en', ['12', '14', '20'])]:
            sign = dict(pages=[dict(observations=[dict(text=t, confidence=.97) for t in values])])
            result = process(EVENT | dict(source=source), Mock(return_value=sign), lambda _: None, Mock())
            self.assertEqual(result['status'], 'completed')

    def test_auto_retry_prefers_recovered_script_over_long_latin_noise(self):
        original = dict(pages=[dict(observations=[
            dict(text="ଓଡ଼ିଆ ଭାଷା ଆମର " + "ne e um uu " * 10, confidence=.1)
        ])])
        clean = dict(pages=[dict(observations=[
            dict(text="ଓଡ଼ିଆ ଭାଷା ଆମର ମାତୃଭାଷା । ଓଡ଼ିଶା ଭାରତର ପୂର୍ବ ଉପକୂଳରେ", confidence=.2)
        ])])
        result = process(EVENT | dict(source='auto'), Mock(side_effect=[original, clean]), lambda _: None, Mock())
        self.assertEqual(result['document'], clean)

    def test_sparse_retry_keeps_only_text_inside_the_detected_paragraph(self):
        def line(text, y):
            return dict(text=text, confidence=.92, polygon=dict(points=[dict(y=y), dict(y=y+.04)]))
        first = dict(POOR, focus_bounds=(.25, .8))
        paragraph = line("Xin chào Việt Nam", .32)
        retry = dict(pages=[dict(observations=[line("Search", .1), paragraph, line("Share", .9)])])
        result = process(EVENT, Mock(side_effect=[first, retry]), lambda _: None, Mock())
        self.assertEqual(result["document"]["pages"][0]["observations"], [paragraph])
        self.assertNotIn("focus_bounds", result["document"])

    def test_photo_preparation_uses_a_bounded_image_only_process(self):
        from unittest.mock import patch
        from services.photo_ocr import worker
        raw = b"P5\n2 1\n255\n\x00\xff"
        with patch.object(worker.subprocess, "run", return_value=Mock(stdout=raw)) as run:
            worker.prepare(PHOTO, "image/png", "6")
            import sys
            self.assertEqual(run.call_args.args[0][:2], [sys.executable, "-I"])
            self.assertIn("/app/decode_photo.py", run.call_args.args[0])
            self.assertLessEqual(run.call_args.kwargs["timeout"], 2.5)
            self.assertEqual(run.call_args.kwargs["env"], {"PATH": "/usr/bin:/bin"})

    def test_no_odia_in_first_read_does_not_lock_retry_to_english(self):
        menu = dict(text="Discussion Read ଏ", confidence=.94)
        noise = dict(text="EGIAA GAGA OYCSIGA PINE 49 99 GIA AOA DHEA ANACR", confidence=.02)
        bad = dict(pages=[dict(observations=[menu, noise, noise, noise])])
        body = [dict(text=t, confidence=.66) for t in (
            "ଜଣେ ବୃଦ୍ଧ ଗ୍ରାମରେ ବାସ କରୁଥିଲେ ।", "ତାଙ୍କର ଦୁଇ ପୁଅ ଥିଲେ ।",
            "ଦୁଇ ଭାଇ ଏକାଠି ଖେଳୁଥିଲେ ।")]
        toolbar = dict(text="0015 ।55୦୮ ମନ୍ଥେଠ ୮୦୮", confidence=.15)
        retry = dict(pages=[dict(observations=[toolbar, *body])])
        scan = Mock(side_effect=[bad, retry])
        result = process(EVENT | dict(source="auto"), scan, lambda _: None, Mock())
        self.assertEqual(scan.call_args.args[-2], "recover")
        self.assertEqual(result["document"]["pages"][0]["observations"], body)
        for failed in [bad, dict(pages=[dict(observations=[menu])])]:
            put = Mock()
            result = process(EVENT | dict(source="auto"), Mock(side_effect=[bad, failed]), lambda _: None, put)
            self.assertEqual(result["status"], "unreadable")
            put.assert_not_called()

    def test_other_scripts_keep_their_own_recovery_path(self):
        from local_media import photo_languages
        from unittest.mock import patch
        with patch("local_media.scan", return_value={"observations": [
                {"text": "ଦୁଇ ଭାଇ ପ୍ରତିଦିନ ସକାଳେ ଏକାଠି ବିଦ୍ୟାଳୟକୁ", "confidence": .61}]}) as probe:
            self.assertEqual(photo_languages(b"P5\n4 20\n255\n" + b"x"*80, "recover"), "ori")
            self.assertLess(len(probe.call_args.args[0]), 80)
        for source, text in [("auto", "The station opens at eight every morning."),
                             ("auto", "यहाँ पर आपका स्वागत है।"), ("vi", "Xin chào Việt Nam")]:
            doc = dict(pages=[dict(observations=[dict(text=text, confidence=.94)])])
            scan = Mock(return_value=doc)
            result = process(EVENT | dict(source=source), scan, lambda _: None, Mock())
            self.assertEqual(result["document"], doc)
            self.assertEqual(scan.call_count, 1)

    def test_dense_odia_passage_uses_single_script_retry_without_latin_intrusions(self):
        line = "ସାନ ଭାଇ ନିଜ ସାଙ୍ଗମାନଙ୍କ ସହିତ ଖେଳୁଥିଲେ ।"
        first = dict(pages=[dict(observations=[dict(text=line + " APIUER", confidence=.5)] * 4)])
        clean = dict(pages=[dict(observations=[dict(text=line, confidence=.46)] * 4)])
        for source in ["auto", "or"]:
            scan = Mock(side_effect=[first, clean])
            result = process(EVENT | dict(source=source), scan, lambda _: None, Mock())
            self.assertEqual(scan.call_args.args[-2], "ori-only")
            self.assertEqual(result["document"], clean)

    def test_preserves_dates_and_prices_on_the_edge_of_a_passage(self):
        from services.photo_ocr.worker import trim_navigation
        date = dict(text="2026-12-25", confidence=.31)
        price = dict(text="USD 125.45", confidence=.3)
        body = dict(text="ଗୋଟିଏ ଗ୍ରାମରେ ଜଣେ ବୃଦ୍ଧ ବାସ କରୁଥିଲେ ।", confidence=.74)
        rows = [date, body, body, body, price]
        doc = dict(pages=[dict(observations=rows)])
        trim_navigation(doc)
        self.assertEqual(doc["pages"][0]["observations"], rows)

    def test_auto_rechecks_short_low_confidence_sign_without_reusing_osd(self):
        uncertain = dict(pages=[dict(observations=[dict(text="AGG HOQ GIA", confidence=.1)])])
        sign = dict(pages=[dict(observations=[dict(text="ស្ថានីយរថភ្លើង", confidence=.78)])])
        scan = Mock(side_effect=[uncertain, sign])
        result = process(EVENT | dict(source="auto"), scan, lambda _: None, Mock())
        self.assertEqual(scan.call_args.args[-2], "recover")
        self.assertEqual(result["document"], sign)

    def test_short_sign_probes_include_tamil_and_arabic(self):
        import local_media
        from unittest.mock import patch
        with patch.object(local_media, "scan", side_effect=ValueError) as scan:
            with patch.object(local_media.time, "monotonic", return_value=0):
                local_media.short_photo_model(PHOTO)
        models = "+".join(call.args[1] for call in scan.call_args_list).split("+")
        self.assertIn("ara", models)
        self.assertIn("tam", models)

    def test_retry_borrows_unused_time_without_extending_request(self):
        import json
        import subprocess
        from unittest.mock import patch
        from services.photo_ocr import worker
        with patch.object(worker.time, "monotonic", return_value=100), \
             patch.object(worker, "prepare", return_value=b"P5\n1 1\n255\nx"), \
             patch.object(worker.subprocess, "run", return_value=Mock(stdout=json.dumps(GOOD).encode())) as run:
            for remaining, expected in [(8, 4.5), (1, 1)]:
                worker.recognize(PHOTO, "image/png", "recover", "11", until=100 + remaining)
                self.assertEqual(run.call_args.kwargs["timeout"], expected)
            with self.assertRaises(subprocess.TimeoutExpired):
                worker.recognize(PHOTO, "image/png", "recover", "11", until=100)
            self.assertEqual(run.call_count, 2)
