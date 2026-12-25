"""IAM-only synchronous image recognition. Never persist source images."""
import base64
from functools import partial
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import time
import unicodedata

from local_media import MODELS


def quality(document):
    scores = [item["confidence"] for page in document["pages"]
              for item in page["observations"] if item["text"].strip()]
    return sum(scores) / len(scores) if scores else 0


def photo_score(document, source):
    lines = [o["text"] for page in document["pages"] for o in page["observations"]]
    lengths = [sum(c.isalpha() for c in line) for line in lines]
    letters = sum(lengths)
    odia = sum("\u0b00" <= c <= "\u0b7f" for line in lines for c in line)
    if source == "or" and letters and not any(
            "\u0b05" <= c <= "\u0b39" for line in lines for c in line):
        return 0
    # Prices and short CJK signs can legitimately have one symbol per line.
    if not letters:
        return quality(document) if any(c.isdigit() for line in lines for c in line) else 0
    fragments = sum(n <= 1 and line.isascii() and not line.strip().isdecimal()
                    for n, line in zip(lengths, lines))
    if len(lines) >= 3 and fragments * 2 >= len(lines) and max(lengths) < 10:
        return 0
    # Minimum word confidence can be zero for an otherwise readable long line.
    # Give coverage weight without letting an arbitrarily long page dominate.
    # Count dependent vowel marks too, so Indic writing isn't penalized
    # relative to a Latin retry. Keep confidence decisive for similar coverage.
    marks = sum(unicodedata.category(c).startswith("M") for line in lines for c in line)
    coverage = letters + marks
    if source == "or" or (source == "auto" and odia >= 12):
        coverage = odia + (coverage - odia) * .15
    return (.55 + quality(document)) * (1 + min(coverage, 200)) ** .65


def paragraph_evidence(document):
    """Count text independently of a short high-confidence browser heading."""
    lines = [item for page in document["pages"] for item in page["observations"]]
    letters = sum(c.isalpha() for item in lines for c in item["text"])
    latin = sum(c.isascii() and c.isalpha() for item in lines for c in item["text"])
    weak = sum(sum(c.isalpha() for c in item["text"]) for item in lines
               if item["confidence"] < .35)
    return letters, letters >= 32 and latin * 4 >= letters * 3 and weak * 2 >= letters


def trim_navigation(document):
    # Only trim a short Latin edge around a well-supported non-Latin body.
    # Keep prices, mixed text within the passage, and standalone signs.
    for page in document["pages"]:
        lines = page["observations"]
        body = [i for i, item in enumerate(lines)
                if sum(c.isalpha() and not c.isascii() for c in item["text"]) >= 8]
        if len(body) < 3:
            continue

        def navigation(item):
            text = item["text"].strip()
            latin = sum(c.isascii() and c.isalpha() for c in text)
            digits = [c for c in text if c.isdecimal()]
            # A forced script can turn browser controls into a short jumble
            # of Latin and local digits. Preserve real dates and prices.
            mixed_digits = {c.isascii() for c in digits} == {False, True}
            if mixed_digits and len(digits) >= 5 and len(text) <= 32:
                return len(digits) * 2 >= len(text) and any(c.isalpha() for c in text)
            return len(text) <= 32 and latin >= 2 and latin * 2 >= len(text) and not digits

        page["observations"] = [item for i, item in enumerate(lines)
                                if body[0] <= i <= body[-1] or not navigation(item)]


