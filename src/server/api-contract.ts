// 미티 백엔드 API 계약 (v1). 설명은 docs/plan/api-contract.md.
// 타입만 있는 파일이다. 화면 코드에서 `import type { ... } from "@/server/api-contract"`로 써도 된다.
// JSON 칸 이름은 camelCase, 시각은 ISO 8601 문자열(UTC), 돈은 미국 달러 소수.

// ───────── 공통 ─────────

export type Id = string;
export type IsoTime = string;

// 실패하면 늘 이 꼴이다. HTTP 상태와 code가 같이 온다.
export interface ApiError {
  error: {
    code: ErrorCode;
    message: string; // 사람에게 보여 줄 수 있는 한국어 한 줄
    details?: unknown; // validation이면 칸별 문제 목록, quota_exceeded면 QuotaDetails
  };
}

export type ErrorCode =
  | "unauthorized" // 401 로그인 안 됨, 세션 만료
  | "forbidden" // 403 팀 멤버지만 이 일을 할 역할이 아님
  | "not_found" // 404 없음. 다른 팀 것이어도 404 (있는지 알려 주지 않음)
  | "validation" // 400 요청 모양이 틀림
  | "conflict" // 409 지금 상태에서 못 함 (이미 멤버, 이미 끝난 회의, 마지막 팀장 내보내기 등)
  | "quota_exceeded" // 402 팀 사용량 한도에 닿음
  | "rate_limited" // 429 너무 자주 요청함
  | "payload_too_large" // 413 파일이 큼
  | "internal" // 500
  | "upstream" // 502 바깥 서비스(노션 등)가 실패함
  | "unavailable"; // 503 서버에 그 기능 준비가 안 됨 (예: 노션 앱 키 없음)

export interface QuotaDetails {
  kind: "meeting_minutes" | "model_cost" | "meeting_cost" | "meeting_count" | "team_minutes"; // meeting_count: 베타 팀당 회의 수 (MEETY_MAX_MEETINGS_PER_TEAM), team_minutes: 베타 팀 시간 (MEETY_TEAM_MAX_MINUTES, 분)
  limit: number;
  used: number;
  resetsAt: IsoTime | null; // 다음 달 1일 00:00 (Asia/Seoul). 회의당 한도는 null
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null; // 다음 쪽이 없으면 null. 다음 요청에 ?cursor=로 넣는다
}

// ───────── 인증 (Better Auth, /api/auth/*) ─────────
// 요청과 응답 꼴은 Better Auth 그대로다. 여기는 화면이 실제로 쓰는 것만 적는다.

export interface SignUpReq {
  email: string;
  password: string; // 8자 이상 128자 이하
  name: string; // 팀에서 보일 이름
}
export interface SignInReq {
  email: string;
  password: string;
  rememberMe?: boolean; // 기본 true. false면 브라우저를 닫으면 끝나는 세션
}
export interface AuthUser {
  id: Id;
  email: string;
  name: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: IsoTime;
  updatedAt: IsoTime;
}
export interface AuthSession {
  id: Id;
  userId: Id;
  expiresAt: IsoTime;
}
// POST /api/auth/sign-up/email, POST /api/auth/sign-in/email 응답
export interface SignInRes {
  token: string; // 쿠키에도 실리므로 화면은 쓰지 않는다
  user: AuthUser;
}
// GET /api/auth/get-session 응답. 로그인 안 했으면 null
export type GetSessionRes = { session: AuthSession; user: AuthUser } | null;

// ───────── 나 ─────────

// GET /api/v1/me
export interface MeRes {
  user: { id: Id; email: string; name: string; createdAt: IsoTime };
  teams: TeamSummary[];
}
// PATCH /api/v1/me
export interface UpdateMeReq {
  name?: string;
}

// ───────── 팀 ─────────

export type TeamRole = "owner" | "member"; // owner = 팀장 = 결정권자. 팀에 owner가 한 명 이상 있어야 한다
export type ApprovalMode = "any" | "deciders" | "count"; // 누구나 한 명, 팀장만, 여러 명 동의

export interface TeamSummary {
  id: Id;
  name: string;
  myRole: TeamRole;
  myMemberId: Id;
  memberCount: number;
  createdAt: IsoTime;
}

export interface Team extends TeamSummary {
  settings: TeamSettings;
  limits: TeamLimits;
  teamTime?: TeamTime | null; // 베타 팀 시간 한도 (MEETY_TEAM_MAX_MINUTES, 없으면 null)
}

