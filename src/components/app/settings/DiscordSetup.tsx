"use client";
import { useState } from "react";
import Link from "next/link";
import { Check, ExternalLink } from "lucide-react";
import { Badge, Button, Card, Input, cn, useToast } from "@/components/ds";
import { api, failText } from "@/lib/client-api";

// 디스코드에서 쓰기: 처음 쓰는 팀이 한 화면에서 끝내는 순서 (봇 초대 → 연결 코드 → 디스코드에 넣기 → 음성 채널에서 부르기).
// 봇 쪽은 services/discord. 붙여 넣은 "/미티 연결 …" 글은 디스코드가 빗금 명령으로 안 받을 수 있어, 코드만 복사하고 명령은 손으로 치게 한다
export function DiscordSetup({ teamId, owner, status }: { teamId: string; owner: boolean; status: { linked: boolean; inviteUrl: string | null } }) {
  const toast = useToast();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const makeCode = async () => {
    setBusy(true);
    try {
      setCode((await api.discordLinkCode(teamId)).code);
    } catch (e) {
      toast(failText(e, "코드를 만들지 못했어요"), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const copy = () =>
    void navigator.clipboard?.writeText(code ?? "").then(
      () => toast("코드를 복사했어요", { tone: "ok" }),
      () => toast("복사하지 못했어요. 코드를 길게 눌러 복사해 주세요", { tone: "danger" }),
    );

  let n = 0;
  return (
    <section id="discord" aria-labelledby="h-discord-bot" className="scroll-mt-20">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="h-discord-bot" className="text-title-3 text-ink">
          디스코드에서 쓰기
        </h2>
        <Badge tone={status.linked ? "ok" : "neutral"}>{status.linked ? "서버와 이어짐" : "아직 안 이음"}</Badge>
      </div>
      <Card className="p-4 sm:p-5">
        <p className="text-body text-ink-2">
          디스코드 음성 채널에서 미티를 불러 회의할 수 있어요. 처음 한 번만 하면 돼요.{" "}
          <Link href="/guide#discord" className="whitespace-nowrap text-brand underline-offset-4 hover:underline">
            사용법 보기
          </Link>
        </p>
        <ol className="mt-3">
          {status.inviteUrl && (
            <Step n={++n} title="미티를 내 디스코드 서버에 초대" body="서버 관리 권한이 있는 사람이 해요. 초대하기를 누르고 서버를 고른 뒤 승인해요.">
              <a href={status.inviteUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-control border border-line-strong px-3 text-label text-ink hover:bg-surface-2">
                초대하기 <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              </a>
            </Step>
          )}
          <Step n={++n} done={status.linked} title="연결 코드 만들기" body={owner ? "30분 동안 쓸 수 있어요. 지나면 새로 만들면 돼요." : "팀장이 만들어요. 팀장에게 코드를 받아 주세요."}>
            {owner && (
              <Button size="sm" variant={code ? "quiet" : "secondary"} loading={busy} onClick={makeCode}>
                {code ? "새로 만들기" : "코드 만들기"}
              </Button>
            )}
          </Step>
          {code && (
            <li className="flex items-center gap-2 pb-4 pl-11">
              <Input className="min-w-0 flex-1" label="연결 코드" hideLabel readOnly value={code} onFocus={(e) => e.currentTarget.select()} />
              <Button variant="secondary" onClick={copy}>
                복사
              </Button>
            </li>
          )}
          <Step
            n={++n}
            done={status.linked}
            title="디스코드에 코드 넣기"
            body={
              <>
                디스코드 채팅 칸에 <Cmd>/미티 연결</Cmd>까지 치면 &lsquo;코드&rsquo; 칸이 나와요. 거기에 붙여 넣고 Enter. 글 전체를 붙여 넣어 보내면 명령이 안 돼요. 서버 관리 권한이 있는 사람이 해요.
              </>
            }
          />
          <Step
            n={++n}
            title="음성 채널에서 부르기"
            body={
              <>
                음성 채널에 들어가 <Cmd>/미티 들어와</Cmd>. 미티가 들어와 그 채널 글 채팅에 안내를 올리고 인사해요. 끝낼 때는 <Cmd>/미티 나가</Cmd>. 정리는 이 팀{" "}
                <Link href={`/t/${teamId}`} className="text-brand hover:underline">
                  회의
                </Link>
                에 남아요.
              </>
            }
          />
        </ol>
      </Card>
    </section>
  );
}

function Cmd({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-surface-2 px-1 py-0.5 text-ink">{children}</code>;
}

function Step({ n, title, body, done, children }: { n: number; title: string; body?: React.ReactNode; done?: boolean; children?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3 py-3">
      <span aria-hidden className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-label tabular-nums", done ? "bg-brand text-brand-ink" : "border border-line-strong text-ink-3")}>
        {done ? <Check className="h-4 w-4" strokeWidth={2.5} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn("text-body font-medium", done ? "text-ink-3" : "text-ink")}>
          {title}
          <span className="sr-only">{done ? " (했어요)" : ""}</span>
        </p>
        {body && <p className="mt-0.5 text-caption text-ink-3">{body}</p>}
      </div>
      {children && <div className="shrink-0 self-center">{children}</div>}
    </li>
  );
}

// 팀 홈에 둘 작은 입구 (팀 홈 파일을 크게 고치지 않게 따로 된 부품)
export function DiscordEntry({ teamId, linked }: { teamId: string; linked?: boolean }) {
  return (
    <Card className="flex items-center justify-between gap-4 p-4">
      <div className="min-w-0">
        <p className="text-body font-medium text-ink">디스코드에서 쓰기</p>
        <p className="mt-0.5 text-caption text-ink-3">{linked ? "음성 채널에서 /미티 들어와로 불러요." : "디스코드 음성 채널에서 미티를 불러 회의해요."}</p>
      </div>
      <Link href={`/t/${teamId}/settings/integrations#discord`} className="shrink-0 text-label text-brand hover:underline">
        {linked ? "보기" : "시작하기"}
      </Link>
    </Card>
  );
}
