import { notFound } from "next/navigation";
import { serverApi, NotFound } from "@/lib/client-api/server";
import type { CommitSummary } from "@/lib/client-api/server";
import { Avatar, Badge, ButtonLink, Card, MeetyFace, SectionHead } from "@/components/ds";
import { PageHeader } from "@/components/app/TeamShell";
import { CommentBox } from "@/components/app/CommentBox";
import { STATUS_LABEL, TYPE_LABEL } from "@/components/app/labels";
import { dateLabel, dueLabel } from "@/components/app/format";

export const metadata = { title: "결정" };

export default async function DecisionPage({ params }: PageProps<"/t/[team]/decisions/[id]">) {
  const { team: teamId, id } = await params;
  const api = await serverApi();
  const d = await api.decision(teamId, decodeURIComponent(id)).catch((e) => {
    if (e instanceof NotFound) notFound();
    throw e;
  });
  const n = d.node;
  const base = `/t/${teamId}`;
  return (
    <div className="mx-auto w-full max-w-[760px] px-5 pb-16 lg:px-10">
      <PageHeader back={{ href: `${base}/decisions`, label: "결정" }} title={n.title} sub={`${n.topic || "주제 없음"}, ${TYPE_LABEL[n.type]}`} />

      <div className="-mt-2 mb-8 flex flex-wrap items-center gap-2">
        {n.reviewPending ? (
          <Badge tone="warn" dot>
            확인 필요
          </Badge>
        ) : (
          <Badge tone={n.status === "agreed" || n.status === "done" || n.status === "resolved" ? "ok" : "neutral"}>{STATUS_LABEL[n.status]}</Badge>
        )}
        {n.owner && <span className="text-caption text-ink-2">담당 {n.owner}</span>}
        {n.due && <span className="text-caption text-ink-3">{dueLabel(n.due)}까지</span>}
      </div>

      {n.body && <p className="mb-6 text-body text-ink-2">{n.body}</p>}
      {(n.supersedes || n.supersededBy) && (
        <div className="mb-10 flex flex-wrap gap-2">
          {n.supersedes && (
            <ButtonLink href={`${base}/decisions/${encodeURIComponent(n.supersedes)}`} variant="secondary" size="sm">
              이전 결정 보기
            </ButtonLink>
          )}
          {n.supersededBy && (
            <ButtonLink href={`${base}/decisions/${encodeURIComponent(n.supersededBy)}`} size="sm">
              바뀐 지금 결정 보기
            </ButtonLink>
          )}
        </div>
      )}
      {!n.body && !n.supersedes && !n.supersededBy && <div className="mb-4" />}

      <section aria-labelledby="h-history" className="mb-10">
        <SectionHead id="h-history" title="바뀐 이력" />
        <ol className="relative space-y-5 border-l border-line pl-6">
          {d.history.map((c) => (
            <HistoryItem key={c.id} c={c} />
          ))}
        </ol>
      </section>

      {d.evidence.length > 0 && (
        <section aria-labelledby="h-evidence" className="mb-10">
          <SectionHead id="h-evidence" title="근거 발언" />
          <ul className="space-y-3">
            {d.evidence.slice(0, 5).map((e, i) => (
              <li key={i} className="flex gap-3">
                <Avatar name={e.speaker ?? "자"} size={28} />
                <p className="min-w-0 text-body text-ink-2">
                  <span className="mr-1.5 font-medium text-ink">{e.speaker ?? (e.kind === "doc" ? "자료" : "댓글")}</span>
                  {e.quote}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="h-comments">
        <SectionHead id="h-comments" title="댓글" />
        <Card className="p-4 sm:p-5">
          <CommentBox teamId={teamId} nodeId={n.id} initial={d.comments} />
        </Card>
      </section>
    </div>
  );
}

function HistoryItem({ c }: { c: CommitSummary }) {
  const meety = c.author.memberId === null;
  return (
    <li className="relative">
      <span aria-hidden className={`absolute -left-[29px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-bg ${c.status === "pending" ? "bg-warn" : c.status === "rejected" ? "bg-danger" : "bg-brand"}`} />
      <p className="text-caption text-ink-3">{dateLabel(c.createdAt)}</p>
      <p className="mt-0.5 text-body text-ink">{c.message}</p>
      <p className="mt-1 flex items-center gap-1.5 text-caption text-ink-3">
        {meety ? <MeetyFace size={16} /> : <Avatar name={c.author.name} size={16} />}
        {c.author.name}
        {c.status === "pending" && <span className="text-warn">확인 기다리는 중</span>}
        {c.status === "rejected" && <span className="text-danger">반대로 보류</span>}
        {c.reverted && <span>되돌림</span>}
      </p>
    </li>
  );
}
