// 실제 판: 계약 v1 그대로 /api/v1, /api/auth를 부른다. 함수 이름과 모양은 목업 판(mock.ts)과 같다.
import { ApiFail, parse, type Fetcher, type OnUnauthorized } from "./http";
import { RESET_EXPIRED, type Api, type Auth } from "./mock";
import type * as C from "./contract";

const enc = encodeURIComponent;

export function makeRealApi(f: Fetcher, onUnauthorized: OnUnauthorized): Api {
  const get = async <T,>(path: string, what = "자료"): Promise<T> => parse<T>(await f(path), what, onUnauthorized);
  const send = async <T,>(method: string, path: string, body?: unknown, what = "자료"): Promise<T> =>
    parse<T>(await f(path, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), what, onUnauthorized);
  const t = (teamId: string) => `/api/v1/teams/${enc(teamId)}`;
  const items = <T,>(p: Promise<{ items: T[] }>) => p.then((r) => r.items);

  return {
    me: () => get<C.MeRes>("/api/v1/me"),
    updateMe: (req) => send<C.MeRes>("PATCH", "/api/v1/me", req),
    deleteAccount: (req) => send<void>("DELETE", "/api/v1/me", req),
    deleteTeam: (teamId, req) => send<void>("DELETE", t(teamId), req, "팀"),
    purgeTeamData: (teamId) => send<void>("DELETE", `${t(teamId)}/data`, { confirm: true }, "팀"),
    exportUrl: () => "/api/v1/me/export",
    providers: () => get<{ emailPassword: boolean; google: boolean; passwordReset: boolean }>("/api/v1/auth/providers"),

    team: (teamId) => get<C.Team>(t(teamId), "팀"),
    createTeam: (req) => send<C.Team>("POST", "/api/v1/teams", req),
    updateTeam: (teamId, req) => send<C.Team>("PATCH", t(teamId), req, "팀"),

    members: (teamId) => items(get<{ items: C.Member[] }>(`${t(teamId)}/members`, "팀")),
    addGuest: (teamId, req) => send<C.Member>("POST", `${t(teamId)}/members`, req),
    updateMember: (teamId, memberId, req) => send<C.Member>("PATCH", `${t(teamId)}/members/${enc(memberId)}`, req, "팀원"),
    removeMember: (teamId, memberId) => send<void>("DELETE", `${t(teamId)}/members/${enc(memberId)}`, undefined, "팀원"),
    invites: (teamId) => items(get<{ items: C.Invite[] }>(`${t(teamId)}/invites`)),
    createInvite: (teamId, req) => send<C.CreateInviteRes>("POST", `${t(teamId)}/invites`, req),
    revokeInvite: (teamId, inviteId) => send<void>("DELETE", `${t(teamId)}/invites/${enc(inviteId)}`, undefined, "초대"),
    invitePreview: (token) => get<C.InvitePreview>(`/api/v1/invites/${enc(token)}`, "초대"),
    acceptInvite: (token, req) => send<C.AcceptInviteRes>("POST", `/api/v1/invites/${enc(token)}/accept`, req, "초대"),

    meetings: (teamId) => items(get<C.Page<C.MeetingSummary>>(`${t(teamId)}/meetings?limit=100`, "팀")),
    meeting: (teamId, id) => get<C.Meeting>(`${t(teamId)}/meetings/${enc(id)}`, "회의"),
    createMeeting: (teamId, req) => send<C.Meeting>("POST", `${t(teamId)}/meetings`, req),
    updateMeeting: (teamId, id, req) => send<C.Meeting>("PATCH", `${t(teamId)}/meetings/${enc(id)}`, req, "회의"),
    // 정리가 안 끝났으면 409 → 결과 없음으로
    meetingResult: (teamId, id) =>
      get<C.MeetingResult>(`${t(teamId)}/meetings/${enc(id)}/result`, "회의").catch((e) => {
        if (e instanceof ApiFail && e.status === 409) return null;
        throw e;
      }),
    reprocessMeeting: (teamId, id) => send<{ ok: true }>("POST", `${t(teamId)}/meetings/${enc(id)}/reprocess`, undefined, "회의").then(() => undefined),
    utterances: (teamId, id) => items(get<C.Page<C.Utterance>>(`${t(teamId)}/meetings/${enc(id)}/utterances?limit=1000`, "회의")),
    speakers: (teamId, id) => get<C.SpeakersRes>(`${t(teamId)}/meetings/${enc(id)}/speakers`, "회의"),
    assignSpeaker: (teamId, id, req) => send<C.SpeakersRes>("POST", `${t(teamId)}/meetings/${enc(id)}/speakers`, req, "회의"),
    prepDefaults: (teamId) => get<C.PrepDefaults>(`${t(teamId)}/meetings/prep-defaults`, "팀"),

    decisions: (teamId) => items(get<{ items: C.DecisionNode[] }>(`${t(teamId)}/decisions`, "팀")),
    decision: (teamId, id) => get<C.DecisionDetail>(`${t(teamId)}/decisions/${enc(id)}`, "결정"),
    addComment: (teamId, nodeId, req) => send<C.NodeComment>("POST", `${t(teamId)}/decisions/${enc(nodeId)}/comments`, req, "결정"),
    pendingCommits: (teamId) => items(get<C.Page<C.CommitSummary>>(`${t(teamId)}/commits?status=pending&limit=50`, "팀")),
    vote: (teamId, commitId, req) => send<C.VoteRes>("POST", `${t(teamId)}/commits/${enc(commitId)}/votes`, req, "기록"),

    docs: (teamId) => items(get<{ items: C.Doc[] }>(`${t(teamId)}/docs`, "팀")),
    voices: (teamId) => items(get<{ items: { memberId: string; name: string; voice: C.VoiceStatus }[] }>(`${t(teamId)}/voices`, "팀")),
    deleteVoice: (teamId, memberId) => send<void>("DELETE", `${t(teamId)}/voices/${enc(memberId)}`, undefined, "목소리"),
    // 목소리 등록은 HTTP가 없다(계약). 회의 연결의 enroll로 한다: 회의 중 화면의 "목소리"(live-ui/EnrollLive.tsx → RtTransport.enroll).
    // 설정 화면은 실제 판에서 이 함수를 부르지 않는다(VoicePanel의 IN_MEETING).
    enrollVoice: async () => {
      throw new ApiFail(501, "in_meeting", "목소리는 회의 중 화면의 목소리에서 등록해요");
    },
    uploadDoc: async (teamId, file) => {
      const body = new FormData();
      body.append("file", file);
      return parse<C.Doc>(await f(`${t(teamId)}/docs`, { method: "POST", body }), "팀", onUnauthorized);
    },
    archiveDoc: (teamId, docId) => send<void>("DELETE", `${t(teamId)}/docs/${enc(docId)}`, undefined, "자료"),
    usage: (teamId) => get<C.UsageRes>(`${t(teamId)}/usage`, "팀"),
    // 노션: 연결은 서버가 302로 노션 인가 화면에 보낸다 (브라우저가 그 주소로 가야 함)
    notion: (teamId) => get<C.NotionStatus>(`${t(teamId)}/integrations/notion`, "팀"),
    notionConnectUrl: (teamId) => `${t(teamId)}/integrations/notion/connect`,
    notionImport: (teamId, page) => send<C.Doc>("POST", `${t(teamId)}/integrations/notion/import`, { page } satisfies C.NotionImportReq, "노션 페이지"),
    notionSearch: (teamId, q) => items(get<{ items: C.NotionHit[] }>(`${t(teamId)}/integrations/notion/search?q=${enc(q)}`, "노션")),
    notionTree: (teamId, page) => send<C.NotionTree>("POST", `${t(teamId)}/integrations/notion/tree`, { page }, "노션 페이지"),
    notionImportMany: (teamId, pages) => items(send<{ items: C.NotionImported[] }>("POST", `${t(teamId)}/integrations/notion/import-many`, { pages }, "노션 페이지")),
    notionDisconnect: (teamId) => send<void>("DELETE", `${t(teamId)}/integrations/notion`, undefined, "팀"),
    discordStatus: (teamId) => get<{ linked: boolean; inviteUrl: string | null }>(`${t(teamId)}/integrations/discord`, "팀"),
    discordLinkCode: (teamId) => send<{ code: string; expiresAt: string }>("POST", `${t(teamId)}/integrations/discord`, undefined, "팀"),
    updateLimits: (teamId, req) => send<C.TeamLimits>("PATCH", `${t(teamId)}/limits`, req, "팀"),
  };
}

