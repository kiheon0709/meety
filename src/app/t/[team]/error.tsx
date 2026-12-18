"use client";
import { Button, ErrorState } from "@/components/ds";

// 팀 화면 안에서 불러오기가 실패했을 때. 메뉴는 그대로 두고 본문만 바꾼다.
export default function TeamError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 py-16 lg:px-10">
      <ErrorState action={<Button onClick={reset}>다시 시도</Button>} />
    </div>
  );
}