export interface TeamSettings {
  approvalMode: ApprovalMode;
  approvalCount: number; // approvalMode가 count일 때 필요한 동의 수
  reviewHours: number; // 확인 대기 결정이 반대 없이 확정되기까지 시간. 0이면 자동 확정 안 함
  discordWebhookSet: boolean; // 주소 자체는 돌려주지 않는다 (키 보호)
  meety: MeetyDefaults | null; // 팀이 정한 미티 기본값. null이면 새 회의는 지난 회의 값을 따른다
  voice: TtsVoice | null; // 미티 목소리. null이면 서버 기본 (Jiwoo)
}

// 미티 목소리: Soniox tts-rt-v2의 한국어 화자 둘
export const TTS_VOICES = ["Jiwoo", "Hyunwoo"] as const;
export type TtsVoice = (typeof TTS_VOICES)[number];

// 팀이 정한 미티 기본값 (참여도 다이얼, 모드 프리셋, 역할 켜고 끄기).
// 새 회의 준비(GET prep-defaults)는 이것과 지난 회의 값 가운데 나중에 정한 것을 쓴다:
//   팀 설정에서 바꾸면 다음 회의부터 이 값, 그 뒤 회의 준비에서 다르게 정하면 그 회의 값이 다시 기본이 된다
export interface MeetyDefaults {
  mode: MeetingMode;
  participation: number; // 0~10
  roles: Partial<Record<RoleKind, boolean>>; // 빠진 역할은 mode 기본값
  updatedAt: IsoTime;
}

// POST /api/v1/teams
export interface CreateTeamReq {
  name: string; // 1~60자
  myName?: string; // 이 팀에서 내 이름. 없으면 계정 이름
}
// PATCH /api/v1/teams/{teamId}  (팀장만)
export interface UpdateTeamReq {
  name?: string;
  approvalMode?: ApprovalMode;
  approvalCount?: number; // 1~20
  reviewHours?: number; // 0~720
  discordWebhook?: string | null; // https://discord.com/api/webhooks/... 만. null이면 지움
  meety?: Partial<Pick<MeetyDefaults, "mode" | "participation" | "roles">> | null; // 빠진 칸은 지금 기본값 그대로. null이면 팀 기본값을 지움
  voice?: TtsVoice | null; // null이면 서버 기본으로
}

// ───────── 멤버 ─────────

export interface Member {
  id: Id;
  teamId: Id;
  userId: Id | null; // null이면 계정 없는 이름만 있는 멤버 (회의 참석자로만 쓰임)
  name: string;
  email: string | null; // 계정이 있는 멤버만. 같은 팀 멤버에게만 보인다
  role: TeamRole;
  color: string;
  voice: VoiceStatus;
  createdAt: IsoTime;
}

// POST /api/v1/teams/{teamId}/members  계정 없는 멤버 추가 (팀장만)
export interface AddGuestMemberReq {
  name: string;
}
// PATCH /api/v1/teams/{teamId}/members/{memberId}
//   role은 팀장만 바꾼다. name은 본인이나 팀장이 바꾼다
export interface UpdateMemberReq {
  name?: string;
  role?: TeamRole;
}
// DELETE /api/v1/teams/{teamId}/members/{memberId}  팀장이 내보내거나 본인이 나감. 204

// ───────── 초대 ─────────

export interface Invite {
  id: Id;
  teamId: Id;
  role: TeamRole;
  email: string | null; // 적으면 그 이메일 계정만 받을 수 있다. 메일은 보내지 않는다 (링크를 직접 전달)
  createdBy: Id; // member id
  expiresAt: IsoTime;
  maxUses: number | null; // null이면 기한 안에서 여러 번
  uses: number;
  revoked: boolean;
  createdAt: IsoTime;
}
// POST /api/v1/teams/{teamId}/invites  (팀장만)
export interface CreateInviteReq {
  role?: TeamRole; // 기본 member
  email?: string;
  expiresInHours?: number; // 기본 168 (7일), 최대 720
  maxUses?: number | null; // 기본 null
}
// 링크의 토큰은 만들 때 한 번만 돌려준다. 서버에는 해시만 남는다
export interface CreateInviteRes {
  invite: Invite;
  token: string;
  url: string; // {APP_URL}/join/{token}
}
// GET /api/v1/invites/{token}  로그인 없이 볼 수 있다
export interface InvitePreview {
  teamName: string;
  invitedBy: string; // 초대한 멤버 이름
  role: TeamRole;
  emailLocked: boolean; // 이메일이 정해진 초대인지 (이메일 자체는 안 보여 줌)
  expiresAt: IsoTime;
  valid: boolean; // 만료, 취소, 횟수 다 씀이면 false
  guestMembers: { id: Id; name: string }[]; // "내가 이 사람이에요"로 고를 수 있는 계정 없는 멤버
}
// POST /api/v1/invites/{token}/accept  (로그인 필요)
export interface AcceptInviteReq {
  claimMemberId?: Id; // 계정 없는 멤버 자리를 내 것으로. 없으면 새 멤버
  name?: string; // 새 멤버일 때 이름. 없으면 계정 이름
}
export interface AcceptInviteRes {
  team: TeamSummary;
  member: Member;
}

