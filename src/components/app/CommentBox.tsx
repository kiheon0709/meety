"use client";
import { useState } from "react";
import { Avatar, Button, Textarea, useToast } from "@/components/ds";
import { api, ApiFail, type NodeComment } from "@/lib/client-api";
import { dateTimeLabel } from "./format";

// 결정에 댓글. 미티가 다음 회의 정리 때 읽는다.
export function CommentBox({ teamId, nodeId, initial }: { teamId: string; nodeId: string; initial: NodeComment[] }) {
  const toast = useToast();
  const [items, setItems] = useState(initial);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    try {
      const c = await api.addComment(teamId, nodeId, { text: t });
      setItems((xs) => [...xs, c]);
      setText("");
    } catch (err) {
      toast(err instanceof ApiFail ? err.message : "댓글을 남기지 못했어요", { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      {items.length > 0 ? (
        <ul className="mb-4 space-y-4">
          {items.map((c) => (
            <li key={c.id} className="flex gap-3">
              <Avatar name={c.member.name} size={28} />
              <div className="min-w-0">
                <p className="text-caption text-ink-3">
                  <span className="mr-2 font-medium text-ink-2">{c.member.name}</span>
                  {dateTimeLabel(c.createdAt)}
                  {c.readByMeety && <span className="ml-2">미티가 읽음</span>}
                </p>
                <p className="text-body text-ink">{c.text}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-body text-ink-3">아직 댓글이 없어요. 남긴 댓글은 미티가 다음 회의 정리 때 같이 읽어요.</p>
      )}
      <form onSubmit={submit} className="space-y-2">
        <Textarea label="댓글" hideLabel placeholder="이 결정에 대해 남길 말" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} rows={3} />
        <div className="flex justify-end">
          <Button type="submit" size="sm" loading={busy} disabled={!text.trim()}>
            남기기
          </Button>
        </div>
      </form>
    </div>
  );
}
