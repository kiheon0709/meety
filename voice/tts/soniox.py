"""Soniox 목소리 (클라우드, tts-rt). 받아쓰기와 같은 SONIOX_API_KEY. 리눅스 서버에서 맥 MLX 없이 쓰는 목소리 후보.

연결 하나(WebSocket)를 미리 열어 두고 문장마다 스트림(stream_id)을 하나씩 연다 — 문장마다 TLS·WebSocket을 새로 열지 않는다.
회의 시작 때 warm()으로 연다(서버 /ws start). 25초마다 keep_alive. 끊기면 다음 문장에서 다시 연다.
보내기가 SEND_TIMEOUT_S 넘게 막히거나 답이 시간 안에 안 오면 그 연결을 버린다 (소켓을 끊어 막힌 보내기·받기를 풀고, 다음 문장은 새 연결로).
API: https://docs.soniox.com/api-reference/tts/websocket-api  (11/10 문서 확인, 키 없이 짠 부분은 시험으로 확인)
  설정 {model, language, voice, audio_format, sample_rate, stream_id} → {text, text_end:true, stream_id}
  받음 {audio: base64, audio_end, stream_id} … {terminated: true, stream_id} · 오류 {error_code, error_type, error_message, stream_id}
  끊기 {stream_id, cancel: true}. 한 스트림 소리 2분까지, 연결 하나에 스트림 5개까지.
환경변수: SONIOX_TTS_MODEL(기본 tts-rt-v2) SONIOX_TTS_VOICE(기본 Jiwoo. 한국어 화자, 11/14 기헌) SONIOX_TTS_URL
주의: 미티가 하는 말이 회사 밖 서버로 나간다.
"""

import base64
import json
import os
import queue
import socket
import threading
import time
import uuid
from pathlib import Path

from . import streaming

URL = os.environ.get("SONIOX_TTS_URL", "wss://tts-rt.soniox.com/tts-websocket")
MODEL = os.environ.get("SONIOX_TTS_MODEL", "tts-rt-v2")
# 11/10 1번 측정(measure-tts-server): 첫 조각 Nina 406ms < Mina 466 < Grace 702 (중앙). Nina, Grace는 영어 화자라 11/14에 한국어 화자 Jiwoo로 정했다
VOICE = os.environ.get("SONIOX_TTS_VOICE", "Jiwoo")  # 한국어 화자 (11/14 기헌: Jiwoo 기본, 팀이 Hyunwoo로 바꿀 수 있다)
SR = 24000
KEEPALIVE_S = 25.0
FIRST_TIMEOUT_S = 8.0  # 첫 조각을 이만큼 못 받으면 실패 (tts.stream이 대체 목소리로)
# 보내기 하나가 이만큼 넘게 막히면 그 연결을 버린다. 11/13 23:32: 동기 websocket send는 시간 넘김이 없어서(소켓이 막히면 sendall이 끝없이 기다림)
# 잠금을 쥔 채 멎었고, 뒤 문장·keep_alive가 모두 그 잠금에서 기다려 재시작 전까지 /tts/stream이 끝없이 멎었다
SEND_TIMEOUT_S = 2.0


def _key() -> str:
    import stt_soniox

    k = stt_soniox.api_key()
    if not k:
        raise streaming.NoKey("SONIOX_API_KEY가 없어요")
    return k


def voice() -> str:
    return f"{MODEL}/{VOICE}"


