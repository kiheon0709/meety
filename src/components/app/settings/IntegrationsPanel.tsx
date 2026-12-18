"use client";
import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { Badge, Button, Card, EmptyState, Input, useToast } from "@/components/ds";
import { api, failText, type Doc } from "@/lib/client-api";
import { useNotice, type RetentionInfo } from "@/components/app/BetaNotice";

const errText = (e: unknown, d: string) => failText(e, d);
const ACCEPT = ".md,.txt,.pdf,.zip"; // 서버가 받는 것과 같게 (src/server/storage.ts UPLOAD_EXTS)

// 디스코드 알림 주소, 디스코드에서 쓰기(DiscordSetup을 받아 자리에), 노션(NotionPanel을 받아 자리에), 자료 올리기와 목록
export function IntegrationsPanel({ teamId, owner, discordSet, docs: initial, notion, discordBot, retention }: { teamId: string; owner: boolean; discordSet: boolean; docs: Doc[]; notion?: React.ReactNode; discordBot?: React.ReactNode; retention: RetentionInfo }) {
  const toast = useToast();
  const notice = useNotice(retention); // 처음 올릴 때 안내 창
  const [hook, setHook] = useState("");
  const [set, setSet] = useState(discordSet);
  const [hookErr, setHookErr] = useState<string | null>(null);
  const [docs, setDocs] = useState(initial);
  const [busy, setBusy] = useState<null | "hook" | "upload">(null);
  const file = useRef<HTMLInputElement>(null);

  const saveHook = async (value: string | null) => {
    if (value !== null && !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(value.trim())) return setHookErr("디스코드 웹훅 주소(https://discord.com/api/webhooks/...)를 넣어 주세요");
    setBusy("hook");
    setHookErr(null);
    try {
      await api.updateTeam(teamId, { discordWebhook: value === null ? null : value.trim() });
      setSet(value !== null);
      setHook("");
      toast(value === null ? "디스코드 연결을 끊었어요" : "디스코드를 연결했어요", { tone: "ok" });
    } catch (e) {
      setHookErr(errText(e, "저장하지 못했어요"));
    } finally {
      setBusy(null);
    }
  };

  const upload = async (f: File) => {
    if (f.size > 10 * 1024 * 1024) return toast("파일이 너무 커요. 10MB까지 올릴 수 있어요", { tone: "danger" });
    setBusy("upload");
    try {
      const d = await api.uploadDoc(teamId, f);
      setDocs((xs) => [d, ...xs.filter((x) => x.id !== d.id)]);
      toast("올렸어요. 미티가 읽는 동안 잠시 기다려 주세요", { tone: "ok" });
    } catch (e) {
      toast(errText(e, "올리지 못했어요"), { tone: "danger" });
    } finally {
      setBusy(null);
      if (file.current) file.current.value = "";
    }
  };

  const archive = async (d: Doc) => {
    try {
      await api.archiveDoc(teamId, d.id);
      setDocs((xs) => xs.filter((x) => x.id !== d.id));
      toast("자료를 보관함으로 옮겼어요");
    } catch (e) {
      toast(errText(e, "옮기지 못했어요"), { tone: "danger" });
    }
  };

  return (
    <div className="space-y-10">
      <section aria-labelledby="h-discord">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="h-discord" className="text-title-3 text-ink">
            디스코드 알림
          </h2>
          <Badge tone={set ? "ok" : "neutral"}>{set ? "연결됨" : "연결 안 함"}</Badge>
        </div>
        <Card className="p-4 sm:p-5">
          <p className="text-body text-ink-2">확정된 결정과 확인할 것을 팀 채널에 알려요. 채널 설정의 연동에서 웹훅 주소를 만들어 넣어 주세요.</p>
          {owner ? (
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void saveHook(hook);
              }}
            >
              <Input label="웹훅 주소" hideLabel placeholder={set ? "새 주소로 바꾸려면 넣어 주세요" : "https://discord.com/api/webhooks/..."} value={hook} onChange={(e) => setHook(e.target.value)} error={hookErr ?? undefined} inputMode="url" autoComplete="off" />
              <div className="flex justify-end gap-2">
                {set && (
                  <Button variant="quiet" onClick={() => saveHook(null)} disabled={!!busy}>
                    연결 끊기
                  </Button>
                )}
                <Button type="submit" loading={busy === "hook"} disabled={!hook.trim()}>
                  저장
                </Button>
              </div>
            </form>
          ) : (
            <p className="mt-3 text-caption text-ink-3">팀장만 바꿀 수 있어요.</p>
          )}
        </Card>
      </section>

      {discordBot}

      {notion}

      <section aria-labelledby="h-docs">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="h-docs" className="text-title-3 text-ink">
            자료
          </h2>
          <Button variant="secondary" size="sm" loading={busy === "upload"} onClick={() => notice.ask(() => file.current?.click())}>
            <FileUp className="h-4 w-4" aria-hidden /> 올리기
          </Button>
          <input ref={file} type="file" accept={ACCEPT} className="sr-only" aria-label="자료 파일 고르기" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </div>
        <p className="mb-3 text-body text-ink-2">기획서나 회의 규칙을 올리면 미티가 회의 중에 찾아 봐요. md, txt, pdf, 노션에서 내보낸 zip, 10MB까지.</p>
        {notice.dialog}
        {docs.length === 0 ? (
          <Card>
            <EmptyState face={false} title="올린 자료가 없어요" />
          </Card>
        ) : (
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body text-ink">{d.title}</p>
                  <p className="text-caption text-ink-3">{d.status === "processing" ? "미티가 읽는 중" : d.status === "error" ? (d.error ?? "읽지 못했어요") : `사실 ${d.factCount}개${d.uploadedBy ? `, ${d.uploadedBy.name}` : ""}`}</p>
                </div>
                {d.status === "error" && <Badge tone="danger">실패</Badge>}
                <Button variant="quiet" size="sm" onClick={() => archive(d)}>
                  보관
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
