"""엔진 자리 (설계 docs/plan/realtime-architecture.md 6장). 음성 서버가 쓰는 모델 넷을 한 곳에서 고르고 보여 준다.

| 자리 | 지금 고를 수 있는 것 | 어디서 도나 | 고르는 환경변수 |
| 받아쓰기 stt | soniox(클라우드 실시간, 멎으면 다시 붙음) / whisper(mlx, 맥만) | API / 맥 | MEETY_STT |
| 말 끝 turn | Silero VAD + Smart Turn v3.2 (ONNX) | 음성 서버 CPU | VOICE_SMART_TURN(문턱, 0이면 끔) VOICE_MIN_SILENCE_MS |
| 화자 speaker | ecapa (기본, speechbrain) / resemblyzer (지문에 모델 이름, 다른 모델 지문은 다시 등록) | 음성 서버 CPU | VOICE_SPEAKER_MODEL, MEETY_PYLIB(맥 torchaudio 대역) |
| 목소리 tts | qwen3(MLX, 맥만) soniox(클라우드, 연결 미리 열기) elevenlabs typecast openai_tts supertonic say | 맥 / API | MEETY_TTS |

리눅스 서버 기본: stt=soniox, turn=CPU, speaker=CPU, tts=soniox(또는 다른 API). 맥 전용(qwen3, whisper)은 리눅스에서 고르면 안 뜬다.
"""

import os
import platform

MAC = platform.system() == "Darwin" and platform.machine() == "arm64"


def current(stt: str, smart_turn: float, min_silence_ms: int) -> dict:
    """지금 고른 엔진 (/status, 시작 로그)."""
    import tts

    eng = tts.config.ENGINE
    return {
        "stt": {"engine": stt, "where": "api" if stt == "soniox" else "local"},
        "turn": {"engine": "silero+smart-turn-v3.2" if smart_turn else "silero", "threshold": smart_turn, "min_silence_ms": min_silence_ms, "where": "cpu"},
        "speaker": {"engine": __import__("speakers").MODEL, "where": "cpu", "threshold": __import__("speakers").THRESHOLD},
        "tts": {"engine": eng, "where": "api" if eng in ("soniox", "elevenlabs", "typecast", "openai_tts") else "local", "prewarm": hasattr(tts._adapter(eng), "warm")},
        "mac_only_ok": MAC,
    }


def check(stt: str) -> list[str]:
    """고른 엔진이 이 기계에서 못 도는 경우 경고 (리눅스에서 맥 전용을 고름)."""
    import tts

    out = []
    if not MAC and tts.config.ENGINE == "qwen3":
        out.append("목소리 qwen3(MLX)는 맥 전용이에요. 서버에선 MEETY_TTS=soniox 등 API 엔진을 고르세요")
    if not MAC and stt == "whisper":
        out.append("받아쓰기 whisper(mlx)는 맥 전용이에요. 서버에선 SONIOX_API_KEY를 넣으세요")
    if os.environ.get("MEETY_TTS") == "soniox" and not __import__("stt_soniox").api_key():
        out.append("목소리 soniox에 SONIOX_API_KEY가 없어요")
    return out
