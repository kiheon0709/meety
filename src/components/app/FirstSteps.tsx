"use client";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { Check } from "lucide-react";
import { Button, ButtonLink, Card, MeetyFace, cn } from "@/components/ds";
import { API_MODE, type TeamTime } from "@/lib/client-api";
import { QuickStart } from "./QuickStart";
import { DiscordEntry } from "./settings/DiscordSetup";
import { MEDIA_TEXT } from "@/components/live-ui/media";

export const MEETY_DOES = ["회의를 같이 듣고 누가 무슨 말을 했는지 받아써요.", "어긋난 결정, 담당 없는 일, 되풀이되는 논쟁을 짚고, 자료를 찾아 보여 주고, 의견을 내요.", "회의가 끝나면 정한 것, 바뀐 것, 할 일을 정리해요."];

const MIC_KEY = "meety.micChecked";
type Mic = "idle" | "checking" | "ok" | "fail";

// 회의가 하나도 없는 팀의 홈: 미티가 하는 일 세 줄과 첫 회의까지 할 일.
// 팀원 초대, 목소리 등록은 서버 값으로, 마이크 확인은 이 기기에만 남긴다(기기마다 다르다).
const noSubscribe = () => () => {};
const micSaved = () => {
  try {
    return localStorage.getItem(MIC_KEY) === "1";
  } catch {
    return false; // 저장소를 못 쓰면 매번 확인
  }
};

export function FirstSteps({ teamId, base, invited, voiceDone, teamTime }: { teamId: string; base: string; invited: boolean; voiceDone: boolean; teamTime?: TeamTime | null }) {
  const saved = useSyncExternalStore(noSubscribe, micSaved, () => false);
  const [checked, setMic] = useState<Mic>("idle");
  const mic: Mic = checked === "idle" && saved ? "ok" : checked;
  const [micErr, setMicErr] = useState<string | null>(null);

  // 버튼 터치 안에서 마이크를 열어 보고 바로 닫는다
  const checkMic = () => {
    setMicErr(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMic("fail");
      return setMicErr(MEDIA_TEXT.unsupported);
    }
    setMic("checking");
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((s) => {
        s.getTracks().forEach((t) => t.stop());
        setMic("ok");
        try {
          localStorage.setItem(MIC_KEY, "1");
        } catch {
          /* 무시 */
        }
      })
      .catch((e: { name?: string }) => {
        setMic("fail");
        setMicErr(e?.name === "NotAllowedError" ? MEDIA_TEXT.denied : e?.name === "NotFoundError" ? MEDIA_TEXT.no_device : MEDIA_TEXT.other);
      });
  };

  return (
    <div className="grid gap-6 pb-16 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-12">
      <Card className="p-5 sm:p-7">
        <h2 className="text-title-2 text-ink">첫 회의까지</h2>
        <p className="mt-1 text-body text-ink-2">
          다섯 가지면 돼요. 팀원 초대와 목소리 등록은 나중에 해도 괜찮아요.{" "}
          <Link href="/guide#room" className="whitespace-nowrap text-brand underline-offset-4 hover:underline">
            사용법 보기
          </Link>
        </p>
        <ol className="mt-6 space-y-1">
          <Step n={1} done title="팀 만들기" />
          <Step n={2} done={invited} title="팀원 초대" body="들어온 팀원은 회의 참석자로 고를 수 있어요." action={<ButtonLink href={`${base}/settings/members`} size="sm" variant="secondary">초대하기</ButtonLink>} />
          <Step
            n={3}
            done={mic === "ok"}
            title="마이크 확인"
            body={mic === "ok" ? "이 기기 마이크를 쓸 수 있어요." : "회의는 폰이나 노트북 하나로 해요. 탁자 가운데 두면 잘 들려요."}
            error={micErr}
            action={
              <Button size="sm" variant="secondary" onClick={checkMic} loading={mic === "checking"}>
                마이크 확인
              </Button>
            }
          />
          <Step
            n={4}
            done={voiceDone}
            title="목소리 등록"
            optional
            body={API_MODE === "real" ? "첫 회의 화면 아래의 목소리에서 한 문장 읽으면 돼요. 받아쓰기에 이름이 붙어요." : "한 문장 읽으면 받아쓰기에 이름이 붙어요."}
            action={API_MODE === "real" ? undefined : <ButtonLink href={`${base}/settings/voice`} size="sm" variant="secondary">등록하기</ButtonLink>}
          />
          <Step n={5} title="첫 회의 열기" body="마이크만 허용하면 바로 시작해요. 참석자는 팀 전원, 자료는 올린 것 모두예요." below={<QuickStart teamId={teamId} teamTime={teamTime} className="mt-3" />} />
        </ol>
      </Card>

      <aside aria-label="미티가 하는 일" className="order-first px-1 lg:order-none lg:px-0">
        <div className="flex items-center gap-2.5">
          <MeetyFace size={28} />
          <h2 className="text-title-3 text-ink">미티가 하는 일</h2>
        </div>
        <ul className="mt-4 space-y-3">
          {MEETY_DOES.map((t) => (
            <li key={t} className="flex gap-3 text-body text-ink-2">
              <span aria-hidden className="mt-2.5 h-1 w-1 shrink-0 rounded-full bg-ink-3" />
              {t}
            </li>
          ))}
        </ul>
        {/* 디스코드에서 쓰기 (Discord 세션 부품). 폰은 첫 회의까지 아래에 */}
        <div className="mt-6 hidden lg:block">
          <DiscordEntry teamId={teamId} />
        </div>
      </aside>
      <div className="lg:hidden">
        <DiscordEntry teamId={teamId} />
      </div>
    </div>
  );
}

// below: 오른쪽 칸 대신 글 아래에 두는 동작 (바로 회의 시작처럼 남은 시간 줄이 붙어 폰에서 좁아지는 것)
function Step({ n, title, body, done, optional, action, below, error }: { n: number; title: string; body?: string; done?: boolean; optional?: boolean; action?: React.ReactNode; below?: React.ReactNode; error?: string | null }) {
  return (
    <li className="flex gap-4 border-b border-line py-4 last:border-b-0">
      <span aria-hidden className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-label tabular-nums", done ? "bg-brand text-brand-ink" : "border border-line-strong text-ink-3")}>
        {done ? <Check className="h-4 w-4" strokeWidth={2.5} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn("text-body font-medium", done ? "text-ink-3" : "text-ink")}>
          {title}
          {optional && <span className="ml-1.5 text-caption font-normal text-ink-3">선택</span>}
          <span className="sr-only">{done ? " (했어요)" : ""}</span>
        </p>
        {body && <p className="mt-0.5 text-caption text-ink-3">{body}</p>}
        {error && (
          <p role="alert" className="mt-1.5 text-caption text-danger">
            {error}
          </p>
        )}
        {!done && below}
      </div>
      {!done && action && <div className="shrink-0 self-center">{action}</div>}
    </li>
  );
}