// ───────── 회의 ─────────

// planned: 준비만 함, live: 미티와 회의 중, processing: 회의 뒤 정리 중, done: 끝, error: 정리 실패, canceled: 취소
export type MeetingStatus = "planned" | "live" | "processing" | "done" | "error" | "canceled";
// live: 미티와 실시간, upload: 녹음이나 받아쓴 글을 올림, discussion: 회의 밖 대화(댓글, 말로 고치기)를 모은 것
export type MeetingKind = "live" | "upload" | "discussion";
export type MeetingMode = "decision" | "brainstorm" | "presentation";
export type RoleKind = "conflict" | "owner_gap" | "structure" | "quiet_member" | "research" | "feedback" | "suggest";
export type ProcessingStage = "queued" | "topics" | "extract" | "verify" | "save" | "briefing" | "done" | "error";

export interface AgendaItem {
  title: string;
  expected: string[]; // 이 안건이 끝날 때 나와야 하는 것
}

// 회의 준비. 시작 전에는 고칠 수 있다
export interface MeetingPrep {
  agenda: AgendaItem[];
  participants: string[]; // 멤버 이름. 계정 없는 사람도 이름으로
  host: string | null; // 참석자 중 한 명. null이면 첫 참석자
  mode: MeetingMode;
  participation: number; // 참여도 0~10
  roles: Partial<Record<RoleKind, boolean>>; // 빠진 역할은 mode 기본값
  docIds: Id[]; // 이 회의에서 미티가 볼 자료
  plannedMinutes: number | null;
}

export interface MeetingSummary {
  id: Id;
  teamId: Id;
  title: string;
  kind: MeetingKind;
  status: MeetingStatus;
  scheduledAt: IsoTime | null; // 잡아 둔 시각
  startedAt: IsoTime | null;
  endedAt: IsoTime | null;
  heldAt: IsoTime; // 목록 정렬 기준. 열린 시각, 없으면 잡아 둔 시각, 없으면 만든 시각
  participants: string[];
  oneLine: string | null; // 회의 뒤 한 줄 요약
  decisionCount: number; // 이 회의로 생기거나 바뀐 결정 수
  actionCount: number; // 이 회의로 생긴 할 일 수
  createdAt: IsoTime;
}

export interface Meeting extends MeetingSummary {
  prep: MeetingPrep;
  processing: ProcessingState | null; // processing, error일 때만
  liveMeetingId: Id | null; // 실시간 회의 id (/api/live/{liveMeetingId}/*). live, 끝난 live 회의만
}

export interface ProcessingState {
  stage: ProcessingStage;
  detail: string | null;
  error: string | null;
}

// GET /api/v1/teams/{teamId}/meetings?status=&kind=&q=&limit=&cursor=  → Page<MeetingSummary>
//   status는 쉼표로 여러 개. q는 제목 검색. limit 기본 20 최대 100. 최근 것부터

// POST /api/v1/teams/{teamId}/meetings  회의 잡기 (준비)
export interface CreateMeetingReq {
  title: string;
  scheduledAt?: IsoTime;
  prep?: Partial<MeetingPrep>; // 빠진 칸은 GET prep-defaults 값
  // 바로 시작(팀 홈 "바로 회의 시작"): 빠진 칸을 prep-defaults 대신 이렇게 채운다.
  // 참석자는 계정 있는 팀원 모두(호스트는 만든 사람), 자료는 올린 것 모두, 안건 없음, 미티 설정은 팀 기본값(없으면 새 팀 기본)
  quick?: boolean;
}
// PATCH /api/v1/teams/{teamId}/meetings/{meetingId}  planned일 때만. 아니면 409
export interface UpdateMeetingReq {
  title?: string;
  scheduledAt?: IsoTime | null;
  prep?: Partial<MeetingPrep>;
}
// DELETE /api/v1/teams/{teamId}/meetings/{meetingId}  planned면 canceled로. 다른 상태면 409. 204

// GET /api/v1/teams/{teamId}/meetings/prep-defaults  새 회의 준비 칸의 기본값
export interface PrepDefaults {
  prep: MeetingPrep; // 지난 미티 회의의 참석자, 호스트, 종류, 참여도, 역할, 자료
  carryOver: { nodeId: Id; type: "question" | "action"; title: string; owner: string | null; due: string | null }[]; // 지난 회의에서 안 끝난 안건, 할 일
  lastMeetingId: Id | null;
  teamTime?: TeamTime | null; // 베타 팀 시간 한도 (MEETY_TEAM_MAX_MINUTES). 없으면 한도 없음
}

