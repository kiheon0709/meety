import Link from "next/link";
import { ArrowRight, Headphones, LifeBuoy, MousePointerClick, UserPlus, Users } from "lucide-react";
import { ButtonLink, MeetyFace } from "@/components/ds";
import { Fold, SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import { CopyCommand } from "@/components/site/CopyCommand";
import { BETA, DISCORD_COMMANDS, GUIDE_DISCORD, GUIDE_ROOM, GUIDE_START, NOTION, TROUBLE, type GuideStep } from "@/components/site/content";

export const metadata = { title: "사용법", description: "미티를 처음 쓰는 팀을 위한 안내. 가입부터 첫 회의, 디스코드에서 쓰는 법, 막힐 때 할 일." };

const TOC = [
  { id: "start", label: "처음 준비", icon: UserPlus },
  { id: "room", label: "한자리에 모여서", icon: Users },
  { id: "discord", label: "디스코드에서", icon: Headphones },
  { id: "help", label: "막힐 때", icon: LifeBuoy },
];

// 사용법. 로그인 없이 본다 (src/proxy.ts가 막지 않는 주소). 글은 src/components/site/content.ts
export default function Guide() {
  return (
    <div className="min-h-dvh bg-bg">
      <SiteHeader current="guide" />
      <main className="mx-auto max-w-[760px] px-5 pb-24 sm:px-6">
        <div className="pb-10 pt-12 sm:pt-20">
          <MeetyFace size={56} />
          <h1 className="mt-5 text-[34px] font-bold leading-[1.2] tracking-[-0.035em] text-ink sm:text-[44px]">미티 사용법</h1>
          <p className="mt-4 text-[17px] leading-[1.7] text-ink-2">처음 쓰는 팀이 첫 회의를 여는 데까지, 단계마다 무엇을 누르고 무엇이 보이는지 적었어요. 한자리에 모였으면 폰이나 노트북 하나로, 온라인이면 디스코드 음성 채널에서 써요.</p>
          <nav aria-label="이 화면 차례" className="mt-8 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {TOC.map(({ id, label, icon: Icon }) => (
              <a key={id} href={`#${id}`} className="flex min-h-14 items-center gap-2.5 rounded-[14px] border border-line bg-surface px-3.5 text-label text-ink transition-colors hover:border-line-strong hover:bg-surface-2/50">
                <Icon className="size-[18px] shrink-0 text-brand" aria-hidden />
                {label}
              </a>
            ))}
          </nav>
        </div>

        <Section id="start" title="처음 준비" sub="한 번만 하면 돼요. 팀원도 각자 가입해요.">
          <Steps steps={GUIDE_START} />
        </Section>

        <Section id="room" title="한자리에 모여서 쓰기" sub="회의실, 카페, 강의실처럼 같이 앉아 있을 때예요. 기기 하나면 돼요.">
          <Steps steps={GUIDE_ROOM} />
          <p className="mt-6 rounded-[14px] bg-surface-2 px-4 py-3 text-caption text-ink-2">{NOTION.body}</p>
        </Section>

        <Section id="discord" title="디스코드에서 쓰기" sub="온라인 회의는 디스코드 음성 채널에서 해요. 처음 세 단계는 팀마다 한 번만 하면 돼요.">
          <Steps steps={GUIDE_DISCORD} />
          <h3 className="mt-12 text-title-2 text-ink">명령 모음</h3>
          <p className="mt-1 text-body text-ink-2">채팅 칸에 /미티까지 치거나 붙여 넣으면 위에 명령 목록이 떠요. 목록에서 골라야 명령으로 보내져요.</p>
          <ul className="mt-5 divide-y divide-line overflow-hidden rounded-[20px] border border-line bg-surface">
            {DISCORD_COMMANDS.map((c) => (
              <li key={c.cmd} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-5 sm:p-5">
                <CopyCommand cmd={c.cmd} className="w-fit shrink-0 sm:w-[190px] sm:justify-between" />
                <p className="text-body text-ink-2">{c.what}</p>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="help" title="막힐 때" sub="자주 막히는 곳과 해 볼 것을 모았어요.">
          <div className="border-t border-line">
            {TROUBLE.map((t) => (
              <Fold key={t.q} q={t.q}>
                <ul className="space-y-2">
                  {t.a.map((l) => (
                    <li key={l} className="flex gap-2.5">
                      <span aria-hidden className="mt-[10px] size-1 shrink-0 rounded-full bg-ink-3" />
                      {l}
                    </li>
                  ))}
                </ul>
              </Fold>
            ))}
          </div>
          <div className="mt-10 rounded-[20px] bg-surface-2 p-5 sm:p-6">
            <h3 className="text-title-3 text-ink">베타에서 알아 둘 것</h3>
            <ul className="mt-3 space-y-2 text-body text-ink-2">
              {BETA.map((b) => (
                <li key={b.title} className="flex gap-2.5">
                  <span aria-hidden className="mt-[10px] size-1 shrink-0 rounded-full bg-ink-3" />
                  {b.body}
                </li>
              ))}
            </ul>
          </div>
        </Section>

        <div className="mt-20 text-center">
          <h2 className="text-[26px] font-bold tracking-[-0.03em] text-ink sm:text-[32px]">이제 첫 회의를 열어 보세요</h2>
          <div className="mt-6 flex flex-col items-stretch justify-center gap-2.5 sm:flex-row sm:items-center">
            <ButtonLink href="/signup" size="lg" className="sm:min-w-[148px]">
              시작하기
            </ButtonLink>
            <ButtonLink href="/login" size="lg" variant="secondary">
              로그인
            </ButtonLink>
          </div>
          <p className="mt-6">
            <Link href="/" className="inline-flex h-11 items-center gap-1.5 text-label text-brand hover:text-brand-hover hover:underline">
              미티가 하는 일 보기 <ArrowRight className="size-4" aria-hidden />
            </Link>
          </p>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

function Section({ id, title, sub, children }: { id: string; title: string; sub: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`h-${id}`} className="mt-16 scroll-mt-20 border-t border-line pt-12 first-of-type:mt-6 sm:pt-16">
      <h2 id={`h-${id}`} className="text-[28px] font-bold leading-[1.25] tracking-[-0.03em] text-ink sm:text-[32px]">
        {title}
      </h2>
      <p className="mt-2 text-[17px] leading-[1.7] text-ink-2">{sub}</p>
      <div className="mt-8">{children}</div>
    </section>
  );
}

function Steps({ steps }: { steps: GuideStep[] }) {
  return (
    <ol className="relative">
      {steps.map((s, i) => (
        <li key={s.title} className="relative flex gap-4 pb-9 last:pb-0 sm:gap-5">
          {/* 단계 사이 세로선 */}
          {i < steps.length - 1 && <span aria-hidden className="absolute left-[15px] top-9 bottom-1 w-px bg-line-strong" />}
          <span aria-hidden className="relative z-[1] inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-label font-semibold tabular-nums text-brand-ink">
            {i + 1}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <h3 className="text-title-3 text-ink">{s.title}</h3>
            {s.where && <p className="mt-0.5 text-caption text-ink-3">{s.where}</p>}
            {(s.press || s.cmd) && (
              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                {s.press && (
                  <span className="inline-flex items-center gap-2 text-caption text-ink-3">
                    <MousePointerClick className="size-4" aria-hidden />
                    <span className="sr-only">누를 단추:</span>
                    <span className="inline-flex h-8 items-center rounded-[10px] border border-line-strong bg-surface px-3 text-label text-ink">{s.press}</span>
                  </span>
                )}
                {s.cmd && <CopyCommand cmd={s.cmd} />}
              </div>
            )}
            <p className="mt-3 text-body text-ink-2">{s.see}</p>
            {s.tip && <p className="mt-3 rounded-[12px] border border-line bg-surface px-3.5 py-2.5 text-caption text-ink-2">{s.tip}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}
