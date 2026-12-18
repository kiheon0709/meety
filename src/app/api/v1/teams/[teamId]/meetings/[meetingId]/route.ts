import { requireMember } from "@/server/authz";
import { body, json, noContent, route } from "@/server/http";
import { cancelMeeting, getMeeting, updateMeeting } from "@/server/meetings";
import { UpdateMeeting } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string; meetingId: string };
export const GET = route<P>(async (req, { teamId, meetingId }) => {
  await requireMember(req.headers, teamId);
  return json(await getMeeting(teamId, meetingId));
});
export const PATCH = route<P>(async (req, { teamId, meetingId }) => {
  await requireMember(req.headers, teamId);
  return json(await updateMeeting(teamId, meetingId, await body(req, UpdateMeeting)));
});
export const DELETE = route<P>(async (req, { teamId, meetingId }) => {
  await requireMember(req.headers, teamId);
  await cancelMeeting(teamId, meetingId);
  return noContent();
});
