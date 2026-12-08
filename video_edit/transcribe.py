"""Transcribe every recording in audio/ with word timestamps -> video_edit/build/transcripts.json"""
import json, re, sys
from pathlib import Path
from faster_whisper import WhisperModel

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "video_edit" / "build"
OUT.mkdir(parents=True, exist_ok=True)

files = sorted((ROOT / "audio").glob("*.m4a"), key=lambda p: int(re.search(r"\((\d+)\)", p.name).group(1)))
try:
    model = WhisperModel("large-v3", device="cuda", compute_type="float16")
    import numpy as _np
    list(model.transcribe(_np.zeros(16000, _np.float32), language="zh")[0])
except Exception as e:  # noqa
    print("GPU failed, using CPU:", e, file=sys.stderr)
    model = WhisperModel("large-v3", device="cpu", compute_type="int8")

prompt = (Path(ROOT / "script.md").read_text(encoding="utf-8"))[:600]
res = {}
import subprocess, numpy as np

def load(p):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(p), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768


for f in files:
    segs, info = model.transcribe(load(f), language="zh", word_timestamps=True, vad_filter=False,
                                  initial_prompt="以下是普通话的句子，包含Astra、Sol、Opus、Fable、Deepseek等选手名字。")
    out = []
    for s in segs:
        out.append({"start": s.start, "end": s.end, "text": s.text,
                    "words": [{"start": w.start, "end": w.end, "word": w.word} for w in s.words]})
        print(f.name, f"{s.start:.2f}-{s.end:.2f}", s.text, flush=True)
    res[f.name] = {"duration": info.duration, "segments": out}
(OUT / "transcripts.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
