"""Hosted container contract test with real Tesseract and an isolated in-memory result store."""
import base64
import pathlib
import runpy
import worker

cache = {}


def invoke(owner, data):
    event = dict(owner=owner, data=base64.b64encode(data).decode(), source="en", mime="image/png")
    try:
        return worker.process(event, worker.recognize, cache.get, cache.__setitem__)
    except ValueError:
        return {"status": "unavailable"}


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
