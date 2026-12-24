"""Isolated one-frame photo decoder. No credentials, filenames or network input."""
import io
import resource
import sys

from PIL import Image


def main():
    resource.setrlimit(resource.RLIMIT_AS, (256 * 1024**2, 256 * 1024**2))
    codec = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}[sys.argv[1]]
    edge = {"6": 1600, "11": 1120}[sys.argv[2]]
    raw = sys.stdin.buffer.read(4194305)
    if len(raw) > 4194304:
        raise ValueError()
    with Image.open(io.BytesIO(raw), formats=[codec]) as image:
        if image.width * image.height > 16777216 or getattr(image, "is_animated", False):
            raise ValueError()
        image.draft("L", (edge, edge))
        gray = image.convert("L")
        gray.thumbnail((edge, edge), Image.Resampling.BILINEAR)
        sys.stdout.buffer.write(f"P5\n{gray.width} {gray.height}\n255\n".encode())
        sys.stdout.buffer.write(gray.tobytes())


if __name__ == "__main__":
    main()
