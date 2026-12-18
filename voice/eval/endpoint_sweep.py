"""말 끝 판단 값 고르기 (실제 목소리): Smart Turn 문턱 × 최소 침묵, 그리고 "부름 + 물음이면 바로 끝" 규칙.

사용: VOICE_PYTHON voice/eval/endpoint_sweep.py [녹음 폴더]
  → voice/eval/results/endpoint_sweep.json, 표는 화면에 (docs/plan/measure-*.md에 옮김)

데이터
- 11/2 리허설 7개 + 10/31 기헌 녹음 3개 (실제 사람 목소리, 약 20분). 미티 목소리 구간(tts on/off)과 겹친 조각은 뺀다.
- 실제 부름 시험셋(tests/fixtures/real-wake/cases.json)의 부름 말 15개: 말 경계를 안다.
- 10/29 멘토링 앞 15분: 한 사람이 길게 설명하며 문장 중간에 자주 쉰다. 말 중간에 끊는 잘못을 보려고 넣는다 (조각 글은 커밋하지 않는 voice/recordings/에만).

방식 (smart_turn_eval.py와 같음)
- silero 말 끝 200ms로 조각을 자르고, 조각마다 Smart Turn 확률(조용해진 뒤 0.2초까지 소리)을 낸다.
- 설정 (θ, F): 확률 ≥ θ면 쉼 0.2초에 끝, 아니면 쉼이 F초가 되면 끝. 쉼이 F보다 짧으면(다시 말함) 안 끊는다.
- 부름 규칙: 그 마디의 지금까지 글이 미티로 시작하고(앞 6글자 안) 물음으로 끝나면 확률과 상관없이 쉼 0.2초에 끝.
  글은 조각마다 이 맥의 whisper로 받아쓴 것을 마디 안에서 이어 붙인다 (실제 서버는 Soniox 중간 글을 쓴다).

정답
- 녹음: 조각 글의 끝 꼴. 이음 꼴("~고/~는데/~서…")에서 끊으면 "말 중간에 끊음". 끝맺음·물음 꼴이고 실제로 0.6초 넘게 쉬었으면 "말 끝".
  말 끝 판단 지연 = 그 "말 끝" 조각에서 조용해진 뒤 끝낼 때까지 (0.2초 또는 F초).
- 부름 말: 부름 말 안에서 끊으면 "부름 중간에 끊음" (예: "미티야," 뒤 쉼). 부름 말 끝에서 끝낼 때까지가 지연.
"""

import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf

VOICE = Path(__file__).resolve().parent.parent
ROOT = VOICE.parent
sys.path.insert(0, str(VOICE))
sys.path.insert(0, str(VOICE / "eval"))
import smart_turn  # noqa: E402
from pauses import end_class  # noqa: E402
from segmenter import FRAME, SR, Segmenter, transcribe  # noqa: E402

SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "competition-demo-strategy-835b09" / "voice" / "recordings"
FILES = ["20261102-120540", "20261102-121126", "20261102-121614", "20261102-122045", "20261102-122955", "20261102-123413", "20261102-124130",
         "20261031-160049", "20261031-161450", "20261031-173425"]
MENTORING = ["mentoring-15m"]  # 10/29 멘토링 앞 15분 — 받아쓴 글은 저장소에 남기지 않는다
OUT = VOICE / "eval" / "results" / "endpoint_sweep.json"
DETAIL = VOICE / "recordings" / "endpoint_sweep.detail.json"
THETAS = [0.8, 0.6, 0.5]
FLOORS = [0.5, 0.35, 0.25]
HINT = "회의 참석자는 기헌, 태은, 준영, 지호, 그리고 AI 팀원 미티."
CALL = re.compile(r"^.{0,6}(미티|미띠|밋티)")
QUESTION = re.compile(r"(\?|까|니|냐|죠|래|나요|가요|어때|해줘|해 줘|줘|봐)$")


def is_question(text: str) -> bool:
    t = re.sub(r"[^\w\s?]", "", text).strip()
    return bool(t) and bool(QUESTION.search(t))


def chunks(audio: np.ndarray) -> tuple[list[dict], list[float]]:
    seg, out, infer = Segmenter(200), [], []
    for k in range(0, len(audio) - FRAME, FRAME):
        for ev in seg.feed(audio[k : k + FRAME]):
            if ev[0] == "end":
                q = seg.quiet_from
                t = time.monotonic()
                p = smart_turn.prob(audio[: int((q + 0.2) * SR)])
                infer.append((time.monotonic() - t) * 1000)
                out.append({"t0": ev[1], "t1": ev[2], "q": q, "p": round(p, 3), "audio": ev[3]})
    for a, b in zip(out, out[1:]):
        a["pause"] = b["t0"] - a["q"]
    if out:
        out[-1]["pause"] = 99.0
    return out, infer


