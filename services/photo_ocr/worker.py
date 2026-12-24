"""IAM-only synchronous image recognition. Never persist source images."""
import base64
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import time

from local_media import MODELS


def quality(document):
    scores = [item["confidence"] for page in document["pages"]
              for item in page["observations"] if item["text"].strip()]
    return sum(scores) / len(scores) if scores else 0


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
    key = "v1/" + hashlib.sha256(f"{owner}:{source}:".encode() + data).hexdigest()
    try:
        previous = None if documents else get(key)
        if previous and 0 <= time.time() - previous["time"] < 600:
            return dict(document=previous["document"], status="completed", cached=True)
    except Exception:
        print("ocr_cache_read_unavailable", flush=True)

    best = None
    expired = False
    for layout in (("6",) if mime == "application/pdf" else ("6", "11")):
        try:
            hint = source
            if hint == "auto" and best:
                # English navigation can dominate script detection around a paragraph.
                text = "".join(item["text"] for p in best["pages"] for item in p["observations"])
                if sum("\u0b00" <= c <= "\u0b7f" for c in text) >= 12:
                    hint = "or"
            candidate = scan(data, mime, hint, layout)
        except subprocess.TimeoutExpired:
            expired = True
            continue
        except subprocess.CalledProcessError as error:
            expired |= error.returncode == 3
            continue
        except subprocess.SubprocessError:
            continue
        if quality(candidate) > (quality(best) if best else 0):
            best = candidate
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


def prepare(data, mime, layout):
    # Normalize monitor photos before script detection. Keep normalized boxes
    # aligned with the original and constrain decoding to one supported frame.
    codec = {"image/jpeg": "mjpeg", "image/png": "png", "image/webp": "webp"}[mime]
    edge = 1600 if layout == "6" else 1120
    command = [
        "ffmpeg", "-v", "error", "-protocol_whitelist", "pipe", "-f", "image2pipe",
        "-c:v", codec, "-threads", "1", "-max_pixels", "16777216", "-i", "pipe:0",
        "-frames:v", "1", "-filter_threads", "1", "-vf",
        f"scale='min(iw,{edge})':'min(ih,{edge})':force_original_aspect_ratio=decrease",
        "-pix_fmt", "gray", "-c:v", "pgm", "-f", "image2pipe", "pipe:1",
    ]
    raw = subprocess.run(command, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                         env={"PATH": "/usr/bin:/bin"}, timeout=2.5 if layout == "6" else .65, check=True).stdout
    magic, dimensions, depth, pixels = raw.split(b"\n", 3)
    if magic != b"P5" or depth != b"255" or not pixels:
        raise ValueError()
    sample = pixels[::31]
    if sum(sample) < 118 * len(sample):
        pixels = pixels.translate(bytes(reversed(range(256))))
    return b"P5\n" + dimensions + b"\n255\n" + pixels


def recognize(data, mime, source, layout):
    # Budget preparation and OCR together, including cold starts.
    deadline = time.monotonic() + (6.5 if layout == "6" else 2.6)
    if mime != "application/pdf":
        try:
            normalized = prepare(data, mime, layout)
        except subprocess.TimeoutExpired:
            print("ocr_preparation_timeout_using_original", flush=True)
        else:
            data = normalized
            mime = "image/x-portable-graymap"
    seconds = max(.5, deadline - time.monotonic())
    result = subprocess.run(
        [sys.executable, "-I", "/app/local_media.py", "ocr", mime, source, layout],
        input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env={"PATH": "/usr/bin:/bin", "OCR_SECONDS": str(seconds - .25)},
        timeout=seconds, check=True)
    if len(result.stdout) > 1024 * 1024:
        raise ValueError()
    return json.loads(result.stdout)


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
            result = process(json.loads(invocation.read()), recognize, get, put,
                             documents=not os.environ.get("OCR_RESULT_BUCKET"))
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
