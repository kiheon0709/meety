import Link from "next/link";
import { AutoRefresh } from "@/components/app/AutoRefresh";
import { notFound } from "next/navigation";
import { CircleCheck, CircleDashed, CircleAlert } from "lucide-react";
import { serverApi, NotFound } from "@/lib/client-api/server";
import type { ChecklistItem, MeetingResult, MeetyAction, Utterance } from "@/lib/client-api/server";
import { AvatarStack, Avatar, Badge, ButtonLink, Card, EmptyState, MeetyFace, SectionHead, Spinner } from "@/components/ds";
import { PageHeader } from "@/components/app/TeamShell";
import { ChangeCard } from "@/components/app/ChangeCard";
import { ResultTabs } from "@/components/app/ResultTabs";
import { SpeakerFix } from "@/components/app/SpeakerFix";
import { roleName } from "@/components/live-ui/view-model";
import { LiveCard } from "@/components/live-ui/LiveCard";
import { checkCanvas } from "@/components/meety/canvas";
import type { ActionKind } from "@/lib/live/contract";
import { dateLabel, dueLabel, minutesLabel, plain, speakerName, timeLabel, usd } from "@/components/app/format";
import { canReprocess } from "@/server/stuck";
import { retention } from "@/server/retention-config";
import { teamLimitLine, teamMaxMinutes } from "@/lib/live/time-limit";
import { ReprocessButton } from "./ReprocessButton";
import { groupResult } from "@/components/app/result-groups";
import { STATUS_LABEL, TYPE_LABEL } from "@/components/app/labels";

export const metadata = { title: "회의 정리" };

export default async function MeetingPage({ params, searchParams }: PageProps<"/t/[team]/meetings/[id]">) {
  const { team: teamId, id } = await params;
  const justEnded = (await searchParams).ended === "1"; // 회의 중 화면에서 막 끝내고 넘어옴
  const api = await serverApi();
  const meeting = await api.meeting(teamId, id).catch((e) => {
    if (e instanceof NotFound) notFound();
    throw e;
  });
  const base = `/t/${teamId}`;
  const [result, lines] = await Promise.all([api.meetingResult(teamId, id), api.utterances(teamId, id)]);
  // 임시 화자("화자 N") 고치기: 정리가 끝난 회의에서만 (아니면 409)
  const fix = result && lines.some((l) => l.speakerLabel)
    ? await Promise.all([api.speakers(teamId, id).catch(() => ({ items: [] })), api.team(teamId), api.members(teamId)]).then(([sp, team, members]) => {
        const myName = members.find((m) => m.id === team.myMemberId)?.name;
        return { items: sp.items, members: members.map((m) => ({ id: m.id, name: m.name })), canFix: team.myRole === "owner" || (!!myName && meeting.participants.includes(myName)) };
      })
    : null;
  const when = `${dateLabel(meeting.heldAt)} ${timeLabel(meeting.heldAt)}`;
  const stuck = canReprocess(meeting); // 정리가 멈췄거나(15분 넘게) 실패함
  const transcriptGone = retention().on && meeting.status === "done"; // 베타 판: 정리가 끝나면 받아쓴 글을 지운다

  return (
    <div className="mx-auto w-full max-w-[1120px] px-5 lg:px-10">
      <PageHeader back={{ href: base, label: "회의" }} title={meeting.title} sub={when} />
      {justEnded && teamMaxMinutes() > 0 && <p className="-mt-2 mb-4 text-caption text-ink-2">{teamLimitLine(teamMaxMinutes())}. 남은 시간은 회의 준비 화면에 나와요.</p>}

      {!result ? (
        <Card className="mb-16">
          {meeting.status === "processing" || (justEnded && meeting.status === "planned") ? (
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <AutoRefresh />
              <Spinner label="정리 중" />
              <p className="mt-3 text-title-3">미티가 회의를 정리하고 있어요</p>
              <p className="mt-1 text-body text-ink-2">{meeting.processing?.detail ?? "몇 분 걸려요"}. 끝나면 이 화면에 나와요.</p>
              {stuck && (
                <>
                  <p className="mt-4 text-body text-ink-2">정리가 오래 멈춰 있어요. 다시 정리해 볼까요?</p>
                  <ReprocessButton teamId={teamId} meetingId={id} />
                </>
              )}
            </div>
          ) : meeting.status === "error" ? (
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <p className="text-title-3">회의를 정리하다가 멈췄어요</p>
              <p className="mt-1 text-body text-ink-2">받아쓴 글은 남아 있어요. 다시 정리할 수 있어요.</p>
              <ReprocessButton teamId={teamId} meetingId={id} />
            </div>
          ) : meeting.status === "live" ? (
            <EmptyState title="지금 회의 중이에요" body="내 폰으로 들어오면 미티 자막과 카드, 나에게만 오는 말을 같이 봐요." action={<ButtonLink href={`${base}/meetings/${id}/watch`}>같이 보기</ButtonLink>} />
          ) : meeting.status === "planned" ? (
            <EmptyState title="아직 열지 않은 회의예요" action={<ButtonLink href={`${base}/meetings/${id}/live`}>회의 시작</ButtonLink>} />
          ) : (
            <EmptyState title="정리된 내용이 없어요" face={false} />
          )}
        </Card>
      ) : (
        <Result
          result={result}
          lines={lines}
          transcriptGone={transcriptGone}
          participants={known(meeting.participants).length ? known(meeting.participants) : known(meeting.prep?.participants ?? [])}
          base={base}
          speakers={fix && <SpeakerFix teamId={teamId} meetingId={id} initial={fix.items} members={fix.members} canFix={fix.canFix} voiceHref={`${base}/settings/voice`} />}
        />
      )}
    </div>
  );
}

