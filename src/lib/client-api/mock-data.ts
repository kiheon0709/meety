// 화면 목업 데이터. 모양은 백엔드 계약(contract.ts) 그대로다.
// 내용은 미티를 만든 팀의 실제 회의 흐름(주제 정하기 → 차별점 → 입구와 결정권)을 줄여 옮겼다.
import type {
  Doc,
  DecisionDetail,
  DecisionNode,
  Meeting,
  MeetingResult,
  Member,
  PrepDefaults,
  Team,
  UsageRes,
  Utterance,
  CommitSummary,
  Invite,
  InvitePreview,
} from "./contract";

export const TEAM_ID = "sp_demo";
const T = TEAM_ID;
const at = (d: string) => new Date(`2026-${d}:00+09:00`).toISOString(); // 서울 시각으로 적고 UTC로 바꾼다

const voice = (on: boolean, secs = 24) => ({ enrolled: on, enrolledAt: on ? at("11-03T09:10") : null, seconds: on ? secs : null, consentAt: on ? at("11-03T09:09") : null, model: on ? "speaker-v1" : null });

export const members: Member[] = [
  { id: "m_kh", teamId: T, userId: "u_kh", name: "기헌", email: "kiheon@example.com", role: "owner", color: "", voice: voice(true, 31), createdAt: at("09-22T01:00") },
  { id: "m_jy", teamId: T, userId: "u_jy", name: "준영", email: "junyoung@example.com", role: "member", color: "", voice: voice(true, 26), createdAt: at("09-22T01:00") },
  { id: "m_te", teamId: T, userId: null, name: "태은", email: null, role: "member", color: "", voice: voice(false), createdAt: at("09-22T01:00") },
  { id: "m_jh", teamId: T, userId: "u_jh", name: "지호", email: "jiho@example.com", role: "member", color: "", voice: voice(false), createdAt: at("09-22T01:00") },
];
const everyone = members.map((m) => m.name);

export const team: Team = {
  id: T,
  name: "심화프로젝트랩 5조",
  myRole: "owner",
  myMemberId: "m_kh",
  memberCount: members.length,
  createdAt: at("09-22T01:00"),
  settings: { approvalMode: "count", approvalCount: 2, reviewHours: 48, discordWebhookSet: true, meety: null, voice: null },
  limits: { monthlyMeetingMinutes: 600, monthlyCostUsd: 20, perMeetingCostUsd: 1 },
};

const prep0 = {
  agenda: [],
  participants: everyone,
  host: "기헌",
  mode: "decision" as const,
  participation: 7,
  roles: {},
  docIds: ["d_plan"],
  plannedMinutes: 60,
};

const mk = (m: Partial<Meeting> & Pick<Meeting, "id" | "title" | "status" | "heldAt">): Meeting => ({
  teamId: T,
  kind: "live",
  scheduledAt: null,
  startedAt: m.heldAt,
  endedAt: null,
  participants: everyone,
  oneLine: null,
  decisionCount: 0,
  actionCount: 0,
  createdAt: m.heldAt,
  prep: prep0,
  processing: null,
  liveMeetingId: null,
  ...m,
});

export const meetings: Meeting[] = [
  mk({
    id: "mt_5",
    title: "배포 준비",
    status: "planned",
    heldAt: at("11-12T10:00"),
    scheduledAt: at("11-12T10:00"),
    startedAt: null,
    prep: {
      ...prep0,
      agenda: [
        { title: "로그인 방식", expected: ["이메일만 할지 구글도 할지", "담당"] },
        { title: "요금제 초안", expected: ["무료 한도"] },
      ],
    },
  }),
  // 지금 진행 중 (팀원이 같이 보기로 들어온다)
  mk({ id: "mt_6", title: "주간 회의", status: "live", heldAt: at("11-10T14:00"), liveMeetingId: "mt_6" }),
  mk({ id: "mt_4", title: "대회 준비", status: "processing", heldAt: at("11-01T11:00"), processing: { stage: "extract", detail: "결정 뽑는 중", error: null } }),
  mk({
    id: "mt_3",
    title: "입구와 결정권, 발표 준비",
    status: "done",
    heldAt: at("10-10T09:00"),
    endedAt: at("10-10T10:12"),
    oneLine: "녹음 대신 브라우저 녹음과 붙여넣기를 함께 받기로 했고, 결정권은 팀장에게 두기로 했어요.",
    decisionCount: 4,
    actionCount: 6,
  }),
  mk({
    id: "mt_2",
    title: "차별점과 방향 수정",
    status: "done",
    heldAt: at("10-01T09:00"),
    endedAt: at("10-01T10:05"),
    oneLine: "요약 서비스 대신 회의 사이에 바뀌는 결정을 따라가는 쪽으로 방향을 바꿨어요.",
    decisionCount: 3,
    actionCount: 6,
  }),
  mk({
    id: "mt_1",
    title: "주제 정하기",
    status: "done",
    kind: "upload",
    heldAt: at("09-22T09:00"),
    endedAt: at("09-22T09:48"),
    participants: ["기헌", "준영", "태은"],
    oneLine: "후보 두 개 중 AI 회의록 서비스로 주제를 정했어요.",
    decisionCount: 2,
    actionCount: 3,
  }),
];

