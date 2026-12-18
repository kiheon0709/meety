"""목소리 엔진 첫 조각 시간 재기 (캐시 없이 어댑터를 바로). 4번 실시간 세션 11/10.

  python tts_first_chunk.py soniox            연결을 미리 열고 문장마다 스트림 (서버가 하는 대로)
  python tts_first_chunk.py soniox-cold       문장마다 연결을 새로 (미리 열기 효과 보기)
  python tts_first_chunk.py qwen3             맥 MLX 작업자 (MEETY_QWEN_PORT, 없으면 띄운다)
결과: 문장마다 첫 조각 ms, 끝 ms, 소리 길이 → 표준출력 JSON 한 줄씩, 마지막에 중앙값.
"""

import json
import statistics
import sys
import time

SENTENCES = [
    "네, 잠깐만요.",
    "기록 좀 볼게요.",
    "지난주 회의에서는 발표 입구를 웹 중심으로 두기로 했어요.",
    "리허설 담당은 아직 정해지지 않았어요.",
    "잠깐만요, 그건 10월 10일에 정한 것과 달라요.",
    "체크리스트는 화면에 띄워 둘게요.",
    "그럼 담당은 누가 맡을까요?",
    "기획 문서에는 대학생 팀프로젝트가 첫 대상으로 적혀 있어요.",
    "알겠어요, 이제 화면에 손만 들게요.",
    "좋아요, 그렇게 정리해 둘게요.",
]


def run(engine: str):
    from tts import _adapter

    cold = engine.endswith("-cold")
    name = engine.removesuffix("-cold")
    a = _adapter(name)
    if name == "qwen3":
        from tts import qwen3

        assert qwen3.ensure_worker(), qwen3.status
        a.stream("네.").__next__()  # 데우기
    elif name == "soniox" and not cold:
        t = time.monotonic()
        a.warm()
        print(json.dumps({"warm_ms": round((time.monotonic() - t) * 1000)}))
    firsts, rows = [], []
    for s in SENTENCES:
        if cold and name == "soniox":
            a._conn = a._Conn()  # 새 연결 (TLS, WebSocket 여는 시간 포함)
        t = time.monotonic()
        first, n = None, 0
        for b in a.stream(s):
            if first is None:
                first = time.monotonic() - t
            n += len(b)
        row = {"text": s[:16], "first_ms": round(first * 1000), "total_ms": round((time.monotonic() - t) * 1000), "audio_s": round(n / 2 / a.SR, 2)}
        rows.append(row)
        firsts.append(row["first_ms"])
        print(json.dumps(row, ensure_ascii=False))
    print(json.dumps({"engine": engine, "n": len(firsts), "first_p50": statistics.median(firsts), "first_max": max(firsts), "first_min": min(firsts),
                      "rtf_p50": statistics.median(r["total_ms"] / 1000 / max(r["audio_s"], 0.01) for r in rows)}))


if __name__ == "__main__":
    run(sys.argv[1])
