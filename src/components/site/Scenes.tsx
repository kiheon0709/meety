// 첫 화면의 작은 그림: 실제 회의 화면을 줄여 그린 꼴과 말풍선.
// 그림은 꾸밈이라 화면 읽기에는 숨기고(aria-hidden), 바로 옆 글이 같은 내용을 말한다.
// 지어낸 숫자나 후기는 넣지 않는다. 대사는 미티가 실제로 하는 일의 예시다.
import { ClipboardList, FileText, Globe, MessageSquareText, VolumeX } from "lucide-react";
import { MeetyFace, cn } from "@/components/ds";
import type { JobKey } from "./content";

function Person({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-surface-2 text-[12px] font-semibold text-ink-2">{name.slice(0, 1)}</span>
      <div className="min-w-0">
        <p className="text-[12px] text-ink-3">{name}</p>
        <p className="mt-0.5 rounded-[14px] rounded-tl-[4px] bg-surface-2 px-3 py-2 text-[14px] leading-[1.5] text-ink">{children}</p>
      </div>
    </div>
  );
}

function Meety({ children, extra }: { children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <MeetyFace size={28} className="mt-0.5" />
      <div className="min-w-0">
        <p className="text-[12px] text-ink-3">미티</p>
        <div className="mt-0.5 rounded-[14px] rounded-tl-[4px] border border-brand-line bg-brand-soft px-3 py-2 text-[14px] leading-[1.5] text-ink">
          {children}
          {extra}
        </div>
      </div>
    </div>
  );
}

function Source({ icon: Icon, children }: { icon: typeof Globe; children: React.ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-tag border border-line bg-surface px-2 text-[12px] text-ink-2">
      <Icon className="size-3.5" aria-hidden />
      {children}
    </span>
  );
}

function Frame({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("site-float w-full max-w-[400px] rounded-[22px] border border-line bg-surface p-4 sm:p-5", className)}>
      <p className="mb-4 flex items-center gap-1.5 text-[12px] text-ink-3">
        <span aria-hidden className="size-1.5 rounded-full bg-danger" />
        {label}
      </p>
      <div className="space-y-3.5">{children}</div>
    </div>
  );
}

