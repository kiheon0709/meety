/* eslint-disable @typescript-eslint/no-unused-vars -- 목업은 실제 판과 같은 인자를 받지만 다 쓰지는 않는다 */
// 목업 판. 돌려주는 값은 늘 복사본이라 화면이 고쳐도 다음 호출에 남지 않는다. 쓰기는 그럴듯한 답만 준다.
import * as M from "./mock-data";
import { ApiFail, NotFound } from "./http";
import type * as C from "./contract";

const wait = <T,>(v: T): Promise<T> => Promise.resolve(structuredClone(v));
const onTeam = <T,>(teamId: string, v: T, empty: T) => wait(teamId === M.TEAM_ID ? v : empty);
// 처음 쓰는 팀 보기용 빈 팀 (/t/sp_new): 나 혼자, 회의 없음
const NEW_TEAM = "sp_new";
const newTeam = (): C.Team => ({ ...M.team, id: NEW_TEAM, name: "우리 팀" });
const newMe = (): C.Member => ({ ...M.members[0], teamId: NEW_TEAM, voice: { enrolled: false, enrolledAt: null, seconds: null, consentAt: null, model: null } });

// 목업 발화에서 화자 목록 (서버 GET speakers와 같은 꼴)
function mockSpeakers(): C.SpeakerItem[] {
  const by = new Map<string, C.SpeakerItem>();
  for (const u of M.utterances) {
    if (u.speaker === "미티") continue;
    const label = u.speakerLabel ?? u.speaker;
    const s = by.get(label) ?? { label, temp: !!u.speakerLabel, name: u.speakerTemp ? null : u.speaker, memberId: null, count: 0, samples: [] };
    s.count++;
    if (s.samples.length < 2) s.samples.push(u.text);
    by.set(label, s);
  }
  return [...by.values()];
}

