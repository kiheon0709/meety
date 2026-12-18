"""여러 팀용 음성 서버 (실시간 서버화 2단계): 내부 열쇠, 받는 화면 주소, 회의별 지연 기록, 연결마다 지문."""

import asyncio
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from starlette.requests import Request

import server
import speakers


def req(path: str, headers: dict | None = None, query: str = "", method: str = "GET") -> Request:
    h = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    return Request({"type": "http", "method": method, "path": path, "headers": h, "query_string": query.encode()})


async def passed(_r):
    return "passed"


class InternalToken(unittest.TestCase):
    def run_mw(self, r):
        return asyncio.run(server.internal_token(r, passed))

    def test_no_token_configured_lets_all_through(self):
        with mock.patch.object(server, "INTERNAL_TOKEN", ""):
            self.assertEqual(self.run_mw(req("/tts")), "passed")
            self.assertTrue(server.token_ok(None))

    def test_token_required_when_configured(self):
        with mock.patch.object(server, "INTERNAL_TOKEN", "k1"):
            self.assertEqual(self.run_mw(req("/tts", method="POST")).status_code, 401)
            self.assertEqual(self.run_mw(req("/tts", {"x-voice-token": "nope"})).status_code, 401)
            self.assertEqual(self.run_mw(req("/tts", {"x-voice-token": "k1"})), "passed")
            self.assertEqual(self.run_mw(req("/samples/a.wav", query="token=k1")), "passed")
            # 살았는지 보기와 CORS 사전 확인은 열쇠 없이
            self.assertEqual(self.run_mw(req("/status")), "passed")
            self.assertEqual(self.run_mw(req("/tts", method="OPTIONS")), "passed")
            self.assertFalse(server.token_ok(None))
            self.assertTrue(server.token_ok("k1"))


class Origins(unittest.TestCase):
    def test_local_and_extra(self):
        with mock.patch.object(server, "EXTRA_ORIGINS", ["https://meety.app"]):
            self.assertTrue(server.local_origin(None))
            self.assertTrue(server.local_origin("http://localhost:3204"))
            self.assertTrue(server.local_origin("https://meety.app/"))
            self.assertFalse(server.local_origin("https://evil.example"))
        with mock.patch.object(server, "EXTRA_ORIGINS", []):
            self.assertFalse(server.local_origin("https://meety.app"))


