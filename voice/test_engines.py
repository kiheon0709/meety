"""엔진 자리와 Soniox 목소리 어댑터 (가짜 서버로, 키·네트워크 없이)."""

import base64
import json
import os
import threading
import time
import unittest
from unittest import mock

import engines
import segmenter
from tts import soniox


class FakeTTS:
    """설정 → text_end → 소리 두 조각(base64) + audio_end + terminated. cancel이면 terminated만. 연결 수를 센다."""

    def __init__(self):
        self.conns = 0
        self.cancels = 0
        self.configs = []

    def handler(self, ws):
        self.conns += 1
        for m in ws:
            d = json.loads(m)
            if d.get("keep_alive"):
                continue
            sid = d.get("stream_id")
            if d.get("cancel"):
                self.cancels += 1
                ws.send(json.dumps({"terminated": True, "stream_id": sid}))
            elif "model" in d:
                self.configs.append(d)
            elif d.get("text_end"):
                if "오류" in d["text"]:
                    ws.send(json.dumps({"stream_id": sid, "error_code": 400, "error_type": "invalid_request", "error_message": "bad"}))
                    ws.send(json.dumps({"terminated": True, "stream_id": sid}))
                    continue
                for part in (b"\x01\x00" * 100, b"\x02\x00" * 50):
                    ws.send(json.dumps({"audio": base64.b64encode(part).decode(), "audio_end": False, "stream_id": sid}))
                    time.sleep(0.01)
                ws.send(json.dumps({"audio": "", "audio_end": True, "stream_id": sid}))
                ws.send(json.dumps({"terminated": True, "stream_id": sid}))


class SonioxTTS(unittest.TestCase):
    def setUp(self):
        from websockets.sync.server import serve

        self.fake = FakeTTS()
        self.srv = serve(self.fake.handler, "127.0.0.1", 0)
        self.th = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.th.start()
        port = self.srv.socket.getsockname()[1]
        self.patches = [mock.patch.object(soniox, "URL", f"ws://127.0.0.1:{port}"), mock.patch.dict(os.environ, {"SONIOX_API_KEY": "k"})]
        for p in self.patches:
            p.start()
        soniox._conn = soniox._Conn()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        if soniox._conn.ws:
            soniox._conn.ws.close()
        self.srv.shutdown()
        self.th.join(5)

    def test_one_connection_many_sentences(self):
        soniox.warm()
        for t in ["네, 잠깐만요.", "기록 좀 볼게요.", "좋아요."]:
            pcm = b"".join(soniox.stream(t))
            self.assertEqual(len(pcm), 300)
        self.assertEqual(self.fake.conns, 1)  # 미리 연 연결 하나로
        c = self.fake.configs[0]
        self.assertEqual((c["language"], c["audio_format"], c["sample_rate"], c["model"]), ("ko", "pcm_s16le", 24000, soniox.MODEL))
        self.assertEqual(len({c["stream_id"] for c in self.fake.configs}), 3)

    def test_error_raises_and_stop_cancels(self):
        with self.assertRaises(RuntimeError):
            list(soniox.stream("오류 나는 문장"))
        it = soniox.stream("중간에 끊기")
        next(it)
        it.close()  # 끼어들기: 남은 소리는 버리고 cancel
        time.sleep(0.2)
        self.assertEqual(self.fake.cancels, 1)