// 목소리를 등록하지 않으면 회의 기록의 참석자가 "?"로 남는다. 모르는 이름은 빼고, 다 모르면 회의 준비의 참석자
const known = (names: string[]) => names.filter((n) => n && n.trim() !== "?");

function Result({ result, lines, transcriptGone, participants, base, speakers }: { result: MeetingResult; lines: Utterance[]; transcriptGone: boolean; participants: string[]; base: string; speakers?: React.ReactNode }) {
  const { changed, added, open, opinions } = groupResult(result.decisions);
  const openActions = result.actions.filter((a) => a.status === "open");
  const carry = carryOver(result);
  return (
    <div className="grid gap-10 pb-16 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-12">
      <div className="min-w-0 space-y-12">
        <section aria-label="요약">
          <p className="text-title-3 font-medium leading-relaxed text-ink">{plain(result.oneLine)}</p>
          <dl className="mt-5 grid grid-cols-3 divide-x divide-line rounded-card border border-line bg-surface py-4 text-center">
            <Num label="정한 것" n={changed.length + added.length} />
            <Num label="할 일" n={openActions.length} />
            <Num label="확인 필요" n={result.pendingReview} warn={result.pendingReview > 0} />
          </dl>
        </section>

        {speakers}

        {changed.length > 0 && (
          <section aria-labelledby="h-changed">
            <SectionHead id="h-changed" title={`바뀐 결정 ${changed.length}`} />
            <div className="space-y-3">
              {changed.map((c) => (
                <ChangeCard key={`${c.commitId}:${c.node.id}`} c={c} />
              ))}
            </div>
          </section>
        )}

        <section aria-labelledby="h-decided">
          <SectionHead id="h-decided" title="정한 것과 할 일" />
          <div className="space-y-6">
            {added.length > 0 ? <Decided items={added} /> : changed.length === 0 && <p className="text-body text-ink-3">정한 것은 없어요.</p>}
            {result.actions.length > 0 && <Todos actions={result.actions} />}
          </div>
        </section>

        {open.length > 0 && (
          <section aria-labelledby="h-open">
            <SectionHead id="h-open" title={`아직 안 정한 것 ${open.length}`} />
            <Notes items={open} />
          </section>
        )}

        {opinions.length > 0 && (
          <section aria-labelledby="h-opinions">
            <SectionHead id="h-opinions" title={`나온 의견 ${opinions.length}`} />
            <Notes items={opinions} />
          </section>
        )}

        <section aria-labelledby="h-meety">
          <SectionHead id="h-meety" title="미티가 짚은 순간" />
          <MeetyTimeline items={result.meetyActions} lines={lines} />
        </section>

        <section aria-labelledby="h-carry">
          <SectionHead id="h-carry" title="다음 회의로 넘길 것" />
          <Carry carry={carry} pending={result.pendingReview} base={base} decided={changed.length + added.length > 0} />
        </section>

        <ResultTabs
          panels={[
            { key: "agenda", label: "안건", count: result.checklist.length, node: <Agenda items={result.checklist} /> },
            { key: "transcript", label: "녹취", node: <Transcript lines={lines} gone={transcriptGone} /> },
          ]}
        />
      </div>

      <aside aria-label="이 회의" className="space-y-6 lg:sticky lg:top-10 lg:self-start">
        <Card className="p-5">
          <h2 className="mb-3 text-label font-semibold text-ink">이 회의</h2>
          <dl className="space-y-3 text-body">
            <Row k="참석">
              {participants.length ? <AvatarStack names={participants} size={24} /> : <span className="text-ink-3">기록 없음</span>}
            </Row>
            {result.usage && result.usage.minutes > 0 && <Row k="길이">{minutesLabel(result.usage.minutes)}</Row>}
            {result.usage && result.usage.totalCostUsd > 0 && <Row k="비용">{usd(result.usage.totalCostUsd)}</Row>}
            {result.topics.length > 0 && <Row k="주제">{result.topics.slice(0, 6).join(", ")}</Row>}
          </dl>
        </Card>
        <ButtonLink href={`${base}/meetings/new`} variant="secondary" block>
          다음 회의 준비
        </ButtonLink>
      </aside>
    </div>
  );
}

