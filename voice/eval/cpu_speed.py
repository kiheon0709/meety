"""말 끝 판단(Smart Turn)과 화자 구분(ECAPA), 소리 감지(Silero) 한 번 시간 — 맥과 리눅스 컨테이너를 같은 소리로 견준다 (11/13 지연 500ms).

  맥:        <voice venv python> voice/eval/cpu_speed.py
  컨테이너:  docker exec <음성 서버> python eval/cpu_speed.py
소리는 실제 부름 시험셋 클립 하나(tests/fixtures/real-wake/k-long.wav, 저장소에 있음). 없으면 무작위 잡음.
"""

import os
import statistics
import sys
import time
from pathlib import Path

import numpy as np

VOICE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(VOICE))
SR = 16000


def clip() -> np.ndarray:
    for p in (VOICE.parent / "tests" / "fixtures" / "real-wake" / "k-long.wav", Path("/tmp/k-long.wav")):
        if p.exists():
            import soundfile as sf

            a, sr = sf.read(str(p), dtype="float32")
            assert sr == SR
            return a
    return (np.random.default_rng(0).standard_normal(SR * 8) * 0.05).astype(np.float32)


def timed(fn, n: int) -> dict:
    fn()  # 첫 호출(불러오기)은 뺀다
    ms = []
    for _ in range(n):
        t = time.perf_counter()
        fn()
        ms.append((time.perf_counter() - t) * 1000)
    return {"p50": round(statistics.median(ms), 1), "max": round(max(ms), 1), "n": n}


def main():
    a = clip()
    out = {"where": os.uname().sysname + " " + os.uname().machine, "omp": os.environ.get("OMP_NUM_THREADS")}
    import smart_turn

    out["smart_turn_8s"] = timed(lambda: smart_turn.prob(a[-8 * SR :]), 30)
    import speakers

    out["speaker_model"] = speakers.MODEL
    for s in (1.5, 3.0):
        x = a[: int(s * SR)]
        out[f"speaker_{s}s"] = timed(lambda: speakers.embed(x), 20)
    import torch
    from silero_vad import load_silero_vad

    m = load_silero_vad()
    frames = [torch.from_numpy(a[i : i + 512]) for i in range(0, len(a) - 512, 512)]
    out["silero_frame"] = timed(lambda: [m(f, SR) for f in frames[:50]] and None, 10)
    out["silero_frame"] = {k: (round(v / 50, 2) if k != "n" else v) for k, v in out["silero_frame"].items()}
    print(out)


if __name__ == "__main__":
    main()