const node = (n: Partial<DecisionNode> & Pick<DecisionNode, "id" | "type" | "title" | "topic" | "status">): DecisionNode => ({
  body: "",
  owner: null,
  due: null,
  supersededBy: null,
  supersedes: null,
  rejectReason: null,
  reviewPending: false,
  createdCommitId: "c_1",
  updatedCommitId: "c_1",
  commentCount: 0,
  ...n,
});

export const decisions: DecisionNode[] = [
  node({ id: "D7", type: "decision", topic: "주제", title: "회의 사이에 바뀌는 결정을 따라가는 서비스", body: "회의록 요약은 기존 서비스와 겹쳐서, 회의 간 결정과 맥락의 변화를 따라가는 쪽으로 바꿨다.", status: "agreed", supersedes: "D1", updatedCommitId: "c_7", commentCount: 2 }),
  node({ id: "D1", type: "decision", topic: "주제", title: "AI 회의록 요약 서비스", status: "superseded", supersededBy: "D7" }),
  node({ id: "D9", type: "decision", topic: "입력 방식", title: "브라우저 녹음과 회의록 붙여넣기를 함께 받는다", body: "직접 녹음만으로는 품질이 불안정해서 붙여넣기 입구를 같이 둔다.", status: "agreed", supersedes: "D5", updatedCommitId: "c_9" }),
  node({ id: "D5", type: "decision", topic: "입력 방식", title: "녹음 버튼 하나로만 받는다", status: "superseded", supersededBy: "D9" }),
  node({ id: "D10", type: "decision", topic: "결정권", title: "팀장이 동의하면 확정한다", body: "누구나 한 명이면 너무 쉽게 확정돼서, 팀장 동의로 바꾸자는 제안.", status: "proposed", reviewPending: true, updatedCommitId: "c_10" }),
  node({ id: "D8", type: "decision", topic: "이름", title: "서비스 이름은 미티", status: "agreed", updatedCommitId: "c_8" }),
  node({ id: "Q3", type: "question", topic: "요금", title: "가격을 얼마로 할 것인가", status: "open" }),
  node({ id: "Q4", type: "question", topic: "배포", title: "구글 로그인을 처음부터 넣을지", status: "open" }),
  node({ id: "A4", type: "action", topic: "입력 방식", title: "붙여넣기 입력 화면 만들기", owner: "준영", due: "2026-11-14", status: "open" }),
  node({ id: "A5", type: "action", topic: "발표", title: "시연 영상 장면 순서 정하기", owner: "지호", due: "2026-11-13", status: "open" }),
  node({ id: "A6", type: "action", topic: "결정권", title: "확인 방식 설정 화면 문구 다듬기", owner: null, due: null, status: "open" }),
  node({ id: "A2", type: "action", topic: "주제", title: "경쟁 서비스 세 곳 정리", owner: "태은", status: "done" }),
];

export const commits: CommitSummary[] = [
  {
    id: "c_10",
    seq: 10,
    meetingId: "mt_3",
    message: "확정 방식을 팀장 동의로 바꾸자는 제안",
    status: "pending",
    needsReview: true,
    reviewReason: "결정권을 바꾸는 일이라 팀 확인이 필요해요",
    reviewDeadline: at("11-11T09:00"),
    reverted: false,
    author: { memberId: null, name: "미티" },
    votes: [{ memberId: "m_jy", name: "준영", vote: "approve", note: null }],
    createdAt: at("10-10T10:10"),
  },
];

const ev = (speaker: string, quote: string, meetingId = "mt_2") => ({ kind: "utterance" as const, sourceId: 1, meetingId, docId: null, speaker, quote, loc: null });