// 다음 회의로 넘길 것: 안건에서 안 나온 것, 담당이 빈 할 일
function carryOver(r: MeetingResult) {
  return [
    ...r.checklist.filter((c) => c.status !== "done").map((c) => ({ title: `${c.agenda}: ${c.expected}`, why: c.status === "no_owner" ? "담당 없음" : "못 정함" })),
    ...r.actions.filter((a) => a.status === "open" && !a.owner).map((a) => ({ title: a.title, why: "담당 없음" })),
  ];
}

function Carry({ carry, pending, base, decided }: { carry: { title: string; why: string }[]; pending: number; base: string; decided: boolean }) {
  if (!carry.length && !pending) return <p className="text-body text-ink-3">{decided ? "넘길 것이 없어요. 이 회의에서 다 정했어요." : "넘길 것이 없어요."}</p>;
  return (
    <div className="space-y-3">
      {carry.length > 0 && (
        <ul className="divide-y divide-line rounded-card border border-line bg-surface">
          {carry.map((c, i) => (
            <li key={i} className="flex items-start justify-between gap-3 px-4 py-3">
              <span className="text-body text-ink">{c.title}</span>
              <span className="shrink-0 text-caption text-warn">{c.why}</span>
            </li>
          ))}
        </ul>
      )}
      {pending > 0 && (
        <p className="text-body text-ink-2">
          팀 확인을 기다리는 변경이 {pending}개 있어요.{" "}
          <Link href={`${base}/decisions?view=review`} className="text-brand underline underline-offset-2">
            확인하러 가기
          </Link>
        </p>
      )}
      <p className="text-caption text-ink-3">다음 회의를 준비하면 넘길 것이 안건 후보로 먼저 나와요.</p>
      <ButtonLink href={`${base}/meetings/new`} variant="secondary" className="lg:hidden">
        다음 회의 준비
      </ButtonLink>
    </div>
  );
}