// 베타: 팀마다 실시간 회의 시간을 모두 더해 totalMinutes까지
export interface TeamTime {
  totalMinutes: number;
  usedSeconds: number;
  leftSeconds: number;
}

// POST /api/v1/teams/{teamId}/meetings/upload  녹음을 받아쓴 글이나 붙여 넣은 회의록으로 회의 만들기
//   만들자마자 정리를 시작한다 (status processing). 화면은 GET .../status로 진행을 본다
export interface UploadMeetingReq {
  title: string;
  heldAt?: IsoTime;
  transcript: string; // "이름: 말" 줄 단위. 최대 200,000자
}

// GET /api/v1/teams/{teamId}/meetings/{meetingId}/status  가볍게 자주 부르는 진행 상태
export interface MeetingStatusRes {
  status: MeetingStatus;
  processing: ProcessingState | null;
}

// 실시간 회의 시작은 4번 세션의 POST /api/live/start 다. spaceId 자리에 teamId를 넣는다.
// [제안] StartMeetingReq에 meetingId?를 더해 잡아 둔 회의를 이어 쓴다. 그러면 이 회의가 live가 된다

// 진행 중인 회의 목록: GET /api/v1/teams/{teamId}/meetings?status=live
// POST /api/v1/teams/{teamId}/meetings/{meetingId}/join  내 폰으로 진행 중인 회의에 들어가기 (팀 멤버, status live일 때만. 아니면 409)
//   실시간 작업자 입장권을 멤버 역할로 준다. 폰은 { url, ticket }으로 RtPhone에 붙는다 (audio는 늘 꺼짐: 마이크와 미티 소리는 호스트 폰만).
//   멤버 폰이 할 수 있는 것: 받기, 손든 것 수락(respond), 끊기(interrupt). 회의 끝내기, 설정 바꾸기는 호스트 폰만.
//   "나"(me)는 로그인한 멤버의 이 팀 이름. 사설은 to가 이 이름인 것만 온다. 한 사람이 기기 둘로 들어오면 둘 다 받는다 (기기마다 join을 따로 부른다).
//   입장권은 1분 안에 한 번만 쓴다. 끊긴 뒤 다시 붙기는 RtPhone이 resume으로 한다
export interface JoinMeetingRes {
  url: string; // 작업자 주소 (wss://…/rt)
  role: "member";
  ticket: string;
  me: string; // 이 폰이 받는 사설의 이름
  isParticipant: boolean; // me가 회의 참석자 이름에 있나. false면 사설이 올 일이 없다 (이름이 바뀌었거나 참석자가 아님)
  isHost: boolean; // 이 사람이 회의 호스트인가 (호스트 몫 사설은 호스트 폰으로만 온다)
  title: string;
}

// 회의 뒤 임시 화자 고치기. 목소리를 등록 안 한 사람의 말은 "화자 N"으로 적힌다 (Utterance.speakerLabel)
// GET  /api/v1/teams/{teamId}/meetings/{meetingId}/speakers  → SpeakersRes (멤버)
// POST /api/v1/teams/{teamId}/meetings/{meetingId}/speakers  AssignSpeakerReq → SpeakersRes
//   회의가 done일 때만(아니면 409). 팀장이나 그 회의 참석자만(403). 없는 임시 화자, 남의 팀 멤버는 404.
//   하는 일: 그 임시 화자 발화의 speaker를 멤버 이름으로, 회의 참석자 목록도, 이 회의가 만들거나 바꾼 노드 가운데 담당이 그 임시 화자인 것을
//   커밋 하나로 그 이름으로 (다른 회의의 같은 "화자 N"은 안 건드림). 소식에 한 줄. 모델은 안 부른다.
//   다시 다른 멤버로 고치면 그때 바꾼 노드만 다시 바꾼다. memberId: null이면 되돌린다
export interface SpeakerItem {
  label: string; // 임시 화자면 "화자 N", 등록한 사람이면 그 이름
  temp: boolean; // 임시 화자였나
  name: string | null; // 지금 이름. 임시 화자를 아직 안 고쳤으면 null
  memberId: Id | null; // 고친 멤버 (임시 화자만)
  count: number; // 발화 수
  samples: string[]; // 짧은 예 둘 (누구인지 알아보게)
}
export interface SpeakersRes {
  items: SpeakerItem[];
}
export interface AssignSpeakerReq {
  label: string;
  memberId: Id | null;
}

// ───────── 회의 뒤 결과 ─────────

