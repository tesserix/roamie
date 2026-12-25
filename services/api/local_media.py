"""One bounded request per process. Never inherit production credentials."""

import json
import os
import re
import resource
import struct
import subprocess
import sys
import tempfile
import time

DEADLINE = time.monotonic() + min(16, float(os.environ.get('OCR_SECONDS', 16)))


def execute(args, data, limit, *, extra_env=None):
    # An anonymous file bounds native output even on malformed or dense input.
    with tempfile.TemporaryFile() as output:
        subprocess.run(
            args,
            input=data,
            stdout=output,
            stderr=subprocess.DEVNULL,
            timeout=max(0.01, DEADLINE - time.monotonic()),
            check=True,
            env={
                "PATH": os.environ["PATH"],
                "OMP_THREAD_LIMIT": "1",
                "LANG": "C.UTF-8",
                **(extra_env or {}),
            },
        )
        if output.tell() > limit:
            raise ValueError()
        output.seek(0)
        return output.read()


def speech(data, language, gender):
    if not re.fullmatch("[a-z]{2,3}", language) or gender not in ("female", "male"):
        raise ValueError()
    voice = {"zh": "cmn", "no": "nb"}.get(language, language)
    voice += "+f3" if gender == "female" else "+m3"
    # Ubuntu's audio backend otherwise allocates a large shared file even for stdout.
    with tempfile.NamedTemporaryFile() as config:
        config.write(b"enable-shm = no\n")
        config.flush()
        wav = execute(
            ["espeak-ng", "--stdin", "--stdout", "-b", "1", "-s", "152", "-v", voice],
            data,
            2097152,
            extra_env={"PULSE_CLIENTCONFIG": config.name},
        )
    if (
        len(wav) <= 44
        or wav[:4] != b"RIFF"
        or wav[8:12] != b"WAVE"
        or wav[36:40] != b"data"
    ):
        raise ValueError()
    # The stream header uses placeholder lengths because stdout cannot seek.
    return (
        wav[:4]
        + struct.pack("<I", len(wav) - 8)
        + wav[8:40]
        + struct.pack("<I", len(wav) - 44)
        + wav[44:]
    )


# Keep source hints separate from the output language. Only load the selected
# model and English for mixed signs, never every installed model at once.
MODELS = {
    "ar": "ara", "bn": "ben", "de": "deu", "el": "ell", "en": "eng", "es": "spa",
    "fa": "fas", "fil": "fil", "fr": "fra", "he": "heb", "hi": "hin", "id": "ind",
    "it": "ita", "ja": "jpn", "km": "khm", "ko": "kor", "lo": "lao", "mr": "mar",
    "ms": "msa", "my": "mya", "ne": "nep", "nl": "nld", "or": "ori", "pl": "pol",
    "pt": "por", "ru": "rus", "si": "sin", "sv": "swe", "sw": "swa", "ta": "tam",
    "th": "tha", "tr": "tur", "uk": "ukr", "ur": "urd", "vi": "vie", "zh": "chi_sim",
}

SCRIPTS = {
    "Arabic": "ara", "Bengali": "ben", "Cyrillic": "rus+ukr", "Devanagari": "hin+mar",
    "Greek": "ell", "Han": "chi_sim+jpn", "Hangul": "kor", "Hebrew": "heb",
    "Hiragana": "jpn", "Japanese": "jpn", "Katakana": "jpn", "Khmer": "khm",
    "Lao": "lao", "Myanmar": "mya", "Oriya": "ori", "Odia": "ori",
    "Sinhala": "sin", "Tamil": "tam", "Thai": "tha",
}


def short_photo_model(image):
    """Compare small script families on one short line within the OCR deadline."""
    best = None
    best_score = 0
    for models in ("ori+ben", "khm+lao", "mya+sin", "tam", "urd+ara+fas", "eng+vie"):
        if time.monotonic() + .45 > DEADLINE:
            break
        try:
            mode = "13" if models == "urd+ara+fas" else "7"
            lines = scan(image, models, mode, mean_score=True)["observations"]
        except (ValueError, subprocess.CalledProcessError):
            continue
        for line in lines:
            if sum(c.isalpha() for c in line["text"]) < 3:
                continue
            if line["confidence"] > best_score:
                best, best_score = models, line["confidence"]
        if best_score >= .92:
            break
    return best if best_score >= .45 else None


def photo_languages(image, source):
    if source == "recover":
        # Internal retry only. Repeating the same page script estimate can
        # lock a photographed Indic paragraph to the Latin navigation.
        models = "ori+hin+ben+eng+vie"
        if image.startswith(b"P5\n"):
            _, dims, _, raster = image.split(b"\n", 3)
            width, height = map(int, dims.split())
            if width >= 4 * height:
                return short_photo_model(image) or models
            start, end = height // 3, 2 * height // 3
            sample = f"P5\n{width} {end-start}\n255\n".encode() + raster[start*width:end*width]
            try:
                probe = scan(sample, models)
            except (ValueError, subprocess.CalledProcessError):
                return models
            text = "".join(item["text"] for item in probe["observations"])
            letters = [c for c in text if c.isalpha()]
            for lo, model in [(0x0b00, "ori"), (0x0900, "hin"), (0x0980, "ben")]:
                count = sum(lo <= ord(c) < lo + 128 for c in letters)
                if count >= 12 and count * 3 >= len(letters) * 2:
                    return model
        return models
    if source == "ori-only":
        return "ori"
    if source != "auto":
        if source not in MODELS:
            raise ValueError()
        return MODELS[source] if source in ("en", "ar") else MODELS[source] + "+eng"
    # Orientation/script detection needs enough characters. Small signs and
    # mixed screenshots fall back to a bounded multilingual recognizer.
    try:
        raw = execute(["tesseract", "stdin", "stdout", "--psm", "0", "-c", "min_characters_to_try=12"], image, 4096)
        script = re.search(rb"(?m)^Script: (\w+)", raw)
        if script and script[1] == b"Latin":
            confidence = re.search(rb"(?m)^Script confidence: ([0-9]+)", raw)
            if confidence and int(confidence[1]) >= 5:
                return "eng+vie"
        if script and script[1].decode() in SCRIPTS:
            return SCRIPTS[script[1].decode()] + "+eng"
    except subprocess.CalledProcessError:
        pass
    return "eng+vie+ori+hin+jpn+tha"


