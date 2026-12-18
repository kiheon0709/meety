"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// 정리 중 화면: 서버가 정리를 끝내면 이 화면이 스스로 바뀌게 몇 초마다 다시 읽는다.
export function AutoRefresh({ everyMs = 3000 }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(t);
  }, [router, everyMs]);
  return null;
}
