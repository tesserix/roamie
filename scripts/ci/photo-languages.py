"""Hosted, synthetic OCR checks. Exercise the same image in auto and manual mode."""
import base64
import difflib
import pathlib
import re
import subprocess
import sys
import time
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


DENSE = [
    "सकाळी गावातील लोक बाजारात भाजी आणि फळे घेण्यासाठी जातात.",
    "शाळेतील मुलांना मराठी भाषा शिकायला खूप आवडते.",
    "रेल्वे स्थानकाजवळ प्रवाशांसाठी पिण्याच्या पाण्याची सोय आहे.",
    "पावसाळ्यात डोंगरावर अनेक छोटे मोठे धबधबे दिसतात.",
    "दर रविवारी सकाळी सार्वजनिक वाचनालय उघडे असते.",
    "शहरातून गावाकडे जाणारी शेवटची बस रात्री नऊ वाजता सुटते.",
    "समुद्र किनाऱ्यावर फिरायला जाण्यासाठी संध्याकाळची वेळ चांगली आहे.",
    "स्थानिक कलाकारांनी रंगमंचावर सुंदर कार्यक्रम सादर केला.",
    "आज सकाळी मुलांनी शाळेच्या आवारात नवीन झाडे लावली.",
    "शेतकरी बाजारात ताजी फळे आणि हिरव्या भाज्या विकतात.",
    "रस्त्याच्या दोन्ही बाजूला मोठी आणि सावली देणारी झाडे आहेत.",
    "सर्व प्रवाशांनी आपले सामान स्वतःजवळ ठेवावे.",
    "संग्रहालय पाहण्यासाठी तिकीट खिडकीवर रांगेत उभे राहावे.",
    "नदीच्या पलीकडे असलेल्या गावात जाण्यासाठी नवीन पूल बांधला आहे.",
    "उद्या सकाळी आठ वाजता मुख्य प्रवेशद्वाराजवळ सगळ्यांनी भेटावे.",
]


def render(folder):
    folder.mkdir(exist_ok=True)
    picker = pathlib.Path("apps/mobile/src/lib/languages.ts").read_text().split("};", 1)[0]
    assert set(re.findall(r"(?m)^ +([a-z]+):", picker)) == SAMPLES.keys()
    for code, text in SAMPLES.items():
        subprocess.run(["pango-view", "--no-display", "--margin=28", "--font=Noto Sans 34",
                        "--text=" + text, "--output=" + str(folder / (code + ".png"))], check=True)

    subprocess.run(["pango-view", "--no-display", "--margin=22", "--spacing=18",
                    "--background=#343434", "--foreground=white", "--font=Noto Sans Devanagari 23",
                    "--text=" + "\n".join(f"{i}. {line}" for i, line in enumerate(DENSE, 1)),
                    "--output=" + str(folder / "dense.png")], check=True)

    subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(folder / "dense.png"),
                    "-vf", "scale=1400:-2,format=gray,rotate=0.016:fillcolor=0x343434,noise=alls=15:all_seed=42,format=gray",
                    "-frames:v", "1", str(folder / "tilted.png")], check=True)


def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFC", text.casefold())
                   if c.isalnum() or unicodedata.category(c).startswith("M"))


def check(folder, read, *, automatic_only=False):
    failures = []
    for code, expected in SAMPLES.items():
        data = (folder / (code + ".png")).read_bytes()
        for source in (("auto",) if automatic_only else (code, "auto")):
            result = read(data, source)
            text = " ".join(item["text"] for page in result.get("document", {}).get("pages", [])
                            for item in page["observations"])
            score = difflib.SequenceMatcher(None, normalize(expected), normalize(text)).ratio()
            print("fixture", code, source, round(score, 2), result["status"], flush=True)
            if score < .75:
                failures.append((code, source))
    for name in ("dense.png", "tilted.png"):
        data = (folder / name).read_bytes()
        for source in (("auto",) if automatic_only else ("auto", "mr")):
            start = time.monotonic()
            result = read(data, source)
            elapsed = round((time.monotonic() - start) * 1000)
            text = normalize(" ".join(item["text"] for page in result.get("document", {}).get("pages", [])
                                      for item in page["observations"]))
            scores = [difflib.SequenceMatcher(None, normalize(line), text, autojunk=False)
                      .find_longest_match().size / len(normalize(line)) for line in DENSE]
            hits = sum(score >= .35 for score in scores)
            similarity = difflib.SequenceMatcher(None, normalize(" ".join(DENSE)), text, autojunk=False).ratio()
            print("dense Marathi", name, source, result["status"], hits, "of", len(scores),
                  round(similarity, 2), elapsed, "ms", flush=True)
            if similarity < .8 or hits < 13 or min(scores[0], scores[-1]) < .35:
                failures.append((name, source))
    if failures:
        raise RuntimeError(f"Photo recognition below threshold {failures}")


def container_check(folder):
    import worker
    from functools import partial
    assert worker.MODELS.keys() == SAMPLES.keys()

    def read(data, source):
        event = dict(owner="a"*64, source=source, mime="image/png",
                     data=base64.b64encode(data).decode())
        scan = partial(worker.recognize, until=time.monotonic() + 9.1)
        return worker.process(event, scan, lambda _: None, lambda *_: None)

    check(folder, read)


if __name__ == "__main__":
    {"render": render, "check": container_check}[sys.argv[1]](pathlib.Path(sys.argv[2]))