def scan(image, languages=None, layout="6", *, mean_score=False):
    tsv = execute(
        [
            "tesseract",
            "stdin",
            "stdout",
            "-l",
            languages or os.environ.get("OCR_LANGS", "eng"),
            "--psm",
            layout,
            "tsv",
        ],
        image,
        524288,
    ).decode()
    lines = {}
    for row in tsv.splitlines()[1:]:
        fields = row.split("\t", 11)
        if len(fields) != 12:
            continue
        left, top, w, h = map(int, fields[6:10])
        if fields[0] == "1":
            width, height = w, h
        if fields[0] == "5" and fields[11].strip():
            lines.setdefault(tuple(fields[1:5]), []).append(
                (left, top, left + w, top + h, float(fields[10]), fields[11].strip())
            )
    observations = []
    for i, words in enumerate(lines.values()):
        xs, ys, rights, bottoms, confidence, text = zip(*words)
        points = [
            {"x": x / width, "y": y / height}
            for x, y in [(min(xs), min(ys)), (max(rights), max(bottoms))]
        ]
        observations.append(
            dict(
                level="line",
                text=" ".join(text),
                reading_order=i,
                # Floor to whole percentages so uncertain text stays below review thresholds.
                confidence=int(sum(confidence) / len(confidence) if mean_score else min(confidence)) / 100,
                polygon=dict(points=points),
            )
        )
    if not observations:
        raise ValueError()
    return dict(observations=observations)


def dense_models(image):
    """Estimate script on a small band before decoding the full page once."""
    _, dims, _, raster = image.split(b"\n", 3)
    width, height = map(int, dims.split())
    rows = max(1, height // 5)
    start = (height - rows) // 2 * width
    sample = f"P5\n{width} {rows}\n255\n".encode() + raster[start:start + rows * width]
    models = photo_languages(sample, "auto")
    if models == "hin+mar+eng":
        try:
            lines = scan(sample, "mar")["observations"]
        except (ValueError, subprocess.CalledProcessError):
            return models
        words = set(re.findall(r"[\u0900-\u0963]+", " ".join(line["text"] for line in lines)))
        if words & {"आहे", "आहेत", "आणि", "येथे", "मध्ये", "मराठी"}:
            return "mar"
        if words & {"छ", "छन्", "नेपाल", "हाम्रो", "नेपाली"}:
            return "nep"
        if words & {"है", "हैं", "और", "यह", "में"}:
            return "hin"
        return "hin+mar"
    if models.endswith("+eng"):
        return models.removesuffix("+eng")
    return models


def ocr(data, mime, source=None, layout="6"):
    if mime == "application/pdf" and data.startswith(b"%PDF-"):
        info = execute(["pdfinfo", "-"], data, 65536)
        count = int(re.search(rb"^Pages:\s+(\d+)", info, re.M)[1])
        if not 1 <= count <= 5:
            raise ValueError()
        pages = []
        for i in range(1, count + 1):
            pages.append(
                scan(
                    execute(
                        [
                            "pdftoppm",
                            "-singlefile",
                            "-scale-to",
                            "1200",
                            "-f",
                            str(i),
                            "-l",
                            str(i),
                            "-png",
                            "-",
                        ],
                        data,
                        12582912,
                    )
                )
            )
    elif mime == "image/x-portable-graymap" and data.startswith(b"P5\n"):
        if os.environ.get("OCR_DENSE") == "1" and source == "auto":
            models = dense_models(data)
        elif os.environ.get("OCR_DENSE") == "1" and source in MODELS:
            models = MODELS[source]
        else:
            models = photo_languages(data, source)
        if source == "recover":
            width, height = map(int, data.split(b"\n", 2)[1].split())
            if width >= 4 * height:
                layout = "13" if models == "urd+ara+fas" else "7"
        pages = [scan(data, models, layout)]
    elif data.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")) or (
        data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    ):
        pages = [scan(data, photo_languages(data, source) if source else None, layout)]
    else:
        raise ValueError()
    return json.dumps(dict(pages=pages), ensure_ascii=False).encode()


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_FSIZE, (12582912, 12582912))
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_AS, (260 * 1024**2, 260 * 1024**2))
    try:
        data = sys.stdin.buffer.read(8388609)
        if not data or len(data) > 8388608:
            raise ValueError()
        result = {"speech": speech, "ocr": ocr}[sys.argv[1]](data, *sys.argv[2:])
        sys.stdout.buffer.write(result)
    except subprocess.TimeoutExpired:
        sys.exit(3)
    except (ValueError, IndexError, TypeError, OSError, subprocess.SubprocessError):
        sys.exit(2)
