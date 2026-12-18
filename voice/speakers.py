"""화자 등록·찾기. 회의 전 각자 5초쯤 말하면 목소리 지문을 만들고, final마다 가장 가까운 사람을 붙인다.

모델 (VOICE_SPEAKER_MODEL, 11/10 바꿈)
  ecapa (기본): speechbrain/spkrec-ecapa-voxceleb, 192차원. 1번 측정 세션(docs/plan/measure-speaker-noise-2026-11-10.md):
                4명 리허설 1.5초 조각 맞힘 깨끗 72→88%, 0dB 소음 32→57%. CPU 소리 1초당 10ms
  resemblyzer: GE2E 256차원 (예전). speechbrain이 없으면 이것으로 내려간다
지문마다 모델 이름을 같이 둔다. 모델이 다른 지문은 견주지 않는다 (다시 등록해야 한다).
파일 판(옛 경로): voice/cache/speakers.json (git 제외). 서버판: 작업자가 start에 넘기고, 파일엔 안 쓴다.
맥에서 ECAPA를 쓰려면 torch에 맞는 torchaudio가 없어 대역 모듈 자리를 MEETY_PYLIB로 준다 (예: ~/.cache/meety-eval-pylib).
"""

import json
import os
import sys
import threading
from pathlib import Path

import numpy as np

from segmenter import SR

PATH = Path(os.environ.get("VOICE_SPEAKERS", Path(__file__).parent / "cache" / "speakers.json"))
MIN_SECONDS = 1.0  # 이보다 짧은 말은 지문이 흔들려서 화자를 안 붙인다
# 모델별 문턱 (코사인 유사도)
#   same: 이보다 낮으면 모르는 사람
#   other: 미티를 끊은 목소리가 등록된 누구와도 이보다 덜 닮았으면 "확실히 다른 사람"(제3자, 배경). 사이는 "모름".
#          팀원을 남으로 잘못 보고 미티가 다시 말하는 게 가장 나쁜 실수라 비대칭으로 둔다
# ECAPA 값(11/10, 4번 세션, 리허설 4명·멘토링 2명 깨끗한 소리): same 0.40에서 같은 사람 91%/100% 맞음, 다른 사람 8%/0% 잘못 붙음
#   (Resemblyzer 0.75는 86%/100%, 11%/0%). 같은 사람 최저 0.306이라 other는 0.20. 손님(등록 안 한 사람)으로는 재지 않았다
THRESHOLDS = {"resemblyzer": (0.75, 0.5), "ecapa": (0.40, 0.20)}


def _pick_model() -> str:
    want = os.environ.get("VOICE_SPEAKER_MODEL", "ecapa")
    if want != "ecapa":
        return "resemblyzer"
    extra = os.environ.get("MEETY_PYLIB")
    if extra and os.path.expanduser(extra) not in sys.path:
        sys.path.append(os.path.expanduser(extra))
    try:
        import speechbrain.inference.speaker  # noqa: F401

        return "ecapa"
    except Exception as e:  # 없거나 torchaudio가 안 맞음
        print(f"화자 구분: ECAPA를 못 불러서 resemblyzer로 ({type(e).__name__}: {str(e)[:80]})", flush=True)
        return "resemblyzer"


MODEL = _pick_model()
THRESHOLD = float(os.environ.get("VOICE_SPEAKER_THRESHOLD", THRESHOLDS[MODEL][0]))
OTHER_MAX = float(os.environ.get("VOICE_BARGE_OTHER_MAX", THRESHOLDS[MODEL][1]))

_enc = None
_lock = threading.Lock()


def _encoder():
    global _enc
    if _enc is None:
        if MODEL == "ecapa":
            from speechbrain.inference.speaker import EncoderClassifier

            save = os.environ.get("VOICE_ECAPA_DIR") or str(
                next((p for p in [Path.home() / ".cache" / "meety-eval-models" / "ecapa"] if p.exists()), Path.home() / ".cache" / "meety" / "models" / "ecapa")
            )
            _enc = EncoderClassifier.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb", savedir=save, run_opts={"device": "cpu"})
        else:
            from resemblyzer import VoiceEncoder

            _enc = VoiceEncoder("cpu", verbose=False)
    return _enc


