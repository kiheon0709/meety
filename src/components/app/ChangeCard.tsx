import { ArrowDown, ArrowRight } from "lucide-react";
import { Avatar, Badge, Card } from "@/components/ds";
import type { ResultChange } from "@/lib/client-api";
import { STATUS_LABEL, TYPE_LABEL } from "./labels";
import { plain, speakerName } from "./format";

const OP_LABEL: Record<ResultChange["op"], string> = { add: "새로 정함", update: "고침", supersede: "바뀜", withdraw: "취소" };

// 회의 뒤 정리의 중심: 무엇이 무엇으로 바뀌었는지. 옛것은 흐리게 취소선, 새것은 굵게.
export function ChangeCard({ c, children }: { c: ResultChange; children?: React.ReactNode }) {
  // 제목이 바뀌었으면 제목을, 아니면 상태 변화(의견: 열림 → 받아들임)를 옛것과 새것으로 보인다
  const titleChanged = !!c.before?.title && c.before.title !== c.node.title;
  const statusChanged = !titleChanged && !!c.before?.status && c.before.status !== c.node.status;
  const from = titleChanged ? c.before!.title : undefined;
  return (
    <Card as="article" className="p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-caption text-ink-3">
          {c.node.topic} <span className="text-ink-3">{OP_LABEL[c.op]}</span>
        </span>
        {c.review === "pending" ? (
          <Badge tone="warn" dot>
            확인 필요
          </Badge>
        ) : c.review === "rejected" ? (
          <Badge tone="danger">반대로 보류</Badge>
        ) : (
          <Badge tone="ok">확정</Badge>
        )}
      </div>

      {from ? (
        <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.3fr)] sm:gap-3">
          <p className="rounded-[10px] bg-surface-2 px-3 py-2.5 text-body text-ink-3 line-through decoration-ink-3/60">
            <span className="sr-only">전에는 </span>
            {from}
          </p>
          <ArrowDown aria-hidden className="mx-auto h-4 w-4 text-ink-3 sm:hidden" />
          <ArrowRight aria-hidden className="hidden h-4 w-4 text-ink-3 sm:block" />
          <p className="rounded-[10px] border border-brand-line bg-brand-soft px-3 py-2.5 text-title-3 text-ink">
            <span className="sr-only">이번 회의에서 </span>
            {c.node.title}
          </p>
        </div>
      ) : (
        <>
          <p className="text-title-3 text-ink">{c.node.title}</p>
          {statusChanged && (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-caption text-ink-3">
              <span>{TYPE_LABEL[c.node.type]}</span>
              <span className="line-through">{STATUS_LABEL[c.before!.status!]}</span>
              <ArrowRight aria-hidden className="h-3.5 w-3.5" />
              <span className="sr-only">에서</span>
              <span className="font-medium text-ink">{STATUS_LABEL[c.node.status]}</span>
            </p>
          )}
        </>
      )}

      <p className="mt-3 flex gap-2.5 text-body text-ink-2">
        <span className="shrink-0 pt-px text-caption text-ink-3">이유</span>
        <span className="min-w-0">{plain(c.reason)}</span>
      </p>

      {c.evidence.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-line pt-3">
          {c.evidence.slice(0, 2).map((e, i) => (
            <li key={i} className="flex gap-2.5">
              <Avatar name={speakerName(e.speaker)} size={24} className="mt-0.5" />
              <p className="min-w-0 text-body text-ink-2">
                <span className="mr-1.5 font-medium text-ink">{speakerName(e.speaker)}</span>
                {e.quote}
              </p>
            </li>
          ))}
        </ul>
      )}
      {children}
    </Card>
  );
}