// 새로 정한 것: 한 줄씩 (전과 후가 없으니 카드 대신 목록). 확인이 필요한 것은 표시
function Decided({ items }: { items: MeetingResult["decisions"] }) {
  return (
    <ul className="divide-y divide-line rounded-card border border-line bg-surface">
      {items.map((c) => (
        <li key={`${c.commitId}:${c.node.id}`} className="px-4 py-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-caption text-ink-3">{c.node.topic}</p>
              <p className="text-body font-medium text-ink">{c.node.title}</p>
            </div>
            {c.review === "pending" ? <Badge tone="warn">확인 필요</Badge> : <Badge tone="ok">확정</Badge>}
          </div>
          {c.reason && <p className="mt-1 text-caption text-ink-3">{plain(c.reason)}</p>}
        </li>
      ))}
    </ul>
  );
}

// 아직 안 정한 것, 나온 의견: 한 줄씩. 확정 표시 없이 종류(안건, 제안, 의견, 사실)와 누구 말인지만
function Notes({ items }: { items: MeetingResult["decisions"] }) {
  return (
    <ul className="divide-y divide-line rounded-card border border-line bg-surface">
      {items.map((c) => (
        <li key={`${c.commitId}:${c.node.id}`} className="px-4 py-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-caption text-ink-3">
                {c.node.topic}
                {c.node.owner && c.node.type !== "question" ? ` · ${speakerName(c.node.owner)}` : ""}
              </p>
              <p className="text-body text-ink">{c.node.title}</p>
            </div>
            <Badge>{c.node.type === "decision" ? STATUS_LABEL.proposed : c.node.type === "claim" && c.node.status !== "open" ? STATUS_LABEL[c.node.status] : TYPE_LABEL[c.node.type]}</Badge>
          </div>
          {c.node.body && <p className="mt-1 text-caption text-ink-3">{plain(c.node.body)}</p>}
        </li>
      ))}
    </ul>
  );
}

function Num({ label, n, warn }: { label: string; n: number; warn?: boolean }) {
  return (
    <div>
      <dt className="text-caption text-ink-3">{label}</dt>
      <dd className={`mt-0.5 text-title-2 tabular-nums ${warn ? "text-warn" : "text-ink"}`}>{n}</dd>
    </div>
  );
}
function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-ink-3">{k}</dt>
      <dd className="text-right text-ink">{children}</dd>
    </div>
  );
}

function Todos({ actions }: { actions: MeetingResult["actions"] }) {
  return (
    <ul className="divide-y divide-line rounded-card border border-line bg-surface">
      {actions.map((a, i) => (
        <li key={`${a.nodeId}:${i}`} className="flex items-start gap-3 px-4 py-3.5">
          <span aria-hidden className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border-[1.5px] ${a.status === "done" ? "border-ok bg-ok text-white" : "border-line-strong"}`}>
            {a.status === "done" && <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2"><path d="M2.5 6.2l2.3 2.3 4.7-5" /></svg>}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block text-body ${a.status === "done" ? "text-ink-3 line-through" : "text-ink"}`}>{a.title}</span>
            <span className="mt-0.5 flex gap-2 text-caption">
              {a.owner ? <span className="text-ink-2">{a.owner}</span> : <span className="text-warn">담당 없음</span>}
              {a.due && <span className="text-ink-3">{dueLabel(a.due)}까지</span>}
            </span>
          </span>
          <span className="sr-only">{a.status === "done" ? "끝냄" : "열림"}</span>
        </li>
      ))}
    </ul>
  );
}

