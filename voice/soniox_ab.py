"""Soniox 모델 전후 (4번 실시간 세션 11/10): 녹음 여러 개를 실제 속도로 SonioxStream에 흘리고 파일 끝마다 확정(final_text)까지 걸린 시간과 글.
  SONIOX_MODEL=stt-rt-v5 python soniox_ab.py a.wav b.wav …  (음성 서버 없이 받아쓰기 길만)"""

import asyncio
import json
import statistics
import sys
import time

import numpy as np
import soundfile as sf

import stt_soniox


async def main(files):
    s = stt_soniox.SonioxStream(["미티", "기헌"], clock=0.0)
    assert await s.start()
    t0 = time.monotonic()
    clock, rows = 0.0, []
    for f in files:
        a, sr = sf.read(f, dtype="int16")
        seg = np.concatenate([a, np.zeros(int(sr * 0.4), np.int16)])  # 말 끝 판단(약 0.3초)을 흉내 낸 틈 뒤 확정
        for k in range(0, len(seg), 1024):
            await asyncio.sleep(max(0, t0 + (clock + k / sr) - time.monotonic()))
            s.push(seg[k : k + 1024].tobytes())
        t1 = clock + len(a) / sr
        clock += len(seg) / sr
        t = time.monotonic()
        text = await s.final_text(t1 - len(a) / sr, t1)
        rows.append({"file": f.split("/")[-1], "fin_ms": round((time.monotonic() - t) * 1000), "text": (text or "")[:40]})
        gap = np.zeros(int(sr * 1.0), np.int16)
        for k in range(0, len(gap), 1024):
            await asyncio.sleep(max(0, t0 + (clock + k / sr) - time.monotonic()))
            s.push(gap[k : k + 1024].tobytes())
        clock += len(gap) / sr
    await s.close()
    ms = [r["fin_ms"] for r in rows]
    print(json.dumps({"model": stt_soniox.MODEL, "n": len(ms), "fin_p50": statistics.median(ms), "fin_mean": round(statistics.mean(ms)), "fin_max": max(ms), "empty": sum(not r["text"] for r in rows), "rows": rows}, ensure_ascii=False))


asyncio.run(main(sys.argv[1:]))
