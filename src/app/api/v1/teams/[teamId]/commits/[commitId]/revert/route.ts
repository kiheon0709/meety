import { requireOwner } from "@/server/authz";
import { json, route } from "@/server/http";
import { revertCommit } from "@/server/ledger";
import { Revert } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 팀장만. 몸통 { undo: true }면 되돌리기를 취소한다 (몸통 없어도 됨)
export const POST = route<{ teamId: string; commitId: string }>(async (req, { teamId, commitId }) => {
  const a = await requireOwner(req.headers, teamId);
  const text = await req.text();
  let undo = false;
  if (text) {
    const r = Revert.safeParse((() => { try { return JSON.parse(text); } catch { return null; } })());
    if (!r.success) return json({ error: { code: "validation", message: "몸통은 { undo?: boolean }이에요" } }, 400);
    undo = !!r.data.undo;
  }
  return json(await revertCommit(a, commitId, undo));
});