def tts_spans(src: str, dur: float) -> list[tuple[float, float]]:
    start = os.path.getmtime(SRC / f"{src}.wav") - dur
    out, on = [], None
    for line in open(SRC / f"{src}.jsonl"):
        e = json.loads(line)
        if e.get("type") == "tts":
            if e["on"] and on is None:
                on = e["wall"]
            elif not e["on"] and on is not None:
                out.append((on - start - 1.0, e["wall"] - start + 1.0))
                on = None
    return out


def decide(cs: list[dict], theta: float, floor: float, rule: bool) -> list[tuple[int, float, str]]:
    """끊은 조각 (번호, 조용해진 뒤 끝낸 때, 이유). 마디 글은 끊을 때까지 이어 붙인다."""
    out, text = [], ""
    for i, c in enumerate(cs):
        text = (text + " " + c.get("text", "")).strip()
        if c["pause"] < 0.2:  # silero 200ms 전에 다시 말함 — 실제로는 조각이 아님
            continue
        if theta is not None and c["p"] >= theta:
            out.append((i, 0.2, "turn"))
        elif rule and CALL.search(text) and is_question(text):
            out.append((i, 0.2, "rule"))
        elif c["pause"] >= floor:
            out.append((i, floor, "floor"))
        else:
            continue
        text = ""
    return out


def configs():
    yield "지금 (θ0.8, 500ms)", 0.8, 0.5, False
    for th in THETAS:
        for fl in FLOORS:
            if (th, fl) != (0.8, 0.5):
                yield f"θ{th}, {int(fl * 1000)}ms", th, fl, False
    for th, fl in [(0.8, 0.5), (0.8, 0.35), (0.6, 0.5)]:
        yield f"θ{th}, {int(fl * 1000)}ms + 부름 물음 규칙", th, fl, True


def load(files: list[str], cases: list[dict], infer_all: list[float]) -> tuple[dict, float]:
    per_file, total_min = {}, 0.0
    for f in files:
        a = sf.read(str(SRC / f"{f}.wav"), dtype="float32")[0]
        total_min += len(a) / SR / 60
        a = np.concatenate([a, np.zeros(2 * SR, np.float32)])
        cs, infer = chunks(a)
        infer_all += infer
        spans = tts_spans(f, (len(a) - 2 * SR) / SR) if (SRC / f"{f}.jsonl").exists() else []
        for c in cs:
            c["meety"] = any(s0 < c["t1"] and c["t0"] < s1 for s0, s1 in spans)
            c["text"] = "" if c["meety"] else transcribe(c["audio"], HINT)
            c["end"] = end_class(c["text"])
        # 부름 말 (시험셋): wav 시각으로
        calls = []
        for k in cases:
            if k["src"] == f"{f}.wav" and k["expect"] != "none":
                t = k["turns"][-1]
                calls.append({"id": k["id"], "t0": k["clip"][0] + t["t0"], "t1": k["clip"][0] + t["t1"]})
        per_file[f] = {"chunks": cs, "calls": calls}
        print(f"{f}: 조각 {len(cs)}개 (미티 소리 {sum(c['meety'] for c in cs)}), 부름 {len(calls)}", flush=True)
    return per_file, total_min


