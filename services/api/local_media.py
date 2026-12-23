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

DEADLINE = time.monotonic() + 16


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


def scan(image):
    tsv = execute(
        [
            "tesseract",
            "stdin",
            "stdout",
            "-l",
            os.environ.get("OCR_LANGS", "eng"),
            "--psm",
            "6",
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
                confidence=int(min(confidence)) / 100,
                polygon=dict(points=points),
            )
        )
    if not observations:
        raise ValueError()
    return dict(observations=observations)


def ocr(data, mime):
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
    elif data.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")) or (
        data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    ):
        pages = [scan(data)]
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
    except (ValueError, IndexError, TypeError, OSError, subprocess.SubprocessError):
        sys.exit(2)
