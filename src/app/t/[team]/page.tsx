import Link from "next/link";
import { serverApi } from "@/lib/client-api/server";
import type { MeetingSummary } from "@/lib/client-api/server";
import { AvatarStack, Badge, ButtonLink, Card, SectionHead } from "@/components/ds";
import { PageHeader } from "@/components/app/TeamShell";
import { ReviewCard } from "@/components/app/ReviewCard";
import { FirstSteps } from "@/components/app/FirstSteps";
import { QuickStart } from "@/components/app/QuickStart";
import { DiscordEntry } from "@/components/app/settings/DiscordSetup";
import { dateTimeLabel, dueLabel, shortDate } from "@/components/app/format";

export const metadata = { title: "회의" };

export default async function TeamHome({ params }: PageProps<"/t/[team]">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const [team, meetings, pending, decisions] = await Promise.all([api.team(teamId), api.meetings(teamId), api.pendingCommits(teamId), api.decisions(teamId)]);
  // 처음 쓰는 팀이면 첫 회의까지 안내 (팀원 초대, 내 목소리 등록 여부)
  const first = meetings.length === 0 ? await api.members(teamId).then((ms) => ({ invited: ms.filter((m) => m.userId).length > 1, voiceDone: !!ms.find((m) => m.id === team.myMemberId)?.voice.enrolled })) : null;
  const base = `/t/${teamId}`;
  const nextSummary = meetings.filter((m) => m.status === "planned").sort((a, b) => a.heldAt.localeCompare(b.heldAt))[0];
  // 목록에는 회의 준비(안건)가 없을 수 있어 다음 회의 하나만 자세히 받는다
  const next = nextSummary ? await api.meeting(teamId, nextSummary.id).catch(() => nextSummary) : undefined;
  const live = meetings.filter((m) => m.status === "live");
  const past = meetings.filter((m) => m.status !== "planned" && m.status !== "canceled" && m.status !== "live");
  const todos = decisions.filter((d) => d.type === "action" && d.status === "open");
  const needed = team.settings.approvalMode === "count" ? team.settings.approvalCount : 1;

  return (
    <div className="mx-auto w-full max-w-[1120px] px-5 lg:px-10">
      <PageHeader title="회의" sub={team.name} />

      {first ? (
        <FirstSteps teamId={teamId} base={base} invited={first.invited} voiceDone={first.voiceDone} teamTime={team.teamTime} />
      ) : (
      <>
      {/* 바로 회의 시작 (폰 맨 위, 데스크톱은 왼쪽 메뉴에도 있다) */}
      <Card className="mb-8 flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-body font-medium text-ink">지금 회의하기</p>
          <p className="mt-0.5 text-caption text-ink-3">마이크만 허용하면 바로 시작해요. 참석자는 팀 전원, 자료는 올린 것 모두, 미티 설정은 팀 기본값이에요.</p>
        </div>
        <QuickStart teamId={teamId} teamTime={team.teamTime} className="shrink-0 sm:text-right" />
      </Card>
      <div className="grid gap-10 pb-16 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-12">
        <div className="min-w-0 space-y-10">
          {pending.length > 0 && (
            <section aria-labelledby="h-review" className="lg:hidden">
              <SectionHead id="h-review" title={`확인할 것 ${pending.length}`} />
              <div className="space-y-3">
                {pending.slice(0, 3).map((c) => (
                  <ReviewCard key={c.id} teamId={teamId} commit={c} needed={needed} />
                ))}
                {pending.length > 3 && (
                  <Link href={`${base}/decisions?view=review`} className="block py-2 text-center text-label text-brand hover:underline">
                    {pending.length - 3}개 더 보기
                  </Link>
                )}
              </div>
            </section>
          )}

          {live.length > 0 && (
            <section aria-labelledby="h-live">
              <SectionHead id="h-live" title="지금 회의 중" />
              <ul className="space-y-3">
                {live.map((m) => (
                  <LiveNow key={m.id} m={m} base={base} />
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="h-next">
            <SectionHead id="h-next" title="다음 회의" />
            {next ? (
              <NextMeeting m={next} base={base} />
            ) : (
              <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-body font-medium text-ink">잡아 둔 회의가 없어요</p>
                  <p className="mt-0.5 text-caption text-ink-3">회의를 잡아 두면 미티가 지난 회의에서 남은 것을 안건으로 챙겨요.</p>
                </div>
                <ButtonLink href={`${base}/meetings/new`} variant="secondary">
                  회의 잡기
                </ButtonLink>
              </Card>
            )}
          </section>

          <section aria-labelledby="h-past">
            <SectionHead id="h-past" title="지난 회의" />
            {past.length ? (
              <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
                {past.map((m) => (
                  <MeetingRow key={m.id} m={m} base={base} />
                ))}
              </ul>
            ) : (
              <p className="rounded-card border border-dashed border-line-strong px-5 py-6 text-body text-ink-3">아직 마친 회의가 없어요. 회의를 마치면 미티가 정리한 내용이 여기에 쌓여요.</p>
            )}
          </section>
        </div>

        <aside aria-label="확인할 것과 할 일" className="space-y-10">
          {pending.length > 0 && (
            <section aria-labelledby="h-review-d" className="hidden lg:block">
              <SectionHead id="h-review-d" title={`확인할 것 ${pending.length}`} />
              <div className="space-y-3">
                {pending.slice(0, 3).map((c) => (
                  <ReviewCard key={c.id} teamId={teamId} commit={c} needed={needed} />
                ))}
                {pending.length > 3 && (
                  <Link href={`${base}/decisions?view=review`} className="block py-2 text-center text-label text-brand hover:underline">
                    {pending.length - 3}개 더 보기
                  </Link>
                )}
              </div>
            </section>
          )}
          <section aria-labelledby="h-todo">
            <SectionHead id="h-todo" title={`열린 할 일 ${todos.length}`} action={<Link href={`${base}/decisions?type=action`} className="text-label text-brand hover:underline">전체</Link>} />
            {todos.length === 0 && <p className="rounded-card border border-dashed border-line-strong px-4 py-5 text-body text-ink-3">열린 할 일이 없어요.</p>}
            <ul className={todos.length ? "divide-y divide-line rounded-card border border-line bg-surface" : "hidden"}>
              {todos.slice(0, 4).map((t) => (
                <li key={t.id} className="flex items-start gap-3 px-4 py-3">
                  <span aria-hidden className="mt-1.5 h-3.5 w-3.5 shrink-0 rounded-[4px] border-[1.5px] border-line-strong" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-body text-ink">{t.title}</span>
                    <span className="mt-0.5 flex gap-2 text-caption">
                      {t.owner ? <span className="text-ink-2">{t.owner}</span> : <span className="text-warn">담당 없음</span>}
                      {t.due && <span className="text-ink-3">{dueLabel(t.due)}까지</span>}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <DiscordEntry teamId={teamId} />
        </aside>
      </div>
      </>
      )}
    </div>
  );
}

function NextMeeting({ m, base }: { m: MeetingSummary & { prep?: { agenda: { title: string }[] } }; base: string }) {
  const agenda = m.prep?.agenda ?? [];
  return (
    <Card className="p-5">
      <p className="text-caption text-brand">{m.scheduledAt ? dateTimeLabel(m.scheduledAt) : "시간 미정"}</p>
      <p className="mt-1 text-title-2 text-ink">{m.title}</p>
      {agenda.length > 0 && (
        <ol className="mt-3 space-y-1.5">
          {agenda.map((a, i) => (
            <li key={i} className="flex gap-2.5 text-body text-ink-2">
              <span className="w-4 shrink-0 text-right tabular-nums text-ink-3">{i + 1}</span>
              {a.title}
            </li>
          ))}
        </ol>
      )}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <AvatarStack names={m.participants} />
        <div className="flex w-full gap-2 sm:w-auto">
          <ButtonLink href={`${base}/meetings/new?from=${m.id}`} variant="secondary" className="flex-1 sm:flex-none">
            준비 고치기
          </ButtonLink>
          <ButtonLink href={`${base}/meetings/${m.id}/live`} className="flex-1 sm:flex-none">
            회의 시작
          </ButtonLink>
        </div>
      </div>
    </Card>
  );
}

// 진행 중인 회의: 내 폰으로 들어와 자막과 카드, 나에게만 오는 말을 본다
function LiveNow({ m, base }: { m: MeetingSummary; base: string }) {
  return (
    <li>
      <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-caption text-danger">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-danger" />
            진행 중
          </p>
          <p className="mt-1 truncate text-title-2 text-ink">{m.title}</p>
          <p className="mt-1 text-caption text-ink-3">내 폰으로 들어오면 미티 자막과 카드를 같이 봐요.</p>
        </div>
        <ButtonLink href={`${base}/meetings/${m.id}/watch`} className="sm:flex-none">
          같이 보기
        </ButtonLink>
      </Card>
    </li>
  );
}

function MeetingRow({ m, base }: { m: MeetingSummary; base: string }) {
  const d = shortDate(m.heldAt);
  return (
    <li>
      <Link href={`${base}/meetings/${m.id}`} className="flex gap-4 px-4 py-4 transition-colors hover:bg-surface-2/50 sm:px-5">
        <span className="flex w-10 shrink-0 flex-col items-center pt-0.5 text-center">
          <span className="text-micro text-ink-3">{d.month}</span>
          <span className="text-title-2 leading-tight tabular-nums text-ink">{d.day}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-title-3 text-ink">{m.title}</span>
            {m.status === "processing" && <Badge tone="brand">정리 중</Badge>}
            {m.status === "error" && <Badge tone="danger">정리 실패</Badge>}
          </span>
          {m.oneLine && <span className="mt-1 line-clamp-2 block text-body text-ink-2">{m.oneLine}</span>}
          {m.status === "done" && (
            <span className="mt-2 flex gap-3 text-caption text-ink-3">
              <span>결정 {m.decisionCount}</span>
              <span>할 일 {m.actionCount}</span>
              {m.kind === "upload" && <span>녹음으로 정리</span>}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}