def sweep(per_file: dict, total_min: float) -> list[dict]:
    rows = []
    for name, th, fl, rule in configs():
        ends_lat, mids, cuts, call_lat, call_split, rule_hits = [], 0, 0, [], 0, 0
        mid_total = 0
        for d in per_file.values():
            cs = d["chunks"]
            cut = {i: (w, why) for i, w, why in decide(cs, th, fl, rule)}
            for i, c in enumerate(cs):
                if c["meety"]:
                    continue
                is_mid = c["end"] == "이음" and c["pause"] < 1.0
                mid_total += is_mid
                if i in cut:
                    cuts += 1
                    mids += is_mid
                    rule_hits += cut[i][1] == "rule"
                if c["end"] in ("끝맺음", "물음") and c["pause"] >= 0.6:
                    ends_lat.append(cut.get(i, (min(c["pause"], fl), ""))[0])
            for k in d["calls"]:
                inside = [i for i, c in enumerate(cs) if k["t0"] - 0.1 <= c["q"] <= k["t1"] - 0.25]
                at_end = [i for i, c in enumerate(cs) if abs(c["q"] - k["t1"]) <= 0.3]
                call_split += any(i in cut for i in inside)
                if at_end:
                    call_lat.append(cut.get(at_end[0], (fl, ""))[0])
        n_calls = sum(len(d["calls"]) for d in per_file.values())
        rows.append({
            "name": name, "theta": th, "floor": fl, "rule": rule, "cuts": cuts, "perMin": round(cuts / total_min, 1),
            "mid": mids, "midRate": round(mids / max(cuts, 1), 3), "midOfAll": f"{mids}/{mid_total}",
            # 조용해진 뒤 끝낼 때까지 평균 (중앙값은 0.2초에 끝낸 게 반을 넘으면 늘 200이라 차이를 못 본다)
            "endLatMean": round(float(np.mean(ends_lat)) * 1000) if ends_lat else None, "ends": len(ends_lat),
            "endFast": round(float(np.mean([w == 0.2 for w in ends_lat])), 2) if ends_lat else None,
            "callLatMean": round(float(np.mean(call_lat)) * 1000) if call_lat else None,
            "callFast": f"{sum(w == 0.2 for w in call_lat)}/{len(call_lat)}", "callSplit": f"{call_split}/{n_calls}",
            "ruleHits": rule_hits,
        })
    return rows


def show(title: str, per_file: dict, total_min: float, rows: list[dict]):
    print(f"\n### {title} ({total_min:.1f}분)")
    print("\n| 설정 | 끊음 (분당) | 말 중간에 끊음 (이음 꼴) | 말 끝 판단 평균 | 말 끝을 0.2초에 | 부름 판단 평균 | 부름 0.2초 | 부름 중간에 끊음 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for r in rows:
        print(f"| {r['name']} | {r['cuts']} ({r['perMin']}) | {r['midOfAll']} ({r['midRate']:.1%} of 끊음) | {r['endLatMean']}ms ({r['ends']}) | {r['endFast']:.0%} | {r['callLatMean'] if r['callLatMean'] is not None else '–'}ms | {r['callFast']} | {r['callSplit']} |")
    mid_p = [c["p"] for d in per_file.values() for c in d["chunks"] if not c["meety"] and c["end"] == "이음" and c["pause"] < 1.0]
    end_p = [c["p"] for d in per_file.values() for c in d["chunks"] if not c["meety"] and c["end"] in ("끝맺음", "물음") and c["pause"] >= 0.6]
    print(f"\nSmart Turn 확률 중앙: 말 끝 조각 {np.median(end_p) if end_p else float('nan'):.2f} ({len(end_p)}개), 이음 꼴 조각 {np.median(mid_p) if mid_p else float('nan'):.2f} ({len(mid_p)}개)")


def main():
    smart_turn.prob(np.zeros(SR, np.float32))
    transcribe(np.zeros(SR, np.float32))
    cases = json.loads((ROOT / "tests" / "fixtures" / "real-wake" / "cases.json").read_text())["cases"]
    infer: list[float] = []
    out, detail = {}, {}
    for key, title, files in [("rehearsal", "11/2 리허설 + 10/31 기헌 (짧게 주고받는 회의)", FILES), ("mentoring", "10/29 멘토링 앞 15분 (길게 설명하는 회의)", MENTORING)]:
        if not all((SRC / f"{f}.wav").exists() for f in files):
            print(f"{title}: 녹음이 없어 건너뜀")
            continue
        per_file, total_min = load(files, cases, infer)
        rows = sweep(per_file, total_min)
        show(title, per_file, total_min, rows)
        out[key] = {"title": title, "minutes": round(total_min, 1), "rows": rows}
        detail[key] = {f: {"calls": d["calls"], "chunks": [{k: (round(v, 3) if isinstance(v, float) else v) for k, v in c.items() if k != "audio"} for c in d["chunks"]]} for f, d in per_file.items()}
    print(f"\nSmart Turn 한 번 {np.median(infer):.0f}ms (p90 {np.percentile(infer, 90):.0f}, CPU)")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"inferMs": round(float(np.median(infer))), **out}, ensure_ascii=False, indent=1) + "\n")
    # 조각별 글(멘토링 받아쓰기 포함)은 저장소 밖 voice/recordings/에만
    DETAIL.write_text(json.dumps(detail, ensure_ascii=False, indent=1))
    print(f"→ {OUT} (요약), {DETAIL} (조각별, 커밋 안 함)")


if __name__ == "__main__":
    main()