// GET /api/v1/teams/{teamId}/meetings/{meetingId}/result  status가 done일 때. 아니면 409
export interface MeetingResult {
  meetingId: Id;
  oneLine: string;
  topics: string[]; // 무슨 얘기를 했는지
  checklist: ChecklistItem[]; // 미티 회의만. 안건마다 나와야 했던 것이 나왔는지
  decisions: ResultChange[]; // 이 회의로 생기거나 바뀐 결정, 의견, 안건, 전제
  actions: ResultAction[]; // 이 회의로 생기거나 바뀐 할 일
  pendingReview: number; // 이 회의 변경 중 팀 확인을 기다리는 수
  meetyActions: MeetyAction[]; // 회의 중 미티가 한 말, 손들기, 카드. 사설(private)은 받는 사람(to가 내 이름, to가 "host"면 호스트)에게만 들어 있다
  usage: MeetingUsage | null;
}

export interface ChecklistItem {
  agenda: string;
  expected: string;
  status: "done" | "open" | "no_owner";
  note?: string;
  quote?: string;
}

export interface ResultChange {
  commitId: Id;
  op: "add" | "update" | "supersede" | "withdraw";
  node: DecisionNode; // 바뀐 뒤 모습
  before: Partial<Pick<DecisionNode, "title" | "body" | "status" | "owner" | "due">> | null; // update, supersede일 때
  reason: string;
  review: "applied" | "pending" | "rejected";
  evidence: Evidence[];
}

export interface ResultAction {
  nodeId: Id;
  title: string;
  owner: string | null;
  due: string | null; // YYYY-MM-DD
  status: "open" | "done";
  review: "applied" | "pending" | "rejected";
}

export interface MeetyAction {
  kind: string; // RoleKind, answer, ack, card(옛 합의 카드)
  channel: "speak" | "hand" | "card" | "private";
  text: string;
  to?: string;
  evidence?: { label: string; quote?: string }[];
  canvas?: MeetyCanvas; // 그때 화면에 띄운 카드. 리서치(research)는 text 꼴에 "출처: ..." 줄, 갈등 구조(structure)는 compare 꼴 기준표. 11/10 뒤 회의만
}

// 회의 중 캔버스 (src/lib/live/contract.ts CanvasSpec과 같은 꼴). 화면은 모르는 kind를 무시한다
export type MeetyCanvas =
  | { kind: "evidence"; items: { label: string; quote?: string; nodeId?: string; docId?: string; loc?: string }[] }
  | { kind: "compare"; title: string; aLabel: string; bLabel: string; rows: { label: string; a: string | number; b: string | number }[] }
  | { kind: "timeline"; title: string; points: { date: string; label: string; current?: boolean }[] }
  | { kind: "bar"; title: string; unit?: string; data: { name: string; value: number }[]; highlight?: string }
  | { kind: "flow"; title: string; mermaid: string }
  | { kind: "text"; title: string; lines: string[] }
  | { kind: "table"; title: string; columns: string[]; rows: { label: string; cells: (string | number)[] }[]; pick?: string }; // 기준표(채점판), 11/10 11차 두뇌

// GET /api/v1/teams/{teamId}/meetings/{meetingId}/utterances?limit=&cursor=  → Page<Utterance>  (limit 기본 200, 최대 1000)
export interface Utterance {
  id: number;
  idx: number; // 회의 안 순서
  speaker: string;
  // 서버는 아래 둘을 늘 보낸다 (옛 목업 자료가 없어서 타입만 선택)
  speakerLabel?: string | null; // 등록 안 한 목소리면 처음 임시 화자 이름 ("화자 1"). 아니면 null
  speakerTemp?: boolean; // 아직 누구 말인지 안 고친 임시 화자 (speaker === speakerLabel)
  text: string;
  at: IsoTime | null;
}

// ───────── 결정 기록 ─────────

export type NodeType = "decision" | "claim" | "question" | "action" | "assumption" | "fact";
// 타입마다 쓸 수 있는 상태
//   decision: proposed agreed superseded withdrawn / claim: open adopted rejected / question: open resolved
//   action: open done / assumption: active broken / fact: active
export type NodeStatus = "proposed" | "agreed" | "superseded" | "withdrawn" | "open" | "adopted" | "rejected" | "resolved" | "done" | "active" | "broken";

export interface DecisionNode {
  id: Id; // 팀 안에서 고유 (예: D12, A3). 팀이 다르면 같은 id가 있을 수 있다
  type: NodeType;
  title: string;
  body: string;
  topic: string;
  owner: string | null;
  status: NodeStatus;
  due: string | null;
  supersededBy: Id | null;
  supersedes: Id | null;
  rejectReason: string | null;
  reviewPending: boolean;
  createdCommitId: Id;
  updatedCommitId: Id;
  commentCount: number;
}

