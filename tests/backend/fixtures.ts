// API 시험용 팀 데이터: 팀마다 회의 하나(정리 끝), 발화 2개, 커밋 1개(결정과 할 일), 노드 2개, 자료 1개(사실 1개)
import { getDb, schema } from "@/server/db";

export async function seedTeamData(teamId: string, memberId: string, p: string) {
  const db = getDb();
  await db.insert(schema.meetings).values({
    id: `${p}_mt1`,
    teamId,
    title: `${p} 회의`,
    kind: "live",
    status: "done",
    heldAt: new Date("2026-11-01T01:00:00Z"),
    participants: ["기헌", "준영"],
    topics: { topics: ["출시 일정"], one_line: "출시를 12월로 정했다" },
    liveRecord: { agenda: [{ title: "출시", expected: ["날짜"] }], checklist: [{ agenda: "출시", expected: "날짜", status: "done" }], participants: ["기헌", "준영"], meety: [{ kind: "conflict", channel: "speak", text: "지난번엔 11월이었어요" }], mode: "decision", participation: 6, roles: { suggest: false }, docIds: [`${p}_dc1`] },
  });
  const [u1, u2] = await db
    .insert(schema.sources)
    .values([
      { teamId, meetingId: `${p}_mt1`, kind: "utterance", idx: 0, speaker: "기헌", text: "출시는 12월로 하죠" },
      { teamId, meetingId: `${p}_mt1`, kind: "utterance", idx: 1, speaker: "준영", text: "제가 배포 맡을게요" },
    ])
    .returning({ id: schema.sources.id });
  await db.insert(schema.commits).values({
    id: `${p}_c1`,
    teamId,
    meetingId: `${p}_mt1`,
    seq: 1,
    message: "출시 날짜 결정",
    status: "applied",
    changes: [
      { op: "add", node_id: "D1", node: { type: "decision", title: "출시는 12월", body: "", topic: "출시", owner: null, status: "agreed" }, source_ids: [u1.id], reason: "합의" },
      { op: "add", node_id: "A1", node: { type: "action", title: "배포 준비", body: "", topic: "출시", owner: "준영", status: "open", due: "2026-11-20" }, source_ids: [u2.id], reason: "맡음" },
    ],
    authorMemberId: null,
  });
  await db.insert(schema.nodes).values([
    { teamId, id: "D1", type: "decision", title: "출시는 12월", topic: "출시", status: "agreed", sourceIds: [u1.id], createdCommitId: `${p}_c1`, updatedCommitId: `${p}_c1`, sortOrder: 1 },
    { teamId, id: "A1", type: "action", title: "배포 준비", topic: "출시", owner: "준영", status: "open", due: "2026-11-20", sourceIds: [u2.id], createdCommitId: `${p}_c1`, updatedCommitId: `${p}_c1`, sortOrder: 2 },
  ]);
  await db.insert(schema.docs).values({ teamId, id: `${p}_dc1`, kind: "doc", connector: "upload", title: `${p} 기획서`, uploadedBy: memberId });
  await db.insert(schema.docFacts).values({ teamId, docId: `${p}_dc1`, id: `${p}_dc1#1`, text: "출시 목표는 12월", kind: "plan", loc: "1절", quote: "12월 출시" });
  await db.insert(schema.usageEvents).values({ teamId, meetingId: `${p}_mt1`, kind: "stt", seconds: 600, costUsd: 0.05 });
}
