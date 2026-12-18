"""Soniox stt-rt-v6와 v5 비교 (v5는 2026-12-15에 없어진다) + v6 미티 목소리 거르기(agent_text).

사용: VOICE_PYTHON voice/eval/soniox_v6.py [cer|wake|echo|echo2|all]   (echo2는 tts_soniox.py를 먼저 돌려 미티 목소리 wav가 있어야 한다)   (키: .env.local SONIOX_API_KEY)
  → voice/eval/results/soniox_v6.json (요약), voice/recordings/soniox_v6.detail.json (받아쓴 글, 커밋 안 함)

모두 실제 속도로 흘린다 (지연을 재려고). 연결은 한 번에 4개까지.
- cer  : 받아쓰기 글자 오류율
  - 대본 녹음(맥 목소리): stable/A-meeting, wake, B-presentation. 정답 = turns.json 글. 말마다 끝 0.2초 뒤 finalize (음성 서버와 같게)
  - 멘토링 앞 15분(실제 목소리): 정답 = docs/mentoring 보정 전사 (앞부분 맞춤, e2e-live와 같은 셈)
- wake : 실제 목소리 부름 시험셋 17개. 사람 말 끝 0.2초 뒤 finalize → <fin>까지 걸린 시간, 이름(미티)을 받아썼나, 대본이 있으면 오류율
- echo : 11/2 리허설 7개. 녹음에 그때 미티 목소리(노트북 스피커)가 들어 있다.
  - v5, v6, v6 + agent_text 셋을 같은 소리로 돌린다.
  - agent_text: 미티 구간마다 그 구간을 whisper로 받아쓴 글을 구간 시작 0.7초 전에 보내고, 끝에 end_of_segment. 실제 서버에선 미티가 말할 글을 그대로 보낸다.
  - 잰 것: 미티 구간 안에서 받아쓴 글자(새어 들어온 것, 0이 좋음), 미티 구간 밖 사람 말 글자 수와 "미티" 이름 수(줄면 사람 말까지 지운 것)
지연
- fin: finalize를 보낸 때 → <fin>이 온 때 (음성 서버 "speech_end → final" 구간의 대부분)
- 확정 늦음: 확정 글자가 온 때 - 그 글자 소리 끝을 보낸 때 (finalize 없이 저절로 확정될 때)
"""

import asyncio
import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import websockets

VOICE = Path(__file__).resolve().parent.parent
ROOT = VOICE.parent
sys.path.insert(0, str(VOICE))
import stt_soniox  # noqa: E402

WT = ROOT.parent
STABLE = WT / "s2-voice-d3869e" / "voice" / "recordings" / "stable"
DEMO = WT / "competition-demo-strategy-835b09" / "voice" / "recordings"
OUT = VOICE / "eval" / "results" / "soniox_v6.json"
DETAIL = VOICE / "recordings" / "soniox_v6.detail.json"
URL = "wss://stt-rt.soniox.com/transcribe-websocket"
SR = 16000
CH = 1024
SEM = asyncio.Semaphore(4)
TERMS = ["미티", "기헌", "태은", "준영", "지호"]


def norm(t: str) -> str:
    return re.sub(r"[^\w]", "", re.sub(r"\[\?\]", "", t))


def lev(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        for j, cb in enumerate(b, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb))
        prev = cur
    return prev[-1]


