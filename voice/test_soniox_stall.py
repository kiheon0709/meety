"""Soniox 멎음 견디기 (SonioxStream) — 가짜 Soniox로. 메인 루프는 안 막히고, 멎으면 다시 붙어 버퍼 소리를 다시 보낸다."""

import asyncio
import json
import os
import time
import unittest
from unittest import mock

import numpy as np
import websockets

import stt_soniox
from segmenter import FRAME, SR, Segmenter


class RealtimeSoniox:
    """진짜처럼 소리를 실시간 1배로 처리한다: <fin>은 연결한 뒤 받은 소리 길이만큼 지나야 온다. 첫 연결은 finalize에 답하지 않는다."""

    def __init__(self):
        self.conns = 0

    async def handler(self, ws):
        self.conns += 1
        n = self.conns
        t0 = time.monotonic()
        got = 0
        await ws.recv()
        async for m in ws:
            if isinstance(m, bytes):
                got += len(m)
            elif m == "":
                return
            elif json.loads(m).get("type") == "finalize" and n > 1:
                ready = t0 + got / 32000
                await asyncio.sleep(max(0, ready - time.monotonic()))
                await ws.send(json.dumps({"tokens": [{"text": f"받음{got}", "is_final": True}, {"text": "<fin>", "is_final": True}]}))


class PacedSoniox:
    """11/14 실제 Soniox처럼: 받은 소리를 연결 뒤로 실시간 1배로만 처리한다 (밀린 소리를 거의 못 따라잡음, 실측 1.0~1.3배).
    <fin>은 그 finalize 앞까지 받은 소리를 다 처리한 뒤에 온다. miss에 든 (연결 번호, finalize 순번)은 답하지 않는다."""

    def __init__(self, miss=()):
        self.conns = 0
        self.got: list[int] = []
        self.miss = set(miss)

    async def handler(self, ws):
        self.conns += 1
        n = self.conns
        self.got.append(0)
        await ws.recv()
        proc = time.monotonic()  # 이때까지 받은 소리를 다 처리하는 때
        k = 0
        async for m in ws:
            if isinstance(m, bytes):
                self.got[n - 1] += len(m)
                proc = max(proc, time.monotonic()) + len(m) / 32000
            elif m == "":
                return
            elif json.loads(m).get("type") == "finalize":
                k += 1
                if (n, k) in self.miss:
                    continue
                proc = max(proc, time.monotonic()) + 0.05

                async def fin(at=proc, got=self.got[n - 1]):
                    await asyncio.sleep(max(0.0, at - time.monotonic()))
                    try:
                        await ws.send(json.dumps({"tokens": [{"text": f"받음{got}", "is_final": True}, {"text": "<fin>", "is_final": True}]}))
                    except Exception:
                        pass

                asyncio.create_task(fin())


class FakeSoniox:
    """연결마다 받은 바이트를 세고, finalize가 오면 "받음{바이트}" + <fin>. ignore_fin에 든 연결 번호는 finalize에 답하지 않는다."""

    def __init__(self, ignore_fin=()):
        self.conns = 0
        self.got: list[int] = []
        self.ignore_fin = set(ignore_fin)
        self.starts: list[dict] = []
        self.agent: list[dict] = []
        self.finalizes = 0

    async def handler(self, ws):
        self.conns += 1
        n = self.conns
        self.got.append(0)
        self.starts.append(json.loads(await ws.recv()))  # 시작 메시지
        async for m in ws:
            if isinstance(m, bytes):
                self.got[n - 1] += len(m)
            elif m != "" and json.loads(m).get("type") == "agent_text":
                self.agent.append(json.loads(m))
            elif m == "":
                await ws.send(json.dumps({"tokens": [], "finished": True}))
                return
            elif json.loads(m).get("type") == "finalize" and n not in self.ignore_fin:
                self.finalizes += 1
                await ws.send(json.dumps({"tokens": [{"text": f"받음{self.got[n - 1]}", "is_final": True}, {"text": "<fin>", "is_final": True}]}))


