"""Hosted container contract test with real Tesseract and an isolated in-memory result store."""
import base64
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
for source in ("auto", "or"):
    import pathlib
    image = pathlib.Path("/tmp-fixture.jpg").read_bytes()
    request = dict(owner="e"*64, source=source, mime="image/jpeg",
                   data=base64.b64encode(image).decode())
    result = worker.process(request, worker.recognize, cache.get, cache.__setitem__)
    lines = [item["text"] for page in result.get("document", {}).get("pages", [])
             for item in page["observations"]]
    text = " ".join(lines)
    print("synthetic dark paragraph", source, result["status"], text[:280], flush=True)
    assert "ଭାଷା" in text and sum("\u0b00" <= c <= "\u0b7f" for c in text) > 30