// 로그인, 가입: Better Auth. 성공하면 내 팀으로, 팀이 없으면 팀 만들기로.
export function makeRealAuth(f: Fetcher): Auth {
  const post = async (path: string, body: unknown) => {
    const r = await f(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) {
      const b = (await r.json().catch(() => ({}))) as { message?: string };
      throw new ApiFail(r.status, "auth", b.message ?? (r.status === 401 ? "이메일이나 비밀번호가 맞지 않아요" : "잠시 뒤 다시 해 주세요"));
    }
  };
  const landing = async () => {
    const me = (await (await f("/api/v1/me")).json()) as C.MeRes;
    return { next: me.teams[0] ? `/t/${me.teams[0].id}` : "/onboarding" };
  };
  return {
    signIn: async (req) => {
      await post("/api/auth/sign-in/email", req);
      return landing();
    },
    signUp: async (req) => {
      await post("/api/auth/sign-up/email", req);
      return { next: "/onboarding" };
    },
    signOut: async () => {
      await post("/api/auth/sign-out", {});
    },
    // 비밀번호 찾기: 메일 링크는 /reset-password?token=…으로 돌아온다. 없는 이메일이어도 같은 답
    requestReset: async (email) => {
      await post("/api/auth/request-password-reset", { email, redirectTo: "/reset-password" });
    },
    resetPassword: async (req) => {
      try {
        await post("/api/auth/reset-password", req);
      } catch (e) {
        // 토큰이 틀렸거나 지났거나 이미 씀 (Better Auth 400 INVALID_TOKEN)
        if (e instanceof ApiFail && e.status === 400) throw new ApiFail(400, "invalid_token", RESET_EXPIRED);
        throw e;
      }
    },
  };
}
