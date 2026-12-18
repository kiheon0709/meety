"use client";
// 개인정보: 내 데이터 내려받기, 계정 지우기(비밀번호 다시 확인), 팀 지우기(팀장, 팀 이름 다시 적기).
// 지우기는 되돌릴 수 없어서 시트에서 한 번 더 확인받는다.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Download } from "lucide-react";
import { Button, Card, Input, Sheet, buttonClass } from "@/components/ds";
import { api, auth, failText } from "@/lib/client-api";
import { keepLines, type RetentionInfo } from "@/components/app/BetaNotice";

export function MyData() {
  return (
    <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
      <div>
        <p className="text-body font-medium text-ink">내 데이터 내려받기</p>
        <p className="mt-0.5 text-caption text-ink-3">내 계정, 들어간 팀, 내가 한 말과 댓글을 JSON 파일 하나로 받아요.</p>
      </div>
      <a href={api.exportUrl()} download="meety-my-data.json" className={buttonClass({ variant: "secondary", className: "shrink-0" })}>
        <Download className="h-4 w-4" aria-hidden />
        내려받기
      </a>
    </Card>
  );
}

export function DeleteAccount({ email }: { email: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount({ password });
      await auth.signOut().catch(() => {});
      router.push("/");
    } catch (err) {
      setError(failText(err, "지우지 못했어요. 잠시 뒤 다시 해 주세요."));
      setBusy(false);
    }
  };
  return (
    <>
      <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <p className="text-body font-medium text-ink">계정 지우기</p>
          <p className="mt-0.5 text-caption text-ink-3">계정과 목소리 지문을 지우고, 팀 기록 속 내 이름은 남겨요.</p>
        </div>
        <Button variant="danger" className="shrink-0" onClick={() => setOpen(true)}>
          계정 지우기
        </Button>
      </Card>
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="계정을 지울까요?" side="bottom">
        <form onSubmit={submit} className="space-y-4">
          <ul className="list-disc space-y-1 pl-5 text-body text-ink-2">
            <li>{email} 계정으로 다시 로그인할 수 없어요.</li>
            <li>목소리 지문은 바로 지워요.</li>
            <li>나만 있는 팀은 같이 지워요.</li>
            <li>다른 팀원이 있는 팀에서는 회의 기록 속 내 이름과 말이 팀 기록으로 남아요.</li>
            <li>다른 팀원이 있는데 팀장이 나뿐이면, 먼저 팀장을 넘기거나 팀을 지워야 해요.</li>
          </ul>
          <Input label="비밀번호 다시 입력" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={error ?? undefined} required />
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="submit" variant="danger" loading={busy} disabled={!password}>
              계정 지우기
            </Button>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              그만두기
            </Button>
          </div>
        </form>
      </Sheet>
    </>
  );
}

export function DeleteTeam({ teamId, name }: { teamId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.deleteTeam(teamId, { name: typed });
      router.push("/t"); // 남은 팀으로, 없으면 팀 만들기
    } catch (err) {
      setError(failText(err, "지우지 못했어요. 잠시 뒤 다시 해 주세요."));
      setBusy(false);
    }
  };
  return (
    <>
      <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <p className="text-body font-medium text-ink">팀 지우기</p>
          <p className="mt-0.5 text-caption text-ink-3">회의, 결정, 자료, 목소리 지문까지 팀의 모든 기록을 지워요.</p>
        </div>
        <Button variant="danger" className="shrink-0" onClick={() => setOpen(true)}>
          팀 지우기
        </Button>
      </Card>
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="팀을 지울까요?" side="bottom">
        <form onSubmit={submit} className="space-y-4">
          <p className="text-body text-ink-2">지운 팀은 되살릴 수 없어요. 팀원 모두 이 팀에 더는 들어올 수 없어요.</p>
          <Input label={`확인을 위해 팀 이름 "${name}"을 그대로 적어 주세요`} value={typed} onChange={(e) => setTyped(e.target.value)} error={error ?? undefined} autoComplete="off" />
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>
              팀 지우기
            </Button>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              그만두기
            </Button>
          </div>
        </form>
      </Sheet>
    </>
  );
}

// 전부 지우기 (팀장): 팀 자료, 회의, 받아쓴 글, 결정 기록, 목소리 등록을 바로 지운다. 팀과 계정은 남겨서 이어서 쓸 수 있다.
export function PurgeTeamData({ teamId, retention }: { teamId: string; retention: RetentionInfo }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.purgeTeamData(teamId);
      setDone(true);
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(failText(err, "지우지 못했어요. 잠시 뒤 다시 해 주세요."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-body font-medium text-ink">전부 지우기</p>
            <p className="mt-0.5 text-caption text-ink-3">팀 자료, 회의, 받아쓴 글, 결정 기록, 목소리 등록을 지금 바로 지워요. 팀과 계정은 남아요.</p>
          </div>
          <Button variant="danger" className="shrink-0" onClick={() => setOpen(true)}>
            전부 지우기
          </Button>
        </div>
        {done && <p className="mt-3 text-caption text-ink-2">다 지웠어요.</p>}
        <div className="mt-4 border-t border-line pt-3 text-caption text-ink-3">
          <p className="mb-1 font-medium text-ink-2">서버에 남는 것</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {keepLines(retention).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      </Card>
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="정말 전부 지울까요?" side="bottom">
        <div className="space-y-4">
          <ul className="list-disc space-y-1 pl-5 text-body text-ink-2">
            <li>올린 자료(원본 파일과 미티가 뽑은 내용), 모든 회의와 받아쓴 글, 회의 정리, 결정과 할 일 기록을 지워요.</li>
            <li>팀원 모두의 목소리 등록도 지워요. 다음 회의 전에 다시 등록하면 돼요.</li>
            <li>계정, 팀 이름, 팀원 목록은 남아요. 계정은 설정의 계정 화면에서 따로 지울 수 있어요.</li>
            <li>지운 것은 되살릴 수 없어요.</li>
          </ul>
          {error && <p className="text-body text-danger">{error}</p>}
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button variant="danger" loading={busy} onClick={submit}>
              네, 전부 지울게요
            </Button>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              그만두기
            </Button>
          </div>
        </div>
      </Sheet>
    </>
  );
}