const CHECK: Record<ChecklistItem["status"], { icon: typeof CircleCheck; label: string; cls: string }> = {
  done: { icon: CircleCheck, label: "정해짐", cls: "text-ok" },
  open: { icon: CircleDashed, label: "아직", cls: "text-ink-3" },
  no_owner: { icon: CircleAlert, label: "담당 없음", cls: "text-warn" },
};
function Agenda({ items }: { items: ChecklistItem[] }) {
  if (!items.length) return <p className="text-body text-ink-3">안건 없이 연 회의예요.</p>;
  return (
    <ul className="space-y-2">
      {items.map((c, i) => {
        const s = CHECK[c.status];
        const Icon = s.icon;
        return (
          <li key={i} className="flex gap-3 rounded-card border border-line bg-surface px-4 py-3.5">
            <Icon aria-hidden className={`mt-0.5 h-5 w-5 shrink-0 ${s.cls}`} />
            <div className="min-w-0 flex-1">
              <p className="text-body font-medium text-ink">{c.agenda}</p>
              <p className="text-caption text-ink-3">{c.expected}</p>
              {c.note && <p className="mt-1.5 text-body text-ink-2">{plain(c.note)}</p>}
            </div>
            <span className={`shrink-0 text-caption ${s.cls}`}>{s.label}</span>
          </li>
        );
      })}
    </ul>
  );
}

const CHANNEL: Record<MeetyAction["channel"], string> = { speak: "말함", hand: "손 듦", card: "카드", private: "따로 알림" };
// 미티가 회의 중에 한 일을 순서대로. 계약에 시각이 없어서, 말한 것은 녹취의 미티 줄과 글이 맞으면 그 시각을 쓴다
function MeetyTimeline({ items, lines }: { items: MeetyAction[]; lines: Utterance[] }) {
  if (!items.length) return <p className="text-body text-ink-3">미티가 회의 중에 짚은 것은 없어요. 녹음으로 정리한 회의도 여기가 비어요.</p>;
  const meety = lines.filter((l) => l.speaker === "미티" && l.at);
  const timeOf = (a: MeetyAction) => {
    if (a.channel !== "speak") return null;
    const head = a.text.slice(0, 12);
    return meety.find((l) => l.text.startsWith(head))?.at ?? null;
  };
  return (
    <ol className="relative space-y-4 border-l border-line pl-5">
      {items.map((a, i) => {
        const at = timeOf(a);
        // 그때 화면에 띄운 카드 (리서치 수치와 출처, 두 입장 기준표). 모르는 꼴은 버리고 막대, 흐름은 글로 낮춘다
        const card = a.canvas ? checkCanvas(a.canvas) : null;
        return (
          <li key={i} className="relative">
            <span aria-hidden className={`absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-surface ${a.channel === "hand" ? "bg-warn" : "bg-brand"}`} />
            <p className="flex items-center gap-2 text-caption text-ink-3">
              <span className="font-medium text-ink-2">{CHANNEL[a.channel]}</span>
              {roleName(a.kind as ActionKind) && <span>{roleName(a.kind as ActionKind)}</span>}
              {at && <span className="tabular-nums">{timeLabel(at)}</span>}
            </p>
            {!(a.channel === "card" && card) && <p className="mt-0.5 text-body text-ink">{a.channel === "private" ? `${a.to === "host" ? "진행하는 사람" : `${a.to ?? "진행하는 사람"} 님`}에게만 보낸 말: ${plain(a.text)}` : plain(a.text)}</p>}
            {card ? (
              <LiveCard spec={card} rows={6} className="mt-2" />
            ) : a.evidence?.[0] && (
              <p className="mt-1 text-caption text-ink-3">
                {plain(a.evidence[0].label)}
                {a.evidence[0].quote && <> &ldquo;{a.evidence[0].quote}&rdquo;</>}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Transcript({ lines, gone }: { lines: Utterance[]; gone: boolean }) {
  if (!lines.length) return <p className="text-body text-ink-3">{gone ? "받아쓴 글은 정리가 끝나서 지웠어요." : "녹취가 없어요."}</p>;
  return (
    <ol className="space-y-4">
      {lines.map((l) => (
        <li key={l.id} className="flex gap-3">
          {l.speaker === "미티" ? <MeetyFace size={28} /> : <Avatar name={speakerName(l.speaker)} size={28} />}
          <div className="min-w-0">
            <p className="text-caption text-ink-3">
              <span className="mr-2 font-medium text-ink-2">{speakerName(l.speaker)}</span>
              {l.at && timeLabel(l.at)}
            </p>
            <p className="text-body text-ink">{l.text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
