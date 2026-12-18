"""미티 목소리(TTS). 엔진마다 어댑터가 있고, 어느 엔진이든 synth(text) -> wav 경로.

어댑터(say.py, supertonic.py …)는 synth(text, out)으로 out에 wav를 쓴다. 캐시·중복 방지는 여기서 한다.
"""

import hashlib
import importlib
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import config

ENGINES = ("say", "supertonic", "mms", "elevenlabs", "typecast", "openai_tts", "qwen3", "soniox")
# 조각으로 흘려받는 엔진(어댑터에 stream()이 있다). 키·작업자가 없거나 실패하면 FALLBACK으로
STREAMING = ("elevenlabs", "typecast", "openai_tts", "qwen3", "soniox")
FALLBACK = "supertonic"
CACHE = Path(__file__).parent.parent / "cache" / "tts"

_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()
# 미리 만들기는 하나씩 (받아쓰기와 같은 기계를 나눠 쓰니까)
_prefetcher = ThreadPoolExecutor(max_workers=1)


def _adapter(engine: str):
    if engine not in ENGINES:
        raise ValueError(f"모르는 엔진: {engine} (있는 것: {', '.join(ENGINES)})")
    return importlib.import_module(f".{engine}", __name__)


SHORT = 6  # 글자(띄어쓰기·문장부호 빼고)가 이 이하인 말은 맞장구·받침말 — 앞뒤 무음을 다듬고 크기를 문장과 맞춘다 (tidy)


def short(text: str) -> bool:
    return len(re.sub(r"[\s\W]", "", text)) <= SHORT


def cache_path(text: str, engine: str | None = None, voice: str | None = None) -> Path:
    engine = engine or config.ENGINE
    a = _adapter(engine)
    if voice and voice == getattr(a, "VOICE", None):
        voice = None  # 기본 목소리를 이름으로 불러도 같은 캐시 파일
    tag = ":tidy2" if short(text) else ":trim1"  # 다듬는 방식이 바뀌면 숫자를 올려 다시 굽게 한다
    key = hashlib.sha1(f"{engine}:{voice or a.voice()}:{text}{tag}".encode()).hexdigest()[:16]
    return CACHE / engine / f"{key}.wav"


# 글자(띄어쓰기·문장부호 빼고) 대비 소리가 이보다 빠르면 잘린 소리로 본다. 정상 Qwen3 1.2배는 초당 3~7자(11/10 캐시 실측),
# 잘린 것은 80자에 0.86초(초당 93자, 11/9 측정). 이런 소리를 캐시에 두면 같은 문장이 매번 잘려 나온다
MAX_CPS = 15


def too_short(text: str, path: Path) -> bool:
    import soundfile as sf

    n = len(re.sub(r"[\s\W]", "", text))
    return sf.info(str(path)).duration < n / MAX_CPS


def _set_aside(path: Path) -> Path:
    """잘린 소리를 캐시 밖(short/)으로 옮긴다. 지우지 않고 남겨 둔다(원인 보기용)."""
    dst = path.parent / "short" / path.name.replace(".part", "")
    dst.parent.mkdir(parents=True, exist_ok=True)
    path.rename(dst)
    return dst


def cached(text: str, path: Path) -> bool:
    """캐시에 쓸 만한 소리가 있나. 잘린 소리가 남아 있으면 옮겨 두고 False (다시 만든다)."""
    if not path.exists():
        return False
    if too_short(text, path):
        print(f"tts: 캐시의 잘린 소리를 빼고 다시 만듦 ({len(text)}자) {path.name}", flush=True)
        _set_aside(path)
        return False
    return True


TARGET_DBFS = -24.5  # 다듬은 짧은 말의 말소리 크기. Supertonic-3 F1 8단계 문장의 말소리 크기(-24.3~-24.8dBFS)와 맞춘다


