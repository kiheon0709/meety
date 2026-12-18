"""말 끝 판단 값 전후 (4번 실시간 세션 11/10). 음성 서버에 녹음 여러 개를 실제 속도로 흘리고(사이 3초 침묵),
말마다 '말 끝(t1) 소리를 보낸 때 → final 받은 때'와 final 수를 잰다. 모델은 안 부른다 (Soniox 받아쓰기만).

  VOICE_SMART_TURN=0.8 로 띄운 서버에 한 번, 0.6으로 띄운 서버에 한 번:
  python endpoint_ab.py ws://127.0.0.1:8804/ws?token=… a.wav b.wav …  > 결과.json
"""

import asyncio
import json
import statistics
import sys
import time

import numpy as np
import soundfile as sf
import websockets


async def main(url: str, files: list[str]):
    parts = []
    for f in files:
        a, sr = sf.read(f, dtype="int16")
        assert sr == 16000, f
        if a.ndim > 1:
            a = a[:, 0]
        parts += [a, np.zeros(sr * 3, np.int16)]
    pcm = np.concatenate([np.zeros(16000, np.int16)] + parts)
    finals, ends, starts = [], {}, {}
    async with websockets.connect(url) as ws:
        await ws.send(json.dumps({"type": "start", "prompt": "기헌, 재훈, 태은", "save": False, "meeting": "endpoint-ab"}))
        t0 = None

        async def rx():
            async for m in ws:
                e = json.loads(m)
                if e["type"] == "speech_end":
                    ends[e["id"]] = time.monotonic()
                    starts[e["id"]] = e.get("t0")  # 말 길이 (11/13: 화자 지문 시간이 긴 말에서 final을 미는지)
                if e["type"] == "final" and e.get("text"):
                    finals.append({"id": e["id"], "t1": e["t1"], "turn": e.get("turn"), "text": e["text"][:30], "speaker": e.get("speaker"), "score": e.get("score"), "at": time.monotonic()})

        task = asyncio.create_task(rx())
        t0 = time.monotonic()
        for k, o in enumerate(range(0, len(pcm), 1024)):
            await asyncio.sleep(max(0, t0 + k * 1024 / 16000 - time.monotonic()))
            await ws.send(pcm[o : o + 1024].tobytes())
        await asyncio.sleep(3)
        task.cancel()
    rows = []
    for f in finals:
        sent = t0 + f["t1"]  # 실제 속도로 흘렸으니 t1 소리를 보낸 때
        rows.append({**f, "dur_s": round(f["t1"] - starts[f["id"]], 2) if starts.get(f["id"]) is not None else None, "end_to_final_ms": round((f["at"] - sent) * 1000), "end_to_speech_end_ms": round((ends[f["id"]] - sent) * 1000) if f["id"] in ends else None, "at": None})
    xs = [r["end_to_final_ms"] for r in rows]
    se = [r["end_to_speech_end_ms"] for r in rows if r["end_to_speech_end_ms"] is not None]
    print(json.dumps({"finals": len(rows), "end_to_final_p50": statistics.median(xs), "end_to_final_mean": round(statistics.mean(xs)), "end_to_speech_end_p50": statistics.median(se), "end_to_speech_end_mean": round(statistics.mean(se)), "rows": rows}, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2:]))
