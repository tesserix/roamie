"""Hosted, synthetic OCR checks. Exercise the same image in auto and manual mode."""
import base64
import difflib
import pathlib
import re
import subprocess
import sys
import unicodedata

# Keep the images independent of the expected translation and provider.
SAMPLES = {
    "ar": "محطة القطار الرئيسية في وسط المدينة",
    "bn": "শহরের প্রধান রেল স্টেশন এখানে",
    "de": "Der nächste Zug fährt zum Hauptbahnhof",
    "el": "Ο κεντρικός σταθμός είναι κοντά στην αγορά",
    "en": "The next train leaves from the central station",
    "es": "El próximo tren sale de la estación central",
    "fa": "ایستگاه قطار در مرکز شهر است",
    "fil": "Ang susunod na tren ay papunta sa lungsod",
    "fr": "Le prochain train part de la gare centrale",
    "he": "תחנת הרכבת המרכזית נמצאת ליד השוק",
    "hi": "अगली ट्रेन मुख्य रेलवे स्टेशन से चलेगी",
    "id": "Kereta berikutnya berangkat dari stasiun pusat",
    "it": "Il prossimo treno parte dalla stazione centrale",
    "ja": "次の電車は中央駅から出発します",
    "km": "ស្ថានីយរថភ្លើងនៅកណ្តាលទីក្រុង",
    "ko": "다음 열차는 중앙역에서 출발합니다",
    "lo": "ສະຖານີລົດໄຟຢູ່ໃຈກາງເມືອງ",
    "mr": "पुढील गाडी मुख्य स्थानकावरून सुटेल",
    "ms": "Kereta api seterusnya dari stesen pusat",
    "my": "မြို့လယ်တွင် မီးရထားဘူတာရှိသည်",
    "ne": "रेल स्टेशन बजारको नजिक छ",
    "nl": "De volgende trein vertrekt van het centraal station",
    "or": "ସହରର ମୁଖ୍ୟ ରେଳ ଷ୍ଟେସନ ଏଠାରେ ଅଛି",
    "pl": "Następny pociąg odjeżdża z głównego dworca",
    "pt": "O próximo trem parte da estação central",
    "ru": "Следующий поезд отправляется с главного вокзала",
    "si": "ප්‍රධාන දුම්රිය ස්ථානය නගරයේ ඇත",
    "sv": "Nästa tåg avgår från centralstationen",
    "sw": "Treni inayofuata inaondoka kituo kikuu",
    "ta": "அடுத்த ரயில் மத்திய நிலையத்தில் இருந்து புறப்படும்",
    "th": "รถไฟขบวนถัดไปออกจากสถานีกลาง",
    "tr": "Sonraki tren merkez istasyondan kalkıyor",
    "uk": "Наступний поїзд відправляється з головного вокзалу",
    "ur": "ریلوے اسٹیشن شہر کے درمیان ہے",
    "vi": "Chuyến tàu tiếp theo khởi hành từ ga trung tâm",
    "zh": "下一班列车从市中心的火车站出发",
}


def render(folder):
    folder.mkdir(exist_ok=True)
    picker = pathlib.Path("apps/mobile/src/lib/languages.ts").read_text().split("};", 1)[0]
    assert set(re.findall(r"(?m)^ +([a-z]+):", picker)) == SAMPLES.keys()
    for code, text in SAMPLES.items():
        subprocess.run(["pango-view", "--no-display", "--margin=28", "--font=Noto Sans 34",
                        "--text=" + text, "--output=" + str(folder / (code + ".png"))], check=True)


def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFC", text.casefold())
                   if c.isalnum() or unicodedata.category(c).startswith("M"))


def check(folder):
    import worker
    assert worker.MODELS.keys() == SAMPLES.keys()
    failures = []
    for code, expected in SAMPLES.items():
        data = base64.b64encode((folder / (code + ".png")).read_bytes()).decode()
        if code == "ar":
            import local_media
            import time
            pgm = worker.prepare(base64.b64decode(data), "image/png", "6")
            print("synthetic Arabic size", pgm.split(b"\n", 3)[1], flush=True)
            pixels = pgm.split(b"\n", 3)[-1]
            print("Arabic ink", min(pixels), max(pixels), sum(v < 128 for v in pixels))
            for mode in ("6", "7", "13"):
                call = subprocess.run(["tesseract", "stdin", "stdout", "-l", "ara", "--psm", mode, "tsv"],
                                      input=pgm, capture_output=True)
                print("Arabic TSV", mode, call.returncode, call.stdout.decode()[-450:], call.stderr.decode()[:150])
            for models in ("ara", "ara+eng", "urd+ara+fas"):
                local_media.DEADLINE = time.monotonic() + 5
                try:
                    print("Arabic model", models, local_media.scan(pgm, models), flush=True)
                except (ValueError, subprocess.SubprocessError) as error:
                    print("Arabic model", models, type(error).__name__, flush=True)
        for source in (code, "auto"):
            event = dict(owner="a"*64, source=source, mime="image/png", data=data)
            attempts = []

            def read(*args):
                try:
                    doc = worker.recognize(*args)
                except subprocess.SubprocessError as error:
                    attempts.append((args[-2:], type(error).__name__, getattr(error, "returncode", None)))
                    raise
                attempts.append((args[-2:], round(worker.quality(doc), 2),
                                 [o["text"] for page in doc["pages"] for o in page["observations"]]))
                return doc

            result = worker.process(event, read, lambda _: None, lambda *_: None)
            text = " ".join(item["text"] for page in result.get("document", {}).get("pages", [])
                            for item in page["observations"])
            score = difflib.SequenceMatcher(None, normalize(expected), normalize(text)).ratio()
            print("fixture", code, source, round(score, 2), result["status"], flush=True)
            if score < .75:
                print("synthetic attempts", code, source, attempts, flush=True)
                failures.append((code, source))
    if failures:
        raise RuntimeError(f"Photo recognition below threshold {failures}")


if __name__ == "__main__":
    {"render": render, "check": check}[sys.argv[1]](pathlib.Path(sys.argv[2]))
