"use client";
// 폰에서 회의를 이어 가기 위한 것: 화면 꺼짐 막기(Wake Lock), 다른 앱에 갔다 오기, 인터넷 끊김, 소리 멈춤(iOS).
// 판단(banner)은 순수 함수라 시험하고, 브라우저 일은 useDevice 하나에 모은다.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LiveState } from "@/components/live/state";
import { outCtx, unlock } from "@/components/meety/levels";

export type Banner = { tone: "warn" | "info"; text: string; action?: "sound" | "retry" };

// 화면 위에 띄울 안내 하나. 급한 것부터
//   full: 회의를 시작하지 못함(사람이 많음, 한도, 요청 제한 등). 문구는 연결 쪽이 준다
//   sttDown: 받아쓰기가 멎음(음성 서버가 다시 붙는 중, 소리는 모아 두었다가 보낸다)
export function bannerOf(s: Pick<LiveState, "conn" | "phase">, d: { online: boolean; soundBlocked: boolean; full?: string | null; sttDown?: boolean }): Banner | null {
  if (d.full) return { tone: "warn", text: d.full, action: "retry" };
  if (s.phase !== "live") return null;
  if (!d.online) return { tone: "warn", text: "인터넷이 끊겼어요. 다시 연결되면 이어서 들어요." };
  if (s.conn.voice === "error" || s.conn.brain === "error") return { tone: "warn", text: "연결이 끊겨 다시 붙는 중이에요. 그동안 한 말은 받아쓰지 못할 수 있어요." };
  if (d.sttDown) return { tone: "warn", text: "받아쓰기가 잠깐 멎었어요. 그동안 소리는 모아 두었다가 다시 붙으면 받아써요." };
  if (s.conn.mic === "error") return { tone: "warn", text: "마이크가 꺼졌어요. 주소창 옆에서 마이크를 허용해 주세요." };
  if (d.soundBlocked) return { tone: "info", text: "미티 소리가 멈췄어요.", action: "sound" };
  if (s.conn.voice === "connecting" || s.conn.brain === "connecting") return { tone: "info", text: "연결하는 중이에요." };
  return null;
}

type WakeLockLike = { release(): Promise<void>; released?: boolean };

const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};

// active: 회의 연결이 시작됐는지. ctxs: 소리 멈춤을 볼 AudioContext (시작 터치에서 연 것)
export function useDevice(active: boolean, extraCtx: AudioContext | null) {
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const lock = useRef<WakeLockLike | null>(null);

  const ctxs = useCallback(() => [outCtx(), extraCtx].filter((c): c is AudioContext => !!c && c.state !== "closed"), [extraCtx]);

  // 화면 꺼짐 막기. 다른 앱에 가면 브라우저가 풀어 버리므로 돌아올 때 다시 잡는다
  const grab = useCallback(async () => {
    const wl = (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<WakeLockLike> } }).wakeLock;
    if (!wl || document.visibilityState !== "visible") return;
    if (lock.current && !lock.current.released) return;
    try {
      lock.current = await wl.request("screen");
    } catch {
      // 배터리 절약 모드 등. 막히면 안내 없이 넘어간다
    }
  }, []);

  // 소리가 멈췄는지 보고, 멈췄으면 깨워 본다. iOS는 사용자 동작 밖에서 못 깨우면 suspended(또는 interrupted)로 남는다
  const checkSound = useCallback(async () => {
    const cs = ctxs();
    await Promise.all(cs.filter((c) => c.state !== "running").map((c) => c.resume().catch(() => {})));
    setSoundBlocked(cs.some((c) => c.state !== "running"));
  }, [ctxs]);

  useEffect(() => {
    if (!active) return;
    // 처음 한 번은 다음 틱에 (연결이 막 시작된 때라 소리 상태가 곧 바뀐다)
    const first = setTimeout(() => {
      void grab();
      void checkSound();
    }, 0);
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      void grab();
      void checkSound();
    };
    document.addEventListener("visibilitychange", onVis);
    const states = ctxs();
    const onState = () => void checkSound();
    states.forEach((c) => c.addEventListener("statechange", onState));
    return () => {
      clearTimeout(first);
      document.removeEventListener("visibilitychange", onVis);
      states.forEach((c) => c.removeEventListener("statechange", onState));
      void lock.current?.release().catch(() => {});
      lock.current = null;
    };
  }, [active, grab, checkSound, ctxs]);

  // "소리 켜기" 터치 안에서 부른다 (iOS)
  const resumeSound = useCallback(() => {
    unlock();
    ctxs().forEach((c) => void c.resume().catch(() => {}));
    setTimeout(() => void checkSound(), 300);
  }, [ctxs, checkSound]);

  return { online, soundBlocked, resumeSound };
}
