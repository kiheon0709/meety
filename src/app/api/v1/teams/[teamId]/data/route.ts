import { z } from "zod";
import { requireOwner } from "@/server/authz";
import { body, noContent, route } from "@/server/http";
import { purgeTeamData } from "@/server/retention";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
// 전부 지우기 (팀장만). 팀 자료, 회의, 받아쓰기, 결정 기록, 목소리 지문. 팀과 멤버, 계정은 남는다. 몸통 { confirm: true }
export const DELETE = route<P>(async (req, { teamId }) => {
  await requireOwner(req.headers, teamId);
  await body(req, z.object({ confirm: z.literal(true) }));
  await purgeTeamData(teamId);
  return noContent();
});
