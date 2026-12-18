"""스피커 에코가 미티 자기 말을 끊나 (11/14 "뚝뚝 끊김"): 에코 기준 소리(ref)를 tts on 때 한 번만 읽으면 어떻게 되나.

사용: python3 voice/eval/echo_ref_growth.py   (numpy만 쓴다. 서버를 띄우지 않는다)

화면은 문장의 첫 조각을 받자마자 {"type":"tts","on":true,"text":문장}을 보낸다 (client.ts setTts). 음성 서버는 그때 load_ref로
에코 기준 소리를 읽는데, 아직 만드는 중(tts.live)이면 그때까지 온 조각만 든다. Soniox 목소리는 실시간의 0.72배로 만들어
첫 조각 때 약 0.6초만 있다 (Qwen 때는 3배 빨라서 거의 다 있었다). 기준이 끝난 뒤의 에코는 0과 견주게 되어 점수가 0이 되고,
watch_echo가 0.2초마다 5번 잇달아 낮으면 "사람이 섞임"으로 barge_in을 낸다 → 지휘가 미티 말을 멈춘다.

이 스크립트는 server.py의 echo_score와 같은 판정 순서(decide_barge 0.35초 → watch_echo 0.2초마다 0.4초 창)를 소리 파일로 흉내 낸다.
  소리: voice/cache/tts/soniox의 긴 문장 (Jiwoo, 24kHz)
  조각 도착: tests/realtime/results/soniox-chunks-jiwoo-20261114.json (실제 Soniox 조각 도착 ms와 바이트)
  에코: 0.12초 늦게, 울림 RT60 0.4초, 사람 말보다 작게 + 약한 잡음 (브라우저 에코 지움이 덜 지운 나머지 [추정])
  두 판: ref를 tts on 때 한 번 (예전) / 쓸 때마다 그사이 온 조각까지 (고침)
"""

from __future__ import annotations

import ast
import json
import sys
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SR = 16000
ECHO_LISTEN_S, ECHO_NCC, ECHO_NCC_SHORT, ECHO_NCC_HUMAN = 0.35, 0.6, 0.45, 0.4
WATCH_STEP, WATCH_LOWS = 0.2, 5

# server.py의 echo_score를 그대로 가져온다 (fastapi 없이)
src = (ROOT / "voice" / "server.py").read_text()
fn = next(n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name == "echo_score")
ns: dict = {"np": np, "SR": SR}
exec(compile(ast.Module([fn], []), "server.py", "exec"), ns)
echo_score = ns["echo_score"]


def read16k(p: Path) -> np.ndarray:
    w = wave.open(str(p))
    a = np.frombuffer(w.readframes(w.getnframes()), "<i2").astype(np.float32) / 32767
    sr = w.getframerate()
    return np.interp(np.arange(0, len(a), sr / SR), np.arange(len(a)), a).astype(np.float32)


def room(a: np.ndarray, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = int(0.4 * SR)
    tail = rng.standard_normal(n) * np.exp(-6.9 * np.arange(n) / n) * 0.02
    tail[0] = 1.0
    out = np.convolve(a, tail)[: len(a) + n]
    d = int(0.12 * SR)
    y = np.zeros(len(out) + d, np.float32)
    y[d:] = out * 0.3
    return y + rng.standard_normal(len(y)).astype(np.float32) * 0.002


def run(sent: np.ndarray, arrivals: list[tuple[int, int]], grow: bool, seed: int) -> float | None:
    """미티가 sent를 트는 동안의 에코만 들어올 때, barge_in이 난 때(문장 시작부터 초). 안 나면 None."""
    t_on = arrivals[0][0] / 1000  # 첫 조각이 온 때 = tts on (화면이 첫 조각을 받자마자)
    got = lambda t: sum(b for at, b in arrivals if at / 1000 <= t) / 2 / 24000  # t까지 온 소리 길이 (초, 24kHz s16)
    ref_at = lambda t: sent[: int(min(got(t), len(sent) / SR) * SR)]
    mic = np.concatenate([np.zeros(int(t_on * SR), np.float32), room(sent, seed)])  # 마이크 시계 = 요청 시각부터
    ref_from = t_on
    snap = ref_at(t_on + 0.005)
    ref = lambda t: ref_at(t) if grow else snap
    # VAD가 에코 시작에서 마디를 연다고 본다 (가장 나쁜 쪽)
    start = t_on + 0.12
    t = start + ECHO_LISTEN_S
    m = mic[int(t * SR) - int(ECHO_LISTEN_S * SR) - 512 * 3 : int(t * SR)]
    r = ref(t)
    s = echo_score(m, r, int((t - len(m) / SR - ref_from) * SR))
    if s < (ECHO_NCC_SHORT if len(r) < SR else ECHO_NCC):
        return t - t_on  # 첫 판정부터 사람으로 봄 (BARGE_MIN_S 뒤 다시 견주지만 여기선 바로 끊김으로 셈)
    low = 0
    end = t_on + len(sent) / SR
    while t + WATCH_STEP < end:
        t += WATCH_STEP
        m = mic[int(t * SR) - int(0.4 * SR) : int(t * SR)]
        s = echo_score(m, ref(t), int((t - len(m) / SR - ref_from) * SR))
        low = low + 1 if s < ECHO_NCC_HUMAN else 0
        if low >= WATCH_LOWS:
            return t - t_on
    return None


def main():
    arr = json.loads((ROOT / "tests/realtime/results/soniox-chunks-jiwoo-20261114.json").read_text())
    files = sorted((ROOT / "voice/cache/tts/soniox").glob("*.wav"), key=lambda p: p.stat().st_size, reverse=True)
    sents = [a for a in (read16k(p) for p in files[:40]) if len(a) / SR >= 1.5][:20]
    print(f"문장 {len(sents)}개 (길이 {min(len(a) for a in sents) / SR:.1f}~{max(len(a) for a in sents) / SR:.1f}초), 조각 도착 기록 {len(arr)}개")
    print("\n| ref | 문장 | 미티가 자기 에코에 끊긴 문장 | 끊긴 때 (문장 시작부터, 중앙) |\n| --- | --- | --- | --- |")
    for grow in (False, True):
        cut = []
        for i, s in enumerate(sents):
            a = [tuple(x) for x in arr[i % len(arr)]]
            # 기록된 조각보다 문장이 길면 마지막 간격으로 늘린다
            while sum(b for _, b in a) / 2 / 24000 < len(s) / SR:
                a.append((a[-1][0] + 210, 12288))
            r = run(s, a, grow, seed=i)
            if r is not None:
                cut.append(r)
        med = f"{sorted(cut)[len(cut) // 2]:.2f}초" if cut else "-"
        print(f"| {'쓸 때마다 다시 (고침)' if grow else 'tts on 때 한 번 (예전)'} | {len(sents)} | {len(cut)} | {med} |")


if __name__ == "__main__":
    sys.exit(main())