export interface Evidence {
  kind: "utterance" | "doc" | "comment";
  sourceId: number;
  meetingId: Id | null;
  docId: Id | null;
  speaker: string | null;
  quote: string;
  loc: string | null; // 자료 안 위치
}

// GET /api/v1/teams/{teamId}/decisions?type=&status=&topic=&q=  → { items: DecisionNode[] }
//   지금 유효한 모습(HEAD). 쪽 나누기 없음 (팀당 수백 개 수준). type, status는 쉼표로 여러 개

// GET /api/v1/teams/{teamId}/decisions/{nodeId}
export interface DecisionDetail {
  node: DecisionNode;
  history: CommitSummary[]; // 이 항목을 만들거나 바꾼 기록, 오래된 것부터
  evidence: Evidence[];
  comments: NodeComment[];
}

export interface CommitSummary {
  id: Id;
  seq: number; // 팀 안 순서
  meetingId: Id;
  message: string;
  status: "applied" | "pending" | "rejected";
  needsReview: boolean;
  reviewReason: string | null;
  reviewDeadline: IsoTime | null;
  reverted: boolean;
  author: { memberId: Id | null; name: string }; // memberId가 null이면 미티
  votes: { memberId: Id; name: string; vote: "approve" | "reject"; note: string | null }[];
  createdAt: IsoTime;
}

// GET /api/v1/teams/{teamId}/commits?status=&cursor=&limit=  → Page<CommitSummary>  최근 것부터
// GET /api/v1/teams/{teamId}/commits/{commitId}  → CommitSummary & { changes: ResultChange[] }

// POST /api/v1/teams/{teamId}/commits/{commitId}/revert  팀장만. 몸통 { undo?: boolean }. → CommitSummary
//   되돌리면 그 기록을 빼고 HEAD를 다시 만든다. undo: true면 되돌리기 취소. 이미 그 상태면 409

// POST /api/v1/teams/{teamId}/commits/{commitId}/votes  확인 대기 변경에 찬성, 반대. 같은 사람이 다시 내면 바뀐다
//   되돌린 기록, 확인이 필요 없던 기록이면 409
export interface VoteReq {
  vote: "approve" | "reject";
  note?: string;
}
export interface VoteRes {
  verdict: "applied" | "rejected" | "pending" | "conflict";
  approves: number;
  rejects: number;
  needed: number;
}

export interface NodeComment {
  id: Id;
  nodeId: Id;
  member: { id: Id; name: string };
  text: string;
  readByMeety: boolean; // 다음 회의 정리 때 미티가 읽었는지
  createdAt: IsoTime;
}
// GET  /api/v1/teams/{teamId}/decisions/{nodeId}/comments  → { items: NodeComment[] }
// POST /api/v1/teams/{teamId}/decisions/{nodeId}/comments
export interface CreateCommentReq {
  text: string; // 1~2000자
}

// PATCH /api/v1/teams/{teamId}/todos/{nodeId}  할 일 담당, 기한, 끝냄. 기록에 사람이 한 변경으로 남는다
export interface UpdateTodoReq {
  owner?: string | null;
  due?: string | null; // YYYY-MM-DD
  status?: "open" | "done";
  note?: string; // 끝낼 때 한 줄
}

// GET /api/v1/teams/{teamId}/briefing  다음 회의 브리핑
export interface Briefing {
  state: "fresh" | "stale" | "none"; // stale: 기록이 바뀌어 다시 써야 함 (다시 쓰기는 지금 회의 뒤 정리가 SQLite에서 함)
  content: string | null; // 마크다운
  headCommitId: Id | null;
  createdAt: IsoTime | null;
}

// ───────── 팀 소식과 알림 (2차) ─────────

export type FeedKind = "read" | "applied" | "asked" | "dropped" | "briefing" | "todo" | "due" | "settled" | "voted" | "manual" | "reverted" | "error";
export interface FeedItem {
  id: Id;
  kind: FeedKind;
  actor: { memberId: Id | null; name: string }; // memberId null이면 미티
  ref: { type: "meeting" | "commit" | "decision" | "briefing"; id: Id } | null;
  title: string;
  detail: string | null;
  createdAt: IsoTime;
}
// GET  /api/v1/teams/{teamId}/feed?cursor=&limit=  → Page<FeedItem>
// GET  /api/v1/notifications?unread=1  → NotificationsRes  내 모든 팀
// POST /api/v1/notifications/read  body { ids?: notificationId[] }  없으면 전부 읽음. 204
export interface NotificationsRes {
  items: (FeedItem & { notificationId: Id; teamId: Id; readAt: IsoTime | null })[]; // 최근 것부터 100개
  unread: number;
}

