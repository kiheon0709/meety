import Link from "next/link";
import { ArrowRight, Clock3, Eraser, FileUp, Headphones, NotebookText, ShieldCheck, Users } from "lucide-react";
import { BRAND } from "@/lib/brand";
import { Badge, ButtonLink, MeetyFace, cn } from "@/components/ds";
import { SiteFooter, SiteHeader, Fold } from "@/components/site/SiteChrome";
import { JobScene, MeetingPhone } from "@/components/site/Scenes";
import { BETA, DISCORD_STEPS, FAQ, JOBS, NOTION, NOTION_READY, ROOM_STEPS, UPLOAD } from "@/components/site/content";

// 첫 화면. 처음 온 사람이 이 화면만 보고 "무엇이고 어떻게 쓰는지" 알게 한다.
// 글은 src/components/site/content.ts 한 곳에. 목업 데이터(예시 팀)는 쓰지 않는다(실제 판에도 그대로 나온다).
export default function Landing() {
  return (
    <div className="min-h-dvh bg-bg">
      <SiteHeader />

      <main>
        {/* 맨 위: 한 줄, 두세 문장, 시작하기 */}
        <section aria-labelledby="h-hero" className="relative overflow-hidden">
          <div aria-hidden className="site-glow pointer-events-none absolute inset-x-0 top-[42%] mx-auto h-[560px] max-w-[900px]" />
          <div className="relative mx-auto max-w-[1080px] px-5 pb-20 pt-12 text-center sm:px-6 sm:pt-20 lg:pb-28 lg:pt-24">
            <p className="site-rise inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-caption text-ink-2">
              <MeetyFace size={18} />
              회의에 들어오는 AI 팀원
            </p>
            <h1 id="h-hero" className="site-rise mx-auto mt-6 text-[36px] font-bold leading-[1.18] tracking-[-0.035em] text-ink sm:text-[52px] lg:text-[64px]">
              {twoLines(BRAND.headline).map((l) => (
                <span key={l} className="block">
                  {l}
                </span>
              ))}
            </h1>
            <p className="site-rise-2 mx-auto mt-5 max-w-[34rem] text-[17px] leading-[1.7] text-ink-2 sm:text-[19px]">{BRAND.description}</p>
            <div className="site-rise-2 mt-8 flex flex-col items-stretch justify-center gap-2.5 sm:flex-row sm:items-center">
              <ButtonLink href="/signup" size="lg" className="sm:min-w-[148px]">
                시작하기
              </ButtonLink>
              <ButtonLink href="/guide" size="lg" variant="quiet" className="text-brand hover:text-brand-hover">
                사용법 보기 <ArrowRight className="size-4" aria-hidden />
              </ButtonLink>
            </div>
            <p className="site-rise-2 mt-4 text-caption text-ink-3">베타 동안 무료예요. 폰이나 노트북 하나면 돼요.</p>
            <MeetingPhone className="site-rise-3 mt-14 sm:mt-16" />
          </div>
        </section>

        {/* 미티가 하는 일: 한 덩어리에 한 가지 */}
        <section aria-labelledby="h-does" className="border-t border-line bg-surface">
          <div className="mx-auto max-w-[1080px] px-5 py-20 sm:px-6 lg:px-8 lg:py-28">
            <Title id="h-does" eyebrow="미티가 하는 일" title="팀원처럼 회의에 같이 앉아요" sub="듣고, 말하고, 찾고, 정리해요. 얼마나 나설지는 팀이 정해요." />
            <div className="mt-14 space-y-16 lg:mt-20 lg:space-y-24">
              {JOBS.map((j, i) => (
                <article key={j.key} className="grid items-center gap-7 lg:grid-cols-2 lg:gap-16">
                  <div className={cn(i % 2 === 1 && "lg:order-2")}>
                    <h3 className="text-[26px] font-bold leading-[1.3] tracking-[-0.025em] text-ink sm:text-[30px]">{j.title}</h3>
                    <p className="mt-3 max-w-[30rem] text-[17px] leading-[1.7] text-ink-2">{j.body}</p>
                  </div>
                  <div className="site-tile flex justify-center rounded-[28px] px-4 py-8 sm:px-10 sm:py-12">
                    <JobScene k={j.key} />
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* 어떻게 쓰나: 두 길을 나란히 */}
        <section id="how" aria-labelledby="h-how" className="scroll-mt-16 border-t border-line">
          <div className="mx-auto max-w-[1080px] px-5 py-20 sm:px-6 lg:px-8 lg:py-28">
            <Title id="h-how" eyebrow="어떻게 쓰나요" title="두 가지로 쓸 수 있어요" sub="한자리에 모였으면 폰 하나로, 온라인이면 디스코드 음성 채널에서요." />
            <div className="mt-12 grid gap-5 md:grid-cols-2">
              <Path icon={Users} title="한자리에 모였을 때" sub="폰이나 노트북 하나를 탁자 가운데 두고" steps={ROOM_STEPS.map((s) => s.title)} href="/guide#room" />
              <Path icon={Headphones} title="디스코드에서" sub="음성 채널에 미티를 불러서" steps={DISCORD_STEPS.map((s) => s.title)} href="/guide#discord" />
            </div>
            <p className="mt-8 text-center">
              <Link href="/guide" className="inline-flex h-11 items-center gap-1.5 text-label text-brand hover:text-brand-hover hover:underline">
                단계마다 무엇을 누르는지 보기 <ArrowRight className="size-4" aria-hidden />
              </Link>
            </p>
          </div>
        </section>

        {/* 자료 연결 */}
        <section aria-labelledby="h-sources" className="border-t border-line bg-surface">
          <div className="mx-auto max-w-[1080px] px-5 py-20 sm:px-6 lg:px-8 lg:py-28">
            <Title id="h-sources" eyebrow="자료 연결" title="팀 자료를 미리 알려 주세요" sub="자료를 올려 두면 미티가 회의 중에 찾아보고, 근거를 들어 말해요. 안 올려도 회의는 할 수 있어요." />
            <div className="mt-12 grid gap-5 md:grid-cols-2">
              <Source icon={FileUp} title={UPLOAD.title} body={UPLOAD.body} note={UPLOAD.formats} status={UPLOAD.status} ready />
              <Source icon={NotebookText} title={NOTION.title} body={NOTION.body} status={NOTION.status} ready={NOTION_READY} />
            </div>
          </div>
        </section>

        {/* 베타 안내: 짧게, 겁주지 않게 */}
        <section aria-labelledby="h-beta" className="border-t border-line">
          <div className="mx-auto max-w-[1080px] px-5 py-20 sm:px-6 lg:px-8 lg:py-24">
            <Title id="h-beta" eyebrow="베타" title="지금은 베타예요" />
            <ul className="mt-12 grid gap-8 sm:grid-cols-3 sm:gap-6">
              {BETA.map((b, i) => {
                const Icon = [Clock3, Eraser, ShieldCheck][i];
                return (
                  <li key={b.title} className="text-center">
                    <span className="mx-auto inline-flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand">
                      <Icon className="size-5" aria-hidden />
                    </span>
                    <h3 className="mt-4 text-title-3 text-ink">{b.title}</h3>
                    <p className="mx-auto mt-1.5 max-w-[22rem] text-body text-ink-2">{b.body}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        {/* 자주 묻는 것 */}
        <section aria-labelledby="h-faq" className="border-t border-line bg-surface">
          <div className="mx-auto max-w-[760px] px-5 py-20 sm:px-6 lg:py-28">
            <Title id="h-faq" title="자주 묻는 것" />
            <div className="mt-10 border-t border-line">
              {FAQ.map((f) => (
                <Fold key={f.q} q={f.q}>
                  <p>{f.a}</p>
                </Fold>
              ))}
            </div>
          </div>
        </section>

        {/* 맨 아래: 시작하기 한 번 더 */}
        <section aria-labelledby="h-end" className="relative overflow-hidden border-t border-line">
          <div aria-hidden className="site-glow pointer-events-none absolute inset-0" />
          <div className="relative mx-auto max-w-[1080px] px-5 py-24 text-center sm:px-6 lg:py-32">
            <MeetyFace size={72} className="site-bob mx-auto" />
            <h2 id="h-end" className="mt-6 text-[30px] font-bold leading-[1.25] tracking-[-0.03em] text-ink sm:text-[40px]">
              다음 회의에 미티를 불러 보세요
            </h2>
            <p className="mx-auto mt-3 max-w-[28rem] text-[17px] leading-[1.7] text-ink-2">가입하고 팀을 만들면 바로 회의를 열 수 있어요.</p>
            <div className="mt-8 flex flex-col items-stretch justify-center gap-2.5 sm:flex-row sm:items-center">
              <ButtonLink href="/signup" size="lg" className="sm:min-w-[148px]">
                시작하기
              </ButtonLink>
              <ButtonLink href="/guide" size="lg" variant="secondary">
                사용법 보기
              </ButtonLink>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}

// 큰 첫 줄은 가운데에 가장 가까운 띄어쓰기에서 두 줄로 나눈다 (폰에서 어절이 어색하게 갈리지 않게). BRAND.headline이 바뀌어도 그대로 된다
function twoLines(t: string): string[] {
  const spaces = [...t.matchAll(/ /g)].map((m) => m.index!);
  if (!spaces.length) return [t];
  const at = spaces.reduce((a, b) => (Math.abs(b - t.length / 2) < Math.abs(a - t.length / 2) ? b : a));
  return [t.slice(0, at), t.slice(at + 1)];
}

function Title({ id, eyebrow, title, sub }: { id: string; eyebrow?: string; title: string; sub?: string }) {
  return (
    <div className="text-center">
      {eyebrow && <p className="text-label font-semibold text-brand">{eyebrow}</p>}
      <h2 id={id} className="mx-auto mt-2 max-w-[20ch] text-[30px] font-bold leading-[1.25] tracking-[-0.03em] text-ink sm:text-[40px]">
        {title}
      </h2>
      {sub && <p className="mx-auto mt-4 max-w-[34rem] text-[17px] leading-[1.7] text-ink-2">{sub}</p>}
    </div>
  );
}

function Path({ icon: Icon, title, sub, steps, href }: { icon: typeof Users; title: string; sub: string; steps: readonly string[]; href: string }) {
  return (
    <div className="site-float flex flex-col rounded-[24px] border border-line bg-surface p-6 sm:p-8">
      <span className="inline-flex size-11 items-center justify-center rounded-full bg-brand-soft text-brand">
        <Icon className="size-5" aria-hidden />
      </span>
      <h3 className="mt-5 text-title-2 text-ink">{title}</h3>
      <p className="mt-1 text-body text-ink-3">{sub}</p>
      <ol className="mt-6 flex-1 space-y-3.5">
        {steps.map((s, i) => (
          <li key={s} className="flex items-center gap-3.5">
            <span aria-hidden className="inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong text-label tabular-nums text-ink-2">
              {i + 1}
            </span>
            <StepText text={s} />
          </li>
        ))}
      </ol>
      <Link href={href} className="mt-7 inline-flex h-11 w-fit items-center gap-1.5 text-label text-brand hover:text-brand-hover hover:underline">
        자세히 보기 <ArrowRight className="size-4" aria-hidden />
      </Link>
    </div>
  );
}

// "/미티 …" 명령은 글자 모양을 달리해 눈에 띄게
function StepText({ text }: { text: string }) {
  const m = text.match(/^(.*?)(\/미티 \S+)(.*)$/);
  if (!m) return <span className="text-[16px] text-ink">{text}</span>;
  return (
    <span className="text-[16px] text-ink">
      {m[1]}
      <code className="whitespace-nowrap rounded-[6px] bg-surface-2 px-1.5 py-0.5 font-sans text-[15px] font-medium text-ink">{m[2]}</code>
      {m[3]}
    </span>
  );
}

function Source({ icon: Icon, title, body, note, status, ready }: { icon: typeof FileUp; title: string; body: string; note?: string; status: string; ready: boolean }) {
  return (
    <div className={cn("flex flex-col rounded-[24px] border p-6 sm:p-8", ready ? "site-float border-line bg-surface" : "border-dashed border-line-strong bg-bg")}>
      <div className="flex items-center justify-between gap-3">
        <span className={cn("inline-flex size-11 items-center justify-center rounded-full", ready ? "bg-brand-soft text-brand" : "bg-surface-2 text-ink-3")}>
          <Icon className="size-5" aria-hidden />
        </span>
        <Badge tone={ready ? "ok" : "neutral"}>{status}</Badge>
      </div>
      <h3 className="mt-5 text-title-2 text-ink">{title}</h3>
      <p className="mt-1.5 text-body text-ink-2">{body}</p>
      {note && <p className="mt-3 text-caption text-ink-3">{note}</p>}
    </div>
  );
}
