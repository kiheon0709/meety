"""Soniox 목소리 첫 조각: 한국어 화자 Jiwoo, Hyunwoo (11/14 기헌 결정). 연결 직후 첫 요청이 느린지, 짧은 데움 요청이 그걸 없애는지도 본다.

  docker run --rm --entrypoint python -v $PWD/voice:/app/voice --env-file .env.rehearsal meety-voice:<판> eval/tts_voice_first.py [회수]
결과: 한 줄에 하나 JSON, 마지막에 목소리별 요약.
판마다 (목소리를 번갈아): 새 연결 → [데움 없이] 첫 문장, 이어서 문장 5개 / 새 연결 → 데움("네.") 뒤 문장 6개.
"""

import json
import random
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from tts import soniox  # noqa: E402

BASE = [
    "지난주 회의에서 발표 입구를 웹으로 정했어요.",
    "리허설 담당은 아직 안 정해졌어요.",
    "그건 기록에 없어서 확인이 필요해요.",
    "네, 그 숫자는 빼기로 했어요.",
    "공유 버튼은 결정 카드 옆이 좋겠어요.",
    "지금은 회의 기록을 읽고 대답할 수 있어요.",
]


def first_ms(conn, text: str, voice: str) -> int:
    t0 = time.perf_counter()
    it = conn.stream(text, voice)
    next(it)
    ms = round((time.perf_counter() - t0) * 1000)
    for _ in it:
        pass
    return ms


def main(rounds: int):
    rows = []
    for r in range(rounds):
        for voice in (["Jiwoo", "Hyunwoo"] if r % 2 == 0 else ["Hyunwoo", "Jiwoo"]):
            for warm in (False, True):
                conn = soniox._Conn()
                t0 = time.perf_counter()
                conn.ensure()
                open_ms = round((time.perf_counter() - t0) * 1000)
                if warm:
                    first_ms(conn, "네.", voice)
                tag = random.randint(100, 999)  # 같은 글을 다시 보내지 않게
                for i, s in enumerate(BASE):
                    ms = first_ms(conn, f"{s[:-1]} {tag}{s[-1]}", voice)
                    row = {"round": r, "voice": voice, "warm": warm, "i": i, "first_ms": ms, "open_ms": open_ms}
                    rows.append(row)
                    print(json.dumps(row), flush=True)
                try:
                    conn.ws.close()
                except Exception:
                    pass
    for voice in ("Jiwoo", "Hyunwoo"):
        for warm in (False, True):
            first = [x["first_ms"] for x in rows if x["voice"] == voice and x["warm"] == warm and x["i"] == 0]
            rest = [x["first_ms"] for x in rows if x["voice"] == voice and x["warm"] == warm and x["i"] > 0]
            print(json.dumps({"voice": voice, "warm": warm, "first_req_p50": statistics.median(first), "first_req": first, "rest_p50": statistics.median(rest), "rest_min": min(rest), "rest_max": max(rest), "n_rest": len(rest)}))


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 3)