// ───────── 자료 ─────────

export type DocStatus = "processing" | "ready" | "error" | "archived";

export interface Doc {
  id: Id;
  teamId: Id;
  title: string;
  kind: "doc" | "page" | "calendar" | "issues" | "channel";
  connector: "upload" | "notion" | string;
  status: DocStatus;
  error: string | null;
  bytes: number | null; // 올린 파일만
  mime: string | null;
  factCount: number;
  uploadedBy: { memberId: Id; name: string } | null;
  externalUrl: string | null;
  createdAt: IsoTime;
  updatedAt: IsoTime;
}

// GET  /api/v1/teams/{teamId}/docs?status=  → { items: Doc[] }  (archived는 status=archived로 물을 때만)
// POST /api/v1/teams/{teamId}/docs  multipart/form-data, 칸 file 하나. 10MB까지. md, txt, pdf, docx
//   202로 Doc(status processing)을 바로 돌려주고 사실 뽑기는 뒤에서 한다. 화면은 GET .../docs/{docId}로 본다
//   같은 내용의 파일을 다시 올리면 있던 Doc을 200으로 돌려준다
// GET    /api/v1/teams/{teamId}/docs/{docId}  → Doc
// GET    /api/v1/teams/{teamId}/docs/{docId}/facts  → { items: DocFact[] }
// DELETE /api/v1/teams/{teamId}/docs/{docId}  status를 archived로. 회의 준비 목록과 검색에서 빠진다. 204

// ───────── 노션 연결 (팀마다 하나) ─────────
// GET    /api/v1/teams/{teamId}/integrations/notion  → NotionStatus  (멤버)
// GET    /api/v1/teams/{teamId}/integrations/notion/connect  → 302 노션 인가 화면 (멤버). 서버에 노션 앱 키가 없으면 503 unavailable
//   인가가 끝나면 /api/integrations/notion/callback 이 /t/{teamId}/settings/integrations?notion=ok 로 돌려보낸다
// POST   /api/v1/teams/{teamId}/integrations/notion/import  {page: 노션 주소나 페이지 id}  → Doc (connector notion, kind page)
//   처음이면 202, 같은 페이지를 다시 가져오면 같은 자료를 새 내용으로 다시 읽고 200. 사실 뽑기는 올리기처럼 뒤에서.
//   연결 안 됨이나 만료는 409, 노션이 실패하면 502 upstream. 미티가 써 넣은 페이지는 409
// DELETE /api/v1/teams/{teamId}/integrations/notion  끊기 (팀장만). 토큰을 지우고 가져온 페이지는 archived로. 204
export interface NotionStatus {
  ready: boolean; // 서버에 노션 앱 키가 있어 새로 연결할 수 있음. false면 설정 칸은 "준비 중"이고 연결 단추가 안 눌린다
  connected: boolean;
  status: "ok" | "expired" | null; // null이면 연결한 적 없음
  pages: Doc[]; // 가져온 노션 페이지 (보관한 것 빼고)
}
export interface NotionImportReq {
  page: string;
}
// GET  /api/v1/teams/{teamId}/integrations/notion/search?q=  → { items: NotionHit[] } (멤버). 노션의 찾기 도구로 이름·내용을 찾는다
// POST /api/v1/teams/{teamId}/integrations/notion/tree  {page}  → NotionTree (멤버). 맨 위 페이지 아래를 따라가 목록과 값 어림만. 자료는 안 만든다
// POST /api/v1/teams/{teamId}/integrations/notion/import-many  {pages: id[]}  → { items: NotionImported[] } (멤버). 한 번에 NotionTree.limits.maxPages까지
export interface NotionHit {
  id: string;
  title: string;
  url: string;
  path: string; // 노션 안의 위치 ("미티 / 회의 공부")
}
export interface NotionTreePage {
  id: string;
  title: string;
  url: string;
  depth: number; // 맨 위 페이지가 0
  chars: number;
  imported: boolean; // 이미 가져온 페이지
}
export interface NotionTree {
  root: NotionTreePage;
  pages: NotionTreePage[]; // 맨 위 페이지 포함
  truncated: boolean; // 한도(깊이·개수)에 걸려 더 있는데 안 읽음
  limits: { maxDepth: number; maxPages: number };
  estimate: { chars: number; usd: number }; // 전부 가져올 때 사실 뽑기 값 어림
}
export interface NotionImported {
  id: string;
  title: string;
  doc: Doc | null;
  error: string | null;
}

export interface DocFact {
  id: Id;
  docId: Id;
  text: string;
  kind: "decision" | "claim" | "number" | "plan";
  loc: string;
  quote: string;
}

