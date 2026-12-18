"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { Avatar, Button, Card, Input, Segmented, Select, Toggle, cn } from "@/components/ds";
import { api, failText, type Doc, type Meeting, type MeetingMode, type Member, type PrepDefaults, type RoleKind } from "@/lib/client-api";
import { openMedia, type MediaFail, MEDIA_TEXT } from "@/components/live-ui/media";
import { PageHeader } from "./TeamShell";
import { leftText, minutesText } from "@/lib/live/time-limit";
import { MODE_TEXT, ROLE_KINDS, ROLE_TEXT, participationText, prepProblem, rolesFor, toPrep, type AgendaDraft } from "./prep";

type Props = { teamId: string; defaults: PrepDefaults; members: Member[]; docs: Doc[]; meeting: Meeting | null };

// 회의 준비: 무엇을, 누가, 미티는, 무엇을 보고. 처음엔 다 적고, 두 번째부터는 지난 값이 채워져 확인만 하고 시작한다.
// 폰은 한 줄로 내려가고 시작 버튼이 아래에 붙는다. 데스크톱은 오른쪽에 요약과 시작 버튼.
export function PrepForm({ teamId, defaults, members, docs, meeting }: Props) {
  const tt = defaults.teamTime; // 베타 팀 시간 한도 (없으면 null)
  const timeUp = !!tt && tt.leftSeconds <= 5;
  const router = useRouter();
  const base = meeting?.prep ?? defaults.prep;
  const [title, setTitle] = useState(meeting?.title ?? "");
  const [agenda, setAgenda] = useState<AgendaDraft[]>(base.agenda.length ? base.agenda.map((a) => ({ title: a.title, expected: a.expected.join(", ") })) : [{ title: "", expected: "" }]);
  const [participants, setParticipants] = useState<string[]>(base.participants.length ? base.participants : members.map((m) => m.name));
  const [host, setHost] = useState<string | null>(base.host);
  const [mode, setMode] = useState<MeetingMode>(base.mode);
  const [participation, setParticipation] = useState(base.participation);
  const [roles, setRoles] = useState<Partial<Record<RoleKind, boolean>>>(Object.keys(base.roles).length ? base.roles : rolesFor(base.mode));
  const [docIds, setDocIds] = useState<string[]>(base.docIds.filter((id) => docs.some((d) => d.id === id)));
  const [busy, setBusy] = useState<null | "start" | "save">(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [mic, setMic] = useState<MediaFail | null>(null);
  const [showRoles, setShowRoles] = useState(false);
  const [allCarry, setAllCarry] = useState(false);

  const used = new Set(agenda.map((a) => a.title.trim()));
  const carry = defaults.carryOver.filter((c) => !used.has(c.title));
  const prep = toPrep({ agenda, participants, host, mode, participation, roles, docIds, plannedMinutes: base.plannedMinutes });
  const voiceOf = (name: string) => members.find((m) => m.name === name)?.voice.enrolled;

  const pickMode = (m: MeetingMode) => {
    setMode(m);
    setParticipation(MODE_TEXT[m].participation);
    setRoles(rolesFor(m));
  };

  const save = async (): Promise<string | null> => {
    const p = prepProblem(title, prep);
    if (p) {
      setProblem(p);
      return null;
    }
    setProblem(null);
    try {
      const m = meeting ? await api.updateMeeting(teamId, meeting.id, { title: title.trim(), prep }) : await api.createMeeting(teamId, { title: title.trim(), prep });
      return m.id;
    } catch (e) {
      setProblem(failText(e, "저장하지 못했어요. 잠시 뒤 다시 해 주세요."));
      return null;
    }
  };

  // 시작: 이 터치 안에서 마이크와 소리를 먼저 연다 (openMedia 안에서 await 전에 부른다)
  const start = async () => {
    const p = prepProblem(title, prep); // 마이크를 열기 전에 막을 것부터 (이것도 동기라 터치 안이다)
    if (p) return setProblem(p);
    setBusy("start");
    setMic(null);
    const media = openMedia().catch((e: { kind?: MediaFail }) => {
      setMic(e.kind ?? "other");
      return null;
    });
    const [opened, id] = await Promise.all([media, save()]);
    if (opened && id) router.push(`/t/${teamId}/meetings/${id}/live`);
    else {
      opened?.stream.getTracks().forEach((t) => t.stop());
      setBusy(null);
    }
  };
  const saveOnly = async () => {
    setBusy("save");
    const id = await save();
    if (id) router.push(`/t/${teamId}`);
    else setBusy(null);
  };

  return (
    <div className="mx-auto w-full max-w-[1120px] px-5 pb-32 lg:px-10 lg:pb-16">
      <PageHeader back={{ href: `/t/${teamId}`, label: "회의" }} title={meeting ? "회의 준비 고치기" : "새 회의"} sub={defaults.lastMeetingId && !meeting ? "지난 회의 설정을 가져왔어요. 확인하고 시작하면 돼요." : undefined} />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-12">
        <div className="min-w-0 space-y-8">
          <Section n={1} title="무엇을">
            <Input label="회의 제목" placeholder="예: 배포 준비" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
            <div className="mt-6">
              <p className="mb-2 text-label text-ink">안건</p>
              <ol className="space-y-3">
                {agenda.map((a, i) => (
                  <li key={i} className="grid grid-cols-[20px_minmax(0,1fr)_40px] items-center gap-x-2 gap-y-2 rounded-control border border-line bg-surface-2/50 p-3">
                    <span className="text-center text-caption tabular-nums text-ink-3">{i + 1}</span>
                    <input
                      aria-label={`안건 ${i + 1}`}
                      className="h-10 min-w-0 rounded-[10px] border border-line bg-surface px-3 text-body placeholder:text-ink-3 focus:border-brand focus:outline-none"
                      placeholder="안건"
                      value={a.title}
                      onChange={(e) => setAgenda((xs) => xs.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)))}
                    />
                    <button type="button" aria-label={`안건 ${i + 1} 빼기`} className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] text-ink-3 hover:bg-surface-2 hover:text-ink" onClick={() => setAgenda((xs) => (xs.length > 1 ? xs.filter((_, k) => k !== i) : [{ title: "", expected: "" }]))}>
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                    <input
                      aria-label={`안건 ${i + 1}이 끝날 때 나와야 할 것`}
                      className="col-span-2 col-start-2 h-10 min-w-0 rounded-[10px] border border-line bg-surface px-3 text-caption placeholder:text-ink-3 focus:border-brand focus:outline-none"
                      placeholder="끝날 때 나올 것 (예: 담당, 날짜)"
                      value={a.expected}
                      onChange={(e) => setAgenda((xs) => xs.map((x, k) => (k === i ? { ...x, expected: e.target.value } : x)))}
                    />
                  </li>
                ))}
              </ol>
              <Button variant="quiet" size="sm" className="mt-2" onClick={() => setAgenda((xs) => [...xs, { title: "", expected: "" }])}>
                <Plus className="h-4 w-4" aria-hidden /> 안건 더하기
              </Button>
            </div>
            {carry.length > 0 && (
              <div className="mt-5 rounded-control bg-surface-2 p-4">
                <p className="text-label text-ink">지난 회의에서 남은 것</p>
                <p className="mt-0.5 text-caption text-ink-3">누르면 안건에 넣어요</p>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {(allCarry ? carry : carry.slice(0, 4)).map((c) => (
                    <li key={c.nodeId}>
                      <button
                        type="button"
                        onClick={() => setAgenda((xs) => [...xs.filter((x) => x.title.trim()), { title: c.title, expected: c.type === "action" ? "담당, 기한" : "" }])}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-line bg-surface px-3 py-1.5 text-left text-caption text-ink hover:border-line-strong"
                      >
                        <Plus className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-hidden />
                        {c.title}
                        <span className="text-ink-3">{c.type === "action" ? (c.owner ? c.owner : "담당 없음") : "못 정함"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {carry.length > 4 && (
                  <button type="button" className="mt-3 text-label text-brand hover:underline" aria-expanded={allCarry} onClick={() => setAllCarry((v) => !v)}>
                    {allCarry ? "접기" : `${carry.length - 4}개 더 보기`}
                  </button>
                )}
              </div>
            )}
          </Section>

          <Section n={2} title="누가">
            {members.length === 0 ? (
              <p className="text-body text-ink-3">팀원이 없어요. 설정에서 팀원을 더하면 여기서 고를 수 있어요.</p>
            ) : (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {members.map((m) => {
                  const on = participants.includes(m.name);
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        aria-pressed={on}
                        onClick={() => setParticipants((xs) => (on ? xs.filter((x) => x !== m.name) : [...xs, m.name]))}
                        className={cn("flex min-h-14 w-full items-center gap-3 rounded-control border px-3 py-2 text-left transition-colors", on ? "border-brand bg-brand-soft" : "border-line bg-surface hover:border-line-strong")}
                      >
                        <Avatar name={m.name} size={32} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-body font-medium text-ink">{m.name}</span>
                          <span className="block text-caption text-ink-3">{m.voice.enrolled ? "목소리 등록됨" : "목소리 등록 전"}</span>
                        </span>
                        <span aria-hidden className={cn("flex h-5 w-5 items-center justify-center rounded-full border", on ? "border-brand bg-brand text-brand-ink" : "border-line-strong")}>
                          {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {participants.length === 1 && <p className="mt-3 text-caption text-ink-2">한 명이면 미티와 둘이 하는 회의예요.</p>}
            {participants.length > 0 && (
              <Select label="진행하는 사람" className="mt-5" value={prep.host ?? ""} onChange={(e) => setHost(e.target.value)} help="미티의 설정을 바꾸고 손 든 것을 받는 사람이에요">
                {prep.participants.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
            )}
          </Section>

          <Section n={3} title="미티는">
            <Segmented label="회의 종류" className="w-full" value={mode} onChange={pickMode} items={(Object.keys(MODE_TEXT) as MeetingMode[]).map((k) => ({ key: k, label: MODE_TEXT[k].label }))} />
            <p className="mt-2 text-caption text-ink-3">{MODE_TEXT[mode].line}</p>

            <div className="mt-6">
              <div className="flex items-baseline justify-between">
                <label htmlFor="participation" className="text-label text-ink">
                  참여도
                </label>
                <span className="text-caption text-ink-2">
                  <span className="tabular-nums">{participation}</span> {participationText(participation)}
                </span>
              </div>
              <input id="participation" type="range" min={0} max={10} step={1} value={participation} onChange={(e) => setParticipation(Number(e.target.value))} className="mt-3 h-11 w-full accent-[var(--brand)]" aria-valuetext={`${participation}, ${participationText(participation)}`} />
              <div className="flex justify-between text-micro text-ink-3">
                <span>조용히</span>
                <span>적극적으로</span>
              </div>
            </div>

            <button type="button" className="mt-5 text-label text-brand hover:underline" aria-expanded={showRoles} onClick={() => setShowRoles((v) => !v)}>
              {showRoles ? "역할 접기" : `역할 자세히 (${ROLE_KINDS.filter((r) => roles[r]).length}개 켬)`}
            </button>
            {showRoles && (
              <ul className="mt-3 divide-y divide-line rounded-control border border-line">
                {ROLE_KINDS.map((r) => (
                  <li key={r} className="flex items-center gap-3 px-4 py-3">
                    <span className="min-w-0 flex-1">
                      <span className="block text-body text-ink">{ROLE_TEXT[r].label}</span>
                      <span className="block text-caption text-ink-3">{ROLE_TEXT[r].line}</span>
                    </span>
                    <Toggle label={ROLE_TEXT[r].label} checked={!!roles[r]} onChange={(v) => setRoles((x) => ({ ...x, [r]: v }))} />
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section n={4} title="무엇을 보고">
            {docs.length === 0 ? (
              <p className="text-body text-ink-3">올린 자료가 없어요. 설정의 연동에서 자료를 올리면 미티가 회의 중에 찾아 봐요.</p>
            ) : (
              <ul className="space-y-2">
                {docs.map((d) => {
                  const on = docIds.includes(d.id);
                  return (
                    <li key={d.id} className="flex items-center gap-3 rounded-control border border-line bg-surface px-4 py-3">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body text-ink">{d.title}</span>
                        <span className="block text-caption text-ink-3">사실 {d.factCount}개</span>
                      </span>
                      <Toggle label={`${d.title} 보기`} checked={on} onChange={(v) => setDocIds((xs) => (v ? [...xs, d.id] : xs.filter((x) => x !== d.id)))} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        </div>

        {/* 요약과 시작: 데스크톱은 오른쪽, 폰은 아래 고정 */}
        <aside aria-label="회의 준비 요약" className="lg:sticky lg:top-10 lg:self-start">
          <Card className="hidden p-5 lg:block">
            <h2 className="text-label font-semibold text-ink">미티가 이렇게 들어가요</h2>
            <dl className="mt-4 space-y-2.5 text-body">
              <Sum k="안건">{prep.agenda.length}개</Sum>
              <Sum k="참석">{prep.participants.length}명</Sum>
              <Sum k="목소리 등록">
                {prep.participants.filter(voiceOf).length}/{prep.participants.length}
              </Sum>
              <Sum k="종류">{MODE_TEXT[mode].label}</Sum>
              <Sum k="참여도">{participation}</Sum>
              <Sum k="자료">{docIds.length}개</Sum>
            </dl>
            <Messages problem={problem} mic={mic} />
            <div className="mt-5 space-y-2">
              <Button block size="lg" onClick={start} loading={busy === "start"} disabled={!!busy || timeUp}>
                회의 시작
              </Button>
              <Button block variant="secondary" onClick={saveOnly} loading={busy === "save"} disabled={!!busy}>
                저장만 하기
              </Button>
            </div>
            <p className="mt-3 text-caption text-ink-3">시작을 누르면 마이크를 켜요.</p>
            {tt && <TeamTimeLine tt={tt} className="mt-1" />}
          </Card>
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 px-5 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur lg:hidden">
        <Messages problem={problem} mic={mic} compact />
        {tt && <TeamTimeLine tt={tt} className="mb-2" />}
        <div className="flex gap-2">
          <Button variant="secondary" size="lg" onClick={saveOnly} loading={busy === "save"} disabled={!!busy}>
            저장
          </Button>
          <Button size="lg" className="flex-1" onClick={start} loading={busy === "start"} disabled={!!busy || timeUp}>
            회의 시작
          </Button>
        </div>
      </div>
    </div>
  );
}

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`prep-${n}`}>
      <h2 id={`prep-${n}`} className="mb-4 flex items-center gap-2.5 text-title-3 text-ink">
        <span aria-hidden className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface-3 text-micro text-ink-2">
          {n}
        </span>
        {title}
      </h2>
      <Card className="p-4 sm:p-5">{children}</Card>
    </section>
  );
}

function Sum({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ink-3">{k}</dt>
      <dd className="tabular-nums text-ink">{children}</dd>
    </div>
  );
}

function Messages({ problem, mic, compact }: { problem: string | null; mic: MediaFail | null; compact?: boolean }) {
  if (!problem && !mic) return null;
  return (
    <div role="alert" className={cn("space-y-1 text-caption text-danger", compact ? "mb-2" : "mt-4")}>
      {problem && <p>{problem}</p>}
      {mic && <p>{MEDIA_TEXT[mic]}</p>}
    </div>
  );
}

// 베타 팀 시간: 회의를 모두 합쳐 totalMinutes까지. 다 쓰면 시작 단추를 막는다
export function TeamTimeLine({ tt, className }: { tt: NonNullable<PrepDefaults["teamTime"]>; className?: string }) {
  if (tt.leftSeconds <= 5) return <p className={cn("text-caption text-danger", className)}>베타 시간을 다 썼어요. 팀마다 회의를 모두 합쳐 {minutesText(tt.totalMinutes)}까지예요.</p>;
  return (
    <p className={cn("text-caption text-ink-2", className)}>
      베타 남은 시간 {leftText(tt.leftSeconds)} (팀마다 모두 합쳐 {minutesText(tt.totalMinutes)})
    </p>
  );
}
