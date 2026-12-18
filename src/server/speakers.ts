// 회의 뒤 임시 화자 고치기 (계약 3-3절). 목소리를 등록 안 한 사람의 말은 실시간이 "화자 N"으로 적는다.
// 누구 말인지 고치면: 발화의 화자, 회의 참석자, 이 회의가 만든 노드의 담당(커밋 하나)을 그 이름으로. 모델은 부르지 않는다.
// 처음 이름은 sources.speaker_label에 남고, 어느 노드를 바꿨는지는 meeting_speakers에 남아 다시 고치거나 되돌릴 수 있다.
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type * as C from "./api-contract";
import type { TeamAccess } from "./authz";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import { lockTeam, manualCommit } from "./ledger";

const { sources, meetings, meetingSpeakers, members, nodes, commits } = schema;

async function meetingOf(teamId: string, meetingId: string) {
  const [m] = await getDb()
    .select()
    .from(meetings)
    .where(and(eq(meetings.teamId, teamId), eq(meetings.id, meetingId)));
  if (!m) throw new HttpError("not_found", "회의를 찾지 못했어요");
  return m;
}

export async function listSpeakers(teamId: string, meetingId: string): Promise<C.SpeakersRes> {
  await meetingOf(teamId, meetingId);
  const db = getDb();
  const rows = await db
    .select({ speaker: sources.speaker, label: sources.speakerLabel, text: sources.text })
    .from(sources)
    .where(and(eq(sources.teamId, teamId), eq(sources.meetingId, meetingId), eq(sources.kind, "utterance")))
    .orderBy(asc(sources.idx));
  const set = new Map((await db.select().from(meetingSpeakers).where(eq(meetingSpeakers.meetingId, meetingId))).map((r) => [r.label, r]));
  const items = new Map<string, C.SpeakerItem>();
  for (const r of rows) {
    const key = r.label ?? r.speaker;
    const it = items.get(key) ?? {
      label: key,
      temp: !!r.label,
      name: r.label ? (set.get(r.label)?.memberId ? set.get(r.label)!.name : null) : r.speaker,
      memberId: r.label ? (set.get(r.label)?.memberId ?? null) : null,
      count: 0,
      samples: [],
    };
    it.count++;
    if (it.samples.length < 2 && r.text.trim()) it.samples.push(r.text.slice(0, 80));
    items.set(key, it);
  }
  return { items: [...items.values()] };
}

// label("화자 N")을 그 멤버로. memberId가 null이면 되돌린다. 회의가 done일 때만, 팀장이나 그 회의 참석자만
export async function assignSpeaker(a: TeamAccess, meetingId: string, req: { label: string; memberId: string | null }): Promise<C.SpeakersRes> {
  const teamId = a.team.id;
  const m = await meetingOf(teamId, meetingId);
  if (m.status !== "done") throw new HttpError("conflict", "회의 정리가 끝난 뒤에 고칠 수 있어요");
  const planned = ((m.prep as { participants?: string[] } | null)?.participants ?? []) as string[];
  if (a.member.role !== "owner" && !m.participants.includes(a.member.name) && !planned.includes(a.member.name)) throw new HttpError("forbidden", "팀장이나 이 회의 참석자만 고칠 수 있어요");
  const db = getDb();
  await db.transaction(async (tx) => {
    await lockTeam(tx, teamId);
    const has = await tx
      .select({ n: sources.id })
      .from(sources)
      .where(and(eq(sources.meetingId, meetingId), eq(sources.speakerLabel, req.label)))
      .limit(1);
    if (!has.length) throw new HttpError("not_found", "이 회의에 그 임시 화자가 없어요");
    let to = req.label; // 되돌리면 처음 이름
    let memberId: string | null = null;
    if (req.memberId) {
      const [mem] = await tx
        .select()
        .from(members)
        .where(and(eq(members.teamId, teamId), eq(members.id, req.memberId)));
      if (!mem) throw new HttpError("not_found", "멤버를 찾지 못했어요");
      to = mem.name;
      memberId = mem.id;
    }
    const [prev] = await tx
      .select()
      .from(meetingSpeakers)
      .where(and(eq(meetingSpeakers.meetingId, meetingId), eq(meetingSpeakers.label, req.label)));
    const from = prev?.name ?? req.label; // 지금 보이는 이름
    if (from === to) return;

    // 1. 발화의 화자
    await tx
      .update(sources)
      .set({ speaker: to })
      .where(and(eq(sources.meetingId, meetingId), eq(sources.speakerLabel, req.label)));
    // 2. 회의 참석자: 회의 끝 때처럼 지금 발화의 화자들로 다시 센다 (진짜 준영이 따로 말했으면 되돌려도 남는다)
    const spoke = await tx
      .select({ speaker: sources.speaker })
      .from(sources)
      .where(and(eq(sources.meetingId, meetingId), eq(sources.kind, "utterance")))
      .orderBy(asc(sources.idx));
    const parts = [...new Set(spoke.map((x) => x.speaker))].filter((x) => x && x !== "?");
    await tx.update(meetings).set({ participants: parts }).where(eq(meetings.id, meetingId));
    // 3. 담당: 처음이면 이 회의 커밋이 만들거나 바꾼 노드 가운데 담당이 이 임시 화자인 것, 다시 고치면 전에 바꾼 노드 가운데 담당이 그대로인 것
    let targets: string[];
    if (prev) targets = prev.nodeIds;
    else {
      const ids = (await tx.select({ id: commits.id }).from(commits).where(and(eq(commits.teamId, teamId), eq(commits.meetingId, meetingId)))).map((c) => c.id);
      targets = ids.length
        ? (
            await tx
              .select({ id: nodes.id, created: nodes.createdCommitId, updated: nodes.updatedCommitId })
              .from(nodes)
              .where(and(eq(nodes.teamId, teamId), eq(nodes.owner, from), isNotNull(nodes.owner)))
          )
            .filter((n) => ids.includes(n.created) || ids.includes(n.updated))
            .map((n) => n.id)
        : [];
    }
    const now = targets.length
      ? await tx
          .select({ id: nodes.id, title: nodes.title })
          .from(nodes)
          .where(and(eq(nodes.teamId, teamId), inArray(nodes.id, targets), eq(nodes.owner, from)))
      : [];
    const what = req.memberId ? `${req.label} → ${to}` : `${from} → ${req.label} (되돌림)`;
    if (now.length) {
      const message = `"${m.title}" 회의의 ${what}: 담당 ${now.length}개`;
      await manualCommit(tx, a, message, `${a.member.name}: ${message}`, (sid) =>
        now.map((n) => ({ op: "update" as const, node_id: n.id, before: { owner: from }, after: { owner: to }, source_ids: [sid], reason: `회의 뒤 화자 고침 (${what})` })),
      );
    } else {
      const { logEvent } = await import("./ledger");
      await logEvent(tx, { teamId, kind: "manual", actor: a.member.id, refType: "session", refId: meetingId, title: `"${m.title}" 회의의 ${what}` });
    }
    const nodeIds = prev ? prev.nodeIds : now.map((n) => n.id);
    // 되돌려도 줄은 남긴다 (name = 처음 이름): 다음에 다시 고칠 때 같은 노드만 찾게
    await tx
      .insert(meetingSpeakers)
      .values({ meetingId, label: req.label, teamId, memberId, name: to, nodeIds, setBy: a.member.id })
      .onConflictDoUpdate({ target: [meetingSpeakers.meetingId, meetingSpeakers.label], set: { memberId, name: to, nodeIds, setBy: a.member.id, setAt: new Date() } });
  });
  return listSpeakers(teamId, meetingId);
}