// ───────── 목소리 등록 ─────────
// 목소리 지문(임베딩)은 Postgres voice_prints 표에 둔다. 음성 서버는 상태를 갖지 않는다.
// 등록은 회의 연결(4번 실시간 작업자)로 한다: 화면이 동의를 받고 enroll 메시지에 consent: true를 실어 보내면,
// 작업자가 음성 서버에서 받은 지문을 src/server/voices.ts의 saveVoicePrint로 저장한다. 동의 시각이 없으면 저장되지 않는다.
// HTTP로는 상태 보기와 지우기만 있다.

export interface VoiceStatus {
  enrolled: boolean;
  enrolledAt: IsoTime | null;
  seconds: number | null; // 등록에 쓴 소리 길이
  consentAt: IsoTime | null; // 지문 저장 동의 시각
  model: string | null; // 지문 모델. 모델이 바뀌면 다시 등록해야 한다
}

// GET    /api/v1/teams/{teamId}/voices  → { items: { memberId: Id; name: string; voice: VoiceStatus }[] }
// DELETE /api/v1/teams/{teamId}/voices/{memberId}  지문 지움. 본인이나 팀장. 204

// ───────── 사용량과 한도 ─────────

export interface TeamLimits {
  monthlyMeetingMinutes: number; // 한 달 회의 시간 (미티와 한 실시간 회의만 셈)
  monthlyCostUsd: number; // 한 달 모델, 받아쓰기, 목소리 비용
  perMeetingCostUsd: number; // 회의 하나 비용 상한. 닿으면 미티가 조용해진다
}

export interface MeetingUsage {
  minutes: number;
  modelCostUsd: number;
  speechCostUsd: number; // 받아쓰기와 목소리
  totalCostUsd: number;
}

// GET /api/v1/teams/{teamId}/usage?month=YYYY-MM  (기본 이번 달, Asia/Seoul 기준)
export interface UsageRes {
  month: string;
  limits: TeamLimits;
  used: { meetingMinutes: number; modelCostUsd: number; speechCostUsd: number; totalCostUsd: number };
  remaining: { meetingMinutes: number; costUsd: number };
  byMeeting: { meetingId: Id; title: string; heldAt: IsoTime; usage: MeetingUsage }[];
  byKind: { kind: UsageKind; costUsd: number; count: number }[]; // count는 모델 호출 수 (stt, tts는 회의 수)
  // 회의 중 모델 호출을 쓰임마다. watch(발화마다 끼어들지 판단), speak(할 말), verify(말 전 근거 확인), summarize, plan 등.
  // 두뇌는 판단 한 번(watch)이 일곱 역할을 같이 보므로 역할(RoleKind)마다 나누지 않는다. 비용 큰 것부터
  byRole: { role: string; costUsd: number; calls: number; inputTokens: number; outputTokens: number }[];
  // 회의 중 모델 비용을 미티 역할 몫으로 (11/10 저녁 뒤 회의부터). 비용 큰 것부터. 서버는 늘 보낸다 (옛 목업 때문에 타입만 선택)
  //   역할 일곱(conflict, owner_gap, research, feedback, structure, quiet_member, suggest): 그 역할만을 위해 부른 호출 (12/8부터 두뇌가 호출마다 표시를 단다)
  //     owner_gap과 quiet_member는 따로 부르는 모델이 없어(코드 규칙과 watch 판단) 줄이 안 생긴다. 0원이 아니라 몫이 shared 안에 있다
  //   answer: 부름 대답 / checklist: 회의 끝 체크리스트 / summary: 회의 뒤 한 줄 요약 바로잡기
  //   shared: 여러 역할이 같이 쓴 판단(watch, decide)과 메모(state, 요약)
  //   unattributed: 표시도 라우팅 줄도 없는 옛 기록의 할 말과 근거 확인, 이어받기 전 작업자 비용 합계
  byMeetyRole?: { kind: MeetyRoleShare; costUsd: number; calls: number }[];
}
// 서버가 적는 값은 src/server/usage.ts meetyRoleOf가 정한다 (두 곳이 어긋나면 usage.ts에서 타입 오류가 난다)
export type MeetyRoleShare =
  | "conflict"
  | "owner_gap"
  | "research"
  | "feedback"
  | "structure"
  | "quiet_member"
  | "suggest"
  | "answer"
  | "checklist"
  | "summary"
  | "shared"
  | "unattributed";
export type UsageKind = "live_model" | "post_meeting" | "briefing" | "ask" | "doc_extract" | "stt" | "tts";

// PATCH /api/v1/teams/{teamId}/limits  팀장만. 서버 상한(요금제)보다 높게는 못 둔다 → 400
export type UpdateLimitsReq = Partial<TeamLimits>;
