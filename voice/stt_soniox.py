"""Soniox 실시간 받아쓰기 (클라우드, 한국어, 시간당 약 $0.12) — MEETY_STT=soniox. 키 SONIOX_API_KEY(환경변수 또는 .env.local).

말 시작·끝(소리 감지·Smart Turn)·화자·끼어들기는 지금처럼 음성 서버가 정하고, 글자만 Soniox에서 받는다:
  마이크 PCM을 그대로 웹소켓으로 흘리고, 오는 글자 조각(token)을 시각과 함께 모은다.
  partial: 지금 마디 시각 안의 확정 글자(is_final) + 아직 바뀔 글자 → stable = 확정 글자 수.
  final: 마디가 끝나면 {"type":"finalize"}를 보내 그때까지를 바로 확정시키고, 앞 <fin> 다음부터 이번 <fin>까지 온 확정 글자를 그 마디 글로 한다.
  조각 시각으로 마디를 가르지 않는다: finalize를 보낼 때마다 Soniox 조각 시각이 0.3~0.9초(가끔 2.7초) 뒤로 밀려서, 시각으로 가르면
  말 끝 글자가 다음 마디로 넘어갔다(기헌 1:1 녹음 79초부터 "미"/"미티야, 대답해"…, S2 10/31 대본으로 확인: finalize 없이 ±0.2초, 마디마다 finalize면 +0.3~0.9초).
연결이 안 되거나 끊기거나 늦으면(FINAL_WAIT_S) 그 마디는 whisper로 — 회의가 글자 없이 멈추면 안 된다.
API: https://docs.soniox.com/stt/api-reference/websocket-api (키는 Authorization 머리로, 시작 메시지에 넣지 않는다)
"""

import asyncio
import collections
import json
import os
import random
import time
from pathlib import Path

URL = os.environ.get("SONIOX_URL", "wss://stt-rt.soniox.com/transcribe-websocket")
# 11/10 v6로 (v5는 12/15에 없어짐). 1번 측정 세션: 오류율과 확정 지연은 v5와 같고, agent_text로 미티 목소리 새어 듦 94% → 12%
MODEL = os.environ.get("SONIOX_MODEL", "stt-rt-v6")
# 미티가 할 말을 받아쓰기 쪽에 미리 알려 그 소리를 거르게 한다 (v6만). 1이면 켬.
# 11/10 기본 끔: 켜면(enable_agent_text_input) agent_text를 하나도 안 보냈는데도 v6가 사람 마디를 통째로 버렸다.
#   통합 측정 시나리오 A 11마디 중 2마디(7.4~13.7초, 59.4~61.9초)가 partial 0개, 빈 final. 같은 소리를 v5로, v6 끄고 돌리면 둘 다 받아썼다
AGENT_TEXT = os.environ.get("SONIOX_AGENT_TEXT", "0") == "1" and "v6" in MODEL
# 빈 final 다시 받아쓰기: 이보다 긴 마디가 글 없이 확정되면 그 구간 소리를 새 연결(agent_text 없이)로 다시 보낸다. 0이면 안 함
REFINAL_MIN_S = float(os.environ.get("SONIOX_REFINAL_MIN_S", 1.0))
FINAL_WAIT_S = float(os.environ.get("SONIOX_FINAL_WAIT_S", 1.5))
PRICE_PER_HOUR = 0.12  # 달러, 조사 문서(refs-2026-10-31/01) 기준 — 실제 청구는 Soniox 콘솔에서
MARKERS = ("<end>", "<fin>")


def api_key() -> str:
    k = os.environ.get("SONIOX_API_KEY", "").strip()
    if k:
        return k
    env = Path(os.environ.get("MEETY_ENV_FILE", Path(__file__).resolve().parent.parent / ".env.local"))
    if env.exists():
        for line in env.read_text().splitlines():
            if line.strip().startswith("SONIOX_API_KEY"):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


