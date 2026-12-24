"""Run only in hosted CI. Use a checked-in synthetic sign and fresh, unrelated owners."""
import base64
import json
import pathlib
import secrets
import subprocess
import tempfile
import time


def invoke(owner, data, source="en", mime="image/png"):
    request = {"data": base64.b64encode(data).decode(), "source": source,
               "mime": mime, "owner": owner}
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp)
        (path / "request.json").write_text(json.dumps(request))
        start = time.monotonic()
        metadata = subprocess.check_output([
            "aws", "lambda", "invoke", "--function-name", "roamie-production-photo-ocr",
            "--region", "ap-south-1", "--payload", f"fileb://{path}/request.json",
            "--output", "json", str(path / "response.json")])
        if "FunctionError" in json.loads(metadata):
            raise RuntimeError("private worker execution failed")
        result = json.loads((path / "response.json").read_bytes())
        print("OCR", result.get("status"), "cached", result.get("cached"),
              "elapsed_ms", round(1000 * (time.monotonic() - start)))
        return result


def smoke(invoke):
    photo = pathlib.Path("services/api/testdata/sign.png").read_bytes()
    a, b = secrets.token_hex(32), secrets.token_hex(32)
    for owner, expected in ((a, False), (a, True), (b, False)):
        result = invoke(owner, photo)
        if result.get("status") != "completed" or result.get("cached") is not expected:
            raise RuntimeError("unexpected review or cache state")
        lines = result["document"]["pages"][0]["observations"]
        if not any("STATION" in line["text"] and line["polygon"]["points"] for line in lines):
            raise RuntimeError("missing sign recognition or layout")
    if invoke(a, b"invalid").get("document") is not None:
        raise RuntimeError("malformed photo accepted")


if __name__ == "__main__":
    for hint in ("auto", "or"):
        sample = pathlib.Path("/tmp/paragraph.jpg").read_bytes()
        response = invoke(secrets.token_hex(32), sample, hint, "image/jpeg")
        text = " ".join(item["text"] for page in response.get("document", {}).get("pages", [])
                        for item in page["observations"])
        if "ଭାଷା" not in text or sum("\u0b00" <= c <= "\u0b7f" for c in text) < 30:
            raise RuntimeError("Odia paragraph recognition failed for " + hint)
        print("Odia paragraph recognized", hint)
    for hint in ("auto", "or"):
        sample = pathlib.Path("/tmp/light.jpg").read_bytes()
        response = invoke(secrets.token_hex(32), sample, hint, "image/jpeg")
        text = " ".join(item["text"] for page in response.get("document", {}).get("pages", [])
                        for item in page["observations"])
        if ("Search" in text or "Share" in text or "ଭାଷା" not in text or
                sum("\u0b00" <= c <= "\u0b7f" for c in text) < 80):
            raise RuntimeError("Light Odia paragraph recognition failed for " + hint)
        print("Light Odia paragraph recognized", hint)
    smoke(invoke)