def prefix_align(h: str, r: str) -> tuple[int, int]:
    """받아쓴 것 전체(h)를 정답 앞부분 r[:j]와 맞춰 오류율이 가장 낮은 j (e2e-live.ts prefixAlign과 같음)."""
    prev = list(range(len(r) + 1))
    for i, ch in enumerate(h, 1):
        cur = [i] + [0] * len(r)
        for j, cr in enumerate(r, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ch != cr))
        prev = cur
    best_d, best_j = None, 0
    for j in range(len(h) // 2, len(r) + 1):
        if best_d is None or prev[j] / j < best_d / max(best_j, 1):
            best_d, best_j = prev[j], j
    return best_d or 0, best_j


async def stream(model: str, audio: np.ndarray, finalize_at: list[float] = (), agent: list[tuple[float, str, bool]] = ()) -> dict:
    """audio(int16)를 실제 속도로 흘린다. finalize_at: 그 오디오 시각에 finalize. agent: (오디오 시각, 글, 끝) agent_text."""
    async with SEM:
        hdr = {"Authorization": f"Bearer {stt_soniox.api_key()}"}
        ws = await websockets.connect(URL, additional_headers=hdr, max_size=None, open_timeout=10)
        start = {"model": model, "audio_format": "pcm_s16le", "sample_rate": SR, "num_channels": 1, "language_hints": ["ko"],
                 "enable_endpoint_detection": False, "context": {"terms": TERMS}}
        if agent:
            start["enable_agent_text_input"] = True
        await ws.send(json.dumps(start))
        rec = {"model": model, "final": [], "fin_sent": [], "fin_got": [], "nonfinal_lag": [], "final_lag": [], "error": None}
        t0 = time.monotonic()

        async def rx():
            try:
                async for m in ws:
                    now = time.monotonic() - t0
                    d = json.loads(m)
                    if d.get("error_code"):
                        rec["error"] = f"{d.get('error_code')} {d.get('error_message', '')[:200]}"
                        return
                    for t in d.get("tokens", []):
                        if t["text"] == "<fin>":
                            rec["fin_got"].append(now)
                            continue
                        if t["text"] in ("<end>",):
                            continue
                        lag = now - t["end_ms"] / 1000
                        if t.get("is_final"):
                            rec["final"].append({"text": t["text"], "s": t["start_ms"] / 1000, "e": t["end_ms"] / 1000})
                            rec["final_lag"].append(lag)
                        else:
                            rec["nonfinal_lag"].append(lag)
                    if d.get("finished"):
                        return
            except websockets.ConnectionClosed:
                pass

        task = asyncio.create_task(rx())
        fz = sorted(finalize_at)
        ag = sorted(agent)
        sent = 0
        for k in range(0, len(audio), CH):
            pos = k / SR
            while fz and fz[0] <= pos:
                fz.pop(0)
                await ws.send(json.dumps({"type": "finalize"}))
                rec["fin_sent"].append(time.monotonic() - t0)
            while ag and ag[0][0] <= pos:
                _, text, end = ag.pop(0)
                await ws.send(json.dumps({"type": "agent_text", "text": text, **({"end_of_segment": True} if end else {})}))
            await ws.send(audio[k : k + CH].tobytes())
            sent += CH
            wait = t0 + sent / SR - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        for _ in fz:
            await ws.send(json.dumps({"type": "finalize"}))
            rec["fin_sent"].append(time.monotonic() - t0)
        await asyncio.sleep(1.5)
        await ws.send("")
        try:
            await asyncio.wait_for(task, 15)
        except asyncio.TimeoutError:
            rec["error"] = rec["error"] or "finished가 안 옴"
        await ws.close()
        rec["text"] = "".join(t["text"] for t in rec["final"])
        # finalize 하나 → 그 뒤 처음 온 <fin>
        rec["fin_ms"] = []
        got = list(rec["fin_got"])
        for s in rec["fin_sent"]:
            nxt = next((g for g in got if g >= s), None)
            if nxt is not None:
                got.remove(nxt)
                rec["fin_ms"].append(round((nxt - s) * 1000))
        return rec


def load16(path: Path) -> np.ndarray:
    a, sr = sf.read(str(path), dtype="int16")
    if a.ndim > 1:
        a = a.mean(axis=1).astype(np.int16)
    assert sr == SR, (path, sr)
    return a


def med(xs):
    return round(float(np.median(xs))) if len(xs) else None


def p90(xs):
    return round(float(np.percentile(xs, 90))) if len(xs) else None


# ── cer ─────────────────────────────────────────────
async def run_cer(models):
    jobs = []
    for name in ["A-meeting", "wake", "B-presentation"]:
        turns = json.loads((STABLE / f"{name}.turns.json").read_text())
        a = np.concatenate([load16(STABLE / f"{name}.wav"), np.zeros(SR, np.int16)])
        ref = norm("".join(t["text"] for t in turns))
        for m in models:
            jobs.append((name, m, ref, stream(m, a, [t["t1"] + 0.2 for t in turns])))
    ment = DEMO / "mentoring-15m.wav"
    md = ROOT / "docs" / "mentoring" / "2026-10-29-멘토링-전사.md"
    mref = None
    if ment.exists() and md.exists():
        # **[mm:ss] 이름:** 말 꼴 (e2e-live readRef와 같음), 흘린 길이 + 10분 안 문단까지 후보
        out, t = [], 0
        for line in md.read_text().splitlines():
            mm = re.match(r"^\*\*(?:\[(\d+):(\d+)(?::(\d+))?\]\s*)?[^*]*:\*\*\s*(.*)$", line)
            if mm:
                if mm.group(1):
                    t = int(mm.group(1)) * 3600 + int(mm.group(2)) * 60 + int(mm.group(3)) if mm.group(3) else int(mm.group(1)) * 60 + int(mm.group(2))
                out.append([t, mm.group(4)])
            elif out and line.strip() and not line.startswith("#") and not line.startswith("- "):
                out[-1][1] += " " + line.strip()
        a = load16(ment)
        mref = norm("".join(x for tt, x in out if tt < len(a) / SR + 600))
        for m in models:
            jobs.append(("mentoring-15m", m, None, stream(m, a)))
    recs = await asyncio.gather(*(j[3] for j in jobs))
    rows = []
    for (name, m, ref, _), r in zip(jobs, recs):
        h = norm(r["text"])
        if ref is not None:
            cer = lev(h, ref) / max(len(ref), 1)
        else:
            dd, j = prefix_align(h, mref)
            cer = dd / max(j, 1)
        rows.append({"set": name, "model": m, "cer": round(cer, 4), "chars": len(h), "finMs": med(r["fin_ms"]), "finP90": p90(r["fin_ms"]), "fins": len(r["fin_ms"]),
                     "finalLagMs": med([x * 1000 for x in r["final_lag"]]), "partialLagMs": med([x * 1000 for x in r["nonfinal_lag"]]), "error": r["error"]})
        print(f"  {name:16s} {m}: 오류율 {cer:.1%}  fin {rows[-1]['finMs']}ms  확정 늦음 {rows[-1]['finalLagMs']}ms  {r['error'] or ''}", flush=True)
    return rows, {f"{n}:{m}": r["text"] for (n, m, _, _), r in zip(jobs, recs)}


# ── wake ────────────────────────────────────────────
async def run_wake(models):
    d = ROOT / "tests" / "fixtures" / "real-wake"
    cases = json.loads((d / "cases.json").read_text())["cases"]
    jobs = []
    for c in cases:
        a = np.concatenate([load16(d / f"{c['id']}.wav"), np.zeros(int(1.5 * SR), np.int16)])
        for m in models:
            jobs.append((c, m, stream(m, a, [c["humanEnd"] + 0.2])))
    recs = await asyncio.gather(*(j[2] for j in jobs))
    rows = []
    for (c, m, _), r in zip(jobs, recs):
        # 부름 말 = 마지막 사람 말: 그 시작 뒤 확정 글자. 이름이 바로 앞 마디(같은 사람이 이어 말함)에 있으면 거기부터 (r2-rate)
        call_turn, prev = c["turns"][-1], (c["turns"][-2] if len(c["turns"]) > 1 else None)
        t0 = (prev["t0"] if prev and prev["speaker"] == "?" and "미티" in prev["text"] and call_turn["t0"] - prev["t1"] < 1 else call_turn["t0"]) - 0.3
        call = "".join(t["text"] for t in r["final"] if t["s"] >= t0)
        ref = norm(c["script"]) if c.get("script") else None
        rows.append({"id": c["id"], "model": m, "expect": c["expect"], "name": bool(re.search(r"미티", call)), "text": call.strip(),
                     "cer": round(lev(norm(call), ref) / len(ref), 4) if ref else None, "finMs": r["fin_ms"][0] if r["fin_ms"] else None, "error": r["error"]})
    out = {}
    for m in models:
        rs = [x for x in rows if x["model"] == m]
        calls = [x for x in rs if x["expect"] != "none"]
        cers = [x["cer"] for x in rs if x["cer"] is not None]
        fins = [x["finMs"] for x in rs if x["finMs"] is not None]
        out[m] = {"nameHit": f"{sum(x['name'] for x in calls)}/{len(calls)}", "scriptCer": round(float(np.mean(cers)), 4) if cers else None, "scriptN": len(cers),
                  "finMs": med(fins), "finP90": p90(fins), "errors": [x["error"] for x in rs if x["error"]]}
        print(f"  부름 {m}: 이름 {out[m]['nameHit']}, 대본 오류율 {out[m]['scriptCer']}, fin {out[m]['finMs']}ms (p90 {out[m]['finP90']})", flush=True)
    return out, rows


# ── echo ────────────────────────────────────────────
REHEARSALS = ["20261102-120540", "20261102-121126", "20261102-121614", "20261102-122045", "20261102-122955", "20261102-123413", "20261102-124130"]


def tts_spans(src: str, dur: float) -> list[tuple[float, float]]:
    start = os.path.getmtime(DEMO / f"{src}.wav") - dur
    out, on = [], None
    for line in open(DEMO / f"{src}.jsonl"):
        e = json.loads(line)
        if e.get("type") == "tts":
            if e["on"] and on is None:
                on = e["wall"]
            elif not e["on"] and on is not None:
                out.append((on - start, e["wall"] - start))
                on = None
    return out


async def run_echo():
    from segmenter import transcribe

    jobs, meta = [], []
    for f in REHEARSALS:
        a = load16(DEMO / f"{f}.wav")
        spans = tts_spans(f, len(a) / SR)
        # 미티가 한 말 글: 그 구간을 whisper로 (실제 서버는 할 말 글을 그대로 안다)
        texts = [transcribe(a[int(max(0, s0) * SR) : int(s1 * SR)].astype(np.float32) / 32768, "AI 팀원 미티가 하는 말.") for s0, s1 in spans]
        agent = []
        for (s0, s1), tx in zip(spans, texts):
            if tx.strip():
                agent.append((max(0.0, s0 - 0.7), tx, False))
                agent.append((s1 + 0.1, "", True))
        meta.append((f, spans, texts))
        a2 = np.concatenate([a, np.zeros(SR, np.int16)])
        jobs.append((f, "v5", stream("stt-rt-v5", a2)))
        jobs.append((f, "v6", stream("stt-rt-v6", a2)))
        jobs.append((f, "v6+agent", stream("stt-rt-v6", a2, agent=agent)))
    recs = await asyncio.gather(*(j[2] for j in jobs))
    agg = {k: {"leak": 0, "human": 0, "names": 0, "errors": []} for k in ["v5", "v6", "v6+agent"]}
    detail = []
    for (f, k, _), r in zip(jobs, recs):
        spans = next(s for ff, s, _ in meta if ff == f)
        # 시각 변환이 ±1초쯤 틀릴 수 있어: 새어 듦은 구간을 0.5초씩 좁혀서, 사람 말은 1초씩 넓혀 뺀 밖에서 센다
        inner = [(s0 + 0.5, s1 - 0.5) for s0, s1 in spans]
        outer = [(s0 - 1.0, s1 + 1.0) for s0, s1 in spans]
        leak = "".join(t["text"] for t in r["final"] if any(a <= t["s"] <= b for a, b in inner))
        human = "".join(t["text"] for t in r["final"] if not any(a <= t["s"] <= b for a, b in outer))
        agg[k]["leak"] += len(norm(leak))
        agg[k]["human"] += len(norm(human))
        agg[k]["names"] += len(re.findall("미티", human))
        if r["error"]:
            agg[k]["errors"].append(f"{f}: {r['error']}")
        detail.append({"file": f, "config": k, "leak": leak, "human": human})
    for k, v in agg.items():
        print(f"  에코 {k}: 미티 구간 새어 듦 {v['leak']}자, 사람 말 {v['human']}자, 이름 {v['names']}번 {v['errors'] or ''}", flush=True)
    return agg, {"agentText": [{"file": f, "spans": [[round(a, 1), round(b, 1)] for a, b in s], "texts": t} for f, s, t in meta], "streams": detail}


# ── echo2: 센 에코를 일부러 섞는다 ─────────────────────────
# 리허설 녹음은 브라우저 에코 제거가 켜져 있어 미티 목소리가 거의 안 남았다(새어 든 글자 5~9자). 그래서 agent_text 효과를 못 봤다.
# 여기서는 사람 부름 클립(기헌, 실제 목소리) 뒤에 미티 목소리(Soniox TTS로 만든 문장, 글을 앎)를 0.35배 + 방 울림으로 섞는다.
# 짝수 번째는 미티 말 뒤 조용함, 홀수 번째는 미티가 말하는 1초째에 다른 사람 말(다음 클립)이 겹친다(끼어들기).
def bigrams(t: str) -> list[str]:
    t = norm(t)
    return [t[i : i + 2] for i in range(len(t) - 1)]


def recall(ref: str, hyp: str) -> float:
    from collections import Counter

    r, h = Counter(bigrams(ref)), Counter(bigrams(hyp))
    return sum(min(c, h[k]) for k, c in r.items()) / max(sum(r.values()), 1)


async def run_echo2():
    sys.path.insert(0, str(VOICE / "eval"))
    import room_mix
    from tts_soniox import SENTENCES

    d = ROOT / "tests" / "fixtures" / "real-wake"
    cases = [c for c in json.loads((d / "cases.json").read_text())["cases"] if c["id"].startswith("k-") and c["expect"] == "answer"]
    tts_dir = VOICE / "recordings" / "tts-soniox"
    jobs, meta = [], []
    for i, s in enumerate(SENTENCES):
        p = tts_dir / f"Grace-{i:02d}.wav"
        if not p.exists():
            continue
        e24, sr = sf.read(str(p), dtype="float32")
        echo = np.interp(np.arange(0, len(e24), sr / SR), np.arange(len(e24)), e24).astype(np.float32)
        echo = room_mix.fftconvolve(echo, room_mix.rir(i, 0.4))[: len(echo) + SR // 2].astype(np.float32) * 0.35
        h1 = load16(d / f"{cases[i % len(cases)]['id']}.wav").astype(np.float32) / 32768
        h2c = cases[(i + 1) % len(cases)]
        h2 = load16(d / f"{h2c['id']}.wav").astype(np.float32) / 32768
        gap = int(0.6 * SR)
        e0 = len(h1) + gap
        n = e0 + len(echo) + int(1.5 * SR) + (len(h2) if i % 2 else 0)
        mix = np.zeros(n, np.float32)
        mix[: len(h1)] += h1
        mix[e0 : e0 + len(echo)] += echo
        human = [cases[i % len(cases)]["said"]]
        if i % 2:
            b0 = e0 + SR
            mix[b0 : b0 + len(h2)] += h2
            human.append(h2c["said"])
        a16 = (np.clip(mix, -1, 1) * 32767).astype(np.int16)
        es, ee = e0 / SR, (e0 + len(echo)) / SR
        agent = [(max(0.0, es - 0.7), s, False), (ee, "", True)]
        meta.append({"i": i, "echo": s, "human": human, "overlap": bool(i % 2)})
        jobs.append((i, "v5", stream("stt-rt-v5", a16)))
        jobs.append((i, "v6", stream("stt-rt-v6", a16)))
        jobs.append((i, "v6+agent", stream("stt-rt-v6", a16, agent=agent)))
    recs = await asyncio.gather(*(j[2] for j in jobs))
    agg = {k: {"echoLeak": [], "humanRecall": [], "humanRecallOverlap": []} for k in ["v5", "v6", "v6+agent"]}
    detail = []
    for (i, k, _), r in zip(jobs, recs):
        m = next(x for x in meta if x["i"] == i)
        leak = recall(m["echo"], r["text"])
        hr = recall(" ".join(m["human"]), r["text"])
        agg[k]["echoLeak"].append(leak)
        (agg[k]["humanRecallOverlap"] if m["overlap"] else agg[k]["humanRecall"]).append(hr)
        detail.append({"i": i, "config": k, "text": r["text"], "leak": round(leak, 2), "human": round(hr, 2), "error": r["error"]})
    out = {}
    for k, v in agg.items():
        out[k] = {"echoLeak": round(float(np.mean(v["echoLeak"])), 3), "humanRecall": round(float(np.mean(v["humanRecall"])), 3) if v["humanRecall"] else None,
                  "humanRecallOverlap": round(float(np.mean(v["humanRecallOverlap"])), 3) if v["humanRecallOverlap"] else None, "n": len(v["echoLeak"])}
        print(f"  센 에코 {k}: 미티 글 새어 듦 {out[k]['echoLeak']:.0%}, 사람 말 남음 {out[k]['humanRecall']}, 겹친 사람 말 남음 {out[k]['humanRecallOverlap']}", flush=True)
    return out, {"cases": meta, "streams": detail}


async def main():
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    models = ["stt-rt-v5", "stt-rt-v6"]
    res = json.loads(OUT.read_text()) if OUT.exists() else {}
    det = json.loads(DETAIL.read_text()) if DETAIL.exists() else {}
    t = time.monotonic()
    coros = {}
    if which in ("cer", "all"):
        coros["cer"] = run_cer(models)
    if which in ("wake", "all"):
        coros["wake"] = run_wake(models)
    if which in ("echo", "all"):
        coros["echo"] = run_echo()
    if which in ("echo2", "all"):
        coros["echo2"] = run_echo2()
    outs = await asyncio.gather(*coros.values())
    for k, (summary, detail) in zip(coros, outs):
        res[k] = summary
        det[k] = detail
    res["ranAt"] = time.strftime("%Y-%m-%d %H:%M")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(res, ensure_ascii=False, indent=1) + "\n")
    DETAIL.parent.mkdir(parents=True, exist_ok=True)
    DETAIL.write_text(json.dumps(det, ensure_ascii=False, indent=1))
    print(f"→ {OUT} ({(time.monotonic() - t) / 60:.1f}분)")


if __name__ == "__main__":
    asyncio.run(main())
