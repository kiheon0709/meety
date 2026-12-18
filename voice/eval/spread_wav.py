"""bench.ts용 녹음: 실제 목소리 부름 클립(tests/fixtures/real-wake)을 차례로 잇고 클립마다 뒤에 침묵을 넣는다.
대답이 줄을 서지 않게 (줄을 서면 C 기다림이 섞여 홉을 못 가른다). 11/13 지연 500ms 측정.

  python3 voice/eval/spread_wav.py --gap 9 --out <파일.wav> [--only k-hello,r2-avg]
"""

import argparse
import json
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / "tests" / "fixtures" / "real-wake"

ap = argparse.ArgumentParser()
ap.add_argument("--gap", type=float, default=9.0)
ap.add_argument("--out", required=True)
ap.add_argument("--only", default="")
a = ap.parse_args()
cases = json.loads((FIX / "cases.json").read_text())["cases"]
only = [x for x in a.only.split(",") if x]
out = wave.open(a.out, "wb")
out.setnchannels(1)
out.setsampwidth(2)
out.setframerate(16000)
t = 0.0
for c in cases:
    if only and c["id"] not in only:
        continue
    w = wave.open(str(FIX / f"{c['id']}.wav"))
    assert w.getframerate() == 16000 and w.getnchannels() == 1 and w.getsampwidth() == 2
    pcm = w.readframes(w.getnframes())
    out.writeframes(pcm)
    out.writeframes(b"\0\0" * int(16000 * a.gap))
    print(f"{t:7.2f}s {c['id']:14s} {c['expect']:6s} {c['said'][:30]}")
    t += len(pcm) / 32000 + a.gap
out.close()
print(f"합계 {t:.1f}초 → {a.out}")
