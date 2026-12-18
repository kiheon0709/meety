"""서버용 목소리 후보: Soniox TTS (tts-rt-v2, 같은 SONIOX_API_KEY)를 미티가 실제로 하는 한국어 문장으로 잰다.

사용: VOICE_PYTHON voice/eval/tts_soniox.py [목소리…]   (안 주면 목록에서 몇 개)
  → voice/eval/results/tts_soniox.json (요약), voice/recordings/tts-soniox/*.wav (들어 볼 소리, 커밋 안 함)

잰 것
- 첫 조각: 글을 보낸 때 → 첫 소리 조각이 온 때 (웹소켓은 미리 열어 둔다. 이 맥에서 Soniox 서버까지 왕복 포함)
- 다 만듦: 마지막 조각까지, 소리 길이 대비 (실시간 배수)
- 조각으로 흘리기: 글을 어절 단위로 0.15초마다 보내고(두뇌 글이 흘러오는 것처럼) 첫 소리까지
- 발음: 만든 소리를 이 맥의 whisper로 다시 받아써서 글자 오류율 (낮을수록 또렷)
API: docs.soniox.com/api-reference/tts/websocket-api — config {model, language, voice, audio_format, sample_rate, stream_id} → {text, text_end} → {audio(base64), audio_end} … {terminated}
"""

import asyncio
import base64
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

import numpy as np
import soundfile as sf
import websockets

VOICE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(VOICE))
import stt_soniox  # noqa: E402

URL = "wss://tts-rt.soniox.com/tts-websocket"
MODEL = "tts-rt-v2"
SR = 24000
OUT = VOICE / "eval" / "results" / "tts_soniox.json"
WAVS = VOICE / "recordings" / "tts-soniox"
# 미티가 실제로 한 말 (11/10 측정 기록에서): 받침말, 짧은 대답, 숫자·영어·이름이 섞인 대답
SENTENCES = [
    "기록 좀 볼게요.",
    "네, 잠깐만요.",
    "알겠어요, 이제 화면에 손만 들게요.",
    "잠깐만요, 10월 10일 회의에서 입구는 웹 중심, 봇은 2단계로 정했어요.",
    "Grand View Research는 2025년 회의 AI 시장을 35억 달러로 봤어요.",
    "공유 버튼은 기록 상세 화면 하단에 두는 걸 제안해요.",
    "방금 정한 포스터 QR은 누가 맡을까요?",
    "제 두뇌는 Anthropic의 Claude 모델이에요.",
    "10월 인스타 전환율은 2.3%로, 9월 1.8%보다 올랐어요.",
    "기헌 님, 태은 님 말씀은 둘 다 일정이 2주라는 거죠?",
]


def norm(t: str) -> str:
    return re.sub(r"[^\w]", "", t).lower()


def lev(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        for j, cb in enumerate(b, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb))
        prev = cur
    return prev[-1]


