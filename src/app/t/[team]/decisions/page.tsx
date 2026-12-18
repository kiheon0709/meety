import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { serverApi } from "@/lib/client-api/server";
import type { DecisionNode } from "@/lib/client-api/server";
import { Card, EmptyState } from "@/components/ds";
import { PageHeader } from "@/components/app/TeamShell";
import { LinkTabs } from "@/components/app/LinkTabs";
import { VIEWS, byTopic, inView, viewOf, type DecisionView } from "@/components/app/decisions";
import { dueLabel } from "@/components/app/format";

export const metadata = { title: "결정" };

const EMPTY: Record<DecisionView, { title: string; body: string }> = {
  now: { title: "아직 정한 게 없어요", body: "회의에서 정한 것은 미티가 여기에 주제별로 모아 둬요." },
  open: { title: "못 정한 것이 없어요", body: "회의에서 나왔지만 아직 정하지 못한 안건이 여기에 남아요." },
  todo: { title: "할 일이 없어요", body: "회의에서 누가 무엇을 하기로 하면 여기에 모여요." },
  review: { title: "확인할 것이 없어요", body: "미티가 정리한 것 중 팀 확인이 필요한 것이 여기에 와요." },
};

export default async function DecisionsPage({ params, searchParams }: PageProps<"/t/[team]/decisions">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const view = viewOf((await searchParams).view);
  const all = await api.decisions(teamId);
  const base = `/t/${teamId}`;
  const shown = all.filter((n) => inView(n, view));
  const groups = byTopic(shown);

  return (
    <div className="mx-auto w-full max-w-[880px] px-5 lg:px-10">
      <PageHeader title="결정" sub="팀이 지금 무엇으로 정해 두었는지, 언제 왜 바뀌었는지" />
      <LinkTabs label="결정 보기" value={view} items={VIEWS.map((v) => ({ key: v.key, label: v.label, href: `${base}/decisions?view=${v.key}`, count: all.filter((n) => inView(n, v.key)).length }))} />

      {groups.length === 0 ? (
        <Card className="mb-16">
          <EmptyState face={all.length === 0} title={EMPTY[view].title} body={EMPTY[view].body} />
        </Card>
      ) : (
        <ul className="mb-16 divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
          {groups.flatMap((g) => g.items).map((n) => (
            <Row key={n.id} n={n} href={`${base}/decisions/${encodeURIComponent(n.id)}`} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ n, href }: { n: DecisionNode; href: string }) {
  const done = n.type === "action" && n.status === "done";
  return (
    <li>
      <Link href={href} className="flex min-h-14 items-center gap-3 px-4 py-3.5 transition-colors hover:bg-surface-2/50 sm:px-5">
        <span className="min-w-0 flex-1">
          <span className="block text-micro text-ink-3">{n.topic || "주제 없음"}</span>
          <span className={`block text-body font-medium ${done ? "text-ink-3 line-through" : "text-ink"}`}>{n.title}</span>
          <span className="mt-0.5 flex flex-wrap gap-x-3 text-caption text-ink-3">
            {n.reviewPending && (
              <span className="inline-flex items-center gap-1.5 text-warn">
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
                확인 필요
              </span>
            )}
            {n.status === "proposed" && !n.reviewPending && <span>제안</span>}
            {n.type === "action" && (n.owner ? <span className="text-ink-2">{n.owner}</span> : <span className="text-warn">담당 없음</span>)}
            {n.due && <span>{dueLabel(n.due)}까지</span>}
            {n.supersedes && <span>바뀐 적 있음</span>}
            {n.commentCount > 0 && <span>댓글 {n.commentCount}</span>}
          </span>
        </span>
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-3" />
      </Link>
    </li>
  );
}
