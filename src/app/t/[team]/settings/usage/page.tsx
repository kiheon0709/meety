import { serverApi } from "@/lib/client-api/server";
import type { UsageKind } from "@/lib/client-api/server";
import { Card, EmptyState, SectionHead } from "@/components/ds";
import { SettingsHeader } from "@/components/app/settings/SettingsHeader";
import { LimitsForm } from "@/components/app/settings/LimitsForm";
import { Meter } from "@/components/app/Meter";
import { dateLabel, minutesLabel, usd } from "@/components/app/format";

export const metadata = { title: "사용량과 한도" };

const KIND: Record<UsageKind, string> = {
  live_model: "회의 중 미티",
  post_meeting: "회의 뒤 정리",
  briefing: "다음 회의 준비",
  ask: "미티에게 묻기",
  doc_extract: "자료 읽기",
  stt: "받아쓰기",
  tts: "미티 목소리",
};

// 회의 중 모델 호출의 쓰임. 판단 한 번(watch)이 일곱 역할을 같이 보아서 역할마다 나누지 않는다 (계약 UsageRes.byRole)
const USE: Record<string, string> = {
  watch: "말마다 끼어들지 판단",
  decide: "판단할 말인지 먼저 가르기", // 앞단 결정 (12/8부터 사용량에 남는다, src/server/usage.ts liveStatsToRecord)
  speak: "할 말 만들기",
  verify: "말하기 전 근거 확인",
  summarize: "중간 요약",
  plan: "먼저 꺼낼 것 고르기",
  extract: "자료에서 사실 뽑기",
};

export default async function UsageSettings({ params }: PageProps<"/t/[team]/settings/usage">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const [team, u] = await Promise.all([api.team(teamId), api.usage(teamId)]);
  const [y, m] = u.month.split("-").map(Number);
  return (
    <div className="mx-auto w-full max-w-[720px] space-y-10 px-5 pb-16 lg:px-10">
      <SettingsHeader teamId={teamId} title="사용량과 한도" sub={`${y}년 ${m}월`} />
      <Card className="space-y-6 p-5">
        <Meter label="회의 시간" used={u.used.meetingMinutes} limit={u.limits.monthlyMeetingMinutes} text={`${minutesLabel(u.used.meetingMinutes)} / ${minutesLabel(u.limits.monthlyMeetingMinutes)}`} />
        <Meter label="금액" used={u.used.totalCostUsd} limit={u.limits.monthlyCostUsd} text={`${usd(u.used.totalCostUsd)} / ${usd(u.limits.monthlyCostUsd)}`} />
        <p className="text-caption text-ink-3">
          한도에 닿으면 새 회의를 시작할 수 없어요. 하던 회의는 끝까지 이어져요. 회의 하나는 {usd(u.limits.perMeetingCostUsd)}까지 쓰면 미티가 조용해져요.
        </p>
      </Card>

      <section aria-labelledby="h-by-meeting">
        <SectionHead id="h-by-meeting" title="회의별" />
        {u.byMeeting.length === 0 ? (
          <Card>
            <EmptyState face={false} title="이번 달에 쓴 게 없어요" />
          </Card>
        ) : (
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {u.byMeeting.map((b) => (
              <li key={b.meetingId} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body text-ink">{b.title}</p>
                  <p className="text-caption text-ink-3">
                    {dateLabel(b.heldAt)}, {minutesLabel(b.usage.minutes)}
                  </p>
                </div>
                <span className="text-body tabular-nums text-ink">{usd(b.usage.totalCostUsd)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {u.byKind.length > 0 && (
        <section aria-labelledby="h-by-kind">
          <SectionHead id="h-by-kind" title="어디에 썼나" />
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {[...u.byKind]
              .sort((a, b) => b.costUsd - a.costUsd)
              .map((k) => (
                <li key={k.kind} className="flex items-center justify-between px-4 py-3">
                  <span className="text-body text-ink">{KIND[k.kind] ?? k.kind}</span>
                  <span className="text-body tabular-nums text-ink-2">{usd(k.costUsd)}</span>
                </li>
              ))}
          </ul>
        </section>
      )}

      {(u.byRole ?? []).length > 0 && (
        <section aria-labelledby="h-by-role">
          <SectionHead id="h-by-role" title="회의 중 미티가 쓴 곳" />
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {[...u.byRole]
              .sort((a, b) => b.costUsd - a.costUsd)
              .map((r) => (
                <li key={r.role} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-body text-ink">{USE[r.role] ?? r.role}</p>
                    <p className="text-caption text-ink-3">
                      <span className="tabular-nums">{r.calls.toLocaleString("ko-KR")}</span>번
                    </p>
                  </div>
                  <span className="text-body tabular-nums text-ink-2">{usd(r.costUsd)}</span>
                </li>
              ))}
          </ul>
          <p className="mt-2 text-caption text-ink-3">판단 한 번이 미티의 역할 일곱 개를 같이 봐서, 역할마다 나누지 않아요.</p>
        </section>
      )}

      {team.myRole === "owner" && (
        <section aria-labelledby="h-limits">
          <SectionHead id="h-limits" title="한도 바꾸기" />
          <LimitsForm teamId={teamId} limits={u.limits} />
        </section>
      )}
    </div>
  );
}