class _Conn:
    """연결 하나에 여러 문장. 받는 실(thread)이 stream_id로 나눠 각 문장의 큐에 넣는다."""

    def __init__(self):
        self.ws = None
        self.lock = threading.Lock()  # 연결 열기 (보내기는 websockets가 실 사이를 맞춘다 — 막힌 보내기가 남을 붙잡지 않게 여기 잠금은 안 쓴다)
        self.queues: dict[str, queue.Queue] = {}
        self.opened_at = 0.0
        self.connects = 0

    def alive(self) -> bool:
        return self.ws is not None

    def ensure(self):
        with self.lock:
            if self.ws is not None:
                return
            from websockets.sync.client import connect

            self.ws = connect(URL, additional_headers={"Authorization": f"Bearer {_key()}"}, open_timeout=5, max_size=None)
            self.opened_at = time.monotonic()
            self.connects += 1
            ws = self.ws
            threading.Thread(target=self._reader, args=(ws,), daemon=True).start()
            threading.Thread(target=self._keepalive, args=(ws,), daemon=True).start()

    def _drop(self, ws, why: str):
        with self.lock:
            if self.ws is not ws:
                return  # 이미 버린 연결: 새 연결의 문장들에 오류를 보내지 않는다
            self.ws = None
        for q in list(self.queues.values()):
            q.put({"error_type": "connection", "error_message": why})

    def _kill(self, ws, why: str):
        """죽은 연결 버리기: 소켓을 끊어 그 연결에서 막힌 보내기·받기를 풀고(오류로 끝남), 다음 문장은 새 연결로."""
        if self.ws is ws:
            print(f"tts soniox: {why} → 연결 버림", flush=True)
        try:
            ws.socket.shutdown(socket.SHUT_RDWR)
        except Exception:
            pass
        self._drop(ws, why)

    def _reader(self, ws):
        try:
            for m in ws:
                d = json.loads(m)
                q = self.queues.get(d.get("stream_id", ""))
                if q:
                    q.put(d)
                elif d.get("error_code"):
                    print(f"tts soniox: 연결 오류 {d.get('error_type')}: {str(d.get('error_message'))[:100]}", flush=True)
        except Exception as e:
            self._drop(ws, f"받기 끊김 {type(e).__name__}")
            return
        self._drop(ws, "연결 닫힘")

    def _keepalive(self, ws):
        while self.ws is ws:
            time.sleep(KEEPALIVE_S)
            if self.ws is not ws:
                return
            try:
                self.send(ws, {"keep_alive": True})
            except Exception:
                return

    def send(self, ws, m: dict):
        """SEND_TIMEOUT_S 안에 못 보내면 연결을 버린다 (막힌 send는 오류로 풀려 여기서 예외)."""
        watch = threading.Timer(SEND_TIMEOUT_S, self._kill, (ws, f"보내기가 {SEND_TIMEOUT_S}초 막힘"))
        watch.daemon = True
        watch.start()
        try:
            ws.send(json.dumps(m))
        finally:
            watch.cancel()

    def stream(self, text: str, voice_name: str | None = None):
        """PCM16 조각들 (24kHz 모노). 끊기면(제너레이터를 닫으면) cancel을 보낸다."""
        self.ensure()
        ws = self.ws
        sid = uuid.uuid4().hex[:12]
        q: queue.Queue = queue.Queue()
        self.queues[sid] = q
        done = False
        try:
            self.send(ws, {"model": MODEL, "language": "ko", "voice": voice_name or VOICE, "audio_format": "pcm_s16le", "sample_rate": SR, "stream_id": sid})
            self.send(ws, {"text": text, "text_end": True, "stream_id": sid})
            first = True
            while True:
                try:
                    d = q.get(timeout=FIRST_TIMEOUT_S if first else 20)
                except queue.Empty:
                    self._kill(ws, f"{'첫 ' if first else ''}소리가 시간 안에 안 옴")  # 이 연결은 죽었거나 멎었다: 다음 문장이 또 기다리지 않게
                    raise RuntimeError("soniox 목소리 시간 초과")
                if d.get("error_type"):
                    done = d["error_type"] != "connection"  # 서버가 그 스트림을 이미 끝냈다 (terminated가 뒤따름) → cancel 안 보냄
                    raise RuntimeError(f"soniox 목소리 {d.get('error_type')}: {str(d.get('error_message'))[:100]}")
                if d.get("audio"):
                    first = False
                    yield base64.b64decode(d["audio"])
                if d.get("terminated"):
                    done = True
                    return
        finally:
            self.queues.pop(sid, None)
            if not done and self.ws is ws and ws is not None:
                try:
                    self.send(ws, {"stream_id": sid, "cancel": True})
                except Exception:
                    pass


_conn = _Conn()


def warm():
    """회의 시작 때: 연결을 미리 연다 (첫 문장에서 TLS·WebSocket 여는 시간을 뺀다)."""
    _conn.ensure()


def stream(text: str, voice_name: str | None = None):
    return _conn.stream(text, voice_name)


def synth(text: str, out: Path, voice_name: str | None = None) -> Path:
    return streaming.write_wav(stream(text, voice_name), out, SR)
