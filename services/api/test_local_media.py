import io
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import wave

ROOT = pathlib.Path(__file__).parent


def run(*args, data):
    return subprocess.run(
        [sys.executable, "-I", ROOT / "local_media.py", *args],
        input=data,
        capture_output=True,
        timeout=20,
    )


class MediaTests(unittest.TestCase):
    def test_hindi_audio_has_real_frames_and_exact_header(self):
        response = run("speech", "hi", "female", data="नमस्ते".encode())
        self.assertEqual(response.returncode, 0)
        with wave.open(io.BytesIO(response.stdout)) as audio:
            self.assertEqual(audio.getnchannels(), 1)
            self.assertGreater(audio.getnframes(), 1000)
            self.assertEqual(
                audio.getnframes() * 2, len(audio.readframes(audio.getnframes()))
            )

    def test_images_have_ordered_text_and_boxes(self):
        for name, expected in [
            ("sign", "STATION"),
            ("receipt", "100.00"),
            ("statement", "2026-12-22"),
        ]:
            result = run(
                "ocr",
                "image/png",
                data=(ROOT / "testdata" / f"{name}.png").read_bytes(),
            )
            self.assertEqual(result.returncode, 0)
            lines = json.loads(result.stdout)["pages"][0]["observations"]
            self.assertIn(expected, " ".join(line["text"] for line in lines))
            for i, line in enumerate(lines):
                self.assertEqual(line["confidence"], round(line["confidence"], 2))
                self.assertEqual(line["reading_order"], i)
                for point in line["polygon"]["points"]:
                    self.assertTrue(0 <= point["x"] <= 1 and 0 <= point["y"] <= 1)

    def test_photo_source_hints_select_installed_recognizers(self):
        for language, model in [("or", "ori"), ("vi", "vie"), ("mr", "mar"), ("auto", "osd")]:
            self.assertIn(model, subprocess.check_output(["tesseract", "--list-langs"], text=True).splitlines())
            result = run("ocr", "image/png", language, data=(ROOT / "testdata/sign.png").read_bytes())
            self.assertEqual(result.returncode, 0)
            self.assertIn("STATION", result.stdout.decode())

    def test_rendered_vietnamese_and_odia_photos(self):
        for source, font, phrase, expected in [
            ("vi", "Noto Sans 42", "Xin chào Việt Nam", "Việt Nam"),
            ("or", "Noto Sans Oriya 42", "ଓଡ଼ିଆ ଭାଷା ନମସ୍କାର", "ଭାଷା"),
        ]:
            with tempfile.TemporaryDirectory() as tmp:
                photo = pathlib.Path(tmp) / "photo.png"
                subprocess.run(["pango-view", "--no-display", "--margin=30", "--font", font, "--text", phrase, "--output", str(photo)], check=True)
                result = run("ocr", "image/png", source, data=photo.read_bytes())
                self.assertEqual(result.returncode, 0, source)
                self.assertIn(expected, result.stdout.decode())

    def test_bad_input_never_returns_data(self):
        for args in [
            ("speech", "xyz", "male"),
            ("ocr", "image/png"),
            ("ocr", "application/pdf"),
        ]:
            result = run(*args, data=b"not an image or document")
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(result.stdout)

    def test_statement_pdf(self):
        data = (ROOT / "testdata/statement.pdf").read_bytes()
        result = run("ocr", "application/pdf", data=data)
        self.assertEqual(result.returncode, 0)
        observations = json.loads(result.stdout)["pages"][0]["observations"]
        self.assertTrue(
            any(
                "2026-12-22" in row["text"] and "100.00" in row["text"]
                for row in observations
            )
        )
