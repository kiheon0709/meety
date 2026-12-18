"use client";
// 시작할 때 안내 창: 자료를 처음 올릴 때와 회의에 처음 들어갈 때 한 번. "확인했어요"를 눌러야 넘어간다.
// 이 브라우저에서 한 번 확인하면 다시 안 뜬다 (localStorage). 회사 이름과 조건은 코드로 확인한 것만 적는다:
// OpenRouter는 요청마다 zdr: true, data_collection: "deny"를 건다 (src/lib/ai/openai-compat.ts).
// Anthropic과 Soniox의 학습, 보관 조건은 코드와 docs/architecture/security.md에 확인된 내용이 없어 적지 않았다.
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ds";
import { teamLimitLine } from "@/lib/live/time-limit";

export interface RetentionInfo {
  on: boolean;
  transcriptMinutes: number;
  resultHours: number;
  teamHours: number;
  teamMinutes?: number; // 베타 팀 시간 한도 (MEETY_TEAM_MAX_MINUTES, 0이면 없음)
}

const KEY = "meety-notice-v1";
const noSubscribe = () => () => {};

function seen(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
function markSeen() {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    /* 저장이 막힌 브라우저면 다음에 또 뜬다 */
  }
}

const hours = (h: number) => (h >= 48 && h % 24 === 0 ? `${h / 24}일` : `${h}시간`);

// 서버에 남는 것과 지우는 때 (설정 화면도 같은 글을 쓴다)
export function keepLines(r: RetentionInfo): string[] {
  if (!r.on) return ["회의 기록과 올린 자료는 서버에 남아요. 팀장이 설정의 팀 화면에서 언제든 전부 지울 수 있어요."];
  return [
    r.transcriptMinutes > 0 ? `받아쓴 글은 회의 정리가 끝나고 ${r.transcriptMinutes}분 뒤에 지워요.` : "받아쓴 글은 회의 정리가 끝나면 바로 지워요.",
    `회의 정리(요약, 결정, 할 일)는 회의가 끝나고 ${hours(r.resultHours)} 동안 볼 수 있고, 그 뒤에 지워요.`,
    `올린 자료와 목소리 등록은 팀의 마지막 회의가 끝나고 ${hours(r.teamHours)}이 지나면 지워요. 그 사이에 다시 회의하면 그대로 써요.`,
    "계정과 팀 이름, 팀원 목록은 남아요.",
  ];
}

export function NoticeBody({ info }: { info: RetentionInfo }) {
  return (
    <div className="space-y-4 text-body text-ink-2">
      {!!info.teamMinutes && <p>{teamLimitLine(info.teamMinutes)}. 남은 시간이 1분이면 화면에 알려 주고, 다 되면 회의를 끝내고 정리해요.</p>}
      <section>
        <h3 className="mb-1 font-medium text-ink">밖으로 보내는 것</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>회의 소리는 받아쓰기를 위해 Soniox로 보내요.</li>
          <li>미티가 할 말의 글도 목소리를 만들려고 같은 회사(Soniox)로 보내요.</li>
          <li>받아쓴 글과 올린 자료의 글은 미티가 답을 만들 때 AI 모델 회사 Anthropic과 OpenRouter로 보내요.</li>
          <li>OpenRouter에는 데이터를 남기지 않고 학습에 쓰지 않는 곳으로만 보내 달라고 요청마다 적어 보내요.</li>
        </ul>
      </section>
      <section>
        <h3 className="mb-1 font-medium text-ink">서버에 남는 것</h3>
        <ul className="list-disc space-y-1 pl-5">
          {keepLines(info).map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>
      <section>
        <h3 className="mb-1 font-medium text-ink">전부 지우려면</h3>
        <p>팀장이 설정 → 팀 → 전부 지우기를 누르면 팀 자료, 회의, 받아쓴 글, 결정 기록, 목소리 등록을 바로 지워요.</p>
      </section>
      <p className="rounded-card bg-surface-2 px-3 py-2 font-medium text-ink">회의에 들어온 사람 모두에게 이 내용을 알려 주세요.</p>
    </div>
  );
}

function NoticeDialog({ info, onOk }: { info: RetentionInfo; onOk: () => void }) {
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="notice-title" className="fixed inset-0 z-[100] flex items-end justify-center bg-[var(--scrim)] sm:items-center">
      <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-sheet bg-surface p-5 shadow-lg sm:max-w-[480px] sm:rounded-card">
        <h2 id="notice-title" className="mb-3 text-title-3 text-ink">
          시작하기 전에 알려 드려요
        </h2>
        <NoticeBody info={info} />
        <Button className="mt-5 w-full" onClick={onOk} autoFocus>
          확인했어요
        </Button>
      </div>
    </div>
  );
}

// 회의 화면용: 확인하기 전에는 안의 것(회의 연결, 마이크)을 그리지 않는다
export function NoticeGate({ info, children }: { info: RetentionInfo; children: React.ReactNode }) {
  // 서버에서 그릴 때는 모른다(null). 브라우저에서 localStorage를 본다
  const stored = useSyncExternalStore(noSubscribe, seen, () => null);
  const [ok, setOk] = useState(false);
  if (stored === null) return null;
  if (stored || ok) return <>{children}</>;
  return (
    <NoticeDialog
      info={info}
      onOk={() => {
        markSeen();
        setOk(true);
      }}
    />
  );
}

// 올리기 단추용: ask(일)을 부르면 처음이면 안내 창을 먼저 띄우고, 확인하면 그 일을 한다
export function useNotice(info: RetentionInfo): { ask: (then: () => void) => void; dialog: React.ReactNode } {
  const [pending, setPending] = useState<null | (() => void)>(null);
  const ask = (then: () => void) => (seen() ? then() : setPending(() => then));
  const dialog = pending ? (
    <NoticeDialog
      info={info}
      onOk={() => {
        markSeen();
        const go = pending;
        setPending(null);
        go();
      }}
    />
  ) : null;
  return { ask, dialog };
}
