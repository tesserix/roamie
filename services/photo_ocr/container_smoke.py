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
