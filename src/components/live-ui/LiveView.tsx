"use client";
import dynamic from "next/dynamic";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AudioLines, ClipboardList, Lock, MessageSquareText, SlidersHorizontal, UserPlus, VolumeX, Volume2, X } from "lucide-react";
import { Avatar, Badge, Button, Input, MeetyFace, Sheet, Toggle, cn } from "@/components/ds";
import { agendaProgress, type LiveState } from "@/components/live/state";
import type { AgendaItem, CanvasSpec, RoleKind } from "@/lib/live/contract";
import { ROLE_KINDS, ROLE_TEXT, participationText } from "@/components/app/prep";
import { josa } from "@/components/app/format";
import { clock, liveView, noticeText, plain } from "./view-model";
import { LiveCard } from "./LiveCard";
import { EnrollLive } from "./EnrollLive";
import type { Banner } from "./device";

// 3D(three.js, 약 290KB)는 늦게 불러온다. 오는 동안 같은 자리에 2D 얼굴을 둬서 빈칸이 생기지 않게
const Avatar3D = dynamic(() => import("@/components/meety/Avatar3D"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center">
      <MeetyFace size={180} />
    </div>
  ),
});

export type LiveActions = {
  respond: (actionId: string, accept: boolean) => void;
  hush: () => void; // 조용히: 강도 낮춤 + 지금 말 끊기
  unhush: () => void;
  end: () => void;
  enroll?: (name: string | null) => void; // 실제 연결일 때만. 회의 중 목소리 등록
  participation: (n: number) => void; // 참여도 다이얼 0~10
  roles: (r: Partial<Record<RoleKind, boolean>>) => void; // 역할 켜기, 끄기 (7개 다 싣는다)
  seen: (actionId: string) => void; // 나(호스트)에게만 온 말을 읽음
  nameSpeaker?: (label: string, name: string) => void; // 임시 화자("화자 1")가 누구인지 골랐음 (음성 서버와 두뇌로, 회의 뒤 고치기 칸에도 미리)
};

// 목소리를 등록 안 한 사람에게 음성 서버가 붙이는 임시 이름 ("화자 1")
export const TEMP_SPEAKER = /^화자 \d+$/;

type Start = { participation: number; roles: Partial<Record<RoleKind, boolean>> };
const SHOW_MS = 60_000; // 따로 뜬 카드를 두는 시간 (두뇌가 ttlMs를 주면 그것)

// 가벼운 마스코트: 폰 폭이거나 코어, 메모리가 적은 기기. 처음 3초가 24fps 밑이면 2D 얼굴로 바꾼다
const isLite = () => matchMedia("(max-width: 640px)").matches || (navigator.hardwareConcurrency ?? 8) <= 4 || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
const noSub = () => () => {};

