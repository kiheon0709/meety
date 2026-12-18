"""같은 사람/다른 사람 코사인 유사도 분포 (Resemblyzer 대 ECAPA) → speakers.py THRESHOLDS를 정한 스크립트 (4번 세션 11/10).
1번 세션 speaker_noise.py의 데이터(리허설 4명, 멘토링 2명)를 그대로 쓴다.
  준비: git show refs/heads/claude/measure-896121:voice/eval/speaker_noise.py > voice/eval/speaker_noise.py
        ~/.cache/meety-eval-pylib (speechbrain, torchaudio 대역), 녹음은 다른 워크트리 voice/recordings (커밋 안 함)
  돌리기: VOICE_PYTHON voice/speaker_threshold.py 결과.json
  MEETY_PYLIB(기본 ~/.cache/meety-eval-pylib)에 speechbrain 대역이 있어야 한다
등록: 사람마다 앞쪽 말 10초를 이어 지문 하나. 시험: 나머지 마디(1초 이상), 깨끗한 소리.
손님 (11/10 4차): 한 사람씩 등록에서 빼고 그 사람 말을 나머지 등록자와 견준다. 문턱(speakers.THRESHOLDS) 이상이면
  등록 안 한 손님을 등록자 이름으로 잘못 붙인 것. 결과 json의 guest에 비율."""
import json, sys, os
os.environ["VOICE_SPEAKER_MODEL"] = "resemblyzer"  # speakers.embed를 Resemblyzer로 (기본은 ECAPA). speaker_noise가 speakers를 먼저 불러서 맨 위에. ECAPA는 아래에서 따로
sys.path.insert(0, os.path.expanduser(os.environ.get("MEETY_PYLIB", "~/.cache/meety-eval-pylib")))
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "eval"))
sys.path.insert(0, HERE)
import speaker_noise as sn
import speakers
from speakers import embed as resem
import torch
from speechbrain.inference.speaker import EncoderClassifier
from pathlib import Path
ecapa = EncoderClassifier.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb", savedir=str(Path.home() / ".cache" / "meety-eval-models" / "ecapa"), run_opts={"device": "cpu"})

def emb(name, a):
    with torch.no_grad():
        e = resem(a) if name == "res" else ecapa.encode_batch(torch.from_numpy(a)[None]).squeeze().numpy()
    return None if e is None else np.asarray(e, np.float32) / (np.linalg.norm(e) + 1e-9)

out = {}
for setname, segs in [("리허설", sn.rehearsal_segments()), ("멘토링", sn.mentoring_segments())]:
    who = sorted({s["who"] for s in segs})
    enroll, test = {}, []
    for w in who:
        acc, n = [], 0.0
        for s in [s for s in segs if s["who"] == w]:
            if n < 10:
                acc.append(s["audio"]); n += len(s["audio"]) / 16000
            elif len(s["audio"]) >= 16000:
                test.append(s)
        enroll[w] = np.concatenate(acc)
    for name in ("res", "ecapa"):
        E = {w: emb(name, a) for w, a in enroll.items()}
        same, diff = [], []
        for s in test:
            e = emb(name, s["audio"])
            if e is None: continue
            for w, v in E.items():
                (same if w == s["who"] else diff).append(float(e @ v))
        # 손님: 한 사람씩 빼고, 그 사람 말의 가장 가까운 등록자 유사도가 문턱 이상이면 잘못 붙임
        th = speakers.THRESHOLDS["ecapa" if name == "ecapa" else "resemblyzer"][0]
        guest_best = []
        for g in who:
            others = {w: v for w, v in E.items() if w != g}
            for s in [s for s in test if s["who"] == g]:
                e = emb(name, s["audio"])
                if e is not None and others:
                    guest_best.append(max(float(e @ v) for v in others.values()))
        wrong = sum(1 for x in guest_best if x >= th)
        out[f"{setname}/{name}"] = {"same": same, "diff": diff, "guest": {"threshold": th, "n": len(guest_best), "wrongly_named": wrong, "rate": round(wrong / max(1, len(guest_best)), 3), "best": guest_best}}
        print(setname, name, "손님", len(guest_best), "마디 중 잘못 붙임", wrong, f"(문턱 {th})", flush=True)
        q = lambda a, p: round(float(np.percentile(a, p)), 3)
        print(setname, name, "n", len(same), len(diff), "same p10/p50", q(same, 10), q(same, 50), "diff p50/p90/p99/max", q(diff, 50), q(diff, 90), q(diff, 99), round(max(diff), 3), flush=True)
json.dump(out, open(sys.argv[1], "w"))