def embed(audio: np.ndarray) -> np.ndarray | None:
    """지문 (길이 1). 말소리가 MIN_SECONDS보다 짧으면 None."""
    if MODEL == "ecapa":
        if len(audio) < SR * MIN_SECONDS:
            return None
        import torch

        with _lock, torch.no_grad():
            e = _encoder().encode_batch(torch.from_numpy(np.ascontiguousarray(audio, np.float32))[None]).squeeze().numpy()
        return (e / (np.linalg.norm(e) + 1e-9)).astype(np.float32)
    from resemblyzer import preprocess_wav

    wav = preprocess_wav(audio, source_sr=SR)  # 조용한 곳을 빼고 크기를 맞춘다
    if len(wav) < SR * MIN_SECONDS:
        return None
    with _lock:
        return _encoder().embed_utterance(wav)


class Registry:
    """path가 None이면 메모리에만 (서버판: 지문은 작업자가 Postgres에 두고 연결마다 넘긴다).
    voices: 이 모델(MODEL)로 만든 지문만. stale: 다른 모델로 만든 지문의 이름 (다시 등록해야 함)."""

    def __init__(self, path: Path | None = PATH):
        self.path = path
        self.voices: dict[str, np.ndarray] = {}
        self.stale: list[str] = []
        if path is not None and path.exists():
            self.load(json.loads(path.read_text()))

    def load(self, data: dict, default_model: str = "resemblyzer"):
        """{이름: [숫자…]}(모델 표시 없음 = default_model) 또는 {이름: {"model", "embedding"}}."""
        self.voices, self.stale = {}, []
        for k, v in data.items():
            model, vec = (v.get("model"), v.get("embedding")) if isinstance(v, dict) else (default_model, v)
            if not isinstance(vec, list) or not vec:
                continue
            if model == MODEL:
                self.voices[k] = np.array(vec, np.float32)
            else:
                self.stale.append(k)

    def save(self):
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps({k: {"model": MODEL, "embedding": v.tolist()} for k, v in self.voices.items()}, ensure_ascii=False))

    def enroll(self, name: str, audio: np.ndarray) -> float:
        """등록하고 실제로 쓴 말소리 길이(초)를 돌려준다. 너무 짧으면 ValueError."""
        v = embed(audio)
        if v is None:
            raise ValueError(f"말소리가 {MIN_SECONDS}초보다 짧아요")
        self.voices[name] = v
        if name in self.stale:
            self.stale.remove(name)
        self.save()
        return round(len(audio) / SR, 1)

    def remove(self, name: str):
        self.voices.pop(name, None)
        self.save()

    def identify(self, audio: np.ndarray) -> tuple[str | None, float | None]:
        """(가장 가까운 사람 또는 None, 유사도). 지문이 길이 1이라 내적이 코사인 유사도다.
        등록자가 없거나 말이 짧아 지문을 못 만들면 유사도 None (모름)."""
        name, score, _ = self.identify_v(audio, need_vec=False)
        return name, score

    def identify_v(self, audio: np.ndarray, need_vec: bool = True) -> tuple[str | None, float | None, np.ndarray | None]:
        """identify + 지문 (등록 안 한 목소리를 회의 안에서 묶으려고). need_vec이면 등록자가 없어도 지문을 만든다."""
        if not self.voices and not need_vec:
            return None, None, None
        v = embed(audio)
        if v is None or not self.voices:
            return None, None, v
        name, score = max(((k, float(v @ e)) for k, e in self.voices.items()), key=lambda x: x[1])
        return (name if score >= THRESHOLD else None), round(score, 3), v


