"use client";
import { useState } from "react";
import { Button, Sheet } from "@/components/ds";
import type { LiveState } from "@/components/live/state";

const LINE = "안녕하세요, 저는 오늘 회의에 참여하는 사람이에요. 미티가 제 목소리를 기억해 주면 좋겠어요.";

// 회의 중 목소리 등록. 실시간 연결의 enroll로 보낸다: enroll(이름) 뒤 끝난 말로 등록하고 enroll(null)로 끝낸다.
// 동의 체크 전에는 시작할 수 없다. 결과는 LiveState.enrolled로 온다.
export function EnrollLive({ open, onClose, people, enrolled, enroll }: { open: boolean; onClose: () => void; people: string[]; enrolled: LiveState["enrolled"]; enroll: (name: string | null) => void }) {
  const [who, setWho] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [talking, setTalking] = useState(false);
  const [sent, setSent] = useState(false); // 다 읽고 결과를 기다리는 중
  const result = who && sent ? enrolled[who] : undefined;

  const close = () => {
    if (talking) enroll(null);
    setTalking(false);
    setSent(false);
    setWho(null);
    setAgree(false);
    onClose();
  };

  return (
    <Sheet open={open} onClose={close} title="목소리 등록" side="bottom">
      {!who ? (
        <div className="space-y-4">
          <p className="text-body text-ink-2">누가 말했는지 받아쓰기에 이름이 붙어요. 등록할 사람을 골라 주세요.</p>
          <ul className="divide-y divide-line rounded-card border border-line">
            {people.map((p) => (
              <li key={p}>
                <button type="button" onClick={() => setWho(p)} className="flex min-h-14 w-full items-center justify-between px-4 text-left text-body text-ink hover:bg-surface-2">
                  {p}
                  <span className="text-caption text-ink-3">{enrolled[p]?.ok ? "등록됨" : enrolled[p] ? "다시 해 주세요" : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : sent && !result ? (
        <div className="space-y-3">
          <p className="text-title-3 text-ink">목소리를 확인하는 중이에요</p>
          <p className="text-body text-ink-2">몇 초면 끝나요. 회의는 그대로 이어져요.</p>
        </div>
      ) : result ? (
        <div className="space-y-4">
          <p className="text-title-3 text-ink">{result.ok ? `${who} 님 목소리를 등록했어요` : "등록하지 못했어요"}</p>
          <p className="text-body text-ink-2">{result.ok ? "이제 받아쓰기에 이름이 붙어요." : (result.message ?? "조용한 곳에서 다시 한 번 읽어 주세요.")}</p>
          <div className="flex gap-2">
            <Button onClick={close}>닫기</Button>
            {!result.ok && (
              <Button
                variant="secondary"
                onClick={() => {
                  enroll(who);
                  setSent(false);
                  setTalking(true);
                }}
              >
                다시 하기
              </Button>
            )}
          </div>
        </div>
      ) : !talking ? (
        <div className="space-y-4">
          <p className="text-body text-ink-2">{who} 님이 한 문장을 읽으면 목소리 특징을 숫자로 바꿔 팀 안에만 저장해요. 녹음 파일은 남기지 않고, 설정에서 언제든 지울 수 있어요.</p>
          <label className="flex min-h-11 items-start gap-3 text-body text-ink">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-1 h-5 w-5 accent-[var(--brand)]" />
            목소리 특징을 저장하는 데 동의해요
          </label>
          <div className="flex gap-2">
            <Button
              disabled={!agree}
              onClick={() => {
                enroll(who);
                setTalking(true);
              }}
            >
              읽기 시작
            </Button>
            <Button variant="secondary" onClick={() => setWho(null)}>
              뒤로
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-caption text-ink-3">{who} 님, 아래 문장을 평소 목소리로 읽어 주세요.</p>
          <p className="rounded-card bg-surface-2 px-4 py-4 text-title-3 leading-relaxed text-ink">{LINE}</p>
          <Button
            onClick={() => {
              enroll(null);
              setTalking(false);
              setSent(true);
            }}
          >
            다 읽었어요
          </Button>
        </div>
      )}
    </Sheet>
  );
}