class StallBase(unittest.IsolatedAsyncioTestCase):
    async def serve(self, fake: FakeSoniox):
        self.fake = fake
        self.srv = await websockets.serve(fake.handler, "127.0.0.1", 0)
        port = self.srv.sockets[0].getsockname()[1]
        self.patches = [
            mock.patch.object(stt_soniox, "URL", f"ws://127.0.0.1:{port}"),
            mock.patch.dict(os.environ, {"SONIOX_API_KEY": "k"}),
            mock.patch.object(stt_soniox, "FINAL_WAIT_S", 0.3),
            mock.patch.object(stt_soniox, "SEND_TIMEOUT_S", 0.2),
            mock.patch.object(stt_soniox, "RECOVER_S", 3.0),
            mock.patch.object(stt_soniox, "DOWN_NOTICE_S", 0.05),
        ]
        for p in self.patches:
            p.start()

    async def asyncTearDown(self):
        for p in getattr(self, "patches", []):
            p.stop()
        if hasattr(self, "srv"):
            self.srv.close()

    async def feed(self, s, seconds: float, step=0.064):
        for _ in range(int(seconds / step)):
            s.push(b"\x00\x00" * int(SR * step))
            await asyncio.sleep(0.002)


class Stall(StallBase):
    async def test_normal_final(self):
        await self.serve(FakeSoniox())
        s = stt_soniox.SonioxStream([], clock=5.0)
        self.assertTrue(await s.start())
        await self.feed(s, 1.0)
        await asyncio.sleep(0.1)
        text = await s.final_text(5.2, 5.8)
        self.assertTrue(text.startswith("받음"))
        self.assertGreaterEqual(s.done, 5.8)
        await s.close()

    async def test_v6_agent_text(self):
        await self.serve(FakeSoniox())
        with mock.patch.object(stt_soniox, "AGENT_TEXT", True), mock.patch.object(stt_soniox, "MODEL", "stt-rt-v6"):
            s = stt_soniox.SonioxStream([], clock=0.0)
            await s.start()
            s.agent_text("잠깐만요, 그건 지난번에 정했어요.")
            s.agent_text("", end=True)
            s.agent_text("")  # 빈 글은 안 보냄
            await asyncio.sleep(0.1)
            self.assertEqual(self.fake.starts[0]["model"], "stt-rt-v6")
            self.assertTrue(self.fake.starts[0]["enable_agent_text_input"])
            self.assertEqual(self.fake.agent, [{"type": "agent_text", "text": "잠깐만요, 그건 지난번에 정했어요."}, {"type": "agent_text", "text": "", "end_of_segment": True}])
            await s.close()
        self.assertEqual(stt_soniox.MODEL, "stt-rt-v6")  # 기본값

    def test_agent_text_off_by_default(self):
        # 11/10: 켜면 v6가 사람 마디를 통째로 버렸다 (통합 측정 A 11마디 중 2마디). 켤 때만 SONIOX_AGENT_TEXT=1
        if "SONIOX_AGENT_TEXT" not in os.environ:
            self.assertFalse(stt_soniox.AGENT_TEXT)

    async def test_refinal_resends_segment_on_new_connection_without_agent_text(self):
        # 빈 final이 나온 구간을 새 연결(agent_text 없이)로 다시 보내 받아쓴다. 지금 연결은 그대로
        await self.serve(FakeSoniox())
        with mock.patch.object(stt_soniox, "AGENT_TEXT", True):
            s = stt_soniox.SonioxStream([], clock=0.0)
            await s.start()
            await self.feed(s, 2.0)
            before = stt_soniox.STATS["refinal_ok"]
            text = await s.refinal(0.5, 1.5)
            self.assertTrue(text.startswith("받음"))
            got = int(text[2:])
            self.assertAlmostEqual(got / 32000, 1.4, delta=0.1)  # 0.3~1.7초 (앞뒤 0.2초)
            self.assertEqual(self.fake.conns, 2)
            self.assertTrue(self.fake.starts[0].get("enable_agent_text_input"))
            self.assertNotIn("enable_agent_text_input", self.fake.starts[1])
            self.assertTrue(s.ok)  # 회의 연결은 살아 있다
            self.assertEqual(stt_soniox.STATS["refinal_ok"] - before, 1)
            self.assertEqual(await s.refinal(0.5, 0.55), "")  # 앞뒤를 붙여도 0.5초보다 짧으면 안 한다
            await s.close()

    async def test_send_blocked_reconnects_and_resends_from_last_final(self):
        await self.serve(FakeSoniox())
        s = stt_soniox.SonioxStream([], clock=0.0)
        states = []
        s.on_state = states.append
        await s.start()
        await self.feed(s, 0.5)
        await asyncio.sleep(0.1)
        self.assertTrue((await s.final_text(0.1, 0.4)).startswith("받음"))
        first = s.conn

        async def hang(*a, **k):
            await asyncio.sleep(3600)

        first.ws.send = hang  # Soniox가 소리를 안 받는다 (보내기가 막힘)
        stt_soniox.DOWN_NOTICE_S = 0  # 멎자마자 화면에 알린다 (patch가 끝에 되돌림)
        t = time.monotonic()
        await self.feed(s, 1.0)  # 메인 루프 쪽 push는 막히지 않는다
        self.assertLess(time.monotonic() - t, 0.5)
        text = await s.final_text(0.6, 1.3)
        self.assertIsNot(s.conn, first)
        self.assertGreaterEqual(s.reconnects, 1)
        # 새 연결은 앞 확정(0.4초) 뒤부터 이 마디 끝(1.3초)까지 다시 받았다: 0.9초 = 28800바이트 이상
        self.assertGreaterEqual(int(text.removeprefix("받음")), int(0.85 * 32000))
        self.assertEqual(states, ["down", "up"])
        await s.close()

    async def test_fin_never_comes_retries_on_new_connection(self):
        await self.serve(FakeSoniox(ignore_fin={1}))
        stt_soniox.DOWN_NOTICE_S = 5.0
        s = stt_soniox.SonioxStream([], clock=0.0)
        states = []
        s.on_state = states.append
        await s.start()
        await self.feed(s, 0.8)
        await asyncio.sleep(0.1)
        text = await s.final_text(0.1, 0.7)
        self.assertTrue(text and text.startswith("받음"))
        # 두 번째 연결은 지금 소리부터(밀린 소리를 다시 안 보냄), 이 마디는 세 번째 연결로 따로 한 번에 보내 받음
        self.assertEqual(self.fake.conns, 3)
        self.assertEqual(states, [])  # 금방 다시 붙으면(DOWN_NOTICE_S 안) 화면에 안 알린다
        self.assertLess(self.fake.got[1], int(0.1 * 32000))
        self.assertGreaterEqual(self.fake.got[2], int(0.65 * 32000))  # 마디 처음부터
        await s.close()

    async def test_replay_waits_for_catchup_instead_of_looping(self):
        # 11/10 실측 고리: 다시 붙어 몇 초를 한꺼번에 보내면 <fin>이 늦게 와서 또 끊고 붙었다
        self.fake_rt = RealtimeSoniox()
        self.srv = await websockets.serve(self.fake_rt.handler, "127.0.0.1", 0)
        port = self.srv.sockets[0].getsockname()[1]
        self.patches = [
            mock.patch.object(stt_soniox, "URL", f"ws://127.0.0.1:{port}"),
            mock.patch.dict(os.environ, {"SONIOX_API_KEY": "k"}),
            mock.patch.object(stt_soniox, "FINAL_WAIT_S", 0.3),
            mock.patch.object(stt_soniox, "RECOVER_S", 3.0),
        ]
        for p in self.patches:
            p.start()
        s = stt_soniox.SonioxStream([], clock=0.0)
        await s.start()
        s.push(b"\x00\x00" * int(SR * 1.5))  # 1.5초가 한꺼번에 (첫 연결은 확정을 안 줌)
        await asyncio.sleep(0.05)
        text = await s.final_text(0.2, 1.4)
        self.assertTrue(text and text.startswith("받음"))
        # 두 번째 연결(지금 소리부터)은 그대로 두고, 이 마디만 세 번째 연결로 따로 보내 따라잡을 때까지 기다려 받음 (네 번째로 안 감)
        self.assertEqual(self.fake_rt.conns, 3)
        await s.close()

    async def test_replay_is_bounded_even_for_pending_segment(self):
        # 기다리는 마디가 길어도 더 앞으로 다시 보내지 않는다 (다시 보낸 만큼 연결이 계속 늦어 11/13 고리가 됐다)
        s = stt_soniox.SonioxStream([], clock=0.0)
        s.push(b"\x00\x00" * SR * 10)  # 10초
        s.conn = None
        with mock.patch.object(stt_soniox.SonioxSTT, "connect", mock.AsyncMock()):
            s.pending_t0 = 5.0
            await s._connect()
            self.assertAlmostEqual(s.cursor, 10.0, places=2)  # 기본: 다시 보내지 않음
            with mock.patch.object(stt_soniox, "MAX_REPLAY_S", 2.0):
                await s._connect()
                self.assertAlmostEqual(s.cursor, 8.0, places=2)  # 최근 2초만

    async def test_one_missed_fin_does_not_grow_replay(self):
        # 11/13 23:03 실측 고리: <fin> 하나를 놓친 뒤 다시 보내는 소리가 7.7 → 16.5 → 31.7 → 52.7 → 95.5초로 불고 약 90초 받아쓰기가 멎었다.
        # Soniox는 밀린 소리를 실시간 1배 남짓으로만 처리해서, 다시 보낸 만큼 그 연결이 계속 늦는다 → 다음 <fin>도 늦어 또 다시 붙는다
        await self.serve(PacedSoniox(miss={(1, 2)}))
        s = stt_soniox.SonioxStream([], clock=0.0)
        replays = []
        up = s._up
        s._up = lambda: (replays.append(s.end - s.cursor), up())
        await s.start()
        t_start = time.monotonic()
        clock, seg_t0, step = 0.0, 0.0, 1024 / SR
        done = []

        async def fin(t0, t1):
            asked = time.monotonic()
            text = await s.final_text(t0, t1)
            done.append((t0, text, time.monotonic() - asked))

        tasks = []
        while clock < 7.0:  # 1초 말 + 0.4초 쉼, 말 끝 0.1초 뒤 확정 (서버처럼 기다리지 않고 task로)
            s.push(b"\x00\x00" * 1024)
            clock += step
            if clock >= seg_t0 + 1.1:
                tasks.append(asyncio.create_task(fin(seg_t0, seg_t0 + 1.0)))
                seg_t0 += 1.4
            await asyncio.sleep(max(0.0, t_start + clock - time.monotonic()))
        await asyncio.wait_for(asyncio.gather(*tasks), 10)
        self.assertGreaterEqual(s.reconnects, 1)
        self.assertLessEqual(s.reconnects, 1, f"다시 붙기 고리: 다시 보낸 소리 {[round(r, 1) for r in replays]}")
        self.assertTrue(all(r <= 0.5 for r in replays), replays)
        self.assertTrue(all(text for _, text, _ in done), done)  # 놓친 마디도 글을 받는다
        late = [round(w, 2) for t0, _, w in sorted(done) if t0 >= 4.0]
        self.assertTrue(late and max(late) < 0.6, f"뒤 마디 확정이 밀림 {late}")  # 다시 붙은 뒤 연결이 늦지 않다
        await s.close()

    async def test_reconnect_mid_segment_does_not_repeat_into_next(self):
        # 마디 중간에 다시 붙으면 새 연결이 그 마디 뒷부분을 받는다. 그 마디는 따로 받아쓰니, 새 연결의 그 글자가 다음 마디 앞에 붙으면 안 된다
        # (11/14 실제 Soniox: 다음 마디가 '그게 얼마였지? 음, 글쎄요…'를 한 번 더 냈다)
        class Delta(FakeSoniox):
            """finalize마다 앞 finalize 뒤로 받은 바이트만 "받음{바이트}"."""

            async def handler(self, ws):
                self.conns += 1
                n, got, last = self.conns, 0, 0
                self.got.append(0)
                await ws.recv()
                async for m in ws:
                    if isinstance(m, bytes):
                        got += len(m)
                    elif m == "":
                        return
                    elif json.loads(m).get("type") == "finalize":
                        await ws.send(json.dumps({"tokens": [{"text": f"받음{got - last}", "is_final": True}, {"text": "<fin>", "is_final": True}]}))
                        last = got

        await self.serve(Delta())
        s = stt_soniox.SonioxStream([], clock=0.0)
        await s.start()
        await self.feed(s, 2.0)
        await asyncio.sleep(0.1)
        self.assertTrue((await s.final_text(0.0, 2.0)).startswith("받음"))
        await self.feed(s, 0.7)
        s._drop("시험")  # 2.7초쯤 끊김 (<fin>을 놓친 것과 같음)
        await asyncio.sleep(0.2)
        await self.feed(s, 1.3)
        await asyncio.sleep(0.1)
        mid = await s.final_text(2.0, 4.0)  # 앞부분을 새 연결이 못 받음 → 따로
        self.assertGreaterEqual(int(mid.removeprefix("받음")), int(1.9 * 32000))
        await self.feed(s, 2.0)
        await asyncio.sleep(0.1)
        nxt = await s.final_text(4.0, 6.0)
        self.assertLess(int(nxt.removeprefix("받음")), int(2.2 * 32000), "앞 마디 뒷부분이 다음 마디에 붙음")
        self.assertEqual(self.fake.conns, 3)
        await s.close()

    async def test_limit_exceeded_backs_off(self):
        # 계정 한도 오류면 바로 다시 붙지 않고 LIMIT_BACKOFF_S를 쉰다 (분당 요청 한도 폭주 막기)
        class Limited(FakeSoniox):
            async def handler(self, ws):
                self.conns += 1
                await ws.recv()
                await ws.send(json.dumps({"error_code": 429, "error_type": "limit_exceeded", "error_message": "Concurrent requests limit"}))
                await asyncio.sleep(5)

        await self.serve(Limited())
        with mock.patch.object(stt_soniox, "LIMIT_BACKOFF_S", 0.6):
            s = stt_soniox.SonioxStream([], clock=0.0)
            await s.start()
            await asyncio.sleep(1.0)
            self.assertLessEqual(self.fake.conns, 2)  # 0.5초마다 붙었으면 3번 넘게
            await s.close()

    async def test_limit_tells_screen_at_once_and_backs_off_longer(self):
        # 한도는 DOWN_NOTICE_S를 기다리지 않고 바로 알린다 (reason limit). 거듭 걸리면 쉬는 시간이 늘어난다
        class Limited(FakeSoniox):
            async def handler(self, ws):
                self.conns += 1
                await ws.recv()
                await ws.send(json.dumps({"error_code": 429, "error_type": "limit_exceeded", "error_message": "Requests per minute limit"}))
                await asyncio.sleep(5)

        await self.serve(Limited())
        states = []
        before = stt_soniox.STATS["limit"]
        with mock.patch.object(stt_soniox, "LIMIT_BACKOFF_S", 0.2), mock.patch.object(stt_soniox, "DOWN_NOTICE_S", 10.0), mock.patch.object(stt_soniox.random, "uniform", return_value=1.0):
            s = stt_soniox.SonioxStream([], clock=0.0)
            s.on_state = lambda *a: states.append(a)
            await s.start()
            for _ in range(19):  # 1.2초 실제 속도로. 소리가 계속 와야 끊김을 바로 본다
                s.push(b"\x00\x00" * 1024)
                await asyncio.sleep(0.064)
            # 끊김을 바로 본다. 0.2 + 0.4 쉬고 세 번째 연결(0.7초쯤), 네 번째는 0.8 더 쉰 뒤(1.5초쯤)
            self.assertEqual(states, [("down", "limit")])  # 붙었다 바로 한도 오류인 연결에 "up"을 내지 않는다
            self.assertEqual(self.fake.conns, 3)
            self.assertEqual(s.limit_hits, 3)
            self.assertGreaterEqual(stt_soniox.STATS["limit"] - before, 3)
            await s.close()

    async def test_limit_lifts_then_up(self):
        # 한도가 풀려 2초 넘게 보내지면 그때 up, 쉬는 시간도 처음으로
        class OnceLimited(FakeSoniox):
            async def handler(self, ws):
                if self.conns == 0:
                    self.conns += 1
                    self.got.append(0)
                    self.starts.append({})
                    await ws.recv()
                    await ws.send(json.dumps({"error_code": 429, "error_type": "limit_exceeded", "error_message": "Concurrent requests limit"}))
                    await asyncio.sleep(5)
                    return
                await super().handler(ws)

        await self.serve(OnceLimited())
        states = []
        with mock.patch.object(stt_soniox, "LIMIT_BACKOFF_S", 0.2), mock.patch.object(stt_soniox.random, "uniform", return_value=1.0):
            s = stt_soniox.SonioxStream([], clock=0.0)
            s.on_state = lambda *a: states.append(a)
            await s.start()
            for _ in range(30):  # 실시간으로 3초 (다시 붙은 뒤 소리부터 보낸다)
                s.push(b"\x00\x00" * 1600)
                await asyncio.sleep(0.1)
            await asyncio.sleep(0.3)
            self.assertEqual(states, [("down", "limit"), ("up",)])
            self.assertEqual(s.limit_hits, 0)
            await s.close()

    async def test_gives_up_after_recover_window(self):
        await self.serve(FakeSoniox(ignore_fin={1, 2, 3, 4, 5, 6}))
        with mock.patch.object(stt_soniox, "RECOVER_S", 0.4):
            s = stt_soniox.SonioxStream([], clock=0.0)
            await s.start()
            await self.feed(s, 0.5)
            t = time.monotonic()
            self.assertIsNone(await s.final_text(0.1, 0.4))  # → 서버가 whisper로
            self.assertLess(time.monotonic() - t, 2.5)
            self.assertGreaterEqual(s.done, 0.4)  # 다시 붙어도 이 마디는 건너뛴다
            await s.close()

    async def test_first_connect_fails(self):
        with mock.patch.object(stt_soniox, "URL", "ws://127.0.0.1:9"), mock.patch.dict(os.environ, {"SONIOX_API_KEY": "k"}):
            s = stt_soniox.SonioxStream([], clock=0.0, connect_timeout=0.3)
            self.assertFalse(await s.start())
            await s.close()

    async def test_ring_is_capped(self):
        with mock.patch.object(stt_soniox, "RING_S", 1.0):
            s = stt_soniox.SonioxStream([], clock=10.0)
            for _ in range(50):
                s.push(b"\x00\x00" * 1024)
            self.assertLessEqual(len(s.ring), 32000)
            self.assertAlmostEqual(s.end, 10.0 + 50 * 1024 / SR, places=3)
            self.assertGreaterEqual(s.done, s.base)


