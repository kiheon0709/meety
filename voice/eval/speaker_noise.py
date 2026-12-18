"""소음 속 화자 구분: 10초 등록 뒤 카페 소음을 섞은 회의에서 누가 말했는지 맞히는 비율. Resemblyzer(지금) vs ECAPA vs WavLM.

사용: PYTHONPATH=~/.cache/meety-eval-pylib VOICE_PYTHON voice/eval/speaker_noise.py
  → voice/eval/results/speaker_noise.json, 표는 화면에
  ECAPA는 speechbrain이 필요하다. torch 2.15에 맞는 torchaudio가 없어 ~/.cache/meety-eval-pylib에 speechbrain과 torchaudio 대역(불러오기만)을 둔다.
  음성 서버 venv는 건드리지 않는다. 모델: speechbrain/spkrec-ecapa-voxceleb, microsoft/wavlm-base-plus-sv (Hugging Face)

데이터 (모두 실제 사람 목소리)
- 멘토링: 10/29 줌 녹화 앞 15:50, 멘토·기헌 둘. 화자 정답은 전사의 시각 줄 (real_voice.blocks와 같음, 섞인 블록·경계 2초 안은 뺌)
- 리허설: 11/2 녹음 7개, 기헌·준영·태은·지호 넷. 화자 정답은 받아쓴 마디를 대본 줄과 글자 두 개씩 겹침으로 맞춘 것(0.5 이상만).
  미티 목소리 구간과 겹친 마디는 뺀다.
방식
- 등록: 사람마다 앞쪽 마디를 이어 10초 (소음 없이 — 회의 시작 때 조용히 등록한다고 본다)
- 시험: 나머지 마디(1초 이상)에 카페 소음(room_mix.cafe: 웅성거림 6겹 + 분홍 잡음 + 그릇 소리)을 SNR 없음/20/10/5/0dB로 섞는다
- 맞힘: 등록한 사람 중 코사인 유사도가 가장 큰 사람 = 정답
"""

import json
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
import room_mix  # noqa: E402
from real_voice import blocks  # noqa: E402
from real_wake_cut import clock_offset, finals_of, tts_spans  # noqa: E402

WT = ROOT.parent
DEMO = WT / "competition-demo-strategy-835b09" / "voice" / "recordings"
room_mix.REC = WT / "s2-voice-d3869e" / "voice" / "recordings"  # 카페 소음 재료(Supertonic 목소리)
OUT = VOICE / "eval" / "results" / "speaker_noise.json"
SR = 16000
SNRS = [None, 20, 10, 5, 0]
ENROLL_S = 10.0
WIN = int(1.5 * 16000)
SCENES = {"20261102-120540": "1-startup", "20261102-121126": "2-weekly", "20261102-121614": "3-design-dev", "20261102-122045": "4-one-on-one",
          "20261102-122955": "5-our-team", "20261102-123413": "5-our-team", "20261102-124130": "5-our-team"}


def overlap(a: str, b: str) -> float:
    g = lambda s: [s[i : i + 2] for i in range(len(s) - 1)]  # noqa: E731
    A, B = g(re.sub(r"[^\w]", "", a)), g(re.sub(r"[^\w]", "", b))
    if not A or not B:
        return 0.0
    from collections import Counter

    ca, cb = Counter(A), Counter(B)
    return sum(min(c, cb[k]) for k, c in ca.items()) / min(len(A), len(B))


def rehearsal_segments() -> list[dict]:
    out = []
    import real_wake_cut

    real_wake_cut.SRC = DEMO
    for f, scene in SCENES.items():
        a = sf.read(str(DEMO / f"{f}.wav"), dtype="float32")[0]
        lines = []
        for line in (ROOT / "docs" / "presentation" / "video" / "scenarios" / f"{scene}.md").read_text().splitlines():
            m = re.match(r"^([가-힣]{2}): (.+)$", line.strip())
            if m:
                lines.append((m.group(1), m.group(2)))
        off = clock_offset(f, a)
        spans = tts_spans(f, len(a) / SR)
        for fin in finals_of(f).values():
            if not fin.get("text"):
                continue
            t0, t1 = fin["t0"] - off, fin["t1"] - off
            if any(s0 - 1 < t1 and t0 < s1 + 1 for s0, s1 in spans):
                continue
            best = max(lines, key=lambda x: overlap(fin["text"], x[1]), default=None)
            if best and overlap(fin["text"], best[1]) >= 0.5:
                out.append({"set": "리허설", "who": best[0], "audio": a[int(t0 * SR) : int(t1 * SR)], "src": f, "t0": round(t0, 2)})
    return out


def mentoring_segments() -> list[dict]:
    from silero_vad import get_speech_timestamps, load_silero_vad
    import torch

    a = sf.read(str(DEMO / "mentoring-full.wav"), dtype="float32", frames=int(950 * SR))[0]
    md = (ROOT / "docs" / "mentoring" / "2026-10-29-멘토링-전사.md").read_text()
    bl = [b for b in blocks(md, len(a) / SR) if not b["mixed"]]
    ts = get_speech_timestamps(torch.from_numpy(a), load_silero_vad(), sampling_rate=SR, min_silence_duration_ms=500)
    out = []
    for t in ts:
        s0, s1 = t["start"] / SR, t["end"] / SR
        b = next((b for b in bl if b["t0"] + 2 <= s0 and s1 <= b["t1"] - 2), None)  # 전사 시각은 손으로 맞춘 것이라 경계 2초 안은 뺀다
        if b and ("멘토" in b["who"] or "기헌" in b["who"]):
            out.append({"set": "멘토링", "who": "기헌" if "기헌" in b["who"] else "멘토", "audio": a[t["start"] : t["end"]], "src": "mentoring", "t0": round(s0, 2)})
    return out