export const results: Record<string, MeetingResult> = {
  mt_2: {
    meetingId: "mt_2",
    oneLine: "요약 서비스 대신 회의 사이에 바뀌는 결정을 따라가는 쪽으로 방향을 바꿨어요.",
    topics: ["차별점", "주제", "입력 방식", "이름"],
    checklist: [
      { agenda: "차별점", expected: "기존 서비스와 다른 점 한 줄", status: "done", quote: "요약은 클로바노트도 다 해요." },
      { agenda: "입력 방식", expected: "녹음을 어떻게 받을지", status: "done" },
      { agenda: "이름", expected: "후보와 정할 사람", status: "no_owner", note: "후보만 나오고 정할 사람이 없었어요" },
    ],
    decisions: [
      {
        commitId: "c_7",
        op: "supersede",
        node: decisions[0],
        before: { title: "AI 회의록 요약 서비스" },
        reason: "요약은 기존 서비스와 겹친다",
        review: "applied",
        evidence: [ev("기헌", "요약은 클로바노트도 다 해요. 우리는 바뀐 걸 따라가요."), ev("준영", "동의해요. 이게 훨씬 우리 거예요.")],
      },
      {
        commitId: "c_9",
        op: "supersede",
        node: decisions[2],
        before: { title: "녹음 버튼 하나로만 받는다" },
        reason: "직접 녹음은 2주 해 봤는데 품질이 불안정했다",
        review: "pending",
        evidence: [ev("태은", "녹음 버튼만 있으면 회의실 소음 때문에 다 깨져요.")],
      },
      {
        commitId: "c_8",
        op: "add",
        node: decisions[5],
        before: null,
        reason: "부르기 쉬운 두 글자",
        review: "applied",
        evidence: [ev("지호", "미티 어때요. 회의에 같이 앉는 느낌이라.")],
      },
    ],
    actions: [
      { nodeId: "A4", title: "붙여넣기 입력 화면 만들기", owner: "준영", due: "2026-11-14", status: "open", review: "applied" },
      { nodeId: "A5", title: "시연 영상 장면 순서 정하기", owner: "지호", due: "2026-11-13", status: "open", review: "applied" },
      { nodeId: "A6", title: "확인 방식 설정 화면 문구 다듬기", owner: null, due: null, status: "open", review: "applied" },
      { nodeId: "A2", title: "경쟁 서비스 세 곳 정리", owner: "태은", due: null, status: "done", review: "applied" },
    ],
    pendingReview: 1,
    meetyActions: [
      { kind: "conflict", channel: "speak", text: "9월 22일에 녹음 버튼 하나로만 받기로 정했는데, 지금 붙여넣기도 받자는 얘기가 나왔어요. 바꾸는 걸로 할까요?", evidence: [{ label: "9/22 회의 1", quote: "녹음 버튼 하나면 충분해요." }] },
      { kind: "owner_gap", channel: "hand", text: "이름은 후보만 나왔고 정할 사람이 아직 없어요." },
      { kind: "research", channel: "card", text: "지난달 설치 수가 얼마였지?", canvas: { kind: "text", title: "지난달 설치 수가 얼마였지?", lines: ["지난달 회의 앱 설치 수는 120건이에요.", "출처: 9/29 주간 지표"] } },
      { kind: "structure", channel: "hand", text: "두 입장을 한 줄씩 정리해 볼까요?", canvas: { kind: "compare", title: "녹음 받는 방법", aLabel: "기헌", bLabel: "태은", rows: [{ label: "입장", a: "녹음 버튼 하나", b: "붙여넣기도 받기" }] } },
      { kind: "feedback", channel: "hand", text: "반론 없이 바로 정했는데, 녹음 버튼만 두는 안은 따져 봤나요?" },
      { kind: "quiet_member", channel: "private", text: "태은 님, 지금 얘기에 덧붙일 생각이 있으면 편하게 말해 주세요.", to: "host" },
    ],
    usage: { minutes: 65, modelCostUsd: 0.29, speechCostUsd: 0.11, totalCostUsd: 0.4 },
  },
};

export const utterances: Utterance[] = [
  { id: 1, idx: 1, speaker: "기헌", text: "오늘은 차별점부터 얘기해요. 요약은 다른 서비스도 다 하잖아요.", at: at("10-01T09:02") },
  { id: 2, idx: 2, speaker: "준영", text: "맞아요. 클로바노트도 요약은 잘 해요.", at: at("10-01T09:02") },
  { id: 3, idx: 3, speaker: "기헌", text: "그럼 우리는 회의 사이에 바뀐 걸 따라가는 걸로 가요.", at: at("10-01T09:03") },
  { id: 4, idx: 4, speaker: "미티", text: "9월 22일에 녹음 버튼 하나로만 받기로 정했는데, 붙여넣기도 받자는 얘기가 나왔어요.", at: at("10-01T09:20") },
  { id: 5, idx: 5, speaker: "태은", text: "녹음 버튼만 있으면 회의실 소음 때문에 다 깨져요.", at: at("10-01T09:21") },
  // 목소리를 등록 안 한 사람 (임시 화자). 회의 뒤 결과에서 팀원으로 고친다
  { id: 6, idx: 6, speaker: "화자 1", speakerLabel: "화자 1", speakerTemp: true, text: "붙여넣기 화면은 제가 이번 주에 만들어 볼게요.", at: at("10-01T09:24") },
  { id: 7, idx: 7, speaker: "화자 1", speakerLabel: "화자 1", speakerTemp: true, text: "녹음이 깨지면 붙여넣기로 바로 넘어가게요.", at: at("10-01T09:25") },
];