export function JobScene({ k }: { k: JobKey }) {
  if (k === "talk")
    return (
      <Frame label="회의 중">
        <Person name="준호">다음 주까지 설문 돌리고, 결과 보고 정해요.</Person>
        <Meety>좋아요. 그런데 설문은 누가 맡을지 아직 안 정했어요. 정하고 넘어갈까요?</Meety>
        <Person name="서연">제가 할게요.</Person>
      </Frame>
    );
  if (k === "find")
    return (
      <Frame label="회의 중">
        <Person name="민지">지난번에 발표 순서 어떻게 하기로 했죠?</Person>
        <Meety
          extra={
            <span className="mt-2.5 flex flex-wrap gap-1.5">
              <Source icon={FileText}>회의록.md</Source>
              <Source icon={Globe}>웹</Source>
            </span>
          }
        >
          올려 주신 회의록에 있어요. 기획, 디자인, 개발 순서로 하기로 했어요.
        </Meety>
      </Frame>
    );
  if (k === "answer")
    return (
      <Frame label="회의 중">
        <Person name="현우">미티야, 이 이름 어떻게 생각해?</Person>
        <Meety
          extra={
            <span className="mt-2 flex items-center gap-1.5 text-[12px] text-brand">
              <Wave />
              소리로 답하는 중
            </span>
          }
        >
          부르기 쉬워서 좋아요. 비슷한 이름이 이미 있는지는 한번 찾아볼게요.
        </Meety>
      </Frame>
    );
  return (
    <div className="site-float w-full max-w-[400px] rounded-[22px] border border-line bg-surface p-4 sm:p-5">
      <p className="flex items-center gap-2 text-[12px] text-ink-3">
        <ClipboardList className="size-4" aria-hidden />
        회의 정리
      </p>
      <p className="mt-3 text-[13px] font-semibold text-ink-2">정한 것</p>
      <ul className="mt-1.5 space-y-1.5 text-[14px] text-ink">
        <li className="flex gap-2">
          <span aria-hidden className="mt-[9px] size-1 shrink-0 rounded-full bg-ink-3" />
          첫 화면은 한 줄 소개부터 보여 주기
        </li>
        <li className="flex gap-2">
          <span aria-hidden className="mt-[9px] size-1 shrink-0 rounded-full bg-ink-3" />
          발표는 기획, 디자인, 개발 순서로
        </li>
      </ul>
      <p className="mt-4 text-[13px] font-semibold text-ink-2">할 일</p>
      <ul className="mt-1.5 divide-y divide-line rounded-[12px] border border-line">
        {[
          ["설문 만들어 돌리기", "서연"],
          ["첫 화면 시안", "준호"],
        ].map(([t, who]) => (
          <li key={t} className="flex items-center gap-2.5 px-3 py-2.5 text-[14px] text-ink">
            <span aria-hidden className="size-3.5 shrink-0 rounded-[4px] border-[1.5px] border-line-strong" />
            <span className="min-w-0 flex-1">{t}</span>
            <span className="text-[12px] text-ink-2">{who}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Wave() {
  return (
    <span aria-hidden className="site-wave inline-flex h-3 items-end gap-[2px]">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="w-[3px] rounded-full bg-current" style={{ height: [6, 12, 8, 10][i], animationDelay: `${i * 120}ms` }} />
      ))}
    </span>
  );
}

// 첫 화면 맨 위: 회의 중 화면(폰)을 줄여 그린 꼴 (src/components/live-ui의 모양을 따른다)
export function MeetingPhone({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn("site-phone mx-auto w-[300px] overflow-hidden rounded-[40px] border border-line bg-bg p-2.5 sm:w-[320px]", className)}>
      <div className="overflow-hidden rounded-[32px] border border-line bg-bg">
        <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-3">
          <div>
            <p className="text-[13px] font-semibold text-ink">주간 회의</p>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-3">
              <span className="size-1.5 rounded-full bg-danger" />
              회의 중
            </p>
          </div>
          <span className="rounded-full border border-line-strong px-3 py-1 text-[12px] text-ink">끝내기</span>
        </div>
        <div className="flex flex-col items-center px-4 pb-4 pt-6">
          <div className="relative">
            <span className="absolute inset-x-2 -bottom-2 h-3 rounded-[50%] bg-[rgba(0,0,0,0.14)] blur-[3px]" />
            <MeetyFace size={84} className="site-bob relative" />
          </div>
          <p className="mt-4 text-[15px] font-semibold text-ink">말하는 중</p>
          <p className="text-[11px] text-ink-3">끼어들면 바로 멈춰요</p>
          <div className="mt-4 w-full rounded-[16px] border border-line bg-surface p-3.5 text-left">
            <p className="flex items-center gap-1.5 text-[11px] text-ink-3">
              <MeetyFace size={16} />
              미티
            </p>
            <p className="mt-1.5 text-[13px] leading-[1.55] text-ink">지난 회의록을 보니 발표는 기획부터 하기로 했어요. 그 순서대로 갈까요?</p>
            <p className="mt-2.5 rounded-[10px] border border-line bg-surface-2 px-2.5 py-1.5 text-[11px] text-ink-2">근거: 회의록.md</p>
          </div>
        </div>
        <div className="grid grid-cols-3 border-t border-line bg-surface py-2.5 text-[11px] text-ink-2">
          {[
            [MessageSquareText, "받아쓰기"],
            [ClipboardList, "정리"],
            [VolumeX, "조용히"],
          ].map(([Icon, t]) => {
            const I = Icon as typeof VolumeX;
            return (
              <span key={t as string} className="flex flex-col items-center gap-1">
                <I className="size-[18px]" strokeWidth={1.8} />
                {t as string}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