# 등록 안 한 목소리: 회의(연결) 안에서 지문 중심이 닮은 것끼리 묶어 "화자 1", "화자 2"… 로 부른다 (11/10).
# 조용한 멤버(사람별 말 수), 갈등 구조(두 사람 이상)가 화자를 봐야 켜지는데, 팀원이 다 목소리를 등록하고 시작하는 회의는 드물다.
# 문턱: 묶음 중심과 이만큼 닮으면 같은 사람. 멘토링 c2(멘토·기헌 둘, 6.3분)에서 잼 (status/realtime.md)
TEMP_PREFIX = "화자"
TEMP_THRESHOLD = float(os.environ.get("VOICE_TEMP_SPEAKER_THRESHOLD", THRESHOLD))
TEMP_MAX = 12  # 이보다 많이 갈라지면 가장 닮은 묶음에 넣는다 (잡음이 묶음을 끝없이 만들지 않게)
# 이보다 짧은 말(앞뒤 여유 포함 소리 길이)은 새 묶음을 못 만든다 (닮은 묶음이 있으면 들어가고, 없으면 화자 없음).
# 2.0 → 2.5 (11/10 두 번째 잼): 멘토링 c1, c2에서 한 마디짜리 갈라짐이 2초대 짧은 말이었고, 측정 판 s3 테이크에서 준영의 1.6초 말이 새 화자가 됐다.
# 대신 한 번만 짧게 말한 사람은 화자가 안 붙는다 (s2 테이크 지호 2.1초 한 마디)
TEMP_NEW_MIN_S = float(os.environ.get("VOICE_TEMP_NEW_MIN_S", 2.5))
# 긴 말은 지문이 단단해서 같은 사람이면 묶음 중심과 0.6 넘게 닮는다(멘토링 c3 기헌 긴 말 0.62~0.88). 새 사람이 처음 말할 때 묶음이 하나뿐이면
# 그 묶음과 0.40쯤 닮아 들어가 버렸다(c3 멘토 첫 두 마디 0.41, 0.40). 그래서 이만큼 긴 말은 더 닮아야 같은 사람으로 본다
TEMP_LONG_S = float(os.environ.get("VOICE_TEMP_LONG_S", 5.0))
TEMP_LONG_THRESHOLD = float(os.environ.get("VOICE_TEMP_LONG_THRESHOLD", 0.5))


class TempVoices:
    def __init__(self, threshold: float = TEMP_THRESHOLD):
        self.threshold = threshold
        self.sums: list[np.ndarray] = []  # 묶음마다 지문 합 (중심 = 합을 길이 1로)
        self.labels: list[str] = []
        self.named: dict[str, str] = {}  # 임시 이름 → 나중에 등록한 이름

    def _best(self, v: np.ndarray) -> tuple[int, float]:
        sims = [float(v @ (s / (np.linalg.norm(s) + 1e-9))) for s in self.sums]
        k = int(np.argmax(sims))
        return k, sims[k]

    def assign(self, v: np.ndarray, seconds: float = TEMP_NEW_MIN_S) -> str | None:
        """이 지문의 임시 이름. 등록한 이름으로 이어졌으면 그 이름. 짧은 말이 어느 묶음과도 안 닮으면 None."""
        k, sim = self._best(v) if self.sums else (-1, -1.0)
        need = max(self.threshold, TEMP_LONG_THRESHOLD) if seconds >= TEMP_LONG_S else self.threshold
        new = k < 0 or (sim < need and len(self.sums) < TEMP_MAX)
        if new and seconds < TEMP_NEW_MIN_S:
            return None
        if new:
            self.sums.append(v.astype(np.float32).copy())
            self.labels.append(f"{TEMP_PREFIX} {len(self.labels) + 1}")
            k = len(self.sums) - 1
        else:
            self.sums[k] = self.sums[k] + v
        return self.named.get(self.labels[k], self.labels[k])

    def rename(self, label: str, name: str) -> bool:
        """화면에서 "화자 1은 준영"이라고 고침: 앞으로 그 묶음은 이 이름으로. 없는 임시 이름이면 False"""
        if label not in self.labels or not name:
            return False
        self.named[label] = name
        return True

    def claim(self, name: str, v: np.ndarray) -> str | None:
        """회의 중에 누가 목소리를 등록함: 그 지문과 닮은 묶음이 있으면 그 임시 이름을 돌려주고, 앞으로 그 묶음은 이 이름으로."""
        if not self.sums:
            return None
        k, sim = self._best(v)
        label = self.labels[k]
        if sim < self.threshold or label in self.named:
            return None
        self.named[label] = name
        return label


def barge_verdict(name: str | None, score: float | None) -> str:
    """미티를 끊은 말의 목소리: member(등록 참석자) | other(확실히 다른 목소리) | unsure(모름).
    끊는 순간(0.35초)엔 지문을 못 만든다(조용한 곳 뺀 1초 = 말 시작 뒤 약 1.5초 필요) → 그 마디 final에 붙여 보낸다."""
    if name:
        return "member"
    if score is not None and score < OTHER_MAX:
        return "other"
    return "unsure"


registry = Registry()
