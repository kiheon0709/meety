"use client";
import { usePathname } from "next/navigation";
import { ButtonLink, EmptyState } from "@/components/ds";

export default function TeamNotFound() {
  const team = (usePathname() ?? "").split("/")[2];
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 py-16 lg:px-10">
      <EmptyState heading="h1" title="찾지 못했어요" body="지워졌거나 이 팀의 것이 아니에요." face={false} action={<ButtonLink href={team ? `/t/${team}` : "/"}>회의 목록으로</ButtonLink>} />
    </div>
  );
}
