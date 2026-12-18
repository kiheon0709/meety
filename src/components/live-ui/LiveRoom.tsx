"use client";
import { useEffect, useReducer, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { initState, reduce, type LiveState } from "@/components/live/state";
import type { Transport } from "@/components/live/transport";
import { Button, MeetyFace } from "@/components/ds";
import { LiveView } from "./LiveView";
import { FIXTURE_BANNER, liveFixture, type LiveFixture } from "./fixtures";
import { MEDIA_TEXT, openMedia, peekMedia, takeMedia, type Media, type MediaFail } from "./media";
import { defaultConnector, makeMemberConnector, type ConnectArgs, type LiveConnector } from "./connect";
import { bannerOf, useDevice } from "./device";
import { liveView } from "./view-model";
import { saveSpeakerHint } from "@/components/app/speaker-hints";

type Props = {
  title: string;
  doneHref: string;
  teamId: string;
  meeting: ConnectArgs["meeting"];
  connect?: LiveConnector; // 밖에서 넣는 연결. 없으면 defaultConnector (connect.ts)
  fixture?: LiveFixture; // 고정 상태 (시안, 시험). 연결 없음
  initial?: LiveState; // 고정 상태를 밖에서 (역할별 대본 재생 ?replay=). fixture와 같이 연결 없음
  me?: string; // 이 화면이 멤버 화면이면 그 사람 (나에게만 온 말을 보인다). 없으면 호스트 화면
  member?: { leaveHref: string; startedAt?: string | null }; // 멤버 폰으로 같이 보기: 회의를 열지 않고 붙는다. 마이크와 소리 없음, 나가기는 회의만 떠난다
  shareHref?: string; // 호스트 화면: 팀원에게 줄 같이 보기 주소
  memberNote?: string; // 멤버 화면 안내 한 줄 (참석자 이름과 다를 때)
  live?: boolean; // 실제 연결이면 소리와 마이크가 필요해서 시작 터치를 받는다
  speed?: number;
  feed?: string; // 시험: 마이크 대신 녹음 흘리기
};

const TRACE = typeof location !== "undefined" && new URLSearchParams(location.search).get("trace") === "1";
const traceOf = () => ((window as Window & { __liveTrace?: { t: number; ev?: string; shown?: string }[] }).__liveTrace ??= []);
const STT_DOWN = /^받아쓰기가 잠깐 멎/;
const STT_UP = /^받아쓰기가 다시 붙/;

// 회의 중 화면의 연결부. 상태는 리듀서(state.ts) 하나, 연결은 밖에서 받은 connector가 만든 Transport.
export function LiveRoom({ title, doneHref, teamId, meeting, connect: given, fixture: fx, initial, me, member, shareHref, memberNote, live = true, speed = 1, feed }: Props) {
  const connect = given ?? (member && me ? makeMemberConnector(me) : defaultConnector);
  const router = useRouter();
  const fixture = fx ?? (initial ? "listening" : undefined);
  const [state, dispatch] = useReducer(reduce, "mid" as const, (i) => initial ?? (fixture ? liveFixture(fixture) : initState(i)));
  const t = useRef<Transport | null>(null);
  const [elapsed, setElapsed] = useState(fixture ? 754 : 0);
  const [left, setLeft] = useState<number | null>(null); // 회의 시간 한도까지 남은 초 (두뇌가 time_left를 낸 뒤부터)
  // 회의 준비에서 시작 터치로 연 마이크가 있으면 바로, 없으면(주소로 바로 열었으면) 들어가기 터치를 받는다
  // 멤버 폰은 마이크와 소리를 쓰지 않아 들어가기 터치가 없다
  const [media, setMedia] = useState<Media | null | "none">(() => (fixture || !live || member ? "none" : peekMedia()));
  const [gateErr, setGateErr] = useState<string | null>(null);
  // 받아쓰기 멎음은 연결 코드가 알림(toast)으로만 보낸다. 다시 붙었다는 알림이 올 때까지 위 띠로 붙잡아 둔다
  const [sttDown, setSttDown] = useState(false);
  const [full, setFull] = useState<string | null>(null); // 회의를 시작하지 못한 까닭 (사람이 많음, 한도, 요청 제한)
  const [hiddenToast, setHiddenToast] = useState<number | null>(null);
  const watch = (a: Parameters<typeof dispatch>[0]) => {
    if (TRACE) traceOf().push({ t: Math.round(performance.now()), ev: a.src === "ui" ? `ui:${a.type}` : `${a.src}:${(a as { ev: { type: string } }).ev.type}` });
    if (a.src === "ui" && a.type === "toast") {
      if (STT_DOWN.test(a.text)) setSttDown(true);
      if (STT_UP.test(a.text)) setSttDown(false);
    }
    dispatch(a);
  };
  const ready = !fixture && (media !== null || !live);
  const device = useDevice(ready && live, media && media !== "none" ? media.ctx : null);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    takeMedia(); // 이 회의가 가져갔으니 비운다
    connect({ teamId, meeting, dispatch: watch, media: media === "none" ? null : media, feed })
      .then((tr) => {
        // 멤버 폰은 회의 중간에 들어오니 시계를 회의 시작부터 (서버 그림과 어긋나지 않게 붙은 뒤에 맞춘다)
        if (alive && member?.startedAt) setElapsed(Math.max(0, Math.floor((Date.now() - Date.parse(member.startedAt)) / 1000)));
        if (alive) t.current = tr;
        else tr.stop();
      })
      .catch((e: Error & { status?: number }) => {
        // 시작 자체가 막힘: 다시 붙기를 기다릴 일이 아니라서 위 띠에 까닭과 다시 해 보기
        if (member) return setFull(e.message); // 멤버 폰이 못 붙음: 다시 붙기를 기다릴 일이 아니다
        if (e.status === 503 || e.status === 402 || e.status === 429) return setFull(e.status === 503 ? "지금 회의가 많아 미티를 부르지 못했어요. 잠시 뒤 다시 해 주세요." : e.message);
        dispatch({ src: "ui", type: "toast", text: e.message, tone: "warn" });
        dispatch({ src: "ui", type: "conn", part: "brain", status: "error" });
      });
    return () => {
      alive = false;
      t.current?.stop();
      t.current = null;
    };
    // 연결은 들어갈 때 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    if (fixture || !ready || state.phase !== "live") return;
    const endsAt = state.endsAt;
    const id = setInterval(() => {
      setElapsed((e) => e + 1);
      if (endsAt) setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    }, 1000 / speed);
    return () => clearInterval(id);
  }, [fixture, ready, state.phase, speed, state.endsAt]);

  useEffect(() => {
    if (state.phase === "ended") router.push(doneHref);
  }, [state.phase, doneHref, router]);

  // 시험(?trace=1): 화면에 보이는 미티 상태가 바뀐 때를 이벤트 옆에 적는다 (scripts/screens/e2e-live.ts가 읽는다)
  const shown = liveView(state).text.title;
  useEffect(() => {
    if (TRACE) traceOf().push({ t: Math.round(performance.now()), shown });
  }, [shown]);

  // 알림은 4초 보이고 사라진다
  const toast = state.toast;
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setHiddenToast(toast.id), 4000);
    return () => clearTimeout(id);
  }, [toast]);
  const notice = toast && toast.id !== hiddenToast && !STT_DOWN.test(toast.text) ? toast : null;

  if (!fixture && !ready) {
    // 들어가기 터치 안에서 마이크와 소리를 연다 (iOS)
    const enter = () => {
      setGateErr(null);
      openMedia()
        .then(setMedia)
        .catch((e: { kind?: MediaFail }) => setGateErr(MEDIA_TEXT[e.kind ?? "other"]));
    };
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-bg px-6 text-center">
        <MeetyFace size={96} />
        <h1 className="mt-6 text-title-1 text-ink">{title}</h1>
        <p className="mt-2 max-w-sm text-body text-ink-2">들어가면 마이크를 켜고 미티가 같이 들어요.</p>
        <Button size="lg" className="mt-8 min-w-48" onClick={enter}>
          회의 들어가기
        </Button>
        {gateErr && (
          <p role="alert" className="mt-4 max-w-sm text-caption text-danger">
            {gateErr}
          </p>
        )}
      </div>
    );
  }

  return (
    <LiveView
      state={state}
      title={title}
      elapsed={elapsed}
      left={left}
      mock={!live}
      people={meeting.prep.participants}
      me={me}
      member={!!member}
      shareHref={shareHref}
      memberNote={memberNote}
      banner={bannerOf(state, fixture ? { online: true, soundBlocked: false, ...FIXTURE_BANNER[fixture] } : { ...device, full, sttDown })}
      notice={fixture ? null : notice}
      onRetry={() => location.reload()}
      agenda={meeting.prep.agenda}
      start={{ participation: meeting.prep.participation, roles: meeting.prep.roles }}
      onSound={device.resumeSound}
      actions={{
        enroll: live ? (name) => t.current?.enroll?.(name, !!name) : undefined, // 사람이 고르고 동의했으니 이미 있는 이름은 덮어쓴다
        respond: (id, accept) => (t.current ? t.current.respond(id, accept) : dispatch({ src: "ui", type: "respond", actionId: id, accept })),
        hush: () => {
          t.current?.interrupt();
          if (t.current) t.current.settings("low", false);
          else dispatch({ src: "ui", type: "intensity", intensity: "low", quiet: true });
        },
        participation: (n) => (t.current?.participation ? t.current.participation(n, state.intensity) : dispatch({ src: "ui", type: "participation", value: n })),
        roles: (r) => (t.current?.roles ? t.current.roles(r, state.intensity) : dispatch({ src: "ui", type: "roles", roles: r })),
        // 회의 중 "화자 1은 준영": 음성 서버가 그 묶음의 앞뒤 말을 그 이름으로, 두뇌와 회의 기록도 같이 (4번 367557e, 호스트 폰만).
        // 이 기기에도 남겨 회의 뒤 고치기 칸에 미리 채운다 (기록이 이미 바뀌었으면 그 칸이 안 뜬다)
        nameSpeaker: (label, name) => {
          saveSpeakerHint(meeting.id, label, name);
          t.current?.nameSpeaker?.(label, name);
        },
        seen: (id) => dispatch({ src: "ui", type: "private_done", actionId: id, to: "person" }), // 읽음은 이 화면 안의 일 (두뇌로 안 보냄)
        unhush: () => (t.current ? t.current.settings("mid", false) : dispatch({ src: "ui", type: "intensity", intensity: "mid", quiet: true })),
        // 멤버 폰의 나가기는 이 폰만 떠난다 (회의는 호스트가 끝낸다)
        end: () => {
          if (member) {
            t.current?.stop();
            t.current = null;
            return router.push(member.leaveHref);
          }
          return t.current ? void t.current.end() : router.push(doneHref);
        },
      }}
    />
  );
}