def process(event, scan, get, put, *, documents=False):
    owner, source = event["owner"], event["source"]
    if not re.fullmatch("[0-9a-f]{64}", owner) or (source != "auto" and source not in MODELS):
        raise ValueError()
    if not 1 <= len(event["data"]) <= 5592408:
        raise ValueError()
    data = base64.b64decode(event["data"], validate=True)
    mime = event["mime"]
    valid = {"application/pdf": documents and data.startswith(b"%PDF-"),
             "image/png": data.startswith(b"\x89PNG\r\n\x1a\n"),
             "image/jpeg": data.startswith(b"\xff\xd8\xff"),
             "image/webp": data.startswith(b"RIFF") and data[8:12] == b"WEBP"}
    if len(data) > 4194304 or not valid.get(mime):
        raise ValueError()
    key = "v1/" + hashlib.sha256(f"paragraph3:{owner}:{source}:".encode() + data).hexdigest()
    try:
        previous = None if documents else get(key)
        if previous and 0 <= time.time() - previous["time"] < 600:
            return dict(document=previous["document"], status="completed", cached=True)
    except Exception:
        print("ocr_cache_read_unavailable", flush=True)

    best = None
    best_score = 0
    bounds = None
    expired = False
    suspect_letters = 0
    for layout in (("6",) if mime == "application/pdf" else ("6", "11")):
        try:
            hint = source
            if hint == "auto" and not documents and (suspect_letters or expired):
                hint = "recover"
            elif hint in ("auto", "or") and best and not documents:
                # English navigation can dominate script detection around a paragraph.
                text = "".join(item["text"] for p in best["pages"] for item in p["observations"])
                odia = sum("\u0b00" <= c <= "\u0b7f" for c in text)
                if odia >= 48 and odia * 4 >= len(text.replace(" ", "")) * 3:
                    hint = "ori-only"
                elif odia >= 12:
                    hint = "or"
                elif hint == "auto" and quality(best) < .65:
                    hint = "recover"
            elif layout == "11" and not documents and not best:
                hint = "recover" if source == "auto" else source
            candidate = scan(data, mime, hint, layout)
        except subprocess.TimeoutExpired:
            expired = True
            continue
        except subprocess.CalledProcessError as error:
            expired |= error.returncode == 3
            continue
        except subprocess.SubprocessError:
            continue
        # Sparse layout uses full-frame context for a second script estimate.
        # Only compare words in the same region, excluding browser controls.
        if bounds:
            top, bottom = bounds
            for page in candidate["pages"]:
                page["observations"] = [
                    item for item in page["observations"]
                    if top <= sum(p["y"] for p in item["polygon"]["points"]) / 2 <= bottom
                ]
        bounds = candidate.pop("focus_bounds", None)
        if not documents:
            trim_navigation(candidate)
            letters, weak_latin = paragraph_evidence(candidate)
            if weak_latin and source == "auto":
                suspect_letters = letters
                continue
            if suspect_letters and letters < max(18, suspect_letters // 4):
                continue  # The retry recovered only a heading.
        score = quality(candidate) if documents else photo_score(candidate, hint)
        prefer_script = False
        if hint == "ori-only" and score and best:
            # Prefer the dedicated recognizer only if it retained the passage.
            def odia_count(doc):
                return sum("\u0b00" <= c <= "\u0b7f" for p in doc["pages"]
                           for item in p["observations"] for c in item["text"])
            if odia_count(candidate) >= .9 * odia_count(best) and quality(candidate) >= .25:
                prefer_script = True
        if score > best_score or prefer_script:
            best, best_score = candidate, score
        if best and quality(best) >= .8 and all(
                o["confidence"] >= .6 for p in best["pages"] for o in p["observations"]):
            break
    if not best:
        return dict(status="timeout" if expired else "unreadable")
    confident = quality(best) >= .8 and all(
        o["confidence"] >= .6 for p in best["pages"] for o in p["observations"])
    if confident and not documents:
        try:
            put(key, dict(time=time.time(), document=best))
        except Exception:
            print("ocr_cache_write_unavailable", flush=True)
    return dict(document=best, status="completed" if confident else "review_required", cached=False)


def prepare(data, mime, layout, *, remaining=2.5):
    # Normalize monitor photos before script detection. Keep normalized boxes
    # aligned with the original and constrain decoding to one supported frame.
    command = [sys.executable, "-I", "/app/decode_photo.py", mime, layout]
    raw = subprocess.run(command, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                         env={"PATH": "/usr/bin:/bin"}, timeout=min(remaining, 2.5 if layout == "6" else .65), check=True).stdout
    magic, dimensions, depth, pixels = raw.split(b"\n", 3)
    if magic != b"P5" or depth != b"255" or not pixels:
        raise ValueError()
    sample = pixels[::31]
    if sum(sample) < 118 * len(sample):
        pixels = pixels.translate(bytes(reversed(range(256))))
    return b"P5\n" + dimensions + b"\n255\n" + pixels


def paragraph_region(pixels, width, height):
    """Find a run of text baselines separated from browser chrome by whitespace."""
    threshold = bytes(0 if i < 145 else 1 for i in range(256))
    mask = pixels.translate(threshold)
    bands = []
    for y in range(height):
        row = mask[y * width:(y + 1) * width]
        if row.count(b"\x01\x00") < max(10, width // 65):
            continue
        if bands and y - bands[-1][1] <= 3:
            bands[-1][1] = y + 1
        else:
            bands.append([y, y + 1])
    bands = [(a, b) for a, b in bands if b - a >= 4]
    groups = []
    for a, b in bands:
        if not groups or a - groups[-1][-1][1] > 2 * max(b - a, groups[-1][-1][1] - groups[-1][-1][0]):
            groups.append([])
        groups[-1].append((a, b))
    if not groups:
        return 0, height
    group = max(groups, key=len)
    if len(group) < 3 or len(group) * 2 <= len(bands):
        return 0, height
    margin = max(b - a for a, b in group)
    return max(0, group[0][0] - margin), min(height, group[-1][1] + margin)


def dense_page(pixels, width):
    """Count separated text bands with many glyph edges, ignoring flat backgrounds."""
    if width < 480:
        return False
    mask = pixels.translate(bytes(int(i >= 145) for i in range(256)))
    bands = rows = 0
    previous = -5
    for y in range(len(mask) // width):
        if mask[y * width:(y + 1) * width].count(b"\x01\x00") < max(32, width // 32):
            continue
        if y - previous > 4:
            bands += 1
        previous = y
        rows += 1
    return bands >= 9 and rows >= 80


def recognize(data, mime, source, layout, *, focus=True, until=None):
    # Budget preparation and OCR together, including cold starts.
    now = time.monotonic()
    limit = 6.5 if layout == "6" else 2.6
    if until is not None:
        if source == "recover":
            limit = 4.5
        limit = min(limit, until - now)
    if limit <= .25:
        raise subprocess.TimeoutExpired("photo", limit)
    deadline = now + limit
    dense = False
    top, bottom, height = 0, 1, 1
    if mime != "application/pdf":
        try:
            normalized = prepare(data, mime, layout, remaining=limit)
        except subprocess.TimeoutExpired:
            print("ocr_preparation_timeout_using_original", flush=True)
        else:
            data = normalized
            if focus and (layout == "6" or source in ("recover", "ori-only")):
                _, dimensions, _, pixels = normalized.split(b"\n", 3)
                width, height = map(int, dimensions.split())
                dense = layout == "6" and until is not None and dense_page(pixels, width)
                if dense:
                    # A second, sparse pass cannot finish a full page. Let the
                    # first read use the shared deadline and retain all margins.
                    deadline = until
                else:
                    top, bottom = paragraph_region(pixels, width, height)
                if top or bottom != height:
                    header = f"P5\n{width} {bottom - top}\n255\n".encode()
                    data = header + pixels[top * width:bottom * width]
            mime = "image/x-portable-graymap"
    seconds = deadline - time.monotonic()
    if seconds <= .25:
        raise subprocess.TimeoutExpired("photo", limit)
    mode = layout
    if source in ("recover", "ori-only"):
        mode = "6"
    elif source == "ar" and layout == "11" and focus:
        mode = "13"  # Raw line segmentation recovers joined Arabic glyphs.
    result = subprocess.run(
        [sys.executable, "-I", "/app/local_media.py", "ocr", mime, source, mode],
        input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env={"PATH": "/usr/bin:/bin", "OCR_SECONDS": str(seconds - .25),
             "OCR_DENSE": "1" if dense else "0"},
        timeout=seconds, check=True)
    if len(result.stdout) > 1024 * 1024:
        raise ValueError()
    document = json.loads(result.stdout)
    if top or bottom != height:
        document["focus_bounds"] = (top / height, bottom / height)
        for page in document["pages"]:
            for item in page["observations"]:
                for point in item["polygon"]["points"]:
                    point["y"] = (top + point["y"] * (bottom - top)) / height
    return document


def storage():
    bucket = os.environ.get("OCR_RESULT_BUCKET")
    if not bucket:
        return lambda key: None, lambda key, value: None
    import boto3
    from botocore.config import Config
    client = boto3.client("s3", config=Config(connect_timeout=.4, read_timeout=.5,
                                              retries={"total_max_attempts": 1}))

    def get(key):
        try:
            response = client.get_object(Bucket=bucket, Key=key)
        except client.exceptions.ClientError as exc:
            if exc.response["Error"]["Code"] in ("AccessDenied", "NoSuchKey"):
                return None  # No ListBucket grant, absent objects return 403.
            raise
        with response["Body"] as stream:
            return json.loads(stream.read(1100000))

    def put(key, value):
        client.put_object(Bucket=bucket, Key=key, Body=json.dumps(value).encode(),
                          ServerSideEncryption="AES256", ContentType="application/json")
    return get, put


def runtime():
    get, put = storage()
    documents = not os.environ.get("OCR_RESULT_BUCKET")
    host = os.environ["AWS_LAMBDA_RUNTIME_API"]
    path = "/2018-06-01/runtime/invocation/"
    while True:
        connection = http.client.HTTPConnection(host)
        connection.request("GET", path + "next")
        invocation = connection.getresponse()
        request_id = invocation.getheader("Lambda-Runtime-Aws-Request-Id")
        if invocation.status != 200 or not request_id:
            raise RuntimeError("Runtime polling failed")
        try:
            # Share the existing 6.5 + 2.6 seconds across both passes, including
            # cache lookup. A quick empty first read can fund script recovery.
            until = None if documents else time.monotonic() + 9.1
            scan = partial(recognize, focus=not documents, until=until)
            result = process(json.loads(invocation.read()), scan, get, put, documents=documents)
        except Exception:
            result = {"status": "unavailable"}
        print(json.dumps({"status": result["status"], "cached": result.get("cached", False)}),
              flush=True)
        connection.request("POST", path + request_id + "/response", json.dumps(result).encode(),
                           {"Content-Type": "application/json"})
        response = connection.getresponse()
        response.read()
        connection.close()
        if response.status != 202:
            raise RuntimeError("Runtime response failed")


if __name__ == "__main__":
    runtime()
