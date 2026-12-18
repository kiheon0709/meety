"use client";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

// 회의가 시작됐는지 다시 본다 (서버 화면 다시 그리기)
export function RefreshButton() {
  const router = useRouter();
  return <Button onClick={() => router.refresh()}>다시 보기</Button>;
}