def tidy(path: Path, level: bool = True):
    """앞뒤 무음을 잘라(앞 30ms, 뒤는 짧은 말 120ms·문장 200ms 남김 — 끝이 잘려 들리지 않게) 10ms 페이드.
    Supertonic은 문장마다 앞 0.4~0.6초·뒤 0.6~0.8초 무음을 붙여서, 그대로 두면 첫 소리가 0.5초 늦고 문장 사이가 1.3초 빈다 (S2 10/31).
    level이면(짧은 말) 말소리 크기를 TARGET_DBFS로 맞춘다."""
    import numpy as np
    import soundfile as sf

    a, sr = sf.read(str(path), dtype="float32", always_2d=True)
    a = a.mean(axis=1)
    w = max(1, sr // 100)
    f = np.sqrt(np.mean(a[: len(a) // w * w].reshape(-1, w) ** 2, axis=1) + 1e-12)
    on = np.where(f > f.max() * 10 ** (-40 / 20))[0]
    if len(on):
        a = a[max(0, on[0] * w - int(0.03 * sr)) : min(len(a), (on[-1] + 1) * w + int((0.12 if level else 0.2) * sr))]
    if level:
        loud = f[f > f.max() * 10 ** (-35 / 20)]
        a = a * (10 ** (TARGET_DBFS / 20) / float(np.sqrt(np.mean(loud**2))))
        a *= min(1.0, 0.89 / (float(np.abs(a).max()) + 1e-9))  # 피크 -1dB 넘지 않게
    n = int(0.01 * sr)
    a[:n] *= np.linspace(0, 1, n)
    a[-n:] *= np.linspace(1, 0, n)
    sf.write(str(path), a, sr, subtype="PCM_16")


# 미리 굽는 조각(받침말·여는 말·맞장구·생각 소리). 화면은 맞장구가 끝나야 대답을 튼다(client.ts blip) → 조각 속 무음이 그대로 기다림이 된다.
# 11/10 캐시 실측: 끝 무음은 tidy가 이미 0.12초 아래로 잘라 둔다. 긴 건 쉼표 쉼이다 (Qwen3 "네, 네." 1.82초 중 1.1초, "오~ 좋네요" 2.56초 중 1초)
PREBAKED = set(config.FILLERS + config.BACKCHANNELS)
GAP_MAX_S = 0.25  # 조각 속 무음(가장 큰 소리보다 40dB 아래)이 이보다 길면
GAP_KEEP_S = 0.2  # 이만큼만 남긴다
TAIL_KEEP_S = 0.12  # 끝 무음은 이만큼 (tidy와 같게 — 끝이 잘려 들리지 않게)
LONG_CLIP_S = 0.8  # 다듬고도 이보다 길면 경고 (대답이 그만큼 밀린다)


def tighten(path: Path) -> tuple[float, float]:
    """미리 굽는 조각의 긴 속 쉼을 GAP_KEEP_S로, 끝 무음을 TAIL_KEEP_S로 줄인다. 바뀌었을 때만 다시 쓴다(여러 번 해도 같다) → (전 길이, 후 길이)."""
    import numpy as np
    import soundfile as sf

    a, sr = sf.read(str(path), dtype="float32", always_2d=True)
    a = a.mean(axis=1)
    before = len(a) / sr
    w = max(1, sr // 100)
    n = len(a) // w
    if n < 2:
        return before, before
    f = np.sqrt(np.mean(a[: n * w].reshape(-1, w) ** 2, axis=1) + 1e-12)
    loud = f > f.max() * 10 ** (-40 / 20)
    on = np.where(loud)[0]
    if not len(on):
        return before, before
    keep, fade = int(GAP_KEEP_S * sr), max(1, sr // 200)
    parts, cur, changed = [], 0, False
    i = on[0]
    while i <= on[-1]:  # 첫 소리와 끝 소리 사이의 무음 덩이
        if loud[i]:
            i += 1
            continue
        j = i
        while not loud[j]:
            j += 1
        if (j - i) * w > GAP_MAX_S * sr:
            s, e = i * w, j * w
            head = a[cur : s + keep // 2].copy()
            head[-fade:] *= np.linspace(1, 0, fade)
            parts.append(head)
            cur = e - (keep - keep // 2)
            nxt = a[cur : cur + fade]
            a[cur : cur + fade] = nxt * np.linspace(0, 1, len(nxt))
            changed = True
        i = j
    end = min(len(a), (on[-1] + 1) * w + int(TAIL_KEEP_S * sr))
    if end < len(a) - w:
        changed = True
    else:
        end = len(a)
    parts.append(a[cur:end].copy())
    if not changed:
        return before, before
    out = np.concatenate(parts)
    out[-fade:] *= np.linspace(1, 0, fade)
    sf.write(str(path), out, sr, subtype="PCM_16")
    return before, len(out) / sr


def _prebaked(text: str, path: Path):
    """미리 굽는 조각이면 다듬고, 그래도 길면 경고."""
    if text not in PREBAKED:
        return
    before, after = tighten(path)
    if after > LONG_CLIP_S:
        print(f"tts: 미리 굽는 조각이 김 {text!r} {after:.2f}초 (다듬기 전 {before:.2f}초) — 이 소리 뒤 대답이 그만큼 밀린다", flush=True)


def tighten_cached(texts: list[str], engine: str | None = None) -> list[tuple[str, float, float]]:
    """이미 캐시에 있는 미리 굽는 조각을 다듬는다 (이 다듬기 전에 구운 것). 켤 때 한 번 → [(글, 전, 후)]."""
    rows = []
    for t in texts:
        p = cache_path(t, engine)
        if p.exists():
            rows.append((t, *tighten(p)))
    long = [f"{t!r} {b:.2f}초" for t, _, b in rows if b > LONG_CLIP_S]
    cut = sum(a - b for _, a, b in rows)
    if cut > 0:
        print(f"tts: 미리 구운 조각 {len(rows)}개 다듬음, 무음 {cut:.2f}초 줄임", flush=True)
    if long:
        print(f"tts: {LONG_CLIP_S}초 넘는 미리 구운 조각 {len(long)}개 (이 소리 뒤 대답이 그만큼 밀린다): {', '.join(long)}", flush=True)
    return rows


# 흘려보내는 소리의 첫 조각 앞 무음을 이만큼까지 깎는다 (ms, 0이면 끔). 11/14 실측: Soniox 첫 조각은 256~341ms이고 그 앞 76~87ms가
# 무음이라, 폰에서 첫 소리가 그만큼 늦게 들렸다(reduce_silence 설정은 바뀌지 않음). 소리 시작 앞 TRIM_KEEP_MS는 남긴다 (첫 자음이 잘리지 않게)
TRIM_LEAD_MS = float(os.environ.get("VOICE_TTS_TRIM_LEAD_MS", 120))
TRIM_KEEP_MS = 20
TRIM_LEVEL = 328  # 16비트 크기 (−40dBFS) 넘으면 소리


def trim_lead(chunk: bytes, sr: int) -> bytes:
    """PCM16 첫 조각의 앞 무음을 깎는다. 조각 안에 소리가 없으면 그대로 (다음 조각을 기다리지 않는다)."""
    if not TRIM_LEAD_MS or len(chunk) < 4:
        return chunk
    import numpy as np

    a = np.frombuffer(chunk[: len(chunk) // 2 * 2], "<i2")
    loud = np.nonzero(np.abs(a.astype(np.int32)) > TRIM_LEVEL)[0]
    if not len(loud):
        return chunk
    cut = min(int(loud[0]) - int(sr * TRIM_KEEP_MS / 1000), int(sr * TRIM_LEAD_MS / 1000))
    return chunk[cut * 2 :] if cut > 0 else chunk


# 목소리 연결 뜨겁게 두기 (11/14): Soniox는 앞 요청 바로 뒤 첫 조각이 약 370ms인데 0.5초만 쉬어도 500~600ms다. 대답이 곧 올 때
# (받침말, 생각 소리를 낸 뒤) 짧은 "음." 요청을 HOT_EVERY_S마다 보내 두면 대답 첫 조각이 526 → 371ms (5판 중앙, voice/eval/tts_voice_first.py 판).
# 소리는 버린다. 회의 여럿이 연결 하나를 같이 쓰니 프로세스에 하나만 돈다
HOT_EVERY_S = float(os.environ.get("VOICE_TTS_HOT_EVERY_S", 0.3))
HOT_TEXT = "음."
HOT_MAX_MS = 6000
_hot = {"until": 0.0, "thread": None, "pings": 0}
_hot_lock = threading.Lock()


def keep_hot(ms: float, voice: str | None = None, engine: str | None = None) -> bool:
    """앞으로 ms 동안 목소리 연결을 뜨겁게 둔다 (스트리밍 엔진만). 이미 돌고 있으면 끝나는 때만 늘린다."""
    engine = engine or config.ENGINE
    if engine not in STREAMING or ms <= 0:
        return False
    with _hot_lock:
        _hot["until"] = max(_hot["until"], time.monotonic() + min(ms, HOT_MAX_MS) / 1000)
        t = _hot["thread"]
        if t is None or not t.is_alive():
            t = threading.Thread(target=_hot_loop, args=(engine, voice), daemon=True)
            _hot["thread"] = t
            t.start()
    return True


def _hot_loop(engine: str, voice: str | None):
    a = _adapter(engine)
    while time.monotonic() < _hot["until"]:
        try:
            for _ in a.stream(HOT_TEXT, voice) if voice else a.stream(HOT_TEXT):
                pass
            _hot["pings"] += 1
        except Exception:
            return  # 목소리가 안 되면 그만 (대답 쪽이 알아서 실패를 다룬다)
        time.sleep(HOT_EVERY_S)


# 지금 흘려보내며 만드는 문장 → 그때까지 받은 PCM16 조각. 에코 기준 소리(server.load_ref)가 다 만들어지길 기다리지 않고 쓴다
live: dict[str, tuple[int, list[bytes]]] = {}


def _wav_pcm(path: Path) -> tuple[int, bytes]:
    import numpy as np
    import soundfile as sf

    a, sr = sf.read(str(path), dtype="float32", always_2d=True)
    return sr, (np.clip(a.mean(axis=1), -1, 1) * 32767).astype("<i2").tobytes()


def stream(text: str, engine: str | None = None, voice: str | None = None):
    """(샘플레이트, PCM16 조각들). 캐시에 있으면 파일에서 한 번에, 없고 스트리밍 엔진이면 만들어지는 대로 흘리고 다 되면 캐시에 쓴다.
    스트리밍 엔진이 첫 조각 전에 실패하면 FALLBACK으로 만든 파일을 준다."""
    engine = engine or config.ENGINE
    forget_old()
    path = cache_path(text, engine, voice)
    if cached(text, path) or engine not in STREAMING:
        sr, pcm = _wav_pcm(synth(text, engine, voice))
        return sr, iter([pcm])
    a = _adapter(engine)
    try:
        it = a.stream(text, voice) if voice else a.stream(text)
        first = trim_lead(next(it), a.SR)
    except Exception as e:
        print(f"tts: {engine} 스트리밍 실패({e}) → {FALLBACK}", flush=True)
        sr, pcm = _wav_pcm(synth(text, FALLBACK))
        return sr, iter([pcm])

    def gen():
        chunks = [first]
        live[text] = (a.SR, chunks)
        try:
            yield first
            for b in it:
                chunks.append(b)
                yield b
            # 다 받았으면 캐시에 (다음부터는 파일에서, 에코 기준 소리도)
            with _locks_guard:
                lock = _locks.setdefault(str(path), threading.Lock())
            with lock:
                if not path.exists():
                    from .streaming import write_wav

                    path.parent.mkdir(parents=True, exist_ok=True)
                    tmp = path.with_suffix(".part.wav")
                    write_wav(iter(chunks), tmp, a.SR)
                    tidy(tmp, level=short(text))
                    _prebaked(text, tmp)
                    if too_short(text, tmp):  # 이번에 흘린 소리는 이미 나갔다. 캐시에만 안 남겨서 다음엔 새로 만든다
                        print(f"tts: 잘린 소리라 캐시에 안 씀 ({len(text)}자)", flush=True)
                        _set_aside(tmp)
                    else:
                        tmp.rename(path)
        finally:
            live.pop(text, None)

    return a.SR, gen()


# 베타 판(MEETY_EPHEMERAL=1): 미티가 한 말의 소리 캐시를 오래 두지 않는다. 미리 굽는 조각(PREBAKED)만 남기고
# MEETY_EPHEMERAL_TTS_HOURS(기본 24)시간 지난 wav를 지운다. 10분에 한 번, 소리를 만들 때 같이 훑는다
_last_forget = 0.0
# 팀이 고를 수 있는 목소리 (Soniox 한국어 화자). 음성 서버는 회의(start.voice)마다 이 가운데 하나로 읽는다
VOICES = [v.strip() for v in os.environ.get("MEETY_TTS_VOICES", "Jiwoo,Hyunwoo").split(",") if v.strip()]


def forget_old(now: float | None = None) -> int:
    global _last_forget
    now = now or time.time()
    if os.environ.get("MEETY_EPHEMERAL") != "1" or now - _last_forget < 600:
        return 0
    _last_forget = now
    keep = {cache_path(t, e).name for e in {config.ENGINE, FALLBACK} for t in PREBAKED}
    keep |= {cache_path(t, config.ENGINE, v).name for v in VOICES for t in PREBAKED}
    cut = now - float(os.environ.get("MEETY_EPHEMERAL_TTS_HOURS", 24)) * 3600
    n = 0
    for f in CACHE.glob("**/*.wav"):
        try:
            if f.name not in keep and f.stat().st_mtime < cut:
                f.unlink()
                n += 1
        except OSError:
            pass
    return n


def synth(text: str, engine: str | None = None, voice: str | None = None) -> Path:
    """text를 읽은 wav 경로. 같은 문장은 한 번만 만들고, 만드는 중이면 끝날 때까지 기다린다.
    클라우드 엔진(STREAMING)이 키가 없거나 실패하면 FALLBACK(Supertonic)으로 읽는다 — 회의는 소리 없이 멈추면 안 된다."""
    engine = engine or config.ENGINE
    if engine in STREAMING:
        try:
            return _synth(text, engine, voice)
        except Exception as e:  # 키 없음(streaming.NoKey)·네트워크·응답 꼴
            from . import qwen3

            if getattr(qwen3.PREFETCH, "on", False):
                raise  # 미리 굽기가 양보하느라 끊긴 것 — 대체 목소리로 굽지 않는다
            print(f"tts: {engine} 실패({e}) → {FALLBACK}", flush=True)
            return _synth(text, FALLBACK, None)
    return _synth(text, engine, voice)


def _synth(text: str, engine: str, voice: str | None) -> Path:
    path = cache_path(text, engine, voice)
    with _locks_guard:
        lock = _locks.setdefault(str(path), threading.Lock())
    with lock:
        if not cached(text, path):
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".part.wav")
            for _ in range(2):  # 잘렸으면 한 번 더 만든다
                _adapter(engine).synth(text, tmp, voice)
                tidy(tmp, level=short(text))
                _prebaked(text, tmp)
                if not too_short(text, tmp):
                    tmp.rename(path)
                    return path
                print(f"tts: {engine}가 잘린 소리를 만듦 ({len(text)}자)", flush=True)
            return _set_aside(tmp)  # 두 번 다 잘렸다: 이번엔 이걸 쓰되 캐시에는 두지 않는다
    return path


def warm(engine: str | None = None) -> bool:
    """회의 시작 때 목소리 연결을 미리 연다 (어댑터에 warm()이 있는 엔진만, 예: soniox). 실패해도 회의는 간다."""
    engine = engine or config.ENGINE
    a = _adapter(engine)
    if not hasattr(a, "warm"):
        return False
    try:
        a.warm()
        return True
    except Exception as e:
        print(f"tts: {engine} 미리 열기 실패({type(e).__name__}: {str(e)[:80]})", flush=True)
        return False


# 받아쓰기가 돌고 있으면 True (server.py가 segmenter.transcribing으로 바꿔 끼운다)
busy = lambda: False  # noqa: E731


def _polite(text: str, engine: str | None, voice: str | None = None):
    """미리 굽기는 급하지 않다: 받아쓰기가 도는 동안엔 기다렸다가(최대 20초) 한 문장씩.
    회의 시작 때 두뇌가 결정별 대사 60여 개를 보내는데, 한꺼번에 구우면 받아쓰기가 7~20초씩 밀렸다 (S7 단계 3)."""
    for _ in range(200):
        if not busy() and not live:  # 받아쓰기·지금 흘려보내는 대답에 양보 (스트리밍 작업자는 한 번에 한 문장)
            break
        time.sleep(0.1)
    if not cached(text, cache_path(text, engine, voice)):
        from . import qwen3

        qwen3.PREFETCH.on = True  # 스트리밍 작업자에겐 "미리 굽기"로 알린다(지금 말할 문장에 양보)
        try:
            synth(text, engine, voice)
        except Exception:
            pass  # 양보하느라 중간에 끊겼으면 다음에 말할 때 만든다
        finally:
            qwen3.PREFETCH.on = False
    time.sleep(0.05)  # 문장 사이 틈: 그 사이 받아쓰기가 끼어들 수 있게


def prefetch(texts: list[str], engine: str | None = None, voice: str | None = None) -> dict:
    """문장들을 뒤에서 미리 만든다. 이미 있는 건 건너뛴다. 받아쓰기에 양보한다."""
    todo = [t for t in texts if not cached(t, cache_path(t, engine, voice))]
    for t in todo:
        _prefetcher.submit(_polite, t, engine, voice)
    return {"queued": len(todo), "cached": len(texts) - len(todo)}


FIRST_WORDS = 4  # 첫 구는 어절 이만큼이면 문장이 안 끝나도 바로 합성 (두뇌가 다 쓰기 전에 첫 소리)
_END = re.compile(r"[.?!…。]+[\"')\]]*\s")
_COMMA = re.compile(r"[,，、]\s")


def split_ready(buf: str, first: bool, done: bool = False) -> tuple[list[str], str]:
    """글 조각을 받아 쌓인 buf에서 지금 합성할 구들을 떼어 낸다 → (구들, 남은 글).
    문장 끝(. ? ! …) 뒤에서 자른다. 첫 구만은 쉼표 뒤나 어절 FIRST_WORDS개가 차면 바로 — 첫 소리를 당기려고.
    뒤 구는 문장 단위로 (구를 잘게 자르면 억양이 끊긴다). done이면 남은 걸 다 내보낸다."""
    out = []
    while True:
        m = _END.search(buf)
        if first and not m:
            c = _COMMA.search(buf)
            words = buf.split()
            if c:
                m = c
            elif len(words) > FIRST_WORDS and buf[-1:].isspace() or len(words) > FIRST_WORDS + 1:
                cut = len(" ".join(words[:FIRST_WORDS])) + (len(buf) - len(buf.lstrip()))
                out.append(buf[:cut].strip())
                buf, first = buf[cut:].lstrip(), False
                continue
        if not m:
            break
        out.append(buf[: m.end()].strip())
        buf, first = buf[m.end() :], False
    if done and buf.strip():
        out.append(buf.strip())
        buf = ""
    return [x for x in out if x], buf