class SonioxSTT:
    """웹소켓 연결 하나 = 회의 하나. 시각은 음성 서버 오디오 시계(초)로 바꿔 둔다: 연결한 때의 seg.clock = offset."""

    def __init__(self, terms: list[str], offset: float = 0.0, agent_text: bool | None = None):
        self.terms, self.offset = terms, offset
        self.agent_text = AGENT_TEXT if agent_text is None else agent_text
        self.buckets: dict[int, list[str]] = {}  # n번째 <fin>까지 온 확정 글자 (n = 그 마디가 보낸 finalize 순번)
        self.asked = 0  # 보낸 finalize 수
        self.claimed = 0  # 이 순번까지의 글자는 마디로 내줌 (미리 확정 뒤 말이 이어지면 다음 확정이 앞 칸까지 같이 가져간다)
        self.last_ask = 0.0  # 마지막 finalize를 보낸 때 (monotonic)
        self.dropped: set[int] = set()  # 기다리다 포기한 순번 — 늦게 온 글자는 다음 마디에 붙이지 않고 버린다
        self.nonfinal: list[dict] = []
        self.final_s = 0.0  # 여기까지의 소리는 확정됨 (오디오 시계)
        self.fins = 0  # 받은 <fin> 수
        self.ok = False
        self.error: str | None = None
        self.sent_s = 0.0
        self.on_update = None  # 새 글자가 오면 부른다 (partial 보내기)
        self._changed = asyncio.Event()

    async def connect(self, timeout: float = 5.0):
        import websockets

        key = api_key()
        if not key:
            raise RuntimeError("SONIOX_API_KEY가 없어요")
        hdr = {"Authorization": f"Bearer {key}"}
        try:
            self.ws = await websockets.connect(URL, additional_headers=hdr, max_size=None, open_timeout=timeout)
        except TypeError:  # 옛 websockets
            self.ws = await websockets.connect(URL, extra_headers=hdr, max_size=None, open_timeout=timeout)
        start = {"model": MODEL, "audio_format": "pcm_s16le", "sample_rate": 16000, "num_channels": 1, "language_hints": ["ko"],
                 "enable_endpoint_detection": False, "context": {"terms": self.terms}}
        if self.agent_text:
            start["enable_agent_text_input"] = True
        await self.ws.send(json.dumps(start))
        self.ok = True
        self.task = asyncio.create_task(self._rx())

    def _fail(self, why: str):
        if self.ok:
            print(f"soniox: {why} → whisper로", flush=True)
        self.ok, self.error = False, why
        self._changed.set()

    async def send(self, pcm16: bytes):
        if not self.ok:
            return
        try:
            await self.ws.send(pcm16)
            self.sent_s += len(pcm16) / 2 / 16000
        except Exception as e:
            self._fail(f"보내기 실패 {type(e).__name__}")

    async def _rx(self):
        try:
            async for m in self.ws:
                d = json.loads(m)
                if d.get("error_code"):
                    self._fail(f"{d.get('error_type')} {d.get('error_code')}: {d.get('error_message', '')[:120]}")
                    return
                nonfinal = []
                for t in d.get("tokens", []):
                    if t["text"] == "<fin>":
                        self.fins += 1
                        if self.fins in self.dropped:
                            late = "".join(self.buckets.pop(self.fins, []))
                            if late.strip():
                                print(f"soniox: 마디 {self.fins} 글자가 늦게 와서 버림 ({len(late)}자)", flush=True)
                        continue
                    if t["text"] in MARKERS:
                        continue
                    if t.get("is_final"):
                        self.buckets.setdefault(self.fins + 1, []).append(t["text"])
                    else:
                        nonfinal.append({"text": t["text"]})
                self.nonfinal = nonfinal
                if "final_audio_proc_ms" in d:
                    self.final_s = d["final_audio_proc_ms"] / 1000 + self.offset
                self._changed.set()
                if self.on_update:
                    self.on_update()
                if d.get("finished"):
                    break
            if self.ok:
                self._fail("연결이 닫힘")
        except Exception as e:
            self._fail(f"받기 실패 {type(e).__name__}")

    def window(self, t0: float = 0.0, t1: float | None = None) -> tuple[str, int]:
        """(지금 마디의 글자, 그중 앞에서 확정된 글자 수) = 앞 <fin> 뒤로 온 확정 글자 + 아직 바뀔 글자."""
        fin = "".join(t for j in range(self.claimed + 1, self.fins + 2) for t in self.buckets.get(j, []))
        non = "".join(x["text"] for x in self.nonfinal)
        lead = len(fin) - len(fin.lstrip())
        return (fin + non).strip(), max(0, len(fin.rstrip()) - lead)

    async def ask_final(self) -> int | None:
        """finalize만 보낸다 (기다리지 않음) → 그 순번. 못 보내면 None."""
        if not self.ok:
            return None
        self.asked += 1
        self.last_ask = time.monotonic()
        try:
            await self.ws.send(json.dumps({"type": "finalize"}))
        except Exception as e:
            self._fail(f"finalize 실패 {type(e).__name__}")
            return None
        return self.asked

    def _claim(self, k: int) -> str:
        """앞에서 안 내준 칸부터 k번째 칸까지의 확정 글자를 내준다."""
        got = "".join(t for j in range(self.claimed + 1, k + 1) for t in self.buckets.pop(j, []))
        self.claimed = max(self.claimed, k)
        return got.strip()

    async def final_text(self, t0: float = 0.0, t1: float = 0.0, wait: float | None = None, k: int | None = None) -> str | None:
        """마디가 끝남: finalize를 보내고 그 <fin>이 올 때까지(wait, 기본 FINAL_WAIT_S) 기다려 그 사이 확정 글자를 돌려준다.
        k를 주면(미리 보낸 finalize 순번) 새로 보내지 않고 그 <fin>을 기다린다.
        시간이 넘으면 그때까지 받은 것 + 경고(늦게 오는 나머지는 버림, 하나도 없으면 None). 연결이 없으면 None (whisper로)."""
        if not self.ok:
            return None
        if k is None:
            k = await self.ask_final()
            if k is None:
                return None
        wait = FINAL_WAIT_S if wait is None else wait
        until = time.monotonic() + wait
        while self.ok and self.fins < k:
            self._changed.clear()
            left = until - time.monotonic()
            if left <= 0:
                self.dropped.add(k)
                got = self._claim(k)
                print(f"soniox: 마디 {k} <fin>이 {wait:.1f}초 안에 안 옴 — 받은 {len(got)}자만 냄", flush=True)
                self.buckets[k] = []  # 이미 낸 글자 — <fin>이 늦게 오면 그 사이 것만 버린다
                return got or None  # 하나도 못 받았으면 None → 이 마디는 whisper로
            try:
                await asyncio.wait_for(self._changed.wait(), left)
            except asyncio.TimeoutError:
                pass
        if not self.ok and self.fins < k:
            return None
        return self._claim(k)

    async def close(self):
        if getattr(self, "ws", None) is None:
            return
        was, self.ok = self.ok, False  # 닫는 중: "연결이 닫힘" 경고를 내지 않는다
        try:
            if was:
                await self.ws.send("")  # 빈 글 = 끝
            await asyncio.wait_for(self.task, 3)
        except Exception:
            pass
        try:
            await self.ws.close()
        except Exception:
            pass
        print(f"soniox: {self.sent_s / 60:.1f}분 보냄 ≈ ${self.sent_s / 3600 * PRICE_PER_HOUR:.4f}", flush=True)