def voices() -> list[dict]:
    req = urllib.request.Request("https://api.soniox.com/v1/tts-models", headers={"Authorization": f"Bearer {stt_soniox.api_key()}"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read())


async def synth(ws, voice: str, text: str, sid: str, chunked: bool) -> dict:
    await ws.send(json.dumps({"model": MODEL, "language": "ko", "voice": voice, "audio_format": "pcm_s16le", "sample_rate": SR, "stream_id": sid}))
    t0 = time.monotonic()
    if chunked:
        words = text.split(" ")

        async def feed():
            for i, w in enumerate(words):
                await ws.send(json.dumps({"text": w + (" " if i < len(words) - 1 else ""), "text_end": i == len(words) - 1, "stream_id": sid}))
                await asyncio.sleep(0.15)

        feeder = asyncio.create_task(feed())
    else:
        await ws.send(json.dumps({"text": text, "text_end": True, "stream_id": sid}))
        feeder = None
    first, pcm, err = None, [], None
    while True:
        d = json.loads(await asyncio.wait_for(ws.recv(), 30))
        if d.get("stream_id") not in (None, sid):
            continue
        if d.get("error_code"):
            err = f"{d.get('error_code')} {d.get('error_message', '')[:150]}"
            break
        if d.get("audio"):
            if first is None:
                first = time.monotonic() - t0
            pcm.append(base64.b64decode(d["audio"]))
        if d.get("terminated"):
            break
    if feeder:
        await feeder
    total = time.monotonic() - t0
    a = np.frombuffer(b"".join(pcm), np.int16)
    return {"first": first, "total": total, "audio_s": len(a) / SR, "pcm": a, "error": err}


async def run(vs: list[str]) -> dict:
    from segmenter import transcribe

    WAVS.mkdir(parents=True, exist_ok=True)
    hdr = {"Authorization": f"Bearer {stt_soniox.api_key()}"}
    rows = []
    async with websockets.connect(URL, additional_headers=hdr, max_size=None, open_timeout=10) as ws:
        n = 0
        for v in vs:
            for chunked in (False, True):
                for i, s in enumerate(SENTENCES):
                    n += 1
                    r = await synth(ws, v, s, f"s{n}", chunked)
                    if r["error"]:
                        print(f"  {v} {s[:10]}: {r['error']}", flush=True)
                        rows.append({"voice": v, "chunked": chunked, "i": i, "error": r["error"]})
                        continue
                    cer = None
                    if not chunked and len(r["pcm"]):
                        sf.write(str(WAVS / f"{v}-{i:02d}.wav"), r["pcm"], SR)
                        a16 = np.interp(np.arange(0, len(r["pcm"]), SR / 16000), np.arange(len(r["pcm"])), r["pcm"].astype(np.float32) / 32768).astype(np.float32)
                        back = transcribe(a16, None)
                        cer = lev(norm(back), norm(s)) / max(len(norm(s)), 1)
                    rows.append({"voice": v, "chunked": chunked, "i": i, "firstMs": round(r["first"] * 1000) if r["first"] else None, "totalMs": round(r["total"] * 1000),
                                 "audioS": round(r["audio_s"], 2), "cer": None if cer is None else round(cer, 3), **({"back": back} if cer is not None else {})})
                    print(f"  {v:10s} {'조각' if chunked else '통째'} 첫 {rows[-1]['firstMs']}ms 다 {rows[-1]['totalMs']}ms 소리 {r['audio_s']:.1f}s 오류율 {cer if cer is None else round(cer, 3)}  {s[:24]}", flush=True)
    out = {}
    for v in vs:
        for chunked in (False, True):
            rs = [x for x in rows if x["voice"] == v and x["chunked"] == chunked and not x.get("error")]
            if not rs:
                continue
            k = f"{v} {'조각' if chunked else '통째'}"
            out[k] = {"n": len(rs), "firstMs": round(float(np.median([x["firstMs"] for x in rs if x["firstMs"]]))), "firstP90": round(float(np.percentile([x["firstMs"] for x in rs if x["firstMs"]], 90))),
                      "rtf": round(float(np.median([x["totalMs"] / 1000 / max(x["audioS"], 0.1) for x in rs])), 2)}
            if not chunked:
                out[k]["cer"] = round(float(np.mean([x["cer"] for x in rs if x["cer"] is not None])), 3)
    return {"summary": out, "rows": rows}


def main():
    try:
        vl = voices()
    except Exception as e:  # 목록을 못 받아도 이름을 주면 잰다
        vl = {"error": str(e)}
    names = sys.argv[1:]
    if not names:
        flat = json.dumps(vl, ensure_ascii=False)
        cand = [n for n in ["Mina", "Grace", "Nina", "Claire", "Adrian", "Daniel"] if n in flat]
        names = cand[:3] or ["Mina", "Adrian"]
    t = time.monotonic()
    res = asyncio.run(run(names))
    res["voicesListed"] = vl
    res["ranAt"] = time.strftime("%Y-%m-%d %H:%M")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(res, ensure_ascii=False, indent=1) + "\n")
    for k, v in res["summary"].items():
        print(f"{k}: {v}")
    print(f"→ {OUT} ({(time.monotonic() - t) / 60:.1f}분), 들어 볼 소리 {WAVS}")


if __name__ == "__main__":
    main()