const subscribeReduced = (cb: () => void) => {
  const m = matchMedia("(prefers-reduced-motion: reduce)");
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

// 회의 중 화면. LiveState를 그대로 받아 그린다. 연결(transport)은 부르는 쪽(LiveRoom)이 맡는다.
// 폰: 위 띠, 미티, 상태 글, 자막, 손 든 것, 아래 조작 막대. 받아쓰기는 시트.
// 데스크톱(lg): 왼쪽 무대 + 오른쪽 받아쓰기 칸.
// member: 멤버 폰으로 같이 보기. 미티 설정, 조용히, 목소리 등록, 회의 끝내기는 호스트 몫이라 없고 나가기만 있다.
// shareHref: 호스트 화면에서 팀원에게 줄 같이 보기 주소
export function LiveView({ state, title, elapsed, left, actions, mock, still, people = [], agenda = [], start, me, member, shareHref, memberNote, banner, notice, onSound, onRetry }: { state: LiveState; title: string; elapsed: number; left?: number | null; actions: LiveActions; mock?: boolean; still?: boolean; people?: string[]; agenda?: AgendaItem[]; start?: Start; me?: string; member?: boolean; shareHref?: string; memberNote?: string; banner?: Banner | null; notice?: { id: number; text: string; tone: string } | null; onSound?: () => void; onRetry?: () => void }) {
  const v = liveView(state, me ? { me, host: false } : undefined);
  const text = useSteady(v.text, 150);
  const [sheet, setSheet] = useState<null | "transcript" | "enroll" | "end" | "notes" | "settings" | "share">(null);
  // 임시 화자 이름 고르기: 이 화면에서는 바로 그 이름으로 보이고, 회의 뒤 고치기 칸에 미리 채워진다
  const [names, setNames] = useState<Record<string, string>>({});
  const [naming, setNaming] = useState<string | null>(null);
  const canName = !member && people.length > 0;
  const who = { names, onPick: canName ? setNaming : undefined };
  // 따로 뜬 카드: 정해진 시간이 지나거나 닫으면 내린다 (정리 시트에서 다시 볼 수 있다)
  const [closed, setClosed] = useState<string | null>(null);
  const fresh = useFresh(v.shown?.actionId, v.shown?.ttlMs ?? SHOW_MS);
  const shown = v.shown && fresh && closed !== v.shown.actionId ? v.shown : null;
  const dial = v.participation ?? start?.participation ?? 5;
  const roles = { ...Object.fromEntries(ROLE_KINDS.map((r) => [r, true])), ...(start?.roles ?? {}), ...(v.roles ?? {}) } as Record<RoleKind, boolean>;
  const canEnroll = !member && !!actions.enroll && people.length > 0;
  const reduced = useSyncExternalStore(subscribeReduced, () => matchMedia("(prefers-reduced-motion: reduce)").matches, () => false);
  const [webgl, setWebgl] = useState(true);
  // 3D는 첫 화면이 그려지고 브라우저가 한가할 때 불러온다 (느린 폰에서 처음 막힘을 줄임). 그때까지 2D 얼굴
  const [show3d, setShow3d] = useState(false);
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => setShow3d(true), { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = setTimeout(() => setShow3d(true), 400); // iOS Safari에는 requestIdleCallback이 없다
    return () => clearTimeout(id);
  }, []);
  const lite = useSyncExternalStore(noSub, isLite, () => true);
  const hand = v.hands[0];
  const mine = v.privates[0];
  // 폰 한 화면이 붐비지 않게: 자막, 왜 카드, 따로 뜬 카드, 손 든 카드, 나에게만 온 말이 있으면 마스코트를 줄인다
  const crowd = (v.speech || v.why || shown ? 1 : 0) + (hand || mine ? 1 : 0);

  return (
    <div className="flex h-dvh flex-col bg-bg lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-[auto_minmax(0,1fr)]">
      {/* 위 띠, 연결 안내, 잠깐 알릴 것: 데스크톱 격자에서 한 줄(auto)로 묶는다. 따로 두면 안내가 무대 줄(1fr)을 차지해 길게 늘어진다 */}
      <div className="flex shrink-0 flex-col lg:col-span-2">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 lg:h-16 lg:px-6">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-label font-semibold text-ink">{title}</h1>
          <p className="flex items-center gap-1.5 text-micro text-ink-3">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-danger" />
            {left != null ? <span className="font-medium tabular-nums text-danger">남은 시간 {clock(left)}</span> : <span className="tabular-nums">{clock(elapsed)}</span>}
            <span className="sr-only">진행 중</span>
            {member && <span className="ml-1">같이 보는 중</span>}
          </p>
        </div>
        <Sheet open={!!naming} onClose={() => setNaming(null)} title={`${josa(naming ?? "", "은/는")} 누구인가요`} side="bottom">
        <p className="text-body text-ink-2">목소리를 등록하지 않은 사람이에요. 고르면 지금까지 한 말과 앞으로 할 말이 그 이름으로 적히고, 미티도 그 이름으로 알아들어요.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {people.map((p) => (
            <Button
              key={p}
              variant={naming && names[naming] === p ? "primary" : "secondary"}
              onClick={() => {
                if (!naming) return;
                setNames((n) => ({ ...n, [naming]: p }));
                actions.nameSpeaker?.(naming, p);
                setNaming(null);
              }}
            >
              {p}
            </Button>
          ))}
        </div>
      </Sheet>
      {shareHref && !member && (
          <Button variant="quiet" size="sm" onClick={() => setSheet("share")} aria-label="팀원과 같이 보기">
            <UserPlus className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">같이 보기</span>
          </Button>
        )}
        {member ? (
          <Button variant="secondary" size="sm" onClick={actions.end}>
            나가기
          </Button>
        ) : (
          <Button variant="secondary" size="sm" onClick={() => setSheet("end")}>
            끝내기
          </Button>
        )}
      </header>

      {/* 연결, 소리 안내 */}
      {banner && (
        <div role="status" className={cn("flex shrink-0 items-center gap-3 border-b px-4 py-2.5 text-caption lg:px-6", banner.tone === "warn" ? "border-line bg-warn-soft text-ink" : "border-line bg-surface-2 text-ink-2")}>
          {banner.tone === "warn" && !banner.action && <span aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-warn border-t-transparent" />}
          <p className="min-w-0 flex-1">{banner.text}</p>
          {banner.action === "sound" && onSound && (
            <Button size="sm" onClick={onSound}>
              소리 켜기
            </Button>
          )}
          {banner.action === "retry" && onRetry && (
            <Button size="sm" onClick={onRetry}>
              다시 해 보기
            </Button>
          )}
        </div>
      )}
      {/* 잠깐 알릴 것 (다시 연결됨, 설정 바뀜 등). 몇 초 뒤 사라진다 */}
      {notice && (
        <p key={notice.id} role="status" className="toast-in mx-auto mt-2 w-fit max-w-[90%] shrink-0 rounded-full bg-surface-3 px-4 py-1.5 text-center text-caption text-ink-2">
          {noticeText(notice.text)}
        </p>
      )}

      </div>

      {/* 무대 */}
      <main className="relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-5 pb-4 pt-4 lg:justify-center lg:pb-10">
        <div className={cn("relative aspect-square w-full shrink-0 transition-[max-width] duration-[var(--dur)] sm:max-w-[320px] lg:max-w-[380px]", crowd === 0 ? "max-w-[240px]" : crowd === 1 ? "max-w-[168px]" : "max-w-[132px]")} aria-hidden>
          {webgl && !still && show3d ? (
            <Avatar3D mode={v.meety} thinking={v.thinking} talking={state.talking} sentence={v.speech?.now} sentenceKey={state.speech ? `${state.speech.actionId}:${state.speech.index}` : undefined} mock={mock} reduced={reduced} lite={lite} nodKey={state.nods} onLost={(lost) => setWebgl(!lost)} onSlow={(fps) => fps < 24 && setWebgl(false)} />
          ) : (
            <div className="flex h-full items-center justify-center">
              <MeetyFace size={180} />
            </div>
          )}
        </div>

        <div className="mt-1 text-center" aria-live="polite">
          <p className="text-title-2 text-ink">{text.title}</p>
          <p className="mt-0.5 text-caption text-ink-3">{v.hold && v.mode === "listening" ? v.hold : v.quiet && v.mode === "listening" ? "조용히 듣는 중. 불러야 말해요" : text.sub}</p>
        </div>

        {member && memberNote && <p className="mt-3 max-w-sm text-center text-caption text-ink-2">{memberNote}</p>}

        {/* 미티 자막 */}
        <div className="mt-5 w-full max-w-xl">
          {v.speech ? (
            <div className="rounded-card border border-line bg-surface px-5 py-4">
              <div className="mb-2 flex items-center gap-2">
                <MeetyFace size={20} />
                <span className="text-caption font-medium text-ink-2">미티</span>
                {v.speech.role && <span className="text-caption text-ink-3">{v.speech.role}</span>}
                {v.speech.cut && <Badge tone="neutral">멈춤</Badge>}
              </div>
              {v.speech.why && <p className="mb-2 text-caption text-ink-3">왜: {v.speech.why}</p>}
              {v.speech.prev && <p className="mb-1 text-body text-ink-3">{v.speech.prev}</p>}
              <p className={cn("text-title-3 font-medium leading-relaxed", v.speech.cut ? "text-ink-3" : "text-ink")}>{v.speech.now}</p>
              {v.speech.rest.length > 0 && <p className="mt-2 text-body text-ink-2">못 한 말: {v.speech.rest.join(" ")}</p>}
              {v.card && <LiveCard spec={v.card} className="mt-3" />}
            </div>
          ) : v.why ? (
            // 말하기 전 "왜" 카드: 이유와 근거 한 줄이 소리보다 먼저
            <div className="rounded-card border border-brand-line bg-brand-soft px-5 py-4">
              <div className="mb-1.5 flex items-center gap-2">
                <MeetyFace size={20} />
                <span className="text-caption font-medium text-brand">말하려는 이유</span>
                {v.why.role && <span className="text-caption text-ink-2">{v.why.role}</span>}
              </div>
              <p className="text-body font-medium text-ink">{v.why.text}</p>
              {v.why.say && <p className="mt-1 text-body text-ink-2">{v.why.say}</p>}
              {v.why.evidence && <p className="mt-1.5 text-caption text-ink-2">근거 {v.why.evidence}</p>}
            </div>
          ) : shown ? (
            <ShownCard spec={shown.spec} onClose={() => setClosed(shown.actionId)} />
          ) : v.lastHeard ? (
            <p className="mx-auto max-w-md text-center text-body text-ink-3">
              <span className="mr-1.5 text-ink-2">{(v.lastHeard.speaker && names[v.lastHeard.speaker]) ?? v.lastHeard.speaker ?? "누군가"}</span>
              {v.lastHeard.text}
            </p>
          ) : member ? (
            <p className="mx-auto max-w-sm text-center text-caption text-ink-3">미티 소리와 마이크는 진행하는 사람 폰에 있어요. 이 폰에는 자막과 카드, 나에게만 오는 말이 떠요.</p>
          ) : null}
        </div>

        {member ? (
          <div className="mt-8 hidden gap-2 lg:flex">
            <Button variant="secondary" onClick={() => setSheet("notes")}>
              <ClipboardList className="h-4 w-4" aria-hidden />
              정리{v.decided > 0 ? ` ${v.decided}` : ""}
            </Button>
          </div>
        ) : (
        <div className="mt-8 hidden gap-2 lg:flex">
          <Button variant="secondary" onClick={v.quiet ? actions.unhush : actions.hush} aria-pressed={v.quiet}>
            {v.quiet ? <Volume2 className="h-4 w-4" aria-hidden /> : <VolumeX className="h-4 w-4" aria-hidden />}
            {v.quiet ? "다시 말하기" : "조용히"}
          </Button>
          <Button variant="secondary" onClick={() => setSheet("notes")}>
            <ClipboardList className="h-4 w-4" aria-hidden />
            정리{v.decided > 0 ? ` ${v.decided}` : ""}
          </Button>
          <Button variant="secondary" onClick={() => setSheet("settings")}>
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            참여도 {dial}
          </Button>
          {canEnroll && (
            <Button variant="secondary" onClick={() => setSheet("enroll")}>
              <AudioLines className="h-4 w-4" aria-hidden />
              목소리 등록
            </Button>
          )}
        </div>
        )}
      </main>

      {/* 나에게만 온 말, 손 든 것 (폰): 엄지가 닿게 아래 막대 바로 위 */}
      {mine && (
        <aside aria-label="미티가 나에게만 한 말" className="shrink-0 border-t border-line bg-surface-2 px-5 py-4 lg:hidden">
          <PrivateBody p={mine} onSeen={actions.seen} />
        </aside>
      )}
      {hand && (
        <aside aria-label="미티가 손 든 것" className="shrink-0 border-t border-brand-line bg-brand-soft px-5 py-4 lg:hidden">
          <HandBody hand={hand} onRespond={actions.respond} />
        </aside>
      )}

      {/* 오른쪽 칸 (데스크톱) */}
      <aside aria-label="받아쓰기와 미티가 손 든 것" className="hidden min-h-0 flex-col border-l border-line bg-surface lg:flex">
        {mine && (
          <div className="border-b border-line bg-surface-2 px-5 py-4">
            <PrivateBody p={mine} onSeen={actions.seen} />
          </div>
        )}
        {hand && (
          <div className="border-b border-line bg-brand-soft px-5 py-4">
            <HandBody hand={hand} onRespond={actions.respond} />
          </div>
        )}
        <h2 className="px-5 pb-2 pt-5 text-label font-semibold text-ink">받아쓰기</h2>
        <Transcript lines={state.lines} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6" scroll {...who} />
      </aside>

      {/* 아래 조작 막대 (폰) */}
      <nav aria-label="회의 조작" className="flex shrink-0 items-center justify-around border-t border-line bg-surface px-2 pb-safe lg:hidden">
        <BarButton icon={MessageSquareText} label="받아쓰기" onClick={() => setSheet("transcript")} />
        <BarButton icon={ClipboardList} label={v.decided > 0 ? `정리 ${v.decided}` : "정리"} onClick={() => setSheet("notes")} />
        {!member && <BarButton icon={v.quiet ? Volume2 : VolumeX} label={v.quiet ? "다시 말하기" : "조용히"} onClick={v.quiet ? actions.unhush : actions.hush} pressed={v.quiet} />}
        {!member && <BarButton icon={SlidersHorizontal} label={`참여도 ${dial}`} onClick={() => setSheet("settings")} />}
        {canEnroll && <BarButton icon={AudioLines} label="목소리" onClick={() => setSheet("enroll")} />}
      </nav>
      <Sheet open={sheet === "notes"} onClose={() => setSheet(null)} title="지금까지 정리" side="bottom">
        <Notes cards={state.cards} agenda={agendaProgress(agenda, state.checklist)} shown={state.shown} />
      </Sheet>
      <Sheet open={sheet === "settings"} onClose={() => setSheet(null)} title="미티 설정" side="bottom">
        <Settings dial={dial} roles={roles} actions={actions} />
      </Sheet>
      <Sheet open={sheet === "transcript"} onClose={() => setSheet(null)} title="받아쓰기" side="bottom">
        <Transcript lines={state.lines} {...who} />
      </Sheet>
      <Sheet open={sheet === "end"} onClose={() => setSheet(null)} title="회의를 끝낼까요?" side="bottom">
        <p className="text-body text-ink-2">끝내면 미티가 회의 내용을 정리해요. 정리는 몇 분 걸리고, 회의 화면에서 볼 수 있어요.</p>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
          <Button
            onClick={() => {
              setSheet(null);
              actions.end();
            }}
          >
            끝내고 정리하기
          </Button>
          <Button variant="secondary" onClick={() => setSheet(null)}>
            계속하기
          </Button>
        </div>
      </Sheet>
      {shareHref && !member && (
        <Sheet open={sheet === "share"} onClose={() => setSheet(null)} title="팀원과 같이 보기" side="bottom">
          <Share href={shareHref} />
        </Sheet>
      )}
      {canEnroll && <EnrollLive open={sheet === "enroll"} onClose={() => setSheet(null)} people={people} enrolled={state.enrolled} enroll={actions.enroll!} />}
    </div>
  );
}

// 회의 중 정리: 방금 정해진 것(합의 카드)과 안건별로 나와야 할 것
function Notes({ cards, agenda, shown }: { cards: LiveState["cards"]; agenda: ReturnType<typeof agendaProgress>; shown: LiveState["shown"] }) {
  const MARK: Record<string, string> = { done: "나옴", no_owner: "담당 없음", open: "아직" };
  return (
    <div className="space-y-6">
      {shown.length > 0 && (
        <section>
          <h3 className="mb-2 text-label font-semibold text-ink">미티가 보여 준 것 {shown.length}</h3>
          <ul className="space-y-2">
            {[...shown].reverse().map((x) => (
              <li key={x.actionId}>
                <LiveCard spec={x.spec} rows={8} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3 className="mb-2 text-label font-semibold text-ink">정해진 것 {cards.length}</h3>
        {cards.length === 0 ? (
          <p className="text-body text-ink-3">아직 정해진 것이 없어요. 합의가 나오면 여기에 쌓여요.</p>
        ) : (
          <ul className="space-y-2">
            {cards.map((c) => (
              <li key={c.cardId} className="rounded-control border border-line px-4 py-3">
                <p className="text-caption text-ink-3">{plain(c.title)}</p>
                {c.from && <p className="text-body text-ink-3 line-through decoration-ink-3/60">{plain(c.from)}</p>}
                <p className="text-body font-medium text-ink">{plain(c.to)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
      {agenda.length > 0 && (
        <section>
          <h3 className="mb-2 text-label font-semibold text-ink">안건</h3>
          <ol className="space-y-3">
            {agenda.map((a, i) => (
              <li key={i}>
                <p className="text-body text-ink">
                  <span className="mr-2 tabular-nums text-ink-3">{i + 1}</span>
                  {a.title}
                </p>
                {a.items.length > 0 && (
                  <ul className="mt-1 space-y-0.5 pl-6">
                    {a.items.map((x, k) => (
                      <li key={k} className="flex justify-between gap-3 text-caption">
                        <span className="text-ink-2">{x.expected}</span>
                        <span className={x.status === "done" ? "text-ok" : "text-ink-3"}>{MARK[x.status] ?? "아직"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function HandBody({ hand, onRespond }: { hand: { actionId: string; preview: string; role: string | null; card: CanvasSpec | null; evidence: { label: string }[] }; onRespond: (id: string, accept: boolean) => void }) {
  return (
    <>
      <div className="mb-1.5 flex items-center gap-2">
        <MeetyFace size={20} />
        <span className="text-caption font-medium text-brand">미티가 손을 들었어요</span>
        {hand.role && <span className="text-caption text-ink-2">{hand.role}</span>}
      </div>
      <p className="text-body text-ink">{hand.preview}</p>
      {hand.card ? <LiveCard spec={hand.card} className="mt-2 bg-surface" /> : hand.evidence[0] && <p className="mt-1 text-caption text-ink-2">{plain(hand.evidence[0].label)}</p>}
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={() => onRespond(hand.actionId, true)} className="flex-1 lg:flex-none">
          들을게요
        </Button>
        <Button size="sm" variant="secondary" onClick={() => onRespond(hand.actionId, false)} className="flex-1 lg:flex-none">
          나중에
        </Button>
      </div>
    </>
  );
}

// 말 없이 뜬 카드 (자료 찾기, 제안, 두 입장 정리)
function ShownCard({ spec, onClose }: { spec: CanvasSpec; onClose: () => void }) {
  return (
    <div className="rounded-card border border-line bg-surface px-5 py-4">
      <div className="mb-1 flex items-center gap-2">
        <MeetyFace size={20} />
        <span className="flex-1 text-caption font-medium text-ink-2">미티가 보여 줘요</span>
        <button type="button" onClick={onClose} aria-label="카드 닫기" className="-mr-2 flex h-9 w-9 items-center justify-center rounded-control text-ink-3 hover:bg-surface-2 hover:text-ink">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <LiveCard spec={spec} rows={6} bare />
    </div>
  );
}

// 미티가 이 화면(호스트)에게만 한 말. 다른 사람 화면에는 안 뜬다
function PrivateBody({ p, onSeen }: { p: { actionId: string; to: string; role: string | null; text: string }; onSeen: (id: string) => void }) {
  return (
    <>
      <div className="mb-1.5 flex items-center gap-2">
        <Lock className="h-4 w-4 text-ink-3" aria-hidden />
        <span className="text-caption font-medium text-ink-2">나에게만 보여요</span>
        {p.role && <span className="text-caption text-ink-3">{p.role}</span>}
      </div>
      <p className="text-body text-ink">{p.text}</p>
      <Button size="sm" variant="secondary" className="mt-3" onClick={() => onSeen(p.actionId)}>
        확인했어요
      </Button>
    </>
  );
}

// 같이 보기 주소. 팀에 로그인한 사람만 들어온다 (회의 열쇠는 주소에 없다)
function Share({ href }: { href: string }) {
  const [copied, setCopied] = useState(false);
  // 서버 그림에는 주소 앞부분과 보내기가 없다 (브라우저에서만 안다)
  const url = useSyncExternalStore(noSub, () => location.origin, () => "") + href;
  const canShare = useSyncExternalStore(noSub, () => "share" in navigator, () => false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="space-y-4">
      <ul className="list-disc space-y-1 pl-5 text-body text-ink-2">
        <li>팀원이 자기 폰으로 이 주소를 열면 자막과 카드를 같이 봐요.</li>
        <li>미티가 그 사람에게만 하는 말은 그 사람 폰에만 떠요.</li>
        <li>미티 소리와 마이크는 이 기기에서만 나와요.</li>
      </ul>
      <Input label="같이 보기 주소" value={url} readOnly onFocus={(e) => e.currentTarget.select()} help="팀에 들어와 있는 사람만 열 수 있어요" />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button onClick={() => void copy()}>{copied ? "복사했어요" : "주소 복사"}</Button>
        {canShare && (
          <Button variant="secondary" onClick={() => void navigator.share({ title: "같이 보기", url }).catch(() => {})}>
            보내기
          </Button>
        )}
      </div>
    </div>
  );
}

// 참여도 다이얼과 역할 켜기, 끄기. 다이얼은 손을 뗄 때 보낸다
function Settings({ dial, roles, actions }: { dial: number; roles: Record<RoleKind, boolean>; actions: LiveActions }) {
  const [v, setV] = useState(dial);
  const send = () => v !== dial && actions.participation(v);
  return (
    <div className="space-y-6">
      <section>
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor="live-dial" className="text-label text-ink">
            얼마나 끼어들까요
          </label>
          <span className="text-caption text-ink-2">
            <span className="tabular-nums">{v}</span> {participationText(v)}
          </span>
        </div>
        <input id="live-dial" type="range" min={0} max={10} step={1} value={v} onChange={(e) => setV(Number(e.target.value))} onPointerUp={send} onKeyUp={send} onBlur={send} className="mt-3 h-11 w-full accent-[var(--brand)]" aria-valuetext={`${v}, ${participationText(v)}`} />
        <p className="mt-1 flex justify-between text-micro text-ink-3">
          <span>손만 들어요</span>
          <span>자주 말해요</span>
        </p>
      </section>
      <section>
        <h3 className="mb-1 text-label font-semibold text-ink">미티가 맡을 일</h3>
        <ul className="divide-y divide-line">
          {ROLE_KINDS.map((r) => (
            <li key={r} className="flex items-center justify-between gap-4 py-3">
              <span className="min-w-0">
                <span className="block text-body text-ink">{ROLE_TEXT[r].label}</span>
                <span className="block text-caption text-ink-3">{ROLE_TEXT[r].line}</span>
              </span>
              <Toggle label={ROLE_TEXT[r].label} checked={roles[r]} onChange={(on) => actions.roles({ ...roles, [r]: on })} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function BarButton({ icon: Icon, label, onClick, pressed, disabled }: { icon: typeof VolumeX; label: string; onClick?: () => void; pressed?: boolean; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={pressed} className={cn("flex h-16 min-w-16 flex-col items-center justify-center gap-1 rounded-control px-2 text-micro transition-colors disabled:opacity-60", pressed ? "text-brand" : "text-ink-2 hover:text-ink")}>
      <Icon className="h-[22px] w-[22px]" aria-hidden strokeWidth={1.8} />
      {label}
    </button>
  );
}

// scroll: 스스로 스크롤하는 칸이면 키보드로도 닿게 (axe scrollable-region-focusable)
// names: 임시 화자를 고른 이름으로 보인다. onPick이 있으면 임시 화자 옆에 "누구예요?"
export function Transcript({ lines, className, scroll, names = {}, onPick }: { lines: LiveState["lines"]; className?: string; scroll?: boolean; names?: Record<string, string>; onPick?: (label: string) => void }) {
  if (!lines.length) return <p className={cn("text-body text-ink-3", className)}>아직 들은 말이 없어요.</p>;
  return (
    <ol className={cn("space-y-3", className)} {...(scroll ? { tabIndex: 0, "aria-label": "받아쓰기" } : {})}>
      {lines.map((l, i) => {
        const same = i > 0 && lines[i - 1].speaker === l.speaker;
        return (
          <li key={l.id} className={cn("flex gap-2.5", same && "-mt-1.5")}>
            <span className="w-7 shrink-0">{!same && <Avatar name={(l.speaker && names[l.speaker]) ?? l.speaker ?? "?"} size={28} />}</span>
            <div className="min-w-0">
              {!same && <Speaker label={l.speaker} names={names} onPick={onPick} />}
              <p className={cn("text-body", l.final ? "text-ink" : "text-ink-3", l.echo && "text-ink-3")}>
                {l.text}
                {l.echo && <span className="ml-1.5 text-micro text-ink-3">(미티 소리일 수 있어요)</span>}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Speaker({ label, names, onPick }: { label?: string | null; names: Record<string, string>; onPick?: (label: string) => void }) {
  const temp = !!label && TEMP_SPEAKER.test(label);
  const named = label ? names[label] : undefined;
  return (
    <p className="flex items-center gap-1.5 text-caption font-medium text-ink-2">
      {named ?? label ?? "누군가"}
      {named && <span className="font-normal text-ink-3">{label}</span>}
      {temp && onPick && (
        <button type="button" onClick={() => onPick(label!)} className="-my-2 rounded-control px-2 py-2 font-normal text-brand hover:underline">
          {named ? "바꾸기" : "누구예요?"}
        </button>
      )}
    </p>
  );
}

// id가 처음 보인 뒤 ms 동안만 true
function useFresh(id: string | undefined, ms: number) {
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    const t = setTimeout(() => setGone(id), ms);
    return () => clearTimeout(t);
  }, [id, ms]);
  return !!id && gone !== id;
}

// 상태 글은 150ms 넘게 이어진 것만 바꾼다. 실제 녹음 재생에서 "손 들었어요"가 13ms만 보였다 사라지는 깜빡임이 있었다 (마스코트 몸짓은 바로 바뀐다)
function useSteady<T extends { title: string; sub: string }>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const key = `${value.title}|${value.sub}`;
  useEffect(() => {
    const id = setTimeout(() => setShown(value), ms);
    return () => clearTimeout(id);
    // 글이 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ms]);
  return shown;
}
