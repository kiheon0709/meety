"""tts 캐시: 글자 수에 비해 너무 짧은(잘린) 소리는 캐시에 남기지 않고 다시 만든다 (11/9 측정: 80자 문장이 0.86초로 캐시돼 계속 잘려 나옴)."""

import sys
import tempfile
import types
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

import tts

SR = 24000
LONG = "이번 주 안에 서버 배포 순서를 정리해서 다들 볼 수 있게 공유드릴게요. 그다음에 로그인 화면을 같이 볼게요."


def tone(sec: float) -> np.ndarray:
    t = np.arange(int(SR * sec)) / SR
    return (0.3 * np.sin(2 * np.pi * 200 * t)).astype(np.float32)


class FakeEngine(types.ModuleType):
    """synth/stream 할 때마다 lengths에서 하나씩 꺼낸 길이(초)의 소리를 낸다."""

    SR = SR

    def __init__(self, lengths):
        super().__init__("tts.fake")
        self.lengths, self.calls = list(lengths), 0

    def voice(self):
        return "fake"

    def _next(self):
        self.calls += 1
        return tone(self.lengths.pop(0))

    def synth(self, text, out, voice=None):
        sf.write(str(out), self._next(), SR, subtype="PCM_16")
        return out

    def stream(self, text, voice=None):
        a = (self._next() * 32767).astype("<i2").tobytes()
        for i in range(0, len(a), 4800):
            yield a[i : i + 4800]


class CacheBase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self._cache, self._engines, self._streaming = tts.CACHE, tts.ENGINES, tts.STREAMING
        tts.CACHE = Path(self.dir.name)
        tts.ENGINES = self._engines + ("fake",)
        tts.STREAMING = self._streaming + ("fake",)

    def tearDown(self):
        tts.CACHE, tts.ENGINES, tts.STREAMING = self._cache, self._engines, self._streaming
        sys.modules.pop("tts.fake", None)
        self.dir.cleanup()

    def engine(self, lengths):
        e = FakeEngine(lengths)
        sys.modules["tts.fake"] = e
        return e


class CacheTest(CacheBase):
    def test_too_short(self):
        p = Path(self.dir.name) / "a.wav"
        sf.write(str(p), tone(0.86), SR)
        self.assertTrue(tts.too_short(LONG, p))  # 11/9 잘린 경우
        sf.write(str(p), tone(10), SR)
        self.assertFalse(tts.too_short(LONG, p))
        sf.write(str(p), tone(0.29), SR)
        self.assertFalse(tts.too_short("네?", p))  # 짧은 받침말은 짧아도 정상

    def test_synth_retries_and_caches_good(self):
        e = self.engine([0.8, 10])
        path = tts.synth(LONG, "fake")
        self.assertEqual(e.calls, 2)
        self.assertEqual(path, tts.cache_path(LONG, "fake"))
        self.assertGreater(sf.info(str(path)).duration, 5)

    def test_synth_twice_short_not_cached(self):
        e = self.engine([0.8, 0.8, 10])
        path = tts.synth(LONG, "fake")
        self.assertFalse(tts.cache_path(LONG, "fake").exists())
        self.assertTrue(path.exists())  # 이번엔 이거라도 쓴다
        tts.synth(LONG, "fake")
        self.assertEqual(e.calls, 3)
        self.assertTrue(tts.cache_path(LONG, "fake").exists())

    def test_stream_short_not_cached(self):
        e = self.engine([0.8, 10])
        sr, it = tts.stream(LONG, "fake")
        list(it)
        self.assertFalse(tts.cache_path(LONG, "fake").exists())
        sr, it = tts.stream(LONG, "fake")
        list(it)
        self.assertEqual(e.calls, 2)
        self.assertTrue(tts.cache_path(LONG, "fake").exists())

    def test_poisoned_cache_is_replaced(self):
        e = self.engine([10])
        bad = tts.cache_path(LONG, "fake")
        bad.parent.mkdir(parents=True, exist_ok=True)
        sf.write(str(bad), tone(0.86), SR)
        sr, it = tts.stream(LONG, "fake")
        list(it)
        self.assertEqual(e.calls, 1)
        self.assertGreater(sf.info(str(bad)).duration, 5)
        self.assertTrue((bad.parent / "short" / bad.name).exists())  # 지우지 않고 옮겨 둠


def gapped(*parts) -> np.ndarray:
    """("t", 초) 소리, ("s", 초) 무음을 이어 붙인다."""
    return np.concatenate([tone(x) if k == "t" else np.zeros(int(SR * x), np.float32) for k, x in parts])


