// /api/v1 요청 몸통 검사. 꼴은 api-contract.ts와 같다.
import { z } from "zod";

const name = z.string().trim().min(1, "비어 있어요").max(60, "60자까지예요");
const role = z.enum(["owner", "member"]);
const isoTime = z.iso.datetime({ offset: true });
const roleKind = z.enum(["conflict", "owner_gap", "structure", "quiet_member", "research", "feedback", "suggest"]);

export const UpdateMe = z.object({ name: name.optional() });
// 계정 지우기: 비밀번호로 한 번 더 (구글만 쓰는 계정은 이메일을 다시 적는다)
export const DeleteAccount = z.object({ password: z.string().max(128).optional(), confirmEmail: z.string().max(200).optional() });
// 팀 지우기: 팀 이름을 그대로 다시 적는다
export const DeleteTeam = z.object({ name: z.string().max(60) });

export const CreateTeam = z.object({ name, myName: name.optional() });
export const UpdateTeam = z.object({
  name: name.optional(),
  approvalMode: z.enum(["any", "deciders", "count"]).optional(),
  approvalCount: z.number().int().min(1).max(20).optional(),
  reviewHours: z.number().int().min(0).max(720).optional(),
  discordWebhook: z.string().max(300).nullable().optional(),
  meety: z
    .object({ mode: z.enum(["decision", "brainstorm", "presentation"]), participation: z.number().int().min(0).max(10), roles: z.partialRecord(roleKind, z.boolean()) })
    .partial()
    .nullable()
    .optional(),
  voice: z.enum(["Jiwoo", "Hyunwoo"]).nullable().optional(),
});

export const AddGuestMember = z.object({ name });
export const UpdateMember = z.object({ name: name.optional(), role: role.optional() });

export const CreateInvite = z.object({
  role: role.optional(),
  email: z.email().max(200).optional(),
  expiresInHours: z.number().int().min(1).max(720).optional(),
  maxUses: z.number().int().min(1).max(1000).nullable().optional(),
});
export const AcceptInvite = z.object({ claimMemberId: z.string().max(64).optional(), name: name.optional() });

export const AgendaItem = z.object({ title: z.string().trim().min(1).max(200), expected: z.array(z.string().trim().min(1).max(200)).max(20) });
export const Prep = z.object({
  agenda: z.array(AgendaItem).max(30),
  participants: z.array(name).max(50),
  host: name.nullable(),
  mode: z.enum(["decision", "brainstorm", "presentation"]),
  participation: z.number().int().min(0).max(10),
  roles: z.partialRecord(roleKind, z.boolean()),
  docIds: z.array(z.string().max(80)).max(50),
  plannedMinutes: z.number().int().min(1).max(600).nullable(),
});
export const CreateMeeting = z.object({ title: z.string().trim().min(1).max(200), scheduledAt: isoTime.optional(), prep: Prep.partial().optional(), quick: z.boolean().optional() });
export const UpdateMeeting = z.object({ title: z.string().trim().min(1).max(200).optional(), scheduledAt: isoTime.nullable().optional(), prep: Prep.partial().optional() });

export const CreateComment = z.object({ text: z.string().trim().min(1).max(2000) });

export const UpdateLimits = z.object({
  monthlyMeetingMinutes: z.number().int().min(0).optional(),
  monthlyCostUsd: z.number().min(0).optional(),
  perMeetingCostUsd: z.number().min(0).optional(),
});

export const Vote = z.object({ vote: z.enum(["approve", "reject"]), note: z.string().trim().max(500).optional() });
export const Revert = z.object({ undo: z.boolean().optional() });
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD 꼴이에요");
export const UpdateTodo = z.object({
  owner: name.nullable().optional(),
  due: ymd.nullable().optional(),
  status: z.enum(["open", "done"]).optional(),
  note: z.string().trim().max(300).optional(),
});
export const ReadNotifications = z.object({ ids: z.array(z.string().max(64)).max(500).optional() });