export const mockApi = {
  me: (): Promise<C.MeRes> => wait({ user: { id: "u_kh", email: "kiheon@example.com", name: "기헌", createdAt: M.team.createdAt }, teams: [M.team] }),
  // 개인정보: 계정 지우기(비밀번호 다시 확인), 팀 지우기(팀장, 이름 다시 적기), 내 데이터 내려받기 주소
  deleteAccount: (req: { password: string }): Promise<void> => (req.password.length < 8 ? Promise.reject(new ApiFail(400, "validation", "비밀번호가 맞지 않아요")) : wait(undefined)),
  deleteTeam: (teamId: string, req: { name: string }): Promise<void> => (req.name.trim() !== (teamId === NEW_TEAM ? newTeam() : M.team).name ? Promise.reject(new ApiFail(400, "validation", "팀 이름이 맞지 않아요")) : wait(undefined)),
  // 베타: 팀 자료, 회의, 받아쓰기, 결정 기록, 목소리 지문을 바로 지운다 (팀장). 팀과 계정은 남는다
  purgeTeamData: (_teamId: string): Promise<void> => wait(undefined),
  exportUrl: (): string => "data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify({ note: "목업 판이라 예시 데이터예요", user: { name: "기헌", email: "kiheon@example.com" } }, null, 2)),
  updateMe: (req: C.UpdateMeReq): Promise<C.MeRes> => wait({ user: { id: "u_kh", email: "kiheon@example.com", name: req.name ?? "기헌", createdAt: M.team.createdAt }, teams: [M.team] }),
  providers: () => wait({ emailPassword: true, google: false, passwordReset: true }), // 목업은 메일을 보낼 수 있는 판처럼 (비밀번호 찾기, 초대 메일 화면을 볼 수 있게)

  team: async (teamId: string): Promise<C.Team> => {
    if (teamId === NEW_TEAM) return wait(newTeam());
    if (teamId !== M.TEAM_ID) throw new NotFound("팀");
    return wait(M.team);
  },
  createTeam: (_req: C.CreateTeamReq): Promise<C.Team> => wait(newTeam()), // 목업은 이름을 저장하지 못해 늘 "우리 팀"
  updateTeam: (teamId: string, req: C.UpdateTeamReq): Promise<C.Team> =>
    wait({
      ...M.team,
      name: req.name ?? M.team.name,
      settings: {
        ...M.team.settings,
        ...pick(req, ["approvalMode", "approvalCount", "reviewHours"]),
        discordWebhookSet: req.discordWebhook === undefined ? M.team.settings.discordWebhookSet : !!req.discordWebhook,
        voice: req.voice === undefined ? M.team.settings.voice : req.voice,
        meety: req.meety === undefined ? M.team.settings.meety : req.meety === null ? null : { mode: "decision", participation: 5, roles: {}, ...M.team.settings.meety, ...req.meety, updatedAt: new Date().toISOString() },
      },
    }),

  members: (teamId: string): Promise<C.Member[]> => (teamId === NEW_TEAM ? wait([newMe()]) : onTeam(teamId, M.members, [])),
  addGuest: (teamId: string, req: C.AddGuestMemberReq): Promise<C.Member> => wait({ ...M.members[2], id: `m_${Date.now()}`, name: req.name }),
  updateMember: (teamId: string, memberId: string, req: C.UpdateMemberReq): Promise<C.Member> => wait({ ...(M.members.find((m) => m.id === memberId) ?? M.members[0]), ...req }),
  removeMember: async (_teamId: string, _memberId: string): Promise<void> => {},
  invites: (teamId: string): Promise<C.Invite[]> => onTeam(teamId, M.invites, []),
  createInvite: (teamId: string, req: C.CreateInviteReq): Promise<C.CreateInviteRes> =>
    wait({ invite: { ...M.invites[0], id: `iv_${Date.now()}`, role: req.role ?? "member", email: req.email ?? null }, token: "demo-token", url: "/join/demo-token" }),
  revokeInvite: async (_teamId: string, _inviteId: string): Promise<void> => {},
  invitePreview: async (token: string): Promise<C.InvitePreview> => {
    if (token !== "demo-token") throw new NotFound("초대");
    return wait(M.invitePreview);
  },
  acceptInvite: (_token: string, _req: C.AcceptInviteReq): Promise<C.AcceptInviteRes> => wait({ team: M.team, member: M.members[2] }),

  meetings: (teamId: string): Promise<C.MeetingSummary[]> => onTeam(teamId, M.meetings, []),
  meeting: async (teamId: string, id: string): Promise<C.Meeting> => {
    const m = M.meetings.find((x) => x.id === id && x.teamId === teamId);
    if (!m) throw new NotFound("회의");
    return wait(m);
  },
  createMeeting: (teamId: string, req: C.CreateMeetingReq): Promise<C.Meeting> =>
    wait({ ...M.meetings[0], id: "mt_5", title: req.title, prep: { ...M.meetings[0].prep, ...req.prep } as C.MeetingPrep }),
  updateMeeting: (teamId: string, id: string, req: C.UpdateMeetingReq): Promise<C.Meeting> =>
    wait({ ...(M.meetings.find((m) => m.id === id) ?? M.meetings[0]), ...(req.title ? { title: req.title } : {}), prep: { ...M.meetings[0].prep, ...req.prep } as C.MeetingPrep }),
  // 정리가 멈췄거나 실패한 회의를 다시 정리 (POST .../reprocess)
  reprocessMeeting: (_teamId: string, _id: string): Promise<void> => wait(undefined),
  meetingResult: (teamId: string, id: string): Promise<C.MeetingResult | null> => onTeam(teamId, M.results[id] ?? null, null),
  utterances: (teamId: string, id: string): Promise<C.Utterance[]> => onTeam(teamId, id === "mt_2" ? M.utterances : [], []),
  // 회의 뒤 임시 화자 고치기. 목업은 저장하지 못해 고친 답만 돌려준다
  speakers: (teamId: string, id: string): Promise<C.SpeakersRes> => onTeam(teamId, { items: id === "mt_2" ? mockSpeakers() : [] }, { items: [] }),
  assignSpeaker: (teamId: string, id: string, req: C.AssignSpeakerReq): Promise<C.SpeakersRes> => {
    const m = M.members.find((x) => x.id === req.memberId);
    if (req.memberId && !m) return Promise.reject(new NotFound("팀원"));
    return wait({ items: mockSpeakers().map((s) => (s.label === req.label ? { ...s, name: m?.name ?? null, memberId: m?.id ?? null } : s)) });
  },
  prepDefaults: (teamId: string): Promise<C.PrepDefaults> => onTeam(teamId, M.prepDefaults, { ...M.prepDefaults, carryOver: [], lastMeetingId: null }),

  decisions: (teamId: string): Promise<C.DecisionNode[]> => onTeam(teamId, M.decisions, []),
  decision: async (teamId: string, id: string): Promise<C.DecisionDetail> => {
    const d = teamId === M.TEAM_ID ? M.decisionDetails(id) : null;
    if (!d) throw new NotFound("결정");
    return wait(d);
  },
  addComment: (teamId: string, nodeId: string, req: C.CreateCommentReq): Promise<C.NodeComment> =>
    wait({ id: `cm_${Date.now()}`, nodeId, member: { id: "m_kh", name: "기헌" }, text: req.text, readByMeety: false, createdAt: new Date().toISOString() }),
  pendingCommits: (teamId: string): Promise<C.CommitSummary[]> => onTeam(teamId, M.commits.filter((c) => c.status === "pending"), []),
  vote: (_teamId: string, _commitId: string, req: C.VoteReq): Promise<C.VoteRes> =>
    wait({ verdict: req.vote === "approve" ? "applied" : "pending", approves: req.vote === "approve" ? 2 : 1, rejects: req.vote === "reject" ? 1 : 0, needed: 2 }),

  docs: (teamId: string): Promise<C.Doc[]> => onTeam(teamId, M.docs, []),
  voices: (teamId: string): Promise<{ memberId: string; name: string; voice: C.VoiceStatus }[]> => onTeam(teamId, M.members.map((m) => ({ memberId: m.id, name: m.name, voice: m.voice })), []),
  deleteVoice: async (_teamId: string, _memberId: string): Promise<void> => {},
  // 목소리 등록은 HTTP가 아니라 회의 연결(4번 실시간)로 한다. 계약에 HTTP 자리가 없어서 어댑터 안에 자리만 둔다.
  enrollVoice: async (_teamId: string, _memberId: string, req: { consent: true; audio: Blob; seconds: number }): Promise<C.VoiceStatus> =>
    wait({ enrolled: true, enrolledAt: new Date().toISOString(), seconds: Math.round(req.seconds), consentAt: new Date().toISOString(), model: "speaker-v1" }),
  uploadDoc: (teamId: string, file: File): Promise<C.Doc> => wait({ ...M.docs[0], id: `d_${Date.now()}`, title: file.name, status: "processing" as const, factCount: 0, bytes: file.size }),
  archiveDoc: async (_teamId: string, _docId: string): Promise<void> => {},
  usage: (teamId: string): Promise<C.UsageRes> => onTeam(teamId, M.usage, { ...M.usage, byMeeting: [] }),
  // 노션: 예시 팀은 연결된 판, 새 팀(sp_new)은 연결 안 된 판. 목업은 노션에 가지 않고 연결된 것처럼 돌아온다
  notion: (teamId: string): Promise<C.NotionStatus> => (teamId === M.TEAM_ID ? wait({ ready: true, connected: true, status: "ok", pages: M.docs.filter((d) => d.connector === "notion") }) : wait({ ready: true, connected: false, status: null, pages: [] })),
  notionConnectUrl: (teamId: string): string => `/t/${teamId}/settings/integrations?notion=ok`,
  notionImport: (teamId: string, page: string): Promise<C.Doc> =>
    /notion\.(so|site|com)|^[0-9a-f-]{32,36}$/i.test(page.trim()) ? wait({ ...M.docs[1], id: `d_${Date.now()}`, title: "가져온 노션 페이지", status: "processing" as const, factCount: 0 }) : Promise.reject(new ApiFail(400, "validation", "노션 페이지 주소를 넣어 주세요")),
  notionDisconnect: async (_teamId: string): Promise<void> => {},
  notionSearch: (_teamId: string, q: string): Promise<C.NotionHit[]> =>
    wait([
      { id: "a1b2c3d4e5f60718293a4b5c6d7e8f90", title: `${q} — 팀 위키`, url: "https://www.notion.so/a1b2c3d4e5f60718293a4b5c6d7e8f90", path: "팀 위키" },
      { id: "0f1e2d3c4b5a69788796a5b4c3d2e1f0", title: `${q} 회의 기록`, url: "https://www.notion.so/0f1e2d3c4b5a69788796a5b4c3d2e1f0", path: "팀 위키 / 회의" },
    ]),
  notionTree: (_teamId: string, page: string): Promise<C.NotionTree> => {
    const p = (id: string, title: string, depth: number, chars: number) => ({ id, title, url: `https://www.notion.so/${id}`, depth, chars, imported: false });
    const pages = [p(page.replace(/\W/g, "").slice(-32).padStart(32, "0"), "팀 위키", 0, 3200), p("1".repeat(32), "기획", 1, 5400), p("2".repeat(32), "회의 기록", 1, 8800), p("3".repeat(32), "11/13 회의", 2, 2100)];
    const chars = pages.reduce((n, x) => n + x.chars, 0);
    return wait({ root: pages[0], pages, truncated: false, limits: { maxDepth: 2, maxPages: 30 }, estimate: { chars, usd: Math.round(chars * 0.0000025 * 10000) / 10000 } });
  },
  notionImportMany: (_teamId: string, pages: string[]): Promise<C.NotionImported[]> => wait(pages.map((id, i) => ({ id, title: `페이지 ${i + 1}`, doc: { ...M.docs[1], id: `d_${Date.now()}_${i}`, title: `페이지 ${i + 1}`, status: "processing" as const, factCount: 0 }, error: null }))),
  discordStatus: (_teamId: string): Promise<{ linked: boolean; inviteUrl: string | null }> => wait({ linked: false, inviteUrl: "https://discord.com/oauth2/authorize?client_id=1570843297444798535&scope=bot%20applications.commands&permissions=36703232" }),
  discordLinkCode: (_teamId: string): Promise<{ code: string; expiresAt: string }> => wait({ code: "eyJ0IjoidGVhbSJ9.mock-code-for-screen", expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() }),
  updateLimits: (teamId: string, req: C.UpdateLimitsReq): Promise<C.TeamLimits> => wait({ ...M.team.limits, ...req }),
};

export const mockAuth = {
  signIn: (req: C.SignInReq): Promise<{ next: string }> => wait({ next: req.email ? `/t/${M.TEAM_ID}` : "/login" }),
  signUp: (req: C.SignUpReq): Promise<{ next: string }> => wait({ next: req.email ? "/onboarding" : "/signup" }),
  signOut: async (): Promise<void> => {},
  // 비밀번호 찾기: 메일을 보냈다고만 답한다 (없는 이메일이어도 같다). 새 비밀번호: 목업 토큰 "demo-reset"만 받는다
  requestReset: (_email: string): Promise<void> => wait(undefined),
  resetPassword: (req: { newPassword: string; token: string }): Promise<void> => (req.token === "demo-reset" ? wait(undefined) : Promise.reject(new ApiFail(400, "invalid_token", RESET_EXPIRED))),
};
export const RESET_EXPIRED = "링크가 지났거나 이미 쓴 링크예요. 비밀번호 찾기를 다시 해 주세요.";

function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

export type Api = typeof mockApi;
export type Auth = typeof mockAuth;