class EarlyFinal(StallBase):
    """미리 확정 (11/10 5차): 말이 멎은 지 0.1초면 finalize를 먼저. 같은 쉼에서 말이 끝나면 그 <fin>을 쓰고, 이어지면 다음 확정이 앞 칸까지 가져간다."""

    async def test_early_fin_is_used_without_second_finalize(self):
        await self.serve(FakeSoniox())
        s = stt_soniox.SonioxStream([], clock=5.0)
        self.assertTrue(await s.start())
        await self.feed(s, 1.0)
        await asyncio.sleep(0.05)
        self.assertTrue(await s.early_final(s.cursor, quiet=5.9))
        text = await s.final_text(5.0, 6.0, quiet=5.9)
        self.assertTrue(text.startswith("받음"), text)
        self.assertEqual(self.fake.finalizes, 1)  # 말 끝에서 또 보내지 않았다
        await s.close()

    async def test_speech_continues_after_early_fin(self):
        await self.serve(FakeSoniox())
        s = stt_soniox.SonioxStream([], clock=5.0)
        self.assertTrue(await s.start())
        await self.feed(s, 0.6)
        await asyncio.sleep(0.05)
        self.assertTrue(await s.early_final(s.cursor, quiet=5.5))
        await asyncio.sleep(0.1)
        first, _ = s.window()
        self.assertTrue(first.startswith("받음"))  # 앞 칸 글자가 partial에서 사라지지 않는다
        with mock.patch.object(stt_soniox, "EARLY_GAP_S", 0.0):
            await self.feed(s, 0.6)  # 말이 이어짐
            await asyncio.sleep(0.05)
            text = await s.final_text(5.0, 6.2, quiet=6.1)  # 다른 쉼에서 끝남
        self.assertEqual(self.fake.finalizes, 2)
        self.assertEqual(text.count("받음"), 2, text)  # 미리 확정한 앞부분 + 뒷부분이 한 마디로
        self.assertEqual(s.window()[0], "")
        await s.close()

    async def test_early_fin_spacing(self):
        await self.serve(FakeSoniox())
        s = stt_soniox.SonioxStream([], clock=0.0)
        self.assertTrue(await s.start())
        await self.feed(s, 0.5)
        await asyncio.sleep(0.05)
        self.assertTrue(await s.early_final(s.cursor, quiet=0.4))
        await self.feed(s, 0.3)
        self.assertFalse(await s.early_final(s.cursor, quiet=0.7))  # EARLY_GAP_S(1초) 안: 안 보낸다
        self.assertFalse(await s.early_final(s.end + 1.0, quiet=0.8))  # 아직 안 보낸 소리까지는 확정 못 한다
        text = await s.final_text(0.0, 0.8, quiet=0.7)  # 미리 보낸 쉼과 다름 → 새로 보낸다
        self.assertEqual(self.fake.finalizes, 2)
        self.assertEqual(text.count("받음"), 2)
        await s.close()


class FakeVad:
    temp_end = 0
    current_sample = 0

    def __call__(self, frame):
        self.current_sample += len(frame)
        return None


class ClockResume(unittest.TestCase):
    def test_start_at_keeps_audio_clock(self):
        seg = Segmenter(vad=FakeVad())
        seg.start_at(42.5)
        self.assertAlmostEqual(seg.clock, 42.5, delta=FRAME / SR)
        self.assertEqual(seg.vad.current_sample, seg.frames * FRAME)
        seg.feed(np.zeros(FRAME, np.float32))
        self.assertAlmostEqual(seg.clock, 42.5 + FRAME / SR, delta=FRAME / SR)


if __name__ == "__main__":
    unittest.main()