# ── 멎음 견디기 (11/10): 음성 서버 메인 루프는 Soniox를 기다리지 않는다 ─────────────
# 1번 측정 세션이 본 일: <fin>이 안 오고 다시 붙기도 시간 초과 → 메인 루프가 Soniox 보내기에 막혀 tick까지 멎었고,
# 화면이 15초 뒤 끊고 다시 붙어 그 사이 두 마디가 빠졌다. 여기서는
#   소리는 링 버퍼에 넣고(push, 기다리지 않음) 보내기 작업이 따로 보낸다. 보내기가 SEND_TIMEOUT_S 넘게 막히거나
#   <fin>이 안 오면 그 연결을 버리고 다시 붙는다. 새 연결은 지금 소리부터 보낸다 (밀린 소리를 다시 보내지 않는다, 아래 MAX_REPLAY_S).
#   새 연결이 앞부분을 못 받은 마디는 그 구간만 따로 새 연결로 한 번에 보내 받아쓴다 (_oneshot).
#   RECOVER_S 안에 못 붙으면 그 마디는 None(서버가 whisper로). 멎음이 DOWN_NOTICE_S 넘으면 on_state("down"), 돌아오면 "up".
SEND_TIMEOUT_S = float(os.environ.get("SONIOX_SEND_TIMEOUT_S", 2.0))
RECOVER_S = float(os.environ.get("SONIOX_RECOVER_S", 6.0))
DOWN_NOTICE_S = float(os.environ.get("SONIOX_DOWN_NOTICE_S", 2.0))
RING_S = float(os.environ.get("SONIOX_RING_S", 120.0))
# 다시 붙으면 최근 이만큼만 다시 보낸다. 11/10 실측: 12초를 한꺼번에 보내면 <fin>이 늦어 또 끊고 다시 붙는 고리가 생겼다.
# 11/14 실측: Soniox는 밀린 소리를 실시간 1.0~1.3배로만 처리한다 → 다시 보낸 만큼 그 연결이 회의 내내 늦다. 그래서 11/13 23:03에
#   <fin> 하나를 놓친 뒤 늦은 연결의 다음 <fin>도 놓치고, 기다리는 마디 처음부터 또 다시 보내 7.7 → 16.5 → … → 95.5초로 불었다.
# 그래서 기본 0 (다시 보내지 않음). 새 연결이 못 받은 마디 앞부분은 _final이 따로 받아쓴다
MAX_REPLAY_S = float(os.environ.get("SONIOX_MAX_REPLAY_S", 0.0))
# 계정 한도(429 limit_exceeded: 동시 요청 수, 분당 요청 수)에 걸리면 이만큼 쉬었다 붙는다. 11/10 부하 시험(회의 20개):
# 5초마다 다시 붙다가 분당 요청 한도까지 넘겨 이미 붙어 있던 회의들까지 마디를 잃었다
LIMIT_BACKOFF_S = float(os.environ.get("SONIOX_LIMIT_BACKOFF_S", 30.0))
# 한도에 거듭 걸리면 쉬는 시간을 두 배씩 (이 값까지), 회의마다 ±25% 흩뜨려 한꺼번에 다시 붙지 않게
LIMIT_BACKOFF_MAX_S = float(os.environ.get("SONIOX_LIMIT_BACKOFF_MAX_S", 120.0))
# 이 프로세스 전체 Soniox 받아쓰기 세기 (/metrics): limit 한도 오류, drop 연결 버림, connect_fail 연결 못 함, reconnect 다시 붙음,
#   empty 긴 마디가 빈 final, refinal 다시 받아쓰기 시도, refinal_ok 그걸로 글을 얻음, oneshot 다시 붙은 연결이 앞부분을 못 받은 마디를 따로 받아씀
STATS: collections.Counter = collections.Counter()
BPS = 32000  # 16kHz 16bit 모노 초당 바이트
# 미리 확정 (11/10 5차): 말이 멎은 지 SONIOX_EARLY_FIN_S면 말 끝 판단(200ms 쉼 + Smart Turn)을 기다리지 않고 finalize를 먼저 보낸다.
# finalize → <fin>이 Soniox 처리만 240~300ms(왕복 20~50ms, 옵션 없음)라 먼저 보낸 만큼 final이 당겨진다. 0이면 끔
# 6차 (11/10): 0.1 → 0.05. 실제 목소리 29마디 말 끝→final p50 292→228ms. 글자는 끈 판과 22/29 같고 다른 7개는 띄어쓰기·문장부호가 대부분
EARLY_FIN_S = float(os.environ.get("SONIOX_EARLY_FIN_S", 0.05))
EARLY_GAP_S = 1.0  # finalize 사이 최소 간격 (말 중간 짧은 쉼마다 보내지 않게)