class Models:
    def __init__(self):
        from speakers import embed

        self.resem = embed
        from speechbrain.inference.speaker import EncoderClassifier

        self.ecapa = EncoderClassifier.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb", savedir=str(Path.home() / ".cache" / "meety-eval-models" / "ecapa"), run_opts={"device": "cpu"})
        from transformers import AutoFeatureExtractor, WavLMForXVector

        self.fe = AutoFeatureExtractor.from_pretrained("microsoft/wavlm-base-plus-sv")
        self.wavlm = WavLMForXVector.from_pretrained("microsoft/wavlm-base-plus-sv").eval()
        self.ms = {"Resemblyzer": [], "ECAPA": [], "WavLM": []}

    def embed(self, name: str, a: np.ndarray) -> np.ndarray | None:
        import torch

        t = time.monotonic()
        with torch.no_grad():
            if name == "Resemblyzer":
                e = self.resem(a)
                e = None if e is None else np.asarray(e, np.float32)
            elif name == "ECAPA":
                e = self.ecapa.encode_batch(torch.from_numpy(a)[None]).squeeze().numpy()
            else:
                x = self.fe([a], sampling_rate=SR, return_tensors="pt")
                e = self.wavlm(**x).embeddings.squeeze().numpy()
        self.ms[name].append((time.monotonic() - t) * 1000 / max(len(a) / SR, 0.1))
        return None if e is None else e / (np.linalg.norm(e) + 1e-9)


def noisy(a: np.ndarray, snr, seed: int) -> np.ndarray:
    return room_mix.finish(a, snr, seed)


def evaluate(segs: list[dict], m: Models) -> dict:
    who = sorted({s["who"] for s in segs})
    enroll, test = {}, []
    for w in who:
        acc, n = [], 0.0
        for s in [x for x in segs if x["who"] == w]:
            if n < ENROLL_S:
                acc.append(s["audio"])
                n += len(s["audio"]) / SR
            elif len(s["audio"]) >= SR:
                test.append(s)
        enroll[w] = (np.concatenate(acc) if acc else np.zeros(0, np.float32), round(n, 1))
    res = {"speakers": {w: {"enrollS": enroll[w][1], "tests": sum(1 for t in test if t["who"] == w)} for w in who}, "rows": {}}
    for name in m.ms:
        refs = {w: m.embed(name, noisy(enroll[w][0], None, 1)) for w in who if len(enroll[w][0]) > SR}
        for snr in SNRS:
            hit = tot = short_hit = short_tot = 0
            for i, s in enumerate(test):
                e = m.embed(name, noisy(s["audio"], snr, 100 + i))
                if e is None or s["who"] not in refs:
                    continue
                guess = max(refs, key=lambda w: float(e @ refs[w]))
                ok = guess == s["who"]
                hit += ok
                tot += 1
                if len(s["audio"]) < 2 * SR:
                    short_hit += ok
                    short_tot += 1
            # 1.5초 조각: 마디를 1.5초씩 잘라 따로 맞힌다 (짧은 말이 많은 회의, 표본도 늘림 — 같은 마디 조각끼리는 서로 닮아 독립 표본은 아님)
            wh = wt = 0
            for i, s in enumerate(test):
                for k in range(0, len(s["audio"]) - WIN + 1, WIN):
                    e = m.embed(name, noisy(s["audio"][k : k + WIN], snr, 1000 + i * 50 + k // WIN))
                    if e is None or s["who"] not in refs:
                        continue
                    wh += max(refs, key=lambda w: float(e @ refs[w])) == s["who"]
                    wt += 1
            key = "깨끗" if snr is None else f"{snr}dB"
            res["rows"].setdefault(name, {})[key] = {"acc": round(hit / max(tot, 1), 3), "n": tot, "short": f"{short_hit}/{short_tot}", "win15": round(wh / max(wt, 1), 3), "winN": wt}
            print(f"  {name:12s} {key:5s} {hit}/{tot} ({hit / max(tot, 1):.0%}), 2초 밑 {short_hit}/{short_tot}, 1.5초 조각 {wh}/{wt} ({wh / max(wt, 1):.0%})", flush=True)
    return res


def main():
    m = Models()
    out = {}
    for name, segs in [("리허설 (4명)", rehearsal_segments()), ("멘토링 (2명)", mentoring_segments())]:
        print(f"{name}: 마디 {len(segs)}개, 사람별 {dict((w, sum(1 for s in segs if s['who'] == w)) for w in sorted({s['who'] for s in segs}))}", flush=True)
        out[name] = evaluate(segs, m)
    out["msPerSecond"] = {k: round(float(np.median(v)), 1) for k, v in m.ms.items() if v}
    print("소리 1초당 계산 ms (CPU):", out["msPerSecond"])
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n")
    print(f"→ {OUT}")


if __name__ == "__main__":
    main()
