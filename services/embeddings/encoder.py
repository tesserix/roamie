"""Private, stateless multilingual E5 inference. No user text in logs or storage."""

from pathlib import Path
import os
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MODEL = (
    "intfloat/multilingual-e5-small@614241f622f53c4eeff9890bdc4f31cfecc418b3:mean-v1"
)
ROOT = Path(os.getenv("E5_DIRECTORY", "/opt/e5"))
tokenizer = Tokenizer.from_file(str(ROOT / "tokenizer.json"))
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
session = ort.InferenceSession(
    str(ROOT / "model.onnx"), options, providers=["CPUExecutionProvider"]
)


def handler(event, _context):
    if not isinstance(event, dict) or set(event) != {"kind", "text"}:
        return {"error": "invalid"}
    kind, text = event["kind"], event["text"]
    if (
        kind not in ("passage", "query")
        or not isinstance(text, str)
        or not text.strip()
        or len(text) > 512
    ):
        return {"error": "invalid"}
    ids = tokenizer.encode(f"{kind}: {text}").ids
    if len(ids) > 512:
        return {"error": "invalid"}
    tokens = np.asarray([ids], dtype=np.int64)
    (hidden,) = session.run(
        None,
        {
            "input_ids": tokens,
            "attention_mask": np.ones_like(tokens),
            "token_type_ids": np.zeros_like(tokens),
        },
    )
    vector = hidden[0].mean(axis=0)
    norm = np.linalg.norm(vector)
    if vector.shape != (384,) or not np.isfinite(norm) or norm == 0:
        return {"error": "unavailable"}
    return {"model": MODEL, "embedding": (vector / norm).tolist()}