export const docs: Doc[] = [
  { id: "d_plan", teamId: T, title: "미티 기획서.md", kind: "doc", connector: "upload", status: "ready", error: null, bytes: 48200, mime: "text/markdown", factCount: 32, uploadedBy: { memberId: "m_kh", name: "기헌" }, externalUrl: null, createdAt: at("09-25T03:00"), updatedAt: at("09-25T03:00") },
  { id: "d_notion", teamId: T, title: "회의 규칙 (노션)", kind: "page", connector: "notion", status: "ready", error: null, bytes: null, mime: null, factCount: 8, uploadedBy: null, externalUrl: "https://www.notion.so/", createdAt: at("10-02T03:00"), updatedAt: at("10-02T03:00") },
];

export const prepDefaults: PrepDefaults = {
  prep: { ...prep0, agenda: [] },
  carryOver: [
    { nodeId: "Q3", type: "question", title: "가격을 얼마로 할 것인가", owner: null, due: null },
    { nodeId: "A6", type: "action", title: "확인 방식 설정 화면 문구 다듬기", owner: null, due: null },
  ],
  lastMeetingId: "mt_3",
};

export const usage: UsageRes = {
  month: "2026-11",
  limits: team.limits,
  used: { meetingMinutes: 142, modelCostUsd: 2.1, speechCostUsd: 0.86, totalCostUsd: 2.96 },
  remaining: { meetingMinutes: 458, costUsd: 17.04 },
  byMeeting: [
    { meetingId: "mt_4", title: "대회 준비", heldAt: at("11-01T11:00"), usage: { minutes: 77, modelCostUsd: 1.2, speechCostUsd: 0.5, totalCostUsd: 1.7 } },
    { meetingId: "mt_3", title: "입구와 결정권, 발표 준비", heldAt: at("10-10T09:00"), usage: { minutes: 65, modelCostUsd: 0.9, speechCostUsd: 0.36, totalCostUsd: 1.26 } },
  ],
  byKind: [
    { kind: "live_model", costUsd: 1.4, count: 210 },
    { kind: "post_meeting", costUsd: 0.5, count: 2 },
    { kind: "stt", costUsd: 0.6, count: 2 },
    { kind: "tts", costUsd: 0.26, count: 48 },
    { kind: "doc_extract", costUsd: 0.2, count: 2 },
  ],
  byRole: [
    { role: "watch", costUsd: 0.9, calls: 180, inputTokens: 900000, outputTokens: 20000 },
    { role: "speak", costUsd: 0.4, calls: 22, inputTokens: 150000, outputTokens: 4000 },
    { role: "verify", costUsd: 0.1, calls: 8, inputTokens: 40000, outputTokens: 800 },
  ],
};

export const decisionDetails = (id: string): DecisionDetail | null => {
  const n = decisions.find((d) => d.id === id);
  if (!n) return null;
  const prev = n.supersedes ? decisions.find((d) => d.id === n.supersedes) : null;
  const history: CommitSummary[] = [
    ...(prev ? [{ ...commits[0], id: "c_old", seq: 2, meetingId: "mt_1", message: `${prev.title}로 정함`, status: "applied" as const, needsReview: false, reviewReason: null, reviewDeadline: null, author: { memberId: null, name: "미티" }, votes: [], createdAt: at("09-22T09:40") }] : []),
    { ...commits[0], id: n.updatedCommitId, seq: 7, meetingId: "mt_2", message: prev ? `${prev.title}에서 ${n.title}로 바꿈` : `${n.title}로 정함`, status: n.reviewPending ? "pending" : "applied", needsReview: n.reviewPending, author: { memberId: null, name: "미티" }, createdAt: at("10-01T09:40") },
  ];
  return { node: n, history, evidence: results.mt_2.decisions[0].evidence, comments: [] };
};

export const invites: Invite[] = [
  { id: "iv_1", teamId: T, role: "member", email: null, createdBy: "m_kh", expiresAt: at("11-17T09:00"), maxUses: null, uses: 1, revoked: false, createdAt: at("11-10T09:00") },
];

export const invitePreview: InvitePreview = {
  teamName: team.name,
  invitedBy: "기헌",
  role: "member",
  emailLocked: false,
  expiresAt: at("11-17T09:00"),
  valid: true,
  guestMembers: [{ id: "m_te", name: "태은" }],
};