class SonioxStream:
    """회의 하나의 받아쓰기. 연결(SonioxSTT)은 멎으면 바꿔 끼운다. 시각은 음성 서버 오디오 시계(초)."""

    def __init__(self, terms: list[str], clock: float = 0.0, connect_timeout: float = 3.0):
        self.terms = terms
        self.base = clock  # ring[0]의 시각
        self.ring = bytearray()
        self.cursor = clock  # 지금 연결로 여기까지 보냄
        self.done = clock  # 여기까지는 확정 받음 (다시 붙으면 여기부터 다시 보낸다)
        self.conn: SonioxSTT | None = None
        self.alive = True
        self.down_since: float | None = None
        self.noticed = False
        self.barrier: float | None = None  # 확정 기다리는 마디 끝: 다시 보낼 때 여기서 멈춘다
        self.limit_hits = 0  # 연달아 한도에 걸린 수 (붙으면 0)
        self.on_update = None
        self.on_state = None  # ("down" | "up") 화면 알림
        self.reconnects = 0
        self.pending_t0: float | None = None  # 확정을 기다리는 마디의 시작 (다시 보낼 때 여기부터는 꼭)
        self.catchup_until = 0.0  # 다시 보낸 소리를 Soniox가 다 처리할 때까지 (이때까지는 <fin>을 더 기다린다)
        self.early: tuple[SonioxSTT, int, float, float] | None = None  # 미리 보낸 finalize (연결, 순번, 보낸 때 오디오 시계, 그 쉼이 시작된 때)
        self.connect_timeout = connect_timeout
        self._lock = asyncio.Lock()
        self._wake = asyncio.Event()
        self._task: asyncio.Task | None = None

    @property
    def end(self) -> float:
        return self.base + len(self.ring) / BPS

    @property
    def ok(self) -> bool:
        """지금 연결이 살아 있나 (중간 결과를 Soniox로 낼지)."""
        return bool(self.conn and self.conn.ok)

    async def start(self) -> bool:
        """처음 연결. 실패해도 뒤에서 계속 붙어 본다 (alive). 처음부터 안 되면 False."""
        ok = await self._connect()
        if not ok:
            self._mark_down()
        self._task = asyncio.create_task(self._sender())
        return ok

    def push(self, pcm16: bytes):
        """소리 넣기 — 절대 기다리지 않는다."""
        self.ring += pcm16
        over = len(self.ring) - int(RING_S * BPS)
        if over > 0:
            over -= over % 2
            del self.ring[:over]
            self.base += over / BPS
            self.done = max(self.done, self.base)
            self.cursor = max(self.cursor, self.base)
        self._wake.set()

    def window(self, t0: float = 0.0) -> tuple[str, int]:
        return self.conn.window(t0) if self.conn and self.conn.ok else ("", 0)

    def agent_text(self, text: str, end: bool = False):
        """미티가 곧 말할 글 (문장마다), end면 미티 말이 끝남 (end_of_segment). 기다리지 않는다 — 못 보내면 그만 (소리 비교 거르기는 따로 있다)."""
        c = self.conn
        if not AGENT_TEXT or not c or not c.ok or (not text and not end):
            return
        m = {"type": "agent_text", "text": text, **({"end_of_segment": True} if end else {})}

        async def go():
            try:
                await asyncio.wait_for(c.ws.send(json.dumps(m)), SEND_TIMEOUT_S)
            except Exception:
                pass

        asyncio.create_task(go())

    async def refinal(self, t0: float, t1: float) -> str:
        """빈 final 다시 받아쓰기: 그 구간 소리(앞뒤 0.2초)를 새 연결(agent_text 없이)로 한 번에 보내고 finalize.
        지금 연결은 건드리지 않는다. 못 받으면 ""."""
        if self._bytes_at(min(self.end, t1 + 0.2)) - self._bytes_at(max(self.base, t0 - 0.2)) < int(0.5 * BPS):
            return ""
        STATS["refinal"] += 1
        text = await self._oneshot(t0, t1)
        if text:
            STATS["refinal_ok"] += 1
        return text or ""

    async def _oneshot(self, t0: float, t1: float) -> str | None:
        """그 구간 소리(앞뒤 0.2초)를 새 연결(agent_text 없이)로 한 번에 보내고 finalize. 지금 연결은 건드리지 않는다. 못 받으면 None."""
        a, b = self._bytes_at(max(self.base, t0 - 0.2)), self._bytes_at(min(self.end, t1 + 0.2))
        if b <= a:
            return None
        c = SonioxSTT(self.terms, offset=self.base + a / BPS, agent_text=False)
        try:
            await asyncio.wait_for(c.connect(self.connect_timeout), self.connect_timeout + 1)
            pcm = bytes(self.ring[a:b])
            for o in range(0, len(pcm), int(0.2 * BPS)):
                await asyncio.wait_for(c.ws.send(pcm[o : o + int(0.2 * BPS)]), SEND_TIMEOUT_S)
            c.sent_s += len(pcm) / BPS
            # 한 번에 보낸 소리를 Soniox가 실시간 1배 남짓으로 처리하니 그 길이만큼 더 기다린다
            return await c.final_text(t0, t1, wait=FINAL_WAIT_S + (b - a) / BPS)
        except Exception as e:
            print(f"soniox: 따로 받아쓰기 못 함 ({type(e).__name__}: {str(e)[:80]})", flush=True)
            return None
        finally:
            await c.close()

    def _bytes_at(self, t: float) -> int:
        b = int(round((t - self.base) * BPS))
        return max(0, min(len(self.ring), b - b % 2))

    async def _connect(self) -> bool:
        # 확정 못 받은 곳부터 다시, 다만 최근 MAX_REPLAY_S(기본 0)까지만. 기다리는 마디라도 더 앞으로 가지 않는다:
        # 다시 보낸 만큼 이 연결이 계속 늦어 다음 <fin>도 놓친다 (11/13 고리). 앞부분을 못 받은 마디는 _final이 따로
        self.cursor = max(self.done, self.base, self.end - MAX_REPLAY_S)
        c = SonioxSTT(self.terms, offset=self.cursor)
        try:
            await asyncio.wait_for(c.connect(self.connect_timeout), self.connect_timeout + 1)
        except Exception as e:
            STATS["connect_fail"] += 1
            print(f"soniox: 연결 못 함 ({type(e).__name__}: {str(e)[:80]})", flush=True)
            return False
        c.on_update = self.on_update
        self.conn = c
        # 다시 보낼 소리만큼(실시간 1배로 잡음) Soniox가 따라잡을 시간을 준다
        self.catchup_until = time.monotonic() + (self.end - self.cursor)
        # 한도에 걸린 뒤라면 붙어도 곧 다시 한도 오류가 올 수 있다: 2초 넘게 보내지고 나서 up (_sender)
        if self.down_since is not None and not self.limit_hits:
            self._up()
        return True

    def _up(self):
        STATS["reconnect"] += 1
        print(f"soniox: 다시 붙음 ({time.monotonic() - self.down_since:.1f}초 만, {self.end - self.cursor:.1f}초 다시 보냄)", flush=True)
        self.down_since = None
        if self.noticed and self.on_state:
            self.on_state("up")
        self.noticed = False

    def _mark_down(self):
        if self.down_since is None:
            self.down_since = time.monotonic()

    def _drop(self, why: str):
        """지금 연결을 버린다 (닫기는 뒤에서, 기다리지 않음)."""
        c, self.conn = self.conn, None
        self._mark_down()
        if c is None:
            return
        STATS["drop"] += 1
        c._fail(why)
        self.reconnects += 1

        async def bye():
            try:
                await asyncio.wait_for(c.ws.close(), 2)
            except Exception:
                pass

        asyncio.create_task(bye())

    async def _sender(self):
        backoff = 0.5
        while self.alive:
            if self.down_since is not None and not self.noticed and time.monotonic() - self.down_since >= DOWN_NOTICE_S:
                self.noticed = True
                if self.on_state:
                    self.on_state("down")
            c = self.conn
            if c is None or not c.ok:
                limited = c is not None and "limit_exceeded" in (c.error or "")
                if c is not None:
                    self._drop(c.error or "끊김")
                if limited:
                    STATS["limit"] += 1
                    self.limit_hits += 1
                    wait = min(LIMIT_BACKOFF_S * 2 ** (self.limit_hits - 1), LIMIT_BACKOFF_MAX_S) * random.uniform(0.75, 1.25)
                    print(f"soniox: 계정 한도에 걸림 ({self.limit_hits}번째) → {wait:.0f}초 쉬고 다시 붙음", flush=True)
                    # 한도는 기다려도 바로 안 풀리니 화면에 바로 알린다 (reason limit)
                    if not self.noticed:
                        self.noticed = True
                        if self.on_state:
                            self.on_state("down", "limit")
                    await asyncio.sleep(wait)
                    continue
                if await self._connect():
                    backoff = 0.5
                else:
                    await asyncio.sleep(backoff)
                    backoff = min(backoff * 2, 5.0)
                continue
            limit = self.end if self.barrier is None or self.barrier <= self.cursor else min(self.end, self.barrier)
            a, b = self._bytes_at(self.cursor), self._bytes_at(limit)
            if b > a:
                b = min(b, a + int(0.2 * BPS))  # 0.2초씩
                b -= (b - a) % 2
                try:
                    await asyncio.wait_for(c.ws.send(bytes(self.ring[a:b])), SEND_TIMEOUT_S)
                    c.sent_s += (b - a) / BPS
                    self.cursor = self.base + b / BPS
                    if self.limit_hits and c.sent_s > 2.0:  # 한도 오류 없이 2초 넘게 보냈으면 풀린 것
                        self.limit_hits = 0
                        if self.down_since is not None:
                            self._up()
                except asyncio.TimeoutError:
                    print(f"soniox: 보내기가 {SEND_TIMEOUT_S}초 막힘 → 다시 붙음", flush=True)
                    self._drop("보내기 막힘")
                except Exception as e:
                    self._drop(f"보내기 실패 {type(e).__name__}")
                continue
            self._wake.clear()
            try:
                await asyncio.wait_for(self._wake.wait(), 0.5)
            except asyncio.TimeoutError:
                pass

    async def early_final(self, t: float, quiet: float) -> bool:
        """말이 멎은 것 같을 때 finalize를 미리 보낸다 (기다리지 않음). 말 끝 판단이 같은 쉼에서 끝을 내면 final_text(early=True)가
        새로 보내지 않고 이 <fin>을 쓴다. 말이 이어지면 다음 확정이 이 칸까지 같이 가져간다.
        확정 중이거나, t까지 아직 안 보냈거나, 앞 finalize가 EARLY_GAP_S 안이면 안 보낸다 (자주 보내면 Soniox가 끊는다)."""
        c = self.conn
        if self._lock.locked() or not c or not c.ok or self.cursor < t - 1e-6 or time.monotonic() - c.last_ask < EARLY_GAP_S:
            return False
        k = await c.ask_final()
        if k is None:
            return False
        self.early = (c, k, t, quiet)
        return True

    async def final_text(self, t0: float = 0.0, t1: float = 0.0, quiet: float | None = None) -> str | None:
        """마디 하나 확정. 다시 붙는 중이면 RECOVER_S까지 기다린다. 못 받으면 None (서버가 whisper로).
        quiet(이 마디를 끝낸 쉼이 시작된 때)가 미리 보낸 finalize(early_final)의 쉼과 같으면 그 <fin>을 쓴다 (같은 연결일 때만, 아니면 새로 보낸다)."""
        async with self._lock:
            self.pending_t0 = t0
            e, self.early = self.early, None
            try:
                if quiet is not None and e and abs(e[3] - quiet) < 1e-3 and e[0] is self.conn and e[0].ok:
                    return await self._final_early(e, t1)
                return await self._final(t0, t1)
            finally:
                self.pending_t0 = None

    async def _final_early(self, e: tuple, t1: float) -> str | None:
        c, k, t, _ = e
        text = await c.final_text(wait=FINAL_WAIT_S + max(0.0, self.catchup_until - time.monotonic()), k=k)
        if c.ok and k not in c.dropped:
            self.done = max(self.done, min(t, self.cursor))
            return text
        if c is self.conn:
            self._drop("<fin> 안 옴")
        return text if text is not None else await self._final(self.pending_t0 if self.pending_t0 is not None else t, t1)

    async def _final(self, t0: float, t1: float) -> str | None:
        got_partial: str | None = None
        for _ in range(2):  # <fin>이 안 오면 연결을 바꿔 한 번 더
            self.barrier = t1
            self._wake.set()
            until = time.monotonic() + RECOVER_S
            while not (self.conn and self.conn.ok and self.cursor >= min(t1, self.end) - 1e-6):
                if not self.alive or time.monotonic() > until:
                    self.barrier = None
                    print(f"soniox: 마디({t0:.1f}~{t1:.1f}초) {RECOVER_S}초 안에 못 받음", flush=True)
                    self.done = max(self.done, t1)  # 다시 붙으면 이 마디는 건너뛴다 (whisper가 냈다)
                    return got_partial
                await asyncio.sleep(0.02)
            c = self.conn
            k = c.asked + 1
            wait = FINAL_WAIT_S + max(0.0, self.catchup_until - time.monotonic())
            if t0 < c.offset - 0.1:
                # 이 연결은 마디 앞부분을 못 받았다 (다시 붙을 때 밀린 소리를 다시 보내지 않음): 그 구간만 따로 받아쓴다.
                # 이 연결이 마디 뒷부분을 받았으면 같이 확정해서 그 글자는 버린다 (안 그러면 다음 마디 앞에 붙는다)
                STATS["oneshot"] += 1
                tail = c.offset < t1
                got = await asyncio.gather(self._oneshot(t0, t1), *([c.final_text(t0, t1, wait=wait)] if tail else []))
                self.barrier = None
                if tail and not (c.ok and k not in c.dropped) and c is self.conn:
                    self._drop("<fin> 안 옴")
                self.done = max(self.done, t1)
                return got[0] if got[0] is not None else got_partial
            text = await c.final_text(t0, t1, wait=wait)
            self.barrier = None
            if c.ok and k not in c.dropped:
                self.done = max(self.done, min(t1, self.cursor))
                return text
            got_partial = got_partial or text
            if c is self.conn:
                self._drop("<fin> 안 옴")
        self.done = max(self.done, t1)
        return got_partial

    async def close(self):
        self.alive = False
        self._wake.set()
        if self._task:
            self._task.cancel()
        if self.conn:
            try:
                await asyncio.wait_for(self.conn.close(), 4)
            except Exception:
                pass