class SonioxTTSStall(unittest.TestCase):
    """11/13 23:32: 음성 서버 하나에서 /tts/stream이 끝없이 기다렸다 (/status는 응답, 재시작으로 풀림).
    첫 연결은 Soniox가 멎은 것처럼 한다: stuck="read"면 소켓 읽기를 멈추고(보내기가 커널 버퍼에서 막힘),
    stuck="mute"면 받기만 하고 답하지 않는다. 다음 연결부터는 FakeTTS처럼 답한다."""

    def setUp(self):
        import asyncio

        from websockets.asyncio.server import serve

        self.conns = 0
        self.stuck = "read"
        self.loop = asyncio.new_event_loop()
        ready = threading.Event()

        async def handler(ws):
            self.conns += 1
            if self.conns == 1:
                if self.stuck == "read":
                    ws.transport.pause_reading()
                    await asyncio.sleep(30)
                async for _ in ws:
                    pass
                return
            async for m in ws:
                d = json.loads(m)
                if d.get("text_end"):
                    sid = d["stream_id"]
                    await ws.send(json.dumps({"audio": base64.b64encode(b"\x01\x00" * 100).decode(), "stream_id": sid}))
                    await ws.send(json.dumps({"terminated": True, "stream_id": sid}))

        async def run():
            self.srv = await serve(handler, "127.0.0.1", 0, max_size=None)
            self.port = self.srv.sockets[0].getsockname()[1]
            ready.set()
            await self.srv.serve_forever()

        self.th = threading.Thread(target=self.loop.run_until_complete, args=(run(),), daemon=True)
        self.th.start()
        ready.wait(5)
        self.patches = [
            mock.patch.object(soniox, "URL", f"ws://127.0.0.1:{self.port}"),
            mock.patch.dict(os.environ, {"SONIOX_API_KEY": "k"}),
            mock.patch.object(soniox, "FIRST_TIMEOUT_S", 0.5),
        ]
        for p in self.patches:
            p.start()
        soniox._conn = soniox._Conn()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.loop.call_soon_threadsafe(self.srv.close)

    def speak(self, text: str, limit: float):
        """다른 실에서 문장 하나: (끝났나, 결과 또는 예외)."""
        out = []

        def go():
            try:
                out.append(b"".join(soniox.stream(text)))
            except Exception as e:
                out.append(e)

        th = threading.Thread(target=go, daemon=True)
        th.start()
        th.join(limit)
        return (not th.is_alive()), (out[0] if out else None)

    def test_blocked_send_times_out_and_next_sentence_uses_new_connection(self):
        # 보내기가 막힌다 (Soniox가 소켓을 안 읽음). 실제 문장은 짧으니 커널 버퍼를 빨리 채우려고 긴 글을 보낸다 (압축이 안 되게 무작위)
        soniox.warm()
        ended, got = self.speak(base64.b64encode(os.urandom(3_000_000)).decode(), 6.0)
        self.assertTrue(ended, "막힌 보내기가 시간 넘김 없이 끝없이 기다림")
        self.assertIsInstance(got, Exception)
        ended, got = self.speak("다음 문장", 3.0)  # 막힌 연결의 잠금을 기다리지 않고 새 연결로
        self.assertTrue(ended, "다음 문장이 막힌 연결 뒤에서 끝없이 기다림")
        self.assertEqual(got, b"\x01\x00" * 100)
        self.assertEqual(self.conns, 2)

    def test_silent_connection_is_dropped(self):
        # 답이 없는 연결(첫 조각 시간 초과)은 버린다: 다음 문장이 같은 죽은 연결에서 또 시간 초과로 기다리지 않게
        self.stuck = "mute"
        soniox.warm()
        ended, got = self.speak("첫 문장", 3.0)
        self.assertTrue(ended)
        self.assertIsInstance(got, RuntimeError)
        ended, got = self.speak("다음 문장", 3.0)
        self.assertEqual(got, b"\x01\x00" * 100)
        self.assertEqual(self.conns, 2)


class Engines(unittest.TestCase):
    def test_current_and_mac_only_warning(self):
        cur = engines.current("soniox", 0.8, 500)
        self.assertEqual(cur["stt"]["where"], "api")
        self.assertEqual(cur["turn"]["threshold"], 0.8)
        with mock.patch.object(engines, "MAC", False), mock.patch("tts.config.ENGINE", "qwen3"):
            self.assertTrue(any("맥 전용" in w for w in engines.check("whisper")))
        with mock.patch("tts.config.ENGINE", "soniox"):
            self.assertTrue(engines.current("soniox", 0.8, 500)["tts"]["prewarm"])

    def test_no_whisper_returns_empty(self):
        import numpy as np

        with mock.patch.object(segmenter, "mlx_whisper", None):
            self.assertEqual(segmenter._transcribe(np.zeros(16000, np.float32), None), "")


if __name__ == "__main__":
    unittest.main()