class LatPerMeeting(unittest.TestCase):
    def test_two_meetings_do_not_mix(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(server, "LAT_DIR", Path(d)):
            a, b = server.lat_for("m-a"), server.lat_for("m-b")
            self.assertIsNot(a, b)
            self.assertIs(server.lat_for("m-a"), a)
            a.final(1, "가 회의 말", 100.0, 100.4)
            b.final(7, "나 회의 말", 100.0, 100.5)
            server.lat_tts("req", "m-a")  # 예전 함수 꼴도 회의를 받는다
            a.tts("first")
            a.tts("play")
            self.assertIsNone(a.turn)
            self.assertIsNotNone(b.turn)  # 다른 회의의 tts가 이 턴을 닫지 않았다
            b.close()
            rows = [json.loads(line) for f in Path(d).glob("latency-*.jsonl") for line in f.read_text().splitlines()]
            by = {r["meeting"]: r for r in rows}
            self.assertEqual(by["m-a"]["id"], 1)
            self.assertIsNotNone(by["m-a"]["두뇌"])
            self.assertEqual(by["m-b"]["id"], 7)
            self.assertIsNone(by["m-b"]["두뇌"])
        server._lats.pop("m-a", None)
        server._lats.pop("m-b", None)

    def test_default_has_no_meeting_key(self):
        self.assertIs(server.lat_for(None), server.lat_for(""))


class MemoryRegistry(unittest.TestCase):
    def test_memory_registry_never_writes(self):
        reg = speakers.Registry(None)
        v = np.ones(256, np.float32) / 16
        with mock.patch.object(speakers, "embed", return_value=v):
            secs = reg.enroll("기헌", np.zeros(speakers.SR * 2, np.float32))
            self.assertEqual(secs, 2.0)
            self.assertEqual(reg.identify(np.zeros(speakers.SR * 2, np.float32))[0], "기헌")
        reg.remove("기헌")
        self.assertEqual(reg.voices, {})
        self.assertIsNone(reg.path)


class ForgetInTeam(unittest.TestCase):
    """5번 백엔드가 팀에서 사람을 지우면 그 팀 진행 중 회의 연결의 지문에서만 뺀다 (POST /internal/forget)."""

    def tearDown(self):
        server._team_regs.clear()

    def reg(self, team: str, names: list[str]) -> speakers.Registry:
        r = speakers.Registry(None)
        r.voices = {n: np.ones(4, np.float32) for n in names}
        server._team_regs.setdefault(team, set()).add(r)
        return r

    def call(self, body: bytes, token: str | None = None):
        h = [(b"content-type", b"application/json")] + ([(b"x-voice-token", token.encode())] if token else [])
        sent = False

        async def receive():
            nonlocal sent
            if sent:
                return {"type": "http.disconnect"}
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}

        r = Request({"type": "http", "method": "POST", "path": "/internal/forget", "headers": h, "query_string": b""}, receive)

        async def handler(rq):
            return await server.internal_forget(rq)

        return asyncio.run(server.internal_token(r, handler))

    def test_only_that_team(self):
        a1, a2, b = self.reg("t-a", ["기헌", "준영"]), self.reg("t-a", ["기헌"]), self.reg("t-b", ["기헌"])
        self.assertEqual(server.forget_in_team("t-a", "기헌"), 2)
        self.assertEqual(list(a1.voices), ["준영"])
        self.assertEqual(a2.voices, {})
        self.assertEqual(list(b.voices), ["기헌"])  # 다른 팀은 그대로
        self.assertEqual(server.forget_in_team("t-a", "기헌"), 0)
        self.assertEqual(server.forget_in_team("없는팀", "기헌"), 0)

    def test_file_registry_untouched(self):
        before = dict(server.registry.voices)
        self.reg("t-a", ["기헌"])
        server.forget_in_team("t-a", "기헌")
        self.assertEqual(server.registry.voices, before)

    def test_endpoint_needs_token_and_fields(self):
        self.reg("t-a", ["기헌"])
        body = json.dumps({"teamId": "t-a", "memberId": "mb_1", "name": "기헌"}).encode()
        with mock.patch.object(server, "INTERNAL_TOKEN", "k1"):
            self.assertEqual(self.call(body).status_code, 401)
            self.assertEqual(self.call(body, "nope").status_code, 401)
            with self.assertRaises(server.HTTPException) as e:
                self.call(json.dumps({"teamId": "t-a"}).encode(), "k1")
            self.assertEqual(e.exception.status_code, 400)
            self.assertEqual(self.call(body, "k1"), {"removed": 1})
        self.assertEqual(server._team_regs["t-a"].pop().voices, {})


class Metrics(unittest.TestCase):
    def test_hops_from_lat_and_window(self):
        for q in server._hops.values():
            q.clear()
        with tempfile.TemporaryDirectory() as d, mock.patch.object(server, "LAT_DIR", Path(d)):
            for i, end_ms in enumerate([100, 200, 300, 400, 500]):
                server.lat_write({"id": i, "text": "말", "end": 0.0, "speech_end": end_ms / 1000, "final": end_ms / 1000 + 0.4})
        h = server.hop_summary()
        self.assertEqual(h["endpoint"], {"n": 5, "p50": 300, "p90": 500, "max": 500})
        self.assertEqual(h["stt_final"]["p50"], 400)
        self.assertNotIn("brain", h)  # 대답 없는 말은 두뇌 홉이 없다
        self.assertEqual(server.hop_summary(now=time.time() + server.METRICS_WINDOW_S + 1), {})  # 15분 지나면 빠진다

    def test_metrics_needs_token_health_does_not(self):
        with mock.patch.object(server, "INTERNAL_TOKEN", "k1"):
            self.assertEqual(asyncio.run(server.internal_token(req("/metrics"), passed)).status_code, 401)
            self.assertEqual(asyncio.run(server.internal_token(req("/health"), passed)), "passed")
        m = server.metrics()
        self.assertEqual(set(m), {"meetings", "uptime_s", "rss_mb", "hops", "soniox", "ident"})
        self.assertEqual(set(m["soniox"]), {"limit", "drop", "connect_fail", "reconnect", "empty", "refinal", "refinal_ok", "oneshot"})
        self.assertTrue(server.health()["ok"])


if __name__ == "__main__":
    unittest.main()
