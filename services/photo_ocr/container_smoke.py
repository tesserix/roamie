"""Hosted container contract test with real Tesseract and an isolated in-memory result store."""
import base64
import pathlib
import runpy
import subprocess
import struct
import zlib
import worker

cache = {}


def invoke(owner, data):
    event = dict(owner=owner, data=base64.b64encode(data).decode(), source="en", mime="image/png")
    try:
        return worker.process(event, worker.recognize, cache.get, cache.__setitem__)
    except ValueError:
        return {"status": "unavailable"}


# Oversized dimensions and mismatched codecs must fail before OCR.
def chunk(name, data):
    return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))


oversized = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 4097, 4097, 8, 0, 0, 0, 0))
             + chunk(b"IDAT", b"") + chunk(b"IEND", b""))
photo = pathlib.Path("/tmp-light.jpg").read_bytes()
for raw, mime in [(oversized, "image/png"), (photo, "image/png")]:
    try:
        worker.prepare(raw, mime, "6")
    except subprocess.CalledProcessError:
        pass
    else:
        raise AssertionError("invalid photo accepted")
for layout, edge in [("6", 1600), ("11", 1120)]:
    pgm = worker.prepare(photo, "image/jpeg", layout)
    magic, dims, depth, raster = pgm.split(b"\n", 3)
    w, h = map(int, dims.split())
    assert magic == b"P5" and depth == b"255" and max(w, h) <= edge and len(raster) == w * h


runpy.run_path("scripts/ci/photo-smoke.py")["smoke"](invoke)

# Mixed browser controls and a photographed dark paragraph. No user image in CI.
def diagnostic_scan(data, mime, hint, layout):
    result = worker.recognize(data, mime, hint, layout)
    lines = [item["text"] for page in result["pages"] for item in page["observations"]]
    print("synthetic OCR", hint, layout, len(lines), round(worker.quality(result), 2),
          "Odia characters", sum("\u0b00" <= c <= "\u0b7f" for c in "".join(lines)), flush=True)
    return result


for source in ("auto", "or"):
    image = pathlib.Path("/tmp-fixture.jpg").read_bytes()
    request = dict(owner="e"*64, source=source, mime="image/jpeg",
                   data=base64.b64encode(image).decode())
    result = worker.process(request, diagnostic_scan, cache.get, cache.__setitem__)
    lines = [item["text"] for page in result.get("document", {}).get("pages", [])
             for item in page["observations"]]
    text = " ".join(lines)
    print("synthetic dark paragraph", source, result["status"], len(text), flush=True)
    assert "ଭାଷା" in text and sum("\u0b00" <= c <= "\u0b7f" for c in text) > 30

for source in ("auto", "or"):
    image = pathlib.Path("/tmp-light.jpg").read_bytes()
    request = dict(owner="f"*64, source=source, mime="image/jpeg",
                   data=base64.b64encode(image).decode())
    result = worker.process(request, diagnostic_scan, cache.get, cache.__setitem__)
    lines = [item for page in result.get("document", {}).get("pages", [])
             for item in page["observations"]]
    text = " ".join(item["text"] for item in lines)
    print("synthetic light paragraph", source, result["status"], len(text), flush=True)
    assert "Search" not in text and "Share" not in text
    assert "ଭାଷା" in text and sum("\u0b00" <= c <= "\u0b7f" for c in text) >= 80
    assert all(.15 < point["y"] < .85 for line in lines for point in line["polygon"]["points"])

for source in ("auto", "or"):
    image = pathlib.Path("/tmp-story.jpg").read_bytes()
    request = dict(owner="d"*64, source=source, mime="image/jpeg",
                   data=base64.b64encode(image).decode())
    result = worker.process(request, diagnostic_scan, cache.get, cache.__setitem__)
    print("synthetic story lines", [o["text"] for p in result.get("document", {}).get("pages", [])
                                    for o in p["observations"]], flush=True)
    runpy.run_path("scripts/ci/photo-smoke.py")["check_story"](result)


def misclassified_first_pass(data, mime, hint, layout):
    if layout == "6":
        return dict(pages=[dict(observations=[
            dict(text="Discussion Read", confidence=.91),
            dict(text="AE QAEI MAEE GAA LAA GAA AOO MINL ASDD QQEA LILI AEG", confidence=.04),
        ])])
    assert hint == "recover"
    return diagnostic_scan(data, mime, hint, layout)


result = worker.process(request | dict(source="auto", owner="c"*64),
                        misclassified_first_pass, cache.get, cache.__setitem__)
print("synthetic recovered lines", [o["text"] for p in result.get("document", {}).get("pages", [])
                                     for o in p["observations"]], flush=True)
runpy.run_path("scripts/ci/photo-smoke.py")["check_story"](result)