class PrebakedTest(CacheBase):
    """미리 굽는 조각(맞장구·생각 소리·받침말)의 무음 다듬기 (11/10: 화면은 맞장구가 끝나야 대답을 튼다, Qwen3 "네, 네." 1.82초 중 쉼 1.1초)."""

    def dur(self, p):
        return sf.info(str(p)).duration

    def write(self, a):
        p = Path(self.dir.name) / "c.wav"
        sf.write(str(p), a, SR, subtype="PCM_16")
        return p

    def test_long_gap_shrinks_and_repeat_is_same(self):
        p = self.write(gapped(("t", 0.3), ("s", 1.1), ("t", 0.3)))
        before, after = tts.tighten(p)
        self.assertAlmostEqual(before, 1.7, places=2)
        self.assertAlmostEqual(after, 0.3 + tts.GAP_KEEP_S + 0.3, delta=0.03)
        self.assertEqual(tts.tighten(p), (after, after))  # 두 번째는 그대로

    def test_trailing_silence_cut(self):
        p = self.write(gapped(("t", 0.4), ("s", 0.6)))
        _, after = tts.tighten(p)
        self.assertAlmostEqual(after, 0.4 + tts.TAIL_KEEP_S, delta=0.02)

    def test_short_gap_kept(self):
        a = gapped(("t", 0.3), ("s", 0.2), ("t", 0.3))
        p = self.write(a)
        self.assertEqual(tts.tighten(p), (len(a) / SR, len(a) / SR))

    def test_synth_tightens_prebaked_only(self):
        e = self.engine([])
        e._next = lambda: gapped(("t", 0.3), ("s", 1.1), ("t", 0.3))
        self.assertIn("네, 네.", tts.PREBAKED)
        self.assertLess(self.dur(tts.synth("네, 네.", "fake")), 0.9)
        sr, it = tts.stream("음, 잠깐만요.", "fake")  # 스트리밍으로 구워 캐시에 쓸 때도
        list(it)
        self.assertLess(self.dur(tts.cache_path("음, 잠깐만요.", "fake")), 0.9)
        self.assertGreater(self.dur(tts.synth("네, 그건 다음 주에 다시 봐요.", "fake")), 1.5)  # 대답 문장의 쉼은 그대로

    def test_long_clip_warns_and_cached_are_tightened(self):
        import contextlib
        import io

        self.engine([])
        for t, a in (("네네", gapped(("t", 0.5))), ("네, 네.", gapped(("t", 0.3), ("s", 1.1), ("t", 0.3))), ("음", gapped(("t", 1.8)))):
            p = tts.cache_path(t, "fake")
            p.parent.mkdir(parents=True, exist_ok=True)
            sf.write(str(p), a, SR, subtype="PCM_16")  # 다듬기 전에 구운 캐시
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rows = tts.tighten_cached(["네네", "네, 네.", "음", "없는 말"], "fake")
        got = {t: round(b, 2) for t, _, b in rows}
        self.assertEqual(set(got), {"네네", "네, 네.", "음"})
        self.assertLess(got["네, 네."], 0.85)
        self.assertIn("넘는 미리 구운 조각 1개", out.getvalue())
        self.assertIn("'음' 1.80초", out.getvalue())


if __name__ == "__main__":
    unittest.main()


class TrimLead(unittest.TestCase):
    """11/14: 흘려보내는 첫 조각의 앞 무음(Soniox 76~87ms)을 깎되, 소리 앞 20ms는 남기고 120ms보다 많이는 안 깎는다."""

    def pcm(self, silence_ms: int, sr: int = 24000) -> bytes:
        s = np.zeros(int(sr * silence_ms / 1000), np.int16)
        v = (tone(0.2) * 32767).astype(np.int16)
        return np.concatenate([s, v]).tobytes()

    def test_trims_to_keep(self):
        out = tts.trim_lead(self.pcm(80), 24000)
        self.assertAlmostEqual((len(self.pcm(80)) - len(out)) / 48, 60, delta=1)  # 80 − 20ms

    def test_caps_and_silent_chunk(self):
        out = tts.trim_lead(self.pcm(400), 24000)
        self.assertAlmostEqual((len(self.pcm(400)) - len(out)) / 48, 120, delta=1)
        silent = np.zeros(4800, np.int16).tobytes()
        self.assertEqual(tts.trim_lead(silent, 24000), silent)
