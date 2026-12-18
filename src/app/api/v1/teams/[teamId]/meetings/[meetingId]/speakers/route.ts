import { requireMember } from "@/server/authz";
import { HttpError, json, route } from "@/server/http";
import { assignSpeaker, listSpeakers } from "@/server/speakers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string; meetingId: string };
export const GET = route<P>(async (req, { teamId, meetingId }) => {
  await requireMember(req.headers, teamId);
  return json(await listSpeakers(teamId, meetingId));
});
// { label: "화자 1", memberId } 누구 말인지 고치기. memberId null이면 되돌림
export const POST = route<P>(async (req, { teamId, meetingId }) => {
  const a = await requireMember(req.headers, teamId);
  const b = (await req.json().catch(() => null)) as { label?: unknown; memberId?: unknown } | null;
  if (!b || typeof b.label !== "string" || !b.label.trim() || b.label.length > 40 || !(b.memberId === null || (typeof b.memberId === "string" && b.memberId.length <= 80)))
    throw new HttpError("validation", "label과 memberId(또는 null)가 필요해요");
  return json(await assignSpeaker(a, meetingId, { label: b.label, memberId: b.memberId as string | null }));
});
